import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { SourceCuts, WorkflowRun, WorkflowValue, WorkflowRunSummary } from "@homestudio/contract/api";
import { unkept } from "../src/compositions/ranges";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import { BUILTIN_WORKFLOWS } from "../src/workflows/builtins";
import { Conductor, type ConductorOptions, nextTurn } from "../src/workflows/conductor";
import type { StepDef } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { type Run, startsAt, summary, type Workflow } from "../src/workflows/run";
import { type BitsEngine, startBits } from "./bits-fixtures";

/**
 * Find clips hands each clip over as soon as it is ready (one-look-fast 785): the earliest in the show goes all the way to Review while the
 * rest still work, it can be approved or rejected meanwhile, and the engine starting again repeats nothing. The steps are the shipped Find
 * clips' from the cut on, their tools a real engine's over a real recording; only the finding before them (one step making three units, the
 * last first), the sound and picture work and the renders are stood in for. Needs ffmpeg on PATH.
 */

let b: BitsEngine;
beforeAll(async () => {
  b = await startBits();
});
afterAll(() => b.close());

/** The show's units as a finder may give them: not in the show's order. */
const UNITS = [
  { title: "Closer", from: 11, to: 17 },
  { title: "Opener", from: 1, to: 5 },
  { title: "Middle", from: 7, to: 9 },
];
const finder = { ...BUILTINS.find((n) => n.id === "format")!, id: "found", needs: undefined, takes: [], makes: [{ name: "units", kind: "bit", description: "The units.", list: true }], params: { type: "object", properties: {} }, before: undefined, args: () => null } as unknown as StepDef;

const shipped = BUILTIN_WORKFLOWS.find((w) => w.id === "find-moments")!;
const from = shipped.nodes.findIndex((n) => n.id === "cut");
const finding: Workflow = { id: "find-moments", name: "Find clips", inputs: { composition: "composition" }, nodes: [{ id: "found", node: "found" }, ...shipped.nodes.slice(from).map((n) => (n.id === "cut" ? { ...n, from: { bit: "found.units", composition: "composition" } } : n))] };

let shows = 0;
let show = "";
beforeEach(async () => {
  show = `night-${++shows}`;
  expect((await b.call("POST", "/api/compositions", { name: show, shots: [], width: 160, height: 90 })).statusCode).toBe(201);
  expect((await b.call("POST", `/api/compositions/${show}/recordings`, { recording: "devlog/set.mp4" })).statusCode).toBeLessThan(300);
});

const cuts = async () => ((await b.call("GET", `/api/compositions/${show}/cuts`)).json() as SourceCuts).ranges;

