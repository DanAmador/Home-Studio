import { decode } from "../../compositions/audio";
import { hostMedia } from "../../media";
import type { Ref, StepDef } from "../nodes";

/**
 * The Sync node (workflows map, tickets 291 and 302): where each clip starts on a reference's sound, for a gig's cameras,
 * recorders and lapels, or a screen recording and its mic. A clip may cover only a slice of the reference, or reach before it
 * or past it, so the whole length of every clip is read: a coarse pass cross-correlates the loudness envelopes (100 Hz) over
 * every lag, and GCC-PHAT (whitened, so a gain change doesn't matter) refines the best lag at 5 to 180 points along the overlap,
 * through which a line gives the offset at the clip's first sample and its clock's drift (ticket 319). How
 * sure is how far the envelope's best peak stands above the next one. A gig has several references (one per room recorder:
 * no one of them covers the whole night), so Sync makes one offsets value per reference.
 */

/** Samples per second the sound is read at: a lag is 0.25 ms, far inside a frame. */
const RATE = 4000;
/** Frames per second of the loudness envelope, so the coarse lag is good to 10 ms. */
const ENVELOPE_HZ = 100;
/** The envelope's own running mean over this many seconds is taken off, so a loud scene doesn't match a loud scene elsewhere. */
const SMOOTH_S = 2;
/** The coarse search's second peak is the best one more than this many seconds from the first. */
const GUARD_S = 2;
/** The least overlap, in seconds, a lag may have to count (a shorter clip may have all of it): a sliver of overlap correlates by chance. */
const MIN_OVERLAP_S = 20;
/** The best peak over the next one at which a clip counts as placed: confidence 0.5, between the ≈1.0 of a wrong clip and the 2.6 or more of a right one (gig of 2026-10-30). */
const PLACED = 2;
/** Seconds of the clip the GCC-PHAT refinement reads at each of its points along the overlap: a room's echoes move one point's peak by ±10 ms whatever its length (gig of 2026-10-30), so many short points beat a few long ones. */
const REFINE_S = 5;
/** Seconds of overlap per refinement point: 180 points on a 45-minute camera, decoded in about 13 s. */
const POINT_EVERY_S = 15;
/** The least spread, in seconds, of the points a drift is fitted on: over less, a point's ±10 ms is a slope of hundreds of ppm, and a clip that short drifts under 6 ms either side of its middle. */
const DRIFT_SPAN_S = 300;
/** Seconds either way of the offset found so far that a point's GCC-PHAT looks: the coarse lag is good to 10 ms, drift to 100 ms. */
const WINDOW_S = 2;

/** In-place radix-2 FFT of `re`/`im` (length a power of two); `inverse` without the 1/n, which no peak needs. */
export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const step = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(step);
    const wi = Math.sin(step);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
        [cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr];
      }
    }
  }
}

const spectrum = (x: Float32Array, n: number): [Float64Array, Float64Array] => {
  const re = new Float64Array(n);
  re.set(x.subarray(0, n));
  const im = new Float64Array(n);
  fft(re, im);
  return [re, im];
};

/**
 * Where `clip` starts on `reference` (both at `rate`), within ±`window` seconds: `offset_s` is the reference's time at the clip's
 * first sample, `confidence` 1 − (the highest peak more than 50 ms from the best) / (the best), 0 for silence.
 */
export function offsetOf(reference: Float32Array, clip: Float32Array, rate: number, window: number): { offset_s: number; confidence: number } {
  const w = Math.round(window * rate);
  // Long enough that no lag within ±w wraps onto another (n ≥ the longer + w).
  let n = 1;
  while (n < Math.max(reference.length, clip.length) + w) n <<= 1;
  const [yr, yi] = spectrum(reference, n);
  const [xr, xi] = spectrum(clip, n);
  // GCC-PHAT: Y·conj(X), each bin divided by its magnitude.
  for (let k = 0; k < n; k++) {
    const r = yr[k]! * xr[k]! + yi[k]! * xi[k]!;
    const i = yi[k]! * xr[k]! - yr[k]! * xi[k]!;
    const m = Math.hypot(r, i) + 1e-12;
    yr[k] = r / m;
    yi[k] = i / m;
  }
  fft(yr, yi, true);
  // Lag k (reference[t + k] ≈ clip[t]) is at index k, a negative one at n + k.
  const at = (k: number) => yr[k < 0 ? n + k : k]!;
  let best = -w;
  for (let k = -w; k <= w; k++) if (at(k) > at(best)) best = k;
  const guard = Math.round(0.05 * rate);
  let second = 0;
  for (let k = -w; k <= w; k++) if (Math.abs(k - best) > guard && at(k) > second) second = at(k);
  const peak = at(best);
  return { offset_s: best / rate, confidence: peak > 0 ? Math.max(0, 1 - second / peak) : 0 };
}

