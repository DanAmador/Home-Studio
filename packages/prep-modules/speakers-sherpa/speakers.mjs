// What speakers.sherpa does apart from running the models, kept free of them so a test can drive it with a fake
// diarizer: the sound, the diarizer's turns turned into speaker segments, and the words too quiet to be on the mic.
import { existsSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { wavSamples as readWav } from "../wav.mjs";

export const SAMPLE_RATE = 16000;

export class SpeakersError extends Error {}

/** The samples of a 16 kHz mono 16-bit WAV, as floats in [-1, 1] (the shared reader, ../wav.mjs). */
export function wavSamples(buffer) {
  try {
    return readWav(buffer, SAMPLE_RATE);
  } catch (error) {
    throw new SpeakersError(error.message);
  }
}

/** The words of a library transcript (or a words track body), those with a start and end. */
export function wordsOf(transcript) {
  const list = Array.isArray(transcript) ? transcript : transcript?.words;
  if (!Array.isArray(list)) throw new SpeakersError("The words input has no words list.");
  return list.filter((w) => w && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start).map((w) => ({ id: String(w.id ?? ""), text: String(w.text ?? ""), start: w.start, end: w.end }));
}

const round = (n) => Math.round(n * 1000) / 1000;

/** The median of a list of numbers, which it sorts a copy of. */
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The level of each word in dB of its samples' RMS (null for one with no samples or only silence). */
export function wordLevels(words, samples, rate = SAMPLE_RATE) {
  return words.map((w) => {
    const from = Math.max(0, Math.floor(w.start * rate));
    const to = Math.min(samples.length, Math.ceil(w.end * rate));
    if (to - from < 1) return null;
    let sum = 0;
    for (let i = from; i < to; i++) sum += samples[i] * samples[i];
    const rms = Math.sqrt(sum / (to - from));
    return rms > 0 ? 20 * Math.log10(rms) : null;
  });
}

/**
 * The stretches of off-mic words: those more than `db` under the median word's level, with the ones closer together than
 * `gap` seconds joined. `db` of 0 finds none.
 */
export function offMicSpans(words, levels, { db, gap }) {
  if (!(db > 0)) return { spans: [], median: null };
  const heard = levels.filter((l) => l !== null);
  if (heard.length === 0) return { spans: [], median: null };
  const mid = median(heard);
  const spans = [];
  words.forEach((w, i) => {
    if (levels[i] === null || levels[i] >= mid - db) return;
    const last = spans[spans.length - 1];
    if (last && w.start - last.end <= gap) last.end = Math.max(last.end, w.end);
    else spans.push({ start: w.start, end: w.end });
  });
  return { spans, median: round(mid) };
}

/**
 * The diarizer's turns ({ start, end, speaker: number }) as segments: a speaker's turns that are `gap` or less apart are
 * joined, turns shorter than `minSpeech` dropped, speakers named S1, S2 and on by how long each talks (the longest is
 * S1) once those with under `minShare` of all the talk (the longest never) are dropped as noise the clustering made a
 * person of (a laugh, a clap), and every off-mic span cut out of the turns and written as a `room` segment in their place, so no word sits under two.
 * `prefix` makes the ids: "<prefix>-<n>" in time order.
 */
export function segmentsOf(turns, room, { gap, minSpeech, minShare = 0, prefix }) {
  const by = new Map();
  for (const t of [...turns].sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (!(t.end > t.start)) continue;
    const list = by.get(t.speaker) ?? [];
    const last = list[list.length - 1];
    if (last && t.start - last.end <= gap) last.end = Math.max(last.end, t.end);
    else list.push({ start: t.start, end: t.end });
    by.set(t.speaker, list);
  }
  const talk = (s) => s.list.reduce((sum, t) => sum + (t.end - t.start), 0);
  const heard = [...by].map(([speaker, list]) => ({ speaker, list: list.filter((t) => t.end - t.start >= minSpeech) })).filter((s) => s.list.length > 0);
  heard.sort((a, b) => talk(b) - talk(a) || a.speaker - b.speaker);
  const all = heard.reduce((sum, s) => sum + talk(s), 0);
  const kept = heard.filter((s, i) => i === 0 || talk(s) >= all * minShare);
  const talked = {};
  const pieces = [];
  kept.forEach((s, rank) => {
    const label = `S${rank + 1}`;
    talked[label] = round(talk(s));
    for (const t of s.list) for (const [start, end] of carve(t, room)) pieces.push({ label, start, end });
  });
  for (const r of room) pieces.push({ label: "room", start: r.start, end: r.end });
  pieces.sort((a, b) => a.start - b.start || a.end - b.end);
  const segments = pieces.map((p, i) => ({ id: `${prefix}-${i + 1}`, label: p.label, start: round(p.start), end: round(p.end) }));
  return { segments, labels: [...kept.map((_, i) => `S${i + 1}`), ...(room.length > 0 ? ["room"] : [])], talked };
}

/** What is left of a turn when the off-mic spans are cut out, as [start, end] pairs of at least 20 ms. */
function carve(turn, room) {
  let rest = [[turn.start, turn.end]];
  for (const r of room) {
    if (r.end <= turn.start || r.start >= turn.end) continue;
    rest = rest.flatMap(([a, b]) => (r.end <= a || r.start >= b ? [[a, b]] : [[a, Math.min(b, r.start)], [Math.max(a, r.end), b]]));
  }
  return rest.filter(([a, b]) => b - a >= 0.02);
}

/** The sherpa-onnx-node package: in `dir` when it names one, else the one installed for the prep modules (their package.json). */
export function sherpaPackage(dir) {
  if (dir) {
    const hit = [dir, path.join(dir, "node_modules", "sherpa-onnx-node")].find((c) => existsSync(path.join(c, "package.json")));
    if (!hit) throw new SpeakersError(`There is no sherpa-onnx-node in ${dir}.`);
    return hit;
  }
  try {
    return path.dirname(createRequire(import.meta.url).resolve("sherpa-onnx-node/package.json"));
  } catch {
    throw new SpeakersError("sherpa-onnx-node is not installed for the prep modules: run pnpm install in HomeStudio, or give the sherpaDir param.");
  }
}

/** A diarizer over sherpa-onnx's: samples in, turns [{ start, end, speaker }] out. */
export function sherpaDiarizer(packageDir, { segmentation, embedding, count, threshold, minSpeech, minSilence, threads }) {
  const sherpa = createRequire(path.join(packageDir, "package.json"))(packageDir);
  const sd = new sherpa.OfflineSpeakerDiarization({
    segmentation: { pyannote: { model: segmentation }, numThreads: threads, debug: 0 },
    embedding: { model: embedding, numThreads: threads, debug: 0 },
    clustering: { numClusters: count ?? 0, threshold },
    minDurationOn: minSpeech,
    minDurationOff: minSilence,
  });
  if (sd.sampleRate !== SAMPLE_RATE) throw new SpeakersError(`The diarizer wants ${sd.sampleRate} Hz sound, and this is ${SAMPLE_RATE} Hz.`);
  return (samples) => sd.process(samples);
}
