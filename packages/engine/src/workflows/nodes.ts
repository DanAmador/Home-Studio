import type { FastifyInstance } from "fastify";
import type { NodeKind, NodePort, NodesAnswer, StepNeeds, ValueKind, WorkflowNode } from "@homestudio/contract/api";
import type { PrepModuleManifest } from "@homestudio/contract/prep";
import type { TurnAnswer } from "../agent/session";
import type { PrepCatalog } from "../prep/catalog";
import { type Machine, stepRunsHere, thisMachine } from "../prep/machine";
import { activeConfiguration, offersStep } from "../configuration";
import { CONNECTOR_IDS, type ConnectorId } from "./connectors/types";
import { BUILTINS } from "./nodes/builtins";
import { PREP_WORDS } from "./nodes/prep-words";

/**
 * The node registry (workflows map, tickets 247, 251): each step a workflow can run, with what it takes and makes and
 * how it is called. The built-ins (`nodes/builtins.ts`) call the engine's own MCP tools through its operations registry,
 * the path Claude's tools take, so a node can't drift from its route; a prep module is a node from its manifest.
 * Nothing here runs a workflow: no queueing, no waiting on a job (the conductor, 252).
 */

export type { ValueKind };
export type Port = NodePort;

/** One value an item carries: a recording's `<folder>/<file>`, a composition's name, a bit's segment id; `data` is what the next node needs of where it came from. */
export interface Ref {
  kind: ValueKind;
  id: string;
  data?: Record<string, unknown>;
}
export type Inputs = Record<string, Ref | Ref[]>;
/** The run and item a node is called for, and the workflow the run runs (349: what a re-run of it replaces). */
export interface At {
  run: string;
  item: string;
  workflow?: string;
}
/** Calls an MCP tool and answers its body: for a node that has to read something to say what it made. */
export type CallTool = (tool: string, args: Record<string, unknown>) => Promise<unknown>;

/** One Claude turn on the agent sessions: the prompt and the JSON Schema its answer must fit. */
export type Ask = (prompt: string, schema: object) => Promise<TurnAnswer>;
/** What a node that runs itself is given: the tools, Claude (null when the engine has no agent configured), and a library recording's file on this machine. */
export interface RunContext {
  call: CallTool;
  ask: Ask | null;
  /** The file a recording's bytes are in, from its `<folder>/<file>`: its own, or its original when linked; throws when there is none. */
  file(recording: string): Promise<string>;
  /** The ffmpeg the engine runs (its config's); left out by a caller with none (a test), the one `hostMedia` finds. */
  ffmpeg?: string;
}

export interface NodeEntry extends Omit<WorkflowNode, "kind" | "name" | "summary" | "stage">, Partial<Pick<WorkflowNode, "name" | "summary" | "stage">> {
  /** Overrides the kind the registry derives (`kindOf`); null is the Workflow node's. */
  kind?: NodeKind | null;
  /** Whether a step with these params is never reused though the node caches (render: a draft is of the cut as it is now, and a cut carries no head to say it changed). */
  uncached?(params: Record<string, unknown>): boolean;
  /** What a step of this node can't be given (render: a delivery needs a Review before it), from the params it names and the takes wired (`open`: params left to the run input); null when it's fine. `check` reports it, so a workflow that couldn't run is refused before it starts. */
  refuses?(params: Record<string, unknown>, wired: string[], open: string[]): string | null;
  /** A user-made workflow step (644): expands to that saved workflow during check and flatten. */
  workflow?: { id: string; preset?: string };
  /** The outside service its tool acts on (gig-stress-test 354): an item of it left mid-call by a stopped engine fails and is never called again, since what it did there can't be taken back. ponytail: served by `GET /api/nodes` as it is; the contract's `WorkflowNode` says it after 348 lands. */
  connector?: ConnectorId;
  /** The tool's arguments from the item's inputs and the node's params (defaults applied by whoever runs it, though each also falls back to its own), and `at`, the run and item it is for when a run calls it (what a cut records it was cut by). Throws when they can't be made; null means nothing to do for this item: the tool is not called and `outputs` takes no answer. */
  args(inputs: Inputs, params: Record<string, unknown>, at?: At): Record<string, unknown> | null;
  /** The tool for this item when it isn't `tool` (349: a cut's render is `render_cut`, a composition's `render`); declared by a route as `tool` is. */
  toolFor?(inputs: Inputs): string;
  /** What a node needs done before its tool is called (the carousel's stills format; the format node's whole work, its args null); a refusal fails the item. */
  before?(inputs: Inputs, params: Record<string, unknown>, call: CallTool): Promise<void>;
  /** What the item made, by port, from the tool's answer, or its lane job's outcome once it ended. */
  outputs(answer: unknown, inputs: Inputs, call: CallTool): Inputs | Promise<Inputs>;
  /** A gate that parks its item for the owner only when this says so (Review sync: some clip unsure); otherwise it passes, done, with what `outputs` makes of the inputs. */
  parks?(inputs: Inputs, params: Record<string, unknown>): boolean;
  /** A node with no tool does its own work (the Claude node, 253): the conductor calls this on its lane in place of a tool, and what it answers is the item's outputs. */
  run?(inputs: Inputs, params: Record<string, unknown>, ctx: RunContext): Promise<Inputs>;
  /** What else the answer of a cached node depends on, read now (a resolved prompt, say): it joins the cache key. Throws when it can't be read, and the node is then not cached. */
  reads?(inputs: Inputs, params: Record<string, unknown>, call: CallTool): Promise<unknown>;
}

