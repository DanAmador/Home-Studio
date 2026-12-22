import type { Line } from "@homestudio/contract/api";
import type { PlacedLine } from "@/lib/api";

/**
 * Pure helpers for placed composition lines on timeline lanes (ticket 574): filtering by kind,
 * telling stretches from short events, and turning line edges into sorted, deduplicated snap frames.
 */

export const STRETCH_SECONDS = 0.25;
const STRETCH_TOL = 1e-6;

/** The line kinds registered as timeline lanes; the shared query asks for these (words stay in the word band). */
export const LINE_KINDS: readonly Line["kind"][] = ["step", "action", "sound"];

/** Placed lines of one kind, in the order received. */
export function linesOfKind(lines: readonly PlacedLine[], kind: Line["kind"]): PlacedLine[] {
  return lines.filter((l) => l.kind === kind);
}

/** Whether a line spans at least a quarter second and draws as a labelled block rather than a diamond. */
export function isStretch(line: Pick<PlacedLine, "at" | "until">): boolean {
  return line.until - line.at >= STRETCH_SECONDS - STRETCH_TOL;
}

/** Sorted, deduplicated timeline frames for every line's start (`at`) and end (`until`). */
export function lineFrames(lines: readonly Pick<PlacedLine, "at" | "until">[], fps: number): number[] {
  const frames = new Set<number>();
  for (const l of lines) {
    frames.add(Math.round(l.at * fps));
    frames.add(Math.round(l.until * fps));
  }
  return [...frames].sort((a, b) => a - b);
}

/** Unique item-pick id for a placed line across scenes in a composition (file line ids are per-file). */
export const linePickId = (line: Pick<PlacedLine, "slot" | "id">): string => `${line.slot}:${line.id}`;

/** Shared React Query key for a composition's placed lines at its current history head. */
export const placedLinesKey = (name: string, head: string | null | undefined) => ["placed-lines", name, head ?? null] as const;
