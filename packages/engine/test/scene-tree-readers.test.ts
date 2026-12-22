import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { sceneOf } from "@homestudio/contract/scenes";
import { whereOf } from "../src/agent/conversations";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * Scenes made of scenes, read and added to at depth: a recording, a composition and an authored scene put
 * inside a holding scene, a scene's variables, cues and marks found wherever it is, the timeline's nested
 * scenes, the mentions and the scope that name a scene inside a holder. The fixture is `cut` of `a`, `b`
 * and `c` (three seconds each), grouped as `group` = [a, b] with `c` after it. Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let media: string;

/** A shot of three seconds at 30 fps, its data track a row a frame. */
async function longShot(shots: string, id: string): Promise<void> {
  const dir = path.join(shots, id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 90 })));
  await writeFile(path.join(dir, "clip.mp4"), "0123456789");
  await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 90 }, (_, frame) => ({ frame, t: frame / 30 }))));
}

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media-readers");
  await mkdir(media, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=2", "-pix_fmt", "yuv420p", path.join(media, "capture.mp4")]);
});

afterAll(async () => {
  await import("node:fs/promises").then((fs) => fs.rm(media, { recursive: true, force: true }));
});

beforeEach(async () => {
  const made = await makeProducer();
  for (const id of ["a", "b", "c", "d"]) await longShot(made.shots, id);
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "none", words: [] }) });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const json = async <T = CompositionDetail>(method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => {
  const res = await call(method, url, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
};
const undo = async () => ((await call("POST", "/api/compositions/cut/undo")).json() as { composition: CompositionDetail }).composition;
const kids = (d: CompositionDetail, slot: string) => sceneOf(d.shotsInOrder, slot)!.scenes!.map((s) => [s.slot, s.start, s.seconds]);
const file = (rel: string, composition = "cut") => readFile(path.join(store, "compositions", composition, rel), "utf8");
const history = async () => (await call("GET", "/api/compositions/cut/undo")).json() as { next: string | null };

/** `cut` of `a`, `b`, `c`, with `a` and `b` grouped. */
async function grouped(): Promise<CompositionDetail> {
  await json("POST", "/api/compositions", { name: "cut", shots: ["a", "b", "c"].map((shot) => ({ producer: "t", shot })) });
  return json("POST", "/api/compositions/cut/scenes/group", { slots: ["a", "b"] });
}

describe("a recording and a composition put inside a holding scene", () => {
  it("puts a library recording last in the holder, as one change", async () => {
    await grouped();
    const bytes = await readFile(path.join(media, "capture.mp4"));
    const dropped = await engine.app.inject({ method: "POST", url: "/api/library/recordings?folder=devlog&name=capture.mp4", payload: bytes, headers: { "content-type": "application/octet-stream" } });
    expect(dropped.statusCode, dropped.body).toBeLessThan(300);
    const before = (await json("GET", "/api/compositions/cut")) as CompositionDetail;
    const d = await json("POST", "/api/compositions/cut/recordings", { recording: "devlog/capture.mp4", in: "group" });
    expect(d.shotsInOrder.map((s) => s.slot)).toEqual(["group", "c"]);
    expect(kids(d, "group")).toEqual([["a", 0, 3], ["b", 3, 3], ["capture", 6, 2]]);
    expect(sceneOf(d.shotsInOrder, "group")).toMatchObject({ seconds: 8 });
    expect(sceneOf(d.shotsInOrder, "c")).toMatchObject({ start: 8 });
    expect(await file("compositions/group.html")).toContain('data-composition-src="compositions/capture.html"');
    expect(await file("index.html")).not.toContain("capture.html");
    expect((await undo()).shotsInOrder.map((s) => s.slot)).toEqual(["group", "c"]);
    expect(kids(await json("GET", "/api/compositions/cut"), "group")).toEqual(kids(before, "group"));
    expect((await call("POST", "/api/compositions/cut/recordings", { recording: "devlog/capture.mp4", in: "c" })).statusCode).toBe(404);
  });

  it("puts a composition inside a holder, last, as one change, named apart from every scene at depth", async () => {
    await grouped();
    await json("POST", "/api/compositions", { name: "segment", shots: [{ producer: "t", shot: "d" }] });
    const d = await json("POST", "/api/compositions/cut/compositions", { composition: "segment", in: "group" });
    expect(d.shotsInOrder.map((s) => s.slot)).toEqual(["group", "c"]);
    expect(kids(d, "group")).toEqual([["a", 0, 3], ["b", 3, 3], ["segment", 6, 3]]);
    expect(sceneOf(d.shotsInOrder, "segment")).toMatchObject({ composition: "segment", path: ["group"] });
    expect(sceneOf(d.shotsInOrder, "c")).toMatchObject({ start: 9 });
    expect(await file("compositions/group.html")).toContain('data-composition-src="compositions/segment.html"');
    expect((await history()).next).toContain("segment inside as segment");
    expect(kids(await undo(), "group")).toEqual([["a", 0, 3], ["b", 3, 3]]);
  });

  it("follows a composition inside a holder when the inner one changes, and the holder's length follows", async () => {
    await grouped();
    await json("POST", "/api/compositions", { name: "segment", shots: [{ producer: "t", shot: "d" }] });
    await json("POST", "/api/compositions/cut/compositions", { composition: "segment", in: "group" });
    await json("PUT", "/api/compositions/segment/scenes/d/length", { seconds: 1.5 });
    const after = await json("GET", "/api/compositions/cut");
    expect(kids(after, "group")[2]).toEqual(["segment", 6, 1.5]);
    expect(sceneOf(after.shotsInOrder, "c")).toMatchObject({ start: 7.5 });
  });
});

describe("an authored scene inside a holding scene", () => {
  const html = (slot: string) => `<div data-composition-id="${slot}" data-width="1920" data-height="1080"><h1>Card</h1><script>window.__timelines = window.__timelines || {}; window.__timelines["${slot}"] = gsap.timeline({ paused: true });</script></div>`;

  it("goes in last in the holder, is read and edited by its slot at depth, and lasts as long as its file says", { timeout: 60_000 }, async () => {
    await grouped();
    const d = await json("POST", "/api/compositions/cut/authored", { slot: "card", html: html("card"), seconds: 2, in: "group" });
    expect(d.shotsInOrder.map((s) => s.slot)).toEqual(["group", "c"]);
    expect(kids(d, "group")).toEqual([["a", 0, 3], ["b", 3, 3], ["card", 6, 2]]);
    expect(sceneOf(d.shotsInOrder, "card")).toMatchObject({ authored: true, path: ["group"] });
    expect(sceneOf(d.shotsInOrder, "c")).toMatchObject({ start: 8 });
    expect(await file("compositions/group.html")).toContain('data-composition-src="compositions/card.html"');
    const read = await json<{ slot: string; authored: boolean; html: string }>("GET", "/api/compositions/cut/scenes/card/html");
    expect(read).toMatchObject({ slot: "card", authored: true });
    expect(read.html).toContain(">Card</h1>");
    const edited = await json("PUT", "/api/compositions/cut/scenes/card/html", { edits: [{ find: ">Card</h1>", replace: ">Title</h1>" }] });
    expect(await file("compositions/card.html")).toContain(">Title</h1>");
    expect(kids(edited, "group")[2]).toEqual(["card", 6, 2]);
    // One change each: Undo takes the edit back, then the add.
    expect((await undo()).shotsInOrder.map((s) => s.slot)).toEqual(["group", "c"]);
    expect(await file("compositions/card.html")).toContain(">Card</h1>");
    expect(kids(await undo(), "group")).toEqual([["a", 0, 3], ["b", 3, 3]]);
    // A name taken at depth is taken everywhere; a level that isn't a holder is refused.
    expect((await call("POST", "/api/compositions/cut/authored", { slot: "b", html: html("b"), seconds: 2 })).statusCode).toBe(409);
    expect((await call("POST", "/api/compositions/cut/authored", { slot: "card", html: html("card"), seconds: 2, in: "c" })).statusCode).toBe(404);
  });

  it("goes in at `at` among a holder's scenes", { timeout: 60_000 }, async () => {
    await grouped();
    const d = await json("POST", "/api/compositions/cut/authored", { slot: "card", html: html("card"), seconds: 1, at: 2, in: "group" });
    expect(kids(d, "group").map((k) => k[0])).toEqual(["a", "card", "b"]);
  });
});

describe("every other slot lookup reads the tree", () => {
  const cue = { id: "b-say", kind: "caption", start: 0.5, duration: 1, text: "Hello", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null };

  it("writes a scene's variable values to its host in the holder's file", async () => {
    await grouped();
    await json("PUT", "/api/compositions/cut/variables", { slot: "b", values: { title: "Hi" } });
    expect(await file("compositions/group.html")).toMatch(/data-composition-id="b"[^>]*data-variable-values="\{&quot;title&quot;:&quot;Hi&quot;\}"|data-variable-values="[^"]*"[^>]*data-composition-id="b"/);
    expect(await file("index.html")).not.toContain("data-variable-values");
    expect((await call("PUT", "/api/compositions/cut/variables", { slot: "nope", values: { title: "Hi" } })).statusCode).toBe(404);
  });

  it("puts a cue in the scene's own file at depth and lists it on the nested scene with its absolute time", async () => {
    await grouped();
    const d = await json("PUT", "/api/compositions/cut/cues", { slot: "b", cue });
    expect(sceneOf(d.shotsInOrder, "b")!.cues.map((c) => c.id)).toEqual(["b-say"]);
    expect(await file("compositions/b.html")).toContain("b-say");
    const timeline = await json<{ scenes: { slot: string; start: number; end: number; scenes?: { slot: string; start: number; end: number; path?: string[]; cues: { id: string; start: number }[] }[] }[] }>("GET", "/api/compositions/cut/timeline");
    expect(timeline.scenes.map((s) => s.slot)).toEqual(["group", "c"]);
    const group = timeline.scenes[0]!;
    expect(group).toMatchObject({ start: 0, end: 6 });
    expect(group.scenes!.map((s) => [s.slot, s.start, s.end])).toEqual([["a", 0, 3], ["b", 3, 6]]);
    expect(group.scenes![1]).toMatchObject({ path: ["group"] });
    expect(group.scenes![1]!.cues[0]).toMatchObject({ id: "b-say", start: 3.5 });
    // A scene that holds scenes has no cues of its own.
    expect((await call("PUT", "/api/compositions/cut/cues", { slot: "group", cue })).statusCode).toBe(409);
    expect((await call("PUT", "/api/compositions/cut/cues", { slot: "nope", cue })).statusCode).toBe(404);
  });

  it("copies a scene's marks in again at depth", async () => {
    await grouped();
    expect((await call("POST", "/api/compositions/cut/shots/b/marks")).statusCode).toBeLessThan(300);
  });

  it("places an edit's time by the scene at depth, and resolves a mention of it", async () => {
    const d = await grouped();
    expect(whereOf("split_scene", { slot: "b", at: 1 }, d)).toEqual({ slot: "b", time: 4 });
    const moved = await json("PUT", "/api/compositions/cut/cues", { slot: "b", cue });
    expect(whereOf("edit_cue_element", { id: "b-say", start: 1.5 }, moved)).toEqual({ slot: "b", cue: "b-say", time: 3.5 });
    const answer = await json<{ mentions: { kind: string; found: boolean; slot?: string; start?: number; end?: number; scenes?: { slot: string }[] }[] }>("POST", "/api/compositions/cut/mentions", {
      mentions: [{ kind: "scene", slot: "b" }, { kind: "scene", slot: "group" }, { kind: "cue", slot: "b", id: "b-say" }, { kind: "range", start: 2.5, end: 3.5 }, { kind: "box", time: 4, x: 0, y: 0, w: 0.5, h: 0.5 }],
    });
    expect(answer.mentions[0]).toMatchObject({ kind: "scene", found: true, start: 3, end: 6 });
    expect(answer.mentions[1]).toMatchObject({ kind: "scene", found: true, start: 0, end: 6 });
    expect(answer.mentions[2]).toMatchObject({ kind: "cue", found: true, slot: "b" });
    expect(answer.mentions[3]!.scenes!.map((s) => s.slot)).toEqual(["a", "b"]);
    expect(answer.mentions[4]).toMatchObject({ kind: "box", scene: "b" });
  });
});

describe("a scope at depth", () => {
  const injectFetch: FetchLike = async (url, init) => {
    const u = new URL(url);
    const res = await engine.app.inject({ method: (init?.method ?? "GET") as "GET" | "POST", url: u.pathname + u.search, headers: Object.fromEntries(new Headers(init?.headers).entries()), payload: init?.body as string | undefined });
    const headers = new Headers();
    for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, String(value));
    return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers });
  };
  type Result = { isError?: boolean; content: { text: string }[] };
  const tool = async (scope: string, name: string, args: Record<string, unknown>): Promise<Result> => {
    const c = new Client({ name: "test", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:80/mcp/compose?scope=${encodeURIComponent(scope)}`), { fetch: injectFetch }));
    try {
      return (await c.callTool({ name, arguments: args })) as Result;
    } finally {
      await c.close();
    }
  };
  const refusal = (r: Result) => (r.isError ? (JSON.parse(r.content[0]!.text) as { error: string; message: string }) : null);
  const cue = (slot: string) => ({ id: `${slot}-say`, kind: "caption", start: 0.5, duration: 1, text: "Hello", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null });

  it("lets a session scoped to a holding scene edit the scenes inside it, and no other", { timeout: 60_000 }, async () => {
    await grouped();
    expect(refusal(await tool("cut:group", "set_cue", { name: "cut", slot: "b", cue: cue("b") }))).toBeNull();
    expect(refusal(await tool("cut:group", "set_cue", { name: "cut", slot: "c", cue: cue("c") }))).toMatchObject({ error: "out_of_scope" });
    // A scene at depth in the scope still holds its own: another scene inside the same holder is out.
    expect(refusal(await tool("cut:a", "set_cue", { name: "cut", slot: "b", cue: cue("b") }))).toMatchObject({ error: "out_of_scope" });
    // A span edit names no scene: it falls inside the holder's span.
    expect(refusal(await tool("cut:group", "cut_range", { name: "cut", start: 7, end: 8 }))).toMatchObject({ error: "out_of_scope" });
  });
});
