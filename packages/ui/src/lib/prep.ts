import type { FolderPrepAnswer, MadeBy, PrepCapabilityChoice, PrepModuleEntry, PrepPreset, PrepSaveAnswer, Recording, RecordingPrepPlan, StalePrepFolder, Workflow } from "@homestudio/contract/api";
import type { PrepModuleManifest, PrepRecipe, PrepStep } from "@homestudio/contract/prep";

/**
 * The Prep page's own logic (prep-recipes#163), apart from React so it is tested: a module's params schema as a
 * small form, a step's params as the owner changed them, new ids that don't collide, what a save or a binding offers
 * to run, and a recording's steps as the page shows them. A prep is data the engine keeps in the store; nothing
 * here knows a label, a prompt or a preset.
 */

/** The built-in prep every folder runs until it names another: the engine's own, read-only. */
export const DEFAULT_PREP = "default";

/** One param of a module as the page draws it. Anything else in a schema is shown and left as the prep's file has it. */
export type ParamField = {
  key: string;
  label: string;
  about: string | null;
  required: boolean;
} & (
  | { kind: "number"; integer: boolean; min: number | null; max: number | null; default: number | null }
  | { kind: "boolean"; default: boolean | null }
  | { kind: "string"; long: boolean; default: string | null }
  | { kind: "enum"; options: string[]; default: string | null }
  | { kind: "strings"; options: string[] | null; default: string[] | null }
  | { kind: "other"; default: unknown }
);

