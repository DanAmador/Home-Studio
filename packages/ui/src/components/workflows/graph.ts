import dagre from "@dagrejs/dagre";
import type { CompositionSummary, NodeKind, NodePort, ValueKind, Workflow, WorkflowItem, WorkflowItemState, WorkflowNode, WorkflowStep, WorkflowTag, WorkflowValue } from "@homestudio/contract/api";
import { devlogsHref } from "@/lib/library";
import { compositionsHref, cutsHref, exportsHref, workflowsHref } from "@/lib/route";

/** What the workflows page draws and says, apart from React Flow: the graph a workflow file implies, a run's counts per step, and what a finished item opens. */

export type Registry = ReadonlyMap<string, WorkflowNode>;
export const registryOf = (nodes: readonly WorkflowNode[]): Registry => new Map(nodes.map((n) => [n.id, n]));

/** A run input drawn as a node of its own, so a bare name in `from` has something to come from. */
export const INPUT = "input:";
export const NODE_WIDTH = 260;
export const NODE_HEIGHT = 124;
export const INPUT_WIDTH = 150;
export const INPUT_HEIGHT = 50;

export interface FlowEdge {
  id: string;
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
}

export interface FlowNodePlace {
  id: string;
  /** A step of the workflow, or a run input. */
  kind: "step" | "input";
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where an input port reads from: `<step id>.<output port>`, or a run input's name; a list port may read several. A port left out of `from` reads the run
 * input of its own name (the engine's own rule).
 */
function sourcesOf(from: string | string[] | undefined, port: string): { node: string; handle: string }[] {
  const refs = ([] as string[]).concat(from ?? port);
  return (refs.length > 0 ? refs : [port]).map((ref) => {
    const dot = ref.indexOf(".");
    return dot < 0 ? { node: INPUT + ref, handle: ref } : { node: ref.slice(0, dot), handle: ref.slice(dot + 1) };
  });
}

/** A step's takes and makes as `check` resolved them (a generic node's from what it names), else as its node lists them. */
export interface StepPorts {
  takes: NodePort[];
  makes: NodePort[];
}
export type PortMap = Record<string, StepPorts>;
export function portMap(workflow: Workflow, registry: Registry, checked?: PortMap): PortMap {
  const own = (s: WorkflowStep) => checked?.[s.id] ?? registry.get(s.node);
  return Object.fromEntries(workflow.nodes.flatMap((s) => {
    const ports = own(s);
    return ports ? [[s.id, ports]] : [];
  }));
}

/** The kinds a run input can have that no port takes: they fill a param left open ("ask at Run"), so the graph doesn't draw them. */
export const OPEN_KINDS: readonly ValueKind[] = ["text", "brand"];
const isOpen = (kind: ValueKind | undefined) => !!kind && OPEN_KINDS.includes(kind);

/** The edges a workflow's `from`s imply. A key of `from` that is no port is a param left open, and draws no edge. Without the step's ports only the written ones can be told. */
export function edgesOf(workflow: Workflow, ports: PortMap): FlowEdge[] {
  const known = new Set(workflow.nodes.map((s) => s.id));
  const inputs = new Set(Object.keys(workflow.inputs ?? {}));
  const edges: FlowEdge[] = [];
  for (const step of workflow.nodes) {
    const takes = ports[step.id]?.takes.map((t) => t.name);
    const names = new Set(takes ? takes : Object.keys(step.from ?? {}));
    for (const port of names) {
      for (const source of sourcesOf(step.from?.[port], port)) {
        // A feeder the file doesn't have (a file Claude wrote wrongly) draws no edge rather than a broken one.
        if (!(source.node.startsWith(INPUT) ? inputs.has(source.node.slice(INPUT.length)) : known.has(source.node))) continue;
        edges.push({ id: `${source.node}.${source.handle}->${step.id}.${port}`, source: source.node, sourceHandle: source.handle, target: step.id, targetHandle: port });
      }
    }
  }
  return edges;
}

/** A step's height grows with its ports, so handles keep apart. */
const heightOf = (ports: StepPorts | undefined) => NODE_HEIGHT + Math.max(0, Math.max(ports?.takes.length ?? 0, ports?.makes.length ?? 0) - 2) * 18;

/**
 * Lays the workflow out left to right with dagre: the run inputs first, then each step to the right of what feeds it.
 * The file's `layout` (where the owner moved a step) wins over dagre's place.
 */
export function layoutOf(workflow: Workflow, ports: PortMap): { places: FlowNodePlace[]; edges: FlowEdge[] } {
  const edges = edgesOf(workflow, ports);
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 36, ranksep: 90 });
  g.setDefaultEdgeLabel(() => ({}));
  const sizes = new Map<string, { kind: "step" | "input"; width: number; height: number }>();
  for (const [name, kind] of Object.entries(workflow.inputs ?? {})) if (!isOpen(kind)) sizes.set(INPUT + name, { kind: "input", width: INPUT_WIDTH, height: INPUT_HEIGHT });
  for (const step of workflow.nodes) sizes.set(step.id, { kind: "step", width: NODE_WIDTH, height: heightOf(ports[step.id]) });
  for (const [id, size] of sizes) g.setNode(id, size);
  for (const e of edges) g.setEdge(e.source, e.target);
  dagre.layout(g);
  const places = [...sizes].map(([id, size]) => {
    const at = g.node(id);
    const own = workflow.layout?.[id];
    // dagre answers the centre; React Flow places the top left.
    return { id, ...size, x: own?.x ?? at.x - size.width / 2, y: own?.y ?? at.y - size.height / 2 };
  });
  return { places, edges };
}