/** The loudness of `x` in each hundredth of a second, as log energy of the first difference with its own 2 s running mean taken off. */
export function envelope(x: Float32Array, rate: number): Float32Array {
  const hop = Math.round(rate / ENVELOPE_HZ);
  const frames = Math.floor(x.length / hop);
  const e = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) sum += (x[i]! - (i > 0 ? x[i - 1]! : 0)) ** 2;
    e[f] = Math.log(sum / hop + 1e-8);
  }
  const sums = new Float64Array(frames + 1);
  for (let f = 0; f < frames; f++) sums[f + 1] = sums[f]! + e[f]!;
  const half = Math.round((SMOOTH_S * ENVELOPE_HZ) / 2);
  const out = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const a = Math.max(0, f - half);
    const b = Math.min(frames, f + half + 1);
    out[f] = e[f]! - (sums[b]! - sums[a]!) / (b - a);
  }
  return out;
}

/**
 * Where the envelope `clip` starts on the envelope `reference`, over every lag (a negative one: the clip starts before the
 * reference), by FFT cross-correlation normalised by the overlap's own energy: `lag_s`, and `ratio`, the best peak over the
 * best more than 2 s from it (a lag with less than 20 s of overlap, or beyond `limit_s` when given, isn't looked at).
 */
export function coarseLag(reference: Float32Array, clip: Float32Array, limit_s?: number): { lag_s: number; ratio: number } {
  const n = reference.length;
  const m = clip.length;
  let size = 1;
  while (size < n + m) size <<= 1;
  const [yr, yi] = spectrum(reference, size);
  const [xr, xi] = spectrum(clip, size);
  for (let k = 0; k < size; k++) {
    const r = yr[k]! * xr[k]! + yi[k]! * xi[k]!;
    yi[k] = yi[k]! * xr[k]! - yr[k]! * xi[k]!;
    yr[k] = r;
  }
  fft(yr, yi, true);
  const squares = (x: Float32Array) => {
    const sums = new Float64Array(x.length + 1);
    x.forEach((v, i) => (sums[i + 1] = sums[i]! + v * v));
    return sums;
  };
  const er = squares(reference);
  const ec = squares(clip);
  const minOverlap = Math.min(MIN_OVERLAP_S * ENVELOPE_HZ, n, m);
  const limit = limit_s === undefined ? Infinity : Math.round(limit_s * ENVELOPE_HZ);
  // Lag k (reference[t + k] ≈ clip[t]) is at index k, a negative one at size + k.
  const first = -(m - 1);
  const score = new Float64Array(n + m - 1).fill(-Infinity);
  let best = -1;
  for (let k = first; k < n; k++) {
    const from = Math.max(0, -k);
    const to = Math.min(m, n - k);
    if (to - from < minOverlap || Math.abs(k) > limit) continue;
    const i = k - first;
    score[i] = yr[k < 0 ? size + k : k]! / Math.sqrt((er[to + k]! - er[from + k]!) * (ec[to]! - ec[from]!) + 1e-12);
    if (best < 0 || score[i]! > score[best]!) best = i;
  }
  if (best < 0 || score[best]! <= 0) return { lag_s: 0, ratio: 1 };
  const guard = GUARD_S * ENVELOPE_HZ;
  let second = 0;
  for (let i = 0; i < score.length; i++) if (Math.abs(i - best) > guard && score[i]! > second) second = score[i]!;
  return { lag_s: (best + first) / ENVELOPE_HZ, ratio: second > 0 ? score[best]! / second : Infinity };
}

/** A clip as Sync places it: its file, how long its sound runs and its loudness envelope. */
interface Sound {
  recording: string;
  file: string;
  picture: boolean;
  seconds: number;
  envelope: Float32Array;
  /** Its mean square in each second, for its level against the reference's. */
  power: Float64Array;
}

/** The mean square of `x` in each whole second. */
export function powerPerSecond(x: Float32Array, rate: number): Float64Array {
  const out = new Float64Array(Math.floor(x.length / rate));
  for (let s = 0; s < out.length; s++) {
    let sum = 0;
    for (let i = s * rate; i < (s + 1) * rate; i++) sum += x[i]! ** 2;
    out[s] = sum / rate;
  }
  return out;
}

