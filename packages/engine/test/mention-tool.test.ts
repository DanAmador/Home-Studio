import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CompositionDetail, MentionsAnswer } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * The `mention` tool (HomeStudio#114): what Claude Code is given for a mention, the same as the
 * conversation's turn is, over MCP and the route behind it. Needs ffmpeg on PATH (a voice's waveform).
 */

let engine: Engine;
let sounds: string;

const WORDS = [
  { id: "w0", text: "One", start: 0, end: 0.3 },
  { id: "w1", text: "two", start: 0.4, end: 0.7 },
  { id: "w2", text: "three.", start: 0.8, end: 1.1 },
];

beforeAll(async () => {
  sounds = path.join(path.dirname(await makeStore()), "sounds");
  await mkdir(sounds, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=4:c=pink:a=0.5:r=48000", "-ac", "1", path.join(sounds, "voice.wav")]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=220:d=6", "-ac", "1", path.join(sounds, "music.wav")]);
});

beforeEach(async () => {
  const made = await makeProducer();
  const dir = path.join(made.shots, "long");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 150 })));
  await writeFile(path.join(dir, "clip.mp4"), "0123456789");
  await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 150 }, (_, frame) => ({ frame }))));
  const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: WORDS }) });
});

afterEach(async () => {
  await engine.close();
});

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
async function ok<T = CompositionDetail>(name: string, args: Record<string, unknown>, write = true): Promise<T> {
  const result = await tool(name, args, write);
  expect(result.isError ?? false, result.content[0]?.text).toBe(false);
  return JSON.parse(result.content[0]!.text) as T;
}
const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });

/** Two 5 s scenes, a voice on A1 from 4 s, music on A2 from 0 and a comment. */
async function mix(): Promise<void> {
  expect((await call("POST", "/api/compositions", { name: "mix", shots: [{ producer: "t", shot: "long" }, { producer: "t", shot: "long" }] })).statusCode).toBe(201);
  await ok("edit_audio_track", { name: "mix", n: 1, voice: true });
  await ok("add_audio_file", { name: "mix", path: path.join(sounds, "voice.wav"), track: 1, start: 4 });
  await ok("add_audio_file", { name: "mix", path: path.join(sounds, "music.wav") });
  await ok("add_audio_clip", { name: "mix", file: "music.wav", track: 2, start: 0 });
  for (let i = 0; i < 200; i++) {
    const d = (await call("GET", "/api/compositions/mix")).json() as CompositionDetail;
    if (d.audio.files.find((f) => f.file === "voice.wav")?.transcript.state === "done") break;
    await new Promise((r) => setTimeout(r, 25));
  }
  expect((await call("POST", "/api/compositions/mix/comments", { start: 1, end: 2, words: "Too dark" })).statusCode).toBe(201);
}

