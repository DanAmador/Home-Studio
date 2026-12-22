import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseEngineEvent, throttled } from "./useEngineEvents";

describe("parseEngineEvent", () => {
  it("reads an event and drops anything else without throwing", () => {
    expect(parseEngineEvent('{"type":"hello"}')).toEqual({ type: "hello" });
    for (const bad of ["", "{", "null", "42", '"x"', "[]", '{"a":1}', undefined, 5]) expect(parseEngineEvent(bad)).toBeUndefined();
  });
});

describe("throttled", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs at once, then once per wait however many calls come", () => {
    const run = vi.fn();
    const call = throttled(run, 2000);
    // A render reporting 4 progress steps a second for a minute: 240 events.
    for (let i = 0; i < 240; i++) {
      call();
      vi.advanceTimersByTime(250);
    }
    // 60 s / 2 s: about 30 reads, against 240.
    expect(run.mock.calls.length).toBeGreaterThanOrEqual(29);
    expect(run.mock.calls.length).toBeLessThanOrEqual(31);
  });

  it("a lone call runs once and nothing follows; a call inside the wait runs at its end", () => {
    const run = vi.fn();
    const call = throttled(run, 1000);
    call();
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(run).toHaveBeenCalledTimes(1);
    call();
    call();
    expect(run).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1000);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("cancel drops the run that waits", () => {
    const run = vi.fn();
    const call = throttled(run, 1000);
    call();
    call();
    call.cancel();
    vi.advanceTimersByTime(5000);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