/** A conductor over `store` whose tools are the real engine's; `hold` may keep a call waiting, by its tool and its cut's name. */
function rig(store: Store, hold: (tool: string, cut: string) => Promise<void> | undefined = () => undefined, units = UNITS) {
  const calls: string[] = [];
  const names = new Map<unknown, string>();
  const call: ConductorOptions["call"] = async (name, args, at) => {
    if (typeof args.id === "string" && !names.has(args.id)) for (const r of await cuts()) names.set(r.id, r.name);
    const cut = names.get(args.id) ?? "";
    if (cut || name === "add_cut") calls.push(`${name} ${cut || String(args.title)}`);
    await hold(name, cut);
    if (name === "clean_sound" || name === "better_picture") return {};
    if (name === "render_cut") return { jobs: [{ id: `job-${calls.length}`, state: "done", composition: show, format: "9x16", cut: args.id }] };
    const tool = b.engine.operations.tools(true).find((t) => t.name === name)!;
    const { status, body } = await tool.call(args, "127.0.0.1:80", undefined, at ? { "x-homestudio-run": JSON.stringify(at) } : undefined);
    if (status >= 300) throw new Error(`${name} ${status}: ${JSON.stringify(body)}`);
    return body;
  };
  const found = { ...finder, outputs: () => ({ units: units.map((u, i) => ({ kind: "bit", id: `u${i}`, data: { recording: "devlog/set.mp4", ...u } })) }) } as StepDef;
  const c = new Conductor({ store, nodes: () => [...BUILTINS, found], call, hub: new EventHub(), job: async (id) => ({ id, state: "done" }) as never, cancelJob: () => undefined, exists: () => true, compositionHead: async () => null, log: () => undefined });
  const wait = async (id: string, done: (r: WorkflowRun) => boolean): Promise<WorkflowRun> => {
    for (let i = 0; ; i++) {
      const r = (await c.get(id))!;
      if (done(r)) return r;
      if (i > 2000 || r.items.some((x) => x.state === "failed")) throw new Error(`Stuck: ${JSON.stringify(r.items.map((x) => [x.id, x.state, x.error]))}`);
      await new Promise((go) => setTimeout(go, 50));
    }
  };
  const start = () => c.run(finding, { input: { composition: { kind: "composition", id: show } } });
  return { c, calls, wait, start };
}
const newStore = async () => new Store(await mkdtemp(path.join(tmpdir(), "homestudio-review-early-")));
const reviews = (r: WorkflowRun) => r.items.filter((i) => i.node === "finish/review");
const parked = (r: WorkflowRun) => reviews(r).filter((i) => i.state === "parked");
const nameOf = (i: WorkflowRun["items"][number]) => String((i.inputs.cut as WorkflowValue).data!.name);
const settled = (r: WorkflowRun) => !r.items.some((i) => i.state === "queued" || i.state === "running");

/** A gate each held call waits at, until `open`. */
function gate() {
  let open!: () => void;
  const shut = new Promise<void>((go) => (open = go));
  return { shut, open };
}

