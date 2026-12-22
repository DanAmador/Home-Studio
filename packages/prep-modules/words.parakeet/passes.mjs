// The words heard four times and voted on (comedy-pass 516): the recording's 16 kHz mono sound heard by hear.mjs as it
// is (A), from SHIFT on (B, half a window and half an encoder frame over), leveled (C: high-pass, denoise, level), and
// leveled from SHIFT on (D); the four lined up and
// voted on by vote.mjs; then every loud stretch of a second or more that no hearing put a word in, and that the crowd's
// laugh or applause doesn't explain, heard again alone on the leveled sound (±1 s), what comes back put in as a dispute.
//
//   node packages/prep-modules/words.parakeet/passes.mjs <recording> <out.json> [--model <dir>] [--tracks <tracks.json>] [--keep <dir>]
//
// --tracks names the recording's tracks.json in the store, whose audio-events curve tells a laugh from a voice; without
// it every loud silent stretch is heard again. --keep keeps the sounds and each hearing's words in <dir>.
// Out: { words: [{ text, start, end }], disputes, gaps: [{ from, to, heard }], stats }.
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { wavBytes, wavSamples } from "../wav.mjs";
import { insertDispute, SHIFT, shifted, silences, vote } from "./vote.mjs";

const HEAR = fileURLToPath(new URL("./hear.mjs", import.meta.url));
const RATE = 16000;
export const LEVEL = "highpass=f=100,afftdn=nf=-25,dynaudnorm=f=150:g=7";
const GAP_PAD = 1;
/** A silent stretch is loud when its mean energy is this share of the whole sound's (hear.mjs's own bar for dropped speech). */
const LOUD = 0.3;
/** The crowd's channels in the audio-events curve: a stretch they fill (mean of their frame-by-frame max) is a laugh, not a voice. */
const CROWD = ["laughter", "giggling", "snicker", "belly_laugh", "chuckle_chortle", "applause", "cheering", "clapping", "crowd"];
const LAUGHED = 0.5;
const ms = (s) => Math.round(s * 1000) / 1000;
const run = promisify(execFile);

/** One hearing by hear.mjs: its words, in seconds of `wav`. */
export function hear(wav, model, threads = 4) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HEAR], { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("exit", () => {
      const last = JSON.parse(out.trim().split("\n").at(-1) || "{}");
      if (last.words) resolve(last.words);
      else reject(new Error(`hear.mjs on ${wav}: ${last.failed ?? "no words"}`));
    });
    child.stdin.end(JSON.stringify({ wav, model, threads }));
  });
}

const ffmpeg = (args) => run("ffmpeg", ["-v", "error", "-y", ...args], { maxBuffer: 1 << 20 });
const pcm = ["-vn", "-ac", "1", "-ar", String(RATE), "-c:a", "pcm_s16le"];

/** The audio-events curve's crowd and speech, each a function from a stretch to its mean, from a tracks.json; null without one. */
export async function crowdOf(tracksFile) {
  if (!tracksFile) return null;
  const tracks = JSON.parse(await readFile(tracksFile, "utf8")).tracks;
  const t = tracks.find((x) => x.id === "audio-events" && x.kind === "curve");
  if (!t) return null;
  const bytes = await readFile(path.join(path.dirname(tracksFile), t.file));
  const channel = (label) => t.labels.indexOf(label);
  const at = (c, f) => (c < 0 ? 0 : bytes[c * t.frames + f] / 255);
  const mean = (value) => (from, to) => {
    const f0 = Math.max(0, Math.floor((from - t.start) / t.hop));
    const f1 = Math.min(t.frames, Math.max(f0 + 1, Math.ceil((to - t.start) / t.hop)));
    let sum = 0;
    for (let f = f0; f < f1; f++) sum += value(f);
    return sum / Math.max(1, f1 - f0);
  };
  const crowd = CROWD.map(channel);
  return { crowd: mean((f) => Math.max(...crowd.map((c) => at(c, f)))), speech: mean((f) => at(channel("speech"), f)) };
}

const energy = (samples, from, to) => {
  let e = 0;
  for (let i = from; i < to; i++) e += samples[i] * samples[i];
  return e / Math.max(1, to - from);
};

/** Runs `jobs` (functions giving promises) `width` at a time, results in order. */
async function pool(jobs, width) {
  const out = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    while (next < jobs.length) {
      const k = next++;
      out[k] = await jobs[k]();
    }
  }));
  return out;
}

