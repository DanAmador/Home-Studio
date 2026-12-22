import { existsSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { analyzeMusicFromBuffer } from "@hyperframes/core/beats";
import { decode, fileIn } from "./audio";
import type { CompositionFolders } from "./record";
import { replaceFile } from "../replace-file";

/**
 * A music file's beats (the Script's music moments): found once, locally, and kept beside the file as
 * `audio/<file>.beats.json` (the folder is git-ignored, as the peaks and transcripts are). The detector is
 * HyperFrames' own, the one its `beats` command runs, `analyzeMusicFromBuffer`, fed the file decoded by
 * ffmpeg to mono floats so it needs no browser. A cached analysis is good while the file's size and
 * modified time are the ones it was made from. One file is analysed at a time, and one that failed isn't
 * tried again until the file changes, so asking for it from the Script never loops.
 */

export interface BeatAnalysis {
  version: 1;
  file: string;
  size: number;
  mtimeMs: number;
  bpm: number | null;
  confidence: "high" | "low" | "uncertain";
  /** Each beat's second in the file, and its loudness 0–1. */
  beats: { time: number; strength: number }[];
  /** The beats that start a bar of four. */
  downbeats: number[];
  /** Where the music gets louder or quieter, at the start of a bar. */
  sections: { time: number; change: "louder" | "quieter" }[];
}

const RATE = 44100;
const BAR = 4;
/** A bar this much louder than the four before it, or quieter by the same, starts a section. */
const SECTION_RATIO = 1.35;
/** Sections are at least this many bars apart, and a cut of fewer bars than `MIN_BARS` has none. */
const SECTION_GAP = 4;
const MIN_BARS = 8;

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/**
 * The bars of a run of beats, by the loudness the detector gave them. Pure.
 *
 * - **Downbeats:** of the four phases, the one whose every-fourth beats are loudest on average.
 * - **Sections:** a bar's loudness is the mean of its four beats. A section starts at a bar at least 1.35× the
 *   mean of the four bars before it, or at most that mean over 1.35, and at least four bars after the previous
 *   section. A cut of fewer than eight whole bars has none.
 */
export function barsOf(beats: { time: number; strength: number }[]): { downbeats: number[]; sections: BeatAnalysis["sections"] } {
  if (!beats.length) return { downbeats: [], sections: [] };
  let phase = 0;
  let best = -1;
  for (let p = 0; p < Math.min(BAR, beats.length); p++) {
    const loud = mean(beats.filter((_, i) => i >= p && (i - p) % BAR === 0).map((b) => b.strength));
    if (loud > best + 1e-9) {
      best = loud;
      phase = p;
    }
  }
  const downbeats = beats.filter((_, i) => i >= phase && (i - phase) % BAR === 0).map((b) => b.time);
  const bars: { time: number; loud: number }[] = [];
  for (let i = phase; i + BAR <= beats.length; i += BAR) bars.push({ time: beats[i]!.time, loud: mean(beats.slice(i, i + BAR).map((b) => b.strength)) });
  const sections: BeatAnalysis["sections"] = [];
  if (bars.length < MIN_BARS) return { downbeats, sections };
  let last = -Infinity;
  for (let j = BAR; j < bars.length; j++) {
    if (j - last < SECTION_GAP) continue;
    const before = mean(bars.slice(j - BAR, j).map((b) => b.loud));
    if (before <= 0) continue;
    const loud = bars[j]!.loud;
    const change = loud >= before * SECTION_RATIO ? "louder" : loud <= before / SECTION_RATIO ? "quieter" : null;
    if (!change) continue;
    sections.push({ time: bars[j]!.time, change });
    last = j;
  }
  return { downbeats, sections };
}

const cacheOf = (io: CompositionFolders, name: string, file: string) => `${fileIn(io, name, file)}.beats.json`;

/** The cached analysis, when it was made from the file as it is now. */
export async function beatsOf(io: CompositionFolders, name: string, file: string): Promise<BeatAnalysis | null> {
  const audio = fileIn(io, name, file);
  const [made, at] = await Promise.all([readFile(cacheOf(io, name, file), "utf8").then((t) => JSON.parse(t) as BeatAnalysis, () => null), stat(audio).catch(() => null)]);
  if (!made || !at || made.version !== 1 || made.size !== at.size || Math.abs(made.mtimeMs - at.mtimeMs) > 1) return null;
  return made;
}

/** Tells the page; a listener that throws is the page's trouble, never the analysis's. */
function told(io: CompositionFolders, name: string, file: string): void {
  try {
    io.beatsChanged(name, file);
  } catch {
    // Nobody to tell.
  }
}

/** Files being analysed, by path, and those that failed, by path and the file's size and time then. */
const running = new Map<string, Promise<BeatAnalysis | null>>();
const failed = new Set<string>();
/** One analysis at a time, in the order they were asked for. */
let turn: Promise<unknown> = Promise.resolve();

/**
 * Analyses a sound file's beats and keeps them beside it, telling `io.beatsChanged` once they're there. One at
 * a time; null for a file that's gone or can't be read, which is not tried again until the file changes.
 */
export function analyseBeats(io: CompositionFolders, name: string, file: string): Promise<BeatAnalysis | null> {
  const audio = fileIn(io, name, file);
  const going = running.get(audio);
  if (going) return going;
  const run = async (): Promise<BeatAnalysis | null> => {
    const at = await stat(audio).catch(() => null);
    if (!at || !existsSync(audio)) return null;
    const key = `${audio}@${at.size}:${Math.round(at.mtimeMs)}`;
    const kept = await beatsOf(io, name, file);
    if (kept) return kept;
    if (failed.has(key)) return null;
    try {
      const samples = await decode(io.ffmpeg, audio, RATE);
      const seconds = samples.length / RATE;
      const heard = await analyzeMusicFromBuffer({ getChannelData: () => samples, sampleRate: RATE, duration: seconds, length: samples.length, numberOfChannels: 1 } as unknown as Parameters<typeof analyzeMusicFromBuffer>[0]);
      const beats = heard.beatTimes.map((time, i) => ({ time: r3(time), strength: r3(heard.beatStrengths[i] ?? 0.5) }));
      const made: BeatAnalysis = { version: 1, file, size: at.size, mtimeMs: at.mtimeMs, bpm: heard.bpm, confidence: heard.bpmConfidence, beats, ...barsOf(beats) };
      const cache = cacheOf(io, name, file);
      await writeFile(`${cache}.part`, JSON.stringify(made));
      await replaceFile(`${cache}.part`, cache);
      told(io, name, file);
      return made;
    } catch {
      failed.add(key);
      told(io, name, file);
      return null;
    }
  };
  const job = turn.then(run, run);
  turn = job.catch(() => undefined);
  running.set(audio, job);
  void job.finally(() => running.delete(audio));
  return job;
}
