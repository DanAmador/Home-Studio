import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { WorkflowRun, CompositionDetail, CutRange, CutRangeAnswer, Recording, RenderJob, RenderRecord, SourceCuts } from "@homestudio/contract/api";
import { bringBack, joinNext, listed, splitAt, takeOut } from "../src/compositions/ranges";
import { resolveConfig } from "../src/config";
import type { Renderer } from "../src/renders";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A source's cuts as ranges (gig-stress-test 348): added by a person or by Claude's tool (each saying what made it), its edges moved by
 * the source's sentences, its state set, removed, each one change of the source that Undo and Redo take back; rendered straight from
 * the source in its own shape, labelled with its name, the render listed under it, and stale once its edges move. Needs ffmpeg on PATH.
 */

let engine: Engine;
/** Starts the engine over the test's store: again after a close, as a restart. */
let open: () => Promise<void>;
let store: string;
let media: string;

/** The source's words, in its seconds (the recording plays from 0): two sentences. */
const WORDS = [
  { id: "w0", text: "One", start: 10, end: 10.3 },
  { id: "w1", text: "two.", start: 10.5, end: 11 },
  { id: "w2", text: "Three", start: 20, end: 20.3 },
];

const renderer: Renderer = {
  version: "0.0.0",
  render: async (_folder, _entry, output) => {
    await writeFile(output, "mp4");
  },
};

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=30:duration=40", "-f", "lavfi", "-i", "sine=frequency=440:duration=40", "-pix_fmt", "yuv420p", "-shortest", path.join(media, "rec.mp4")]);
});

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  open = async () => {
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: WORDS }), renderer });
  };
  await open();
  const res = await engine.app.inject({ method: "POST", url: "/api/library/recordings?folder=g&name=rec.mp4", payload: await readFile(path.join(media, "rec.mp4")), headers: { "content-type": "application/octet-stream" } });
  expect(res.statusCode, res.body).toBe(201);
  for (let i = 0; i < 400; i++) {
    const r = (await engine.app.inject({ method: "GET", url: "/api/library/recordings/g/rec.mp4" })).json() as Recording;
    if (r.transcript.state === "done" || r.transcript.state === "failed") break;
    await later(25);
  }
  await ok("POST", "/api/compositions", { name: "src", shots: [], width: 160, height: 90 });
  await ok("POST", "/api/compositions/src/recordings", { recording: "g/rec.mp4" });
  // Its words placed (they are heard after the clip lands).
  for (let i = 0; i < 400 && !(await words()); i++) await later(25);
});

afterEach(async () => {
  await engine.close();
});

