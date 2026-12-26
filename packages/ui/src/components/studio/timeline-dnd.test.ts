import { describe, expect, it } from "vitest";
import type { CollisionDetection } from "@dnd-kit/core";
import { collide, edgeSpeed, landingPlace, MENTION_DROP, type DragData, type DropData } from "./timeline-dnd";

type Args = Parameters<CollisionDetection>[0];

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height });
const box = (id: string, data: DropData, r: ReturnType<typeof rect>) => ({ container: { id, data: { current: data }, disabled: false, node: { current: null }, rect: { current: r } }, r });

/** A drag of `drag` with the pointer at `x, y`, over a timeline row that takes its kind (0–100) and the drawer (200–300). */
function collisions(drag: DragData, x: number, y = 10): string[] {
  const row = box("row", { accepts: drag.type }, rect(0, 0, 100, 40));
  const drawer = box("claude-drawer", { accepts: MENTION_DROP }, rect(200, 0, 100, 400));
  const rects = new Map([row, drawer].map((b) => [b.container.id, b.r]));
  const args = {
    active: { id: "dragged", data: { current: drag }, rect: { current: { initial: null, translated: null } } },
    collisionRect: rect(x - 5, y - 5, 10, 10),
    droppableRects: rects,
    droppableContainers: [row.container, drawer.container],
    pointerCoordinates: { x, y },
  } as unknown as Args;
  return collide(args).map((c) => String(c.id));
}

describe("what a drag is let go over", () => {
  it("a timeline item carrying a mention is the drawer's while the pointer is over it, and its own row's elsewhere", () => {
    const cue: DragData = { type: "cue", mention: { kind: "cue", slot: "twins", id: "c1" } };
    expect(collisions(cue, 250)).toEqual(["claude-drawer"]);
    expect(collisions(cue, 50)).toEqual(["row"]);
  });

  it("one that carries none is never the drawer's", () => {
    const inner: DragData = { type: "inner" };
    expect(collisions(inner, 250)).toEqual([]);
    expect(collisions(inner, 50)).toEqual(["row"]);
  });
});

describe("where a carried clip lands (832)", () => {
  /** Clips end to end, of these lengths. */
  const row = (...lengths: number[]) => {
    let at = 0;
    return lengths.map((n, i) => ({ key: "abcdefgh"[i]!, from: at, to: (at += n) }));
  };
  const held = (...keys: string[]) => new Set(keys);

  it("is beyond every clip whose middle the hand has passed, a very long one as a very short one", () => {
    const clips = row(30, 600, 30, 90);
    const to = (at: number) => landingPlace(clips, held("a"), 0, at);
    expect([15, 100, 329, 330, 640, 645, 5000].map(to)).toEqual([null, null, null, 1, 1, 2, 3]);
    // Back over the long one from the other side: past its middle again, so nothing jumps as it lands under the hand.
    expect([635, 400, 330, 329, 15, -50].map((at) => landingPlace(clips, held("c"), 2, at))).toEqual([null, null, 1, 1, 0, 0]);
  });

  it("goes by the clips that stay when several are held", () => {
    const clips = row(30, 30, 30, 30, 30);
    const both = held("b", "d");
    expect([40, 74, 75, 100, 134, 135].map((at) => landingPlace(clips, both, 1, at))).toEqual([null, null, 2, 2, 2, 4]);
    expect([75, 76, 15].map((at) => landingPlace(clips, both, 3, at))).toEqual([2, null, 0]);
  });

  it("counts a pixel short of a middle as there", () => {
    const clips = row(30, 30);
    expect(landingPlace(clips, held("a"), 0, 44)).toBeNull();
    expect(landingPlace(clips, held("a"), 0, 44, 1)).toBe(1);
  });
});

describe("how fast the timeline scrolls under a carried clip (832)", () => {
  it("faster the nearer a side, fastest at it and past it, not at all in the middle", () => {
    const at = (x: number) => edgeSpeed(x, 1000, 500);
    expect([300, 500, 700].map(at)).toEqual([0, 0, 0]);
    const right = [920, 950, 980, 1000].map(at);
    expect(right).toEqual([...right].sort((a, b) => a - b));
    expect(right[0]).toBeGreaterThan(0);
    expect(at(1300)).toBe(at(1000));
    expect([80, 50, 20, 0, -300].map(at)).toEqual([920, 950, 980, 1000, 1300].map((x) => -at(x)));
  });

  it("not toward a side it was only taken hold of near", () => {
    expect(edgeSpeed(990, 1000, 990)).toBe(0);
    expect(edgeSpeed(980, 1000, 990)).toBe(0);
    expect(edgeSpeed(995, 1000, 990)).toBeGreaterThan(0);
  });
});
