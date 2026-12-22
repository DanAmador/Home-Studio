import type { DataColumn } from "@homestudio/contract/api";

/** Columns that can be drawn as a lane: they change, and they are numbers or on/off. */
export function plottable(columns: DataColumn[]): DataColumn[] {
  const skip = new Set(["frame", "t", "tick"]);
  return columns.filter((c) => !c.constant && (c.type === "number" || c.type === "boolean") && !skip.has(c.name));
}

/** The leading camelCase word: `fatDamage` and `fatUp` both belong to `fat`. */
export function prefixOf(name: string): string {
  const m = /^[a-z]+|^[A-Z][a-z]+|^[A-Z]+(?![a-z])|^[0-9]+/.exec(name);
  return m ? m[0].toLowerCase() : name;
}

export function groupByPrefix(columns: DataColumn[]): { prefix: string; columns: DataColumn[] }[] {
  const groups = new Map<string, DataColumn[]>();
  for (const c of columns) {
    const key = prefixOf(c.name);
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  // A prefix that holds one column isn't a group; collect those under one heading.
  const loose: DataColumn[] = [];
  const out: { prefix: string; columns: DataColumn[] }[] = [];
  for (const [prefix, cols] of groups) {
    if (cols.length > 1) out.push({ prefix, columns: cols });
    else loose.push(...cols);
  }
  if (loose.length) out.push({ prefix: "other", columns: loose });
  return out;
}

/**
 * Which lanes to open first: one from each group in turn, so a fight between three bodies
 * shows all three bodies' damage rather than six columns of the first.
 */
export function defaultLanes(columns: DataColumn[], count = 6): string[] {
  const groups = groupByPrefix(plottable(columns)).map((g) => [...g.columns]);
  const picked: string[] = [];
  while (picked.length < count && groups.some((g) => g.length > 0)) {
    for (const g of groups) {
      const next = g.shift();
      if (next && picked.length < count) picked.push(next.name);
    }
  }
  return picked;
}

export interface Point {
  frame: number;
  value: number;
}

/**
 * At most `2 * buckets` points that keep every peak: each bucket contributes its lowest and highest
 * value, in the order they occurred. Plain striding would drop a one-frame spike.
 */
export function decimate(points: Point[], buckets: number): Point[] {
  if (points.length <= buckets * 2 || buckets < 1) return points;
  const size = points.length / buckets;
  const out: Point[] = [];
  for (let b = 0; b < buckets; b++) {
    const slice = points.slice(Math.floor(b * size), Math.floor((b + 1) * size));
    if (slice.length === 0) continue;
    let lo = slice[0]!;
    let hi = slice[0]!;
    for (const p of slice) {
      if (p.value < lo.value) lo = p;
      if (p.value > hi.value) hi = p;
    }
    out.push(...(lo.frame <= hi.frame ? [lo, hi] : [hi, lo]).filter((p, i, a) => i === 0 || p !== a[0]));
  }
  return out;
}

/** The frame a video is showing at `time`, clamped to the shot. */
export function frameAt(time: number, fps: number, frames: number): number {
  return Math.min(Math.max(0, Math.round(time * fps)), Math.max(0, frames - 1));
}

/** Runs of consecutive frames where an on/off column is true: [first, last] each. */
export function runsOfTrue(points: Point[]): [number, number][] {
  const runs: [number, number][] = [];
  let start: number | null = null;
  let prev = 0;
  for (const p of points) {
    if (p.value > 0) {
      if (start === null) start = p.frame;
      prev = p.frame;
    } else if (start !== null) {
      runs.push([start, prev]);
      start = null;
    }
  }
  if (start !== null) runs.push([start, prev]);
  return runs;
}

/** A round step for ruler ticks: about `target` of them across `seconds`. */
export function tickStep(seconds: number, target = 8): number {
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  return steps.find((s) => seconds / s <= target) ?? 600;
}

/** The row for `frame`, by binary search, so a track that skips frames still answers. */
export function rowAt<T extends { frame: number }>(rows: T[], frame: number): T | undefined {
  let lo = 0;
  let hi = rows.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid]!.frame < frame) lo = mid + 1;
    else hi = mid;
  }
  const at = rows[lo];
  if (!at) return undefined;
  const before = rows[lo - 1];
  return before && Math.abs(before.frame - frame) < Math.abs(at.frame - frame) ? before : at;
}
