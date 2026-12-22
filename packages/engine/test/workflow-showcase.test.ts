import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CompositionDetail, FilmJob, Workflow, WorkflowRun } from "@homestudio/contract/api";
import { loadConfiguration, useConfiguration } from "../src/configuration";
import { resolveConfig } from "../src/config";
import { writeConnection } from "../src/connections/youtube-store";
import type { VideoSnippet, VideoStatus, YouTubeApi } from "../src/connections/youtube-upload";
import type { Renderer } from "../src/renders";
import { createEngine, type Engine } from "../src/server";
import { Store } from "../src/store";
import type { CallTool, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { LABEL } from "../src/workflows/nodes/row-of-takes";
import { check } from "../src/workflows/run";
import { FakeProducer } from "./fake-producer";
import { makeStore, manifest } from "./fixtures";

/**
 * The game's short (734), on a throwaway store and a real engine loaded with the Game configuration: its saved workflow takes
 * three takes the film queue landed, a title and a description in one API call, makes their row, waits at Review (and still
 * waits after the engine restarts), then on the yes renders 9:16 at 1080 by 1920 and uploads once, private, under the title
 * typed. YouTube is faked under the real connector (its API and Google's token endpoint): nothing leaves the machine.
 */

const ID = "short-of-takes";
const TITLE = "Three builds, one range";
const DESCRIPTION = "Each take as the grid filmed it.";

let dir: string;
let shots: string;
let store: string;
let clip: string;
let engine: Engine;
let takes: Ref[];

const sends: { snippet: VideoSnippet; status: VideoStatus }[] = [];
const api: YouTubeApi = {
  async insert({ snippet, status, onProgress, bytes }) {
    sends.push({ snippet, status });
    onProgress(bytes);
    return { videoId: `vid${String(sends.length).padStart(8, "0")}`, privacyStatus: status.privacyStatus };
  },
};
// Google's token endpoint, faked: an access token for the stored refresh token.
const fetch_ = (async () => new Response(JSON.stringify({ access_token: "ya29.fake" }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
const env = { HOMESTUDIO_YOUTUBE_CLIENT_ID: "client-id", HOMESTUDIO_YOUTUBE_CLIENT_SECRET: "client-secret" };

/** Each render the engine asks for: the entry it renders and its quality. The video is the test clip, so the upload has real bytes. */
const renders: { entry: string; quality: string; root: string }[] = [];
const renderer: Renderer = {
  version: "0.0.0-test",
  render: async (folder, entry, output, quality) => {
    renders.push({ entry, quality, root: await readFile(path.join(folder, entry), "utf8") });
    await copyFile(clip, output);
  },
};

/** A producer that lands each take as the game does: its clip, data track and manifest with the name it gives the take. */
function producer() {
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "game");
  fake.filmAnswer = async (req) => {
    await mkdir(req.folder, { recursive: true });
    const { label, ...parameters } = req.parameters as { label?: string };
    const m = manifest({ recipe: req.recipe, parameters, width: 320, height: 180, frames: 30, ...(label ? { label, result: { status: "worked" } } : {}) });
    await writeFile(path.join(req.folder, "manifest.json"), JSON.stringify(m));
    await copyFile(clip, path.join(req.folder, "clip.mp4"));
    await writeFile(path.join(req.folder, "data.json"), JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ frame: i, t: i / 30 }))));
    return { state: "done", folder: req.folder, manifest: m };
  };
  return fake;
}

/** The engine as the owner runs it with the Game configuration: a start, or a restart on the same store. */
async function start(): Promise<Engine> {
  const config = resolveConfig({ port: 80, store, configuration: "game", producers: [{ id: "game", adapter: "unity", path: dir, shotsDir: shots }] }, dir, { HOMESTUDIO_PLUGINS: process.env.HOMESTUDIO_PLUGINS });
  return createEngine({ config, adapters: { unity: { create: producer } }, commitOf: async () => null, renderer, connections: { env, fetch_, api } });
}

const call: CallTool = async (name, args) => {
  const tool = engine.operations.tools(true).find((t) => t.name === name)!;
  const { status, body } = await tool.call(args, "localhost:80");
  if (status >= 300) throw new Error(`${name} ${status}: ${JSON.stringify(body)}`);
  return body;
};
const film = BUILTINS.find((n) => n.id === "film")!;

/** Films `shot` through the film queue, as the grid's Film does, and answers the takes the Film step makes of its job. */
async function filmed(shot: string, parameters: Record<string, unknown>): Promise<Ref[]> {
  const res = await engine.app.inject({ method: "POST", url: "/api/films", payload: { producer: "game", recipe: "pair", parameters, shot } });
  expect(res.statusCode).toBe(202);
  const id = (res.json() as FilmJob).id;
  for (let i = 0; i < 300; i++) {
    const mine = ((await engine.app.inject({ method: "GET", url: "/api/films" })).json() as FilmJob[]).find((j) => j.id === id)!;
    if (mine.state === "done") return (await film.outputs(mine, {}, call)).shots as Ref[];
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`${shot} never landed`);
}

