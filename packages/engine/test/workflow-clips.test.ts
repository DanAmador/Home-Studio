import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Workflow, WorkflowRun } from "@homestudio/contract/api";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import { Conductor } from "../src/workflows/conductor";
import type { CallTool, NodeEntry, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";

/**
 * Sending a workflow new clips (workflows map, ticket 283), on a throwaway store: a list of recordings makes one branch
 * each; compositions sent to a composition input skip prep; a recording sent to a composition input is wrapped (a new
 * composition named after it, `-2` when taken); two lists can't fan into one step; a pinned Clips source makes its recording.
 */

const rec = (id: string): Ref => ({ kind: "recording", id });
const comp = (id: string): Ref => ({ kind: "composition", id });
const two: NodeEntry = { ...BUILTINS.find((n) => n.id === "format")!, id: "two", takes: [{ name: "a", kind: "composition", description: "" }, { name: "b", kind: "composition", description: "" }] };

describe("a run sent clips", () => {
  let store: Store;
  let calls: [string, Record<string, unknown>][];
  let taken: Set<string>;
  const call: CallTool = async (tool, args) => {
    calls.push([tool, args]);
    if (tool === "library") return { folders: [{ recordings: [{ path: "inbox/Set One.mp4", width: 1080, height: 1920 }] }] };
    if (tool === "timeline") {
      if (!taken.has(String(args.name))) throw new Error("timeline answered 404");
      return {};
    }
    if (tool === "create_composition") {
      if (taken.has(String(args.name))) throw new Error("create_composition answered 409: taken");
      taken.add(String(args.name));
    }
    return {};
  };
  const conductor = () => new Conductor({ store, nodes: () => [...BUILTINS, two], call, hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => null });
  const flow = (inputs: Workflow["inputs"], nodes: Workflow["nodes"]): Workflow => ({ id: "t", name: "T", inputs, nodes });
  const until = async (c: Conductor, id: string, done: (r: WorkflowRun) => boolean): Promise<WorkflowRun> => {
    for (let i = 0; ; i++) {
      const run = (await c.get(id))!;
      if (done(run)) return run;
      if (i > 300) throw new Error(JSON.stringify(run.items.map((x) => [x.id, x.state, x.error])));
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  beforeAll(async () => {
    store = new Store(await mkdtemp(path.join(tmpdir(), "homestudio-workflow-clips-")));
  });

  it("makes one branch per recording sent, and skips prep for compositions", async () => {
    const c = conductor();
    const prep = await c.plan(flow({ recording: "recording" }, [{ id: "prep", node: "prep" }]), { input: { recording: [rec("a/1.mp4"), rec("a/2.mp4"), rec("a/3.mp4")] } });
    expect(prep.items.map((i) => i.id)).toEqual(["prep@recording:a/1.mp4", "prep@recording:a/2.mp4", "prep@recording:a/3.mp4"]);
    const fmt = await c.plan(flow({ composition: "composition" }, [{ id: "format", node: "format" }]), { input: { composition: [comp("x"), comp("y")] } });
    expect(fmt.items.map((i) => i.id)).toEqual(["format@composition:x", "format@composition:y"]);
  });

  it("wraps a recording sent to a composition input, one composition each, named after it", async () => {
    calls = [];
    taken = new Set(["set-one"]);
    const c = conductor();
    const w = flow({ composition: "composition" }, [{ id: "format", node: "format" }]);
    const planned = await c.plan(w, { input: { composition: [rec("inbox/Set One.mp4")] } });
    expect(planned.items.map((i) => i.id)).toEqual(["wrap-composition@recording:inbox/Set One.mp4", "format@recording:inbox/Set One.mp4"]);
    const run = await c.run(w, { input: { composition: [rec("inbox/Set One.mp4")] } });
    const done = await until(c, run.id, (r) => r.state !== "running");
    expect(done.state).toBe("done");
    expect(done.items.find((i) => i.node === "wrap-composition")!.outputs).toEqual({ composition: { kind: "composition", id: "set-one-2", data: { recording: "inbox/Set One.mp4" } } });
    expect(calls.filter(([t]) => t === "create_composition").map(([, a]) => a)).toEqual([{ name: "set-one-2", shots: [], width: 1080, height: 1920 }]);
    expect(calls).toContainEqual(["add_recording", { name: "set-one-2", recording: "inbox/Set One.mp4" }]);
    expect(calls).toContainEqual(["add_format", expect.objectContaining({ name: "set-one-2" })]);
  });

  it("refuses mixed kinds, a recording where a recording-less kind is wanted, and two lists into one step", async () => {
    const c = conductor();
    const w = flow({ composition: "composition" }, [{ id: "format", node: "format" }]);
    await expect(c.plan(w, { input: { composition: [rec("a/1.mp4"), comp("x")] } })).rejects.toThrow(/not both/);
    await expect(c.plan(flow({ composition: "composition" }, [{ id: "prep", node: "prep", from: { recording: "composition" } }]), { input: { composition: [rec("a/1.mp4")] } })).rejects.toThrow();
    const both = flow({ a: "composition", b: "composition" }, [{ id: "two", node: "two" }]);
    await expect(c.plan(both, { input: { a: [comp("x"), comp("y")], b: [comp("z"), comp("w")] } })).rejects.toThrow(/one list only/);
    expect((await c.plan(both, { input: { a: [comp("x"), comp("y")], b: comp("z") } })).items).toHaveLength(2);
  });

  it("makes the recording of a pinned Clips source", async () => {
    calls = [];
    const c = conductor();
    const run = await c.run(flow({}, [{ id: "clips", node: "clips", params: { recording: "inbox/a.mp4" } }]), {});
    const done = await until(c, run.id, (r) => r.state !== "running");
    expect(done.items[0]!.outputs).toEqual({ recording: rec("inbox/a.mp4") });
    expect(calls).toContainEqual(["recording_tracks", { recording: "inbox/a.mp4" }]);
  });

  it("needs no value for an open input no step reads, and still needs one a step reads", async () => {
    const c = conductor();
    const pins = ["clips-3", "clips-2", "clips"].map((id, n) => ({ id, node: "clips", params: { recording: `inbox/${n}.mp4` } }));
    const wired = flow({ clips: "recording" }, [...pins, { id: "sync", node: "sync", from: { clips: pins.map((p) => `${p.id}.recording`) } }]);
    const planned = await c.plan(wired, { input: {} });
    expect(planned.items.some((i) => i.node === "sync")).toBe(true);
    await expect(c.plan(wired, { input: { clips: [comp("x")] } })).rejects.toThrow(/a recording is wanted/);
    await expect(c.plan(flow({ clips: "recording" }, [{ id: "sync", node: "sync" }]), { input: {} })).rejects.toThrow(/the run needs a recording/);
  });
});
