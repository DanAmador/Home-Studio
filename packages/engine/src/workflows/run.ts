import { createHash } from "node:crypto";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js";
import type { PrepRecipe } from "@homestudio/contract/prep";
import { type FormQuestion, stillFinding, stretchOf, type Workflow, type WorkflowItem, type WorkflowRun, type WorkflowRunState, type WorkflowRunSummary, type WorkflowStep, withPreset } from "@homestudio/contract/api";
import { canonical } from "../prep/runner";
import { connects, type Inputs, type NodeEntry, type Port, type Ref } from "./nodes";
import { CHECK_CALLS } from "./nodes/check-reads-alone";
import { NOT_IN_A_TRY, TRY_SKIPS } from "./try";

/**
 * A workflow's run, the pure part (workflows map, ticket 248): what items a run has (`plan`, `grow`: one per step and
 * lineage, one per element where a list feeds a single input) and which can move now (`next`). Nothing here calls a
 * tool, reads the store or waits on a job: the conductor does (conductor.ts).
 */

export type { Workflow, WorkflowStep as Step };
export type Run = WorkflowRun;
export type Item = WorkflowItem;

/** The key of the run's own items, the ones no list was fanned out for. */
export const ROOT = "run";
/** Claude calls a run makes before it parks the next one (261). */
export const CLAUDE_CAP = 40;
/** The node of a step that holds a saved workflow (270): its param `workflow` names it. */
export const WORKFLOW = "workflow";
/** A saved workflow by id, undefined when none is saved: what a step holding one names. */
export type Saved = (id: string) => Workflow | undefined;
/** What a step names, by id: the saved workflows (270) and the prep recipes, which give a step of the generic nodes its ports (284). A reader left out names none, and its step keeps the node's own ports. */
export interface Named {
  workflow?: Saved;
  prep?: (id: string) => PrepRecipe | undefined;
}
/** What a step takes and makes, as `check` resolved them. */
export interface Ports {
  takes: Port[];
  makes: Port[];
}
const STEP_ID = /^[a-z0-9][a-z0-9-]*$/;

