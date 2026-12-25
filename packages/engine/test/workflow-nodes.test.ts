import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CompositionDetail, NodesAnswer, RenderJob } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { BUILTINS, playsWhole } from "../src/workflows/nodes/builtins";
import { type CallTool, connects, type Inputs, type NodeEntry, nodeRegistry, type Port, type Ref } from "../src/workflows/nodes";
import { type BitsEngine, startBits } from "./bits-fixtures";
import { REC } from "./tracks-fixtures";

/**
 * The node registry (workflows map, ticket 251): GET /api/nodes lists the comedian workflow's nodes, and each built-in's
 * function runs for real through the engine's own tools on a throwaway store with a prepped recording. Needs ffmpeg on PATH.
 */

const port = (kind: Port["kind"], list?: true): Port => ({ name: kind, kind, description: "", ...(list ? { list } : {}) });

describe("the connect rule", () => {
  it("joins an output to an input of its kind, and a list to a single input as a fan-out", () => {
    expect(connects(port("composition"), port("composition"))).toBe(true);
    expect(connects(port("bit", true), port("bit"))).toBe(true);
    expect(connects(port("render", true), port("composition"))).toBe(false);
    const node = (id: string) => BUILTINS.find((n) => n.id === id)!;
    // Mark cuts makes a cut, which the shaping steps take on their cut port, not as a composition (349).
    expect(connects(node("mark-cuts").makes[0]!, node("look").takes[1]!)).toBe(true);
    expect(connects(node("mark-cuts").makes[0]!, node("look").takes[0]!)).toBe(false);
    expect(connects(node("promote").makes[0]!, node("look").takes[0]!)).toBe(true);
    expect(connects(node("render").makes[0]!, node("look").takes[0]!)).toBe(false);
    // `approved` only comes out of review, so render can't be wired to a composition without one.
    expect(connects(node("look").makes[0]!, node("render").takes[0]!)).toBe(false);
    expect(connects(node("review").makes[0]!, node("render").takes[0]!)).toBe(true);
  });
});

describe("the registry's check", () => {
  const catalog = { entries: () => [] };
  it("throws at its build for a node whose tool no route declares", () => {
    const tools = [...new Set(BUILTINS.flatMap((n) => (n.tool ? [n.tool] : [])))].map((name) => ({ name }));
    expect(nodeRegistry(tools, catalog).list().map((n) => n.id)).toEqual(BUILTINS.map((n) => n.id));
    expect(() => nodeRegistry(tools.filter((t) => t.name !== "apply_look"), catalog)).toThrow('The node "look" calls the tool "apply_look", which no route declares.');
  });
});

describe("a node's kind", () => {
  it("is a gate or an output by family, a prompt by its prompt param or the agent lane, native otherwise, and none for the Workflow node", () => {
    const tools = [...new Set(BUILTINS.flatMap((n) => (n.tool ? [n.tool] : [])))].map((name) => ({ name }));
    const reg = nodeRegistry(tools, { entries: () => [] });
    const kinds = Object.fromEntries(reg.list().map((n) => [n.id, n.kind]));
    expect(kinds).toMatchObject({ prep: "native", "mark-cuts": "native", look: "native", film: "native", clips: "native", review: "gate", "review-sync": "gate", render: "output", carousel: "output", "pick-units": "prompt", "check-reads-alone": "prompt", workflow: null });
    expect(Object.values(kinds).filter((k) => k === undefined)).toEqual([]);
    expect([reg.byId("pick-shorts")?.id, reg.byId("first-word-times")?.id, reg.byId("draft-render")?.id, reg.byId("its-recording")?.id, reg.byId("no-such")]).toEqual([
      "pick-units",
      "words",
      "render",
      "reference-recording",
      undefined,
    ]);
  });
  it("makes a prep module with a prompt param a prompt, and the others native; an explicit kind wins", () => {
    const manifest = (id: string, params: Record<string, unknown>) => ({ manifest: { id, version: "1", name: id, takes: [], makes: [], params: { type: "object", properties: params } } }) as never;
    const list = nodeRegistry([], { entries: () => [manifest("sections.claude", { prompt: { type: "string" } }), manifest("words.parakeet", {})] }, [{ ...BUILTINS.find((n) => n.id === "look")!, tool: null, kind: "prompt" }]).list();
    expect(list.map((n) => [n.id, n.kind])).toEqual([["look", "prompt"], ["sections.claude", "prompt"], ["words.parakeet", "native"]]);
  });
});