// Whole runs over a real engine: seconds each on a quiet machine, far more beside other suites.
describe("Find clips, clip by clip (785)", { timeout: 120_000 }, () => {
  it("has the first cut of the show at Review while later cuts are still running, and says both", async () => {
    const g = gate();
    const r = rig(await newStore(), (tool, cut) => (tool === "clean_sound" && cut !== "Opener" ? g.shut : undefined));
    const { id } = await r.start();
    const run = await r.wait(id, (x) => parked(x).length > 0 && x.items.some((i) => i.node === "finish/clean-sound" && i.state === "running"));
    expect(parked(run).map(nameOf)).toEqual(["Opener"]);
    expect(run.state).toBe("running");
    const said: WorkflowRunSummary = summary(run as Run);
    expect(said.finding).toBe(true);
    expect(said.counts.parked).toBe(1);
    g.open();
    const end = await r.wait(id, (x) => parked(x).length === 3 && settled(x));
    expect(end.state).toBe("parked");
    // Nothing more will come: only the waiting is said.
    expect(summary(end as Run).finding).toBeUndefined();
    // Each clip's last step in the show's order, not the finder's.
    expect(r.calls.filter((x) => x.startsWith("better_picture"))).toEqual(["better_picture Opener", "better_picture Middle", "better_picture Closer"]);
    await r.c.stop();
  });

  it("takes a yes while the run goes on, and every other cut still ends at Review", async () => {
    const g = gate();
    const r = rig(await newStore(), (tool, cut) => (tool === "clean_sound" && cut !== "Opener" ? g.shut : undefined));
    const { id } = await r.start();
    const [first] = parked(await r.wait(id, (x) => parked(x).length > 0));
    await r.c.continue(id, first!.id);
    expect((await cuts()).map((x) => [x.name, x.state])).toEqual(expect.arrayContaining([["Opener", "approved"], ["Middle", "proposed"]]));
    const kept = (await cuts()).find((x) => x.name === "Opener");
    // Its render goes on without waiting for the others.
    await r.wait(id, (x) => x.items.some((i) => i.node === "finish/render" && i.state === "done"));
    g.open();
    const end = await r.wait(id, (x) => parked(x).length === 2 && settled(x));
    expect(parked(end).map(nameOf).sort()).toEqual(["Closer", "Middle"]);
    expect(end.items.filter((i) => i.state === "failed")).toEqual([]);
    expect((await cuts()).find((x) => x.name === "Opener")).toEqual(kept);
    await r.c.stop();
  });

  it("takes a no while the run goes on, and every other cut still ends at Review", async () => {
    const g = gate();
    const r = rig(await newStore(), (tool, cut) => (tool === "clean_sound" && cut !== "Opener" ? g.shut : undefined));
    const { id } = await r.start();
    const [first] = parked(await r.wait(id, (x) => parked(x).length > 0));
    await r.c.continue(id, first!.id, undefined, true);
    g.open();
    const end = await r.wait(id, (x) => parked(x).length === 2 && settled(x));
    expect(parked(end).map(nameOf).sort()).toEqual(["Closer", "Middle"]);
    expect(end.items.filter((i) => i.node === "finish/render" && i.state !== "planned" && i.state !== "skipped")).toEqual([]);
    expect((await cuts()).find((x) => x.name === "Opener")!.state).not.toBe("approved");
    await r.c.stop();
  });

  it("takes a no back: the clip waits on the same Review again, and a yes then goes on to its render (790)", async () => {
    const r = rig(await newStore());
    const { id } = await r.start();
    await r.wait(id, (x) => parked(x).length === 3 && settled(x));
    const item = parked((await r.c.get(id))!).find((i) => nameOf(i) === "Opener")!.id;
    const state = async () => (await cuts()).find((x) => x.name === "Opener")!.state;
    await r.c.continue(id, item, undefined, true);
    expect(await state()).toBe("rejected");
    await r.c.undrop(id, item);
    expect(await state()).toBe("proposed");
    expect(parked((await r.c.get(id))!).map((i) => i.id)).toContain(item);
    await r.c.continue(id, item);
    expect(await state()).toBe("approved");
    await r.wait(id, (x) => x.items.some((i) => i.node === "finish/render" && i.state === "done"));
    await r.c.stop();
  });

  /** Sets a clip's state as the Clips page does on one no Review waits on yet; the run hears of it as the engine's own does. */
  const say = async (r: ReturnType<typeof rig>, run: string, name: string, state: "approved" | "rejected" | "proposed") => {
    const { id } = (await cuts()).find((x) => x.name === name)!;
    expect((await b.call("PUT", `/api/compositions/${show}/cuts/ranges/${id}/state`, { state })).statusCode).toBe(200);
    await r.c.decided(run, show, id, state);
  };
  const reviewOf = async (r: WorkflowRun, name: string) => {
    const { id } = (await cuts()).find((x) => x.name === name)!;
    return reviews(r).find((i) => (i.inputs.cut as WorkflowValue | undefined)?.id === id);
  };

  it("takes the answers given before a clip reaches its Review: a yes goes on to the render, a no ends there, and neither waits", async () => {
    const g = gate();
    const store = await newStore();
    const r = rig(store, (tool) => (tool === "better_picture" ? g.shut : undefined));
    const { id } = await r.start();
    await r.wait(id, (x) => x.items.filter((i) => i.node === "finish/better-picture" && i.state === "running").length > 0 && x.items.filter((i) => i.node === "cut" && i.state === "done").length === 3);
    await say(r, id, "Opener", "approved");
    await say(r, id, "Middle", "rejected");
    // Taken back before the run came to it: it is asked as if nothing was said.
    await say(r, id, "Closer", "approved");
    await say(r, id, "Closer", "proposed");
    g.open();
    const end = await r.wait(id, (x) => parked(x).length > 0 && settled(x) && reviews(x).every((i) => i.state !== "planned"));
    expect(parked(end).map(nameOf)).toEqual(["Closer"]);
    expect((await reviewOf(end, "Opener"))!.state).toBe("done");
    expect(await reviewOf(end, "Middle")).toMatchObject({ state: "skipped", error: "rejected by the owner" });
    expect(r.calls.filter((x) => x.startsWith("render_cut")).every((x) => x === "render_cut Opener")).toBe(true);
    expect(r.calls).toContain("render_cut Opener");
    await r.c.continue(id, parked(end)[0]!.id, undefined, true);
    expect((await r.wait(id, (x) => x.state !== "running")).state).toBe("done");
    // A no taken back once its run ended by it: the run waits on it again, and a yes goes on.
    await say(r, id, "Middle", "proposed");
    expect((await r.c.get(id))!.state).toBe("parked");
    await say(r, id, "Middle", "approved");
    await r.wait(id, (x) => x.state === "done");
    expect(r.calls).toContain("render_cut Middle");
    await r.c.stop();
  });

  it("goes on when a clip its Review waits on is kept or rejected on the clip itself", async () => {
    const r = rig(await newStore());
    const { id } = await r.start();
    await r.wait(id, (x) => parked(x).length === 3 && settled(x));
    await say(r, id, "Opener", "approved");
    await say(r, id, "Middle", "rejected");
    const run = await r.wait(id, (x) => settled(x) && x.items.some((i) => i.node === "finish/render" && i.state === "done"));
    expect(parked(run).map(nameOf)).toEqual(["Closer"]);
    expect(run.items.filter((i) => i.state === "failed")).toEqual([]);
    await r.c.stop();
  });

  it("hears an answer given just before the engine stopped once it starts again", async () => {
    const store = await newStore();
    const before = rig(store);
    const { id } = await before.start();
    await before.wait(id, (x) => parked(x).length === 3 && settled(x));
    await before.c.stop();
    const opener = (await cuts()).find((x) => x.name === "Opener")!;
    expect((await b.call("PUT", `/api/compositions/${show}/cuts/ranges/${opener.id}/state`, { state: "approved" })).statusCode).toBe(200);
    const after = rig(store);
    await after.c.start();
    const run = await after.wait(id, (x) => settled(x) && x.items.some((i) => i.node === "finish/render" && i.state === "done"));
    expect(parked(run).map(nameOf).sort()).toEqual(["Closer", "Middle"]);
    await after.c.stop();
  });

  it("takes an early yes at the first Review only, and by what the clip says now", async () => {
    const twice: Workflow = { ...finding, nodes: [...finding.nodes, { id: "again", node: "review", from: { cut: "cut.cut" } }] };
    const g = gate();
    const r = rig(await newStore(), (tool) => (tool === "hook_trim" || tool === "set_cut_edges" || tool === "clean_sound" ? g.shut : undefined));
    const { id } = await r.c.run(twice, { input: { composition: { kind: "composition", id: show } } });
    // The second Review waits at once, the first after the sound and picture: an answer on the clip is taken by the one asking.
    await r.wait(id, (x) => x.items.filter((i) => i.node === "again" && i.state === "parked").length === 3);
    await say(r, id, "Opener", "approved");
    // A yes told late, after the clip was rejected: the clip's word counts.
    await say(r, id, "Middle", "rejected");
    await r.c.decided(id, show, (await cuts()).find((x) => x.name === "Middle")!.id, "approved");
    g.open();
    const end = await r.wait(id, (x) => settled(x) && reviews(x).filter((i) => i.state === "parked").length === 3);
    const again = (name: string) => end.items.find((i) => i.node === "again" && nameOf(i) === name)!;
    expect([again("Opener").state, again("Middle").state, again("Closer").state]).toEqual(["done", "skipped", "parked"]);
    // Neither answer went on to the other Review.
    expect(parked(end).map(nameOf).sort()).toEqual(["Closer", "Middle", "Opener"]);
    expect(r.calls.filter((x) => x.startsWith("render_cut"))).toEqual([]);
    await r.c.stop();
  });

  it("still asks when only Claude set the clip approved", async () => {
    const g = gate();
    const r = rig(await newStore(), (tool) => (tool === "better_picture" ? g.shut : undefined));
    const { id } = await r.start();
    await r.wait(id, (x) => x.items.some((i) => i.node === "finish/better-picture" && i.state === "running"));
    const opener = (await cuts()).find((x) => x.name === "Opener")!;
    const tool = b.engine.operations.tools(true).find((t) => t.name === "set_cut_state")!;
    expect((await tool.call({ name: show, id: opener.id, state: "approved" }, "127.0.0.1:80")).status).toBe(200);
    g.open();
    const end = await r.wait(id, (x) => parked(x).length === 3 && settled(x));
    expect(parked(end).map(nameOf)).toContain("Opener");
    await r.c.stop();
  });

  it("takes the run up where it was when the engine starts again: the waiting cut still waits, and no step already done runs again", async () => {
    const store = await newStore();
    const g = gate();
    const before = rig(store, (tool, cut) => (tool === "clean_sound" && cut !== "Opener" ? g.shut : undefined));
    const { id } = await before.start();
    const mid = await before.wait(id, (x) => parked(x).length === 1 && x.items.some((i) => i.node === "finish/clean-sound" && i.state === "running"));
    const done = mid.items.filter((i) => i.state === "done").map((i) => i.id);
    const left = mid.items.find((i) => i.state === "running")!;
    // Stopped mid-call, as an engine that quits: the held call's answer never reaches the run.
    await before.c.stop();
    const after = rig(store);
    await after.c.start();
    const end = await after.wait(id, (x) => parked(x).length === 3 && settled(x));
    expect(end.items.filter((i) => i.state === "failed")).toEqual([]);
    // Every step done before is as it ended then.
    for (const item of done) expect(end.items.find((i) => i.id === item), item).toEqual(mid.items.find((i) => i.id === item));
    // The one left mid-call is called again, once; nothing the first engine had finished is.
    expect(after.calls.filter((x) => x === `clean_sound ${nameOf(left)}`)).toHaveLength(1);
    expect(after.calls.filter((x) => x.endsWith(" Opener") || x.startsWith("add_cut"))).toEqual([]);
    expect(await cuts()).toHaveLength(3);
    g.open();
    await after.c.stop();
  });
});

