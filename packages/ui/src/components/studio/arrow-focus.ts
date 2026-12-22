import type { KeyboardEvent } from "react";

/** The item an arrow key moves to: from the item at `from`, the next one left or right in reading order (`lefts` are their left edges); null at an end or for another key. */
export function arrowTarget(lefts: readonly number[], from: number, key: string): number | null {
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
  const order = lefts.map((x, i) => i).sort((p, q) => (lefts[p] ?? 0) - (lefts[q] ?? 0) || p - q);
  const at = order.indexOf(from);
  const next = order[at + (key === "ArrowLeft" ? -1 : 1)];
  return at < 0 || next === undefined ? null : next;
}

/** ← → on a focused block moves focus to its neighbour among `items`, and the key is spent (the page's ← → playhead step doesn't also see it). Returns whether it moved. */
export function arrowFocus(e: KeyboardEvent<HTMLElement>, items: readonly HTMLElement[]): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
  const next = arrowTarget(items.map((el) => el.getBoundingClientRect().left), items.indexOf(e.currentTarget), e.key);
  if (next === null) return false;
  e.preventDefault();
  e.stopPropagation();
  items[next]?.focus();
  return true;
}