/**
 * Each step's items by state, from a run's items (or a plan's). A held workflow's steps arrive as `<step>/<its step>`: they count under the held step
 * (the collapsed node), and `prefix` (`<outer step>/`) reads the same items from inside it, where each inner step is lit.
 */
export type Counts = Partial<Record<WorkflowItemState, number>>;
export function countsByStep(items: readonly Pick<WorkflowItem, "node" | "state">[], prefix = ""): Record<string, Counts> {
  const by: Record<string, Counts> = {};
  for (const { node, state } of items) {
    if (!node.startsWith(prefix)) continue;
    const counts = (by[node.slice(prefix.length).split("/")[0]!] ??= {});
    counts[state] = (counts[state] ?? 0) + 1;
  }
  return by;
}

/** A run's items with the ones waiting on the owner (parked) first, the rest in their order: a gig's 16 Reviews aren't lost among 120 items. */
export const parkedFirst = <T extends Pick<WorkflowItem, "state">>(items: readonly T[]): T[] => [...items.filter((i) => i.state === "parked"), ...items.filter((i) => i.state !== "parked")];

/** The library folders among picked recording paths (`<folder>/<file>`), each with its paths in order: Run offers each folder whole (a gig's 8 files at once). */
export function foldersOf(paths: readonly string[]): { folder: string; paths: string[] }[] {
  const by = new Map<string, string[]>();
  for (const p of paths) {
    const folder = p.includes("/") ? p.slice(0, p.indexOf("/")) : "";
    if (folder) by.set(folder, [...(by.get(folder) ?? []), p]);
  }
  return [...by].map(([folder, paths]) => ({ folder, paths }));
}

/** Whether a plan's step waits on a list not made yet: it, or a step of the workflow it holds (`set` for `set/prep`, 302). */
export const waitsOn = (waiting: readonly string[], step: string): boolean => waiting.some((w) => w === step || w.startsWith(`${step}/`));

/** The saved file as the engine keeps it: no `builtin` mark, which only the list puts there. */
export const fileOf = ({ builtin: _builtin, ...file }: Workflow): Workflow => file;

/** The run inputs some step reads: a wire from it, or a param left open to it. One nothing reads is not asked at Run (the engine doesn't require it). */
export function readInputs(workflow: Workflow, ports: PortMap): Set<string> {
  // A wire into an optional take doesn't make the input required: the engine doesn't read it.
  const optional = (e: FlowEdge) => ports[e.target]?.takes.some((t) => t.name === e.targetHandle && t.optional);
  const read = new Set(edgesOf(workflow, ports).flatMap((e) => (e.source.startsWith(INPUT) && !optional(e) ? [e.source.slice(INPUT.length)] : [])));
  for (const step of workflow.nodes) for (const name of Object.values(askedOf(step, ports[step.id]))) read.add(name);
  return read;
}

/** The run inputs only optional takes read (a held workflow's `cast`, 313): asked at Run, and a run without one leaves them out. */
export function optionalInputs(workflow: Workflow, ports: PortMap): Set<string> {
  const read = readInputs(workflow, ports);
  const optional = (e: FlowEdge) => ports[e.target]?.takes.some((t) => t.name === e.targetHandle && t.optional);
  return new Set(edgesOf(workflow, ports).flatMap((e) => (e.source.startsWith(INPUT) && optional(e) && !read.has(e.source.slice(INPUT.length)) ? [e.source.slice(INPUT.length)] : [])));
}

