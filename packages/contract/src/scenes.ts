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
