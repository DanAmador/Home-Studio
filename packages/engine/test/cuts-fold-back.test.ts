import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import type { CompositionDetail, CutsFoldBack, ExportsView, Recording, SourceCuts } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import type { CutsBackfill } from "../src/compositions/cuts";
import { createEngine, type Engine } from "../src/server";
import type { NodeEntry, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Fold back (gig-stress-test 350): `POST /api/cuts/fold-back` makes a source's cut compositions ranges of it again and moves each
 * composition to the store's trash, its renders kept and listed as the range's. Dry unless `apply`; one edit of the source, which Undo
 * takes back. The cut is made as the owner's 16 were: by a run before ranges, given its provenance by the backfill (342). Needs ffmpeg.
 */

let engine: Engine;
let store: string;
let media: string;

const WORDS = [{ id: "w0", text: "One", start: 10, end: 10.3 }];
const RUN = "20261101-000000-test-0001";
const ITEM = "cut@bit:bits-1";
const BIT: Ref = { kind: "bit", id: "bits-1", data: { recording: "g/rec.wav", from: 20, to: 26.5, performer: "Ann", title: "The bus joke", reason: "it lands" } };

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

const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const ok = async (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) => {
  const res = await call(method, url, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as CompositionDetail;
};
const foldBack = async (body: { source?: string; apply?: boolean; edited?: boolean }) => {
  const res = await call("POST", "/api/cuts/fold-back", body);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as CutsFoldBack;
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

/** A finished render of `name` on disk, as the render lane leaves one: an mp4, or a carousel's slides. */
async function rendered(name: string, format: string, id: string, stills = false): Promise<void> {
  const dir = path.join(store, "renders", name, format, id);
  await mkdir(dir, { recursive: true });
  const media = stills ? { file: null, files: ["slide-01.jpg", "slide-02.jpg"], seconds: 0 } : { file: "render.mp4", seconds: 6.5 };
  await writeFile(path.join(dir, "render.json"), JSON.stringify({ version: 1, id, composition: name, label: null, ...media, bytes: 1, width: 90, height: 160, quality: "delivery", format, range: null, run: RUN, shots: [], commits: { homestudio: null, producers: {} }, hyperframes: "0", startedAt: new Date().toISOString(), renderSeconds: 1 }));
}

/** The owner's case: a cut composition a run made before ranges, its provenance backfilled, rendered as a 9:16 mp4 and a 4:5 carousel. */
async function ownersCut(): Promise<string> {
  await stacked();
  const { name } = await oldCut();
  // Before 348 there were no ranges: the one the node marks now goes.
  const range = (await cutsOf("stack")).ranges[0]!;
  expect((await call("DELETE", `/api/compositions/stack/cuts/ranges/${range.id}`)).statusCode).toBe(200);
  await backfill(true);
  await rendered(name, "9x16", "20261101-125501");
  await rendered(name, "4x5", "20261101-130415", true);
  return name;
}

const trashed = async () => (await readdir(path.join(store, ".trash", "compositions")).catch(() => [] as string[])).map((n) => n.replace(/-\d{4}-\d\d-\d\dT.*$/, ""));

describe("folding cut compositions back into ranges", () => {
  it("lists what it would do on a dry run and changes nothing", async () => {
    const name = await ownersCut();
    const dry = await foldBack({});
    expect(dry).toEqual({
      apply: false,
      ranges: [{ source: "stack", name: "Ann · The bus joke", composition: name, from: 15, to: 21.5, state: "approved", run: RUN, item: ITEM }],
      folded: [{ source: "stack", name: "Ann · The bus joke", composition: name, renders: 2, personEdits: 0 }],
      kept: [],
    });
    expect(await foldBack({ source: "stack" })).toEqual(dry);
    expect((await cutsOf("stack")).ranges).toEqual([]);
    expect((await call("GET", `/api/compositions/${name}`)).statusCode).toBe(200);
    expect((await call("POST", "/api/cuts/fold-back", { source: "nope" })).statusCode).toBe(404);
  });

  it("makes the cut a range of its source, moves the composition to the trash, keeps its renders as the range's, and Undo takes the range back", async () => {
    const name = await ownersCut();
    const done = await foldBack({ apply: true });
    expect(done).toMatchObject({ apply: true, ranges: [{ composition: name }], folded: [{ composition: name, renders: 2 }], kept: [] });
    expect((await call("GET", `/api/compositions/${name}`)).statusCode).toBe(404);
    expect(await trashed()).toContain(name);
    const board = await cutsOf("stack");
    expect(board.cuts).toEqual([]);
    expect(board.ranges).toHaveLength(1);
    const range = board.ranges[0]!;
    expect(range).toMatchObject({ name: "Ann · The bus joke", from: 15, to: 21.5, state: "rendered", foldedFrom: { composition: name, from: 15, to: 21.5 }, unit: { reason: "it lands" } });
    expect(range.promoted).toBeUndefined();
    expect(range.madeBy).toMatchObject({ by: "run", run: RUN, item: ITEM, workflow: "test" });
    expect(range.renders).toEqual([
      { state: "done", render: "20261101-130415", format: "4x5", from: 15, to: 21.5, files: [`/api/renders/${name}/4x5/20261101-130415/slide-01.jpg`, `/api/renders/${name}/4x5/20261101-130415/slide-02.jpg`] },
      { state: "done", render: "20261101-125501", format: "9x16", from: 15, to: 21.5, file: `/api/renders/${name}/9x16/20261101-125501/render.mp4` },
    ]);
    // Exports still lists both, under their run.
    const exports = (await call("GET", "/api/exports")).json() as ExportsView;
    expect(exports.exports.filter((e) => e.composition === name).map((e) => [e.format, e.run])).toEqual(expect.arrayContaining([["9x16", RUN], ["4x5", RUN]]));
    // Nothing more to do, and its edges moved make its renders out of date.
    expect(await foldBack({ apply: true })).toEqual({ apply: true, ranges: [], folded: [], kept: [] });
    await call("POST", `/api/compositions/stack/cuts/ranges/${range.id}/edges`, { from: 16, to: 21.5 });
    expect((await cutsOf("stack")).ranges[0]!.state).toBe("stale");
    // Undo twice: the edge, then the fold; the composition stays in the trash, its renders on disk.
    for (let i = 0; i < 2; i++) expect((await call("POST", "/api/compositions/stack/undo")).statusCode).toBeLessThan(300);
    expect((await cutsOf("stack")).ranges).toEqual([]);
    expect(existsSync(path.join(store, "renders", name, "9x16", "20261101-125501", "render.json"))).toBe(true);
  });

  it("keeps a composition the person changed since it was cut, linked to its range, until asked with `edited`", async () => {
    const name = await ownersCut();
    await ok("PATCH", `/api/compositions/${name}`, { title: "Bus joke, fixed" });
    const first = await foldBack({ apply: true });
    expect(first.folded).toEqual([]);
    expect(first.kept).toMatchObject([{ source: "stack", composition: name }]);
    expect(first.kept[0]!.why).toMatch(/^changed by you since it was cut \(1 edit: .*`edited: true`$/);
    const linked = (await cutsOf("stack")).ranges;
    expect(linked).toMatchObject([{ name: "Ann · The bus joke", promoted: name }]);
    expect((await call("GET", `/api/compositions/${name}`)).statusCode).toBe(200);
    // Linked now: nothing added again, and folded only when asked.
    expect(await foldBack({ apply: true })).toMatchObject({ ranges: [], folded: [] });
    const asked = await foldBack({ apply: true, edited: true });
    expect(asked).toMatchObject({ ranges: [], folded: [{ composition: name, personEdits: 1 }], kept: [] });
    expect((await cutsOf("stack")).ranges).toMatchObject([{ id: linked[0]!.id, foldedFrom: { composition: name }, state: "rendered" }]);
    expect((await call("GET", `/api/compositions/${name}`)).statusCode).toBe(404);
  });

  it("folds a range promoted to a composition without adding one, and keeps a composition another holds", async () => {
    await stacked();
    const add = async (from: number, to: number, title: string) =>
      ((await call("POST", "/api/compositions/stack/cuts/ranges", { from, to, name: title })).json() as { range: { id: string } }).range.id;
    const a = await add(2, 6, "A");
    const b = await add(10, 14, "B");
    const promote = async (id: string) => ((await call("POST", `/api/compositions/stack/cuts/ranges/${id}/promote`, {})).json() as { composition: string }).composition;
    const ca = await promote(a);
    const cb = await promote(b);
    await rendered(ca, "9x16", "r-a");
    await ok("POST", "/api/compositions", { name: "holder", shots: [], width: 160, height: 90 });
    await ok("POST", "/api/compositions/holder/compositions", { composition: cb });
    const done = await foldBack({ source: "stack", apply: true });
    expect(done.ranges).toEqual([]);
    expect(done.folded.map((f) => f.composition)).toEqual([ca]);
    expect(done.kept).toMatchObject([{ composition: cb, why: "holder holds it as a scene" }]);
    const ranges = (await cutsOf("stack")).ranges;
    expect(ranges.find((r) => r.id === a)).toMatchObject({ foldedFrom: { composition: ca }, state: "rendered" });
    expect(ranges.find((r) => r.id === a)!.promoted).toBeUndefined();
    expect(ranges.find((r) => r.id === b)!.promoted).toBe(cb);
    expect((await call("GET", `/api/compositions/${cb}`)).statusCode).toBe(200);
  });
});
