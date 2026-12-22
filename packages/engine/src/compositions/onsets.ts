import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CompositionAudio, Transcript } from "@homestudio/contract/api";
import { META } from "../tracks/body";
import { decode } from "./audio";
import { type CompositionFolders, r3 } from "./record";
import { replaceFile } from "../replace-file";

/**
 * Where each word is really first heard (two-new-shows 445). A transcriber stretches a line's first word back over the pause, or
 * the laugh, before it, so its caption came on and the pan landed before anyone said it. Every word that follows a pause of
 * `PAUSE` s or starts a sentence has its start moved to its voice's onset on the mic: the first `HOLD` frames of 10 ms that stay
 * `RISE` dB over the floor before it, in the voice band (150 Hz to the file's top), with voice in them (pitched, 70–350 Hz), so a
 * laugh's short bursts and the room aren't taken for it; where the recording's speakers track has a turn around it, only in
 * that turn (a laugh before it is in none). A word never starts later than `TAIL` s before its end. A stretched word (longer than it can be said, as ticket 438's
 * sections tell), or one in no speaker's turn when a turn begins in the next word, that runs straight into the next (its sentence
 * going on) is heard with it: the onset is looked for to the end of the run, and the words
 * before the one it falls in share the time from it to that word's end by their letters. A word ending a sentence or before a
 * pause, its end run on into the quiet, ends where its voice does.
 *
 * Kept per recording beside its tracks (`<file>.onsets.json`, what moved and from where, made from which words and speakers) and
 * laid over its words wherever they're read for the camera (who-said, plan-shots, follow-speakers) and the captions. The
 * transcript itself is never rewritten, so the owner's word edits keep their words, and win.
 */

export const ONSETS_VERSION = 2;
const RATE = 8000;
const FRAME = 0.01;
const PER = RATE * FRAME;
/** A pause this long or longer before a word: its start is looked at again. */
const PAUSE = 0.15;
/** How far over the floor, and for how many frames, the voice rises at its onset. */
const RISE = 9;
const HOLD = 5;
/** How many of those frames have a pitch in them, and how strong it is (normalised autocorrelation). */
const VOICED_FRAMES = 3;
const VOICED = 0.6;
/** How far before a word's start its onset is looked for: Parakeet, whose times German words now take (430), can start one up to 0.3 s late. */
const EARLY = 0.35;
/** The shortest a word is kept. */
const TAIL = 0.08;
/** A word's end moved in only when its voice stops this long before it; it then ends `RELEASE` s after. */
const TRIM = 0.25;
const RELEASE = 0.05;
const SENTENCE_END = /[.?!…]["'”’)\]]*$/;
/** The longest a word is plausibly said (ticket 438's `longest` in sections-claude/sections.mjs, kept the same). */
const longest = (w: { text: string }) => 0.3 + 0.1 * letters(w);
const letters = (w: { text: string }) => Math.max(1, w.text.replace(/[^\p{L}\p{N}]/gu, "").length);

type Word = { id: string; text: string; start: number; end: number };
type Span = { start: number; end: number };

/** The sound in 10 ms frames: each one's loudness in the voice band, and (asked for) whether it is voiced. */
export interface VoiceFrames {
  db: Float32Array;
  voiced(k: number): number;
}

/** A sound's frames, from samples at `rate` (resampled to 8 kHz first by the caller: `decode` does): high-passed at 150 Hz in place. */
export function voiceFrames(samples: Float32Array, rate = RATE): VoiceFrames {
  // RBJ high-pass, 150 Hz, Q 0.707; the top of the band is the 8 kHz decode's own 4 kHz.
  const w0 = (2 * Math.PI * 150) / rate;
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const cos = Math.cos(w0);
  const a0 = 1 + alpha;
  const [b0, b1, b2, a1, a2] = [(1 + cos) / 2 / a0, -(1 + cos) / a0, (1 + cos) / 2 / a0, (-2 * cos) / a0, (1 - alpha) / a0];
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]!;
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    [x2, x1, y2, y1] = [x1, x, y1, y];
    samples[i] = y;
  }
  const per = Math.round(rate * FRAME);
  const n = Math.floor(samples.length / per);
  const db = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    let sum = 0;
    for (let i = k * per; i < (k + 1) * per; i++) sum += samples[i]! * samples[i]!;
    db[k] = Math.max(-100, 10 * Math.log10(sum / per + 1e-12));
  }
  // Voiced: the strongest normalised autocorrelation of 30 ms from the frame, at a pitch of 70–350 Hz, not at either edge.
  const window = 3 * per;
  const [lo, hi] = [Math.floor(rate / 350), Math.ceil(rate / 70)];
  const memo = new Map<number, number>();
  const voiced = (k: number) => {
    const kept = memo.get(k);
    if (kept !== undefined) return kept;
    const at = k * per;
    let best = 0;
    let lag = 0;
    if (at + window <= samples.length)
      for (let j = lo; j <= hi; j++) {
        let xy = 0;
        let xx = 0;
        let yy = 0;
        for (let i = at; i < at + window - j; i++) {
          const a = samples[i]!;
          const b = samples[i + j]!;
          xy += a * b;
          xx += a * a;
          yy += b * b;
        }
        const r = xy / Math.sqrt(xx * yy + 1e-20);
        if (r > best) [best, lag] = [r, j];
      }
    const v = lag > lo && lag < hi ? best : 0;
    memo.set(k, v);
    return v;
  };
  return { db, voiced };
}