/** A built-in step: its name, summary and stage are written beside its run, so the screens read them from the registry (559). */
export type StepDef = NodeEntry & Pick<WorkflowNode, "name" | "summary" | "stage">;

/** An output into an input of the same kind; a list into a single input fans out, one item each. */
export const connects = (out: Port, into: Port): boolean => out.kind === into.kind;

// A prep module's take or make: the media itself is a recording; anything else it reads or writes is a track of it.
const portOf = (p: { name: string; kind: string; format?: string }): Port => ({ name: p.name, kind: p.kind === "recording" ? "recording" : "tracks", description: p.format ? `${p.kind}, ${p.format}` : p.kind });
const inRecipe = (): never => {
  throw new Error("A prep module runs inside a prep recipe (the prep node), not on its own.");
};

/** A manifest's `requires` as a step's `needs`. */
const needsOf = (m: PrepModuleManifest): StepNeeds | undefined => {
  const r = m.requires ?? {};
  const needs: StepNeeds = { ...(r.os ? { os: r.os } : {}), ...(r.gpu ? { gpu: r.gpu } : {}), ...(r.binaries?.length ? { programs: r.binaries } : {}) };
  return Object.keys(needs).length > 0 ? needs : undefined;
};

/** The prep capabilities whose module makes a track a step reads (`people` needs the boxes and the tracker). */
const TRACK_CAPABILITIES: Record<string, string[]> = { people: ["people-boxes", "people"], speaking: ["speaking"], "audio-events": ["audio-events"], pose: ["pose"] };

/** ponytail: listed for the palette only; the prep tool runs a recipe's steps, not one module, so the module's lane is the analyser and its tool null. */
function moduleNode(m: PrepModuleManifest): StepDef {
  const words = PREP_WORDS[m.id];
  return { id: m.id, name: words?.name ?? m.name, summary: words?.summary ?? m.about ?? m.name, stage: "read", version: m.version, about: m.about ?? m.name, takes: m.takes.map(portOf), makes: m.makes.map(portOf), params: m.params, lane: "analyser", tool: null, cache: true, needs: needsOf(m), family: "analyse", hidden: true, prepPart: true, args: inRecipe, outputs: inRecipe };
}

/** A listed node: its kind is always made. */
export type ListedNode = NodeEntry & Pick<WorkflowNode, "kind">;

