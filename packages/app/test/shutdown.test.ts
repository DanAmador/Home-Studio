import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { installShutdown, shutdownSignals } from "../src/main";

/** Wait for microtasks queued by `close().then(...)` to settle. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("clean shutdown on stop signals (778)", () => {
  it("registers SIGBREAK on Windows alongside SIGINT, SIGTERM and SIGHUP", () => {
    expect(shutdownSignals("win32")).toEqual(["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]);
    expect(shutdownSignals("darwin")).toEqual(["SIGINT", "SIGTERM", "SIGHUP"]);
    expect(shutdownSignals("linux")).toEqual(["SIGINT", "SIGTERM", "SIGHUP"]);
  });

  it("runs the same clean shutdown on SIGBREAK as on SIGTERM", async () => {
    for (const signal of ["SIGTERM", "SIGBREAK"] as const) {
      const target = new EventEmitter();
      const close = vi.fn(async () => undefined);
      const exit = vi.fn();
      const uninstall = installShutdown(close, { target: target as unknown as NodeJS.Process, exit, platform: "win32" });
      try {
        // Both signals point at the exact same handler.
        expect(target.listeners("SIGBREAK")).toEqual(target.listeners("SIGTERM"));
        expect(target.listeners(signal)).toHaveLength(1);

        target.emit(signal);
        await flush();

        expect(close).toHaveBeenCalledTimes(1);
        expect(exit).toHaveBeenCalledWith(0);
      } finally {
        uninstall();
      }
      expect(target.listenerCount("SIGTERM")).toBe(0);
      expect(target.listenerCount("SIGBREAK")).toBe(0);
    }
  });

  it("exits 1 when close fails on SIGBREAK, and ignores a second signal while closing", async () => {
    const target = new EventEmitter();
    const close = vi.fn(async () => {
      throw new Error("store failed to close");
    });
    const exit = vi.fn();
    const uninstall = installShutdown(close, { target: target as unknown as NodeJS.Process, exit, platform: "win32" });
    try {
      target.emit("SIGBREAK");
      target.emit("SIGTERM");
      await flush();

      expect(close).toHaveBeenCalledTimes(1);
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      uninstall();
    }
  });
});
