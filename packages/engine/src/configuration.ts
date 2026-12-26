import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ConfigurationBundle, ConfigurationRiskyStep, RunPreset, Workflow } from "@homestudio/contract/api";
import type { PrepRecipe } from "@homestudio/contract/prep";
import { isPackaged, pluginFolders, programFile } from "./program-root";
import type { StepDef } from "./workflows/nodes";
import { loadUserSteps, type StepProblem } from "./workflows/user-steps";

/**
 * A configuration (643): a folder the app loads when it starts. `configuration.json` gives its name, look, project kinds and the
 * built-in parts it turns on; its `workflows/`, `presets/`, `steps/` and `brand-kits/` folders hold what it brings of its own.
 * What it does not name is not offered anywhere: the lists are built from it, and a part asked for by name is not found.
 *
 *   workflows/<id>.json   a workflow of its own, listed with the ones it turns on
 *   presets/<workflow id>.json   `{ presets }` added to that workflow's own
 *   steps/, brand-kits/   defined here; read by the tickets that follow (user-made steps; brand kits)
 */
export type Parts<T> = "all" | T;

export interface ConfigurationFile {
  id: string;
  name: string;
  /** The name of its look (a brand kit's id). */
  look: string;
  /** The kinds New project offers, in this order (`PROJECT_KINDS`); the page leaves out one it has no words for. */
  projectKinds: string[];
  /** False hides the owner's and developer's parts of the page until they are switched on in Settings. Left out, they show. */
  ownerTools?: boolean;
  /** Questions (by input id) a run form asks without insisting on an answer: `cast` where not every recording is a show. */
  optionalQuestions?: string[];
  /** When true, Switch and alternate configurations are hidden (646). */
  fixed?: boolean;
  /** Whether command and code steps in `<folder>/steps/` are allowed to run (642, 647). Defaults to true for local folders. */
  trusted?: boolean;
  /** Its default store folder (636), named in the Documents folder: `HomeStudio Comedian`. Left out, the store the app always had (`~/HomeStudio`). */
  store?: string;
  /** The one project a first start puts in an empty store: its name, title and kind. Left out, the store starts empty. */
  sample?: { name: string; title: string; kind: "show" | "tutorial" | "trailer" | "blank" };
  /** Words belonging only to other configurations that must never appear in this configuration's lists/screens (638). */
  forbiddenWords?: string[];
  parts: {
    /** Built-in workflows turned on, by id. */
    workflows: Parts<string[]>;
    /** Built-in steps turned on, by id. */
    steps: Parts<string[]>;
    /** Per workflow, the presets turned on; a workflow not named keeps all of its own. */
    presets: Parts<Record<string, string[]>>;
    /** Per workflow, the preset a run opens on when the workflow's own is turned off. */
    defaultPresets?: Record<string, string>;
    /** Which producers' adapters may be listed (`unity`, `browser`, `command`). */
    producers: Parts<string[]>;
    /** Which destinations are enabled (`youtube`). Defaults to "all". */
    destinations?: Parts<string[]>;
    /** Which brand kit looks are offered. Defaults to "all". */
    looks?: Parts<string[]>;
  };
}

export interface Configuration extends ConfigurationFile {
  /** The folder it was read from. */
  folder: string;
  /** Workflows of its own (its `workflows/` folder). */
  ownWorkflows: Workflow[];
  /** Presets of its own, by workflow id (its `presets/` folder). */
  ownPresets: Record<string, Workflow["presets"]>;
  /** Saved run presets of its own, by workflow id (its `run-presets/` folder, 645). */
  ownRunPresets: Record<string, RunPreset[]>;
  /** Prep recipes of its own (its `preps/` folder, 645). */
  ownPreps: PrepRecipe[];
  /** Brand kits of its own (its `brand-kits/` folder), keyed by kit id. */
  ownBrands: Record<string, unknown>;
  /** Steps loaded from its `steps/` folder (644), including disabled entries for broken step files. */
  ownSteps: StepDef[];
  /** Invalid step files in `steps/`, recorded with their error reason instead of stopping startup. */
  stepProblems: StepProblem[];
}

