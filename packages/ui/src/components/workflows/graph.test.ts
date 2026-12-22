import { describe, expect, it } from "vitest";
import type { CompositionSummary, NodePort, Workflow, WorkflowItem, WorkflowNode } from "@homestudio/contract/api";
import { addStep, clipsDrop, workflowDrop, askedOf, askParam, connect, PREP_WIRES, prepShape, runnableOf, copyId, countsByStep, disconnect, edgesOf, insideHref, insideOf, INPUT, optionalInputs, readInputs, trailOf, waitsOn, parkedFirst, paletteName, paletteNodes, aboutParts, builtinNote, callsOf, copyHref, isJsonParam, placeholderRows, wordRows, kindGroups, KINDS, foldersOf, layoutOf, opensOf, rowsOf, pinParam, portMap, portsConnect, refusalOf, registryOf, removeStep, setParam, sorted } from "./graph";

const port = (name: string, kind: NodePort["kind"], list?: true): NodePort => ({ name, kind, description: "", ...(list ? { list } : {}) });
const node = (id: string, takes: NodePort[], makes: NodePort[]): WorkflowNode => ({ id, name: id, summary: id, stage: "glue", version: "1", about: id, takes, makes, params: {}, lane: "instant", tool: null, cache: false, family: null, kind: null });

const registry = registryOf([
  node("prep", [port("recording", "recording")], [port("bits", "bit", true)]),
  node("cut-bits", [port("bit", "bit")], [port("composition", "composition")]),
  node("review", [port("composition", "composition")], [port("approved", "approved")]),
  node("render", [port("approved", "approved")], [port("render", "render", true)]),
]);

const ports = (w: Workflow) => portMap(w, registry);

const workflow: Workflow = {
  id: "set",
  name: "Set",
  inputs: { recording: "recording" },
  nodes: [
    // `recording` is left out: a port left out reads the run input of its own name.
    { id: "prep", node: "prep" },
    { id: "cut", node: "cut-bits", from: { bit: "prep.bits" } },
    { id: "review", node: "review", from: { composition: "cut.composition" } },
    { id: "render", node: "render", from: { approved: "review.approved" } },
  ],
};

describe("edgesOf", () => {
  it("makes an edge for each from, and one from a run input for a port left out", () => {
    const edges = edgesOf(workflow, ports(workflow));
    expect(edges.map((e) => [e.source, e.sourceHandle, e.target, e.targetHandle])).toEqual([
      [`${INPUT}recording`, "recording", "prep", "recording"],
      ["prep", "bits", "cut", "bit"],
      ["cut", "composition", "review", "composition"],
      ["review", "approved", "render", "approved"],
    ]);
  });

  it("reads a bare name in from as a run input", () => {
    const w: Workflow = { id: "w", name: "w", inputs: { composition: "composition" }, nodes: [{ id: "review", node: "review", from: { composition: "composition" } }] };
    expect(edgesOf(w, ports(w))).toMatchObject([{ source: `${INPUT}composition`, sourceHandle: "composition", target: "review", targetHandle: "composition" }]);
  });

  it("draws no edge for a feeder the file does not have", () => {
    const w: Workflow = { id: "w", name: "w", nodes: [{ id: "cut", node: "cut-bits", from: { bit: "gone.bits" } }] };
    expect(edgesOf(w, ports(w))).toEqual([]);
  });
});

describe("layoutOf", () => {
  it("places each node to the right of what feeds it", () => {
    const { places, edges } = layoutOf(workflow, ports(workflow));
    const x = Object.fromEntries(places.map((p) => [p.id, p.x]));
    expect(places.map((p) => p.id).sort()).toEqual(["cut", `${INPUT}recording`, "prep", "render", "review"]);
    for (const e of edges) expect(x[e.source]!).toBeLessThan(x[e.target]!);
    expect(places.find((p) => p.id === `${INPUT}recording`)?.kind).toBe("input");
  });

  it("keeps where the file says a step was moved to", () => {
    const { places } = layoutOf({ ...workflow, layout: { cut: { x: 7, y: 9 } } }, ports(workflow));
    expect(places.find((p) => p.id === "cut")).toMatchObject({ x: 7, y: 9 });
  });
});

describe("countsByStep", () => {
  it("counts a run's items by step and state", () => {
    const item = (node: string, state: WorkflowItem["state"]) => ({ node, state });
    expect(countsByStep([item("prep", "done"), item("cut", "done"), item("cut", "running"), item("cut", "done"), item("review", "parked")])).toEqual({
      prep: { done: 1 },
      cut: { done: 2, running: 1 },
      review: { parked: 1 },
    });
  });
});

