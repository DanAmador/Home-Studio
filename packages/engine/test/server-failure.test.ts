import { existsSync } from "node:fs";
import path from "node:path";
import type { FastifyPluginAsync } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../src/config";
import { EventHub, StatusBoard } from "../src/events";
import { createEngine } from "../src/server";
import { makeProducer, makeStore, UNITY } from "./fixtures";

/** Every stop function `watchShots` handed out, to see that each one was called. */
const stops: ReturnType<typeof vi.fn>[] = [];
vi.mock("../src/events", async (importOriginal) => {
  const events = await importOriginal<typeof import("../src/events")>();
  return {
    ...events,
    watchShots: (...args: Parameters<typeof events.watchShots>) => {
      const stop = vi.fn(events.watchShots(...args));
      stops.push(stop);
      return stop;
    },
  };
});

afterEach(() => {
  stops.length = 0;
  vi.restoreAllMocks();
});

const brokenShell: FastifyPluginAsync = async () => {
  throw new Error("The shell's routes are broken.");
};

describe("createEngine when a shell's plugin throws", () => {
  it("rejects with the plugin's error, and closes what it had started", async () => {
    const { project } = await makeProducer();
    const config = resolveConfig({ store: await makeStore(), producers: [{ id: "t", adapter: "unity", path: project }] }, project);
    let closed = false;
    const goodShell: FastifyPluginAsync = async (app) => {
      app.addHook("onClose", async () => void (closed = true));
    };
    const stopBoard = vi.spyOn(StatusBoard.prototype, "stop");
    const closeHub = vi.spyOn(EventHub.prototype, "closeAll");
    const started = vi.spyOn(globalThis, "setInterval");
    const cleared = vi.spyOn(globalThis, "clearInterval");

    await expect(createEngine({ adapters: UNITY, config, routes: [goodShell, brokenShell] })).rejects.toThrow("The shell's routes are broken.");

    expect(stops).toHaveLength(1);
    expect(stops[0]).toHaveBeenCalledTimes(1);
    expect(stopBoard).toHaveBeenCalledTimes(1);
    expect(closeHub).toHaveBeenCalledTimes(1);
    expect(closed).toBe(true);
    // It had claimed the store (made it, a plain folder: no git repo), and let go of it.
    expect(existsSync(path.join(config.store, "compositions"))).toBe(true);
    expect(existsSync(path.join(config.store, ".git"))).toBe(false);
    expect(existsSync(path.join(config.store, "queue", "engine.json"))).toBe(false);
    // The heartbeat is the interval it started; none is left running.
    expect(started).toHaveBeenCalled();
    for (const interval of started.mock.results.map((r) => r.value)) expect(cleared).toHaveBeenCalledWith(interval);
  });

  it("still closes cleanly when nothing throws", async () => {
    const { project } = await makeProducer();
    const engine = await createEngine({ adapters: UNITY, config: resolveConfig({ store: await makeStore(), producers: [{ id: "t", adapter: "unity", path: project }] }, project) });
    await engine.close();
    expect(stops).toHaveLength(1);
    expect(stops[0]).toHaveBeenCalledTimes(1);
  });
});
