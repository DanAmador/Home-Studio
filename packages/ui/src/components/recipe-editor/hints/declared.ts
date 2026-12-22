import type { RecipeSpec } from "@homestudio/contract";
import { eventsByRules, kindsOf } from "@homestudio/contract/events";
import type { RecipeHints } from "./types";

/** The data track's own clock columns, never drawn as a lane's data. */
const CLOCK = new Set(["frame", "t", "tick"]);

/**
 * What a recipe declares in the producer contract about how it reads to people: its groups (the
 * lanes, their order and sections), which group each parameter sits in, which numbers are seconds
 * of the clip, the clip's length, list entries' labels, and the data track's columns; and, whether
 * or not it declares groups, its events, its older names and its tuning knobs' catalog kind. Null
 * when it declares none of these, so an older producer keeps its module's hints or the generic reading.
 */
export function declaredHints(recipe: RecipeSpec): Partial<RecipeHints> | null {
  const declared: Partial<RecipeHints> = {};
  if (recipe.events?.length) {
    const rules = recipe.events;
    declared.events = (rows, columns) => eventsByRules(rules, rows, columns);
    declared.eventKinds = kindsOf(rules);
  }
  if (recipe.aliases?.length) declared.recipeAliases = Object.fromEntries(recipe.aliases.map((a) => [a, recipe.name]));
  const knobs = recipe.parameters.map((p) => (p.type.kind === "tuning" ? p.type.knobs : undefined)).find(Boolean);
  if (knobs) declared.tuningKind = knobs;

  const groups = recipe.groups ?? [];
  if (groups.length === 0) return Object.keys(declared).length > 0 ? declared : null;
  const main = recipe.main && groups.some((g) => g.id === recipe.main) ? recipe.main : groups[0]!.id;
  const columns = new Map((recipe.columns ?? []).map((c) => [c.name, c]));
  return {
    ...declared,
    lanes: () => groups.map((g) => ({ id: g.id, title: g.title, short: g.short ?? g.id.slice(0, 3).toUpperCase(), blurb: g.about })),
    laneOf: (spec) => spec.group ?? main,
    globalLane: main,
    sections: (lane) => groups.find((g) => g.id === lane)?.sections?.map((s) => ({ title: s.title, names: s.parameters })) ?? [],
    isClipTime: (spec) => spec.role === "moment",
    lengthParameter: recipe.length,
    itemLabel: (spec, index) => spec.itemLabels?.[index] ?? null,
    columnWords: (name) => columns.get(name)?.title ?? null,
    // A column the recipe doesn't list sits in the main group, unless it's the clock or a shape of its own.
    columnsOf: (lane, all) =>
      all.filter((c) => {
        const group = columns.get(c.name)?.group;
        return group ? group === lane : lane === main && !CLOCK.has(c.name) && c.type !== "object";
      }),
  };
}
