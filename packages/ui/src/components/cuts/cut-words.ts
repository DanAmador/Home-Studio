import type { CutMark, SourceRange } from "@homestudio/contract/api";

/**
 * Pure word-level cut editing model (ticket 550, design Record 1): a cut's words in show seconds with
 * 8 greyed context words on each side, taken-out stretches as inclusive word index pairs, speaker-turn
 * grouping, edge moves, splits, joins, and playback skip/duration helpers.
 */

export const CONTEXT_WORDS = 8;
const EPS = 1e-6;
const r3 = (t: number) => Math.round(t * 1000) / 1000;

export interface CutWord {
  /** Word id on its file (`w<n>`). */
  pin: string;
  /** Voice or recording file holding the word. */
  file: string;
  text: string;
  /** Show seconds. */
  start: number;
  end: number;
  heard?: string;
  who?: string;
}

export interface CutText {
  words: CutWord[];
  /** Inclusive index in `words` of the cut's first word (or `ctxBefore` when empty). */
  from: number;
  /** Inclusive index in `words` of the cut's last word (`from - 1` when empty). */
  to: number;
  /** Taken-out stretches inside `[from, to]` as sorted, disjoint inclusive word index pairs. */
  out: [number, number][];
}

export interface CutSelection {
  anchor: number;
  head: number;
}

export interface SpeakerLine {
  who?: string;
  /** Starting index of this turn in `text.words`. */
  from: number;
  words: CutWord[];
}

const mid = (w: Pick<CutWord, "start" | "end">) => (w.start + w.end) / 2;

/** Normalizes and merges overlapping index pairs in ascending order. */
function mergePairs(pairs: readonly [number, number][]): [number, number][] {
  const sorted = pairs
    .filter(([a, b]) => Number.isInteger(a) && Number.isInteger(b) && a <= b)
    .map(([a, b]): [number, number] => [a, b])
    .sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out: [number, number][] = [];
  for (const [a, b] of sorted) {
    const prev = out.at(-1);
    if (prev && a <= prev[1]) prev[1] = Math.max(prev[1], b);
    else out.push([a, b]);
  }
  return out;
}

/**
 * Builds `CutText` from the show's sorted `words` and a cut: finds the cut's word span `[firstIdx..lastIdx]`,
 * keeps up to `CONTEXT_WORDS` greyed context words on each side, and maps `cut.out` show seconds to
 * inclusive word index pairs inside `[from, to]`.
 */
export function cutText(
  words: readonly CutWord[],
  cut: Pick<SourceRange, "from" | "to" | "fromPin" | "toPin"> & { out?: readonly { from: number; to: number }[] },
): CutText {
  if (words.length === 0) return { words: [], from: 0, to: -1, out: [] };

  let firstIdx = -1;
  let lastIdx = -1;

  // Prefer pinned words when they lie near the cut's edges (handles minor edge offsets within PIN=0.3s).
  const pinFrom = cut.fromPin
    ? words.findIndex((w) => w.pin === cut.fromPin && Math.abs(w.start - cut.from) <= 0.35)
    : -1;
  const pinTo = cut.toPin
    ? words.findIndex((w, i) => i >= Math.max(0, pinFrom) && w.pin === cut.toPin && Math.abs(w.end - cut.to) <= 0.35)
    : -1;

  if (pinFrom >= 0 && pinTo >= pinFrom) {
    firstIdx = pinFrom;
    lastIdx = pinTo;
  } else {
    for (let i = 0; i < words.length; i++) {
      const m = mid(words[i]!);
      if (m >= cut.from - EPS && m < cut.to) {
        if (firstIdx < 0) firstIdx = i;
        lastIdx = i;
      }
    }
    if (pinFrom >= 0 && (firstIdx < 0 || pinFrom <= lastIdx)) {
      firstIdx = pinFrom;
      if (lastIdx < firstIdx) lastIdx = firstIdx;
    }
    if (pinTo >= 0 && (lastIdx < 0 || (firstIdx >= 0 && pinTo >= firstIdx))) {
      lastIdx = pinTo;
      if (firstIdx < 0) firstIdx = lastIdx;
    }
  }

  if (firstIdx < 0 || lastIdx < firstIdx) {
    // Empty cut (silence): anchor context around where the cut sits in time.
    let ins = words.findIndex((w) => mid(w) >= cut.to);
    if (ins < 0) ins = words.length;
    const ctxStart = Math.max(0, ins - CONTEXT_WORDS);
    const ctxEnd = Math.min(words.length, ins + CONTEXT_WORDS);
    const slice = words.slice(ctxStart, ctxEnd);
    const at = ins - ctxStart;
    return { words: slice, from: at, to: at - 1, out: [] };
  }

  const ctxStart = Math.max(0, firstIdx - CONTEXT_WORDS);
  const ctxEnd = Math.min(words.length, lastIdx + 1 + CONTEXT_WORDS);
  const slice = words.slice(ctxStart, ctxEnd);
  const from = firstIdx - ctxStart;
  const to = lastIdx - ctxStart;

  const outPairs: [number, number][] = [];
  for (const o of cut.out ?? []) {
    let lo = -1;
    let hi = -1;
    for (let i = from; i <= to; i++) {
      const m = mid(slice[i]!);
      if (m >= o.from - EPS && m <= o.to + EPS) {
        if (lo < 0) lo = i;
        hi = i;
      }
    }
    if (lo >= 0 && hi >= lo) outPairs.push([lo, hi]);
  }

  return { words: slice, from, to, out: mergePairs(outPairs) };
}