/** The folder of the configurations that ship. */
export const CONFIGURATIONS = programFile("configurations");
export const DEFAULT_CONFIGURATION = "everything";
/** What a release opens as (854): the general editor. Everything stays the default of a dev start, a test and an older settings file. */
export const RELEASE_CONFIGURATION = "editor";

/**
 * The configuration a first start writes into the new settings file, when nothing else names one: the editor for a release
 * (a program folder, `pnpm start`, which runs the app's `start` script, or HOMESTUDIO_RELEASE=1), none for `pnpm dev` and tests (Everything).
 * HOMESTUDIO_RELEASE=0 turns it off. Only a fresh store: a settings file that exists is never rewritten.
 */
export function firstStartConfiguration(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.HOMESTUDIO_RELEASE === "0") return undefined;
  return env.HOMESTUDIO_RELEASE === "1" || isPackaged(env) || env.npm_lifecycle_event === "start" ? RELEASE_CONFIGURATION : undefined;
}

export class ConfigurationError extends Error {}

const ID = /^[a-z0-9][a-z0-9-]*$/;
const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new ConfigurationError(`${file} can't be read: ${(error as Error).message}`);
  }
};
const listOf = (raw: unknown, where: string): Parts<string[]> => {
  if (raw === "all") return "all";
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== "string")) throw new ConfigurationError(`${where} must be "all" or a list of ids.`);
  return raw as string[];
};

/** Reads one configuration from a folder. Throws a `ConfigurationError` that says what is wrong with it. */
export function readConfiguration(folder: string): Configuration {
  const file = path.join(folder, "configuration.json");
  if (!existsSync(file)) throw new ConfigurationError(`${folder} is not a configuration: it has no configuration.json.`);
  const o = readJson(file) as Record<string, unknown>;
  if (typeof o.id !== "string" || !ID.test(o.id)) throw new ConfigurationError(`${file}: id must be lowercase letters, digits and dashes.`);
  if (typeof o.name !== "string" || o.name.trim() === "") throw new ConfigurationError(`${file}: name must be words.`);
  const parts = (o.parts ?? {}) as Record<string, unknown>;
  const presets = parts.presets ?? "all";
  if (presets !== "all" && (typeof presets !== "object" || presets === null || Array.isArray(presets))) throw new ConfigurationError(`${file}: parts.presets must be "all" or { workflow: [preset ids] }.`);
  const own = (sub: string) => (existsSync(path.join(folder, sub)) ? readdirSync(path.join(folder, sub)).filter((n) => n.endsWith(".json")).sort() : []);
  const ownPresets: Configuration["ownPresets"] = {};
  for (const n of own("presets")) ownPresets[n.slice(0, -5)] = ((readJson(path.join(folder, "presets", n)) as { presets?: Workflow["presets"] }).presets ?? []) as Workflow["presets"];
  const ownRunPresets: Configuration["ownRunPresets"] = {};
  for (const n of own("run-presets")) ownRunPresets[n.slice(0, -5)] = ((readJson(path.join(folder, "run-presets", n)) as { presets?: RunPreset[] }).presets ?? []) as RunPreset[];
  const ownPreps: PrepRecipe[] = own("preps").map((n) => readJson(path.join(folder, "preps", n)) as PrepRecipe);
  const ownBrands: Configuration["ownBrands"] = {};
  for (const n of own("brand-kits")) ownBrands[n.slice(0, -5)] = readJson(path.join(folder, "brand-kits", n));
  const trusted = o.trusted !== false;
  const { steps: ownSteps, problems: stepProblems } = loadUserSteps(folder, trusted);
  return {
    id: o.id,
    name: o.name,
    look: typeof o.look === "string" ? o.look : o.id,
    projectKinds: Array.isArray(o.projectKinds) ? (o.projectKinds as string[]) : [],
    ...(typeof o.ownerTools === "boolean" ? { ownerTools: o.ownerTools } : {}),
    ...(Array.isArray(o.optionalQuestions) ? { optionalQuestions: o.optionalQuestions.filter((q): q is string => typeof q === "string") } : {}),
    fixed: o.fixed === true,
    trusted,
    ...(typeof o.store === "string" && o.store.trim() && !/[\\/]/.test(o.store) ? { store: o.store.trim() } : {}),
    ...(o.sample && typeof o.sample === "object" && typeof (o.sample as Record<string, unknown>).name === "string" && ID.test((o.sample as { name: string }).name) ? { sample: o.sample as Configuration["sample"] } : {}),
    ...(Array.isArray(o.forbiddenWords) ? { forbiddenWords: o.forbiddenWords.filter((w): w is string => typeof w === "string") } : {}),
    parts: {
      workflows: listOf(parts.workflows ?? "all", `${file}: parts.workflows`),
      steps: listOf(parts.steps ?? "all", `${file}: parts.steps`),
      presets: presets as Configuration["parts"]["presets"],
      ...(parts.defaultPresets ? { defaultPresets: parts.defaultPresets as Record<string, string> } : {}),
      producers: listOf(parts.producers ?? "all", `${file}: parts.producers`),
      destinations: listOf(parts.destinations ?? "all", `${file}: parts.destinations`),
      looks: listOf(parts.looks ?? "all", `${file}: parts.looks`),
    },
    folder,
    ownWorkflows: own("workflows").map((n) => ({ ...(readJson(path.join(folder, "workflows", n)) as Workflow), from: "configuration" as const })),
    ownPresets,
    ownRunPresets,
    ownPreps,
    ownBrands,
    ownSteps,
    stepProblems,
  };
}

