import { lazy } from "react";
import { describe, expect, it } from "vitest";
import { claudeHref, compositionHref, connectHref, showCutHref, compositionsListHref, cutsHref, exportsHref, partsHref, homeHref, hrefTo, libraryHref, parseHash, producerProjectName, projectHref, projectTabOf, projectWorkflowsHref, recipesHref, workflowsHref, runCutsHref, runExportsHref, runHref, runsHref, navTabs, pageOf, PAGES, pluginRoute, registerPage, tabOf, type PageDef } from "./route";

describe("parseHash", () => {
  it("reads a producer's shots", () => {
    expect(parseHash("#/arcade")).toEqual({ producer: "arcade", page: "shots", params: new URLSearchParams() });
  });

  it("reads `#/` as Projects, the home, and `#/:library` as the Library, never a producer", () => {
    expect(parseHash("")).toEqual({ producer: null, page: "projects", params: new URLSearchParams() });
    expect(parseHash("#/")).toEqual({ producer: null, page: "projects", params: new URLSearchParams() });
    expect(parseHash(homeHref)).toMatchObject({ producer: null, page: "projects" });
    expect(parseHash("#/:library?source=producer:arcade&kind=shots")).toMatchObject({ producer: null, page: "library" });
    expect(parseHash(libraryHref({ pick: "recording:sets/a b.mp4" })).params.get("pick")).toBe("recording:sets/a b.mp4");
    expect(libraryHref()).toBe("#/:library");
  });

  it("redirects `#/:producers` to the Library", () => {
    expect(parseHash("#/:producers")).toEqual({ producer: null, page: "library", params: new URLSearchParams() });
  });

  it("has no page of one shot or one recipe of its own: a producer's address under it reads as its list (a plug-in brings those pages)", () => {
    expect(parseHash("#/arcade/cover")).toEqual({ producer: "arcade", page: "shots", params: new URLSearchParams() });
    expect(parseHash("#/arcade/cover-untried/a-floated")).toMatchObject({ producer: "arcade", page: "shots" });
    expect(parseHash("#/arcade/:recipes/cover")).toMatchObject({ producer: "arcade", page: "shots" });
  });

  it("reads the recipe list", () => {
    expect(parseHash("#/arcade/:recipes")).toEqual({ producer: "arcade", page: "recipes", params: new URLSearchParams() });
    expect(parseHash("#/arcade/:recipes/")).toEqual({ producer: "arcade", page: "recipes", params: new URLSearchParams() });
  });


  it("reads a source's Cuts board, a composition's or a recording's (its slash kept in one part)", () => {
    expect(parseHash(cutsHref("audience-h1"))).toEqual({ producer: null, page: "cuts", source: "audience-h1", params: new URLSearchParams() });
    expect(cutsHref("mic/talk.wav")).toBe("#/:compositions/mic%2Ftalk.wav/cuts");
    expect(parseHash(cutsHref("mic/talk.wav"))).toMatchObject({ page: "cuts", source: "mic/talk.wav" });
    // Without `/cuts` it is the composition itself, by its name (593).
    expect(parseHash("#/:compositions/audience-h1")).toMatchObject({ page: "composition", composition: "audience-h1" });
  });

  it("reads a run's Cuts board, with the cut picked on it (340)", () => {
    expect(runCutsHref("20261101-155613-gig-to-shorts-ab12")).toBe("#/:compositions/cuts?run=20261101-155613-gig-to-shorts-ab12");
    expect(parseHash(runCutsHref("r1", "audience-h1-juni-bits-13"))).toMatchObject({ page: "run-cuts", run: "r1" });
    expect(parseHash(runCutsHref("r1", "a-cut")).params.get("cut")).toBe("a-cut");
    // Without a run it is the compositions list; a composition called "cuts" keeps its own board.
    expect(parseHash("#/:compositions/cuts")).toMatchObject({ page: "compositions" });
    expect(parseHash(cutsHref("cuts"))).toMatchObject({ page: "cuts", source: "cuts" });
  });

  it("reads the compositions and one composition", () => {
    expect(parseHash("#/arcade/:compositions")).toEqual({ producer: null, page: "compositions", params: new URLSearchParams({ source: "arcade" }) });
    expect(parseHash("#/arcade/:compositions/concept?sel=scene:graph")).toMatchObject({ page: "composition", composition: "concept" });
  });

  it("addresses a composition by its project and its name, a producer named nowhere (593)", () => {
    expect(compositionHref("panel-show", "Panel")).toBe("#/:projects/Panel/panel-show");
    expect(compositionHref("the show", "Night Owls")).toBe("#/:projects/Night%20Owls/the%20show");
    expect(compositionHref("loose one")).toBe("#/:compositions/loose%20one");
    for (const h of [compositionHref("panel-show", "Panel"), compositionHref("panel-show"), "#/devlogs/:compositions/panel-show"]) {
      const route = parseHash(`${h}?sel=scene:a`);
      expect(route).toMatchObject({ page: "composition", composition: "panel-show" });
      expect(route.params.get("sel")).toBe("scene:a");
      expect(pageOf(route)?.bare).toBe(true);
      expect(pageOf(route)?.producer).toBe(true);
    }
    expect(parseHash(compositionHref("a/b", "p/q"))).toMatchObject({ page: "composition", composition: "a/b" });
    expect(parseHash("#/:projects")).toMatchObject({ page: "projects" });
    expect(parseHash("#/:projects/Panel")).toMatchObject({ page: "projects" });
  });

  it("reads `#/:compositions` as the one list, filtered by `?source=`", () => {
    expect(parseHash("#/:compositions")).toEqual({ producer: null, page: "compositions", params: new URLSearchParams() });
    expect(parseHash("#/:compositions?source=recordings").params.get("source")).toBe("recordings");
    expect(parseHash(compositionsListHref("arcade"))).toMatchObject({ producer: null, page: "compositions" });
    expect(compositionsListHref()).toBe("#/:compositions");
    expect(compositionsListHref("arcade")).toBe("#/:compositions?source=arcade");
    // The old producer address redirects to the filtered list, keeping the rest of its query.
    expect(parseHash("#/arcade/:compositions?x=1").params.get("source")).toBe("arcade");
    expect(parseHash("#/arcade/:compositions?x=1").params.get("x")).toBe("1");
  });

  it("reads the exports, and one export by its id, which holds slashes", () => {
    expect(parseHash("#/:exports")).toEqual({ producer: null, page: "exports", exportId: null, params: new URLSearchParams() });
    expect(parseHash("#/:exports/playtest/16x9/20261015-150153?state=done")).toMatchObject({ producer: null, page: "exports", exportId: "playtest/16x9/20261015-150153" });
    expect(parseHash("#/:exports/playtest/16x9/20261015-150153?state=done").params.get("state")).toBe("done");
    expect(exportsHref()).toBe("#/:exports");
    expect(runExportsHref("20261101-112711-gig-to-shorts-f57e")).toBe("#/:exports?run=20261101-112711-gig-to-shorts-f57e");
    expect(exportsHref("playtest/16x9/20261015-150153", { state: "done" })).toBe("#/:exports/playtest/16x9/20261015-150153?state=done");
    expect(parseHash(exportsHref("a/9x16/b", { composition: "a" }))).toMatchObject({ page: "exports", exportId: "a/9x16/b" });
  });

  it("reads the workflows, and one workflow by its id, with the run on show", () => {
    expect(parseHash("#/:workflows")).toEqual({ producer: null, page: "workflows", workflowId: null, params: new URLSearchParams() });
    expect(parseHash("#/:workflows/comedian-set")).toMatchObject({ producer: null, page: "workflows", workflowId: "comedian-set" });
    expect(parseHash("#/:workflows/comedian-set?run=r-1").params.get("run")).toBe("r-1");
    expect(workflowsHref()).toBe("#/:workflows");
    expect(workflowsHref("comedian-set", "r-1")).toBe("#/:workflows/comedian-set?run=r-1");
    expect(parseHash(workflowsHref("a", "b"))).toMatchObject({ page: "workflows", workflowId: "a" });
  });

  it("reads the shared parts, which light no tab", () => {
    expect(parseHash(partsHref)).toEqual({ producer: null, page: "parts", params: new URLSearchParams() });
    expect(tabOf(parseHash("#/:parts"))).toBeNull();
  });

  it("keeps the query", () => {
    expect(parseHash("#/arcade?q=cover&sort=name").params.get("q")).toBe("cover");
    expect(parseHash("#/arcade/:recipes/cover?x=1").params.get("x")).toBe("1");
  });
});

