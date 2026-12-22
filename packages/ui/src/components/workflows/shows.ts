import { useQuery } from "@tanstack/react-query";
import type { ShowsAs, WorkflowNode, WorkflowStep } from "@homestudio/contract/api";
import { api, retryReach } from "@/lib/api";

/** What a step of a run says it made (`shows` in the registry), by the step's node or an old name of it (`was`): null when the step says none. A run's screens draw by this, never by the step's name. */
export type Shows = (step: Pick<WorkflowStep, "node"> | undefined) => ShowsAs | null;

export function showsFrom(nodes: readonly WorkflowNode[]): Shows {
  const by = new Map<string, ShowsAs | undefined>();
  for (const n of nodes) for (const was of n.was ?? []) by.set(was, n.shows);
  for (const n of nodes) by.set(n.id, n.shows);
  return (step) => (step ? (by.get(step.node) ?? null) : null);
}

/** `showsFrom` the registry the screens already load (one query, shared). */
export function useShows(): Shows {
  const nodes = useQuery({ queryKey: ["workflow-nodes"], queryFn: api.workflowNodes, retry: retryReach, staleTime: Infinity });
  return showsFrom(nodes.data?.nodes ?? []);
}