describe("the nodes of a real engine", () => {
  let b: BitsEngine;
  beforeAll(async () => {
    b = await startBits();
  });
  afterAll(() => b.close());

  /** A tool called as a workflow node calls it: through the operations registry. */
  const call: CallTool = async (name, args) => {
    const tool = b.engine.operations.tools(true).find((t) => t.name === name)!;
    const { status, body } = await tool.call(args, "localhost:80");
    if (status >= 300) throw new Error(`${name} ${status}: ${JSON.stringify(body)}`);
    return body;
  };
  const node = (id: string): NodeEntry => BUILTINS.find((n) => n.id === id)!;
  /** One node run: its arguments, its tool, what it made. */
  const run = async (id: string, inputs: Inputs, params: Record<string, unknown> = {}): Promise<{ made: Inputs; answer: unknown }> => {
    const n = node(id);
    await n.before?.(inputs, params, call);
    const args = n.args(inputs, params);
    const answer = args === null ? undefined : await call(n.toolFor?.(inputs) ?? n.tool!, args);
    return { answer, made: await n.outputs(answer, inputs, call) };
  };
  const detail = async (name: string) => (await b.call("GET", `/api/compositions/${name}`)).json() as CompositionDetail;
  const rec: Ref = { kind: "recording", id: REC };

  it("lists the comedian workflow's nodes with their kinds and params, and the prep modules from their manifests", async () => {
    const res = await b.call("GET", "/api/nodes");
    expect(res.statusCode).toBe(200);
    const { nodes } = res.json() as NodesAnswer;
    const mine = nodes.filter((n) => !n.id.includes("."));
    expect(mine.map((n) => [n.id, n.lane, n.tool])).toEqual([
      ["clips", "none", null],
      ["wrap", "instant", "add_recording"],
      ["prep", "analyser", "prep"],
      ["sync", "analyser", null],
      ["stack", "instant", "add_recording"],
      ["reference-recording", "none", null],
      ["pick-units", "agent", null],
      ["check-reads-alone", "agent", null],
      ["check-joke", "agent", null],
      ["more-clips", "agent", null],
      ["check-words", "agent", null],
      ["check-on-screen", "agent", null],
      ["name-speakers", "agent", null],
      ["cuts-from-lines", "agent", null],
      ["mark-cuts", "instant", "add_cut"],
      ["promote", "instant", "promote_cut"],
      ["compile", "instant", "add_composition_scene"],
      ["hook-trim", "instant", "trim_scene_head"],
      ["look", "instant", "apply_look"],
      ["format", "instant", "add_format"],
      ["caption-lines", "instant", "set_cue"],
      ["clean-sound", "instant", "clean_sound"],
      ["better-picture", "instant", "better_picture"],
      ["words", "instant", "voice_words"],
      ["who-said", "instant", "who_said"],
      ["plan-shots", "instant", "plan_shots"],
      ["follow-speakers", "instant", "follow_speakers"],
      ["translate", "agent", null],
      ["review", "none", null],
      ["review-sync", "none", null],
      ["render", "renderer", "render"],
      ["carousel", "renderer", "render"],
      ["publish-youtube", "instant", "send_to_youtube"],
      ["film", "film", "film"],
      ["workflow", "none", null],
      ["cut-bits", "instant", "add_cut"],
      ["cameras", "none", null],
      ["prepped", "none", null],
      ["composition", "none", null],
      ["row-of-takes", "none", null],
      ["spoken-directions", "instant", null],
    ]);
    const kinds = (n: string) => { const x = nodes.find((m) => m.id === n)!; return [x.takes.map((p) => p.kind), x.makes.map((p) => p.kind)]; };
    expect(kinds("prep")).toEqual([["recording", "composition"], ["tracks", "bit"]]);
    expect(kinds("mark-cuts")).toEqual([["bit", "composition"], ["cut", "cut"]]);
    expect(kinds("review")).toEqual([["composition", "cut"], ["approved"]]);
    expect(kinds("render")).toEqual([["approved", "composition", "cut"], ["render"]]);
    expect(nodes.find((n) => n.id === "render")?.was).toEqual(["draft-render"]);
    expect(Object.keys(nodes.find((n) => n.id === "look")!.params.properties as object)).toEqual(["brand", "title", "performer", "call", "cards", "endSeconds"]);
    // A look's brand is optional (ticket 310): without one it passes through.
    expect(nodes.find((n) => n.id === "look")!.params.required).toBeUndefined();
    expect(nodes.find((n) => n.id === "format")!.params).toMatchObject({ properties: { format: { default: "9x16" } } });
    // No function leaves the engine.
    expect(JSON.stringify(nodes)).not.toContain("args");
    // A prep module: its manifest's id, its recording read as a recording and its tracks as tracks, run by no tool of its own.
    const words = nodes.find((n) => n.id === "words.parakeet")!;
    expect(words).toMatchObject({ lane: "analyser", tool: null, cache: true });
    expect(words.makes.every((p) => p.kind === "tracks")).toBe(true);
    expect(nodes.filter((n) => n.id.includes(".")).flatMap((n) => n.takes).some((p) => p.kind === "recording")).toBe(true);
    expect(nodes.filter((n) => n.id.includes(".")).length).toBeGreaterThanOrEqual(5);
    // And the same list as a read tool.
    expect(await b.ok<NodesAnswer>("nodes", {}, false)).toEqual({ nodes });
  });

  it("builds the prep's arguments, asks the tool, and reads the bits of the recording from its tracks", async () => {
    expect(node("prep").args({ recording: rec }, { recipe: "standup-set" })).toEqual({ folder: "devlog", file: "set.mp4", recipe: "standup-set" });
    expect(node("prep").args({ recording: rec }, {})).toEqual({ folder: "devlog", file: "set.mp4" });
    // The job is not waited for: a job comes back, or the recording when every step is done already.
    const tool = b.engine.operations.tools(true).find((t) => t.name === "prep")!;
    const asked = await tool.call(node("prep").args({ recording: rec }, {})!, "localhost:80");
    expect([200, 202]).toContain(asked.status);
    const { made } = { made: await node("prep").outputs(asked.body, { recording: rec }, call) };
    expect(made.tracks).toEqual({ kind: "tracks", id: REC });
    expect((made.bits as Ref[]).map((x) => [x.id, x.data?.title, x.data?.from, x.data?.to])).toEqual([["bits-1", "Opener", 1, 5], ["bits-2", "Middle", 7, 9], ["bits-3", "Closer", 11, 17]]);
  });

  it("finds a recording's wrap again when its sound ends a few frames before its picture (417)", () => {
    // A 37:36 phone video: its sound 2256.384 s, the file 2256.455 s.
    expect(playsWhole({ first: 0, end: 2256.384 }, 2256.455)).toBe(true);
    expect(playsWhole({ first: 0, end: 2250 }, 2256.455)).toBe(false);
    expect(playsWhole({ first: 3, end: 2256.455 }, 2256.455)).toBe(false);
    expect(playsWhole({ first: 0, end: 10 }, null)).toBe(true);
  });

  it("marks a bit as a cut of its recording wrapped whole, starts it at the hook, adds a tall format to its source and reviews it (349)", async () => {
    const bit: Ref = { kind: "bit", id: "bits-1", data: { recording: REC, track: "bits", title: "Opener", from: 1, to: 5, start: 2 } };
    const at = { run: "20261101-000000-nodes-0001", item: "cut@bit:bits-1", workflow: "w" };
    const inputs = { bit };
    node("mark-cuts").args(inputs, {}, at);
    await node("mark-cuts").before!(inputs, {}, call);
    const marked = (await node("mark-cuts").outputs(null, inputs, call)).cut as Ref;
    expect(marked).toMatchObject({ kind: "cut", data: { source: "set", name: "Opener", start: 2, recording: REC } });
    // The recording wrapped whole, once: one scene playing it all.
    expect(placedLeaves((await detail("set")).shotsInOrder).map((l) => [l.recording, l.head])).toEqual([[REC, 0]]);

    // Starts at the pick's 2 s: the range's start, nothing cut again.
    const hook = node("hook-trim");
    const hooked = await hook.outputs(await call(hook.toolFor!({ cut: marked }), hook.args({ cut: marked }, {}, at)!), { cut: marked }, call);
    const cut = hooked.cut as Ref;
    const ranges = async () => ((await b.call("GET", "/api/compositions/set/cuts")).json() as { ranges: { id: string; start?: number; state: string; edited?: unknown; look?: unknown }[] }).ranges;
    expect((await ranges()).find((r) => r.id === cut.id)).toMatchObject({ start: 2, state: "proposed" });
    expect((await ranges()).find((r) => r.id === cut.id)!.edited).toBeUndefined();

    // An edge moved between Mark cuts and Follow speakers: the camera is planned over the new stretch, the value holding no edges (547).
    expect(cut.data).not.toHaveProperty("from");
    await call("edit_cut_edges", { name: "set", id: cut.id, from: 1.5, to: 4.5 });
    const seen: Record<string, unknown>[] = [];
    await node("follow-speakers").before!({ cut }, {}, async (tool, args) => (tool === "follow_speakers" ? (seen.push(args as Record<string, unknown>), {}) : call(tool, args)));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ name: "set", from: 1.5, to: 4.5 });
    await call("edit_cut_edges", { name: "set", id: cut.id, from: 1, to: 5 });

    // No brand: a cut passes through; a brand dresses it at render (514), the cut's look and nothing of its source's.
    expect(node("look").args({ cut }, {})).toBeNull();
    expect((await run("look", { cut })).made).toEqual({ cut });
    expect(() => node("look").args({}, {})).toThrow("a composition or a cut");
    expect((await b.call("PUT", "/api/brands/night-owls", { name: "Night Owls", colours: { background: "#F07B83", title: "#FFE51A", shadow: "#E9418C", text: "#FFFFFF" }, fonts: { display: "Lilita One" } })).statusCode).toBeLessThan(300);
    const root = async () => (await b.call("GET", "/api/compositions/set/files/index.html")).body;
    const before = await root();
    expect(before).toContain("data-composition-id");
    expect(node("look").toolFor!({ cut })).toBe("set_cut_look");
    expect(node("look").toolFor!({ composition: { kind: "composition", id: "set" } })).toBe("apply_look");
    // A title, a performer and cards are a composition's: left out for a cut. No end card unless asked.
    expect(node("look").args({ cut }, { brand: "night-owls", title: "Punchline", performer: "Ben", cards: true })).toEqual({ name: "set", id: cut.id, brand: "night-owls" });
    expect((await run("look", { cut }, { brand: "night-owls", title: "Punchline" })).made).toEqual({ cut });
    expect((await ranges()).find((r) => r.id === cut.id)).toMatchObject({ look: { brand: "night-owls" } });
    expect((await ranges()).find((r) => r.id === cut.id)!.look).toEqual({ brand: "night-owls" });
    await run("look", { cut }, { brand: "night-owls", endSeconds: 4 });
    expect((await ranges()).find((r) => r.id === cut.id)!.look).toEqual({ brand: "night-owls", endSeconds: 4 });
    expect(await root()).toBe(before);
    await expect(run("look", { cut }, { brand: "no-such-brand" })).rejects.toThrow(/404/);
    expect((await ranges()).find((r) => r.id === cut.id)!.look).toEqual({ brand: "night-owls", endSeconds: 4 });

    // A tall format goes on its source.
    expect((await detail("set")).formats.map((f) => [f.width, f.height])).not.toContainEqual([1080, 1920]);
    expect((await run("format", { cut })).made).toEqual({ cut });
    expect((await detail("set")).formats.map((f) => [f.width, f.height])).toContainEqual([1080, 1920]);
    expect((await run("format", { cut })).made).toEqual({ cut });

    // The owner's yes on a cut is its source's, the cut named (the conductor sets the range approved).
    expect(await node("review").outputs(null, { cut }, call)).toEqual({ approved: { kind: "approved", id: "set", data: { cut: cut.id, name: "Opener" } } });
  });

  it("makes a cut a composition (Promote), then starts, dresses and formats that as before, each one change of it", async () => {
    const cut = ((await b.call("GET", "/api/compositions/set/cuts")).json() as { ranges: { id: string }[] }).ranges[0]!;
    const promoted = await run("promote", { cut: { kind: "cut", id: cut.id, data: { source: "set" } } });
    const composition = promoted.made.composition as Ref;
    expect(composition).toEqual({ kind: "composition", id: "opener" });
    // Its span of the source from its start, and it says what it was cut from; the range says it was promoted.
    expect(placedLeaves((await detail("opener")).shotsInOrder).map((l) => [l.recording, l.head, l.seconds])).toEqual([[REC, 2, 3]]);
    expect((await detail("opener")).cut!.source).toMatchObject({ source: "set", kind: "composition", from: 2, to: 5, cut: cut.id });
    expect(((await b.call("GET", "/api/compositions/set/cuts")).json() as { ranges: { id: string; promoted?: string }[] }).ranges[0]).toMatchObject({ promoted: "opener" });

    expect(node("hook-trim").args({ composition: { ...composition, data: { slot: "opener" } } }, {})).toBeNull();
    expect(() => node("hook-trim").args({ composition: { ...composition, data: { start: 2 } } }, {})).toThrow("no slot");
    expect(node("look").args({ composition }, {})).toBeNull();
    const plain = await run("look", { composition }, { performer: "Sam Example" });
    expect(plain.made.composition).toEqual(composition);

    await b.call("PUT", "/api/brands/night-owls", { name: "Night Owls", tagline: "Comedy after dark", colours: { background: "#F07B83", title: "#FFE51A", shadow: "#E9418C", text: "#FFFFFF" }, fonts: { display: "Lilita One" } });
    const looked = await run("look", { composition }, { brand: "night-owls", performer: "Sam Example" });
    expect(looked.made.composition).toEqual(composition);
    expect((await detail("opener")).shotsInOrder.map((x) => x.slot).at(-1)).toBe("look-end");

    expect(node("format").args({ composition }, {})).toBeNull();
    await run("format", { composition });
    expect((await detail("opener")).formats.map((f) => [f.width, f.height])).toContainEqual([1080, 1920]);
    // A new format has no target of its own: Auto frames it.
    const framing = (await call("framing", { name: "opener" })) as { formats?: unknown }[];
    expect(JSON.stringify(framing)).not.toContain('"target":"');
    expect(await node("review").outputs(null, { composition }, call)).toEqual({ approved: { kind: "approved", id: "opener" } });
  });

  it("asks for a render of an approved composition, or of an approved cut straight from its source, and is answered with its jobs", async () => {
    const approved: Ref = { kind: "approved", id: "opener" };
    expect(node("render").args({ approved }, {})).toEqual({ composition: "opener", quality: "delivery" });
    expect(node("render").args({ approved }, { format: "9x16", quality: "draft" })).toEqual({ composition: "opener", quality: "draft", formats: ["9x16"] });
    const { answer, made } = await run("render", { approved }, { format: "9x16", quality: "draft" });
    const jobs = answer as RenderJob[];
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ composition: "opener", format: "9x16", quality: "draft" });
    expect(made.render).toEqual([{ kind: "render", id: jobs[0]!.render ?? jobs[0]!.id, data: { composition: "opener", format: "9x16" } }]);
    await b.call("POST", `/api/render-jobs/${jobs[0]!.id}/cancel`);

    const cut = ((await b.call("GET", "/api/compositions/set/cuts")).json() as { ranges: { id: string }[] }).ranges[0]!.id;
    const ofCut: Ref = { kind: "approved", id: "set", data: { cut } };
    const render = node("render");
    expect(render.toolFor!({ approved: ofCut })).toBe("render_cut");
    expect(render.args({ approved: ofCut }, { format: "9x16", quality: "draft" })).toEqual({ name: "set", id: cut, quality: "draft", formats: ["9x16"] });
    const asked = (await call("render_cut", render.args({ approved: ofCut }, { format: "9x16", quality: "draft" })!)) as { jobs: RenderJob[] };
    expect(asked.jobs[0]).toMatchObject({ composition: "set", format: "9x16", cut, range: { from: 2, to: 5 }, label: "opener" });
    expect((await render.outputs(asked, { approved: ofCut }, call)).render).toEqual([{ kind: "render", id: asked.jobs[0]!.render ?? asked.jobs[0]!.id, data: { composition: "set", format: "9x16", cut } }]);
    // A carousel of a cut is its source's 4x5 slides of its range, by the same tool.
    expect(node("carousel").args({ approved: ofCut }, {})).toEqual({ name: "set", id: cut, quality: "delivery", formats: ["4x5"] });
    await b.call("POST", `/api/render-jobs/${asked.jobs[0]!.id}/cancel`);
  });

  it("has the Claude pick and check run themselves (workflow-claude.test.ts), through no tool", () => {
    for (const id of ["pick-units", "check-reads-alone"]) {
      expect(node(id)).toMatchObject({ lane: "agent", tool: null, run: expect.any(Function) });
      expect(() => node(id).outputs(null, {}, async () => null)).toThrow("runs itself");
    }
  });
});