/** The workflows opened inside one another, outermost first: the steps (`?inside=a,b`) name a Workflow step of the one before; `broken` says where the path stops. */
export interface Crumb {
  step: string;
  workflow: Workflow;
}
export const insideOf = (param: string | null): string[] => (param ?? "").split(",").filter(Boolean);
export function trailOf(root: Workflow, steps: readonly string[], all: readonly Workflow[]): { trail: Crumb[]; broken: string | null } {
  const trail: Crumb[] = [];
  let at = root;
  for (const id of steps) {
    const held = at.nodes.find((s) => s.id === id && s.node === "workflow")?.params?.workflow;
    const inner = typeof held === "string" ? all.find((w) => w.id === held) : undefined;
    if (!inner) return { trail, broken: `"${at.name}" holds no workflow in a step "${id}".` };
    trail.push({ step: id, workflow: inner });
    at = inner;
  }
  return { trail, broken: null };
}
/** The page of `root` with `steps` opened inside it. */
export const insideHref = (root: string, steps: readonly string[], run?: string | null): string => {
  const q = new URLSearchParams();
  if (run) q.set("run", run);
  if (steps.length > 0) q.set("inside", steps.join(","));
  return workflowsHref(root) + (q.size > 0 ? `?${q}` : "");
};

/** The order the states are listed in on a node: what needs a look first. */
export const STATE_ORDER: WorkflowItemState[] = ["failed", "parked", "running", "queued", "done", "cached", "planned", "skipped"];

/** Whether an output port's value can feed an input port: the same kind. A list fans out into a single input; one value into a list input collects with its siblings. */
export const portsConnect = (out: Pick<NodePort, "kind">, take: Pick<NodePort, "kind">): boolean => out.kind === take.kind;

export interface Connection {
  source: string;
  sourceHandle?: string | null;
  target: string;
  targetHandle?: string | null;
}

/** The step ids a `from` value reads (`cut.composition` reads `cut`); a bare name is a run input. */
const feeders = (step: WorkflowStep) => Object.values(step.from ?? {}).flat().flatMap((f) => (f.includes(".") ? [f.slice(0, f.indexOf("."))] : []));

/** Whether `target` reads `from`, directly or through steps between: wiring `target` into `from` would make a loop. */
function reads(workflow: Workflow, target: string, from: string, seen = new Set<string>()): boolean {
  if (target === from) return true;
  if (seen.has(target)) return false;
  seen.add(target);
  const step = workflow.nodes.find((s) => s.id === target);
  return !!step && feeders(step).some((f) => reads(workflow, f, from, seen));
}

/** Why a wire from an output to an input is refused, in words (`composition doesn't go into recording`), or null when it connects. */
export function refusalOf(workflow: Workflow, ports: PortMap, c: Connection): string | null {
  if (!c.sourceHandle || !c.targetHandle) return "Drop the wire on a port.";
  if (c.source === c.target) return "A step can't feed itself.";
  const take = ports[c.target]?.takes.find((p) => p.name === c.targetHandle);
  if (!take) return `"${c.target}" takes no "${c.targetHandle}".`;
  let out: Pick<NodePort, "kind" | "list"> | undefined;
  if (c.source.startsWith(INPUT)) {
    const kind = workflow.inputs?.[c.source.slice(INPUT.length)];
    out = kind && { kind };
  } else out = ports[c.source]?.makes.find((p) => p.name === c.sourceHandle);
  if (!out) return `"${c.source}" makes no "${c.sourceHandle}".`;
  if (out.kind !== take.kind) return `${out.kind} doesn't go into ${take.kind}.`;
  if (!portsConnect(out, take)) return `${out.kind} doesn't go into ${take.kind}.`;
  if (!c.source.startsWith(INPUT) && reads(workflow, c.source, c.target)) return `"${c.source}" already reads "${c.target}": that would make a loop.`;
  return null;
}

/** The steps in an order where each reads only from those above it (`check` asks for it), otherwise as they were. */
export function sorted(workflow: Workflow): Workflow {
  const left = [...workflow.nodes];
  const placed: WorkflowStep[] = [];
  const ids = new Set(left.map((s) => s.id));
  while (left.length > 0) {
    const i = left.findIndex((s) => feeders(s).every((f) => !ids.has(f) || placed.some((p) => p.id === f)));
    placed.push(...left.splice(i < 0 ? 0 : i, 1));
  }
  return { ...workflow, nodes: placed };
}

/** Why a Prep workflow's wires can't be drawn or taken away (501): prep wires its steps itself. */
export const PREP_WIRES = "Prep wires its steps itself: each reads the kind of track it needs, so there is no wire to draw or take away here.";

/** The workflow with the wire made, or why not. */
export function connect(workflow: Workflow, ports: PortMap, c: Connection): { workflow: Workflow } | { refused: string } {
  if (workflow.prep) return { refused: PREP_WIRES };
  const refused = refusalOf(workflow, ports, c);
  if (refused) return { refused };
  const ref = c.source.startsWith(INPUT) ? c.source.slice(INPUT.length) : `${c.source}.${c.sourceHandle}`;
  // A list port collects: a second source is added to the first, not put in its place.
  const take = ports[c.target]?.takes.find((p) => p.name === c.targetHandle);
  const nodes = workflow.nodes.map((s) => {
    if (s.id !== c.target) return s;
    const before = take?.list ? ([] as string[]).concat(s.from?.[c.targetHandle!] ?? []) : [];
    const refs = before.includes(ref) ? before : [...before, ref];
    return { ...s, from: { ...s.from, [c.targetHandle!]: refs.length > 1 ? refs : ref } };
  });
  return { workflow: sorted({ ...workflow, nodes }) };
}

