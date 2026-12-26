import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CompositionDetail, NarrationBrief, Transcript } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { loadConfiguration } from "../src/configuration";
import { chunked, CHUNK_SECONDS, cutPoints, downloadModel, type DtwWhisper, dtwWords, fitWords, modelDownloads, modelIsHere, speechTranscriber, type HyperframesCli, loopSpans, madeUpSpans, type Transcriber } from "../src/compositions/transcript";
import { createEngine, type Engine, type EngineOptions } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * A voice clip transcribed (HomeStudio#105): a sound file on a voice track is transcribed once by
 * itself (Parakeet through `hyperframes transcribe`, here a stand-in that answers as Parakeet does),
 * its words kept beside it as `<file>.transcript.json` with the silences its waveform has, and the
 * MCP tool `narration_brief` gives each voice clip's words in seconds of the composition, its
 * sentences and its pauses. Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let sounds: string;
let asked: string[];
/** Parakeet's way: each word runs on to where the next begins, a pause and all, on its 80 ms grid. */
let answer: (options?: { signal?: AbortSignal }) => Promise<{ model: string; words: { id: string; text: string; start: number; end: number }[]; disputes?: Transcript["disputes"] }>;
const PARAKEET = [
  { id: "w0", text: "One", start: 0, end: 1.04 },
  { id: "w1", text: "more.", start: 1.04, end: 2.0 },
  { id: "w2", text: "Then", start: 2.0, end: 2.48 },
];

beforeAll(async () => {
  sounds = path.join(path.dirname(await makeStore()), "sounds");
  await mkdir(sounds, { recursive: true });
  // Three half-second bursts a second apart: "words" at 0–0.5, 1–1.5 and 2–2.5, silence between.
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=3:c=pink:a=0.5", "-af", "volume='if(lt(mod(t,1),0.5),1,0)':eval=frame", "-ac", "1", path.join(sounds, "voice.wav")]);
  // Words close together: 0.3 s bursts with 0.1 s between them, at 0, 0.4 and 0.8 s.
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=1.2:c=pink:a=0.5:r=48000", "-af", "asetnsamples=480,volume='if(lt(mod(t,0.4),0.3),1,0)':eval=frame", "-ac", "1", path.join(sounds, "close.wav")]);
});

beforeEach(async () => {
  asked = [];
  answer = async () => ({ model: "parakeet-tdt-0.6b-v3", words: PARAKEET });
  const made = await makeProducer();
  const dir = path.join(made.shots, "long");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 150 })));
  await writeFile(path.join(dir, "clip.mp4"), "0123456789");
  await writeFile(path.join(dir, "data.json"), "[]");
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  const transcriber: EngineOptions["transcriber"] = async (audio, options) => {
    asked.push(path.basename(audio));
    return answer(options);
  };
  transcriber!.hearAgain = async (audio, span) => ({ words: [{ text: path.basename(audio), start: span.from, end: span.to }], agree: 2, of: 3, readings: ["a", "a", "b"] });
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber });
  await engine.app.inject({ method: "POST", url: "/api/compositions", payload: { name: "mix", shots: [{ producer: "t", shot: "long" }] } });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
