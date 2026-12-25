import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type NodesAnswer, type Workflow, type WorkflowPlan, withPreset } from "@homestudio/contract/api";
import type { PrepRecipe } from "@homestudio/contract/prep";
import { EventHub } from "../src/events";
import { shippedPreps } from "../src/prep/routes";
import { Store } from "../src/store";
import { BUILTIN_WORKFLOWS } from "../src/workflows/builtins";
import { Conductor, named } from "../src/workflows/conductor";
import { type CallTool, type Inputs, NODES, nodeRegistry, type Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { check, flatten, formOf, grow, type Item, inputsOf, plan } from "../src/workflows/run";
import { type BitsEngine, startBits } from "./bits-fixtures";
import oldComedianSet from "./old-workflows/comedian-set.json";
import oldEveryMoment from "./old-workflows/every-moment.json";

/**
 * The workflows that ship with the engine (workflows map, ticket 257; small and held by reference, ticket 310): each is
 * listed beside the store's, marked built in, passes the same `check` as a save against the real registry and plans alone
 * on its own sources; Gig → shorts fans out per take down to each short's Finish shorts; an edited copy saved under its id
 * is listed in its place. A throwaway store with no prep recipe saved: the shipped presets the built-ins name stand in for them
 * (gig-stress-test 333), and a run saves them. Nothing runs and no Claude is called, but in the install's own conductor. Needs ffmpeg on PATH.
 */

let b: BitsEngine;
beforeAll(async () => {
  b = await startBits();
});
afterAll(() => b.close());

/** The saved and shipped workflows: the Prep workflows (500), one per recipe, are drawn on read and have their own test. */
const listed = async () => ((await b.call("GET", "/api/workflows")).json() as Workflow[]).filter((w) => !w.prep);

/** Find moments and Find moments in a gig first; the five they replaced (495, 496) last, listed hidden by their old ids. */
const BUILT = ["find-moments", "sync-takes", "find-moments-in-a-gig", "finish-shorts", "publish-approved-cuts", "translate-and-export", "check-a-clip", "comedian-set", "recording-to-cuts", "every-moment", "gig-to-shorts", "clips-to-every-moment"];
const planOf = async (id: string, input: Record<string, unknown>, overrides?: Record<string, unknown>): Promise<WorkflowPlan> => {
  const res = await b.call("POST", `/api/workflows/${id}/plan`, { input, ...(overrides ? { overrides } : {}) });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as WorkflowPlan;
};
const FINISH = ["look", "format", "plan-shots", "follow-speakers", "clean-sound", "better-picture", "review", "render", "carousel"];

describe("the built-ins, small and held by reference (ticket 310)", () => {
  it("each checks clean against the real registry, and none names a brand", async () => {
    for (const id of BUILT) {
      const w = (await b.call("GET", `/api/workflows/${id}`)).json() as Workflow;
      expect(w).toMatchObject({ id, builtin: true });
      expect((await b.call("POST", "/api/workflows/check", w)).json(), id).toMatchObject({ ok: true, problems: [] });
      expect(JSON.stringify(w.nodes), id).not.toContain("brand");
    }
  });

  it("hold one another: Gig → shorts holds Sync takes and Find moments (Stand-up), which holds Finish shorts", () => {
    const held = (id: string) => BUILTIN_WORKFLOWS.find((w) => w.id === id)!.nodes.filter((n) => n.node === "workflow").map((n) => [n.id, n.params?.workflow, ...(n.params?.preset ? [n.params.preset] : [])]);
    expect(held("gig-to-shorts")).toEqual([["sync", "sync-takes"], ["set", "find-moments", "stand-up"]]);
    expect(held("comedian-set")).toEqual([["finish", "finish-shorts"]]);
    expect(held("finish-shorts")).toEqual([]);
    expect(held("sync-takes")).toEqual([]);
  });

  it("runs Finish shorts alone on a composition: an undressed look, a 9:16 shape, the review, then render and carousel", async () => {
    const plan = await planOf("finish-shorts", { composition: { kind: "composition", id: "my-cut" } });
    // The speakers are found before Finish shorts (once, on the whole recording): it starts at the look, with no Claude step of its own.
    expect(plan.items.map((i) => i.node)).toEqual(FINISH);
    expect(plan.waiting).toEqual([]);
    // A brand is the run's: `look` alone, and through the steps that hold it.
    expect((await b.call("POST", "/api/workflows/finish-shorts/plan", { input: { composition: { kind: "composition", id: "my-cut" } }, overrides: { look: { brand: "night-owls" } } })).statusCode).toBe(200);
    expect((await b.call("POST", "/api/workflows/comedian-set/plan", { input: { recording: { kind: "recording", id: "devlog/set.mp4" } }, overrides: { "finish/look": { brand: "night-owls" } } })).statusCode).toBe(200);
    const clips = [{ kind: "recording", id: "gig/recorder.m4a" }];
    expect((await b.call("POST", "/api/workflows/gig-to-shorts/plan", { input: { clips }, overrides: { "set/finish/look": { brand: "night-owls" } } })).statusCode).toBe(200);
    expect((await b.call("POST", "/api/workflows/gig-to-shorts/plan", { input: { clips }, overrides: { look: { brand: "night-owls" } } })).body).toContain('no step \\"look\\"');
  });

  it("runs Sync takes alone on clips: Sync, the rest waiting on how many takes it finds", async () => {
    const plan = await planOf("sync-takes", { clips: ["gig/recorder.m4a", "gig/cam-a.mp4"].map((id) => ({ kind: "recording", id })) });
    expect(plan.items.map((i) => i.node)).toEqual(["sync"]);
    expect(plan.waiting).toEqual(["check", "stack"]);
  });

  it("plans Gig → shorts as Sync alone, the rest waiting on how many takes Sync finds (its offsets are a list, ticket 302)", async () => {
    const plan = await planOf("gig-to-shorts", { clips: ["gig/recorder.m4a", "gig/cam-a.mp4"].map((id) => ({ kind: "recording", id })) });
    expect(plan.items.map((i) => i.node)).toEqual(["sync/sync"]);
    expect(plan.waiting).toEqual(["sync/check", "sync/stack", "reference", "set/prep", "set/pick", "set/who-said", "set/on-screen", "set/check", "set/cut", "set/hook", ...FINISH.map((s) => `set/finish/${s}`)]);
  });

  it("fans Gig → shorts out per take: each take's recording and stack reach its own Comedian set, and each bit its own Finish shorts", () => {
    const gig = BUILTIN_WORKFLOWS.find((w) => w.id === "gig-to-shorts")!;
    const flat = flatten(gig, BUILTINS, { workflow: (id) => BUILTIN_WORKFLOWS.find((w) => w.id === id) });
    const run = plan(flat, BUILTINS, { clips: [{ kind: "recording", id: "gig/h1.wav" }, { kind: "recording", id: "gig/h2.wav" }] });
    const takes = ["h1", "h2"];
    const got = (i: Item, port: string) => (inputsOf(run, BUILTINS, i) as { inputs: Inputs }).inputs[port] as Ref;
    // Each step's items made as if done, by what a real node would make, the run grown after each.
    const made: Record<string, (item: Item) => Inputs> = {
      "sync/sync": () => ({ offsets: takes.map((t) => ({ kind: "offsets", id: t, data: { reference: `gig/${t}.wav` } })) }),
      "sync/check": (i) => ({ offsets: i.inputs.offsets as Ref }),
      "sync/stack": (i) => ({ composition: { kind: "composition", id: `stack-${got(i, "offsets").id}`, data: { recording: `gig/${got(i, "offsets").id}.wav` } } }),
      reference: (i) => ({ recording: { kind: "recording", id: String(got(i, "composition").data!.recording) } }),
      "set/prep": (i) => ({ tracks: { kind: "tracks", id: got(i, "recording").id }, bits: [] }),
      "set/pick": (i) => ({ units: ["bits-1", "bits-2"].map((id) => ({ kind: "bit", id, data: { recording: got(i, "tracks").id, from: 0, to: 30 } })), dropped: [] }),
      "set/who-said": (i) => ({ composition: got(i, "composition"), tracks: got(i, "tracks") }),
      "set/on-screen": (i) => ({ composition: got(i, "composition"), tracks: got(i, "tracks") }),
      "set/check": (i) => ({ units: (inputsOf(run, BUILTINS, i) as { inputs: Inputs }).inputs.units!, dropped: [] }),
    };
    const grown = () => {
      for (let more = grow(run, BUILTINS); more.length > 0; more = grow(run, BUILTINS)) run.items.push(...more);
    };
    for (const [step, out] of Object.entries(made)) {
      for (const item of run.items.filter((i) => i.node === step && i.state === "planned")) Object.assign(item, { outputs: out(item), state: "done" });
      grown();
    }
    const keys = (step: string) => run.items.filter((i) => i.node === step).map((i) => i.key);
    expect(keys("sync/stack")).toEqual(["offsets:h1", "offsets:h2"]);
    expect(keys("reference")).toEqual(["offsets:h1", "offsets:h2"]);
    expect(keys("set/prep")).toEqual(["offsets:h1", "offsets:h2"]);
    const shorts = ["offsets:h1/bit:bits-1", "offsets:h1/bit:bits-2", "offsets:h2/bit:bits-1", "offsets:h2/bit:bits-2"];
    expect(keys("set/cut")).toEqual(shorts);
    // Who said each word is found once per take, on its whole recording, before its clips are picked; the rest finish each cut on its own.
    expect(keys("set/who-said")).toEqual(["offsets:h1", "offsets:h2"]);
    expect(keys("set/on-screen")).toEqual(["offsets:h1", "offsets:h2"]);
    // A cut reads its bit and the stack of the same take: the recording the bit is of is the stack's reference.
    for (const cut of run.items.filter((i) => i.node === "set/cut")) {
      const { inputs } = inputsOf(run, BUILTINS, cut) as { inputs: Inputs };
      const take = cut.key.split("/")[0]!.slice("offsets:".length);
      expect((inputs.composition as Ref).id).toBe(`stack-${take}`);
      expect((inputs.bit as Ref).data!.recording).toBe(`gig/${take}.wav`);
    }
    // Each short reaches its Review as a cut of its own take's stack, as the run on shifted kira-002 copies parked (295);
    // nothing past the Review has its input until the owner approves.
    const cutOf = (i: Item) => {
      const { inputs } = inputsOf(run, BUILTINS, i) as { inputs: Inputs };
      const take = i.key.split("/")[0]!.slice("offsets:".length);
      return { cut: { kind: "cut", id: `${take}-${i.key.split(":").pop()}`, data: { source: (inputs.composition as Ref | undefined)?.id ?? (inputs.cut as Ref).data!.source, recording: `gig/${take}.wav` } } };
    };
    for (const step of ["set/cut", "set/hook", "set/finish/look", "set/finish/format", "set/finish/plan-shots", "set/finish/follow-speakers", "set/finish/clean-sound", "set/finish/better-picture"]) {
      for (const item of run.items.filter((i) => i.node === step && i.state === "planned")) Object.assign(item, { outputs: cutOf(item), state: "done" });
      grown();
    }
    for (const s of ["look", "format", "plan-shots", "follow-speakers", "clean-sound", "better-picture", "review"]) expect(keys(`set/finish/${s}`), s).toHaveLength(4);
    for (const review of run.items.filter((i) => i.node === "set/finish/review")) {
      const take = review.key.split("/")[0]!.slice("offsets:".length);
      expect(((inputsOf(run, BUILTINS, review) as { inputs: Inputs }).inputs.cut as Ref).data!.source, review.key).toBe(`stack-${take}`);
    }
    for (const after of run.items.filter((i) => i.node === "set/finish/render" || i.node === "set/finish/carousel")) expect(inputsOf(run, BUILTINS, after), after.key).toBeNull();
  });
});

describe("the Comedian set built-in", () => {
  it("is listed as built in and read by its id, and checks clean against the real registry", async () => {
    expect((await listed()).map((w) => [w.id, w.builtin])).toEqual(BUILT.map((id) => [id, true]));
    const read = (await b.call("GET", "/api/workflows/comedian-set")).json() as Workflow;
    expect(read).toMatchObject({ id: "comedian-set", builtin: true, inputs: { recording: "recording", composition: "composition" } });
    expect(read.nodes.map((n) => n.node)).toEqual(["prep", "pick-units", "who-said", "check-on-screen", "check-reads-alone", "cut-bits", "hook-trim", "workflow"]);
    // Picked per performer, the host left out (ticket 304), a long bit's start honoured (312), each a joke named by premise, punchline and tags and ended on its laugh (328), then read alone.
    expect(read.nodes[1]!.params).toMatchObject({ score: "bits-scored", curve: { handle: "laughs", mark: "laugh" }, group_by: "performer", per_group: 4, skip: ["host"], min_s: 15, max_s: 90, tail_s: 3 });
    expect((read.nodes[1]!.params!.marks as { name: string }[]).map((m) => m.name)).toEqual(["premise", "punchline", "tag"]);
    // Who said each word, and the picture, are found once on the whole recording before the clips are read, which read their tracks.
    expect(read.nodes[2]).toEqual({ id: "who-said", node: "who-said", from: { composition: "composition", tracks: "prep.tracks" } });
    expect(read.nodes[4]).toMatchObject({ from: { units: "pick.units", tracks: "on-screen.tracks", dropped: "pick.dropped" } });

    const { nodes } = (await b.call("GET", "/api/nodes")).json() as NodesAnswer;
    expect(check(BUILTIN_WORKFLOWS.find((w) => w.id === "comedian-set")!, nodes as never, { workflow: (id) => BUILTIN_WORKFLOWS.find((w) => w.id === id) }).problems).toEqual([]);
    expect((await b.call("POST", "/api/workflows/check", read)).json()).toMatchObject({ ok: true, problems: [] });
  });

  it("runs with only a recording: the composition input is not required", async () => {
    await planOf("comedian-set", { recording: { kind: "recording", id: "devlog/set.mp4" } });
  });

  it("plans over the set: prep, the pick and the check, each with its Claude calls (311; one, and the check's two, ticket 328), and the rest waiting for the fan-out", async () => {
    const plan = await planOf("comedian-set", { recording: { kind: "recording", id: "devlog/set.mp4" } });
    expect(plan.items.map((i) => i.node)).toEqual(["prep", "pick", "who-said", "on-screen", "check"]);
    expect(plan.claude.calls).toBe(5);
    expect(plan.waiting).toEqual(["cut", "hook", ...FINISH.map((s) => `finish/${s}`)]);
  });

  it("is ticket 257's chain: prep standup-set → Claude's pick by prompt → cut bits → look → 9:16 with Auto framing → Review → render → carousel", () => {
    const set = BUILTIN_WORKFLOWS.find((w) => w.id === "comedian-set")!;
    const node = (w: Workflow, id: string) => w.nodes.find((n) => n.id === id)!;
    expect(node(set, "prep").params).toEqual({ recipe: "standup-set" });
    expect(node(set, "pick")).toMatchObject({ node: "pick-units", from: { tracks: "prep.tracks", segments: "prep.bits" } });
    expect(String(node(set, "pick").params?.prompt)).toContain("You pick shorts from a stand-up set");
    expect(node(set, "cut")).toMatchObject({ node: "cut-bits", from: { bit: "check.units" } });
    expect(node(set, "finish")).toMatchObject({ node: "workflow", from: { cut: "hook.cut" }, params: { workflow: "finish-shorts" } });
    const finish = BUILTIN_WORKFLOWS.find((w) => w.id === "finish-shorts")!;
    // The look's brand is the run's (the comedian's), never the built-in's; a new 9:16 format sets no framing, so Auto frames it.
    expect(node(finish, "look").params ?? {}).toEqual({});
    expect(node(finish, "format")).toMatchObject({ from: { cut: "look.cut" }, params: { format: "9x16" } });
    // The whole tail is here (look, format, who-said, check on screen, plan shots, follow speakers, clean sound, better picture, review, render), each option a param of its step.
    expect(finish.nodes.map((n) => n.id)).toEqual(FINISH);
    expect(node(finish, "clean-sound").params ?? {}).toEqual({});
    expect(node(finish, "better-picture").params ?? {}).toEqual({});
    expect(node(finish, "format").params).not.toHaveProperty("framing");
    expect(node(finish, "review").from).toEqual({ cut: "better-picture.cut" });
    expect(node(finish, "render")).toMatchObject({ from: { approved: "review.approved" }, params: { format: "9x16" } });
    expect(node(finish, "carousel").from).toEqual({ approved: "review.approved" });
  });

  it("is replaced in the list by the owner's own copy, saved under its id", async () => {
    const mine = { name: "My set", inputs: { recording: "recording" }, nodes: [{ id: "prep", node: "prep" }] };
    expect((await b.call("PUT", "/api/workflows/comedian-set", { ...mine, builtin: true })).statusCode).toBe(200);
    const after = await listed();
    expect(after).toHaveLength(BUILT.length);
    expect(after.find((w) => w.id === "comedian-set")).toEqual({ id: "comedian-set", ...mine, madeBy: expect.objectContaining({ by: "person" }) });
    expect(((await b.call("GET", "/api/workflows/comedian-set")).json() as Workflow).name).toBe("My set");
  });
});

describe("the Recording → cuts built-in (gig-stress-test 333)", () => {
  it("is the same atomic steps as Comedian set with nothing of stand-up in it: the Podcast topics prep, a score that isn't laughs, the default marks", () => {
    const w = BUILTIN_WORKFLOWS.find((x) => x.id === "recording-to-cuts")!;
    expect(w.nodes.map((n) => [n.id, n.node])).toEqual([["prep", "prep"], ["pick", "pick-units"], ["who-said", "who-said"], ["on-screen", "check-on-screen"], ["check", "check-reads-alone"], ["cut", "cut-bits"], ["hook", "hook-trim"], ["finish", "workflow"]]);
    expect(w.nodes[0]!.params).toEqual({ recipe: "podcast" });
    expect(w.nodes[1]!.params).toMatchObject({ score: "topics-scored" });
    expect(JSON.stringify(w)).not.toMatch(/laugh|performer|\bhost\b|joke|punchline|premise|comedian/i);
  });

  it("plans on a recording over an empty store: prep, pick and check, and the rest waiting for the fan-out", async () => {
    const plan = await planOf("recording-to-cuts", { recording: { kind: "recording", id: "devlog/set.mp4" } });
    expect(plan.items.map((i) => i.node)).toEqual(["prep", "pick", "who-said", "on-screen", "check"]);
    expect(plan.claude.calls).toBe(5);
    expect(plan.waiting).toEqual(["cut", "hook", ...FINISH.map((s) => `finish/${s}`)]);
  });
});

describe("the Check a clip built-in (inspects-runs 460)", () => {
  it("is one step per check on one cut, each its own node, with nothing of a show in it, and asks Claude nothing", async () => {
    const w = BUILTIN_WORKFLOWS.find((x) => x.id === "check-a-clip")!;
    expect(w.nodes.map((n) => [n.id, n.node])).toEqual([["words", "words"], ["first-word-times", "words"], ["who-said", "who-said"], ["plan-shots", "plan-shots"], ["follow-speakers", "follow-speakers"], ["draft", "render"]]);
    expect(w.nodes.find((n) => n.id === "first-word-times")!.params).toEqual({ heard: true });
    expect(w.nodes.find((n) => n.id === "draft")!.params).toEqual({ quality: "draft" });
    expect(JSON.stringify(w)).not.toMatch(/laugh|performer|\bhost\b|joke|punchline|premise|comedian/i);
    const plan = await planOf("check-a-clip", { cut: { kind: "cut", id: "c1", data: { source: "show", from: 10, to: 20, name: "A" } } });
    expect(plan.claude.calls).toBe(0);
  });
});

describe("the Every moment built-ins (two-new-shows 412)", () => {
  const every = () => BUILTIN_WORKFLOWS.find((x) => x.id === "every-moment")!;
  const RECIPES = ["improv-scenes", "advice-panel"];

  it("cut every section the run's recipe finds, read alone, with no pick and nothing of a format in their steps", () => {
    expect(every().nodes.map((n) => [n.id, n.node])).toEqual([["prep", "prep"], ["name", "name-speakers"], ["who-said", "who-said"], ["on-screen", "check-on-screen"], ["check", "check-reads-alone"], ["cut", "cut-bits"], ["finish", "workflow"]]);
    expect(every().nodes[0]).toEqual({ id: "prep", node: "prep", from: { composition: "composition", cast: "cast", recipe: "recipe" } });
    // The speakers are named and linked to their places before the cuts, so Finish shorts' camera follows whoever talks (425).
    expect(every().nodes[1]).toEqual({ id: "name", node: "name-speakers", from: { tracks: "prep.tracks", cast: "cast", places: "places" } });
    expect(every().nodes[2]).toEqual({ id: "who-said", node: "who-said", from: { composition: "composition", tracks: "name.tracks" } });
    expect(every().nodes[4]).toMatchObject({ from: { units: "prep.bits", tracks: "on-screen.tracks" } });
    for (const id of ["every-moment", "clips-to-every-moment"]) expect(JSON.stringify(BUILTIN_WORKFLOWS.find((x) => x.id === id)!.nodes), id).not.toMatch(/laugh|performer|\bhost\b|joke|punchline|premise|comedian|improv|advice|scene|round|\bbits?\b(?!")/i);
  });

  it("find who said each word once, on the whole recording, before any clip is checked, alone and held per take (524)", () => {
    const flat = (id: string) => flatten(BUILTIN_WORKFLOWS.find((x) => x.id === id)!, BUILTINS, { workflow: (w) => BUILTIN_WORKFLOWS.find((x) => x.id === w) }).nodes;
    for (const [id, at] of [["every-moment", ""], ["clips-to-every-moment", "moments/"]] as const) {
      const steps = flat(id);
      const step = (s: string) => steps.find((n) => n.id === `${at}${s}`)!;
      const order = steps.map((n) => n.id);
      // The whole recording's speakers are found once, then the picture checked, before the moments are read; Finish shorts does neither.
      expect(step("who-said"), id).toMatchObject({ node: "who-said", from: { composition: at ? "prepped.composition" : "composition", tracks: `${at}name.tracks` } });
      expect(step("on-screen").from, id).toEqual({ composition: `${at}who-said.composition`, tracks: `${at}who-said.tracks` });
      expect(step("check").from, id).toMatchObject({ tracks: `${at}on-screen.tracks` });
      expect(order.indexOf(`${at}who-said`), id).toBeLessThan(order.indexOf(`${at}check`));
      expect(order.indexOf(`${at}who-said`), id).toBeLessThan(order.indexOf(`${at}finish/follow-speakers`));
      expect(order.includes(`${at}finish/who-said`), id).toBe(false);
    }
  });

  it("held per take, preps each camera for speakers and people, and its cuts wait for those preps (429)", async () => {
    const clips = BUILTIN_WORKFLOWS.find((x) => x.id === "clips-to-every-moment")!;
    const step = (id: string) => clips.nodes.find((n) => n.id === id)!;
    expect(step("cameras")).toEqual({ id: "cameras", node: "cameras", from: { composition: "sync.composition" } });
    expect(step("camera-prep")).toEqual({ id: "camera-prep", node: "prep", from: { recording: "cameras.recordings" }, params: { recipe: "speakers-and-people" } });
    expect(step("prepped")).toEqual({ id: "prepped", node: "prepped", from: { composition: "sync.composition", tracks: "camera-prep.tracks" } });
    // Every moment's cuts are of the stack Prepped passes on, so Who said each line and Follow speakers read the cameras' preps.
    expect(step("moments").from).toMatchObject({ recording: "reference.recording", composition: "prepped.composition" });
    const preset = (await shippedPreps()).get("speakers-and-people")!.recipe;
    expect(preset.steps.map((s) => s.capability)).toEqual(["probe", "audio", "words", "speakers", "people"]);
    // The cameras of a stack: its clips with a picture, not its reference, a lapel or a camera it left out.
    const stackRef: Ref = { kind: "composition", id: "take", data: { recording: "g/mic.wav", clips: ["g/mic.wav", "g/cam1.mp4", "g/lapel.wav", "g/cam2.mp4", "g/cam3.mp4"].map((recording) => ({ recording, offset_s: 0 })), skipped: [{ recording: "g/cam3.mp4", why: "outside" }] } };
    const library = { folders: [{ recordings: [["g/mic.wav", "audio"], ["g/cam1.mp4", "video"], ["g/lapel.wav", "audio"], ["g/cam2.mp4", "video"], ["g/cam3.mp4", "video"]].map(([path, kind]) => ({ path, kind })) }] };
    const ctx = { call: (async () => library) as CallTool, ask: null, file: async () => "" };
    const cams = NODES.find((n) => n.id === "cameras")!;
    expect(await cams.run!({ composition: stackRef }, {}, ctx)).toEqual({ recordings: [{ kind: "recording", id: "g/cam1.mp4" }, { kind: "recording", id: "g/cam2.mp4" }] });
    await expect(cams.run!({ composition: { kind: "composition", id: "plain" } }, {}, ctx)).rejects.toThrow('"plain" names no clips');
    const wait = NODES.find((n) => n.id === "prepped")!;
    expect(await wait.run!({ composition: stackRef, tracks: [{ kind: "tracks", id: "g/cam1.mp4" }] }, {}, ctx)).toEqual({ composition: stackRef });
  });

  it("end each moment on the laugh a room recorder on the stack heard, placed through its sync offset (424)", async () => {
    // the stand-up night's take: the stage mic is the reference, the room recorder starts 5.8434 s into it, 9.1 dB under it, its clock 7.8 ppm slow.
    const stackRef: Ref = {
      kind: "composition",
      id: "take",
      data: {
        recording: "g/mic.wav",
        clips: [
          { recording: "g/cam.mp4", offset_s: -14.4687, drift_ppm: 30.9, level_db: 3.9 },
          { recording: "g/mic.wav", offset_s: 0, drift_ppm: 0, level_db: 0 },
          { recording: "g/room.wav", offset_s: 5.8434, drift_ppm: -7.8, level_db: -9.1 },
          { recording: "g/lapel.wav", offset_s: 2, drift_ppm: 0, level_db: 4 },
        ],
      },
    };
    const library = { folders: [{ recordings: [["g/mic.wav", "audio"], ["g/cam.mp4", "video"], ["g/room.wav", "audio"], ["g/lapel.wav", "audio"]].map(([path, kind]) => ({ path, kind })) }] };
    const asked: [string, Record<string, unknown>][] = [];
    let looks = 0;
    const call: CallTool = async (tool, args) => {
      asked.push([tool, args]);
      if (tool === "library") return library;
      if (tool === "prep") return { id: "job-1" };
      // Running at the first look, done at the second.
      if (tool === "recording_tracks") return { prep: { recipe: "improv-scenes", steps: [{ id: "laughter", state: looks++ === 0 ? "running" : "done" }] } };
      // More than the tool answers at once: the longer laughs are asked for next.
      if (tool === "track_query") return args.handle ? { spans: [], truncated: true } : { spans: [{ start: 100, end: 104 }] };
      throw new Error(`unexpected ${tool}`);
    };
    const prepNode = NODES.find((n) => n.id === "prep")!;
    const inputs: Inputs = { recording: { kind: "recording", id: "g/mic.wav" }, composition: stackRef };
    const args = prepNode.args(inputs, { recipe: "improv-scenes", cast: "host: Ana" })!;
    await prepNode.before!(inputs, { recipe: "improv-scenes", cast: "host: Ana" }, call);
    // Only the room recorder is prepped (not the camera, the reference or a lapel louder than it), for its laughter step alone, by the run's recipe.
    expect(asked.filter(([t]) => t === "prep")).toEqual([["prep", { folder: "g", file: "room.wav", recipe: "improv-scenes", steps: ["laughter"] }]]);
    expect(asked.find(([t, a]) => t === "track_query" && a.query)![1]).toEqual({ recording: "g/room.wav", query: { op: "minLength", seconds: 2, of: { op: "ref", handle: "laughs" } } });
    // 100 s of the room recorder is 5.8434 + 100 × (1 − 7.8e-6) s of the reference.
    expect(args).toEqual({ folder: "g", file: "mic.wav", recipe: "improv-scenes", params: { bits: { cast: "host: Ana", moreSpans: [{ start: 105.843, end: 109.843 }] } } });

    // No room recorder, or one whose prep is refused: the prep goes as it was, on the reference's own laughs (423).
    const alone: Inputs = { recording: { kind: "recording", id: "g/mic.wav" } };
    const plain = prepNode.args(alone, {})!;
    await prepNode.before!(alone, {}, call);
    expect(plain).toEqual({ folder: "g", file: "mic.wav" });
    const refused: Inputs = { recording: { kind: "recording", id: "g/mic.wav" }, composition: stackRef };
    const kept = prepNode.args(refused, {})!;
    await prepNode.before!(refused, {}, async (tool) => {
      if (tool === "library") return library;
      throw new Error("the prep has no step laughter");
    });
    expect(kept).toEqual({ folder: "g", file: "mic.wav" });
  });

  it("check clean with each preset as the recipe, alone and held per take, the recipe asked at Run and optional", async () => {
    const { nodes } = (await b.call("GET", "/api/nodes")).json() as NodesAnswer;
    const store = new Store(await mkdtemp(path.join(tmpdir(), "homestudio-every-moment-")));
    const known = await named(store);
    for (const recipe of RECIPES) {
      // The recipe as a run gives it, written into the step: the preset is read, and its sections step makes the bits.
      const fixed = { ...every(), nodes: every().nodes.map((n) => (n.id === "prep" ? { ...n, params: { recipe } } : n)) };
      const checked = check(fixed, nodes as never, known);
      expect(checked.problems, recipe).toEqual([]);
      expect(checked.ports.prep!.makes.map((m) => m.name), recipe).toContain("bits");
    }
    const clips = check(BUILTIN_WORKFLOWS.find((x) => x.id === "clips-to-every-moment")!, nodes as never, known);
    expect(clips.problems).toEqual([]);
    expect(clips.ports.moments!.takes.filter((t) => t.optional).map((t) => t.name).sort()).toEqual(["cast", "composition", "places", "recipe"]);
    const plan = await planOf("clips-to-every-moment", { clips: [{ kind: "recording", id: "show/a.wav" }], recipe: { kind: "text", id: "advice-panel" } });
    expect(plan.items.map((i) => i.node)).toEqual(["sync/sync"]);
    expect(plan.waiting).toEqual(expect.arrayContaining(["cameras", "camera-prep", "prepped", "moments/prep", "moments/check", "moments/cut", ...FINISH.map((s) => `moments/finish/${s}`)]));
  });

  it("hand the recipe a run names to the prep, which a run saves from its preset, and plan prep and the check alone", async () => {
    for (const recipe of RECIPES) {
      const plan = await planOf("every-moment", { recording: { kind: "recording", id: "devlog/set.mp4" }, recipe: { kind: "text", id: recipe } });
      expect(plan.items.map((i) => i.node)).toEqual(["prep", "name", "who-said", "on-screen", "check"]);
      expect(plan.waiting).toEqual(["cut", ...FINISH.map((s) => `finish/${s}`)]);
    }
    const store = new Store(await mkdtemp(path.join(tmpdir(), "homestudio-every-moment-run-")));
    const asked: Record<string, unknown>[] = [];
    const call: CallTool = async (name, args) => {
      if (name === "prep") asked.push(args as Record<string, unknown>);
      return name === "recording_tracks" ? { tracks: [] } : { queued: false };
    };
    const c = new Conductor({ store, nodes: () => BUILTINS, call, hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => null, log: () => undefined });
    const run = await c.run(every(), { input: { recording: { kind: "recording", id: "show/panel.mp4" }, recipe: { kind: "text", id: "advice-panel" }, cast: { kind: "text", id: "host: Omar Calder; advisors: Kira, Nathan" } } });
    expect(await store.readJson<PrepRecipe>("preps/advice-panel.json")).toMatchObject({ id: "advice-panel", from: { preset: "sections.claude/advice-panel" } });
    for (let i = 0; asked.length === 0 && i < 200; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked[0]).toEqual({ folder: "show", file: "panel.mp4", recipe: "advice-panel", params: { bits: { cast: "host: Omar Calder; advisors: Kira, Nathan" } } });
    expect(run.id).toBeTruthy();
    await c.stop();
  });
});

describe("the Comedy show preset of Find moments (comedy-pass 512)", () => {
  const findMoments = () => BUILTIN_WORKFLOWS.find((x) => x.id === "find-moments")!;
  const comedy = () => withPreset(findMoments(), "comedy-show")!;
  // Comedy show holds Finish shorts, so its run is the flattened steps: the tail is `finish/<step>`.
  const flat = () => flatten(comedy(), BUILTINS, { workflow: (w) => BUILTIN_WORKFLOWS.find((x) => x.id === w) });
  const STEPS = ["prep", "name", "ready", "who-said", "on-screen", "check-words", "check", "check-joke", "more-clips", "cut", "look", "format", "plan-shots", "follow-speakers", "clean-sound", "better-picture", "review", "render", "carousel"];
  const FINISHING = ["look", "format", "plan-shots", "follow-speakers", "clean-sound", "better-picture", "review"];
  const input = { recording: { kind: "recording", id: "show/panel.mp4" }, composition: { kind: "composition", id: "panel-comedy-show" }, recipe: { kind: "text", id: "advice-panel" }, cast: { kind: "text", id: "host: Omar Calder; comedians: Kira, Nathan" } };

  it("runs every check in order on the units, then on the cuts, and finishes each cut itself; Stand-up and the default stay as they were", () => {
    const steps = flat().nodes;
    const at = (id: string) => (["prep", "name", "ready", "who-said", "on-screen", "check-words", "check", "check-joke", "more-clips", "cut"].includes(id) ? id : `finish/${id}`);
    expect(comedy().nodes.map((n) => [n.id, n.node])).toEqual([...STEPS.slice(0, 10).map((id) => [id, { name: "name-speakers", ready: "prepped", check: "check-reads-alone", cut: "cut-bits", "on-screen": "check-on-screen" }[id] ?? id]), ["finish", "workflow"]]);
    expect(comedy().nodes.at(-1)!.params).toEqual({ workflow: "finish-shorts" });
    expect(steps.map((n) => [n.id, n.node])).toEqual(STEPS.map((id) => [at(id), { name: "name-speakers", ready: "prepped", check: "check-reads-alone", cut: "cut-bits", "on-screen": "check-on-screen" }[id] ?? id]));
    const from = (id: string) => steps.find((n) => n.id === at(id))!.from;
    // Who said each word, and the picture, are fixed once on the whole composition when the speakers are named; the words, then the moments, are read after that.
    expect(from("ready")).toEqual({ composition: "composition", tracks: "name.tracks" });
    expect(from("who-said")).toEqual({ composition: "ready.composition", tracks: "name.tracks" });
    expect(from("on-screen")).toEqual({ composition: "who-said.composition", tracks: "who-said.tracks" });
    expect(from("check-words")).toMatchObject({ composition: "on-screen.composition", cast: "cast" });
    expect(from("check")).toMatchObject({ units: "prep.bits", tracks: "on-screen.tracks", composition: "check-words.composition" });
    // Units: read alone, cut to a whole joke, then the jokes no moment holds proposed; the cuts are of the run's composition.
    expect(from("check-joke")).toEqual({ units: "check.units", tracks: "name.tracks", composition: "check-words.composition" });
    expect(from("more-clips")).toEqual({ units: "check-joke.units", tracks: "name.tracks", composition: "check-words.composition", dropped: "check.dropped" });
    expect(from("cut")).toEqual({ bit: "more-clips.units", composition: "composition" });
    // Cuts: the look reads the cut, then each finishing step reads the one before it.
    expect(from("look")).toEqual({ cut: "cut.cut" });
    FINISHING.slice(0, -1).forEach((before, i) => expect(from(FINISHING[i + 1]!), FINISHING[i + 1]).toEqual({ cut: `finish/${before}.cut` }));
    expect(from("render")).toEqual({ approved: "finish/review.approved" });
    // No brand's look unless the run sets one; 9:16; the camera's own defaults (3.6× cap, whips).
    const params = (id: string) => steps.find((n) => n.id === at(id))!.params;
    expect(params("look")).toBeUndefined();
    expect(params("format")).toEqual({ format: "9x16" });
    expect(params("render")).toEqual({ format: "9x16" });
    expect(params("follow-speakers")).toBeUndefined();
    // The shots are planned again over each cut from this run's who-said lines, so an older plan of the recording is never followed.
    expect(params("plan-shots")).toBeUndefined();
    // The finish is Finish shorts' own, with only the brand set: clean sound and better picture stay on (their default).
    expect(params("clean-sound")).toBeUndefined();
    expect(params("better-picture")).toBeUndefined();
    expect(steps.some((n) => n.node === "workflow")).toBe(false);
    expect(BUILTIN_WORKFLOWS.find((x) => x.id === "finish-shorts")!.nodes.map((n) => n.id)).toEqual(FINISH);
    expect(findMoments().nodes.map((n) => n.id)).toEqual(["prep", "pick", "who-said", "on-screen", "check", "cut", "hook", "finish"]);
    expect(withPreset(findMoments(), "stand-up")!.nodes.map((n) => n.id)).toEqual(["prep", "pick", "who-said", "on-screen", "check", "cut", "hook", "finish"]);
  });

  it("sets Finish shorts' options by step on the holding step, refuses one it hasn't, and turns clean sound and better picture off (523)", async () => {
    const { nodes } = (await b.call("GET", "/api/nodes")).json() as NodesAnswer;
    const known = await named(new Store(await mkdtemp(path.join(tmpdir(), "homestudio-finish-options-"))));
    const held = (params: Record<string, unknown>): Workflow => ({ id: "h", name: "H", inputs: { cut: "cut" }, nodes: [{ id: "finish", node: "workflow", from: { cut: "cut" }, params: { workflow: "finish-shorts", ...params } }] });
    const off = held({ "look.brand": "night-owls", "format.format": "1x1", "clean-sound.clean": false, "better-picture.better": false });
    expect(check(off, nodes as never, known).problems.map((p) => p.slice(0, 300))).toEqual([]);
    const step = (id: string) => flatten(off, BUILTINS, { workflow: (w) => BUILTIN_WORKFLOWS.find((x) => x.id === w) }).nodes.find((n) => n.id === `finish/${id}`)!;
    expect(step("look").params).toEqual({ brand: "night-owls" });
    expect(step("format").params).toEqual({ format: "1x1" });
    expect(step("clean-sound").params).toEqual({ clean: false });
    expect(step("better-picture").params).toEqual({ better: false });
    expect(step("render").params).toEqual({ format: "9x16" });
    expect(check(held({ "clean-sound.loud": true, "nowhere.x": 1 }), nodes as never, known).problems).toEqual([
      '[nodes[0]].params.clean-sound.loud: "finish-shorts" has no step "clean-sound" with a param "loud".'.replace("[nodes[0]]", "nodes[0]"),
      'nodes[0].params.nowhere.x: "finish-shorts" has no step "nowhere" with a param "x".',
    ]);
  });

  it("opens Find moments on Stand-up and gives every question a plain label and example (553)", () => {
    for (const w of [findMoments(), BUILTIN_WORKFLOWS.find((x) => x.id === "find-moments-in-a-gig")!]) {
      expect(w.defaultPreset, w.id).toBe("stand-up");
      expect(w.presets!.some((p) => p.id === w.defaultPreset)).toBe(true);
      for (const pr of w.presets!) {
        const as = withPreset(w, pr.id)!;
        for (const name of Object.keys(as.inputs ?? {})) expect(as.form?.[name]?.label, `${w.id}/${pr.id}.${name}`).toBeTruthy();
      }
    }
    const show = withPreset(findMoments(), "comedy-show")!;
    for (const name of ["cast", "places", "recipe", "city", "show"]) expect(show.form![name]!.example, name).toBeTruthy();
  });

  it("checks clean against the real registry, every take it needs fed, the composition asked for", async () => {
    const { nodes } = (await b.call("GET", "/api/nodes")).json() as NodesAnswer;
    const known = await named(new Store(await mkdtemp(path.join(tmpdir(), "homestudio-comedy-show-"))));
    const fixed = { ...comedy(), nodes: comedy().nodes.map((n) => (n.id === "prep" ? { ...n, params: { recipe: "advice-panel" } } : n)) };
    const checked = check(fixed, nodes as never, known);
    expect(checked.problems).toEqual([]);
    // Every take a step needs is wired (by `from`, or a port left out with a run input's name).
    for (const step of comedy().nodes) {
      const entry = NODES.find((n) => n.id === step.node)!;
      for (const take of entry.takes.filter((t) => !t.optional)) expect(step.from?.[take.name] ?? (comedy().inputs?.[take.name] ? take.name : undefined), `${step.id}.${take.name}`).toBeTruthy();
    }
    // The composition the cuts are of is the run's own: never the recording wrapped whole (its name may be a hand-fixed one).
    const res = await b.call("POST", "/api/workflows/find-moments/plan", { preset: "comedy-show", input: { recording: input.recording, recipe: input.recipe } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ problems: ["input.composition: the run needs a composition."] });
  });

  it("plans the steps before the first list alone, each Claude step one call, the rest waiting for the moments", async () => {
    const res = await b.call("POST", "/api/workflows/find-moments/plan", { preset: "comedy-show", input });
    expect(res.statusCode, res.body).toBe(200);
    const plan = res.json() as WorkflowPlan;
    expect(plan.items.map((i) => i.node)).toEqual(["prep", "name", "ready", "who-said", "on-screen", "check-words", "check", "check-joke", "more-clips"]);
    expect(plan.waiting).toEqual(["cut", ...FINISH.map((s) => `finish/${s}`)]);
    expect(plan.claude.calls).toBeLessThanOrEqual(plan.claude.cap);
  });

  it("finds who said each word once, fans out per moment to cut, and fans out again per cut to its render", () => {
    const run = plan(flat(), NODES, input as unknown as Inputs);
    const got = (i: Item, port: string) => (inputsOf(run, NODES, i) as { inputs: Inputs }).inputs[port];
    const units = ["b1", "b2", "b3"].map((id) => ({ kind: "bit", id, data: { recording: "show/panel.mp4", from: 10, to: 40 } }) as Ref);
    const pass = (port: string) => (i: Item) => ({ [port]: got(i, port) as Ref });
    const made: [string, (i: Item) => Inputs][] = [
      ["prep", () => ({ tracks: { kind: "tracks", id: "show/panel.mp4" }, bits: units })],
      ["name", pass("tracks")],
      ["ready", pass("composition")],
      ["who-said", (i) => ({ composition: got(i, "composition") as Ref, tracks: got(i, "tracks") as Ref })],
      ["on-screen", (i) => ({ composition: got(i, "composition") as Ref, tracks: got(i, "tracks") as Ref })],
      ["check-words", (i) => ({ composition: got(i, "composition") as Ref, fixed: [], unsure: [] })],
      ["check", (i) => ({ units: got(i, "units")!, dropped: [] })],
      ["check-joke", (i) => ({ units: got(i, "units")! })],
      ["more-clips", (i) => ({ units: [...(got(i, "units") as Ref[]), { kind: "bit", id: "more-1", data: { recording: "show/panel.mp4", from: 600, to: 640, madeBy: "more-clips" } }] })],
      ["cut", (i) => ({ cut: { kind: "cut", id: `c-${(got(i, "bit") as Ref).id}`, data: { source: (got(i, "composition") as Ref).id, from: 10, to: 40 } } })],
      ...FINISHING.slice(0, -1).map((s): [string, (i: Item) => Inputs] => [s, pass("cut")]),
    ];
    const f = (step: string) => ([...FINISHING, "render"].includes(step) ? `finish/${step}` : step);
    for (const [name, out] of made) {
      const step = f(name);
      for (const item of run.items.filter((i) => i.node === step && i.state === "planned")) Object.assign(item, { outputs: out(item), state: "done" });
      for (let more = grow(run, NODES); more.length > 0; more = grow(run, NODES)) run.items.push(...more);
    }
    const keys = (step: string) => run.items.filter((i) => i.node === f(step)).map((i) => i.key);
    const moments = ["bit:b1", "bit:b2", "bit:b3", "bit:more-1"];
    expect(keys("check-words")).toEqual(["run"]);
    expect((got(run.items.find((i) => i.node === "check")!, "composition") as Ref).id).toBe("panel-comedy-show");
    expect(keys("cut")).toEqual(moments);
    // Who said each word, and the picture, are found once on the whole composition, not once per cut; each cut is then finished on its own.
    expect(keys("who-said")).toEqual(["run"]);
    expect(keys("on-screen")).toEqual(["run"]);
    const cuts = moments;
    for (const s of FINISHING) expect(keys(s), s).toEqual(cuts);
    // Each cut's render waits on the owner's review of it.
    expect(keys("render")).toEqual(cuts);
    for (const r of run.items.filter((i) => i.node === "finish/render")) expect(inputsOf(run, NODES, r)).toBeNull();
    expect(run.items.filter((i) => i.node === "cut").every((i) => (got(i, "composition") as Ref).id === "panel-comedy-show")).toBe(true);
  });
});

describe("a prep recipe a run names that the store hasn't (gig-stress-test 333, audit F1)", () => {
  it("is read from the shipped preset by a check and a plan, which save nothing, and saved from it by the run, as a copy that says so", async () => {
    const store = new Store(await mkdtemp(path.join(tmpdir(), "homestudio-workflow-install-")));
    const said: string[] = [];
    const call: CallTool = async (name) => (name === "recording_tracks" ? { tracks: [] } : { queued: false });
    const c = new Conductor({ store, nodes: () => BUILTINS, call, hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => null, log: (m) => said.push(m) });
    const w: Workflow = { id: "p", name: "P", inputs: { recording: "recording" }, nodes: [{ id: "prep", node: "prep", params: { recipe: "standup-set" } }] };
    const input = { recording: { kind: "recording" as const, id: "gig/h1.wav" } };
    expect((await c.plan(w, { input })).claude.calls).toBe(1);
    expect(await store.readJson("preps/standup-set.json")).toBeNull();
    const run = await c.run(w, { input });
    const saved = await store.readJson<PrepRecipe>("preps/standup-set.json");
    expect(saved).toMatchObject({ id: "standup-set", from: { preset: "sections.claude/standup-set" } });
    expect(saved!.queries!.map((q) => q.handle)).toContain("bits-scored");
    expect(said).toEqual([`Run ${run.id}: the prep "standup-set" wasn't saved, so it was saved from the preset sections.claude/standup-set.`]);
    // Saved once: a second run finds it, and a recipe no preset has is still refused.
    await c.run(w, { input });
    expect(said).toHaveLength(1);
    await expect(c.plan({ ...w, nodes: [{ id: "prep", node: "prep", params: { recipe: "nope" } }] }, { input })).rejects.toThrow('nodes[0].params.recipe: no prep "nope".');
    await c.stop();
  });
});

describe("a prep file that can't be read (ticket 284)", () => {
  it("is none: check, plan and save still work, and the recipe beside it is still found", async () => {
    const file = path.join(b.store, "preps", "broken.json");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "{");
    try {
      const w = (await b.call("GET", "/api/workflows/comedian-set")).json() as Workflow;
      const checked = await b.call("POST", "/api/workflows/check", w);
      expect(checked.statusCode, checked.body).toBe(200);
      expect(checked.json()).toMatchObject({ ok: true, problems: [] });
      const plan = await b.call("POST", "/api/workflows/comedian-set/plan", { input: { recording: { kind: "recording", id: "devlog/set.mp4" } } });
      expect(plan.statusCode, plan.body).toBe(200);
      // A step that names the broken one is told it isn't there, not refused with a 500.
      const named = { ...w, nodes: w.nodes.map((n, i) => (i === 0 ? { ...n, params: { ...n.params, recipe: "broken" } } : n)) };
      const bad = await b.call("POST", "/api/workflows/check", named);
      expect(bad.statusCode, bad.body).toBe(200);
      expect(bad.json()).toMatchObject({ ok: false });
    } finally {
      await rm(file, { force: true });
    }
  });
});

describe("the prep node's cache key (gig-stress-test 359)", () => {
  it("reads the recording's prep record, so another recipe's prep isn't a hit", async () => {
    const node = BUILTINS.find((n) => n.id === "prep")!;
    const input = { recording: { kind: "recording" as const, id: "gig/h1.wav" } };
    const of = (recipe: string) => node.reads!(input, {}, async () => ({ prep: { recipe, steps: [{ id: "bits", state: "done" }] } }));
    expect(await of("podcast")).not.toEqual(await of("standup-set"));
    expect(await node.reads!(input, {}, async () => ({ prep: null }))).toBeNull();
  });
});

describe("the Steps list holds one-job steps (494)", () => {
  const HIDDEN = ["clips", "wrap", "reference-recording", "cameras", "prepped", "cut-bits", "film"];
  const PARTS = ["probe.ffprobe", "audio.ffmpeg", "peaks.ffmpeg", "words.parakeet", "audio-events.soundanalysis", "sections.claude", "speakers.sherpa", "speaking.light-asd", "people-boxes.vision", "people.bytetrack", "clean-sound.dpdfnet", "clean-picture.ffmpeg"];
  const REMOVED_ALIASES = ["pick-shorts", "its-recording", "first-word-times", "draft-render"];

  it("flags glue, film and prep's parts hidden, drops the 4 duplicate aliases in favour of was, and keeps promote and compile shown (560)", async () => {
    const { nodes } = (await b.call("GET", "/api/nodes")).json() as NodesAnswer;
    for (const id of HIDDEN) expect(nodes.find((n) => n.id === id), id).toMatchObject({ hidden: true });
    for (const id of PARTS) expect(nodes.find((n) => n.id === id), id).toMatchObject({ hidden: true, prepPart: true });
    for (const id of REMOVED_ALIASES) expect(nodes.find((n) => n.id === id), id).toBeUndefined();
    expect(nodes.find((n) => n.id === "words")).toMatchObject({ was: ["first-word-times"] });
    expect(nodes.find((n) => n.id === "render")).toMatchObject({ was: ["draft-render"] });
    expect(nodes.find((n) => n.id === "pick-units")).toMatchObject({ was: ["pick-shorts"] });
    expect(nodes.find((n) => n.id === "reference-recording")).toMatchObject({ was: ["its-recording"] });
    const shown = nodes.filter((n) => !n.hidden).map((n) => n.id);
    expect(shown).toEqual(expect.arrayContaining(["prep", "words", "render", "who-said", "name-speakers", "promote", "compile"]));
    expect(shown.filter((id) => HIDDEN.includes(id) || PARTS.includes(id))).toEqual([]);
    // 31 with Composition (285) -> 30 once film is hidden (560) -> 32 with Cuts from lines and Caption lines (568) -> 33 with Row of takes (733) -> 34 with Spoken directions (807).
    expect(shown.length).toBeLessThanOrEqual(34);
    // What runs a step isn't served.
    expect(JSON.stringify(nodes)).not.toMatch(/"refuses"|"uncached"/);
  });

  const clip = { cut: { kind: "cut", id: "c1", data: { source: "show", from: 10, to: 20, name: "A" } } } as const;
  const one = (nodeId: string, params: Record<string, unknown> | undefined, from: Record<string, string>): Workflow => ({ id: "t", name: "t", inputs: { cut: "cut", approved: "approved" }, nodes: [{ id: "s", node: nodeId, from, ...(params ? { params } : {}) }] });

  it("reads words as heard through one step, and resolves the old name through was (560)", async () => {
    const words = BUILTINS.find((n) => n.id === "words")!;
    const reg = nodeRegistry([], { entries: () => [] }, BUILTINS.map((n) => ({ ...n, tool: null })));
    expect(reg.byId("first-word-times")?.id).toBe("words");
    expect(reg.byId("its-recording")?.id).toBe("reference-recording");
    expect(reg.byId("pick-shorts")?.id).toBe("pick-units");
    expect(reg.byId("draft-render")?.id).toBe("render");
    const answer = { heard: true, scenes: [] };
    const read = async (n: typeof words, params: Record<string, unknown>) => {
      const calls: [string, Record<string, unknown>][] = [];
      const call: CallTool = async (tool, args) => {
        calls.push([tool, args as Record<string, unknown>]);
        return tool === "cuts" ? { ranges: [{ id: "c1", from: 10, to: 20 }] } : answer;
      };
      const inputs = { cut: clip.cut } as unknown as Inputs;
      expect(n.args(inputs, params)).toBeNull();
      await n.before!(inputs, params, call);
      await n.outputs(null, inputs, call);
      return calls.find(([t]) => t === "voice_words")![1];
    };
    expect(await read(words, {})).toMatchObject({ name: "show", from: 10, to: 20, heard: false });
    expect(await read(words, { heard: true })).toMatchObject({ name: "show", heard: true });
    expect(check(one("words", { heard: true }, { cut: "cut" }), NODES).problems).toEqual([]);
    expect(check(one("first-word-times", undefined, { cut: "cut" }), NODES).problems).toEqual([]);
    expect(check(one("first-word-times", { heard: true }, { cut: "cut" }), NODES).problems).toEqual([]);
  });

  it("checks, forms and plans saved workflows naming old node ids via was and frozen old workflows (560)", async () => {
    const known = { workflow: (id: string) => BUILTIN_WORKFLOWS.find((w) => w.id === id) };
    for (const old of [oldComedianSet, oldEveryMoment]) expect(check(old as unknown as Workflow, NODES, known).problems).toEqual([]);

    const oldWordsFlow: Workflow = {
      id: "old-words-flow",
      name: "Old words",
      inputs: { cut: "cut" },
      nodes: [
        { id: "w", node: "first-word-times", from: { cut: "cut" }, params: { heard: true } },
        { id: "r", node: "draft-render", from: { cut: "w.cut" }, params: { quality: "draft" } },
      ],
    };
    expect(check(oldWordsFlow, NODES).problems).toEqual([]);
    expect(formOf(oldWordsFlow, NODES).map((q) => q.id)).toEqual(["cut"]);
    expect((await b.call("POST", "/api/workflows/check", oldWordsFlow)).json()).toMatchObject({ ok: true, problems: [] });
    expect(plan(oldWordsFlow, NODES, { cut: clip.cut }).items.map((i) => i.id)).toEqual(["w@run", "r@run"]);

    const oldRefFlow: Workflow = {
      id: "old-ref-flow",
      name: "Old ref",
      inputs: { stack: "composition", bits: "bit" },
      nodes: [
        { id: "ref", node: "its-recording", from: { composition: "stack" } },
        { id: "prep", node: "prep", from: { recording: "ref.recording" } },
        { id: "pick", node: "pick-shorts", from: { tracks: "prep.tracks", segments: "bits" } },
      ],
    };
    expect(check(oldRefFlow, NODES).problems).toEqual([]);
    expect(plan(oldRefFlow, NODES, { stack: { kind: "composition", id: "s" }, bits: [] }).items.map((i) => i.id)).toEqual(["ref@run", "prep@run", "pick@run"]);
  });

  it("reads a cut's edges when each step runs: an edge moved after Mark cuts holds for Follow speakers, Plan shots and Who said, the value holding none (547)", async () => {
    const ranges = { c1: { from: 10, to: 20 } };
    const calls: [string, Record<string, unknown>][] = [];
    const call: CallTool = async (tool, args) => {
      calls.push([tool, args as Record<string, unknown>]);
      if (tool === "cuts") return { ranges: Object.entries(ranges).map(([id, r]) => ({ id, ...r })) };
      return {};
    };
    const cut: Ref = { kind: "cut", id: "c1", data: { source: "show", name: "A" } };
    // The owner moves an edge after the cut was marked.
    ranges.c1 = { from: 12.5, to: 18 };
    for (const id of ["who-said", "plan-shots", "follow-speakers"]) {
      calls.length = 0;
      const n = BUILTINS.find((x) => x.id === id)!;
      await n.before!({ cut }, {}, call);
      expect(calls.find(([t]) => t === n.tool)![1], id).toMatchObject({ name: "show", from: 12.5, to: 18 });
    }
  });

  it("still runs a cut from an old run that holds its own from and to, and a saved workflow that names cut-bits (547)", async () => {
    const calls: [string, Record<string, unknown>][] = [];
    const call: CallTool = async (tool, args) => {
      calls.push([tool, args as Record<string, unknown>]);
      if (tool === "cuts") return { ranges: [] };
      return {};
    };
    const follow = BUILTINS.find((n) => n.id === "follow-speakers")!;
    await follow.before!({ cut: clip.cut } as unknown as Inputs, {}, call);
    expect(calls.find(([t]) => t === "follow_speakers")![1]).toMatchObject({ name: "show", from: 10, to: 20 });
    const gone: Ref = { kind: "cut", id: "c9", data: { source: "show" } };
    await expect(follow.before!({ cut: gone } as unknown as Inputs, {}, call)).rejects.toThrow(/no longer on show/);
    expect(BUILTINS.find((n) => n.id === "cut-bits")).toMatchObject({ id: "cut-bits", hidden: true });
    const saved: Workflow = { id: "t", name: "t", inputs: { bit: "bit" }, nodes: [{ id: "c", node: "cut-bits", from: { bit: "bit" } }] };
    expect(check(saved, NODES).problems).toEqual([]);
  });

  it("renders a draft of a cut with no review, and refuses a delivery that has none; the old name resolves via was", () => {
    const render = BUILTINS.find((n) => n.id === "render")!;
    const reg = nodeRegistry([], { entries: () => [] }, BUILTINS.map((n) => ({ ...n, tool: null })));
    expect(reg.byId("draft-render")?.id).toBe("render");
    const inputs = { cut: clip.cut } as unknown as Inputs;
    expect(render.args(inputs, { quality: "draft" })).toEqual({ name: "show", id: "c1", quality: "draft" });
    expect(() => render.args(inputs, {})).toThrow(/needs a Review/);
    expect(render.uncached!({ quality: "draft" })).toBe(true);
    expect(render.uncached!({ quality: "delivery" })).toBe(false);
    expect(check(one("render", { quality: "draft" }, { cut: "cut" }), NODES).problems).toEqual([]);
    expect(check(one("render", undefined, { cut: "cut" }), NODES).problems).toEqual([expect.stringMatching(/nodes\[0\]: A render that isn't a draft needs a Review/)]);
    expect(check(one("render", { quality: "delivery" }, { approved: "approved" }), NODES).problems).toEqual([]);
    expect(check(one("draft-render", { quality: "draft" }, { cut: "cut" }), NODES).problems).toEqual([]);
    expect(check(one("draft-render", undefined, { approved: "approved" }), NODES).problems).toEqual([]);
  });

  it("says in each speakers step's about, behind its one plain line, how it differs from the other two", async () => {
    const { nodes } = (await b.call("GET", "/api/nodes")).json() as NodesAnswer;
    const first = (id: string) => nodes.find((n) => n.id === id)!.about.split(/\.\s/).slice(0, 2).join(". ");
    expect(first("who-said")).toMatch(/Name speakers.*Speakers part/);
    expect(first("name-speakers")).toMatch(/Who said.*Speakers part/);
    expect(first("speakers.sherpa")).toMatch(/Name speakers.*Who said/);
  });
});
