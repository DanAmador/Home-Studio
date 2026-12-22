import { describe, expect, it } from "vitest";
import type { CollisionDetection } from "@dnd-kit/core";
import { collide, MENTION_DROP, type DragData, type DropData } from "./timeline-dnd";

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
