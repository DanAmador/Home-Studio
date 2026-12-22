import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type NodesAnswer, type Workflow, type WorkflowPlan, withPreset } from "@homestudio/contract/api";
import { BUILTIN_WORKFLOWS } from "../src/workflows/builtins";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { check, flatten } from "../src/workflows/run";
import { type BitsEngine, startBits } from "./bits-fixtures";
import oldClipsToEveryMoment from "./old-workflows/clips-to-every-moment.json";
import oldGigToShorts from "./old-workflows/gig-to-shorts.json";

/**
 * One Find moments in a gig with Find moments' Stand-up, Talk and Every moment presets (steps-and-workflows 496) in place of Gig →
 * shorts and Clips → every moment. `old-workflows/` holds those two files as they were shipped before it, frozen: Stand-up plans
 * exactly what Gig → shorts planned and Every moment what Clips → every moment planned, on the same inputs, and so does each old id,
 * which stays loadable and runnable but is left off the list a person picks from. Nothing runs. Needs ffmpeg on PATH.
 */

let b: BitsEngine;
beforeAll(async () => {
  b = await startBits();
});
afterAll(() => b.close());

const OLD: [string, Workflow][] = [
  ["stand-up", oldGigToShorts as unknown as Workflow],
  ["every-moment", oldClipsToEveryMoment as unknown as Workflow],
];
const clips = ["gig/recorder.m4a", "gig/cam-a.mp4", "gig/lapel.wav"].map((id) => ({ kind: "recording", id }));
/** The inputs each is planned on: the clips alone, and every input it asks. */
const INPUTS: Record<string, Record<string, unknown>[]> = {
  "stand-up": [{ clips }, { clips, cast: { kind: "text", id: "host: A; comedians: B, C" } }],
  "every-moment": [
    { clips, recipe: { kind: "text", id: "advice-panel" } },
    { clips, cast: { kind: "text", id: "host: A; advisors: B" }, places: { kind: "text", id: "B, A" }, recipe: { kind: "text", id: "improv-scenes" } },
  ],
};
const plan = async (id: string, body: Record<string, unknown>): Promise<WorkflowPlan> => {
  const res = await b.call("POST", `/api/workflows/${id}/plan`, body);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as WorkflowPlan;
};
const gig = () => BUILTIN_WORKFLOWS.find((w) => w.id === "find-moments-in-a-gig")!;
const COMEDY = /laugh|performer|\bhost\b|joke|punchline|premise|comedian|stand-up/i;

