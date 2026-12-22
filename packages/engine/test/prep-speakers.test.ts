import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { beforeEach, describe, expect, it } from "vitest";
import type { PrepModuleManifest, PrepRecipe } from "@homestudio/contract/prep";
import type { Segment, Track } from "@homestudio/contract/tracks";
import { PrepCatalog } from "../src/prep/catalog";
import { PrepRunner } from "../src/prep/runner";
import { loadTracks } from "../src/tracks/body";
import { applyPatch, emptyEdits } from "../src/tracks/edits";
import { readTracks } from "../src/tracks/reader";
import { fixtureLibrary, manifest, writeModule } from "./prep-fixtures";
// The module's logic is plain code with no dependencies, so it is imported as it is.
// @ts-expect-error a .mjs file with no types
import { offMicSpans, segmentsOf, sherpaPackage, wavSamples, wordLevels } from "../../prep-modules/speakers-sherpa/speakers.mjs";

/**
 * The speakers.sherpa module (ticket 167) through the runner. The always-run tests put a fake sherpa-onnx-node (one that
 * answers fixed turns) behind the module's own code: the speaker labels by talk time, the off-mic words carved out into
 * `room`, and the words the engine's reader tags. The darwin test runs the real models on two voices made by `say`, when
 * the models are in SPEAKERS_MODELS_DIR (a folder with pyannote-segmentation-3-0.onnx and nemo_en_titanet_small.onnx, which the
 * module fetches into the store's models/sherpa-onnx on first use).
 */

const run = promisify(execFile);
const MODULE = path.resolve(__dirname, "../../prep-modules/speakers-sherpa");
const REC = "inbox/clip.mp4";
const RATE = 16000;

/** A 16 kHz mono 16-bit WAV of `seconds`, a tone at each word's level in dBFS (silence between). */
function wav(seconds: number, loud: { start: number; end: number; db: number }[]): Buffer {
  const n = Math.round(seconds * RATE);
  const data = Buffer.alloc(n * 2);
  for (const w of loud) {
    const amp = 10 ** (w.db / 20) * Math.SQRT2;
    for (let i = Math.floor(w.start * RATE); i < Math.min(n, Math.ceil(w.end * RATE)); i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 200 * i) / RATE) * amp * 32767), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8, "latin1");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "latin1");
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

/** Two people talking, 12 s: A (id 1 in the diarizer) talks for most of it, B (id 0) in the middle, and one quiet word between. */
const WORDS = [
  ["w0", "Hello", 0.2, 0.8], ["w1", "there", 1, 1.6], ["w2", "friend", 2, 2.6], ["w3", "how", 3, 3.4], ["w4", "are", 3.6, 4],
  ["w5", "Fine", 4.6, 5.2], ["w6", "thanks", 5.4, 6], ["w7", "and", 6.4, 6.8], ["w8", "you", 7, 7.6],
  ["w9", "mumble", 9, 9.4],
  ["w10", "Good", 10, 10.5], ["w11", "talk", 10.8, 11.5],
].map(([id, text, start, end]) => ({ id, text, start, end })) as { id: string; text: string; start: number; end: number }[];
const LOUD = WORDS.map((w) => ({ start: w.start, end: w.end, db: w.id === "w9" ? -50 : -20 }));
/** The diarizer's answer: ids come in no order of talk time, a blip of a third voice, and A's turn runs over the quiet word. */
const TURNS = [
  { start: 0.1, end: 4.2, speaker: 1 },
  { start: 4.5, end: 7.8, speaker: 0 },
  { start: 6, end: 6.1, speaker: 2 },
  { start: 8.9, end: 9.6, speaker: 1 },
  { start: 9.9, end: 11.6, speaker: 1 },
];

