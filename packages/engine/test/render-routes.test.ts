import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, RenderRecord } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import type { Renderer } from "../src/renders";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

describe("deleting a render", () => {
  let engine: Engine;
  let store: string;
  let hold: Promise<void> | null = null;
  const renderer: Renderer = {
    version: "0.8.82",
    render: async (_folder, _entry, output) => {
      await hold;
      await writeFile(output, "mp4");
    },
  };
  const call = (method: "GET" | "POST" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
  const renders = async () => (await call("GET", "/api/renders?composition=first")).json() as RenderRecord[];

  beforeEach(async () => {
    hold = null;
    const made = await makeProducer();
    store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, renderer });
    expect((await call("POST", "/api/compositions", { name: "first", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);
  });
  afterEach(async () => engine.close());

  it("at DELETE /api/renders/:composition/:format/:id removes its folder, and commits nothing", async () => {
    await call("POST", "/api/renders", { composition: "first", label: "gone" });
    await vi.waitFor(async () => expect(((await call("GET", "/api/jobs")).json() as { ended: { state: string }[] }).ended[0]?.state).toBe("done"), { timeout: 5000 });
    const [record] = await renders();
    const folder = path.join(store, "renders", "first", record!.format!, record!.id);
    expect(existsSync(folder)).toBe(true);
    // render.json says the composition's last edit as it was rendered, not a store commit.
    const head = ((await call("GET", "/api/compositions/first")).json() as CompositionDetail).history!.head;
    expect(head).toMatch(/^e-/);
    expect(record!.commits).toMatchObject({ edit: head });
    expect(record!.commits).not.toHaveProperty("store");

    const deleted = await call("DELETE", `/api/renders/first/${record!.format}/${record!.id}`);
    expect(deleted.statusCode).toBe(204);
    expect(existsSync(folder)).toBe(false);
    expect(await renders()).toEqual([]);
    expect(existsSync(path.join(store, ".git"))).toBe(false);
  });

  it("refuses one still rendering (409), and one it doesn't have or whose name climbs out of its folder (404)", async () => {
    let release!: () => void;
    hold = new Promise((resolve) => (release = resolve));
    await call("POST", "/api/renders", { composition: "first", label: "busy" });
    let id = "";
    await vi.waitFor(async () => {
      const job = ((await call("GET", "/api/jobs")).json() as { lanes: { renders: { render: string | null; format: string | null }[] } }).lanes.renders[0];
      expect(job?.render).toBeTruthy();
      id = `${job!.format}/${job!.render}`;
    });
    const busy = await call("DELETE", `/api/renders/first/${id}`);
    expect([busy.statusCode, busy.json().error]).toEqual([409, "conflict"]);
    release();

    for (const url of ["/api/renders/first/16x9/20261005-000000", "/api/renders/first/20261005-000000", "/api/renders/first/..%2F..%2Fcompositions", "/api/renders/..%2Fcompositions/first", "/api/renders/first/..%2F16x9/x"]) {
      const answer = await call("DELETE", url);
      expect([answer.statusCode, answer.json().error], url).toEqual([404, "not_found"]);
    }
    expect(existsSync(path.join(store, "compositions", "first", "composition.json"))).toBe(true);
  });

  it("keeps what asked for it in render.json and Exports (352): the person, Claude by a tool, or a run's item", async () => {
    const run = encodeURIComponent(JSON.stringify({ run: "20261101-120000-finish-ab12", item: "render@cut:x", node: "render@1.3.0", promptHash: "a1b2" }));
    await call("POST", "/api/renders", { composition: "first", label: "by-person" });
    await engine.app.inject({ method: "POST", url: "/api/renders", headers: { "x-homestudio-tool": "render" }, payload: { composition: "first", label: "by-claude" } });
    await engine.app.inject({ method: "POST", url: "/api/renders", headers: { "x-homestudio-tool": "render", "x-homestudio-run": run }, payload: { composition: "first", label: "by-run", run: "20261101-120000-finish-ab12" } });
    await vi.waitFor(async () => expect(((await call("GET", "/api/jobs")).json() as { lanes: { renders: unknown[] } }).lanes.renders).toHaveLength(0), { timeout: 5000 });
    const byLabel = Object.fromEntries((await renders()).map((r) => [r.label, r]));
    expect(byLabel["by-person"]!.madeBy).toMatchObject({ by: "person" });
    expect(byLabel["by-claude"]!.madeBy).toMatchObject({ by: "claude", tool: "render" });
    expect(byLabel["by-run"]!.madeBy).toMatchObject({ by: "run", tool: "render", run: "20261101-120000-finish-ab12", item: "render@cut:x", node: "render@1.3.0", promptHash: "a1b2" });
    const exports = ((await call("GET", "/api/exports?composition=first")).json() as { exports: { label: string; madeBy?: { by: string } }[] }).exports;
    expect(Object.fromEntries(exports.map((e) => [e.label, e.madeBy?.by]))).toEqual({ "by-person": "person", "by-claude": "claude", "by-run": "run" });
  });
});
