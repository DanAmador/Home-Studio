import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudioClip, CompositionDetail } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { soundPlay } from "@homestudio/contract/sound";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * The two halves of a split clip are two clips (editor-by-hand 823): each deletes, moves and trims by itself with its own half
 * of the sound, under the name the page chose for it; the first keeps the title, the comments and the slot. A sound splits alone.
 * An edit split before this keeps its block: `old-split-block.json` is what the engine wrote then for the same two recordings.
 */

const LIMIT = 120_000;
const EDIT = "/api/compositions/edit";
let engine: Engine;
let store: string;
const media = new Map<string, Buffer>();

beforeAll(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "homestudio-split-apart-"));
  for (const [file, seconds] of [["first.mp4", 3], ["second.mp4", 4]] as const) {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=green:size=160x90:rate=30:duration=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(dir, file)]);
  }
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=110:duration=10", "-ac", "1", path.join(dir, "music.wav")]);
  for (const file of ["first.mp4", "second.mp4", "music.wav"]) media.set(file, await readFile(path.join(dir, file)));
  await rm(dir, { recursive: true });
}, LIMIT);

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "none", words: [{ id: "w0", text: "One", start: 0.4, end: 0.7 }, { id: "w1", text: "three", start: 2.6, end: 2.9 }] }) });
  await ok("POST", "/api/compositions", { name: "edit", shots: [], width: 160, height: 90 });
  for (const file of ["first.mp4", "second.mp4"]) {
    await ok("POST", `/api/library/recordings?folder=clips&name=${file}`, media.get(file), { "content-type": "video/mp4" });
    await ok("POST", `${EDIT}/recordings`, { recording: `clips/${file}` });
  }
}, LIMIT);

afterEach(async () => {
  vi.unstubAllEnvs();
  await engine.close();
}, LIMIT);