/** The workflow without the wire into `port` of `target` (of the one from `source`, when the port has several); one the file doesn't write (a port left out reads the input of its own name) can't be taken away. */
export function disconnect(workflow: Workflow, target: string, port: string, source?: Pick<Connection, "source" | "sourceHandle">): { workflow: Workflow } | { refused: string } {
  if (workflow.prep) return { refused: PREP_WIRES };
  const step = workflow.nodes.find((s) => s.id === target);
  if (!step?.from || !(port in step.from)) return { refused: `"${port}" reads the run input of its own name, which the file doesn't write. Wire it to something else, or remove the input.` };
  const { [port]: wired, ...rest } = step.from;
  const ref = source && (source.source.startsWith(INPUT) ? source.source.slice(INPUT.length) : `${source.source}.${source.sourceHandle}`);
  const left = Array.isArray(wired) && ref ? wired.filter((f) => f !== ref) : [];
  const from = left.length > 0 ? { ...rest, [port]: left.length === 1 ? left[0]! : left } : rest;
  return { workflow: { ...workflow, nodes: workflow.nodes.map((s) => (s.id === target ? { ...s, from } : s)) } };
}

/** A name that isn't `taken`: `<id>`, then `<id>-2`, `-3`… */
const free = (id: string, taken: readonly string[]) => {
  let name = id;
  for (let n = 2; taken.includes(name); n++) name = `${id}-${n}`;
  return name;
};

/** The workflow with a step of `node` added, at `at` if told. It reads and is read by nothing yet, and `check` says what it still needs. */
export function addStep(workflow: Workflow, node: Pick<WorkflowNode, "id"> & { params?: Record<string, unknown> }, at?: { x: number; y: number }): { workflow: Workflow; id: string } {
  const id = free(node.id.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "step", workflow.nodes.map((s) => s.id));
  return { id, workflow: { ...workflow, nodes: [...workflow.nodes, { id, node: node.id, ...(node.params ? { params: node.params } : {}) }], ...(at ? { layout: { ...workflow.layout, [id]: at } } : {}) } };
}

/** What a Library row (a recording, `<folder>/<file>`) or a Workflows row drops: a Clips source pinned to the recording, or a Workflow node. */
export const clipsDrop = (recording: string) => ({ id: "clips", params: { recording } });
export const workflowDrop = (workflow: string) => ({ id: "workflow", params: { workflow } });

/** The workflow without a step, what read it left unwired and its place forgotten. */
export function removeStep(workflow: Workflow, id: string): Workflow {
  const { [id]: _place, ...layout } = workflow.layout ?? {};
  const nodes = workflow.nodes
    .filter((s) => s.id !== id)
    .map((s) => ({ ...s, ...(s.from ? { from: Object.fromEntries(Object.entries(s.from).flatMap(([port, f]) => { const left = ([] as string[]).concat(f).filter((r) => !r.startsWith(`${id}.`)); return left.length === 0 ? [] : [[port, left.length === 1 ? left[0]! : left]]; })) } : {}) }));
  return { ...workflow, nodes, layout };
}

export const moveStep = (workflow: Workflow, id: string, at: { x: number; y: number }): Workflow => ({ ...workflow, layout: { ...workflow.layout, [id]: at } });

const withParams = (step: WorkflowStep, params: Record<string, unknown>): WorkflowStep => {
  const { params: _old, ...rest } = step;
  return Object.keys(params).length > 0 ? { ...rest, params } : rest;
};

/** A param's value, pinned; `undefined` takes it out (the node's default stands). */
export function setParam(workflow: Workflow, stepId: string, name: string, value: unknown): Workflow {
  return {
    ...workflow,
    nodes: workflow.nodes.map((s) => {
      if (s.id !== stepId) return s;
      const { [name]: _gone, ...rest } = s.params ?? {};
      return withParams(s, value === undefined || value === "" ? rest : { ...rest, [name]: value });
    }),
  };
}

/** The params of a step left open, by the run input each reads: its `from` keys that aren't ports. */
export function askedOf(step: WorkflowStep, ports: StepPorts | undefined): Record<string, string> {
  // A param left open reads one run input, so its value is a string.
  return Object.fromEntries(Object.entries(step.from ?? {}).filter(([k]) => ports && !ports.takes.some((t) => t.name === k))) as Record<string, string>;
}

