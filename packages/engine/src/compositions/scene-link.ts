import type { CatalogEntry, Experiment, RecipeSpec } from "@homestudio/contract";
import type { CaseRef, CompositionDetail, CompositionShot, SceneVariables } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { linkableParameters, linkOf } from "@homestudio/contract/variables";
import { caseValuesOf } from "./linked-footage";

/**
 * A scene played from a case has its case's values as its HyperFrames variables from the moment it's added
 * (spec Goal 16), so an edit to one of its settings is kept in the composition, not on the page. Pure: which
 * scenes, and what each is given.
 */

/** Whether a scene plays producer footage (a clip or a still: not a scene recipe's scene, an authored scene, a recording or a composition), given its footage's `media` (none when it has no footage). */
export function playsProducerFootage(scene: CompositionShot, media: string | undefined): boolean {
  return media !== undefined && media !== "scene" && !scene.scene && !scene.authored && !scene.recording && !scene.composition;
}

/**
 * The scenes to link: leaves playing producer footage from a case (`planned`'s, by slot, else their footage's),
 * with no variables yet. A brought-in project's scenes are its producer's, never linked.
 */
export function scenesToLink(detail: CompositionDetail, planned: ReadonlyMap<string, CaseRef>): { slot: string; producer: string; case: CaseRef }[] {
  if (detail.source) return [];
  const footage = new Map(detail.footage.map((f) => [f.shot, f]));
  return placedLeaves(detail.shotsInOrder).flatMap((s) => {
    const f = footage.get(s.slot);
    const kase = planned.get(s.slot) ?? f?.case ?? null;
    if (!f || !kase || !playsProducerFootage(s, f.media) || s.variables.length > 0) return [];
    return [{ slot: s.slot, producer: f.producer, case: kase }];
  });
}

/**
 * What each of one producer's scenes to link is given: its case's values, declared as its recipe's parameters
 * (`linkableParameters`). One whose case or recipe can't be read now is left for the next save of cases.
 */
export function linksFor(
  detail: CompositionDetail,
  planned: ReadonlyMap<string, CaseRef>,
  producer: string,
  recipes: readonly Pick<RecipeSpec, "name" | "parameters">[],
  catalog: CatalogEntry[] | null,
  experiments: ReadonlyMap<string, Readonly<Experiment>>,
): SceneVariables[] {
  return scenesToLink(detail, planned)
    .filter((t) => t.producer === producer)
    .flatMap((t) => {
      const experiment = experiments.get(t.case.experiment);
      const values = experiment ? caseValuesOf(experiment, t.case.case) : null;
      const spec = experiment ? recipes.find((r) => r.name === experiment.recipe) : undefined;
      return values && spec ? [{ slot: t.slot, ...linkOf(linkableParameters(spec.parameters), values, catalog) }] : [];
    });
}
