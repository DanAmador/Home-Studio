import { createElement, lazy, useEffect, useState, type ComponentType, type LazyExoticComponent } from "react";
import type { ProducerSummary, ProjectSummary } from "@homestudio/contract/api";
import { DEVLOGS } from "@/lib/library";
import { projectTabs } from "@/lib/extensions";

/**
 * `#/` is Projects, the home (gig-stress-test 351), `#/:library` the Library, and `#/:producers`, the old Producers page, reads as the Library.
 * `#/:compositions` is every composition (`?source=<producer>` or `recordings` filters it) and `#/<producer>/:compositions` the same list
 * filtered to that producer (`#/<producer>`, `#/<producer>/:recipes` and any address under it no page takes show it too).
 * A plug-in's pages (`registerPage`) are tried after the built-in addresses, before the last, which takes any address.
 * The filters live in the hash's query string, so a view can be shared and the back button works.
 */
export type Route = { producer: string | null; params: URLSearchParams } & (
  /** `#/` and `#/:library`: the recordings, the producers' shots and the brand kits, each with its prep and where it is used; the source, kind and pick ride in the query. It belongs to no producer. */
  | { page: "library" }
  | { page: "shots" | "recipes" }
  /** `#/:compositions`: every composition, newest first; `?source=<producer>` or `?source=recordings` filters it. `#/<producer>/:compositions` is the same list filtered to that producer. */
  | { page: "compositions" }
  /** `#/:compositions/<source>/cuts`: the Cuts board of a source, a composition or a recording's `<folder>/<file>` (its slash sent as %2F); it belongs to no producer. */
  | { page: "cuts"; source: string }
  /** `#/:compositions/cuts?run=<run>`: the Cuts board of one run, every source it cut on its own timeline (gig-stress-test 340). */
  | { page: "run-cuts"; run: string }
  /** A composition, in the store; the producer is the page's context. */
  | { page: "composition"; composition: string }
  /** `#/:exports`: every render of every composition, and (`#/:exports/<id>`) one of them; it belongs to no producer. */
  | { page: "exports"; exportId: string | null }
  /** `#/:workflows`: the workflows, and (`#/:workflows/<id>`) one as a graph; a run being watched rides in `?run=`. It belongs to no producer. */
  | { page: "workflows"; workflowId: string | null }
  /** `#/:runs`: every workflow run, queued, running and finished, and where a person starts one, on the one Workflows page (499). It belongs to no producer. */
  | { page: "runs" }
  /** `#/:runs/<run>`: one run, its steps lit by state and each step's items with what went in and came out (inspects-runs 449). */
  | { page: "run"; run: string }
  /** `#/:claude`: what an assistant can do here and how to ask it (861); `?edit=<composition>` is the edit it was opened from. `#/:connect` is the same page with the set-up of an assistant outside open (`setup`). It belongs to no producer. */
  | { page: "claude"; setup: boolean }
  /** `#/:parts`: the ten shared parts, live (786). It belongs to no producer. */
  | { page: "parts" }
  /** `#/:projects`: every project, one card each (gig-stress-test 347). It belongs to no producer. */
  | { page: "projects" }
  /** A page a plug-in brings: it names itself in `plugin` (its entry's `plugin`), and `path` is what its address holds after the first segment. */
  | { page: "plugin"; plugin: string; path: string[] }
);

const RECIPES = ":recipes";
const COMPOSITIONS = ":compositions";
const EXPORTS = ":exports";
const WORKFLOWS = ":workflows";
const LIBRARY = ":library";
const PRODUCERS = ":producers";
const PROJECTS = ":projects";
const RUNS = ":runs";
const CLAUDE = ":claude";
const CONNECT = ":connect";
const PARTS = ":parts";
const CUTS = "cuts";