describe("runs route", () => {
  it("round-trips", () => {
    expect(runsHref()).toBe("#/:runs");
    expect(parseHash(runsHref())).toMatchObject({ producer: null, page: "runs" });
  });

  it("reads one run", () => {
    expect(runHref("20261107-174422-comedian-set-4ca0")).toBe("#/:runs/20261107-174422-comedian-set-4ca0");
    expect(parseHash(runHref("20261107-174422-comedian-set-4ca0"))).toEqual({ producer: null, page: "run", run: "20261107-174422-comedian-set-4ca0", params: new URLSearchParams() });
    expect(parseHash(runHref("a b"))).toMatchObject({ page: "run", run: "a b" });
  });
});

describe("hrefs", () => {
  it("writes the shot routes as before", () => {
    expect(hrefTo("arcade")).toBe("#/arcade");
    expect(hrefTo("arcade", "cover-untried/a-floated")).toBe("#/arcade/cover-untried/a-floated");
  });

  it("writes the recipe routes with a literal colon", () => {
    expect(recipesHref("arcade")).toBe("#/arcade/:recipes");
    expect(recipesHref("arcade", "cover")).toBe("#/arcade/:recipes/cover");
  });

  it("round-trips through parseHash", () => {
    expect(parseHash(recipesHref("arcade"))).toMatchObject({ producer: "arcade", page: "recipes" });
  });

  it("writes a project's page with its tab, Compositions unsaid, and reads the tab back", () => {
    expect(projectHref("Night Owls")).toBe("#/:compositions?project=Night+Owls");
    expect(projectHref("Night Owls", "compositions")).toBe("#/:compositions?project=Night+Owls");
    expect(projectHref(null)).toBe("#/:compositions?project=%3Aloose");
    const footage = parseHash(projectHref("Night Owls", "footage"));
    expect(footage).toMatchObject({ page: "compositions" });
    expect(footage.params.get("project")).toBe("Night Owls");
    expect(projectTabOf(footage.params)).toBe("footage");
    expect(projectTabOf(new URLSearchParams("tab=nope"))).toBe("compositions");
    expect(projectTabOf(new URLSearchParams())).toBe("compositions");
  });

  it("opens the graph from a project with its name", () => {
    const route = parseHash(projectWorkflowsHref("a gig"));
    expect(route).toMatchObject({ page: "workflows", workflowId: null });
    expect(route.params.get("project")).toBe("a gig");
  });

  it("resolves a producer's unified project name across id, display name, and projects listing", () => {
    const acme = { id: "acme", name: "Acme" };
    expect(producerProjectName(acme)).toBe("Acme");
    expect(producerProjectName(acme, [{ name: "acme", producers: [] }])).toBe("acme");
    expect(producerProjectName(acme, [{ name: "Acme", producers: ["acme"] }, { name: "acme", producers: [] }])).toBe("Acme");
    expect(producerProjectName({ id: "t", name: "Test Lab" }, [{ name: "Test Lab", producers: ["t"] }])).toBe("Test Lab");
    expect(producerProjectName({ id: "arcade", name: "arcade" }, [{ name: "arcade", producers: [] }])).toBe("arcade");
  });
});

