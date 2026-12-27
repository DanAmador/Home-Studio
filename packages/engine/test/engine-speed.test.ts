import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { FILMS_WAIT } from "../src/compositions/runtime";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * What the engine keeps instead of doing again: HyperFrames' runtime served from here (so the player never asks a
 * CDN for it).
 */

describe("the player document", () => {
  let engine: Engine;

  beforeEach(async () => {
    const made = await makeProducer();
    const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
  });

  afterEach(async () => {
    await engine.close();
  });

  it("loads HyperFrames' runtime from the engine, first, and serves it for good", async () => {
    const made = await engine.app.inject({ method: "POST", url: "/api/compositions", payload: { name: "first", shots: [{ producer: "t", shot: "alpha" }] } as never });
    expect(made.statusCode, made.body).toBe(201);
    expect((made.json() as CompositionDetail).name).toBe("first");
    const page = (await engine.app.inject({ method: "GET", url: "/api/compositions/first/files/index.html" })).body;
    const tag = /<head[^>]*><script>window\.__timelines = window\.__timelines \|\| \{\};<\/script><script src="(\/api\/runtime\/hyperframes-core-[\d.]+\.js)"><\/script>/.exec(page.replace(FILMS_WAIT, ""));
    expect(tag, page.slice(0, 400)).not.toBeNull();
    expect(page).not.toContain("jsdelivr");
    const runtime = await engine.app.inject({ method: "GET", url: tag![1]! });
    expect(runtime.statusCode).toBe(200);
    expect(runtime.headers["content-type"]).toContain("javascript");
    expect(runtime.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(runtime.body.length).toBeGreaterThan(100_000);
    const packed = await engine.app.inject({ method: "GET", url: tag![1]!, headers: { "accept-encoding": "gzip" } });
    expect(packed.headers["content-encoding"]).toBe("gzip");
    expect(packed.rawPayload.length).toBeLessThan(runtime.rawPayload.length / 2);
    expect((await engine.app.inject({ method: "GET", url: "/api/runtime/hyperframes-core-0.0.0.js" })).statusCode).toBe(404);
  });
});
