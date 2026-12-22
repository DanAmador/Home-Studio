import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { Comment, CommentsAnswer, CompositionDetail } from "@homestudio/contract/api";
import type { EditEntry } from "../src/compositions/edits";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Comments (HomeStudio#113): what needs changing, pinned to a span of a composition, kept in its folder
 * so a change Undo takes back, written by the owner or Claude, answered, resolved; an edit made for one says
 * which in the composition's edit log (`answers`), and the comment says which edits answered it. Tested at the routes and the MCP tools an agent
 * works through them with.
 */

let engine: Engine;

beforeEach(async () => {
  const made = await makeProducer();
  const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
  const made2 = await call("POST", "/api/compositions", { name: "cut", shots: [{ producer: "t", shot: "alpha" }, { producer: "t", shot: "exp/a" }] });
  expect(made2.statusCode, made2.body).toBe(201);
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });

const injectFetch: FetchLike = async (url, init) => {
  const res = await engine.app.inject({ method: (init?.method ?? "GET") as "GET" | "POST", url: new URL(url).pathname, headers: Object.fromEntries(new Headers(init?.headers).entries()), payload: init?.body as string | undefined });
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, String(value));
  return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers });
};
type Result = { isError?: boolean; content: { text: string }[] };
async function tool(name: string, args: Record<string, unknown>, write = true): Promise<Result> {
  const c = new Client({ name: "test", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:80/mcp${write ? "/compose" : ""}`), { fetch: injectFetch }));
  try {
    return (await c.callTool({ name, arguments: args })) as Result;
  } finally {
    await c.close();
  }
}
async function ok<T = CommentsAnswer>(name: string, args: Record<string, unknown>, write = true): Promise<T> {
  const result = await tool(name, args, write);
  expect(result.isError ?? false, result.content[0]?.text).toBe(false);
  return JSON.parse(result.content[0]!.text) as T;
}

const pin = async (words: string, start: number, extra: Record<string, unknown> = {}) => {
  const res = await call("POST", "/api/compositions/cut/comments", { start, end: start + 1, words, ...extra });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as CommentsAnswer;
};
const listed = async (state = "all") => ((await call("GET", `/api/compositions/cut/comments?state=${state}`)).json() as CommentsAnswer).comments;

describe("a comment", () => {
  it("is pinned by the owner to a span, open, with its box, and each one a change Undo takes back", async () => {
    const made = await pin("The title is too small", 0.5, { box: { x: 0.1, y: 0.2, w: 0.5, h: 0.3 } });
    expect(made.comment).toMatchObject({ id: "c1", start: 0.5, end: 1.5, words: "The title is too small", who: "owner", state: "open", box: { x: 0.1, y: 0.2, w: 0.5, h: 0.3 }, thread: [], answeredBy: [] });
    const second = await pin("Cut this pause", 3);
    expect(second.comment!.id).toBe("c2");
    expect((await listed()).map((c) => c.id)).toEqual(["c1", "c2"]);
    // A change of the composition's: Undo takes the last one back.
    const undone = await call("POST", "/api/compositions/cut/undo");
    expect(undone.statusCode, undone.body).toBe(200);
    expect((await listed()).map((c) => c.id)).toEqual(["c1"]);
  });

  it("is refused when its span runs backwards, its box leaves the picture, or the composition isn't there", async () => {
    expect((await call("POST", "/api/compositions/cut/comments", { start: 2, end: 1, words: "x" })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/cut/comments", { start: 1, words: "x", box: { x: 0.8, y: 0, w: 0.5, h: 1 } })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/cut/comments", { start: 1, words: "" })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/nope/comments", { start: 1, words: "x" })).statusCode).toBe(404);
    expect((await call("POST", "/api/compositions/cut/comments/c9/resolve", {})).statusCode).toBe(404);
  });

  it("is changed by the owner (its words, its span, its box) and taken away", async () => {
    await pin("Fix", 1);
    const edited = await call("PATCH", "/api/compositions/cut/comments/c1", { words: "Fix the colour", start: 1.5, end: 2.5, box: { x: 0, y: 0, w: 1, h: 0.5 } });
    expect((edited.json() as CommentsAnswer).comment).toMatchObject({ words: "Fix the colour", start: 1.5, end: 2.5, box: { x: 0, y: 0, w: 1, h: 0.5 } });
    expect((edited.json() as CommentsAnswer).comment!.editedAt).toEqual(expect.any(String));
    const unboxed = await call("PATCH", "/api/compositions/cut/comments/c1", { box: null });
    expect((unboxed.json() as CommentsAnswer).comment!.box).toBeUndefined();
    const gone = await call("DELETE", "/api/compositions/cut/comments/c1");
    expect((gone.json() as CommentsAnswer).comments).toEqual([]);
  });
});

describe("working through comments as Claude", () => {
  it("lists the open ones, adds one of its own, answers one, and resolves and reopens", async () => {
    await pin("Slow the first scene", 0.5);
    await pin("Add a caption", 6);
    const open = await ok<CommentsAnswer>("comments", { name: "cut", state: "open" }, false);
    expect(open.comments.map((c) => c.words)).toEqual(["Slow the first scene", "Add a caption"]);

    const added = await ok("add_comment", { name: "cut", start: 7, end: 8, words: "The end card is missing" });
    expect(added.comment).toMatchObject({ id: "c3", who: "claude", state: "open" });
    const answered = await ok("answer_comment", { name: "cut", id: "c1", words: "Slowed to half speed" });
    expect(answered.comment!.thread).toEqual([expect.objectContaining({ who: "claude", words: "Slowed to half speed" })]);
    const resolved = await ok("resolve_comment", { name: "cut", id: "c1" });
    expect(resolved.comment).toMatchObject({ state: "resolved" });
    expect((await ok<CommentsAnswer>("comments", { name: "cut", state: "open" }, false)).comments.map((c) => c.id)).toEqual(["c2", "c3"]);
    // Reopening is the owner's, over the route: it has no tool.
    const reopened = (await call("POST", "/api/compositions/cut/comments/c1/reopen")).json() as CommentsAnswer;
    expect(reopened.comment).toMatchObject({ state: "open" });
    expect(reopened.comment!.resolvedAt).toBeUndefined();
  });

  it("makes an edit for a comment, the edit log says which, and the comment lists the edits that answered it while they stand", async () => {
    await pin("Slow the first scene", 0.5);
    const detail = (await call("GET", "/api/compositions/cut")).json() as CompositionDetail;
    const slot = detail.shotsInOrder[0]!.slot;
    const edited = await ok<CompositionDetail>("set_scene_speed", { name: "cut", slot, rate: 0.5, answers: "c1" });
    expect(edited.shotsInOrder[0]!.rate).toBe(0.5);
    // The log says the edit was the agent's, by which tool, for which comment.
    const log = (await readFile(path.join(detail.folder, "edits.jsonl"), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as EditEntry);
    const made = log.at(-1)!;
    expect(made).toMatchObject({ kind: "edit", label: expect.stringMatching(/0\.5×/), by: "agent", tool: "set_scene_speed", answers: "c1" });

    // Open, it already says what answered it.
    const [live] = await listed("open");
    expect(live!.answeredBy).toEqual([{ id: made.id, what: made.label }]);

    // An edit undone answers it no more; Redo brings it back.
    expect((await call("POST", "/api/compositions/cut/undo")).statusCode).toBe(200);
    expect((await listed("open"))[0]!.answeredBy).toEqual([]);
    expect((await call("POST", "/api/compositions/cut/redo")).statusCode).toBe(200);
    expect((await listed("open"))[0]!.answeredBy).toEqual(live!.answeredBy);

    const resolved = await ok("resolve_comment", { name: "cut", id: "c1" });
    expect(resolved.comment!.answeredBy).toHaveLength(1);
    expect((await listed("resolved"))[0]!.answeredBy[0]!.id).toBe(made.id);
  });

  it("refuses an edit for a comment that isn't there, without making the edit", async () => {
    const detail = (await call("GET", "/api/compositions/cut")).json() as CompositionDetail;
    const slot = detail.shotsInOrder[0]!.slot;
    const refused = await tool("set_scene_speed", { name: "cut", slot, rate: 0.5, answers: "c7" });
    expect(refused.isError).toBe(true);
    expect(JSON.parse(refused.content[0]!.text)).toMatchObject({ error: "not_found" });
    expect(((await call("GET", "/api/compositions/cut")).json() as CompositionDetail).shotsInOrder[0]!.rate).toBe(1);
  });

  it("stops counting an edit that Undo took back", async () => {
    await pin("Slow the first scene", 0.5);
    const detail = (await call("GET", "/api/compositions/cut")).json() as CompositionDetail;
    await ok("set_scene_speed", { name: "cut", slot: detail.shotsInOrder[0]!.slot, rate: 0.5, answers: "c1" });
    expect((await listed())[0]!.answeredBy).toHaveLength(1);
    await call("POST", "/api/compositions/cut/undo");
    expect((await listed())[0]!.answeredBy).toEqual([]);
  });

  it("counts an edit again once Redo brings it back, and not the redo besides", async () => {
    await pin("Slow the first scene", 0.5);
    const detail = (await call("GET", "/api/compositions/cut")).json() as CompositionDetail;
    await ok("set_scene_speed", { name: "cut", slot: detail.shotsInOrder[0]!.slot, rate: 0.5, answers: "c1" });
    const [first] = (await listed())[0]!.answeredBy;
    await call("POST", "/api/compositions/cut/undo");
    expect((await call("POST", "/api/compositions/cut/redo")).statusCode).toBe(200);
    expect((await listed())[0]!.answeredBy).toEqual([first]);
  });

  it("is told by the studio's pick: the comments picked are part of the studio's state", async () => {
    const published = { composition: "cut", time: 1, selection: { comments: ["c1"] } };
    expect((await call("PUT", "/api/studio", published)).statusCode).toBe(204);
    const state = JSON.parse((await tool("studio_state", {}, false)).content[0]!.text) as { selection: { comments: string[] } };
    expect(state.selection.comments).toEqual(["c1"]);
  });
});

describe("the tools", () => {
  it("take `answers` on every edit of a composition, and not on Undo or the comment tools", async () => {
    const c = new Client({ name: "test", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL("http://localhost:80/mcp/compose"), { fetch: injectFetch }));
    try {
      const tools = (await c.listTools()).tools;
      const takes = (n: string) => Object.keys((tools.find((t) => t.name === n)!.inputSchema.properties ?? {})).includes("answers");
      for (const n of ["set_scene_speed", "trim_scene_head", "edit_cue_element", "set_cue", "add_shots", "edit_audio_clip", "refilm"]) expect(takes(n), n).toBe(true);
      for (const n of ["undo", "comments", "add_comment", "answer_comment", "resolve_comment", "timeline", "studio_state"]) expect(takes(n), n).toBe(false);
      // An agent isn't asked who it is: the tools write as Claude.
      expect(Object.keys(tools.find((t) => t.name === "add_comment")!.inputSchema.properties ?? {})).not.toContain("who");
    } finally {
      await c.close();
    }
  });

  it("resolve and reopen over the routes with nothing to add", async () => {
    await pin("Fix", 1);
    expect(((await call("POST", "/api/compositions/cut/comments/c1/resolve", {})).json() as CommentsAnswer).comment!.state).toBe("resolved");
    expect(((await call("POST", "/api/compositions/cut/comments/c1/reopen")).json() as CommentsAnswer).comment!.state).toBe("open");
  });

  it("refuse an edit for a missing comment wherever the edit's route is", async () => {
    const refused = await tool("refilm", { name: "cut", answers: "c7" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/has no comment .*c7/);
  });
});

describe("a comment's author", () => {
  it("is the owner on the routes and Claude on the tools", async () => {
    await pin("From the studio", 1);
    await ok("add_comment", { name: "cut", start: 2, words: "From Claude" });
    expect((await listed()).map((c: Comment) => c.who)).toEqual(["owner", "claude"]);
    const answer = await call("POST", "/api/compositions/cut/comments/c2/answers", { words: "Will do" });
    expect((answer.json() as CommentsAnswer).comment!.thread[0]!.who).toBe("owner");
  });
});

describe("the comments waiting on the owner", () => {
  const ids = async () => (await listed()).map((c: Comment) => c.id);

  it("are taken away together, as one change Undo brings back, and no other comment is", async () => {
    for (const [i, words] of ["Asked", "Replied to", "Resolved", "Untouched", "Asked too"].entries()) await pin(words, i);
    // c1 and c5: Claude spoke last. c2: the owner answered after. c3: resolved. c4: nobody has spoken.
    for (const id of ["c1", "c2", "c3", "c5"]) await ok("answer_comment", { name: "cut", id, words: "Done, check it" });
    await call("POST", "/api/compositions/cut/comments/c2/answers", { words: "Not quite" });
    await ok("resolve_comment", { name: "cut", id: "c3" });

    const taken = await call("DELETE", "/api/compositions/cut/comments?waiting=owner");
    expect(taken.statusCode, taken.body).toBe(200);
    expect((taken.json() as CommentsAnswer).comments.map((c) => c.id)).toEqual(["c2", "c3", "c4"]);
    expect(await ids()).toEqual(["c2", "c3", "c4"]);

    // One Undo brings both back.
    expect((await call("POST", "/api/compositions/cut/undo")).statusCode).toBe(200);
    expect(await ids()).toEqual(["c1", "c2", "c3", "c4", "c5"]);
  });

  it("leave the edit log alone when none is waiting, and are asked for by name", async () => {
    await pin("Fix", 1);
    const before = await readFile(path.join(((await call("GET", "/api/compositions/cut")).json() as CompositionDetail).folder, "edits.jsonl"), "utf8");
    expect((await call("DELETE", "/api/compositions/cut/comments?waiting=owner")).statusCode).toBe(200);
    expect(await ids()).toEqual(["c1"]);
    const after = await readFile(path.join(((await call("GET", "/api/compositions/cut")).json() as CompositionDetail).folder, "edits.jsonl"), "utf8");
    expect(after).toBe(before);
    // Without saying which, the route takes nothing away.
    expect((await call("DELETE", "/api/compositions/cut/comments")).statusCode).toBe(400);
    expect(await ids()).toEqual(["c1"]);
  });
});