const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addFormat("path", true);
const validators = new WeakMap<object, ValidateFunction>();
/** What a step's params get wrong of the node's JSON Schema, each with its path (`nodes[2].params.count: must be <= 12.`). A param the node hasn't is `check`'s own finding. */
function paramProblems(at: string, node: NodeEntry, params: Record<string, unknown>, open: string[] = []): string[] {
  let validate = validators.get(node.params);
  if (!validate) validators.set(node.params, (validate = ajv.compile(structuredClone(node.params))));
  if (validate(params)) return [];
  // A param left open is asked at Run, so its being missing here is not a problem.
  return (validate.errors ?? []).filter((e) => e.keyword !== "additionalProperties" && !(e.keyword === "required" && open.includes((e.params as { missingProperty: string }).missingProperty))).map((e) => {
    const where = e.keyword === "required" ? `.${(e.params as { missingProperty: string }).missingProperty}` : e.instancePath.replace(/\/(\d+)(?=\/|$)/g, "[$1]").replace(/\//g, ".");
    return `${at}.params${where}: ${e.keyword === "required" ? "the node needs it" : e.message}.`;
  });
}

export const sha256 = (v: unknown): string => createHash("sha256").update(canonical(v)).digest("hex");
const ok = (i: Item) => i.state === "done" || i.state === "cached";
const ended = (i: Item) => ok(i) || i.state === "failed" || i.state === "skipped";

/** Where a step's input comes from: `<step>.<port>` of a step above it, or a run input. */
type Source = { step: string; port: string } | { input: string };
/** What a port reads, as written: one reference, or several (a list port collects them). */
const fromOf = (step: WorkflowStep, port: string): string[] => {
  const refs = ([] as string[]).concat(step.from?.[port] ?? port);
  return refs.length > 0 ? refs : [port];
};
/**
 * The takes of a step that are read: an optional one nothing is wired to (no `from`) is left alone, not read from the run input of its
 * name; but a step that wires nothing reads each take by its name where `inputs` has one of that name (349: Review, Look, Format and
 * Start at the hook take a composition or a cut, each optional, and a step written `{ node: "format" }` still reads `composition`).
 */
export const wired = (step: WorkflowStep, takes: Port[], inputs?: object): Port[] => {
  const bare = Object.keys(step.from ?? {}).length === 0;
  return takes.filter((t) => !t.optional || step.from?.[t.name] !== undefined || (bare && !!inputs && t.name in inputs));
};
function sourcesOf(step: WorkflowStep, port: string, startedFrom?: string): Source[] {
  if (step.id === startedFrom) return [{ input: port }];
  return fromOf(step, port).map((from) => {
    const dot = from.indexOf(".");
    return dot < 0 ? { input: from } : { step: from.slice(0, dot), port: from.slice(dot + 1) };
  });
}
const sourceOf = (step: WorkflowStep, port: string, startedFrom?: string): Source => sourcesOf(step, port, startedFrom)[0]!;

function nodeMap(nodes: NodeEntry[]): Map<string, NodeEntry> {
  const byId = new Map<string, NodeEntry>();
  for (const n of nodes) for (const old of n.was ?? []) if (!byId.has(old)) byId.set(old, n);
  for (const n of nodes) byId.set(n.id, n);
  return byId;
}

function registry(nodes: NodeEntry[]): (id: string) => NodeEntry {
  const byId = nodeMap(nodes);
  return (id) => {
    const node = byId.get(id);
    if (!node) throw new Error(`No node "${id}".`);
    return node;
  };
}

/** The workflow a `workflow` step holds, with its `preset` applied when given; `{ param, message }` when missing or unknown. */
const workflowStepFor = (step: WorkflowStep, node: NodeEntry): WorkflowStep =>
  node.workflow
    ? { ...step, params: { workflow: node.workflow.id, ...(node.workflow.preset ? { preset: node.workflow.preset } : {}), ...(step.params ?? {}) } }
    : step;
const isWorkflowNode = (node: NodeEntry): boolean => node.id === WORKFLOW || Boolean(node.workflow);

function heldOf(step: WorkflowStep, saved: Saved): { id: string; workflow: Workflow } | { param: "workflow" | "preset"; message: string } | null {
  if (typeof step.params?.workflow !== "string") return null;
  const id = step.params.workflow;
  const raw = saved(id);
  if (!raw) return { param: "workflow", message: `no saved workflow "${id}".` };
  const preset = typeof step.params?.preset === "string" && step.params.preset !== "" ? step.params.preset : undefined;
  const workflow = withPreset(raw, preset);
  if (!workflow) {
    const has = raw.presets?.length ? `: it has ${raw.presets.map((p) => p.id).join(", ")}` : "";
    return { param: "preset", message: `"${id}" has no preset "${preset}"${has}.` };
  }
  return { id, workflow };
}

/** The path by which holding `id` comes back to a workflow on `through` (the ones holding it), or null when it doesn't. */
function cycle(id: string, saved: Saved, through: string[], preset?: string): string[] | null {
  if (through.includes(id)) return [id];
  const raw = saved(id);
  const steps = (preset && raw ? withPreset(raw, preset) : raw)?.nodes;
  for (const s of Array.isArray(steps) ? steps : []) {
    const held = s.node === WORKFLOW ? s.params?.workflow : undefined;
    const p = s.node === WORKFLOW && typeof s.params?.preset === "string" && s.params.preset !== "" ? s.params.preset : undefined;
    const rest = typeof held === "string" ? cycle(held, saved, [...through, id], p) : null;
    if (rest) return [id, ...rest];
  }
  return null;
}

type PortError = { param: "recipe" | "workflow" | "preset"; message: string };

/** The ports of a step of the generic nodes, from what it names; the node's own for any other, or for a name no reader is given for. */
function portsOf(step: WorkflowStep, node: NodeEntry, nodes: NodeEntry[], named: Named, through: string[]): Ports | PortError {
  const own = { takes: node.takes, makes: node.makes };
  if (node.id === "prep" && typeof step.params?.recipe === "string" && named.prep) {
    const recipe = named.prep(step.params.recipe);
    if (!recipe) return { param: "recipe", message: `no prep "${step.params.recipe}".` };
    // The bits are the recipe's `sections` step's.
    return recipe.steps.some((s) => s.capability === "sections") ? own : { takes: node.takes, makes: node.makes.filter((m) => m.kind !== "bit") };
  }
  if (!isWorkflowNode(node) || (node.id === WORKFLOW && typeof step.params?.workflow !== "string")) return own;
  const wfStep = workflowStepFor(step, node);
  const saved = named.workflow ?? (() => undefined);
  const id = String(wfStep.params!.workflow);
  const preset = typeof wfStep.params?.preset === "string" && wfStep.params.preset !== "" ? wfStep.params.preset : undefined;
  const loop = cycle(id, saved, through, preset);
  if (loop) return { param: "workflow", message: `holds "${loop.at(-1)}" again through ${loop.join(" → ")}.` };
  const got = heldOf(wfStep, saved);
  if (!got) return own;
  if ("message" in got) return got;
  const held = got.workflow;
  const inner = check(held, nodes, named, [...through, id]).problems;
  if (inner.length > 0) return { param: "workflow", message: `"${id}" doesn't run: ${inner.join(" ")}` };
  const flat = flatten(held, nodes, named);
  const makes = openOutputs(flat, nodes, named);
  const twice = makes.find((m, i) => makes.findIndex((n) => n.port.name === m.port.name) < i);
  if (twice) return { param: "workflow", message: `"${id}" leaves two "${twice.port.name}" outputs open; read one of them inside it.` };
  const nodeOf = registry(nodes);
  // An input is a list when a step that reads it takes a list.
  const lists = (name: string) => flat.nodes.some((s) => nodeOf(s.node).takes.some((t) => t.list && fromOf(s, t.name).includes(name)));
  const asked = inputsAsked(flat, nodes);
  // An input is optional when every take that reads it is (295).
  const optional = (name: string) => {
    const reads = flat.nodes.flatMap((s) => nodeOf(s.node).takes.filter((t) => fromOf(s, t.name).includes(name) && wired(s, [t], flat.inputs).length > 0));
    return (reads.length > 0 && reads.every((t) => t.optional)) || asked.has(name);
  };
  return {
    takes: Object.entries(held.inputs ?? {}).map(([name, kind]) => ({ name, kind, ...(lists(name) ? { list: true as const } : {}), ...(optional(name) ? { optional: true as const } : {}), description: `The input "${name}" of "${id}".` })),
    makes: makes.map((m) => m.port),
  };
}

/** The outputs of a flat workflow that none of its steps reads, each with the `<step>.<port>` that makes it. */
function openOutputs(flat: Workflow, nodes: NodeEntry[], named: Named): { port: Port; at: string }[] {
  const node = registry(nodes);
  const read = new Set(flat.nodes.flatMap((s) => Object.values(s.from ?? {}).flat()));
  return flat.nodes.flatMap((s) => {
    const ports = portsOf(s, node(s.node), nodes, named, []);
    // A step that passes on what it was given (a composition or a cut, 349) makes nothing on the port of a take left unwired.
    const unwired = new Set(node(s.node).takes.filter((t) => t.optional && wired(s, [t], flat.inputs).length === 0).map((t) => t.name));
    return ("message" in ports ? node(s.node).makes : ports.makes).filter((m) => !read.has(`${s.id}.${m.name}`) && !(unwired.has(m.name) && node(s.node).makes.some((n) => n.name === m.name))).map((port) => ({ port, at: `${s.id}.${port.name}` }));
  });
}

/**
 * What is wrong with a workflow, each with its path (`nodes[2].from.bit`): an unknown node, a `from` that names no
 * step above or no input, kinds that don't connect, a param the node hasn't or one out of its schema (or a required one
 * left out), a recipe or a held workflow that isn't there, a held workflow that doesn't run or holds a workflow it is held
 * by. `problems` is empty when it can run; `ports` is each step's takes and makes as resolved (284), what the editor draws.
 * `named` answers what a step names (270, 284); `through` is who holds this one, itself last.
 */
export function check(workflow: Workflow, nodes: NodeEntry[], named: Named = {}, through: string[] = [workflow.id]): { problems: string[]; ports: Record<string, Ports>; notes: string[] } {
  const ports: Record<string, Ports> = {};
  const problems: string[] = [];
  const notes: string[] = [];
  const byId = nodeMap(nodes);
  if (!Array.isArray(workflow.nodes)) return { problems: ["nodes: a workflow is a list of nodes."], ports, notes };
  // The workflow checked is the one a step names by its id, saved or not.
  const mine: Named = { ...named, workflow: (id) => (id === workflow.id ? workflow : named.workflow?.(id)) };
  const above = new Map<string, NodeEntry>();
  workflow.nodes.forEach((step, i) => {
    const at = `nodes[${i}]`;
    if (typeof step.id !== "string" || !STEP_ID.test(step.id)) problems.push(`${at}.id: "${step.id}" isn't an id (lower case, digits and dashes).`);
    else if (above.has(step.id)) problems.push(`${at}.id: "${step.id}" is used twice.`);
    let node = byId.get(step.node);
    if (!node) {
      problems.push(`${at}.node: no node "${step.node}".`);
      return;
    }
    // What this machine can't do (561), where the nodes were stamped with it (the check route): a step it can't run without fallback is a problem, a step with a fallback (`without`) or missing track is a note.
    if (node.runs && !node.runs.ok) {
      if (node.needs?.without) notes.push(`${at}: "${node.name ?? node.id}" can't run on this machine (${node.runs.why}), so ${node.needs.without}.`);
      else problems.push(`${at}: "${node.name ?? node.id}" can't run on this machine: ${node.runs.why}.`);
    } else if (node.lacks?.length && (!node.needs?.ifParam || step.params?.[node.needs.ifParam] !== undefined)) notes.push(`${at}: "${node.name ?? node.id}" has no ${node.lacks.join(" or ")} track here, so ${node.needs?.without ?? "it goes without"}.`);
    const resolved = portsOf(step, node, nodes, mine, through);
    if ("message" in resolved) {
      problems.push(`${at}.params.${resolved.param}: ${resolved.message}`);
      // Kept with the node's own ports, so what reads it isn't also refused for the pick.
      if (typeof step.id === "string") {
        above.set(step.id, node);
        ports[step.id] = { takes: node.takes, makes: node.makes };
      }
      return;
    }
    // What a held workflow's own steps will go without (561).
    if (isWorkflowNode(node)) {
      const held = heldOf(workflowStepFor(step, node), mine.workflow ?? (() => undefined));
      if (held && "workflow" in held) notes.push(...check(held.workflow, nodes, named, [...through, held.id]).notes.map((n) => `${at}: ${n}`));
    }
    node = { ...node, ...resolved };
    const known = Object.keys((node.params.properties as Record<string, unknown> | undefined) ?? {});
    for (const [port, ref] of Object.entries(step.from ?? {})) {
      if (node.takes.some((t) => t.name === port)) continue;
      // A param left open (282, rule 4): `from: { <param>: "<run input>" }`, read from the run's input when the run starts.
      if (!known.includes(port)) problems.push(`${at}.from.${port}: "${node.id}" takes no "${port}".`);
      else if (typeof ref !== "string" || !workflow.inputs?.[ref]) problems.push(`${at}.from.${port}: the param is left open to the run input "${ref}", which the workflow doesn't list in its inputs.`);
    }
    // A held workflow's option reads `<its step>.<param>`: the step must be there, and the param its node's.
    const option = (name: string): string | null => {
      if (!isWorkflowNode(node) || !name.includes(".")) return null;
      const [inner, param] = [name.slice(0, name.indexOf(".")), name.slice(name.indexOf(".") + 1)];
      const wfStep = workflowStepFor(step, node);
      const got = heldOf(wfStep, mine.workflow ?? (() => undefined));
      const held = got && "workflow" in got ? got.workflow : undefined;
      const target = held?.nodes.find((x) => x.id === inner);
      const props = target ? Object.keys((byId.get(target.node)?.params.properties as Record<string, unknown> | undefined) ?? {}) : [];
      return props.includes(param) ? null : `${at}.params.${name}: "${wfStep.params?.workflow}" has no step "${inner}" with a param "${param}".`;
    };
    for (const name of Object.keys(step.params ?? {})) if (isWorkflowNode(node) && name.includes(".")) { const bad = option(name); if (bad) problems.push(bad); } else if (!known.includes(name)) problems.push(`${at}.params.${name}: "${node.id}" has no param "${name}".`);
    problems.push(...paramProblems(at, node, step.params ?? {}, Object.keys(step.from ?? {}).filter((p) => known.includes(p) && !node.takes.some((t) => t.name === p))));
    const refused = node.refuses?.(step.params ?? {}, wired(step, node.takes, workflow.inputs).map((t) => t.name), Object.keys(step.from ?? {}).filter((p) => known.includes(p)));
    if (refused) problems.push(`${at}: ${refused}`);
    let fans = 0;
    for (const take of wired(step, node.takes, workflow.inputs)) {
      const path = `${at}.from.${take.name}`;
      const sources = sourcesOf(step, take.name);
      if (sources.length > 1 && !take.list) problems.push(`${path}: it takes one ${take.kind}, and ${sources.length} sources feed it; only a list input collects them.`);
      for (const source of sources) {
        let out: Port | undefined;
        if ("input" in source) {
          const kind = workflow.inputs?.[source.input];
          if (!kind) {
            problems.push(`${path}: nothing feeds it: name a step's output (\`<step>.<port>\`) or a run input.`);
            continue;
          }
          out = { name: source.input, kind, description: "" };
        } else {
          const feeder = above.get(source.step);
          if (!feeder) {
            problems.push(`${path}: no step "${source.step}" above this one.`);
            continue;
          }
          out = feeder.makes.find((m) => m.name === source.port);
          if (!out) {
            problems.push(`${path}: "${source.step}" makes no "${source.port}".`);
            continue;
          }
        }
        const named = "input" in source ? `the input "${source.input}"` : `${source.step}.${source.port}`;
        if (!connects(out, take)) problems.push(`${path}: it takes ${take.kind}, and ${named} is ${out.kind}.`);
        // One value into a list input collects (286): the step waits for its siblings.
        else if (out.list && !take.list && ++fans > 1) problems.push(`${path}: a step fans out over one list only.`);
      }
    }
    if (typeof step.id === "string") {
      above.set(step.id, node);
      ports[step.id] = { takes: node.takes, makes: node.makes };
    }
  });
  for (const name of Object.keys(workflow.form ?? {})) if (!workflow.inputs?.[name]) problems.push(`form.${name}: the workflow has no input "${name}" to ask about.`);
  if (workflow.defaultPreset !== undefined && !(workflow.presets ?? []).some((p) => p.id === workflow.defaultPreset)) problems.push(`defaultPreset: no preset "${workflow.defaultPreset}".`);
  // Each preset (495) is checked as the workflow it makes; `ports` stay the workflow's own, which the page draws.
  if (workflow.presets !== undefined && !Array.isArray(workflow.presets)) problems.push("presets: a list of presets.");
  const seen = new Set<string>();
  (Array.isArray(workflow.presets) ? workflow.presets : []).forEach((p, i) => {
    const at = `presets[${i}]`;
    if (typeof p?.id !== "string" || !STEP_ID.test(p.id)) return problems.push(`${at}.id: "${p?.id}" isn't an id (lower case, digits and dashes).`);
    if (seen.has(p.id)) return problems.push(`${at}.id: "${p.id}" is used twice.`);
    seen.add(p.id);
    if (typeof p.name !== "string" || p.name === "") problems.push(`${at}.name: a preset needs a name.`);
    if (p.nodes !== undefined) for (const problem of check(withPreset(workflow, p.id)!, nodes, named, through).problems) problems.push(`${at}.${problem}`);
  });
  return { problems, ports, notes };
}

/**
 * The questions of a workflow's run form (579): one per run input a step reads, in the order of the first step that reads it. A wired
 * take gives its description as help; a param left open (a `from` key that is no port) gives its schema's description, example and
 * default. `required` is false only when optional takes alone read it. `workflow.form[input]` overrides label, example and help; the
 * label otherwise is the input's name. An input no step reads is not asked.
 */
export function formOf(workflow: Workflow, nodes: NodeEntry[], named: Named = {}): FormQuestion[] {
  const { ports } = check(workflow, nodes, named);
  const byId = nodeMap(nodes);
  const questions = new Map<string, FormQuestion>();
  for (const step of workflow.nodes) {
    const p = ports[step.id];
    const def = byId.get(step.node);
    if (!p || !def) continue;
    const take = (name: string, kind: FormQuestion["kind"], help: string | undefined, optional: boolean, extra: Partial<FormQuestion> = {}) => {
      const old = questions.get(name);
      if (old) {
        if (!optional) old.required = true;
        return;
      }
      const own = workflow.form?.[name] ?? {};
      questions.set(name, { id: name, step: step.id, label: own.label ?? name, ...(own.example ?? extra.example ? { example: own.example ?? extra.example } : {}), ...(own.help ?? help ? { help: own.help ?? help } : {}), kind, required: !optional, ...(extra.default !== undefined ? { default: extra.default } : {}) });
    };
    for (const t of wired(step, p.takes, workflow.inputs)) for (const s of sourcesOf(step, t.name)) if ("input" in s && workflow.inputs?.[s.input]) take(s.input, workflow.inputs[s.input]!, t.description || undefined, !!t.optional);
    const props = (def.params.properties ?? {}) as Record<string, { description?: string; examples?: unknown[]; default?: unknown }>;
    for (const [param, ref] of Object.entries(step.from ?? {})) {
      if (p.takes.some((t) => t.name === param) || typeof ref !== "string" || !workflow.inputs?.[ref]) continue;
      const schema = props[param] ?? {};
      const example = schema.examples?.[0];
      take(ref, workflow.inputs[ref]!, schema.description, false, { ...(example !== undefined ? { example: String(example) } : {}), default: schema.default });
    }
  }
  return [...questions.values()];
}

/**
 * The workflow with each step that holds a saved workflow replaced by that workflow's steps, flattened in turn (270):
 * ids `<step>/<its step>`, each of its open inputs read from where the holding step's comes from, and the steps below
 * reading the inner step that makes what they name. A run of it is a run of plain steps, so fan-out, a Review's park, the
 * Claude cap (the run's own, counted across them) and a restart's pickup are the conductor's as ever. Only after `check`
 * found nothing.
 */
export function flatten(workflow: Workflow, nodes: NodeEntry[], named: Named): Workflow {
  const byId = nodeMap(nodes);
  if (!workflow.nodes.some((s) => { const n = byId.get(s.node); return n ? isWorkflowNode(n) : false; })) return workflow;
  const node = registry(nodes);
  const made = new Map<string, string>(); // `<holding step>.<output>` → `<its inner step>.<port>`
  const at = (from: string) => made.get(from) ?? from;
  const steps: WorkflowStep[] = [];
  for (const step of workflow.nodes) {
    const resolved = node(step.node);
    if (!isWorkflowNode(resolved)) {
      steps.push(step.from ? { ...step, from: Object.fromEntries(Object.entries(step.from).map(([port, f]) => [port, Array.isArray(f) ? f.map(at) : at(f)])) } : step);
      continue;
    }
    const wfStep = workflowStepFor(step, resolved);
    const got = heldOf(wfStep, named.workflow ?? (() => undefined));
    const held = flatten(got && "workflow" in got ? got.workflow : named.workflow!(String(wfStep.params?.workflow))!, nodes, named);
    for (const s of held.nodes) {
      const from = Object.fromEntries(
        wired(s, node(s.node).takes, held.inputs).map((take) => {
          const refs = fromOf(s, take.name).flatMap((f) => (f.includes(".") ? [`${step.id}/${f}`] : ([] as string[]).concat(step.from?.[f] ?? f).map(at)));
          return [take.name, refs.length === 1 ? refs[0]! : refs];
        }),
      );
      // A param left open inside it (290) is read from the run input the holding step maps its name to, as a take is.
      const takes = node(s.node).takes;
      for (const [param, ref] of Object.entries(s.from ?? {})) if (typeof ref === "string" && !takes.some((t) => t.name === param)) from[param] = at((step.from?.[ref] as string | undefined) ?? ref);
      // The holding step's options (`<inner step>.<param>`) are that step's params in the run.
      const set = Object.entries(step.params ?? {}).filter(([k]) => k.startsWith(`${s.id}.`));
      const params = set.length > 0 ? { ...s.params, ...Object.fromEntries(set.map(([k, v]) => [k.slice(s.id.length + 1), v])) } : s.params;
      steps.push({ ...s, ...(params ? { params } : {}), id: `${step.id}/${s.id}`, from });
    }
    for (const out of openOutputs(held, nodes, named)) made.set(`${step.id}.${out.port.name}`, `${step.id}/${out.at}`);
  }
  return { ...workflow, nodes: steps };
}

/**
 * The workflow with a `wrap-<input>` step on top for each composition input the run is sent recordings for (283), each step
 * that read the input reading the wrap's composition instead; a list of recordings fans over it as it would over the compositions.
 */
export function wrapped(workflow: Workflow, nodes: NodeEntry[], input: Inputs): Workflow {
  const sent = Object.entries(workflow.inputs ?? {}).flatMap(([name, kind]) => (kind === "composition" && ([] as Ref[]).concat(input[name] ?? []).some((r) => r.kind === "recording") ? [name] : []));
  if (sent.length === 0) return workflow;
  const node = registry(nodes);
  const steps = workflow.nodes.map((step) => {
    const from = { ...step.from };
    for (const take of wired(step, node(step.node).takes, workflow.inputs)) {
      const sources = sourcesOf(step, take.name);
      if (!sources.some((source) => "input" in source && sent.includes(source.input))) continue;
      const refs = sources.map((source) => ("input" in source ? (sent.includes(source.input) ? `wrap-${source.input}.composition` : source.input) : `${source.step}.${source.port}`));
      from[take.name] = refs.length === 1 ? refs[0]! : refs;
    }
    return { ...step, from };
  });
  return { ...workflow, nodes: [...sent.map((name): WorkflowStep => ({ id: `wrap-${name}`, node: "wrap", from: { recording: name } })), ...steps] };
}

/** The run inputs a (flattened) workflow's steps read: by `from`, by a port left out with the input's name, or a param left open to it. */
export function inputsRead(workflow: Workflow, nodes: NodeEntry[]): Set<string> {
  const node = registry(nodes);
  const read = new Set<string>();
  for (const step of workflow.nodes) {
    const takes = node(step.node).takes;
    // An input that only feeds optional takes is not required: a run without it leaves them out (295).
    for (const take of wired(step, takes)) if (!take.optional) for (const source of sourcesOf(step, take.name)) if ("input" in source) read.add(source.input);
    for (const [port, ref] of Object.entries(step.from ?? {})) if (typeof ref === "string" && !takes.some((t) => t.name === port)) read.add(ref);
  }
  return read;
}

/** The run inputs that only feed params left open whose node doesn't require them (313): a run without one leaves the param to its default. */
export function inputsAsked(workflow: Workflow, nodes: NodeEntry[]): Set<string> {
  const node = registry(nodes);
  const asked = new Set<string>();
  const needed = new Set<string>();
  for (const step of workflow.nodes) {
    const { takes, params } = node(step.node);
    for (const take of wired(step, takes)) if (!take.optional) for (const source of sourcesOf(step, take.name)) if ("input" in source) needed.add(source.input);
    for (const [port, ref] of Object.entries(step.from ?? {})) if (typeof ref === "string" && !takes.some((t) => t.name === port)) (((params.required as string[] | undefined) ?? []).includes(port) ? needed : asked).add(ref);
  }
  return new Set([...asked].filter((name) => !needed.has(name)));
}

/** The steps a run makes items for: all of them, or from `startedFrom` down. */
export function stepsOf(run: Pick<Run, "nodes" | "startedFrom">): WorkflowStep[] {
  if (!run.startedFrom) return run.nodes;
  const mine = new Set([run.startedFrom]);
  return run.nodes.filter((step) => {
    if (step.id === run.startedFrom) return true;
    const reads = Object.values(step.from ?? {}).flat().some((f) => mine.has(f.split(".")[0]!));
    if (reads) mine.add(step.id);
    return reads;
  });
}

const under = (key: string, ancestor: string) => ancestor === ROOT || key === ancestor || key.startsWith(`${ancestor}/`);
const childKey = (key: string, ref: Ref) => (key === ROOT ? `${ref.kind}:${ref.id}` : `${key}/${ref.kind}:${ref.id}`);
/** The item of `step` that `key` descends from (or is), the deepest. */
const itemAt = (items: Item[], step: string, key: string): Item | undefined =>
  items.filter((i) => i.node === step && under(key, i.key)).sort((a, b) => b.key.length - a.key.length)[0];
/** The key one fan level up from `key`: the deepest other key of the run it lies under. */
const parentKey = (items: Item[], key: string): string => items.map((i) => i.key).filter((k) => k !== key && under(key, k)).sort((a, b) => b.length - a.length)[0] ?? ROOT;
/** The items of `step` a collecting step at `key` reads: all those below it (the siblings), else the one it descends from. */
const gather = (items: Item[], step: string, key: string): Item[] => {
  const down = items.filter((i) => i.node === step && under(i.key, key));
  return down.length > 0 ? down : [itemAt(items, step, key)].filter((i): i is Item => !!i);
};
const newItem = (node: string, key: string, parent: string | null, inputs: Inputs = {}): Item => ({ id: `${node}@${key}`, node, parent, key, state: "planned", inputs });

/** Where the clip an item is for starts in its show, in seconds, read off the unit its key was fanned out for; null for an item of no one clip. */
export function startsAt(run: Pick<Run, "items">, item: Pick<Item, "key">): number | null {
  if (item.key === ROOT) return null;
  for (const i of run.items) {
    if (i.key === ROOT || !under(item.key, i.key)) continue;
    for (const v of Object.values(i.inputs)) if (!Array.isArray(v) && typeof v?.data?.from === "number") return v.data.from;
  }
  return null;
}

/** Whether the value on `source` is a list: an array input, or a list port of the step it names. */
function isList(run: Run, step: (id: string) => WorkflowStep | undefined, node: (id: string) => NodeEntry, source: Source): boolean {
  if ("input" in source) return Array.isArray(run.input[source.input]);
  const feeder = step(source.step);
  return !!feeder && !!node(feeder.node).makes.find((m) => m.name === source.port)?.list;
}

/** Whether a list port collects (286): some step feeds it one value, where a list would be read as it is. */
function collecting(run: Run, step: (id: string) => WorkflowStep | undefined, node: (id: string) => NodeEntry, s: WorkflowStep, take: Port, startedFrom?: string): boolean {
  return !!take.list && sourcesOf(s, take.name, startedFrom).some((source) => "step" in source && !isList(run, step, node, source));
}

/** The steps a run would fan out over two lists at once, which it can't: one problem each. */
export function fanProblems(run: Run, nodes: NodeEntry[]): string[] {
  const node = registry(nodes);
  const step = (id: string) => stepsOf(run).find((s) => s.id === id);
  return stepsOf(run).flatMap((s) => {
    const fans = wired(s, node(s.node).takes, run.input).filter((take) => !take.list && isList(run, step, node, sourceOf(s, take.name, run.startedFrom)));
    return fans.length > 1 ? [`"${s.id}" would fan out over ${fans.map((f) => f.name).join(" and ")} at once; a step fans out over one list only.`] : [];
  });
}

/**
 * The items to add now: for each step, one per lineage (key) its feeders have items for; where a list feeds a single
 * input, one per element, once the item that makes the list is done. Run until it adds none.
 */
export function grow(run: Run, nodes: NodeEntry[]): Item[] {
  const node = registry(nodes);
  const steps = stepsOf(run);
  const step = (id: string) => steps.find((s) => s.id === id);
  const made: Item[] = [];
  const all = () => [...run.items, ...made];
  const has = (id: string) => all().some((i) => i.id === id);
  for (const s of steps) {
    const entry = node(s.node);
    const sources = wired(s, entry.takes, run.input).map((take) => ({ take, source: sourceOf(s, take.name, run.startedFrom) }));
    const feeders = [...new Set(wired(s, entry.takes, run.input).flatMap((take) => sourcesOf(s, take.name, run.startedFrom).flatMap((source) => ("step" in source ? [source.step] : []))))];
    // A step that collects (286) is made once per fan's parent key, and waits for the siblings under it (`inputsOf`); a feeder of one of its
    // other takes stays at its own key, so a stack and the preps fanned out below it make one item per stack (429), not one more at the root.
    const collected = new Set(wired(s, entry.takes, run.input).filter((take) => collecting(run, step, node, s, take, run.startedFrom)).flatMap((take) => sourcesOf(s, take.name, run.startedFrom).flatMap((source) => ("step" in source ? [source.step] : []))));
    const keys = feeders.length === 0 ? [ROOT] : [...new Set(all().filter((i) => feeders.includes(i.node)).map((i) => (collected.has(i.node) ? parentKey(all(), i.key) : i.key)))];
    const fan = sources.find(({ take, source }) => !take.list && isList(run, step, node, source));
    for (const key of keys) {
      if (!feeders.every((f) => (collected.has(f) ? gather(all(), f, key).length > 0 : itemAt(all(), f, key)))) continue;
      if (!fan) {
        if (!has(`${s.id}@${key}`)) made.push(newItem(s.id, key, null));
        continue;
      }
      const list = "step" in fan.source ? itemAt(all(), fan.source.step, key)! : null;
      if (list && !ok(list)) continue; // its elements aren't known yet
      const value = list ? list.outputs?.[(fan.source as { port: string }).port] : run.input[(fan.source as { input: string }).input];
      for (const ref of ([] as Ref[]).concat(value ?? [])) {
        const k = childKey(key, ref);
        if (!has(`${s.id}@${k}`)) made.push(newItem(s.id, k, list?.id ?? null, { [fan.take.name]: ref }));
      }
    }
  }
  return made;
}

/** The item's inputs once every feeder is done; `skip` with why when one failed or was skipped; null while one runs. A collecting step (286) reads the outputs of the siblings that are ok and names the ones it left out. */
export function inputsOf(run: Run, nodes: NodeEntry[], item: Item): { inputs: Inputs; leftOut?: string[] } | { skip: string } | null {
  const s = run.nodes.find((n) => n.id === item.node)!;
  const node = registry(nodes);
  const step = (id: string) => run.nodes.find((n) => n.id === id);
  const inputs: Inputs = {};
  const leftOut: string[] = [];
  const none: string[] = [];
  for (const take of wired(s, node(s.node).takes, run.input)) {
    const given = item.inputs[take.name];
    if (given) {
      inputs[take.name] = given;
      continue;
    }
    const sources = sourcesOf(s, take.name, run.startedFrom);
    if (take.list && (sources.length > 1 || collecting(run, step, node, s, take, run.startedFrom))) {
      const refs: Ref[] = [];
      for (const source of sources) {
        if ("input" in source) {
          const value = run.input[source.input];
          if (!value) return { skip: `The run has no input "${source.input}".` };
          refs.push(...([] as Ref[]).concat(value));
          continue;
        }
        const siblings = isList(run, step, node, source) ? [itemAt(run.items, source.step, item.key)].filter((i): i is Item => !!i) : gather(run.items, source.step, item.key);
        if (siblings.length === 0 || !siblings.every(ended)) return null;
        for (const sibling of siblings) {
          const value = ok(sibling) ? sibling.outputs?.[source.port] : undefined;
          if (value) refs.push(...([] as Ref[]).concat(value));
          else leftOut.push(sibling.id);
        }
      }
      if (refs.length === 0) return { skip: `Every feeder of "${take.name}" failed or made nothing.` };
      inputs[take.name] = refs;
      continue;
    }
    const source = sources[0]!;
    if ("input" in source) {
      const value = run.input[source.input];
      if (!value && take.optional) continue;
      if (!value) return { skip: `The run has no input "${source.input}".` };
      inputs[take.name] = value;
      continue;
    }
    const feeder = itemAt(run.items, source.step, item.key);
    if (!feeder || !ended(feeder)) return null;
    if (!ok(feeder)) return { skip: `${feeder.id} ${feeder.state}.` };
    const value = feeder.outputs?.[source.port];
    // An optional take whose feeder made the other kind (Format makes the composition or the cut it was given, 497) is left out, as a run input left out is.
    if (!value) {
      none.push(`${feeder.id} made no "${source.port}".`);
      if (take.optional) continue;
      return { skip: none.at(-1)! };
    }
    inputs[take.name] = value;
  }
  // Given nothing at all, it has nothing to work on: a clip changed by hand is kept by Mark cuts, and nothing below runs for it (790).
  if (none.length > 0 && Object.keys(inputs).length === 0) return { skip: none[0]! };
  return leftOut.length > 0 ? { inputs, leftOut } : { inputs };
}

export interface Move {
  id: string;
  state: "queued" | "parked" | "skipped" | "done";
  parked?: "review" | "capped";
  inputs?: Inputs;
  /** The siblings a collecting item left out. */
  leftOut?: string[];
  error?: string;
}

/**
 * Which planned items can move now, in the run's order: skipped below a failure; a review item parks; an agent item
 * queues while the run has its Claude calls left (each takes one, check-reads-alone its CHECK_CALLS; a prep that has a Claude step takes one too) and parks `capped` past the cap; any other queues.
 */
export function next(run: Run, nodes: NodeEntry[], preps?: Named["prep"], prepped?: ReadonlySet<string>): Move[] {
  const node = registry(nodes);
  let used = run.claude.used;
  const moves: Move[] = [];
  const tried = stretchOf(run.input) !== null;
  for (const item of run.items) {
    if (item.state !== "planned") continue;
    const resolved = inputsOf(run, nodes, item);
    if (!resolved) continue;
    if ("skip" in resolved) {
      moves.push({ id: item.id, state: "skipped", error: resolved.skip });
      continue;
    }
    const entry = node(run.nodes.find((n) => n.id === item.node)!.node);
    // A try (581) stops before what changes a cut or makes files.
    if (tried && TRY_SKIPS.has(entry.stage ?? "")) {
      moves.push({ id: item.id, state: "skipped", error: NOT_IN_A_TRY });
      continue;
    }
    const got = resolved.inputs;
    const left = resolved.leftOut ? { leftOut: resolved.leftOut } : {};
    const claude = claudes(run, nodes, item, preps, prepped);
    const parks = entry.parks?.(got, paramsOf(run, nodes, item.node));
    // A Review parks unless its node says it needn't (497: a cut the owner already approved, when asked to let it through); any other gate only when it says so.
    if (entry.id === "review" ? parks !== false : parks === true) moves.push({ id: item.id, state: "parked", parked: "review", inputs: got, ...left });
    else if (entry.parks) moves.push({ id: item.id, state: "done", inputs: got, ...left });
    else if (claude > 0 && used + claude > run.claude.cap) moves.push({ id: item.id, state: "parked", parked: "capped", inputs: got, ...left });
    else {
      used += claude;
      moves.push({ id: item.id, state: "queued", inputs: got, ...left });
    }
  }
  return moves;
}

/** A value asked at Run arrives as text: a number, integer or boolean param reads it as one when it is one (else it stays text, and `prepare` refuses it). */
function asked(type: string | undefined, text: string): unknown {
  if ((type === "number" || type === "integer") && text.trim() !== "" && Number.isFinite(Number(text))) return Number(text);
  if (type === "boolean" && (text === "true" || text === "false")) return text === "true";
  return text;
}

/** What a run's params get wrong of their nodes' schemas where a value was asked at Run (a plain step's are `check`'s), each with its path. */
export function askedProblems(run: Run, nodes: NodeEntry[]): string[] {
  const node = registry(nodes);
  return run.nodes.flatMap((s, i) => {
    const properties = (node(s.node).params.properties ?? {}) as Record<string, unknown>;
    if (!Object.keys(s.from ?? {}).some((k) => k in properties)) return [];
    return paramProblems(`nodes[${i}]`, node(s.node), paramsOf(run, nodes, s.id));
  });
}

/** A node's params for a step: its schema's defaults, the workflow's, then this run's overrides. */
export function paramsOf(run: Pick<Run, "nodes" | "input" | "overrides">, nodes: NodeEntry[], stepId: string): Record<string, unknown> {
  const s = run.nodes.find((n) => n.id === stepId)!;
  const properties = (registry(nodes)(s.node).params.properties ?? {}) as Record<string, { default?: unknown; type?: string }>;
  const defaults = Object.fromEntries(Object.entries(properties).flatMap(([k, p]) => (p.default === undefined ? [] : [[k, p.default]])));
  // A param left open reads the run's input of that name (its `id` is the value).
  const open = Object.fromEntries(Object.entries(s.from ?? {}).flatMap(([k, ref]) => (typeof ref === "string" && k in properties && !Array.isArray(run.input[ref]) && run.input[ref] ? [[k, asked(properties[k]?.type, (run.input[ref] as { id: string }).id)]] : [])));
  return { ...defaults, ...s.params, ...open, ...run.overrides[stepId] };
}

/** The capabilities whose prep modules ask Claude (their manifests `use` the agent): a recipe with a step of one makes a call of its own. ponytail: named here, not read off the catalog. */
const CLAUDE_CAPABILITIES = ["sections"];

/** The steps of a recipe that ask Claude. */
export const claudeSteps = (recipe: PrepRecipe | undefined): PrepRecipe["steps"] => recipe?.steps.filter((s) => CLAUDE_CAPABILITIES.includes(s.capability)) ?? [];

/** The Claude calls an agent node makes at most, where it is not one: check-reads-alone's check and re-check (ticket 328). */
const CALLS: Record<string, number> = { "check-reads-alone": CHECK_CALLS };

/**
 * The Claude calls the item makes: an agent node's one (or its CALLS), and a prep node's one when its recipe has a step that asks Claude (the
 * sections pass) and that step will run: not one of `prepped`, the prep items whose recording has it done already, a cache hit
 * (gig-stress-test 327, the conductor's to say). A prep with no recipe named is the folder's own, which isn't known here, so it counts none.
 */
export function claudes(run: Run, nodes: NodeEntry[], item: Pick<Item, "id" | "node">, preps?: Named["prep"], prepped?: ReadonlySet<string>): number {
  const entry = registry(nodes)(run.nodes.find((n) => n.id === item.node)!.node);
  if (entry.id !== "prep") return entry.lane !== "agent" ? 0 : (CALLS[entry.id] ?? 1);
  const recipe = paramsOf(run, nodes, item.node).recipe;
  return typeof recipe === "string" && !prepped?.has(item.id) && claudeSteps(preps?.(recipe)).length > 0 ? 1 : 0;
}

/**
 * Whether a step of the run asks an AI agent (755): one on the agent lane (a built-in one whose prompt was emptied asks nothing; a user's
 * own prompt step then falls back to its own), or a prep whose recipe has a step that asks. Said of the steps, so a run and its form get
 * the same answer before any item is made. A prep with no recipe named is the folder's own, unknown here, so it counts as not asking.
 */
export function asksAgent(run: Pick<Run, "nodes" | "startedFrom" | "input" | "overrides">, nodes: NodeEntry[], preps?: Named["prep"]): boolean {
  const node = registry(nodes);
  return stepsOf(run).some((s) => {
    const entry = node(s.node);
    const params = paramsOf(run, nodes, s.id);
    if (entry.id === "prep") return typeof params.recipe === "string" && claudeSteps(preps?.(params.recipe)).length > 0;
    return entry.lane === "agent" && (entry.kind === "prompt" || typeof params.prompt !== "string" || params.prompt.trim() !== "");
  });
}

/** The Claude calls the run's items would still make: its items that make one, not yet ended. */
export function calls(run: Run, nodes: NodeEntry[], preps?: Named["prep"], prepped?: ReadonlySet<string>): number {
  return run.items.filter((i) => !ended(i) && i.state !== "queued" && i.state !== "running").reduce((n, i) => n + claudes(run, nodes, i, preps, prepped), 0);
}

/**
 * A new run of the workflow over `input`, its items made as far as they can be without running anything: steps
 * below a list that isn't made yet have none.
 */
export function plan(workflow: Workflow, nodes: NodeEntry[], input: Inputs, overrides: Run["overrides"] = {}, options: { id?: string; startFrom?: string; cap?: number } = {}): Run {
  const run: Run = {
    id: options.id ?? "plan",
    workflow: workflow.id,
    workflowHash: sha256({ ...workflow, layout: undefined }),
    nodes: workflow.nodes,
    input,
    overrides,
    claude: { cap: options.cap ?? CLAUDE_CAP, used: 0 },
    state: "running",
    ...(options.startFrom ? { startedFrom: options.startFrom } : {}),
    items: [],
    startedAt: new Date().toISOString(),
  };
  for (let made = grow(run, nodes); made.length > 0; made = grow(run, nodes)) run.items.push(...made);
  return run;
}

/** What a run is from its items: running while any is queued or running, parked while every live branch is, then failed when any failed, else done. */
export function stateOf(run: Run): WorkflowRunState {
  if (run.state === "cancelled") return "cancelled";
  if (run.items.some((i) => i.state === "queued" || i.state === "running")) return "running";
  if (run.items.some((i) => i.state === "parked")) return "parked";
  return run.items.some((i) => i.state === "failed") ? "failed" : "done";
}

export function summary(run: Run): WorkflowRunSummary {
  const counts: WorkflowRunSummary["counts"] = {};
  for (const i of run.items) counts[i.state] = (counts[i.state] ?? 0) + 1;
  return { id: run.id, workflow: run.workflow, ...(run.preset ? { preset: run.preset } : {}), state: run.state, counts, ...(stillFinding(run) ? { finding: true as const } : {}), claude: { ...run.claude } };
}