/**
 * The configuration a setting names: one by its id (`comedian`; shipped, or brought by a plug-in), or a folder's absolute path (`~` and relative
 * paths are resolved by the caller). Nothing named is `everything`, which is the app as it was.
 */
export function loadConfiguration(named: string | undefined, root: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): Configuration {
  const name = named?.trim() || DEFAULT_CONFIGURATION;
  const byId = ID.test(name);
  const folder = byId ? (configurationFolders(env).get(name) ?? path.join(programFile("configurations", env), name)) : path.resolve(root, name);
  if (!existsSync(folder)) throw new ConfigurationError(`No configuration "${name}": ${folder} is not a folder.${byId ? ` The ones here are ${shipped(env).join(", ")}.` : ""}`);
  const loaded = readConfiguration(folder);
  return env.HOMESTUDIO_CONFIGURATION_FIXED === "1" ? { ...loaded, fixed: true } : loaded;
}

/** Each configuration that can be named by its id, with its folder: the ones that ship, then each plug-in's; the first of an id wins. */
function configurationFolders(env: NodeJS.ProcessEnv): Map<string, string> {
  const found = new Map<string, string>();
  for (const root of [programFile("configurations", env), ...pluginFolders(env).map((plugin) => path.join(plugin, "configurations"))]) {
    if (!existsSync(root)) continue;
    for (const id of readdirSync(root)) {
      if (!found.has(id) && existsSync(path.join(root, id, "configuration.json"))) found.set(id, path.join(root, id));
    }
  }
  return found;
}

/** The ids of the configurations here: the ones that ship and the ones the plug-ins beside the app bring. */
export function shipped(env: NodeJS.ProcessEnv = process.env): string[] {
  return [...configurationFolders(env).keys()].sort();
}

const has = (parts: Parts<string[]>, id: string) => parts === "all" || parts.includes(id);

/** Whether the configuration turns a built-in step on. */
export const offersStep = (c: Configuration, id: string) => has(c.parts.steps, id);
/** Whether it lists a producer that films with this adapter. */
export const offersAdapter = (c: Configuration, adapter: string) => has(c.parts.producers, adapter);
/** Whether it enables a destination (such as "youtube"). */
export const offersDestination = (c: Configuration, id: string) => has(c.parts.destinations ?? "all", id);
/** Whether it offers a brand kit look (listed in parts.looks or bundled in its own brand-kits/). */
export const offersLook = (c: Configuration, id: string) => has(c.parts.looks ?? "all", id) || Object.hasOwn(c.ownBrands, id);

