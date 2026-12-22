import type { RecipeHints } from "./types";

/**
 * The reading for a producer HomeStudio has no hints for: one lane for the recipe's own parameters
 * and one for those every recipe takes, words from the parameters' titles and names, clip times
 * only where the contract says so (`times`, or a number in seconds), every data column under the
 * first lane, and no events.
 */
export const genericHints: RecipeHints = {
  lanes: (recipe) => [
    { id: "parameters", title: "Parameters", short: "PAR", blurb: `What ${recipe.name} takes` },
    { id: "universal", title: "Every recipe takes", short: "ALL", blurb: "The parameters every recipe of this producer takes" },
  ],
  laneOf: (spec) => (spec.universal ? "universal" : "parameters"),
};