describe("isValidConnection", () => {
  it("compares kinds, and lets a list fan out into a single input and one value collect into a list", () => {
    expect(portsConnect(port("bits", "bit", true), port("bit", "bit"))).toBe(true);
    expect(portsConnect(port("composition", "composition"), port("composition", "composition"))).toBe(true);
    expect(portsConnect(port("composition", "composition"), port("approved", "approved"))).toBe(false);
    expect(portsConnect(port("bit", "bit"), port("bits", "bit", true))).toBe(true);
  });

  it("says why a wire is refused, and null when it connects", () => {
    const p = ports(workflow);
    expect(refusalOf(workflow, p, { source: "prep", sourceHandle: "bits", target: "cut", targetHandle: "bit" })).toBeNull();
    expect(refusalOf(workflow, p, { source: `${INPUT}recording`, sourceHandle: "recording", target: "prep", targetHandle: "recording" })).toBeNull();
    expect(refusalOf(workflow, p, { source: "cut", sourceHandle: "composition", target: "render", targetHandle: "approved" })).toBe("composition doesn't go into approved.");
    expect(refusalOf(workflow, p, { source: "cut", sourceHandle: null, target: "render", targetHandle: "approved" })).toMatch(/port/);
    expect(refusalOf(workflow, p, { source: "cut", sourceHandle: "composition", target: "cut", targetHandle: "bit" })).toMatch(/itself/);
    expect(refusalOf(workflow, p, { source: "review", sourceHandle: "approved", target: "cut", targetHandle: "bit" })).toMatch(/approved doesn't go into bit/);
    expect(refusalOf(workflow, p, { source: "cut", sourceHandle: "composition", target: "review", targetHandle: "nope" })).toMatch(/takes no/);
  });

  it("refuses a wire that would make a loop", () => {
    const loop: Workflow = { id: "l", name: "l", nodes: [{ id: "a", node: "cut-bits", from: { bit: "b.bit" } }, { id: "b", node: "cut-bits" }] };
    const r = registryOf([node("cut-bits", [port("bit", "bit")], [port("bit", "bit")])]);
    expect(refusalOf(loop, portMap(loop, r), { source: "a", sourceHandle: "bit", target: "b", targetHandle: "bit" })).toMatch(/loop/);
  });
});

describe("editing", () => {
  const p = ports(workflow);
  it("connects by writing the from, and puts the target below its feeder", () => {
    const w: Workflow = { id: "w", name: "w", nodes: [{ id: "cut", node: "cut-bits" }, { id: "prep", node: "prep" }] };
    const made = connect(w, ports(w), { source: "prep", sourceHandle: "bits", target: "cut", targetHandle: "bit" });
    expect("workflow" in made && made.workflow.nodes.map((s) => s.id)).toEqual(["prep", "cut"]);
    expect("workflow" in made && made.workflow.nodes[1]!.from).toEqual({ bit: "prep.bits" });
    expect(connect(w, ports(w), { source: "cut", sourceHandle: "composition", target: "prep", targetHandle: "recording" })).toEqual({ refused: "composition doesn't go into recording." });
  });

  it("wires a run input by its name", () => {
    const w: Workflow = { id: "w", name: "w", inputs: { rec: "recording" }, nodes: [{ id: "prep", node: "prep" }] };
    const made = connect(w, ports(w), { source: `${INPUT}rec`, sourceHandle: "rec", target: "prep", targetHandle: "recording" });
    expect("workflow" in made && made.workflow.nodes[0]!.from).toEqual({ recording: "rec" });
  });

  it("collects: one value into a list port is allowed, a second source is added, and taking one wire away keeps the other", () => {
    const list = registryOf([node("a", [], [port("composition", "composition")]), node("compile", [port("compositions", "composition", true)], [port("composition", "composition")])]);
    const w: Workflow = { id: "w", name: "w", nodes: [{ id: "a", node: "a" }, { id: "b", node: "a" }, { id: "compile", node: "compile" }] };
    const p = portMap(w, list);
    const wire = (source: string) => ({ source, sourceHandle: "composition", target: "compile", targetHandle: "compositions" });
    expect(refusalOf(w, p, wire("a"))).toBeNull();
    const one = connect(w, p, wire("a"));
    expect("workflow" in one && one.workflow.nodes.find((s) => s.id === "compile")!.from).toEqual({ compositions: "a.composition" });
    const two = "workflow" in one ? connect(one.workflow, p, wire("b")) : one;
    expect("workflow" in two && two.workflow.nodes.find((s) => s.id === "compile")!.from).toEqual({ compositions: ["a.composition", "b.composition"] });
    expect("workflow" in two && edgesOf(two.workflow, p).map((e) => e.source)).toEqual(["a", "b"]);
    const left = "workflow" in two ? disconnect(two.workflow, "compile", "compositions", wire("a")) : two;
    expect("workflow" in left && left.workflow.nodes.find((s) => s.id === "compile")!.from).toEqual({ compositions: "b.composition" });
  });

  it("disconnects a written from, and says why for one the file leaves out", () => {
    const gone = disconnect(workflow, "cut", "bit");
    expect("workflow" in gone && gone.workflow.nodes.find((s) => s.id === "cut")!.from).toEqual({});
    expect(disconnect(workflow, "prep", "recording")).toHaveProperty("refused");
  });

  it("sorts steps so each reads from above, and leaves a loop as it was", () => {
    const w: Workflow = { id: "w", name: "w", nodes: [{ id: "b", node: "x", from: { i: "a.o" } }, { id: "a", node: "x" }] };
    expect(sorted(w).nodes.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("adds a pinned Clips step per recording dropped and a Workflow step, each with a fresh id", () => {
    const one = addStep(workflow, clipsDrop("e2e/a.mp4"));
    const two = addStep(one.workflow, clipsDrop("e2e/b.mp4"));
    const three = addStep(two.workflow, workflowDrop("compile"));
    expect([one.id, two.id, three.id]).toEqual(["clips", "clips-2", "workflow"]);
    expect(three.workflow.nodes.slice(-3)).toEqual([
      { id: "clips", node: "clips", params: { recording: "e2e/a.mp4" } },
      { id: "clips-2", node: "clips", params: { recording: "e2e/b.mp4" } },
      { id: "workflow", node: "workflow", params: { workflow: "compile" } },
    ]);
  });

  it("adds a step with a free id and a place, and removes one with what read it", () => {
    const one = addStep(workflow, { id: "cut-bits" }, { x: 1, y: 2 });
    expect(one.id).toBe("cut-bits");
    const two = addStep(one.workflow, { id: "words.parakeet" });
    expect(two.id).toBe("words-parakeet");
    expect(addStep(two.workflow, { id: "cut-bits" }).id).toBe("cut-bits-2");
    expect(one.workflow.layout?.["cut-bits"]).toEqual({ x: 1, y: 2 });
    const removed = removeStep(workflow, "cut");
    expect(removed.nodes.map((s) => s.id)).toEqual(["prep", "review", "render"]);
    expect(removed.nodes.find((s) => s.id === "review")!.from).toEqual({});
  });

  it("sets a param, and takes it out when emptied", () => {
    const set = setParam(workflow, "cut", "track", "bits");
    expect(set.nodes[1]!.params).toEqual({ track: "bits" });
    expect(setParam(set, "cut", "track", "").nodes[1]).not.toHaveProperty("params");
  });

  it("leaves a param open to the run and pins it again, dropping the input nothing reads", () => {
    const asked = askParam(setParam(workflow, "cut", "note", "yo"), "cut", "note", "text");
    expect(asked.inputs).toEqual({ recording: "recording", note: "text" });
    expect(asked.nodes[1]!.from).toEqual({ bit: "prep.bits", note: "note" });
    expect(asked.nodes[1]).not.toHaveProperty("params");
    expect(askedOf(asked.nodes[1]!, p["cut"])).toEqual({ note: "note" });
    expect(askedOf(workflow.nodes[1]!, p["cut"])).toEqual({});
    const pinned = pinParam(asked, "cut", "note", p);
    expect(pinned.inputs).toEqual({ recording: "recording" });
    expect(pinned.nodes[1]!.from).toEqual({ bit: "prep.bits" });
    // A second param of the same name on another step gets its own input.
    expect(askParam(asked, "review", "note", "brand").inputs).toEqual({ recording: "recording", note: "text", "review-note": "brand" });
  });

  it("keeps an input a port left out still reads, and names a copy", () => {
    expect(pinParam({ ...workflow, inputs: { recording: "recording" } }, "prep", "recording", p).inputs).toEqual({ recording: "recording" });
    expect(copyId("comedian-set", ["comedian-set"])).toBe("comedian-set-copy");
    expect(copyId("a", ["a", "a-copy"])).toBe("a-copy-2");
  });
});

describe("opensOf", () => {
  const summary = (name: string, producers: string[]) => ({ name, producers }) as CompositionSummary;
  const compositions = [summary("short-1", []), summary("short-2", ["arcade"])];
  const done = (outputs: WorkflowItem["outputs"]) => ({ state: "done" as const, inputs: {}, outputs });

  it("opens a made composition in its studio, a devlog's in the devlogs", () => {
    expect(opensOf(done({ composition: { kind: "composition", id: "short-2" } }), compositions)).toEqual([{ label: "short-2", href: "#/arcade/:compositions/short-2" }]);
    expect(opensOf(done({ composition: { kind: "composition", id: "short-1" } }), compositions)[0]?.href).toBe("#/devlogs/:compositions/short-1");
  });

  it("opens a render or the slides at their Exports entry", () => {
    const render = { kind: "render" as const, id: "20261029-010203", data: { composition: "short-1", format: "9x16" } };
    expect(opensOf(done({ render: [render] }), compositions)).toEqual([{ label: "20261029-010203", href: "#/:exports/short-1/9x16/20261029-010203" }]);
    expect(opensOf(done({ stills: { ...render, kind: "stills" } }), compositions)[0]?.href).toBe("#/:exports/short-1/9x16/20261029-010203");
  });

  it("opens a cut, a range of its source (349), in the source's studio with it picked and Export ready (415), else on the source's Cuts board", () => {
    expect(opensOf(done({ cut: { kind: "cut", id: "r1", data: { source: "short-2", name: "Juni · Dentist" } } }), compositions)).toEqual([{ label: "Juni · Dentist", href: "#/arcade/:compositions/short-2?cut=r1&export=1" }]);
    expect(opensOf(done({ cut: { kind: "cut", id: "r1", data: { source: "audience-h1", name: "Juni · Dentist" } } }), compositions)).toEqual([{ label: "Juni · Dentist", href: "#/:compositions/audience-h1/cuts" }]);
  });

  it("opens nothing for a value that is no page, or an item that has made nothing", () => {
    expect(opensOf(done({ tracks: { kind: "tracks", id: "devlog/set.mp4" } }), compositions)).toEqual([]);
    expect(opensOf({ state: "running", inputs: {} }, compositions)).toEqual([]);
    expect(opensOf(done({ composition: { kind: "composition", id: "not-listed" } }), compositions)).toEqual([]);
  });

  it("lets the owner look at the composition a Review waits on", () => {
    expect(opensOf({ state: "parked", parked: "review", inputs: { composition: { kind: "composition", id: "short-2" } } }, compositions)).toHaveLength(1);
    expect(opensOf({ state: "parked", parked: "capped", inputs: { composition: { kind: "composition", id: "short-2" } } }, compositions)).toEqual([]);
  });
});

describe("rowsOf", () => {
  const comp = (id: string) => ({ kind: "composition" as const, id });
  const item = (node: string, key: string, state: WorkflowItem["state"], over: Partial<WorkflowItem> = {}) => ({ id: `${node}@${key}`, node, parent: null, key, state, inputs: {}, ...over }) as WorkflowItem;
  const word = (i: WorkflowItem) => `${i.node} · ${i.key}`;

  it("folds the items of one short into one row named by it, at the step that is going", () => {
    const rows = rowsOf(
      [
        item("set/cut", "bit:1", "done", { outputs: { composition: comp("dan-1") } }),
        item("set/finish/look", "bit:1", "done", { outputs: { composition: comp("dan-1") } }),
        item("set/finish/render", "bit:1", "running", { inputs: { approved: { kind: "approved", id: "dan-1" } } }),
        item("set/cut", "bit:1", "done", { outputs: { composition: comp("kira-1") } }),
      ],
      word,
    );
    expect(rows.map((r) => [r.name, r.item.state, r.step, r.items.length])).toEqual([
      ["dan-1", "running", "render", 3],
      ["kira-1", "done", "cut", 1],
    ]);
  });

  it("shows a wait before a step still going, and leaves items that made no composition one row each", () => {
    const rows = rowsOf([item("set/finish/review", "bit:2", "parked", { parked: "review", inputs: { composition: comp("dan-2") } }), item("set/finish/render", "bit:2", "queued", { inputs: { approved: { kind: "approved", id: "dan-2" } } }), item("set/prep", "offsets:a.wav", "done"), item("set/prep", "offsets:b.wav", "done")], word);
    expect(rows.map((r) => [r.name, r.item.state])).toEqual([["dan-2", "parked"], ["set/prep · offsets:a.wav", "done"], ["set/prep · offsets:b.wav", "done"]]);
  });
});

describe("held workflows", () => {
  const items = [
    { node: "sync/clips", state: "done" },
    { node: "sync/sync", state: "done" },
    { node: "sync/sync", state: "failed" },
    { node: "comedy", state: "running" },
  ] as const;
  it("counts a held workflow's steps under its step, and lights the inner steps from inside", () => {
    expect(countsByStep(items)).toEqual({ sync: { done: 2, failed: 1 }, comedy: { running: 1 } });
    expect(countsByStep(items, "sync/")).toEqual({ clips: { done: 1 }, sync: { done: 1, failed: 1 } });
  });
  const wf = (id: string, held?: string): Workflow => ({ id, name: id, nodes: held ? [{ id: "in", node: "workflow", params: { workflow: held } }] : [] });
  it("follows the steps of a path into the workflows they hold", () => {
    const all = [wf("outer", "mid"), wf("mid", "leaf"), wf("leaf")];
    expect(trailOf(all[0]!, ["in", "in"], all).trail.map((c) => c.workflow.id)).toEqual(["mid", "leaf"]);
    expect(trailOf(all[0]!, ["in", "nope"], all)).toMatchObject({ trail: [{ step: "in" }], broken: expect.stringContaining('"nope"') });
    expect(insideOf("a,b")).toEqual(["a", "b"]);
    expect(insideOf(null)).toEqual([]);
    expect(insideHref("outer", ["in"], "r1")).toBe("#/:workflows/outer?run=r1&inside=in");
    expect(insideHref("outer", [])).toBe("#/:workflows/outer");
  });
});

describe("readInputs", () => {
  it("lists the inputs a step reads and leaves out one nothing reads", () => {
    const w: Workflow = { ...workflow, inputs: { recording: "recording", spare: "recording", title: "text" }, nodes: [{ id: "prep", node: "prep", from: { title: "title" } }, ...workflow.nodes.slice(1)] };
    expect([...readInputs(w, ports(w))].sort()).toEqual(["recording", "title"]);
  });

  it("leaves out an input that only feeds an optional take", () => {
    const reg = registryOf([node("prep", [port("recording", "recording")], [port("bits", "bit", true)]), node("cut-bits", [port("bit", "bit"), { ...port("composition", "composition"), optional: true }], [port("composition", "composition")])]);
    const w: Workflow = { id: "w", name: "w", inputs: { recording: "recording", composition: "composition" }, nodes: [{ id: "prep", node: "prep", from: { recording: "recording" } }, { id: "cut", node: "cut-bits", from: { bit: "prep.bits", composition: "composition" } }] } as Workflow;
    expect([...readInputs(w, portMap(w, reg))]).toEqual(["recording"]);
  });
});

describe("optionalInputs", () => {
  it("lists an input only optional takes read, which Run asks for without requiring it", () => {
    const reg = registryOf([node("prep", [port("recording", "recording")], [port("bits", "bit", true)]), node("set", [port("recording", "recording"), { ...port("cast", "text"), optional: true }], [port("render", "render", true)])]);
    const w: Workflow = { id: "w", name: "w", inputs: { clips: "recording", cast: "text", spare: "text" }, nodes: [{ id: "set", node: "set", from: { recording: "clips", cast: "cast" } }] } as Workflow;
    expect([...optionalInputs(w, portMap(w, reg))]).toEqual(["cast"]);
  });

  it("leaves out an input a required take also reads", () => {
    const reg = registryOf([node("a", [port("recording", "recording")], []), node("b", [{ ...port("recording", "recording"), optional: true }], [])]);
    const w: Workflow = { id: "w", name: "w", inputs: { clip: "recording" }, nodes: [{ id: "a", node: "a", from: { recording: "clip" } }, { id: "b", node: "b", from: { recording: "clip" } }] } as Workflow;
    expect([...optionalInputs(w, portMap(w, reg))]).toEqual([]);
  });
});

describe("waitsOn", () => {
  it("says a held workflow's step waits when one of its own steps does", () => {
    const waiting = ["sync/check", "its", "set/prep", "set/finish/render"];
    expect(["sync", "its", "set", "settle"].map((s) => waitsOn(waiting, s))).toEqual([true, true, true, false]);
  });
});

describe("parkedFirst", () => {
  it("puts the items waiting on the owner first and keeps each side's order", () => {
    const items = [{ id: "a", state: "done" }, { id: "b", state: "parked" }, { id: "c", state: "planned" }, { id: "d", state: "parked" }] as const;
    expect(parkedFirst(items).map((i) => i.id)).toEqual(["b", "d", "a", "c"]);
  });
});

describe("foldersOf", () => {
  it("groups recording paths by their library folder, in the order they come", () => {
    expect(foldersOf(["gig/a.wav", "talks/x.mp4", "gig/b.mp4", "loose"])).toEqual([
      { folder: "gig", paths: ["gig/a.wav", "gig/b.mp4"] },
      { folder: "talks", paths: ["talks/x.mp4"] },
    ]);
  });
});

describe("the palette", () => {
  const hidden = ["clips", "wrap", "reference-recording", "its-recording", "pick-shorts", "cameras", "prepped", "first-word-times", "draft-render"];
  const parts = ["probe.ffprobe", "words.parakeet", "sections.claude", "speaking.light-asd"];
  const ids = [...hidden, "prep", "sync", "words", "render", "pick-units", "workflow", ...parts];
  const nodes = ids.map((id) => ({ ...node(id, [], []), ...(hidden.includes(id) ? { hidden: true } : {}), ...(parts.includes(id) ? { hidden: true, prepPart: true } : {}) }));
  const { rows, prepParts } = paletteNodes(nodes);

  it("offers no row for what the engine flags hidden (glue, old names, prep's parts), which the registry keeps", () => {
    expect(rows.map((n) => n.id)).toEqual(["prep", "sync", "words", "render", "pick-units", "workflow"]);
    expect(nodes).toHaveLength(ids.length);
  });
  it("keeps the prep parts apart from the rows, each still a node, for a Prep workflow to list", () => {
    expect(prepParts.map((n) => n.id)).toEqual(parts);
  });
  it("groups the rows by kind in the badge order, the Workflow node last on its own, empty kinds left out", () => {
    const kinds: Record<string, WorkflowNode["kind"]> = { prep: "native", "pick-units": "prompt", review: "gate", workflow: null };
    const groups = kindGroups(Object.entries(kinds).map(([id, kind]) => ({ ...node(id, [], []), kind })));
    expect(groups.map((g) => [g.label, g.nodes.map((n) => n.id)])).toEqual([["Native", ["prep"]], ["Prompt", ["pick-units"]], ["Gate", ["review"]], ["workflow", ["workflow"]]]);
    expect(KINDS.map((k) => `${k.label} · ${k.badge}`)).toEqual(["Native · HomeStudio", "Prompt · Claude", "Gate · You", "Output · Out"]);
  });
  it("names a node by its own name and falls back to its id", () => {
    expect(paletteName({ name: "Mark cuts" }, "cut-bits")).toBe("Mark cuts");
    expect(paletteName(undefined, "no-such-node")).toBe("no-such-node");
  });

  it("strips ticket notes and backticks from a first sentence", () => {
    expect(plainAbout("Renders to MP4 (`render_cut`, ADR 0008) once.")).toBe("Renders to MP4 once.");
    expect(plainAbout("Plans the camera's shots like an editor (441), from each person's box.")).toBe("Plans the camera's shots like an editor, from each person's box.");
    expect(plainAbout("The camera follows whoever talks (413): on a recording with two or more people.")).toBe("The camera follows whoever talks: on a recording with two or more people.");
  });
});

describe("a built-in's copy", () => {
  it("opens on the step and the field that were touched", () => {
    expect(copyHref("set-copy")).toBe("#/:workflows/set-copy");
    expect(copyHref("set-copy", "pick", "per_group")).toBe("#/:workflows/set-copy?step=pick&field=per_group");
    expect(copyHref("set-copy", null, "per_group")).toBe("#/:workflows/set-copy");
  });

  it("says Edit a copy calmly, then names what was touched", () => {
    expect(builtinNote(null, "pick")).toMatch(/Edit a copy/);
    expect(builtinNote({ what: "field", field: "per_group" }, "pick")).toBe("This step belongs to a built-in (per_group). Edit a copy to change it: the copy opens on this same step.");
    expect(builtinNote({ what: "add" }, null)).toMatch(/can't take new steps/);
  });
});

describe("abouts as one sentence", () => {
  it("splits at the first sentence and keeps the rest for More", () => {
    expect(aboutParts("Renders each range. Its formats come from the look. Done.")).toEqual({ first: "Renders each range.", more: "Its formats come from the look. Done." });
    expect(aboutParts("One sentence only.")).toEqual({ first: "One sentence only.", more: "" });
    expect(aboutParts("A 9:16 short, e.g. a clip of 1.5 s. More.").first).toBe("A 9:16 short, e.g. a clip of 1.5 s.");
  });

  it("cuts a first sentence that is too long at its colon", () => {
    const long = `Claude reads the lines and picks the best units, each one whole: from the line that sets it up ${"(who and what it is about) ".repeat(6)}to the end. Whether each reads alone is the next node's.`;
    const { first, more } = aboutParts(long);
    expect(first).toBe("Claude reads the lines and picks the best units, each one whole.");
    expect(more.startsWith("From the line that sets it up")).toBe(true);
    expect(more.endsWith("the next node's.")).toBe(true);
  });
});

describe("a Prompt step's inspector", () => {
  it("lists each placeholder of the prompt once, with what the node makes of it", () => {
    const rows = placeholderRows("pick-units", "Lines {lines}, up to {count}. {lines} again. {nope}");
    expect(rows.map((r) => r.name)).toEqual(["lines", "count", "nope"]);
    expect(rows[1]!.becomes).toBe("the count param");
    expect(rows.map((r) => r.unknown)).toEqual([false, false, true]);
    expect(placeholderRows("check-reads-alone", "{units}")[0]!.becomes).toMatch(/own words/);
    expect(placeholderRows("some-module", "{x}")[0]).toEqual({ name: "x", becomes: "filled in by the node", unknown: false });
    expect(placeholderRows("pick-units", "no names")).toEqual([]);
  });

  it("shows the preset's words as rows, with the curve's closing peak last", () => {
    const marks = [{ name: "setup", says: "where it starts" }, { name: "payoff", says: "its point" }];
    expect(wordRows(marks, { mark: "laugh" })).toEqual([{ name: "setup", says: "where it starts" }, { name: "payoff", says: "its point" }, { name: "laugh", says: "the peak that closes the unit (the curve)" }]);
    expect(wordRows(marks, undefined)).toHaveLength(2);
    expect(wordRows(undefined, undefined)).toEqual([]);
  });

  it("says how many Claude calls a node makes where it is known", () => {
    expect(callsOf("pick-units")).toMatch(/^1/);
    expect(callsOf("check-reads-alone")).toMatch(/^up to 2/);
    expect(callsOf("render")).toBeUndefined();
  });

  it("keeps objects and lists under Advanced, and text, numbers, switches and choices in the fields", () => {
    expect(isJsonParam({ type: "object" })).toBe(true);
    expect(isJsonParam({ type: "array" })).toBe(true);
    expect(isJsonParam({})).toBe(true);
    for (const type of ["string", "integer", "number", "boolean"]) expect(isJsonParam({ type })).toBe(false);
    expect(isJsonParam({ enum: ["a", "b"] })).toBe(false);
  });
});

import studioAnswers from "@/lib/fixtures/exported-show-api.json";
import { isTest, landingWorkflow, newId, plainAbout, postsToYouTube, projectFirst, workflowGroups } from "./graph";

describe("landing and projects (485)", () => {
  const wf = (id: string, builtin?: true) => ({ id, name: id, nodes: [], ...(builtin ? { builtin } : {}) }) as never;
  it("lands on the remembered workflow, else the first built-in, else the first", () => {
    const all = [wf("mine"), wf("tpl", true), wf("tpl2", true)];
    expect(landingWorkflow(all, "mine")?.id).toBe("mine");
    expect(landingWorkflow(all, "gone")?.id).toBe("tpl");
    expect(landingWorkflow([wf("a")], null)?.id).toBe("a");
    expect(landingWorkflow([], null)).toBeUndefined();
  });
  it("puts a project's folders first, a folder's project being its own name unless set", () => {
    const f = [{ name: "a" }, { name: "b", project: "p" }, { name: "p" }, { name: "c", project: null }];
    expect(projectFirst(f, "p").mine.map((x) => x.name)).toEqual(["b", "p"]);
    expect(projectFirst(f, "p").rest.map((x) => x.name)).toEqual(["a", "c"]);
    expect(projectFirst(f, null).rest).toHaveLength(4);
  });
  it("names a blank workflow with a free id", () => {
    expect(newId([])).toBe("new-workflow");
    expect(newId(["new-workflow"])).not.toBe("new-workflow");
  });
});

describe("workflows grouped by tag (493)", () => {
  const wf = (id: string, tag?: string, builtin?: true) => ({ id, name: id, ...(tag ? { tag } : {}), ...(builtin ? { builtin } : {}) }) as { id: string; name: string; tag?: never; builtin?: true };
  it("puts non-built-in workflows first under Yours (even copies keeping a tag), then built-ins by tag in page order", () => {
    const groups = workflowGroups([wf("a", "check", true), wf("mine"), wf("my-copy", "find-moments"), wf("b", "line-up", true), wf("c", "find-moments", true), wf("d", "find-moments", true), wf("e", "publish", true)]);
    expect(groups.map((g) => g.title)).toEqual(["Yours", "Line up", "Find moments", "Publish", "Check"]);
    expect(groups[0]!.list.map((w) => w.id)).toEqual(["mine", "my-copy"]);
    expect(groups[2]!.list.map((w) => w.id)).toEqual(["c", "d"]);
    expect(workflowGroups([])).toEqual([]);
  });

  it("lists tagged configuration workflows beside starting ones without a built-in wall (645)", () => {
    const groups = workflowGroups([
      wf("a", "find-moments", true),
      { id: "cfg-flow", name: "Config flow", tag: "find-moments" as never, from: "configuration" as const },
      wf("mine"),
    ]);
    expect(groups.map((g) => g.title)).toEqual(["Yours", "Find moments"]);
    expect(groups[0]!.list.map((w) => w.id)).toEqual(["mine"]);
    expect(groups[1]!.list.map((w) => w.id)).toEqual(["a", "cfg-flow"]);
  });

  it("leaves out the workflows flagged hidden, an old id kept for what names it (495)", () => {
    const groups = workflowGroups([wf("find-moments", "find-moments", true), { ...wf("comedian-set", "find-moments", true), hidden: true as const }]);
    expect(groups.map((g) => g.list.map((w) => w.id))).toEqual([["find-moments"]]);
  });
});

describe("a Prep workflow in the graph (501)", () => {
  const w: Workflow = { id: "prep-standup-set", name: "Stand-up set", tag: "prep", inputs: { recording: "recording" }, prep: { recipe: "standup-set", implicit: [], errors: [] }, nodes: [{ id: "audio", node: "audio.ffmpeg", from: { recording: "recording" } }, { id: "words", node: "words.parakeet", from: { audio: "audio.pcm-16k-mono" } }] };

  it("refuses to draw or take away a wire: prep wires its steps itself", () => {
    expect(connect(w, {}, { source: "audio", sourceHandle: "pcm-16k-mono", target: "words", targetHandle: "audio" })).toEqual({ refused: PREP_WIRES });
    expect(disconnect(w, "words", "audio")).toEqual({ refused: PREP_WIRES });
  });

  it("runs as the one prep step of its recipe, with the rest as it is, and any other workflow as itself", () => {
    const run = runnableOf(w);
    expect(run.nodes).toEqual([{ id: "prep", node: "prep", params: { recipe: "standup-set" } }]);
    expect(run.prep).toBeUndefined();
    expect(run.id).toBe("prep-standup-set");
    const plain: Workflow = { id: "x", name: "x", nodes: [] };
    expect(runnableOf(plain)).toBe(plain);
  });

  it("is changed by a step's params, not by where a step sits", () => {
    expect(prepShape({ nodes: w.nodes })).toBe(prepShape({ nodes: structuredClone(w.nodes) }));
    expect(prepShape({ nodes: w.nodes })).not.toBe(prepShape({ nodes: [w.nodes[0]!, { ...w.nodes[1]!, params: { prompt: "x" } }] }));
  });

  it("offers the prep parts only to a Prep workflow", () => {
    const part = { id: "words.parakeet", prepPart: true, hidden: true } as WorkflowNode;
    const step = { id: "cut" } as WorkflowNode;
    expect(paletteNodes([part, step])).toEqual({ rows: [step], prepParts: [part] });
  });
});

describe("test workflows (612)", () => {
  it("are the owner's own entries named zz- or test, never a built-in, and the pickers leave them out", () => {
    expect(isTest({ id: "zz-try", name: "Try", builtin: undefined })).toBe(true);
    expect(isTest({ id: "x", name: "Test run", builtin: undefined })).toBe(true);
    expect(isTest({ id: "check-words-only", name: "Check the words only" })).toBe(false);
    expect(isTest({ id: "check-words-only", name: "Check the words only", about: "A test harness (comedy-pass 516): runs it." })).toBe(true);
    expect(isTest({ id: "zz-built", name: "B", builtin: true })).toBe(false);
    expect(workflowGroups([{ id: "zz-a", name: "A" }, { id: "mine", name: "M" }] as Workflow[]).flatMap((g) => g.list.map((w) => w.id))).toEqual(["mine"]);
  });
});

describe("workflows that post to YouTube (756)", () => {
  it("names the shipped ones of a real engine's list, and never one the owner saved", () => {
    const shipped = studioAnswers["/api/workflows"] as unknown as Workflow[];
    const posting = shipped.filter(postsToYouTube);
    expect(posting.map((w) => w.id)).toEqual(["publish-approved-cuts"]);
    const { builtin: _builtin, from: _from, ...own } = posting[0]!;
    expect(postsToYouTube(own)).toBe(false);
  });
});
