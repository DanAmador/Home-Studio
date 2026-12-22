import type { ProducerStatus } from "@homestudio/contract/api";
import { recipesHref } from "@/lib/route";

/** A producer's state in words for the Library header: reachable or not, and why (homestudio/one-studio-every-maker#615). */
export function producerState(status: ProducerStatus | undefined, failed: boolean): { text: string; tone: "ok" | "warn" | "dim" } {
  if (failed) return { text: "Not reachable: the engine could not ask it.", tone: "warn" };
  if (!status) return { text: "Checking…", tone: "dim" };
  if (status.state === "ready") return { text: "Connected and ready to film.", tone: "ok" };
  if (status.state === "busy") return { text: `Connected, busy${status.detail ? `: ${status.detail}` : "."}`, tone: "warn" };
  return { text: `Not reachable${status.detail ? `: ${status.detail}` : "."}`, tone: "warn" };
}

export const recipeCountWords = (n: number) => `${n} ${n === 1 ? "recipe" : "recipes"}`;

/** The Film a recipe button's target: the one recipe when there is one, else the list of them. */
export const filmRecipeHref = (producer: string, recipes: readonly { name: string }[]) => recipesHref(producer, recipes.length === 1 ? recipes[0]!.name : null);

/** The empty state of a producer with no shots: the one step to take. */
export const emptyProducerWords = (recipes: number) => (recipes > 0 ? "Nothing filmed yet. Press Film a recipe, pick one and film your first shot." : "Nothing filmed yet, and it has no recipes to film.");
