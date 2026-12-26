import { findScene, isHolding, leavesOf, raiseAbove, ROWS, ROWS_FULL, type SceneSpan, slotsOf, spansWithAbove, sumUp, withoutEmpty } from "@homestudio/contract/scenes";
import { type AboveRecord, CompositionError, type CompositionRecord, hashOf, r3, type ShotRecord } from "./record";

/**
 * A composition's record as a tree (scenes made of scenes): a holding scene's `scenes` are its scenes in
 * order, end to end, and its `seconds` is theirs together. Slots are unique across the whole tree, so a
 * slot finds its scene at any depth. Pure: what changes files is in `root.ts` (`syncHosts`) and the edits.
 */

/** The scene with this slot at any depth: the live array it's in, its index there and the holders it's inside, outermost first. A 404 when there's none. */
export function sceneIn(record: CompositionRecord, slot: string, name: string): { scene: ShotRecord; siblings: ShotRecord[]; index: number; path: string[] } {
  const found = findScene(record.shots, slot);
  if (!found && record.above?.some((a) => a.slot === slot)) throw new CompositionError(409, `${slot} lies in a row above the main one: bring it down first (lower_clips), then edit it.`);
  if (!found) throw new CompositionError(404, `"${name}" has no scene "${slot}".`);
  return found;
}

/** `sceneIn` for the edits a clip above takes too: that one stands among the clips above, inside nothing. */
export function clipPlaceIn(record: CompositionRecord, slot: string, name: string): ReturnType<typeof sceneIn> {
  return findScene<ShotRecord>(record.above ?? [], slot) ?? sceneIn(record, slot, name);
}

/** The clip above with this slot and where it starts, and where the main row under it ends; null for one of the main row. */
export function aboveOf(record: CompositionRecord, slot: string): { clip: AboveRecord; start: number; end: number } | null {
  const clip = record.above?.find((a) => a.slot === slot);
  return clip ? { clip, start: spansWithAbove(record.shots, record.above).get(slot)!.start, end: r3(record.shots.reduce((n, s) => n + s.seconds, 0)) } : null;
}

/** The clips above that lie on another each put a row up in the record (`raiseAbove`), `was` being where all were: whether any moved, and `full` when the change left one with no row to go to. */
export function raiseIn(record: CompositionRecord, was: ReadonlyMap<string, SceneSpan & { row?: number }>, dropped?: readonly string[]): { moved: boolean; full: boolean } {
  const { rows, full } = raiseAbove(spansWithAbove(record.shots, record.above), was, dropped);
  for (const a of record.above ?? []) a.row = rows.get(a.slot) ?? a.row;
  return { moved: rows.size > 0, full };
}

/** The refusal of an edit that leaves a clip above with no row to go to. */
export const rowsFull = () => new CompositionError(409, `Nothing was changed: ${ROWS_FULL}. The rows hold ${ROWS} clips at one moment; make room first, or put it at another moment.`);

/** The clip with this slot, on the main row at any depth or in a row above it. */
export const clipIn = (record: CompositionRecord, slot: string): ShotRecord | undefined => findScene(record.shots, slot)?.scene ?? record.above?.find((a) => a.slot === slot);

/** Every clip that plays something of its own: the main row's in order, then those in the rows above. */
export const everyLeaf = (record: CompositionRecord): ShotRecord[] => [...leavesOf(record.shots).map((l) => l.scene), ...(record.above ?? [])];

/** Every slot there is, at any depth and in every row. */
export const everySlot = (record: CompositionRecord): string[] => [...slotsOf(record.shots), ...(record.above ?? []).map((a) => a.slot)];

/** The scenes of a level: the top level when `within` is undefined, else that holding scene's (a 404 unless it is one). The live array. */
export function levelIn(record: CompositionRecord, within: string | undefined, name: string): ShotRecord[] {
  if (within === undefined) return record.shots;
  const found = findScene(record.shots, within);
  if (!found || !isHolding(found.scene)) throw new CompositionError(404, `"${name}" has no scene "${within}" that holds scenes.`);
  return found.scene.scenes;
}

export { leafUnder } from "@homestudio/contract/scenes";

/** Every holder's `seconds` made its scenes' sum again, bottom-up. */
export const resum = (record: CompositionRecord): void => sumUp(record.shots);

/** Holders with no scenes taken out, bottom-up, so one left empty by that goes too: the slots taken out, innermost first. */
export function prune(record: CompositionRecord): string[] {
  const { kept, gone } = withoutEmpty(record.shots);
  record.shots = kept;
  return gone;
}

/** Every slot and scene id the composition uses, at any depth, and `around` (the ids of every tree it plays in): what a new slot is none of. */
export function takenSlots(record: CompositionRecord, around: string[]): string[] {
  const scenes = (level: ShotRecord[]): string[] => level.flatMap((s) => [...(s.scene ? [s.scene] : []), ...(isHolding(s) ? scenes(s.scenes) : [])]);
  return [...everySlot(record), ...scenes(record.shots), ...around];
}

/** A holding scene's record: no producer, shot or recipe of its own, as long as its scenes together. */
export const holderRecord = (slot: string, scenes: ShotRecord[], size: { width: number; height: number }): ShotRecord => ({
  slot,
  producer: "",
  shot: "",
  recipe: null,
  seconds: r3(scenes.reduce((n, s) => n + s.seconds, 0)),
  fps: 30,
  width: size.width,
  height: size.height,
  filmedAt: null,
  marksHash: hashOf([]),
  scenes,
});
