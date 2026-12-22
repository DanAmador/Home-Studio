import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, Transcript } from "@homestudio/contract/api";
import type { EditEntry } from "../src/compositions/edits";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * The word editor (HomeStudio#73): a voice's words corrected, retimed, hidden from the captions and cut
 * out of the audio. The owner's corrections and retimes are kept apart from what Parakeet made, as the
 * composition's own edits, so one undo takes a word edit back with all that followed from it; transcribing
 * again keeps them on the words they were made on. A cut runs from the middle of the quiet before the
 * first word to the middle of the quiet after the last. Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let sounds: string;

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
let words = WORDS;

beforeAll(async () => {
  sounds = path.join(path.dirname(await makeStore()), "sounds");
  await mkdir(sounds, { recursive: true });
  const gate = "if(lt(t,1.2),lt(mod(t,0.4),0.3),if(between(t,2,3.6),lt(mod(t-2,0.4),0.3),0))";
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=5:c=pink:a=0.5:r=48000", "-af", `asetnsamples=480,volume='${gate}':eval=frame`, "-ac", "1", path.join(sounds, "voice.wav")]);
});

beforeEach(async () => {
  words = WORDS;
  const made = await makeProducer();
  const dir = path.join(made.shots, "long");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 150 })));
  await writeFile(path.join(dir, "clip.mp4"), "0123456789");
  await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 150 }, (_, frame) => ({ frame }))));
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words }) });
});

afterEach(async () => {
  await engine.close();
});

