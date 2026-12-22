// Parakeet run through sherpa-onnx-node directly, in a process of its own so the engine stays free while it hears.
// The input is one JSON document on stdin: { wav, model, threads? }, where `wav` is a 16 kHz mono 16-bit WAV of any
// length and `model` the folder with Parakeet TDT 0.6B v3's encoder, decoder, joiner and tokens. The sound is heard in
// windows of about a minute, each cut at the quietest 100 ms near its end, as HyperFrames does, so a long recording
// needs no pieces and no timeout of its own. Where someone spoke and no word came out (a second of loud silence, a word
// stretched over seconds) the stretch is heard again on a short window of the leveled sound and its words put in (516).
// `ffmpeg` (optional) is the binary that levels the sound. Lines out: {"progress": fraction} as windows finish, then
// {"words": [...], "gaps": [{from, to, heard}]} with each word's text, start and end in seconds of the whole sound and
// every stretch listened to again; a failure is {"failed": message} and exit 1.
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const WINDOW = 60;
const SLACK = 5;
const BLOCK = 0.1;
const RETRY_PAD = 0.5;
const say = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);

const meanEnergy = (samples, from, to) => {
  let energy = 0;
  for (let i = from; i < to; i++) energy += samples[i] * samples[i];
  return energy / Math.max(1, to - from);
};

/** Where the windows start and end, in samples: every `WINDOW` seconds, moved to the quietest 100 ms within `SLACK` of it. */
export function windowCuts(samples, rate, window = WINDOW, slack = SLACK) {
  const cuts = [0];
  const block = Math.round(rate * BLOCK);
  while (cuts.at(-1) + window * rate < samples.length) {
    const aim = cuts.at(-1) + window * rate;
    const lo = aim - slack * rate;
    const hi = Math.min(aim + slack * rate, samples.length);
    let best = hi;
    let least = Infinity;
    for (let s = lo; s + block <= hi; s += block) {
      const e = meanEnergy(samples, s, s + block);
      if (e < least) {
        least = e;
        best = s + block / 2;
      }
    }
    cuts.push(best);
  }
  if (samples.length > 0) cuts.push(samples.length);
  return cuts;
}

/** Stretches of a second or more between heard tokens that are loud (a third of the window's mean energy): speech the decode dropped. */
export function droppedSpeech(samples, rate, decoded) {
  if (decoded.tokens.length === 0) return [];
  const loud = 0.3 * meanEnergy(samples, 0, samples.length);
  const starts = [0, ...decoded.timestamps.map((t, i) => t + (decoded.durations?.[i] ?? 0))];
  const ends = [...decoded.timestamps, samples.length / rate];
  return starts.map((from, i) => [from, ends[i]]).filter(([from, to]) => to - from >= 1 && meanEnergy(samples, Math.round(from * rate), Math.round(to * rate)) > loud);
}

/** Tokens into words: a token that starts with a space starts a word, the rest join the word before. */
export function wordsOfWindows(windows) {
  const words = [];
  const ms = (s) => Math.round(s * 1000) / 1000;
  for (const w of windows) {
    w.tokens.forEach((text, i) => {
      const start = w.offset + (w.timestamps[i] ?? 0);
      const end = start + (w.durations?.[i] ?? 0);
      if (text.startsWith(" ") || words.length === 0) words.push({ text: text.trim(), start: ms(start), end: ms(end) });
      else {
        const last = words.at(-1);
        last.text += text;
        last.end = ms(end);
      }
    });
  }
  return words.filter((w) => w.text.length > 0);
}

function decodeWindow(recognizer, rate, samples, pad = 0) {
  const lead = Math.round(pad * rate);
  const padded = new Float32Array(lead + samples.length);
  padded.set(samples, lead);
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: rate, samples: padded });
  recognizer.decode(stream);
  const { tokens, timestamps, durations } = recognizer.getResult(stream);
  return { tokens, timestamps: timestamps.map((t) => Math.max(0, t - pad)), durations };
}

const GAP_MARGIN = 0.5;
const EDGE = 0.3;

/** Tokens grouped into words, each token with its start and duration. */
const tokenWords = (tokens) => {
  const words = [];
  for (const t of tokens) {
    if (t.text.startsWith(" ") || words.length === 0) words.push([t]);
    else words.at(-1).push(t);
  }
  return words;
};
const letters = (word) => word.map((t) => t.text).join("").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** How many words end `a` and start `b` alike. */
const overlap = (a, b) => {
  for (let n = Math.min(a.length, b.length); n > 0; n--) if (a.slice(-n).every((x, i) => x === b[i])) return n;
  return 0;
};

