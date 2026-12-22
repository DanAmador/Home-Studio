import { describe, expect, it } from "vitest";
import type { ProducerStatus } from "@homestudio/contract/api";
import { emptyProducerWords, filmRecipeHref, producerState, recipeCountWords } from "./producer-header";

const status = (over: Partial<ProducerStatus>): ProducerStatus => ({ state: "ready", ready: true, refusal: null, detail: null, details: {}, checkedAt: "2026-11-13T00:00:00.000Z", ...over });

describe("producer header", () => {
  it("says reachable or not, and why", () => {
    expect(producerState(status({}), false).text).toMatch(/Connected/);
    expect(producerState(status({ state: "offline", ready: false, detail: "no editor on port 9" }), false)).toEqual({ text: "Not reachable: no editor on port 9", tone: "warn" });
    expect(producerState(undefined, true).tone).toBe("warn");
    expect(producerState(undefined, false).text).toBe("Checking…");
  });
  it("counts recipes", () => {
    expect(recipeCountWords(1)).toBe("1 recipe");
    expect(recipeCountWords(3)).toBe("3 recipes");
  });
  it("leads to the recipe when there is one, else the list", () => {
    expect(filmRecipeHref("acme", [{ name: "tour" }])).toBe("#/acme/:recipes/tour");
    expect(filmRecipeHref("acme", [{ name: "a" }, { name: "b" }])).toBe("#/acme/:recipes");
  });
  it("names the one step when nothing is filmed", () => {
    expect(emptyProducerWords(2)).toMatch(/Film a recipe/);
  });
});