/** Leaves a param open to the run: `from: { <param>: "<run input>" }` and the input listed, of kind `text`, or `brand` for a brand kit. */
export function askParam(workflow: Workflow, stepId: string, param: string, kind: ValueKind): Workflow {
  const taken = workflow.inputs ?? {};
  const name = taken[param] === undefined || taken[param] === kind ? param : free(`${stepId}-${param}`, Object.keys(taken));
  const nodes = workflow.nodes.map((s) => {
    if (s.id !== stepId) return s;
    const { [param]: _pinned, ...rest } = s.params ?? {};
    return { ...withParams(s, rest), from: { ...s.from, [param]: name } };
  });
  return { ...workflow, nodes, inputs: { ...taken, [name]: kind } };
}

/** Pins a param again (its value is set after), and drops the input nothing else reads. */
export function pinParam(workflow: Workflow, stepId: string, param: string, ports: PortMap): Workflow {
  const name = ([] as string[]).concat(workflow.nodes.find((s) => s.id === stepId)?.from?.[param] ?? [])[0];
  const nodes = workflow.nodes.map((s): WorkflowStep => {
    if (s.id !== stepId || !s.from) return s;
    const { [param]: _open, ...from } = s.from;
    const { from: _from, ...rest } = s;
    return Object.keys(from).length > 0 ? { ...rest, from } : rest;
  });
  const next = { ...workflow, nodes };
  if (name === undefined) return next;
  // A port left out reads the input of its own name, so an input a step could still read that way stays.
  const used = nodes.some((s) => Object.values(s.from ?? {}).flat().includes(name) || ports[s.id]?.takes.some((t) => t.name === name && !(t.name in (s.from ?? {}))));
  if (used) return next;
  const { [name]: _dropped, ...inputs } = workflow.inputs ?? {};
  return { ...next, inputs: Object.keys(inputs).length > 0 ? inputs : undefined };
}

/** The id a copy of `id` is saved as: `<id>-copy`, then `-copy-2`… */
export const copyId = (id: string, taken: readonly string[]) => free(`${id}-copy`, taken);

/** An id for a blank workflow, free among `taken`. */
export const newId = (taken: readonly string[]) => free("new-workflow", taken);

/** The workflow the graph opens when no id is asked: the one last opened here if it still exists, else the first built-in template, else the first. */
export function landingWorkflow(workflows: readonly Workflow[], last: string | null): Workflow | undefined {
  return workflows.find((w) => w.id === last) ?? workflows.find((w) => w.builtin) ?? workflows[0];
}

/** What each tag is called on the page, in the order the list shows them (493). */
export const TAG_TITLE: Record<WorkflowTag, string> = { prep: "Prep", "line-up": "Line up", "find-moments": "Find moments", finish: "Finish", publish: "Publish", check: "Check" };

/** The workflows a person picks from (495): those the engine flags hidden (an old id kept for runs and workflows that name it) left out. */
export const pickable = <T extends Pick<Workflow, "hidden">>(workflows: readonly T[]): T[] => workflows.filter((w) => !w.hidden);

/** A workflow the owner made while testing (612): not a built-in, its id starting `zz-`, its name starting `test` or its about saying it is a test harness. The pickers leave it out; the Workflows list folds it under Tests. */
export const isTest = (w: Pick<Workflow, "id" | "name" | "builtin"> & { about?: string }): boolean => !w.builtin && (/^(zz-|test)/i.test(w.id) || /^test/i.test(w.name) || /^a test harness/i.test(w.about ?? ""));

/** The workflows grouped by tag in the page's order, empty groups left out; non-built-in store workflows first as "Yours", then built-ins and tagged configuration workflows by tag (645). Hidden ones are left out (495). */
export function workflowGroups<T extends Pick<Workflow, "id" | "name" | "tag" | "hidden" | "builtin" | "from" | "about">>(all: readonly T[]): { key: WorkflowTag | "yours"; title: string; list: T[] }[] {
  const workflows = pickable(all).filter((w) => !isTest(w));
  const tags = Object.keys(TAG_TITLE) as WorkflowTag[];
  const tagged = (w: T) => (w.builtin || w.from === "configuration") && Boolean(w.tag && tags.includes(w.tag));
  const yours = workflows.filter((w) => !tagged(w));
  const groups: { key: WorkflowTag | "yours"; title: string; list: T[] }[] = [
    { key: "yours", title: "Yours", list: yours },
    ...tags.map((tag) => ({ key: tag as WorkflowTag | "yours", title: TAG_TITLE[tag], list: workflows.filter((w) => tagged(w) && w.tag === tag) })),
  ];
  return groups.filter((g) => g.list.length > 0);
}

