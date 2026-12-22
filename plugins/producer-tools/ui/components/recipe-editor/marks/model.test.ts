import { describe, expect, it } from "vitest";
import type { DataEvent } from "@/components/recipe-editor/hints";
import { isActive, LINGER, newMark, pinSummary, repin, shiftPin, spanOf } from "./model";

const hit: DataEvent = { id: "hit:fat#2", kind: "hit", subject: "fat", nth: 2, of: 2, frame: 100, detail: "+11 damage" };

describe("marks", () => {
  it("cover their frame, their range in either order, or the frames around their event", () => {
    expect(spanOf(newMark("note", { type: "frame", frame: 12 }), [], 300)).toMatchObject({ from: 12, to: 12, orphan: false });
    expect(spanOf(newMark("zoom", { type: "range", from: 40, to: 10 }), [], 300)).toMatchObject({ from: 10, to: 40 });
    expect(spanOf(newMark("zoom", { type: "event", event: "hit:fat#2", before: 6, after: 18 }), [hit], 300)).toMatchObject({ from: 94, to: 118, event: hit });
    expect(spanOf(newMark("zoom", { type: "range", from: 280, to: 400 }), [], 300)).toMatchObject({ to: 299 });
  });

  it("pinned to an event a shot doesn't have, cover nothing in it", () => {
    const span = spanOf(newMark("zoom", { type: "event", event: "hit:fat#3", before: 6, after: 18 }), [hit], 300);
    expect(span.orphan).toBe(true);
    expect(isActive(span, 0)).toBe(false);
  });

  it("on one frame, linger so they can be seen while the clip plays", () => {
    const span = spanOf(newMark("note", { type: "frame", frame: 12 }), [], 300);
    expect(isActive(span, 12 + LINGER)).toBe(true);
    expect(isActive(span, 13 + LINGER)).toBe(false);
  });

  it("can be pinned another way from where they sit, an event pin keeping the event's id", () => {
    const mark = newMark("zoom", { type: "frame", frame: 98 });
    const span = spanOf(mark, [hit], 300);
    expect(repin(mark, "event", span, 0, [hit], 300)).toEqual({ type: "event", event: "hit:fat#2", before: 6, after: 18 });
    expect(repin(mark, "range", span, 0, [hit], 300)).toEqual({ type: "range", from: 98, to: 128 });
    expect(repin(mark, "event", span, 0, [], 300)).toBe(mark.pin);
    expect(pinSummary({ type: "event", event: "hit:fat#2", before: 0, after: 0 }, [hit], { hit: { label: "hit" } })).toBe("hit · fat #2 · f100");
  });

  it("each get their own id", () => {
    expect(newMark("note", { type: "frame", frame: 0 }).id).not.toBe(newMark("note", { type: "frame", frame: 0 }).id);
  });
});

describe("shiftPin", () => {
  it("moves a frame or a whole range, inside the shot, and leaves an event's mark with its event", () => {
    expect(shiftPin({ type: "frame", frame: 10 }, -1, 300)).toEqual({ type: "frame", frame: 9 });
    expect(shiftPin({ type: "frame", frame: 0 }, -10, 300)).toEqual({ type: "frame", frame: 0 });
    expect(shiftPin({ type: "range", from: 40, to: 10 }, 10, 300)).toEqual({ type: "range", from: 20, to: 50 });
    expect(shiftPin({ type: "range", from: 280, to: 295 }, 10, 300)).toEqual({ type: "range", from: 284, to: 299 });
    const event = { type: "event" as const, event: "hit:fat#2", before: 6, after: 18 };
    expect(shiftPin(event, 5, 300)).toBe(event);
  });
});
