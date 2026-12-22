import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AudioPeaks, CompositionDetail } from "@homestudio/contract/api";
import { decode } from "../src/compositions/audio";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * Audio on a composition's timeline (HomeStudio#103): HyperFrames `<audio>` in its root, each on a
 * track A1…An that is an `<hf-audio-group>` bus (its gain, its mute, its solo), a file dropped in
 * copied into the composition's folder with its waveform's peaks beside it, and a music track ducked
 * under the voice by HyperFrames' own carve. Every edit is one change. Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let sounds: string;

beforeAll(async () => {
  sounds = path.join(path.dirname(await makeStore()), "sounds");
  await mkdir(sounds, { recursive: true });
  // A tone for a music bed, and bursts of noise for a voice: three half-second bursts a second apart.
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-ac", "1", path.join(sounds, "bed.wav")]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=3:c=pink:a=0.5", "-af", "volume='if(lt(mod(t,1),0.5),1,0)':eval=frame", "-ac", "1", path.join(sounds, "voice.wav")]);
});

beforeEach(async () => {
  const made = await makeProducer();
  const dir = path.join(made.shots, "long");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 150 })));
  await writeFile(path.join(dir, "clip.mp4"), "0123456789");
  await writeFile(path.join(dir, "data.json"), "[]");
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  // A voice is transcribed by a stand-in here: Parakeet's own run is the transcript tests' and the owner's.
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "none", words: [] }) });
  await engine.app.inject({ method: "POST", url: "/api/compositions", payload: { name: "mix", shots: [{ producer: "t", shot: "long" }] } });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
const ok = async (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown, headers?: Record<string, string>) => {
  const res = await call(method, url, payload, headers);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as CompositionDetail;
};
const upload = async (file: string, query = "") => ok("POST", `/api/compositions/mix/audio/files?name=${encodeURIComponent(file)}${query}`, await readFile(path.join(sounds, file)), { "content-type": "audio/wav" });
const index = () => readFile(path.join(store, "compositions", "mix", "index.html"), "utf8");