/**
 * How loud `clip` is against `reference` where they play together (it placed at `offset_s` on it), in dB: their mean squares
 * over the shared seconds, so a room recorder that hears the stage through the PA reads a few dB under the stage mic, and a
 * lapel 20 dB over the recorder's bleed of it reads +20 (two-new-shows 437). 0 when they share no second.
 */
export function levelOn(reference: Float64Array, clip: Float64Array, offset_s: number, from = 0, to = Infinity): number | null {
  let r = 0;
  let c = 0;
  for (let s = 0; s < clip.length; s++) {
    const at = Math.round(s + offset_s);
    if (at < Math.max(0, from) || at >= Math.min(to, reference.length)) continue;
    r += reference[at]!;
    c += clip[s]!;
  }
  return r > 0 && c > 0 ? Math.round(100 * Math.log10(c / r)) / 10 : null;
}

/** Seconds of the reference each of a clip's `levels_db` is read over. */
export const LEVEL_STEP_S = 300;

/**
 * `levelOn` over each `LEVEL_STEP_S` of the reference from its 0 s (null where they share no sound): a room recorder's
 * level against a stage mic moved from 17 to 3 dB under it over the stand-up night's night of 2026-10-10 (the mic turned down, the room
 * filling), so one gain for the whole take is wrong at one end (two-new-shows 437).
 */
export function levelsOn(reference: Float64Array, clip: Float64Array, offset_s: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let from = 0; from < reference.length; from += LEVEL_STEP_S) out.push(levelOn(reference, clip, offset_s, from, from + LEVEL_STEP_S));
  while (out.length && out[out.length - 1] === null) out.pop();
  return out;
}


/** A clip's place on its reference: the reference's time at its first sample, how fast its clock runs against the reference's, and the distance from that line half the points it was read at lie within. */
export interface Placement {
  offset_s: number;
  drift_ppm: number;
  residual_ms: number;
}

/**
 * The clip's second that plays at the reference's time `r`, for a clip placed by `p`: the reference's time at clip second t is
 * offset_s + t × (1 + drift_ppm / 10⁶). Two devices drift 20–40 ppm apart, up to 100 ms over a 45-minute half (ticket 319).
 */
export const clipAt = (p: Pick<Placement, "offset_s" | "drift_ppm">, r: number): number => (r - p.offset_s) / (1 + p.drift_ppm * 1e-6);

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

/**
 * The line through `points` (`t` the clip's second, `offset` the reference's time less it) that lies nearest most of them: least
 * absolute distances (reweighted least squares), so the peaks a room's echoes move ±10 ms off the voice's own pull it less than
 * the ones that agree; the points more than 250 ms from the others' median (a wrong peak) are left out first. Points spread over
 * less than `DRIFT_SPAN_S` (or one point) make a line with no slope, at their median. `residual_ms` is the distance half the points
 * lie within. A clip's camera sound is read by seeking (`decode`'s `from`), so each point is on the picture's own timestamps: a
 * camera that stamps its sound by its clock, not by its samples, drifts 16 ppm from a decode from the start (gig of 2026-10-30).
 */
export function fitDrift(points: { t: number; offset: number }[]): Placement | null {
  if (!points.length) return null;
  const mid = median(points.map((p) => p.offset));
  const kept = points.filter((p) => Math.abs(p.offset - mid) < 0.25);
  const ts = kept.map((p) => p.t);
  let a = mid;
  let rate = 0;
  if (Math.max(...ts) - Math.min(...ts) >= DRIFT_SPAN_S) {
    for (let i = 0; i < 30; i++) {
      // Each point weighs 1 / its distance from the line so far (no nearer than 0.1 ms), which least squares turns into least distances.
      const w = kept.map((p) => (i === 0 ? 1 : 1 / Math.max(1e-4, Math.abs(p.offset - a - rate * p.t))));
      const sw = w.reduce((s, x) => s + x, 0);
      const mt = kept.reduce((s, p, k) => s + w[k]! * p.t, 0) / sw;
      const mo = kept.reduce((s, p, k) => s + w[k]! * p.offset, 0) / sw;
      rate = kept.reduce((s, p, k) => s + w[k]! * (p.t - mt) * (p.offset - mo), 0) / kept.reduce((s, p, k) => s + w[k]! * (p.t - mt) ** 2, 0);
      a = mo - rate * mt;
    }
  } else a = median(kept.map((p) => p.offset));
  return { offset_s: a, drift_ppm: rate * 1e6, residual_ms: median(kept.map((p) => Math.abs(p.offset - a - rate * p.t))) * 1000 };
}