type Schema = Record<string, unknown>;
const isObject = (v: unknown): v is Schema => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const allStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** "minSeconds" → "Min seconds", "sample_fps" → "Sample fps". */
export function labelOf(key: string): string {
  const words = key
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A string longer than this by default (a prompt) gets a box of several lines. */
const LONG = 60;

/** The form a module's params schema draws as: one field per property, in the schema's order. */
export function paramFields(schema: PrepModuleManifest["params"] | null | undefined): ParamField[] {
  if (!schema || !isObject(schema.properties)) return [];
  const required = new Set(allStrings(schema.required) ? schema.required : []);
  return Object.entries(schema.properties).map(([key, raw]): ParamField => {
    const p = isObject(raw) ? raw : {};
    const base = { key, label: typeof p.title === "string" ? p.title : labelOf(key), about: typeof p.description === "string" ? p.description : null, required: required.has(key) };
    const type = Array.isArray(p.type) ? p.type.find((t) => t !== "null") : p.type;
    if (allStrings(p.enum) && p.enum.length > 0) return { ...base, kind: "enum", options: p.enum, default: typeof p.default === "string" ? p.default : null };
    if (type === "number" || type === "integer") {
      const min = num(p.minimum) ?? num(p.exclusiveMinimum);
      const max = num(p.maximum) ?? num(p.exclusiveMaximum);
      return { ...base, kind: "number", integer: type === "integer", min, max, default: num(p.default) };
    }
    if (type === "boolean") return { ...base, kind: "boolean", default: typeof p.default === "boolean" ? p.default : null };
    if (type === "string") return { ...base, kind: "string", long: (typeof p.default === "string" && p.default.length > LONG) || (num(p.maxLength) ?? 0) > LONG * 4, default: typeof p.default === "string" ? p.default : null };
    if (type === "array" && isObject(p.items) && p.items.type === "string") {
      const options = allStrings(p.items.enum) ? p.items.enum : null;
      return { ...base, kind: "strings", options, default: allStrings(p.default) ? p.default : null };
    }
    return { ...base, kind: "other", default: p.default ?? null };
  });
}

/** What a field shows now: the step's own value, else the schema's default. */
export const shownValue = (field: ParamField, params: Record<string, unknown> | undefined): unknown => (params && field.key in params ? params[field.key] : field.default);

/** Whether the step sets this param itself (and can be put back to the module's default). */
export const isSet = (field: ParamField, params: Record<string, unknown> | undefined): boolean => !!params && field.key in params;

/** Text a list of strings is typed as: comma-separated. */
export const stringsText = (v: unknown): string => (allStrings(v) ? v.join(", ") : "");

/** A list of strings from what was typed: split at commas, trimmed, the empty ones dropped. */
export const stringsFrom = (text: string): string[] =>
  text
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");

/**
 * The step's params with one changed from what its field gave: text for a number or a list, a boolean, an option.
 * An empty number or `undefined` takes the param out, back to the module's default. Never changes the params it's given.
 */
export function withParam(params: Record<string, unknown> | undefined, field: ParamField, raw: unknown): Record<string, unknown> {
  const next = { ...(params ?? {}) };
  const unset = () => {
    delete next[field.key];
    return next;
  };
  if (raw === undefined) return unset();
  switch (field.kind) {
    case "number": {
      if (typeof raw === "string" && raw.trim() === "") return unset();
      const n = typeof raw === "number" ? raw : Number(String(raw).trim());
      next[field.key] = Number.isFinite(n) ? n : raw;
      return next;
    }
    case "boolean":
      next[field.key] = raw === true;
      return next;
    case "strings":
      next[field.key] = Array.isArray(raw) ? raw : stringsFrom(String(raw));
      return next;
    default:
      next[field.key] = raw;
      return next;
  }
}

/** What is wrong with a step's params by its module's form, in words; empty when nothing is. The engine checks them again when the step runs. */
export function paramErrors(fields: ParamField[], params: Record<string, unknown> | undefined): string[] {
  const errors: string[] = [];
  for (const f of fields) {
    const v = shownValue(f, params);
    if (v === undefined || v === null) {
      if (f.required) errors.push(`${f.label} must be set.`);
      continue;
    }
    if (!isSet(f, params)) continue;
    if (f.kind === "number") {
      if (typeof v !== "number" || !Number.isFinite(v)) errors.push(`${f.label} must be a number.`);
      else if (f.integer && !Number.isInteger(v)) errors.push(`${f.label} must be a whole number.`);
      else if (f.min !== null && v < f.min) errors.push(`${f.label} must be at least ${f.min}.`);
      else if (f.max !== null && v > f.max) errors.push(`${f.label} must be at most ${f.max}.`);
    }
    if (f.kind === "enum" && !f.options.includes(String(v))) errors.push(`${f.label} must be one of ${f.options.join(", ")}.`);
    if (f.kind === "strings" && f.options && allStrings(v)) {
      const bad = v.filter((s) => !f.options!.includes(s));
      if (bad.length > 0) errors.push(`${f.label} can't hold ${bad.join(", ")}: it takes ${f.options.join(", ")}.`);
    }
    if (f.kind === "string" && f.required && v === "") errors.push(`${f.label} must be said.`);
  }
  return errors;
}

/** A store id from a name: lowercase letters, digits and single dashes, as the engine takes it. */
export function idFrom(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** `base`, or `base-2`, `base-3` … the first that isn't taken. */
export function freeId(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const root = idFrom(base) || "prep";
  if (!used.has(root)) return root;
  for (let n = 2; ; n++) if (!used.has(`${root}-${n}`)) return `${root}-${n}`;
}

/** A preset made the owner's: the same steps and queries under an id of its own (the preset's, when the store doesn't have it yet). */
export function copyOf(recipe: PrepRecipe, taken: Iterable<string>, name?: string): PrepRecipe {
  const id = freeId(recipe.id, taken);
  return { ...structuredClone(recipe), id, name: name ?? (id === recipe.id ? recipe.name : `${recipe.name} (copy)`) };
}

/** A step added for a capability: its id is the capability's, numbered when the prep has one already. */
export function addStep(recipe: PrepRecipe, capability: string): PrepRecipe {
  const step: PrepStep = { id: freeId(capability, recipe.steps.map((s) => s.id)), capability };
  return { ...recipe, steps: [...recipe.steps, step] };
}

/**
 * A Prep workflow's draft written back as its recipe (501): the recipe as it was, with only its `steps` rebuilt, in the draft's order.
 * A step the recipe has keeps its `capability`, `use`, `from` and `outputs` and takes the draft node's params (the prompt is one of
 * `sections`). A node added from the palette becomes a step pinned to that part, under a free id of its capability. A node prep added
 * itself (`implicit`) stays out unless the owner gave it params, which makes it a step of the recipe. A node removed is dropped.
 * Wires are not written: prep wires each step again from the kind of track it takes.
 */
export function recipeOf(draft: Pick<Workflow, "nodes">, recipe: PrepRecipe, implicit: readonly string[], capabilityOf: (node: string) => string | undefined): PrepRecipe {
  const had = new Map(recipe.steps.map((s) => [s.id, s]));
  const taken = new Set([...had.keys(), ...implicit]);
  const steps = draft.nodes.flatMap((n): PrepStep[] => {
    const params = n.params && Object.keys(n.params).length > 0 ? { params: n.params } : {};
    const own = had.get(n.id);
    if (own) {
      const { params: _was, ...rest } = own;
      return [{ ...rest, ...params }];
    }
    if (implicit.includes(n.id) && !("params" in params)) return [];
    const capability = capabilityOf(n.node);
    if (!capability) throw new Error(`"${n.node}" is not a Get ready part, so it can't be a step of one.`);
    const id = implicit.includes(n.id) ? n.id : freeId(capability, taken);
    taken.add(id);
    return [{ id, capability, use: n.node, ...params }];
  });
  const { behind: _behind, ...rest } = recipe;
  return { ...rest, steps };
}

/** The recipe a Prep workflow draws, and the shipped preset it is a copy of when the store has no copy of it yet (`<module>/<id>`, what `savePrep` names as `preset`). */
export function sourceOf(id: string, preps: readonly PrepRecipe[], presets: readonly PrepPreset[]): { recipe: PrepRecipe; preset: string | null } | null {
  const own = preps.find((r) => r.id === id);
  if (own) return { recipe: own, preset: null };
  const shipped = presets.find((p) => p.recipe?.id === id);
  return shipped?.recipe ? { recipe: shipped.recipe, preset: `${shipped.shippedBy}/${shipped.id}` } : null;
}

/** The prep with one step replaced (by id). */
export const withStep = (recipe: PrepRecipe, id: string, change: (s: PrepStep) => PrepStep): PrepRecipe => ({ ...recipe, steps: recipe.steps.map((s) => (s.id === id ? change(s) : s)) });

/** A step pinned to a module, or left to resolve (`null`). Its params stay: a module of the same capability mostly takes the same ones. */
export const pinned = (step: PrepStep, use: string | null): PrepStep => {
  const next = { ...step };
  if (use === null) delete next.use;
  else next.use = use;
  return next;
};

/** The modules that can answer a capability, the chosen first. */
export function modulesFor(modules: PrepModuleEntry[], capability: string): PrepModuleEntry[] {
  return modules.filter((m) => m.manifest?.capability === capability);
}

/** The module whose params a step's form draws: the pinned one, else the one that would run here, else the first there is. */
export function formModule(step: PrepStep, modules: PrepModuleEntry[], choices: PrepCapabilityChoice[]): PrepModuleManifest | null {
  const pool = modulesFor(modules, step.capability);
  const choice = choices.find((c) => c.capability === step.capability);
  const id = step.use ?? choice?.module ?? null;
  return (pool.find((m) => m.manifest!.id === id) ?? pool[0])?.manifest ?? null;
}

/** How a step's capability resolves here, said for the page: the step's pin when it has one. */
export function choiceFor(step: PrepStep, modules: PrepModuleEntry[], choices: PrepCapabilityChoice[]): { module: string | null; why: string; passedOver: { module: string; why: string }[]; ok: boolean } {
  if (step.use) {
    const m = modules.find((e) => e.manifest?.id === step.use);
    if (!m) return { module: null, why: `Pinned to ${step.use}, which isn't installed: the step fails.`, passedOver: [], ok: false };
    if (m.runs && !m.runs.ok) return { module: null, why: `Pinned to ${step.use}, which can't run here (${m.runs.why}): the step fails.`, passedOver: [], ok: false };
    return { module: step.use, why: `${step.use}: pinned by the step`, passedOver: modulesFor(modules, step.capability).filter((e) => e.manifest!.id !== step.use).map((e) => ({ module: e.manifest!.id, why: `the step pins ${step.use}` })), ok: true };
  }
  const c = choices.find((x) => x.capability === step.capability);
  if (!c) return { module: null, why: `No installed module computes "${step.capability}".`, passedOver: [], ok: false };
  return { module: c.module, why: c.why, passedOver: c.passedOver, ok: c.outcome === "chosen" };
}

/** What can't be saved yet, in words; empty when the prep can be saved. */
export function recipeErrors(recipe: PrepRecipe, modules: PrepModuleEntry[], choices: PrepCapabilityChoice[]): string[] {
  const errors: string[] = [];
  if (!idFrom(recipe.id) || idFrom(recipe.id) !== recipe.id) errors.push("Its id must be lowercase letters, digits and dashes.");
  if (recipe.name.trim() === "") errors.push("Give it a name.");
  if (recipe.steps.length === 0) errors.push("Add at least one step.");
  for (const s of recipe.steps) {
    const m = formModule(s, modules, choices);
    for (const e of paramErrors(paramFields(m?.params), s.params)) errors.push(`${s.id}: ${e}`);
  }
  return errors;
}

/** What a save offers to run: how many recordings the edit left with a step to run, in how many folders. */
export function staleOffer(answer: Pick<PrepSaveAnswer, "stale">): { count: number; folders: string[]; label: string } | null {
  const count = answer.stale.reduce((n, f) => n + f.recordings.length, 0);
  if (count === 0) return null;
  const folders = answer.stale.map((f) => f.folder);
  return { count, folders, label: `Re-run on ${count}` };
}

/**
 * "Re-run on N": a prep of each folder the save named, which queues every recording there with a step to run (the same
 * ones the save counted, unless one changed since). Answers how many preps were queued and how many had one already.
 */
export async function rerunOn(stale: StalePrepFolder[], prepFolder: (folder: string) => Promise<FolderPrepAnswer>): Promise<{ queued: number; current: number }> {
  let queued = 0;
  let current = 0;
  for (const f of stale) {
    const answer = await prepFolder(f.folder);
    queued += answer.queued.length;
    current += answer.current.length;
  }
  return { queued, current };
}

/** What a run asked for came to, in words. */
export function queuedWords({ queued, current }: { queued: number; current: number }): string {
  const q = queued === 0 ? "Nothing new to run" : `${queued} ${queued === 1 ? "prep" : "preps"} queued on the analyser`;
  return current > 0 ? `${q}; ${current} already had one on the way.` : `${q}.`;
}

/** What binding a folder to a prep sends: the default is no binding at all, so the folder follows the engine's own. */
export const bindingFor = (prep: string): string | null => (prep === DEFAULT_PREP ? null : prep);

/** What a binding offers: a prep of the recordings already in the folder that have steps of it to run. Binding runs none. */
export function bindingOffer(answer: { folder: string; waiting: string[] }): { count: number; label: string } | null {
  const count = answer.waiting.length;
  return count === 0 ? null : { count, label: `Get the ${count} already here ready` };
}

/** One step of a recording as the page shows it. */
export interface ShownStep {
  id: string;
  capability: string;
  module: string | null;
  /** `not run`: the prep has the step and nothing has run it yet. */
  state: "done" | "stale" | "queued" | "running" | "failed" | "skipped" | "unavailable" | "not run";
  why: string;
  passedOver: { module: string; why: string }[];
  /** 0–1 while running, when the module says. */
  fraction: number | null;
  phase: string | null;
  /** What asked for the prep that last wrote it, and its module's version (352); unsaid before that was kept. */
  madeBy?: MadeBy;
}

/**
 * A recording's steps: what its record and live job say (`Recording.prep`), with the plan of its folder's prep laid
 * over, so a step that is done but would run again now shows `stale`, and a step the prep has that never ran shows
 * `not run`. Queued and running come from the job, never from the plan.
 */
export function shownSteps(prep: Recording["prep"] | undefined, plan: RecordingPrepPlan | null | undefined): ShownStep[] {
  const kept = prep?.steps ?? [];
  const planned = plan && (!prep || plan.recipe === prep.recipe) ? plan.steps : [];
  const ids = [...new Set([...planned.map((s) => s.id), ...kept.map((s) => s.id)])];
  return ids.map((id): ShownStep => {
    const k = kept.find((s) => s.id === id);
    const p = planned.find((s) => s.id === id);
    let state: ShownStep["state"];
    if (k && (k.state === "queued" || k.state === "running" || k.state === "stale")) state = k.state;
    else if (k?.state === "done" && p?.state === "queued") state = "stale";
    else if (k) state = k.state === "failed" || k.state === "skipped" || k.state === "unavailable" ? k.state : "done";
    else state = p?.state === "queued" ? "not run" : p?.state === "skipped" || p?.state === "unavailable" || p?.state === "failed" ? p.state : "done";
    return {
      id,
      capability: k?.capability ?? p?.capability ?? id,
      module: k?.module ?? p?.module ?? null,
      state,
      why: k?.why || p?.why || "",
      passedOver: p?.passedOver ?? [],
      fraction: state === "running" ? (k?.progress?.fraction ?? null) : null,
      phase: state === "running" ? (k?.progress?.phase ?? null) : null,
      ...(k?.madeBy ? { madeBy: k.madeBy } : {}),
    };
  });
}

/** Whether a step's re-run button is offered: not while it is on its way. */
export const canRerun = (s: ShownStep): boolean => s.state !== "queued" && s.state !== "running";
