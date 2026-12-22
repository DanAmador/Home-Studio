import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, Recording, SourceCuts } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import type { NodeEntry, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { type BitsEngine, startBits } from "./bits-fixtures";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";
import { REC } from "./tracks-fixtures";

/**
 * A source's cuts and the board's engine follow-ups (gig-stress-test 337): the source's kind and length, a dropped unit's span in
 * the source's seconds, a cut `rendered` by any finished render of its current state and `stale` once edited after it, and a dropped
 * unit restored as a new proposed cut no run holds. First on a stack (a composition), then on a recording. Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let media: string;

const WORDS = [
  { id: "w0", text: "One", start: 10, end: 10.3 },
  { id: "w1", text: "two.", start: 10.5, end: 11 },
  { id: "w2", text: "Three", start: 20, end: 20.3 },
];

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  ff("-f", "lavfi", "-i", "testsrc=size=160x90:rate=30:duration=30", "-f", "lavfi", "-i", "sine=frequency=330:duration=30", "-pix_fmt", "yuv420p", "-shortest", path.join(media, "cam.mp4"));
  ff("-f", "lavfi", "-i", "sine=frequency=440:duration=40", "-ac", "1", path.join(media, "rec.wav"));
  ff("-f", "lavfi", "-i", "sine=frequency=550:duration=30", "-ac", "1", path.join(media, "lapel.wav"));
});

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: WORDS }) });
  for (const file of ["cam.mp4", "rec.wav", "lapel.wav"]) await dropped(file);
});

afterEach(async () => {
  await engine.close();
});

type Method = "GET" | "PUT" | "POST" | "PATCH";
const call = (method: Method, url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const ok = async (method: Method, url: string, payload?: unknown) => {
  const res = await call(method, url, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as CompositionDetail;
};
const cutsOf = async (source: string) => (await call("GET", `/api/compositions/${encodeURIComponent(source)}/cuts`)).json() as SourceCuts;

async function dropped(file: string): Promise<void> {
  const res = await engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=g&name=${file}`, payload: await readFile(path.join(media, file)), headers: { "content-type": "application/octet-stream" } });
  expect(res.statusCode, res.body).toBe(201);
  for (let i = 0; i < 400; i++) {
    const r = (await engine.app.inject({ method: "GET", url: `/api/library/recordings/g/${file}` })).json() as Recording;
    if (r.transcript.state === "done" || r.transcript.state === "failed" || !r.voice) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`${file} was never heard`);
}

/** A stack as Stack makes one: its 0 s is the recorder's 5 s; 30 s long. */
async function stacked(): Promise<void> {
  await ok("POST", "/api/compositions", { name: "stack", shots: [], width: 160, height: 90 });
  await ok("POST", "/api/compositions/stack/recordings", { recording: "g/rec.wav", span: { from: 5, to: 35 } });
  const cam = await ok("POST", "/api/compositions/stack/recordings", { recording: "g/cam.mp4" });
  await ok("PATCH", `/api/compositions/stack/audio/clips/${cam.audio.clips.find((k) => k.recording === "g/cam.mp4")!.id}`, { volume: 0 });
  const lapel = await ok("POST", "/api/compositions/stack/recordings", { recording: "g/lapel.wav" });
  await ok("PATCH", "/api/compositions/stack/audio/tracks/2", { label: "lapel", voice: true });
  await ok("PATCH", `/api/compositions/stack/audio/clips/${lapel.audio.clips.find((k) => k.recording === "g/lapel.wav")!.id}`, { track: 2 });
}

const RUN = "20261101-000000-test-0001";
/** A run's file as the conductor writes it, in part: a pick that dropped a unit, the cut-bits item that cut a bit of the stack, its Review. */
async function runFile(cut: string, droppedUnit: Ref, run = RUN): Promise<void> {
  await mkdir(path.join(store, "workflow-runs"), { recursive: true });
  const item = (id: string, node: string, more: object) => ({ id, node, state: "done", ...more });
  await writeFile(
    path.join(store, "workflow-runs", `${run}.json`),
    JSON.stringify({
      id: run,
      workflow: "test",
      nodes: [{ id: "pick", node: "pick-shorts" }, { id: "cut", node: "cut-bits" }, { id: "review", node: "review" }],
      items: [
        item("pick@run", "pick", { outputs: { dropped: [droppedUnit] } }),
        item("cut@bit:bits-1", "cut", { parent: "pick@run", inputs: { composition: { kind: "composition", id: "stack", data: { recording: "g/rec.wav" } } } }),
        { ...item("review@bit:bits-1", "review", { parent: "pick@run", inputs: { composition: { kind: "composition", id: cut } } }), state: "parked" },
      ],
    }),
  );
}

/** Mark cuts marks reference 20 to 26.5 s (the stack's 15 to 21.5 s), as a run's item did, and the range is made a composition (349's Promote). */
async function cutOf(run = RUN): Promise<string> {
  const node = BUILTINS.find((n) => n.id === "cut-bits") as NodeEntry;
  const inputs: Record<string, Ref> = {
    bit: { kind: "bit", id: "bits-1", data: { recording: "g/rec.wav", from: 20, to: 26.5 } },
    composition: { kind: "composition", id: "stack", data: { recording: "g/rec.wav" } },
  };
  const tool = async (name: string, args: Record<string, unknown>) => {
    const { status, body } = await engine.operations.tools(true).find((t) => t.name === name)!.call(args, "127.0.0.1:80");
    if (status >= 300) throw new Error(`${name} answered ${status}: ${JSON.stringify(body)}`);
    return body;
  };
  node.args(inputs, {}, { run, item: "cut@bit:bits-1" });
  await node.before!(inputs, {}, tool);
  const cut = ((await node.outputs(null, inputs, tool)) as { cut: Ref }).cut;
  return ((await tool("promote_cut", { name: "stack", id: cut.id })) as { composition: string }).composition;
}

/** A finished render of `composition`, as the lane leaves it, begun at `startedAt`. */
async function rendered(composition: string, id: string, startedAt: Date): Promise<void> {
  const dir = path.join(store, "renders", composition, "9x16", id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "render.json"), JSON.stringify({ version: 1, id, composition, label: null, file: `${id}.mp4`, bytes: 1, width: 90, height: 160, seconds: 6.5, quality: "draft", format: "9x16", shots: [], commits: { homestudio: null, producers: {} }, hyperframes: "0", startedAt: startedAt.toISOString(), renderSeconds: 1 }));
}
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const UNIT: Ref = { kind: "bit", id: "bits-9", data: { recording: "g/rec.wav", track: "bits", title: "Left out", performer: "Ann", from: 30, to: 34, reason: "it never lands", marks: [{ name: "premise", at: 30.5 }] } };

