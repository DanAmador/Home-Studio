import { useQuery } from "@tanstack/react-query";
import type { ProjectKind } from "@homestudio/contract/api";
import { api, retryReach } from "@/lib/api";

/**
 * Which project kinds a step or preset suits (611). A thing that says its own `kinds` (a tag the engine or a provider gives it) wins;
 * nothing said suits every kind. A project of another kind still reaches it, under "Other kinds".
 * ponytail: the engine says no kinds yet, so this table stands in for them; drop the table when nodes and presets carry their own.
 */
const SUITS: Record<string, readonly ProjectKind[]> = {
  "check-joke": ["show"],
  "more-clips": ["show"],
  "stand-up": ["show"],
  "comedy-show": ["show"],
};

export const suitsKind = (thing: { id: string; kinds?: readonly ProjectKind[] }, kind: ProjectKind | undefined): boolean => {
  const kinds = thing.kinds ?? SUITS[thing.id];
  return !kind || !kinds || kinds.includes(kind);
};

/** The things that suit `kind`, then the rest; with no kind (outside a project) all of them suit. */
export function bySuit<T extends { id: string; kinds?: readonly ProjectKind[] }>(things: readonly T[], kind: ProjectKind | undefined): { suited: T[]; other: T[] } {
  return { suited: things.filter((t) => suitsKind(t, kind)), other: things.filter((t) => !suitsKind(t, kind)) };
}

/** The kind of the project named `project`; undefined outside a project, for Loose or while it loads (everything shows). */
export function useProjectKind(project: string | null | undefined): ProjectKind | undefined {
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.projects(), retry: retryReach, staleTime: 15_000, enabled: !!project });
  return project ? projects.data?.projects.find((p) => p.name === project)?.kind : undefined;
}