const runOf = async (id: string) => (await engine.app.inject({ method: "GET", url: `/api/workflow-runs/${id}` })).json() as WorkflowRun;
const until = async (id: string, ok: (run: WorkflowRun) => boolean): Promise<WorkflowRun> => {
  for (let i = 0; ; i++) {
    const run = await runOf(id);
    if (ok(run)) return run;
    if (i > 1500) throw new Error(`Run ${id} never got there: ${JSON.stringify(run.items?.map((x) => [x.id, x.state, x.error]))}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
const item = (run: WorkflowRun, node: string) => run.items.find((i) => i.node === node)!;

/** Recursively reads every file under `root` as raw bytes, keyed by relative path, to assert byte-for-byte preservation. */
async function snapshotTree(root: string, base = root): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      for (const [k, v] of await snapshotTree(full, base)) out.set(k, v);
    } else if (entry.isFile()) {
      out.set(path.relative(base, full), await readFile(full));
    }
  }
  return out;
}

beforeAll(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-showcase-")));
  shots = path.join(dir, "video", "shots");
  await mkdir(shots, { recursive: true });
  clip = path.join(dir, "clip.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=1", "-pix_fmt", "yuv420p", clip]);
  store = await makeStore();
  // A channel connected, as the owner's Destinations leaves it; its API is the fake above.
  await writeConnection(new Store(store), { account: "test-channel@example.com", connectedAt: "2026-12-01T09:00:00.000Z", audited: false, refreshToken: "1//refresh" });
  engine = await start();
  takes = [
    ...(await filmed("range-grid/blast-bat", { card: "Blast", label: "Blast on Bat" })),
    ...(await filmed("range-grid/ice-sword", { card: "Ice" })),
    ...(await filmed("range-grid/fire-axe", { card: "Fire", label: "Fire Axe" })),
  ];
}, 120_000);

afterAll(async () => {
  await engine?.close();
  useConfiguration(null);
});

describe("the Game configuration's Short of takes workflow", () => {
  it("is saved in the game's configuration, not among the built-ins, and is only built-in steps wired right", async () => {
    const game = loadConfiguration("game");
    const saved = game.ownWorkflows.find((w) => w.id === ID)!;
    expect(saved).toMatchObject({ from: "configuration", inputs: { shots: "shots", title: "text", description: "text" } });
    expect(saved.nodes.map((n) => n.node)).toEqual(["row-of-takes", "format", "review", "render", "publish-youtube"]);
    expect(saved.nodes.find((n) => n.node === "row-of-takes")!.params).toEqual({ template: "short-template" });
    expect(saved.nodes.find((n) => n.node === "render")!.params).toEqual({ format: "9x16", quality: "delivery", full: false });
    expect(saved.nodes.find((n) => n.node === "publish-youtube")!.params).toEqual({ privacy: "private" });
    expect(check(saved, BUILTINS).problems).toEqual([]);
    // Every step it runs is one the configuration turns on.
    for (const n of saved.nodes) expect(game.parts.steps === "all" || game.parts.steps.includes(n.node), n.node).toBe(true);
    // The other configurations don't offer it.
    for (const other of ["everything", "acme", "comedian"]) expect(loadConfiguration(other).ownWorkflows.map((w) => w.id)).not.toContain(ID);
    const listed = (await engine.app.inject({ method: "GET", url: "/api/workflows" })).json() as Workflow[];
    expect(listed.find((w) => w.id === ID)).toMatchObject({ from: "configuration" });
    expect(listed.find((w) => w.id === ID)?.builtin).toBeUndefined();
  });

  it("from one API call on a store with no short-template, creates a 1080x1920 short-template, rows the takes and waits at Review; still waits after a restart; on the yes renders 1080 by 1920 and uploads once, private, under the title typed", async () => {
    // The throwaway store starts with no short-template.
    expect((await engine.app.inject({ method: "GET", url: "/api/compositions/short-template" })).statusCode).toBe(404);

    const input = { shots: takes, title: { kind: "text", id: TITLE }, description: { kind: "text", id: DESCRIPTION } };
    const res = await engine.app.inject({ method: "POST", url: `/api/workflows/${ID}/run`, payload: { input } });
    expect(res.statusCode, res.body).toBe(202);
    const id = (res.json() as WorkflowRun).id;

    const parked = await until(id, (r) => r.state === "parked" || r.state === "failed");
    expect(parked.state, JSON.stringify(parked.items.map((x) => [x.id, x.state, x.error]))).toBe("parked");
    expect(item(parked, "row").state).toBe("done");
    expect(item(parked, "review")).toMatchObject({ state: "parked", parked: "review" });
    expect(item(parked, "render").state).toBe("planned");
    expect(renders).toEqual([]);
    expect(sends).toEqual([]);

    // The row step created a plain 1080x1920 short-template in the store with one scene and a label line.
    const tplTl = (await call("timeline", { name: "short-template" })) as { width: number; height: number; scenes: { slot: string }[] };
    expect([tplTl.width, tplTl.height]).toEqual([1080, 1920]);
    expect(tplTl.scenes).toHaveLength(1);
    const tplDetail = (await engine.app.inject({ method: "GET", url: "/api/compositions/short-template" })).json() as CompositionDetail;
    const tplScene = tplDetail.shotsInOrder[0]!;
    expect(tplScene.elements.filter((e) => e.props["var-text"] === LABEL)).toHaveLength(1);
    expect(tplScene.cues.find((c) => c.id === `${tplScene.slot}-label`)).toMatchObject({ kind: "caption", textAt: "top" });

    // The row: three takes in order, titled and described as typed, with 9:16 at 1080 by 1920.
    const made = (item(parked, "row").outputs!.composition as Ref).id;
    expect(made).toBe("short-template-row");
    const detail = (await engine.app.inject({ method: "GET", url: `/api/compositions/${made}` })).json() as CompositionDetail;
    expect(detail.shotsInOrder.map((s) => s.shot)).toEqual(takes.map((t) => t.id));
    expect(detail).toMatchObject({ title: TITLE, about: DESCRIPTION });
    expect(detail.formats).toContainEqual({ id: "9x16", width: 1080, height: 1920 });

    // The engine stops and starts again while the run waits on the owner: it is still waiting there, nothing rendered or sent.
    await engine.close();
    engine = await start();
    await new Promise((resolve) => setTimeout(resolve, 200));
    const after = await runOf(id);
    expect(after.state).toBe("parked");
    expect(item(after, "review")).toMatchObject({ state: "parked", parked: "review" });
    expect(item(after, "render").state).toBe("planned");
    expect(renders).toEqual([]);
    expect(sends).toEqual([]);

    // The owner's yes.
    const yes = await engine.app.inject({ method: "POST", url: `/api/workflow-runs/${id}/continue`, payload: { all: true } });
    expect(yes.statusCode, yes.body).toBeLessThan(300);
    const done = await until(id, (r) => r.state === "done" || r.state === "failed");
    expect(done.state, JSON.stringify(done.items.map((x) => [x.id, x.state, x.error]))).toBe("done");

    // One render, delivery quality, of the 9:16 root: 1080 by 1920, never the composition's full size.
    expect(renders).toHaveLength(1);
    expect(renders[0]).toMatchObject({ entry: "index.9x16.html", quality: "delivery" });
    const [render] = item(done, "render").outputs!.render as Ref[];
    expect(render!.data).toMatchObject({ composition: made, format: "9x16" });
    const record = JSON.parse(await readFile(path.join(store, "renders", made, "9x16", render!.id, "render.json"), "utf8")) as { width: number; height: number; quality: string; full?: boolean };
    expect(record).toMatchObject({ width: 1080, height: 1920, quality: "delivery" });
    expect(record.full).toBeFalsy();

    // One upload, private, under the title and description typed; the render it sent is the file for TikTok by hand.
    expect(sends).toHaveLength(1);
    expect(sends[0]!.snippet).toMatchObject({ title: TITLE, description: DESCRIPTION });
    expect(sends[0]!.status.privacyStatus).toBe("private");
    expect(item(done, "publish").outputs!.sent).toEqual([expect.objectContaining({ kind: "render", id: render!.id, data: expect.objectContaining({ videoId: "vid00000001", privacy: "private", run: id }) })]);
  }, 120_000);

  it("uses an existing short-template and leaves it byte for byte the same", async () => {
    const card = `<template id="outro">
  <div id="outro-root" data-composition-id="outro" data-width="1080" data-height="1920"><h2 id="outro-words">Follow</h2></div>
  <script>window.__timelines["outro"] = gsap.timeline({ paused: true });</script>
</template>`;
    await call("add_authored_scene", { name: "short-template", slot: "outro", html: card, seconds: 1 });
    const tplDir = path.join(store, "compositions", "short-template");
    const before = await snapshotTree(tplDir);
    expect(before.size).toBeGreaterThan(0);

    const input = { shots: takes, title: { kind: "text", id: "Second run" }, description: { kind: "text", id: "Uses owner template." } };
    const res = await engine.app.inject({ method: "POST", url: `/api/workflows/${ID}/run`, payload: { input } });
    expect(res.statusCode, res.body).toBe(202);
    const id = (res.json() as WorkflowRun).id;

    const parked = await until(id, (r) => r.state === "parked" || r.state === "failed");
    expect(parked.state, JSON.stringify(parked.items.map((x) => [x.id, x.state, x.error]))).toBe("parked");
    const made = (item(parked, "row").outputs!.composition as Ref).id;
    expect(made).toBe("short-template-row-2");
    const detail = (await engine.app.inject({ method: "GET", url: `/api/compositions/${made}` })).json() as CompositionDetail;
    // The owner's outro card was carried over into the new composition, proving the existing template was used.
    expect(detail.shotsInOrder.map((s) => s.shot || s.slot)).toEqual([...takes.map((t) => t.id), "outro"]);

    // Every file in short-template is byte for byte identical to before the run.
    const after = await snapshotTree(tplDir);
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [file, bytes] of before) {
      expect(after.get(file)!.equals(bytes), `${file} changed`).toBe(true);
    }
  }, 120_000);
});
