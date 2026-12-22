import { findScene, isHolding, slotsOf } from "@homestudio/contract/scenes";
import { CompositionError, type CompositionRecord, hashOf, r3, type ShotRecord } from "./record";

/**
 * A composition's record as a tree (scenes made of scenes): a holding scene's `scenes` are its scenes in
 * order, end to end, and its `seconds` is theirs together. Slots are unique across the whole tree, so a
 * slot finds its scene at any depth. Pure: what changes files is in `root.ts` (`syncHosts`) and the edits.
 */

/** The scene with this slot at any depth: the live array it's in, its index there and the holders it's inside, outermost first. A 404 when there's none. */
export function sceneIn(record: CompositionRecord, slot: string, name: string): { scene: ShotRecord; siblings: ShotRecord[]; index: number; path: string[] } {
  const found = findScene(record.shots, slot);
  if (!found) throw new CompositionError(404, `"${name}" has no scene "${slot}".`);
  return found;
}

/** The scenes of a level: the top level when `within` is undefined, else that holding scene's (a 404 unless it is one). The live array. */
export function levelIn(record: CompositionRecord, within: string | undefined, name: string): ShotRecord[] {
  if (within === undefined) return record.shots;
  const found = findScene(record.shots, within);
  if (!found || !isHolding(found.scene)) throw new CompositionError(404, `"${name}" has no scene "${within}" that holds scenes.`);
  return found.scene.scenes;
}

/** The leaf playing `at` seconds into a scene, how far into it, and the holders passed on the way down (the scene's own slot first when it holds). Past its end, the last leaf's end. */
export function leafUnder(scene: ShotRecord, at: number): { leaf: ShotRecord; at: number; path: string[] } {
  let s = scene;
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
export function resum(record: CompositionRecord): void {
  const sum = (s: ShotRecord): number => {
    if (isHolding(s)) s.seconds = r3(s.scenes.reduce((n, k) => n + sum(k), 0));
    return s.seconds;
  };
  for (const s of record.shots) sum(s);
}

/** Holders with no scenes taken out, bottom-up, so one left empty by that goes too: the slots taken out, innermost first. */
export function prune(record: CompositionRecord): string[] {
  const gone: string[] = [];
  const walk = (level: ShotRecord[]): ShotRecord[] =>
    level.filter((s) => {
      if (!isHolding(s)) return true;
      s.scenes = walk(s.scenes);
      if (s.scenes.length > 0) return true;
      gone.push(s.slot);
      return false;
    });
  record.shots = walk(record.shots);
  return gone;
}

/** Every slot and scene id the composition uses, at any depth, and `around` (the ids of every tree it plays in): what a new slot is none of. */
export function takenSlots(record: CompositionRecord, around: string[]): string[] {
  const scenes = (level: ShotRecord[]): string[] => level.flatMap((s) => [...(s.scene ? [s.scene] : []), ...(isHolding(s) ? scenes(s.scenes) : [])]);
  return [...slotsOf(record.shots), ...scenes(record.shots), ...around];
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
