import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepListening, reconnectDelay, type StreamLike } from "./events";

/** An EventSource stand-in: the test says when it opens, fails or closes. */
class FakeStream implements StreamLike {
  static made: FakeStream[] = [];
  readyState = 0;
  closed = false;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeStream.made.push(this);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  /** The browser retrying by itself: a dropped connection it will open again. */
  drop() {
    this.readyState = 0;
    this.onerror?.();
  }
  /** A non-200 answer (the dev proxy's 500 while the engine restarts): the browser gives up on it. */
  refuse() {
    this.readyState = 2;
    this.onerror?.();
  }
}

beforeEach(() => {
  FakeStream.made = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("reconnectDelay", () => {
  it("doubles from a second and stops at five, so a restarted engine is found within seconds", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(reconnectDelay)).toEqual([1000, 2000, 4000, 5000, 5000, 5000, 5000]);
  });
});

describe("keepListening", () => {
  const listen = () => {
    const setup = vi.fn();
    const live = vi.fn();
    const stop = keepListening(() => new FakeStream(), setup, live);
    return { setup, live, stop };
  };

  it("opens one stream and sets it up", () => {
    const { setup } = listen();
    expect(FakeStream.made).toHaveLength(1);
    expect(setup).toHaveBeenCalledWith(FakeStream.made[0]);
  });

  it("says it's offline on an error, and leaves a stream the browser is retrying alone", () => {
    const { live } = listen();
    FakeStream.made[0]!.drop();
    expect(live).toHaveBeenLastCalledWith(false);
    vi.advanceTimersByTime(60_000);
    expect(FakeStream.made).toHaveLength(1);
  });

  it("opens a new stream after a second when the browser gave up on one", () => {
    const { setup } = listen();
    FakeStream.made[0]!.refuse();
    expect(FakeStream.made[0]!.closed).toBe(true);
    vi.advanceTimersByTime(999);
    expect(FakeStream.made).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeStream.made).toHaveLength(2);
    expect(setup).toHaveBeenLastCalledWith(FakeStream.made[1]);
  });

  it("waits longer after each refusal, and starts again from a second once one opens", () => {
    listen();
    FakeStream.made[0]!.refuse();
    vi.advanceTimersByTime(1000);
    FakeStream.made[1]!.refuse();
    vi.advanceTimersByTime(1999);
    expect(FakeStream.made).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeStream.made).toHaveLength(3);
    FakeStream.made[2]!.open();
    FakeStream.made[2]!.refuse();
    vi.advanceTimersByTime(1000);
    expect(FakeStream.made).toHaveLength(4);
  });

  it("stops: the stream closes and no new one opens", () => {
    const { stop } = listen();
    FakeStream.made[0]!.refuse();
    stop();
    vi.advanceTimersByTime(60_000);
    expect(FakeStream.made).toHaveLength(1);
    const again = listen();
    again.stop();
    expect(FakeStream.made[1]!.closed).toBe(true);
  });
});
