import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { JobsView, ModelsView } from "@homestudio/contract/api";
import type * as Parakeet from "../src/compositions/parakeet";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { makeStore } from "./fixtures";
import { until } from "./prep-fixtures";

/**
 * Dropping in a video never downloads a model by itself (857). The whole way through the engine: a video comes in, its prep reaches the
 * words, the one line offers what they need, and a press fetches it. Only the model is small: Parakeet's files are a few bytes with
 * hashes of their own, and hearing with them answers one word, once they are there. Needs ffmpeg on PATH, as the library's tests do.
 */
const PIECES = vi.hoisted(() => ({ "encoder.onnx": "the encoder", "tokens.txt": "the tokens" }) as Record<string, string>);

vi.mock("../src/compositions/parakeet", async (original) => {
  const real = await original<typeof Parakeet>();
  const files = Object.entries(PIECES).map(([name, text]) => ({ name, bytes: text.length, sha256: createHash("sha256").update(text).digest("hex") }));
  const sherpaParakeet: typeof real.sherpaParakeet = (o) => async () => {
    for (const f of files) {
      const at = path.join(o.models, real.PARAKEET_DIR, f.name);
      if (!existsSync(at)) await o.fetcher!(real.parakeetUrl(f.name), at);
    }
    return { model: "parakeet", words: [{ text: "Hello", start: 0.1, end: 0.5 }] };
  };
  return { ...real, PARAKEET_FILES: files, sherpaParakeet };
});

const BYTES = Object.values(PIECES).join("").length;
const VIDEO = "/api/library/recordings/gigs/set.mp4";
let video: Buffer;
let engine: Engine;
let config: ReturnType<typeof resolveConfig>;
let asked: string[];
/** Lets the download that is held go on. */
let arrive: () => void;

const fetchModel: typeof fetch = async (input) => {
  asked.push(String(input));
  await new Promise<void>((go) => (arrive = go));
  return new Response(PIECES[path.basename(new URL(String(input)).pathname)]!);
};
const open = async () => (engine = await createEngine({ config, adapters: {}, commitOf: async () => "abc123", fetchModel }));
const get = async <T>(url: string) => (await engine.app.inject({ method: "GET", url })).json() as T;
const post = async <T>(url: string) => (await engine.app.inject({ method: "POST", url, payload: {} })).json() as T;
const line = async () => (await get<ModelsView>("/api/models")).line;
const drop = (name: string) => engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=gigs&name=${name}`, payload: video, headers: { "content-type": "application/octet-stream" } });
const quiet = () => until(async () => { const j = await get<JobsView>("/api/jobs"); return j.lanes.preps.length === 0 && j.ended.some((e) => e.kind === "prep"); }, 20_000, "the prep to end");
const words = async () => (await engine.app.inject({ method: "GET", url: `${VIDEO}/transcript` })).body;

beforeAll(async () => {
  const at = path.join(await mkdtemp(path.join(tmpdir(), "hs-asks-")), "set.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=2", "-f", "lavfi", "-i", "sine=duration=2", "-pix_fmt", "yuv420p", "-c:a", "aac", at]);
  video = await readFile(at);
});

beforeEach(async () => {
  asked = [];
  arrive = () => {};
  // A home of its own, so no model of this computer's is found and used; and whatever would go to the net by itself is seen.
  vi.stubEnv("HOME", await mkdtemp(path.join(tmpdir(), "hs-home-")));
  vi.stubGlobal("fetch", async (input: unknown) => {
    asked.push(`unasked: ${String(input)}`);
    throw new TypeError("fetch failed");
  });
  const store = await makeStore();
  config = resolveConfig({ port: 80, store, cacheDir: path.join(path.dirname(store), "cache"), producers: [] }, path.dirname(store), { HOMESTUDIO_FFMPEG: "ffmpeg" });
  await open();
});

afterEach(async () => {
  arrive();
  await engine.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("fetches nothing for a video that comes in until it is allowed, and the video is usable meanwhile", async () => {
  expect(await line()).toBeNull();
  expect((await drop("set.mp4")).statusCode).toBeLessThan(300);
  await until(async () => (await line()) !== null, 20_000, "the line to offer the download");
  await quiet();
  expect(asked).toEqual([]);
  expect(await line()).toEqual({ state: "offered", models: ["parakeet"], to: "hear the words in your videos", bytes: BYTES, done: 0, error: null });
  // Everything but its words is made, so it can be watched and edited.
  const { prep } = await get<{ prep: { steps: { id: string; state: string }[] } }>(VIDEO);
  expect(prep.steps.map((step) => [step.id, step.state])).toEqual([["probe", "done"], ["audio", "done"], ["peaks", "done"], ["words", "unavailable"]]);
  expect((await engine.app.inject({ method: "GET", url: `${VIDEO}/thumbnail` })).statusCode).toBe(200);
});

it("goes from offered to loading to gone, and then the words are there", async () => {
  await drop("set.mp4");
  await until(async () => (await line())?.state === "offered", 20_000, "the offer");
  await quiet();
  expect(await words()).not.toContain("Hello");

  expect((await post<ModelsView>("/api/models/parakeet/download")).line).toMatchObject({ state: "loading", done: 0, bytes: BYTES });
  await until(() => asked.length === 1, 5_000, "the first file to be asked for");
  arrive();
  await until(() => asked.length === 2, 5_000, "the second file to be asked for");
  expect(await line()).toMatchObject({ state: "loading", done: PIECES["encoder.onnx"]!.length });
  arrive();
  await until(async () => (await line()) === null, 5_000, "the line to go");
  await until(async () => (await words()).includes("Hello"), 20_000, "the words to be heard by themselves");
  expect(asked.every((url) => url.startsWith("https://"))).toBe(true);

  // Here by now: the next video is heard without a word about it.
  await drop("second.mp4");
  await until(async () => (await engine.app.inject({ method: "GET", url: "/api/library/recordings/gigs/second.mp4/transcript" })).body.includes("Hello"), 20_000, "the second video's words");
  expect(await line()).toBeNull();
  expect(asked).toHaveLength(2);
});

it("Not now puts it away, also over a restart and the next video, until a person asks for the words", async () => {
  await drop("set.mp4");
  await until(async () => (await line()) !== null, 20_000, "the offer");
  await quiet();
  expect((await post<ModelsView>("/api/models/not-now")).line).toBeNull();
  await engine.close();
  await open();
  await drop("second.mp4");
  await quiet();
  expect(await line()).toBeNull();
  await post(`${VIDEO}/prep`);
  await until(async () => (await line())?.state === "offered", 20_000, "the offer to be back");
  expect(asked).toEqual([]);
});