describe("an audio file dropped on a composition", () => {
  it("is copied into its folder with its waveform's peaks beside it, and placed on a track as a HyperFrames <audio> in its root", async () => {
    const made = await upload("bed.wav", "&track=1&start=0.5");
    expect(made.audio.files).toEqual([{ file: "bed.wav", src: "audio/bed.wav", seconds: 4, transcript: { state: "none" } }]);
    expect(existsSync(path.join(store, "compositions", "mix", "audio", "bed.wav"))).toBe(true);
    expect(made.audio.tracks).toMatchObject([{ n: 1, id: "track-a1", label: "A1", volume: 1, muted: false, solo: false, voice: false, duck: false }]);
    expect(made.audio.clips).toMatchObject([{ track: 1, file: "bed.wav", start: 0.5, duration: 4, mediaStart: 0, volume: 1, fadeIn: 0, fadeOut: 0 }]);
    const html = await index();
    expect(html).toMatch(/<hf-audio-group[^>]*id="track-a1"[^>]*data-label="A1"/);
    expect(html).toMatch(/<audio[^>]*id="bed"[^>]*src="audio\/bed.wav"[^>]*data-start="0.5"[^>]*data-duration="4"[^>]*data-audio-group="track-a1"/);
    // Every format plays the same root audio.
    await ok("POST", "/api/compositions/mix/formats", { width: 1080, height: 1920 });
    const tall = (await call("GET", "/api/compositions/mix/files/index.html?format=9x16")).body;
    expect(tall).toContain('src="audio/bed.wav"');
    expect(tall).toContain('<hf-audio-group');

    const peaks = (await call("GET", "/api/compositions/mix/audio/files/bed.wav/peaks")).json() as AudioPeaks;
    expect(peaks).toMatchObject({ file: "bed.wav", seconds: 4, perSecond: 100 });
    expect(peaks.peaks).toHaveLength(400);
    // lavfi's sine is an eighth of full scale.
    expect(Math.max(...peaks.peaks)).toBeCloseTo(0.125, 2);
    expect(existsSync(path.join(store, "compositions", "mix", "audio", "bed.wav.peaks.json"))).toBe(true);

    // A name that climbs out, or a file that isn't sound, is refused.
    expect((await call("POST", "/api/compositions/mix/audio/files?name=..%2Fx.wav", "x", { "content-type": "audio/wav" })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/mix/audio/files?name=notes.txt", "x", { "content-type": "audio/wav" })).statusCode).toBe(400);
  });

  it("moves, trims both ends, fades, takes a gain and moves track, each one change Undo takes back", async () => {
    await upload("bed.wav", "&track=1&start=0");
    const moved = await ok("PATCH", "/api/compositions/mix/audio/clips/bed", { start: 1, mediaStart: 0.5, duration: 2, volume: 0.5, fadeIn: 0.25, fadeOut: 0.5, track: 2 });
    expect(moved.audio.clips).toMatchObject([{ id: "bed", track: 2, start: 1, mediaStart: 0.5, duration: 2, volume: 0.5, fadeIn: 0.25, fadeOut: 0.5 }]);
    expect(moved.audio.tracks.map((t) => t.n)).toEqual([1, 2]);
    const tag = /<audio[^>]*id="bed"[^>]*>/.exec(await index())![0];
    expect(tag).toContain('data-fade-in="0.25"');
    expect(tag).toContain('data-fade-out="0.5"');
    expect(tag).toContain('data-track-index="11"');
    // Trims hold to the file: no more than it has after its offset.
    const long = await ok("PATCH", "/api/compositions/mix/audio/clips/bed", { duration: 99 });
    expect(long.audio.clips[0]!.duration).toBe(3.5);
    const undone = (await call("POST", "/api/compositions/mix/undo")).json() as { composition: CompositionDetail };
    expect(undone.composition.audio.clips[0]!.duration).toBe(2);
    const second = await ok("POST", "/api/compositions/mix/audio/clips", { file: "bed.wav", track: 1, start: 3 });
    expect(second.audio.clips.map((c) => [c.id, c.track, c.start])).toEqual([["bed-2", 1, 3], ["bed", 2, 1]]);
    const gone = await ok("DELETE", "/api/compositions/mix/audio/clips/bed-2");
    expect(gone.audio.clips.map((c) => c.id)).toEqual(["bed"]);
    // The file stays in the library.
    expect(gone.audio.files.map((f) => f.file)).toEqual(["bed.wav"]);
    expect((await call("PATCH", "/api/compositions/mix/audio/clips/nope", { start: 1 })).statusCode).toBe(404);
    expect((await call("PATCH", "/api/compositions/mix/audio/clips/bed", { volume: 9 })).statusCode).toBe(400);
  });
});

describe("two clips on one track", () => {
  it("never overlap: a clip put down or moved onto another is refused with where the other plays, butted is fine, and a gain still goes on", async () => {
    await upload("bed.wav", "&track=1&start=0");
    // bed plays 0–4 s on A1.
    const onTop = await call("POST", "/api/compositions/mix/audio/clips", { file: "bed.wav", track: 1, start: 2 });
    expect(onTop.statusCode).toBe(409);
    expect(onTop.json().message).toContain("A1 already plays bed from 0 s to 4 s");
    const dropped = await call("POST", `/api/compositions/mix/audio/files?name=bed.wav&track=1&start=3.5`, await readFile(path.join(sounds, "bed.wav")), { "content-type": "audio/wav" });
    expect(dropped.statusCode).toBe(409);
    const butted = await ok("POST", "/api/compositions/mix/audio/clips", { file: "bed.wav", track: 1, start: 4 });
    expect(butted.audio.clips.map((c) => [c.id, c.start])).toEqual([["bed", 0], ["bed-2", 4]]);
    // Moved, trimmed longer, or put on a track where it lands on another: refused, and the cut is as it was.
    expect((await call("PATCH", "/api/compositions/mix/audio/clips/bed-2", { start: 3 })).statusCode).toBe(409);
    expect((await call("PATCH", "/api/compositions/mix/audio/clips/bed", { start: 1 })).statusCode).toBe(409);
    await ok("POST", "/api/compositions/mix/audio/clips", { file: "bed.wav", track: 2, start: 0 });
    expect((await call("PATCH", "/api/compositions/mix/audio/clips/bed-3", { track: 1 })).statusCode).toBe(409);
    const after = (await call("GET", "/api/compositions/mix")).json() as CompositionDetail;
    expect(after.audio.clips.map((c) => [c.id, c.track, c.start])).toEqual([["bed", 1, 0], ["bed-2", 1, 4], ["bed-3", 2, 0]]);
    // Off the other is fine, and so is what doesn't move it.
    expect((await ok("PATCH", "/api/compositions/mix/audio/clips/bed-2", { start: 5 })).audio.clips.find((c) => c.id === "bed-2")!.start).toBe(5);
    expect((await ok("PATCH", "/api/compositions/mix/audio/clips/bed", { volume: 0.5 })).audio.clips.find((c) => c.id === "bed")!.volume).toBe(0.5);
  });
});

describe("a composition's audio tracks", () => {
  it("mute by dropping their bus, solo by dropping every other, and keep the owner's mute through a solo", async () => {
    await upload("bed.wav", "&track=1&start=0");
    await upload("voice.wav", "&track=2&start=0");
    const muted = await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { muted: true, volume: 0.8, label: "Music" });
    expect(muted.audio.tracks).toMatchObject([
      { n: 1, label: "Music", volume: 0.8, muted: true, hidden: true },
      { n: 2, muted: false, hidden: false },
    ]);
    expect(await index()).toMatch(/<hf-audio-group[^>]*data-hidden[^>]*id="track-a1"|<hf-audio-group[^>]*id="track-a1"[^>]*data-hidden/);
    const solo = await ok("PATCH", "/api/compositions/mix/audio/tracks/2", { solo: true });
    expect(solo.audio.tracks.map((t) => [t.n, t.hidden])).toEqual([
      [1, true],
      [2, false],
    ]);
    const unmuted = await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { muted: false });
    // Still dropped: another track is soloed.
    expect(unmuted.audio.tracks.map((t) => [t.n, t.hidden])).toEqual([
      [1, true],
      [2, false],
    ]);
    const open = await ok("PATCH", "/api/compositions/mix/audio/tracks/2", { solo: false });
    expect(open.audio.tracks.map((t) => t.hidden)).toEqual([false, false]);
  });

  it("duck a music track under the voice with HyperFrames' carve, written on each of its clips, and let go of it", async () => {
    await upload("bed.wav", "&track=1&start=0");
    await upload("voice.wav", "&track=2&start=0.5");
    await ok("PATCH", "/api/compositions/mix/audio/tracks/2", { voice: true });
    const ducked = await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { duck: true });
    expect(ducked.audio.tracks).toMatchObject([
      { n: 1, duck: true },
      { n: 2, voice: true, label: "Voice" },
    ]);
    expect(ducked.audio.clips.find((c) => c.id === "bed")!.ducked).toBe(true);
    const html = await index();
    const bed = /<audio[^>]*id="bed"[^>]*>/.exec(html)![0];
    const attr = (n: string) => JSON.parse(new RegExp(`${n}="([^"]*)"`).exec(bed)![1]!.replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
    expect(attr("data-fx-carve")).toEqual({ enabled: true, sources: ["track-a2"], strength: 0.8 });
    expect(attr("data-fx-chain").nodes.every((n: { fromCarve?: boolean }) => n.fromCarve)).toBe(true);
    expect(attr("data-automation").lanes.length).toBeGreaterThan(0);
    // Moving the voice carves again; letting go takes the carve off.
    await ok("PATCH", "/api/compositions/mix/audio/clips/voice", { start: 1 });
    expect(/<audio[^>]*id="bed"[^>]*>/.exec(await index())![0]).not.toBe(bed);
    const plain = await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { duck: false });
    expect(plain.audio.clips.find((c) => c.id === "bed")!.ducked).toBe(false);
    expect(/<audio[^>]*id="bed"[^>]*>/.exec(await index())![0]).not.toMatch(/data-fx-|data-automation/);
  });
});