/** The four hearings of `recording`, voted on, with its gaps heard again. `log` hears how it goes. */
export async function fourPasses({ recording, model, tracks, keep, log = () => {} }) {
  const began = Date.now();
  const dir = keep ?? (await mkdtemp(path.join(tmpdir(), "four-pass-")));
  await mkdir(dir, { recursive: true });
  try {
    const wav = (n) => path.join(dir, `${n}.wav`);
    await ffmpeg(["-i", recording, ...pcm, wav("a")]);
    // Cut from our own WAVs, so B and D start exactly SHIFT in (a seek in the recording lands on its codec's frames).
    await ffmpeg(["-i", wav("a"), "-af", LEVEL, ...pcm, wav("c")]);
    await Promise.all([ffmpeg(["-ss", String(SHIFT), "-i", wav("a"), ...pcm, wav("b")]), ffmpeg(["-ss", String(SHIFT), "-i", wav("c"), ...pcm, wav("d")])]);
    const timed = async (n) => {
      const t0 = Date.now();
      const words = await hear(wav(n), model);
      if (keep) await writeFile(path.join(dir, `${n}.json`), JSON.stringify({ words }));
      log(`hearing ${n.toUpperCase()}: ${words.length} words in ${Math.round((Date.now() - t0) / 1000)} s`);
      return { words, seconds: (Date.now() - t0) / 1000 };
    };
    const [a, b, c, d] = await Promise.all(["a", "b", "c", "d"].map(timed));
    const passes = { A: a.words, B: shifted(a.words, b.words), C: c.words, D: shifted(c.words, d.words) };
    const voted = vote(passes);
    let result = voted;

    const raw = wavSamples(await readFile(wav("a")), RATE);
    const seconds = raw.length / RATE;
    const whole = energy(raw, 0, raw.length);
    const crowd = await crowdOf(tracks);
    const stretches = silences(Object.values(passes), seconds).map(([from, to]) => ({
      from,
      to,
      loud: energy(raw, Math.round(from * RATE), Math.round(to * RATE)) / whole,
      crowd: crowd?.crowd(from, to) ?? 0,
      speech: crowd?.speech(from, to) ?? 0,
    }));
    const quiet = stretches.filter((s) => s.loud < LOUD).length;
    const laughed = stretches.filter((s) => s.loud >= LOUD && s.crowd >= LAUGHED && s.speech < s.crowd).length;
    const gaps = stretches.filter((s) => s.loud >= LOUD && !(s.crowd >= LAUGHED && s.speech < s.crowd));
    log(`${stretches.length} stretches no hearing has a word in: ${quiet} quiet, ${laughed} the crowd's, ${gaps.length} heard again`);

    const leveled = await readFile(wav("c"));
    const t0 = Date.now();
    const heard = await pool(
      gaps.map((g, k) => async () => {
        const lo = Math.max(0, g.from - GAP_PAD);
        const piece = path.join(dir, `gap-${k}.wav`);
        await writeFile(piece, wavBytes(wavSamples(leveled, RATE, lo, g.to + GAP_PAD - lo), RATE));
        const words = (await hear(piece, model, 2)).map((w) => ({ ...w, start: ms(w.start + lo), end: ms(w.end + lo) }));
        if (!keep) await rm(piece, { force: true });
        return words.filter((w) => w.start >= g.from && w.start < g.to);
      }),
      3,
    );
    const out = gaps.map((g, k) => ({ from: g.from, to: g.to, heard: heard[k].map((w) => w.text).join(" ") }));
    gaps.forEach((g, k) => {
      if (heard[k].length > 0) result = insertDispute(result, heard[k], { kind: "gap", from: g.from, to: g.to, readings: { gap: out[k].heard }, chosen: "gap" });
    });
    log(`gaps heard again in ${Math.round((Date.now() - t0) / 1000)} s: ${out.filter((g) => g.heard).length} gave words`);

    const disputed = result.disputes.reduce((n, d) => n + d.words.length, 0);
    const stats = {
      passes: Object.fromEntries(["A", "B", "C", "D"].map((p, k) => [p, { ...voted.stats[p], heardFor: Math.round([a, b, c, d][k].seconds) }])),
      words: result.words.length,
      settled: ms((result.words.length - disputed) / Math.max(1, result.words.length)),
      disputes: result.disputes.length,
      splits: result.disputes.filter((d) => d.kind === "split").length,
      stretches: { silent: stretches.length, quiet, laughed, reheard: gaps.length, gaveWords: out.filter((g) => g.heard).length },
      seconds: Math.round((Date.now() - began) / 1000),
    };
    return { words: result.words, disputes: result.disputes, gaps: out, stats };
  } finally {
    if (!keep) await rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const k = args.indexOf(`--${name}`);
    return k < 0 ? undefined : args.splice(k, 2)[1];
  };
  const model = flag("model") ?? path.join(homedir(), ".cache/hyperframes/parakeet/parakeet-tdt-0.6b-v3-int8");
  const tracks = flag("tracks");
  const keep = flag("keep");
  const [recording, outFile] = args;
  if (!recording || !outFile) {
    console.error("usage: node passes.mjs <recording> <out.json> [--model <dir>] [--tracks <tracks.json>] [--keep <dir>]");
    process.exit(2);
  }
  const result = await fourPasses({ recording, model, tracks, keep, log: (line) => console.error(line) });
  await writeFile(outFile, `${JSON.stringify(result, null, 1)}\n`);
  console.error(JSON.stringify(result.stats));
}
