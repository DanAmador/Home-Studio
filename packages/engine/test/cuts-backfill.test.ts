import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, Recording, SourceCuts } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import type { CutsBackfill } from "../src/compositions/cuts";
import { createEngine, type Engine } from "../src/server";
import type { NodeEntry, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Cuts made before provenance (gig-stress-test 342): `POST /api/cuts/backfill` gives them the `meta:source` and `meta:unit` a cut made
 * now gets, from the run item that cut them. Dry unless `apply`; a cut that has provenance is left alone. Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let media: string;

const WORDS = [{ id: "w0", text: "One", start: 10, end: 10.3 }];
const RUN = "20261101-000000-test-0001";
const ITEM = "cut@bit:bits-1";
const BIT: Ref = { kind: "bit", id: "bits-1", data: { recording: "g/rec.wav", from: 20, to: 26.5, performer: "Ann", reason: "it lands" } };

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  ff("-f", "lavfi", "-i", "testsrc=size=160x90:rate=30:duration=30", "-f", "lavfi", "-i", "sine=frequency=330:duration=30", "-pix_fmt", "yuv420p", "-shortest", path.join(media, "cam.mp4"));
  ff("-f", "lavfi", "-i", "sine=frequency=440:duration=40", "-ac", "1", path.join(media, "rec.wav"));
});

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: WORDS }) });
  for (const file of ["cam.mp4", "rec.wav"]) {
    const res = await engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=g&name=${file}`, payload: await readFile(path.join(media, file)), headers: { "content-type": "application/octet-stream" } });
    expect(res.statusCode, res.body).toBe(201);
    for (let i = 0; i < 400; i++) {
      const r = (await engine.app.inject({ method: "GET", url: `/api/library/recordings/g/${file}` })).json() as Recording;
      if (r.transcript.state === "done" || r.transcript.state === "failed" || !r.voice) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const ok = async (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) => {
  const res = await call(method, url, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as CompositionDetail;
};
const backfill = async (apply?: boolean) => (await call("POST", "/api/cuts/backfill", apply === undefined ? {} : { apply })).json() as CutsBackfill;
const cutsOf = async (source: string) => (await call("GET", `/api/compositions/${encodeURIComponent(source)}/cuts`)).json() as SourceCuts;

/** A stack as Stack makes one: its 0 s is the recorder's 5 s. */
async function stacked(): Promise<void> {
  await ok("POST", "/api/compositions", { name: "stack", shots: [], width: 160, height: 90 });
  await ok("POST", "/api/compositions/stack/recordings", { recording: "g/rec.wav", span: { from: 5, to: 35 } });
  const cam = await ok("POST", "/api/compositions/stack/recordings", { recording: "g/cam.mp4" });
  await ok("PATCH", `/api/compositions/stack/audio/clips/${cam.audio.clips.find((k) => k.recording === "g/cam.mp4")!.id}`, { volume: 0 });
}

/** A cut the node makes now, so its provenance is what the backfill must match; then the provenance is taken off, as a cut made before 331 has none. */
async function oldCut(): Promise<{ name: string; meta: Record<string, string> }> {
  const node = BUILTINS.find((n) => n.id === "cut-bits") as NodeEntry;
  const inputs: Record<string, Ref> = { bit: BIT, composition: { kind: "composition", id: "stack", data: { recording: "g/rec.wav" } } };
  const tool = async (name: string, args: Record<string, unknown>) => {
    const { status, body } = await engine.operations.tools(true).find((t) => t.name === name)!.call(args, "127.0.0.1:80");
    if (status >= 300) throw new Error(`${name} answered ${status}: ${JSON.stringify(body)}`);
    return body;
  };
  node.args(inputs, {}, { run: RUN, item: ITEM });
  await node.before!(inputs, {}, tool);
  // Marked and made a composition (349); the old cut-bits item's output said the span in the reference's seconds.
  const cut = ((await node.outputs(null, inputs, tool)) as { cut: Ref }).cut;
  const name = ((await tool("promote_cut", { name: "stack", id: cut.id })) as { composition: string }).composition;
  const made: Ref = { kind: "composition", id: name, data: { recording: "g/rec.wav", from: (BIT.data!.from as number), to: BIT.data!.to as number } };
  const promoted = (await ok("GET", `/api/compositions/${made.id}`)).meta;
  // A cut made before 349 names no range: the provenance the backfill must match is the rest.
  const { cut: _range, ...source } = JSON.parse(promoted.source!) as Record<string, unknown>;
  const meta = { ...promoted, source: JSON.stringify(source) };
  await ok("PATCH", `/api/compositions/${made.id}`, { meta: {} });
  await mkdir(path.join(store, "workflow-runs"), { recursive: true });
  const item = (id: string, node: string, more: object) => ({ id, node, parent: null, state: "done", ...more });
  await writeFile(
    path.join(store, "workflow-runs", `${RUN}.json`),
    JSON.stringify({ id: RUN, workflow: "test", nodes: [{ id: "cut", node: "cut-bits" }], items: [item(ITEM, "cut", { inputs: { bit: BIT, composition: inputs.composition }, outputs: { composition: made } })] }),
  );
  return { name: made.id, meta };
}

describe("backfilling cuts made before provenance", () => {
  it("lists what it would write on a dry run and changes nothing", async () => {
    await stacked();
    const { name } = await oldCut();
    expect((await ok("GET", `/api/compositions/${name}`)).cut).toBeUndefined();
    for (const run of [await backfill(), await backfill(false)]) {
      expect(run).toMatchObject({ apply: false, kept: [], cuts: [{ name, source: "stack", from: 15, to: 21.5, run: RUN, item: ITEM, reason: "it lands" }] });
    }
    expect((await ok("GET", `/api/compositions/${name}`)).cut).toBeUndefined();
  });

  it("writes the provenance a cut made now gets, once, and the stack's board lists the cut", async () => {
    await stacked();
    const { name, meta } = await oldCut();
    expect(await backfill(true)).toMatchObject({ apply: true, cuts: [{ name }] });
    expect((await ok("GET", `/api/compositions/${name}`)).meta).toEqual(meta);
    expect(await backfill(true)).toMatchObject({ cuts: [], kept: [] });
    const board = await cutsOf("stack");
    expect(board.cuts.map((c) => [c.name, c.from, c.to, c.run, c.item, c.unit?.reason])).toEqual([[name, 15, 21.5, RUN, ITEM, "it lands"]]);
  });

  it("doesn't turn a render stale, and keeps the cut's other meta", async () => {
    await stacked();
    const { name } = await oldCut();
    await ok("PATCH", `/api/compositions/${name}`, { meta: { project: "gig" } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const dir = path.join(store, "renders", name, "9x16", "r1");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "render.json"), JSON.stringify({ version: 1, id: "r1", composition: name, label: null, file: "r1.mp4", bytes: 1, width: 90, height: 160, seconds: 6.5, quality: "draft", format: "9x16", shots: [], commits: { homestudio: null, producers: {} }, hyperframes: "0", startedAt: new Date().toISOString(), renderSeconds: 1 }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await backfill(true);
    expect((await ok("GET", `/api/compositions/${name}`)).meta.project).toBe("gig");
    expect((await cutsOf("stack")).cuts[0]!.renders).toEqual([{ state: "done", render: "r1", format: "9x16" }]);
  });

  it("keeps a cut whose stack is gone and says why", async () => {
    await stacked();
    const { name } = await oldCut();
    expect((await engine.app.inject({ method: "DELETE", url: "/api/compositions/stack" })).statusCode).toBeLessThan(300);
    const run = await backfill(true);
    expect(run.cuts).toEqual([]);
    expect(run.kept).toMatchObject([{ name, run: RUN }]);
    expect((await ok("GET", `/api/compositions/${name}`)).cut).toBeUndefined();
  });
});