const ok = async (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown, headers?: Record<string, string>) => {
  const res = await call(method, url, payload, headers);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as CompositionDetail;
};
const upload = async (query: string) => ok("POST", `/api/compositions/mix/audio/files?name=voice.wav${query}`, await readFile(path.join(sounds, "voice.wav")), { "content-type": "audio/wav" });
/** Waits for the file's transcript to settle, as the page does on the engine's `transcript` events. */
async function settled(file = "voice.wav"): Promise<CompositionDetail> {
  for (let i = 0; i < 200; i++) {
    const d = await ok("GET", "/api/compositions/mix");
    const state = d.audio.files.find((f) => f.file === file)?.transcript.state;
    if (state === "done" || state === "failed") return d;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("The transcript never settled.");
}

describe("a sound file on a voice track", () => {
  it("is transcribed by itself, its words kept beside it, each word's edges moved out of the waveform's silences", async () => {
    await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { voice: true });
    const dropped = await upload("&track=1&start=0");
    expect(dropped.audio.files[0]!.transcript.state).toMatch(/queued|running|done/);
    const d = await settled();
    expect(d.audio.files[0]!.transcript).toEqual({ state: "done" });
    expect(asked).toEqual(["voice.wav"]);

    const kept = JSON.parse(await readFile(path.join(store, "compositions", "mix", "audio", "voice.wav.transcript.json"), "utf8")) as Transcript;
    const served = (await call("GET", "/api/compositions/mix/audio/files/voice.wav/transcript")).json() as Transcript;
    expect(served).toEqual(kept);
    expect(kept).toMatchObject({ file: "voice.wav", engine: "parakeet", model: "parakeet-tdt-0.6b-v3", seconds: 3 });
    // The silences are the waveform's, edges within 30 ms (lavfi's gate opens and shuts on its ~21 ms frames); the last one runs to the file's end.
    expect(kept.silences).toHaveLength(3);
    kept.silences.forEach((s, i) => {
      expect(Math.abs(s.start - (0.5 + i))).toBeLessThan(0.03);
      expect(Math.abs(s.end - Math.min(3, 1 + i))).toBeLessThan(0.03);
    });
    // A word that ran on into a pause ends where the pause begins; its id and text are Parakeet's.
    expect(kept.words.map((w) => [w.id, w.text, w.confidence])).toEqual([["w0", "One", null], ["w1", "more.", null], ["w2", "Then", null]]);
    kept.words.forEach((w, i) => {
      expect(Math.abs(w.start - i)).toBeLessThan(0.08);
      expect(Math.abs(w.end - (i + 0.5))).toBeLessThan(0.08);
    });
  });

  it("has two words meet where a short quiet lies in the room Parakeet left between them", async () => {
    answer = async () => ({
      model: "parakeet-tdt-0.6b-v3",
      words: [
        { id: "w0", text: "Close", start: 0, end: 0.24 },
        { id: "w1", text: "words", start: 0.48, end: 0.64 },
        { id: "w2", text: "here.", start: 0.8, end: 1.04 },
      ],
    });
    await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { voice: true });
    await ok("POST", "/api/compositions/mix/audio/files?name=close.wav&track=1&start=0", await readFile(path.join(sounds, "close.wav")), { "content-type": "audio/wav" });
    await settled("close.wav");
    const t = (await call("GET", "/api/compositions/mix/audio/files/close.wav/transcript")).json() as Transcript;
    // Too short to be a pause, but each word's edges are the waveform's, within 30 ms (10 ms frames).
    expect(t.silences).toEqual([]);
    const truth = [[0, 0.3], [0.4, 0.7], [0.8, 1.1]];
    t.words.forEach((w, i) => {
      expect(Math.abs(w.start - truth[i]![0]!)).toBeLessThan(0.03);
      if (i < 2) expect(Math.abs(w.end - truth[i]![1]!)).toBeLessThan(0.03);
    });
  });

  it("isn't transcribed on a track that isn't a voice, but is once its track becomes one, and again when asked", async () => {
    await upload("&track=1&start=0");
    await new Promise((r) => setTimeout(r, 100));
    expect(asked).toEqual([]);
    expect((await ok("GET", "/api/compositions/mix")).audio.files[0]!.transcript).toEqual({ state: "none" });
    expect((await call("GET", "/api/compositions/mix/audio/files/voice.wav/transcript")).statusCode).toBe(404);

    await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { voice: true });
    await settled();
    expect(asked).toEqual(["voice.wav"]);
    // Moving it on the voice track doesn't transcribe it again: its words are its file's.
    await ok("PATCH", "/api/compositions/mix/audio/clips/voice", { start: 1 });
    await new Promise((r) => setTimeout(r, 100));
    expect(asked).toEqual(["voice.wav"]);

    answer = async () => ({ model: "parakeet-tdt-0.6b-v3", words: [{ id: "w0", text: "Again", start: 0, end: 0.5 }] });
    const again = await ok("POST", "/api/compositions/mix/audio/files/voice.wav/transcript");
    expect(again.audio.files[0]!.transcript.state).toMatch(/queued|running/);
    await settled();
    expect(asked).toEqual(["voice.wav", "voice.wav"]);
    expect(((await call("GET", "/api/compositions/mix/audio/files/voice.wav/transcript")).json() as Transcript).words.map((w) => w.text)).toEqual(["Again"]);
  });

  it("hears a stretch of a file again on hear_again, changing nothing (530)", async () => {
    await upload("");
    const heard = await call("POST", "/api/compositions/mix/audio/files/voice.wav/hear-again", { from: 1, to: 2 });
    expect(heard.statusCode, heard.body).toBe(200);
    expect(heard.json()).toEqual({ words: [{ text: "voice.wav", start: 1, end: 2 }], agree: 2, of: 3, readings: ["a", "a", "b"] });
    expect((await call("POST", "/api/compositions/mix/audio/files/none.wav/hear-again", { from: 1, to: 2 })).statusCode).toBe(404);
    expect((await call("POST", "/api/compositions/mix/audio/files/voice.wav/hear-again", { from: 2, to: 1 })).statusCode).toBe(400);
    expect(asked).toEqual([]);
  });

  it("isn't transcribed while its clip is muted, but is when the clip is let out (318)", async () => {
    await upload("&track=1&start=0");
    await ok("PATCH", "/api/compositions/mix/audio/clips/voice", { volume: 0 });
    await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { voice: true });
    await new Promise((r) => setTimeout(r, 100));
    expect(asked).toEqual([]);
    expect((await ok("GET", "/api/compositions/mix")).audio.files[0]!.transcript).toEqual({ state: "none" });

    await ok("PATCH", "/api/compositions/mix/audio/clips/voice", { volume: 1 });
    await settled();
    expect(asked).toEqual(["voice.wav"]);
  });

  it("stops a transcription under way when its clip is muted, and keeps no transcript", async () => {
    answer = ({ signal } = {}) =>
      new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { voice: true });
    await upload("&track=1&start=0");
    for (let i = 0; i < 100 && asked.length === 0; i++) await new Promise((r) => setTimeout(r, 25));
    expect(asked).toEqual(["voice.wav"]);
    const muted = await ok("PATCH", "/api/compositions/mix/audio/clips/voice", { volume: 0 });
    expect(muted.audio.files[0]!.transcript.state).toMatch(/running|none/);
    for (let i = 0; i < 100; i++) {
      if ((await ok("GET", "/api/compositions/mix")).audio.files[0]!.transcript.state === "none") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect((await ok("GET", "/api/compositions/mix")).audio.files[0]!.transcript).toEqual({ state: "none" });
    expect((await call("GET", "/api/compositions/mix/audio/files/voice.wav/transcript")).statusCode).toBe(404);
  });

  it("says why when the transcription fails, and keeps no transcript", async () => {
    answer = async () => {
      throw new Error("Parakeet is not installed.");
    };
    await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { voice: true });
    await upload("&track=1&start=0");
    const d = await settled();
    expect(d.audio.files[0]!.transcript).toEqual({ state: "failed", error: "Parakeet is not installed." });
    expect(existsSync(path.join(store, "compositions", "mix", "audio", "voice.wav.transcript.json"))).toBe(false);
  });
});

