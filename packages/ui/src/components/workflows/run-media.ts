import type { Export, ShowsAs } from "@homestudio/contract/api";
/**
 * The arithmetic behind a run's media views (inspects-runs 461): a recording's peaks as bars, words laid as boxes on a strip,
 * the ruler's ticks, a scene's picture seconds as the composition's, and the shots that land over a cut. Pure, so tested.
 */

/** The loudest peak in each of `bins` equal pieces of `from`–`to` (seconds of the recording); 0 outside the recording. */
export function binPeaks(peaks: readonly number[], perSecond: number, from: number, to: number, bins: number): number[] {
  const out: number[] = [];
  const step = (to - from) / bins;
  for (let b = 0; b < bins; b++) {
    const i0 = Math.max(0, Math.floor((from + b * step) * perSecond));
    const i1 = Math.min(peaks.length, Math.max(i0 + 1, Math.floor((from + (b + 1) * step) * perSecond)));
    let v = 0;
    for (let i = i0; i < i1; i++) v = Math.max(v, peaks[i] ?? 0);
    out.push(v);
  }
  return out;
}

/** Bars as one SVG path, a bin a unit wide, mirrored about the middle of `height`, the loudest bin (or `peak`) filling it, on a square-root scale so quiet sound still shows; never thinner than a hair. */
export function barsPath(bins: readonly number[], height: number, peak = Math.max(0, ...bins)): string {
  const mid = height / 2;
  return bins.map((v, b) => {
    const h = Math.max(0.5, Math.sqrt(Math.min(1, peak > 0 ? v / peak : 0)) * mid);
    return `M${b + 0.5} ${+(mid - h).toFixed(2)}V${+(mid + h).toFixed(2)}`;
  }).join("");
}

export interface StripWord {
  id: string;
  text: string;
  start: number;
  end: number;
  was?: [number, number];
}

/** A word on the strip, in pixels from its left: its box, its old box when it moved, and on which label row its text sits (null: no room). */
export interface WordBox extends StripWord {
  x: number;
  w: number;
  wasX?: number;
  wasW?: number;
  row: 0 | 1 | null;
}

/**
 * The words of `from`–`to` (seconds of the recording) laid on a strip at `px` pixels a second, each a box at its start–end. A label takes
 * the first of two rows where the last label on that row has ended; with neither free it is left out (the box stays, its text on hover).
 */
export function layoutWords(words: readonly StripWord[], from: number, to: number, px: number, charPx = 6.2): WordBox[] {
  const ends: [number, number] = [-Infinity, -Infinity];
  return words
    .filter((w) => w.end > from && w.start < to)
    .map((w) => {
      const x = (w.start - from) * px;
      const width = Math.max(1, (w.end - w.start) * px);
      const label = w.text.length * charPx + 4;
      const row = x >= ends[0] ? 0 : x >= ends[1] ? 1 : null;
      if (row !== null) ends[row] = x + label;
      return { ...w, x, w: width, row, ...(w.was ? { wasX: (w.was[0] - from) * px, wasW: Math.max(1, (w.was[1] - w.was[0]) * px) } : {}) };
    });
}

/** The ruler's ticks over `from`–`to` (seconds from the cut's start): every step of 1, 2, 5, 10, 30 or 60 s that leaves `minPx` between them. */
export function ticks(from: number, to: number, px: number, minPx = 48): number[] {
  const step = [1, 2, 5, 10, 30, 60, 120, 300, 600, 1800].find((s) => s * px >= minPx) ?? 3600;
  const out: number[] = [];
  for (let t = Math.ceil(from / step) * step; t <= to + 1e-9; t += step) out.push(t);
  return out;
}

/** A scene's place in its composition: from `start` for `seconds`, showing footage second `head + t × rate` at scene second `t`. */
export interface SceneTimes {
  slot: string;
  recording?: string;
  start: number;
  seconds: number;
  head: number;
  rate: number;
}

/** A second of a scene's picture as one of its composition, and back. */
export const pictureToComposition = (s: SceneTimes, p: number): number => s.start + (p - s.head) / (s.rate || 1);
export const compositionToPicture = (s: SceneTimes, c: number): number => s.head + (c - s.start) * (s.rate || 1);

/** One shot landing over a cut: when (seconds from the cut's start), the picture's second there, its kind, who is in it and why. */
export interface Landing {
  at: number;
  picture: number;
  recording: string;
  kind: string;
  people: string[];
  why: string;
}

/**
 * The shots of a scene's `shots` track (segments in its picture's seconds) that land over `cut` (seconds of the composition), in order:
 * each lands where it starts, or at the cut's (or the scene's) start when it began before.
 */
