import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CompositionDetail } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { outOfScope, parseScope, type ScopeReads, slotsIn } from "../src/scope";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/** An editing session held to one clip (`/mcp/compose?scope=…`): reads open, every write outside it refused. */

describe("a scope", () => {
  it("is read from the URL: a composition, its scenes, maybe a span", () => {
    expect(parseScope("playtest:round1")).toEqual({ composition: "playtest", slots: ["round1"], range: null });
    expect(parseScope("playtest:round1,between@3.9-19.28")).toEqual({ composition: "playtest", slots: ["round1", "between"], range: { start: 3.9, end: 19.28 } });
    for (const bad of ["playtest", "playtest:", "playtest:round1@5-2", ":round1"]) expect(() => parseScope(bad), bad).toThrow(/scope/);
  });

  it("finds every scene an edit names, at any depth", () => {
    expect(slotsIn({ name: "p", slot: "a", edits: [{ slot: "b", id: "x" }, { slot: "a" }], element: { slot: "c" }, slots: ["d"] }).sort()).toEqual(["a", "b", "c", "d"]);
  });

  const reads: ScopeReads = {
    scenes: async () => [
      { slot: "open", start: 0, seconds: 4 },
      { slot: "round1", start: 4, seconds: 10 },
      { slot: "shop", start: 14, seconds: 4 },
    ],
    comment: async (_n, id) => ({ c1: { start: 5, end: 6 }, c2: { start: 15, end: 16 }, c3: { start: 15, end: 16, element: { slot: "round1" } } })[id] ?? null,
    framedSlot: async (_n, src) => (src === "compositions/round1.html" ? "round1" : "shop"),
    next: async (_n, which) => (which === "undo" ? "Composition: playtest, round1 lasts 9 s" : null),
  };
  const scope = parseScope("playtest:round1");
  const check = (tool: string, url: string, args: Record<string, unknown>, made: string[] = []) => outOfScope(scope, { tool, url, args }, reads, new Set(made));

  it("lets through an edit of its own scenes, and refuses another scene's, another composition's or the whole cut's", async () => {
    expect(await check("trim_scene_head", "/api/compositions/:name/scenes/:slot/head", { name: "playtest", slot: "round1", head: 1 })).toBeNull();
    expect(await check("retime_cues", "/api/compositions/:name/elements/times", { name: "playtest", edits: [{ slot: "round1", id: "a", start: 1 }] })).toBeNull();
    expect(await check("edit_scene_html", "/api/compositions/:name/scenes/:slot/html", { name: "playtest", slot: "shop", html: "" })).toMatch(/"shop"/);
    expect(await check("retime_cues", "/api/compositions/:name/elements/times", { name: "playtest", edits: [{ slot: "round1", id: "a" }, { slot: "shop", id: "b" }] })).toMatch(/"shop"/);
    expect(await check("trim_scene_head", "/api/compositions/:name/scenes/:slot/head", { name: "other", slot: "round1", head: 1 })).toMatch(/"other"/);
    expect(await check("set_scene_order", "/api/compositions/:name/order", { name: "playtest", slots: ["round1", "open", "shop"] })).toMatch(/"open"/);
    expect(await check("edit_audio_track", "/api/compositions/:name/audio/tracks/:n", { name: "playtest", n: 1, volume: 0.5 })).toMatch(/whole composition/);
    // Several things at once: every scene and cue its own, and never a sound beside them.
    const del = "/api/compositions/:name/delete";
    expect(await check("delete_items", del, { name: "playtest", slots: ["round1"], texts: [{ slot: "round1", id: "a" }] })).toBeNull();
    expect(await check("delete_items", del, { name: "playtest", slots: ["shop"], texts: [{ slot: "round1", id: "a" }] })).toMatch(/"shop"/);
    expect(await check("delete_items", del, { name: "playtest", slots: ["round1"], sounds: ["music"] })).toMatch(/whole composition/);
    expect(await check("link_sound", "/api/compositions/:name/audio/clips/:id/link", { name: "playtest", id: "music", clip: "round1" })).toMatch(/whole composition/);
    expect(await check("film", "/api/films", { producer: "t", recipe: "r" })).toMatch(/doesn't edit/);
    expect(await check("render", "/api/renders", { composition: "playtest" })).toBeNull();
  });

  it("acts on its own clip's comments, cuts and frames only inside it", async () => {
    expect(await check("answer_comment", "/api/compositions/:name/comments/:id/answers", { name: "playtest", id: "c1", words: "done" })).toBeNull();
    expect(await check("answer_comment", "/api/compositions/:name/comments/:id/answers", { name: "playtest", id: "c2", words: "done" })).toMatch(/c2/);
    expect(await check("resolve_comment", "/api/compositions/:name/comments/:id/resolve", { name: "playtest", id: "c3" })).toBeNull();
    expect(await check("cut_range", "/api/compositions/:name/range/cut", { name: "playtest", start: 5, end: 6 })).toBeNull();
    expect(await check("cut_range", "/api/compositions/:name/range/cut", { name: "playtest", start: 13, end: 15 })).toMatch(/4–14/);
    expect(await check("add_comment", "/api/compositions/:name/comments", { name: "playtest", start: 8, end: 9, words: "x" })).toBeNull();
    expect(await check("set_framing", "/api/compositions/:name/framing", { name: "playtest", src: "compositions/round1.html", index: 0, format: "9x16" })).toBeNull();
    expect(await check("set_framing", "/api/compositions/:name/framing", { name: "playtest", src: "compositions/shop.html", index: 0, format: "9x16" })).toMatch(/shop/);
    // A span of its own narrows what a cut may take.
    const narrow = parseScope("playtest:round1@5-7");
    expect(await outOfScope(narrow, { tool: "cut_range", url: "/api/compositions/:name/range/cut", args: { name: "playtest", start: 8, end: 9 } }, reads, new Set())).toMatch(/5–7/);
  });

  it("undoes only what it made", async () => {
    expect(await check("undo", "/api/compositions/:name/undo", { name: "playtest" })).toMatch(/didn't make/);
    expect(await check("undo", "/api/compositions/:name/undo", { name: "playtest" }, ["Composition: playtest, round1 lasts 9 s"])).toBeNull();
    expect(await check("redo", "/api/compositions/:name/redo", { name: "playtest" }, ["Composition: playtest, round1 lasts 9 s"])).toMatch(/nothing/);
  });
});

describe("a scoped session on /mcp/compose", () => {
  let engine: Engine;

  beforeEach(async () => {
    const made = await makeProducer();
    const dir = path.join(made.shots, "long");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 150 })));
    await writeFile(path.join(dir, "clip.mp4"), "0123456789");
    await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 150 }, (_, frame) => ({ frame }))));
    const store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, {});
    const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
    engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null });
  });
  afterEach(async () => {
    await engine.close();
  });

  const injectFetch: FetchLike = async (url, init) => {
    const u = new URL(url);
    const res = await engine.app.inject({ method: (init?.method ?? "GET") as "GET" | "POST", url: u.pathname + u.search, headers: Object.fromEntries(new Headers(init?.headers).entries()), payload: init?.body as string | undefined });
    const headers = new Headers();
    for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, String(value));
    return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers });
  };
  type Result = { isError?: boolean; content: { text: string }[] };
  const tool = async (scope: string | null, name: string, args: Record<string, unknown>): Promise<Result> => {
    const c = new Client({ name: "test", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:80/mcp/compose${scope ? `?scope=${encodeURIComponent(scope)}` : ""}`), { fetch: injectFetch }));
    try {
      return (await c.callTool({ name, arguments: args })) as Result;
    } finally {
      await c.close();
    }
  };
  const refusal = (r: Result) => (r.isError ? (JSON.parse(r.content[0]!.text) as { error: string; message: string }) : null);

  it("edits its scene, refuses another's, reads everything, and undoes only its own", { timeout: 30_000 }, async () => {
    expect((await engine.app.inject({ method: "POST", url: "/api/compositions", payload: { name: "mix", shots: [{ producer: "t", shot: "long" }, { producer: "t", shot: "long" }] } })).statusCode).toBe(201);
    const d = (await engine.app.inject({ method: "GET", url: "/api/compositions/mix" })).json() as CompositionDetail;
    const [first, second] = d.shotsInOrder.map((s) => s.slot) as [string, string];
    const scope = `mix:${first}`;

    expect(refusal(await tool(scope, "trim_scene_head", { name: "mix", slot: first, head: 0.5 }))).toBeNull();
    const other = refusal(await tool(scope, "trim_scene_head", { name: "mix", slot: second, head: 0.5 }));
    expect(other).toMatchObject({ error: "out_of_scope" });
    expect(other!.message).toContain(`"${second}"`);
    expect(refusal(await tool(scope, "set_scene_order", { name: "mix", slots: [second, first] }))).toMatchObject({ error: "out_of_scope" });
    expect(refusal(await tool(scope, "timeline", { name: "mix" }))).toBeNull();
    expect(refusal(await tool(scope, "composition", { name: "mix" }))).toBeNull();

    // Its own edit it may take back; once the owner has changed another scene, that's what undo would take, so it's refused.
    expect(refusal(await tool(scope, "undo", { name: "mix" }))).toBeNull();
    expect(refusal(await tool(scope, "redo", { name: "mix" }))).toBeNull();
    expect((await engine.app.inject({ method: "PUT", url: `/api/compositions/mix/scenes/${second}/head`, payload: { head: 0.25 } })).statusCode).toBe(200);
    expect(refusal(await tool(scope, "undo", { name: "mix" }))).toMatchObject({ error: "out_of_scope" });

    // Comments: its own clip's, not the other's.
    const pin = async (start: number) => ((await engine.app.inject({ method: "POST", url: "/api/compositions/mix/comments", payload: { start, end: start + 0.5, words: "change this" } })).json() as { comment: { id: string } }).comment.id;
    const mine = await pin(1);
    const theirs = await pin(d.shotsInOrder[1]!.start + 1);
    expect(refusal(await tool(scope, "answer_comment", { name: "mix", id: mine, words: "Done." }))).toBeNull();
    expect(refusal(await tool(scope, "answer_comment", { name: "mix", id: theirs, words: "Done." }))).toMatchObject({ error: "out_of_scope" });

    // The same edit unscoped still lands; a scope that can't be read is refused outright.
    expect(refusal(await tool(null, "trim_scene_head", { name: "mix", slot: second, head: 0.5 }))).toBeNull();
    expect((await engine.app.inject({ method: "POST", url: "/mcp/compose?scope=mix", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} } })).statusCode).toBe(400);
  });
});
