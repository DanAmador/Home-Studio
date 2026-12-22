import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { ValueKind } from "@homestudio/contract/api";
import { runFile } from "../processes";
import type { Inputs, NodeEntry, Port, Ref, RunContext, StepDef } from "./nodes";

/** A command step's program through the engine's one door (processes.ts): no shell, no window, a Windows .cmd started through cmd. */
const execFile = (command: string, args: string[], options: { timeout: number; maxBuffer: number }): Promise<{ stdout: string }> =>
  new Promise((resolve, reject) => {
    runFile(command, args, options, (error, stdout) => (error ? reject(error) : resolve({ stdout })));
  });
const nodeRequire = createRequire(import.meta.url);

const VALID_KINDS = new Set<ValueKind>([
  "recording",
  "tracks",
  "bit",
  "offsets",
  "composition",
  "cut",
  "approved",
  "render",
  "stills",
  "shots",
  "text",
  "brand",
  "words",
]);

const VALID_STAGES = new Set(["bring-in", "read", "find", "review", "dress", "export", "glue"]);
const VALID_SHOWS = new Set(["words", "who", "shots", "camera", "cuts", "render", "tracks", "sync-review"]);

/** A broken or rejected user-step file in `<configuration>/steps/`. */
export interface StepProblem {
  id: string;
  name: string;
  file: string;
  why: string;
}

const STEP_ID = /^[a-z0-9][a-z0-9:-]*$/;

const notNeededArgs = () => null;
const notNeededOutputs = async (): Promise<Inputs> => ({});

function normalizePorts(raw: unknown, defaultPort: Port | null): Port[] {
  if (raw === undefined) return defaultPort ? [defaultPort] : [];
  if (!Array.isArray(raw)) throw new Error("inputs/outputs must be a list.");
  return raw.map((item, i) => {
    if (typeof item === "string") {
      const kind: ValueKind = VALID_KINDS.has(item as ValueKind) ? (item as ValueKind) : "text";
      return { name: item, kind, description: item };
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`port[${i}] must be a string or object.`);
    const p = item as Record<string, unknown>;
    if (typeof p.name !== "string" || !p.name.trim()) throw new Error(`port[${i}].name must be a non-empty string.`);
    const kind = typeof p.kind === "string" && VALID_KINDS.has(p.kind as ValueKind) ? (p.kind as ValueKind) : "text";
    return {
      name: p.name.trim(),
      kind,
      ...(p.list === true ? { list: true as const } : {}),
      ...(p.optional === true ? { optional: true as const } : {}),
      description: typeof p.description === "string" ? p.description : p.name.trim(),
    };
  });
}

function normalizeParams(raw: unknown): Record<string, unknown> {
  if (raw === undefined) return { type: "object", properties: {}, additionalProperties: false };
  if (Array.isArray(raw)) {
    const properties: Record<string, unknown> = {};
    for (const s of raw) {
      if (!s || typeof s !== "object") continue;
      const o = s as Record<string, unknown>;
      const id = typeof o.id === "string" ? o.id : typeof o.name === "string" ? o.name : "";
      if (!id) continue;
      properties[id] = {
        type: typeof o.type === "string" ? o.type : "string",
        ...(o.default !== undefined ? { default: o.default } : {}),
        ...(typeof o.description === "string" ? { description: o.description } : {}),
      };
    }
    return { type: "object", properties, additionalProperties: false };
  }
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  throw new Error("params/settings must be a JSON Schema object or a list of settings.");
}

function firstText(inputs: Inputs): string {
  for (const val of Object.values(inputs)) {
    const ref = Array.isArray(val) ? val[0] : val;
    if (!ref) continue;
    const t = ref.data?.text ?? ref.data?.stdout ?? ref.id;
    return typeof t === "string" ? t : String(t ?? "");
  }
  return "";
}

function refText(val: Ref | Ref[] | undefined): string {
  const ref = Array.isArray(val) ? val[0] : val;
  if (!ref) return "";
  const t = ref.data?.text ?? ref.data?.stdout ?? ref.id;
  return typeof t === "string" ? t : String(t ?? "");
}

function interpolate(template: string, inputs: Inputs, params: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, key: string) => {
    if (key in inputs) return refText(inputs[key]);
    if (key === "input") return firstText(inputs);
    if (key in params && params[key] !== undefined) return String(params[key]);
    return "";
  });
}

function brokenStep(id: string, name: string, why: string): StepDef {
  return {
    id,
    name,
    summary: why,
    stage: "glue",
    version: "1",
    about: why,
    takes: [],
    makes: [],
    params: { type: "object", properties: {}, additionalProperties: false },
    lane: "none",
    tool: null,
    cache: false,
    family: "shape",
    kind: "native",
    from: "configuration",
    runs: { ok: false, why },
    args: notNeededArgs,
    outputs: notNeededOutputs,
  };
}

