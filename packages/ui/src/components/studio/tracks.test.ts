import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clipKeeper, type TrackClip, whenLanded } from "./tracks";

describe("a dragged edge let go", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("goes at once when no edit was asked for", () => {
    const release = vi.fn();
    whenLanded(undefined, release);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("stays where it was let go until the edit has come back, and a moment after", async () => {
    const release = vi.fn();
    let answer: (d: unknown) => void = () => {};
    whenLanded(new Promise((resolve) => (answer = resolve)), release);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(release).not.toHaveBeenCalled();
    answer({ name: "playtest" });
    await vi.advanceTimersByTimeAsync(100);
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(600);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("goes back at once when the edit failed (run answers null) or threw", async () => {
    const failed = vi.fn();
    whenLanded(Promise.resolve(null), failed);
    const threw = vi.fn();
    whenLanded(Promise.reject(new Error("no")), threw);
    await vi.advanceTimersByTimeAsync(0);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(threw).toHaveBeenCalledTimes(1);
  });
});

describe("the Scenes row's clips kept between renders", () => {
  const made = (seams: number[], choices: number, label = "Round three") => [
    { key: "round3", sig: JSON.stringify([label, 600, 1200]), seams, choices, make: (): TrackClip => ({ key: "round3", label, from: 600, to: 1200, seams, choices }) },
  ];

  it("keeps a clip with the same seams and choices, and the array with it", () => {
    const keep = clipKeeper();
    const first = keep(made([840], 2));
    const again = keep(made([840], 2));
    expect(again).toBe(first);
    expect(again[0]).toBe(first[0]);
  });

  it("makes a new clip when its seams, its choices or the rest of it changed", () => {
    const keep = clipKeeper();
    const first = keep(made([840], 2));
    const moved = keep(made([870], 2));
    expect(moved[0]).not.toBe(first[0]);
    expect(moved[0]!.seams).toEqual([870]);
    expect(keep(made([870], 3))[0]!.choices).toBe(3);
    const renamed = keep(made([870], 3, "Round 3"));
    expect(renamed[0]!.label).toBe("Round 3");
  });
});
