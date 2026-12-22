import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CompositionDetail, type NodesAnswer, type SourceCuts, type Workflow, type WorkflowPlan, type WorkflowRun, withPreset } from "@homestudio/contract/api";
import type { AgentSessions } from "../src/agent/session";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import { BUILTIN_WORKFLOWS } from "../src/workflows/builtins";
import { Conductor, type ConductorOptions } from "../src/workflows/conductor";
import type { CallTool } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { check, summary } from "../src/workflows/run";
import { type BitsEngine, startBits } from "./bits-fixtures";
import oldComedianSet from "./old-workflows/comedian-set.json";
import oldEveryMoment from "./old-workflows/every-moment.json";
import oldRecordingToCuts from "./old-workflows/recording-to-cuts.json";

/**
 * One Find moments with Stand-up, Talk and Every moment presets (steps-and-workflows 495) in place of Comedian set, Recording →
 * cuts and Every moment. `old-workflows/` holds those three files as they were shipped before it, frozen: each preset plans
 * exactly what its old workflow planned, on the same inputs, and so does its old id, which stays loadable and runnable but is
 * left off the list a person picks from. (Who said each line moved into Finish shorts with the rest of the one finishing tail, comedy-pass 523, and then out of it to run once on the whole recording before the clips are read, one-clean-program 524, so the frozen files moved with it.) Nothing runs and no Claude is called, but in the conductor's own run. Needs ffmpeg on PATH.
 */

let b: BitsEngine;
beforeAll(async () => {
  b = await startBits();
});
afterAll(() => b.close());

const OLD: [string, Workflow][] = [
  ["stand-up", oldComedianSet as unknown as Workflow],
  ["talk", oldRecordingToCuts as unknown as Workflow],
  ["every-moment", oldEveryMoment as unknown as Workflow],
];
const recording = { kind: "recording", id: "devlog/set.mp4" };
/** The inputs each is planned on: a bare recording, and every input it asks, a stack included. */
const INPUTS: Record<string, Record<string, unknown>[]> = {
  "stand-up": [{ recording }, { recording, composition: { kind: "composition", id: "gig-take-1" }, cast: { kind: "text", id: "host: A; comedians: B, C" } }],
  talk: [{ recording }],
  "every-moment": [
    { recording, recipe: { kind: "text", id: "advice-panel" } },
    { recording, composition: { kind: "composition", id: "show-take-1" }, cast: { kind: "text", id: "host: A; advisors: B" }, places: { kind: "text", id: "B, A" }, recipe: { kind: "text", id: "improv-scenes" } },
  ],
};
const plan = async (id: string, body: Record<string, unknown>): Promise<WorkflowPlan> => {
  const res = await b.call("POST", `/api/workflows/${id}/plan`, body);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as WorkflowPlan;
};
const findMoments = () => BUILTIN_WORKFLOWS.find((w) => w.id === "find-moments")!;
const COMEDY = /laugh|performer|\bhost\b|joke|punchline|premise|comedian|stand-up/i;

