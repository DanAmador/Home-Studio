import { describe, expect, it } from "vitest";
import type { CatalogEntry, Experiment, ParameterSpec } from "@homestudio/contract";
import { caseValues, declarationOf, differences, fromVariable, linkOf, toVariable, withCaseValues } from "./variables";

const spec = (name: string, type: ParameterSpec["type"], extra: Partial<ParameterSpec> = {}): ParameterSpec => ({ name, type, ...extra });
const entry = (id: string, title: string, kind = "item"): CatalogEntry => ({ kind, id, title, text: null, tags: [], facts: {} }) as unknown as CatalogEntry;

describe("a parameter as a variable", () => {
  it("keeps scalars and writes anything richer as JSON, and reads it back", () => {
    const weapon = spec("weapon", { kind: "values", name: "weapon" } as never);
    const value = [{ item: "Revolver", cards: ["Ingot"] }];
    expect(toVariable(weapon, value)).toBe(JSON.stringify(value));
    expect(fromVariable(weapon, JSON.stringify(value))).toEqual(value);
    expect(toVariable(spec("seconds", { kind: "number" }), 6)).toBe(6);
    expect(fromVariable(spec("copies", { kind: "integer" }), 2.6)).toBe(3);
    expect(fromVariable(spec("hide", { kind: "boolean" }), "true")).toBe(true);
    expect(toVariable(spec("round", { kind: "entry", of: "item" }), null)).toBe("");
    expect(fromVariable(spec("round", { kind: "entry", of: "item" }), "")).toBeNull();
  });

  it("is declared as the recipe means it: a range, a choice, a catalog pick", () => {
    expect(declarationOf(spec("seconds", { kind: "number", min: 1, max: 20, unit: "s" }, { default: 6 }), null)).toEqual({ id: "seconds", label: "Seconds", type: "number", default: 6, min: 1, max: 20, step: 0.1, unit: "s" });
    expect(declarationOf(spec("side", { kind: "choice", options: [{ id: "left", title: "Left" }, { id: "right" }] }), null)).toMatchObject({ type: "enum", default: "left", options: [{ value: "left", label: "Left" }, { value: "right", label: "right" }] });
    const item = declarationOf(spec("item", { kind: "entry", of: "item" }, { title: "Item", default: "Pistol" }), [entry("Pistol", "Pistol"), entry("Revolver", "Revolver"), entry("Ingot", "Ingot", "card")]);
    expect(item).toMatchObject({ type: "enum", label: "Item", default: "Pistol" });
    expect(item.options!.map((o) => o.value)).toEqual(["", "Pistol", "Revolver"]);
    // Without the catalog, a pick is a plain string.
    expect(declarationOf(spec("item", { kind: "entry", of: "item" }), null).type).toBe("string");
  });
});

describe("a scene linked to its case", () => {
  const specs = [spec("seconds", { kind: "number" }, { default: 6 }), spec("item", { kind: "text" }, { default: "Pistol" }), spec("size", { kind: "size" }, { role: "view", default: "1920x1080" })];
  const experiment = { recipe: "cover", fixed: { seconds: 8 }, views: { tall: { size: "1080x1920" } }, cases: [{ name: "a", set: { item: "Revolver" }, view: "tall" }, { name: "b", set: {} }] } as unknown as Experiment;

  it("films with its experiment's fixed values, its view's, then its own", () => {
    expect(caseValues(experiment, "a")).toEqual({ seconds: 8, size: "1080x1920", item: "Revolver" });
  });

  it("declares every parameter but the view, with the case's values", () => {
    const link = linkOf(specs, caseValues(experiment, "a"), null);
    expect(link.declared.map((d) => d.id)).toEqual(["seconds", "item"]);
    expect(link.values).toEqual({ seconds: 8, item: "Revolver" });
  });

  it("says which values the scene changed from its case, and saves them into the case", () => {
    const scene = { seconds: 8, item: "Grenade" };
    const changed = differences(specs, scene, caseValues(experiment, "a"));
    expect(changed).toEqual(["item"]);
    const saved = withCaseValues(experiment, "a", { item: "Grenade" });
    expect(caseValues(saved, "a").item).toBe("Grenade");
    expect(caseValues(saved, "b")).toEqual({ seconds: 8 });
  });
});