/**
 * A shipped workflow that posts to a YouTube account (756). It needs the owner's Google keys, so a comedian's lists leave it out until the
 * owner tools are on; one the owner saved themselves stays.
 */
export const postsToYouTube = (w: Pick<Workflow, "nodes" | "builtin" | "from">): boolean => Boolean(w.builtin || w.from === "configuration") && w.nodes.some((s) => s.node === "publish-youtube");

/** The groups with Yours first (the owner's own), then the built-ins by tag: the list and the Run picker read the same. */
export const yoursFirst = <G extends { key: string }>(groups: readonly G[]): G[] => [...groups.filter((g) => g.key === "yours"), ...groups.filter((g) => g.key !== "yours")];

/** The folders a project's footage is in come first (a folder's project is the one set, else its own name), then the rest. */
export function projectFirst<T extends { name: string; project?: string | null }>(folders: readonly T[], project: string | null): { mine: T[]; rest: T[] } {
  if (!project) return { mine: [], rest: [...folders] };
  const is = (f: T) => (f.project || f.name) === project;
  return { mine: folders.filter(is), rest: folders.filter((f) => !is(f)) };
}

/** Where a value leads, if anywhere: a composition in its studio, a render or the slides at their Exports entry. */
export interface Opens {
  href: string;
  label: string;
}

/** A composition's studio. */
const studioHref = (summary: CompositionSummary) => (summary.producers[0] ? compositionsHref(summary.producers[0], summary.name) : devlogsHref(summary.name));

export function opensValue(value: WorkflowValue, compositions: readonly CompositionSummary[]): Opens | null {
  if (value.kind === "composition" || value.kind === "approved") {
    const summary = compositions.find((c) => c.name === value.id);
    if (!summary) return null;
    return { label: value.id, href: studioHref(summary) };
  }
  // A cut is a range of its source (349): it opens the source's studio with the cut picked and its Export ready on it (415), else (a source not listed) the source's Cuts board.
  if (value.kind === "cut" && typeof value.data?.source === "string") {
    const summary = compositions.find((c) => c.name === value.data!.source);
    const label = String(value.data.name ?? value.id);
    return { label, href: summary ? `${studioHref(summary)}?${new URLSearchParams({ cut: value.id, export: "1" })}` : cutsHref(value.data.source) };
  }
  if (value.kind === "render" || value.kind === "stills") {
    const composition = value.data?.composition;
    const format = value.data?.format;
    // The export's id is `<composition>/<format>/<render>`; the value's id is the render's folder name.
    if (typeof composition !== "string") return { label: value.id, href: exportsHref() };
    return { label: value.id, href: exportsHref(typeof format === "string" ? `${composition}/${format}/${value.id}` : `${composition}/${value.id}`) };
  }
  return null;
}

/**
 * What an item opens: for one that made something, what it made; for one parked on a Review, the composition it asks about,
 * which the owner looks at before saying yes.
 */
export function opensOf(item: Pick<WorkflowItem, "state" | "parked" | "inputs" | "outputs">, compositions: readonly CompositionSummary[]): Opens[] {
  const values = item.state === "done" || item.state === "cached" ? item.outputs : item.state === "parked" && item.parked === "review" ? item.inputs : undefined;
  return Object.values(values ?? {})
    .flat()
    .flatMap((v) => opensValue(v, compositions) ?? []);
}

/** The composition an item is about (the short it made, or the Review waits on), or the one a render or slides were made of. */
export function subjectOf(item: Pick<WorkflowItem, "inputs" | "outputs">): string | null {
  for (const values of [item.outputs, item.inputs])
    for (const v of Object.values(values ?? {}).flat()) {
      if (v.kind === "composition" || v.kind === "approved") return v.id;
      if (v.kind === "cut" && typeof v.data?.source === "string") return v.data.source;
      if ((v.kind === "render" || v.kind === "stills") && typeof v.data?.composition === "string") return v.data.composition;
    }
  return null;
}

/** What a folded row's state is: the one that needs a look first (a failure, a wait, a step still going), else done. */
const FOLD_ORDER: WorkflowItemState[] = ["failed", "parked", "running", "queued", "planned", "done", "cached", "skipped"];

/** An item, or the items that went on one composition, as one row of the run panel: named by what they made, with the step they are at. */
export interface RunRow {
  id: string;
  name: string;
  /** The item that stands for the row's state, and all of its items in order. */
  item: WorkflowItem;
  items: WorkflowItem[];
  /** The step the row is at: the one that waits, fails or goes, else the last that ran. */
  step: string;
}

/**
 * A run's items as rows: the items of one composition (a short's cut, hook, look, format, review and render) are one row named by it, at its current step;
 * the rest keep a row each, named by their step and lineage.
 */
