import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { type ConfigurationSummary, type DeliveryDestination, PROJECT_KINDS, type ProjectKind } from "@homestudio/contract/api";
import { api, retryReach } from "./api";

/**
 * A configuration (637; "edition" is retired, 724): the app's shown name, the project kinds New project offers, the
 * destinations a video can go to and the wording of empty screens. The kinds and whether the owner's parts show come from
 * the engine's configuration (854), the words from here. One app; the configuration is data, and which one runs
 * is the engine's to say (`GET /api/configuration`, 752): the page never picks its own.
 */
export interface Configuration {
  id: string;
  /** The name in the top bar, the tab title and the project-form words. */
  name: string;
  /** The kinds New project offers, in order (the engine's `projectKinds`, else these); with one, the picker is skipped and the project starts as it. */
  kinds: readonly ProjectKind[];
  /** The placeholder of the New project name field. */
  namePlaceholder: string;
  /** The destinations a video can be sent to, in DESTINATIONS' order; left out, every one. */
  destinations?: readonly DeliveryDestination[];
  /** What a video being made is called while the owner's parts are hidden, one and many; an edit when left out. */
  work?: readonly [one: string, many: string];
  /** False: the owner's and developer's parts are hidden until they are switched on in Settings (the engine's word, 854). */
  ownerTools?: boolean;
  /** The brand kit new compositions start from (a brand's id), when the configuration has one. */
  brandKit?: string;
}

const fullKinds: ProjectKind[] = ["show", "trailer", "blank"];
const FULL: Configuration = { id: "full", name: "HomeStudio", kinds: fullKinds, namePlaceholder: "What it's for: a gig, a series, a game" };

/** Full offers every kind: a plug-in's kind (lib/extensions.ts) joins it. */
export function offerInFull(kind: ProjectKind): void {
  if (!fullKinds.includes(kind)) fullKinds.push(kind);
}

/** The configurations we have words for; a plug-in adds its own (lib/extensions.ts). */
export const CONFIGURATIONS: Record<string, Configuration> = {
  full: FULL,
  editor: { id: "editor", name: "HomeStudio", kinds: ["blank", "trailer", "show"], namePlaceholder: "What it's for: a trip, a film, a talk", destinations: ["youtube", "tiktok"] },
  comedian: { id: "comedian", name: "Comedian Studio", work: ["show", "shows"], kinds: ["show"], namePlaceholder: "What it's for: a gig, a set, a special", destinations: ["youtube", "tiktok"] },
};

/** While the engine hasn't answered: no name and no kinds, so nothing shows that the engine may then take back. */
export const PENDING: Configuration = { id: "", name: "", kinds: [], namePlaceholder: "", destinations: [] };

/**
 * The page's configuration for what the engine says it runs (`GET /api/configuration`): its id names one of ours
 * (`everything` is Full); one we have no words for (a folder of its own) shows as Full.
 * Its kinds are the engine's when every one is a project kind; a configuration written before 854 listed other words there, and keeps ours.
 */
export function configurationFor(summary: (Pick<ConfigurationSummary, "id"> & Partial<Pick<ConfigurationSummary, "projectKinds" | "ownerTools">>) | null | undefined): Configuration {
  if (!summary) return PENDING;
  const words = CONFIGURATIONS[summary.id === "everything" ? "full" : summary.id] ?? FULL;
  const said = summary.projectKinds ?? [];
  const known = said.filter((k): k is ProjectKind => (PROJECT_KINDS as readonly string[]).includes(k));
  return { ...words, kinds: known.length > 0 && known.length === said.length ? known : words.kinds, ownerTools: summary.ownerTools };
}

/** The configuration this page runs under, as the engine says; the tab title follows it. An engine that can't be reached shows as Full. */
export function useConfiguration(): Configuration {
  const query = useQuery({ queryKey: ["configuration"], queryFn: api.configuration, retry: retryReach, staleTime: Infinity });
  const unreached = query.isError && !query.data;
  const c = useMemo(() => (unreached ? FULL : configurationFor(query.data)), [unreached, query.data]);
  useEffect(() => {
    if (c.name) document.title = c.name;
  }, [c.name]);
  return c;
}
