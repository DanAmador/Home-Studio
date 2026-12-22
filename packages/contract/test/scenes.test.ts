import { describe, expect, it } from "vitest";
import type { CompositionShot } from "../src/api";
import { findScene, leavesOf, levelOf, placedLeaves, placedScenes, sceneOf, slotsOf } from "../src/scenes";

const s = (slot: string, start: number, seconds: number, scenes?: CompositionShot[]) => ({ slot, start, seconds, ...(scenes ? { scenes } : {}) }) as CompositionShot;
const top = [s("a", 0, 4), s("g", 4, 6, [s("g1", 0, 2), s("h", 2, 4, [s("h1", 0, 1), s("h2", 1, 3)])]), s("z", 10, 2)];

describe("scenes made of scenes", () => {
  it("places leaves at absolute starts with their path", () => {
    expect(placedLeaves(top).map((x) => [x.slot, x.start, x.path ?? []])).toEqual([["a", 0, []], ["g1", 4, ["g"]], ["h1", 6, ["g", "h"]], ["h2", 7, ["g", "h"]], ["z", 10, []]]);
    const flat = [s("a", 0, 4), s("b", 4, 2)];
    expect(placedLeaves(flat)).toBe(flat);
    expect(placedScenes(top)).toBe(placedScenes(top));
  });

  it("places every scene, a holder before its scenes", () => {
    expect(placedScenes(top).map((x) => [x.slot, x.start])).toEqual([["a", 0], ["g", 4], ["g1", 4], ["h", 6], ["h1", 6], ["h2", 7], ["z", 10]]);
    expect(sceneOf(top, "h")).toMatchObject({ start: 6, seconds: 4, path: ["g"] });
    expect(sceneOf(top, "nope")).toBeUndefined();
    expect(top[1]!.scenes![1]!.start).toBe(2);
  });

  it("finds a scene at any depth with its live siblings", () => {
    const f = findScene(top, "h2")!;
    expect([f.index, f.path]).toEqual([1, ["g", "h"]]);
    expect(f.siblings).toBe(top[1]!.scenes![1]!.scenes);
    expect(findScene(top, "a")).toMatchObject({ index: 0, path: [], siblings: top });
    expect(findScene(top, "nope")).toBeNull();
    expect(leavesOf(top).map((l) => [l.scene.slot, l.path])).toEqual([["a", []], ["g1", ["g"]], ["h1", ["g", "h"]], ["h2", ["g", "h"]], ["z", []]]);
  });

  it("reads the level an in= path names", () => {
    expect(levelOf(top, ["g", "h", "h2", "inset"])).toMatchObject({ path: ["g", "h"], from: 6, to: 10 });
    expect(levelOf(top, ["g", "h"]).scenes.map((x) => [x.slot, x.start])).toEqual([["h1", 6], ["h2", 7]]);
    expect(levelOf(top, ["a", "x"])).toMatchObject({ path: [], holder: null, from: 0, to: 12 });
    expect(levelOf(top, ["g"]).holder).toMatchObject({ slot: "g", start: 4 });
    expect(slotsOf(top)).toEqual(["a", "g", "g1", "h", "h1", "h2", "z"]);
  });
});
