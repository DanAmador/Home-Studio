import type { analyseCarveBands, HfCarveProfile } from "@hyperframes/core/audio-carve";

/**
 * HyperFrames' `analyseCarveBands`, answering the same in about a quarter of the time: an edit's save waits on it, and the whole
 * voice is read again whenever a clip in it moves. Theirs works out each frame's turning factors anew and reads one frame at a
 * time; here they are kept, and two frames are read in one pass. The library exports neither its FFT nor its spectrum, so the
 * choice of bands is written out here as it is there; `edit-latency.test.ts` holds the two to the same answer.
 */

/** Third-octave centres speech occupies, in Hz. */
const CENTERS = [160, 250, 400, 630, 1000, 1600, 2500, 4000, 6000];
/** How far, in dB, the leaning toward 2 kHz, where words are understood, moves a band at the most. */
const LEAN_DB = 30;

/** What reading frames of `size` samples (a power of four) needs: kept, as every voice is read in the same size. */
function tables(size: number) {
  const bits = Math.log2(size);
  const order = Uint16Array.from({ length: size }, (_, i) => {
    let to = 0;
    for (let b = 0; b < bits; b++) to |= ((i >> b) & 1) << (bits - 1 - b);
    return to;
  });
  // Single precision, as the library's window is.
  const window = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1)));
  const cos = Float64Array.from({ length: size }, (_, i) => Math.cos((2 * Math.PI * i) / size));
  const sin = Float64Array.from({ length: size }, (_, i) => -Math.sin((2 * Math.PI * i) / size));
  return { size, order, window, cos, sin };
}
let kept: ReturnType<typeof tables> | null = null;

/** The FFT of `re`/`im`, already in bit-reversed order, in place: two radix-2 passes at a time. */
function transform(re: Float64Array, im: Float64Array, { size, cos, sin }: ReturnType<typeof tables>): void {
  for (let quarter = 1; quarter < size; quarter *= 4) {
    const step = size / (4 * quarter);
    for (let k = 0; k < quarter; k++) {
      const c1 = cos[2 * k * step]!, s1 = sin[2 * k * step]!;
      const c2 = cos[k * step]!, s2 = sin[k * step]!;
      const c3 = cos[3 * k * step]!, s3 = sin[3 * k * step]!;
      for (let a = k; a < size; a += 4 * quarter) {
        const b = a + quarter, c = b + quarter, d = c + quarter;
        const br = re[b]! * c1 - im[b]! * s1, bi = re[b]! * s1 + im[b]! * c1;
        const cr = re[c]! * c2 - im[c]! * s2, ci = re[c]! * s2 + im[c]! * c2;
        const dr = re[d]! * c3 - im[d]! * s3, di = re[d]! * s3 + im[d]! * c3;
        const sumR = re[a]! + br, sumI = im[a]! + bi, offR = re[a]! - br, offI = im[a]! - bi;
        const upR = cr + dr, upI = ci + di, apartR = cr - dr, apartI = ci - di;
        re[a] = sumR + upR;
        im[a] = sumI + upI;
        re[c] = sumR - upR;
        im[c] = sumI - upI;
        re[b] = offR + apartI;
        im[b] = offI - apartR;
        re[d] = offR - apartI;
        im[d] = offI + apartR;
      }
    }
  }
}

/** The voice's power in each of the bins up to `bins`, over every frame of it, each half over the last (Welch). */
function powerOf(voice: Float32Array, size: number, bins: number): Float64Array {
  const t = kept?.size === size ? kept : (kept = tables(size));
  const { order, window } = t;
  const power = new Float64Array(bins);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const hop = size / 2;
  // A voice shorter than a frame is one frame, silent after it ends.
  const frames = voice.length <= size ? 1 : Math.floor((voice.length - size) / hop) + 1;
  for (let f = 0; f < frames; f += 2) {
    const one = f * hop;
    // An odd last frame is read beside silence.
    const two = f + 1 < frames ? one + hop : voice.length;
    for (let i = 0; i < size; i++) {
      const from = order[i]!;
      re[i] = (one + from < voice.length ? voice[one + from]! : 0) * window[from]!;
      im[i] = (two + from < voice.length ? voice[two + from]! : 0) * window[from]!;
    }
    transform(re, im, t);
    // Both frames are real, so a bin and its mirror hold the two together, and their powers add up to it.
    for (let k = 0; k < bins; k++) {
      const m = (size - k) & (size - 1);
      power[k]! += (re[k]! ** 2 + im[k]! ** 2 + re[m]! ** 2 + im[m]! ** 2) / 2;
    }
  }
  for (let k = 0; k < bins; k++) power[k]! /= frames;
  return power;
}

/** The bands of the bed to dip under `voice`, and how far: `analyseCarveBands`'s answer. */
export function carveBands(voice: Float32Array, rate: number, profile: HfCarveProfile): ReturnType<typeof analyseCarveBands> {
  if (voice.length === 0) return [];
  // The power of four nearest to the library's window of 4096 samples at 48 kHz: the mix is made at that rate only.
  const size = 4096;
  if (rate !== 48_000) throw new Error(`Ducking is worked out at 48000 Hz, not ${rate}.`);
  const half = 2 ** (1 / 6);
  const power = powerOf(voice, size, Math.ceil((CENTERS.at(-1)! * half * size) / rate) + 1);
  const scored = CENTERS.flatMap((center) => {
    const first = Math.ceil(((center / half) * size) / rate);
    const end = Math.ceil((center * half * size) / rate);
    let sum = 0;
    for (let k = first; k < end; k++) sum += power[k]!;
    if (!(sum > 0)) return [];
    const near = Math.exp(-(Math.log2(center / 2000) ** 2) / 2);
    return [{ center, db: 10 * Math.log10(sum / (end - first)) - profile.intelligibilityBias * LEAN_DB * (1 - near) }];
  }).sort((a, b) => b.db - a.db);
  return scored
    .slice(0, Math.max(1, profile.bands))
    .map(({ center, db }) => {
      const depth = Math.min(profile.maxCutDb, Math.max(profile.maxCutDb / 2, profile.maxCutDb * 10 ** ((db - scored[0]!.db) / 10)));
      return { freq: center, gainDb: -Number(depth.toFixed(2)), q: profile.q };
    })
    .sort((a, b) => a.freq - b.freq);
}
