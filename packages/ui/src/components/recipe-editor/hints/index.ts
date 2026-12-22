import type { RecipeSpec } from "@homestudio/contract";
import { declaredHints } from "./declared";
import { genericHints } from "./generic";
import type { ProducerHints, RecipeHints } from "./types";

export type * from "./types";
export { genericHints } from "./generic";
export { declaredHints } from "./declared";

/**
 * What a producer's contract can't say yet, by its id in homestudio.config.json, from its producer
 * module: reading its data track, words that depend on values, older manifests' text. These shrink
 * as the contract grows; everything a recipe declares (groups, words, moments, columns, events)
 * comes from the contract instead.
 */
const registry = new Map<string, ProducerHints>();

/**
 * Gives a producer its own hints: the app does it when the producer's module loads, and a shell may
 * do it for a producer of its own. Call it before the recipe page opens.
 */
export function registerHints(producer: string, hints: ProducerHints): void {
  registry.set(producer, hints);
}

/**
 * A recipe's hints: what it declares first, then its producer's own hints for the rest, then the
 * generic reading.
 */
export function hintsFor(producer: string, recipe: RecipeSpec): RecipeHints {
  return { ...genericHints, ...registry.get(producer), ...declaredHints(recipe) };
}