const send = (method: "GET" | "PUT" | "POST" | "DELETE", url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
const ok = async <T = CompositionDetail>(...call: Parameters<typeof send>) => {
  const res = await send(...call);
  expect(res.statusCode, `${call[0]} ${call[1]}: ${res.body}`).toBeLessThan(300);
  return res.json() as T;
};
const undo = async () => (await ok<{ composition: CompositionDetail }>("POST", `${EDIT}/undo`)).composition;
const file = (name: string) => path.join(store, "compositions/edit", name);

const clips = (d: CompositionDetail) => placedLeaves(d.shotsInOrder).map((l) => [l.slot, l.start, l.start + l.seconds]);
const soundOf = (d: CompositionDetail, clip: string): AudioClip => {
  const own = d.audio.clips.filter((c) => c.clip === clip);
  expect(own, `sounds of ${clip}`).toHaveLength(1);
  return own[0]!;
};
/** The clip and its one sound start together, end together (a sound's file runs a few ms past its video) and play the same second of the recording. */
function expectInStep(d: CompositionDetail, slot: string): void {
  const clip = placedLeaves(d.shotsInOrder).find((l) => l.slot === slot)!;
  const sound = soundOf(d, slot);
  expect(sound.start).toBeCloseTo(clip.start, 2);
  expect(Math.abs(sound.duration - clip.seconds)).toBeLessThan(0.03);
  expect(sound.rate ?? 1).toBe(clip.rate ?? 1);
  expect((sound.fileFrom ?? 0) + soundPlay(sound).second(clip.start)).toBeCloseTo(clip.head, 2);
}

describe("a clip split under names the page chose", () => {
  for (const [rate, seconds, at] of [[1, 4, 1.5], [2, 2, 0.5]] as const) {
    it(`leaves the first half as it was when the second is deleted, at ${rate}x`, async () => {
      if (rate !== 1) await ok("PUT", `${EDIT}/scenes/second/speed`, { rate });
      await ok("POST", `${EDIT}/comments`, { words: "Tighter", start: 3.2, element: { slot: "second", id: "second" } });
      const whole = await ok("PUT", `${EDIT}/scenes/second/copy`, { title: "Green" });
      const notes = await ok<unknown>("GET", `${EDIT}/comments`);
      const sound = soundOf(whole, "second");

      const split = await ok("POST", `${EDIT}/scenes/second/split`, { at, next: "later", nextSounds: { [sound.id]: "later-voice" } });
      expect(clips(split)).toEqual([["first", 0, 3], ["second", 3, 3 + at], ["later", 3 + at, 3 + seconds]]);
      expect(split.shotsInOrder.map((s) => s.scenes)).toEqual([undefined, undefined, undefined]);
      expect(soundOf(split, "second").id).toBe(sound.id);
      expect(soundOf(split, "later").id).toBe("later-voice");
      expectInStep(split, "second");
      expectInStep(split, "later");

      const left = await ok("DELETE", `${EDIT}/shots/later`);
      expect(clips(left)).toEqual([["first", 0, 3], ["second", 3, 3 + at]]);
      expect(left.shotsInOrder[1]).toEqual(split.shotsInOrder[1]);
      expect(left.audio.clips).toEqual(split.audio.clips.filter((c) => c.id !== "later-voice"));
      expect(await readFile(file("index.html"), "utf8")).toMatch(/<div(?=[^>]*data-clip-title="Green")[^>]* id="second"/);
      expect(await ok<unknown>("GET", `${EDIT}/comments`)).toEqual(notes);

      // One Undo for the delete, one for the split.
      expect(clips(await undo())).toEqual(clips(split));
      const back = await undo();
      expect(clips(back)).toEqual(clips(whole));
      expect(back.audio.clips).toEqual(whole.audio.clips);
    }, LIMIT);
  }

  it("is refused with nothing changed when a name is taken or can't be one", async () => {
    const whole = await ok("GET", EDIT);
    const was = await readFile(file("index.html"), "utf8");
    const sound = soundOf(whole, "second").id;
    for (const [names, status] of [[{ next: "first" }, 409], [{ next: sound }, 409], [{ next: "No/Name" }, 400], [{ nextSounds: { [sound]: soundOf(whole, "first").id } }, 409], [{ next: "same", nextSounds: { [sound]: "same" } }, 409]] as const) {
      const res = await send("POST", `${EDIT}/scenes/second/split`, { at: 1, ...names });
      expect(res.statusCode, `${JSON.stringify(names)}: ${res.body}`).toBe(status);
      expect(await readFile(file("index.html"), "utf8")).toBe(was);
    }
  }, LIMIT);

  it("cuts the sound of an edit made before sounds were linked", async () => {
    const index = file("index.html");
    await writeFile(index, (await readFile(index, "utf8")).replace(/ data-hs-clip="[^"]*"/g, ""));
    const split = await ok("POST", `${EDIT}/scenes/second/split`, { at: 1.5, next: "later" });
    for (const slot of ["first", "second", "later"]) expectInStep(split, slot);
  }, LIMIT);
});

describe("a sound split by itself", () => {
  it("plays on over the cut without a gap, and nothing else moves", async () => {
    const d = await ok("POST", `${EDIT}/audio/files?name=music.wav&track=2&start=0`, media.get("music.wav"), { "content-type": "audio/wav" });
    const music = d.audio.clips.find((c) => c.file === "music.wav")!;
    const split = await ok("POST", `${EDIT}/audio/clips/${music.id}/split`, { at: 2.5, next: "music-later" });
    const [a, b] = split.audio.clips.filter((c) => c.file === "music.wav").sort((x, y) => x.start - y.start) as [AudioClip, AudioClip];
    expect([a.id, a.start, a.duration, a.mediaStart]).toEqual([music.id, 0, 2.5, music.mediaStart]);
    expect([b.id, b.start, b.duration, b.mediaStart]).toEqual(["music-later", 2.5, music.duration - 2.5, music.mediaStart + 2.5]);
    expect([a.fadeOut, b.fadeIn]).toEqual([0, 0]);
    expect([b.track, b.volume]).toEqual([a.track, a.volume]);
    expect(clips(split)).toEqual(clips(d));
    expect(split.audio.clips.filter((c) => c.file !== "music.wav")).toEqual(d.audio.clips.filter((c) => c.file !== "music.wav"));

    expect((await send("POST", `${EDIT}/audio/clips/${music.id}/split`, { at: 1, next: "music-later" })).statusCode).toBe(409);
    expect((await send("POST", `${EDIT}/audio/clips/${music.id}/split`, { at: 6 })).statusCode).toBe(400);
    expect((await undo()).audio.clips).toEqual(d.audio.clips);
  }, LIMIT);

  it("keeps both pieces of a clip's own sound with the clip when it moves and is trimmed", async () => {
    const d = await ok("GET", EDIT);
    await ok("POST", `${EDIT}/audio/clips/${soundOf(d, "second").id}/split`, { at: 5, next: "second-late" });
    const pieces = (x: CompositionDetail) => x.audio.clips.filter((c) => c.clip === "second").map((c) => [Number(c.start.toFixed(1)), Number(c.duration.toFixed(1))]).sort((x, y) => x[0]! - y[0]!);
    expect(pieces(await ok("POST", `${EDIT}/shots/second/move`, { to: 0 }))).toEqual([[0, 2], [2, 2]]);
    expect(pieces(await ok("PUT", `${EDIT}/scenes/second/head`, { head: 1 }))).toEqual([[0, 1], [1, 2]]);
    expect(pieces(await ok("PUT", `${EDIT}/scenes/second/length`, { seconds: 2 }))).toEqual([[0, 1], [1, 1]]);
  }, LIMIT);
});

describe("an edit split before this", () => {
  it("keeps its block as it is, and Ungroup still opens it", async () => {
    const old = JSON.parse(await readFile(path.join(import.meta.dirname, "old-split-block.json"), "utf8")) as Record<string, string>;
    for (const [name, text] of Object.entries(old)) {
      await mkdir(path.dirname(file(name)), { recursive: true });
      await writeFile(file(name), text);
    }
    const d = await ok("GET", EDIT);
    expect(d.shotsInOrder.map((s) => [s.slot, s.scenes?.map((x) => x.slot)])).toEqual([["first", undefined], ["second", ["second-a", "second-b"]]]);
    expect(clips(d)).toEqual([["first", 0, 3], ["second-a", 3, 4.5], ["second-b", 4.5, 7]]);
    expect(soundOf(d, "second")).toMatchObject({ id: "second-2", start: 3 });
    // Opened, and another clip edited: the block's own files are as they were.
    await ok("PUT", `${EDIT}/scenes/first/copy`, { title: "Red" });
    for (const name of Object.keys(old).filter((n) => n.startsWith("compositions/"))) expect(await readFile(file(name), "utf8"), name).toBe(old[name]);

    const opened = await ok("POST", `${EDIT}/scenes/second/ungroup`);
    expect(clips(opened)).toEqual(clips(d));
    expect(opened.shotsInOrder.map((s) => s.scenes)).toEqual([undefined, undefined, undefined]);
  }, LIMIT);
});
