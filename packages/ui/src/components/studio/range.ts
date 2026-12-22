import type { TimeRange } from "@homestudio/contract/api";

/**
 * The range marked on the timeline: a stretch of the composition being edited, in its seconds, that ⌫
 * cuts out and Claude is pointed at ("tighten this"). Marked with I and O at the playhead or by a drag on
 * the ruler, its edges dragged by their handles. Its edges sit on frames, in order, inside the
 * composition; one holding no frame is no range. Pure.
 */

/** A frame's time, to the millisecond, so a time read back lands on the same frame. */
const at = (frame: number, fps: number) => Math.round((frame / fps) * 1000) / 1000;
const frameOf = (seconds: number, fps: number) => Math.round(seconds * fps);

/** Two times as a range: each on its nearest frame, the earlier first, inside [0, duration]; null when they share a frame. */
export function snapRange(a: number, b: number, duration: number, fps: number): TimeRange | null {
  const last = frameOf(duration, fps);
  const [p, q] = [a, b].map((s) => Math.min(last, Math.max(0, frameOf(s, fps)))).sort((x, y) => x - y) as [number, number];
  return p === q ? null : { start: at(p, fps), end: at(q, fps) };
}

/** I: the range starts at `time`. Its end stays when it's after it, else the range runs to the composition's end. At the very end, nothing changes. */
export function markIn(range: TimeRange | null, time: number, duration: number, fps: number): TimeRange | null {
  const end = range && frameOf(range.end, fps) > frameOf(time, fps) ? range.end : duration;
  return snapRange(time, end, duration, fps) ?? range;
}

/** O: the range ends at `time`. Its start stays when it's before it, else the range runs from the composition's start. At the very start, nothing changes. */
export function markOut(range: TimeRange | null, time: number, duration: number, fps: number): TimeRange | null {
  const start = range && frameOf(range.start, fps) < frameOf(time, fps) ? range.start : 0;
  return snapRange(start, time, duration, fps) ?? range;
}

/** One edge dragged by its handle to `time`: it stops a frame short of the other, so the edges keep their sides. */
export function moveEdge(range: TimeRange, edge: "start" | "end", time: number, duration: number, fps: number): TimeRange {
  const f = frameOf(time, fps);
  const next =
    edge === "start"
      ? snapRange(at(Math.min(f, frameOf(range.end, fps) - 1), fps), range.end, duration, fps)
      : snapRange(range.start, at(Math.max(f, frameOf(range.start, fps) + 1), fps), duration, fps);
  return next ?? range;
}

/** A range on the timeline's axis, in frames. */
export const rangeFrames = (range: TimeRange, fps: number) => ({ from: frameOf(range.start, fps), to: frameOf(range.end, fps) });

const two = (n: number) => n.toFixed(2);
/** A range in words: how long, then where, "1.27 s · 9.20–10.47". */
export const rangeWords = (range: TimeRange) => `${two(range.end - range.start)} s · ${two(range.start)}–${two(range.end)}`;
