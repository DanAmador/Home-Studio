import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CompositionDetail } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { readFileSync } from "node:fs";
import { COMPOSE_SETS, composePrompt } from "../src/agent/compose";
import { PASS_SETS, passPrompt } from "../src/comment-pass";
import { TOOL_SET_NAMES, type ToolSet } from "../src/tool-sets";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * The engine's operations an agent edits a video with, as MCP tools (HomeStudio#107): each declared on its
 * own route and served by calling it, the whole timeline as the studio shows it, and what the studio page
 * shows now. Needs ffmpeg on PATH (a voice's waveform).
 */

let engine: Engine;
let sounds: string;

const WORDS = [
  { id: "w0", text: "One", start: 0, end: 0.3 },
  { id: "w1", text: "two", start: 0.4, end: 0.7 },
  { id: "w2", text: "three.", start: 0.8, end: 1.1 },
  { id: "w3", text: "Four", start: 2.0, end: 2.3 },
  { id: "w4", text: "five", start: 2.4, end: 2.7 },
];

beforeAll(async () => {
  sounds = path.join(path.dirname(await makeStore()), "sounds");
  await mkdir(sounds, { recursive: true });
  const gate = "if(lt(t,1.2),lt(mod(t,0.4),0.3),if(between(t,2,2.8),lt(mod(t-2,0.4),0.3),0))";
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=4:c=pink:a=0.5:r=48000", "-af", `asetnsamples=480,volume='${gate}':eval=frame`, "-ac", "1", path.join(sounds, "voice.wav")]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=220:d=6", "-ac", "1", path.join(sounds, "music.wav")]);
});

beforeEach(async () => {
  const made = await makeProducer();
  const dir = path.join(made.shots, "long");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 150 })));
  await writeFile(path.join(dir, "clip.mp4"), "0123456789");
  await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 150 }, (_, frame) => ({ frame }))));
  const store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: WORDS }) });
});

afterEach(async () => {
  await engine.close();
});

const injectFetch: FetchLike = async (url, init) => {
  const res = await engine.app.inject({ method: (init?.method ?? "GET") as "GET" | "POST", url: new URL(url).pathname + new URL(url).search, headers: Object.fromEntries(new Headers(init?.headers).entries()), payload: init?.body as string | undefined });
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, String(value));
  return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers });
};

