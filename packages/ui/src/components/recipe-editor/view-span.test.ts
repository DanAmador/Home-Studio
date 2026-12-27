import { describe, expect, it } from "vitest";
import { inSpan, spanOn, stillDoes, viewSpanOf, type ViewSpan } from "./timeline";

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

describe("a zoom", () => {
  // Wide open at 40 000 pixels, the wheel turned a step out with the pointer mid-screen.
  const read = { ...viewSpanOf(20_000, 1400, 148), plotW: 40_000 };
  const out = Math.round(40_000 / 1.08);
  const landed = Math.round((20_000 + 626) / 1.08 - 626);

  it("keeps the stretch of the clip that is drawn, on the plot's new width", () => {
    const now = spanOn(read, out);
    expect(now.from / out).toBeCloseTo(read.from / 40_000, 3);
    expect(now.to / out).toBeCloseTo(read.to / 40_000, 3);
    expect(spanOn(read, 40_000)).toBe(read);
    expect(spanOn({ from: 0, to: Infinity, plotW: 0 }, out).to).toBe(Infinity);
  });

  it("draws no other blocks for one step of the wheel, though the scroller lands elsewhere", () => {
    expect(stillDoes(spanOn(read, out), viewSpanOf(landed, 1400, 148), landed, 1400, 148)).toBe(true);
  });

  it("draws others once it has shown more than there is, or far less", () => {
    const third = Math.round((20_000 + 626) / 3 - 626);
    expect(stillDoes(spanOn(read, 13_333), viewSpanOf(third, 1400, 148), third, 1400, 148)).toBe(false);
    const twice = (20_000 + 626) * 2.5 - 626;
    expect(stillDoes(spanOn(read, 100_000), viewSpanOf(twice, 1400, 148), twice, 1400, 148)).toBe(false);
    expect(stillDoes({ from: 0, to: Infinity }, viewSpanOf(0, 1400, 148), 0, 1400, 148)).toBe(false);
  });
});