function baseFields(o: Record<string, unknown>, file: string): Pick<StepDef, "id" | "name" | "summary" | "about" | "stage" | "shows" | "from" | "version" | "cache" | "family"> {
  if (typeof o.id !== "string" || !STEP_ID.test(o.id)) throw new Error(`${path.basename(file)}: id must use lowercase letters, digits, dashes or colons.`);
  if (typeof o.name !== "string" || !o.name.trim()) throw new Error(`${path.basename(file)}: name must be non-empty text.`);
  const summary = typeof o.summary === "string" && o.summary.trim() ? o.summary.trim() : o.name.trim();
  const about = typeof o.about === "string" && o.about.trim() ? o.about.trim() : summary;
  const stage = typeof o.stage === "string" && VALID_STAGES.has(o.stage) ? (o.stage as StepDef["stage"]) : "glue";
  const shows = typeof o.shows === "string" && VALID_SHOWS.has(o.shows) ? (o.shows as StepDef["shows"]) : undefined;
  return {
    id: o.id,
    name: o.name.trim(),
    summary,
    about,
    stage,
    ...(shows ? { shows } : {}),
    from: "configuration",
    version: typeof o.version === "string" ? o.version : "1",
    cache: typeof o.cache === "boolean" ? o.cache : false,
    family: stage === "review" ? "gate" : stage === "export" ? "out" : "shape",
  };
}

