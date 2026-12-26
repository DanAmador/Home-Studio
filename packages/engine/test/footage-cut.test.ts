import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CompositionDetail, CompositionShot, Recording, Transcript } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { planWordCut, recordingNamedFor } from "../src/compositions/word-cut";
import { Moments } from "../src/compositions/script";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Text cuts on footage (prep-recipes#168, #169): words dropped from the voice of a library recording's scene
 * cut the picture with them. The scene splits into pieces that play the same recording, every sound on every
 * track is cut at the same frame-snapped seconds, the cues and anchors after the cut move up, and it is all one
 * change. Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let media: string;

/** "One two three." from 0 s, "Four five six seven." from 2 s: 0.3 s words 0.1 s apart, 0.9 s of quiet between. */
const WORDS = [
  { id: "w0", text: "One", start: 0, end: 0.3 },
  { id: "w1", text: "two", start: 0.4, end: 0.7 },
  { id: "w2", text: "three.", start: 0.8, end: 1.1 },
  { id: "w3", text: "Four", start: 2.0, end: 2.3 },
  { id: "w4", text: "five", start: 2.4, end: 2.7 },
  { id: "w5", text: "six", start: 2.8, end: 3.1 },
  { id: "w6", text: "seven.", start: 3.2, end: 3.5 },
];

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  // A set: 6 s of picture with the voice above in it. A bit of screen capture to come after it. A bed of music.
  const gate = "if(lt(t,1.2),lt(mod(t,0.4),0.3),if(between(t,2,3.6),lt(mod(t-2,0.4),0.3),0))";
  ff("-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=6", "-f", "lavfi", "-i", "anoisesrc=d=6:c=pink:a=0.5:r=48000", "-af", `asetnsamples=480,volume='${gate}':eval=frame`, "-pix_fmt", "yuv420p", "-shortest", path.join(media, "set.mp4"));
  ff("-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=2", "-pix_fmt", "yuv420p", path.join(media, "capture.mp4"));
  ff("-f", "lavfi", "-i", "sine=frequency=440:duration=10", "-ac", "1", path.join(media, "bed.wav"));
});

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: WORDS }) });
});

afterEach(async () => {
  await engine.close();
});

