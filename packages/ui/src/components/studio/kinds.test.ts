import { describe, expect, it } from "vitest";
import answers from "@/lib/fixtures/show-studio-api.json";
import { changeWords, EASES, kindLook, kindProps, packRows } from "./kinds";

describe("packRows", () => {
  const span = (c: { from: number; to: number }) => c;

  it("puts cues that don't overlap on one row, in start order", () => {
    const rows = packRows([{ from: 30, to: 40 }, { from: 0, to: 10 }, { from: 10, to: 20 }], span);
    expect(rows).toEqual([[{ from: 0, to: 10 }, { from: 10, to: 20 }, { from: 30, to: 40 }]]);
  });

  it("opens a row only for a cue that overlaps every row so far", () => {
    const rows = packRows([{ from: 0, to: 30 }, { from: 5, to: 10 }, { from: 12, to: 20 }, { from: 8, to: 14 }, { from: 31, to: 40 }], span);
    expect(rows.map((r) => r.map((c) => c.from))).toEqual([[0, 31], [5, 12], [8]]);
  });

  it("is empty with nothing to pack", () => {
    expect(packRows([], span)).toEqual([]);
  });
});

describe("kindLook", () => {
  it("knows HomeStudio's kinds and a brought-in project's", () => {
    expect(kindLook("caption").label).toBe("Caption");
    expect(kindLook("ring").label).toBe("Ring");
  });

  it("gives any other kind a name and the same colour every time", () => {
    expect(kindLook("lower-third").label).toBe("Lower third");
    expect(kindLook("lower-third").color).toBe(kindLook("lower-third").color);
  });
});

describe("kindProps", () => {
  it("offers what HomeStudio's own kinds take beyond the usual, each with the value it starts at", () => {
    expect(kindProps("zoom")).toEqual({ hold: "true", ease: "power2.inOut" });
    expect(kindProps("highlight")).toEqual({ label: "" });
    expect(kindProps("cursor")).toEqual({ size: "32", ripple: "16" });
    expect(kindProps("ring")).toEqual({});
  });

  it("starts a zoom on an ease it offers", () => {
    expect(EASES).toContain(kindProps("zoom").ease);
  });

  it("gives the cursor a look of its own", () => {
    expect(kindLook("cursor").label).toBe("Cursor");
    expect(kindLook("cursor").icon).not.toBe(kindLook("lower-third").icon);
  });
});

describe("changeWords", () => {
  it("says the change the engine really recorded in the editor's words", () => {
    expect(answers["/api/compositions/e2e-cut"].history.undo).toBe('cut "opener" added, 1–3 s');
    expect(changeWords(answers["/api/compositions/e2e-cut"].history.undo)).toBe('clip "opener" added, 1–3 s');
  });

  it("renames the things and keeps the act of cutting and what is in quotes", () => {
    for (const [was, now] of [
      ["cue z1 removed", "text or effect z1 removed"],
      ["2 cues moved", "2 texts or effects moved"],
      ["1 cut made ranges", "1 clip added"],
      ["tracks made continuous", "tracking data made continuous"],
      ['"the cue" cut from intro', '"the cue" cut from intro'],
      ["1–3 s cut", "1–3 s cut"],
      ["cut again from 1 to 3 s", "cut again from 1 to 3 s"],
      ["intro moved", "intro moved"],
    ] as const)
      expect(changeWords(was), was).toBe(now);
  });
});
