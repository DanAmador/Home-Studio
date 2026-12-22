import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, SceneData } from "@homestudio/contract/api";
import type { Compositions } from "../src/compositions/compositions";
import { registerCompositions } from "../src/compositions/routes";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A scene's data in two parts (scene-length.ts): `?slim=1` is everything but its rows, with their count
 * and the regions they measure, and `/data/rows` its rows by column, all of them or the ones named.
 */

let engine: Engine;
let project: string;

beforeEach(async () => {
  const made = await makeProducer();
  project = made.project;
  const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, {
    HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg",
  });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const make = async (name = "first", shots = ["alpha", "exp/a"]) => {
  const res = await call("POST", "/api/compositions", { name, shots: shots.map((shot) => ({ producer: "t", shot })) });
  expect(res.statusCode).toBe(201);
  return res.json() as CompositionDetail;
};

describe("a scene's data in two parts", () => {
  it("answers all but the rows when asked for slim, and the rows by column", async () => {
    await make();
    const url = "/api/compositions/first/scenes/alpha/data";
    const full = (await call("GET", url)).json() as SceneData;
    const slim = (await call("GET", `${url}?slim=1`)).json() as Record<string, unknown>;
    const { rows, ...rest } = full;
    expect(slim).toMatchObject(rest);
    expect(slim.rows).toBeUndefined();
    expect(slim.rowCount).toBe(rows.length);
    const measured = new Set<string>();
    for (const r of rows) for (const n of Object.keys((r.regions as Record<string, unknown> | undefined) ?? {})) measured.add(n);
    expect(slim.regions).toEqual([...measured]);

    const all = (await call("GET", `${url}/rows`)).json() as { rowCount: number; frames: number[]; columns: Record<string, unknown[]> };
    expect(all.rowCount).toBe(rows.length);
    expect(all.frames).toEqual(rows.map((r) => r.frame));
    for (const c of full.columns.filter((c) => c.name !== "frame")) expect(all.columns[c.name]).toEqual(rows.map((r) => r[c.name] ?? null));
  });

  it("answers only the named columns, and none for an empty list", async () => {
    await make();
    const url = "/api/compositions/first/scenes/alpha/data";
    const full = (await call("GET", url)).json() as SceneData;
    const name = full.columns.find((c) => c.name !== "frame")?.name;
    if (!name) return;
    const some = (await call("GET", `${url}/rows?columns=${encodeURIComponent(name)},nope`)).json() as { frames: number[]; columns: Record<string, unknown[]> };
    expect(Object.keys(some.columns)).toEqual([name, "nope"]);
    expect(some.columns[name]).toEqual(full.rows.map((r) => r[name] ?? null));
    expect(some.columns.nope!.every((v) => v === null)).toBe(true);
    const none = (await call("GET", `${url}/rows?columns=`)).json() as { frames: number[]; columns: Record<string, unknown[]> };
    expect(none.columns).toEqual({});
    expect(none.frames).toHaveLength(full.rows.length);
  });

  it("keeps only which keys an object column sets, when asked for presence", async () => {
    await make();
    const url = "/api/compositions/first/scenes/alpha/data";
    const full = (await call("GET", url)).json() as SceneData;
    const object = full.columns.find((c) => c.type === "object")?.name;
    if (!object) return;
    const kept = (await call("GET", `${url}/rows?columns=${object}&presence=1`)).json() as { columns: Record<string, Record<string, unknown>[]> };
    expect(kept.columns[object]).toEqual(full.rows.map((r) => Object.fromEntries(Object.entries((r[object] as Record<string, unknown>) ?? {}).filter(([, v]) => v != null).map(([k]) => [k, 1]))));
    const plain = (await call("GET", `${url}/rows?columns=${object}`)).json() as { columns: Record<string, unknown[]> };
    expect(plain.columns[object]).toEqual(full.rows.map((r) => r[object] ?? null));
  });

  it("refuses a scene there isn't", async () => {
    await make();
    for (const url of ["/api/compositions/first/scenes/nope/data?slim=1", "/api/compositions/first/scenes/nope/data/rows"]) {
      const res = await call("GET", url);
      expect(res.statusCode, res.body).toBe(404);
    }
  });
});
