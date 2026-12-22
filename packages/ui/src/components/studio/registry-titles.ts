import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CompositionDetail } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { api, retryReach } from "@/lib/api";
import { fromRegistry, titlesOf, type Titles } from "@/lib/hyperframes";

/**
 * The registry's titles, for a scene that says a block or a component of HyperFrames' registry (HomeStudio#124).
 * The registry is read only when the composition has such a scene, so a composition of hand-made scenes asks for
 * nothing; and it is read under the Media rail's own key, so the rail's unfiltered list and this are one request.
 * Until it is read, or where it cannot be, there are no titles and a name is said instead (`titled`).
 */
export function useRegistryTitles(detail: CompositionDetail | undefined): Titles | undefined {
  const wanted = !!detail && placedLeaves(detail.shotsInOrder).some(fromRegistry);
  const registry = useQuery({ queryKey: ["hyperframes-catalog", "", null, null], queryFn: () => api.hyperframesCatalog({}), retry: retryReach, staleTime: 5 * 60_000, enabled: wanted });
  const items = registry.data?.items;
  return useMemo(() => (items ? titlesOf(items) : undefined), [items]);
}
