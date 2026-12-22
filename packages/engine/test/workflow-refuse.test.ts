import { describe, expect, it } from "vitest";
import type { Workflow } from "@homestudio/contract/api";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import prep from "../src/workflows/nodes/prep";
import { Conductor, WorkflowError } from "../src/workflows/conductor";
import type { NodeEntry, Port } from "../src/workflows/nodes";
import { makeStore } from "./fixtures";

/** A run that can't work here refuses at the start, in words (706), and a prep that found nothing fails with why. */

const port = (name: string, kind: Port["kind"]): Port => ({ name, kind, description: "" });
const fake = (id: string, extra: Partial<NodeEntry> = {}): NodeEntry => ({ id, name: id, version: "1", about: id, stage: "read", takes: [port("recording", "recording")], makes: [port("tracks", "tracks")], params: { type: "object" }, lane: "instant", tool: `t_${id}`, cache: false, family: "make", args: () => ({}), outputs: () => ({}), ...extra });
const workflow = (node: string): Workflow => ({ id: "w", name: "W", inputs: { recording: "recording" }, nodes: [{ id: "a", node }] });
const input = { recording: { kind: "recording" as const, id: "f/a.mp4" } };

async function refusal(nodes: NodeEntry[], stamp: Conductor["options"]["stamp"] | undefined, node: string, agent = false): Promise<{ status: number; message: string } | null> {
  const root = await makeStore();
  const store = new Store(root);
  const c = new Conductor({ store, nodes: () => nodes, ...(stamp ? { stamp } : {}), claude: () => (agent ? null : "no Claude is set up on this engine"), call: async () => ({}), hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => null, log: () => undefined });
  try {
    await c.run(workflow(node), { input }, "person" as never);
    return null;
  } catch (e) {
    return e instanceof WorkflowError ? { status: e.status, message: e.message } : { status: 0, message: String(e) };
  }
}

describe("a run that cannot work here", () => {
  const laughs = fake("laughs", { needs: { os: ["darwin"] } });
  const here = (ok: boolean) => async (list: NodeEntry[]) => list.map((n) => (n.id === "laughs" ? { ...n, runs: ok ? ({ ok: true } as const) : ({ ok: false, why: "needs darwin, this is win32" } as const) } : n));

  it("is refused before it starts when a step can't run on this machine, naming it and why", async () => {
    expect((await refusal([laughs], here(false), "laughs"))?.message).toMatch(/"laughs" can't run on this machine: needs darwin, this is win32/);
  });
  it("starts when the machine can", async () => {
    expect(await refusal([laughs], here(true), "laughs")).toBeNull();
  });
  it("is refused with 409 when it asks Claude and none is set up", async () => {
    const ask = fake("ask", { lane: "agent" });
    const res = await refusal([ask], undefined, "ask");
    expect(res?.status).toBe(409);
    expect(res?.message).toMatch(/no Claude is set up on this engine/);
    expect(await refusal([ask], undefined, "ask", true)).toBeNull();
  });
});

describe("a prep that found nothing", () => {
  const brief = (tracks: unknown[], steps: { capability: string; state: string }[]) => async () => ({ seconds: 90, tracks, prep: { recipe: "r", steps } });
  const sections = [{ capability: "sections", state: "done" }];
  it("fails naming that the recording has no words", async () => {
    await expect(prep.outputs(null, { recording: { kind: "recording", id: "f/a.mp4" } } as never, brief([], sections) as never)).rejects.toThrow(/has no words, so no sections were found/);
  });
  it("fails naming how long it looked when it had words", async () => {
    await expect(prep.outputs(null, { recording: { kind: "recording", id: "f/a.mp4" } } as never, brief([{ id: "words", kind: "words", summary: "40 words" }], sections) as never)).rejects.toThrow(/no sections were found in its 90 s/);
  });
  it("passes a prep with no sections step through, as before", async () => {
    await expect(prep.outputs(null, { recording: { kind: "recording", id: "f/a.mp4" } } as never, brief([], [{ capability: "words", state: "done" }]) as never)).resolves.toMatchObject({ bits: [] });
  });
});