/** Whether word index `i` is inside any taken-out stretch, returning the stretch index in `text.out` or -1. */
export function outIndexAt(text: Pick<CutText, "out">, i: number): number {
  return text.out.findIndex(([lo, hi]) => i >= lo && i <= hi);
}

/**
 * Takes out a selection `{ anchor, head }` strictly inside `(text.from, text.to)`.
 * Refuses (returns `text` unchanged) when touching `from` or `to` or empty/invalid, matching engine rules.
 */
export function takeOut(text: CutText, sel: CutSelection): CutText {
  if (text.from > text.to || text.words.length === 0) return text;
  const lo = Math.min(sel.anchor, sel.head);
  const hi = Math.max(sel.anchor, sel.head);
  if (lo <= text.from || hi >= text.to || lo > hi) return text;
  return { ...text, out: mergePairs([...text.out, [lo, hi]]) };
}

/** Brings back the taken-out stretch containing word index `i` in `text.words`. */
export function bringBack(text: CutText, i: number): CutText {
  const idx = outIndexAt(text, i);
  if (idx < 0) return text;
  return { ...text, out: text.out.filter((_, k) => k !== idx) };
}

/** Moves `start` (`from`) or `end` (`to`) to word index `i`, clamping to valid bounds and pruning out stretches no longer strictly inside. */
export function moveEdge(text: CutText, edge: "start" | "end", i: number): CutText {
  if (text.words.length === 0) return text;
  const clamped = Math.max(0, Math.min(text.words.length - 1, i));
  const empty = text.from > text.to;
  let nextFrom = text.from;
  let nextTo = text.to;
  if (edge === "start") {
    nextFrom = empty ? clamped : Math.min(clamped, text.to);
    if (empty) nextTo = Math.max(clamped, text.to);
  } else {
    nextTo = empty ? clamped : Math.max(clamped, text.from);
    if (empty) nextFrom = Math.min(clamped, text.from);
  }
  const out = text.out.filter(([lo, hi]) => lo > nextFrom && hi < nextTo);
  return { ...text, from: nextFrom, to: nextTo, out };
}

/** Which edge is nearer to a word index `i` outside `[from, to]`. */
export function nearerEdge(text: Pick<CutText, "from" | "to">, i: number): "start" | "end" {
  if (i < text.from) return "start";
  if (i > text.to) return "end";
  return Math.abs(i - text.from) <= Math.abs(text.to - i) ? "start" : "end";
}

/**
 * Splits `text` before word index `i` into `[left, right]` (`left` ends before `i`, `right` starts at `i`).
 * If `i` lies inside a taken-out stretch, splits around that stretch as the engine's `splitAt` does.
 * Returns `null` if either half would have no words.
 */
