import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { UNITY, makeProducer, makeStore } from "./fixtures";

/** The repo's own docs/guide, served by the engine as Settings links it: the pages a person reads are the ones in the folder. */
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const pages = readdirSync(path.join(repo, "docs", "guide")).filter((f) => f.endsWith(".html"));
let engine: Engine;

beforeAll(async () => {
  const made = await makeProducer();
  const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "unity", path: made.project, shotsDir: made.shots }] }, repo, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({ config, adapters: UNITY, commitOf: async () => null });
});
afterAll(() => engine.close());

describe("the user's guide at /guide", () => {
  it("has the four pages and the recipes page, each answering as HTML", async () => {
    for (const name of ["install", "first-run", "troubleshooting", "send-a-log", "writing-recipes"]) expect(pages).toContain(`${name}.html`);
    for (const f of pages) {
      const res = await engine.app.inject({ method: "GET", url: `/guide/${f}` });
      expect(res.statusCode, f).toBe(200);
      expect(res.headers["content-type"]).toMatch(/text\/html/);
    }
    expect((await engine.app.inject({ method: "GET", url: "/guide/" })).body).toContain("Install");
    expect((await engine.app.inject({ method: "GET", url: "/guide/install" })).statusCode).toBe(200);
  });

  it("links only to pages that exist, and never reaches outside its folder", async () => {
    for (const f of pages) {
      const body = (await engine.app.inject({ method: "GET", url: `/guide/${f}` })).body;
      for (const [, href] of body.matchAll(/href="([a-z-]+\.html)"/g)) expect(pages, `${f} → ${href}`).toContain(href);
    }
    expect((await engine.app.inject({ method: "GET", url: "/guide/..%2Fpackage" })).statusCode).toBe(404);
    expect((await engine.app.inject({ method: "GET", url: "/guide/nope" })).statusCode).toBe(404);
  });
});
