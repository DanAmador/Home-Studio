import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { LightMyRequestResponse } from "fastify";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JobsView, Recording } from "@homestudio/contract/api";
import type { NamedTrackQuery } from "@homestudio/contract/tracks";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";
import { BITS, bytesOf, heads, laughter, PEOPLE, REC, SPEAKERS, TRANSCRIPT } from "./tracks-fixtures";

/**
 * A real engine over a throwaway store with one library recording, `devlog/set.mp4` (20 s, picture and sound, made by
 * ffmpeg), the sidecars of a prepped set written by hand beside it (words, a laughter curve, who speaks, who is in the
 * picture, three bits, the index and a prep record), and an MCP client over inject, for the tracks tools and `cut_bits`
 * (prep-recipes#164). Nothing here reaches the owner's store. Needs ffmpeg on PATH.
 */

/** The words the transcriber answers with, and the hand-written transcript: the same five, inside the 20 s. */
export const WORDS = [
  { id: "w0", text: "so", start: 0.5, end: 0.8, confidence: null },
  { id: "w1", text: "I", start: 4, end: 4.2, confidence: null },
  { id: "w2", text: "said", start: 9.8, end: 10.4, confidence: null },
  { id: "w3", text: "no", start: 12, end: 12.3, confidence: null },
  { id: "w4", text: "later", start: 18, end: 18.5, confidence: null },
];

/** The scored bits, read now: a `laughs` query over the curve, and each bit's laughs per minute. */
export const LAUGHS: NamedTrackQuery = {
  id: "q-laughs",
  handle: "laughs",
  label: "Laughs",
  returns: "spans",
  params: { bar: { value: 0.6, min: 0, max: 1, step: 0.01, bar: { op: "channel", track: "sounds", label: "Laughter" } } },
  query: { op: "above", of: { op: "channel", track: "sounds", label: "Laughter" }, on: { param: "bar" } },
};
export const SCORED: NamedTrackQuery = {
  id: "q-scored",
  handle: "bits-scored",
  label: "Bits, scored",
  returns: "spans",
  query: { op: "score", of: { op: "spans", track: "bits" }, measures: { laughsPerMinute: { count: { op: "ref", handle: "laughs" }, perMinute: true } }, rank: { laughsPerMinute: 1 } },
};
export const LONG: NamedTrackQuery = {
  id: "q-long",
  handle: "long-bits",
  label: "Long bits",
  returns: "spans",
  query: { op: "minLength", of: { op: "spans", track: "bits" }, seconds: 3 },
};

let video: Promise<string> | null = null;
/** 20 s of picture and sound, made once for every test in the process. */
function media(): Promise<string> {
  video ??= (async () => {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-bits-media-")));
    const file = path.join(dir, "set.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=30:duration=20", "-f", "lavfi", "-i", "sine=frequency=330:duration=20", "-pix_fmt", "yuv420p", "-shortest", file]);
    return file;
  })();
  return video;
}

export interface BitsEngine {
  engine: Engine;
  store: string;
  /** Holds the transcriber: a words step that runs now waits until the returned function is called. */
  hold(): () => void;
  call(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown): Promise<LightMyRequestResponse>;
  /** Calls a tool on /mcp/compose (or /mcp with `write` false). */
  tool(name: string, args: Record<string, unknown>, write?: boolean): Promise<{ isError?: boolean; content: { text: string }[] }>;
  ok<T>(name: string, args: Record<string, unknown>, write?: boolean): Promise<T>;
  /** What the server tells a client that connects to /mcp/compose (or /mcp with `write` false). */
  instructions(write?: boolean): Promise<string | undefined>;
  close(): Promise<void>;
}