/** A hand-typed `%` that isn't an escape makes decodeURIComponent throw; the segment is then read as typed. */
function unescapeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseHash(hash: string, pages: readonly PageDef[] = PAGES): Route {
  const [path = "", query = ""] = hash.replace(/^#\/?/, "").split("?");
  const [producer = null, ...rest] = path.split("/").filter(Boolean).map(unescapeSegment);
  const params = new URLSearchParams(query);
  for (const def of pages) {
    const route = def.match(producer, rest, params);
    if (route) return route;
  }
  // The last entry of PAGES takes every address; a list without one reads the Library.
  return { producer: null, params, page: "library" };
}

/** The home: Projects (gig-stress-test 351). */
export const homeHref = "#/";

/** `#/:library`, its source, kind and pick in the query. */
export function libraryHref(params?: URLSearchParams | Record<string, string>): string {
  const q = new URLSearchParams(params).toString();
  return `#/${LIBRARY}${q ? `?${q}` : ""}`;
}

export function hrefTo(producer: string, shot?: string | null, params?: URLSearchParams | Record<string, string>): string {
  const id = shot ? "/" + shot.split("/").map(encodeURIComponent).join("/") : "";
  const q = new URLSearchParams(params).toString();
  return `#/${encodeURIComponent(producer)}${id}${q ? `?${q}` : ""}`;
}

/** `#/<producer>/:recipes`, or one recipe's page. */
export function recipesHref(producer: string, recipe?: string | null): string {
  return `#/${encodeURIComponent(producer)}/${RECIPES}${recipe ? `/${encodeURIComponent(recipe)}` : ""}`;
}

/** `#/:compositions`, filtered to a producer's compositions or (`recordings`) to those of the owner's recordings alone. */
export function compositionsListHref(source?: string | null): string {
  return `#/${COMPOSITIONS}${source ? `?source=${encodeURIComponent(source)}` : ""}`;
}

/** `#/:projects`: every project. */
export const projectsHref = `#/${PROJECTS}`;

/** `#/:projects?new=1`: every project, with New project open. */
export const newProjectHref = `${projectsHref}?new=1`;

/** What `?project=` says for Loose, the compositions no project holds. */
export const LOOSE = ":loose";

/** A project's page's own tabs, Compositions first (projects-hold-the-work 483); a plug-in's tabs follow them (lib/extensions.ts). */
export const PROJECT_TABS = ["compositions", "footage", "runs", "exports", "cuts"] as const;
export type BuiltInProjectTab = (typeof PROJECT_TABS)[number];
/** A built-in tab, or the id of a plug-in's. */
export type ProjectTab = BuiltInProjectTab | (string & {});

/** The tab `?tab=` opens; Compositions when unsaid or unknown. */
export const projectTabOf = (params: URLSearchParams): ProjectTab => {
  const tab = params.get("tab");
  return PROJECT_TABS.find((t) => t === tab) ?? projectTabs().find((t) => t.id === tab)?.id ?? "compositions";
};

/** `#/:compositions?project=<name>`: a project's page (the Compositions page held to it), `&tab=` the tab open; null is Loose. */
export function projectHref(project: string | null, tab?: ProjectTab | null): string {
  return `#/${COMPOSITIONS}?${new URLSearchParams({ project: project ?? LOOSE, ...(tab && tab !== "compositions" ? { tab } : {}) })}`;
}

/** A project's Clips tab (760): `cut` the clip picked on it, `run` a run whose sources it lists too, though a newer one was started since. */
export function projectClipsHref(project: string, { cut, run }: { cut?: string | null; run?: string | null } = {}): string {
  return `${projectHref(project, "cuts")}${cut ? `&cut=${encodeURIComponent(cut)}` : ""}${run ? `&run=${encodeURIComponent(run)}` : ""}`;
}

/** A project's Exports tab (756): `of` the export whose row it opens on. */
export function projectExportsHref(project: string, of?: string | null): string {
  return `${projectHref(project, "exports")}${of ? `&export=${encodeURIComponent(of)}` : ""}`;
}

/** The project name a producer opens as: its project from the projects listing when present, else its name (or id). */
export function producerProjectName(
  producer: Pick<ProducerSummary, "id" | "name">,
  projects?: readonly Pick<ProjectSummary, "name" | "producers">[],
): string {
  if (projects) {
    const match =
      projects.find((p) => p.name !== null && p.producers.includes(producer.id)) ??
      projects.find((p) => p.name === producer.name) ??
      projects.find((p) => p.name === producer.id) ??
      projects.find((p) => p.name !== null && p.name.toLowerCase() === producer.id.toLowerCase());
    if (match?.name) return match.name;
  }
  return producer.name || producer.id;
}

/** `#/:workflows?project=<name>`: the graph with the project's footage first; Run there makes the run the project's. */
export const projectWorkflowsHref = (project: string): string => `#/${WORKFLOWS}?${new URLSearchParams({ project })}`;

/** `#/:compositions/<source>/cuts`: the Cuts board of a source (a composition's name, or a recording's `<folder>/<file>`). */
export function cutsHref(source: string): string {
  return `#/${COMPOSITIONS}/${encodeURIComponent(source)}/${CUTS}`;
}

/** `#/:compositions/cuts?run=<run>`: the Cuts board of a run, all the sources it cut; `cut` the cut picked on it. */
export function runCutsHref(run: string, cut?: string | null): string {
  return `#/${COMPOSITIONS}/${CUTS}?${new URLSearchParams({ run, ...(cut ? { cut } : {}) })}`;
}

/**
 * A composition's own address, named by its project and its name: `#/:projects/<project>/<name>`, or `#/:compositions/<name>` when
 * no project holds it. It names no producer; a composition whose studio needs one (to film) opens at `#/<producer>/:compositions/<name>`.
 */
export function compositionHref(name: string, project?: string | null): string {
  return project ? `#/${PROJECTS}/${encodeURIComponent(project)}/${encodeURIComponent(name)}` : `#/${COMPOSITIONS}/${encodeURIComponent(name)}`;
}

/**
 * A show with one of its cuts: `?cut=<id>` picks it on the show's timeline; `only` holds the studio to the cut's stretch, as if it were its own
 * small composition (a cut's Open). `producer` is the page's context when the studio was opened under one.
 */
export function showCutHref(show: string, cut: string, opts: { project?: string | null; producer?: string | null; only?: boolean } = {}): string {
  const base = opts.producer ? compositionsHref(opts.producer, show) : compositionHref(show, opts.project);
  return `${base}?${new URLSearchParams({ cut, ...(opts.only ? { only: "1" } : {}) })}`;
}

/** `#/<producer>/:compositions`, or one composition's page. Compositions sit in the store, not a producer; the producer is the page's context. */
export function compositionsHref(producer: string, name?: string | null): string {
  return `#/${encodeURIComponent(producer)}/${COMPOSITIONS}${name ? `/${encodeURIComponent(name)}` : ""}`;
}

/** `#/:exports`, or one export (its id as the exports API names it); the filters ride in the query. */
export function exportsHref(id?: string | null, params?: URLSearchParams | Record<string, string>): string {
  const path = id ? "/" + id.split("/").map(encodeURIComponent).join("/") : "";
  const q = new URLSearchParams(params).toString();
  return `#/${EXPORTS}${path}${q ? `?${q}` : ""}`;
}

/** `#/:exports?run=<run>`: the renders one workflow run made. */
export const runExportsHref = (run: string): string => exportsHref(null, { run });

/** `#/:workflows`, or one workflow (its id as the workflows API names it); `run` is the run on show. */
export function workflowsHref(id?: string | null, run?: string | null): string {
  return `#/${WORKFLOWS}${id ? `/${encodeURIComponent(id)}` : ""}${id && run ? `?run=${encodeURIComponent(run)}` : ""}`;
}

/** `#/:claude`: the Work with Claude page; `edit` is the edit it is opened from, which its examples can be sent to. */
export const claudeHref = (edit?: string | null): string => `#/${CLAUDE}${edit ? `?edit=${encodeURIComponent(edit)}` : ""}`;

/** `#/:connect`: the same page, with the set-up of an assistant outside HomeStudio open. */
export const connectHref = `#/${CONNECT}`;
/** The shared parts, live. */
export const partsHref = `#/${PARTS}`;

/** `#/:runs`: every workflow run. */
export const runsHref = (): string => `#/${RUNS}`;

/** `#/:runs/<run>`: one run. */
export const runHref = (run: string): string => `#/${RUNS}/${encodeURIComponent(run)}`;

export function useRoute(): Route {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return parseHash(hash);
}

/** What a page's view is given: the route, every producer, and the open one (null for a page that belongs to none). */
export type PageProps = { route: Route; producers: ProducerSummary[]; producer: ProducerSummary | null };

/**
 * One page: how its address reads, the view it opens, the tab it lights and whether it shows in the top bar.
 * A page is added by adding one entry to PAGES; route.ts, App.tsx and Header.tsx read nothing else.
 */
export type PageDef = {
  /** The route's `page` this entry reads; one name may have several entries (several address shapes). */
  page: Route["page"];
  /** A plug-in's page (`page: "plugin"`): the name its routes carry in `plugin`. */
  plugin?: string;
  /** The route this address means, or null when it is not this page's. Entries are tried in order. */
  match: (producer: string | null, rest: string[], params: URLSearchParams) => Route | null;
  /** The view that opens, loaded on demand. */
  view: LazyExoticComponent<ComponentType<PageProps>>;
  /** The tab it lights (the `tab` of a `nav` entry), or null for none. */
  tab: string | null;
  /** Set where the page has its own tab in the top bar. */
  nav?: { label: string; href: string };
  /** The page belongs to a producer: it opens under the one the address names, and an unknown one shows the producers instead. */
  producer?: true;
  /** The page has a top bar of its own (the studio's): no header, its shell fills the page. */
  bare?: true;
  /** What resets the page's error boundary and loading state; the page name when absent. */
  key?: (route: Route) => string;
};

type On<P extends Route["page"]> = Extract<Route, { page: P }>;
const view = (load: () => Promise<ComponentType<PageProps>>) => lazy(() => load().then((component) => ({ default: component })));
const none = (params: URLSearchParams, route: { page: Route["page"] } & Record<string, unknown>) => ({ producer: null, params, ...route }) as Route;
const studioView = view(() => import("@/components/studio/composition-studio").then((m) => ({ route, producer }: PageProps) => createElement(m.CompositionStudio, { key: (route as On<"composition">).composition, producer: producer!, name: (route as On<"composition">).composition })));
/** A composition opened by its own address names no producer; inside, the route still carries the one the studio is given for none (the engine's), and the old `#/devlogs/:compositions/<name>` reads the same. */
const ownComposition = (composition: string, params: URLSearchParams): Route => ({ producer: DEVLOGS, params, page: "composition", composition });

/**
 * Every page, in the order its address is tried: the pages that belong to no producer first, then a producer's, then a
 * plug-in's (`registerPage`). The last takes any address.
 */
export const PAGES: PageDef[] = [
  {
    page: "runs",
    match: (producer, rest, params) => (producer === RUNS && !rest[0] ? none(params, { page: "runs" }) : null),
    view: view(() => import("@/views/RunsView").then((m) => () => createElement(m.RunsView))),
    // All runs and a run's page sit on the one Workflows page (499): the top bar lights Workflows.
    tab: "workflows",
  },
  {
    page: "run",
    match: (producer, rest, params) => (producer === RUNS && rest[0] ? none(params, { page: "run", run: rest[0] }) : null),
    view: view(() => import("@/views/RunView").then((m) => ({ route }: PageProps) => createElement(m.RunView, { id: (route as On<"run">).run }))),
    tab: "workflows",
    key: (route) => `run:${(route as On<"run">).run}`,
  },
  {
    page: "parts",
    match: (producer, _rest, params) => (producer === PARTS ? none(params, { page: "parts" }) : null),
    view: view(() => import("@/views/PartsView").then((m) => () => createElement(m.PartsView))),
    tab: null,
  },
  {
    // `#/:projects/<project>/<name>`: a composition by its project and its name.
    page: "composition",
    match: (producer, rest, params) => (producer === PROJECTS && rest.length === 2 ? ownComposition(rest[1]!, params) : null),
    view: studioView,
    tab: null,
    producer: true,
    bare: true,
  },
  {
    page: "projects",
    match: (producer, _rest, params) => (producer === null || producer === PROJECTS ? none(params, { page: "projects" }) : null),
    view: view(() => import("@/views/ProjectsView").then((m) => ({ producers }: PageProps) => createElement(m.ProjectsView, { producers }))),
    tab: "projects",
    nav: { label: "Projects", href: projectsHref },
  },
  {
    page: "library",
    match: (producer, _rest, params) => (producer === LIBRARY || producer === PRODUCERS ? none(params, { page: "library" }) : null),
    view: view(() => import("@/views/LibraryView").then((m) => ({ producers }: PageProps) => createElement(m.LibraryView, { producers }))),
    tab: "library",
    nav: { label: "Library", href: libraryHref() },
  },
  {
    page: "run-cuts",
    match: (producer, rest, params) => (producer === COMPOSITIONS && rest[0] === CUTS && rest.length === 1 && params.get("run") ? none(params, { page: "run-cuts", run: params.get("run")! }) : null),
    view: view(() => import("@/views/CutsView").then((m) => ({ route }: PageProps) => createElement(m.RunCutsView, { run: (route as On<"run-cuts">).run }))),
    tab: "projects",
    key: (route) => `run-cuts:${(route as On<"run-cuts">).run}`,
  },
  {
    page: "cuts",
    match: (producer, rest, params) => (producer === COMPOSITIONS && rest[0] && rest[1] === CUTS ? none(params, { page: "cuts", source: rest[0] }) : null),
    view: view(() => import("@/views/CutsView").then((m) => ({ route }: PageProps) => createElement(m.CutsView, { source: (route as On<"cuts">).source }))),
    tab: "projects",
    key: (route) => `cuts:${(route as On<"cuts">).source}`,
  },
  {
    // `#/:compositions/<name>`: a composition no project holds, by its name.
    page: "composition",
    match: (producer, rest, params) => (producer === COMPOSITIONS && rest.length === 1 && rest[0] !== CUTS ? ownComposition(rest[0]!, params) : null),
    view: studioView,
    tab: null,
    producer: true,
    bare: true,
  },
  {
    page: "compositions",
    match: (producer, _rest, params) => (producer === COMPOSITIONS ? none(params, { page: "compositions" }) : null),
    view: view(() => import("@/views/CompositionsView").then((m) => ({ route, producers }: PageProps) => createElement(m.CompositionsView, { producers, source: route.producer === DEVLOGS ? "recordings" : route.params.get("source") }))),
    tab: "projects",
  },
  {
    page: "workflows",
    match: (producer, rest, params) => (producer === WORKFLOWS ? none(params, { page: "workflows", workflowId: rest[0] ?? null }) : null),
    view: view(() => import("@/views/WorkflowsView").then((m) => () => createElement(m.WorkflowsView))),
    tab: "workflows",
    nav: { label: "Workflows", href: workflowsHref() },
  },
  {
    // An export's id holds `/`s (`<composition>/<format>/<render>`), like a shot's.
    page: "exports",
    match: (producer, rest, params) => (producer === EXPORTS ? none(params, { page: "exports", exportId: rest.join("/") || null }) : null),
    view: view(() => import("@/views/ExportsView").then((m) => () => createElement(m.ExportsView))),
    tab: "exports",
    nav: { label: "Exports", href: exportsHref() },
  },
  {
    page: "claude",
    match: (producer, _rest, params) => (producer === CLAUDE || producer === CONNECT ? none(params, { page: "claude", setup: producer === CONNECT }) : null),
    view: view(() => import("@/views/ClaudeView").then((m) => ({ route }: PageProps) => createElement(m.ClaudeView, { edit: route.params.get("edit"), setup: (route as On<"claude">).setup }))),
    tab: "claude",
    nav: { label: "Work with Claude", href: claudeHref() },
  },
  {
    // A composition, in the store; the producer is the page's context. The studio has a top bar of its own.
    page: "composition",
    match: (producer, rest, params) => (producer && rest[0] === COMPOSITIONS && rest[1] ? { producer, params, page: "composition", composition: rest[1] } : null),
    view: studioView,
    tab: null,
    producer: true,
    bare: true,
  },
  {
    // The old producer list is the one list filtered to that producer.
    page: "compositions",
    match: (producer, rest, params) => {
      if (!producer || rest[0] !== COMPOSITIONS) return null;
      if (producer !== DEVLOGS) return none(new URLSearchParams({ ...Object.fromEntries(params), source: producer }), { page: "compositions" });
      return { producer, params, page: "compositions" };
    },
    view: view(() => import("@/views/CompositionsView").then((m) => ({ route, producers }: PageProps) => createElement(m.CompositionsView, { producers, source: route.producer === DEVLOGS ? "recordings" : route.params.get("source") }))),
    tab: "projects",
  },
  {
    page: "recipes",
    match: (producer, rest, params) => (producer && rest[0] === RECIPES && rest.length === 1 ? { producer, params, page: "recipes" } : null),
    view: view(() => import("@/views/CompositionsView").then((m) => ({ producers, producer }: PageProps) => createElement(m.CompositionsView, { producers, source: producer!.id }))),
    tab: "projects",
    producer: true,
  },
  {
    page: "shots",
    match: (producer, _rest, params) => (producer ? { producer, params, page: "shots" } : null),
    view: view(() => import("@/views/CompositionsView").then((m) => ({ producers, producer }: PageProps) => createElement(m.CompositionsView, { producers, source: producer!.id }))),
    tab: "projects",
    producer: true,
  },
];

/**
 * Adds a plug-in's page: its view opens on a route `{ page: "plugin", plugin: def.plugin, path }`, and its `nav` puts it
 * in the top bar. Its address is tried after every built-in one but the last (a producer's shots, which takes any
 * address), so it never takes a built-in page's: an address of its own is `#/:<word>` or one under a producer.
 */
export function registerPage(def: Omit<PageDef, "page" | "plugin"> & { plugin: string }, pages: PageDef[] = PAGES): void {
  if (pages.some((d) => d.page === "plugin" && d.plugin === def.plugin)) return;
  pages.splice(Math.max(0, pages.length - 1), 0, { key: () => `plugin:${def.plugin}`, ...def, page: "plugin" });
}

/** A plug-in page's route: what its `match` returns for the address `path` under `producer` (null for one that belongs to none). */
export const pluginRoute = (plugin: string, producer: string | null, path: string[], params: URLSearchParams): Route => ({ producer, params, page: "plugin", plugin, path });

/** The entry that opens a route's page (the first of that name; an address shape's own entry shares its view and tab). */
export const pageOf = (route: Route, pages: readonly PageDef[] = PAGES): PageDef | undefined =>
  pages.find((d) => d.page === route.page && (route.page !== "plugin" || d.plugin === route.plugin));

/** The tab a route lights in the top bar, or null. */
export const tabOf = (route: Route, pages: readonly PageDef[] = PAGES): string | null => pageOf(route, pages)?.tab ?? null;

/** The top bar's tabs, in the list's order: each entry that says `nav`. */
export const navTabs = (pages: readonly PageDef[] = PAGES): { tab: string; label: string; href: string }[] =>
  pages.flatMap((d) => (d.nav && d.tab ? [{ tab: d.tab, ...d.nav }] : []));