/** The first sentence of an about, for a node written without a summary (a test's). */
const plainFirst = (about: string): string => about.trim().match(/^.*?[.!?](?=\s+[A-Z`"(\[]|$)/s)?.[0] ?? about;

/** A node's kind: a gate or an output by its family, Claude's (a `prompt` param or the agent lane) a prompt, the rest native; the Workflow node has none. */
export function kindOf(n: NodeEntry): NodeKind | null {
  if (n.kind !== undefined) return n.kind;
  if (n.family === null) return null;
  if (n.family === "gate") return "gate";
  if (n.family === "out") return "output";
  return n.lane === "agent" || "prompt" in ((n.params.properties ?? {}) as object) ? "prompt" : "native";
}

/** The built-in nodes (Cameras and Prepped, 429, with them). */
export const NODES: NodeEntry[] = BUILTINS;

/** Finds a node by its id, or by one of its old `was` ids (560). Exact ids win over `was`. */
export function findNode<N extends Pick<NodeEntry, "id" | "was">>(nodes: readonly N[], id: string): N | undefined {
  return nodes.find((n) => n.id === id) ?? nodes.find((n) => n.was?.includes(id));
}

/**
 * Every node: the built-ins, then the prep modules the catalog has now (a rescan changes them). Throws when a
 * built-in names a tool that no route declares, so a renamed tool fails the engine's start and not a workflow's run.
 */
export function nodeRegistry(
  tools: { name: string }[],
  catalog: Pick<PrepCatalog, "entries">,
  builtins: NodeEntry[] = NODES,
): { list(): (ListedNode & StepDef)[]; byId(id: string): (ListedNode & StepDef) | undefined } {
  const known = new Set(tools.map((t) => t.name));
  for (const node of builtins) if (node.tool !== null && !known.has(node.tool)) throw new Error(`The node "${node.id}" calls the tool "${node.tool}", which no route declares.`);
  for (const node of builtins) if (node.connector !== undefined && !CONNECTOR_IDS.includes(node.connector)) throw new Error(`The node "${node.id}" acts on the connector "${node.connector}", which the engine hasn't.`);
  const list = () => {
    const cfg = activeConfiguration();
    const seen = new Set<string>();
    const combined = [
      ...builtins.filter((n) => offersStep(cfg, n.id)),
      ...cfg.ownSteps,
      ...catalog.entries().flatMap((e) => (e.manifest ? [moduleNode(e.manifest)] : [])),
    ];
    const comedy = offersStep(cfg, "check-joke");
    return combined
      .filter((n) => (seen.has(n.id) ? false : (seen.add(n.id), true)))
      .map((n) => ({
        ...n,
        name: n.name ?? n.id,
        summary: n.summary ?? plainFirst(n.about),
        about: !comedy && n.id === "check-reads-alone" ? n.about.replace(/Crowd work \(the comic and someone in the room\)/g, "A direct exchange with someone in the room") : n.about,
        stage: n.stage ?? "glue",
        kind: kindOf(n),
      }));
  };
  return { list, byId: (id) => findNode(list(), id) };
}

/** Each node with whether this machine runs it, and the tracks it reads that nothing here makes (561): what the screens grey by and `check` reports. */
export async function stampNodes<N extends NodeEntry>(list: N[], catalog: Pick<PrepCatalog, "entries">, machine: Machine = thisMachine()): Promise<N[]> {
  const entries = catalog.entries();
  // Body pose is read inside the carousel's own step, on the Mac only: no prep module makes it.
  const made = (track: string) => track === "pose" ? machine.platform === "darwin" : (TRACK_CAPABILITIES[track] ?? [track]).every((c) => entries.some((e) => e.manifest?.capability === c && e.runs?.ok));
  return Promise.all(list.map(async (n) => {
    const lacks = (n.needs?.tracks ?? []).filter((t) => !made(t));
    return { ...n, runs: n.runs ?? (await stepRunsHere(n.needs, machine)), ...(lacks.length > 0 ? { lacks } : {}) };
  }));
}

/** `GET /api/nodes`, and the `nodes` tool: every node without its functions. Registered after every route that declares a tool, which the check reads. */
export function registerNodes(app: FastifyInstance, tools: { name: string }[], catalog: Pick<PrepCatalog, "entries">, machine: Machine = thisMachine()): void {
  const registry = nodeRegistry(tools, catalog);
  app.get("/api/nodes", { config: { tool: { name: "nodes", set: "runs", title: "Workflow nodes", description: "The steps a workflow is made of: each node's id, what it takes and makes (by kind of value), its params as a JSON Schema with defaults, the lane it runs on and the tool that does it. A prep module is a node too.", effect: "read" } } }, async (): Promise<NodesAnswer> => ({
    nodes: (await stampNodes(registry.list(), catalog, machine)).map(({ args: _args, outputs: _outputs, run: _run, reads: _reads, refuses: _refuses, uncached: _uncached, workflow: _workflow, ...node }) => node),
  }));
}