/**
 * The words heard again over a dropped stretch [from, to) put in among the window's own (HyperFrames' spliceGap,
 * Apache-2.0): only the patch's words that start inside the stretch, less any it repeats at either edge.
 */
export function spliceGap(decoded, patch, offset, [from, to]) {
  const tokens = (w, shift) => w.tokens.map((text, i) => ({ text, start: shift + w.timestamps[i], duration: w.durations?.[i] ?? 0 }));
  const kept = tokenWords(tokens(decoded, 0));
  const added = tokenWords(tokens(patch, offset)).filter(([first]) => first.start >= from && first.start < to);
  const before = kept.filter(([first]) => first.start < from).map(letters);
  const after = kept.filter(([first]) => first.start >= to).map(letters);
  const head = added.filter(([first]) => first.start < from + EDGE).map(letters);
  const tail = added.filter(([first]) => first.start >= to - EDGE).map(letters);
  const fresh = added.slice(overlap(before, head), added.length - overlap(tail, after)).map(([first, ...rest]) => [{ ...first, text: ` ${first.text.trimStart()}` }, ...rest]);
  const merged = [...kept, ...fresh].sort((a, b) => a[0].start - b[0].start).flat();
  return { tokens: merged.map((t) => t.text), timestamps: merged.map((t) => t.start), durations: merged.map((t) => t.duration) };
}

/** One window heard, with each stretch of speech it dropped heard again on its own and spliced in; else heard whole again with a lead-in. */
function hearWindow(recognizer, rate, slice) {
  let decoded = decodeWindow(recognizer, rate, slice);
  const gaps = droppedSpeech(slice, rate, decoded);
  let spliced = decoded;
  for (const [from, to] of gaps) {
    const lo = Math.max(0, from - GAP_MARGIN);
    const patch = decodeWindow(recognizer, rate, slice.subarray(Math.round(lo * rate), Math.round((to + GAP_MARGIN) * rate)), RETRY_PAD);
    spliced = spliceGap(spliced, patch, lo, [from, to]);
  }
  if (spliced.tokens.length > decoded.tokens.length) return spliced;
  if (gaps.length > 0) {
    const again = decodeWindow(recognizer, rate, slice, RETRY_PAD);
    if (again.tokens.length > decoded.tokens.length) return again;
  }
  return decoded;
}

/** The sound's own level filter for the second listen: high-pass, denoise, level (the same chain passes.mjs's leveled hearing used). */
export const LEVEL = "highpass=f=100,afftdn=nf=-25,dynaudnorm=f=150:g=7";
const SILENT = 1;
const STRETCHED = 1.5;
const LOUD = 0.3;
const SHORT = 10;
const GAP_PAD = 1;
/** Interjections a laugh or a breath gets heard as: not speech a gap should be given back. */
const NOISE = /^(?:ha|haha|hahaha|hah|ah|aha|oh|ooh|hm+|mm+|mhm|uh+|um+|huh)$/;

/**
 * Where someone spoke and no word came out (comedy-pass 516): each silence of a second or more between the words, and each word
 * stretched over 1.5 s or more (a word that long is the model spreading a dropped phrase over one token), whose raw sound is
 * loud, a third of the whole sound's mean energy. Disjoint by construction, so no sound is heard twice.
 */
export function suspects(words, samples, rate) {
  const seconds = samples.length / rate;
  const whole = meanEnergy(samples, 0, samples.length);
  const out = [];
  let reach = 0;
  for (const w of [...words, { start: seconds, end: seconds }]) {
    if (w.start - reach >= SILENT) out.push({ from: reach, to: w.start, word: null });
    if (w.end - w.start >= STRETCHED) out.push({ from: w.start, to: w.end, word: w });
    reach = Math.max(reach, w.end);
  }
  return out.filter((s) => meanEnergy(samples, Math.round(s.from * rate), Math.round(s.to * rate)) > LOUD * whole);
}