export function rowsOf(items: readonly WorkflowItem[], keyWord: (item: WorkflowItem) => string): RunRow[] {
  const rows: RunRow[] = [];
  const by = new Map<string, RunRow>();
  for (const item of items) {
    const subject = subjectOf(item);
    const found = subject === null ? undefined : by.get(subject);
    if (found) {
      found.items.push(item);
      continue;
    }
    const row: RunRow = { id: item.id, name: subject ?? keyWord(item), item, items: [item], step: "" };
    rows.push(row);
    if (subject !== null) by.set(subject, row);
  }
  for (const row of rows) {
    // `items` come parked first and the rest in order, so the first of the most pressing state is the one to show.
    const first = (state: WorkflowItemState) => row.items.find((i) => i.state === state);
    const pressing = FOLD_ORDER.find((s) => first(s))!;
    row.item = first(pressing)!;
    row.step = (pressing === "done" || pressing === "cached" ? row.items.at(-1)! : row.item).node.replace(/^.*\//, "");
  }
  return rows;
}

/** What the screens call a node: its own `name`, the engine's (559); the id stays what saved workflows say (`cut-bits` is Mark cuts, 349). A node the registry lacks shows its id. */
export const paletteName = (node: Pick<WorkflowNode, "name"> | undefined, id: string): string => node?.name ?? id;

/**
 * The palette's Steps: every node the engine doesn't flag `hidden` (494: glue the run adds, old names kept for saved workflows, prep's parts), one job each.
 * `prepParts` are the flagged prep modules, apart: no Steps row, for a Prep workflow to list inside itself (501).
 */
export function paletteNodes(nodes: readonly WorkflowNode[]): { rows: WorkflowNode[]; prepParts: WorkflowNode[] } {
  return { rows: nodes.filter((n) => !n.hidden), prepParts: nodes.filter((n) => n.prepPart) };
}

/** What a Prep workflow's draft is, for "changed?": its steps' ids, nodes and params (its places are dagre's every time and its wires prep's). */
export const prepShape = (w: Pick<Workflow, "nodes">) => JSON.stringify(w.nodes.map((n) => [n.id, n.node, n.params ?? {}]));

/** The workflow a Run or Plan of a Prep workflow is: the one `prep` step that runs its recipe, as the engine hands the conductor (500). Any other workflow is itself. */
export function runnableOf(w: Workflow): Workflow {
  if (!w.prep) return w;
  const { prep, ...rest } = w;
  return { ...rest, nodes: [{ id: "prep", node: "prep", params: { recipe: prep.recipe } }] };
}

/** The kinds in the order the palette lists them, each with the word and the badge the wireframe shows, and the theme colour it takes (`--chart-*`: Claude's violet, the owner's amber, the files' green; native is plain). */
export const KINDS: { kind: NodeKind; label: string; badge: string; colour: string }[] = [
  { kind: "native", label: "Native", badge: "HomeStudio", colour: "var(--muted-foreground)" },
  { kind: "prompt", label: "Prompt", badge: "Claude", colour: "var(--chart-5)" },
  { kind: "gate", label: "Gate", badge: "You", colour: "var(--chart-1)" },
  { kind: "output", label: "Output", badge: "Out", colour: "var(--chart-4)" },
];

/** The palette's rows by kind, empty kinds left out, and last the nodes of none (the Workflow node). */
export function kindGroups(rows: readonly WorkflowNode[]): { key: string; label: string; kind: NodeKind | null; nodes: WorkflowNode[] }[] {
  const groups = [...KINDS.map((k) => ({ key: k.kind as string, label: k.label, kind: k.kind as NodeKind | null, nodes: rows.filter((n) => n.kind === k.kind) })), { key: "workflow", label: "workflow", kind: null, nodes: rows.filter((n) => n.kind === null) }];
  return groups.filter((g) => g.nodes.length > 0);
}

/** The page of a copy opened on the step the owner was reading (`step`) and, where cheap, the field they touched (`field`). */
export function copyHref(id: string, step?: string | null, field?: string | null, project?: string | null): string {
  const q = new URLSearchParams();
  if (step) q.set("step", step);
  if (step && field) q.set("field", field);
  if (project) q.set("project", project);
  return workflowsHref(id) + (q.size > 0 ? `?${q}` : "");
}

/** What the built-in's strip says: calm, or (after a click or a key in a field, or a + on a palette row) the offer to edit a copy, naming what was touched. */
export type Touched = { what: "field" | "add"; field?: string };
export function builtinNote(touched: Touched | null, step: string | null): string {
  if (!touched) return "Built-in templates stay as they ship. Edit a copy to change a prompt, a field or the steps.";
  if (touched.what === "add") return "A built-in can't take new steps. Edit a copy to add one: the copy opens here with the step still picked.";
  return `This step belongs to a built-in${touched.field ? ` (${touched.field})` : ""}. Edit a copy to change it: the copy opens on ${step ? "this same step" : "the same page"}.`;
}

/** A node's or workflow's about as one sentence and the rest (for "More"); a first sentence over `LONG` characters is cut at its first `: ` or `; ` instead. */
const LONG = 180;
export function aboutParts(about: string): { first: string; more: string } {
  const text = about.trim();
  const end = text.search(/[.!?](?=\s+[A-Z`"(\[]|$)/);
  let first = end < 0 ? text : text.slice(0, end + 1);
  let more = end < 0 ? "" : text.slice(end + 1).trim();
  if (first.length > LONG) {
    const cut = first.search(/[:;]\s/);
    if (cut > 30) {
      more = `${first.slice(cut + 1).trim().replace(/^[a-z]/, (c) => c.toUpperCase())} ${more}`.trim();
      first = `${first.slice(0, cut)}.`;
    }
  }
  return { first, more };
}

/** A node's first sentence with ticket references in brackets such as ` (441)` stripped (570). */
export function plainAbout(about: string): string {
  return aboutParts(about).first.replace(/\s*\([^()]*(?:\b\d{3,4}\b|ADR)[^()]*\)/g, "").replace(/`/g, "");
}

/** A param is JSON when it is an object or a list (or says no type): the inspector keeps those under Advanced. */
export const isJsonParam = (schema: { type?: string; enum?: unknown[] }): boolean => !schema.enum && !["string", "boolean", "integer", "number"].includes(schema.type ?? "");

/** The `{names}` a prompt text holds, once each, in order. */
export const placeholdersOf = (prompt: string): string[] => [...new Set([...prompt.matchAll(/\{([A-Za-z_][\w.]*)\}/g)].map((m) => m[1]!))];

const PARAM_OF = (name: string) => `the ${name} param`;
/** What each `{name}` becomes in a Prompt node's text, as the node's run fills it (pick-units' `vars`, check-reads-alone's `{units}`). ponytail: written here, not served: the engine has no list of them, and these are two nodes'. */
const BECOMES: Record<string, Record<string, string>> = {
  "pick-units": {
    lines: "the recording's words, each written id:word",
    units: "the segments offered: id, title, start, end, stands alone, score",
    count: PARAM_OF("count"),
    each: "with group_by, the words for each of its groups; else nothing",
    scope: "that group's own segments with group_by, else the recording",
    group_column: "with group_by, the group's column in the segment list; else nothing",
    long: "a note about a segment longer than max_s, when one is offered",
    marks: "one line per mark: its name and what it says (the words below)",
    answer: "the JSON shape Claude answers in, from the marks",
    min_s: PARAM_OF("min_s"),
    max_s: PARAM_OF("max_s"),
    tail_s: PARAM_OF("tail_s"),
    back_s: "60: how many seconds before its segment a unit may start",
    cap_s: "the longest a whole unit may run: 150, or max_s if more",
    instructions: "the instructions param, a per-run steer; empty when none",
  },
  "check-reads-alone": { units: "each unit's own words, and the words said just before it" },
};
/** Claude calls a Prompt node makes per run (from its run's own comments). */
const CALLS: Record<string, string> = { "pick-units": "1 (one prompt, whatever the number of groups)", "check-reads-alone": "up to 2 (the check, then a re-check of the units it moved)" };

/** The placeholders a Prompt step's text holds, each with what it becomes ("filled in by the node" for a node whose names aren't known here; a name the node doesn't fill says so). */
export function placeholderRows(nodeId: string, prompt: string): { name: string; becomes: string; unknown: boolean }[] {
  const known = BECOMES[nodeId];
  return placeholdersOf(prompt).map((name) => {
    if (!known) return { name, becomes: "filled in by the node", unknown: false };
    return known[name] ? { name, becomes: known[name]!, unknown: false } : { name, becomes: "nothing: the node fills no such name, so the step fails", unknown: true };
  });
}
export const callsOf = (nodeId: string): string | undefined => CALLS[nodeId];

/** The preset's words as a small table: each mark's name and the line that says what it is, then the curve's closing peak. */
export function wordRows(marks: unknown, curve: unknown): { name: string; says: string }[] {
  const rows = Array.isArray(marks) ? marks.flatMap((m) => (m && typeof m === "object" && typeof (m as { name?: unknown }).name === "string" ? [{ name: (m as { name: string }).name, says: String((m as { says?: unknown }).says ?? "") }] : [])) : [];
  const peak = curve && typeof curve === "object" ? (curve as { mark?: unknown }).mark : undefined;
  return typeof peak === "string" ? [...rows, { name: peak, says: "the peak that closes the unit (the curve)" }] : rows;
}