/** A fake sherpa-onnx-node: the config it was made with goes to $FAKE_SHERPA_LOG, and process() answers fixed turns. */
const FAKE_SHERPA = `
const { appendFileSync, readFileSync } = require("node:fs");
exports.OfflineSpeakerDiarization = class {
  constructor(config) { this.sampleRate = 16000; this.seen = []; appendFileSync(process.env.FAKE_SHERPA_LOG, JSON.stringify(config) + "\\n"); }
  process(samples) { appendFileSync(process.env.FAKE_SHERPA_LOG, "samples " + samples.length + "\\n"); return JSON.parse(readFileSync(__dirname + "/turns.json", "utf8")); }
};
`;

/** audio.fake copies the prepared WAV in as the pcm-16k-mono artifact; words.fake copies the prepared transcript. */
const copier = (what: string, from: string) => `
import { copyFileSync, readFileSync } from "node:fs";
const req = JSON.parse(readFileSync(0, "utf8"));
copyFileSync(${JSON.stringify(from)}, req.outputs.${what});
console.log(JSON.stringify({ done: {} }));
`;

let f: Awaited<ReturnType<typeof fixtureLibrary>>;
const files = (name: string) => path.join(f.base, name);
const meta = (name: string) => path.join(f.root, "inbox", ".meta", `clip.mp4.${name}`);
const json = async <T>(file: string) => JSON.parse(await readFile(file, "utf8")) as T;

const recipe = (params: Record<string, unknown> = {}): PrepRecipe => ({
  id: "who",
  name: "Who",
  steps: [{ id: "words", capability: "words" }, { id: "speakers", capability: "speakers", params }],
});

/** The module as the runner finds it in a copy with no setup (the fake needs no models), and the two fake feeders. */
async function runner(audio: Buffer, words: unknown, folders: string[] = [], turns: unknown = TURNS): Promise<PrepRunner> {
  const { id, ...rest } = JSON.parse(await readFile(path.join(MODULE, "prep-module.json"), "utf8")) as PrepModuleManifest;
  const copy = path.join(f.base, "speakers-copy");
  await mkdir(copy, { recursive: true });
  for (const name of ["run.mjs", "speakers.mjs", "models.mjs"]) await copyFile(path.join(MODULE, name), path.join(copy, name));
  // The shared WAV reader the module imports from beside its folder.
  await copyFile(path.join(MODULE, "..", "wav.mjs"), path.join(f.base, "wav.mjs"));
  await writeFile(path.join(copy, "prep-module.json"), JSON.stringify({ id, ...rest, run: { command: ["node", "run.mjs"], env: { FAKE_SHERPA_LOG: files("sherpa.log") } } }));
  await writeFile(files("audio.wav"), audio);
  await writeFile(files("words.json"), JSON.stringify(words));
  await writeModule(f.modules, manifest({ id: "audio.fake", takes: [{ name: "recording", kind: "recording" }], makes: [{ name: "pcm", kind: "artifact", format: "pcm-16k-mono", ext: "wav" }] }), copier("pcm", files("audio.wav")));
  await writeModule(f.modules, manifest({ id: "words.fake", takes: [{ name: "recording", kind: "recording" }], makes: [{ name: "transcript", kind: "words" }] }), copier("transcript", files("words.json")));
  const sherpa = path.join(f.base, "fake-sherpa");
  await mkdir(sherpa, { recursive: true });
  await writeFile(path.join(sherpa, "package.json"), JSON.stringify({ name: "sherpa-onnx-node", main: "index.js" }));
  await writeFile(path.join(sherpa, "index.js"), FAKE_SHERPA);
  await writeFile(path.join(sherpa, "turns.json"), JSON.stringify(turns));
  await writeFile(files("seg.onnx"), "not a model");
  await writeFile(files("emb.onnx"), "not a model");
  process.env.FAKE_SHERPA_LOG = files("sherpa.log");
  const catalog = new PrepCatalog({ folders: [f.modules, copy, ...folders] });
  await catalog.scan();
  return new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog });
}
const fakeParams = () => ({ minShare: 0, sherpaDir: files("fake-sherpa"), segmentationModel: files("seg.onnx"), embeddingModel: files("emb.onnx") });
const state = (r: Awaited<ReturnType<PrepRunner["run"]>>) => r.steps.find((s) => s.id === "speakers")!;
/** The speaker the reader gave each word (the contract's TranscriptWord has no field for it yet, so it is read as it is on the wire). */
const speakersRead = (read: ReturnType<typeof readTracks>): (string | undefined)[] =>
  (read.tracks.find((t) => t.id === "transcript") as Extract<Track, { kind: "words" }>).transcript.words.map((w) => (w as { speaker?: string }).speaker);