describe("parseHash on a broken address", () => {
  it("reads a stray % as typed instead of throwing", () => {
    expect(() => parseHash("#/%E0%A4%A")).not.toThrow();
    expect(parseHash("#/:compositions/100%")).toMatchObject({ page: "composition", composition: "100%" });
  });
});

describe("the page list", () => {
  const testPage: PageDef = {
    page: "plugin",
    plugin: "test",
    match: (producer, rest, params) => (producer === ":testpage" ? { producer: null, params, page: "plugin", plugin: rest[0] ?? "test", path: rest } : null),
    view: lazy(async () => ({ default: () => null })),
    tab: "test",
    nav: { label: "Test", href: "#/:testpage" },
  };
  const pages = [testPage, ...PAGES];

  it("opens a page added with one entry and lights its tab", () => {
    expect(parseHash("#/:testpage/x", pages)).toMatchObject({ producer: null, page: "plugin", plugin: "x" });
    const route = parseHash("#/:testpage", pages);
    expect(pageOf(route, pages)).toBe(testPage);
    expect(tabOf(route, pages)).toBe("test");
    expect(navTabs(pages).map((t) => t.tab)).toEqual(["test", "projects", "library", "workflows", "exports", "claude"]);
    // Without the entry the address is an unknown producer, as before.
    expect(parseHash("#/:testpage")).toMatchObject({ producer: ":testpage", page: "shots" });
  });

  it("keeps the top bar's five tabs and which pages light them", () => {
    expect(navTabs().map((t) => t.label)).toEqual(["Projects", "Library", "Workflows", "Exports", "Work with Claude"]);
    const lit = (hash: string) => tabOf(parseHash(hash));
    expect(lit("#/")).toBe("projects");
    expect(lit("#/:library")).toBe("library");
    expect(lit("#/:exports")).toBe("exports");
    expect(lit("#/:projects")).toBe("projects");
    // All runs and a run's page are on the one Workflows page (499).
    for (const h of ["#/:workflows/x", "#/:runs", "#/:runs/r"]) expect(lit(h)).toBe("workflows");
    for (const h of ["#/:compositions", "#/arcade", "#/arcade/:recipes", "#/:compositions/a/cuts", "#/:compositions/cuts?run=r"]) expect(lit(h)).toBe("projects");
    for (const h of [claudeHref(), claudeHref("a b"), connectHref]) expect(lit(h)).toBe("claude");
    expect(lit("#/arcade/:compositions/c")).toBeNull();
  });

  it("opens Work with Claude from an edit, and the old set-up address on its set-up", () => {
    const from = parseHash(claudeHref("a b"));
    expect(from).toMatchObject({ page: "claude", setup: false });
    expect(from.params.get("edit")).toBe("a b");
    expect(parseHash(connectHref)).toMatchObject({ page: "claude", setup: true });
  });

  it("gives every page a view, and only a producer's own pages need a producer", () => {
    for (const h of ["#/", "#/:projects", "#/:exports", "#/:runs/r", "#/:connect", "#/arcade/cover", "#/arcade/:compositions/c", "#/devlogs/:compositions"]) expect(pageOf(parseHash(h))).toBeDefined();
    expect(pageOf(parseHash("#/arcade/cover"))?.producer).toBe(true);
    expect(pageOf(parseHash("#/:exports"))?.producer).toBeUndefined();
    expect(pageOf(parseHash("#/arcade/:compositions/c"))?.bare).toBe(true);
  });

  it("addresses a show with one of its cuts, held to it with only", () => {
    expect(showCutHref("show", "c1", { project: "p" })).toBe("#/:projects/p/show?cut=c1");
    expect(showCutHref("show", "c1", { project: "p", only: true })).toBe("#/:projects/p/show?cut=c1&only=1");
    expect(showCutHref("show", "c1", { producer: "arcade" })).toBe("#/arcade/:compositions/show?cut=c1");
  });
});

