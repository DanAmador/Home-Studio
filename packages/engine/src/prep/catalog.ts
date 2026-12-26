import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js";
import { outputNameProblem, type PrepModuleManifest } from "@homestudio/contract/prep";
import { describeMachine, type Machine, runsHere, thisMachine } from "./machine";

/**
 * The prep modules this engine knows (ticket 153): every `prep-module.json` one level down in the folders it is
 * given. A folder is one module (its own `prep-module.json`) or a folder of modules. Built-ins sit in the repo's
 * `packages/prep-modules/`; the owner's, and any a shell or a producer ships, are in the config's
 * `prep.moduleFolders`. Each manifest is validated and its requirements are asked of this machine once per scan,
 * and a bad or duplicate one is kept with its error and not dropped silently.
 */

export const MANIFEST = "prep-module.json";

/** One module folder as the scan found it. */
export interface CatalogEntry {
  /** The manifest's id; for one that couldn't be read, its folder's name. */
  id: string;
  dir: string;
  /** Found in a built-in folder: only these may run an engine function (`run.builtin`). */
  builtin: boolean;
  manifest: PrepModuleManifest | null;
  /** Why it can't be used at all: not JSON, not a manifest, a duplicate id. Null when the manifest is good. */
  error: string | null;
  /** Whether its requirements hold on this machine, as of the scan. Null for an entry with an error. */
  runs: { ok: true } | { ok: false; why: string } | null;
}

/** A module a capability can be answered with: its manifest, and whether it can run here. */
export interface Candidate {
  manifest: PrepModuleManifest;
  dir: string;
  runs: { ok: true } | { ok: false; why: string };
}

/** What planning reads of the modules: their candidates by capability, and every capability there is. */
export interface CatalogView {
  candidates(capability: string): Candidate[];
  capabilities(): string[];
  /** "darwin arm64, metal": where requirements were asked, for a `why`. */
  where: string;
}

const PART = "[a-z0-9]+(?:-[a-z0-9]+)*";
const ID = new RegExp(`^${PART}\\.${PART}$`);
const NAME = new RegExp(`^${PART}$`);
const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const MEDIA = ["video", "audio", "image"];
const OS = ["darwin", "linux", "win32"];
const ARCH = ["arm64", "x64"];
const GPU = ["metal", "cuda", "directml"];

const ajv = new Ajv2020({ strict: false, allErrors: true, useDefaults: true });
ajv.addFormat("path", true);

const validators = new Map<string, ValidateFunction>();

