import type { CompositionSummary } from "@homestudio/contract/api";

/** A producer's compositions: those its footage (or, with none yet, the producer it was made under) names; a mixed one lists under each of its producers. */
export function compositionsOf<C extends Pick<CompositionSummary, "producers">>(list: C[], producer: string): C[] {
  return list.filter((c) => c.producers.includes(producer));
}
