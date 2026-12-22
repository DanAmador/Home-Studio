import { createElement, lazy, type ComponentType } from "react";
import type { ProducerSummary } from "@homestudio/contract/api";
import { registerDestination, registerProjectKind, registerProjectTab, registerSlot, type ProjectNext, type ProjectState } from "@/lib/extensions";
import { pluginRoute, projectHref, recipesHref, registerPage, type PageProps } from "@/lib/route";
import { HaltBanner } from "./components/Workers";
import { FILMS, PLUGIN } from "./names";

/**
 * The producer tools: what a producer that films takes from recipes brings to the app. The public build has none of it;
 * this folder (plugins/producer-tools, 757) brings it back when it is there as the app is built.
 *
 * - Pages: one shot (`#/<producer>/<shot id>`), one recipe (`#/<producer>/:recipes/<recipe>`), and Films & takes (`#/:films`).
 * - Places: the halt banner under the top bar, the films and workers in Settings → Engine, Record beside New composition,
 *   a project's filmed shots under its Footage, and a Films & takes link on Exports.
 * - A project's Recipes tab, the Tutorial kind (New tutorial, Film a recipe), and HubSpot in Accounts.
 */

/** A view loaded on demand, from one export of a module. */
const load = <P,>(importer: () => Promise<ComponentType<P>>) => lazy(() => importer().then((component) => ({ default: component })));

const RECIPES = ":recipes";

// ---- pages ----------------------------------------------------------------------------------------------------------

registerPage({
  plugin: `${PLUGIN}/films`,
  match: (producer, rest, params) => (producer === FILMS ? pluginRoute(`${PLUGIN}/films`, null, rest, params) : null),
  view: load(() => import("./views/FilmsPage").then((m) => m.FilmsPage as ComponentType<PageProps>)),
  tab: "exports",
});

registerPage({
  plugin: `${PLUGIN}/recipe`,
  match: (producer, rest, params) => (producer && rest[0] === RECIPES && rest.length > 1 ? pluginRoute(`${PLUGIN}/recipe`, producer, rest.slice(1), params) : null),
  view: load(() => import("./components/studio/routes").then((m) => ({ route, producer }: PageProps) => createElement(m.TemplateRoute, { producer: producer!, name: route.page === "plugin" ? route.path.join("/") : "" }))),
  tab: null,
  producer: true,
  key: (route) => `recipe:${route.page === "plugin" ? route.path.join("/") : ""}`,
});

// A shot id may hold a `/` but never starts with a `:`, so it never takes a page's word.
registerPage({
  plugin: `${PLUGIN}/shot`,
  match: (producer, rest, params) => (producer && rest.length && !rest[0]!.startsWith(":") ? pluginRoute(`${PLUGIN}/shot`, producer, rest, params) : null),
  view: load(() => import("./components/studio/routes").then((m) => ({ route, producer }: PageProps) => createElement(m.TakeRoute, { producer: producer!, id: route.page === "plugin" ? route.path.join("/") : "" }))),
  tab: null,
  producer: true,
  key: (route) => `shot:${route.page === "plugin" ? route.path.join("/") : ""}`,
});

// ---- places ---------------------------------------------------------------------------------------------------------

registerSlot("header.below", HaltBanner);
registerSlot("settings.engine", load<{ producers: ProducerSummary[] }>(() => import("./views/EngineWorkers").then((m) => m.EngineWorkers)));
registerSlot("project.compositions", load<{ producer: ProducerSummary }>(() => import("./views/RecordActions").then((m) => m.RecordActions)));
registerSlot("project.footage", load<{ producers: ProducerSummary[] }>(() => import("./views/ProjectRecipes").then((m) => m.FilmedShots)));
registerSlot("exports.views", load<Record<string, never>>(() => import("./views/FilmsLink").then((m) => m.FilmsLink)));

// ---- a project's tab, kind and configuration --------------------------------------------------------------------------

registerProjectTab({
  id: "recipes",
  label: "Recipes",
  shown: (producers) => producers.length > 0,
  View: load(() => import("./views/ProjectRecipes").then((m) => m.ProjectRecipes)),
});

/** A tutorial films first: no shots, Film the first recipe; shots with no clip, Film them again; then review, export, post. */
export function tutorialNext(s: ProjectState, name: string, review: () => ProjectNext | null): ProjectNext {
  const recipes = s.producer ? recipesHref(s.producer) : projectHref(name, "footage");
  if (s.shots === 0 && !s.compositions) return { key: "film", word: "Film the first recipe", href: recipes };
  if ((s.unfilmed ?? 0) > 0) return { key: "film-again", word: `Film ${s.unfilmed === 1 ? "it" : "them"} again`, href: recipes };
  return review() ?? { key: "build", word: s.compositions ? "Review the film" : "Put the shots in a film", href: projectHref(name) };
}

registerProjectKind({
  id: "tutorial",
  label: "Tutorial",
  blurb: "A producer's recipes in, a captioned film out.",
  layout: "steps",
  readsShots: true,
  next: tutorialNext,
  Actions: load(() => import("./views/TutorialActions").then((m) => m.TutorialActions)),
});

// ---- accounts ---------------------------------------------------------------------------------------------------------

registerDestination({ id: "hubspot", name: "HubSpot", purpose: "Work CRM: link renders to records", approval: false });
