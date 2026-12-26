import { createElement, Suspense, type ComponentType, type ReactNode } from "react";
import type { ProducerSummary, ProjectKind } from "@homestudio/contract/api";
import { offerInFull, CONFIGURATIONS, type Configuration } from "./configuration";
import { DESTINATIONS, type Destination } from "./deliveries";
import { KINDS } from "./projects";

/**
 * What a plug-in adds to the screens besides its pages (`registerPage`, route.ts), panels and lanes (`registerPanel`,
 * `registerLane`): a few named places a component may fill, a project tab, a project kind, a configuration and a
 * destination row. The app reads these lists and names nobody's plug-in; with none loaded each list is empty and the
 * screens are the public app's alone. A plug-in fills them from its `ui/index.ts` (lib/plugin-loader.ts loads it).
 */

/** The places a plug-in's component may show, with what each is given. */
export type SlotProps = {
  /** Under the top bar on every page: something the owner must know whatever is open. */
  "header.below": { producers: ProducerSummary[]; producer: string | null };
  /** Settings → Engine, under the engine's own state. */
  "settings.engine": { producers: ProducerSummary[] };
  /** A project's Compositions tab, in the row beside New composition; the producer is the one the project is made with. */
  "project.compositions": { producer: ProducerSummary };
  /** A project's Footage tab, under its folders and picks: the producers the project is made with. */
  "project.footage": { producers: ProducerSummary[] };
  /** Exports, beside its Compositions / All exports switch. */
  "exports.views": Record<string, never>;
};
export type SlotName = keyof SlotProps;

const slots = new Map<SlotName, ComponentType<never>[]>();

/** Shows `component` in the place `name`, after any shown there already. */
export function registerSlot<K extends SlotName>(name: K, component: ComponentType<SlotProps[K]>): void {
  slots.set(name, [...(slots.get(name) ?? []), component as ComponentType<never>]);
}

/** The components shown in `name`, in the order they were added. */
export const slotted = <K extends SlotName>(name: K): readonly ComponentType<SlotProps[K]>[] => (slots.get(name) ?? []) as ComponentType<SlotProps[K]>[];

/** Every component shown in `name`, each given `props`; nothing when no plug-in fills it. A plug-in's component may be lazy: it shows once loaded. */
export function Slot<K extends SlotName>({ name, props }: { name: K; props: SlotProps[K] }): ReactNode {
  const list = slotted(name);
  if (!list.length) return null;
  return createElement(Suspense, { fallback: null }, ...list.map((component, i) => createElement(component as ComponentType<SlotProps[K]>, { key: i, ...props })));
}

/** A tab a plug-in adds to a project's page, after the built-in ones (`?tab=<id>`). */
export interface ProjectTabDef {
  id: string;
  label: string;
  /** Whether the tab shows for a project made with these producers (it always shows while open). */
  shown: (producers: readonly ProducerSummary[]) => boolean;
  /** The tab's body: the producers the project is made with, and whether the projects are still being read. */
  View: ComponentType<{ producers: ProducerSummary[]; loading: boolean }>;
}

const tabs: ProjectTabDef[] = [];
export const registerProjectTab = (def: ProjectTabDef): void => void tabs.push(def);
export const projectTabs = (): readonly ProjectTabDef[] => tabs;

/** What a project holds that its kind's next step reads (the project page works it out). */
export type ProjectState = {
  recordings: number;
  /** Everything it holds to edit, a producer's shots too (unsaid: its recordings). */
  footage?: number;
  preparing: number;
  unprepared: number;
  proposed: number;
  approved: number;
  /** Kept clips whose export comes by itself: their run, or a render under way, makes it. */
  exporting?: number;
  exports: number;
  runId?: string | null;
  /** Shots filmed by the project's producers (read only for a kind that `readsShots`), and how many of them have no clip; null while unknown. */
  shots?: number | null;
  unfilmed?: number;
  /** The producer the project is made with. */
  producer?: string | null;
  compositions?: number;
  /** The edit Start editing goes on with, once there is one. */
  edit?: string | null;
  /** How many of its compositions the studio has posted itself; null while unknown. */
  posted?: number | null;
  /** The newest export of each clip that can be uploaded (unsaid: every export counts as one). */
  uploads?: readonly string[];
};

export type ProjectNext = { key: string; word: string; href: string };

/** What a kind's header actions are given, in place of the project's Run button. */
export interface ProjectActionsProps {
  project: string;
  /** The producer the project is made with, when there is one. */
  producer: ProducerSummary | null;
  next: ProjectNext;
  /** The project's compositions' names. */
  compositions: readonly string[];
}

/** A project kind a plug-in brings (607): its words, the layout its compositions open on, its next step and its actions. */
export interface ProjectKindDef {
  id: ProjectKind;
  label: string;
  blurb: string;
  /** The studio layout its compositions open on (layouts.ts); the full timeline when unsaid. */
  layout?: string;
  /** The project page reads its producers' shots for `next`. */
  readsShots?: boolean;
  /** Its next step; `review` is the shared end (review, export, post), null before there is any. */
  next?: (s: ProjectState, project: string, review: () => ProjectNext | null) => ProjectNext;
  /** Shown in place of the Run button; Run moves into the workflow menu. */
  Actions?: ComponentType<ProjectActionsProps>;
}

const kinds = new Map<string, ProjectKindDef>();

/** Adds a kind: New project and the project page offer it, and Full offers it too. */
export function registerProjectKind(def: ProjectKindDef): void {
  kinds.set(def.id, def);
  if (!KINDS.some((k) => k.id === def.id)) KINDS.push({ id: def.id, label: def.label, blurb: def.blurb });
  offerInFull(def.id);
}
export const projectKindOf = (kind: ProjectKind | null | undefined): ProjectKindDef | undefined => (kind ? kinds.get(kind) : undefined);

/** Adds a configuration the engine may name (752): its words for the app. */
export function registerConfiguration(c: Configuration): void {
  CONFIGURATIONS[c.id] = c;
}

/** Adds a destination row to Settings → Accounts and the Post sheet, after the built-in ones. */
export function registerDestination(d: Destination): void {
  if (!DESTINATIONS.some((x) => x.id === d.id)) DESTINATIONS.push(d);
}