/**
 * `clip`'s place on `reference`, in the reference's seconds: the coarse lag from the envelopes, then GCC-PHAT on 5 s of the clip
 * at points spread along its whole overlap with the reference (one every 15 s, 5 to 180 of them), each within ±2 s of the median
 * of the points before it, and a line fitted through them: the offset at the clip's first sample and its drift.
 */
async function placeOn(ffmpeg: string, reference: Sound, clip: Sound, lag: number): Promise<Placement> {
  // The overlap in the clip's own seconds.
  const from = Math.max(0, -lag);
  const to = Math.min(clip.seconds, reference.seconds - lag);
  const length = Math.min(REFINE_S, to - from);
  const count = Math.min(180, Math.max(5, Math.ceil((to - from) / POINT_EVERY_S)));
  const points: { t: number; offset: number }[] = [];
  for (let i = 0; i < count; i++) {
    const at = from + ((to - from - length) * i) / (count - 1);
    const guess = points.length ? median(points.map((p) => p.offset)) : lag;
    const start = Math.max(0, at + guess - WINDOW_S);
    const sounds = await Promise.all([decode(ffmpeg, reference.file, RATE, start, length + 2 * WINDOW_S), decode(ffmpeg, clip.file, RATE, at, length)]);
    const found = offsetOf(sounds[0], sounds[1], RATE, 2 * WINDOW_S);
    // Silence (or no sound in common) finds nothing to keep; a peak holds for the excerpt's middle.
    if (found.confidence >= 0.1) points.push({ t: at + length / 2, offset: start + found.offset_s - at });
  }
  const fit = fitDrift(points) ?? { offset_s: lag, drift_ppm: 0, residual_ms: 0 };
  return { offset_s: r4(fit.offset_s), drift_ppm: Math.round(fit.drift_ppm * 10) / 10, residual_ms: Math.round(fit.residual_ms * 10) / 10 };
}

const r4 = (n: number) => Math.round(n * 10000) / 10000;

/** One take: a reference and the clips placed on it, each with its offset and confidence, and the clips that fit no reference but are nearest this one. */
interface Take {
  reference: string;
  clips: ({ recording: string; confidence: number; level_db: number; levels_db?: (number | null)[] } & Placement)[];
  unplaced?: { recording: string; ratio: number }[];
}

/**
 * Places `clips` on references: the `pinned` one when given (every clip goes on it, with the confidence it has), otherwise the
 * longest clip with no picture, then each further clip with no picture that overlaps no reference becomes one, and every other
 * clip goes on the reference where it stands out most. A clip that stands out on none (ratio under 2) is `unplaced` on its nearest.
 * One take per reference, in the order the references were found.
 * ponytail: a clip with no picture shorter than the reference it truly overlaps is compared against the references found so far only, so a reference longer than it must exist first: longest first covers that, and a gig's takes are few.
 */
export async function place(clips: { recording: string; file: string; picture: boolean }[], pinned: string | null, limit_s?: number, ffmpeg: string = hostMedia().ffmpeg): Promise<Take[]> {
  if (pinned && !clips.some((c) => c.recording === pinned)) throw new Error(`The reference "${pinned}" isn't one of the clips.`);
  const sounds: Sound[] = [];
  for (const c of clips) {
    const x = await decode(ffmpeg, c.file, RATE);
    sounds.push({ ...c, seconds: x.length / RATE, envelope: envelope(x, RATE), power: powerPerSecond(x, RATE) });
  }
  const found = new Map<string, { lag_s: number; ratio: number }>();
  const on = (r: number, c: number) => {
    const key = `${r}:${c}`;
    if (!found.has(key)) found.set(key, coarseLag(sounds[r]!.envelope, sounds[c]!.envelope, limit_s));
    return found.get(key)!;
  };
  const longest = sounds.map((_, i) => i).sort((a, b) => sounds[b]!.seconds - sounds[a]!.seconds);
  const references = pinned ? [clips.findIndex((c) => c.recording === pinned)] : [(longest.find((i) => !sounds[i]!.picture) ?? longest[0])!];
  if (!pinned) for (const i of longest) if (!sounds[i]!.picture && !references.includes(i) && references.every((r) => on(r, i).ratio < PLACED)) references.push(i);
  const takes = references.map((r): Take => ({ reference: sounds[r]!.recording, clips: [{ recording: sounds[r]!.recording, offset_s: 0, drift_ppm: 0, residual_ms: 0, level_db: 0, confidence: 1 }] }));
  for (let i = 0; i < sounds.length; i++) {
    if (references.includes(i)) continue;
    const t = references.reduce((a, r, k) => (on(r, i).ratio > on(references[a]!, i).ratio ? k : a), 0);
    const { lag_s, ratio } = on(references[t]!, i);
    if (pinned || ratio >= PLACED) {
      const placed = await placeOn(ffmpeg, sounds[references[t]!]!, sounds[i]!, lag_s);
      const [ref, clip] = [sounds[references[t]!]!, sounds[i]!];
      // A sound alone (a lapel, a room recorder) is heard beside the reference: its level along it too, for Stack's gains.
      const levels = clip.picture ? {} : { levels_db: levelsOn(ref.power, clip.power, placed.offset_s) };
      takes[t]!.clips.push({ recording: clip.recording, ...placed, level_db: levelOn(ref.power, clip.power, placed.offset_s) ?? 0, ...levels, confidence: ratio > 0 ? Math.max(0, 1 - 1 / ratio) : 0 });
    }
    else (takes[t]!.unplaced ??= []).push({ recording: sounds[i]!.recording, ratio: Math.round(ratio * 100) / 100 });
  }
  const order = new Map(clips.map((c, i) => [c.recording, i]));
  for (const t of takes) t.clips.sort((a, b) => order.get(a.recording)! - order.get(b.recording)!);
  return takes;
}

