import { describe, expect, it } from "vitest";
import type { ParameterSpec } from "@homestudio/contract";
import { heldPatch, variableChange } from "./scene-edits";

/** How a scene's edits are kept (spec Goal 16): as its variables, or the few settings held of them. */

const num = (name: string, over: Partial<ParameterSpec> = {}) => ({ name, type: { kind: "number" }, default: 1, ...over }) as ParameterSpec;
const specs = [num("seconds"), num("size", { role: "view", type: { kind: "size" } as never, default: "1920x1080" }), num("bad name"), num("pick", { type: { kind: "choice", options: [] } as never, default: "" })];

describe("a scene's first edit", () => {
  it("links it, declaring what a variable can be made of, and keeps an edit to the view's size as a plain value", () => {
    const change = variableChange(specs, { seconds: 2 }, { size: "1080x1920" }, null, false);
    expect(change.declared?.map((d) => d.id)).toEqual(["seconds"]);
    expect(change.values).toEqual({ seconds: 2, size: "1080x1920" });
  });

  it("links a recipe of nothing but view parameters, keeping the edit", () => {
    const change = variableChange([specs[1]!], {}, { size: "1080x1920" }, null, false);
    expect(change.declared).toEqual([]);
    expect(change.values).toEqual({ size: "1080x1920" });
  });

  it("never sends a name a variable can't take", () => {
    const change = variableChange(specs, {}, { "bad name": 4, seconds: 3 }, null, false);
    expect(change.values).toEqual({ seconds: 3 });
  });

  it("once linked writes only the values given", () => {
    expect(variableChange(specs, {}, { seconds: 5, size: "1x1" }, null, true)).toEqual({ values: { seconds: 5, size: "1x1" } });
  });
});

describe("what is held of an edit", () => {
  const base = { seconds: 1, size: "1920x1080", "bad name": 1, pick: "" };
  it("is only the settings that differ from the case", () => {
    expect(heldPatch(specs, { ...base, seconds: 3 }, base)).toEqual({ seconds: 3 });
  });
  it("is nothing once nothing differs, so the stored entry goes", () => {
    expect(heldPatch(specs, { ...base }, base)).toBeUndefined();
  });
  it("leaves a case changed elsewhere to show through the settings not edited", () => {
    const held = heldPatch(specs, { ...base, seconds: 3 }, base)!;
    const newBase = { ...base, size: "1080x1920" };
    expect({ ...newBase, ...held }).toEqual({ ...newBase, seconds: 3 });
  });
});
