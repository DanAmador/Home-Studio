import type { CompositionDetail, NewComposition } from "@homestudio/contract/api";

/** One recipe of a tutorial, in the order it plays: its newest film when it has one, else none yet. */
export interface TutorialStep {
  recipe: string;
  /** The newest filmed shot of the recipe (its id in the producer), or null when it has never been filmed. */
  shot: string | null;
}

/** The engine calls a tutorial is made of: a composition made empty or from its first film, then one scene per recipe. */
export interface TutorialApi {
  newComposition: (request: NewComposition) => Promise<CompositionDetail>;
  addShots: (name: string, shots: NewComposition["shots"]) => Promise<CompositionDetail>;
  addScene: (name: string, scene: { producer: string; recipe: string }) => Promise<{ composition: CompositionDetail }>;
}

/** A composition's folder name from what the owner typed: lowercase letters, digits and single dashes. */
export function tutorialSlug(title: string): string {
  return title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

/** The first name from `base` that no composition has: `base`, `base-2`, `base-3`… */
export function freeName(base: string, taken: readonly string[]): string {
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base}-${i}`)) return `${base}-${i}`;
}

/**
 * A tutorial made from recipes, in order: the composition is made under the producer and the project; a recipe
 * already filmed plays its newest film, one never filmed becomes a scene that holds its place and is filmed
 * at once, playing the film once it lands. Returns the composition's name and how many films were queued.
 */
export async function makeTutorial(
  api: TutorialApi,
  request: { name: string; title: string; project: string; producer: string; steps: readonly TutorialStep[] },
): Promise<{ name: string; queued: number; composition: CompositionDetail }> {
  const { name, title, project, producer, steps } = request;
  if (steps.length === 0) throw new Error("Pick at least one recipe.");
  const first = steps[0]!;
  let composition = await api.newComposition({
    name,
    title,
    producer,
    meta: { project },
    shots: first.shot ? [{ producer, shot: first.shot }] : [],
    ...(first.shot ? {} : { width: 1920, height: 1080 }),
  });
  let queued = 0;
  if (!first.shot) {
    composition = (await api.addScene(name, { producer, recipe: first.recipe })).composition;
    queued++;
  }
  for (const step of steps.slice(1)) {
    if (step.shot) composition = await api.addShots(name, [{ producer, shot: step.shot }]);
    else {
      composition = (await api.addScene(name, { producer, recipe: step.recipe })).composition;
      queued++;
    }
  }
  return { name, queued, composition };
}