/** The params a step gave a module, checked against its schema, with the schema's defaults applied: what the request carries and the key hashes. */
export function paramsWithDefaults(manifest: PrepModuleManifest, given: Record<string, unknown>): { params: Record<string, unknown> } | { error: string } {
  const at = `${manifest.id}@${manifest.version}`;
  let validate = validators.get(at);
  if (!validate) validators.set(at, (validate = ajv.compile(structuredClone(manifest.params))));
  const params = structuredClone(given);
  if (validate(params)) return { params };
  return { error: `${manifest.id}'s params don't fit: ${ajv.errorsText(validate.errors, { dataVar: "params" })}.` };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string" && s !== "");

/** A manifest as it was read, or the first thing wrong with it, in words that name the field. */
export function validateManifest(raw: unknown): PrepModuleManifest | string {
  if (!isObject(raw)) return `${MANIFEST} must be a JSON object.`;
  const m = raw;
  if (typeof m.id !== "string" || !ID.test(m.id)) return 'id must be "<capability>.<implementation>", lowercase letters, digits and single dashes: "people-boxes.vision".';
  if (typeof m.version !== "string" || !SEMVER.test(m.version)) return `version must be a semver, "1.0.0"; ${JSON.stringify(m.version)} isn't one.`;
  if (typeof m.name !== "string" || m.name.trim() === "") return "name must say what the module is called.";
  if (m.about !== undefined && typeof m.about !== "string") return "about must be text.";
  if (typeof m.capability !== "string" || m.capability !== m.id.split(".")[0]) return `capability must be the first part of the id, "${m.id.split(".")[0]}".`;
  if (typeof m.priority !== "number" || !Number.isFinite(m.priority)) return "priority must be a number: higher wins among the modules that can run here.";
  if (!Array.isArray(m.takes)) return "takes must be a list (empty for a module that reads nothing).";
  const takes = new Set<string>();
  for (const [i, t] of m.takes.entries()) {
    const at = `takes[${i}]`;
    if (!isObject(t) || typeof t.name !== "string" || t.name === "") return `${at}.name must name the key it is handed under.`;
    if (takes.has(t.name)) return `${at}.name "${t.name}" is taken twice.`;
    takes.add(t.name);
    if (typeof t.kind !== "string" || t.kind === "") return `${at}.kind must be "recording", "artifact" or a track kind.`;
    if (t.format !== undefined && typeof t.format !== "string") return `${at}.format must be text.`;
    if (t.kind === "artifact" && t.format === undefined) return `${at} takes an artifact, so it must say which: format.`;
    if (t.media !== undefined && (t.kind !== "recording" || !Array.isArray(t.media) || t.media.length === 0 || !t.media.every((x) => MEDIA.includes(x as string)))) return `${at}.media is for a recording, and lists video, audio or image.`;
    if (t.sound !== undefined && (t.kind !== "recording" || typeof t.sound !== "boolean")) return `${at}.sound is for a recording, true or false.`;
    if (t.optional !== undefined && typeof t.optional !== "boolean") return `${at}.optional must be true or false.`;
  }
  if (!Array.isArray(m.makes) || m.makes.length === 0) return "makes must list at least one output.";
  const makes = new Set<string>();
  for (const [i, o] of m.makes.entries()) {
    const at = `makes[${i}]`;
    if (!isObject(o) || typeof o.name !== "string" || !NAME.test(o.name)) return `${at}.name must be lowercase letters, digits and single dashes: it ends a file's name.`;
    if (makes.has(o.name)) return `${at}.name "${o.name}" is made twice.`;
    const reserved = outputNameProblem(o.name, m.capability);
    if (reserved) return `${at}.name: ${reserved}`;
    makes.add(o.name);
    if (typeof o.kind !== "string" || o.kind === "" || o.kind === "recording") return `${at}.kind must be "artifact" or a track kind.`;
    if (o.format !== undefined && typeof o.format !== "string") return `${at}.format must be text.`;
    if (o.kind === "artifact" && o.format === undefined) return `${at} makes an artifact, so it must say which: format.`;
    if (o.ext !== undefined && (typeof o.ext !== "string" || !/^[a-z0-9]+$/.test(o.ext))) return `${at}.ext must be an extension without its dot.`;
    if (o.transient !== undefined && typeof o.transient !== "boolean") return `${at}.transient must be true or false.`;
    if (o.labels !== undefined && !strings(o.labels)) return `${at}.labels must be a list of names.`;
  }
  if (!isObject(m.params) || m.params.type !== "object" || !isObject(m.params.properties)) return 'params must be a JSON Schema for one object: { "type": "object", "properties": {…} }.';
  try {
    ajv.compile(structuredClone(m.params));
  } catch (error) {
    return `params isn't a JSON Schema: ${(error as Error).message}.`;
  }
  const r = m.requires;
  if (!isObject(r)) return "requires must be an object (empty when it runs anywhere).";
  const oneOf = (key: string, all: string[]) => r[key] === undefined || (Array.isArray(r[key]) && (r[key] as unknown[]).every((x) => all.includes(x as string))) ? null : `requires.${key} lists ${all.join(", ")}.`;
  const bad = oneOf("os", OS) ?? oneOf("arch", ARCH) ?? oneOf("gpu", GPU);
  if (bad) return bad;
  if (r.binaries !== undefined && !strings(r.binaries)) return "requires.binaries must be a list of program names.";
  if (r.env !== undefined && !strings(r.env)) return "requires.env must be a list of variable names.";
  if (r.memoryGB !== undefined && (typeof r.memoryGB !== "number" || r.memoryGB <= 0)) return "requires.memoryGB must be a number of gigabytes.";
  if (r.check !== undefined && (!strings(r.check) || r.check.length === 0)) return "requires.check must be a command and its arguments.";
  const run = m.run;
  if (!isObject(run)) return "run must say how it runs: a command, or a built-in.";
  if (typeof run.builtin === "string" && run.builtin !== "") {
    if (run.command !== undefined) return "run is a command or a built-in, not both.";
  } else {
    if (!strings(run.command) || run.command.length === 0) return 'run.command must be the program and its arguments: ["node", "run.mjs"].';
    if (run.setup !== undefined && (!strings(run.setup) || run.setup.length === 0)) return "run.setup must be a command and its arguments.";
    if (run.env !== undefined && (!isObject(run.env) || !Object.values(run.env).every((v) => typeof v === "string"))) return "run.env must map names to text.";
  }
  if (m.models !== undefined && !strings(m.models)) return "models must be a list of the engine's model ids.";
  if (m.timeout !== undefined && (!isObject(m.timeout) || typeof m.timeout.base !== "number" || typeof m.timeout.perMinute !== "number" || m.timeout.base < 0 || m.timeout.perMinute < 0)) return "timeout must be { base, perMinute } in seconds.";
  return m as unknown as PrepModuleManifest;
}

export interface PrepCatalogOptions {
  /** The repo's own folders (`packages/prep-modules`): the only ones whose manifests may name a built-in. */
  builtin?: string[];
  /** The config's `prep.moduleFolders`, and any a shell or a producer ships. */
  folders?: string[];
  machine?: Machine;
  log?: (message: string) => void;
}

/** Every prep module found, kept with its errors. `scan` again to pick up a new folder or a module that became runnable. */
export class PrepCatalog implements CatalogView {
  private list: CatalogEntry[] = [];
  readonly machine: Machine;

  constructor(private readonly options: PrepCatalogOptions = {}) {
    this.machine = options.machine ?? thisMachine();
  }

  get where(): string {
    return describeMachine(this.machine);
  }

  /** Reads every folder again and asks each module's requirements of this machine. Folders that aren't there are skipped. */
  async scan(): Promise<CatalogEntry[]> {
    const found: CatalogEntry[] = [];
    for (const [folders, builtin] of [[this.options.builtin ?? [], true], [this.options.folders ?? [], false]] as const) {
      for (const folder of folders) for (const dir of await moduleDirs(folder)) found.push(await this.read(dir, builtin));
    }
    // A duplicate id: the built-in is kept and the other is an error; two that aren't built in are both errors.
    const byId = new Map<string, CatalogEntry[]>();
    for (const e of found) if (e.manifest) byId.set(e.id, [...(byId.get(e.id) ?? []), e]);
    for (const [id, same] of byId) {
      if (same.length < 2) continue;
      const kept = same.find((e) => e.builtin) ?? null;
      for (const e of same) {
        if (e === kept) continue;
        e.error = kept ? `The id "${id}" is the built-in module's already (${kept.dir}); the built-in is kept.` : `The id "${id}" is in ${same.length} folders (${same.map((x) => x.dir).join(", ")}).`;
        e.manifest = null;
        e.runs = null;
      }
    }
    // A name a built-in module makes is its capability's sidecar: another capability's module making it would write over it.
    const builtinMade = new Map<string, string>();
    for (const e of found) if (e.builtin && e.manifest) for (const make of e.manifest.makes) builtinMade.set(make.name, e.manifest.capability);
    for (const e of found) {
      if (e.builtin || !e.manifest) continue;
      const clash = e.manifest.makes.find((make) => builtinMade.has(make.name) && builtinMade.get(make.name) !== e.manifest!.capability);
      if (!clash) continue;
      e.error = `It makes "${clash.name}", which the built-in ${builtinMade.get(clash.name)} module makes: name the output something else.`;
      e.manifest = null;
    }
    for (const e of found) {
      if (!e.manifest) continue;
      e.runs = await runsHere(e.manifest.requires, this.machine, e.dir);
    }
    for (const e of found) if (e.error) this.options.log?.(`Prep module ${e.dir}: ${e.error}`);
    this.list = found;
    return this.entries();
  }

  /** Every entry of the last scan, valid or not, in the order found. */
  entries(): CatalogEntry[] {
    return this.list.map((e) => ({ ...e }));
  }

  /** The module with this id, if it is a good one. */
  get(id: string): Candidate | null {
    const e = this.list.find((x) => x.manifest?.id === id);
    return e?.manifest && e.runs ? { manifest: e.manifest, dir: e.dir, runs: e.runs } : null;
  }

  candidates(capability: string): Candidate[] {
    return this.list.flatMap((e) => (e.manifest && e.runs && e.manifest.capability === capability ? [{ manifest: e.manifest, dir: e.dir, runs: e.runs }] : []));
  }

  capabilities(): string[] {
    return [...new Set(this.list.flatMap((e) => (e.manifest ? [e.manifest.capability] : [])))].sort();
  }

  private async read(dir: string, builtin: boolean): Promise<CatalogEntry> {
    const entry: CatalogEntry = { id: path.basename(dir), dir, builtin, manifest: null, error: null, runs: null };
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(path.join(dir, MANIFEST), "utf8"));
    } catch (error) {
      return { ...entry, error: `${MANIFEST} isn't JSON: ${(error as Error).message}` };
    }
    const checked = validateManifest(raw);
    if (typeof checked === "string") return { ...entry, error: checked };
    if ("builtin" in checked.run && !builtin) return { ...entry, id: checked.id, error: 'run.builtin is for the modules in the repo: this one must be a command.' };
    return { ...entry, id: checked.id, manifest: checked };
  }
}

/** The folders under `folder` that hold a manifest: the folder itself when it holds one, else its subfolders. */
async function moduleDirs(folder: string): Promise<string[]> {
  const has = (dir: string) => readFile(path.join(dir, MANIFEST)).then(() => true, () => false);
  if (await has(folder)) return [folder];
  const names = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const dirs: string[] = [];
  for (const e of names.filter((n) => n.isDirectory() && !n.name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name))) if (await has(path.join(folder, e.name))) dirs.push(path.join(folder, e.name));
  return dirs;
}