const pct10 = (db: Float32Array, a: number, b: number) => {
  const xs = Array.from(db.subarray(Math.max(0, a), Math.max(Math.max(0, a) + 1, Math.min(db.length, b)))).sort((p, q) => p - q);
  return xs[Math.floor(xs.length * 0.1)] ?? -100;
};

/**
 * The words whose times move, by id, with their new times (pure). `speech` is when someone speaks (a speakers track's turns,
 * the room left out); without it every frame may be voice.
 */
export function onsetWords(words: readonly Word[], frames: VoiceFrames, speech?: readonly Span[]): Map<string, Span> {
  const { db, voiced } = frames;
  const at = (t: number) => Math.round(t / FRAME);
  const out = words.map((w) => ({ start: w.start, end: w.end }));
  const stretched = (i: number) => words[i]!.end - words[i]!.start > longest(words[i]!);
  const unheard = (i: number) => {
    const [w, next] = [words[i]!, words[i + 1]!];
    return !!speech?.length && !speech.some((s) => s.start < w.end && s.end > w.start) && speech.some((s) => s.start >= w.end && s.start < next.end);
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const prev = words[i - 1];
    if (prev && w.start - prev.end < PAUSE && !SENTENCE_END.test(prev.text)) continue;
    // A stretched word running straight on into the next of its sentence is heard with it, and so is one in no speaker's turn when
    // a turn begins in the next (a laugh the words were laid over): look to the end of the run.
    let j = i;
    while (words[j + 1] && words[j + 1]!.start - words[j]!.end < 0.05 && !SENTENCE_END.test(words[j]!.text) && (stretched(j) || unheard(j))) j++;
    const to = words[j]!.end - TAIL;
    let from = Math.max(w.start - EARLY, prev ? out[i - 1]!.end : 0, 0);
    // Where speakers say when someone speaks, the voice of the run is the turn its end is in (a laugh before it is no one's turn).
    // Where they say nobody speaks around it (a turn they missed), the voice alone tells.
    const turn = speech?.find((s) => s.start <= to && s.end > to) ?? speech?.filter((s) => s.start < to && s.end > from).at(-1);
    if (turn) from = Math.max(from, turn.start);
    const [a, b] = [at(from), at(Math.min(to, turn?.end ?? Infinity))];
    if (!(b - a >= HOLD)) continue;
    const thr = pct10(db, a - 100, a + 25) + RISE;
    // A word laid over the tail of the voice before it and the pause or laugh after (430: "Und ich war so," over the laugh, from
    // where "Ausstrahlung." trails off): where the voice at its start dies away into `PAUSE` s of quiet inside the run, the word
    // starts after that quiet, not on the tail.
    let first = a;
    if (db[a]! >= thr) {
      let k = a;
      while (k < b && db[k]! >= thr) k++;
      let q = k;
      while (q < b && db[q]! < thr) q++;
      if (q - k >= Math.round(PAUSE / FRAME) && q < b) first = q;
    }
    let onset = -1;
    for (let k = first; k + HOLD <= b && onset < 0; k++) {
      let loud = true;
      for (let f = k; f < k + HOLD && loud; f++) loud = db[f]! >= thr;
      if (!loud) continue;
      let n = 0;
      for (let f = k; f < k + HOLD; f++) if (voiced(f) >= VOICED) n++;
      if (n < VOICED_FRAMES) continue;
      // The onset is where the loud stretch the voice is in begins (a consonant before the vowel).
      onset = k;
      while (onset - 1 >= first && db[onset - 1]! >= thr) onset--;
    }
    if (onset < 0) continue;
    const t = r3(onset * FRAME);
    if (Math.abs(t - w.start) <= 0.02) continue;
    // Heard late: the word starts where its voice does, a little earlier.
    if (t < w.start) {
      out[i]!.start = t;
      continue;
    }
    // The word the onset falls in, and those before it in the run, share the time from it to that word's end by their letters.
    let m = i;
    while (m < j && words[m + 1]!.start <= t) m++;
    const end = words[m]!.end;
    if (m === i) {
      out[i]!.start = r3(Math.min(t, w.end - TAIL));
      continue;
    }
    const start = Math.min(t, end - TAIL * (m - i + 1));
    const total = words.slice(i, m + 1).reduce((s, x) => s + letters(x), 0);
    let cursor = start;
    for (let x = i; x <= m; x++) {
      const share = x === m ? end - cursor : ((end - start) * letters(words[x]!)) / total;
      out[x] = { start: r3(cursor), end: r3(x === m ? end : cursor + share) };
      cursor += share;
    }
  }
  // A word that ends a sentence or comes before a pause ends where its voice does, not in the quiet after it.
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const next = words[i + 1];
    if (next && next.start - w.end < PAUSE && !SENTENCE_END.test(w.text)) continue;
    const o = out[i]!;
    const [a, b] = [at(o.start + TAIL), at(o.end)];
    if (b <= a) continue;
    const thr = pct10(db, b - 25, b + 100) + RISE;
    let k = b - 1;
    while (k >= a && db[k]! < thr) k--;
    const voiceEnd = (k + 1) * FRAME;
    if (o.end - voiceEnd > TRIM) o.end = r3(Math.max(o.start + TAIL, voiceEnd + RELEASE));
  }
  const moved = new Map<string, Span>();
  words.forEach((w, i) => {
    const o = out[i]!;
    if (Math.abs(o.start - w.start) > 0.0005 || Math.abs(o.end - w.end) > 0.0005) moved.set(w.id, o);
  });
  return moved;
}

