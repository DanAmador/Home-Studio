import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import type { AgentJob, Job, RenderJob, Workflow, WorkflowRun } from "@homestudio/contract/api";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import { Conductor, named } from "../src/workflows/conductor";
import type { CallTool, NodeEntry, Port, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { registerWorkflows } from "../src/workflows/routes";
import { check, flatten, inputsRead, type Saved } from "../src/workflows/run";

/**
 * A saved workflow held as a step of another (workflows map, ticket 270), on a throwaway store with fake lane nodes: an
 * outer workflow holding a two-node inner one (a Claude pick, then a Review) over two bits makes four inner items under
 * the item that made the bits, on the outer run's one Claude cap; a Review inside parks the outer run, which a restarted
 * conductor takes up and finishes. A workflow that holds itself, directly or through another, is refused with the path.
 */

const port = (name: string, kind: Port["kind"], list?: true): Port => ({ name, kind, description: "", ...(list ? { list } : {}) });
const builtin = (id: string) => BUILTINS.find((n) => n.id === id)!;
const fake = (id: string, lane: NodeEntry["lane"], takes: Port[], makes: Port[], outputs: NodeEntry["outputs"]): NodeEntry => ({
  id,
  version: "1",
  about: id,
  takes,
  makes,
  params: { type: "object", properties: {} },
  lane,
  tool: `fake_${id}`,
  cache: false,
  family: "make",
  args: (inputs) => ({ inputs }),
  outputs,
});
const bit = (id: string): Ref => ({ kind: "bit", id });
const nodes: NodeEntry[] = [
  fake("bits", "instant", [port("recording", "recording")], [port("bits", "bit", true)], () => ({ bits: [bit("b1"), bit("b2")] })),
  fake("pick", "agent", [port("bit", "bit")], [port("composition", "composition")], (_answer, inputs) => ({ composition: { kind: "composition", id: `c-${(inputs.bit as Ref).id}` } })),
  fake("post", "renderer", [port("approved", "approved")], [port("render", "render", true)], (answer) => ({ render: [{ kind: "render", id: (answer as RenderJob).render! }] })),
  builtin("review"),
  builtin("workflow"),
];

const inner: Workflow = { id: "pick-review", name: "Pick and review", inputs: { bit: "bit" }, nodes: [{ id: "pick", node: "pick" }, { id: "review", node: "review", from: { composition: "pick.composition" } }] };
const outer: Workflow = {
  id: "outer",
  name: "Outer",
  inputs: { recording: "recording" },
  nodes: [
    { id: "bits", node: "bits" },
    { id: "short", node: "workflow", from: { bit: "bits.bits" }, params: { workflow: "pick-review" } },
    { id: "post", node: "post", from: { approved: "short.approved" } },
  ],
};
const holds = (id: string, held: string): Workflow => ({ id, name: id, inputs: { bit: "bit" }, nodes: [{ id: "inner", node: "workflow", params: { workflow: held } }] });

describe("a saved workflow held as a step", () => {
  let store: Store;
  const jobs = new Map<string, Job | AgentJob>();
  const call: CallTool = async (name) => {
    if (name === "fake_bits") return {};
    const id = `${name}-${jobs.size + 1}`;
    const job = (name === "fake_pick" ? { id, state: "queued", sessionId: id } : { kind: "render", lane: "renders", id, state: "queued", render: null, error: null }) as Job | AgentJob;
    jobs.set(id, job);
    return job;
  };
  const conductor = (hub: EventHub, cap?: number) => new Conductor({ store, nodes: () => nodes, call, hub, job: async (id) => jobs.get(id) ?? null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => null, cap });
  const end = (hub: EventHub, id: string, more: Record<string, unknown> = {}) => {
    const job = { ...jobs.get(id)!, state: "done", ...more } as Job | AgentJob;
    jobs.set(id, job);
    hub.emit("sessionId" in job ? { type: "agent", job: job as AgentJob } : { type: "job", job: job as Job });
  };
  const until = async (c: Conductor, id: string, ok: (run: WorkflowRun) => boolean): Promise<WorkflowRun> => {
    for (let i = 0; ; i++) {
      const run = (await c.get(id))!;
      if (ok(run)) return run;
      if (i > 400) throw new Error(`Run ${id} never got there: ${JSON.stringify(run.items.map((x) => [x.id, x.state, x.error]))}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const states = (run: WorkflowRun) => Object.fromEntries(run.items.map((i) => [i.id, i.parked ? `${i.state}:${i.parked}` : i.state]));

  beforeAll(async () => {
    store = new Store(await mkdtemp(path.join(tmpdir(), "homestudio-workflow-nested-")));
    await store.writeJson("workflows/pick-review.json", inner);
    await store.writeJson("workflows/outer.json", outer);
  });

  it("checks the held workflow's open inputs and outputs as the step's ports, and refuses one that holds itself with the path", () => {
    const known = { workflow: ((id) => ({ "pick-review": inner, a: holds("a", "b"), b: holds("b", "a") })[id]) as Saved };
    expect(check(outer, nodes, known).problems).toEqual([]);
    expect(check({ ...outer, nodes: [...outer.nodes.slice(0, 2), { id: "post", node: "post", from: { approved: "short.composition" } }] }, nodes, known).problems).toEqual(['nodes[2].from.approved: "short" makes no "composition".']);
    expect(check(holds("a", "b"), nodes, known).problems).toEqual(['nodes[0].params.workflow: holds "a" again through b → a.']);
    expect(check(holds("self", "self"), nodes, known).problems).toEqual(['nodes[0].params.workflow: holds "self" again through self.']);
    expect(check(holds("x", "nope"), nodes, known).problems).toEqual(['nodes[0].params.workflow: no saved workflow "nope".']);
    expect(check({ id: "y", name: "y", nodes: [{ id: "w", node: "workflow" }] }, nodes, known).problems).toEqual(["nodes[0].params.workflow: the node needs it."]);
  });

  it("answers the held workflow's signature as the step's ports, a list where an inner step reads one, and refuses a wrong kind into it with its path", () => {
    const ports = check(outer, nodes, { workflow: (id) => (id === "pick-review" ? inner : undefined) }).ports;
    expect(ports.short!.takes.map((t) => [t.name, t.kind, t.list])).toEqual([["bit", "bit", undefined]]);
    expect(ports.short!.makes.map((m) => [m.name, m.kind])).toEqual([["approved", "approved"]]);
    const many: Workflow = { id: "many", name: "many", inputs: { bits: "bit" }, nodes: [{ id: "join", node: "join" }] };
    const join = fake("join", "instant", [port("bits", "bit", true)], [port("composition", "composition")], () => ({}));
    const held = (from: string): Workflow => ({ id: "o", name: "o", inputs: { recording: "recording" }, nodes: [{ id: "m", node: "workflow", from: { bits: from }, params: { workflow: "many" } }] });
    const out = check(held("recording"), [...nodes, join], { workflow: (id) => (id === "many" ? many : undefined) });
    expect(out.ports.m!.takes.map((t) => [t.name, t.list])).toEqual([["bits", true]]);
    expect(out.problems).toEqual(["nodes[0].from.bits: it takes bit, and the input \"recording\" is recording."]);
  });

  it("finds the built-in Comedian set by a step that names it, and the store's own copy first", async () => {
    const dir = new Store(await mkdtemp(path.join(tmpdir(), "homestudio-workflow-builtin-")));
    await dir.writeJson("preps/standup-set.json", { id: "standup-set", name: "Standup set", steps: [{ id: "bits", capability: "sections" }] });
    expect((check({ id: "x", name: "x", inputs: { recording: "recording" }, nodes: [{ id: "set", node: "workflow", from: { recording: "recording" }, params: { workflow: "comedian-set" } }] }, BUILTINS, await named(dir))).problems).toEqual([]);
    await dir.writeJson("workflows/comedian-set.json", inner);
    expect((await named(dir)).workflow!("comedian-set")).toEqual(inner);
  });

  it("carries a param left open inside a held workflow to the run input the holding step maps it to", () => {
    const look: NodeEntry = { ...fake("look", "instant", [port("composition", "composition")], [port("composition", "composition")], () => ({})), params: { type: "object", properties: { title: { type: "string" } } } };
    const all = [...nodes, look];
    const dress: Workflow = { id: "dress", name: "dress", inputs: { composition: "composition", title: "text" }, nodes: [{ id: "look", node: "look", from: { composition: "composition", title: "title" } }] };
    const top: Workflow = { id: "top", name: "top", inputs: { composition: "composition", t: "text" }, nodes: [{ id: "d", node: "workflow", from: { composition: "composition", title: "t" }, params: { workflow: "dress" } }] };
    const known = { workflow: ((id) => ({ dress })[id]) as Saved };
    expect(check(top, all, known).problems).toEqual([]);
    const flat = flatten(top, all, known);
    expect(flat.nodes).toEqual([{ id: "d/look", node: "look", from: { composition: "composition", title: "t" } }]);
    expect([...inputsRead(flat, all)].sort()).toEqual(["composition", "t"]);
  });

  it("runs the inner steps over two bits on the outer run's cap: four inner items, a Review inside parks the run, a restart takes it up", async () => {
    const hub = new EventHub();
    const first = conductor(hub, 1);
    await first.start();
    let run = await first.run(outer, { input: { recording: { kind: "recording", id: "sets/set.mp4" } } });
    expect(run.nodes.map((s) => [s.id, s.from])).toEqual([
      ["bits", undefined],
      ["short/pick", { bit: "bits.bits" }],
      ["short/review", { composition: "short/pick.composition" }],
      ["post", { approved: "short/review.approved" }],
    ]);
    run = await until(first, run.id, (r) => r.items.some((i) => i.jobs?.length));
    const innerItems = run.items.filter((i) => i.node.startsWith("short/"));
    expect(innerItems.map((i) => [i.id, i.parent])).toEqual([
      ["short/pick@bit:b1", "bits@run"],
      ["short/pick@bit:b2", "bits@run"],
      ["short/review@bit:b1", null],
      ["short/review@bit:b2", null],
    ]);
    // One cap for the run, the inner picks counted on it: the second parks.
    expect(states(run)).toMatchObject({ "short/pick@bit:b1": "queued", "short/pick@bit:b2": "parked:capped" });
    expect(run.claude).toEqual({ cap: 1, used: 1 });
    // The refusal names the parked ids, prefixed; the item's own id goes on when one parked item ends so.
    await expect(first.continue(run.id, "pick@bit:b1")).rejects.toThrow("the parked items are short/pick@bit:b2");
    run = await first.continue(run.id, "pick@bit:b2");
    expect(run.claude).toEqual({ cap: 2, used: 2 });
    run = await until(first, run.id, (r) => r.items.filter((i) => i.jobs?.length).length === 2);
    for (const item of run.items.filter((i) => i.jobs?.length)) end(hub, item.jobs![0]!);

    // The Reviews inside park the outer run.
    run = await until(first, run.id, (r) => r.state === "parked");
    expect(states(run)).toEqual({ "bits@run": "done", "short/pick@bit:b1": "done", "short/pick@bit:b2": "done", "short/review@bit:b1": "parked:review", "short/review@bit:b2": "parked:review", "post@bit:b1": "planned", "post@bit:b2": "planned" });

    // The engine stops; the next takes the parked run up from its file, the inner steps with it.
    await first.stop();
    const hub2 = new EventHub();
    const second = conductor(hub2);
    await second.start();
    run = await second.continue(run.id, null);
    run = await until(second, run.id, (r) => r.items.filter((i) => i.node === "post" && i.jobs?.length).length === 2);
    for (const item of run.items.filter((i) => i.node === "post")) end(hub2, item.jobs![0]!, { render: `r-${item.key}` });
    run = await until(second, run.id, (r) => r.state === "done");
    expect(run.items.filter((i) => i.node === "post").map((i) => i.outputs)).toEqual([{ render: [{ kind: "render", id: "r-bit:b1" }] }, { render: [{ kind: "render", id: "r-bit:b2" }] }]);
    expect(run.claude).toEqual({ cap: 2, used: 2 });
    await second.stop();
  });

  it("refuses a cycle at save and at run, with its path", async () => {
    const c = conductor(new EventHub());
    const app = Fastify();
    registerWorkflows(app, store, c, () => nodes);
    expect((await app.inject({ method: "PUT", url: "/api/workflows/a", payload: { ...holds("a", "pick-review"), id: undefined } })).statusCode).toBe(200);
    const b = await app.inject({ method: "PUT", url: "/api/workflows/b", payload: { name: "b", inputs: { bit: "bit" }, nodes: [{ id: "inner", node: "workflow", params: { workflow: "a" } }] } });
    expect(b.statusCode).toBe(200);
    // a over again, now holding b, which holds a.
    const again = await app.inject({ method: "PUT", url: "/api/workflows/a", payload: { name: "a", inputs: { bit: "bit" }, nodes: [{ id: "inner", node: "workflow", params: { workflow: "b" } }] } });
    expect(again.statusCode).toBe(400);
    expect(again.json().problems).toEqual(['nodes[0].params.workflow: holds "a" again through b → a.']);
    expect((await app.inject({ method: "POST", url: "/api/workflows/check", payload: { id: "a", nodes: [{ id: "inner", node: "workflow", params: { workflow: "b" } }], inputs: { bit: "bit" } } })).json()).toMatchObject({ ok: false, problems: ['nodes[0].params.workflow: holds "a" again through b → a.'] });
    await expect(c.plan(holds("a", "b"), { input: { bit: bit("b1") } })).rejects.toMatchObject({ status: 400, problems: ['nodes[0].params.workflow: holds "a" again through b → a.'] });
    await app.close();
    await c.stop();
  });

  it("applies a held workflow's preset when named, validates options against it, and refuses an unknown preset (560)", () => {
    const look: NodeEntry = { ...fake("look", "instant", [port("composition", "composition")], [port("composition", "composition")], () => ({})), params: { type: "object", properties: { brand: { type: "string" } } } };
    const alt: NodeEntry = { ...fake("alt", "instant", [port("bit", "bit")], [port("composition", "composition")], () => ({})), params: { type: "object", properties: { style: { type: "string" } } } };
    const all = [...nodes, look, alt];
    const base: Workflow = {
      id: "multi",
      name: "Multi",
      inputs: { bit: "bit" },
      nodes: [{ id: "pick", node: "pick" }],
      presets: [
        { id: "plain", name: "Plain" },
        { id: "dressed", name: "Dressed", inputs: { bit: "bit", title: "text" }, nodes: [{ id: "alt", node: "alt", from: { bit: "bit" } }, { id: "look", node: "look", from: { composition: "alt.composition", brand: "title" } }] },
        { id: "loop", name: "Loop", nodes: [{ id: "self", node: "workflow", params: { workflow: "top-preset" } }] },
      ],
    };
    const known = { workflow: ((id) => (id === "multi" ? base : id === "top-preset" ? holds("top-preset", "multi") : undefined)) as Saved };
    const call = (params: Record<string, unknown>, from: Record<string, string> = { bit: "bit", title: "t" }): Workflow => ({ id: "outer-p", name: "Outer P", inputs: { bit: "bit", t: "text" }, nodes: [{ id: "m", node: "workflow", from, params }] });

    const ok = check(call({ workflow: "multi", preset: "dressed", "alt.style": "bold" }), all, known);
    expect(ok.problems).toEqual([]);
    expect(ok.ports.m!.takes.map((t) => [t.name, t.optional])).toEqual([["bit", undefined], ["title", true]]);
    const flat = flatten(call({ workflow: "multi", preset: "dressed", "alt.style": "bold" }), all, known);
    expect(flat.nodes.map((n) => [n.id, n.node, n.from, n.params])).toEqual([
      ["m/alt", "alt", { bit: "bit" }, { style: "bold" }],
      ["m/look", "look", { composition: "m/alt.composition", brand: "t" }, undefined],
    ]);
    expect(check(call({ workflow: "multi", preset: "plain", "alt.style": "bold" }, { bit: "bit" }), all, known).problems).toEqual(['nodes[0].params.alt.style: "multi" has no step "alt" with a param "style".']);
    expect(check(call({ workflow: "multi", preset: "nope" }, { bit: "bit" }), all, known).problems).toEqual(['nodes[0].params.preset: "multi" has no preset "nope": it has plain, dressed, loop.']);
    expect(check({ id: "top-preset", name: "top", inputs: { bit: "bit" }, nodes: [{ id: "m", node: "workflow", params: { workflow: "multi", preset: "loop" } }] }, all, known).problems).toEqual(['nodes[0].params.workflow: holds "top-preset" again through multi → top-preset.']);
  });
});
