import { describe, expect, it } from "vitest";
import type { ConfigurationSummary } from "@homestudio/contract/api";
import { CONFIGURATIONS, configurationFor, PENDING } from "./configuration";
import { destinationsOffered, DESTINATIONS } from "./deliveries";
import { KINDS, kindsOffered } from "./projects";
// Recorded from GET /api/configuration of a real engine started with `"configuration": "comedian"` (752).
import comedianEngine from "./fixtures/configuration-comedian.json";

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
    expect(Object.keys(CONFIGURATIONS).sort()).toEqual(["comedian", "full"]);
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
