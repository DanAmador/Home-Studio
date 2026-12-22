import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Workflow, WorkflowRun } from "@homestudio/contract/api";
import type { QueryAnswer } from "@homestudio/contract/tracks";
import type { AgentSessions, AgentTurn, TurnAnswer } from "../src/agent/session";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import { Conductor } from "../src/workflows/conductor";
import type { CallTool, NodeEntry, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { type BitsEngine, LAUGHS, SCORED, startBits } from "./bits-fixtures";
import { REC } from "./tracks-fixtures";

/**
 * The pick-units node (workflows map, ticket 253; pick-shorts made generic, gig-stress-test 333) on a real engine over a throwaway store
 * with a prepped recording, its Claude a stub: the prompt's answer becomes compositions (and a later start) through check-reads-alone, a
 * bad answer or a failed turn fails the node with Claude's words, the same prompt and inputs don't ask again, an unknown name in the
 * prompt fails before any ask, and no prompt picks by score. The old pick-shorts still runs a saved workflow that names it. The real CLI
 * is never called. Needs ffmpeg on PATH.
 */

const builtin = (id: string) => BUILTINS.find((n) => n.id === id)!;
const prompt = (more: string) => `Pick the shorts of {count} bits.\n{lines}\n{units}\n${more}`;
const units = (run: WorkflowRun) => run.items.find((i) => i.id === "pick@run")!.outputs!.units as Ref[];
const picked = (run: WorkflowRun) => units(run).map((r) => r.id);

describe("the pick-units node", () => {
  let b: BitsEngine;
  let store: Store;
  let eligible: string[];
  /** What the stub Claude answers next, and every turn it was asked. */
  let answer: (turn: AgentTurn) => TurnAnswer = () => ({ ok: true, output: { picks: [] } });
  const turns: AgentTurn[] = [];
  const sessions: AgentSessions = {
    model: "stub",
    resumeCommand: () => "",
    run: async (turn) => {
      turns.push(turn);
      // The self-containment check (ticket 328) finds nothing missing.
      return (turn.schema as { required?: string[] } | undefined)?.required?.[0] === "units" ? { ok: true, output: { units: [] } } : answer(turn);
    },
  };

  beforeAll(async () => {
    b = await startBits();
    store = new Store(b.store);
    await b.call("PATCH", `/api/library/recordings/${REC}/tracks/edits`, { queries: { put: [LAUGHS, SCORED] } });
    const scored = await b.ok<QueryAnswer>("track_query", { recording: REC, handle: "bits-scored" }, false);
    // The top half of three bits by laugh score, best first.
    eligible = scored.spans.filter((s) => s.rank! <= 2).sort((x, y) => x.rank! - y.rank!).map((s) => s.ids![0]!);
  });
  afterAll(() => b.close());

  // The recording's tracks and bits as the prep node reads them (the prep itself is not run here).
  const source: NodeEntry = {
    id: "source",
    version: "1",
    about: "source",
    takes: [{ name: "recording", kind: "recording", description: "" }],
    makes: [{ name: "tracks", kind: "tracks", description: "" }, { name: "bits", kind: "bit", list: true, description: "" }],
    params: { type: "object", properties: {} },
    lane: "instant",
    tool: "recording_tracks",
    cache: false,
    family: "analyse",
    args: () => ({ recording: REC }),
    outputs: builtin("prep").outputs,
  };
  const nodes = [source, builtin("pick-units"), builtin("check-reads-alone"), builtin("cut-bits"), builtin("hook-trim")];
  const trims: unknown[] = [];
  const call: CallTool = async (name, args) => {
    if (name === "trim_scene_head" || (name === "edit_cut_edges" && args.start !== undefined)) trims.push(args);
    const tool = b.engine.operations.tools(true).find((t) => t.name === name)!;
    const { status, body } = await tool.call(args, "localhost:80");
    if (status >= 300) throw new Error(`${name} ${status}: ${JSON.stringify(body)}`);
    return body;
  };
  const conductor = (agent = true) =>
    new Conductor({ store, nodes: () => nodes, call, hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: (name) => existsSync(path.join(b.store, "compositions", name, "composition.json")), compositionHead: async () => null, ...(agent ? { agent: { sessions, mcpUrl: "http://x/mcp" } } : {}) });
  const until = async (c: Conductor, id: string, ok: (run: WorkflowRun) => boolean): Promise<WorkflowRun> => {
    for (let i = 0; ; i++) {
      const run = (await c.get(id))!;
      if (ok(run)) return run;
      if (i > 600) throw new Error(`Run ${id} never got there: ${JSON.stringify(run.items.map((x) => [x.id, x.state, x.error]))}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const pickWith = (params: Record<string, unknown>): Workflow => ({
    id: "pick",
    name: "Pick",
    inputs: { recording: "recording" },
    nodes: [{ id: "src", node: "source" }, { id: "pick", node: "pick-units", from: { tracks: "src.tracks", segments: "src.bits" }, params: { min_s: 1, count: 2, curve: { handle: "laughs" }, ...params } }],
  });
  const input = { recording: { kind: "recording" as const, id: REC } };
  const finish = async (c: Conductor, w: Workflow, overrides?: Record<string, Record<string, unknown>>) => {
    const started = await c.run(w, { input, ...(overrides ? { overrides } : {}) });
    return until(c, started.id, (r) => r.state !== "running");
  };
  const error = (run: WorkflowRun) => run.items.find((i) => i.id === "pick@run")!.error;

  it("turns the prompt's answer into cuts through the check, a later setup their start, from the lines and the eligible bits", async () => {
    // A setup word inside each bit, where the set has one.
    const words: Record<string, string> = { "bits-1": "w1", "bits-3": "w3" };
    answer = () => ({ ok: true, output: { picks: eligible.map((bit) => ({ unit: bit, reason: `${bit} opens well`, setup: words[bit] ?? null })) } });
    // min_s 0: a bit here is 2 to 4 s, and a short that ends on its last word, not on a laugh, would be under 1 s.
    const workflow = pickWith({ prompt: prompt("Answer JSON."), min_s: 0 });
    workflow.nodes.push(
      { id: "check", node: "check-reads-alone", from: { units: "pick.units", tracks: "src.tracks", dropped: "pick.dropped" } },
      { id: "cut", node: "cut-bits", from: { bit: "check.units" } },
      { id: "trim", node: "hook-trim", from: { cut: "cut.cut" } },
    );
    const c = conductor();
    const before = turns.length;
    const run = await finish(c, workflow);
    // A later start is optional (ruling 266): a pick without one goes through hook-trim untouched, its range's start not set.
    expect(run.items.filter((i) => i.state !== "done")).toEqual([]);
    expect(trims).toHaveLength(eligible.filter((bit) => words[bit]).length);
    for (const bit of eligible.filter((bit) => !words[bit])) {
      const [cut, trim] = ["cut", "trim"].map((n) => run.items.find((i) => i.id === `${n}@bit:${bit}`)!);
      expect(trim!.outputs!.cut).toEqual(cut!.outputs!.cut);
    }
    // The pick and its check (ticket 328); the run counts the most the check makes, its re-check too: 1 and 2.
    expect(turns.length - before).toBe(2);
    expect(run.claude.used).toBe(3);

    // The pick's turn: the prompt filled in, the answer schema, no resume.
    const turn = turns.at(-2)!;
    expect(turn).toMatchObject({ first: true, mcpUrl: "http://x/mcp", schema: { required: ["picks"] } });
    expect(turn.prompt).toContain("Pick the shorts of 2 bits.");
    expect(turn.prompt).not.toMatch(/\{(lines|units|count)\}/);
    expect(turn.prompt).toContain("w3:no");
    expect(turn.prompt).toContain("[LAUGHS 1 ");
    for (const id of eligible) expect(turn.prompt).toContain(`${id} | `);
    expect(turn.prompt).toContain(`rank 1 of 3`);

    // N bits, N cuts, in Claude's order, each with its reason: ranges of the recording wrapped whole, once (349).
    const bits = units(run);
    expect(bits.map((r) => r.id)).toEqual(eligible);
    expect(bits.map((r) => r.data!.reason)).toEqual(eligible.map((bit) => `${bit} opens well`));
    const cuts = run.items.filter((i) => i.node === "cut").map((i) => i.outputs!.cut as Ref);
    expect(cuts).toHaveLength(eligible.length);
    expect(new Set(cuts.map((x) => x.data!.source))).toEqual(new Set(["set"]));
    const ranges = JSON.parse(await readFile(path.join(b.store, "compositions", "set", "cuts.json"), "utf8")) as { ranges: { id: string; start?: number; unit?: { reason?: string } }[] };
    expect(cuts.map((x) => ranges.ranges.find((r) => r.id === x.id)?.unit?.reason)).toEqual(eligible.map((bit) => `${bit} opens well`));
    // The start is a word's time in the recording, and the trim used it.
    const starts = Object.fromEntries(bits.map((r) => [r.id, r.data!.start]));
    expect(starts).toEqual(Object.fromEntries(eligible.flatMap((bit) => (words[bit] ? [[bit, bit === "bits-1" ? 4 : 12]] : []))));
    expect(run.items.filter((i) => i.node === "cut").every((i) => i.state === "done")).toBe(true);
    await c.stop();
  });

  it("fails the node with Claude's words for a bad answer, a failed turn, or a bit it wasn't offered, and the cuts below it are skipped", async () => {
    const c = conductor();
    answer = () => ({ ok: true, output: { picks: [{ unit: "bits-99", reason: "nice" }] } });
    let run = await finish(c, pickWith({ prompt: prompt("one") }));
    expect(run.state).toBe("failed");
    expect(error(run)).toContain(`picks[0].unit "bits-99" isn't one of the segments offered (${eligible.join(", ")}).`);
    expect(error(run)).toContain('Claude said: {"picks":[{"unit":"bits-99","reason":"nice"}]}');

    answer = () => ({ ok: true, output: "I would pick the funny ones." });
    run = await finish(c, pickWith({ prompt: prompt("two") }));
    expect(error(run)).toBe("Claude's answer isn't a list of picks. Claude said: I would pick the funny ones.");

    answer = () => ({ ok: true, output: undefined });
    run = await finish(c, pickWith({ prompt: prompt("three") }));
    expect(error(run)).toContain("no structured answer");

    answer = () => ({ ok: false, error: "The session failed: login expired" });
    run = await finish(c, pickWith({ prompt: prompt("four") }));
    expect(error(run)).toBe("Claude's turn failed: The session failed: login expired");
    // A failed turn is kept too, with why (inspects-runs 447).
    expect(run.items.find((i) => i.id === "pick@run")!.asked).toEqual(
      [1, 2, 3].map((attempt) => ({ prompt: expect.stringContaining("four"), error: "The session failed: login expired", startedAt: expect.any(String), endedAt: expect.any(String), attempt, model: "stub" })),
    );
    await c.stop();
  });

  it("does not ask again for the same prompt and inputs, and does for another prompt or the run's own instructions", async () => {
    answer = () => ({ ok: true, output: { picks: [{ unit: eligible[0], reason: "best", setup: null }] } });
    const c = conductor();
    const w = pickWith({ prompt: prompt("{instructions}") });
    const before = turns.length;
    let run = await finish(c, w);
    expect(run.items.find((i) => i.id === "pick@run")!.state).toBe("done");
    expect(picked(run)).toEqual([eligible[0]]);
    // The item says its node's version and the prompt it asked with, resolved (352): what its Made by names.
    const asked = run.items.find((i) => i.id === "pick@run")!;
    expect(asked).toMatchObject({ nodeVersion: expect.stringMatching(/^\d+\.\d+\.\d+$/), promptHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    // The turn it took is kept on the item (inspects-runs 447): the prompt as sent, Claude's answer, its times.
    expect(asked.asked).toEqual([{ prompt: turns.at(-1)!.prompt, answer: { picks: [{ unit: eligible[0], reason: "best", setup: null }] }, startedAt: expect.any(String), endedAt: expect.any(String), attempt: 1, model: "stub" }]);
    expect(asked.startedAt! <= asked.endedAt!).toBe(true);
    // Every item that ended says when it started, the instant source's too.
    expect(run.items.filter((i) => !i.startedAt || !i.endedAt)).toEqual([]);
    run = await finish(c, w);
    expect(run.items.find((i) => i.id === "pick@run")!.state).toBe("cached");
    expect(run.items.find((i) => i.id === "pick@run")!.promptHash).toBe(asked.promptHash);
    // A cache hit keeps the turn that made it, and says when it was answered.
    expect(run.items.find((i) => i.id === "pick@run")!.asked).toEqual(asked.asked);
    expect(run.items.find((i) => i.id === "pick@run")!.startedAt).toEqual(expect.any(String));
    expect(picked(run)).toEqual([eligible[0]]);
    expect(turns.length - before).toBe(1);
    // The resolved text is what is keyed: a run's `instructions` override changes it, and so does a prompt override.
    run = await finish(c, w, { pick: { instructions: "no crowd work" } });
    expect(run.items.find((i) => i.id === "pick@run")!.promptHash).not.toBe(asked.promptHash);
    expect(turns.at(-1)!.prompt.endsWith("no crowd work")).toBe(true);
    await finish(c, w, { pick: { prompt: prompt("{instructions} and then some") } });
    expect(turns.length - before).toBe(3);
    await c.stop();
  });

  it("fails an unknown name in the prompt before Claude is asked", async () => {
    const before = turns.length;
    const c = conductor();
    const run = await finish(c, pickWith({ prompt: "Pick from {lines} with {mood} and {units.title}." }));
    expect(run.state).toBe("failed");
    expect(error(run)).toContain("{mood}, {units.title}");
    expect(error(run)).toContain("{lines}");
    expect(turns.length).toBe(before);
    await c.stop();
  });

  it("with no prompt picks by score and asks no one; with a prompt and no agent it fails saying so", async () => {
    const before = turns.length;
    const c = conductor(false);
    let run = await finish(c, pickWith({ prompt: "" }));
    expect(run.state).toBe("done");
    expect(picked(run)).toEqual(eligible);
    expect(units(run)[0]!.data).toMatchObject({ reason: "By score.", rank: 1 });
    run = await finish(c, pickWith({ count: 1, prompt: "" }));
    expect(picked(run)).toEqual([eligible[0]]);
    run = await finish(c, pickWith({ prompt: prompt("nobody home") }));
    expect(error(run)).toContain("no agent is configured");
    expect(turns.length).toBe(before);
    await c.stop();
  });

  it("drops a setup that is not a word of the recording or after the segment, says so, and starts on the segment's own start (ticket 328)", async () => {
    const [bit] = eligible;
    const out = (word: string) => {
      answer = () => ({ ok: true, output: { picks: [{ unit: bit, reason: "r", setup: word, payoff: word }] } });
    };
    const c = conductor();
    out("w9");
    let run = await finish(c, pickWith({ count: 1, prompt: prompt("ghost") }));
    let data = units(run)[0]!.data!;
    expect(run.state).toBe("done");
    expect(data.start).toBeUndefined();
    expect(data.setupDropped).toBe("The setup was dropped: w9 isn't a word of the recording's lines.");
    expect(data.payoffDropped).toBe("The payoff was dropped: w9 isn't a word of the recording's lines.");
    // w4 is at 18 s or later, past the end of every bit.
    out("w4");
    run = await finish(c, pickWith({ count: 1, prompt: prompt("late") }));
    data = units(run)[0]!.data!;
    expect(data.start).toBeUndefined();
    expect(data.setupDropped).toMatch(/^The setup was dropped: w4 \(\d+(\.\d+)? s\) is after the segment's end\.$/);
    await c.stop();
  });

  it("still runs a saved workflow that names pick-shorts through was on pick-units", async () => {
    answer = () => ({ ok: true, output: { picks: eligible.map((bit) => ({ unit: bit, reason: "old", setup: null, payoff: null })) } });
    const old: Workflow = { id: "old", name: "Old", inputs: { recording: "recording" }, nodes: [{ id: "src", node: "source" }, { id: "pick", node: "pick-shorts", from: { tracks: "src.tracks", segments: "src.bits" }, params: { min_s: 0, count: 2, prompt: "Pick {count} of {units}{group_column} in {back_s} s.\n{lines}" } }] };
    const c = conductor();
    const before = turns.length;
    const run = await finish(c, old);
    expect(run.state).toBe("done");
    expect(run.claude.used).toBe(1);
    expect(turns.length - before).toBe(1);
    expect(turns.at(-1)!.prompt).toMatch(/Pick 2 of bits-\d[\s\S]* in 60 s\./);
    expect(turns.at(-1)!.schema).toMatchObject({ properties: { picks: { items: { required: ["unit", "reason", "setup", "payoff"] } } } });
    const out = run.items.find((i) => i.id === "pick@run")!.outputs!;
    expect((out.units as Ref[]).map((r) => r.id)).toEqual(eligible);
    expect(out.dropped).toEqual([]);
    await c.stop();
  });
});