describe("the mention tool", () => {
  it("is a read, on /mcp too, and resolves mentions to what they name in the composition", { timeout: 30_000 }, async () => {
    await mix();
    const timeline = await ok<{ scenes: { slot: string }[]; voices: { words: { id: string }[] }[] }>("timeline", { name: "mix" }, false);
    const [first, second] = timeline.scenes.map((s) => s.slot);
    const [w0, w1] = timeline.voices[0]!.words.map((w) => w.id);
    const music = (await ok("timeline", { name: "mix" }, false) as unknown as { audio: { tracks: { n: number; clips: { id: string }[] }[] } }).audio.tracks.find((t) => t.n === 2)!.clips[0]!.id;

    const answer = await ok<MentionsAnswer>(
      "mention",
      {
        name: "mix",
        mentions: [
          { kind: "scene", slot: second },
          { kind: "words", words: [w0, w1] },
          { kind: "audioClip", id: music },
          { kind: "comment", id: "c1" },
          { kind: "box", x: 0.5, y: 0.5, w: 0.25, h: 0.25, time: 1 },
        ],
      },
      false,
    );
    expect(answer.composition).toBe("mix");
    expect(answer.mentions.map((m) => [m.kind, m.found])).toEqual([["scene", true], ["words", true], ["audioClip", true], ["comment", true], ["box", true]]);
    expect(answer.mentions[0]).toMatchObject({ slot: second, start: 5, end: 10 });
    expect(answer.mentions[1]).toMatchObject({ label: '@words "One two"', clip: "voice", text: "One two", start: 4, scene: first });
    expect(answer.mentions[2]).toMatchObject({ label: "@A2 clip 1", track: 2, file: "music.wav" });
    expect(answer.mentions[3]).toMatchObject({ label: "@comment c1", words: "Too dark" });
    expect(answer.mentions[4]).toMatchObject({ scene: first, px: { x: 960 } });
  });

  it("resolves what is picked in the studio when it is given none", { timeout: 30_000 }, async () => {
    await mix();
    const open = await ok<{ scenes: { slot: string }[] }>("timeline", { name: "mix" }, false);
    expect((await call("PUT", "/api/studio", { composition: "mix", time: 1, selection: { scenes: [open.scenes[0]!.slot], comments: ["c1"] } })).statusCode).toBe(204);
    const answer = await ok<MentionsAnswer>("mention", { name: "mix", picked: true }, false);
    expect(answer.mentions.map((m) => m.kind)).toEqual(["scene", "comment"]);

    // The studio open on another composition has no picks to give.
    await call("PUT", "/api/studio", { composition: "other", time: 0, selection: { scenes: ["x"] } });
    const refused = await tool("mention", { name: "mix", picked: true }, false);
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/other/);
  });

  it("resolves an element picked on the picture by its path in an authored scene, it having no id (loose-ends/226)", { timeout: 60_000 }, async () => {
    expect((await call("POST", "/api/compositions", { name: "card", shots: [{ producer: "t", shot: "long" }] })).statusCode).toBe(201);
    const html = `<template id="title">
  <div id="title-root" data-composition-id="title" data-width="1920" data-height="1080">
    <div class="veil" style="position:absolute;inset:0"><div style="position:absolute;inset:0;opacity:0.5;background:#456"></div></div>
    <h2 id="title-heading">Chapter two</h2>
  </div>
  <script>
    (function () {
      var tl = gsap.timeline({ paused: true });
      tl.fromTo("#title-heading", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 0);
      window.__timelines["title"] = tl;
    })();
  </script>
</template>
`;
    const added = await call("POST", "/api/compositions/card/authored", { slot: "title", html, seconds: 2 });
    expect(added.statusCode, added.body).toBe(201);
    const start = (added.json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "title")!.start;
    const time = start + 1;
    expect((await call("PUT", "/api/studio", { composition: "card", time, selection: { elements: [{ slot: "title", path: "div[1]/div[1]", time }] } })).statusCode).toBe(204);
    const state = (await call("GET", "/api/studio")).json() as { selection: { elements: unknown[] } };
    expect(state.selection.elements).toEqual([{ slot: "title", path: "div[1]/div[1]", time }]);
    const answer = await ok<MentionsAnswer>("mention", { name: "card", picked: true }, false);
    expect(answer.mentions).toEqual([
      {
        label: "@title div[1]/div[1]",
        kind: "element",
        found: true,
        slot: "title",
        sceneStart: start,
        sceneEnd: start + 2,
        element: { path: "div[1]/div[1]", tag: "div", start, end: start + 2, text: null },
        inScene: { start: 0, end: 2 },
        time,
      },
    ]);
    // The path names nothing once the element is gone.
    const gone = await ok<MentionsAnswer>("mention", { name: "card", mentions: [{ kind: "element", slot: "title", path: "div[2]/div[1]" }] }, false);
    expect(gone.mentions[0]).toMatchObject({ found: false });
  });

  it("is refused for a composition that isn't there, and for no mentions and nothing picked", { timeout: 30_000 }, async () => {
    expect((await tool("mention", { name: "nope", mentions: [{ kind: "scene", slot: "a" }] }, false)).isError).toBe(true);
    await call("POST", "/api/compositions", { name: "bare", shots: [{ producer: "t", shot: "long" }] });
    expect((await call("POST", "/api/compositions/bare/mentions", {})).statusCode).toBe(400);
  });
});