describe("a stack's cuts", () => {
  it("says the source's kind and length, and each dropped unit's span in the source's seconds with its title and recording", async () => {
    await stacked();
    const cut = await cutOf();
    await runFile(cut, UNIT);
    const cuts = await cutsOf("stack");
    expect(cuts).toMatchObject({ source: "stack", kind: "composition", seconds: 30 });
    expect(cuts.cuts.map((c) => [c.name, c.from, c.to, c.state, c.review, c.run])).toEqual([[cut, 15, 21.5, "proposed", "review@bit:bits-1", RUN]]);
    // The recorder's 30 to 34 s is the stack's 25 to 29 s.
    expect(cuts.dropped).toEqual([{ unit: "bits-9", reason: "it never lands", run: RUN, item: "pick@run", title: "Left out", recording: "g/rec.wav", from: 25, to: 29 }]);
    // A unit of another recording, or with no span, is placed nowhere.
    await runFile(cut, { kind: "bit", id: "bits-9", data: { recording: "g/other.wav", from: 30, to: 34, reason: "x" } });
    expect((await cutsOf("stack")).dropped[0]).toMatchObject({ recording: "g/other.wav", from: null, to: null, title: null });
  });

  it("lists the units each run dropped, though a second run's items have the first's ids (340)", async () => {
    await stacked();
    const first = await cutOf();
    await runFile(first, UNIT);
    const RUN2 = "20261101-000000-test-0002";
    const second = await cutOf(RUN2);
    expect(second).toBe(`${first}-2`);
    await runFile(second, { ...UNIT, id: "bits-8" }, RUN2);
    const cuts = await cutsOf("stack");
    expect(cuts.cuts.map((c) => [c.name, c.run])).toEqual([[first, RUN], [second, RUN2]]);
    expect(cuts.dropped.map((d) => [d.run, d.unit])).toEqual([[RUN, "bits-9"], [RUN2, "bits-8"]]);
  });

  it("makes a cut rendered by any finished render of its current state, and its older render stale once the cut is edited", async () => {
    await stacked();
    const cut = await cutOf();
    await later(20);
    await rendered(cut, "older", new Date());
    let c = (await cutsOf("stack")).cuts[0]!;
    expect(c.state).toBe("rendered");
    expect(c.renders).toEqual([{ state: "done", render: "older", format: "9x16" }]);
    // Edited after it: the render is of an older cut. It is not rendered now, and the render says so.
    await later(20);
    await ok("PATCH", `/api/compositions/${cut}`, { title: "A new title" });
    c = (await cutsOf("stack")).cuts[0]!;
    expect(c.state).toBe("proposed");
    expect(c.renders).toEqual([{ state: "done", render: "older", format: "9x16", stale: true }]);
    // Rendered again: the new one is current, the old one stays stale.
    await later(20);
    await rendered(cut, "newer", new Date());
    c = (await cutsOf("stack")).cuts[0]!;
    expect(c.state).toBe("rendered");
    expect(c.renders.map((r) => [r.render, r.stale ?? false]).sort()).toEqual([["newer", false], ["older", true]]);
  });

  it("keeps a render current when only another format is added after it began: the run's carousel adding its stills (339)", async () => {
    await stacked();
    const cut = await cutOf();
    await later(20);
    await rendered(cut, "nine", new Date());
    await later(20);
    // The carousel step's edit, and another shape: neither changes what the 9:16 shows.
    await ok("POST", `/api/compositions/${cut}/formats`, { width: 1080, height: 1350, kind: "stills" });
    await ok("POST", `/api/compositions/${cut}/formats`, { width: 1080, height: 1080 });
    let c = (await cutsOf("stack")).cuts[0]!;
    expect(c.state).toBe("rendered");
    expect(c.renders).toEqual([{ state: "done", render: "nine", format: "9x16" }]);
    // An edit of the cut itself still makes it out of date.
    await ok("PATCH", `/api/compositions/${cut}`, { title: "A new title" });
    c = (await cutsOf("stack")).cuts[0]!;
    expect(c.renders).toEqual([{ state: "done", render: "nine", format: "9x16", stale: true }]);
  });

  it("restores a dropped unit as a new proposed cut of its span that no run holds, once", async () => {
    await stacked();
    const cut = await cutOf();
    await runFile(cut, UNIT);
    const res = await call("POST", "/api/compositions/stack/cuts/restore", { run: RUN, item: "pick@run", unit: "bits-9" });
    expect(res.statusCode, res.body).toBe(201);
    const made = res.json() as CompositionDetail;
    expect(made.name).toBe("rec-ann-bits-9");
    expect(made.cut).toEqual({ source: { source: "stack", kind: "composition", from: 25, to: 29, restored: true, dropped: `${RUN}:pick@run:bits-9` }, unit: { reason: "it never lands", marks: [{ name: "premise", at: 25.5 }] } });
    // Cut as a kept one is: the recorder's sound, the camera's scene, the lapel on its own track; 4 s long.
    expect(made.seconds).toBe(4);
    expect(made.audio.clips.map((k) => [k.recording, k.track, k.volume])).toEqual([["g/rec.wav", 1, 1], ["g/cam.mp4", 1, 0], ["g/lapel.wav", 2, 1]]);

    const cuts = await cutsOf("stack");
    expect(cuts.cuts.map((c) => [c.name, c.state, c.restored ?? false, c.run ?? null, c.review ?? null])).toEqual([
      [cut, "proposed", false, RUN, "review@bit:bits-1"],
      ["rec-ann-bits-9", "proposed", true, null, null],
    ]);
    expect(cuts.dropped[0]).toMatchObject({ unit: "bits-9", restored: "rec-ann-bits-9" });
    // Once; and a unit the run never dropped is not found.
    expect((await call("POST", "/api/compositions/stack/cuts/restore", { run: RUN, item: "pick@run", unit: "bits-9" })).statusCode).toBe(409);
    expect((await call("POST", "/api/compositions/stack/cuts/restore", { run: RUN, item: "pick@run", unit: "bits-1" })).statusCode).toBe(404);
    expect((await call("POST", "/api/compositions/stack/cuts/restore", { run: "no-such-run", item: "pick@run", unit: "bits-9" })).statusCode).toBe(404);
    // Like any change, one Undo takes the placement back.
    const undone = (await ok("POST", "/api/compositions/rec-ann-bits-9/undo")) as unknown as { composition: CompositionDetail };
    expect(undone.composition.audio.clips).toEqual([]);
  });
});

