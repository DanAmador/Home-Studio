import { describe, expect, it } from "vitest";
import { inSpan, viewSpanOf, type ViewSpan } from "./timeline";

const axis = (px: number) => ({ x: (f: number) => f * px });

describe("viewSpanOf", () => {
  it("is a screen either side of what's on screen, in steps of half a screen", () => {
    // 1400 wide with a 148 gutter: 1252 px of plot on screen, a margin of that either side, steps of 700.
    expect(viewSpanOf(0, 1400, 148)).toEqual({ from: 0, to: 2800 });
    expect(viewSpanOf(5000, 1400, 148)).toEqual({ from: 3500, to: 7700 });
  });

  it("stays the same object-for-object while the scroller moves inside a step", () => {
    const a = viewSpanOf(5000, 1400, 148);
    const b = viewSpanOf(5100, 1400, 148);
    expect(b).toEqual(a);
  });

  it("never starts before the plot", () => {
    expect(viewSpanOf(100, 1400, 148).from).toBe(0);
  });
});

describe("inSpan", () => {
  const span: ViewSpan = { from: 1000, to: 2000 };
  it("holds what overlaps the span, a few pixels of slack at its edges", () => {
    expect(inSpan(axis(2), span, 600, 700)).toBe(true);
    expect(inSpan(axis(2), span, 400, 500)).toBe(true);
    expect(inSpan(axis(2), span, 1010, 1020)).toBe(false);
    expect(inSpan(axis(2), span, 0, 100)).toBe(false);
    expect(inSpan(axis(2), span, 0, 2000)).toBe(true);
  });
});
