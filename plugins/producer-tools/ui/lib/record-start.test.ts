import { describe, expect, it } from "vitest";
import type { CatalogEntry, DescribeResponse, ParameterSpec } from "@homestudio/contract";
import { defaultStartOf, defaultsFor, fixtureParameters, fixtureValues, placesOf, startOf } from "./record-start";

const entry = (kind: string, id: string, title: string, facts: Record<string, unknown> = {}): CatalogEntry => ({ kind, id, title, text: null, tags: [], facts, picture: null });
const tab: ParameterSpec = { name: "tab", title: "Tab", type: { kind: "choice", options: [{ id: "details" }, { id: "versions" }] } };
const sample: ParameterSpec = { name: "sample", title: "Sample", type: { kind: "choice", options: [{ id: "airscrew" }, { id: "torch" }] }, default: "airscrew" };

describe("where a recording starts", () => {
  const entries = [
    entry("place", "explorer", "Explorer", { route: "/explorer" }),
    entry("place", "product", "Product details", { route: "/explorer/product/:productId/:tab?", params: [tab] }),
    entry("verb", "select-part", "Select", { who: "part" }),
    entry("part", "Battery", "Battery"),
  ];

  it("reads the producer's places off its catalog, each with its route's own params", () => {
    expect(placesOf(entries)).toEqual([
      { id: "explorer", title: "Explorer", about: null, params: [] },
      { id: "product", title: "Product details", about: null, params: [tab] },
    ]);
    expect(placesOf(null)).toEqual([]);
    expect(placesOf([entry("weaponCard", "lead-core", "Lead core")])).toEqual([]);
  });

  it("starts at the producer's declared start, its params with it, else the first place", () => {
    const places = placesOf(entries);
    const described = (start: unknown) =>
      ({ recipes: [{ name: "route", about: "", needs: { ui: false, stage: null }, parameters: [{ name: "start", type: { kind: "value", name: "start" }, default: start }] }] }) as Pick<DescribeResponse, "recipes">;
    expect(defaultStartOf(described({ place: "product", params: { tab: "versions" } }), places)).toEqual({ place: "product", params: { tab: "versions" } });
    expect(defaultStartOf(described({ place: "product" }), places)).toEqual({ place: "product" });
    // A start at no place of the catalog's, none declared, or no route recipe: the first place.
    expect(defaultStartOf(described({ place: "nowhere" }), places)).toEqual({ place: "explorer" });
    expect(defaultStartOf(described(undefined), places)).toEqual({ place: "explorer" });
    expect(defaultStartOf({ recipes: [] }, places)).toEqual({ place: "explorer" });
    expect(defaultStartOf(undefined, [])).toBeNull();
  });

  it("sends a place with only the params of its own that are set", () => {
    const [explorer, product] = placesOf(entries);
    expect(startOf(product!, { tab: "versions", other: "x" })).toEqual({ place: "product", params: { tab: "versions" } });
    expect(startOf(product!, { tab: "" })).toEqual({ place: "product" });
    expect(startOf(explorer!, { tab: "versions" })).toEqual({ place: "explorer" });
  });
});

describe("the fixture's parameters", () => {
  const described = (parameters: ParameterSpec[]) =>
    ({
      recipes: [
        { name: "tour", about: "", needs: { ui: false, stage: null }, parameters: [{ name: "start", type: { kind: "value", name: "start" } }, sample] },
        { name: "route", about: "", needs: { ui: false, stage: null }, parameters },
      ],
    }) as Pick<DescribeResponse, "recipes">;

  it("are what the built-in route recipe takes past its place and its schedule", () => {
    const route = [{ name: "schedule", type: { kind: "values", name: "webAction" } }, { name: "start", type: { kind: "value", name: "start" } }, sample] as ParameterSpec[];
    expect(fixtureParameters(described(route))).toEqual([sample]);
  });

  it("are none for a producer without a provider, which has no route recipe", () => {
    expect(fixtureParameters({ recipes: [] })).toEqual([]);
    expect(fixtureParameters(undefined)).toEqual([]);
  });

  it("start at their defaults, and are sent only when set", () => {
    expect(defaultsFor([sample, tab])).toEqual({ sample: "airscrew" });
    expect(fixtureValues([sample], { sample: "torch" })).toEqual({ sample: "torch" });
    expect(fixtureValues([sample], { sample: "" })).toBeNull();
    expect(fixtureValues([], {})).toBeNull();
  });
});
