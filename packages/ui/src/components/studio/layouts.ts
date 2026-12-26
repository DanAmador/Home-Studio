import type { ProjectKind } from "@homestudio/contract/api";
import { projectKindOf } from "@/lib/extensions";

/** The studio's opening layouts (610): a named choice of side panel and timeline lanes. Nothing is removed from the app; Full shows every lane. */
export type LayoutId = "words" | "steps" | "full";

export interface LayoutDef {
  id: LayoutId;
  label: string;
  hint: string;
  /** The side panel the studio opens on. */
  tab: string | null;
  /** The lanes drawn, by id; null is all of them. Every layout has `scenes`, the row of video clips (854), the rows above it, and the text over them. Inside a scene every lane shows, and Comment mode's lane and the picked scene's stay. */
  lanes: readonly string[] | null;
}

const ALWAYS = ["above", "comments", "pickedScene", "text", "camera"];

export const LAYOUTS: readonly LayoutDef[] = [
  { id: "words", label: "Words first", hint: "The words, the player and the video's ends: Video, Voice, Captions and Clips", tab: "script", lanes: ["scenes", "tracks", "audio", "captions", "cuts", ...ALWAYS] },
  { id: "steps", label: "Steps first", hint: "The steps and the footage list", tab: "media", lanes: ["scenes", "tracks", "audio", "captions", "blocks", "lines-step", "lines-action", "lines-sound", ...ALWAYS] },
  { id: "full", label: "Full timeline", hint: "Every lane", tab: null, lanes: null },
];

/** A show with the owner's parts hidden has the one layout, whatever was chosen before: Words first, without the prep's Tracks lane. */
export const SHOW_LAYOUT: LayoutDef = { ...LAYOUTS[0]!, lanes: LAYOUTS[0]!.lanes!.filter((l) => l !== "tracks") };

export const layoutById = (id: string | null | undefined): LayoutDef | undefined => LAYOUTS.find((l) => l.id === id);

/** What a kind opens on, by 607: a Show its words, a plug-in's kind the layout it names, a Trailer and a Blank project everything. */
export function layoutForKind(kind: ProjectKind | undefined): LayoutId {
  return kind === "show" ? "words" : (layoutById(projectKindOf(kind)?.layout)?.id ?? "full");
}

/** The owner's own choice for the composition wins, then the last one made in its project, then the kind's. */
export function pickLayout(own: string | null, ofProject: string | null, kind: ProjectKind | undefined): LayoutId {
  return layoutById(own)?.id ?? layoutById(ofProject)?.id ?? layoutForKind(kind);
}

/** The lanes a layout draws; every one inside a scene. */
export function lanesFor<T extends { id: string }>(lanes: readonly T[], layout: LayoutDef, inside: boolean): readonly T[] {
  const keep = layout.lanes;
  return !keep || inside ? lanes : lanes.filter((l) => keep.includes(l.id));
}

const ownKey = (composition: string) => `homestudio.studio.layout:${composition}`;
const projectKey = (project: string) => `homestudio.studio.layout-project:${project}`;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export const storedLayout = (composition: string, project: string | null | undefined) => ({ own: read(ownKey(composition)), ofProject: project ? read(projectKey(project)) : null });

/** Remembers a switch for the composition and as its project's last choice; a browser that won't store it just forgets. */
export function rememberLayout(composition: string, project: string | null | undefined, id: LayoutId): void {
  try {
    localStorage.setItem(ownKey(composition), id);
    if (project) localStorage.setItem(projectKey(project), id);
  } catch {
    // Not remembered.
  }
}
