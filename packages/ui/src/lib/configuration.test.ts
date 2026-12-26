// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { ConfigurationSummary } from "@homestudio/contract/api";
import { CONFIGURATIONS, configurationFor, PENDING } from "./configuration";
import { destinationsOffered, DESTINATIONS } from "./deliveries";
import { KINDS, kindsOffered } from "./projects";
import { controlsIn, nameOf, openStudio, ownerAnswers, type Answers, type OpenStudio } from "@/test-studio";
// Recorded from GET /api/configuration of a real engine started with `"configuration": "comedian"` (752).
import comedianEngine from "./fixtures/configuration-comedian.json";
// Recorded the same way from an engine started as a release on a fresh store: the editor (854).
import editorEngine from "./fixtures/configuration-editor.json";

describe("configuration (637, 752): the engine says which", () => {
  it("engine says comedian → name Comedian Studio, kinds [show]", () => {
    const c = configurationFor(comedianEngine as ConfigurationSummary);
    expect(c).toMatchObject({ id: "comedian", name: "Comedian Studio", kinds: ["show"] });
    expect(kindsOffered(c.kinds).map((k) => k.id)).toEqual(["show"]);
    expect(destinationsOffered(c.destinations).map((d) => d.id)).toEqual(["youtube", "tiktok"]);
    // Without the owner tools YouTube, which needs the owner's Google keys, is left out (756).
    expect(destinationsOffered(c.destinations, true).map((d) => d.id)).toEqual(["tiktok"]);
  });
  it("Everything is Full, which offers every kind and destination under HomeStudio's name", () => {
    const c = configurationFor({ id: "everything" });
    expect(c.id).toBe("full");
    expect(c.name).toBe("HomeStudio");
    expect(CONFIGURATIONS.full!.kinds).toEqual(KINDS.map((k) => k.id));
    expect(destinationsOffered(c.destinations)).toEqual(DESTINATIONS);
  });
  it("one we have no words for (Game, or one whose plug-in this build lacks) shows as Full", () => {
    expect(configurationFor({ id: "acme" }).id).toBe("full");
    expect(configurationFor({ id: "game" }).id).toBe("full");
    expect(Object.keys(CONFIGURATIONS).sort()).toEqual(["comedian", "editor", "full"]);
  });
  it("the engine's own list of kinds wins, in its order; one that lists other words keeps ours (854)", () => {
    expect(configurationFor({ id: "comedian", projectKinds: ["trailer", "show"] }).kinds).toEqual(["trailer", "show"]);
    expect(configurationFor({ id: "comedian", projectKinds: ["recording", "stand-up"] }).kinds).toEqual(["show"]);
    expect(configurationFor({ id: "acme", projectKinds: [] }).kinds).toEqual(CONFIGURATIONS.full!.kinds);
  });
  it("shows no name and no kinds until the engine answers", () => {
    expect(configurationFor(undefined)).toBe(PENDING);
    expect(PENDING.kinds).toEqual([]);
  });
  it("a project's picker keeps the kind it already is", () => {
    expect(kindsOffered(["show"], "trailer").map((k) => k.id)).toEqual(["show", "trailer"]);
    // A kind this build has no words for (its plug-in absent) is not offered.
    expect(kindsOffered(["show"], "tutorial").map((k) => k.id)).toEqual(["show"]);
  });
});

describe("the editor configuration (854), as the download's engine says it", () => {
  let studio: OpenStudio | null = null;
  afterEach(async () => {
    await studio?.close();
    studio = null;
  });
  const editor: Answers = { "/api/configuration": editorEngine, "/api/exports": [], "/api/models": { models: [] } };
  const names = () => controlsIn(document.body).map(nameOf);
  /** The top bar's pages and the project's tab that only the owner's studio has. */
  const OWNERS = ["Library", "Workflows", "Compositions"];

  it("is HomeStudio, and offers Blank, Trailer and Show, in that order", () => {
    const c = configurationFor(editorEngine as ConfigurationSummary);
    expect(c).toMatchObject({ id: "editor", name: "HomeStudio", ownerTools: false });
    expect(kindsOffered(c.kinds).map((k) => k.label)).toEqual(["Blank", "Trailer", "Show"]);
  });
  it("shows no owner tool, and calls the work edits, not shows", async () => {
    studio = await openStudio(editor, "#/:compositions?project=e2e-show");
    await studio.until(() => names().some((n) => n.startsWith("Edits")), "the project's tabs");
    expect(names().filter((n) => OWNERS.some((o) => n.startsWith(o)))).toEqual([]);
    expect(names().filter((n) => n.startsWith("Shows"))).toEqual([]);
    expect(document.title).toBe("HomeStudio");
  });
  it("which the owner's studio does show", async () => {
    studio = await openStudio({ ...editor, ...ownerAnswers }, "#/:compositions?project=e2e-show");
    await studio.until(() => names().some((n) => n.startsWith("Compositions")), "the project's tabs");
    for (const owner of OWNERS) expect(names().some((n) => n.startsWith(owner)), owner).toBe(true);
  });
});
