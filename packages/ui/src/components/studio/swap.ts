import type { CompositionShot, FootageCandidate, LinkedFootage } from "@homestudio/contract/api";

const LABELS: Record<FootageCandidate["group"], string> = { case: "Films of this case", experiment: "Other cases", recipe: "Same recipe" };

/** The strip's rows, in the engine's order: each group that has shots, dropped ones only when asked. */
export function stripGroups(candidates: FootageCandidate[], showDropped: boolean): { group: FootageCandidate["group"]; label: string; shots: FootageCandidate[] }[] {
  return (Object.keys(LABELS) as FootageCandidate["group"][])
    .map((group) => ({ group, label: LABELS[group], shots: candidates.filter((x) => x.group === group && (showDropped || x.review !== "dropped")) }))
    .filter((g) => g.shots.length > 0);
}

/** How many of the candidates are dropped shots, which the strip keeps behind "Show dropped". */
export function droppedCount(candidates: FootageCandidate[]): number {
  return candidates.filter((x) => x.review === "dropped").length;
}

/** When a film was made as a time, whatever shape its `filmedAt` is written in; 0 for one that isn't a date. */
const timeOf = (at: string) => {
  const t = Date.parse(at);
  return Number.isNaN(t) ? 0 : t;
};

/** What Vary opens: this case's newest film by when it was filmed, else the film playing. */
export function varyFilm(candidates: FootageCandidate[]): FootageCandidate | undefined {
  return candidates.filter((c) => c.group === "case").sort((a, b) => timeOf(b.filmedAt) - timeOf(a.filmedAt))[0] ?? candidates.find((c) => c.playing);
}

/** What the picture says of a picked element: the scene it's in, the case it names (`data-case`, on it or around it), and the footage elements it is or holds, by id and src. */
export interface PickedFootage {
  slot: string | null;
  ref: string | null;
  elements: { id: string | null; src: string | null }[];
}

/**
 * The linked footage a picked element plays: the case it names, else the footage of its scene one of its elements is (by
 * id, else by src), so footage that names no case (linked by its shot's folder) has its case and Swap too.
 */
export function footageOfPick(scenes: CompositionShot[], pick: PickedFootage): { scene: CompositionShot; link: LinkedFootage } | null {
  const inScene = scenes.filter((s) => !pick.slot || s.slot === pick.slot);
  if (pick.ref) {
    for (const scene of inScene) {
      const link = scene.footage?.find((l) => l.ref === pick.ref);
      if (link) return { scene, link };
    }
  }
  for (const by of ["id", "src"] as const) {
    for (const el of pick.elements) {
      const want = el[by];
      if (!want) continue;
      for (const scene of inScene) {
        const link = scene.footage?.find((l) => l.elements.some((e) => e[by] === want));
        if (link) return { scene, link };
      }
    }
  }
  return null;
}
