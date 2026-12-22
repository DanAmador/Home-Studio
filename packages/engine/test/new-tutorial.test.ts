import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let engine: Engine;
let shots: string;
let fake: FakeProducer;
const call = (method: "GET" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, ...(payload ? { payload: payload as object } : {}), headers: { host: "localhost:80" } });

beforeEach(async () => {
  const made = await makeProducer();
  shots = made.shots;
  const store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null });
  const recipe = (name: string) => ({ name, about: name, needs: { ui: false, stage: null }, parameters: [{ name: "seconds", type: { kind: "number" } }] });
  fake.describe = async () => ({ contract: "1", producer: "t", commit: null, recipes: ["open", "edit", "share"].map(recipe), valueTypes: [] }) as never;
  fake.catalog = async () => ({ contract: "1", producer: "t", commit: null, entries: [] }) as never;
  fake.filmAnswer = async (r) => {
    await mkdir(r.folder, { recursive: true });
    const manifest = { recipe: r.recipe, parameters: r.parameters, commit: "def", fps: 30, width: 1920, height: 1080, frames: 3, filmedAt: "2026-10-05T12:00:00.000Z" };
    await writeFile(path.join(r.folder, "manifest.json"), JSON.stringify(manifest));
    await writeFile(path.join(r.folder, "data.json"), "[]");
    await writeFile(path.join(r.folder, "clip.mp4"), "clip");
    return { state: "done", folder: r.folder, manifest } as never;
  };
});
afterEach(async () => engine.close());

describe("a tutorial made of recipes (617)", () => {
  it("makes a composition of three scenes in the order picked, in its project and under the producer, that plays once the films land", async () => {
    // The calls lib/tutorial.ts makes, in its order: an empty composition, then one scene per recipe.
    const made = await call("POST", "/api/compositions", { name: "motor", title: "Motor", producer: "t", meta: { project: "Motor" }, shots: [], width: 1920, height: 1080 });
    expect(made.statusCode).toBe(201);
    for (const recipe of ["share", "open", "edit"]) expect((await call("POST", "/api/compositions/motor/scenes", { producer: "t", recipe })).statusCode).toBe(201);

    const queued = ((await call("GET", "/api/compositions/motor")).json() as CompositionDetail);
    expect(queued.shotsInOrder.map((s) => s.slot)).toEqual(["share", "open", "edit"]);
    expect(queued.meta).toMatchObject({ project: "Motor", producer: "t" });

    // Each scene plays its own film once it lands.
    await vi.waitFor(async () => {
      const now = (await call("GET", "/api/compositions/motor")).json() as CompositionDetail;
      expect(now.shotsInOrder.map((s) => s.shot)).toEqual(["motor-share/share", "motor-open/open", "motor-edit/edit"]);
    }, { timeout: 30_000 });
    for (const [exp, slot] of [["motor-share", "share"], ["motor-open", "open"], ["motor-edit", "edit"]]) expect(existsSync(path.join(shots, exp!, slot!, "clip.mp4"))).toBe(true);
    expect(fake.films.map((f) => f.recipe).sort()).toEqual(["edit", "open", "share"]);
  });
});
