import type { BuiltInProjectTab } from "./route";
import type { CompositionSummary, ProjectKind, ProjectPick, ProjectSummary } from "@homestudio/contract/api";

/** Projects on the page (gig-stress-test 347): the compositions grouped by the project the engine says each is in. */

/** The kinds a project can be (607), with what each is for, as New project and the project page word them; a plug-in's kind joins them (lib/extensions.ts). */
export const KINDS: { id: ProjectKind; label: string; blurb: string }[] = [
  { id: "show", label: "Show", blurb: "A recording in, clips out." },
  { id: "trailer", label: "Trailer", blurb: "Shots and a full timeline." },
  { id: "blank", label: "Blank", blurb: "Nothing set; everything shows." },
];

/** The kinds a project's picker offers under a configuration (752): those it offers, and the one the project already is. */
export function kindsOffered(offered: readonly ProjectKind[], current?: ProjectKind | null): readonly (typeof KINDS)[number][] {
  return KINDS.filter((k) => offered.includes(k.id) || k.id === current);
}

/** What Loose is called: the compositions no project holds. */
export const LOOSE_NAME = "Loose";

/** The compositions by project, the project with the newest change first, Loose last; each group newest first. */
export function byProject<C extends Pick<CompositionSummary, "project" | "updatedAt">>(list: readonly C[]): { project: string | null; list: C[] }[] {
  const groups = new Map<string | null, C[]>();
  for (const c of [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) groups.set(c.project, [...(groups.get(c.project) ?? []), c]);
  return [...groups].map(([project, list]) => ({ project, list })).sort((a, b) => (a.project === null ? 1 : b.project === null ? -1 : 0));
}

/** Every project's name the compositions name, A to Z: what Move to project offers. */
export function projectNames(list: readonly Pick<CompositionSummary, "project">[], more: readonly (string | null)[] = []): string[] {
  return [...new Set([...list.map((c) => c.project), ...more].filter((p): p is string => !!p))].sort((a, b) => a.localeCompare(b));
}

/** What put a composition in its project, in a few words. */
export function fromWords(c: Pick<CompositionSummary, "projectFrom">): string {
  return c.projectFrom === "meta" ? "moved here" : c.projectFrom === "folder" ? "by its footage’s folder" : c.projectFrom === "producer" ? "by its producer" : "in no project";
}

/** A project card's lines: `18 compositions · 16 cuts`, and its footage, `folder mic-2026-10-30 · 8 files`, or its producers. */
export function projectLines(p: ProjectSummary, producerName: (id: string) => string = (id) => id, simple = false): { counts: string; footage: string } {
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const counts = [
    n(p.compositions.length, simple ? "show" : "composition", simple ? "shows" : "compositions"),
    ...(p.cuts > 0 ? [n(p.cuts, simple ? "clip" : "cut", simple ? "clips" : "cuts")] : []),
  ].join(" · ");
  const footage = [
    ...p.folders.map((f) => `folder ${f.name} · ${n(f.recordings, "file", "files")}`),
    ...(simple ? [] : p.producers.map((id) => `producer ${producerName(id)}`)),
  ];
  return { counts, footage: footage.join(" · ") || (simple ? "no videos yet" : p.name === null ? "no folder, no producer" : "no footage of its own") };
}

/** The projects that picked a recording: not its folder's own (the folder list says that one). Loose is no project. */
export function projectsOfRecording(projects: readonly ProjectSummary[], path: string): string[] {
  const folder = path.split("/")[0];
  return projects.filter((p) => p.name !== null && !p.folders.some((f) => f.name === folder) && p.picks.some((k) => k.kind === "recording" && k.recording === path)).map((p) => p.name!);
}

/** The projects that picked a producer's shot. */
export const projectsOfShot = (projects: readonly ProjectSummary[], producer: string, shot: string): string[] =>
  projects.filter((p) => p.name !== null && p.picks.some((k) => k.kind === "shot" && k.producer === producer && k.shot === shot)).map((p) => p.name!);

/** A library folder's project when it is not simply its own name. */
export const folderProjectName = (folder: { name: string; project?: string | null }): string | null => (folder.project && folder.project !== folder.name ? folder.project : null);

/** A readable project title from a folder path or folder name (`panel-2025-11-15` -> `Panel 2025-11-15`, `open_mic_monday` -> `Open mic monday`). */
export function readableFolderTitle(path: string): string {
  const base = path.trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  if (!base) return "";
  return base
    .replace(/(\d{4})-(\d{2})-(\d{2})/g, "$1\0$2\0$3")
    .replace(/[-_]+/g, " ")
    .replace(/\0/g, "-")
    .trim()
    .replace(/^[a-z]/, (c) => c.toUpperCase());
}

/** What a card puts in a project: a recording by its path, a shot by producer and id; a brand kit nothing. */
export function pickOf(asset: { kind: string; recording?: { path: string }; shot?: { producer: string; id: string } }): ProjectPick | null {
  return asset.kind === "recording" && asset.recording ? { kind: "recording", recording: asset.recording.path } : asset.kind === "shot" && asset.shot ? { kind: "shot", producer: asset.shot.producer, shot: asset.shot.id } : null;
}

/** What an empty project tab says to do next. */
export function emptyLine(tab: BuiltInProjectTab, name: string, simple = false): string {
  switch (tab) {
    case "footage":
      return simple ? "No videos yet: Add videos puts recordings in this project." : "No footage yet: Add from Library puts recordings in this project.";
    case "runs":
      return simple ? `Nothing has run yet: Find clips at the top of ${name} starts it.` : `No runs yet: Find clips at the top of ${name} starts one.`;
    case "exports":
      return simple ? "No exports yet: approve clips, then Export." : "No exports yet: approve cuts on a run's board, then Export.";
    case "cuts":
      return simple ? "No clips yet: Find clips at the top makes them." : "No cuts yet: Find clips at the top makes them.";
    case "compositions":
      return simple ? "No shows yet." : "No compositions yet: New composition above makes one.";
  }
}
