import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CatalogResponse, DescribeResponse } from "@homestudio/contract";
import { resolveConfig } from "../src/config";
import { ProducerUnavailable } from "../src/errors";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, UNITY } from "./fixtures";

/** Fastify's `inject` sends `host: localhost:80`, so the engine under test is configured on port 80 to be reached by name. */
const INJECT_PORT = 80;

const DESCRIBE: DescribeResponse = {
  contract: 1,
  producer: "t",
  commit: null,
  recipes: [
    {
      name: "ShootingRange",
      about: "Fires at a row of targets.",
      needs: { ui: false, stage: "Range" },
      parameters: [
        { name: "seconds", about: "How long it films.", type: { kind: "number", min: 1, max: 30 }, default: 2 },
        { name: "weapon", type: { kind: "entry", catalog: "item" } },
      ],
      rules: ["seconds is at least 2 when a weapon is set."],
    },
    { name: "cover", about: "The cover shot.", needs: { ui: true, stage: null }, parameters: [{ name: "size", type: { kind: "size" } }] },
  ],
  valueTypes: [{ name: "weapon", fields: [{ name: "item", type: { kind: "entry", catalog: "item" } }] }],
} as unknown as DescribeResponse;

const entry = (kind: string, id: string, tags: string[] = []) => ({ kind, id, title: id.toUpperCase(), text: null, tags, facts: {}, picture: null });
const CATALOG: CatalogResponse = {
  contract: 1,
  producer: "t",
  commit: null,
  hash: "h",
  kinds: { item: { title: "Items", nameBy: "id" }, card: { title: "Cards", nameBy: "id" } },
  entries: [entry("item", "bat", ["holdable"]), entry("item", "rocket", ["launcher", "blast"]), entry("item", "bomb", ["blast"]), entry("card", "leadcore"), entry("card", "featherweight")],
};

let engine: Engine;
let storeRoot: string;
let shotsRoot: string;
let fake: FakeProducer;
let describes = 0;

beforeAll(async () => {
  const { project, shots } = await makeProducer();
  shotsRoot = shots;
  storeRoot = await makeStore();
  fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  // FakeProducer is the queue's, which never describes; this one answers a recipe and a catalog too.
  Object.assign(fake, { describe: async () => (describes++, DESCRIBE), catalog: async () => CATALOG });
  const config = resolveConfig({ port: INJECT_PORT, store: storeRoot, producers: [{ id: "t", name: "Test", adapter: "fake", path: project }] }, project, {
    HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg",
  });
  engine = await createEngine({ config, adapters: { ...UNITY, fake: { create: () => fake } } });
});

afterAll(() => engine.close());

/** `fetch`, answered by the engine through `inject`, so the SDK's own client drives `/mcp` without a socket. */
const injectFetch: FetchLike = async (url, init) => {
  const res = await engine.app.inject({
    method: (init?.method ?? "GET") as "GET" | "POST" | "DELETE",
    url: new URL(url).pathname,
    headers: Object.fromEntries(new Headers(init?.headers).entries()),
    payload: init?.body as string | undefined,
  });
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, String(value));
  return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers });
};