export function splitAt(text: CutText, i: number): [CutText, CutText] | null {
  if (text.from > text.to || i <= text.from || i > text.to) return null;
  const hitIdx = outIndexAt(text, i);
  const leftTo = hitIdx >= 0 ? text.out[hitIdx]![0] - 1 : i - 1;
  const rightFrom = hitIdx >= 0 ? text.out[hitIdx]![1] + 1 : i;
  if (leftTo < text.from || rightFrom > text.to) return null;

  const leftOut = text.out.filter(([lo, hi]) => {
    if (lo <= text.from) return false;
    if (hi < leftTo) return true;
    if (hitIdx < 0 && hi === leftTo) {
      const splitWord = text.words[i];
      const lastLeft = text.words[hi];
      return !!splitWord && !!lastLeft && lastLeft.end < splitWord.start - 0.002;
    }
    return false;
  });
  const rightOut = text.out.filter(([lo, hi]) => lo > rightFrom && hi < text.to);

  return [
    { words: text.words, from: text.from, to: leftTo, out: leftOut },
    { words: text.words, from: rightFrom, to: text.to, out: rightOut },
  ];
}

const sameWord = (a: CutWord, b: CutWord) =>
  a.pin === b.pin && a.file === b.file && Math.abs(a.start - b.start) < 1e-4;

/**
 * Joins two consecutive `CutText`s into one, putting any gap words between `left` and `right` into `out`
 * (inverse of `splitAt` and matching the engine's `joinNext`).
 */
export function joinGap(left: CutText, right: CutText): CutText {
  if (left.words === right.words) {
    const gap: [number, number][] = left.to + 1 <= right.from - 1 ? [[left.to + 1, right.from - 1]] : [];
    const out = mergePairs([...left.out, ...gap, ...right.out]).filter(([lo, hi]) => lo > left.from && hi < right.to);
    return { words: left.words, from: left.from, to: right.to, out };
  }

  // Merge overlapping context slices when left and right come from separate `cutText` calls.
  let offset = left.words.length;
  if (right.words.length > 0) {
    const r0 = right.words[0]!;
    const idx = left.words.findIndex((w) => sameWord(w, r0));
    if (idx >= 0) offset = idx;
  }

  const mergedWords = [...left.words.slice(0, offset), ...right.words];
  const rightFrom = offset + right.from;
  const rightTo = offset + right.to;
  const gap: [number, number][] = left.to + 1 <= rightFrom - 1 ? [[left.to + 1, rightFrom - 1]] : [];
  const shiftedRightOut: [number, number][] = right.out.map(([lo, hi]) => [lo + offset, hi + offset]);
  const out = mergePairs([...left.out, ...gap, ...shiftedRightOut]).filter(([lo, hi]) => lo > left.from && hi < rightTo);
  return { words: mergedWords, from: left.from, to: rightTo, out };
}

/** Groups `text.words` into lines split whenever `who` changes so speaker turns read as a script. */
export function linesBySpeaker(text: Pick<CutText, "words">): SpeakerLine[] {
  const lines: SpeakerLine[] = [];
  for (let i = 0; i < text.words.length; i++) {
    const w = text.words[i]!;
    const last = lines.at(-1);
    if (last && last.who === w.who) {
      last.words.push(w);
    } else {
      lines.push({ ...(w.who !== undefined ? { who: w.who } : {}), from: i, words: [w] });
    }
  }
  return lines;
}

/** Played seconds of `text`: span from first cut word's start to last cut word's end minus taken-out stretches. */
export function playedSeconds(text: CutText): number {
  if (text.words.length === 0 || text.from < 0 || text.to < text.from || text.to >= text.words.length) return 0;
  const total = text.words[text.to]!.end - text.words[text.from]!.start;
  let removed = 0;
  for (const [lo, hi] of text.out) {
    const a = Math.max(text.from, lo);
    const b = Math.min(text.to, hi);
    if (a <= b) removed += Math.max(0, text.words[b]!.end - text.words[a]!.start);
  }
  return r3(Math.max(0, total - removed));
}