const sherpaLog = async () => (await readFile(files("sherpa.log"), "utf8").catch(() => "")).split("\n").filter(Boolean);

beforeEach(async () => {
  f = await fixtureLibrary();
});

describe("speakers.sherpa through the runner, with a fake diarizer", () => {
  it("labels the speakers S1, S2 by how long each talks, cuts the quiet word out into room, and the reader tags every word", async () => {
    const r = await runner(wav(12, LOUD), { words: WORDS, speakers: "speakers" });
    const result = await r.run(REC, recipe(fakeParams()));
    expect(result.steps.map((s) => [s.id, s.state, s.error])).toEqual([["words", "done", null], ["audio", "done", null], ["speakers", "done", null]]);
    expect(state(result).outputs.speakers).toMatchObject({ labels: ["S1", "S2", "room"] });

    const body = await json<Segment[]>(meta("speakers.json"));
    // The blip of a third voice is under minSpeech and gone; the diarizer's id 1 talks most so it is S1, and its turn
    // 8.9-11.6 (two turns 0.3 s apart, joined) is cut around the off-mic word 9.0-9.4. No two segments overlap, so no word sits under two labels.
    expect(body).toEqual([
      { id: "speakers-1", label: "S1", start: 0.1, end: 4.2 },
      { id: "speakers-2", label: "S2", start: 4.5, end: 7.8 },
      { id: "speakers-3", label: "S1", start: 8.9, end: 9 },
      { id: "speakers-4", label: "room", start: 9, end: 9.4 },
      { id: "speakers-5", label: "S1", start: 9.4, end: 11.6 },
    ]);
    for (const [i, s] of body.entries()) if (i > 0) expect(s.start).toBeGreaterThanOrEqual(body[i - 1]!.end);

    const index = await json<{ tracks: { id: string; kind: string; labels: string[]; made: { module: string } }[] }>(meta("tracks.json"));
    expect(index.tracks.find((t) => t.id === "speakers")).toMatchObject({ kind: "segments", labels: ["S1", "S2", "room"], made: { module: "speakers.sherpa" } });

    // What the engine reads: the words as they were, each with the speaker it overlaps most.
    const read = readTracks(await loadTracks(path.join(f.root, "inbox", ".meta"), REC, 12), emptyEdits(REC));
    expect(speakersRead(read)).toEqual(["S1", "S1", "S1", "S1", "S1", "S2", "S2", "S2", "S2", "room", "S1", "S1"]);
    expect(await json<{ words: unknown[] }>(meta("transcript.json"))).toMatchObject({ words: WORDS });
  });

  it("tags the words when the transcript names no speakers track, as a real Parakeet transcript doesn't", async () => {
    const r = await runner(wav(12, LOUD), { words: WORDS });
    await r.run(REC, recipe(fakeParams()));
    const read = readTracks(await loadTracks(path.join(f.root, "inbox", ".meta"), REC, 12), emptyEdits(REC));
    expect(speakersRead(read)).toEqual(["S1", "S1", "S1", "S1", "S1", "S2", "S2", "S2", "S2", "room", "S1", "S1"]);
  });

  it("hands the diarizer its params, and a known count and the threshold change what ran", async () => {
    const r = await runner(wav(12, LOUD), { words: WORDS });
    await r.run(REC, recipe({ ...fakeParams(), count: 2, minSpeech: 0.5, minSilence: 0.25, threads: 2 }));
    const [config, samples] = await sherpaLog();
    expect(JSON.parse(config!)).toMatchObject({ segmentation: { pyannote: { model: files("seg.onnx") }, numThreads: 2 }, embedding: { model: files("emb.onnx") }, clustering: { numClusters: 2, threshold: 1 }, minDurationOn: 0.5, minDurationOff: 0.25 });
    expect(samples).toBe(`samples ${12 * RATE}`);
    // Unset, the count is left to the clustering: sherpa reads 0 as "find it".
    await r.run(REC, recipe({ ...fakeParams(), threshold: 0.7 }));
    expect(JSON.parse((await sherpaLog())[2]!)).toMatchObject({ clustering: { numClusters: 0, threshold: 0.7 } });
  });

  it("turns the off-mic words off with offMicDb 0, and lets a quieter level through with a larger one", async () => {
    const r = await runner(wav(12, LOUD), { words: WORDS });
    const none = await r.run(REC, recipe({ ...fakeParams(), offMicDb: 0 }));
    expect(state(none).outputs.speakers!.labels).toEqual(["S1", "S2"]);
    expect((await json<Segment[]>(meta("speakers.json"))).some((s) => s.label === "room")).toBe(false);
    const wide = await r.run(REC, recipe({ ...fakeParams(), offMicDb: 40 }));
    expect(state(wide).outputs.speakers!.labels).toEqual(["S1", "S2"]);
    const tight = await r.run(REC, recipe({ ...fakeParams(), offMicDb: 15 }));
    expect(state(tight).outputs.speakers!.labels).toEqual(["S1", "S2", "room"]);
  });

  it("keeps the owner's name for a speaker through a re-run that changes the speakers", async () => {
    const r = await runner(wav(12, LOUD), { words: WORDS, speakers: "speakers" });
    await r.run(REC, recipe(fakeParams()));
    const meta_ = path.join(f.root, "inbox", ".meta");
    const edits = applyPatch(await loadTracks(meta_, REC, 12), emptyEdits(REC), { labels: { speakers: { S2: { name: "Heckler" } } } });
    // The diarizer now hears the same two voices a little differently, and a third one ahead of them.
    await writeFile(path.join(f.base, "fake-sherpa", "turns.json"), JSON.stringify([...TURNS.map((t) => ({ ...t, start: t.start + 0.1 })), { start: 12, end: 13, speaker: 3 }]));
    const again = await r.run(REC, recipe({ ...fakeParams(), threshold: 0.6 }));
    expect(state(again).state).toBe("done");
    const read = readTracks(await loadTracks(meta_, REC, 13), edits);
    expect(read.tracks.find((t) => t.id === "speakers")!.names.filter((n) => n.name)).toEqual([{ id: "S2", name: "Heckler", link: null }]);
    expect(read.edits.lost ?? []).toEqual([]);
  });

  it("is a hit the second time and runs again when the params change", async () => {
    const r = await runner(wav(12, LOUD), { words: WORDS });
    await r.run(REC, recipe(fakeParams()));
    expect((await r.run(REC, recipe(fakeParams()))).steps.map((s) => s.hit)).toEqual([true, true, true]);
    expect((await sherpaLog()).filter((l) => l.startsWith("samples")).length).toBe(1);
    expect(state(await r.run(REC, recipe({ ...fakeParams(), threshold: 0.8 }))).hit).toBe(false);
  });

  it("writes only room, or nothing, for a recording where no voice is heard", async () => {
    const r = await runner(wav(12, LOUD), { words: WORDS }, [], []);
    const run1 = await r.run(REC, recipe({ ...fakeParams(), offMicDb: 0 }));
    expect(state(run1).state).toBe("done");
    expect(await json<Segment[]>(meta("speakers.json"))).toEqual([]);
    expect(state(run1).outputs.speakers!.labels).toEqual([]);
  });

  it("fails and says so when the models or sherpa-onnx-node are not there", async () => {
    const r = await runner(wav(12, LOUD), { words: WORDS });
    const noModel = await r.run(REC, recipe({ ...fakeParams(), embeddingModel: files("nothing.onnx") }));
    expect(state(noModel).state).toBe("failed");
    expect(state(noModel).error).toMatch(/model .*nothing\.onnx is missing/);
    const noSherpa = await r.run(REC, recipe({ ...fakeParams(), sherpaDir: files("nowhere") }));
    expect(state(noSherpa).error).toMatch(/no sherpa-onnx-node in .*nowhere/i);
    expect(await readFile(meta("speakers.json"), "utf8").catch(() => null)).toBeNull();
  });
});

