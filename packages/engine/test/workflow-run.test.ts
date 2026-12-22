import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentJob, CompositionDetail, CompositionHistory, EngineEvent, Job, RenderJob, RunCuts, SourceCuts, Workflow, WorkflowPlan, WorkflowRun } from "@homestudio/contract/api";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import type { TracksBrief } from "../src/tracks/tools";
import { Conductor, REJECTED } from "../src/workflows/conductor";
import type { CallTool, NodeEntry, Port, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { askedProblems, calls, check, grow, next, paramsOf, plan, type Run } from "../src/workflows/run";
import { type BitsEngine, startBits } from "./bits-fixtures";
import { REC } from "./tracks-fixtures";

/**
 * Workflow runs (workflows map, ticket 252): the pure plan and moves over fake nodes, then the conductor on a real engine
 * over a throwaway store with a prepped recording: two bits fanned out to real cut-bits, a Review park and Continue, a
 * fake lane node whose jobs end through the hub (one done, one failed), and the conductor stopped and started again
 * between them. Needs ffmpeg on PATH.
 */

const port = (name: string, kind: Port["kind"], list?: true): Port => ({ name, kind, description: "", ...(list ? { list } : {}) });
const builtin = (id: string) => BUILTINS.find((n) => n.id === id)!;
const fake = (id: string, lane: NodeEntry["lane"], takes: Port[], makes: Port[], outputs: NodeEntry["outputs"] = () => ({})): NodeEntry => ({
  id,
  version: "1",
  about: id,
  takes,
  makes,
  params: { type: "object", properties: { note: { type: "string", default: "hi" } } },
  lane,
  tool: `fake_${id.replace(/-/g, "_")}`,
  cache: false,
  family: "make",
  args: (inputs, params) => ({ inputs, params }),
  outputs,
});
/** The test's fake lane nodes: a post of an approved composition (renderer lane), a Claude ask over a bit (agent lane). */
const post = fake("post", "renderer", [port("approved", "approved")], [port("render", "render", true)], (answer) => ({
  render: ([] as RenderJob[]).concat(answer as RenderJob).map((j): Ref => ({ kind: "render", id: j.render ?? j.id })),
}));
const ask = fake("ask", "agent", [port("bit", "bit")], [port("bit", "bit")], (_answer, inputs) => ({ bit: inputs.bit! }));
const bitRef = (id: string): Ref => ({ kind: "bit", id, data: { recording: REC, track: "bits" } });

/**
 * cut-bits as it was before Mark cuts (349): a recording's unit cut into a composition of its own by the `cut_bits` tool, named
 * `<file>-<group>-<unit>`, saying the run's item and the unit. The conductor's tests of a run's cut compositions (330, 340) stand on it;
 * Mark cuts' own are in cut-bits.test.ts and workflow-stack.test.ts, and the route tests below run the real one.
 */
const cutComposition: NodeEntry = {
  ...fake("cut-bits", "instant", [port("bit", "bit")], [port("composition", "composition")]),
  tool: "cut_bits",
  args: (inputs, _params, at) => {
    const bit = inputs.bit as Ref;
    const d = bit.data ?? {};
    const group = typeof d.group === "string" ? d.group : undefined;
    const name = ["set", group, bit.id].filter(Boolean).join("-").toLowerCase();
    const unit = d.reason ? { reason: d.reason, marks: d.marks, score: d.score, group } : undefined;
    return { recording: String(d.recording), name, segments: [bit.id], track: d.track ?? "bits", ...(at ? { source: { run: at.run, item: at.item } } : {}), ...(unit ? { unit } : {}) };
  },
  outputs: (answer) => ({ composition: { kind: "composition", id: (answer as { composition: string }).composition } }),
};

describe("a run's plan and moves, without an engine", () => {
  const source = fake("src", "instant", [port("recording", "recording")], [port("bits", "bit", true)]);
  const cut = fake("cut", "instant", [port("bit", "bit")], [port("composition", "composition")]);
  const nodes = [source, cut, builtin("review"), post, ask];
  const workflow: Workflow = {
    id: "shorts",
    name: "Shorts",
    inputs: { recording: "recording" },
    nodes: [
      { id: "bits", node: "src" },
      { id: "cut", node: "cut", from: { bit: "bits.bits" } },
      { id: "review", node: "review", from: { composition: "cut.composition" } },
      { id: "post", node: "post", from: { approved: "review.approved" }, params: { note: "yo" } },
    ],
  };
  const rec: Ref = { kind: "recording", id: REC };
  const settle = (run: Run, id: string, state: "done" | "failed", outputs?: Run["items"][number]["outputs"]) => Object.assign(run.items.find((i) => i.id === id)!, { state, outputs });
  const growAll = (run: Run, among = nodes) => {
    for (let made = grow(run, among); made.length > 0; made = grow(run, among)) run.items.push(...made);
  };
  const apply = (run: Run) => {
    for (const m of next(run, nodes)) Object.assign(run.items.find((i) => i.id === m.id)!, { state: m.state, ...(m.parked ? { parked: m.parked } : {}), ...(m.inputs ? { inputs: m.inputs } : {}), ...(m.leftOut ? { leftOut: m.leftOut } : {}) });
  };

  it("finds each problem of a workflow with its path", () => {
    expect(check(workflow, nodes).problems).toEqual([]);
    const bad: Workflow = {
      id: "bad",
      name: "Bad",
      nodes: [
        { id: "bits", node: "src" },
        { id: "nope", node: "no-such-node" },
        { id: "cut", node: "cut", from: { bit: "gone.bits", other: "bits.bits" }, params: { colour: 1 } },
        { id: "post", node: "post", from: { approved: "cut.composition" } },
        { id: "early", node: "review", from: { composition: "late.composition" } },
        { id: "late", node: "cut", from: { bit: "bits.bits" } },
      ],
    };
    expect(check(bad, nodes).problems).toEqual([
      "nodes[0].from.recording: nothing feeds it: name a step's output (`<step>.<port>`) or a run input.",
      'nodes[1].node: no node "no-such-node".',
      'nodes[2].from.other: "cut" takes no "other".',
      'nodes[2].params.colour: "cut" has no param "colour".',
      'nodes[2].from.bit: no step "gone" above this one.',
      "nodes[3].from.approved: it takes approved, and cut.composition is composition.",
      'nodes[4].from.composition: no step "late" above this one.',
    ]);
  });

  it("accepts a param left open to a run input, refuses one the workflow doesn't list, and reads it from the run input", () => {
    const nodes = [source, cut];
    const open = (inputs: Workflow["inputs"]): Workflow => ({ id: "w", name: "w", inputs, nodes: [{ id: "cut", node: "cut", from: { bit: "bit", note: "words" } }] });
    expect(check(open({ bit: "bit", words: "text" }), nodes).problems).toEqual([]);
    expect(check(open({ bit: "bit" }), nodes).problems.join(" ")).toContain("nodes[0].from.note");
    const run = plan(open({ bit: "bit", words: "text" }), nodes, { bit: { kind: "bit", id: "b" }, words: { kind: "text", id: "go" } });
    expect(paramsOf(run, nodes, "cut")).toMatchObject({ note: "go" });
  });

  it("accepts a required param left open, reads an asked number as a number, and refuses a bad one with its path", () => {
    const many: NodeEntry = { ...fake("many", "instant", [port("bit", "bit")], []), params: { type: "object", properties: { brand: { type: "string" }, count: { type: "number", minimum: 1 } }, required: ["brand"] } };
    const flow = (count: string): Workflow => ({ id: "w", name: "w", inputs: { bit: "bit", brand: "text", count: "text" }, nodes: [{ id: "many", node: "many", from: { bit: "bit", brand: "brand", count: "count" } }] });
    expect(check(flow("5"), [many]).problems).toEqual([]);
    expect(check({ ...flow("5"), nodes: [{ id: "many", node: "many", from: { bit: "bit", count: "count" } }] }, [many]).problems.join(" ")).toContain("nodes[0].params.brand: the node needs it.");
    const sent = (count: string) => ({ bit: { kind: "bit" as const, id: "b" }, brand: { kind: "text" as const, id: "acme" }, count: { kind: "text" as const, id: count } });
    expect(paramsOf(plan(flow("5"), [many], sent("5")), [many], "many")).toMatchObject({ brand: "acme", count: 5 });
    const bad = plan(flow("abc"), [many], sent("abc"));
    expect(paramsOf(bad, [many], "many").count).toBe("abc");
    expect(askedProblems(bad, [many])).toEqual(["nodes[0].params.count: must be number."]);
    expect(askedProblems(plan(flow("0"), [many], sent("0")), [many])).toEqual(["nodes[0].params.count: must be >= 1."]);
    expect(askedProblems(plan(flow("5"), [many], sent("5")), [many])).toEqual([]);
  });

  it("types a prep step by its recipe: bits only when the recipe has a sections step, and refuses an unknown recipe and a read of bits it doesn't make", () => {
    const recipe = (id: string, ...caps: string[]) => ({ id, name: id, steps: caps.map((capability) => ({ id: capability, capability })) });
    const preps = new Map([recipe("sets", "words", "sections"), recipe("plain", "words")].map((r) => [r.id, r]));
    const named = { prep: (id: string) => preps.get(id) };
    const prepFlow = (recipe: string, read = false): Workflow => ({
      id: "p",
      name: "p",
      inputs: { recording: "recording" },
      nodes: [{ id: "prep", node: "prep", params: { recipe } }, ...(read ? [{ id: "cut", node: "cut", from: { bit: "prep.bits" } }] : [])],
    });
    const prepNodes = [builtin("prep"), ...nodes];
    const makes = (recipe: string) => check(prepFlow(recipe), prepNodes, named).ports.prep!.makes.map((m) => m.name);
    expect(makes("sets")).toEqual(["tracks", "bits"]);
    expect(makes("plain")).toEqual(["tracks"]);
    expect(check(prepFlow("nope"), prepNodes, named).problems).toEqual(['nodes[0].params.recipe: no prep "nope".']);
    expect(check(prepFlow("plain", true), prepNodes, named).problems).toEqual(['nodes[1].from.bit: "prep" makes no "bits".']);
    expect(check(prepFlow("sets", true), prepNodes, named).problems).toEqual([]);
  });

  it("Review sync parks only when some clip is under the threshold, and passes a sure set through", () => {
    const offsets = (...confidence: number[]): Ref => ({ kind: "offsets", id: "o", data: { reference: "g/r.m4a", clips: confidence.map((c, i) => ({ recording: `g/c${i}.wav`, offset_s: i, confidence: c })) } });
    const sync = fake("sync", "instant", [port("recording", "recording")], [port("offsets", "offsets")]);
    const flow: Workflow = { id: "s", name: "S", inputs: { offsets: "offsets" }, nodes: [{ id: "rs", node: "review-sync" }, { id: "p", node: "p", from: { offsets: "rs.offsets" } }] };
    const ns = [sync, builtin("review-sync"), fake("p", "instant", [port("offsets", "offsets")], [])];
    const move = (value: Ref, overrides: Run["overrides"] = {}) => next(plan(flow, ns, { offsets: value }, overrides), ns)[0];
    expect(move(offsets(0.99, 0.12))).toMatchObject({ id: "rs@run", state: "parked", parked: "review" });
    expect(move(offsets(0.99, 0.99))).toMatchObject({ id: "rs@run", state: "done" });
    // The threshold is the node's param: 0.6 by default, 0.4 lets the 0.5 one pass.
    expect(move(offsets(0.99, 0.5))).toMatchObject({ state: "parked" });
    expect(move(offsets(0.99, 0.5), { rs: { threshold: 0.4 } })).toMatchObject({ state: "done" });
  });

  it("plans the run as far as it is known, fans out over the list once it is made, parks the review and skips below a failure", () => {
    const run = plan(workflow, nodes, { recording: rec });
    // The bits aren't known until the source has run: one item.
    expect(run.items.map((i) => [i.id, i.state])).toEqual([["bits@run", "planned"]]);
    expect(next(run, nodes)).toEqual([{ id: "bits@run", state: "queued", inputs: { recording: rec } }]);
    settle(run, "bits@run", "done", { bits: [bitRef("b1"), bitRef("b2")] });
    growAll(run);
    expect(run.items.map((i) => [i.id, i.parent, i.key])).toEqual([
      ["bits@run", null, "run"],
      ["cut@bit:b1", "bits@run", "bit:b1"],
      ["cut@bit:b2", "bits@run", "bit:b2"],
      ["review@bit:b1", null, "bit:b1"],
      ["review@bit:b2", null, "bit:b2"],
      ["post@bit:b1", null, "bit:b1"],
      ["post@bit:b2", null, "bit:b2"],
    ]);
    apply(run);
    expect(run.items.filter((i) => i.state === "queued").map((i) => i.id)).toEqual(["cut@bit:b1", "cut@bit:b2"]);
    settle(run, "cut@bit:b1", "done", { composition: { kind: "composition", id: "c1" } });
    settle(run, "cut@bit:b2", "failed");
    expect(next(run, nodes)).toEqual([
      { id: "review@bit:b1", state: "parked", parked: "review", inputs: { composition: { kind: "composition", id: "c1" } } },
      { id: "review@bit:b2", state: "skipped", error: "cut@bit:b2 failed." },
    ]);
    apply(run);
    expect(next(run, nodes)).toEqual([{ id: "post@bit:b2", state: "skipped", error: "review@bit:b2 skipped." }]);
    settle(run, "review@bit:b1", "done", { approved: { kind: "approved", id: "c1" } });
    expect(next(run, nodes)[0]).toEqual({ id: "post@bit:b1", state: "queued", inputs: { approved: { kind: "approved", id: "c1" } } });
  });

  it("collects: a single value into a list input waits for the siblings, leaves a failed one out and says so", () => {
    const compile = builtin("compile");
    const all = [...nodes, compile];
    const collect: Workflow = {
      id: "c",
      name: "C",
      inputs: { recording: "recording" },
      nodes: [
        { id: "bits", node: "src" },
        { id: "cut", node: "cut", from: { bit: "bits.bits" } },
        { id: "compile", node: "compile", from: { compositions: "cut.composition" } },
      ],
    };
    expect(check(collect, all).problems).toEqual([]);
    const run = plan(collect, all, { recording: rec });
    settle(run, "bits@run", "done", { bits: [bitRef("b1"), bitRef("b2"), bitRef("b3")] });
    growAll(run, all);
    // One compile item, at the fan's parent key.
    expect(run.items.filter((i) => i.node === "compile").map((i) => i.id)).toEqual(["compile@run"]);
    settle(run, "cut@bit:b1", "done", { composition: { kind: "composition", id: "c1" } });
    settle(run, "cut@bit:b2", "failed");
    // Waits while a sibling hasn't ended.
    expect(next(run, all).filter((m) => m.id === "compile@run")).toEqual([]);
    settle(run, "cut@bit:b3", "done", { composition: { kind: "composition", id: "c3" } });
    const move = next(run, all).find((m) => m.id === "compile@run")!;
    expect(move).toEqual({
      id: "compile@run",
      state: "queued",
      inputs: { compositions: [{ kind: "composition", id: "c1" }, { kind: "composition", id: "c3" }] },
      leftOut: ["cut@bit:b2"],
    });
    // Every sibling failed: skipped, as below any failure.
    settle(run, "cut@bit:b1", "failed");
    settle(run, "cut@bit:b3", "failed");
    expect(next(run, all).find((m) => m.id === "compile@run")).toMatchObject({ state: "skipped" });
  });

  it("collects several sources wired into one list input, and refuses several into a single input", () => {
    const pins = fake("pin", "instant", [], [port("composition", "composition")]);
    const compile = builtin("compile");
    const all = [pins, compile, cut];
    const many: Workflow = {
      id: "m",
      name: "M",
      nodes: [
        { id: "a", node: "pin" },
        { id: "b", node: "pin" },
        { id: "compile", node: "compile", from: { compositions: ["a.composition", "b.composition"] } },
      ],
    };
    expect(check(many, all).problems).toEqual([]);
    const run = plan(many, all, {});
    expect(run.items.map((i) => i.id)).toEqual(["a@run", "b@run", "compile@run"]);
    settle(run, "a@run", "done", { composition: { kind: "composition", id: "ca" } });
    expect(next(run, all).find((m) => m.id === "compile@run")).toBeUndefined();
    settle(run, "b@run", "done", { composition: { kind: "composition", id: "cb" } });
    expect(next(run, all).find((m) => m.id === "compile@run")).toMatchObject({ inputs: { compositions: [{ id: "ca" }, { id: "cb" }] } });
    const bad: Workflow = { ...many, nodes: [many.nodes[0]!, many.nodes[1]!, { id: "c", node: "cut", from: { bit: ["a.composition", "b.composition"] } }] };
    expect(check(bad, all).problems.join(" ")).toContain("only a list input collects them");
  });

  it("collects each stack's fanned preps beside the stack itself: one item per stack, none at the root (429)", () => {
    const all = [
      fake("takes", "instant", [], [port("offsets", "offsets", true)]),
      fake("stack", "instant", [port("offsets", "offsets")], [port("composition", "composition")]),
      fake("cams", "instant", [port("composition", "composition")], [port("recordings", "recording", true)]),
      fake("prep", "instant", [port("recording", "recording")], [port("tracks", "tracks")]),
      fake("wait", "instant", [port("composition", "composition"), port("tracks", "tracks", true)], [port("composition", "composition")]),
    ];
    const w: Workflow = {
      id: "g",
      name: "G",
      nodes: [
        { id: "takes", node: "takes" },
        { id: "stack", node: "stack", from: { offsets: "takes.offsets" } },
        { id: "cams", node: "cams", from: { composition: "stack.composition" } },
        { id: "prep", node: "prep", from: { recording: "cams.recordings" } },
        { id: "wait", node: "wait", from: { composition: "stack.composition", tracks: "prep.tracks" } },
      ],
    };
    expect(check(w, all).problems).toEqual([]);
    const run = plan(w, all, {});
    settle(run, "takes@run", "done", { offsets: ["a", "b"].map((id) => ({ kind: "offsets" as const, id })) });
    growAll(run, all);
    for (const t of ["a", "b"]) settle(run, `stack@offsets:${t}`, "done", { composition: { kind: "composition", id: t } });
    growAll(run, all);
    for (const t of ["a", "b"]) settle(run, `cams@offsets:${t}`, "done", { recordings: [1, 2].map((n) => ({ kind: "recording" as const, id: `${t}/cam${n}.mp4` })) });
    growAll(run, all);
    expect(run.items.filter((i) => i.node === "wait").map((i) => i.id)).toEqual(["wait@offsets:a", "wait@offsets:b"]);
    settle(run, "prep@offsets:a/recording:a/cam1.mp4", "done", { tracks: { kind: "tracks", id: "a/cam1.mp4" } });
    // Waits for the other camera of its own stack, never for the other stack's.
    expect(next(run, all).filter((m) => m.id.startsWith("wait@"))).toEqual([]);
    settle(run, "prep@offsets:a/recording:a/cam2.mp4", "failed");
    expect(next(run, all).filter((m) => m.id.startsWith("wait@"))).toEqual([
      { id: "wait@offsets:a", state: "queued", inputs: { composition: { kind: "composition", id: "a" }, tracks: [{ kind: "tracks", id: "a/cam1.mp4" }] }, leftOut: ["prep@offsets:a/recording:a/cam2.mp4"] },
    ]);
  });

  it("counts the Claude calls and parks an agent item past the cap", () => {
    const asking: Workflow = { id: "ask", name: "Ask", inputs: { bits: "bit" }, nodes: [{ id: "ask", node: "ask", from: { bit: "bits" } }] };
    const run = plan(asking, nodes, { bits: [bitRef("b1"), bitRef("b2"), bitRef("b3")] }, {}, { cap: 2 });
    expect(run.items.map((i) => [i.id, i.parent])).toEqual([["ask@bit:b1", null], ["ask@bit:b2", null], ["ask@bit:b3", null]]);
    expect(next(run, nodes).map((m) => [m.id, m.state, m.parked])).toEqual([["ask@bit:b1", "queued", undefined], ["ask@bit:b2", "queued", undefined], ["ask@bit:b3", "parked", "capped"]]);
  });
});

describe("the Claude calls of a prep", () => {
  const recipe = (id: string, ...caps: string[]) => ({ id, name: id, steps: caps.map((capability) => ({ id: capability, capability })) });
  const preps = new Map([recipe("sets", "words", "sections"), recipe("plain", "words")].map((r) => [r.id, r]));
  const named = (id: string) => preps.get(id);
  const prepNodes = [builtin("prep")];
  const prepRun = (recipe: string, cap?: number) =>
    plan({ id: "p", name: "p", inputs: { recording: "recording" }, nodes: [{ id: "prep", node: "prep", params: { recipe } }] }, prepNodes, { recording: { kind: "recording", id: "a/b" } }, {}, cap === undefined ? {} : { cap });

  it("counts the prep of a recipe with a sections step as a Claude call, and parks it past the cap", () => {
    expect(calls(prepRun("sets"), prepNodes, named)).toBe(1);
    expect(calls(prepRun("plain"), prepNodes, named)).toBe(0);
    expect(next(prepRun("sets", 0), prepNodes, named).map((m) => [m.state, m.parked])).toEqual([["parked", "capped"]]);
    expect(next(prepRun("plain", 0), prepNodes, named).map((m) => m.state)).toEqual(["queued"]);
  });

  it("counts none for a prep whose sections step is done already, a cache hit: the conductor says which (327)", () => {
    const run = prepRun("sets", 0);
    const done = new Set(run.items.map((i) => i.id));
    expect(calls(run, prepNodes, named, done)).toBe(0);
    expect(next(run, prepNodes, named, done).map((m) => m.state)).toEqual(["queued"]);
  });
});

describe("the conductor on a real engine", () => {
  let b: BitsEngine;
  let store: Store;
  beforeAll(async () => {
    b = await startBits();
    store = new Store(b.store);
  });
  afterAll(() => b.close());

  /** Two bits of the recording, read from its tracks: the run's list. */
  const twoBits: NodeEntry = {
    ...fake("two-bits", "instant", [port("recording", "recording")], [port("bits", "bit", true)]),
    tool: "recording_tracks",
    args: (inputs) => ({ recording: (inputs.recording as Ref).id }),
    outputs: (answer) => {
      const track = (answer as TracksBrief).tracks.find((t) => t.segments && t.made.startsWith("sections:"))!;
      return { bits: track.segments!.slice(0, 2).map((s): Ref => ({ kind: "bit", id: s.id, data: { recording: REC, track: track.id } })) };
    },
  };
  const nodes = [twoBits, cutComposition, builtin("review"), post, ask];
  /** The fake lanes' jobs, by id, as a lane would answer them. */
  const jobs = new Map<string, Job | AgentJob>();
  const fakeCalls: string[] = [];
  const real: CallTool = async (name, args) => {
    const tool = b.engine.operations.tools(true).find((t) => t.name === name)!;
    const { status, body } = await tool.call(args, "localhost:80");
    if (status >= 300) throw new Error(`${name} ${status}: ${JSON.stringify(body)}`);
    return body;
  };
  const call: CallTool = async (name, args) => {
    if (!name.startsWith("fake_")) return real(name, args);
    fakeCalls.push(name);
    const id = `${name}-${jobs.size + 1}`;
    const job = (name === "fake_ask" ? { id, state: "queued", sessionId: id } : { kind: "render", lane: "renders", id, state: "queued", render: null, error: null }) as Job | AgentJob;
    jobs.set(id, job);
    return job;
  };
  let head: string | null = "e1";
  const conductor = (hub: EventHub, cap?: number) =>
    new Conductor({ store, nodes: () => nodes, call, hub, job: async (id) => jobs.get(id) ?? null, cancelJob: () => undefined, exists: (name) => existsSync(path.join(b.store, "compositions", name, "composition.json")), compositionHead: async () => head, cap });
  /** Ends a fake job, as its lane would tell the hub. */
  const end = (hub: EventHub, id: string, state: string, more: Record<string, unknown> = {}) => {
    const job = { ...jobs.get(id)!, state, ...more } as Job;
    jobs.set(id, job);
    hub.emit({ type: "job", job });
  };
  const until = async (c: Conductor, id: string, ok: (run: WorkflowRun) => boolean): Promise<WorkflowRun> => {
    for (let i = 0; ; i++) {
      const run = (await c.get(id))!;
      if (ok(run)) return run;
      if (i > 600) throw new Error(`Run ${id} never got there: ${JSON.stringify(run.items.map((x) => [x.id, x.state, x.error]))}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const states = (run: WorkflowRun) => Object.fromEntries(run.items.map((i) => [i.id, i.parked ? `${i.state}:${i.parked}` : i.state]));
  const runFiles = async () => (await readdir(path.join(b.store, "workflow-runs")).catch(() => [])).filter((f) => f.endsWith(".json"));

  const shorts: Workflow = {
    id: "shorts",
    name: "Shorts",
    inputs: { recording: "recording" },
    nodes: [
      { id: "bits", node: "two-bits" },
      { id: "cut", node: "cut-bits", from: { bit: "bits.bits" } },
      { id: "review", node: "review", from: { composition: "cut.composition" } },
      { id: "post", node: "post", from: { approved: "review.approved" } },
    ],
  };

  it("runs two branches over the recording's bits: Review parks them, Continue goes on, one fails and the other is done, across a restart", async () => {
    const hub = new EventHub();
    const heard: EngineEvent[] = [];
    hub.listen((e) => heard.push(e));
    const first = conductor(hub);
    await first.start();
    const started = await first.run(shorts, { input: { recording: { kind: "recording", id: REC } } });
    expect(started.state).toBe("running");

    // The source and both real cuts run; each review parks.
    let run = await until(first, started.id, (r) => r.state === "parked");
    expect(states(run)).toEqual({ "bits@run": "done", "cut@bit:bits-1": "done", "cut@bit:bits-2": "done", "review@bit:bits-1": "parked:review", "review@bit:bits-2": "parked:review", "post@bit:bits-1": "planned", "post@bit:bits-2": "planned" });
    expect(run.items.find((i) => i.id === "cut@bit:bits-2")!.outputs).toMatchObject({ composition: { kind: "composition", id: "set-bits-2" } });
    expect(existsSync(path.join(b.store, "compositions", "set-bits-1", "composition.json"))).toBe(true);
    // Every change is written, a moment after it is made, and told.
    await vi.waitFor(async () => {
      const onDisk = JSON.parse(await readFile(path.join(b.store, "workflow-runs", `${run.id}.json`), "utf8")) as WorkflowRun;
      expect(states(onDisk)).toEqual(states(run));
    }, 5_000);
    expect(heard.some((e) => e.type === "workflow" && e.item?.id === "review@bit:bits-1" && e.item.state === "parked" && e.run.id === run.id)).toBe(true);

    // Continue one, then the other: each post queues its lane job.
    await expect(first.continue(run.id, "post@bit:bits-1")).rejects.toThrow("isn't parked");
    run = await first.continue(run.id, "review@bit:bits-1");
    expect(run.items.find((i) => i.id === "review@bit:bits-1")!.outputs).toEqual({ approved: { kind: "approved", id: "set-bits-1" } });
    await first.continue(run.id, null);
    run = await until(first, run.id, (r) => r.items.filter((i) => i.node === "post" && i.jobs?.length).length === 2);
    const [one, two] = ["post@bit:bits-1", "post@bit:bits-2"].map((id) => run.items.find((i) => i.id === id)!.jobs![0]!);

    // The first branch's job ends done; the run goes on running for the second.
    end(hub, one!, "rendering");
    end(hub, one!, "done", { render: "20261028-r1" });
    run = await until(first, run.id, (r) => r.items.find((i) => i.id === "post@bit:bits-1")!.state === "done");
    expect(run.items.find((i) => i.id === "post@bit:bits-1")!.outputs).toEqual({ render: [{ kind: "render", id: "20261028-r1" }] });
    expect(run.state).toBe("running");

    // The engine stops while the second waits on its job; the next one takes the run up from the store.
    await first.stop();
    const hub2 = new EventHub();
    const second = conductor(hub2);
    await second.start();
    expect(states((await second.get(run.id))!)["post@bit:bits-2"]).toBe("queued");
    end(hub2, two!, "failed", { error: "The renderer fell over." });
    run = await until(second, run.id, (r) => r.state === "failed");
    expect(states(run)).toMatchObject({ "post@bit:bits-1": "done", "post@bit:bits-2": "failed" });
    expect(run.items.find((i) => i.id === "post@bit:bits-2")!.error).toBe(`Job ${two} failed: The renderer fell over.`);
    expect(run.endedAt).toBeTruthy();

    // Run again (inspects-runs 450): the failed step runs again in the same run, and nothing above it does.
    const above = run.items.filter((i) => i.node !== "post").map((i) => [i.id, i.state, i.endedAt]);
    const calls = fakeCalls.length;
    await expect(second.retry(run.id, { item: "post@bit:bits-1" })).rejects.toThrow("hasn't failed");
    await expect(second.retry(run.id, { step: "cut" })).rejects.toThrow('Nothing failed at step "cut"');
    run = await second.retry(run.id, { step: "post" });
    expect(run.state).toBe("running");
    expect(run.endedAt).toBeUndefined();
    run = await until(second, run.id, (r) => !!r.items.find((i) => i.id === "post@bit:bits-2")!.jobs?.length);
    const again = run.items.find((i) => i.id === "post@bit:bits-2")!;
    expect(again.error).toBeUndefined();
    expect(again.jobs![0]).not.toBe(two);
    end(hub2, again.jobs![0]!, "done", { render: "20261028-r2" });
    run = await until(second, run.id, (r) => r.state === "done");
    expect(run.items.find((i) => i.id === "post@bit:bits-2")!.outputs).toEqual({ render: [{ kind: "render", id: "20261028-r2" }] });
    expect(fakeCalls.length - calls).toBe(1);
    expect(run.items.filter((i) => i.node !== "post").map((i) => [i.id, i.state, i.endedAt])).toEqual(above);
    // A done run's failed item is gone; a cancelled run is refused.
    await expect(second.retry(run.id, { step: "post" })).rejects.toThrow("Nothing failed");
    await second.stop();
  });

  const asking: Workflow = { id: "asking", name: "Asking", inputs: { bits: "bit" }, nodes: [{ id: "ask", node: "ask", from: { bit: "bits" } }] };
  const three = { bits: ["bits-1", "bits-2", "bits-3"].map(bitRef) };

  it("plans without running anything: the items and the Claude calls", async () => {
    const c = conductor(new EventHub());
    const before = { files: await runFiles(), calls: fakeCalls.length };
    const answer: WorkflowPlan = await c.plan(asking, { input: three });
    expect(answer.items.map((i) => [i.id, i.state])).toEqual([["ask@bit:bits-1", "planned"], ["ask@bit:bits-2", "planned"], ["ask@bit:bits-3", "planned"]]);
    expect(answer.claude).toEqual({ calls: 3, cap: 40 });
    expect(answer.waiting).toEqual([]);
    // Below a list that isn't made yet, the steps wait.
    expect((await c.plan(shorts, { input: { recording: { kind: "recording", id: REC } } })).waiting).toEqual(["cut", "review", "post"]);
    expect({ files: await runFiles(), calls: fakeCalls.length }).toEqual(before);
    await expect(c.plan(asking, { input: {} })).rejects.toMatchObject({ status: 400, problems: ["input.bits: the run needs a bit."] });
    await c.stop();
  });

  it("parks the agent item past the cap ('capped'), and Continue raises the cap once", async () => {
    const hub = new EventHub();
    const c = conductor(hub, 2);
    let run = await c.run(asking, { input: three });
    run = await until(c, run.id, (r) => r.items.filter((i) => i.jobs?.length).length === 2);
    expect(states(run)).toEqual({ "ask@bit:bits-1": "queued", "ask@bit:bits-2": "queued", "ask@bit:bits-3": "parked:capped" });
    expect(run.claude).toEqual({ cap: 2, used: 2 });
    run = await c.continue(run.id, "ask@bit:bits-3");
    expect(run.claude).toEqual({ cap: 3, used: 3 });
    expect(states(run)["ask@bit:bits-3"]).toBe("queued");
    // An agent job's end comes as an `agent` event.
    run = await until(c, run.id, (r) => r.items.every((i) => i.jobs?.length));
    for (const item of run.items) {
      const job = { ...(jobs.get(item.jobs![0]!) as AgentJob), state: "done" } as AgentJob;
      jobs.set(job.id, job); // as its lane answers it, should the run not listen yet
      hub.emit({ type: "agent", job });
    }
    run = await until(c, run.id, (r) => r.state === "done");
    expect(run.items.map((i) => i.outputs)).toEqual(three.bits.map((bit) => ({ bit })));
    await c.stop();
  });

  it("plans no Claude call for a re-run's prep of a recording whose sections step is done and not stale, as the library reads it (327)", async () => {
    await mkdir(path.join(b.store, "preps"), { recursive: true });
    await writeFile(path.join(b.store, "preps", "sets.json"), JSON.stringify({ id: "sets", name: "Sets", steps: [{ id: "words", capability: "words" }, { id: "bits", capability: "sections" }] }));
    let bits = "done";
    const reads = (c: CallTool): CallTool => async (name, args) => (name === "recording_tracks" ? { prep: { recipe: "sets", steps: [{ id: "words", capability: "words", state: "done" }, { id: "bits", capability: "sections", state: bits }] } } : c(name, args));
    const c = new Conductor({ store, nodes: () => [builtin("prep")], call: reads(call), hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => null });
    const prepping: Workflow = { id: "prepping", name: "Prepping", inputs: { recording: "recording" }, nodes: [{ id: "prep", node: "prep", params: { recipe: "sets" } }] };
    const planned = (overrides = {}) => c.plan(prepping, { input: { recording: { kind: "recording", id: REC } }, overrides }).then((p) => p.claude.calls);
    expect(await planned()).toBe(0);
    // Stale (a newer module, its params moved), queued or not there: it runs, a call.
    for (bits of ["stale", "queued", "failed"]) expect(await planned()).toBe(1);
    bits = "done";
    // A cast other than the one it ran with runs the bits step again.
    expect(await planned({ prep: { cast: "host: Nathan" } })).toBe(1);
    await c.stop();
  });

  it("hashes a composition input by its log head: a cached node runs again once the composition was edited", async () => {
    const stamp: NodeEntry = { ...fake("stamp", "instant", [port("composition", "composition")], [port("bit", "bit")], () => ({ bit: bitRef("bits-1") })), tool: "recording_tracks", cache: true, args: () => ({ recording: REC }) };
    const c = new Conductor({ store, nodes: () => [stamp], call, hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => true, compositionHead: async () => head });
    const stamping: Workflow = { id: "stamping", name: "Stamping", inputs: { composition: "composition" }, nodes: [{ id: "stamp", node: "stamp" }] };
    const input = { composition: { kind: "composition" as const, id: "set-bits-1" } };
    const stateAfter = async () => {
      const started = await c.run(stamping, { input });
      return (await until(c, started.id, (r) => r.state === "done")).items[0]!.state;
    };
    head = "e1";
    expect(await stateAfter()).toBe("done");
    expect(await stateAfter()).toBe("cached");
    head = "e2";
    expect(await stateAfter()).toBe("done");
    await c.stop();
  });

  it("saves a workflow over the routes once it would run, and runs it there", async () => {
    const bad = await b.call("PUT", "/api/workflows/broken", { name: "Broken", nodes: [{ id: "cut", node: "cut-bits", from: { bit: "nowhere.bits" } }, { id: "x", node: "nope" }] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().problems).toEqual(['nodes[0].from.bit: no step "nowhere" above this one.', 'nodes[1].node: no node "nope".']);
    const kinds = await b.call("PUT", "/api/workflows/broken", { name: "Broken", inputs: { recording: "recording" }, nodes: [{ id: "prep", node: "prep" }, { id: "render", node: "render", from: { approved: "prep.tracks" } }] });
    expect(kinds.json().problems).toEqual(["nodes[1].from.approved: it takes approved, and prep.tracks is tracks."]);

    // Mark cuts (349), the real one, and the owner's review of the cut it marked.
    const cut: Workflow = { id: "cut-one", name: "Cut one", inputs: { bit: "bit" }, nodes: [{ id: "cut", node: "cut-bits" }, { id: "review", node: "review", from: { cut: "cut.cut" } }] };
    expect((await b.call("PUT", "/api/workflows/cut-one", cut)).statusCode).toBe(200);
    expect(((await b.call("GET", "/api/workflows")).json() as Workflow[]).filter((w) => !w.prep).map((w) => w.id)).toEqual(["cut-one", "find-moments", "sync-takes", "find-moments-in-a-gig", "finish-shorts", "publish-approved-cuts", "translate-and-export", "check-a-clip", "comedian-set", "recording-to-cuts", "every-moment", "gig-to-shorts", "clips-to-every-moment"]);
    expect((await b.call("GET", "/api/workflows/cut-one")).json()).toEqual({ ...cut, madeBy: expect.objectContaining({ by: "person" }) });
    expect((await b.call("GET", "/api/workflows/broken")).statusCode).toBe(404);

    const input = { bit: [{ kind: "bit", id: "bits-3", data: { recording: REC, track: "bits", title: "Closer", from: 11, to: 17 } }] };
    const planned = (await b.call("POST", "/api/workflows/cut-one/plan", { input })).json() as WorkflowPlan;
    expect(planned.items.map((i) => i.id)).toEqual(["cut@bit:bits-3", "review@bit:bits-3"]);
    const res = await b.call("POST", "/api/workflows/cut-one/run", { input });
    expect(res.statusCode).toBe(202);
    const id = (res.json() as WorkflowRun).id;
    let run: WorkflowRun;
    for (let i = 0; ; i++) {
      run = (await b.call("GET", `/api/workflow-runs/${id}`)).json() as WorkflowRun;
      if (run.state === "parked" || i > 400) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(states(run)).toEqual({ "cut@bit:bits-3": "done", "review@bit:bits-3": "parked:review" });
    // What made what (352): the person pressed Run; each item keeps its node's version.
    expect(run.madeBy).toMatchObject({ by: "person" });
    expect(run.items[0]).toMatchObject({ nodeVersion: "2.3.0" });
    // The cut is a range of the recording wrapped whole, its Review parked on it: the Cuts lane says so, and the run's listing.
    const marked = run.items[0]!.outputs!.cut as Ref;
    const range = () => ((b.call("GET", "/api/compositions/set/cuts") as Promise<{ json(): unknown }>).then((r) => (r.json() as SourceCuts).ranges.find((x) => x.id === marked.id)!));
    expect(await range()).toMatchObject({ name: "Closer", from: 11, to: 17, state: "proposed", review: { run: id, item: "review@bit:bits-3" }, madeBy: { by: "run", tool: "add_cut", run: id, item: "cut@bit:bits-3", node: "mark-cuts@2.3.0", workflow: "cut-one" } });
    // The source's edit that added it is the run's item's too, in its history, as the conductor's call said with its run header.
    const history = (await b.call("GET", "/api/compositions/set/history")).json() as CompositionHistory;
    expect(history.entries.findLast((e) => e.label.startsWith('cut "Closer" added'))!.madeBy).toMatchObject({ by: "run", tool: "add_cut", run: id, item: "cut@bit:bits-3", node: "cut-bits@2.3.0" });
    const listing = ((await b.call("GET", "/api/workflow-runs?composition=set")).json() as { id: string; waiting: unknown[] }[]).find((r) => r.id === id)!;
    expect(listing.waiting).toEqual([{ item: "review@bit:bits-3", composition: "set", cut: marked.id }]);
    expect((await b.call("POST", `/api/workflow-runs/${id}/continue`, {})).statusCode).toBe(400);
    run = (await b.call("POST", `/api/workflow-runs/${id}/continue`, { all: true })).json() as WorkflowRun;
    expect(run.state).toBe("done");
    expect(run.items.at(-1)!.outputs).toEqual({ approved: { kind: "approved", id: "set", data: { cut: marked.id, name: "Closer" } } });
    // Continue approved the range, as the run's: it is approved, and no one else touched it.
    expect(await range()).toMatchObject({ state: "approved" });
    expect((await range()).edited).toBeUndefined();
    expect((await range()).review).toBeUndefined();
    // The run's board lists the source and its range.
    expect(((await b.call("GET", `/api/workflow-runs/${id}/cuts`)).json() as RunCuts).sources.map((x) => [x.source, x.ranges.map((r) => r.id)])).toEqual([["set", [marked.id]]]);
    expect((await b.call("POST", `/api/workflow-runs/${id}/cancel`)).statusCode).toBe(409);
    expect((await b.call("GET", "/api/workflow-runs/no-such-run")).statusCode).toBe(404);
  });

  /** A bit as a pick gives it (330 R2): why, its marks, its score and group, in its own words. */
  const SPANS: Record<string, [number, number]> = { "bits-1": [1, 5], "bits-2": [7, 9], "bits-3": [11, 17] };
  const unitBit = (id: string, performer: string): Ref => ({ kind: "bit", id, data: { recording: REC, performer, reason: `Why ${id}.`, marks: [{ name: "premise", at: 1.5, word: "w1" }], score: 1.5, group: performer, from: SPANS[id]![0], to: SPANS[id]![1] } });

  it("records each cut's source and unit, lists a source's cuts with their states and the pick's dropped units, and rejects one (gig-stress-test 330)", async () => {
    // A pick of two bits that dropped a third, each cut, reviewed and posted.
    const picked: NodeEntry = { ...twoBits, id: "picked", makes: [port("bit", "bit", true), port("dropped", "bit", true)], outputs: () => ({ bit: [unitBit("bits-1", "ann"), unitBit("bits-2", "ann")], dropped: [{ kind: "bit", id: "bits-3", data: { reason: "its punchline isn't set up by the short alone" } }] }) };
    const among = [picked, cutComposition, builtin("review"), post];
    const hub = new EventHub();
    const c = new Conductor({ store, nodes: () => among, call, hub, job: async (id) => jobs.get(id) ?? null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => head });
    const units: Workflow = { id: "units", name: "Units", inputs: { recording: "recording" }, nodes: [{ id: "pick", node: "picked" }, { id: "cut", node: "cut-bits", from: { bit: "pick.bit" } }, { id: "review", node: "review", from: { composition: "cut.composition" } }, { id: "post", node: "post", from: { approved: "review.approved" } }] };
    let run = await c.run(units, { input: { recording: { kind: "recording", id: REC } } });
    run = await until(c, run.id, (r) => r.state === "parked");

    // Each cut says what it was cut from, by which run's item, and what it holds.
    const cut = (await b.call("GET", "/api/compositions/set-ann-bits-1")).json() as CompositionDetail;
    expect(cut.cut).toEqual({ source: { source: REC, kind: "recording", from: 1, to: 5, run: run.id, item: "cut@bit:bits-1" }, unit: { reason: "Why bits-1.", marks: [{ name: "premise", at: 1.5, word: "w1" }], score: 1.5, group: "ann" } });
    expect(((await b.call("GET", "/api/compositions")).json() as CompositionDetail[]).find((x) => x.name === "set-ann-bits-2")!.cut!.source.item).toBe("cut@bit:bits-2");

    // The earlier tests' cuts of the set are its cuts too; these are the ann ones.
    const cutsOf = async () => {
      const all = (await b.call("GET", `/api/compositions/${encodeURIComponent(REC)}/cuts`)).json() as SourceCuts;
      return { ...all, cuts: all.cuts.filter((x) => x.name.startsWith("set-ann-")) };
    };
    let cuts = await cutsOf();
    expect(cuts.cuts.map((x) => [x.name, x.from, x.to, x.seconds, x.state, x.review])).toEqual([
      ["set-ann-bits-1", 1, 5, 4, "proposed", "review@bit:bits-1"],
      ["set-ann-bits-2", 7, 9, 2, "proposed", "review@bit:bits-2"],
    ]);
    // What made each (352): a run's call this test's conductor made without its run header reads as an agent's in the log, and its meta:source names the run: the run's item's (R6).
    expect(cuts.cuts[0]!.madeBy).toMatchObject({ by: "run", run: run.id, item: "cut@bit:bits-1" });
    expect(cuts.dropped).toEqual([{ unit: "bits-3", reason: "its punchline isn't set up by the short alone", run: run.id, item: "pick@run", title: null, recording: null, from: null, to: null }]);
    // A source no cut names has none.
    expect((await b.call("GET", "/api/compositions/no-such/cuts")).json()).toEqual({ source: "no-such", kind: "composition", seconds: 0, cuts: [], ranges: [], dropped: [] });

    // A drop rejects one review: it ends skipped, and what is below it never runs. The other is approved.
    expect((await b.call("POST", `/api/workflow-runs/${run.id}/continue`, { all: true, drop: true })).statusCode).toBe(400);
    run = await c.continue(run.id, "review@bit:bits-1", undefined, true);
    expect(run.items.find((i) => i.id === "review@bit:bits-1")).toMatchObject({ state: "skipped", error: REJECTED });
    expect(states(run)["post@bit:bits-1"]).toBe("skipped");
    await expect(c.continue(run.id, "post@bit:bits-2", undefined, true)).rejects.toThrow("isn't parked");
    run = await c.continue(run.id, "review@bit:bits-2");
    run = await until(c, run.id, (r) => !!r.items.find((i) => i.id === "post@bit:bits-2")!.jobs?.length);
    cuts = await cutsOf();
    expect(cuts.cuts.map((x) => [x.name, x.state])).toEqual([["set-ann-bits-1", "rejected"], ["set-ann-bits-2", "approved"]]);
    await c.stop();
  });

  it("drops a Review whose composition is deleted, so its run never goes on with it (F3)", async () => {
    // A cut made a composition by a Promote step (349), and the owner's review of that composition.
    const made: Workflow = { id: "cut-made", name: "Cut made", inputs: { bit: "bit" }, nodes: [{ id: "cut", node: "cut-bits" }, { id: "promote", node: "promote", from: { cut: "cut.cut" } }, { id: "review", node: "review", from: { composition: "promote.composition" } }] };
    expect((await b.call("PUT", "/api/workflows/cut-made", made)).statusCode).toBe(200);
    const res = await b.call("POST", "/api/workflows/cut-made/run", { input: { bit: [unitBit("bits-2", "bob")] } });
    const id = (res.json() as WorkflowRun).id;
    let run: WorkflowRun;
    for (let i = 0; ; i++) {
      run = (await b.call("GET", `/api/workflow-runs/${id}`)).json() as WorkflowRun;
      if (run.state === "parked" || i > 400) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(states(run)).toEqual({ "cut@bit:bits-2": "done", "promote@bit:bits-2": "done", "review@bit:bits-2": "parked:review" });
    expect(run.items[1]!.outputs).toEqual({ composition: { kind: "composition", id: "set-bob-bits-2" } });
    expect((await b.engine.app.inject({ method: "DELETE", url: "/api/compositions/set-bob-bits-2" })).statusCode).toBe(204);
    run = (await b.call("GET", `/api/workflow-runs/${id}`)).json() as WorkflowRun;
    expect(run.state).toBe("done");
    expect(run.items.find((i) => i.id === "review@bit:bits-2")).toMatchObject({ state: "skipped", error: `${REJECTED}: set-bob-bits-2 was deleted` });
    // A deleted composition's drop isn't the owner's reject: nothing brings it back.
    expect((await b.call("POST", `/api/workflow-runs/${id}/continue`, { item: "review@bit:bits-2", undrop: true })).statusCode).toBe(409);
  });

  it("brings a rejected review back with what its reject skipped, a done run waiting again, and lists a run's cuts by source (gig-stress-test 340)", async () => {
    const picked: NodeEntry = { ...twoBits, id: "picked", makes: [port("bit", "bit", true), port("dropped", "bit", true)], outputs: () => ({ bit: [unitBit("bits-1", "cy"), unitBit("bits-2", "cy")], dropped: [{ kind: "bit", id: "bits-3", data: { reason: "it needs the bit before" } }] }) };
    const among = [picked, cutComposition, builtin("review"), post];
    const hub = new EventHub();
    const c = new Conductor({ store, nodes: () => among, call, hub, job: async (id) => jobs.get(id) ?? null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => head });
    const units: Workflow = { id: "units", name: "Units", inputs: { recording: "recording" }, nodes: [{ id: "choose", node: "picked" }, { id: "cut", node: "cut-bits", from: { bit: "choose.bit" } }, { id: "review", node: "review", from: { composition: "cut.composition" } }, { id: "post", node: "post", from: { approved: "review.approved" } }] };
    let run = await c.run(units, { input: { recording: { kind: "recording", id: REC } } });
    run = await until(c, run.id, (r) => r.state === "parked");

    // Its pick step is named apart from the earlier runs' (`pick@run`): the source's listing reads one parent item id once, whatever its run.
    // The run's cuts: its own of the recording (the other runs' cuts of it are left out) and what it dropped.
    let mine = (await b.call("GET", `/api/workflow-runs/${run.id}/cuts`)).json() as RunCuts;
    expect(mine.run).toBe(run.id);
    expect(mine.sources.map((s) => [s.source, s.kind, s.cuts.map((x) => [x.name, x.state]), s.dropped.map((d) => [d.unit, d.run])])).toEqual([
      [REC, "recording", [["set-cy-bits-1", "proposed"], ["set-cy-bits-2", "proposed"]], [["bits-3", run.id]]],
    ]);
    expect((await b.call("GET", "/api/workflow-runs/no-such-run/cuts")).statusCode).toBe(404);

    // Both rejected: the run is done. One brought back waits on its review again, its post planned, the run parked.
    run = await c.continue(run.id, "review@bit:bits-1", undefined, true);
    run = await c.continue(run.id, "review@bit:bits-2", undefined, true);
    expect(run.state).toBe("done");
    expect(states(run)["post@bit:bits-1"]).toBe("skipped");
    await expect(c.continue(run.id, "review@bit:bits-1")).rejects.toThrow("has ended");
    run = await c.undrop(run.id, "review@bit:bits-1");
    expect(run.state).toBe("parked");
    expect(run.endedAt).toBeUndefined();
    expect(states(run)).toMatchObject({ "review@bit:bits-1": "parked:review", "post@bit:bits-1": "planned", "review@bit:bits-2": "skipped", "post@bit:bits-2": "skipped" });
    expect(run.items.find((i) => i.id === "review@bit:bits-1")!.error).toBeUndefined();
    mine = (await b.call("GET", `/api/workflow-runs/${run.id}/cuts`)).json() as RunCuts;
    expect(mine.sources[0]!.cuts.map((x) => [x.name, x.state])).toEqual([["set-cy-bits-1", "proposed"], ["set-cy-bits-2", "rejected"]]);
    // Twice is refused, as is one never rejected.
    await expect(c.undrop(run.id, "review@bit:bits-1")).rejects.toThrow("isn't rejected");
    await expect(c.undrop(run.id, "cut@bit:bits-1")).rejects.toThrow("isn't rejected");
    // Approved now, the run goes on with it as if it had never been rejected.
    run = await c.continue(run.id, "review@bit:bits-1");
    run = await until(c, run.id, (r) => !!r.items.find((i) => i.id === "post@bit:bits-1")!.jobs?.length);
    expect(states(run)["post@bit:bits-1"]).toBe("queued");
    await c.stop();

    // The route takes one item and nothing else with it.
    for (const body of [{ all: true, undrop: true }, { undrop: true }, { item: "x", undrop: true, drop: true }]) expect((await b.call("POST", `/api/workflow-runs/${run.id}/continue`, body)).statusCode).toBe(400);
  });

  it("undrops through the route: a run that ended on a reject waits on the owner again (340)", async () => {
    const res = await b.call("POST", "/api/workflows/cut-one/run", { input: { bit: [unitBit("bits-1", "dee")] } });
    const id = (res.json() as WorkflowRun).id;
    let run: WorkflowRun;
    for (let i = 0; ; i++) {
      run = (await b.call("GET", `/api/workflow-runs/${id}`)).json() as WorkflowRun;
      if (run.state === "parked" || i > 400) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const ranged = async () => ((await b.call("GET", `/api/workflow-runs/${id}/cuts`)).json() as RunCuts).sources.flatMap((x) => x.ranges.map((r) => [r.name, r.state]));
    expect(await ranged()).toEqual([["set-dee-bits-1", "proposed"]]);
    // A reject of the cut's Review is the range's too, and its undo brings it back proposed.
    run = (await b.call("POST", `/api/workflow-runs/${id}/continue`, { item: "review@bit:bits-1", drop: true })).json() as WorkflowRun;
    expect(run.state).toBe("done");
    expect(await ranged()).toEqual([["set-dee-bits-1", "rejected"]]);
    const back = await b.call("POST", `/api/workflow-runs/${id}/continue`, { item: "review@bit:bits-1", undrop: true });
    expect(back.statusCode).toBe(200);
    expect((back.json() as WorkflowRun).state).toBe("parked");
    expect(states((await b.call("GET", `/api/workflow-runs/${id}`)).json() as WorkflowRun)).toEqual({ "cut@bit:bits-1": "done", "review@bit:bits-1": "parked:review" });
    expect(await ranged()).toEqual([["set-dee-bits-1", "proposed"]]);
    expect((await b.call("POST", `/api/workflow-runs/${id}/continue`, { item: "review@bit:bits-1", undrop: true })).statusCode).toBe(409);
  });
});
