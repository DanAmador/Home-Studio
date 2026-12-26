import type { CompositionDetail, CompositionShot, CueElementRef } from "@homestudio/contract/api";
import { textFrom, textLength, wholeText } from "@homestudio/contract/hand-edits";
import { isHolding, levelOf, placedLeaves } from "@homestudio/contract/scenes";

/**
 * The level of scenes the studio is at (scenes made of scenes), pure: the scenes of the holding scene the
 * `in=` path has gone into (the top level when none), placed on the composition's axis, which the Scenes
 * row draws and edits as blocks; where a holder's scenes meet, the scene of a level at a time, which picks
 * can be grouped, the leaves under a level (whose cues and camera the lanes show) and the crumbs of a path.
 */

/** The scenes of one level, at absolute starts, with the holders followed to it and its span in seconds of the composition. */
export interface SceneLevel {
  /** The holding scenes gone into, outermost first; empty at the top level. */
  path: string[];
  /** The last of them, placed; null at the top level. */
  holder: CompositionShot | null;
  scenes: CompositionShot[];
  from: number;
  to: number;
}

const levels = new WeakMap<readonly CompositionShot[], Map<string, SceneLevel>>();

/** The level `inPath` names (its holders followed, a leaf or an element ending the walk): the same object for the same detail and level. */
export function sceneLevel(detail: Pick<CompositionDetail, "shotsInOrder">, inPath: readonly string[]): SceneLevel {
  const top = detail.shotsInOrder;
  const found = levelOf(top, inPath);
  const key = found.path.join("/");
  let kept = levels.get(top);
  if (!kept) levels.set(top, (kept = new Map()));
  const was = kept.get(key);
  if (was) return was;
  kept.set(key, found);
  return found;
}

/** The frames of the composition where a holding scene's scenes meet (`holder` placed, its own `scenes` from its start); none for a leaf. */
export function seamsOf(holder: CompositionShot, fps: number): number[] {
  if (!isHolding(holder)) return [];
  return holder.scenes.slice(1).map((s) => Math.round((holder.start + s.start) * fps));
}

/** The scene of the level playing at `t` (seconds of the composition), the last one at its very end; null outside the level. */
export function sceneAtTime(level: SceneLevel, t: number): CompositionShot | null {
  const eps = 1e-6;
  const hit = level.scenes.find((s) => t >= s.start - eps && t < s.start + s.seconds - eps);
  if (hit) return hit;
  const last = level.scenes[level.scenes.length - 1];
  return last && Math.abs(t - (last.start + last.seconds)) < eps ? last : null;
}

/** The picked scenes of the level in their order, when they are two or more neighbours there and nothing picked is elsewhere: what Group would make one. */
export function groupable(level: SceneLevel, picks: ReadonlySet<string>): string[] | null {
  if (picks.size < 2) return null;
  const at = level.scenes.flatMap((s, i) => (picks.has(s.slot) ? [i] : []));
  if (at.length !== picks.size) return null;
  if (at.some((i, k) => k > 0 && i !== at[k - 1]! + 1)) return null;
  return at.map((i) => level.scenes[i]!.slot);
}

const everywhere = new WeakMap<object, CompositionShot[]>();

/** The clips of every row: the main one's, then the ones above it. The main row itself when there are none above; the same array for the same detail. */
export function everyClip(detail: Pick<CompositionDetail, "shotsInOrder" | "above">): CompositionShot[] {
  if (!detail.above?.length) return detail.shotsInOrder;
  const kept = everywhere.get(detail) ?? [...detail.shotsInOrder, ...detail.above];
  everywhere.set(detail, kept);
  return kept;
}

/**
 * The text a cue is a piece of (itself when no cut runs through it): the pieces that play, first to last, when it begins and
 * stops showing, and how long it lasts, in seconds of the composition. Null when it isn't there.
 */
export function wholeCue(detail: Pick<CompositionDetail, "shotsInOrder" | "above">, cue: CueElementRef): { pieces: CueElementRef[]; from: number; to: number; seconds: number } | null {
  const row = new Map(detail.above?.map((a) => [a.slot, a.row]));
  const clips = placedLeaves(everyClip(detail)).map(({ slot, start, seconds, elements }) => ({ slot, start, seconds, row: row.get(slot), texts: elements.map((e) => textFrom(e)) }));
  const pieces = wholeText(clips, cue)?.pieces;
  return pieces ? { pieces: pieces.map(({ slot, id }) => ({ slot, id })), from: pieces[0]!.from, to: pieces.at(-1)!.to, seconds: textLength(clips, cue) } : null;
}

/** The leaves under the level, placed: every leaf at the top level, with the clips of the rows above; a holder's own inside it. */
export function subtreeLeaves(detail: Pick<CompositionDetail, "shotsInOrder" | "above">, level: SceneLevel): CompositionShot[] {
  if (level.path.length === 0) return placedLeaves(everyClip(detail));
  return placedLeaves(detail.shotsInOrder).filter((s) => level.path.every((slot, i) => s.path?.[i] === slot));
}

/** The scenes `inPath` goes through, holders and the leaf it ends in, each named by its title (else its slot) at its depth (1 for the top level's). */
export function crumbsOf(detail: Pick<CompositionDetail, "shotsInOrder">, inPath: readonly string[]): { slot: string; label: string; depth: number }[] {
  const out: { slot: string; label: string; depth: number }[] = [];
  let level: readonly CompositionShot[] = detail.shotsInOrder;
  for (const step of inPath) {
    const s = level.find((x) => x.slot === step);
    if (!s) break;
    out.push({ slot: s.slot, label: s.copy?.title?.trim() || s.slot, depth: out.length + 1 });
    if (!isHolding(s)) break;
    level = s.scenes;
  }
  return out;
}