export const sync: StepDef = {
  id: "sync",
  name: "Sync by sound",
  summary: "Lines up a take's clips by sound against a reference.",
  stage: "bring-in",
  version: "2.2.0",
  about:
    "Lines up a take's clips by sound against a reference. Finds where each clip starts on a reference's sound, how fast its clock drifts from the reference's, and how sure that is, over the whole length of every clip: a clip may cover only a slice of the reference, or start before it. The reference is the one pinned, or the longest clip with no picture (a recorder); a clip with no picture that overlaps none becomes the next reference, so a gig of two halves makes two offsets values, one per recorder. A clip that matches no reference is `unplaced`, with how nearly it did.",
  takes: [{ name: "clips", kind: "recording", list: true, description: "The clips to sync, library recordings `<folder>/<file>`: video or sound." }],
  makes: [
    {
      name: "offsets",
      kind: "offsets",
      list: true,
      description: "One value per reference (a list when there are several): `data.reference` the reference recording; `data.clips` each clip's `recording`, `offset_s` (the reference's time at the clip's first frame, negative when it starts before the reference), `drift_ppm` (how much faster its clock runs than the reference's: the reference's time at clip second t is offset_s + t × (1 + drift_ppm / 10⁶)), `residual_ms` (the distance from that line half the points it was read at lie within), `level_db` (how loud it is against the reference over the seconds they share: a room recorder under a stage mic reads a few dB under 0), for a clip with no picture `levels_db` (the same over each 300 s of the reference from its 0 s, null where they share no sound) and `confidence` (0–1); `data.unplaced` the clips that fit no reference, each with its best peak `ratio`.",
    },
  ],
  params: {
    type: "object",
    properties: {
      reference: { type: "string", pattern: "^[^/]+/.+$", description: "The clip the others are synced to, one of `clips`; left out, the longest clip with no picture, and others for what it doesn't overlap." },
      window_s: { type: "number", minimum: 1, description: "How far apart, in seconds either way, a clip may start from its reference; no limit when left out." },
    },
    additionalProperties: false,
  },
  lane: "analyser",
  tool: null,
  // ponytail: cached by the clips' paths, not their bytes; a recording replaced under the same name is synced again only by a new version.
  cache: true,
  family: "analyse",
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "sync" runs itself: its outputs are what its run makes.');
  },
  run: async (inputs, params, { file, call, ffmpeg }) => {
    const clips = ([] as Ref[]).concat(inputs.clips ?? []);
    if (clips.length < 2) throw new Error(`Sync needs two clips or more; it was given ${clips.length}.`);
    const pinned = typeof params.reference === "string" && params.reference !== "" ? params.reference : null;
    const listed = (await call("library", {})) as { folders: { recordings: { path: string; kind: string }[] }[] };
    const kinds = new Map(listed.folders.flatMap((f) => f.recordings).map((e) => [e.path, e.kind]));
    // ponytail: decoded and correlated one after another on the engine's thread; the gig of 8 files and 45-minute cameras takes under a minute.
    const takes = await place(await Promise.all(clips.map(async (c) => ({ recording: c.id, file: await file(c.id), picture: kinds.get(c.id) === "video" }))), pinned, typeof params.window_s === "number" ? params.window_s : undefined, ffmpeg);
    const values = takes.map((t): Ref => ({ kind: "offsets", id: t.reference, data: { ...t } }));
    return { offsets: values.length === 1 ? values[0]! : values };
  },
};

export default sync;
