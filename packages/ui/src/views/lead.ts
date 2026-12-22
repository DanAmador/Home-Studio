import type { CompositionSummary, ProjectSummary } from "@homestudio/contract/api";

/** The project's newest composition: the one its card shows a frame of. */
export const leadOf = (p: ProjectSummary, all: CompositionSummary[]): CompositionSummary | undefined => {
  const mine = new Set(p.compositions);
  return all.filter((c) => mine.has(c.name)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
};