type Method = "GET" | "PUT" | "POST" | "PATCH";
const call = (method: Method, url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
const ok = async (method: Method, url: string, payload?: unknown, headers?: Record<string, string>) => {
  const res = await call(method, url, payload, headers);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as CompositionDetail;
};
const near = (actual: number | null | undefined, expected: number, within = 0.04) => {
  expect(actual).not.toBeNull();
  expect(Math.abs((actual ?? NaN) - expected), `${actual} is not within ${within} of ${expected}`).toBeLessThan(within);
};
const FPS = 30;
/** Whether a time sits on a frame of the timeline. */
const onFrame = (t: number) => expect(Math.abs(t * FPS - Math.round(t * FPS)), `${t} s isn't on a frame`).toBeLessThan(0.02);

async function dropped(file: string, as?: string): Promise<void> {
  const res = await engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=devlog&name=${as ?? file}`, payload: await readFile(path.join(media, file)), headers: { "content-type": "application/octet-stream" } });
  expect(res.statusCode, res.body).toBe(201);
  for (let i = 0; i < 400; i++) {
    const r = (await engine.app.inject({ method: "GET", url: `/api/library/recordings/devlog/${as ?? file}` })).json() as Recording;
    if (r.transcript.state === "done" || r.transcript.state === "failed" || !r.voice) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`${file} was never heard`);
}

/**
 * A composition of the set: its scene `set` (6 s, from 0), its voice on A1 (`set-2`, the words as `set-2:w<n>`), a bed of
 * music on A2 under all of it, the capture after it at 6 s, and two captions on the set: "say" held to "seven." and "gone" to "five".
 */
async function built(name = "devlog"): Promise<CompositionDetail> {
  await ok("POST", "/api/compositions", { name, shots: [], width: 320, height: 180 });
  await ok("POST", `/api/compositions/${name}/recordings`, { recording: "devlog/set.mp4" });
  await ok("POST", `/api/compositions/${name}/recordings`, { recording: "devlog/capture.mp4" });
  await ok("POST", `/api/compositions/${name}/audio/files?name=bed.wav&track=2&start=0`, await readFile(path.join(media, "bed.wav")), { "content-type": "audio/wav" });
  const caption = (id: string, start: number) => ({ id, kind: "caption", start, duration: 0.5, text: id, target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null });
  await ok("PUT", `/api/compositions/${name}/cues`, { slot: "set", cue: caption("set-say", 3.2) });
  await ok("PUT", `/api/compositions/${name}/cues`, { slot: "set", cue: caption("set-gone", 2.4) });
  await ok("PUT", `/api/compositions/${name}/anchors`, { slot: "set", id: "set-say", word: "set-2:w6" });
  return ok("PUT", `/api/compositions/${name}/anchors`, { slot: "set", id: "set-gone", word: "set-2:w4" });
}

const leaves = (d: CompositionDetail) => placedLeaves(d.shotsInOrder);
const shape = (d: CompositionDetail) => leaves(d).map((s) => ({ slot: s.slot, recording: s.recording, start: s.start, seconds: s.seconds, head: s.head }));
const sounds = (d: CompositionDetail) => d.audio.clips.map((c) => ({ id: c.id, track: c.track, file: c.file, start: c.start, duration: c.duration, mediaStart: c.mediaStart }));
/** A held cue as the piece that plays its word has it (a cut leaves a copy of it in the other pieces, which sit outside theirs). */
const cueOf = (d: CompositionDetail, suffix: string) => {
  const copies = leaves(d).flatMap((s: CompositionShot) => s.elements.filter((e) => e.id.endsWith(suffix) && e.anchor).map((e) => ({ ...e, slot: s.slot, at: s.start })));
  return copies.find((c) => c.anchor!.flag !== "outside") ?? copies[0]!;
};
const folder = (name = "devlog") => path.join(store, "compositions", name);
const edits = async (name = "devlog") => (await readFile(path.join(folder(name), "edits.jsonl"), "utf8")).split("\n").filter(Boolean).length;
/** What a composition's files say, to see Undo put every one back. */
async function files(name = "devlog"): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of ["index.html", "composition.json"]) out[f] = await readFile(path.join(folder(name), f), "utf8");
  for (const f of (await readdir(path.join(folder(name), "compositions"))).sort()) out[`compositions/${f}`] = await readFile(path.join(folder(name), "compositions", f), "utf8");
  return out;
}
const undo = async (name = "devlog") => ((await ok("POST", `/api/compositions/${name}/undo`)) as unknown as { composition: CompositionDetail }).composition;

describe("the voice of a recording put on a composition", () => {
  it("says which recording it is the voice of, and plays all of it, in step with the scene", async () => {
    await dropped("set.mp4");
    await ok("POST", "/api/compositions", { name: "devlog", shots: [], width: 320, height: 180 });
    const d = await ok("POST", "/api/compositions/devlog/recordings", { recording: "devlog/set.mp4" });
    expect(d.audio.clips).toMatchObject([{ id: "set-2", file: "set.m4a", mediaStart: 0 }]);
    expect(await readFile(path.join(folder(), "index.html"), "utf8")).toContain('data-hs-recording="devlog/set.mp4"');
  });

  it("is a slice of the recording when asked for a span: the scene from there, the voice over the slice of a file of its own, one a file covers played again", async () => {
    await dropped("set.mp4");
    await ok("POST", "/api/compositions", { name: "devlog", shots: [], width: 320, height: 180 });
    await ok("POST", "/api/compositions/devlog/recordings", { recording: "devlog/set.mp4", span: { from: 0, to: 1.2 } });
    const d = await ok("POST", "/api/compositions/devlog/recordings", { recording: "devlog/set.mp4", span: { from: 2, to: 3.6 } });
    expect(shape(d).map((s) => [s.slot, s.start, s.seconds, s.head])).toEqual([["set", 0, 1.2, 0], ["set-2", 1.2, 1.6, 2]]);
    // The scene plays from its head in the recording, as a trimmed one does, and may be let out to the recording's end.
    expect(await readFile(path.join(folder(), "compositions", "set-2.html"), "utf8")).toContain('data-media-start="2"');
    // The first span's file holds 0 to 3.2 s, which doesn't reach 3.6 s: the second gets one of its own (0 to 5.6 s).
    expect(sounds(d).map((c) => [c.file, c.start, c.duration, c.mediaStart])).toEqual([["set.m4a", 0, 1.2, 0], ["set-2.m4a", 1.2, 1.6, 2]]);
    expect(d.audio.files.map((f) => f.file)).toEqual(["set-2.m4a", "set.m4a"]);
    near(d.audio.files.find((f) => f.file === "set.m4a")!.seconds, 3.2, 0.1);
    near(d.audio.files.find((f) => f.file === "set-2.m4a")!.seconds, 5.6, 0.1);
    // A span the first file covers plays it, with no new file.
    const again = await ok("POST", "/api/compositions/devlog/recordings", { recording: "devlog/set.mp4", span: { from: 0.5, to: 1 } });
    expect(again.audio.files).toHaveLength(2);
    expect(sounds(again).at(-1)).toMatchObject({ file: "set.m4a", mediaStart: 0.5 });
    const longer = await ok("PUT", "/api/compositions/devlog/scenes/set-2/length", { seconds: 60 });
    near(leaves(longer)[1]!.seconds, 4, 0.1);
    expect((await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/set.mp4", span: { from: 3, to: 2 } })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/set.mp4", span: { from: 0, to: 60 } })).statusCode).toBe(400);
  });

  it("is cut to its span and a 2 s margin, its words with it, and a word cut keeps the picture in step (318)", async () => {
    await dropped("set.mp4");
    await ok("POST", "/api/compositions", { name: "devlog", shots: [], width: 320, height: 180 });
    const d = await ok("POST", "/api/compositions/devlog/recordings", { recording: "devlog/set.mp4", span: { from: 2.8, to: 3.6 } });
    // 0.8 to 5.6 s of the recording is the file's 0 to 4.8 s; the clip plays the span from 2 s of it.
    near(d.audio.files[0]!.seconds, 4.8, 0.1);
    const clip = d.audio.clips[0]!;
    expect([clip.start, clip.duration, clip.mediaStart]).toEqual([0, 0.8, 2]);
    expect(await readFile(path.join(folder(), "index.html"), "utf8")).toContain('data-hs-file-from="0.8"');
    // The words the library heard whose middle is in it, in the file's seconds, their ids the recording's.
    const kept = JSON.parse(await readFile(path.join(folder(), "audio", `${clip.file}.transcript.json`), "utf8")) as Transcript;
    expect(kept.words.map((w) => w.id)).toEqual(["w2", "w3", "w4", "w5", "w6"]);
    near(kept.words.find((w) => w.id === "w5")!.start, 2, 0.05);
    // "six" cut from the bit: the picture goes with it, though the file begins 0.8 s into the recording.
    const cut = await ok("POST", `/api/compositions/devlog/audio/clips/${clip.id}/cut`, { from: `${clip.id}:w5` });
    // "six" is the bit's first word, so the cut is at its head: the scene now plays from the quiet after it, and closes up to 0 s.
    expect(leaves(cut)).toHaveLength(1);
    near(leaves(cut)[0]!.head, 3.15, 0.06);
    expect(leaves(cut)[0]!.start).toBe(0);
  });

  it("is cut from its words within a bit, the picture with them", async () => {
    await dropped("set.mp4");
    await ok("POST", "/api/compositions", { name: "devlog", shots: [], width: 320, height: 180 });
    await ok("POST", "/api/compositions/devlog/recordings", { recording: "devlog/set.mp4", span: { from: 0, to: 1.2 } });
    const bits = await ok("POST", "/api/compositions/devlog/recordings", { recording: "devlog/set.mp4", span: { from: 2, to: 3.6 } });
    const second = bits.audio.clips[1]!.id;
    const done = await ok("POST", `/api/compositions/devlog/audio/clips/${second}/cut`, { from: `${second}:w4`, to: `${second}:w5` });
    // "five six" is 2.4–3.1 s of the recording, the middle of its quiet either side: the bit's first 0.35 s, then what follows "six".
    expect(leaves(done).map((s) => s.slot)).toEqual(["set", "set-2", "set-2-2"]);
    const [, a, b] = leaves(done);
    near(a!.seconds, 0.35, 0.05);
    near(b!.head, 3.15, 0.05);
    near(b!.start, 1.2 + a!.seconds, 0.001);
    near(b!.seconds, 1.6 - a!.seconds - (b!.head - 2 - a!.seconds), 0.001);
  });
});

describe("a run of words dropped from a recording's voice", () => {
  it("cuts the scene into two pieces by reference, picture and sound together, and everything after it closes up", async () => {
    await dropped("set.mp4");
    await dropped("capture.mp4");
    const d = await built();
    expect(shape(d).map((s) => [s.slot, s.start, s.seconds])).toEqual([["set", 0, 6], ["capture", 6, 2]]);
    const before = d;
    // "five six": 2.4–3.1 s of the recording. The quiet before "five" is 0.1 s (2.3–2.4): its middle is 2.35; after "six", 3.1–3.2: 3.15.
    const done = await ok("POST", "/api/compositions/devlog/audio/clips/set-2/cut", { from: "set-2:w4", to: "set-2:w5" });
    const [a, b, tail] = leaves(done);
    expect([a!.slot, b!.slot, tail!.slot]).toEqual(["set", "set-2", "capture"]);
    // Both pieces play the recording by reference; no media was cut or copied.
    expect([a!.recording, b!.recording]).toEqual(["devlog/set.mp4", "devlog/set.mp4"]);
    expect(done.shotsInOrder.map((s) => s.slot)).toEqual(["set", "set-2", "capture"]);
    near(a!.seconds, 2.35, 0.05);
    onFrame(a!.seconds);
    expect(a!.head).toBe(0);
    near(b!.head, 3.15, 0.05);
    onFrame(b!.head);
    near(b!.start, a!.seconds, 0.001);
    // What was cut is the picture and the sound's, the same seconds: the second piece plays the recording from where the first stopped, less the cut.
    const removed = b!.head - a!.seconds;
    near(removed, 0.8, 0.06);
    near(b!.seconds, 6 - b!.head, 0.001);
    near(tail!.start, 6 - removed, 0.001);
    expect(await readFile(path.join(folder(), "compositions", "set-2.html"), "utf8")).toContain('src="refs/library/devlog/set.mp4"');

    // The sound is cut at those seconds on every track: the voice on A1, the bed on A2.
    const clip = (id: string) => done.audio.clips.find((c) => c.id === id)!;
    near(clip("set-2").duration, a!.seconds, 0.002);
    expect(clip("set-2-2")).toMatchObject({ wordsOf: "set-2", track: 1 });
    // The voice says whose it is in the detail, so the studio colours its words by that recording's speakers and not by a guess from the file's name.
    expect(clip("set-2")).toMatchObject({ recording: "devlog/set.mp4" });
    expect(clip("set-2-2")).toMatchObject({ recording: "devlog/set.mp4" });
    near(clip("set-2-2").start, b!.start, 0.002);
    near(clip("set-2-2").mediaStart, b!.head, 0.002);
    const bed = done.audio.clips.filter((c) => c.track === 2).sort((p, q) => p.start - q.start);
    expect(bed).toHaveLength(2);
    near(bed[0]!.duration, a!.seconds, 0.002);
    near(bed[1]!.start, b!.start, 0.002);
    near(bed[1]!.mediaStart, b!.head, 0.002);
    expect(done.audio.clips.find((c) => c.track === 2 && c.mediaStart === 0)?.fadeOut).toBe(0.01);
    // The pieces of the voice keep saying whose it is.
    expect(await readFile(path.join(folder(), "index.html"), "utf8")).toMatch(/id="set-2-2"[^>]*data-hs-recording="devlog\/set\.mp4"|data-hs-recording="devlog\/set\.mp4"[^>]*id="set-2-2"/);

    // What was held to the words after the cut moved up with them: "seven." plays 0.05 s before "six" would have ended.
    const say = cueOf(done, "say");
    expect(say.anchor).toMatchObject({ word: "set-2:w6", flag: null });
    near(say.anchor!.at, 3.2 - removed, 0.03);
    // A cue held to a cut word sits at the join, flagged.
    expect(cueOf(done, "gone").anchor).toMatchObject({ word: "set-2:w4", flag: "cut" });
    near(cueOf(done, "gone").anchor!.at, a!.seconds, 0.03);
    // A word of the voice is still a word where it plays: "seven." is 3.2 s of the recording, now at 3.2 − what was cut.
    const brief = (await call("GET", "/api/compositions/devlog/timeline")).json() as { voices: { words: { text: string; start: number }[] }[] };
    near(brief.voices.flatMap((v) => v.words).find((w) => w.text === "seven.")!.start, 3.2 - removed, 0.03);

    // One Undo puts back every file as it was.
    const back = await undo();
    expect(shape(back)).toEqual(shape(before));
    expect(sounds(back)).toEqual(sounds(before));
  });

  it("is one change in the log and one Undo, whatever the runs: a second run in the same call cuts with the first", async () => {
    await dropped("set.mp4");
    await dropped("capture.mp4");
    const d = await built();
    const log = await edits();
    const atRest = await files();
    // "two" (0.4–0.7) and "six" (2.8–3.1), both in the one change, the second said first and the first as a run of one.
    const done = await ok("POST", "/api/compositions/devlog/audio/clips/set-2/cut", { runs: [{ from: "set-2:w5" }, { from: "set-2:w1" }] });
    expect(await edits()).toBe(log + 1);
    const pieces = leaves(done).filter((s) => s.recording === "devlog/set.mp4");
    expect(pieces).toHaveLength(3);
    for (const p of pieces) onFrame(p.seconds);
    // Each took about 0.4 s (a word and a pause), so the set and then the capture close up by both.
    const tail = leaves(done).find((s) => s.slot === "capture")!;
    near(tail.start, 6 - 0.8, 0.1);
    // Each piece starts where the last ends, in the recording less what was cut before it, picture and sound alike.
    const voice = done.audio.clips.filter((c) => c.track === 1).sort((p, q) => p.start - q.start);
    expect(voice).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      near(voice[i]!.start, pieces[i]!.start, 0.002);
      near(voice[i]!.mediaStart, pieces[i]!.head, 0.002);
      // The voice file runs a hair past the picture: the last piece of it is not compared.
      if (i < 2) near(voice[i]!.duration, pieces[i]!.seconds, 0.002);
    }
    const labels = JSON.stringify((await call("GET", "/api/compositions/devlog/undo")).json());
    expect(labels).toContain("(picture and sound)");

    const back = await undo();
    expect(shape(back)).toEqual(shape(d));
    expect(sounds(back)).toEqual(sounds(d));
    expect(await files()).toEqual(atRest);
    // Redo brings the whole cut back.
    const again = (await ok("POST", "/api/compositions/devlog/redo")) as unknown as { composition: CompositionDetail };
    expect(shape(again.composition)).toEqual(shape(done));
  });

  it("adopts a voice put on before its clip said whose it was, when its file is named for a recording the scene plays and is in step", async () => {
    await dropped("set.mp4");
    await dropped("capture.mp4");
    await built();
    const index = path.join(folder(), "index.html");
    await writeFile(index, (await readFile(index, "utf8")).replace(/ data-hs-recording="[^"]*"/, ""));
    const done = await ok("POST", "/api/compositions/devlog/audio/clips/set-2/cut", { from: "set-2:w4", to: "set-2:w5" });
    expect(leaves(done).map((s) => s.slot)).toEqual(["set", "set-2", "capture"]);
    expect((await readFile(index, "utf8")).match(/data-hs-recording="devlog\/set\.mp4"/g)).toHaveLength(2);
  });

  it("takes only the sound with `soundOnly`, the picture staying where it is", async () => {
    await dropped("set.mp4");
    await dropped("capture.mp4");
    const d = await built();
    const done = await ok("POST", "/api/compositions/devlog/audio/clips/set-2/cut", { from: "set-2:w4", to: "set-2:w5", soundOnly: true });
    expect(shape(done)).toEqual(shape(d));
    expect(done.audio.clips.filter((c) => c.track === 1).map((c) => c.id)).toEqual(["set-2", "set-2-2"]);
    // The bed is untouched too: a sound-only cut moves only the voice clips after it, as before.
    expect(done.audio.clips.filter((c) => c.track === 2)).toHaveLength(1);
    expect(JSON.stringify((await call("GET", "/api/compositions/devlog/undo")).json())).toContain("(sound only)");
  });
});

describe("a voice out of step with its scene", () => {
  it("is refused, 409, saying by how much, and nothing is written; `soundOnly` cuts it all the same", async () => {
    await dropped("set.mp4");
    await dropped("capture.mp4");
    await built();
    const moved = await ok("PATCH", "/api/compositions/devlog/audio/clips/set-2", { start: 0.5 });
    const log = await edits();
    const refused = await call("POST", "/api/compositions/devlog/audio/clips/set-2/cut", { from: "set-2:w4", to: "set-2:w5" });
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ message: string }>().message).toMatch(/out of step with set by 0\.5 s/);
    expect(refused.json<{ message: string }>().message).toContain("soundOnly");
    expect(await edits()).toBe(log);
    expect(shape((await ok("GET", "/api/compositions/devlog")))).toEqual(shape(moved));
    const sound = await ok("POST", "/api/compositions/devlog/audio/clips/set-2/cut", { from: "set-2:w4", to: "set-2:w5", soundOnly: true });
    expect(shape(sound)).toEqual(shape(moved));
    expect(sound.audio.clips.filter((c) => c.track === 1)).toHaveLength(2);
  });

  it("is refused when the scene it is over plays another recording, and a voice that names none is cut as it always was", async () => {
    await dropped("set.mp4");
    await dropped("capture.mp4");
    await built();
    const index = path.join(folder(), "index.html");
    await writeFile(index, (await readFile(index, "utf8")).replace('data-hs-recording="devlog/set.mp4"', 'data-hs-recording="devlog/capture.mp4"'));
    const refused = await call("POST", "/api/compositions/devlog/audio/clips/set-2/cut", { from: "set-2:w4" });
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ message: string }>().message).toMatch(/set plays devlog\/set.mp4, not devlog\/capture.mp4/);

    // A voice dropped in as a file says no recording: the sound alone, as before.
    await ok("POST", "/api/compositions", { name: "plain", shots: [], width: 320, height: 180 });
    await ok("PATCH", "/api/compositions/plain/audio/tracks/1", { voice: true });
    await ok("POST", "/api/compositions/plain/audio/files?name=voice.wav&track=1&start=0", await readFile(path.join(media, "bed.wav")), { "content-type": "audio/wav" });
    for (let i = 0; i < 200; i++) {
      if ((await ok("GET", "/api/compositions/plain")).audio.files[0]?.transcript.state === "done") break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const plain = await ok("POST", "/api/compositions/plain/audio/clips/voice/cut", { from: "w3", to: "w4" });
    expect(plain.audio.clips.map((c) => c.id)).toEqual(["voice", "voice-2"]);
  });

  it("is a 400 with no words to cut, and for words that aren't there", async () => {
    await dropped("set.mp4");
    await dropped("capture.mp4");
    await built();
    expect((await call("POST", "/api/compositions/devlog/audio/clips/set-2/cut", {})).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/devlog/audio/clips/set-2/cut", { from: "set-2:w99" })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/devlog/audio/clips/set-2/cut", { from: "set-2:w5", to: "set-2:w4" })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/devlog/audio/clips/set-2/cut", { runs: [] })).statusCode).toBe(400);
  });
});

describe("`cut_words` as a tool", () => {
  const injectFetch: FetchLike = async (url, init) => {
    const res = await engine.app.inject({ method: (init?.method ?? "GET") as "GET" | "POST", url: new URL(url).pathname, headers: Object.fromEntries(new Headers(init?.headers).entries()), payload: init?.body as string | undefined });
    const headers = new Headers();
    for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, String(value));
    return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers });
  };
  async function tool(name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; text: string }> {
    const c = new Client({ name: "test", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL("http://localhost:80/mcp/compose"), { fetch: injectFetch }));
    try {
      const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
      return { isError: r.isError, text: r.content[0]!.text };
    } finally {
      await c.close();
    }
  }

  it("gives the same cut as the route, runs and all, one Undo; `add_recording` takes a span", async () => {
    await dropped("set.mp4");
    await dropped("capture.mp4");
    await built("by-route");
    await built("by-tool");
    const route = await ok("POST", "/api/compositions/by-route/audio/clips/set-2/cut", { runs: [{ from: "set-2:w1" }, { from: "set-2:w4", to: "set-2:w5" }] });
    const said = await tool("cut_words", { name: "by-tool", id: "set-2", runs: [{ from: "set-2:w1" }, { from: "set-2:w4", to: "set-2:w5" }] });
    expect(said.isError ?? false, said.text).toBe(false);
    const made = JSON.parse(said.text) as CompositionDetail;
    expect(shape(made)).toEqual(shape(route));
    expect(sounds(made)).toEqual(sounds(route));
    expect(leaves(made).filter((s) => s.recording === "devlog/set.mp4").length).toBeGreaterThan(2);
    expect(await edits("by-tool")).toBe(await edits("by-route"));

    // `soundOnly` through the tool leaves the picture.
    const before = shape(made);
    const sound = JSON.parse((await tool("cut_words", { name: "by-tool", id: "set-2", from: "set-2:w6", soundOnly: true })).text) as CompositionDetail;
    expect(shape(sound)).toEqual(before);

    // A span on `add_recording`.
    await ok("POST", "/api/compositions", { name: "bits", shots: [], width: 320, height: 180 });
    const bit = JSON.parse((await tool("add_recording", { name: "bits", recording: "devlog/set.mp4", span: { from: 2, to: 3.6 } })).text) as CompositionDetail;
    expect(shape(bit).map((s) => [s.start, s.seconds, s.head])).toEqual([[0, 1.6, 2]]);
  });
});

describe("planning a word cut", () => {
  const transcript = (over: Partial<Transcript> = {}): Transcript => ({
    file: "set.m4a",
    engine: "parakeet",
    model: "m",
    seconds: 6,
    words: WORDS.map((w) => ({ ...w, confidence: null })),
    silences: [],
    quiets: [
      { start: 0.3, end: 0.4 },
      { start: 0.7, end: 0.8 },
      { start: 1.1, end: 2.0 },
      { start: 2.3, end: 2.4 },
      { start: 2.7, end: 2.8 },
      { start: 3.1, end: 3.2 },
    ],
    madeAt: "",
    ...over,
  });
  const whole = [{ id: "set-2", start: 0, duration: 6, from: 0 }];
  const scene = [{ slot: "set", recording: "devlog/set.mp4", start: 0, seconds: 6, head: 0, rate: 1 }];
  const mine = { id: "set-2", recording: "devlog/set.mp4", adopted: false };

  it("puts a run inside one piece on frames, between the middles of the quiet either side", () => {
    const plan = planWordCut(transcript(), whole, [{ from: "set-2:w4", to: "w5" }], scene, mine, false);
    expect(plan.picture).toBe("follows");
    expect(plan.fileSpans).toEqual([{ start: 2.35, end: 3.15 }]);
    expect(plan.spans).toEqual([{ start: 2.333, end: 3.167 }]);
    expect(plan.words).toBe("five six");
  });

  it("makes one run of runs that touch, and takes them last first", () => {
    const plan = planWordCut(transcript(), whole, [{ from: "w5" }, { from: "w1" }, { from: "w2", to: "w2" }], scene, mine, false);
    expect(plan.runs).toEqual([{ first: 1, last: 2 }, { first: 5, last: 5 }]);
    expect(plan.spans.map((s) => s.start)).toEqual([...plan.spans.map((s) => s.start)].sort((a, b) => b - a));
    expect(plan.spans).toHaveLength(2);
  });

  it("takes a run across a join as one span, where a cut left two pieces that meet", () => {
    // "five six" cut already: the first piece plays the file to 2.35 s, the second from 3.15 s, butted at 2.35 s of the cut.
    const pieces = [{ id: "set-2", start: 0, duration: 2.35, from: 0 }, { id: "set-2-2", start: 2.35, duration: 2.85, from: 3.15 }];
    const moved = [{ slot: "set-a", recording: "devlog/set.mp4", start: 0, seconds: 2.35, head: 0, rate: 1 }, { slot: "set-b", recording: "devlog/set.mp4", start: 2.35, seconds: 2.85, head: 3.15, rate: 1 }];
    const plan = planWordCut(transcript(), pieces, [{ from: "w3", to: "w6" }], moved, mine, false);
    expect(plan.picture).toBe("follows");
    // From the middle of the long pause (1.55) to the piece's end (3.5 s is where "seven." ends; 6 is its file end): the cut's own seconds, as one span.
    expect(plan.spans).toHaveLength(1);
    expect(plan.fileSpans).toHaveLength(1);
  });

  it("refuses a word that is cut already, and a word or an order that isn't one", () => {
    const pieces = [{ id: "set-2", start: 0, duration: 2.35, from: 0 }, { id: "set-2-2", start: 2.35, duration: 2.85, from: 3.15 }];
    expect(() => planWordCut(transcript(), pieces, [{ from: "w4" }], scene, mine, false)).toThrow(/doesn't play/);
    expect(() => planWordCut(transcript(), whole, [{ from: "w9" }], scene, mine, false)).toThrow(/no word/);
    expect(() => planWordCut(transcript(), whole, [{ from: "w5", to: "w4" }], scene, mine, false)).toThrow(/at or after/);
  });

  it("says why the picture can't follow, and is the sound alone when asked or when the voice names no recording", () => {
    const out = planWordCut(transcript(), whole, [{ from: "w4" }], [{ ...scene[0]!, start: 0.5 }], mine, false);
    expect(out.picture).toMatchObject({ refused: expect.stringMatching(/set-2's voice is out of step with set by 0\.5 s/) });
    expect(planWordCut(transcript(), whole, [{ from: "w4" }], [{ ...scene[0]!, rate: 2 }], mine, false).picture).toMatchObject({ refused: expect.stringMatching(/at 2×/) });
    expect(planWordCut(transcript(), whole, [{ from: "w4" }], [{ ...scene[0]!, recording: "devlog/other.mp4" }], mine, false).picture).toMatchObject({ refused: expect.stringMatching(/not devlog\/set\.mp4/) });
    expect(planWordCut(transcript(), whole, [{ from: "w4" }], [{ ...scene[0]!, seconds: 2.5 }], mine, false).picture).toMatchObject({ refused: expect.stringMatching(/doesn't play all/) });
    expect(planWordCut(transcript(), whole, [{ from: "w4" }], [{ ...scene[0]!, start: 0.5 }], mine, true).picture).toBe("voice-only");
    expect(planWordCut(transcript(), whole, [{ from: "w4" }], scene, { id: "set-2", recording: null, adopted: false }, false).picture).toBe("voice-only");
    // A guess from the file's name that isn't in step is no link at all.
    expect(planWordCut(transcript(), whole, [{ from: "w4" }], [{ ...scene[0]!, start: 0.5 }], { ...mine, adopted: true }, false).picture).toBe("voice-only");
    // Half a frame either way is in step.
    expect(planWordCut(transcript(), whole, [{ from: "w4" }], [{ ...scene[0]!, start: 0.015 }], mine, false).picture).toBe("follows");
  });

  it("finds the recording a voice file is named for among the scenes that play them", () => {
    const plays = [{ slot: "a", recording: "devlog/Set GP.mp4", start: 0, seconds: 1, head: 0, rate: 1 }, { slot: "b", recording: "devlog/capture.mp4", start: 1, seconds: 1, head: 0, rate: 1 }];
    expect(recordingNamedFor("set-gp.m4a", plays)).toBe("devlog/Set GP.mp4");
    expect(recordingNamedFor("set-gp-2.m4a", plays)).toBe("devlog/Set GP.mp4");
    expect(recordingNamedFor("voice.wav", plays)).toBeNull();
  });
});

describe("the Script's moments of a cut recording", () => {
  it("are found in the piece of the recording that plays them, as a shot's are: pieces of one recording are one footage", () => {
    const moments = [{ id: "x#1", kind: "action" as const, at: 4, text: "he says it" }];
    const held = new Moments(new Map([["a", { shot: null, recording: "devlog/set.mp4", moments }], ["a-2", { shot: null, recording: "devlog/set.mp4", moments }], ["other", { shot: null, recording: "devlog/capture.mp4", moments }]]));
    // The first piece plays 0–2 s of the recording, the second from 3 s; "other" plays another recording's own 4 s.
    const scenes = [
      { slot: "a", start: 0, seconds: 2, head: 0, rate: 1 },
      { slot: "a-2", start: 2, seconds: 3, head: 3, rate: 1 },
      { slot: "other", start: 5, seconds: 5, head: 0, rate: 1 },
    ];
    expect(held.land("a/x#1", "start", 0, scenes)).toEqual({ slot: "a-2", offset: 1, text: "he says it", flag: null, heard: { start: 4, end: 4 } });
  });
});