/** The engine, the recording dropped in and heard, and the prep's sidecars written. */
export async function startBits(): Promise<BitsEngine> {
  const made = await makeProducer();
  const store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  let gate: Promise<void> = Promise.resolve();
  const engine = await createEngine({
    config,
    adapters: { fake: { create: () => fake } },
    commitOf: async () => null,
    transcriber: async () => {
      await gate;
      return { model: "parakeet-tdt-0.6b-v3", words: WORDS };
    },
  });
  const call: BitsEngine["call"] = (method, url, payload) => engine.app.inject({ method, url, payload: payload as never });
  const dropped = await call("POST", "/api/library/recordings?folder=devlog&name=set.mp4", await readFile(await media()));
  if (dropped.statusCode !== 201) throw new Error(`The set wasn't dropped in: ${dropped.body}`);
  // Heard, and its arrival prep ended, before the sidecars are written over what it left.
  for (let i = 0; ; i++) {
    const r = (await call("GET", "/api/library/recordings/devlog/set.mp4")).json() as Recording;
    const jobs = (await call("GET", "/api/jobs")).json() as JobsView;
    if (r.transcript.state === "done" && jobs.lanes.preps.length === 0) break;
    if (i > 800) throw new Error("The set was never heard.");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const meta = path.join(store, "library", "devlog", ".meta");
  await mkdir(meta, { recursive: true });
  const write = (file: string, body: unknown) => writeFile(path.join(meta, file), Buffer.isBuffer(body) ? body : JSON.stringify(body));
  await write("set.mp4.sounds.u8", bytesOf([laughter(), new Array<number>(500).fill(0)]));
  await write("set.mp4.bits.json", BITS);
  await write("set.mp4.speakers.json", SPEAKERS);
  await write("set.mp4.people.json", PEOPLE);
  await write("set.mp4.transcript.json", { ...TRANSCRIPT, words: WORDS });
  await write("set.mp4.tracks.json", { recording: REC, seconds: 20, tracks: heads() });
  // The record the arrival's prep left is a real one (real keys), so the step the engine reads as done stays done under its key check; only what the fixture
  // wrote over (the transcript, now with its speakers) is told to it, and the bits step, which the default prep doesn't have, is the fixture's own.
  const recordFile = path.join(meta, "set.mp4.prep.json");
  const record = JSON.parse(await readFile(recordFile, "utf8")) as { version: 1; recipe: string; steps: Record<string, { outputs: Record<string, { size: number; mtimeMs: number }> }> };
  const transcript = await stat(path.join(meta, "set.mp4.transcript.json"));
  for (const out of Object.values(record.steps.words!.outputs)) Object.assign(out, { size: transcript.size, mtimeMs: transcript.mtimeMs });
  const step = (capability: string, module: string) => ({ capability, module, moduleVersion: "1.0.0", why: "", passedOver: [], key: `key-${capability}`, state: "done", outputs: {}, ranAt: "2026-10-27T00:00:00.000Z", seconds: 1 });
  await write("set.mp4.prep.json", { ...record, steps: { ...record.steps, bits: step("sections", "sections.claude") } });

  const injectFetch: FetchLike = async (url, init) => {
    const res = await engine.app.inject({ method: (init?.method ?? "GET") as "GET" | "POST", url: new URL(url).pathname, headers: Object.fromEntries(new Headers(init?.headers).entries()), payload: init?.body as string | undefined });
    const headers = new Headers();
    for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, String(value));
    return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers });
  };
  const tool: BitsEngine["tool"] = async (name, args, write = true) => {
    const c = new Client({ name: "test", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:80/mcp${write ? "/compose" : ""}`), { fetch: injectFetch }));
    try {
      return (await c.callTool({ name, arguments: args })) as Awaited<ReturnType<BitsEngine["tool"]>>;
    } finally {
      await c.close();
    }
  };
  const instructions: BitsEngine["instructions"] = async (write = true) => {
    const c = new Client({ name: "test", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:80/mcp${write ? "/compose" : ""}`), { fetch: injectFetch }));
    try {
      return c.getInstructions();
    } finally {
      await c.close();
    }
  };
  return {
    engine,
    store,
    instructions,
    hold: () => {
      let release!: () => void;
      gate = new Promise<void>((resolve) => (release = resolve));
      return () => release();
    },
    call,
    tool,
    ok: async <T>(name: string, args: Record<string, unknown>, write = true) => {
      const result = await tool(name, args, write);
      if (result.isError) throw new Error(`${name}: ${result.content[0]?.text}`);
      return JSON.parse(result.content[0]!.text) as T;
    },
    close: () => engine.close(),
  };
}

export { REC };
