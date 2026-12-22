import { describe, expect, it } from "vitest";
import { clipsInOrder, orderAfterMove } from "./scene-order";
import type { TrackClip } from "./tracks";

const clip = (key: string, from: number, to: number): TrackClip => ({ key, label: key, from, to });

describe("orderAfterMove", () => {
  const order = ["a", "b", "c", "d"];
  it("puts one scene at the index it was dropped on", () => {
    expect(orderAfterMove(order, "a", 2, new Set())).toEqual(["b", "c", "a", "d"]);
    expect(orderAfterMove(order, "d", 0, new Set())).toEqual(["d", "a", "b", "c"]);
  });
  it("moves nothing when it's dropped where it was", () => {
    expect(orderAfterMove(order, "b", 1, new Set())).toBeNull();
  });
  it("moves the picked scenes together, in their order, after the one dropped on when going later", () => {
    expect(orderAfterMove(order, "a", 3, new Set(["a", "b"]))).toEqual(["c", "d", "a", "b"]);
    expect(orderAfterMove(order, "d", 0, new Set(["c", "d"]))).toEqual(["c", "d", "a", "b"]);
  });
  it("moves nothing when a picked scene is dropped on another picked one", () => {
    expect(orderAfterMove(order, "a", 1, new Set(["a", "b"]))).toBeNull();
  });
  it("a scene picked alone moves alone", () => {
    expect(orderAfterMove(order, "a", 1, new Set(["a"]))).toEqual(["b", "a", "c", "d"]);
  });
});

describe("clipsInOrder", () => {
  const clips = [clip("a", 0, 30), clip("b", 30, 90), clip("c", 90, 100)];
  it("packs them in the new order from the first start, each as long as it was", () => {
    const shown = clipsInOrder(clips, ["b", "c", "a"]);
    expect(shown.map((c) => [c.key, c.from, c.to])).toEqual([
      ["b", 0, 60],
      ["c", 60, 70],
      ["a", 70, 100],
    ]);
  });
  it("keeps the clips it was given when the order is for other scenes", () => {
    expect(clipsInOrder(clips, ["b", "a"])).toBe(clips);
    expect(clipsInOrder(clips, ["a", "b", "x"])).toBe(clips);
  });
});