/** `fetch`, answered by the engine through `inject`, so the SDK's own client drives `/mcp` without a socket. */
const injectFetch: FetchLike = async (url, init) => {
  const res = await engine.app.inject({ method: (init?.method ?? "GET") as "GET" | "POST", url: new URL(url).pathname, headers: Object.fromEntries(new Headers(init?.headers).entries()), payload: init?.body as string | undefined });
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, String(value));
  return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers });
};

async function narration(name: string): Promise<{ isError: boolean; json: unknown }> {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://localhost:80/mcp"), { fetch: injectFetch }));
  try {
    const result = (await client.callTool({ name: "narration_brief", arguments: { name } })) as { isError?: boolean; content: { text: string }[] };
    return { isError: result.isError ?? false, json: JSON.parse(result.content[0]!.text) };
  } finally {
    await client.close();
  }
}

describe("narration_brief", () => {
  it("gives each voice clip's words in seconds of the composition, after its trims, with its sentences and pauses", async () => {
    await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { voice: true });
    // Played from 0.9 s of its file for 1.8 s, starting 2 s in: the first word is trimmed off.
    await upload("&track=1&start=2");
    await ok("PATCH", "/api/compositions/mix/audio/clips/voice", { mediaStart: 0.9, duration: 1.8 });
    await settled();
    const { isError, json } = await narration("mix");
    expect(isError).toBe(false);
    const brief = json as NarrationBrief;
    expect(brief.composition).toBe("mix");
    expect(brief.voices).toHaveLength(1);
    const v = brief.voices[0]!;
    expect(v).toMatchObject({ clip: "voice", track: 1, file: "voice.wav", start: 2, end: 3.8, mediaStart: 0.9, transcript: "done" });
    // File time t plays at 2 + (t − 0.9).
    expect(v.words.map((w) => [w.id, w.text, w.anchored])).toEqual([["voice:w1", "more.", []], ["voice:w2", "Then", []]]);
    expect(Math.abs(v.words[0]!.start - 2.1)).toBeLessThan(0.08);
    expect(Math.abs(v.words[1]!.start - 3.1)).toBeLessThan(0.08);
    expect(v.sentences.map((s) => [s.text, s.words])).toEqual([["more.", ["voice:w1", "voice:w1"]], ["Then", ["voice:w2", "voice:w2"]]]);
    // The pause between "more." and "Then", in the composition's seconds.
    const between = v.pauses.find((p) => p.after === "voice:w1");
    expect(between).toMatchObject({ before: "voice:w2" });
    expect(Math.abs(between!.start - 2.6)).toBeLessThan(0.03);
    expect(Math.abs(between!.end - 3.1)).toBeLessThan(0.03);
  });

  it("gives the disputes two models left among a clip's words, in its word ids and the composition's seconds (516)", async () => {
    const disputes: Transcript["disputes"] = [
      { kind: "gap", from: 0, to: 0.5, kept: ["w0"], readings: { whisper: "", parakeet: "One" } },
      { kind: "split", from: 1.04, to: 1.5, kept: ["w1"], readings: { whisper: "more.", parakeet: "bore." } },
    ];
    answer = async () => ({ model: "whisper-large-v3+parakeet-tdt-0.6b-v3", words: PARAKEET, disputes });
    await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { voice: true });
    await upload("&track=1&start=2");
    await ok("PATCH", "/api/compositions/mix/audio/clips/voice", { mediaStart: 0.9, duration: 1.8 });
    await settled();
    const kept = JSON.parse(await readFile(path.join(store, "compositions", "mix", "audio", "voice.wav.transcript.json"), "utf8")) as Transcript;
    expect(kept).toMatchObject({ model: "whisper-large-v3+parakeet-tdt-0.6b-v3", disputes });
    // The gap is on w0, trimmed off; the split plays at 2 + (1.04 − 0.9).
    const v = ((await narration("mix")).json as NarrationBrief).voices[0]!;
    expect(v.disputes).toEqual([{ kind: "split", from: 2.14, to: 2.6, kept: ["voice:w1"], readings: { whisper: "more.", parakeet: "bore." } }]);
  });

  it("lists a voice clip not yet transcribed with no words, and says when there's no composition", async () => {
    answer = () => new Promise(() => undefined);
    await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { voice: true });
    await upload("&track=1&start=0");
    const brief = (await narration("mix")).json as NarrationBrief;
    expect(brief.voices).toMatchObject([{ clip: "voice", transcript: expect.stringMatching(/queued|running/), words: [], sentences: [], pauses: [] }]);
    expect((await narration("nope")).isError).toBe(true);
  });
});

/**
 * Sound longer than 14 minutes (prep-recipes#174): HyperFrames 0.8.106 refuses to hear more than 900 s in one go, so
 * the engine's transcriber hears it in pieces cut at the quietest moment near each boundary and puts the words back
 * with each piece's offset. Here the limit is 10 s and the transcriber a fake that says one word per piece.
 */