describe("the module's pieces", () => {
  it("reads a WAV's samples, and refuses one that is not 16 kHz mono", () => {
    const samples = wavSamples(wav(1, [{ start: 0, end: 1, db: -6 }])) as Float32Array;
    expect(samples.length).toBe(RATE);
    expect(Math.max(...samples)).toBeGreaterThan(0.45);
    const stereo = wav(1, []);
    stereo.writeUInt16LE(2, 22);
    expect(() => wavSamples(stereo)).toThrow(/16 kHz mono/);
    expect(() => wavSamples(Buffer.from("not a wav file at all, but long enough to try 12345"))).toThrow(/not a WAV/);
  });

  it("finds the off-mic words by their level against the median word", () => {
    const words = WORDS;
    const levels = wordLevels(words, wavSamples(wav(12, LOUD))) as (number | null)[];
    expect(levels[0]).toBeCloseTo(-20, 0);
    expect(levels[9]).toBeCloseTo(-50, 0);
    expect(offMicSpans(words, levels, { db: 15, gap: 0.5 })).toEqual({ spans: [{ start: 9, end: 9.4 }], median: expect.closeTo(-20, 0) });
    expect(offMicSpans(words, levels, { db: 0, gap: 0.5 })).toEqual({ spans: [], median: null });
    // Two quiet words close together are one room span.
    const quiet = [...levels];
    quiet[10] = -50;
    expect(offMicSpans(words, quiet, { db: 15, gap: 0.7 }).spans).toEqual([{ start: 9, end: 10.5 }]);
  });

  it("joins a speaker's near turns, names speakers by talk time, and breaks a tie by the diarizer's id", () => {
    const turns = [
      { start: 0, end: 1, speaker: 7 },
      { start: 1.2, end: 2, speaker: 7 },
      { start: 3, end: 4.8, speaker: 4 },
      { start: 5, end: 5.8, speaker: 9 },
    ];
    const { segments, labels, talked } = segmentsOf(turns, [], { gap: 0.5, minSpeech: 0.3, prefix: "who" });
    expect(segments).toEqual([
      { id: "who-1", label: "S1", start: 0, end: 2 },
      { id: "who-2", label: "S2", start: 3, end: 4.8 },
      { id: "who-3", label: "S3", start: 5, end: 5.8 },
    ]);
    expect(labels).toEqual(["S1", "S2", "S3"]);
    expect(talked).toEqual({ S1: 2, S2: 1.8, S3: 0.8 });
  });

  it("drops a voice with too little of the talk, but never the one that talks most", () => {
    const turns = [{ start: 0, end: 40, speaker: 0 }, { start: 41, end: 60, speaker: 1 }, { start: 61, end: 62, speaker: 2 }, { start: 90, end: 91, speaker: 3 }];
    const { segments, labels } = segmentsOf(turns, [], { gap: 0.5, minSpeech: 0.3, minShare: 0.05, prefix: "who" });
    expect(labels).toEqual(["S1", "S2"]);
    expect(segments.map((s: Segment) => [s.label, s.start, s.end])).toEqual([["S1", 0, 40], ["S2", 41, 60]]);
    expect(segmentsOf([{ start: 0, end: 1, speaker: 5 }], [], { gap: 0.5, minSpeech: 0.3, minShare: 0.9, prefix: "who" }).labels).toEqual(["S1"]);
  });

  it("finds the sherpa-onnx-node installed for the prep modules, not HyperFrames' cache, and says so for a folder without one", () => {
    expect(sherpaPackage("")).toBe(realpathSync(path.join(MODULE, "..", "node_modules", "sherpa-onnx-node")));
    expect(() => sherpaPackage(path.join(tmpdir(), "no-such-folder"))).toThrow(/no sherpa-onnx-node in/);
  });
});

