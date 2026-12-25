import type { CompositionDetail } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";

/**
 * Where a recording file plays in a show (544): each place is a stretch of the file the show plays from `start` on, `seconds` long,
 * from the file's second `head`, at `rate` (1 for sound). A cut keeps its edges in the file's seconds; these places work out the
 * show's, so words taken out of the show move every cut after them with no stored number rewritten. Pure.
 */
export interface Placement {
  start: number;
  seconds: number;
  head: number;
  rate: number;
}

const EPS = 1e-3;

/** The places `file` plays in the show: its voice clips, else its scenes' footage (a tutorial's `producer/shot` too), in show order. */
export function placementsOf(detail: Pick<CompositionDetail, "audio" | "shotsInOrder">, file: string): Placement[] {
  const voices = detail.audio.clips
    .filter((c) => c.recording === file && detail.audio.tracks.find((t) => t.n === c.track)?.voice)
    .map((c) => ({ start: c.start, seconds: c.duration, head: c.mediaStart + (c.fileFrom ?? 0), rate: c.rate || 1 }));
  const found =
    voices.length > 0
      ? voices
      : placedLeaves(detail.shotsInOrder)
          .filter((l) => (l.recording ?? `${l.producer}/${l.shot}`) === file)
          .map((l) => ({ start: l.start, seconds: l.seconds, head: l.head, rate: l.rate || 1 }));
  return found.sort((a, b) => a.start - b.start);
}

const lastOf = (p: Placement) => p.head + p.seconds * p.rate;

/**
 * The show's second the file's second `t` plays at: the first place not wholly before `after` that plays it. When none does, the show has
 * cut it away: `cutAway` is true and `at` is the start of the next place that plays later of the file (a `to` edge, with `end`: the end of
 * the last one that played earlier, so a cut stays in what it played). Null when the file isn't played at all.
 */
export function showTime(ps: readonly Placement[], t: number, after = -Infinity, end = false): { at: number; cutAway: boolean; t: number } | null {
  for (const p of ps) if (p.start + p.seconds >= after - EPS && t >= p.head - EPS && t <= lastOf(p) + EPS) return { at: p.start + (Math.min(Math.max(t, p.head), lastOf(p)) - p.head) / p.rate, cutAway: false, t };
  const live = ps.filter((p) => p.start + p.seconds >= after - EPS);
  if (end) {
    const before = live.filter((p) => lastOf(p) < t).sort((a, b) => lastOf(b) - lastOf(a))[0];
    if (before) return { at: before.start + before.seconds, cutAway: true, t: lastOf(before) };
  }
  const next = live.filter((p) => p.head > t).sort((a, b) => a.head - b.head)[0];
  if (next) return { at: next.start, cutAway: true, t: next.head };
  const last = live.at(-1);
  return last ? { at: last.start + last.seconds, cutAway: true, t: lastOf(last) } : null;
}

/** The file's second at the show's second `s`, through the place that plays it (the nearest one when none does). Null with no places. */
export function fileTime(ps: readonly Placement[], s: number): number | null {
  if (ps.length === 0) return null;
  const p = ps.find((q) => s >= q.start - EPS && s <= q.start + q.seconds + EPS) ?? [...ps].sort((a, b) => Math.abs(a.start - s) - Math.abs(b.start - s))[0]!;
  return p.head + Math.min(Math.max(s - p.start, 0), p.seconds) * p.rate;
}