describe("sound heard in pieces", () => {
  const rate = 16000;
  /** Loud noise with a quiet stretch of `quiet` seconds at each of `at` seconds, `seconds` in all. */
  const noise = (seconds: number, at: [number, number][]) => {
    const samples = new Float32Array(seconds * rate);
    for (let i = 0; i < samples.length; i++) samples[i] = (Math.sin(i * 0.3) * 0.5) * (at.some(([from, to]) => i / rate >= from && i / rate < to) ? 0.001 : 1);
    return samples;
  };

  it("cuts a piece at the quietest 100 ms within 5 s of where it would end, never past the limit", () => {
    expect(CHUNK_SECONDS).toBe(840);
    // 25 s with a 0.3 s dip at 9.0 s: the first piece, at most 10 s, ends in it; the second, from there, in the one at 17.8 s.
    const cuts = cutPoints(noise(25, [[9.0, 9.3], [17.8, 18.0]]), rate, 10, 1);
    expect(cuts).toHaveLength(2);
    expect(cuts[0]!).toBeGreaterThanOrEqual(9.0);
    expect(cuts[0]!).toBeLessThanOrEqual(9.3);
    expect(cuts[1]!).toBeGreaterThanOrEqual(17.8);
    expect(cuts[1]! - cuts[0]!).toBeLessThanOrEqual(10);
    // Sound that fits is not cut.
    expect(cutPoints(noise(10, []), rate, 10, 1)).toEqual([]);
  });

  it("hears each piece by itself, shifts its words by where it starts, and numbers them in one run", async () => {
    const dir = path.join(path.dirname(await makeStore()), "chunks");
    await mkdir(dir, { recursive: true });
    const long = path.join(dir, "long.wav");
    // 25 s of a tone with quiet at 9.0–9.3 s and 17.8–18.0 s.
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=300:duration=25", "-af", "volume='if(between(t,9,9.3)+between(t,17.8,18),0,1)':eval=frame", "-ac", "1", "-ar", "16000", long]);
    const heard: { file: string; seconds: number }[] = [];
    const fake: Transcriber = async (audio, options) => {
      const bytes = await readFile(audio);
      heard.push({ file: path.basename(audio), seconds: (bytes.length - 44) / 2 / rate });
      options?.progress?.(1);
      // A word at 1 s and one at 3 s of whatever it was given, ids of its own that would repeat.
      return { model: "fake", words: [{ id: "w0", text: `a${heard.length}`, start: 1, end: 1.4 }, { id: "w1", text: `b${heard.length}`, start: 3, end: 3.4 }] };
    };
    const progress: number[] = [];
    const made = await chunked(fake, { ffmpeg: "ffmpeg", scratchRoot: path.join(dir, "scratch"), maxSeconds: 10, slack: 1 })(long, { progress: (f) => progress.push(f) });
    expect(heard).toHaveLength(3);
    expect(heard.every((h) => h.seconds <= 10)).toBe(true);
    expect(heard.reduce((sum, h) => sum + h.seconds, 0)).toBeCloseTo(25, 2);
    expect(made.model).toBe("fake");
    // Each piece's words are in place: the second piece's start is where the first ended.
    const first = heard[0]!.seconds;
    const second = heard[1]!.seconds;
    expect(made.words.map((w) => w.text)).toEqual(["a1", "b1", "a2", "b2", "a3", "b3"]);
    expect(made.words[2]!.start).toBeCloseTo(first + 1, 2);
    expect(made.words[5]!.end).toBeCloseTo(first + second + 3.4, 2);
    expect(made.words.every((w) => !("id" in w))).toBe(true);
    expect(made.words.map((w) => w.start)).toEqual([...made.words.map((w) => w.start)].sort((a, b) => a - b));
    expect(progress.at(-1)).toBe(1);
    // The pieces are removed after.
    expect(existsSync(path.join(dir, "scratch"))).toBe(true);
    expect(await readdir(path.join(dir, "scratch"))).toEqual([]);

    // Sound that fits goes to the transcriber as it is, whole.
    heard.length = 0;
    const short = await chunked(fake, { ffmpeg: "ffmpeg", scratchRoot: path.join(dir, "scratch"), maxSeconds: 30 })(long);
    expect(heard).toEqual([expect.objectContaining({ file: "long.wav" })]);
    expect(short.words.map((w) => w.text)).toEqual(["a1", "b1"]);
  });
});

