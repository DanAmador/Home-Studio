import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { faster, frameTeller } from "./use-playhead";

describe("frameTeller", () => {
  let frames: (() => void)[] = [];
  beforeEach(() => {
    frames = [];
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => frames.push(f));
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const frame = () => frames.splice(0).forEach((f) => f());

  it("tells the player the first seek at once and the latest of the rest when the frame comes", () => {
    const told: number[] = [];
    const teller = frameTeller(() => ({ seek: (t) => told.push(t) }));
    teller.tell(1);
    teller.tell(2);
    teller.tell(3);
    expect(told).toEqual([1]);
    frame();
    expect(told).toEqual([1, 3]);
    // A frame with nothing waiting tells nothing, and the next seek goes at once again.
    frame();
    teller.tell(4);
    expect(told).toEqual([1, 3, 4]);
  });

  it("tells the waiting seek after a moment when no frame comes (a page in the background)", () => {
    const told: number[] = [];
    const teller = frameTeller(() => ({ seek: (t) => told.push(t) }));
    teller.tell(1);
    teller.tell(2);
    vi.advanceTimersByTime(50);
    expect(told).toEqual([1, 2]);
  });

  it("tells whichever player is showing when it tells, and none before there is one", () => {
    const a: number[] = [];
    let player: { seek: (t: number) => void } | null = null;
    const teller = frameTeller(() => player);
    teller.tell(1);
    player = { seek: (t) => a.push(t) };
    frame();
    teller.tell(2);
    expect(a).toEqual([2]);
  });

  it("lets the page paint before a seek told soon, and tells it at once when flushed", () => {
    const told: number[] = [];
    const teller = frameTeller(() => ({ seek: (t) => told.push(t) }));
    teller.soon(1);
    teller.soon(2);
    expect(teller.hasPending()).toBe(true);
    frame();
    expect(told).toEqual([]);
    vi.advanceTimersByTime(0);
    expect(told).toEqual([2]);
    teller.soon(3);
    teller.flush();
    expect(told).toEqual([2, 3]);
    // Nothing is told twice.
    frame();
    vi.advanceTimersByTime(200);
    expect(told).toEqual([2, 3]);
  });

  it("reports when a newer seek is still waiting for the next frame, and clears it on flush or stop", () => {
    const told: number[] = [];
    const teller = frameTeller(() => ({ seek: (t) => told.push(t) }));
    expect(teller.hasPending()).toBe(false);
    teller.tell(1);
    expect(teller.hasPending()).toBe(false);
    teller.tell(2);
    expect(teller.hasPending()).toBe(true);
    frame();
    expect(teller.hasPending()).toBe(false);
    expect(told).toEqual([1, 2]);
    teller.tell(3);
    expect(teller.hasPending()).toBe(true);
    teller.stop();
    expect(teller.hasPending()).toBe(false);
  });
});

describe("faster", () => {
  it("doubles on each press the same way up to 8, and starts again at 1 the other way", () => {
    expect([0, 1, 2, 4, 8, -4].map((now) => faster(now, 1))).toEqual([1, 2, 4, 8, 8, 1]);
    expect([0, -1, -2, -8, 4].map((now) => faster(now, -1))).toEqual([-1, -2, -4, -8, -1]);
  });
});