type Method = "GET" | "PUT" | "POST" | "PATCH" | "DELETE";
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
const undo = async () => ((await ok("POST", "/api/compositions/mix/undo")) as unknown as { composition: CompositionDetail }).composition;
const transcript = async () => (await call("GET", "/api/compositions/mix/audio/files/voice.wav/transcript")).json() as Transcript;
const word = (t: Transcript, id: string) => t.words.find((w) => w.id === id)!;
const edit = (id: string, body: Record<string, unknown>) => ok("PATCH", `/api/compositions/mix/audio/files/voice.wav/transcript/words/${id}`, body);
const scene = (d: CompositionDetail, i: number) => d.shotsInOrder[i]!;
/** The composition's edit log, oldest first. */
const logged = async () => (await readFile(path.join(store, "compositions/mix/edits.jsonl"), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as EditEntry);

async function transcribed(): Promise<CompositionDetail> {
  for (let i = 0; i < 200; i++) {
    const d = await ok("GET", "/api/compositions/mix");
    const state = d.audio.files.find((f) => f.file === "voice.wav")?.transcript.state;
    if (state === "done") return d;
    if (state === "failed") throw new Error("The transcript failed.");
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("The transcript never settled.");
}

/** Three 5 s scenes of the long shot, and the voice on A1 from 4 s: "Four" at 6 s, "seven." ending at 7.5 s. */
async function cut(): Promise<CompositionDetail> {
  await ok("POST", "/api/compositions", { name: "mix", shots: [{ producer: "t", shot: "long" }, { producer: "t", shot: "long" }, { producer: "t", shot: "long" }] });
  await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { voice: true });
  await ok("POST", "/api/compositions/mix/audio/files?name=voice.wav&track=1&start=4", await readFile(path.join(sounds, "voice.wav")), { "content-type": "audio/wav" });
  return transcribed();
}

describe("correcting a word", () => {
  it("changes its text and nothing else: its times and what holds to it stay, the captions show it, and undo takes it back", async () => {
    const d = await cut();
    await ok("PUT", "/api/compositions/mix/anchors", { slot: scene(d, 1).slot, word: "voice:w1" });
    const before = word(await transcript(), "w1");
    const corrected = await edit("w1", { text: "too" });
    const w = word(await transcript(), "w1");
    expect(w).toMatchObject({ text: "too", heard: "two", start: before.start, end: before.end });
    near(scene(corrected, 1).start, 4.4);
    expect(scene(corrected, 1).anchor).toMatchObject({ text: "too", flag: null });
    expect(corrected.captions!.groups[0]!.text).toBe("One too three.");
    // What Parakeet made is kept as it came; the owner's edit is the composition's, in its edit log.
    expect(JSON.parse(await readFile(path.join(store, "compositions/mix/audio/voice.wav.transcript.json"), "utf8")).words[1].text).toBe("two");
    expect((await logged()).at(-1)!.files).toContain("words/voice.wav.json");

    const back = await undo();
    expect(word(await transcript(), "w1")).toMatchObject({ text: "two" });
    expect(word(await transcript(), "w1").heard).toBeUndefined();
    expect(back.captions!.groups[0]!.text).toBe("One two three.");
  });

  it("is taken off by Parakeet's own text again, and refuses an empty word", async () => {
    await cut();
    await edit("w1", { text: "too" });
    await edit("w1", { text: "two" });
    expect(word(await transcript(), "w1").heard).toBeUndefined();
    expect((await call("PATCH", "/api/compositions/mix/audio/files/voice.wav/transcript/words/w1", { text: "  " })).statusCode).toBe(400);
  });
});

describe("retiming a word", () => {
  it("moves what holds to it, and undo puts the word back with what followed", async () => {
    const d = await cut();
    await ok("PUT", "/api/compositions/mix/anchors", { slot: scene(d, 1).slot, word: "voice:w4" });
    const before = word(await transcript(), "w4");
    const retimed = await edit("w4", { start: 2.5 });
    expect(word(await transcript(), "w4")).toMatchObject({ start: 2.5, end: before.end, retimed: true });
    near(scene(retimed, 1).start, 6.5);
    // What Parakeet made is kept as it came.
    expect(JSON.parse(await readFile(path.join(store, "compositions/mix/audio/voice.wav.transcript.json"), "utf8")).words[4].start).toBe(before.start);
    const back = await undo();
    expect(word(await transcript(), "w4")).toMatchObject({ start: before.start });
    expect(word(await transcript(), "w4").retimed).toBeUndefined();
    near(scene(back, 1).start, 6.4);
  });
});

describe("cutting words", () => {
  it("runs from the middle of the quiet before the first to the middle of the quiet after the last, and closes up", async () => {
    await cut();
    // The transcript keeps the short quiets as well as the pauses: 0.3–0.4 s between "One" and "two".
    const quiets = (await transcript()).quiets;
    expect(quiets.some((q) => Math.abs(q.start - 0.3) < 0.02 && Math.abs(q.end - 0.4) < 0.02)).toBe(true);
    // The gate in the fixture above shuts at 1.11 s (measured on the 48 kHz file), not at the nominal 1.1 s of "three.";
    // the 16 kHz decode reads that edge one 10 ms frame late, at 1.12 s, as the frame holding its tail is not yet quiet.
    expect(quiets.some((q) => Math.abs(q.start - 1.11) < 0.02 && Math.abs(q.end - 2) < 0.02)).toBe(true);
    // "two three." stumbled: cut from 0.35 s (between "One" and "two") to 1.55 s (the middle of the pause after "three.").
    const done = await ok("POST", "/api/compositions/mix/audio/clips/voice/cut", { from: "voice:w1", to: "voice:w2" });
    const [first, second] = done.audio.clips.filter((c) => c.track === 1);
    near(first!.duration, 0.35, 0.02);
    expect(first!.fadeOut).toBe(0.01);
    near(second!.start, 4.35, 0.02);
    near(second!.mediaStart, 1.55, 0.02);
    expect(second!.fadeIn).toBe(0.01);
    // "Four" now plays 0.45 s after the join; the captions lose the cut words.
    expect(done.captions!.groups.flatMap((g) => g.words)).toEqual(["voice:w0", "voice:w3", "voice:w4", "voice:w5", "voice:w6"]);
    const back = await undo();
    expect(back.audio.clips.filter((c) => c.track === 1).map((c) => c.id)).toEqual(["voice"]);
  });
});

describe("cutting several runs of words", () => {
  it("cuts a voice that is no recording's, run by run, as one change: one undo, and what the runs touch is cut once", async () => {
    await cut();
    const log = (await logged()).length;
    // "two" and "six" as two runs, then "six seven." again (the overlap makes one run with it) in the same call.
    const done = await ok("POST", "/api/compositions/mix/audio/clips/voice/cut", { runs: [{ from: "voice:w1" }, { from: "w5" }, { from: "w5", to: "w6" }] });
    expect((await logged()).length).toBe(log + 1);
    const clips = done.audio.clips.filter((c) => c.track === 1);
    // "two" is 0.35–0.75 s of the file; "six seven." is 2.75 s to the end of the clip, which leaves no third piece.
    expect(clips.map((c) => c.id)).toEqual(["voice", "voice-2"]);
    near(clips[0]!.duration, 0.35, 0.02);
    near(clips[1]!.mediaStart, 0.75, 0.02);
    near(clips[1]!.start, 4.35, 0.02);
    near(clips[1]!.duration, 2, 0.03);
    expect(done.captions!.groups.flatMap((g) => g.words)).toEqual(["voice:w0", "voice:w2", "voice:w3", "voice:w4"]);
    const back = await undo();
    expect(back.audio.clips.filter((c) => c.track === 1).map((c) => c.id)).toEqual(["voice"]);
  });

  it("is refused when it names no words, an empty list of runs, or a word that isn't there; `soundOnly` is the same cut for a voice that is no recording's", async () => {
    await cut();
    expect((await call("POST", "/api/compositions/mix/audio/clips/voice/cut", {})).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/mix/audio/clips/voice/cut", { runs: [{ from: "w1" }, { from: "w42" }] })).statusCode).toBe(400);
    const done = await ok("POST", "/api/compositions/mix/audio/clips/voice/cut", { from: "w1", soundOnly: true });
    expect(done.audio.clips.filter((c) => c.track === 1)).toHaveLength(2);
  });
});

describe("transcribing again", () => {
  it("keeps the owner's edits on the words they were made on, and says which it couldn't find", async () => {
    await cut();
    await edit("w1", { text: "too" });
    await edit("w5", { text: "sicks" });
    await edit("w4", { start: 2.45 });
    // Parakeet misses "five" this time: the words after it come back a number earlier.
    words = WORDS.filter((w) => w.id !== "w4").map((w, i) => ({ ...w, id: `w${i}` }));
    await ok("POST", "/api/compositions/mix/audio/files/voice.wav/transcript");
    await transcribed();
    const t = await transcript();
    expect(word(t, "w1")).toMatchObject({ text: "too", heard: "two" });
    // "six" is w4 now.
    expect(word(t, "w4")).toMatchObject({ text: "sicks", heard: "six" });
    expect(t.lost).toEqual([expect.objectContaining({ text: "five", edit: { start: 2.45 } })]);
    expect(existsSync(path.join(store, "compositions/mix/words/voice.wav.json"))).toBe(true);
    await ok("DELETE", "/api/compositions/mix/audio/files/voice.wav/transcript/lost");
    expect((await transcript()).lost).toBeUndefined();
  });
});

describe("the last scene once a scene is anchored", () => {
  it("ends with the voice, shorter too when the voice gets shorter", async () => {
    const d = await cut();
    await ok("PUT", `/api/compositions/mix/scenes/${scene(d, 1).slot}/length`, { seconds: 1 });
    await ok("PUT", `/api/compositions/mix/scenes/${scene(d, 2).slot}/length`, { seconds: 1 });
    const held = await ok("PUT", "/api/compositions/mix/anchors", { slot: scene(d, 1).slot, word: "voice:w3" });
    near(scene(held, 2).seconds, 2);
    // The voice trimmed to end at 8 s: the last scene, from 7 s, ends there too.
    const shorter = await ok("PATCH", "/api/compositions/mix/audio/clips/voice", { duration: 4 });
    near(scene(shorter, 2).start, 7);
    near(scene(shorter, 2).seconds, 1);
    near(shorter.seconds, 8);
  });
});
