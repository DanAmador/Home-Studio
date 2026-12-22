import type { CompositionShot, FootageOutdated } from "@homestudio/contract/api";
import { leavesOf } from "@homestudio/contract/scenes";

/**
 * A scene's choices of footage (scenes made of scenes), pure: how many films and cases its leaves could
 * play besides the ones playing, for the small count on its block and its inspector.
 */

/**
 * The choices under a scene: over its leaves (itself when it holds none), each one's other films held, a newer
 * film of its case on offer that it doesn't hold, each linked element's other cases, and each link with a newer film.
 */
export function choiceCount(scene: CompositionShot, outdated: readonly FootageOutdated[] | undefined): number {
  let count = 0;
  for (const { scene: leaf } of leavesOf([scene])) {
    count += (leaf.alternatives?.length ?? 1) - 1;
    const newer = outdated?.find((o) => o.shot === leaf.slot)?.newer;
    if (newer && !leaf.alternatives?.some((a) => a.shot === newer.shot)) count += 1;
    for (const link of leaf.footage ?? []) {
      for (const e of link.elements) count += (e.alternatives?.length ?? 1) - 1;
      if (link.newest) count += 1;
    }
  }
  return count;
}
