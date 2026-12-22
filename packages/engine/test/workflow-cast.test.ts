import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Workflow, WorkflowRun } from "@homestudio/contract/api";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import { Conductor, named } from "../src/workflows/conductor";
import type { CallTool, NodeEntry, Port, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { check, type Saved } from "../src/workflows/run";

/**
 * A param left open and asked at Run that a run may leave out (gig-stress-test, ticket 313): the cast of a gig, asked once at
 * the top of Gig → shorts, reaches the prep of every take through the Comedian set it holds; a run with no cast still runs.
 * The prep here is a fake that takes the node's own `cast` param, so what is tried is how an optional ask flows, held twice.
 */

const port = (name: string, kind: Port["kind"], list?: true): Port => ({ name, kind, description: "", ...(list ? { list } : {}) });
const prep: NodeEntry = {
  id: "prep",
  version: "1",
  about: "prep",
  takes: [port("recording", "recording")],
  makes: [port("bits", "bit", true)],
  params: { type: "object", properties: { cast: { type: "string" } } },
  lane: "instant",
  tool: "fake_prep",
  cache: false,
  family: "make",
  args: (inputs, params) => ({ recording: (inputs.recording as Ref).id, cast: params.cast ?? null }),
  outputs: () => ({ bits: [{ kind: "bit", id: "b" }] }),
};
const nodes: NodeEntry[] = [prep, BUILTINS.find((n) => n.id === "workflow")!];

const set: Workflow = { id: "set", name: "Set", inputs: { recording: "recording", cast: "text" }, nodes: [{ id: "prep", node: "prep", from: { recording: "recording", cast: "cast" } }] };
const gig: Workflow = { id: "gig", name: "Gig", inputs: { clips: "recording", cast: "text" }, nodes: [{ id: "set", node: "workflow", from: { recording: "clips", cast: "cast" }, params: { workflow: "set" } }] };
const take = (id: string): Ref => ({ kind: "recording", id });
const cast = (text: string): Ref => ({ kind: "text", id: text });
const BILL = "host: Nathan; comedians: Juni, Kira, Rocco, Ben";

describe("a cast asked at Run, optional", () => {
  let store: Store;
  const asked: Record<string, unknown>[] = [];
  const call: CallTool = async (name, args) => {
    if (name === "projects") return { projects: [] };
    asked.push(args as Record<string, unknown>);
    return {};
  };
  const conductor = (all: NodeEntry[] = nodes) => new Conductor({ store, nodes: () => all, call, hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => null });
  const finished = async (c: Conductor, id: string): Promise<WorkflowRun> => {
    for (let i = 0; ; i++) {
      const run = (await c.get(id))!;
      if (run.items.every((x) => x.state === "done")) return run;
      if (i > 200) throw new Error(`Run ${id} never finished: ${JSON.stringify(run.items.map((x) => [x.id, x.state, x.error]))}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  beforeAll(async () => {
    store = new Store(await mkdtemp(path.join(tmpdir(), "homestudio-workflow-cast-")));
    await store.writeJson("workflows/set.json", set);
    await store.writeJson("workflows/gig.json", gig);
  });

  it("leaves the cast an optional input of the held workflow, and needs none to start", async () => {
    const known = { workflow: ((id) => ({ set, gig })[id]) as Saved };
    expect(check(gig, nodes, known).problems).toEqual([]);
    expect(check(gig, nodes, known).ports.set!.takes.map((t) => [t.name, t.kind, t.optional])).toEqual([["recording", "recording", undefined], ["cast", "text", true]]);
    const c = conductor();
    expect((await c.plan(gig, { input: { clips: [take("mic/a.wav")] } })).items.map((i) => i.node)).toEqual(["set/prep"]);
    // The clips are still needed, and a cast of the wrong kind is still refused.
    await expect(c.plan(gig, { input: {} })).rejects.toThrow(/input.clips/);
    await expect(c.plan(gig, { input: { clips: [take("mic/a.wav")], cast: [take("mic/b.wav")] } })).rejects.toThrow(/input.cast: a text is wanted/);
  });

  it("is asked at Run by the built-in Gig → shorts and Comedian set, reaching the prep node as the bits step's param, and neither needs one", async () => {
    await store.writeJson("preps/standup-set.json", { id: "standup-set", name: "Stand-up set", steps: [{ id: "bits", capability: "sections" }] });
    const known = await named(store);
    for (const id of ["gig-to-shorts", "comedian-set"]) expect(check(known.workflow!(id)!, BUILTINS, known).problems).toEqual([]);
    expect(check(known.workflow!("gig-to-shorts")!, BUILTINS, known).ports.set!.takes.find((t) => t.name === "cast")).toMatchObject({ kind: "text", optional: true });
    const asked = { clips: [take("mic/h1.wav")], cast: cast(BILL) };
    const c = conductor(BUILTINS);
    // The plan reaches Sync takes first; the prep of each take waits behind it.
    const planned = await c.plan(known.workflow!("gig-to-shorts")!, { input: asked });
    expect(planned.items.map((i) => i.node)).toEqual(["sync/sync"]);
    expect(planned.waiting).toContain("set/prep");
    const { cast: _none, ...plain } = asked;
    expect((await c.plan(known.workflow!("gig-to-shorts")!, { input: plain })).waiting).toContain("set/prep");
    const real = BUILTINS.find((n) => n.id === "prep")!;
    const inputs = { recording: take("mic/h1.wav") };
    expect(real.args!(inputs, { recipe: "standup-set", cast: BILL })).toEqual({ folder: "mic", file: "h1.wav", recipe: "standup-set", params: { bits: { cast: BILL } } });
    expect(real.args!(inputs, { recipe: "standup-set" })).toEqual({ folder: "mic", file: "h1.wav", recipe: "standup-set" });
  });

  it("hands the cast asked once at the top to the prep of every take, and none where none was asked", async () => {
    const c = conductor();
    asked.length = 0;
    const withCast = await c.run(gig, { input: { clips: [take("mic/h1.wav"), take("mic/h2.wav")], cast: cast(BILL) } });
    await finished(c, withCast.id);
    expect(asked.map((a) => [a.recording, a.cast]).sort()).toEqual([["mic/h1.wav", BILL], ["mic/h2.wav", BILL]]);
    asked.length = 0;
    const without = await c.run(gig, { input: { clips: [take("mic/h1.wav")] } });
    await finished(c, without.id);
    expect(asked.map((a) => [a.recording, a.cast])).toEqual([["mic/h1.wav", null]]);
    await c.stop();
  });
});
