import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CompositionDetail, NodesAnswer, ProjectsAnswer, Workflow } from "@homestudio/contract/api";
import { loadConfiguration, useConfiguration } from "../src/configuration";
import { loadOrCreateConfig, resolveConfig } from "../src/config";
import { needsLaughModel } from "../src/compositions/transcript";
import { createEngine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer } from "./fixtures";

/**
 * Automated walkthrough verifications covering #633 (three makers on Full) and #641 (single-folder
 * unpacked Comedian & Acme starts) on throwaway stores.
 */
const cleanup: string[] = [];
afterEach(async () => {
  useConfiguration(null);
  for (const d of cleanup.splice(0)) await rm(d, { recursive: true, force: true });
});

describe("three-maker & unpacked configuration walkthroughs (633, 641)", () => {
  it("walks comedian, tutorial maker, and game maker on throwaway stores in Full configuration (633)", async () => {
    const made = await makeProducer();
    cleanup.push(made.project);
    const store = await mkdtemp(path.join(tmpdir(), "hs-walk-full-"));
    cleanup.push(store);

    const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "game-unity");
    const recipe = (name: string) => ({ name, about: name, needs: { ui: false, stage: null }, parameters: [] });
    fake.describe = async () => ({ contract: "1", producer: "game-unity", commit: null, recipes: ["open", "edit", "share"].map(recipe), valueTypes: [] }) as never;
    fake.catalog = async () => ({ contract: "1", producer: "game-unity", commit: null, entries: [] }) as never;
    fake.filmAnswer = async (r) => {
      await mkdir(r.folder, { recursive: true });
      const manifest = { recipe: r.recipe, parameters: r.parameters, commit: "abc", fps: 30, width: 1920, height: 1080, frames: 3, filmedAt: "2026-10-05T12:00:00.000Z" };
      await writeFile(path.join(r.folder, "manifest.json"), JSON.stringify(manifest));
      await writeFile(path.join(r.folder, "data.json"), "[]");
      await writeFile(path.join(r.folder, "clip.mp4"), "clip");
      return { state: "done", folder: r.folder, manifest } as never;
    };

    const config = resolveConfig(
      { port: 80, store, producers: [{ id: "game-unity", adapter: "unity", path: made.project, shotsDir: made.shots }] },
      store,
      { HOMESTUDIO_FFMPEG: "ffmpeg" },
    );
    const engine = await createEngine({ config, adapters: { unity: { create: () => fake } }, commitOf: async () => null });
    const call = (method: "GET" | "POST" | "PUT", url: string, payload?: unknown) =>
      engine.app.inject({ method, url, ...(payload ? { payload: payload as object } : {}), headers: { host: "localhost:80" } });

    try {
      // 1. Comedian walk: show project, composition, comedy brand look, YouTube readiness.
      const comedyKit = JSON.parse(await readFile(path.join(loadConfiguration("comedian").folder, "brand-kits", "comedy.json"), "utf8"));
      expect((await call("PUT", "/api/brands/comedy", comedyKit)).statusCode).toBe(201);
      expect((await call("POST", "/api/projects", { name: "friday-show", kind: "show" })).statusCode).toBe(201);
      expect((await call("POST", "/api/compositions", { name: "friday-opener", title: "Opener", meta: { project: "friday-show" }, shots: [], width: 1080, height: 1920 })).statusCode).toBe(201);
      expect((await call("GET", "/api/brands/comedy")).statusCode).toBe(200);
      expect((await call("POST", "/api/compositions/friday-opener/look", { brand: "comedy" })).statusCode).toBe(200);
      expect((await call("GET", "/api/connections")).json()).toHaveProperty("youtube");

      // 2. Tutorial maker walk: 3 recipes in order -> 3-scene composition -> acme brand look.
      const acmeKit = JSON.parse(await readFile(path.join(loadConfiguration("acme").folder, "brand-kits", "acme.json"), "utf8"));
      expect((await call("PUT", "/api/brands/acme", acmeKit)).statusCode).toBe(201);
      expect((await call("POST", "/api/compositions", { name: "motor-tut", title: "Motor tutorial", producer: "game-unity", meta: { project: "Motor" }, shots: [], width: 1920, height: 1080 })).statusCode).toBe(201);
      for (const r of ["share", "open", "edit"]) {
        expect((await call("POST", "/api/compositions/motor-tut/scenes", { producer: "game-unity", recipe: r })).statusCode).toBe(201);
      }
      const detail = (await call("GET", "/api/compositions/motor-tut")).json() as CompositionDetail;
      expect(detail.shotsInOrder.map((s) => s.slot)).toEqual(["share", "open", "edit"]);
      expect((await call("GET", "/api/brands/acme")).statusCode).toBe(200);
      expect((await call("POST", "/api/compositions/motor-tut/look", { brand: "acme" })).statusCode).toBe(200);

      // 3. Game maker walk: Unity producer health check + game trailer composition.
      expect((await call("POST", "/api/producers/game-unity/check")).statusCode).toBe(200);
      expect((await call("POST", "/api/compositions", { name: "game-trailer", title: "Release trailer", producer: "game-unity", meta: { project: "Trailer" }, shots: [], width: 1920, height: 1080 })).statusCode).toBe(201);
      const projects = ((await call("GET", "/api/projects-list")).json() as ProjectsAnswer).projects.map((p) => p.name);
      expect(projects).toContain("friday-show");
      expect(projects).toContain("Motor");
      expect(projects).toContain("Trailer");
    } finally {
      await engine.close();
    }
  });

  it("walks unpacked Comedian and Acme sibling folders end-to-end (641)", async () => {
    for (const [id, sampleProject, visibleBrand, hiddenBrand] of [
      ["comedian", "sample-show", "comedy", "acme"],
      ["acme", "sample-tutorial", "acme", "comedy"],
    ] as const) {
      const appDir = await mkdtemp(path.join(tmpdir(), `hs-win-${id}-`));
      const storeDir = await mkdtemp(path.join(tmpdir(), `hs-win-store-${id}-`));
      cleanup.push(appDir, storeDir);
      await rm(storeDir, { recursive: true, force: true });

      const shippedCfg = JSON.parse(await readFile(path.join(loadConfiguration(id).folder, "configuration.json"), "utf8")) as Record<string, unknown>;
      await mkdir(path.join(appDir, "configuration", "brand-kits"), { recursive: true });
      await writeFile(path.join(appDir, "configuration", "configuration.json"), JSON.stringify({ ...shippedCfg, fixed: true }));
      await writeFile(
        path.join(appDir, "configuration", "brand-kits", `${visibleBrand}.json`),
        await readFile(path.join(loadConfiguration(id).folder, "brand-kits", `${visibleBrand}.json`), "utf8"),
      );

      const { config, created } = await loadOrCreateConfig({ HOMESTUDIO_STORE: storeDir, HOMESTUDIO_FFMPEG: "ffmpeg" }, appDir);
      expect(created).toBe(true);
      expect(config.configuration?.id).toBe(id);
      expect(config.configuration?.fixed).toBe(true);
      expect(needsLaughModel(config.configuration)).toBe(id === "comedian");

      const engine = await createEngine({ config, adapters: {}, commitOf: async () => null });
      const headers = { host: `127.0.0.1:${config.port}` };
      try {
        const projects = ((await engine.app.inject({ method: "GET", url: "/api/projects-list", headers })).json() as ProjectsAnswer).projects
          .filter((p) => p.name !== null)
          .map((p) => p.name);
        expect(projects).toEqual([sampleProject]);
        expect((await engine.app.inject({ method: "GET", url: `/api/brands/${visibleBrand}`, headers })).statusCode).toBe(200);
        expect((await engine.app.inject({ method: "GET", url: `/api/brands/${hiddenBrand}`, headers })).statusCode).toBe(404);
        const workflows = ((await engine.app.inject({ method: "GET", url: "/api/workflows", headers })).json() as Workflow[]).map((w) => w.id);
        const nodes = ((await engine.app.inject({ method: "GET", url: "/api/nodes", headers })).json() as NodesAnswer).nodes.map((n) => n.id);
        if (id === "acme") {
          expect(workflows).not.toContain("comedian-set");
          expect(nodes).not.toContain("check-joke");
        } else {
          expect(workflows).toContain("comedian-set");
          expect(nodes).toContain("check-joke");
        }
      } finally {
        await engine.close();
      }
    }
  });
});