/** A built-in workflow as the configuration offers it: its presets cut to those turned on, its own added; null when it is not offered. */
export function offeredWorkflow(c: Configuration, w: Workflow): Workflow | null {
  if (!has(c.parts.workflows, w.id)) return null;
  const extra = c.ownPresets[w.id] ?? [];
  const allowed = c.parts.presets === "all" ? null : (c.parts.presets[w.id] ?? null);
  if (!w.presets && extra.length === 0) return w;
  const presets = [...(w.presets ?? []), ...extra].filter((p) => allowed === null || extra.some((e) => e.id === p.id) || allowed.includes(p.id));
  if (presets.length === (w.presets ?? []).length && extra.length === 0) return w;
  const fallback = c.parts.defaultPresets?.[w.id];
  const defaultPreset = w.defaultPreset && presets.some((p) => p.id === w.defaultPreset) ? w.defaultPreset : (fallback && presets.some((p) => p.id === fallback) ? fallback : presets[0]?.id);
  const { defaultPreset: _d, ...rest } = w;
  return { ...rest, presets, ...(defaultPreset ? { defaultPreset } : {}) };
}

// The one the running engine started with. It is set once at start-up (`useConfiguration`); until then, and in a test that
// starts nothing, it is Everything, so a caller that doesn't know about configurations sees the app as it was.
let active: Configuration | null = null;
export const activeConfiguration = (): Configuration => (active ??= loadConfiguration(DEFAULT_CONFIGURATION));
export function useConfiguration(c: Configuration | null | undefined): void {
  active = c ?? null;
}

/** Reloads the currently active configuration from disk, preserving whether it is fixed. */
export function reloadActiveConfiguration(): Configuration {
  const cur = activeConfiguration();
  const next = readConfiguration(cur.folder);
  const resolved = cur.fixed ? { ...next, fixed: true } : next;
  useConfiguration(resolved);
  return resolved;
}

