import { existsSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stretchOf, type SourceCuts, type Workflow, type WorkflowRun } from "@homestudio/contract/api";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import type { TracksBrief } from "../src/tracks/tools";
import { Conductor } from "../src/workflows/conductor";
import type { CallTool, NodeEntry, Port, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { grow, next, plan, type Run } from "../src/workflows/run";
import { NOT_IN_A_TRY, tryCall } from "../src/workflows/try";
import { type BitsEngine, startBits } from "./bits-fixtures";
import { REC } from "./tracks-fixtures";

/**
 * Try on one clip (581): a run whose recording input carries `data.from` and `data.to` reads only that stretch, keeps the cuts it
 * marks on the run, and skips what dresses, reviews or exports. The pure parts, then the conductor on a real engine.
 */

const port = (name: string, kind: Port["kind"], list?: true): Port => ({ name, kind, description: "", ...(list ? { list } : {}) });
const builtin = (id: string) => BUILTINS.find((n) => n.id === id)!;
const stretch = { recording: REC, from: 6, to: 20 };
const tried: Ref = { kind: "recording", id: REC, data: { from: 6, to: 20 } };

describe("a try's stretch and tools", () => {
  it("reads the stretch off the first recording sent with from and to, and none off a whole run's", () => {
    expect(stretchOf({ recording: tried })).toEqual(stretch);
    expect(stretchOf({ recording: { kind: "recording", id: REC } })).toBeNull();
    expect(stretchOf({ bits: [{ kind: "bit", id: "b", data: { from: 1, to: 2 } }] })).toBeNull();
  });

  it("holds lines, spans and segments of the stretched recording to it, answers a cut itself, and leaves other recordings alone", async () => {
    const asked: [string, Record<string, unknown>][] = [];
    const call: CallTool = async (tool, args) => {
      asked.push([tool, args]);
      if (tool === "track_lines") return { lines: ["1 0:07 hi"], truncated: true, next: 25 };
      if (tool === "track_query") return { spans: [{ start: 1, end: 5 }, { start: 5, end: 8 }, { start: 10, end: 30 }], count: 3 };
      if (tool === "recording_tracks") return { tracks: [{ id: "bits", segments: [{ id: "a", start: 1, end: 5 }, { id: "b", start: 7, end: 9 }] }, { id: "words" }] };
      return { tool };
    };
    const t = tryCall(stretch, call);
    expect(await t("track_lines", { recording: REC, from: 0, limit: 400 })).toEqual({ lines: ["1 0:07 hi"] });
    expect(asked.at(-1)).toEqual(["track_lines", { recording: REC, from: 6, to: 20, limit: 400 }]);
    expect(await t("track_lines", { recording: REC, from: 20 })).toMatchObject({ lines: [] });
    expect(asked).toHaveLength(1);
    expect(await t("track_query", { recording: REC, handle: "laughs" })).toMatchObject({ spans: [{ start: 6, end: 8 }, { start: 10, end: 20 }], count: 2 });
    expect(await t("recording_tracks", { recording: REC })).toEqual({ tracks: [{ id: "bits", segments: [{ id: "b", start: 7, end: 9 }] }, { id: "words" }] });
    expect(await t("add_cut", { name: "set", title: "Closer", from: 11, to: 17 })).toEqual({ range: { id: "try-11-17", name: "Closer", from: 11, to: 17, try: true } });
    expect(asked.some(([tool]) => tool === "add_cut")).toBe(false);
    expect(await t("track_lines", { recording: "other/b.mp4", from: 0 })).toMatchObject({ next: 25 });
  });

  it("skips the steps that dress, review or export in a try, and not in a whole run", () => {
    const fake = (id: string, stage: NodeEntry["stage"], takes: Port[], makes: Port[]): NodeEntry => ({ id, version: "1", about: id, stage, takes, makes, params: { type: "object" }, lane: "instant", tool: `fake_${id}`, cache: false, family: "make", args: () => ({}), outputs: () => ({}) });
    const nodes = [fake("read", "read", [port("recording", "recording")], [port("bit", "bit")]), fake("dress", "dress", [port("bit", "bit")], [port("bit", "bit")])];
    const workflow: Workflow = { id: "w", name: "W", inputs: { recording: "recording" }, nodes: [{ id: "read", node: "read" }, { id: "dress", node: "dress", from: { bit: "read.bit" } }] };
    const moves = (input: Ref) => {
      const run: Run = plan(workflow, nodes, { recording: input }, {}, { id: "r", cap: 5 });
      for (let made = grow(run, nodes); made.length > 0; made = grow(run, nodes)) run.items.push(...made);
      Object.assign(run.items.find((i) => i.node === "read")!, { state: "done", outputs: { bit: { kind: "bit", id: "b" } } });
      return next(run, nodes).map((m) => [m.id, m.state, m.error]);
    };
    expect(moves(tried)).toEqual([["dress@run", "skipped", NOT_IN_A_TRY]]);
    expect(moves({ kind: "recording", id: REC })).toEqual([["dress@run", "queued", undefined]]);
  });
});

describe("a try on a real engine", () => {
  let b: BitsEngine;
  beforeAll(async () => {
    b = await startBits();
  });
  afterAll(() => b.close());

  /** The recording's sections as bits, read through `recording_tracks` as Analyse footage reads them. */
  const sections: NodeEntry = {
    id: "sections",
    version: "1",
    about: "sections",
    stage: "read",
    takes: [port("recording", "recording")],
    makes: [port("bits", "bit", true)],
    params: { type: "object" },
    lane: "instant",
    tool: "recording_tracks",
    cache: false,
    family: "analyse",
    args: (inputs) => ({ recording: (inputs.recording as Ref).id }),
    outputs: (answer) => {
      const track = (answer as TracksBrief).tracks.find((t) => t.segments && t.made.startsWith("sections:"))!;
      return { bits: track.segments!.map((s): Ref => ({ kind: "bit", id: s.id, data: { recording: REC, track: track.id, title: s.title ?? s.id, from: s.start, to: s.end } })) };
    },
  };
  const nodes = [sections, builtin("mark-cuts"), builtin("review")];
  const workflow: Workflow = {
    id: "three",
    name: "Three steps",
    inputs: { recording: "recording" },
    nodes: [
      { id: "read", node: "sections" },
      { id: "cut", node: "mark-cuts", from: { bit: "read.bits" } },
      { id: "review", node: "review", from: { cut: "cut.cut" } },
    ],
  };
  const real: CallTool = async (name, args) => {
    const tool = b.engine.operations.tools(true).find((t) => t.name === name)!;
    const { status, body } = await tool.call(args, "localhost:80");
    if (status >= 300) throw new Error(`${name} ${status}: ${JSON.stringify(body)}`);
    return body;
  };
  const conductor = () =>
    new Conductor({ store: new Store(b.store), nodes: () => nodes, call: real, hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: (name) => existsSync(path.join(b.store, "compositions", name, "composition.json")), compositionHead: async () => null });
  const until = async (c: Conductor, id: string, ok: (run: WorkflowRun) => boolean): Promise<WorkflowRun> => {
    for (let i = 0; ; i++) {
      const run = (await c.get(id))!;
      if (ok(run)) return run;
      if (i > 400) throw new Error(`Run ${id} never got there: ${JSON.stringify(run.items.map((x) => [x.id, x.state, x.error]))}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const ranges = async () => ((await b.call("GET", "/api/compositions/set/cuts")).json() as SourceCuts).ranges ?? [];

  it("refuses a stretch longer than a minute, or one that ends before it starts", async () => {
    const c = conductor();
    await c.start();
    await expect(c.run(workflow, { input: { recording: { ...tried, data: { from: 0, to: 61 } } } })).rejects.toThrow(/60 s at most/);
    await expect(c.run(workflow, { input: { recording: { ...tried, data: { from: 9, to: 9 } } } })).rejects.toThrow(/60 s at most/);
  });

  it("marks the stretch's cuts on the run only and skips the Review, and the same workflow run whole marks them on the source", async () => {
    const c = conductor();
    await c.start();
    const before = await ranges();
    const started = await c.run(workflow, { input: { recording: tried } });
    const run = await until(c, started.id, (r) => r.state === "done" || r.state === "failed");
    expect(run.state).toBe("done");
    const cuts = run.items.filter((i) => i.node === "cut").map((i) => (i.outputs!.cut as Ref).data);
    expect(cuts).toEqual([expect.objectContaining({ source: "set", try: true, from: 7, to: 9 }), expect.objectContaining({ source: "set", name: "Closer", try: true, from: 11, to: 17 })]);
    expect(run.items.filter((i) => i.node === "review").map((i) => [i.state, i.error])).toEqual([["skipped", NOT_IN_A_TRY], ["skipped", NOT_IN_A_TRY]]);
    expect(await ranges()).toEqual(before);

    const whole = await c.run(workflow, { input: { recording: { kind: "recording", id: REC } } });
    const parked = await until(c, whole.id, (r) => r.state === "parked" || r.state === "failed");
    expect(parked.state).toBe("parked");
    expect(parked.items.filter((i) => i.node === "cut")).toHaveLength(3);
    expect((await ranges()).length).toBeGreaterThan(before.length);
  });
});
