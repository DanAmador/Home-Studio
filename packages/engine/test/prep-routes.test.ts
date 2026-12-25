import { execFileSync } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { FolderPrepAnswer, JobsView, PrepJob, Worker } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";
import { fixtureLibrary, NUMBERS, numbersManifest, SUMS, sumsManifest, until, writeModule } from "./prep-fixtures";

/**
 * The prep wired into the engine: the analyser's lane, its routes and its three tools, over a store and a library of
 * a test's own and two fake command modules. Needs ffmpeg on PATH, as the library's tests do.
 */

let engine: Engine;
let media: string;
let ran: () => Promise<string[]>;

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  // A screen capture: picture only, so the library itself hears nothing.
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=2", "-pix_fmt", "yuv420p", path.join(media, "capture.mp4")]);
});

beforeEach(async () => {
  const made = await makeProducer();
  const store = await makeStore();
  const f = await fixtureLibrary();
  await writeModule(f.modules, numbersManifest(), NUMBERS);
  await writeModule(f.modules, sumsManifest(), SUMS);
  ran = f.ran;
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => "abc123", prep: { moduleFolders: [f.modules] } });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const drop = async (folder: string, name: string) =>
  engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=${folder}&name=${name}`, payload: await readFile(path.join(media, "capture.mp4")), headers: { "content-type": "application/octet-stream" } });
const jobs = async () => (await call("GET", "/api/jobs")).json() as JobsView;
const prep = { id: "fake", name: "Fake", steps: [{ id: "count", capability: "numbers", params: { scale: 2 } }, { id: "total", capability: "sums" }] };

const injectFetch: FetchLike = async (url, init) => {
  const res = await engine.app.inject({ method: (init?.method ?? "GET") as "GET" | "POST", url: new URL(url).pathname, headers: Object.fromEntries(new Headers(init?.headers).entries()), payload: init?.body as string | undefined });
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, String(value));
  return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers });
};
async function tools(write: boolean) {
  const c = new Client({ name: "test", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:80/mcp${write ? "/compose" : ""}`), { fetch: injectFetch }));
  return c;
}

