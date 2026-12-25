import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, NarrationBrief, RenderRecord } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { soundPlay } from "@homestudio/contract/sound";
import { decode } from "../src/compositions/audio";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A clip at another speed keeps its sound (editor-by-hand 821): its linked sound plays at that speed, its pitch kept, and after
 * every edit the sound, its words and its captions are on the frame the picture plays them on. The recording beeps once a second
 * (1 kHz) and is white while it does, and each beep has a word.
 */

const SECONDS = 12;
/** A beep starts this far into each second of the file. */
const BEEP = 0.4;
const FRAME = 1 / 30;
const WORDS = Array.from({ length: SECONDS }, (_, i) => ({ id: `w${i}`, text: `Beep${i}.`, start: i + BEEP, end: i + 0.6 }));

let engine: Engine;
let store: string;
let beeps: Buffer;
let after: Buffer;

beforeAll(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "homestudio-sound-speed-"));
  // The white starts a little before the beep, so rounding never costs it its frame.
  const on = (from: number) => `between(mod(t\\,1)\\,${from}\\,0.5)`;
  const make = (file: string, seconds: number, box: string, sound: string) =>
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=black:size=160x90:rate=30:duration=${seconds}${box}`, "-f", "lavfi", "-i", sound, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(dir, file)]);
  make("beeps.mp4", SECONDS, `,drawbox=color=white:t=fill:enable=${on(BEEP - 0.01)}`, `aevalsrc=0.5*sin(2*PI*1000*t)*${on(BEEP)}:s=48000:d=${SECONDS}`);
  make("after.mp4", 3, "", "sine=frequency=300:duration=3");
  beeps = await readFile(path.join(dir, "beeps.mp4"));
  after = await readFile(path.join(dir, "after.mp4"));
}, 60_000);

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async (file) => ({ model: "none", words: path.basename(file).includes("beeps") ? WORDS : [] }) });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await engine.close();
});

const ok = async <T = CompositionDetail>(method: "GET" | "PUT" | "POST" | "PATCH", url: string, payload?: unknown, headers?: Record<string, string>) => {
  const res = await engine.app.inject({ method, url, payload: payload as never, headers });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
  return res.json() as T;
};

/** An edit of the beeps and a clip after them, the beeps' words beside their sound file. */
async function seed(name: string): Promise<CompositionDetail> {
  for (const [file, bytes] of [["beeps.mp4", beeps], ["after.mp4", after]] as const) await ok("POST", `/api/library/recordings?folder=clips&name=${file}`, bytes, { "content-type": "video/mp4" });
  await ok("POST", "/api/compositions", { name, shots: [], width: 160, height: 90 });
  await ok("POST", `/api/compositions/${name}/recordings`, { recording: "clips/beeps.mp4" });
  const d = await ok("POST", `/api/compositions/${name}/recordings`, { recording: "clips/after.mp4" });
  const file = d.audio.clips.find((c) => c.clip === "beeps")!.file;
  await writeFile(path.join(store, "compositions", name, "audio", `${file}.transcript.json`), JSON.stringify({ file, model: "none", seconds: SECONDS, words: WORDS, silences: [], quiets: [] }));
  return d;
}

/** Fails unless every beep the picture shows is heard, said and captioned on its frame, and nothing else is; gives when each is. */
async function inStep(name: string): Promise<Record<string, number>> {
  const d = await ok("GET", `/api/compositions/${name}`);
  const shown: Record<string, number> = {};
  for (const l of placedLeaves(d.shotsInOrder)) {
    if (l.recording !== "clips/beeps.mp4") continue;
    const rate = l.rate || 1;
    for (const w of WORDS) if (w.start >= l.head - 1e-3 && w.end <= l.head + l.seconds * rate + 1e-3) shown[w.id] = l.start + (w.start - l.head) / rate;
  }
  const heard: Record<string, number> = {};
  for (const c of d.audio.clips) {
    if (c.recording !== "clips/beeps.mp4") continue;
    const play = soundPlay(c);
    for (const w of WORDS) if (w.start >= play.from - 0.02 && w.end <= play.to + 0.02) heard[w.id] = play.at(w.start);
  }
  const brief = await ok<NarrationBrief>("GET", `/api/compositions/${name}/narration`);
  const bare = (id: string) => id.slice(id.lastIndexOf(":") + 1);
  const said = Object.fromEntries(brief.voices.flatMap((v) => v.words).map((w) => [bare(w.id), w.start]));
  const captions = await readFile(path.join(store, "compositions", name, "compositions", "captions.html"), "utf8");
  const captioned = Object.fromEntries((JSON.parse(/const TRANSCRIPT = (\[.*?\]);/s.exec(captions)![1]!) as { id: string; start: number }[]).map((w) => [bare(w.id), w.start]));
  for (const [what, times] of Object.entries({ heard, said, captioned })) {
    expect(Object.keys(times).sort(), what).toEqual(Object.keys(shown).sort());
    for (const id of Object.keys(shown)) expect(Math.abs(times[id]! - shown[id]!), `${id} ${what} at ${times[id]}, shown at ${shown[id]}`).toBeLessThan(FRAME / 2);
  }
  return shown;
}

const soundsOf = (d: CompositionDetail, clip: string) => d.audio.clips.filter((c) => c.clip === clip);

describe("a clip at another speed", () => {
  it("keeps its sound, words and captions on the picture's frame when sped up, then trimmed, split and cut", async () => {
    await seed("edit");
    const fast = await ok("PUT", "/api/compositions/edit/scenes/beeps/speed", { rate: 2 });
    expect(soundsOf(fast, "beeps")).toEqual([expect.objectContaining({ start: 0, duration: 6, mediaStart: 0, rate: 2 })]);
    // The clip after it closes up, its sound with it, at its own speed.
    expect(soundsOf(fast, "after")).toEqual([expect.objectContaining({ start: 6 })]);
    expect(soundsOf(fast, "after")[0]!.rate).toBeUndefined();
    let at = await inStep("edit");
    expect(Object.keys(at)).toHaveLength(12);
    expect(at.w3).toBeCloseTo((3 + BEEP) / 2, 2);

    // Trimmed at its start (2 s of its film), let out again by one, and at its end.
    await ok("PUT", "/api/compositions/edit/scenes/beeps/head", { head: 2 });
    at = await inStep("edit");
    expect(Object.keys(at)[0]).toBe("w2");
    expect(at.w2).toBeCloseTo(BEEP / 2, 2);
    await ok("PUT", "/api/compositions/edit/scenes/beeps/head", { head: 1 });
    at = await inStep("edit");
    expect(at.w1).toBeCloseTo(BEEP / 2, 2);
    const shorter = await ok("PUT", "/api/compositions/edit/scenes/beeps/length", { seconds: 5 });
    expect(soundsOf(shorter, "beeps")[0]).toMatchObject({ start: 0, duration: 5, mediaStart: 1, rate: 2 });
    expect(Object.keys(await inStep("edit")).at(-1)).toBe("w10");

    await ok("POST", "/api/compositions/edit/scenes/beeps/split", { at: 2 });
    expect(Object.keys(await inStep("edit"))).toHaveLength(10);

    // A second of the timeline out: two of the film, words 4 and 5.
    const cut = await ok("POST", "/api/compositions/edit/range/cut", { start: 1.5, end: 2.5 });
    at = await inStep("edit");
    expect(Object.keys(at)).toEqual(["w1", "w2", "w3", "w6", "w7", "w8", "w9", "w10"]);
    expect(at.w6).toBeCloseTo(1.5 + BEEP / 2, 2);
    expect(cut.audio.clips.filter((c) => c.recording === "clips/beeps.mp4").every((c) => c.rate === 2)).toBe(true);
    expect(soundsOf(cut, "after")[0]!.start).toBeCloseTo(4, 2);
  });

  it("goes back to normal speed with its sound as it was, and one Undo takes a speed back", async () => {
    const was = (await seed("back")).audio.clips;
    await ok("PUT", "/api/compositions/back/scenes/beeps/speed", { rate: 0.5 });
    expect((await inStep("back")).w1).toBeCloseTo((1 + BEEP) * 2, 2);
    const normal = await ok("PUT", "/api/compositions/back/scenes/beeps/speed", { rate: 1 });
    // As it was, its last hundredth past the picture's end (the file's rounding) gone.
    expect(normal.audio.clips).toEqual(was.map((c) => ({ ...c, duration: expect.closeTo(c.duration, 1) })));
    await ok("PUT", "/api/compositions/back/scenes/beeps/speed", { rate: 2 });
    const undone = await ok<{ composition: CompositionDetail }>("POST", "/api/compositions/back/undo");
    expect(undone.composition.audio.clips).toEqual(normal.audio.clips);
  });

  it("speeds up one half of a split clip and only that half's sound", async () => {
    await seed("half");
    const split = await ok("POST", "/api/compositions/half/scenes/beeps/split", { at: 6 });
    const [first, second] = placedLeaves(split.shotsInOrder).map((l) => l.slot);
    const d = await ok("PUT", `/api/compositions/half/scenes/${second}/speed`, { rate: 2 });
    expect(soundsOf(d, first!)).toEqual([expect.objectContaining({ start: 0, duration: 6 })]);
    expect(soundsOf(d, second!)).toEqual([expect.objectContaining({ start: 6, duration: 3, mediaStart: 6, rate: 2 })]);
    expect((await inStep("half")).w8).toBeCloseTo(6 + (2 + BEEP) / 2, 2);
  });

  it("cuts words with their picture, holds a cue to a word, and gives a voice's words with its speed", async () => {
    const d = await seed("words");
    const sound = soundsOf(d, "beeps")[0]!.id;
    await ok("PUT", "/api/compositions/words/scenes/beeps/speed", { rate: 2 });
    // A clip after it held to a word of it: where the word plays now.
    const held = await ok("PUT", "/api/compositions/words/anchors", { slot: "after", word: `${sound}:w8` });
    expect(held.shotsInOrder.find((s) => s.slot === "after")!.anchor).toMatchObject({ flag: null });
    expect(held.shotsInOrder.find((s) => s.slot === "after")!.start).toBeCloseTo((8 + BEEP) / 2, 2);
    await ok("POST", "/api/compositions/words/undo");

    // The recording's own words, as the cut plan hears them, over the clip: file seconds, and the speed that lays them on the picture.
    const voice = await ok<{ scenes: { slot: string; from: number; to: number; shift: number; rate?: number; words: { start: number }[] }[] }>("POST", "/api/compositions/words/voice-words", {});
    const spoken = voice.scenes.find((s) => s.slot === "beeps")!;
    expect(spoken).toMatchObject({ from: 0, to: 12, shift: 0, rate: 2 });
    expect(spoken.words).toHaveLength(12);

    const cut = await ok("POST", `/api/compositions/words/audio/clips/${sound}/cut`, { from: `${sound}:w3`, to: `${sound}:w4` });
    expect(placedLeaves(cut.shotsInOrder).filter((l) => l.recording === "clips/beeps.mp4")).toHaveLength(2);
    expect(Object.keys(await inStep("words"))).not.toContain("w3");
    expect(Object.keys(await inStep("words"))).not.toContain("w4");
  });

  it("is exported so: the file's beeps, one a second, are half a second apart, at their pitch and on their frames", async () => {
    vi.stubEnv("HOME", userInfo().homedir);
    await seed("exported");
    await ok("PUT", "/api/compositions/exported/scenes/beeps/speed", { rate: 2 });
    await ok("POST", "/api/renders", { composition: "exported", quality: "draft", requestedBy: "ui" });
    const [render] = await vi.waitFor(
      async () => {
        const list = await ok<RenderRecord[]>("GET", "/api/renders?composition=exported");
        expect(list.length).toBeGreaterThan(0);
        return list;
      },
      { timeout: 180_000, interval: 500 },
    );
    const mp4 = path.join(store, "renders", "exported", render!.format ?? "", render!.id, render!.file ?? "render.mp4");
    const RATE = 8000;
    const samples = await decode("ffmpeg", mp4, RATE, 0, 6);
    const hop = RATE / 100;
    const level = Array.from({ length: Math.floor(samples.length / hop) }, (_, i) => Math.hypot(...samples.subarray(i * hop, (i + 1) * hop)) / Math.sqrt(hop));
    const starts = level.flatMap((v, i) => (v > 0.1 && (level.slice(Math.max(0, i - 10), i).every((x) => x <= 0.1)) ? [i / 100] : []));
    expect(starts).toHaveLength(12);
    starts.slice(1).forEach((s, i) => expect(Math.abs(s - starts[i]! - 0.5), `beeps at ${starts.join(", ")}`).toBeLessThan(0.03));

    // Its pitch: 1 kHz crosses zero 2000 times a second, in the 30 ms inside the third beep.
    const inside = samples.subarray(Math.round((starts[2]! + 0.015) * RATE), Math.round((starts[2]! + 0.045) * RATE));
    let crossings = 0;
    for (let i = 1; i < inside.length; i++) if (inside[i - 1]! < 0 !== inside[i]! < 0) crossings++;
    expect(crossings / (inside.length / RATE)).toBeGreaterThan(1800);
    expect(crossings / (inside.length / RATE)).toBeLessThan(2200);

    // The picture is white on the same frames.
    const gray = execFileSync("ffmpeg", ["-v", "error", "-i", mp4, "-an", "-vf", "crop=iw:ih/4:0:0,scale=1:1,format=gray", "-t", "6", "-f", "rawvideo", "-"]);
    const fps = gray.length / 6;
    const white = [...gray].flatMap((v, i) => (v > 128 && !((gray[i - 1] ?? 0) > 128) ? [i / fps] : []));
    expect(white).toHaveLength(12);
    white.forEach((t, i) => expect(Math.abs(t - starts[i]!), `beep ${i} seen at ${t}, heard at ${starts[i]}`).toBeLessThan(1.5 / fps));
  }, 240_000);
});
