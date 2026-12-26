import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ToolsView } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { ONLY_A_PERSON } from "../src/parity";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, UNITY } from "./fixtures";

/**
 * What Claude can do, as a page reads it (859): `GET /api/tools` names the same tools an MCP client lists, says of each what it does
 * and whether Undo takes it back, and says what only a person can do. The answer is kept as the page tests' fixture; after a tool is
 * added or renamed, write it again with
 * `UPDATE_TOOLS=1 pnpm --filter @homestudio/engine exec vitest run tools-route`.
 */
const FIXTURE = path.join(import.meta.dirname, "../../ui/src/views/fixtures/engine-tools.json");

let engine: Engine;
let view: ToolsView;

beforeAll(async () => {
  const { project } = await makeProducer();
  const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", name: "Test", adapter: "fake", path: project }] }, project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  engine = await createEngine({ config, adapters: { ...UNITY, fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } } });
  const res = await engine.app.inject({ url: "/api/tools" });
  expect(res.statusCode, res.body).toBe(200);
  view = res.json();
});

afterAll(() => engine.close());

const tool = (name: string) => view.tools.find((t) => t.name === name);

/** The tools a real MCP client lists on `/mcp/compose`, answered through `inject`. */
async function listed() {
  const client = new Client({ name: "test", version: "0" });
  const fetch = async (url: string | URL, init?: RequestInit) => {
    const res = await engine.app.inject({ method: (init?.method ?? "GET") as "GET" | "POST", url: new URL(url).pathname, headers: Object.fromEntries(new Headers(init?.headers).entries()), payload: init?.body as string | undefined });
    return new Response(res.statusCode === 202 ? null : res.body, { status: res.statusCode, headers: { "content-type": String(res.headers["content-type"] ?? "application/json") } });
  };
  await client.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:80/mcp/compose"), { fetch }));
  try {
    return (await client.listTools()).tools;
  } finally {
    await client.close();
  }
}

describe("GET /api/tools", () => {
  it("names the tools an MCP client lists, each with a title, a group and what it does as the client is told", async () => {
    const tools = await listed();
    expect(tools.length).toBeGreaterThan(150);
    expect(view.tools.map((t) => t.name).sort()).toEqual(tools.map((t) => t.name).sort());
    const groups = new Set(view.groups.map((g) => g.id));
    for (const t of view.tools) {
      expect(t.title.trim(), t.name).toMatch(/^[A-Z]/);
      expect(t.title, t.name).not.toContain("_");
      expect(groups, t.name).toContain(t.group);
      const told = tools.find((x) => x.name === t.name)!.annotations!;
      expect(t.does, t.name).toBe(told.readOnlyHint ? "reads" : told.destructiveHint ? "deletes" : "changes");
    }
    expect([...groups].filter((g) => !view.tools.some((t) => t.group === g))).toEqual([]);
  });

  it("lists each group's tools as a session that loads only that group gets them", async () => {
    for (const { id } of view.groups) {
      const res = await engine.app.inject({ method: "POST", url: `/mcp/compose?tools=${id}`, headers: { accept: "application/json, text/event-stream" }, payload: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
      const names = (res.json() as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name).sort();
      expect(view.tools.filter((t) => t.group === id).map((t) => t.name).sort(), id).toEqual(names);
    }
  });

  it("says Undo takes back an edit, and not a read, a film, a render or what goes to YouTube", () => {
    for (const name of ["set_cue", "remove_shot", "cut_range", "add_comment", "set_cut_state", "edit_tracks"]) expect(tool(name), name).toMatchObject({ undo: true });
    for (const name of ["timeline", "composition", "film", "refilm", "render", "render_cut", "send_to_youtube", "copy_composition", "plan_shots", "cancel_render", "undo"]) expect(tool(name), name).toMatchObject({ undo: false });
    expect(view.tools.filter((t) => t.does === "reads" && t.undo)).toEqual([]);
  });

  it("agrees with what each tool tells Claude about Undo", () => {
    const kept = /One change( of the source,( which)?)? Undo takes back\./;
    const says = engine.operations.tools(true).filter((t) => kept.test(t.description));
    // Descriptions are cut short for a session, so only some still end with it.
    expect(says.length).toBeGreaterThan(5);
    expect(says.filter((t) => !t.undo).map((t) => t.name)).toEqual([]);
  });

  it("says what only a person can do, in plain words", () => {
    expect(view.onlyYou[0]!.why).toContain(ONLY_A_PERSON);
    expect(view.onlyYou.length).toBeGreaterThan(10);
    for (const { what, why } of view.onlyYou) expect(`${what} ${why}`).not.toMatch(/\d|\/api|`|#/);
  });

  it("is the page tests' fixture, as it is now", () => {
    if (process.env.UPDATE_TOOLS) writeFileSync(FIXTURE, `${JSON.stringify(view, null, 2)}\n`);
    expect(JSON.parse(readFileSync(FIXTURE, "utf8")), "Out of date: UPDATE_TOOLS=1 pnpm --filter @homestudio/engine exec vitest run tools-route").toEqual(view);
  });
});

describe("what an assistant may approve", () => {
  it("is said the same to every session and on the tool that marks a cut", async () => {
    const res = await engine.app.inject({ method: "POST", url: "/mcp/compose", headers: { accept: "application/json, text/event-stream" }, payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } } });
    expect((res.json() as { result: { instructions: string } }).result.instructions).toContain(ONLY_A_PERSON);
    expect((await listed()).find((t) => t.name === "set_cut_state")!.description).toContain(ONLY_A_PERSON);
  });
});
