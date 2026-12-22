import { describe, expect, it } from "vitest";
import { lanesOf, momentOf, movedValue, packed, propsOf, stacked, type MotionEntry, type MotionLane } from "./motion";

const at = (path: string[], start: number, duration = 0.3): MotionEntry => ({ path, target: `#${path.at(-1) ?? ""}`, count: 1, start, duration, props: ["opacity"], kind: "tween" });

describe("lanesOf", () => {
  // The graph scene's shape: a head with its kickers and title, and three examples deep in their panels.
  const graph = [
    at(["head", "kickers", "k1"], 0.1),
    at(["head", "kickers", "k2"], 10.1),
    at(["head", "title"], 0),
    at(["main", "e1", "e1-panel", "e1-ui", "e1-sel1"], 3.4),
    at(["main", "e1", "e1-inset", "e1-v1"], 3.7),
    at(["main", "e2", "e2-panel"], 10.1),
    at(["main", "e3", "e3-panel"], 20.1),
  ];

  it("goes as deep as the scene's ids still give no more lanes than the cap", () => {
    expect(lanesOf(graph, 6).map((l) => l.id)).toEqual(["title", "kickers", "e1", "e2", "e3"]);
  });

  it("stops a level up when the next would give too many", () => {
    expect(lanesOf(graph, 4).map((l) => l.id)).toEqual(["head", "main"]);
  });

  it("keeps the first level even when it alone is over the cap", () => {
    const flat = ["a", "b", "c"].map((id, i) => at([id], i));
    expect(lanesOf(flat, 2).map((l) => l.id)).toEqual(["a", "b", "c"]);
  });

  it("gives what the scene's root moves itself a lane of its own", () => {
    expect(lanesOf([at([], 0), at(["a"], 1)]).map((l) => l.id)).toEqual(["", "a"]);
  });

  it("puts every entry in exactly one lane, earliest first", () => {
    const lanes = lanesOf(graph, 6);
    expect(lanes.flatMap((l) => l.entries)).toHaveLength(graph.length);
    expect(lanes.find((l) => l.id === "kickers")!.entries.map((e) => e.start)).toEqual([0.1, 10.1]);
  });
});

describe("packed", () => {
  it("shares a row between entries that don't overlap and opens another for one that does", () => {
    const rows = packed([at(["a"], 0, 1), at(["a"], 0.5, 1), at(["a"], 2, 1)]);
    expect(rows.map((r) => r.map((e) => e.start))).toEqual([[0, 2], [0.5]]);
  });

  it("never opens more rows than the max", () => {
    const rows = packed([0, 0.1, 0.2, 0.3].map((s) => at(["a"], s, 1)), 2);
    expect(rows).toHaveLength(2);
    expect(rows.flat()).toHaveLength(4);
  });
});

describe("propsOf", () => {
  it("keeps what a tween animates and leaves out how it runs", () => {
    expect(propsOf({ opacity: 1, y: 0, duration: 0.4, ease: "power2.out", immediateRender: false, startAt: {}, parent: null })).toEqual(["opacity", "y"]);
  });
});

describe("momentOf", () => {
  const recoil = { id: "e2_recoil", type: "number", label: "Pistol · Recoil", default: 3, min: 0.5, max: 9.5, step: 0.1, unit: "s" };

  it("is a label named like a number variable in seconds, at the scene's value or else its default", () => {
    expect(momentOf("e2_recoil", [recoil], {})).toEqual({ id: "e2_recoil", title: "Pistol · Recoil", value: 3, base: 3, min: 0.5, max: 9.5, step: 0.1 });
    expect(momentOf("e2_recoil", [recoil], { e2_recoil: 4.2 })?.value).toBe(4.2);
  });

  it("isn't one for a label with no such variable, or one that isn't seconds", () => {
    expect(momentOf("intro", [recoil], {})).toBeNull();
    expect(momentOf("e2_recoil", [{ ...recoil, unit: "px" }], {})).toBeNull();
    expect(momentOf("e2_recoil", [{ ...recoil, type: "string", default: "3" }], {})).toBeNull();
  });
});

describe("movedValue", () => {
  const m = { id: "a", title: "A", value: 3, base: 3, min: 0.5, max: 9.5, step: 0.001 };
  it("moves by the drag and stays in range", () => {
    expect(movedValue(m, 1.23456)).toBe(4.235);
    expect(movedValue({ ...m, step: 0.1 }, 1.23456)).toBe(4.2);
    expect(movedValue(m, -10)).toBe(0.5);
    expect(movedValue(m, 10)).toBe(9.5);
  });
});

describe("stacked", () => {
  const lane = (id: string, from: number, to: number): MotionLane => ({ id, entries: [at([id], from, 0.1), at([id], to - 0.1, 0.1)] });

  it("puts parts that play one after another in one row", () => {
    expect(stacked([lane("e1", 0, 10), lane("e2", 10.1, 20), lane("e3", 20.1, 30)]).map((r) => r.map((l) => l.id))).toEqual([["e1", "e2", "e3"]]);
  });

  it("lets parts that cross-fade share a row, but not ones that overlap for longer", () => {
    expect(stacked([lane("e1", 0, 10), lane("e2", 9.7, 20)])).toHaveLength(1);
    expect(stacked([lane("e1", 0, 10), lane("e2", 8, 20)])).toHaveLength(2);
  });

  it("gives a part a row of its own only where it collides", () => {
    const rows = stacked([lane("kickers", 0.1, 30), lane("e1", 0, 10), lane("e2", 10.1, 20), lane("e3", 20.1, 30)]);
    expect(rows.map((r) => r.map((l) => l.id))).toEqual([["e1", "e2", "e3"], ["kickers"]]);
  });
});
