import { describe, expect, it } from "vitest";
import type { CutProvenance } from "@homestudio/contract/api";
import { compositionInputs, takes } from "./RunOnComposition";

describe("compositionInputs", () => {
  const cut = { source: { source: "set", kind: "recording", from: 1, to: 2, cut: "r1" }, unit: null } as CutProvenance;
  it("binds a composition input to the composition", () => {
    expect(compositionInputs({ composition: "composition", language: "text" }, "demo")).toEqual({ composition: { kind: "composition", id: "demo" } });
  });
  it("binds a cut input only for a promoted range", () => {
    expect(compositionInputs({ cut: "cut" }, "demo")).toEqual({});
    expect(compositionInputs({ cut: "cut" }, "demo", cut)).toEqual({ cut: { kind: "cut", id: "r1", data: { source: "set" } } });
  });
  it("binds a cut input to the ranges ticked in the Export panel, one value each (415)", () => {
    expect(compositionInputs({ cut: "cut" }, "demo", null, [{ id: "r1", name: "Opener" }, { id: "r2", name: "Closer" }])).toEqual({ cut: [{ kind: "cut", id: "r1", data: { source: "demo", name: "Opener" } }, { kind: "cut", id: "r2", data: { source: "demo", name: "Closer" } }] });
    expect(takes({ id: "w", name: "W", nodes: [], inputs: { cut: "cut" } } as never)).toBe(false);
    expect(takes({ id: "w", name: "W", nodes: [], inputs: { cut: "cut" } } as never, null, [{ id: "r1", name: "Opener" }])).toBe(true);
  });
});