function writeIntoConfig(sub: string, id: string, data: unknown): void {
  const dir = path.join(activeConfiguration().folder, sub);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${id}.json`), `${JSON.stringify(data, null, 2)}\n`, "utf8");
  reloadActiveConfiguration();
}

export function writeConfigurationWorkflow(workflow: Workflow): void {
  const { builtin: _b, from: _f, ...clean } = workflow;
  writeIntoConfig("workflows", workflow.id, clean);
}

export function writeConfigurationRunPresets(workflowId: string, presets: RunPreset[]): void {
  writeIntoConfig("run-presets", workflowId, { presets });
}

export function writeConfigurationPrep(recipe: PrepRecipe): void {
  writeIntoConfig("preps", recipe.id, recipe);
}

const SAFE_ENTRY = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

function readJsonMap(folder: string, sub: string): Record<string, unknown> {
  const dir = path.join(folder, sub);
  if (!existsSync(dir)) return {};
  const out: Record<string, unknown> = {};
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    out[name] = readJson(path.join(dir, name));
  }
  return out;
}

/** Packs the active configuration folder into one portable file (647): never credentials, `.env` or footage. */
export function exportConfigurationBundle(c: Configuration = activeConfiguration()): ConfigurationBundle {
  const configJson = readJson(path.join(c.folder, "configuration.json")) as Record<string, unknown>;
  const { trusted: _trusted, ...cleanConfig } = configJson;
  const stepsDir = path.join(c.folder, "steps");
  const steps: ConfigurationBundle["steps"] = {};
  if (existsSync(stepsDir)) {
    for (const name of readdirSync(stepsDir).sort()) {
      if (name.endsWith(".step.json")) steps[name] = readJson(path.join(stepsDir, name)) as Record<string, unknown>;
      else if (name.endsWith(".step.mjs") || name.endsWith(".step.js")) steps[name] = readFileSync(path.join(stepsDir, name), "utf8");
    }
  }
  return {
    kind: "homestudio-configuration",
    version: 1,
    configuration: cleanConfig,
    workflows: readJsonMap(c.folder, "workflows"),
    steps,
    presets: readJsonMap(c.folder, "presets"),
    runPresets: readJsonMap(c.folder, "run-presets"),
    preps: readJsonMap(c.folder, "preps"),
    brands: readJsonMap(c.folder, "brand-kits"),
  };
}

/** Validates an exported bundle and lists every command/code step it brings before unpacking (647). */
export function inspectConfigurationBundle(raw: unknown): {
  bundle: ConfigurationBundle;
  summary: { id: string; name: string; counts: { steps: number; workflows: number; presets: number; preps: number; looks: number } };
  riskySteps: ConfigurationRiskyStep[];
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ConfigurationError("Configuration file must be a JSON object.");
  const b = raw as Record<string, unknown>;
  if (b.kind !== "homestudio-configuration" || b.version !== 1) throw new ConfigurationError("Not a valid HomeStudio configuration file.");
  const cfg = b.configuration;
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) throw new ConfigurationError("Configuration file is missing configuration metadata.");
  const meta = cfg as Record<string, unknown>;
  if (typeof meta.id !== "string" || !ID.test(meta.id)) throw new ConfigurationError("Configuration id must use lowercase letters, digits and dashes.");
  if (typeof meta.name !== "string" || !meta.name.trim()) throw new ConfigurationError("Configuration name is required.");

  const dict = (v: unknown, label: string): Record<string, unknown> => {
    if (v === undefined) return {};
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new ConfigurationError(`${label} must be an object.`);
    return v as Record<string, unknown>;
  };

  const bundle: ConfigurationBundle = {
    kind: "homestudio-configuration",
    version: 1,
    configuration: meta,
    workflows: dict(b.workflows, "workflows"),
    steps: dict(b.steps, "steps") as ConfigurationBundle["steps"],
    presets: dict(b.presets, "presets"),
    runPresets: dict(b.runPresets, "runPresets"),
    preps: dict(b.preps, "preps"),
    brands: dict(b.brands, "brands"),
  };

  const riskySteps: ConfigurationRiskyStep[] = [];
  for (const [file, content] of Object.entries(bundle.steps)) {
    if (!SAFE_ENTRY.test(file)) throw new ConfigurationError(`Invalid step filename "${file}".`);
    if (file.endsWith(".step.mjs") || file.endsWith(".step.js")) {
      const stem = file.replace(/\.step\.(mjs|js)$/, "");
      riskySteps.push({ id: stem, name: stem, kind: "code", detail: file });
    } else if (file.endsWith(".step.json")) {
      const obj = (typeof content === "string" ? JSON.parse(content) : content) as Record<string, unknown>;
      if (obj?.kind === "command") {
        const cmd = typeof obj.command === "string" ? obj.command : "";
        const args = Array.isArray(obj.args) ? obj.args.map(String).join(" ") : "";
        const id = typeof obj.id === "string" ? obj.id : file.replace(/\.step\.json$/, "");
        const name = typeof obj.name === "string" ? obj.name : id;
        riskySteps.push({ id, name, kind: "command", detail: [cmd, args].filter(Boolean).join(" ") });
      }
    }
  }

  return {
    bundle,
    summary: {
      id: meta.id,
      name: meta.name.trim(),
      counts: {
        steps: Object.keys(bundle.steps).length,
        workflows: Object.keys(bundle.workflows).length,
        presets: Object.keys(bundle.presets).length + Object.keys(bundle.runPresets ?? {}).length,
        preps: Object.keys(bundle.preps ?? {}).length,
        looks: Object.keys(bundle.brands).length,
      },
    },
    riskySteps,
  };
}

/** Unpacks a validated bundle under `<targetRoot>/<id>` with `trusted` recorded on disk and loads it (647). */
export function unpackConfigurationBundle(targetRoot: string, raw: unknown, trusted: boolean): Configuration {
  const { bundle, summary } = inspectConfigurationBundle(raw);
  const dest = path.join(targetRoot, summary.id);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  writeFileSync(path.join(dest, "configuration.json"), `${JSON.stringify({ ...bundle.configuration, trusted }, null, 2)}\n`, "utf8");

  const writeDict = (sub: string, items: Record<string, unknown>) => {
    const entries = Object.entries(items);
    if (entries.length === 0) return;
    const dir = path.join(dest, sub);
    mkdirSync(dir, { recursive: true });
    for (const [name, content] of entries) {
      if (!SAFE_ENTRY.test(name)) throw new ConfigurationError(`Invalid entry filename "${name}" in ${sub}.`);
      const text = typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`;
      writeFileSync(path.join(dir, name), text, "utf8");
    }
  };

  writeDict("workflows", bundle.workflows);
  writeDict("steps", bundle.steps);
  writeDict("presets", bundle.presets);
  writeDict("run-presets", bundle.runPresets ?? {});
  writeDict("preps", bundle.preps ?? {});
  writeDict("brand-kits", bundle.brands);
  return readConfiguration(dest);
}
