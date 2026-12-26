import type { CompositionShot } from "./api";

/**
 * Scenes made of scenes: a composition's scenes are a tree, each holding scene's `scenes` in order with
 * starts from the holder's start. Pure, and run on both sides: the engine walks its records with the
 * generic ones, and the engine's readers and the studio read a detail's scenes placed (absolute starts,
 * `path` set) through the rest, read once per array and kept.
 */

type Node<T> = { slot: string; scenes?: T[] };

/** A holding scene: one that holds scenes (it plays none of its own footage). */
export function isHolding<T extends Node<T>>(s: T): s is T & { scenes: T[] } {
  return Array.isArray(s.scenes);
}

/** The scene with this slot at any depth: the live array it is in, its index there and the holding scenes it is inside, outermost first. */
export function findScene<T extends Node<T>>(top: T[], slot: string): { scene: T; siblings: T[]; index: number; path: string[] } | null {
  const walk = (siblings: T[], path: string[]): { scene: T; siblings: T[]; index: number; path: string[] } | null => {
    for (let index = 0; index < siblings.length; index++) {
      const scene = siblings[index]!;
      if (scene.slot === slot) return { scene, siblings, index, path };
      if (isHolding(scene)) {
        const found = walk(scene.scenes, [...path, scene.slot]);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(top, []);
}

/** Every slot at any depth, depth-first: a holding scene before its scenes. */
export function slotsOf<T extends Node<T>>(top: readonly T[]): string[] {
  const out: string[] = [];
  const walk = (level: readonly T[]) => {
    for (const s of level) {
      out.push(s.slot);
      if (isHolding(s)) walk(s.scenes);
    }
  };
  walk(top);
  return out;
}

/** The scenes that hold none, in play order, each with the holding scenes it is inside. */
export function leavesOf<T extends Node<T>>(top: readonly T[]): { scene: T; path: string[] }[] {
  const out: { scene: T; path: string[] }[] = [];
  const walk = (level: readonly T[], path: string[]) => {
    for (const s of level) {
      if (isHolding(s)) walk(s.scenes, [...path, s.slot]);
      else out.push({ scene: s, path });
    }
  };
  walk(top, []);
  return out;
}

/** A detail's scenes placed: every one, the leaves, each by slot, and each holder's own scenes placed. */
interface Placed {
  all: CompositionShot[];
  leaves: CompositionShot[];
  bySlot: Map<string, CompositionShot>;
  inside: Map<string, CompositionShot[]>;
}

const placedCache = new WeakMap<readonly CompositionShot[], Placed>();

function placed(top: readonly CompositionShot[]): Placed {
  const kept = placedCache.get(top);
  if (kept) return kept;
  const all: CompositionShot[] = [];
  const leaves: CompositionShot[] = [];
  const bySlot = new Map<string, CompositionShot>();
  const inside = new Map<string, CompositionShot[]>();
  // The top level is placed as it is; a scene at depth is a copy with its absolute start and its path.
  const walk = (level: readonly CompositionShot[], from: number, path: string[] | null): CompositionShot[] =>
    level.map((s) => {
      const at: CompositionShot = path ? { ...s, start: from + s.start, path } : s;
      all.push(at);
      bySlot.set(at.slot, at);
      if (isHolding(s)) inside.set(s.slot, walk(s.scenes, at.start, [...(path ?? []), s.slot]));
      else leaves.push(at);
      return at;
    });
  const holds = top.some((s) => isHolding(s));
  walk(top, 0, null);
  const out: Placed = holds ? { all, leaves, bySlot, inside } : { all: top as CompositionShot[], leaves: top as CompositionShot[], bySlot, inside };
  placedCache.set(top, out);
  return out;
}

/**
 * Every scene at any depth with its absolute start and `path` set, a holding scene before its scenes
 * (whose own `scenes` stay relative). Read once per array and kept: the same array answers the same list.
 * The top level's entries are its own objects, and a flat top level answers itself.
 */
export function placedScenes(top: readonly CompositionShot[]): CompositionShot[] {
  return placed(top).all;
}

/** The leaves of `placedScenes`, in play order: what plays footage. `top` itself when nothing holds scenes. */
export function placedLeaves(top: readonly CompositionShot[]): CompositionShot[] {
  return placed(top).leaves;
}

/** The scene with this slot at any depth, placed. */
export function sceneOf(top: readonly CompositionShot[], slot: string): CompositionShot | undefined {
  return placed(top).bySlot.get(slot);
}

/**
 * The level an `in=` path names: it follows the path while each step names a holding scene of the level
 * reached, so a leaf or an element's id ends the walk. `path` is the holders followed, `holder` the last
 * (null at the top level), `scenes` that level's scenes placed, and `from`/`to` its span in seconds of the
 * composition.
 */
export function levelOf(
  top: readonly CompositionShot[],
  inPath: readonly string[],
): { path: string[]; holder: CompositionShot | null; scenes: CompositionShot[]; from: number; to: number } {
  const { bySlot, inside } = placed(top);
  const path: string[] = [];
  let holder: CompositionShot | null = null;
  let scenes: CompositionShot[] = top as CompositionShot[];
  for (const step of inPath) {
    const next = scenes.find((s) => s.slot === step);
    const kids = next ? inside.get(next.slot) : undefined;
    if (!next || !kids) break;
    holder = bySlot.get(next.slot)!;
    scenes = kids;
    path.push(step);
  }
  if (holder) return { path, holder, scenes, from: holder.start, to: holder.start + holder.seconds };
  return { path, holder, scenes, from: 0, to: scenes.reduce((end, s) => Math.max(end, s.start + s.seconds), 0) };
}

/** The word id an anchor is moved to when the transcript no longer has its word (HomeStudio#194): no transcript holds it. */
export const GONE_WORD = "w999999";

/** Whether an anchor's word (`<clip>:w<n>`) is that placeholder: a word that is gone. */
export const isGoneWord = (word: string): boolean => word.endsWith(`:${GONE_WORD}`);

const r3 = (n: number) => Math.round(n * 1000) / 1000;
type TimedNode<T> = Node<T> & { seconds: number };

/** The leaf playing `at` seconds into a scene, how far into it, and the holders passed on the way down (the scene's own slot first when it holds). Past its end, the last leaf's end. */
export function leafUnder<T extends TimedNode<T>>(scene: T | (T & { scenes: T[] }), at: number): { leaf: T; at: number; path: string[] } {
  let s: T = scene;
  let t = at;
  const path: string[] = [];
  while (isHolding(s) && s.scenes.length > 0) {
    path.push(s.slot);
    let next = s.scenes[s.scenes.length - 1]!;
    let from = s.scenes.slice(0, -1).reduce((n, x) => n + x.seconds, 0);
    let acc = 0;
    for (const k of s.scenes) {
      if (t < acc + k.seconds - 1e-9) {
        next = k;
        from = acc;
        break;
      }
      acc += k.seconds;
    }
    t = Math.min(next.seconds, t - from);
    s = next;
  }
  return { leaf: s, at: r3(Math.max(0, t)), path };
}

/** Every holder's `seconds` made its scenes' sum again, bottom-up. */
export function sumUp<T extends TimedNode<T>>(top: readonly T[]): void {
  const sum = (s: T): number => {
    if (isHolding(s)) s.seconds = r3(s.scenes.reduce((n, k) => n + sum(k), 0));
    return s.seconds;
  };
  for (const s of top) sum(s);
}

/** A level without its holders that hold no scenes, bottom-up, so one left empty by that goes too: what's kept, and the slots taken out, innermost first. */
export function withoutEmpty<T extends Node<T>>(top: T[]): { kept: T[]; gone: string[] } {
  const gone: string[] = [];
  const walk = (level: T[]): T[] =>
    level.filter((s) => {
      if (!isHolding(s)) return true;
      s.scenes = walk(s.scenes);
      if (s.scenes.length > 0) return true;
      gone.push(s.slot);
      return false;
    });
  return { kept: walk(top), gone };
}

export interface SceneSpan {
  start: number;
  seconds: number;
}

/** Every scene's absolute start and length when each level plays end to end, holders and leaves alike. */
export function spansOf<T extends TimedNode<T>>(top: readonly T[], from = 0, out = new Map<string, SceneSpan>()): Map<string, SceneSpan> {
  let at = from;
  for (const s of top) {
    out.set(s.slot, { start: r3(at), seconds: s.seconds });
    if (isHolding(s)) spansOf(s.scenes, at, out);
    at += s.seconds;
  }
  return out;
}

// ---- clips in the rows above --------------------------------------------------------------------------------------

/** How many rows of clips there are above the main one. */
export const ROWS = 3;
/** A frame of the timeline: the least of a clip above that plays before the main row ends. */
const FRAME = 1 / 30;

/** Where a clip above the main row is: its row (1 is the lowest, `ROWS` the top one), the clip of the main row it starts over, and how far into it. */
export interface Above {
  row: number;
  over: string;
  at: number;
}

type AboveNode = { slot: string; seconds: number } & Above;

/** `spansOf` with the clips above: each starts `at` seconds into the clip it is over. Theirs say their `row`. */
export function spansWithAbove<T extends TimedNode<T>>(top: readonly T[], above: readonly AboveNode[] = []): Map<string, SceneSpan & { row?: number }> {
  const out: Map<string, SceneSpan & { row?: number }> = spansOf(top);
  for (const a of above) out.set(a.slot, { start: r3((out.get(a.over)?.start ?? 0) + a.at), seconds: a.seconds, row: a.row });
  return out;
}

/**
 * The clip of the main row a clip above starts over when it starts at `start`, and how far into it. The video ends with
 * its main row, so one that would start past that starts over the last clip and ends with it, or starts with it when it is longer.
 */
export function overAt<T extends TimedNode<T>>(top: readonly T[], start: number, seconds: number): { over: string; at: number } {
  let from = 0;
  const starts = top.map((s) => {
    const at = r3(from);
    from += s.seconds;
    return at;
  });
  const lands = start > from - FRAME + 1e-6 ? Math.max(starts.at(-1) ?? 0, from - seconds) : Math.max(0, start);
  const i = Math.max(0, starts.findLastIndex((s) => s <= lands + 1e-6));
  return { over: top[i]!.slot, at: r3(Math.max(0, lands - starts[i]!)) };
}

/**
 * The clips above after a change of the main row, `before` being where everything was (`spansWithAbove`). Each goes with the
 * clip it started over; when that one is gone, with the one that takes its place, as far into it. One left with less
 * under it than where it starts is over the clip that plays there now.
 */
export function keepAbove<T extends TimedNode<T>>(before: ReadonlyMap<string, SceneSpan & { row?: number }>, top: readonly T[], above: readonly AboveNode[]): void {
  if (above.length === 0 || top.length === 0) return;
  const main = [...before].filter(([, s]) => s.row === undefined);
  const now = spansOf(top);
  for (const a of above) {
    const was = before.get(a.slot);
    if (!was) continue;
    const i = main.findLastIndex(([, s]) => s.start <= was.start + 1e-6);
    const home = main.slice(Math.max(0, i)).find(([slot]) => now.has(slot));
    const start = home ? now.get(home[0])!.start + was.start - main[i]![1].start : Infinity;
    Object.assign(a, overAt(top, start, a.seconds));
  }
}

/**
 * The clips above after `start` to `end` was cut out of the main row and it closed up, `before` being where everything was:
 * each over the moment it was over, and one that started in the range where the cut closed. They play as long as they did.
 */
export function closeAbove<T extends TimedNode<T>>(before: ReadonlyMap<string, SceneSpan>, top: readonly T[], above: readonly AboveNode[], start: number, end: number): void {
  for (const a of above) {
    const was = before.get(a.slot)!.start;
    Object.assign(a, overAt(top, was < start ? was : Math.max(start, r3(was - (end - start))), a.seconds));
  }
}

/** What a clip must be to lie in a row above: one that plays a library recording and nothing else (`copiesOf`), with no block of the catalog over it. */
export const canLift = (s: { recording?: string; shot?: string; scene?: string; composition?: string; scenes?: unknown }, overlaid: boolean): boolean => !!s.recording && !s.shot && !s.scene && !s.composition && !s.scenes && !overlaid;

/**
 * Where the clips lifted together start: the first at `at`, else where it was, the others as far after it as they were.
 * `clips` say where they were, `end` is where the main row ends without them. Null when they lie too far apart for all to start over it.
 */
export function liftedStarts(clips: readonly SceneSpan[], end: number, at?: number): number[] | null {
  const first = Math.min(...clips.map((c) => c.start));
  const starts = clips.map((c) => (at ?? first) + c.start - first);
  // Past the main row's end they come back together, until the last to start plays to that end, or its first frame does.
  const over = Math.max(0, ...clips.map((c, i) => (starts[i]! > end - FRAME + 1e-6 ? starts[i]! - Math.max(0, end - c.seconds) : 0)));
  const back = Math.min(over, Math.min(...starts));
  const moved = starts.map((s) => r3(s - back));
  return moved.some((s) => s > end - FRAME + 1e-6) ? null : moved;
}

/**
 * Where a clip above trimmed to start `head` seconds into its footage starts there, `end` being the main row's. Its end stays
 * where it is on the timeline, so its start moves: no earlier than 0, no later than the main row's last frame.
 */
export function headAbove(clip: { start: number; head: number; rate: number }, head: number, end: number): number {
  const first = clip.head - clip.start * clip.rate;
  const last = clip.head + Math.max(0, end - FRAME - 0.001 - clip.start) * clip.rate;
  return Math.max(0, Math.min(Math.max(r3(head), r3(first)), Math.floor(last * 1000 + 1e-6) / 1000));
}

/** Whether a clip above can be cut in two at a moment of the timeline: the second half starts there, before the main row ends. */
export const splitsAbove = (at: number, end: number): boolean => at <= end - FRAME + 1e-6;

/** Whether a clip would lie on another of its row. */
export const rowTaken = (row: number, start: number, seconds: number, others: Iterable<SceneSpan & { row?: number }>): boolean => [...others].some((o) => o.row === row && start < o.start + o.seconds - 0.001 && o.start < start + seconds - 0.001);

/** What an edit is refused with when a clip above would lie on another and no row over it is free. */
export const ROWS_FULL = "no row above is free there";

/**
 * Two clips never overlap in one row: which go up, and to which row, `now` being where all are after an edit and `was` before
 * it (`spansWithAbove`). Of two that meet, the later one goes to the next row with room over it; one that was put down there
 * by hand (`dropped`) goes itself. `full` when the edit left one with no such row, which refuses it; the clips that lay on
 * each other before the edit don't count.
 */
export function raiseAbove(now: ReadonlyMap<string, SceneSpan & { row?: number }>, was: ReadonlyMap<string, SceneSpan & { row?: number }>, dropped: readonly string[] = []): { rows: Map<string, number>; full: boolean } {
  const climb = (spans: typeof now) => {
    const clips = [...spans].flatMap(([slot, { row, ...s }]) => (row === undefined ? [] : [{ slot, row, ...s }]));
    const first = (slot: string) => was.get(slot)?.start ?? Infinity;
    const late = (c: { slot: string }) => Number(dropped.includes(c.slot));
    const order = [...clips].sort((a, b) => late(a) - late(b) || a.start - b.start || (first(a.slot) === first(b.slot) ? 0 : first(a.slot) - first(b.slot)) || (a.slot < b.slot ? -1 : 1));
    const rows = new Map<string, number>();
    const stuck: string[] = [];
    order.forEach((c, i) => {
      if (!rowTaken(c.row, c.start, c.seconds, order.slice(0, i))) return;
      const others = clips.filter((x) => x !== c);
      const free = Array.from({ length: ROWS - c.row }, (_, n) => c.row + 1 + n).find((n) => !rowTaken(n, c.start, c.seconds, others));
      if (free === undefined) stuck.push(c.slot);
      else rows.set(c.slot, (c.row = free));
    });
    return { rows, stuck };
  };
  const { rows, stuck } = climb(now);
  if (stuck.length === 0) return { rows, full: false };
  const before = climb(was).stuck;
  return { rows, full: stuck.some((slot) => !before.includes(slot)) };
}

/** The track for a sound that came to lie on another: its own while there is room, else the first of its kind with room, else a new one after the rest. */
export function trackWithRoom(
  s: { id: string; track: number } & { start: number; duration: number },
  sounds: readonly { id: string; track: number; start: number; duration: number }[],
  tracks: readonly { n: number; voice: boolean; locked?: boolean }[],
): number {
  // A locked track takes no other sound in; one already on it stays.
  const room = (n: number) => (n === s.track || !tracks.some((t) => t.n === n && t.locked)) && !sounds.some((x) => x.id !== s.id && x.track === n && s.start < x.start + x.duration - 0.001 && x.start < s.start + s.duration - 0.001);
  if (room(s.track)) return s.track;
  const voice = tracks.some((t) => t.n === s.track && t.voice);
  return tracks.find((t) => t.voice === voice && room(t.n))?.n ?? Math.max(s.track, ...tracks.map((t) => t.n)) + 1;
}