export function landings(scene: SceneTimes, segments: readonly { start: number; end: number; label?: string; tags?: string[]; title?: string }[], cut: { from: number; to: number }): Landing[] {
  if (!scene.recording) return [];
  const from = Math.max(cut.from, scene.start);
  const to = Math.min(cut.to, scene.start + scene.seconds);
  if (to <= from) return [];
  return segments
    .map((s) => ({ s, a: pictureToComposition(scene, s.start), b: pictureToComposition(scene, s.end) }))
    .filter(({ a, b }) => b > from + 1e-6 && a < to - 1e-6)
    .sort((x, y) => x.a - y.a)
    .map(({ s, a }) => {
      const land = Math.max(a, from);
      return { at: land - cut.from, picture: compositionToPicture(scene, land), recording: scene.recording!, kind: s.label ?? "shot", people: s.tags ?? [], why: s.title ?? "" };
    });
}

/** A format's shape (`9x16`) as width over height; null when it doesn't say. */
export function formatAspect(format: string | null | undefined): number | null {
  const m = /^(\d+)x(\d+)$/.exec(format ?? "");
  return m ? Number(m[1]) / Number(m[2]) : null;
}

/** Seconds as a ruler label: `-1s`, `0s`, `12s`, `1:05`. */
export function rulerLabel(t: number): string {
  const r = Math.round(t);
  if (Math.abs(r) < 60) return `${r}s`;
  const m = Math.floor(Math.abs(r) / 60);
  return `${r < 0 ? "-" : ""}${m}:${String(Math.abs(r) - m * 60).padStart(2, "0")}`;
}

/** A file a browser plays as sound only: a black video box over it shows nothing (inspects-runs 470). */
export const isSound = (file: string): boolean => /\.(wav|m4a|mp3|aac|flac|ogg|opus|aif|aiff)$/i.test(file);


const near = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 0.05;

/**
 * The render that shows this cut, or this whole composition: one made of the cut (by its id, or by the same range), newest first; a whole
 * composition's is one with no range and no cut. A stills render has no mp4 and is left out.
 */
export function renderOf(exports: readonly Export[], want: { cut?: string | null; from?: number | null; to?: number | null }): { done: Export | null; making: Export | null } {
  const mine = exports.filter((e) =>
    want.cut ? e.cut === want.cut || (want.from != null && want.to != null && near(e.range?.from, want.from) && near(e.range?.to, want.to)) : !e.range && !e.cut,
  );
  const newest = (xs: Export[]) => xs.sort((a, b) => (b.endedAt ?? b.enqueuedAt ?? "").localeCompare(a.endedAt ?? a.enqueuedAt ?? ""))[0] ?? null;
  return { done: newest(mine.filter((e) => e.state === "done" && e.file)), making: newest(mine.filter((e) => e.state === "queued" || e.state === "rendering")) };
}


/** The inspector's lanes, in the order steps make them (inspects-runs 475). */
export const LANES = ["sound", "words", "who", "shots", "camera"] as const;
export type Lane = (typeof LANES)[number];

/** The lane a step changes, from what it says it makes; null for a step that changes none (it shows them all, none lit). */
export function laneOf(shows: ShowsAs | null): Lane | null {
  return shows === "words" || shows === "who" || shows === "shots" || shows === "camera" ? shows : null;
}

/** Whether the inspector shows the words as transcribed (a step that makes words, or a whole recording) rather than as heard after later steps. */
export const rawWords = (shows: ShowsAs | null, spanKind: string): boolean => shows === "words" || spanKind === "recording";

/** Per-word speaker segments joined into turns: the same label with a gap under `join` seconds is one bar. */
export function turns(segments: readonly { label: string; start: number; end: number }[], join = 0.6): { label: string; start: number; end: number }[] {
  const out: { label: string; start: number; end: number }[] = [];
  for (const s of [...segments].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && last.label === s.label && s.start - last.end < join) last.end = Math.max(last.end, s.end);
    else out.push({ label: s.label, start: s.start, end: s.end });
  }
  return out;
}

export interface LineWord {
  id: string;
  text: string;
  start: number;
  end: number;
  who?: string | null;
}

/** Words as transcript lines: a new line where the speaker changes, after a sentence's end, or over a pause longer than `pause` seconds. */
export function transcriptLines(words: readonly LineWord[], pause = 1.2): { who: string | null; words: LineWord[] }[] {
  const lines: { who: string | null; words: LineWord[] }[] = [];
  let prev: LineWord | null = null;
  for (const w of [...words].sort((a, b) => a.start - b.start)) {
    const who = w.who ?? null;
    const line = lines[lines.length - 1];
    const breaks = !line || !prev || who !== line.who || /[.!?…]["»“”)]*$/.test(prev.text) || w.start - prev.end > pause;
    if (breaks) lines.push({ who, words: [w] });
    else line.words.push(w);
    prev = w;
  }
  return lines;
}

/** A label's colour on the who-said lane: a hue a label, the same each time. */
export function labelHue(label: string, labels: readonly string[]): number {
  const i = labels.indexOf(label);
  return ((i < 0 ? labels.length : i) * 137 + 25) % 360;
}