describe("the home", () => {
  it("has no Producers page: `#/:producers` is the Library and an unknown producer names itself", () => {
    expect(PAGES.map((d) => d.page)).not.toContain("producers");
    expect(parseHash("#/:producers")).toMatchObject({ page: "library" });
    expect(parseHash("#/nobody")).toMatchObject({ producer: "nobody", page: "shots" });
  });
});

describe("a plug-in's pages (registerPage, 757)", () => {
  const view = lazy(async () => ({ default: () => null }));
  const fresh = () => [...PAGES];

  it("tries its address after the built-in pages, before the last, which takes any address", () => {
    const pages = fresh();
    registerPage({ plugin: "t/shot", match: (producer, rest, params) => (producer && rest.length && !rest[0]!.startsWith(":") ? pluginRoute("t/shot", producer, rest, params) : null), view, tab: null, producer: true }, pages);
    expect(pages.at(-1)?.page).toBe("shots");
    expect(parseHash("#/p/a/b", pages)).toMatchObject({ producer: "p", page: "plugin", plugin: "t/shot", path: ["a", "b"] });
    // A built-in address stays the built-in page's.
    expect(parseHash("#/p/:compositions/c", pages)).toMatchObject({ page: "composition", composition: "c" });
    expect(parseHash("#/p/:recipes", pages)).toMatchObject({ page: "recipes" });
    const route = parseHash("#/p/a", pages);
    expect(pageOf(route, pages)?.plugin).toBe("t/shot");
    expect(pageOf(route, pages)?.key?.(route)).toBe("plugin:t/shot");
    // The real list is untouched.
    expect(parseHash("#/p/a")).toMatchObject({ page: "shots" });
  });

  it("opens an address of its own that belongs to no producer (`#/:<word>`)", () => {
    const pages = fresh();
    registerPage({ plugin: "t/films", match: (producer, rest, params) => (producer === ":films" ? pluginRoute("t/films", null, rest, params) : null), view, tab: "exports" }, pages);
    expect(parseHash("#/:films?film=j", pages)).toMatchObject({ producer: null, page: "plugin", plugin: "t/films", path: [] });
    expect(tabOf(parseHash("#/:films", pages), pages)).toBe("exports");
  });

  it("adds a page once, and tells two plug-in pages apart by their name", () => {
    const pages = fresh();
    const def = { plugin: "t/a", match: (producer: string | null, rest: string[], params: URLSearchParams) => (producer === ":a" ? pluginRoute("t/a", null, rest, params) : null), view, tab: null };
    registerPage(def, pages);
    registerPage(def, pages);
    registerPage({ ...def, plugin: "t/b", match: (producer, rest, params) => (producer === ":b" ? pluginRoute("t/b", null, rest, params) : null) }, pages);
    expect(pages.filter((d) => d.plugin === "t/a")).toHaveLength(1);
    expect(pageOf(parseHash("#/:b", pages), pages)?.plugin).toBe("t/b");
  });
});
