import { describe, expect, it } from "vitest";
import type { PlacedLine } from "@/lib/api";
import { isStretch, lineFrames, linePickId, linesOfKind, placedLinesKey } from "./lines";

const line = (id: string, kind: PlacedLine["kind"], at: number, until: number, slot = "s1"): PlacedLine => ({
  id,
  file: "p/shot",
  start: at,
  end: until,
  kind,
  text: `${kind} ${id}`,
  at,
  until,
  slot,
  path: [slot],
});

describe("line lane helpers (574)", () => {
  const sample: PlacedLine[] = [
    line("st0", "step", 0, 3.2, "s1"),
    line("a0", "action", 0.5, 0.7, "s1"),
    line("a1", "action", 1.05, 1.3, "s1"),
    line("s0", "sound", 4.0, 6.5, "s2"),
  ];

  it("filters placed lines by kind", () => {
    expect(linesOfKind(sample, "action").map((l) => l.id)).toEqual(["a0", "a1"]);
    expect(linesOfKind(sample, "step").map((l) => l.id)).toEqual(["st0"]);
    expect(linesOfKind(sample, "sound").map((l) => l.id)).toEqual(["s0"]);
    expect(linesOfKind(sample, "word")).toEqual([]);
  });

  it("treats lines spanning 0.25s or more as stretches and shorter ones as events", () => {
    expect(isStretch(line("a", "action", 1, 1.25))).toBe(true);
    expect(isStretch(line("b", "action", 1.05, 1.3))).toBe(true);
    expect(isStretch(line("c", "action", 1, 1.249))).toBe(false);
    expect(isStretch(line("d", "action", 1, 1))).toBe(false);
  });

  it("produces sorted, deduplicated frames for both ends of every line", () => {
    const frames = lineFrames([line("a", "step", 2, 4), line("b", "action", 0, 2), line("c", "action", 1, 1)], 30);
    expect(frames).toEqual([0, 30, 60, 120]);
    expect(lineFrames([], 30)).toEqual([]);
  });

  it("builds unique per-slot item pick ids and shared query keys", () => {
    expect(linePickId(line("a0", "action", 0, 1, "clip-2"))).toBe("clip-2:a0");
    expect(placedLinesKey("demo", "abc123")).toEqual(["placed-lines", "demo", "abc123"]);
    expect(placedLinesKey("demo", undefined)).toEqual(["placed-lines", "demo", null]);
  });
});
