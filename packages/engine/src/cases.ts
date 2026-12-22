import type { Experiment } from "@homestudio/contract";
import { SHOT_SEGMENT, slug } from "./experiments";

/** One shot as cases are made from it: where it sits, what made it, and when. */
export interface ShotOfRecipe {
  /** Its folder under the shots folder: `cover-20261003-005322`, or `cover-proof/a-home-run-2`. */
  id: string;
  /** The experiment folder it sits in, and the case it films there; null for a shot filmed alone. */
  group: string | null;
  case: string | null;
  /** The recipe by the producer's name for it, or null when no recipe the producer describes made it. */
  recipe: string | null;
  parameters: Record<string, unknown>;
  filmedAt: string | null;
}

/** An experiment to save so every shot that made it can be filmed again. */
export interface CasesToSave {
  name: string;
  experiment: Experiment;
  /** The shots each case was taken from, by case name. */
  from: Record<string, string>;
}

/**
 * Every shot's recipe and values as a case (HomeStudio#47): a shot of an experiment is a case of it, by
 * its case's name; a shot filmed alone is a case of `<recipe>-shots`, by its folder's name. A case filmed
 * more than once keeps the values of its newest shot. A case keeps every value its shot was filmed with,
 * not only those that differ from the recipe's defaults, so a change of defaults can't change what it
 * films. A group whose shots came from more than one recipe goes by the one most of them came from, and
 * the others' shots are left out of it, as are shots of no recipe the producer describes. A case name
 * a case can't have becomes its slug (`character-height-1.2_loadout-bat`: `character-height-1-2-loadout-bat`).
 */
export function casesOfShots(shots: ShotOfRecipe[]): { save: CasesToSave[]; left: { id: string; why: string }[] } {
  const left: { id: string; why: string }[] = [];
  const groups = new Map<string, ShotOfRecipe[]>();
  for (const shot of shots) {
    if (!shot.recipe) {
      left.push({ id: shot.id, why: "no recipe the producer describes made it" });
      continue;
    }
    const name = shot.group ?? `${shot.recipe}-shots`;
    if (!SHOT_SEGMENT.test(name)) {
      left.push({ id: shot.id, why: `"${name}" can't name an experiment` });
      continue;
    }
    groups.set(name, [...(groups.get(name) ?? []), shot]);
  }

  const save: CasesToSave[] = [];
  for (const [name, members] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const count = new Map<string, number>();
    for (const m of members) count.set(m.recipe!, (count.get(m.recipe!) ?? 0) + 1);
    const recipe = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
    const newest = new Map<string, ShotOfRecipe>();
    for (const m of members) {
      if (m.recipe !== recipe) {
        left.push({ id: m.id, why: `filmed by ${m.recipe}, not ${recipe} like the rest of ${name}` });
        continue;
      }
      // A producer's own experiments may name cases a HomeStudio case can't be named (with `_` or `.` in them): the case takes its slug, and `from` keeps the folder.
      const caseName = slug(m.group ? (m.case ?? m.id.split("/").pop()!) : m.id);
      if (!SHOT_SEGMENT.test(caseName)) {
        left.push({ id: m.id, why: `"${caseName}" can't name a case` });
        continue;
      }
      const before = newest.get(caseName);
      if (!before || (m.filmedAt ?? "") > (before.filmedAt ?? "")) newest.set(caseName, m);
    }
    if (newest.size === 0) continue;
    const cases = [...newest].sort(([a], [b]) => a.localeCompare(b));
    save.push({
      name,
      experiment: { recipe, cases: cases.map(([caseName, m]) => ({ name: caseName, set: m.parameters })) },
      from: Object.fromEntries(cases.map(([caseName, m]) => [caseName, m.id])),
    });
  }
  return { save, left };
}