describe("Find moments (495)", () => {
  it("is one listed workflow under Find clips with five presets; the three it replaced are listed hidden by their old ids", async () => {
    const all = (await b.call("GET", "/api/workflows")).json() as Workflow[];
    const shown = all.filter((w) => !w.hidden && w.tag === "find-moments");
    // Find moments in a gig (496) is listed beside it.
    expect(shown.map((w) => w.id)).toEqual(["find-moments", "find-moments-in-a-gig"]);
    const fm = shown[0]!;
    expect(fm).toMatchObject({ name: "Find clips", builtin: true, tag: "find-moments" });
    expect(fm.summary).not.toMatch(COMEDY);
    expect(fm.presets!.map((p) => [p.id, p.name])).toEqual([["stand-up", "Stand-up"], ["talk", "Talk"], ["every-moment", "Every moment"], ["comedy-show", "Comedy show"], ["tutorial", "Tutorial"]]);
    for (const p of fm.presets!) expect(fm.about, p.id).toMatch(new RegExp(`${p.name}( \\(the default\\))?: `));
    expect(all.filter((w) => w.hidden).map((w) => [w.id, w.name]).slice(0, 3)).toEqual([["comedian-set", "Comedian set"], ["recording-to-cuts", "Recording → cuts"], ["every-moment", "Every moment"]]);
  });

  it("keeps comedy words in its Stand-up preset only: its own steps are Talk's, and Every moment's and Tutorial's have none", () => {
    const fm = findMoments();
    expect(JSON.stringify(fm.nodes)).not.toMatch(COMEDY);
    expect(JSON.stringify(fm.presets!.find((p) => p.id === "every-moment"))).not.toMatch(COMEDY);
    expect(JSON.stringify(fm.presets!.find((p) => p.id === "tutorial"))).not.toMatch(COMEDY);
    expect(JSON.stringify(fm.presets!.find((p) => p.id === "stand-up"))).toMatch(/punchline/);
    expect(fm.presets!.find((p) => p.id === "talk")!.nodes).toBeUndefined();
  });

  it("checks clean, each preset as the workflow it makes, and a bad preset is refused with its path", async () => {
    const { nodes } = (await b.call("GET", "/api/nodes")).json() as NodesAnswer;
    const named = { workflow: (id: string) => BUILTIN_WORKFLOWS.find((w) => w.id === id) };
    expect(check(findMoments(), nodes as never, named).problems).toEqual([]);
    for (const [preset] of OLD) expect(check(withPreset(findMoments(), preset)!, nodes as never, named).problems, preset).toEqual([]);
    expect(check(withPreset(findMoments(), "tutorial")!, nodes as never, named).problems).toEqual([]);
    const bad: Workflow = { ...findMoments(), presets: [...findMoments().presets!, { id: "talk", name: "Again" }, { id: "x", name: "X", nodes: [{ id: "a", node: "no-such" }] }] };
    expect(check(bad, nodes as never, named).problems).toEqual(['presets[5].id: "talk" is used twice.', 'presets[6].nodes[0].node: no node "no-such".']);
  });

  it("plans with each preset exactly what the workflow it replaces planned, on the same inputs; the old id plans the same, and no preset is Talk", async () => {
    for (const [preset, old] of OLD) {
      const { id: _id, ...body } = old;
      expect((await b.call("PUT", `/api/workflows/frozen-${preset}`, body)).statusCode).toBe(200);
      for (const input of INPUTS[preset]!) {
        const before = await plan(`frozen-${preset}`, { input });
        expect(before.items.length, preset).toBeGreaterThan(0);
        expect(await plan("find-moments", { preset, input }), preset).toEqual(before);
        expect(await plan(old.id, { input }), old.id).toEqual(before);
      }
    }
    expect(await plan("find-moments", { input: { recording } })).toEqual(await plan("find-moments", { preset: "talk", input: { recording } }));
  });

  it("holds the old workflows' steps under their old ids, so what holds them by reference runs the same", () => {
    for (const [preset, old] of OLD) {
      const held = BUILTIN_WORKFLOWS.find((w) => w.id === old.id)!;
      expect(held.nodes, old.id).toEqual(old.nodes);
      expect(held.inputs, old.id).toEqual(old.inputs);
      expect(held.presets, old.id).toBeUndefined();
      expect(withPreset(findMoments(), preset)!.nodes, preset).toEqual(old.nodes);
    }
    expect(BUILTIN_WORKFLOWS.find((w) => w.id === "gig-to-shorts")!.nodes.find((n) => n.id === "set")!.params).toEqual({ workflow: "find-moments", preset: "stand-up" });
    expect(BUILTIN_WORKFLOWS.find((w) => w.id === "clips-to-every-moment")!.nodes.find((n) => n.id === "moments")!.params).toEqual({ workflow: "find-moments", preset: "every-moment" });
  });

  it("refuses a preset it hasn't, saying which it has", async () => {
    const res = await b.call("POST", "/api/workflows/find-moments/plan", { preset: "nope", input: { recording } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ problems: ["preset"], message: expect.stringContaining("stand-up, talk, every-moment, comedy-show, tutorial") });
    expect((await b.call("POST", "/api/workflows/finish-shorts/plan", { preset: "talk", input: {} })).statusCode).toBe(400);
  });

  it("keeps the preset a run ran as on the run and its summary", async () => {
    const store = new Store(await mkdtemp(path.join(tmpdir(), "homestudio-find-moments-")));
    const call: CallTool = async (name) => (name === "recording_tracks" ? { tracks: [] } : { queued: false });
    const c = new Conductor({ store, nodes: () => BUILTINS, call, hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => null, log: () => undefined });
    const run = await c.run(withPreset(findMoments(), "every-moment")!, { preset: "every-moment", input: { recording: { kind: "recording", id: "show/a.mp4" }, recipe: { kind: "text", id: "advice-panel" } } });
    expect(run).toMatchObject({ workflow: "find-moments", preset: "every-moment" });
    expect(run.nodes.map((n) => n.id).slice(0, 6)).toEqual(["prep", "name", "who-said", "on-screen", "check", "cut"]);
    expect(summary(run)).toMatchObject({ workflow: "find-moments", preset: "every-moment" });
    await c.stop();
  });

  it("runs the Tutorial preset with a fake lines tool: two step lines become two proposed cuts with captions and action highlights", async () => {
    await b.call("POST", "/api/compositions", { name: "tut-demo", shots: [], width: 160, height: 90 });
    await b.call("POST", "/api/compositions/tut-demo/recordings", { recording: "devlog/set.mp4", span: { from: 0, to: 15 } });
    const detail = () => b.call("GET", "/api/compositions/tut-demo").then((r) => r.json() as CompositionDetail);
    const slot = (await detail()).shotsInOrder[0]!.slot;

    const renders: [string, Record<string, unknown>][] = [];
    const lines = [
      { id: "st0", file: "acme/motor/take-4-clip-1", start: 0, end: 6, at: 0, until: 6, kind: "step", text: "Open annotation", slot, path: [slot] },
      { id: "a0", file: "acme/motor/take-4-clip-1", start: 1, end: 4, at: 1, until: 4, kind: "action", text: "Click Annotation", slot, path: [slot], data: { do: "click", region: "Annotation" } },
      { id: "st1", file: "acme/motor/take-4-clip-1", start: 6, end: 12, at: 6, until: 12, kind: "step", text: "Name the label", slot, path: [slot] },
    ];
    const call: ConductorOptions["call"] = async (name, args, at) => {
      if (name === "script_lines") {
        const want = new Set(String(args.kinds ?? "").split(",").filter(Boolean));
        return { lines: lines.filter((l) => want.size === 0 || want.has(l.kind)) };
      }
      if (name === "render" || name === "render_cut") {
        renders.push([name, args]);
        return { jobs: [] };
      }
      const tool = b.engine.operations.tools(true).find((t) => t.name === name)!;
      const { status, body } = await tool.call(args, "127.0.0.1:80", undefined, at ? { "x-homestudio-run": JSON.stringify(at) } : undefined);
      if (status >= 300) throw new Error(`${name} ${status}: ${JSON.stringify(body)}`);
      return body;
    };
    const store = new Store(await mkdtemp(path.join(tmpdir(), "homestudio-tutorial-")));
    const c = new Conductor({ store, nodes: () => BUILTINS, call, hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => null, log: () => undefined });
    const started = await c.run(withPreset(findMoments(), "tutorial")!, { preset: "tutorial", input: { composition: { kind: "composition", id: "tut-demo" } } });
    const wait = async (done: (r: WorkflowRun) => boolean): Promise<WorkflowRun> => {
      for (let i = 0; ; i++) {
        const r = (await c.get(started.id))!;
        if (done(r)) return r;
        if (i > 400) throw new Error(`Tutorial run stuck: ${JSON.stringify(r.items)}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    const parked = await wait((r) => r.state === "parked");
    const cuts = ((await b.call("GET", "/api/compositions/tut-demo/cuts")).json() as SourceCuts).ranges;
    expect(cuts.map((r) => [r.name, r.from, r.to, r.state])).toEqual([
      ["Open annotation", 0, 6, "proposed"],
      ["Name the label", 6, 12, "proposed"],
    ]);
    const cues = (await detail()).shotsInOrder[0]!.cues;
    expect(cues.map((q) => [q.id, q.kind, q.start, q.duration, q.text, q.target])).toEqual([
      [`${slot}-caption-st0`, "caption", 0, 6, "Open annotation", null],
      [`${slot}-highlight-a0`, "highlight", 1, 3, "", "Annotation"],
      [`${slot}-caption-st1`, "caption", 6, 6, "Name the label", null],
    ]);
    expect((await detail()).formats.map((f) => f.id)).toContain("16x9");
    expect(renders).toEqual([["render", { composition: "tut-demo", quality: "draft", run: started.id }]]);
    expect(parked.items.filter((i) => i.node === "review").map((i) => i.state)).toEqual(["parked", "parked"]);

    await c.continue(started.id, null);
    const finished = await wait((r) => r.state === "done");
    expect(finished.state).toBe("done");
    const approved = ((await b.call("GET", "/api/compositions/tut-demo/cuts")).json() as SourceCuts).ranges;
    expect(approved.map((r) => r.state)).toEqual(["approved", "approved"]);
    expect(renders.slice(1)).toHaveLength(2);
    expect(renders.slice(1)).toEqual(expect.arrayContaining(approved.map((r) => ["render_cut", { name: "tut-demo", id: r.id, quality: "draft", formats: ["16x9"], run: started.id }])));
    await c.stop();
  });

  it("groups action lines into titled step cuts with Claude when no step lines exist", async () => {
    await b.call("POST", "/api/compositions", { name: "tut-actions", shots: [], width: 160, height: 90 });
    await b.call("POST", "/api/compositions/tut-actions/recordings", { recording: "devlog/set.mp4", span: { from: 0, to: 15 } });
    const slot = ((await b.call("GET", "/api/compositions/tut-actions")).json() as CompositionDetail).shotsInOrder[0]!.slot;

    const prompts: string[] = [];
    const sessions: AgentSessions = {
      model: "stub",
      resumeCommand: () => "",
      run: async (turn) => {
        prompts.push(turn.prompt);
        return {
          ok: true,
          output: {
            steps: [
              { title: "Select part", from: "a0", to: "a0" },
              { title: "Add note", from: "a1", to: "a2" },
            ],
          },
        };
      },
    };
    const actionLines = [
      { id: "a0", file: "acme/motor/take-1", start: 0, end: 4, at: 0, until: 4, kind: "action", text: "Click part", slot, path: [slot] },
      { id: "a1", file: "acme/motor/take-1", start: 4, end: 7, at: 4, until: 7, kind: "action", text: "Open menu", slot, path: [slot] },
      { id: "a2", file: "acme/motor/take-1", start: 7, end: 11, at: 7, until: 11, kind: "action", text: "Type label", slot, path: [slot] },
    ];
    const call: ConductorOptions["call"] = async (name, args, at) => {
      if (name === "script_lines") {
        const want = new Set(String(args.kinds ?? "").split(",").filter(Boolean));
        return { lines: actionLines.filter((l) => want.size === 0 || want.has(l.kind)) };
      }
      if (name === "render" || name === "render_cut") return { jobs: [] };
      const tool = b.engine.operations.tools(true).find((t) => t.name === name)!;
      const { status, body } = await tool.call(args, "127.0.0.1:80", undefined, at ? { "x-homestudio-run": JSON.stringify(at) } : undefined);
      if (status >= 300) throw new Error(`${name} ${status}: ${JSON.stringify(body)}`);
      return body;
    };
    const store = new Store(await mkdtemp(path.join(tmpdir(), "homestudio-tutorial-ask-")));
    const c = new Conductor({ store, nodes: () => BUILTINS, call, hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => null, agent: { sessions, mcpUrl: "http://x/mcp" }, log: () => undefined });
    const started = await c.run(withPreset(findMoments(), "tutorial")!, { preset: "tutorial", input: { composition: { kind: "composition", id: "tut-actions" } } });
    for (let i = 0; ; i++) {
      const r = (await c.get(started.id))!;
      if (r.state === "parked") break;
      if (i > 400) throw new Error(`Action tutorial run stuck: ${JSON.stringify(r.items)}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("a0 | 0.000s–4.000s | Click part");
    const cuts = ((await b.call("GET", "/api/compositions/tut-actions/cuts")).json() as SourceCuts).ranges;
    expect(cuts.map((r) => [r.name, r.from, r.to, r.state])).toEqual([
      ["Select part", 0, 4, "proposed"],
      ["Add note", 4, 11, "proposed"],
    ]);
    await c.stop();
  });
});