/** Parakeet as a stand-in CLI hears it: the call kept among the CLI's, its `transcript.json` read back. */
const parakeetOf = (cli: HyperframesCli): Transcriber => async (audio, options) => {
  const dir = await mkdtemp(path.join(tmpdir(), "parakeet-"));
  try {
    const done = await cli(["transcribe", audio, "--engine", "parakeet", "--dir", dir, "--json"], dir, { signal: options?.signal, timeout: 1000 });
    options?.signal?.throwIfAborted();
    if (!done.ok) throw new Error(done.text || "parakeet failed");
    return { model: "parakeet-tdt-0.6b-v3", words: JSON.parse(await readFile(path.join(dir, "transcript.json"), "utf8")) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

describe("German heard by Whisper (two-new-shows#421)", () => {
  /** A stand-in for the HyperFrames CLI: each call's args kept, and `transcript.json` written in its `--dir` with the words its engine hears. */
  const stub = (said: Record<"parakeet" | "whisper", string>) => {
    const calls: string[][] = [];
    const cli: HyperframesCli = async (args, cwd) => {
      calls.push(args);
      const engine = args[args.indexOf("--engine") + 1] as "parakeet" | "whisper";
      const words = said[engine].split(" ").map((text, i) => ({ id: `w${i}`, text, start: i * 0.3, end: i * 0.3 + 0.2 }));
      await writeFile(path.join(cwd, "transcript.json"), JSON.stringify(words));
      return { ok: true, json: { ok: true, ...(engine === "parakeet" ? { model: "parakeet-tdt-0.6b-v3" } : { model: "large-v3" }) }, text: "" };
    };
    return { calls, cli };
  };
  // Parakeet on accented German: German leads, but not by much (five German common words to four English).
  const CODE_SWITCHED = "Und dann guckt er mich Todes erst an und sagt said einfach, none in the world is the one, ich bin nicht der";
  const GERMAN = "Und dann guckt er mich total entsetzt an und sagt einfach, ich bin nicht der";
  // English with a German word or two in it stays English.
  const ENGLISH = "And I thought come on, what is the worst that can happen, und ich said, and it is";
  let sound: string;
  let scratch: string;
  beforeAll(async () => {
    const dir = path.join(path.dirname(await makeStore()), "whisper");
    await mkdir(dir, { recursive: true });
    sound = path.join(dir, "set.wav");
    scratch = path.join(dir, "scratch");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=300:duration=4", "-ac", "1", "-ar", "16000", sound]);
  });

  it("hears English with Parakeet alone where whisper.cpp isn't here", async () => {
    const { calls, cli } = stub({ parakeet: ENGLISH, whisper: GERMAN });
    const heard = await speechTranscriber(scratch, "ffmpeg", parakeetOf(cli), cli)(sound);
    expect(calls.map((a) => a[a.indexOf("--engine") + 1])).toEqual(["parakeet"]);
    expect(heard.model).toBe("parakeet-tdt-0.6b-v3");
    expect(heard.words.map((w) => w.text).join(" ")).toBe(ENGLISH);
  });

  it("hears again with Whisper large-v3 told it's German when Parakeet's words are German, and keeps Whisper's", async () => {
    const { calls, cli } = stub({ parakeet: CODE_SWITCHED, whisper: GERMAN });
    const progress: number[] = [];
    const heard = await speechTranscriber(scratch, "ffmpeg", parakeetOf(cli), cli)(sound, { progress: (f) => progress.push(f) });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(expect.arrayContaining(["--engine", "parakeet"]));
    const whisper = calls[1]!;
    expect(whisper.slice(0, 2)).toEqual(["transcribe", sound]);
    expect(whisper).toEqual(expect.arrayContaining(["--engine", "whisper", "--model", "large-v3", "--language", "de", "--json"]));
    expect(Number(whisper[whisper.indexOf("--timeout") + 1])).toBeGreaterThanOrEqual(60 * 60_000);
    expect(heard.model).toBe("whisper-large-v3");
    expect(heard.words.map((w) => w.text).join(" ")).toBe(GERMAN);
    expect(heard.words[1]).toMatchObject({ start: 0.3, end: 0.5 });
    expect(progress).toContain(0);
    expect(await readdir(scratch).then((d) => d.filter((f) => f !== "pieces"))).toEqual([]);
  });

  it("hears German with whisper.cpp itself when it's there, each word timed from the sound (445)", async () => {
    const { calls, cli } = stub({ parakeet: ENGLISH, whisper: GERMAN });
    const runs: string[] = [];
    // whisper.cpp's full JSON: "Und ich" said after a pause, at 2.0 s, not run on from "Ausstrahlung." at 0.4 s.
    const dtw: DtwWhisper = async (wav, out, o) => {
      runs.push(`${o.language} ${wav}`);
      const tokens = [[" Aus", 40], ["strahlung", 60], [".", 90], [" Und", 200], [" ich", 230]].map(([text, t]) => ({ text, t_dtw: t }));
      await writeFile(`${out}.json`, JSON.stringify({ transcription: [{ offsets: { from: 0, to: 2600 }, tokens: [{ text: "[_BEG_]", t_dtw: 0 }, ...tokens] }] }));
      return { ok: true, json: null, text: "" };
    };
    const heard = await speechTranscriber(scratch, "ffmpeg", parakeetOf(cli), cli, dtw)(sound, { language: "de" });
    expect(calls).toEqual([]);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatch(/^de /);
    expect(heard.model).toBe("whisper-large-v3");
    expect(heard.words).toEqual([
      { text: "Ausstrahlung.", start: 0.4, end: 2 },
      { text: "Und", start: 2, end: 2.3 },
      { text: "ich", start: 2.3, end: 2.6 },
    ]);
  });

  it("gives whisper.cpp a second try on a piece it fails, then hears it with HyperFrames' Whisper rather than failing (445)", async () => {
    for (const fails of [1, 2]) {
      const { calls, cli } = stub({ parakeet: ENGLISH, whisper: GERMAN });
      let runs = 0;
      const dtw: DtwWhisper = async (_wav, out) => {
        if (++runs <= fails) return { ok: false, json: null, text: "whisper-cli ended by SIGSEGV" };
        await writeFile(`${out}.json`, JSON.stringify({ transcription: [{ offsets: { from: 0, to: 1000 }, tokens: [{ text: " Hallo", t_dtw: 10 }] }] }));
        return { ok: true, json: null, text: "" };
      };
      const heard = await speechTranscriber(scratch, "ffmpeg", parakeetOf(cli), cli, dtw)(sound, { language: "de" });
      expect(runs).toBe(2);
      expect(heard.model).toBe("whisper-large-v3");
      if (fails === 1) {
        expect(calls).toEqual([]);
        expect(heard.words.map((w) => w.text)).toEqual(["Hallo"]);
      } else {
        expect(calls.map((a) => a[a.indexOf("--engine") + 1])).toEqual(["whisper"]);
        expect(heard.words.map((w) => w.text).join(" ")).toBe(GERMAN);
      }
    }
  });

  it("hears English with Whisper large-v3 and Parakeet at once, keeps Whisper's words and leaves the differences as disputes (516)", async () => {
    const { calls, cli } = stub({ parakeet: "What advice would you give her? I have a cocaine smoothie.", whisper: GERMAN });
    const langs: string[] = [];
    // whisper.cpp hears "Do coke." that Parakeet dropped, and "solution." where Parakeet heard "smoothie.".
    const dtw: DtwWhisper = async (_wav, out, o) => {
      langs.push(o.language);
      const times = [0, 30, 60, 90, 120, 150, 155, 165, 180, 210, 240, 270, 300];
      const tokens = "What advice would you give her? Do coke. I have a cocaine solution.".split(" ").map((text, i) => ({ text: ` ${text}`, t_dtw: times[i] }));
      await writeFile(`${out}.json`, JSON.stringify({ transcription: [{ offsets: { from: 0, to: 4000 }, tokens }] }));
      return { ok: true, json: null, text: "" };
    };
    const heard = await speechTranscriber(scratch, "ffmpeg", parakeetOf(cli), cli, dtw)(sound);
    expect(langs).toEqual(["en"]);
    expect(calls.map((a) => a[a.indexOf("--engine") + 1])).toEqual(["parakeet"]);
    expect(heard.model).toBe("whisper-large-v3+parakeet-tdt-0.6b-v3");
    expect(heard.words.map((w) => w.text).join(" ")).toBe("What advice would you give her? Do coke. I have a cocaine solution.");
    expect(heard.disputes).toEqual([
      { kind: "split", from: 1.55, to: 1.8, kept: ["w6", "w7"], readings: { whisper: "Do coke.", parakeet: "" } },
      expect.objectContaining({ kind: "split", kept: ["w12"], readings: { whisper: "solution.", parakeet: "smoothie." } }),
    ]);
    // German that Parakeet heard goes to Whisper told it's German, as before: Whisper's English hearing is let go.
    const german = stub({ parakeet: CODE_SWITCHED, whisper: GERMAN });
    langs.length = 0;
    const de = await speechTranscriber(scratch, "ffmpeg", parakeetOf(german.cli), german.cli, dtw)(sound);
    expect(langs).toContain("de");
    expect(de.model).toBe("whisper-large-v3");
    expect(de.disputes).toBeUndefined();
  });

  it("hears again with Whisper alone each stretch where Parakeet's words were kept, its words in the recording's seconds where it hears some (522)", async () => {
    // Whisper heard "What advice would you give her?" and nothing after; Parakeet heard "I have a cocaine smoothie" from 3 s, a gap.
    const dtw: DtwWhisper = async (_wav, out) => {
      const tokens = "What advice would you give her?".split(" ").map((text, i) => ({ text: ` ${text}`, t_dtw: i * 30 }));
      await writeFile(`${out}.json`, JSON.stringify({ transcription: [{ offsets: { from: 0, to: 1800 }, tokens }] }));
      return { ok: true, json: null, text: "" };
    };
    const parakeet: Transcriber = async () => ({ model: "parakeet-tdt-0.6b-v3", words: [..."What advice would you give her".split(" ").map((text, i) => ({ text, start: i * 0.3, end: i * 0.3 + 0.25 })), ..."I have a cocaine smoothie".split(" ").map((text, i) => ({ text, start: 3 + i * 0.3, end: 3.25 + i * 0.3 }))] });
    // Three windows, padded 2, 3.5 and 5 s (530): from 1 s, then from 0 s twice. Each window's words, in its own seconds, start 3 s into the recording.
    const starts = [1, 0, 0];
    const run = async (hears: string[]) => {
      const windows: string[] = [];
      const again: Transcriber = async (piece) => {
        const at = starts[windows.length]!;
        const text = hears[windows.length]!;
        windows.push(piece);
        // "her?" is in every window's padding, at 1.5 s of the recording.
        const words = text ? [{ text: "her?", start: 1.5 - at, end: 1.8 - at }, ...text.split(" ").map((t, i) => ({ text: t, start: 3 - at + i * 0.3, end: 3.25 - at + i * 0.3 }))] : [];
        return { model: "whisper-large-v3", words };
      };
      const heard = await speechTranscriber(scratch, "ffmpeg", parakeet, undefined, dtw, again)(sound);
      expect(windows).toHaveLength(3);
      return heard;
    };
    // Two of three windows hear the same words: they go in.
    const took = await run(["I have a cocaine solution.", "I have a cocaine smoothie.", "i have a cocaine solution"]);
    expect(took.reheard).toEqual({ stretches: 1, took: 1 });
    expect(took.words.map((w) => w.text).join(" ")).toBe("What advice would you give her? I have a cocaine solution.");
    expect(took.words.slice(6).map((w) => w.start)).toEqual([3, 3.3, 3.6, 3.9, 4.2]);
    expect(took.disputes).toEqual([{ kind: "split", from: 3, to: 4.45, kept: ["w6", "w7", "w8", "w9", "w10"], readings: { "whisper again": "I have a cocaine solution.", parakeet: "I have a cocaine smoothie" } }]);
    // Most hear nothing: Parakeet's words stay.
    const none = await run(["", "", "I have a cocaine solution."]);
    expect(none.reheard).toEqual({ stretches: 1, took: 0 });
    expect(none.words.map((w) => w.text).join(" ")).toBe("What advice would you give her? I have a cocaine smoothie");
    expect(none.disputes).toMatchObject([{ kind: "gap", readings: { whisper: "", parakeet: "I have a cocaine smoothie" } }]);
    // No two agree: Parakeet's words stay, every window's reading beside them.
    const split = await run(["I have a cocaine solution.", "I have a cocaine smoothie.", "I have no solution."]);
    expect(split.reheard).toEqual({ stretches: 1, took: 0, undecided: 1 });
    expect(split.words.map((w) => w.text).join(" ")).toBe("What advice would you give her? I have a cocaine smoothie");
    expect(split.disputes).toMatchObject([{ kind: "gap", readings: { "whisper again 1": "I have a cocaine solution.", "whisper again 2": "I have a cocaine smoothie.", "whisper again 3": "I have no solution." } }]);
  });

  it("hears one stretch of a file again by the same vote, for Check the words (530)", async () => {
    const hears = ["I respect it. Nice!", "I raised my kids.", "I respect it, nice."];
    let n = 0;
    // Each window from 2, 3.5 and 5 s before 10 s: the words at 10 s of the recording.
    const again: Transcriber = async () => {
      const pad = [2, 3.5, 5][n]!;
      return { model: "whisper-large-v3", words: [{ text: "before", start: pad - 1, end: pad - 0.8 }, ...hears[n++]!.split(" ").map((t, i) => ({ text: t, start: pad + i * 0.3, end: pad + 0.25 + i * 0.3 }))] };
    };
    const t = speechTranscriber(scratch, "ffmpeg", async () => ({ model: "p", words: [] }), undefined, null, again);
    const out = await t.hearAgain!(sound, { from: 10, to: 11.5 });
    expect(out).toMatchObject({ agree: 2, of: 3, readings: hears });
    expect(out.words!.map((w) => w.text).join(" ")).toBe("I respect it. Nice!");
    expect(out.words![0]!.start).toBe(10);
  });

  it("goes to Whisper alone when the sound is said to be German", async () => {
    const { calls, cli } = stub({ parakeet: ENGLISH, whisper: GERMAN });
    const heard = await speechTranscriber(scratch, "ffmpeg", parakeetOf(cli), cli)(sound, { language: "de" });
    expect(calls.map((a) => a[a.indexOf("--engine") + 1])).toEqual(["whisper"]);
    expect(heard.model).toBe("whisper-large-v3");
  });

  it("hears a stretch Whisper looped over again alone, and by Parakeet where it loops there again (416)", async () => {
    const LOOPED = "Und dann guckt er. Ich weiß nicht. Ich weiß nicht. Ich weiß nicht. Ende.";
    // Whisper loops on the whole sound; alone, the stretch is heard once right and once looping again.
    for (const [alone, expected] of [["Er lacht.", "Und dann guckt er. Er lacht. Ende."], ["Ich weiß nicht. Ich weiß nicht. Ich weiß nicht.", "Und dann guckt er. Er sagt. Ende."]] as const) {
      const calls: string[][] = [];
      const cli: HyperframesCli = async (args, cwd) => {
        calls.push(args);
        const engine = args[args.indexOf("--engine") + 1];
        const text = engine === "parakeet" ? "Er sagt." : args[1] === sound ? LOOPED : alone;
        const words = text.split(" ").map((t, i) => ({ text: t, start: i * 0.3, end: i * 0.3 + 0.2 }));
        await writeFile(path.join(cwd, "transcript.json"), JSON.stringify(words));
        return { ok: true, json: { ok: true, model: "large-v3" }, text: "" };
      };
      const heard = await speechTranscriber(scratch, "ffmpeg", parakeetOf(cli), cli)(sound, { language: "de" });
      expect(heard.words.map((w) => w.text).join(" ")).toBe(expected);
      // The stretch starts on the loop's first word (1.2 s): the words heard alone are put back at its time.
      expect(heard.words[4]).toMatchObject({ start: 1.2 });
      expect(calls.map((a) => a[a.indexOf("--engine") + 1])).toEqual(alone === "Er lacht." ? ["whisper", "whisper"] : ["whisper", "whisper", "parakeet"]);
    }
    expect(loopSpans([{ text: "Ja.", start: 0, end: 0.2 }, { text: "Ja.", start: 1, end: 1.2 }, { text: "Nein.", start: 2, end: 2.2 }])).toEqual([]);
  });

  it("flags a line Whisper made up over laughter, and hears it again by Parakeet or drops it (439)", async () => {
    const w = (t: string, i: number) => ({ text: t, start: Math.round(i * 40) / 100, end: Math.round(i * 40 + 30) / 100 });
    const said = "Ich bin verzweifelt. Untertitelung des ZDF, 2020 Meine Freundinnen erzählen nichts.".split(" ").map(w);
    expect(madeUpSpans(said)).toEqual([{ from: 1.2, to: 2.8 }]);
    expect(madeUpSpans("Vielen Dank fürs Zuschauen.".split(" ").map(w))).toEqual([{ from: 0, to: 1.5 }]);
    expect(madeUpSpans("Ich liebe Untertitel nicht.".split(" ").map(w)).length).toBe(1);
    expect(madeUpSpans("Ich bin verzweifelt.".split(" ").map(w))).toEqual([]);
    for (const [parakeet, heard] of [["Ha ha ha.", "Ha ha ha."], ["", ""]] as const) {
      const cli: HyperframesCli = async (args, cwd) => {
        const text = args[args.indexOf("--engine") + 1] === "parakeet" ? parakeet : "Ich bin verzweifelt. Untertitelung des ZDF, 2020 Meine Freundinnen erzählen nichts.";
        await writeFile(path.join(cwd, "transcript.json"), JSON.stringify(text ? text.split(" ").map(w) : []));
        return { ok: true, json: { ok: true, model: "large-v3" }, text: "" };
      };
      const got = await speechTranscriber(scratch, "ffmpeg", parakeetOf(cli), cli)(sound, { language: "de" });
      expect(got.words.map((x) => x.text).join(" ")).toBe(`Ich bin verzweifelt. ${heard}${heard ? " " : ""}Meine Freundinnen erzählen nichts.`);
      expect(got.madeUp).toEqual([{ from: 1.2, to: 2.8, wrote: "Untertitelung des ZDF, 2020", heard }]);
    }
  });

  it("stops when asked, without hearing it again", async () => {
    const stop = new AbortController();
    const calls: string[][] = [];
    const cli: HyperframesCli = async (args) => {
      calls.push(args);
      stop.abort();
      return { ok: false, json: null, text: "stopped" };
    };
    await expect(speechTranscriber(scratch, "ffmpeg", parakeetOf(cli), cli)(sound, { signal: stop.signal })).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
});

describe("fitWords' borders (445)", () => {
  it("meets two words at a short quiet between them, but leaves the word after a pause where it was heard", () => {
    const quiets = [{ start: 1.1, end: 1.15 }, { start: 2.0, end: 2.08 }];
    const run = fitWords([{ text: "a", start: 0, end: 1 }, { text: "b", start: 1.3, end: 1.6 }], [], quiets);
    expect(run.map((w) => [w.start, w.end])).toEqual([[0, 1.1], [1.15, 1.6]]);
    const paused = fitWords([{ text: "a", start: 0, end: 1 }, { text: "Und", start: 3, end: 3.2 }], [], quiets);
    expect(paused.map((w) => [w.start, w.end])).toEqual([[0, 1], [3, 3.2]]);
  });
});

describe("dtwWords (445)", () => {
  it("joins a word's tokens, skips bracketed and untimed ones, ends a word at the next or at its segment's end", () => {
    const json = {
      transcription: [
        { offsets: { from: 0, to: 1500 }, tokens: [{ text: "[_BEG_]", t_dtw: 0 }, { text: " Hat", t_dtw: 20 }, { text: "te", t_dtw: 30 }, { text: " ja", t_dtw: 50 }, { text: ",", t_dtw: 60 }, { text: " gar", t_dtw: -1 }] },
        { offsets: { from: 1500, to: 2000 }, tokens: [{ text: " nicht", t_dtw: 140 }, { text: " .", t_dtw: 190 }] },
      ],
    };
    // "nicht" timed before its segment starts never goes back past "ja"; " ." alone is no word.
    expect(dtwWords(json)).toEqual([
      { text: "Hatte", start: 0.2, end: 0.5 },
      { text: "ja,", start: 0.5, end: 1.5 },
      { text: "nicht", start: 1.4, end: 1.9 },
    ]);
  });
});

describe("a composition's language when its voice's words arrive late (420)", () => {
  const lang = async () => /<html\b[^>]*\blang="([^"]+)"/i.exec(await readFile(path.join(store, "compositions", "mix", "index.html"), "utf8"))?.[1];
  const german = "ich habe das nicht gewusst und wir sind auf die Straße gegangen mit dem Hund".split(" ").map((text, i) => ({ id: `w${i}`, text, start: i * 0.1, end: i * 0.1 + 0.08 }));
  it("takes the language of the words that land after the voice was stacked", async () => {
    answer = async () => ({ model: "parakeet-tdt-0.6b-v3", words: german });
    await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { voice: true });
    await upload("&track=1&start=0");
    await settled();
    expect(await lang()).toBe("de");
  });
  it("leaves a language a person set", async () => {
    answer = async () => ({ model: "parakeet-tdt-0.6b-v3", words: german });
    await ok("PATCH", "/api/compositions/mix", { language: "en" });
    await ok("PATCH", "/api/compositions/mix/audio/tracks/1", { voice: true });
    await upload("&track=1&start=0");
    await settled();
    expect(await lang()).toBe("en");
  });
});

describe("modelDownloads for comedian (769)", () => {
  it("lists Parakeet, Whisper, speakers, laughs, people and Clean sound, each with bytes and a hash", () => {
    const comedian = loadConfiguration("comedian");
    const list = modelDownloads("/tmp/models", comedian);
    const byId = new Map(list.map((m) => [m.id, m]));
    expect([...byId.keys()]).toEqual(["parakeet", "speakers", "laughs", "people", "clean-sound", "whisper-large-v3"]);
    for (const m of list) {
      expect(m.bytes, m.id).toBeGreaterThan(0);
      expect(m.sha256 ?? m.sha1, m.id).toMatch(/^[0-9a-f]{40,64}$/);
      expect(m.files?.length, m.id).toBeGreaterThan(0);
      for (const f of m.files ?? []) {
        expect(f.bytes, `${m.id} file`).toBeGreaterThan(0);
        expect(f.sha256 ?? f.sha1, `${m.id} file`).toMatch(/^[0-9a-f]{40,64}$/);
      }
    }
    const whisper = byId.get("whisper-large-v3")!;
    expect(whisper.optional).toBe(true);
    expect(whisper.why).toMatch(/only for german/i);
    expect(byId.get("parakeet")!.optional).toBeFalsy();
  });

  it("downloads and verifies a multi-file model with cumulative progress", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hs-model-"));
    try {
      const a = Buffer.from("first-part-bytes");
      const b = Buffer.from("second-part-bytes");
      const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");
      const model = {
        id: "multi",
        name: "Multi",
        why: "Test",
        to: "test",
        url: "https://example.com/a",
        file: path.join(root, "a.onnx"),
        bytes: a.length + b.length,
        sha256: sha(a),
        files: [
          { url: "https://example.com/a", file: path.join(root, "a.onnx"), bytes: a.length, sha256: sha(a) },
          { url: "https://example.com/b", file: path.join(root, "b.onnx"), bytes: b.length, sha256: sha(b) },
        ],
      };
      expect(await modelIsHere(model)).toBe(false);
      const progress: number[] = [];
      const fakeFetch: typeof fetch = async (input) => {
        const body = String(input).endsWith("/a") ? a : b;
        return new Response(body, { status: 200 });
      };
      await downloadModel(model, (done) => progress.push(done), undefined, fakeFetch);
      expect(await modelIsHere(model)).toBe(true);
      expect(progress.at(-1)).toBe(a.length + b.length);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
