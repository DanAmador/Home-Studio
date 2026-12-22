import { describe, expect, it } from "vitest";
import { loudestOf, waveformPath } from "./audio-lane";

describe("a waveform", () => {
  it("has a loudest peak that a long file can't make throw", () => {
    // `Math.max(...peaks)` takes its arguments from the stack: a long file's peaks overflow it.
    const long = Array.from({ length: 500_000 }, (_, i) => (i === 123_456 ? 0.9 : 0.1));
    expect(loudestOf(long)).toBe(0.9);
    // A quiet or silent file is drawn against a floor, not stretched to fill the lane.
    expect(loudestOf([0.01, 0.02])).toBe(0.05);
    expect(loudestOf(undefined)).toBe(0.05);
  });

  const file = { perSecond: 10, peaks: Array.from({ length: 100 }, (_, i) => (i % 10) / 10) };

  it("is one path of a bar per two pixels, however many the clip is wide", () => {
    const all = waveformPath(file, 1, 0, 10, 2000, 0, 2000, 10, 1);
    expect(all.match(/M/g)).toHaveLength(2000);
    expect(all.startsWith("M0.7 ")).toBe(true);
  });

  it("is made only for the columns in view", () => {
    const view = waveformPath(file, 1, 0, 10, 20_000, 5_000, 5_400, 10, 1);
    expect(view.match(/M/g)).toHaveLength(400);
    // The first of them is where it would be in the whole: pixel 10 000.
    expect(view.startsWith("M10000.7 ")).toBe(true);
    expect(waveformPath(file, 1, 0, 10, 100, 500, 900, 10, 1)).toBe("");
    // A window running past either end is cut to the clip.
    expect(waveformPath(file, 1, 0, 10, 100, -50, 1000, 10, 1).match(/M/g)).toHaveLength(100);
  });

  it("follows the clip's gain, and reads the file from where the clip starts in it", () => {
    const loud = waveformPath(file, 1, 0, 1, 1, 0, 1, 10, 1);
    const quiet = waveformPath(file, 1, 0, 1, 1, 0, 1, 10, 0.5);
    const height = (d: string) => Number(/v([\d.]+)/.exec(d)![1]);
    expect(height(quiet)).toBeLessThan(height(loud));
    // Seconds 5–6 of the file are peaks 50–60: its loudest there is 0.9.
    expect(height(waveformPath(file, 1, 5, 1, 1, 0, 1, 10, 1))).toBeCloseTo(0.9 * 10 * 2, 5);
  });
});