async function client(write: boolean, sets?: readonly string[]): Promise<Client> {
  const c = new Client({ name: "test", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:80/mcp${write ? "/compose" : ""}${sets ? `?tools=${sets.join(",")}` : ""}`), { fetch: injectFetch }));
  return c;
}

/** The tools an endpoint lists, by name. */
async function listed(write: boolean, sets?: readonly string[]): Promise<string[]> {
  const c = await client(write, sets);
  try {
    return (await c.listTools()).tools.map((t) => t.name);
  } finally {
    await c.close();
  }
}

type Result = { isError?: boolean; content: { text: string }[] };
async function tool(name: string, args: Record<string, unknown>, write = true): Promise<Result> {
  const c = await client(write);
  try {
    return (await c.callTool({ name, arguments: args })) as Result;
  } finally {
    await c.close();
  }
}
async function ok<T = CompositionDetail>(name: string, args: Record<string, unknown>, write = true): Promise<T> {
  const result = await tool(name, args, write);
  expect(result.isError ?? false, result.content[0]?.text).toBe(false);
  return JSON.parse(result.content[0]!.text) as T;
}

const call = (method: "GET" | "PUT" | "POST" | "PATCH", url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });

async function transcribed(): Promise<CompositionDetail> {
  for (let i = 0; i < 200; i++) {
    const d = (await call("GET", "/api/compositions/mix")).json() as CompositionDetail;
    const state = d.audio.files.find((f) => f.file === "voice.wav")?.transcript.state;
    if (state === "done") return d;
    if (state === "failed") throw new Error("The transcript failed.");
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("The transcript never settled.");
}

/** Two 5 s scenes, a voice on A1 from 4 s and music on A2 from 0, made through the tools alone. */
async function mix(): Promise<CompositionDetail> {
  expect((await call("POST", "/api/compositions", { name: "mix", shots: [{ producer: "t", shot: "long" }, { producer: "t", shot: "long" }] })).statusCode).toBe(201);
  await ok("edit_audio_track", { name: "mix", n: 1, voice: true });
  await ok("add_audio_file", { name: "mix", path: path.join(sounds, "voice.wav"), track: 1, start: 4 });
  await ok("add_audio_file", { name: "mix", path: path.join(sounds, "music.wav") });
  await ok("add_audio_clip", { name: "mix", file: "music.wav", track: 2, start: 0 });
  return transcribed();
}

/** What the ticket exposes for editing a video, and some of what it keeps to the owner (HomeStudio#107). */
const EXPOSED = [
  "timeline", "studio_state", "composition", "narration_brief", "shot_brief", "snapshot", "check",
  "add_shots", "remove_shot", "delete_items", "lift_clips", "lower_clips", "move_clips_above", "paste_items", "add_recipe_scene", "trim_scene_head", "set_scene_speed", "split_scene", "set_scene_order", "set_scene_length",
  "set_cue", "caption_actions", "edit_cue_element", "remove_cue_element", "remove_overlay", "set_scene_variables", "set_clip_copy", "set_camera", "set_anchor",
  "add_audio_file", "add_audio_clip", "edit_audio_clip", "remove_audio_clip", "split_sound", "link_sound", "unlink_sound", "edit_audio_track",
  "edit_word", "cut_words", "edit_captions", "add_format", "set_framing", "film", "refilm", "render", "undo",
  "scene_footage", "set_footage_parameters", "footage_candidates", "swap_footage", "format_needs", "film_format_passes",
  "comments", "add_comment", "answer_comment", "resolve_comment", "mention", "library", "add_recording", "add_composition_scene",
  "recording_tracks", "track_query", "track_lines", "cut_bits",
  "brands", "save_brand", "apply_look", "create_composition", "record", "record_status",
  "verify_all", "verify_all_report",
];
// The owner's own (parity.ts says why). 352 gave a tool back to what a person could do and Claude couldn't: remove_format, cancel_film, cancel_render, copy_composition, transcribe, remove_cue, copy_cue_element, make_scene_recipe, reopen_comment, refilm_footage, use_footage_film.
const KEPT_BACK = ["save_value", "delete_render", "run_film_next", "set_review", "set_marks", "import_composition", "determinism_report", "delete_comment", "edit_comment",
  // Cut from the tool list (the routes stay): folded into another tool, or the owner's own.
  "recipes", "shot", "compositions", "experiments", "move_shot", "retime_cues", "refresh_marks", "adopt_composition", "film_footage_pass", "choose_footage_case"];

describe("the tools", () => {
  it("are each declared on a live route, the reads read-only and on /mcp too, the writes only on /mcp/compose", async () => {
    const declared = engine.operations.routes().filter((r) => r.tool);
    for (const r of declared) expect(engine.app.hasRoute({ method: r.method as "GET", url: r.url }), `${r.tool}: ${r.method} ${r.url}`).toBe(true);

    const compose = await client(true);
    const read = await client(false);
    try {
      const all = (await compose.listTools()).tools;
      const names = all.map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(EXPOSED));
      for (const name of KEPT_BACK) expect(names).not.toContain(name);
      expect(new Set(names).size).toBe(names.length);
      for (const t of all) {
        expect(t.annotations, t.name).toMatchObject({ readOnlyHint: expect.any(Boolean), destructiveHint: expect.any(Boolean), idempotentHint: expect.any(Boolean) });
        if (t.annotations!.readOnlyHint) expect(t.annotations!.destructiveHint, t.name).toBe(false);
        if (t.annotations!.destructiveHint) expect(t.description, t.name).toMatch(/destructive/i);
      }
      for (const r of declared) expect(names, r.tool!).toContain(r.tool);

      const reads = (await read.listTools()).tools;
      for (const t of reads) expect(t.annotations?.readOnlyHint, t.name).toBe(true);
      expect(reads.map((t) => t.name)).toEqual(expect.arrayContaining(["timeline", "studio_state", "composition", "check"]));
      expect(reads.map((t) => t.name)).toEqual(expect.arrayContaining(["recording_tracks", "track_query", "track_lines"]));
      expect(reads.map((t) => t.name)).not.toContain("trim_scene_head");
      expect(reads.map((t) => t.name)).not.toContain("cut_bits");
      expect(reads.map((t) => t.name)).toContain("brands");
      expect(reads.map((t) => t.name)).toContain("record_status");
      expect(reads.map((t) => t.name)).not.toContain("record");
      expect(reads.map((t) => t.name)).toContain("verify_all_report");
      expect(reads.map((t) => t.name)).not.toContain("verify_all");
      expect(reads.map((t) => t.name)).not.toContain("create_composition");
      expect(reads.map((t) => t.name)).not.toContain("apply_look");
    } finally {
      await compose.close();
      await read.close();
    }
  });

  it("answer a route's refusal as an error the agent can read", async () => {
    await call("POST", "/api/compositions", { name: "mix", shots: [{ producer: "t", shot: "long" }] });
    const refused = await tool("trim_scene_head", { name: "mix", slot: "nope", head: 1 });
    expect(refused.isError).toBe(true);
    expect(JSON.parse(refused.content[0]!.text)).toMatchObject({ error: "not_found" });
  });
});

describe("the tool sets (agents-watch-runs-cheaply 463)", () => {
  it("put every tool in one set, and without `tools` list them all as before", async () => {
    const all = await listed(true);
    const bySet = new Map<ToolSet, string[]>();
    for (const set of TOOL_SET_NAMES) bySet.set(set, await listed(true, [set]));
    for (const [set, names] of bySet) expect(names.length, set).toBeGreaterThan(0);
    const union = [...bySet.values()].flat();
    expect(new Set(union).size, "a tool in two sets").toBe(union.length);
    expect(union.sort()).toEqual([...all].sort());
    // Each route's tool says its set, and is listed in it.
    for (const r of engine.operations.routes().filter((r) => r.tool)) expect(bySet.get(r.set!), r.tool!).toContain(r.tool);
    // The reads endpoint keeps its reads, a set at a time.
    const reads = await listed(false);
    expect((await listed(false, ["runs"])).sort()).toEqual(reads.filter((n) => bySet.get("runs")!.includes(n)).sort());
  });

  it("answer `?tools=runs` with about a dozen tools, the runs and what made what, and two sets together", async () => {
    const runs = await listed(true, ["runs"]);
    expect(runs.sort()).toEqual(["cancel_run", "check_workflow", "exports", "history", "nodes", "plan_run", "run_again", "run_status", "run_workflow", "runs", "save_workflow"]);
    const both = await listed(true, ["runs", "cut"]);
    expect(both).toEqual(expect.arrayContaining([...runs, "add_cut", "edit_cut_edges", "render_cut"]));
    expect(both).not.toContain("timeline");
  });

  it("refuse a set that isn't one, naming those there are, and keep `scope` beside `tools`", async () => {
    const res = await call("POST", "/mcp/compose?tools=runs,nope", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { accept: "application/json, text/event-stream" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/No tool set "nope"\. There are: studio, .*runs/);
    await call("POST", "/api/compositions", { name: "mix", shots: [{ producer: "t", shot: "long" }] });
    const scoped = await call("POST", "/mcp/compose?scope=mix:nope&tools=studio", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { accept: "application/json, text/event-stream" });
    expect(scoped.statusCode).toBe(200);
    expect((scoped.json().result.tools as { name: string }[]).map((t) => t.name)).toContain("timeline");
  });

  it("are enough for a compose job's and a comment pass's work on a throwaway composition", async () => {
    const card = `<template id="title">
  <style>#title-root { position: absolute; inset: 0; background: #101418; color: #fff; }</style>
  <div id="title-root" data-composition-id="title" data-width="1280" data-height="720"><h1 id="title-words">Hello sets</h1></div>
  <script>window.__timelines["title"] = gsap.timeline({ paused: true });</script>
</template>`;
    const use = async (url: string, run: (c: Client) => Promise<void>) => {
      const c = new Client({ name: "test", version: "0" });
      await c.connect(new StreamableHTTPClientTransport(new URL(url), { fetch: injectFetch }));
      try {
        await run(c);
      } finally {
        await c.close();
      }
    };
    const okOn = async <T>(c: Client, name: string, args: Record<string, unknown>): Promise<T> => {
      const r = (await c.callTool({ name, arguments: args })) as Result;
      expect(r.isError ?? false, `${name}: ${r.content[0]?.text}`).toBe(false);
      return JSON.parse(r.content[0]!.text) as T;
    };
    expect((await call("POST", "/api/compositions", { name: "throwaway", shots: [], width: 1280, height: 720, producer: "t" })).statusCode).toBe(201);

    // The compose job's session, on its sets: reads the composition and puts a title card on it.
    await use(`http://localhost:80/mcp/compose?tools=${COMPOSE_SETS.join(",")}`, async (c) => {
      await okOn(c, "composition", { name: "throwaway" });
      await okOn(c, "add_authored_scene", { name: "throwaway", slot: "title", html: card, seconds: 2 });
      await okOn(c, "timeline", { name: "throwaway" });
    });
    expect(((await call("GET", "/api/compositions/throwaway")).json() as CompositionDetail).shotsInOrder.map((s) => s.slot)).toEqual(["title"]);

    // The owner comments; the pass finds it, briefs it, and its group (held to the scene, on the same sets) changes and answers it.
    const pinned = await call("POST", "/api/compositions/throwaway/comments", { start: 0, end: 2, words: "Make the headline read Hello world." });
    expect(pinned.statusCode, pinned.body).toBe(201);
    const comment = (pinned.json() as { comments: { id: string }[] }).comments.at(-1)!;
    expect(comment.id).toBeTruthy();
    await use(`http://localhost:80/mcp/compose?tools=${PASS_SETS.join(",")}`, async (c) => {
      expect(JSON.stringify(await okOn(c, "threads", { composition: "throwaway" }))).toContain(comment.id);
      expect(JSON.stringify(await okOn(c, "comment_brief", { name: "throwaway", id: comment.id }))).toContain("title");
    });
    await use(`http://localhost:80/mcp/compose?scope=throwaway:title&tools=${PASS_SETS.join(",")}`, async (c) => {
      await okOn(c, "edit_scene_html", { name: "throwaway", slot: "title", edits: [{ find: "Hello sets", replace: "Hello world" }], answers: comment.id });
      await okOn(c, "answer_comment", { name: "throwaway", id: comment.id, words: "The headline reads Hello world now." });
    });
    expect((await call("GET", "/api/compositions/throwaway/scenes/title/html")).body).toContain("Hello world");
    const answered = (await call("GET", "/api/compositions/throwaway/comments")).json() as { comments: { id: string; answers?: unknown[] }[] };
    expect(JSON.stringify(answered.comments.find((x) => x.id === comment.id))).toContain("Hello world now");
  });

  it("hold every tool a compose job's and a comment pass's own prompts name", async () => {
    const all = new Set(await listed(true));
    const named = (text: string) => [...new Set([...text.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!))].filter((n) => all.has(n));
    // The prompts the sessions are really given: the compose job's first turn and the pass's command from the repo.
    const compose = named(composePrompt({ composition: "demo", brief: "Tighten it." }));
    const command = readFileSync(path.join(import.meta.dirname, "../../../.claude/commands/work-comments.md"), "utf8");
    const pass = named(passPrompt(command, "demo"));
    expect(compose.length).toBeGreaterThan(20);
    expect(pass.length).toBeGreaterThan(8);
    const composeHas = await listed(true, COMPOSE_SETS);
    const passHas = await listed(true, PASS_SETS);
    expect(compose.filter((n) => !composeHas.includes(n))).toEqual([]);
    expect(pass.filter((n) => !passHas.includes(n))).toEqual([]);
    // Each is a real cut from the whole list.
    expect(composeHas.length).toBeLessThan(all.size * 0.75);
    expect(passHas.length).toBeLessThan(all.size * 0.75);
  });
});