let client: Client | null = null;
async function connect(): Promise<Client> {
  client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${INJECT_PORT}/mcp`), { fetch: injectFetch }));
  return client;
}
afterEach(async () => {
  await client?.close();
  client = null;
});

/** Calls a tool and parses its JSON answer. */
async function call(name: string, args: Record<string, unknown> = {}) {
  const result = (await (client ?? (await connect())).callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
  const text = result.content[0]!.text;
  return { isError: result.isError ?? false, text, json: JSON.parse(text) };
}

describe("the MCP server", () => {
  it("lists its tools, every one read-only", async () => {
    const { tools } = await (await connect()).listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["brands", "catalog", "check", "check_workflow", "comment_brief", "comments", "composition", "connections", "cuts", "exports", "footage_candidates", "format_needs", "framing", "hear_again", "history", "library", "lines", "mention", "narration_brief", "nodes", "plan_run", "producers", "projects", "read_scene_html", "recipe", "record_status", "recording_tracks", "run_status", "runs", "scene_alternatives", "scene_footage", "script", "script_lines", "shot_brief", "shots", "studio_state", "threads", "timeline", "track_lines", "track_query", "verify_all_report", "voice_words"]);
    for (const tool of tools) expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
    expect(tools.find((t) => t.name === "catalog")!.inputSchema.required).toEqual(["producer"]);
  });

  it("names the producers and their recipes", async () => {
    expect((await call("producers")).json).toEqual([{ id: "t", name: "Test", adapter: "fake" }]);
    expect((await call("recipe", { producer: "t" })).json).toEqual([
      { name: "ShootingRange", about: "Fires at a row of targets.", parameters: ["seconds", "weapon"] },
      { name: "cover", about: "The cover shot.", parameters: ["size"] },
    ]);
  });

  it("gives one recipe in full with the value types, asking the producer once for both reads", async () => {
    const before = describes;
    const { json } = await call("recipe", { producer: "t", name: "ShootingRange" });
    expect(json.recipe).toEqual(DESCRIBE.recipes[0]);
    expect(json.valueTypes).toEqual(DESCRIBE.valueTypes);
    await call("recipe", { producer: "t" });
    // The engine's remembered describe answers the second read.
    expect(describes - before).toBeLessThanOrEqual(1);
  });

  it("says what there is when asked for a producer or recipe there isn't", async () => {
    const noProducer = await call("recipe", { producer: "nope" });
    expect(noProducer.isError).toBe(true);
    expect(noProducer.json).toEqual({ error: "not_found", message: 'No producer "nope". There are: "t".' });
    const noRecipe = await call("recipe", { producer: "t", name: "nope" });
    expect(noRecipe.json.message).toBe('No recipe "nope". There are: "ShootingRange", "cover".');
  });

  it("filters the catalog by kind and by a piece of id, title or tag, up to a limit, with every kind counted", async () => {
    const all = (await call("catalog", { producer: "t" })).json;
    expect(all.kinds).toEqual([
      { kind: "item", title: "Items", nameBy: "id", entries: 3 },
      { kind: "card", title: "Cards", nameBy: "id", entries: 2 },
    ]);
    expect(all.matched).toBe(5);
    expect(all.entries[0]).toEqual({ kind: "item", id: "bat", title: "BAT", text: null, tags: ["holdable"], facts: {} });

    expect((await call("catalog", { producer: "t", kind: "card" })).json.entries.map((e: { id: string }) => e.id)).toEqual(["leadcore", "featherweight"]);
    expect((await call("catalog", { producer: "t", search: "BLAST" })).json.entries.map((e: { id: string }) => e.id)).toEqual(["rocket", "bomb"]);
    expect((await call("catalog", { producer: "t", search: "lead", kind: "item" })).json.matched).toBe(0);

    const limited = (await call("catalog", { producer: "t", kind: "item", limit: 2 })).json;
    expect(limited.matched).toBe(3);
    expect(limited.entries).toHaveLength(2);

    expect((await call("catalog", { producer: "t", kind: "weapon" })).json.message).toBe('No kind "weapon". There are: "item", "card".');
  });

  it("lists a recipe's shots, newest first, with their parameters, experiment, case, review and marks", async () => {
    await engine.app.inject({ method: "PUT", url: "/api/review", payload: { producer: "t", shot: "exp/b", flag: "kept" } });
    const mark = { id: "m1", kind: "note", pin: { type: "frame", frame: 1 }, text: "here", scale: 1, focus: { x: 0.5, y: 0.5 }, rect: { x: 0, y: 0, w: 1, h: 1 }, captionAt: "bottom" };
    await engine.app.inject({ method: "PUT", url: "/api/marks", payload: { producer: "t", shot: "exp/b", marks: [mark] } });

    // The manifests name the recipe by its script path; the recipe's name finds them.
    const { json } = await call("shots", { producer: "t", recipe: "ShootingRange" });
    expect(json.matched).toBe(6);
    expect(json.shots.map((s: { id: string }) => s.id).sort()).toEqual(["alpha", "evil", "exp/a", "exp/b", "short-data", "still-one"]);
    expect(json.shots.find((s: { id: string }) => s.id === "exp/b")).toEqual({
      id: "exp/b",
      filmedAt: "2026-09-30T20:41:53.516Z",
      parameters: { seconds: 2, size: "1920x1080" },
      experiment: "exp",
      case: "b",
      values: { height: 2 },
      review: "kept",
      marks: 1,
      health: [],
    });
    expect((await call("shots", { producer: "t", recipe: "ShootingRange", limit: 2 })).json.shots).toHaveLength(2);
    expect((await call("shots", { producer: "t", recipe: "cover" })).json).toEqual({ recipe: "cover", matched: 0, shots: [] });
  });

  it("summarizes one shot's data track per column and never returns its rows", async () => {
    const { json, text } = await call("shots", { producer: "t", id: "alpha" });
    expect(json.manifest.parameters).toEqual({ seconds: 2, size: "1920x1080" });
    expect(json.marks).toEqual([]);
    expect(json.data.rows).toBe(3);
    const column = (name: string) => json.data.columns.find((c: { name: string }) => c.name === name);
    expect(column("x")).toEqual({ name: "x", type: "number", constant: false, min: 1, max: 3, first: 1, last: 2 });
    expect(column("up")).toEqual({ name: "up", type: "boolean", constant: false, trueShare: 0.667 });
    expect(column("tag")).toEqual({ name: "tag", type: "text", constant: true, first: "a", last: "a" });
    expect(column("regions")).toEqual({ name: "regions", type: "object", constant: true });
    expect(text).not.toContain('"p1"');

    expect((await call("shots", { producer: "t", id: "../secret" })).json.error).toBe("not_found");
  });

  it("tells what a shot did in words: its actions, beats, regions and marks, a mark of its case placed on a newer shot of it", async () => {
    const manifest = (filmedAt: string) => ({
      recipe: "tour", parameters: {}, commit: "abc", fps: 30, width: 1920, height: 1080, frames: 60, filmedAt,
      about: "A tour.", clip: { name: "Pick", title: "Pick a step" },
      beats: [{ name: "open", frame: 0 }],
      actions: [{ frame: 30, do: "click", who: "step:3", words: "Click step 3", region: "step-3" }],
    });
    const rows = Array.from({ length: 60 }, (_, frame) => ({ frame, t: frame / 30, regions: { "step-3": [10, 20, 30, 40] } }));
    for (const [id, at] of [["tour/pick", "2026-10-07T10:00:00.000Z"], ["tour/pick-2", "2026-10-07T11:00:00.000Z"]] as const) {
      await mkdir(path.join(shotsRoot, id), { recursive: true });
      await writeFile(path.join(shotsRoot, id, "manifest.json"), JSON.stringify(manifest(at)));
      await writeFile(path.join(shotsRoot, id, "data.json"), JSON.stringify(rows));
      await writeFile(path.join(shotsRoot, id, "clip.mp4"), "clip");
    }
    const caption = { id: "c1", kind: "caption", pin: { type: "event", event: "action:Click step 3#1", before: 0, after: 15 }, text: "Pick the third step", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom" };
    await engine.app.inject({ method: "PUT", url: "/api/marks", payload: { producer: "t", shot: "tour/pick", marks: [caption] } });

    const { json } = await call("shot_brief", { producer: "t", id: "tour/pick-2" });
    expect(json).toMatchObject({ shot: "tour/pick-2", recipe: "tour", clip: "Pick", copy: { title: "Pick a step", about: "A tour." }, seconds: 2 });
    expect(json.actions).toEqual([{ event: "action:Click step 3#1", frame: 30, at: 1, do: "click", who: "step:3", words: "Click step 3", region: "step-3", box: [10, 20, 30, 40] }]);
    expect(json.beats).toEqual([{ event: "beat:open#1", name: "open", frame: 0, at: 0 }]);
    expect(json.regions).toEqual([{ name: "step-3", from: 0, to: 59, frames: 60 }]);
    expect(json.marks).toEqual([{ id: "c1", kind: "caption", text: "Pick the third step", target: null, on: "Click step 3", from: 1, to: 1.5 }]);
    expect((await call("shot_brief", { producer: "t", id: "nope" })).json.error).toBe("not_found");
  });

  it("lists the compositions when `composition` is given no name", async () => {
    expect(Array.isArray((await call("composition")).json)).toBe(true);
  });

  it("passes check through to the producer, which never films", async () => {
    const problem = { code: "invalid_parameter" as const, parameter: "seconds", message: "Too short." };
    fake.checkAnswer = () => ({ ok: false, problems: [problem] });
    const { isError, json } = await call("check", { producer: "t", recipe: "ShootingRange", parameters: { seconds: 1 } });
    expect(isError).toBe(false);
    expect(json).toEqual({ ok: false, problems: [problem] });
    expect(fake.checks.at(-1)).toEqual({ recipe: "ShootingRange", parameters: { seconds: 1 } });
    expect(fake.films).toEqual([]);
  });

  it("answers a producer's refusal as an error result", async () => {
    fake.checkAnswer = () => Promise.reject(new ProducerUnavailable("busy", "The Editor is in Play."));
    const { isError, json } = await call("check", { producer: "t", recipe: "ShootingRange", parameters: {} });
    expect(isError).toBe(true);
    expect(json).toEqual({ error: "busy", message: "The Editor is in Play." });
  });
});

describe("/mcp over HTTP", () => {
  const post = (headers: Record<string, string>) =>
    engine.app.inject({
      method: "POST",
      url: "/mcp",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...headers },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });

  it("answers plain JSON-RPC with JSON", async () => {
    const res = await post({});
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.json().result.tools).toHaveLength(42);
  });

  it("shows an assistant as connected only when it asks /mcp/assistant", async () => {
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "claude-code", version: "1" } } };
    const headers = { accept: "application/json, text/event-stream", "content-type": "application/json" };
    await engine.app.inject({ method: "POST", url: "/mcp/compose", headers, payload: init });
    expect((await engine.app.inject({ method: "GET", url: "/api/assistants" })).json().seen).toEqual([]);
    const res = await engine.app.inject({ method: "POST", url: "/mcp/assistant", headers, payload: init });
    expect(res.statusCode).toBe(200);
    const view = (await engine.app.inject({ method: "GET", url: "/api/assistants" })).json();
    expect(view.url).toBe("http://localhost:80/mcp/assistant");
    expect(view.seen.map((a: { name: string }) => a.name)).toEqual(["claude-code"]);
  });

  it("gives a compose session the composition write tools on /mcp/compose, and only there", async () => {
    const res = await engine.app.inject({
      method: "POST",
      url: "/mcp/compose",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    const names = (res.json().result.tools as { name: string }[]).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["add_shots", "remove_shot", "set_cue", "edit_cue_element", "remove_cue_element", "set_scene_variables", "add_recipe_scene", "set_clip_copy"]));
    // A cue's own box and words in a format reach the engine rather than being stripped.
    const setCue = (res.json().result.tools as { name: string; inputSchema: { properties: Record<string, { properties?: Record<string, unknown> }> } }[]).find((t) => t.name === "set_cue")!;
    expect(Object.keys(setCue.inputSchema.properties)).toContain("format");
    expect(Object.keys(setCue.inputSchema.properties.cue!.properties!)).toContain("formats");
    const plain = ((await post({})).json().result.tools as { name: string }[]).map((t) => t.name);
    expect(plain).not.toContain("set_cue");
    expect(plain).not.toContain("edit_cue_element");
    expect(plain).not.toContain("add_recipe_scene");
  });

  it("keeps the engine's guard: another Host or a page's Origin is refused", async () => {
    expect((await post({ host: "evil.example:80" })).statusCode).toBe(403);
    expect((await post({ origin: "https://evil.example" })).statusCode).toBe(403);
    // The UI's own page may ask.
    expect((await post({ origin: "http://localhost:4711" })).statusCode).toBe(200);
  });

  it("serves the SDK's client over a real socket, as `claude --mcp-config` reaches it", async () => {
    await engine.app.listen({ host: "127.0.0.1", port: 0 });
    const { port } = engine.app.server.address() as { port: number };
    client = new Client({ name: "socket", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    expect((await call("producers")).json).toEqual([{ id: "t", name: "Test", adapter: "fake" }]);
  });

  it("opens no stream: GET and DELETE are a 405", async () => {
    expect((await engine.app.inject({ method: "GET", url: "/mcp" })).statusCode).toBe(405);
    expect((await engine.app.inject({ method: "DELETE", url: "/mcp" })).statusCode).toBe(405);
  });

  it("keeps /mcp/compose tools/list under 110 KB, descriptions under 600 chars, and a tool map in the first 512 chars of instructions (464)", async () => {
    const headers = { accept: "application/json, text/event-stream", "content-type": "application/json" };
    const init = await engine.app.inject({
      method: "POST",
      url: "/mcp/compose",
      headers,
      payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    });
    const head = (init.json().result.instructions as string).slice(0, 512);
    for (const name of ["producers", "run_status", "track_lines", "cuts", "timeline"]) {
      expect(head, name).toContain(name);
    }

    const listRes = await engine.app.inject({
      method: "POST",
      url: "/mcp/compose",
      headers,
      payload: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    });
    expect(Buffer.byteLength(listRes.body)).toBeLessThan(110 * 1024);
    const tools = listRes.json().result.tools as { name: string; description: string; annotations?: { readOnlyHint?: boolean } }[];
    for (const tool of tools) expect(tool.description.length, tool.name).toBeLessThanOrEqual(600);
    const readRes = await post({});
    for (const tool of readRes.json().result.tools as { name: string; annotations?: { readOnlyHint?: boolean } }[]) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
    }
  });

  it("advertises outputSchema and returns structuredContent for the nine chained tools (465)", async () => {
    const c = await connect();
    const { tools } = await c.listTools();
    const chained = ["runs", "run_status", "plan_run", "nodes", "timeline", "script", "track_lines", "cuts", "library"];
    for (const name of chained) {
      const tool = tools.find((t) => t.name === name);
      expect(tool?.outputSchema, name).toBeDefined();
    }

    const runsRes = (await c.callTool({ name: "runs", arguments: {} })) as { content: { type: string; text: string }[]; structuredContent?: { runs: unknown[] } };
    expect(runsRes.structuredContent).toEqual({ runs: JSON.parse(runsRes.content[0]!.text) });

    const nodesRes = (await c.callTool({ name: "nodes", arguments: {} })) as { content: { type: string; text: string }[]; structuredContent?: { nodes: unknown[] } };
    expect(Array.isArray(nodesRes.structuredContent?.nodes)).toBe(true);

    const libRes = (await c.callTool({ name: "library", arguments: {} })) as { content: { type: string; text: string }[]; structuredContent?: { folders: unknown[] } };
    expect(libRes.structuredContent).toEqual(JSON.parse(libRes.content[0]!.text));
  });
});
