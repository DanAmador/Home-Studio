import { describe, expect, it } from "vitest";
import type { CompositionDetail, CompositionShot } from "@homestudio/contract/api";
import { crumbsOf, groupable, sceneAtTime, sceneLevel, seamsOf, subtreeLeaves } from "./scene-level";

const s = (slot: string, start: number, seconds: number, scenes?: CompositionShot[], title?: string) =>
  ({ slot, start, seconds, elements: [], camera: [], copy: title ? { title } : null, ...(scenes ? { scenes } : {}) }) as unknown as CompositionShot;

/** intro 0–20, round3 20–40 holding round3-a (0–8) and round3-b (8–20), outro 40–45. */
const detailOf = () =>
  ({ name: "cut", seconds: 45, shotsInOrder: [s("intro", 0, 20), s("round3", 20, 20, [s("round3-a", 0, 8), s("round3-b", 8, 12, undefined, "")]), s("outro", 40, 5)] }) as unknown as CompositionDetail;

describe("the level a path names", () => {
  it("is a holder's scenes at absolute starts, and the same object asked again", () => {
    const d = detailOf();
    const level = sceneLevel(d, ["round3"]);
    expect(level.scenes.map((x) => [x.slot, x.start])).toEqual([["round3-a", 20], ["round3-b", 28]]);
    expect(level).toMatchObject({ path: ["round3"], from: 20, to: 40 });
    expect(sceneLevel(d, ["round3"])).toBe(level);
    expect(sceneLevel(d, ["round3", "round3-b", "inset"])).toBe(level);
  });

  it("is the top level for no path, or one that names a leaf", () => {
    const d = detailOf();
    expect(sceneLevel(d, []).scenes).toBe(d.shotsInOrder);
    expect(sceneLevel(d, ["intro"])).toMatchObject({ path: [], holder: null, from: 0, to: 45 });
  });

  it("puts a seam where a holder's scenes meet, in frames of the composition", () => {
    expect(seamsOf(detailOf().shotsInOrder[1]!, 30)).toEqual([840]);
    expect(seamsOf(detailOf().shotsInOrder[0]!, 30)).toEqual([]);
  });

  it("finds the scene of the level at a time", () => {
    const level = sceneLevel(detailOf(), ["round3"]);
    expect(sceneAtTime(level, 30)?.slot).toBe("round3-b");
    expect(sceneAtTime(level, 20)?.slot).toBe("round3-a");
    expect(sceneAtTime(level, 10)).toBeNull();
    expect(sceneAtTime(sceneLevel(detailOf(), []), 45)?.slot).toBe("outro");
  });

  it("groups picked neighbours of the level, in order, two or more", () => {
    const d = detailOf();
    const level = sceneLevel(d, ["round3"]);
    expect(groupable(level, new Set(["round3-b", "round3-a"]))).toEqual(["round3-a", "round3-b"]);
    expect(groupable(level, new Set(["round3-a"]))).toBeNull();
    expect(groupable(sceneLevel(d, []), new Set(["intro", "outro"]))).toBeNull();
    expect(groupable(sceneLevel(d, []), new Set(["intro", "round3-a"]))).toBeNull();
    expect(groupable(sceneLevel(d, []), new Set(["round3", "outro", "intro"]))).toEqual(["intro", "round3", "outro"]);
  });

  it("has the leaves under the level: every one at the top", () => {
    const d = detailOf();
    expect(subtreeLeaves(d, sceneLevel(d, ["round3"])).map((x) => x.slot)).toEqual(["round3-a", "round3-b"]);
    expect(subtreeLeaves(d, sceneLevel(d, [])).map((x) => x.slot)).toEqual(["intro", "round3-a", "round3-b", "outro"]);
  });

  it("names each scene of the path, a leaf too, by its title, else its slot", () => {
    expect(crumbsOf(detailOf(), ["round3", "round3-b"]).map((c) => c.label)).toEqual(["round3", "round3-b"]);
    expect(crumbsOf(detailOf(), ["round3", "round3-b", "inset"]).map((c) => [c.label, c.depth])).toEqual([["round3", 1], ["round3-b", 2]]);
    expect(crumbsOf(detailOf(), ["nope"])).toEqual([]);
    const titled = detailOf();
    titled.shotsInOrder[1] = { ...titled.shotsInOrder[1]!, copy: { title: "Round three" } } as CompositionShot;
    expect(crumbsOf(titled, ["round3"]).map((c) => c.label)).toEqual(["Round three"]);
  });
});