describe("making a composition and recording through the tools", () => {
  it("creates a composition of shots, or an empty one of a size, and refuses what the route refuses", async () => {
    const made = await ok("create_composition", { name: "made", shots: [{ producer: "t", shot: "long" }], title: "Made", about: "Checks the tool." });
    expect(made).toMatchObject({ name: "made", title: "Made", about: "Checks the tool." });
    expect(made.shotsInOrder).toHaveLength(1);
    expect((await call("GET", "/api/compositions/made")).statusCode).toBe(200);

    const empty = await ok("create_composition", { name: "bare", shots: [], width: 1280, height: 720, producer: "t" });
    expect(empty.shotsInOrder).toHaveLength(0);
    expect(empty).toMatchObject({ width: 1280, height: 720 });

    for (const args of [{ name: "made", shots: [{ producer: "t", shot: "long" }] }, { name: "Bad Name", shots: [{ producer: "t", shot: "long" }] }, { name: "no-size", shots: [] }]) {
      const refused = await tool("create_composition", args);
      expect(refused.isError, JSON.stringify(args)).toBe(true);
    }
  });

  it("offers Record on /mcp/compose only, answers a producer with no recorder as the route does, and reads no run before one", async () => {
    const refused = await tool("record", { id: "t", name: "say-hello", script: "quick", headless: true });
    expect(refused.isError).toBe(true);
    expect(JSON.parse(refused.content[0]!.text)).toMatchObject({ error: "not_found", message: expect.stringContaining("has no recorder") });
    expect((await tool("record", { id: "nope", name: "x" })).isError).toBe(true);
    expect((await tool("record", { id: "t", name: "Say Hello" })).isError).toBe(true);
    expect(await ok<unknown>("record_status", { id: "t" }, false)).toEqual({ ok: true });
  });
});