type Method = "GET" | "PUT" | "POST" | "DELETE";
const call = (method: Method, url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
async function ok<T = CompositionDetail>(method: Method, url: string, payload?: unknown): Promise<T> {
  const res = await call(method, url, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
}
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const words = async () => ((await ok<{ voices: { words: unknown[] }[] }>("GET", "/api/compositions/src/timeline")).voices.some((v) => v.words.length > 0));
const cuts = () => ok<SourceCuts>("GET", "/api/compositions/src/cuts");
const tool = async (name: string, args: Record<string, unknown>) => engine.operations.tools(true).find((t) => t.name === name)!.call(args, "127.0.0.1:80");
const log = async () => (await readFile(path.join(store, "compositions", "src", "edits.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { label: string; kind: string });

describe("a source's cuts as ranges", () => {
  it("adds a range a person made and one Claude made, each saying so, as changes Undo and Redo take back", async () => {
    const mine = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name: "The opener", from: 9.5, to: 11.5 });
    expect(mine.range).toMatchObject({ name: "The opener", from: 9.5, to: 11.5, seconds: 2, state: "proposed", madeBy: { by: "person" }, renders: [] });
    expect((await log()).at(-1)!.label).toBe('cut "The opener" added, 9.5–11.5 s');

    const res = await tool("add_cut", { name: "src", title: "The close", from: 19.5, to: 21, unit: { reason: "it lands", marks: [{ name: "payoff", at: 20.2 }] } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const claude = (res.body as CutRangeAnswer).range!;
    expect(claude).toMatchObject({ name: "The close", madeBy: { by: "claude", tool: "add_cut" }, unit: { reason: "it lands", marks: [{ name: "payoff", at: 20.2 }] } });
    expect((await cuts()).ranges.map((r) => r.name)).toEqual(["The opener", "The close"]);
    // The cut compositions (promoted) are listed beside them as ever.
    expect((await cuts()).cuts).toEqual([]);

    await ok("POST", "/api/compositions/src/undo");
    expect((await cuts()).ranges.map((r) => r.name)).toEqual(["The opener"]);
    await ok("POST", "/api/compositions/src/redo");
    expect((await cuts()).ranges.map((r) => r.name)).toEqual(["The opener", "The close"]);
  });

  it("moves an edge by a sentence of the source's words, and Undo puts it back", async () => {
    const { range } = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { from: 10, to: 11.5 });
    expect(range!.name).toBe("Cut at 0:10");
    // Its end's last word is "two." (11 s); the next sentence ends on "Three" (20.3 s), a breath after it.
    const moved = await ok<CutRangeAnswer>("POST", `/api/compositions/src/cuts/ranges/${range!.id}/edges`, { edge: "end", by: "sentence", step: 1 });
    expect([moved.range!.from, moved.range!.to]).toEqual([10, 20.8]);
    expect((await log()).at(-1)!.label).toBe('cut "Cut at 0:10" now 10–20.8 s');
    const back = await call("POST", `/api/compositions/src/cuts/ranges/${range!.id}/edges`, { edge: "end", by: "sentence", step: 1 });
    expect(back.statusCode).toBe(409);
    await ok("POST", "/api/compositions/src/undo");
    expect((await cuts()).ranges[0]).toMatchObject({ from: 10, to: 11.5 });
    // By seconds too.
    expect((await ok<CutRangeAnswer>("POST", `/api/compositions/src/cuts/ranges/${range!.id}/edges`, { from: 9 })).range).toMatchObject({ from: 9, to: 11.5 });
  });

  it("says who kept it, whether its run exports it by itself, and tells only that run", async () => {
    const { range } = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { from: 1, to: 5, run: "r1", item: "cut@bit:a" });
    const cut = { kind: "cut", id: range!.id, data: { source: "src" } };
    const item = (node: string, state: string, more: object = {}) => ({ id: `${node}@bit:a`, node, key: "bit:a", parent: null, state, inputs: {}, ...more });
    const run = (picture: string, review: object, render: string, state = "running") =>
      writeFile(path.join(store, "workflow-runs", "r1.json"), JSON.stringify({ id: "r1", workflow: "find-moments", state, startedAt: "2026-01-01T00:00:00.000Z", claude: { used: 0, cap: 0 }, input: {}, project: null, nodes: ["cut", "picture", "review", "render"].map((id) => ({ id, node: { cut: "cut-bits", picture: "better-picture" }[id] ?? id })), items: [item("cut", "done", { outputs: { cut } }), item("picture", picture), { ...item("review", "planned"), ...review }, item("render", render)] }));
    await mkdir(path.join(store, "workflow-runs"), { recursive: true });
    const now = async () => (await cuts()).ranges[0]!;
    const set = (state: string) => ok<CutRangeAnswer>("PUT", `/api/compositions/src/cuts/ranges/${range!.id}/state`, { state });

    await run("running", {}, "planned");
    expect((await now()).runExports).toBe(true);
    await set("approved");
    expect(await now()).toMatchObject({ state: "approved", decided: { by: "person" }, runExports: true });
    await set("rejected");
    expect((await now()).runExports).toBeUndefined();
    await set("proposed");
    expect((await now()).decided).toBeUndefined();
    await set("approved");
    // Stopped before the render, waiting for its answer still, ended, or cancelled: the owner exports it.
    for (const [picture, review, render, state] of [["failed", {}, "skipped", "failed"], ["done", { state: "parked", parked: "review", inputs: { cut } }, "planned", "parked"], ["done", { state: "done" }, "done", "done"], ["running", {}, "planned", "cancelled"]] as const) {
      await run(picture, review, render, state);
      expect((await now()).runExports, `${picture} ${render} ${state}`).toBeUndefined();
    }
    await run("done", { state: "done" }, "running");
    expect((await now()).runExports).toBe(true);
    // A step that takes every cut at once and hands each on gives its later steps a key of their own (Who said each word): not there yet, then there.
    const gathered = (more: object[]) =>
      writeFile(path.join(store, "workflow-runs", "r1.json"), JSON.stringify({ id: "r1", workflow: "find-moments", state: "running", startedAt: "2026-01-01T00:00:00.000Z", claude: { used: 0, cap: 0 }, input: {}, project: null, nodes: ["cut", "all", "look", "render"].map((id) => ({ id, node: id })), items: [item("cut", "done", { outputs: { cut } }), { ...item("all", more.length > 0 ? "done" : "running"), id: "all@run", key: "run", outputs: { cut: [cut] } }, ...more] }));
    await gathered([]);
    expect((await now()).runExports).toBe(true);
    const later = (render: string) => [{ ...item("look", "running", { inputs: { cut } }), key: "cut:x" }, { ...item("render", render), key: "cut:x" }];
    await gathered(later("planned"));
    expect((await now()).runExports).toBe(true);
    await gathered(later("failed"));
    expect((await now()).runExports).toBeUndefined();
  });

  it("tells the run it is of when a person keeps, rejects or un-rejects it on the clip itself, and says so to the run's page", async () => {
    const { range } = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { from: 1, to: 5, run: "r1", item: "cut@bit:a" });
    const review = { id: "review@run", node: "review", key: "run", parent: null, state: "parked", parked: "review", inputs: { cut: { kind: "cut", id: range!.id, data: { source: "src" } } } };
    await engine.close();
    await mkdir(path.join(store, "workflow-runs"), { recursive: true });
    await writeFile(path.join(store, "workflow-runs", "r1.json"), JSON.stringify({ id: "r1", workflow: "w", state: "parked", startedAt: "2026-01-01T00:00:00.000Z", claude: { used: 0, cap: 0 }, input: {}, project: null, params: {}, nodes: [{ id: "review", node: "review", from: { cut: "cut" } }], items: [review] }));
    await open();
    const run = () => ok<WorkflowRun>("GET", "/api/workflow-runs/r1");
    const set = (state: string) => ok<CutRangeAnswer>("PUT", `/api/compositions/src/cuts/ranges/${range!.id}/state`, { state });
    expect((await set("rejected")).range!.review).toBeUndefined();
    expect(await run()).toMatchObject({ state: "done", items: [{ state: "skipped", error: "rejected by the owner" }] });
    expect((await set("proposed")).range!.review).toEqual({ run: "r1", item: "review@run" });
    expect((await run()).state).toBe("parked");
    expect((await set("approved")).range!).toMatchObject({ state: "approved", approved: true });
    expect(await run()).toMatchObject({ state: "done", items: [{ state: "done", outputs: { approved: { id: "src", data: { cut: range!.id } } } }] });
  });

  it("sets a state, refuses what isn't one, and takes a range off", async () => {
    const { range } = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { from: 1, to: 5 });
    const at = `/api/compositions/src/cuts/ranges/${range!.id}`;
    expect(range!.approved).toBeUndefined();
    const approved = (await ok<CutRangeAnswer>("PUT", `${at}/state`, { state: "approved" })).range!;
    // `approved` says the owner's yes stands (497), which `state` stops saying once a render of it is done.
    expect([approved.state, approved.approved]).toEqual(["approved", true]);
    expect((await call("PUT", `${at}/state`, { state: "rendered" })).statusCode).toBe(400);
    expect((await call("PUT", "/api/compositions/src/cuts/ranges/nope/state", { state: "approved" })).statusCode).toBe(404);
    expect((await call("POST", "/api/compositions/src/cuts/ranges", { from: 5, to: 5.05 })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/src/cuts/ranges", { from: 45, to: 50 })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/gone/cuts/ranges", { from: 1, to: 5 })).statusCode).toBe(404);
    const gone = await ok<CutRangeAnswer>("DELETE", at);
    expect([gone.range, gone.ranges]).toEqual([null, []]);
    await ok("POST", "/api/compositions/src/undo");
    expect((await cuts()).ranges.map((r) => [r.id, r.state])).toEqual([[range!.id, "approved"]]);
  });

  it("renders a range from the source in its own shape, labelled with its name, listed under it, stale once its edges move", async () => {
    const { range } = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name: "Tino and the Do-Nothing Club!", from: 0, to: 6 });
    const res = await tool("render_cut", { name: "src", id: range!.id, quality: "draft" });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const [job] = (res.body as { jobs: RenderJob[] }).jobs;
    expect(job).toMatchObject({ composition: "src", label: "tino-and-the-do-nothing-club", format: "16x9", range: { from: 0, to: 6 }, cut: range!.id, requestedBy: "agent" });
    let listed = (await cuts()).ranges[0]!;
    // Its file is listed a moment before its job ends: done is when nothing of it still renders.
    const over = () => listed.renders.length > 0 && listed.renders.every((r) => r.state === "done");
    for (let i = 0; i < 400 && !over(); i++) (await later(25), (listed = (await cuts()).ranges[0]!));
    expect(listed.state).toBe("rendered");
    // A render needing no review is no approval.
    expect(listed.approved).toBeUndefined();
    expect(listed.renders).toEqual([{ state: "done", render: expect.stringMatching(/-tino-and-the-do-nothing-club$/), format: "16x9", from: 0, to: 6, file: expect.stringMatching(/^\/api\/renders\/src\/16x9\/.+\/render\.mp4$/) }]);
    const exported = (await ok<{ exports: { cut?: string | null; label: string | null }[] }>("GET", "/api/exports?composition=src")).exports;
    expect(exported.map((e) => [e.cut, e.label])).toEqual([[range!.id, "tino-and-the-do-nothing-club"]]);
    await ok("POST", `/api/compositions/src/cuts/ranges/${range!.id}/edges`, { to: 7 });
    listed = (await cuts()).ranges[0]!;
    expect([listed.state, listed.renders[0]!.stale]).toEqual(["stale", true]);
  });

  it("renders a range in the languages asked, refusing one its source doesn't speak (the Export panel's Each cut, 415)", async () => {
    const { range } = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name: "Spoken", from: 0, to: 2 });
    const res = await call("POST", `/api/compositions/src/cuts/ranges/${range!.id}/render`, { quality: "draft", languages: ["xx"] });
    expect([res.statusCode, res.body]).toEqual([400, expect.stringContaining("doesn't speak xx")]);
  });
});
describe("a cut made a composition (Promote, gig-stress-test 349)", () => {
  it("sets where a cut plays from as a change of its own, and marks who touched it", async () => {
    const { range } = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name: "The opener", from: 9.5, to: 11.5 });
    const started = await ok<CutRangeAnswer>("POST", `/api/compositions/src/cuts/ranges/${range!.id}/edges`, { start: 10 });
    expect(started.range).toMatchObject({ from: 9.5, to: 11.5, start: 10, edited: { by: "person" } });
    expect((await log()).at(-1)!.label).toBe('cut "The opener" plays from 10 s');
    expect((await call("POST", `/api/compositions/src/cuts/ranges/${range!.id}/edges`, { start: 12 })).statusCode).toBe(400);
    // A run's change of its own range doesn't touch it.
    const run = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name: "Run's", from: 20, to: 22, run: "r1", item: "cut@bit:x", node: "cut-bits@2.0.0", workflow: "w" });
    expect(run.range!.madeBy).toMatchObject({ by: "run", run: "r1", workflow: "w" });
    expect((await ok<CutRangeAnswer>("POST", `/api/compositions/src/cuts/ranges/${run.range!.id}/edges`, { start: 21, run: "r1", item: "hook@bit:x" })).range!.edited).toBeUndefined();
    // Its run's Review parked on it is listed with it, while the run's other items go on (a render running).
    await mkdir(path.join(store, "workflow-runs"), { recursive: true });
    const review = { id: "review@bit:x", node: "review", state: "parked", parked: "review", inputs: { cut: { kind: "cut", id: run.range!.id, data: { source: "src" } } } };
    await writeFile(path.join(store, "workflow-runs", "r1.json"), JSON.stringify({ id: "r1", state: "running", items: [review] }));
    expect((await cuts()).ranges.find((r) => r.id === run.range!.id)!.review).toEqual({ run: "r1", item: "review@bit:x" });
    await writeFile(path.join(store, "workflow-runs", "r1.json"), JSON.stringify({ id: "r1", state: "cancelled", items: [review] }));
    expect((await cuts()).ranges.find((r) => r.id === run.range!.id)!.review).toBeUndefined();
  });

  it("makes a range a composition of its span through the tool, linked both ways, as one change of the source Undo takes back; the composition stays", async () => {
    const { range } = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name: "The opener", from: 9.5, to: 11.5, start: 10, unit: { reason: "it opens", marks: [{ name: "premise", at: 10.5 }] } });
    const res = await tool("promote_cut", { name: "src", id: range!.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const promoted = res.body as CutRangeAnswer & { composition: string };
    expect(promoted.composition).toBe("the-opener");
    expect(promoted.range).toMatchObject({ id: range!.id, promoted: "the-opener" });
    // It plays the span from its start, and says what it was cut from and holds.
    const made = await ok("GET", "/api/compositions/the-opener");
    expect(made.cut).toEqual({ source: { source: "src", kind: "composition", from: 10, to: 11.5, cut: range!.id }, unit: { reason: "it opens", marks: [{ name: "premise", at: 10.5 }] } });
    expect(made.title).toBe("The opener");
    expect(made.seconds).toBeCloseTo(1.5, 2);
    // The source lists it as a cut of its own too, and the range's promotion is the last change of the source.
    expect((await cuts()).cuts.map((c) => c.name)).toEqual(["the-opener"]);
    expect((await log()).at(-1)!.label).toBe('cut "The opener" promoted to the-opener');
    // Twice is refused.
    expect((await tool("promote_cut", { name: "src", id: range!.id })).status).toBe(409);
    // Undo takes the link back; the composition is kept, and promoting again names a new one.
    await ok("POST", "/api/compositions/src/undo");
    expect((await cuts()).ranges.find((r) => r.id === range!.id)!.promoted).toBeUndefined();
    expect((await call("GET", "/api/compositions/the-opener")).statusCode).toBe(200);
    await ok("POST", "/api/compositions/src/redo");
    expect((await cuts()).ranges.find((r) => r.id === range!.id)!.promoted).toBe("the-opener");
    await ok("POST", "/api/compositions/src/undo");
    expect(((await tool("promote_cut", { name: "src", id: range!.id })).body as { composition: string }).composition).toBe("the-opener-2");
    // `as` names it; a taken name is refused then.
    const other = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name: "Second", from: 20, to: 22 });
    expect((await tool("promote_cut", { name: "src", id: other.range!.id, as: "the-opener" })).status).toBe(409);
    expect(((await tool("promote_cut", { name: "src", id: other.range!.id, as: "mine" })).body as { composition: string }).composition).toBe("mine");
    const listed = engine.operations.tools(true).find((t) => t.name === "promote_cut")!;
    expect(listed.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });
});