/** A recording's onsets as kept: each moved word's new times and the times it had (`was`), and what they were made from. */
export interface Onsets {
  version: number;
  /** Hash of the words and speech they were made from: made again when either changes. */
  from: string;
  madeAt: string;
  seconds: number;
  words: Record<string, { start: number; end: number; was: [number, number] }>;
}

const sidecar = (io: CompositionFolders, rec: string) => path.join(io.refRoots.library(), rec.split("/")[0]!, META, `${rec.slice(rec.indexOf("/") + 1)}.onsets.json`);
const making = new Map<string, Promise<Onsets | null>>();

/** A recording's onsets as kept, whatever they were made from; null when none are. */
export function keptOnsets(io: CompositionFolders, rec: string): Promise<Onsets | null> {
  return readFile(sidecar(io, rec), "utf8").then((t) => JSON.parse(t) as Onsets, () => null);
}

/** A recording's onsets for these words and speech: as kept when made from them, else made now (its sound decoded once) and kept. */
export function onsetsOf(io: CompositionFolders, rec: string, words: readonly Word[], speech: readonly Span[] | undefined): Promise<Onsets | null> {
  const from = createHash("sha256")
    .update(JSON.stringify([ONSETS_VERSION, words.map((w) => [w.id, w.text, w.start, w.end]), speech?.map((s) => [s.start, s.end]) ?? null]))
    .digest("hex");
  const key = `${rec}#${from}`;
  const running = making.get(key);
  if (running) return running;
  const made = (async () => {
    const kept = await keptOnsets(io, rec);
    if (kept?.version === ONSETS_VERSION && kept.from === from) return kept;
    const file = (await io.refRoots.linked?.(rec)) ?? path.join(io.refRoots.library(), rec);
    const began = Date.now();
    const frames = voiceFrames(await decode(io.ffmpeg, file, RATE));
    const moved = onsetWords(words, frames, speech);
    const byId = new Map(words.map((w) => [w.id, w]));
    const out: Onsets = { version: ONSETS_VERSION, from, madeAt: new Date().toISOString(), seconds: r3((Date.now() - began) / 1000), words: {} };
    for (const [id, s] of moved) out.words[id] = { start: s.start, end: s.end, was: [byId.get(id)!.start, byId.get(id)!.end] };
    const to = sidecar(io, rec);
    await writeFile(`${to}.tmp`, JSON.stringify(out, null, 1));
    await replaceFile(`${to}.tmp`, to);
    return out;
  })().finally(() => making.delete(key));
  making.set(key, made);
  return made;
}

/**
 * Words with a recording's onsets laid over them, by id, for words whose times are the recording's `shift` s later (a slice of
 * it) and still as they were when the onsets were made; a word the owner retimed keeps his times. Never starts before the word
 * before it ends.
 */
export function withOnsets<W extends Word & { retimed?: boolean }>(words: readonly W[], onsets: Onsets | null, shift = 0): W[] {
  if (!onsets) return [...words];
  let floor = -Infinity;
  return words.map((w) => {
    const o = onsets.words[w.id];
    const same = o && Math.abs(o.was[0] - shift - w.start) < 0.002 && Math.abs(o.was[1] - shift - w.end) < 0.002;
    const out = o && same && !w.retimed ? { ...w, start: r3(Math.max(floor, o.start - shift)), end: r3(o.end - shift) } : w;
    floor = out.end;
    return out;
  });
}

/** A composition's file's words with the onsets of the recording a clip of it is the voice of, where they are kept. */
export async function fileWithOnsets(io: CompositionFolders, t: Transcript, file: string, audio: CompositionAudio): Promise<Transcript> {
  const clip = audio.clips.find((c) => c.file === file && c.recording);
  if (!clip?.recording) return t;
  const onsets = await keptOnsets(io, clip.recording);
  return onsets ? { ...t, words: withOnsets(t.words, onsets, clip.fileFrom ?? 0) } : t;
}
