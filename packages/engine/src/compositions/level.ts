import { CompositionError, type CompositionRecord } from "./record";
import { levelIn, sceneIn } from "./tree";

/**
 * Where a level of the tree is on the composition's clock: the top level from 0, a holding scene's
 * scenes from the holder's own start (what comes before it at each level it is inside, outermost first).
 * What an add at depth places by, since a scene's start in the record is its holder's.
 */
export function levelFrom(record: CompositionRecord, within: string | undefined, name: string): number {
  if (within === undefined) return 0;
  levelIn(record, within, name);
  const found = sceneIn(record, within, name);
  let from = 0;
  let siblings = record.shots;
  for (const slot of [...found.path, within]) {
    const at = siblings.findIndex((s) => s.slot === slot);
    if (at < 0) throw new CompositionError(404, `"${name}" has no scene "${slot}".`);
    from += siblings.slice(0, at).reduce((end, s) => end + s.seconds, 0);
    siblings = siblings[at]!.scenes ?? [];
  }
  return Math.round(from * 1000) / 1000;
}

/** Where a level ends on the composition's clock: its start and its scenes' length together. */
export function levelEnd(record: CompositionRecord, within: string | undefined, name: string): number {
  const own = levelIn(record, within, name).reduce((end, s) => end + s.seconds, 0);
  return Math.round((levelFrom(record, within, name) + own) * 1000) / 1000;
}
