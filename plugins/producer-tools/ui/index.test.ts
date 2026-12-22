import { describe, expect, it, vi } from "vitest";

// The films page pulls in the player's custom element, which wants a browser; these tests read only what is registered.
vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>;
  g.HTMLElement ??= class {};
  g.customElements ??= { define: () => undefined, get: () => undefined };
});
import { CONFIGURATIONS } from "@/lib/configuration";
import { DESTINATIONS } from "@/lib/deliveries";
import { projectKindOf, projectTabs, slotted } from "@/lib/extensions";
import { KINDS, kindsOffered } from "@/lib/projects";
import { hrefTo, pageOf, parseHash, recipesHref, tabOf } from "@/lib/route";
import { layoutForKind } from "@/components/studio/layouts";
import { projectNext } from "@/views/ProjectView";
import { filmHref, filmsHref } from "./views/ExportsFilms";
import "./index";

// What the public app's own tests checked before these screens left it (757): the same answers, now the plug-in's.

describe("the producer tools' pages", () => {
  it("open one shot, including one inside an experiment, under its producer", () => {
    expect(parseHash("#/arcade/cover")).toEqual({ producer: "arcade", page: "plugin", plugin: "producer-tools/shot", path: ["cover"], params: new URLSearchParams() });
    expect(parseHash("#/arcade/cover-untried/a-floated")).toMatchObject({ plugin: "producer-tools/shot", path: ["cover-untried", "a-floated"] });
    expect(parseHash("#/arcade/recipes")).toMatchObject({ plugin: "producer-tools/shot", path: ["recipes"] });
    expect(parseHash("#/arcade/100%")).toMatchObject({ plugin: "producer-tools/shot", path: ["100%"] });
    expect(parseHash(hrefTo("arcade", "cover-untried/a-floated"))).toMatchObject({ path: ["cover-untried", "a-floated"] });
    expect(pageOf(parseHash("#/arcade/cover"))?.producer).toBe(true);
  });

  it("open one recipe; the list of them stays the app's", () => {
    expect(parseHash("#/arcade/:recipes/cover")).toEqual({ producer: "arcade", page: "plugin", plugin: "producer-tools/recipe", path: ["cover"], params: new URLSearchParams() });
    expect(parseHash("#/arcade/:recipes/body%20sweep")).toMatchObject({ path: ["body sweep"] });
    expect(parseHash("#/arcade/%3Arecipes/cover")).toMatchObject({ plugin: "producer-tools/recipe", path: ["cover"] });
    expect(parseHash(recipesHref("my project", "body sweep"))).toMatchObject({ producer: "my project", plugin: "producer-tools/recipe", path: ["body sweep"] });
    expect(parseHash("#/arcade/:recipes")).toMatchObject({ page: "recipes" });
  });

  it("leave the built-in addresses to the app and light no tab", () => {
    expect(parseHash("#/arcade")).toMatchObject({ page: "shots" });
    expect(parseHash("#/arcade/:compositions/c")).toMatchObject({ page: "composition" });
    for (const h of ["#/arcade/cover", "#/arcade/:recipes/r"]) expect(tabOf(parseHash(h))).toBeNull();
  });

  it("move Films & takes to `#/:films`, under Exports' tab", () => {
    expect(parseHash("#/:films?film=j1")).toMatchObject({ producer: null, page: "plugin", plugin: "producer-tools/films" });
    expect(tabOf(parseHash("#/:films"))).toBe("exports");
    expect(filmsHref()).toBe("#/:films");
    expect(filmHref("j1", new URLSearchParams("producer=arcade&film=old"))).toBe("#/:films?producer=arcade&film=j1");
  });
});

describe("what the producer tools add to the app's screens", () => {
  it("fill the halt banner, Settings → Engine, Record, the filmed shots and the Films link", () => {
    for (const name of ["header.below", "settings.engine", "project.compositions", "project.footage", "exports.views"] as const) expect(slotted(name)).toHaveLength(1);
  });

  it("add a project's Recipes tab, shown for a project made with a producer", () => {
    const tab = projectTabs().find((t) => t.id === "recipes");
    expect(tab?.label).toBe("Recipes");
    expect(tab?.shown([])).toBe(false);
    expect(tab?.shown([{ id: "p" } as never])).toBe(true);
  });

  it("add the Tutorial kind: Full offers it, and it opens on its steps", () => {
    expect(KINDS.map((k) => k.id)).toContain("tutorial");
    expect(CONFIGURATIONS.full!.kinds).toContain("tutorial");
    expect(kindsOffered(["show"], "tutorial").map((k) => k.id)).toEqual(["show", "tutorial"]);
    expect(layoutForKind("tutorial")).toBe("steps");
    expect(projectKindOf("tutorial")?.readsShots).toBe(true);
  });

  it("add HubSpot to Accounts, after the app's own, with no approval", () => {
    expect(DESTINATIONS.map((d) => d.id)).toEqual(["youtube", "tiktok", "hubspot"]);
    expect(DESTINATIONS.find((d) => d.id === "hubspot")?.approval).toBe(false);
  });
});

describe("a tutorial's next step", () => {
  const t = { recordings: 0, preparing: 0, unprepared: 0, proposed: 0, approved: 0, exports: 0, runId: null, shots: 0, unfilmed: 0, producer: "acme", compositions: 0, posted: null };

  it("films first, films again when clips are missing, never says Find clips", () => {
    expect(projectNext(t, "asm", "tutorial")).toEqual({ key: "film", word: "Film the first recipe", href: "#/acme/:recipes" });
    expect(projectNext({ ...t, shots: 5, unfilmed: 2 }, "asm", "tutorial").word).toBe("Film them again");
    expect(projectNext({ ...t, shots: 5, unfilmed: 1 }, "asm", "tutorial").word).toBe("Film it again");
    expect(projectNext({ ...t, shots: 5, compositions: 1 }, "asm", "tutorial").word).toBe("Review the film");
  });

  it("ends as every kind does: Post when exported and nothing posted", () => {
    expect(projectNext({ ...t, shots: 3, exports: 1, posted: 0 }, "asm", "tutorial").key).toBe("post");
  });
});