/** Skips `t` past any `[a, b)` stretch in `out`, returning `b` (or `t` unchanged if outside all stretches). */
export function skipOutTime(t: number, out?: readonly { from: number; to: number }[]): number {
  if (!out || out.length === 0) return t;
  let cur = t;
  const sorted = [...out].sort((x, y) => x.from - y.from || x.to - y.to);
  for (const o of sorted) {
    if (cur >= o.from && cur < o.to) cur = o.to;
  }
  return cur;
}

/** Played duration of `[from, to]` after subtracting `out` stretches inside it. */
export function playedDuration(from: number, to: number, out?: readonly { from: number; to: number }[]): number {
  const raw = Math.max(0, to - from);
  if (!out || out.length === 0) return raw;
  const sorted = [...out]
    .map((o) => ({ from: Math.max(from, o.from), to: Math.min(to, o.to) }))
    .filter((o) => o.to > o.from)
    .sort((a, b) => a.from - b.from || a.to - b.to);
  let skipped = 0;
  let prevEnd = from;
  for (const o of sorted) {
    const start = Math.max(prevEnd, o.from);
    if (o.to > start) {
      skipped += o.to - start;
      prevEnd = o.to;
    }
  }
  return Math.max(0, raw - skipped);
}

/** Elapsed played seconds at source time `t` inside `[from, to]`, excluding `out` stretches before `t`. */
export function playedAtTime(t: number, from: number, to: number, out?: readonly { from: number; to: number }[]): number {
  const clamped = Math.min(to, Math.max(from, t));
  return playedDuration(from, clamped, out);
}

/** Maps a played offset `elapsed` (from 0 to `playedDuration`) back to a source second inside `[from, to]`. */
export function sourceTimeAtPlayed(elapsed: number, from: number, to: number, out?: readonly { from: number; to: number }[]): number {
  const target = Math.max(0, elapsed);
  if (!out || out.length === 0) return Math.min(to, from + target);
  const sorted = [...out]
    .map((o) => ({ from: Math.max(from, o.from), to: Math.min(to, o.to) }))
    .filter((o) => o.to > o.from)
    .sort((a, b) => a.from - b.from || a.to - b.to);
  let cur = from;
  let left = target;
  for (const o of sorted) {
    if (o.from > cur) {
      const seg = o.from - cur;
      if (left <= seg) return cur + left;
      left -= seg;
    }
    cur = Math.max(cur, o.to);
  }
  return Math.min(to, cur + left);
}

/** Attaches unit marks onto word indices inside `text.words` (between `from` and `to`) and trailing moment marks. */
export function marksOnCutText(
  text: CutText,
  marks: readonly CutMark[],
): { wordMarks: Map<number, CutMark[]>; beforeWordMoments: Map<number, CutMark[]>; tailMoments: CutMark[] } {
  const wordMarks = new Map<number, CutMark[]>();
  const beforeWordMoments = new Map<number, CutMark[]>();
  const tailMoments: CutMark[] = [];
  if (text.from > text.to || marks.length === 0) return { wordMarks, beforeWordMoments, tailMoments };

  const moments: CutMark[] = [];
  for (const m of [...marks].sort((a, b) => a.at - b.at)) {
    let idx = -1;
    if (m.word) {
      for (let i = text.from; i <= text.to; i++) {
        if (text.words[i]!.pin === m.word) {
          idx = i;
          break;
        }
      }
      if (idx < 0) {
        for (let i = text.from; i <= text.to; i++) {
          if (text.words[i]!.end > m.at) {
            idx = i;
            break;
          }
        }
      }
    }
    if (idx >= 0) wordMarks.set(idx, [...(wordMarks.get(idx) ?? []), m]);
    else moments.push(m);
  }

  let next = 0;
  for (let i = text.from; i <= text.to; i++) {
    const w = text.words[i]!;
    const here: CutMark[] = [];
    while (next < moments.length && moments[next]!.at <= w.start) here.push(moments[next++]!);
    if (here.length) beforeWordMoments.set(i, here);
  }
  if (next < moments.length) tailMoments.push(...moments.slice(next));

  return { wordMarks, beforeWordMoments, tailMoments };
}