describe("taking words out inside one cut, bringing back, splitting and joining (549)", () => {
  const baseCut = (overrides: Partial<CutRange> = {}): CutRange => ({
    id: "r1",
    name: "The bit",
    from: 10,
    to: 20,
    state: "proposed",
    madeBy: { by: "person", at: "2026-11-09T00:00:00.000Z" },
    ...overrides,
  });

  it("pure helpers: takeOut merges overlaps and refuses touching edges; bringBack drops one or all; splitAt and joinNext round-trip; listed subtracts out", () => {
    const c0 = baseCut({
      look: { brand: "b", endSeconds: 2 },
      formats: ["9x16"],
      sounds: { "audio/v.m4a": "audio/v.clean.m4a" },
      pictures: { "g/rec.mp4": "refs/library/g/.meta/clean.mp4" },
      followed: { framing: "medium" },
      unit: { reason: "premise", marks: [{ name: "turn", at: 15 }], score: 4, group: "set" },
    });
    const c1 = takeOut(c0, { from: 12, to: 14 });
    expect(c1.out).toEqual([{ from: 12, to: 14 }]);
    // Overlapping and adjacent stretches merge.
    const c2 = takeOut(takeOut(c1, { from: 13.5, to: 15 }), { from: 15, to: 16 });
    expect(c2.out).toEqual([{ from: 12, to: 16 }]);
    // Disjoint second stretch keeps order.
    const c3 = takeOut(c2, { from: 17, to: 18 });
    expect(c3.out).toEqual([{ from: 12, to: 16 }, { from: 17, to: 18 }]);
    // Refuses touching from or to, outside, or reversed.
    expect(() => takeOut(c0, { from: 10, to: 12 })).toThrow(/touching its edges/);
    expect(() => takeOut(c0, { from: 18, to: 20 })).toThrow(/touching its edges/);
    expect(() => takeOut(c0, { from: 9, to: 12 })).toThrow(/touching its edges/);
    expect(() => takeOut(c0, { from: 15, to: 15 })).toThrow(/second to a later one/);

    // listed() subtracts sum(out) from seconds and marks old renders without matching out as stale.
    const renderPlain = { id: "ren1", composition: "src", cut: "r1", format: "16x9", file: "render.mp4", range: { from: 10, to: 20, sounds: c0.sounds, pictures: c0.pictures, look: c0.look } } as unknown as RenderRecord;
    const renderWithOut = { id: "ren2", composition: "src", cut: "r1", format: "16x9", file: "render.mp4", range: { from: 10, to: 20, out: c3.out, sounds: c0.sounds, pictures: c0.pictures, look: c0.look } } as unknown as RenderRecord;
    const listedWithOut = listed([c3], 60, [renderPlain, renderWithOut], [])[0]!;
    expect(listedWithOut.seconds).toBe(5);
    expect(listedWithOut.renders.map((r) => [r.render, r.stale ?? false])).toEqual([["ren1", true], ["ren2", false]]);

    // bringBack by index and all.
    const b0 = bringBack(c3, 0);
    expect(b0.out).toEqual([{ from: 17, to: 18 }]);
    expect(() => bringBack(b0, 1)).toThrow(/no taken-out stretch/);
    const bAll = bringBack(c3);
    expect(bAll.out).toBeUndefined();
    expect(listed([bAll], 60, [], [])[0]!.seconds).toBe(10);

    // splitAt copies look, formats, sounds, pictures, followed, unit and partitions out; joinNext restores it.
    const [left, right] = splitAt(c3, 16.5, "r2");
    expect(left).toMatchObject({ id: "r1", name: "The bit", from: 10, to: 16.5, out: [{ from: 12, to: 16 }] });
    expect(right).toMatchObject({
      id: "r2",
      name: "The bit (2)",
      from: 16.5,
      to: 20,
      out: [{ from: 17, to: 18 }],
      look: c0.look,
      formats: c0.formats,
      sounds: c0.sounds,
      pictures: c0.pictures,
      followed: c0.followed,
      unit: c0.unit,
    });
    // Copies are independent objects.
    right.formats!.push("1x1");
    expect(left.formats).toEqual(["9x16"]);
    expect(() => splitAt(c0, 10.05, "r2")).toThrow(/at least 0.1 s/);

    const joined = joinNext(left, right);
    expect(joined).toMatchObject({ id: "r1", from: 10, to: 20, out: [{ from: 12, to: 16 }, { from: 17, to: 18 }] });

    // Joining two cuts with a gap puts the gap into out.
    const gJoined = joinNext(baseCut({ id: "ga", from: 10, to: 12 }), baseCut({ id: "gb", from: 14, to: 18, out: [{ from: 15, to: 16 }] }));
    expect(gJoined).toMatchObject({ id: "ga", from: 10, to: 18, out: [{ from: 12, to: 14 }, { from: 15, to: 16 }] });
  });

  it("takes out words and brings them back as one Undo edit each, persisting pinned word edges and shifting with show cuts", async () => {
    const { range } = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name: "Whole", from: 9.5, to: 21 });
    expect(range!.seconds).toBe(11.5);

    // Take out w1 (10.5..11) by word id via MCP tool.
    const took = await tool("take_out_words", { name: "src", id: range!.id, from: "w1", to: "w1" });
    expect(took.status, JSON.stringify(took.body)).toBe(200);
    const afterFirst = (took.body as CutRangeAnswer).range!;
    expect(afterFirst.out).toEqual([{ from: 10.5, to: 11 }]);
    expect(afterFirst.seconds).toBe(11);
    expect(afterFirst.edited).toMatchObject({ by: "claude", tool: "take_out_words" });

    // Take out a second stretch by show seconds.
    const took2 = await ok<CutRangeAnswer>("POST", `/api/compositions/src/cuts/ranges/${range!.id}/out`, { from: 15, to: 17 });
    expect(took2.range!.out).toEqual([{ from: 10.5, to: 11 }, { from: 15, to: 17 }]);
    expect(took2.range!.seconds).toBe(9);

    // Stored in cuts.json v2 with word pin on w1.
    const raw = JSON.parse(await readFile(path.join(store, "compositions", "src", "cuts.json"), "utf8")) as { version: number; ranges: { out?: { from: { t: number; pin?: string }; to: { t: number; pin?: string } }[] }[] };
    expect(raw.version).toBe(2);
    expect(raw.ranges[0]!.out![0]).toEqual({ from: { t: 10.5, pin: "w1" }, to: { t: 11, pin: "w1" } });

    // Refuses touching the cut's edges (w0 starts at 10, 9.5 touches from; to: 21 touches to).
    expect((await call("POST", `/api/compositions/src/cuts/ranges/${range!.id}/out`, { from: 9.5, to: 10.3 })).statusCode).toBe(400);
    expect((await call("POST", `/api/compositions/src/cuts/ranges/${range!.id}/out`, { from: 20, to: 21 })).statusCode).toBe(400);

    // Render includes out on the queued job.
    const rendered = await ok<{ jobs: RenderJob[] }>("POST", `/api/compositions/src/cuts/ranges/${range!.id}/render`, { quality: "draft" });
    expect(rendered.jobs[0]!.range).toMatchObject({ from: 9.5, to: 21, out: [{ from: 10.5, to: 11 }, { from: 15, to: 17 }] });

    // Bring back the first stretch by index, then Undo brings it back out; then bring all back.
    const oneBack = await tool("bring_back_words", { name: "src", id: range!.id, at: 0 });
    expect(oneBack.status, JSON.stringify(oneBack.body)).toBe(200);
    expect((oneBack.body as CutRangeAnswer).range!.out).toEqual([{ from: 15, to: 17 }]);
    expect((oneBack.body as CutRangeAnswer).range!.seconds).toBe(9.5);
    await ok("POST", "/api/compositions/src/undo");
    expect((await cuts()).ranges[0]!.out).toEqual([{ from: 10.5, to: 11 }, { from: 15, to: 17 }]);

    const allBack = await ok<CutRangeAnswer>("POST", `/api/compositions/src/cuts/ranges/${range!.id}/back`, {});
    expect(allBack.range!.out).toBeUndefined();
    expect(allBack.range!.seconds).toBe(11.5);
    await ok("POST", "/api/compositions/src/undo");
    expect((await cuts()).ranges[0]!.seconds).toBe(9);
  });

  it("splits at a word and joins back, keeping the same played words, and joins separate cuts with a gap", async () => {
    const { range } = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name: "Set", from: 9.5, to: 21, unit: { reason: "clean", marks: [] } });
    const playedWords = async (list: readonly { from: number; to: number; out?: { from: number; to: number }[] }[]) => {
      const all = (await ok<{ voices: { words: { text: string; start: number; end: number }[] }[] }>("GET", "/api/compositions/src/timeline")).voices.flatMap((v) => v.words);
      return all
        .filter((w) => {
          const mid = (w.start + w.end) / 2;
          return list.some((r) => mid >= r.from && mid <= r.to && !(r.out ?? []).some((o) => mid >= o.from && mid <= o.to));
        })
        .map((w) => w.text);
    };
    const beforeWords = await playedWords([range!]);
    expect(beforeWords).toEqual(["One", "two.", "Three"]);

    // Split at w2 (20 s): left plays [9.5, 20] (One, two.), right plays [20, 21] (Three).
    const split = await tool("split_cut", { name: "src", id: range!.id, at: "w2" });
    expect(split.status, JSON.stringify(split.body)).toBe(200);
    const two = (split.body as CutRangeAnswer).ranges;
    expect(two.map((r) => [r.name, r.from, r.to])).toEqual([["Set", 9.5, 20], ["Set (2)", 20, 21]]);
    expect(await playedWords(two)).toEqual(beforeWords);

    // Join back: same played words, no out gap.
    const joined = await tool("join_cuts", { name: "src", id: range!.id });
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    const merged = (joined.body as CutRangeAnswer).ranges;
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ id: range!.id, from: 9.5, to: 21 });
    expect(merged[0]!.out).toBeUndefined();
    expect(await playedWords(merged)).toEqual(beforeWords);

    // Joining the last cut refuses with 409.
    expect((await call("POST", `/api/compositions/src/cuts/ranges/${range!.id}/join`, {})).statusCode).toBe(409);

    // Undo un-joins back into the two cuts.
    await ok("POST", "/api/compositions/src/undo");
    expect((await cuts()).ranges).toHaveLength(2);

    // Joining two cuts with a gap between them turns the gap into `out`.
    const a = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name: "First", from: 1, to: 3 });
    const b = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name: "Second", from: 5, to: 8 });
    const gapJoined = await ok<CutRangeAnswer>("POST", `/api/compositions/src/cuts/ranges/${a.range!.id}/join`, {});
    expect(gapJoined.range).toMatchObject({ id: a.range!.id, from: 1, to: 8, out: [{ from: 3, to: 5 }], seconds: 5 });
    expect(gapJoined.ranges.some((r) => r.id === b.range!.id)).toBe(false);
  });

  it("moves a cut's out stretches along with its edges when earlier words are taken out of the show", async () => {
    const { range } = await ok<CutRangeAnswer>("POST", "/api/compositions/src/cuts/ranges", { name: "Later", from: 19, to: 26 });
    const taken = await ok<CutRangeAnswer>("POST", `/api/compositions/src/cuts/ranges/${range!.id}/out`, { from: "w2", to: "w2" });
    expect(taken.range!.out).toEqual([{ from: 20, to: 20.3 }]);

    // Cut w0..w1 (at 10..11) from the show itself.
    const voiceId = (await ok<CompositionDetail>("GET", "/api/compositions/src")).audio.clips.find((c) => c.recording === "g/rec.mp4")!.id;
    await ok("POST", `/api/compositions/src/audio/clips/${voiceId}/cut`, { from: "w0", to: "w1" });

    const shifted = (await cuts()).ranges.find((r) => r.id === range!.id)!;
    const cutSpan = 19 - shifted.from;
    expect(cutSpan).toBeGreaterThan(0.5);
    expect(shifted.out![0]!.from).toBeCloseTo(20 - cutSpan, 2);
    expect(shifted.out![0]!.to).toBeCloseTo(20.3 - cutSpan, 2);
    expect(shifted.seconds).toBeCloseTo(6.7, 2);
  });
});