describe("a recording's cuts", () => {
  let b: BitsEngine;
  beforeEach(async () => {
    b = await startBits();
  });
  afterEach(async () => {
    await b.close();
  });

  it("says the recording's kind and length, and restores a dropped bit as the cut-bits path cuts a kept one", async () => {
    await b.call("POST", "/api/compositions", { name: "kept", shots: [], width: 160, height: 90, meta: { source: JSON.stringify({ source: REC, kind: "recording", from: 1, to: 5, run: RUN, item: "cut@bit:bits-1" }) } });
    await mkdir(path.join(b.store, "workflow-runs"), { recursive: true });
    const unit = { kind: "bit", id: "bits-2", data: { recording: REC, track: "bits", title: "Middle", from: 7, to: 9, reason: "its punchline isn't set up", marks: [{ name: "premise", at: 7.5 }] } };
    await writeFile(
      path.join(b.store, "workflow-runs", `${RUN}.json`),
      JSON.stringify({ id: RUN, workflow: "test", nodes: [{ id: "pick", node: "pick-shorts" }, { id: "cut", node: "cut-bits" }], items: [{ id: "pick@run", node: "pick", state: "done", outputs: { dropped: [unit] } }, { id: "cut@bit:bits-1", node: "cut", state: "done", parent: "pick@run" }] }),
    );
    const cutsUrl = `/api/compositions/${encodeURIComponent(REC)}/cuts`;
    const before = (await b.call("GET", cutsUrl)).json() as SourceCuts;
    expect(before).toMatchObject({ kind: "recording", seconds: 20 });
    expect(before.dropped).toEqual([{ unit: "bits-2", reason: "its punchline isn't set up", run: RUN, item: "pick@run", title: "Middle", recording: REC, from: 7, to: 9 }]);

    const res = await b.call("POST", cutsUrl + "/restore", { run: RUN, item: "pick@run", unit: "bits-2" });
    expect(res.statusCode, res.body).toBe(201);
    const made = res.json() as CompositionDetail;
    expect(made.name).toBe("set-bits-2");
    expect(made.cut).toEqual({ source: { source: REC, kind: "recording", from: 7, to: 9, restored: true, dropped: `${RUN}:pick@run:bits-2` }, unit: { reason: "its punchline isn't set up", marks: [{ name: "premise", at: 7.5 }] } });
    expect(made.seconds).toBe(2);
    const after = (await b.call("GET", cutsUrl)).json() as SourceCuts;
    expect(after.cuts.map((c) => [c.name, c.state, c.restored ?? false, c.run ?? null])).toEqual([["kept", "proposed", false, RUN], ["set-bits-2", "proposed", true, null]]);
    expect(after.dropped[0]!.restored).toBe("set-bits-2");
  });
});