function parseJsonStep(file: string, trusted: boolean): StepDef {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Invalid JSON in ${path.basename(file)}: ${(error as Error).message}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${path.basename(file)} must be a JSON object.`);
  const o = raw as Record<string, unknown>;
  const base = baseFields(o, file);
  const kind = o.kind;
  const params = normalizeParams(o.params ?? o.settings);

  if (kind === "prompt") {
    if (typeof o.prompt !== "string" || !o.prompt.trim()) throw new Error(`${path.basename(file)}: prompt step needs a non-empty prompt.`);
    const takes = normalizePorts(o.takes ?? o.inputs, { name: "text", kind: "text", description: "Input text" });
    const makes = normalizePorts(o.makes ?? o.outputs, { name: "text", kind: "text", description: "Prompt output" });
    const promptTemplate = o.prompt;
    const outPort = makes[0] ?? { name: "text", kind: "text" as ValueKind, description: "Output" };
    return {
      ...base,
      takes,
      makes,
      params,
      lane: "agent",
      tool: null,
      kind: "prompt",
      args: notNeededArgs,
      outputs: notNeededOutputs,
      run: async (inputs: Inputs, stepParams: Record<string, unknown>, ctx: RunContext): Promise<Inputs> => {
        const template = typeof stepParams.prompt === "string" && stepParams.prompt.trim() ? stepParams.prompt : promptTemplate;
        const rendered = interpolate(template, inputs, stepParams);
        if (!ctx.ask) {
          return { [outPort.name]: { kind: outPort.kind, id: rendered || base.id, data: { text: rendered, prompt: rendered } } };
        }
        const answer = await ctx.ask(rendered, { type: "object", required: ["text"], properties: { text: { type: "string" } } });
        if (!answer.ok) throw new Error(answer.error);
        const outText =
          typeof (answer.output as { text?: unknown } | undefined)?.text === "string"
            ? (answer.output as { text: string }).text
            : JSON.stringify(answer.output ?? "");
        return { [outPort.name]: { kind: outPort.kind, id: outText || base.id, data: { text: outText } } };
      },
    };
  }

  if (kind === "command") {
    if (typeof o.command !== "string" || !o.command.trim()) throw new Error(`${path.basename(file)}: command step needs a command.`);
    if (o.args !== undefined && (!Array.isArray(o.args) || o.args.some((a) => typeof a !== "string"))) {
      throw new Error(`${path.basename(file)}: command step args must be a list of strings.`);
    }
    const takes = normalizePorts(o.takes ?? o.inputs, { name: "text", kind: "text", description: "Input text" });
    const makes = normalizePorts(o.makes ?? o.outputs, { name: "text", kind: "text", description: "Command output" });
    const command = o.command.trim();
    const argTemplates = (o.args as string[] | undefined) ?? [];
    const outPort = makes[0] ?? { name: "text", kind: "text" as ValueKind, description: "Output" };
    const runs = trusted ? undefined : ({ ok: false, why: "Command steps are disabled until this configuration is trusted." } as const);
    return {
      ...base,
      takes,
      makes,
      params,
      lane: "instant",
      tool: null,
      kind: "native",
      ...(runs ? { runs } : {}),
      args: notNeededArgs,
      outputs: notNeededOutputs,
      run: async (inputs: Inputs, stepParams: Record<string, unknown>): Promise<Inputs> => {
        if (!trusted) throw new Error("Command steps are disabled until this configuration is trusted.");
        const resolvedArgs = argTemplates.map((a) => interpolate(a, inputs, stepParams));
        const { stdout } = await execFile(command, resolvedArgs, { timeout: 60_000, maxBuffer: 10 * 1024 * 1024 });
        const out = stdout.trimEnd();
        return { [outPort.name]: { kind: outPort.kind, id: out || base.id, data: { text: out, stdout: out } } };
      },
    };
  }

  if (kind === "workflow") {
    if (typeof o.workflow !== "string" || !o.workflow.trim()) throw new Error(`${path.basename(file)}: workflow step needs workflow id.`);
    return {
      ...base,
      takes: [],
      makes: [],
      params,
      lane: "instant",
      tool: null,
      kind: "native",
      workflow: { id: o.workflow.trim(), ...(typeof o.preset === "string" && o.preset.trim() ? { preset: o.preset.trim() } : {}) },
      args: notNeededArgs,
      outputs: notNeededOutputs,
    };
  }

  throw new Error(`${path.basename(file)}: kind must be "prompt", "command", or "workflow".`);
}

function parseCodeStep(file: string, trusted: boolean): StepDef {
  let mod: unknown;
  try {
    const resolved = path.resolve(file);
    delete nodeRequire.cache[resolved];
    const loaded = nodeRequire(resolved) as Record<string, unknown>;
    mod = loaded && typeof loaded === "object" && "default" in loaded ? loaded.default : loaded;
  } catch (error) {
    throw new Error(`Could not load ${path.basename(file)}: ${(error as Error).message}`);
  }
  if (!mod || typeof mod !== "object" || Array.isArray(mod)) throw new Error(`${path.basename(file)} must export a step object.`);
  const o = mod as Record<string, unknown>;
  const base = baseFields(o, file);
  if (typeof o.run !== "function") throw new Error(`${path.basename(file)}: code step must export a run function.`);
  const takes = normalizePorts(o.takes ?? o.inputs, null);
  const makes = normalizePorts(o.makes ?? o.outputs, { name: "text", kind: "text", description: "Output" });
  const params = normalizeParams(o.params ?? o.settings);
  const fn = o.run as (inputs: Inputs, params: Record<string, unknown>, ctx: RunContext) => Promise<Inputs> | Inputs;
  const runs = trusted ? undefined : ({ ok: false, why: "Code steps are disabled until this configuration is trusted." } as const);
  return {
    ...base,
    takes,
    makes,
    params,
    lane: "instant",
    tool: null,
    kind: "native",
    ...(runs ? { runs } : {}),
    args: notNeededArgs,
    outputs: notNeededOutputs,
    run: async (inputs: Inputs, stepParams: Record<string, unknown>, ctx: RunContext): Promise<Inputs> => {
      if (!trusted) throw new Error("Code steps are disabled until this configuration is trusted.");
      return await fn(inputs, stepParams, ctx);
    },
  };
}

/** Loads step definitions from `<folder>/steps/`, turning broken files into disabled problem nodes instead of throwing. */
export function loadUserSteps(folder: string, trusted = true): { steps: StepDef[]; problems: StepProblem[] } {
  const dir = path.join(folder, "steps");
  if (!existsSync(dir)) return { steps: [], problems: [] };
  const entries = readdirSync(dir).sort();
  const steps: StepDef[] = [];
  const problems: StepProblem[] = [];
  const seen = new Set<string>();

  for (const name of entries) {
    const isJson = name.endsWith(".step.json");
    const isCode = name.endsWith(".step.mjs") || name.endsWith(".step.js");
    if (!isJson && !isCode) continue;
    const file = path.join(dir, name);
    const fallbackId = name.replace(/\.step\.(json|mjs|js)$/, "").toLowerCase().replace(/[^a-z0-9:-]+/g, "-") || "broken-step";
    try {
      const def = isJson ? parseJsonStep(file, trusted) : parseCodeStep(file, trusted);
      if (seen.has(def.id)) throw new Error(`${name}: duplicate step id "${def.id}".`);
      seen.add(def.id);
      steps.push(def);
    } catch (error) {
      const why = (error as Error).message;
      const id = seen.has(fallbackId) ? `${fallbackId}-${steps.length + 1}` : fallbackId;
      seen.add(id);
      problems.push({ id, name, file, why });
      steps.push(brokenStep(id, name, why));
    }
  }
  return { steps, problems };
}