describe("Find moments in a gig (496)", () => {
  it("is listed under Find moments with Find moments' three presets; the two it replaced are listed hidden by their old ids", async () => {
    const all = (await b.call("GET", "/api/workflows")).json() as Workflow[];
    expect(all.filter((w) => !w.hidden && w.tag === "find-moments").map((w) => w.id)).toEqual(["find-moments", "find-moments-in-a-gig"]);
    const w = all.find((x) => x.id === "find-moments-in-a-gig")!;
    expect(w).toMatchObject({ name: "Find moments in a gig", builtin: true, tag: "find-moments", inputs: { clips: "recording" } });
    expect(w.summary).not.toMatch(COMEDY);
    const fm = all.find((x) => x.id === "find-moments")!;
    // Comedy show (512) and Tutorial (568) act on a single composition: not held per gig take.
    expect(w.presets!.map((p) => [p.id, p.name])).toEqual(fm.presets!.filter((p) => p.id !== "comedy-show" && p.id !== "tutorial").map((p) => [p.id, p.name]));
    for (const p of w.presets!) expect(w.about, p.id).toMatch(new RegExp(`${p.name}( \\(the default\\))?: `));
    expect(all.filter((x) => x.hidden && !x.prep).map((x) => [x.id, x.name]).slice(3)).toEqual([["gig-to-shorts", "Gig → shorts"], ["clips-to-every-moment", "Clips → every moment"]]);
  });

  it("lines the cameras up, then runs Find moments per take with its preset: Talk is its own steps, and only Every moment preps each camera", () => {
    const held = (w: Workflow) => w.nodes.filter((n) => n.node === "workflow").map((n) => [n.id, n.params?.workflow, ...(n.params?.preset ? [n.params.preset] : [])]);
    expect(held(gig())).toEqual([["sync", "sync-takes"], ["moments", "find-moments", "talk"]]);
    expect(gig().presets!.find((p) => p.id === "talk")!.nodes).toBeUndefined();
    expect(held(withPreset(gig(), "stand-up")!)).toEqual([["sync", "sync-takes"], ["set", "find-moments", "stand-up"]]);
    expect(held(withPreset(gig(), "every-moment")!)).toEqual([["sync", "sync-takes"], ["moments", "find-moments", "every-moment"]]);
    for (const preset of ["talk", "stand-up"]) expect(withPreset(gig(), preset)!.nodes.map((n) => n.node), preset).not.toContain("cameras");
    expect(withPreset(gig(), "every-moment")!.nodes.map((n) => n.id)).toEqual(["sync", "cameras", "camera-prep", "prepped", "reference", "moments"]);
    // Comedy words only in its Stand-up preset.
    expect(JSON.stringify(gig().nodes)).not.toMatch(COMEDY);
    expect(JSON.stringify(gig().presets!.find((p) => p.id === "every-moment"))).not.toMatch(COMEDY);
  });

  it("checks clean, each preset as the workflow it makes, and refuses an unknown preset on a workflow step", async () => {
    const { nodes } = (await b.call("GET", "/api/nodes")).json() as NodesAnswer;
    const named = { workflow: (id: string) => BUILTIN_WORKFLOWS.find((w) => w.id === id) };
    expect(check(gig(), nodes as never, named).problems).toEqual([]);
    for (const p of gig().presets!) expect(check(withPreset(gig(), p.id)!, nodes as never, named).problems, p.id).toEqual([]);
    const bad: Workflow = { id: "bad-preset", name: "Bad", inputs: { recording: "recording" }, nodes: [{ id: "m", node: "workflow", params: { workflow: "find-moments", preset: "nope" } }] };
    expect(check(bad, nodes as never, named).problems).toEqual([expect.stringMatching(/^nodes\[0\]\.params\.preset: "find-moments" has no preset "nope"/)]);
  });

  it("plans with each preset exactly what the workflow it replaces planned, on the same inputs; the old id plans the same, and no preset is Talk", async () => {
    for (const [preset, old] of OLD) {
      const { id: _id, ...body } = old;
      expect((await b.call("PUT", `/api/workflows/frozen-gig-${preset}`, body)).statusCode).toBe(200);
      for (const input of INPUTS[preset]!) {
        const before = await plan(`frozen-gig-${preset}`, { input });
        expect(before.items.length, preset).toBeGreaterThan(0);
        expect(await plan("find-moments-in-a-gig", { preset, input }), preset).toEqual(before);
        expect(await plan(old.id, { input }), old.id).toEqual(before);
      }
    }
    const talk = await plan("find-moments-in-a-gig", { input: { clips } });
    expect(talk).toEqual(await plan("find-moments-in-a-gig", { preset: "talk", input: { clips } }));
    expect(talk.items.map((i) => i.node)).toEqual(["sync/sync"]);
    expect(talk.waiting).toEqual(expect.arrayContaining(["reference", "moments/prep", "moments/pick", "moments/cut", "moments/finish/render"]));
  });

  it("holds the old workflows' steps under their old ids, and Find moments in a gig flattens to the same steps", () => {
    const named = { workflow: (id: string) => BUILTIN_WORKFLOWS.find((w) => w.id === id) };
    for (const [preset, old] of OLD) {
      const held = BUILTIN_WORKFLOWS.find((w) => w.id === old.id)!;
      expect(held, old.id).toMatchObject({ hidden: true, builtin: true, inputs: old.inputs });
      expect(held.presets, old.id).toBeUndefined();
      expect(flatten(withPreset(gig(), preset)!, BUILTINS, named).nodes, preset).toEqual(flatten(old, BUILTINS, named).nodes);
    }
  });
});
