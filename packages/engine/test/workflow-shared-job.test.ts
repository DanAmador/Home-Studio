import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Job, Workflow, WorkflowRun } from "@homestudio/contract/api";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import { Conductor } from "../src/workflows/conductor";
import type { NodeEntry } from "../src/workflows/nodes";

/** Two runs waiting on one lane job (a shared prep, 707): both go on when it ends, and cancelling one leaves the other waiting. */
const lane: NodeEntry = {
  id: "lane",
  version: "1",
  about: "lane",
  takes: [],
  makes: [],
  params: { type: "object", properties: {} },
  lane: "renderer",
  tool: "fake_lane",
  cache: false,
  family: "make",
  args: () => ({}),
  outputs: () => ({}),
};
const flow: Workflow = { id: "shared", name: "Shared", nodes: [{ id: "lane", node: "lane" }] };

describe("two runs on one lane job", () => {
  const setup = async () => {
    const store = new Store(await mkdtemp(path.join(os.tmpdir(), "shared-job-")));
    const hub = new EventHub();
    let job = { kind: "render", lane: "renders", id: "prep-1", state: "queued", render: null, error: null } as unknown as Job;
    const cancelled: string[] = [];
    const c = new Conductor({ store, nodes: () => [lane], call: async () => job, hub, job: async () => job, cancelJob: (id) => void cancelled.push(id), exists: () => false, compositionHead: async () => null });
    const until = async (id: string, ok: (r: WorkflowRun) => boolean) => {
      for (let i = 0; ; i++) {
        const r = (await c.get(id))!;
        if (ok(r)) return r;
        if (i > 200) throw new Error(`never: ${JSON.stringify(r.items.map((x) => [x.id, x.state, x.error]))}`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    };
    const end = () => {
      job = { ...job, state: "done" } as Job;
      hub.emit({ type: "job", job });
    };
    const reset = () => void (job = { ...job, state: "queued" } as Job);
    return { c, until, end, cancelled, reset };
  };
  const waiting = (r: WorkflowRun) => !!r.items[0]?.jobs?.length;

  it("finishes both when the job ends", async () => {
    const { c, until, end, cancelled } = await setup();
    const a = await c.run(flow, {});
    const b = await c.run(flow, {});
    await until(a.id, waiting);
    await until(b.id, waiting);
    end();
    expect((await until(a.id, (r) => r.state === "done")).state).toBe("done");
    expect((await until(b.id, (r) => r.state === "done")).state).toBe("done");
    expect(cancelled).toEqual([]);
    await c.stop();
  });

  it("cancelling one leaves the other waiting, and the job is cancelled only with the last", async () => {
    const { c, until, end, cancelled, reset } = await setup();
    const a = await c.run(flow, {});
    const b = await c.run(flow, {});
    await until(a.id, waiting);
    await until(b.id, waiting);
    await c.cancel(a.id);
    expect(cancelled).toEqual([]);
    expect((await c.get(b.id))!.state).not.toBe("cancelled");
    end();
    expect((await until(b.id, (r) => r.state === "done")).state).toBe("done");

    reset();
    const x = await c.run(flow, {});
    const y = await c.run(flow, {});
    await until(x.id, waiting);
    await until(y.id, waiting);
    await c.cancel(x.id);
    await c.cancel(y.id);
    expect(cancelled.length).toBe(1);
    await c.stop();
  });
});