describe("editing through the tools", () => {
  it("trims a scene's head, ducks the music and corrects a word, each landing in the composition and its timeline", { timeout: 30_000 }, async () => {
    const d = await mix();
    const second = d.shotsInOrder[1]!.slot;

    const trimmed = await ok("trim_scene_head", { name: "mix", slot: second, head: 1 });
    expect(trimmed.shotsInOrder[1]!.head).toBe(1);
    const ducked = await ok("edit_audio_track", { name: "mix", n: 2, duck: true });
    expect(ducked.audio.tracks.find((t) => t.n === 2)!.duck).toBe(true);
    await ok("edit_word", { name: "mix", file: "voice.wav", id: "w1", text: "too" });
    await ok("set_anchor", { name: "mix", slot: second, word: "voice:w3" });

    const timeline = await ok<Record<string, any>>("timeline", { name: "mix" }, false);
    expect(timeline.fps).toBe(30);
    const scene = timeline.scenes[1];
    expect(scene).toMatchObject({ slot: second, head: 1, rate: 1, anchor: { word: "voice:w3", text: "Four", flag: null } });
    expect(scene.start).toBeCloseTo(6, 1);
    const tracks = timeline.audio.tracks;
    expect(tracks.find((t: { n: number }) => t.n === 1)).toMatchObject({ voice: true, duck: false });
    expect(tracks.find((t: { n: number }) => t.n === 2)).toMatchObject({ duck: true, clips: [expect.objectContaining({ file: "music.wav", ducked: true, fadeIn: 0, volume: 1 })] });
    const voice = timeline.voices[0];
    expect(voice.words.find((w: { id: string }) => w.id === "voice:w1")).toMatchObject({ text: "too", heard: "two" });
    expect(voice.words.find((w: { id: string }) => w.id === "voice:w3").anchored).toEqual([`scene:${second}`]);
    expect(timeline.captions.groups[0].text).toBe("One too three.");
    expect(timeline.anchors).toEqual([expect.objectContaining({ what: `scene:${second}`, word: "voice:w3", flag: null })]);
  });

  it("adds a sound file from a path and places it, then undo takes the clip back", { timeout: 30_000 }, async () => {
    await call("POST", "/api/compositions", { name: "mix", shots: [{ producer: "t", shot: "long" }] });
    const added = await ok("add_audio_file", { name: "mix", path: path.join(sounds, "music.wav") });
    expect(added.audio.files.map((f) => f.file)).toEqual(["music.wav"]);
    const placed = await ok("add_audio_clip", { name: "mix", file: "music.wav", track: 1, start: 0.5 });
    const clip = placed.audio.clips[0]!;
    const faded = await ok("edit_audio_clip", { name: "mix", id: clip.id, fadeIn: 0.25, volume: 0.5 });
    expect(faded.audio.clips[0]).toMatchObject({ fadeIn: 0.25, volume: 0.5, start: 0.5 });
    const back = await ok<{ composition: CompositionDetail }>("undo", { name: "mix" });
    expect(back.composition.audio.clips[0]).toMatchObject({ fadeIn: 0, volume: 1 });
  });
});

describe("the studio's state", () => {
  it("is what the studio page last published: its composition, playhead in seconds and frames, and what's picked", async () => {
    expect(await ok("studio_state", {}, false)).toEqual({ open: false });
    const published = { composition: "mix", time: 2.5, selection: { scenes: ["mix-1"], cues: [{ slot: "mix-1", id: "zoom-1" }], audioClips: ["voice"], words: ["voice:w1", "voice:w2"] } };
    const res = await call("PUT", "/api/studio", published);
    expect(res.statusCode, res.body).toBe(204);
    const state = await ok<Record<string, unknown>>("studio_state", {}, false);
    expect(state).toMatchObject({ open: true, composition: "mix", time: 2.5, frame: 75, selection: published.selection });
    expect(typeof state.at).toBe("string");
    expect((await call("PUT", "/api/studio", { composition: "mix", time: -1, selection: {} })).statusCode).toBe(400);
  });
});