describe("a sound decoded from a file", () => {
  const RATE = 8000;
  /** The first moment the samples are loud enough to be sound and not the start of an encoder's ramp. */
  const firstSound = (samples: Float32Array) => samples.findIndex((x) => Math.abs(x) > 0.05) / RATE;
  const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);

  it("starts where the file's sound does: a camera's sound that begins after its picture is padded, not moved to 0", async () => {
    // A 1 s picture whose tone starts half a second in, as a phone's AAC track starts after its first frame.
    const late = path.join(sounds, "late.mp4");
    ff("-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=1", "-itsoffset", "0.5", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", "-pix_fmt", "yuv420p", "-c:a", "aac", late);
    const start = Number(execFileSync("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=start_time", "-of", "csv=p=0", late]).toString());
    expect(start).toBeGreaterThan(0.4);
    const samples = await decode("ffmpeg", late, RATE);
    expect(firstSound(samples)).toBeCloseTo(start, 1);
    expect(firstSound(samples)).toBeGreaterThan(0.4);
    // A length counts from the file's own time 0, and a start from it too.
    expect((await decode("ffmpeg", late, RATE, 0, 0.8)).length).toBe(0.8 * RATE);
    expect(firstSound(await decode("ffmpeg", late, RATE, 0.25, 0.7))).toBeCloseTo(start - 0.25, 1);
  });

  it("decodes a sound-only file as it always was, from its first sample", async () => {
    const samples = await decode("ffmpeg", path.join(sounds, "bed.wav"), RATE);
    expect(samples.length).toBe(4 * RATE);
    expect(firstSound(samples)).toBeLessThan(0.01);
  });
});