describe("whose turn is next (785)", () => {
  const item = (node: string, key: string) => ({ id: `${node}@${key}`, node, key, parent: null, state: "queued", inputs: { bit: { kind: "bit", id: key, data: { from: { a: 30, b: 10 }[key[4]!] } } } });
  const run = (workflow: string, items: ReturnType<typeof item>[]) => ({ id: workflow, workflow, nodes: [{ id: "cut" }, { id: "hook" }], items }) as unknown as Run;
  const turns = (r: Run) => r.items.map((i) => ({ run: r, item: i }));

  it("is the earliest clip in the show, and of one clip the step nearest Review", () => {
    const r = run("find-moments", [item("cut", "bit:a"), item("cut", "bit:b"), item("hook", "bit:b")]);
    expect(startsAt(r, r.items[0]!)).toBe(30);
    expect(nextTurn(turns(r))).toBe(2);
  });

  it("stays the first that came in any other workflow, and between two runs", () => {
    const other = run("gig-to-shorts", [item("cut", "bit:a"), item("cut", "bit:b")]);
    expect(nextTurn(turns(other))).toBe(0);
    const [one, two] = [run("find-moments", [item("cut", "bit:a")]), run("find-moments", [item("cut", "bit:b")])];
    expect(nextTurn([...turns(one), ...turns(two)])).toBe(0);
  });
});

describe("what a later clip may change (785)", () => {
  const range = (id: string, from: number, to: number, state = "approved") => ({ id, from, to, state }) as Parameters<typeof unkept>[0][number];

  it("is its own stretch without what approved cuts play", () => {
    const span = { from: 10, to: 20 };
    expect(unkept([range("me", 10, 20)], "me", span)).toEqual([span]);
    expect(unkept([range("waits", 12, 14, "proposed")], "me", span)).toEqual([span]);
    expect(unkept([range("kept", 12, 14)], "me", span)).toEqual([{ from: 10, to: 12 }, { from: 14, to: 20 }]);
    expect(unkept([range("kept", 5, 14)], "me", span)).toEqual([{ from: 14, to: 20 }]);
    expect(unkept([range("kept", 5, 25)], "me", span)).toEqual([]);
  });
});
