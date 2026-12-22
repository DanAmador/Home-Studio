import type { DataColumn } from "@homestudio/contract/api";
import { describe, expect, it } from "vitest";
import { decimate, defaultLanes, frameAt, groupByPrefix, plottable, prefixOf, runsOfTrue, tickStep } from "./track";

const col = (name: string, type: DataColumn["type"] = "number", constant = false): DataColumn => ({
  name, type, min: type === "number" ? 0 : null, max: type === "number" ? 1 : null, constant,
});

describe("plottable", () => {
  it("keeps what changes and is a number or on/off, and drops the clock columns", () => {
    const cols = [col("frame"), col("t"), col("tick"), col("x"), col("up", "boolean"), col("tag", "text"), col("k", "number", true), col("regions", "object")];
    expect(plottable(cols).map((c) => c.name)).toEqual(["x", "up"]);
  });
});

describe("grouping", () => {
  it("takes the leading camelCase word", () => {
    expect(prefixOf("fatDamage")).toBe("fat");
    expect(prefixOf("hiddenToMark")).toBe("hidden");
    expect(prefixOf("heading")).toBe("heading");
    expect(prefixOf("XPos")).toBe("x");
  });

  it("gathers lone columns under 'other'", () => {
    const g = groupByPrefix([col("fatUp"), col("fatDamage"), col("heading"), col("aimX")]);
    expect(g.map((x) => [x.prefix, x.columns.map((c) => c.name)])).toEqual([
      ["fat", ["fatUp", "fatDamage"]],
      ["other", ["heading", "aimX"]],
    ]);
  });
});

describe("defaultLanes", () => {
  it("opens one lane from each body before a second from any", () => {
    const names = ["fatDamage", "fatAcross", "bulkyDamage", "bulkyAcross", "hiddenDamage", "hiddenAcross"];
    expect(defaultLanes(names.map((n) => col(n)), 4)).toEqual(["fatDamage", "bulkyDamage", "hiddenDamage", "fatAcross"]);
  });

  it("stops when the columns run out", () => {
    expect(defaultLanes([col("a"), col("frame")], 6)).toEqual(["a"]);
  });
});

describe("decimate", () => {
  const ramp = (n: number): { frame: number; value: number }[] => Array.from({ length: n }, (_, frame) => ({ frame, value: 0 }));

  it("leaves short tracks alone", () => {
    const p = ramp(10);
    expect(decimate(p, 100)).toBe(p);
  });

  it("keeps a one-frame spike that striding would drop", () => {
    const p = ramp(1000);
    p[503] = { frame: 503, value: 9 };
    const d = decimate(p, 50);
    expect(d.length).toBeLessThanOrEqual(100);
    expect(d.some((x) => x.value === 9 && x.frame === 503)).toBe(true);
  });

  it("keeps points in frame order", () => {
    const p = Array.from({ length: 600 }, (_, frame) => ({ frame, value: Math.sin(frame / 7) }));
    const frames = decimate(p, 40).map((x) => x.frame);
    expect(frames).toEqual([...frames].sort((a, b) => a - b));
  });
});

describe("small helpers", () => {
  it("clamps a video time to a frame of the shot", () => {
    expect(frameAt(0, 30, 300)).toBe(0);
    expect(frameAt(1.0, 30, 300)).toBe(30);
    expect(frameAt(99, 30, 300)).toBe(299);
    expect(frameAt(-1, 30, 300)).toBe(0);
  });

  it("finds the runs where an on/off column is on", () => {
    const v = [0, 1, 1, 0, 0, 1, 1, 1].map((value, frame) => ({ frame, value }));
    expect(runsOfTrue(v)).toEqual([[1, 2], [5, 7]]);
  });

  it("picks round ruler steps", () => {
    expect(tickStep(10)).toBe(2);
    expect(tickStep(3)).toBe(0.5);
    expect(tickStep(600)).toBe(120);
  });
});

describe("rowAt", () => {
  const rows = [0, 1, 2, 5, 6].map((frame) => ({ frame }));
  it("finds a row by its frame, and the nearest when frames are skipped", async () => {
    const { rowAt } = await import("./track");
    expect(rowAt(rows, 2)).toEqual({ frame: 2 });
    expect(rowAt(rows, 4)).toEqual({ frame: 5 });
    expect(rowAt(rows, 99)).toEqual({ frame: 6 });
    expect(rowAt(rows, -3)).toEqual({ frame: 0 });
    expect(rowAt([], 1)).toBeUndefined();
  });
});