/**
 * `words` with each suspect stretch heard again on a window of at most 12 s of the leveled sound (`hearPiece(from, to)` gives the
 * words it hears, in seconds of the whole sound), the words that start inside the stretch put in, less interjections and any word
 * that repeats the one beside it (a stretched word itself stays: the word count never drops). `gaps` lists
 * every stretch listened to and what it gave.
 */
export async function fillGaps(words, stretches, hearPiece) {
  const added = [];
  const gaps = [];
  for (const s of stretches) {
    const heard = [];
    for (let from = s.from; from < s.to - 1e-9; from += SHORT) {
      const to = Math.min(s.to, from + SHORT);
      const lo = Math.max(0, from - GAP_PAD);
      const got = await hearPiece(lo, to + GAP_PAD);
      heard.push(...got.filter((w) => w.start >= from && w.start < to));
    }
    const kept = heard.filter((w) => !NOISE.test(w.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")));
    const near = words.filter((w) => Math.abs(w.start - s.from) < 1.5 || Math.abs(w.start - s.to) < 1.5);
    // A word is a repeat of the one beside it when one's letters hold the other's ("technical" beside "technically").
    const alike = (a, b) => {
      const x = letters([{ text: a }]);
      const y = letters([{ text: b }]);
      return x === y || (Math.min(x.length, y.length) >= 3 && (x.includes(y) || y.includes(x)));
    };
    const fresh = kept.filter((w) => !near.some((n) => alike(n.text, w.text) && Math.abs(n.start - w.start) < 1));
    added.push(...fresh);
    gaps.push({ from: Math.round(s.from * 1000) / 1000, to: Math.round(s.to * 1000) / 1000, ...(s.word ? { stretched: s.word.text } : {}), heard: fresh.map((w) => w.text).join(" ") });
  }
  const merged = [...words, ...added].sort((a, b) => a.start - b.start);
  return { words: merged, gaps };
}

/** The sound through `ffmpeg` with the level filter, as samples; null when ffmpeg isn't there or fails (the raw sound is heard then). */
async function leveledSamples(sherpa, ffmpeg, wav) {
  const { execFile } = await import("node:child_process");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(path.join(tmpdir(), "hear-level-"));
  try {
    const out = path.join(dir, "leveled.wav");
    await new Promise((resolve, reject) => execFile(ffmpeg, ["-v", "error", "-y", "-i", wav, "-af", LEVEL, "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", out], (e) => (e ? reject(e) : resolve())));
    return sherpa.readWave(out).samples;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const { wav, model, threads = 4, ffmpeg = "ffmpeg" } =JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const sherpa = require("sherpa-onnx-node");
  const file = (name) => path.join(model, name);
  const recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: file("encoder.int8.onnx"), decoder: file("decoder.int8.onnx"), joiner: file("joiner.int8.onnx") },
      tokens: file("tokens.txt"),
      numThreads: threads,
      provider: "cpu",
      debug: 0,
      modelType: "nemo_transducer",
    },
    decodingMethod: "greedy_search",
  });
  const wave = sherpa.readWave(wav);
  const cuts = windowCuts(wave.samples, wave.sampleRate);
  const windows = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const slice = wave.samples.subarray(cuts[k], cuts[k + 1]);
    const decoded = hearWindow(recognizer, wave.sampleRate, slice);
    windows.push({ offset: cuts[k] / wave.sampleRate, ...decoded });
    say({ progress: (k + 1) / (cuts.length - 1) });
  }
  const heard = wordsOfWindows(windows);
  const stretches = suspects(heard, wave.samples, wave.sampleRate);
  if (stretches.length === 0) {
    say({ words: heard, gaps: [] });
    return;
  }
  // The second listen is on the leveled sound, never the raw mix.
  const leveled = (await leveledSamples(sherpa, ffmpeg, wav)) ?? wave.samples;
  const out = await fillGaps(heard, stretches, async (lo, hi) => {
    const a = Math.round(lo * wave.sampleRate);
    const b = Math.min(leveled.length, Math.round(hi * wave.sampleRate));
    const decoded = decodeWindow(recognizer, wave.sampleRate, leveled.subarray(a, b), RETRY_PAD);
    return wordsOfWindows([{ offset: a / wave.sampleRate, ...decoded }]);
  });
  say({ words: out.words, gaps: out.gaps });
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  main().catch((error) => {
    say({ failed: String(error?.message ?? error).replace(/\s+/g, " ").trim() });
    process.exitCode = 1;
  });
}
