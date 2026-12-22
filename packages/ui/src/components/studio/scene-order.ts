import type { TrackClip } from "./tracks";

/** The order of `order` after `slot` is dragged to index `to`, the picked scenes with it (what the page's reorder asks of the engine); null when nothing moves. */
export function orderAfterMove(order: string[], slot: string, to: number, picked: ReadonlySet<string>): string[] | null {
  const block = picked.has(slot) && picked.size > 1 ? order.filter((x) => picked.has(x)) : [slot];
  if (block.length === 1) {
    const i = order.indexOf(slot);
    if (i < 0 || i === to || to < 0 || to >= order.length) return null;
    const next = order.filter((x) => x !== slot);
    next.splice(to, 0, slot);
    return next;
  }
  const target = order[to];
  if (!target || block.includes(target)) return null;
  const rest = order.filter((x) => !block.includes(x));
  rest.splice(rest.indexOf(target) + (to > order.indexOf(slot) ? 1 : 0), 0, ...block);
  return rest;
}

/** `clips` in `order`, packed from where the first one starts, each as long as it was: where the engine will put them, until it says. */
export function clipsInOrder(clips: TrackClip[], order: string[]): TrackClip[] {
  const by = new Map(clips.map((c) => [c.key, c]));
  if (order.length !== clips.length || !order.every((k) => by.has(k))) return clips;
  let at = Math.min(...clips.map((c) => c.from));
  return order.map((k) => {
    const c = by.get(k)!;
    const moved = { ...c, from: at, to: at + (c.to - c.from) };
    at = moved.to;
    return moved;
  });
}
