import { describe, expect, it } from "vitest";
import { markIn, markOut, moveEdge, rangeFrames, rangeWords, snapRange } from "./range";

/** The range marked on the timeline: its edges on frames, in order, inside the composition. Pure. */

const FPS = 30;
const D = 30; // a composition 30 s long

describe("a range's edges", () => {
  it("sit on frames, the earlier first, inside the composition", () => {
    expect(snapRange(9.21, 10.46, D, FPS)).toEqual({ start: 9.2, end: 10.467 });
    expect(snapRange(10.46, 9.21, D, FPS)).toEqual({ start: 9.2, end: 10.467 });
    expect(snapRange(-2, 40, D, FPS)).toEqual({ start: 0, end: 30 });
  });

  it("make no range when they share a frame", () => {
    expect(snapRange(5, 5.01, D, FPS)).toBeNull();
    expect(snapRange(31, 35, D, FPS)).toBeNull();
  });

  it("read back on the same frames", () => {
    const r = snapRange(1 / 30, 7 / 30, D, FPS)!;
    expect(rangeFrames(r, FPS)).toEqual({ from: 1, to: 7 });
  });
});

describe("I and O", () => {
  it("mark in and out at the playhead, keeping the other edge", () => {
    expect(markOut(markIn(null, 9.2, D, FPS), 10.5, D, FPS)).toEqual({ start: 9.2, end: 10.5 });
    expect(markIn({ start: 9.2, end: 10.5 }, 8, D, FPS)).toEqual({ start: 8, end: 10.5 });
    expect(markOut({ start: 9.2, end: 10.5 }, 12, D, FPS)).toEqual({ start: 9.2, end: 12 });
  });

  it("run to the composition's end or start when there's no other edge, or it's on the wrong side", () => {
    expect(markIn(null, 9.2, D, FPS)).toEqual({ start: 9.2, end: 30 });
    expect(markOut(null, 10.5, D, FPS)).toEqual({ start: 0, end: 10.5 });
    expect(markIn({ start: 2, end: 4 }, 6, D, FPS)).toEqual({ start: 6, end: 30 });
    expect(markOut({ start: 6, end: 8 }, 4, D, FPS)).toEqual({ start: 0, end: 4 });
    expect(markIn({ start: 2, end: 4 }, 4, D, FPS)).toEqual({ start: 4, end: 30 });
  });

  it("change nothing at the very end (I) or start (O), where no frame would be in it", () => {
    expect(markIn(null, 30, D, FPS)).toBeNull();
    expect(markIn({ start: 2, end: 4 }, 30, D, FPS)).toEqual({ start: 2, end: 4 });
    expect(markOut({ start: 2, end: 4 }, 0, D, FPS)).toEqual({ start: 2, end: 4 });
  });
});

describe("an edge dragged by its handle", () => {
  it("lands on a frame", () => {
    expect(moveEdge({ start: 2, end: 4 }, "start", 1.49, D, FPS)).toEqual({ start: 1.5, end: 4 });
    expect(moveEdge({ start: 2, end: 4 }, "end", 31, D, FPS)).toEqual({ start: 2, end: 30 });
  });

  it("stops a frame short of the other edge", () => {
    expect(moveEdge({ start: 2, end: 4 }, "start", 6, D, FPS)).toEqual({ start: 3.967, end: 4 });
    expect(moveEdge({ start: 2, end: 4 }, "end", 0, D, FPS)).toEqual({ start: 2, end: 2.033 });
  });
});

describe("a range in words", () => {
  it("says how long, then where", () => {
    expect(rangeWords({ start: 9.2, end: 10.467 })).toBe("1.27 s · 9.20–10.47");
  });
});
