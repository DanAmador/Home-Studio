/**
 * Snapping on the studio's timeline (HomeStudio#102), as numbers: what's dragged has edges (frames of
 * the axis), it's been dragged `by` frames, and the edge that comes nearest a snap point, within
 * `reach` frames, lands on it. Pure, so the drag and the trims snap the same.
 */

export interface Snapped {
  /** How far it moved, in pixels once the caller scales it. */
  dx: number;
  /** The frame it snapped to, or null. */
  at: number | null;
}

export function snapShift(edges: readonly number[], by: number, points: readonly number[], reach: number): { by: number; at: number | null } {
  let best: { by: number; at: number; d: number } | null = null;
  for (const e of edges) {
    const moved = e + by;
    for (const p of points) {
      const d = Math.abs(p - moved);
      if (d <= reach && (!best || d < best.d)) best = { by: p - e, at: p, d };
    }
  }
  return best ? { by: best.by, at: best.at } : { by: Math.round(by), at: null };
}