/** The real models on two voices made by `say`, on a Mac with sherpa-onnx-node installed and the models in SPEAKERS_MODELS_DIR. */
const models = process.env.SPEAKERS_MODELS_DIR;
const have = process.platform === "darwin" && Boolean(models) && existsSync(path.join(models!, "pyannote-segmentation-3-0.onnx")) && existsSync(path.join(models!, "nemo_en_titanet_small.onnx"));
let sherpaDir = "";
try {
  sherpaDir = sherpaPackage("") as string;
} catch {
  sherpaDir = "";
}

describe.skipIf(!have || sherpaDir === "")("the speakers.sherpa module with the real models", () => {
  it("tells two voices apart, in turns, and gives each utterance its speaker", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "homestudio-speakers-"));
    const lines: [string, string][] = [
      ["Samantha", "Good evening everyone and welcome to the show tonight, we have a lot to talk about."],
      ["Daniel", "Thank you very much for having me, it is a real pleasure to be here with you all."],
      ["Samantha", "Let us start with the question that everybody keeps asking me about the weather."],
      ["Daniel", "Well, I think the honest answer is that nobody really knows what will happen next week."],
      ["Samantha", "That is a fair point, and I would like to hear more about how you came to think so."],
      ["Daniel", "It started a long time ago when I was a boy living near the sea on a very small island."],
    ];
    const parts: string[] = [];
    const words: { id: string; text: string; start: number; end: number }[] = [];
    let at = 0;
    for (const [i, [voice, text]] of lines.entries()) {
      const out = path.join(dir, `u${i}.wav`);
      await run("say", ["-v", voice, "-o", path.join(dir, `u${i}.aiff`), text]);
      await run("ffmpeg", ["-v", "error", "-y", "-i", path.join(dir, `u${i}.aiff`), "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", out]);
      const seconds = (await readFile(out)).length / 2 / RATE;
      words.push({ id: `u${i}`, text, start: Math.round(at * 100) / 100, end: Math.round((at + seconds) * 100) / 100 });
      at += seconds + 0.8;
      parts.push(out);
    }
    const all = Buffer.concat(await Promise.all(parts.map(async (p, i) => Buffer.concat([(await readFile(p)).subarray(44), Buffer.alloc(i < parts.length - 1 ? Math.round(0.8 * RATE) * 2 : 0)]))));
    const audio = wav(0, []);
    audio.writeUInt32LE(all.length, 40);
    audio.writeUInt32LE(36 + all.length, 4);
    const input = Buffer.concat([audio.subarray(0, 44), all]);

    const r = await runner(input, { words, speakers: "speakers" });
    const result = await r.run(REC, recipe({ count: 2, offMicDb: 0, sherpaDir, segmentationModel: path.join(models!, "pyannote-segmentation-3-0.onnx"), embeddingModel: path.join(models!, "nemo_en_titanet_small.onnx") }));
    expect(state(result)).toMatchObject({ state: "done", error: null });
    const read = readTracks(await loadTracks(path.join(f.root, "inbox", ".meta"), REC, 12), emptyEdits(REC));
    const heard = speakersRead(read);
    // Two people: the odd utterances are one voice and the even ones the other, whichever of S1 and S2 each is.
    expect(new Set(heard)).toEqual(new Set(["S1", "S2"]));
    expect(heard[0]).toBe(heard[2]);
    expect(heard[0]).toBe(heard[4]);
    expect(heard[1]).toBe(heard[3]);
    expect(heard[1]).toBe(heard[5]);
    expect(heard[0]).not.toBe(heard[1]);
  }, 120_000);
});