describe("the prep routes", () => {
  it("lists the modules it found, and a prep saved in the store", async () => {
    const modules = (await call("GET", "/api/prep/modules?rescan=true")).json() as { modules: { id: string; builtin: boolean; error: string | null; runs: { ok: boolean; why?: string } | null }[] };
    // The engine's own are found beside the owner's: the library's four, and whatever else ships in packages/prep-modules.
    const own = modules.modules.filter((m) => m.builtin);
    expect(own.map((m) => m.id)).toEqual(expect.arrayContaining(["audio.ffmpeg", "peaks.ffmpeg", "probe.ffprobe", "words.parakeet"]));
    // Every one runs here, bar those made for another system (the Mac's Vision and SoundAnalysis ones on Linux and Windows) or for an NVIDIA card.
    expect(own.filter((m) => m.error !== null || (m.runs?.ok !== true && !/^needs ([a-z0-9 ]+, this is |cuda, which this machine hasn't$)/.test(m.runs?.why ?? ""))).map((m) => [m.id, m.error, m.runs])).toEqual([]);
    expect(modules.modules.filter((m) => !m.builtin).map((m) => [m.id, m.error, m.runs])).toEqual([["numbers.fake", null, { ok: true }], ["sums.fake", null, { ok: true }]]);
    expect((await call("PUT", "/api/preps/fake", prep)).statusCode).toBe(200);
    expect((await call("PUT", "/api/preps/other", prep)).json()).toMatchObject({ error: "bad_request", message: expect.stringContaining('isn\'t the "other"') });
    expect(((await call("GET", "/api/preps")).json() as { preps: { id: string }[] }).preps.map((p) => p.id)).toEqual(["default", "fake"]);
    expect((await call("GET", "/api/preps/nope")).statusCode).toBe(404);
  });

  it("preps a recording on the analyser: a 202 job, then done, then 200 queued false because every step is a hit", async () => {
    await drop("devlog", "capture.mp4");
    await call("PUT", "/api/preps/fake", prep);
    const queued = await call("POST", "/api/library/recordings/devlog/capture.mp4/prep", { recipe: "fake", requestedBy: "ui" });
    expect(queued.statusCode).toBe(202);
    const job = queued.json() as PrepJob;
    expect(job).toMatchObject({ kind: "prep", recording: "devlog/capture.mp4", recipe: "fake", state: "queued", requestedBy: "ui", commits: { homestudio: "abc123" }, worker: "analyser" });
    await until(async () => (await jobs()).ended.some((j) => j.id === job.id), 15_000, "the prep to end");
    const view = await jobs();
    expect(view.lanes.preps).toEqual([]);
    expect(view.ended.find((j) => j.id === job.id)).toMatchObject({ kind: "prep", state: "done" });
    expect(await ran()).toEqual(["numbers", "sums"]);
    // What the run made is read through the engine's track routes (HomeStudio#160).
    expect((await call("GET", "/api/library/recordings/devlog/capture.mp4/tracks")).statusCode).toBe(200);

    const again = await call("POST", "/api/library/recordings/devlog/capture.mp4/prep", { recipe: "fake" });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ queued: false, recording: { path: "devlog/capture.mp4" } });
    // Forced, a step runs again.
    const forced = await call("POST", "/api/library/recordings/devlog/capture.mp4/prep", { recipe: "fake", steps: ["count"], force: true });
    expect(forced.statusCode).toBe(202);
    expect((forced.json() as PrepJob).force).toEqual(["count"]);
    await until(async () => (await jobs()).ended.filter((j) => j.kind === "prep").length === 2, 15_000, "the second prep to end");
    expect(await ran()).toEqual(["numbers"]);
    expect((await call("GET", "/api/workers")).json() as Worker[]).toContainEqual(expect.objectContaining({ id: "analyser", kind: "analyser", state: "free", job: null }));
  });

  it("answers what can't be done: a prep that isn't there, a recording that isn't, a job that isn't or has ended", async () => {
    await drop("devlog", "capture.mp4");
    expect((await call("POST", "/api/library/recordings/devlog/capture.mp4/prep", { recipe: "nope" })).json()).toMatchObject({ error: "not_found", message: 'No prep "nope".' });
    await call("PUT", "/api/preps/fake", prep);
    expect((await call("POST", "/api/library/recordings/devlog/none.mp4/prep", { recipe: "fake" })).statusCode).toBe(404);
    expect((await call("POST", "/api/prep-jobs/nope/cancel")).statusCode).toBe(404);
    const job = (await call("POST", "/api/library/recordings/devlog/capture.mp4/prep", { recipe: "fake" })).json() as PrepJob;
    await until(async () => (await jobs()).ended.some((j) => j.id === job.id), 15_000, "the prep to end");
    expect((await call("POST", `/api/prep-jobs/${job.id}/cancel`)).json()).toMatchObject({ error: "conflict" });
    expect((await call("POST", `/api/prep-jobs/${job.id}/retry`, {})).json()).toMatchObject({ error: "conflict", message: expect.stringContaining("finished") });
  });

  it("preps a folder: the recordings with a step to run, and says which already have a job", async () => {
    await drop("devlog", "one.mp4");
    await drop("devlog", "two.mp4");
    await call("PUT", "/api/preps/fake", prep);
    const first = (await call("POST", "/api/library/folders/devlog/prep", { recipe: "fake" })).json() as FolderPrepAnswer;
    expect(first.queued.map((j) => j.recording)).toEqual(["devlog/one.mp4", "devlog/two.mp4"]);
    expect((await call("POST", "/api/library/folders/devlog/prep", { recipe: "fake" })).json()).toMatchObject({ queued: [], current: ["devlog/one.mp4", "devlog/two.mp4"] });
    await until(async () => (await jobs()).ended.length === 2, 20_000, "both preps to end");
    expect((await call("POST", "/api/library/folders/devlog/prep", { recipe: "fake" })).json()).toEqual({ queued: [], current: [] });
    expect(((await call("POST", "/api/library/folders/devlog/prep", { recipe: "fake", all: true })).json() as FolderPrepAnswer).queued).toHaveLength(2);
    expect((await call("POST", "/api/library/folders/nowhere/prep", {})).statusCode).toBe(404);
  });
});

describe("the prep tools", () => {
  it("are served on /mcp/compose only: prep, prep_folder and the destructive cancel_prep", async () => {
    const compose = await tools(true);
    const read = await tools(false);
    try {
      const all = (await compose.listTools()).tools;
      const names = all.map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(["prep", "prep_folder", "cancel_prep"]));
      expect((await read.listTools()).tools.map((t) => t.name)).not.toContain("prep");
      const find = (n: string) => all.find((t) => t.name === n)!;
      expect(find("cancel_prep")).toMatchObject({ annotations: { destructiveHint: true }, description: expect.stringMatching(/destructive/i) });
      expect(find("prep")).toMatchObject({ annotations: { readOnlyHint: false, openWorldHint: true } });
      const props = Object.keys((find("prep").inputSchema as { properties: Record<string, unknown> }).properties);
      expect(props).toEqual(expect.arrayContaining(["folder", "file", "recipe", "steps", "force"]));
      expect(props).not.toContain("requestedBy");

      await drop("devlog", "capture.mp4");
      await call("PUT", "/api/preps/fake", prep);
      const r = (await compose.callTool({ name: "prep", arguments: { folder: "devlog", file: "capture.mp4", recipe: "fake" } })) as { isError?: boolean; content: { text: string }[] };
      expect(r.isError ?? false).toBe(false);
      expect(JSON.parse(r.content[0]!.text)).toMatchObject({ kind: "prep", requestedBy: "agent", state: expect.stringMatching(/queued|running/) });
      await until(async () => (await jobs()).ended.length === 1, 15_000, "the prep to end");
    } finally {
      await compose.close();
      await read.close();
    }
  });
});
