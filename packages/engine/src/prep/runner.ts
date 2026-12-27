import { modelsDir } from "../config";
import { hostMedia } from "../media";
import { startProgram, stopTree } from "../processes";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { MadeBy, PrepJobStep, PrepStepState, Recording } from "@homestudio/contract/api";
import type { PrepLine, PrepMake, PrepTrackShape, PrepModuleManifest, PrepRecipe, PrepRecord, PrepRecordStep, PrepRequest } from "@homestudio/contract/prep";
import { evaluateNamed, normalizeHandle, type Provenance, type Span, type TrackEdits, type TrackHead, type TrackIndex } from "@homestudio/contract/tracks";
import { type Candidate, type CatalogView, paramsWithDefaults, type PrepCatalog } from "./catalog";
import { PrepError, PrepPlanError } from "./errors";
import { ModelNeeded } from "../compositions/record";
import { adoptable, flightDir, flyModule } from "./flight";
import { loadTracks } from "../tracks/body";
import { emptyEdits } from "../tracks/edits";
import { readTracks } from "../tracks/reader";
import { CLAUDE_SIGN_IN, childEnv } from "../agent/child-env";
import { isHeavy } from "./machine";
import { type Plan, type PlanStep, planPrep, queryReads } from "./plan";
import { type Resolution, resolveCapability } from "./resolve";
import { replaceFile } from "../replace-file";

/**
 * The prep runner (HomeStudio map prep-recipes, tickets 153 and 157). It plans a recipe for one recording, and for each
 * step in order asks the cache first: the key is the sha256 of the canonical JSON of the module's id and version, the
 * params with their defaults, and what it reads. The recording's identity is its size and mtime (of the original, when
 * linked: the rule `beats.ts` keeps, since hashing a 2.7 GB file on every look is not worth it); a file a param names
 * is the same; an upstream output is its recorded sha256, which is what gives early cutoff: a step that ran again and
 * wrote the same bytes leaves everything after it a hit. A step is a hit when its record's key equals the key now and
 * each output beside the recording still has its recorded size and mtime; a hit needs nothing from upstream on disk, so
 * a transient output (the 16 kHz WAV) that is gone only matters when a later step misses, and is made again then. A
 * transient output is known downstream by the key of the step that made it, not by its bytes (`transientIdentity`): it
 * is made again whenever a step after it misses, and made again from the same inputs it is the same thing, so a step
 * that read it (one adopted from a library from before preps among them) stays a hit (prep-recipes#176 F2).
 *
 * A miss runs the module: as a command in its own process group (the request as JSON on stdin, `PrepLine`s on stdout,
 * the last 64 KB of stderr kept for a failure), or as a registered engine function (`run.builtin`). It writes its
 * outputs to `.part` paths; the runner checks them, hashes them and renames them into `.meta/<file>.<name>.<ext>`, then
 * writes what ran into `.meta/<file>.prep.json` (the record, and the cache) and, for each track it made, a head in
 * `.meta/<file>.tracks.json`. Owner edits are never written here: they live in the store's `recording-edits/`.
 *
 * A take fed by `query:<name>` (ticket 162) is read just before the step runs: the saved query is evaluated over the
 * recording's tracks as they are then, with the owner's params for it, and its spans are written to a scratch JSON file
 * the module is handed as that take. What joins the key is the query's definition (every query it refs), the params it
 * ran with and the hash of each track body it read, so a bar the owner moved marks the step stale on the next look and
 * the runner never runs it by itself: a prep's steps run when something asks for them.
 */

/** What the runner knows of a recording: a preview may be handed it (the library's own read, which asks for the preview, can't be asked again). */
export type RecordingInfo = Pick<Recording, "path" | "folder" | "file" | "kind" | "seconds" | "width" | "height"> & Partial<Pick<Recording, "voice">>;

/** What the runner reads of the library: Library's own `read` and `realPath`. */
export interface RecordingSource {
  read(rec: string): Promise<RecordingInfo>;
  realPath(rec: string): Promise<string | null>;
}

/** An engine function a `run.builtin` manifest names: the request and the lines of a command module, without the process. */
export type PrepBuiltin = (request: PrepRequest, line: (line: PrepLine) => void, signal: AbortSignal) => Promise<void>;

export interface PrepRunnerOptions {
  library: RecordingSource;
  /** `<store>/library`: a recording's `.meta/` is `<root>/<folder>/.meta/`. */
  root: string;
  /** The engine's cache (`.homestudio/cache`): transient outputs and modules' own caches go in `prep/` under it. */
  cacheDir: string;
  catalog: PrepCatalog;
  /** The owner's edits on a recording's tracks (the store's `recording-edits/`), read when a step takes a saved query: its params (a moved bar) and any segments the owner changed count. Unsaid: none. */
  edits?: (rec: string) => Promise<TrackEdits>;
  /** The config's `prep.prefer`: capability to module ids, the owner's order on this machine. */
  prefer?: Record<string, string[]>;
  tools?: { ffmpeg?: string; ffprobe?: string; agent?: string[] | null };
  /** The agent's environment (the config's `agent.env`): added to the env of a module whose manifest `uses` the agent, and to no other's. */
  agentEnv?: Record<string, string>;
  /** Engine functions by name, for the manifests that say `run.builtin`. A manifest whose function isn't here can't run, and is passed over. */
  builtins?: Record<string, PrepBuiltin>;
  /** Asked before a step that would wait: null means go, a string is what it waits for ("the render of teaser"). */
  yieldTo?: () => string | null;
  /**
   * Asked before a step whose module reads the engine's models, and told when a step stopped for one: null when they are here, else
   * why the step can't run yet, in words. It is then left "unavailable", and `what` goes on when they arrived. Unsaid: never asked.
   */
  needs?: (models: string[], what: { recording: string; recipe: string; only: string[] | null; params?: PrepRecord["params"]; made?: MadeInline }) => Promise<string | null>;
  /** The config's `prep.yield`: which steps wait for it. `heavy` (the default) is a module that needs a GPU or 4 GB. */
  yield?: "heavy" | "all" | "none";
  /** How often a waiting step asks `yieldTo` again. */
  pollMs?: number;
  /** Told what couldn't be done and wasn't the caller's to hear: a record that isn't JSON. Unsaid: the console. */
  warn?: (message: string) => void;
  now?: () => Date;
}

/** One step's news, for the job that shows it. A progress event carries `progress` and no change of `state`. */
export interface PrepEvent {
  step: string;
  state: PrepStepState;
  hit?: boolean;
  progress?: PrepJobStep["progress"];
  why?: string | null;
  startedAt?: string | null;
  seconds?: number | null;
  /** The module process, once spawned. */
  pid?: number;
}

/** The recipe with params laid over its steps' own (step id → params); a step it hasn't is the caller's mistake, said as such. */
function withParams(recipe: PrepRecipe, params: PrepRecord["params"]): PrepRecipe {
  const ids = Object.keys(params ?? {});
  if (ids.length === 0) return recipe;
  const missing = ids.find((id) => !recipe.steps.some((s) => s.id === id));
  if (missing) throw new PrepError(400, `The prep "${recipe.id}" has no step "${missing}" to give params: it has ${recipe.steps.map((s) => s.id).join(", ")}.`);
  return { ...recipe, steps: recipe.steps.map((s) => (params![s.id] ? { ...s, params: { ...s.params, ...params![s.id] } } : s)) };
}

/** A file of a recording asked for by hand and made inline by a step its own prep may not have: the step's capability, and the params asked for. */
export interface MadeInline {
  capability: string;
  params: Record<string, unknown>;
}

export interface PrepRunOptions {
  /** Run up to these steps and their feeders; null or unsaid runs all of them. */
  only?: string[] | null;
  /** These steps run even when their key matches. */
  force?: string[];
  /** Params for steps over the recipe's, by step id: kept in the record, so a run without them (the library's check, a later prep) plans with the ones last given. */
  params?: PrepRecord["params"];
  signal?: AbortSignal;
  onProgress?: (event: PrepEvent) => void;
  /** What asked for it (352): kept on each step it writes. */
  madeBy?: MadeBy;
  /** What was asked for by hand, for what waits on a model: asking for this again goes on with it, where the recipe's steps may not hold it. */
  made?: MadeInline;
}

/** One output as the runner knows it: the file now, and the sha256 that downstream keys use. */
export interface MadeOutput {
  file: string;
  sha256: string;
  size: number;
  mtimeMs: number;
  labels?: string[];
}

export interface StepResult {
  id: string;
  /** `queued` only in a preview: it would run. */
  state: PrepStepState;
  /** Done from the cache. */
  hit: boolean;
  why: string | null;
  error: string | null;
  seconds: number | null;
  /** By sidecar name. */
  outputs: Record<string, MadeOutput>;
  key: string | null;
}

export interface PrepRunResult {
  plan: Plan;
  steps: StepResult[];
  /** The recipe the recording's record on disk names before this run; null when it has none. */
  recorded?: string | null;
}

const META = ".meta";
const STDERR_TAIL = 64 * 1024;
const KILL_AFTER_MS = 5000;
const DEFAULT_TIMEOUT = { base: 600, perMinute: 60 };

const sortKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])])) : v;
/** JSON with every object's keys in order, so the same value always hashes the same. */
export const canonical = (v: unknown): string => JSON.stringify(sortKeys(v));
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const sha256File = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file).on("data", (c) => hash.update(c)).on("error", reject).on("end", () => resolve(hash.digest("hex")));
  });
const identity = async (file: string) => {
  const s = await stat(file);
  return { size: s.size, mtimeMs: s.mtimeMs };
};
/** What a transient output made by a step of key `key` is known by downstream: the key, not the bytes, since it is made again whenever it's needed. */
export const transientIdentity = (key: string) => sha256(`transient:${key}`);
/** The JSON in a file, or null when there is none, or it is empty or isn't JSON (a half-written or damaged record is no record: it is told to `warn` and the step is made again). */
async function readJson<T>(file: string, warn?: (message: string) => void): Promise<T | null> {
  const text = await readFile(file, "utf8").catch(() => null);
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    warn?.(`${file} is ${text.trim() === "" ? "empty" : `not JSON (${error instanceof Error ? error.message : String(error)})`}, so it is taken as no record.`);
    return null;
  }
}
const ext = (make: PrepMake) => make.ext ?? "json";
/** What a head says of its body's shape that only the module can say (`shapeOf`). */
const SHAPE = ["hop", "start", "fps", "sampleFps"] as const;

/**
 * What a head says of a curve or regions body that the generic head doesn't: a curve's `hop`, `start` and `frames`, a
 * regions track's `fps` and `sampleFps`. What the module said, else what the body shows (a curve's frames are its
 * bytes over its channels; a regions body is FilmData, which says its fps and `parameters.sampleFps`); a hop or start
 * nobody said is left out, and the reader takes 0.04 s from 0.
 */
export async function shapeOf(kind: PrepMake["kind"], file: string, channels: number, said: PrepTrackShape = {}): Promise<Partial<PrepTrackShape>> {
  const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
  if (kind === "curve") {
    const bytes = await stat(file).then((x) => x.size, () => 0);
    const frames = positive(said.frames) && said.frames * Math.max(1, channels) <= bytes ? Math.floor(said.frames) : Math.floor(bytes / Math.max(1, channels));
    return { ...(positive(said.hop) ? { hop: said.hop } : {}), ...(typeof said.start === "number" && Number.isFinite(said.start) && said.start >= 0 ? { start: said.start } : {}), ...(frames > 0 ? { frames } : {}) };
  }
  if (kind === "regions") {
    const body = await readJson<{ fps?: unknown; parameters?: { sampleFps?: unknown } }>(file);
    const fps = positive(said.fps) ? said.fps : positive(body?.fps) ? body.fps : undefined;
    const sampleFps = positive(said.sampleFps) ? said.sampleFps : positive(body?.parameters?.sampleFps) ? body.parameters.sampleFps : fps;
    return { ...(fps ? { fps } : {}), ...(sampleFps ? { sampleFps } : {}) };
  }
  return {};
}

async function writeAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const staged = `${file}.${randomUUID()}.tmp`;
  await writeFile(staged, `${JSON.stringify(value, null, 1)}\n`);
  await replaceFile(staged, file);
}

/** One run, start to end: what it reads and what it has settled so far. */
interface Run {
  rec: string;
  recipe: PrepRecipe;
  opts: PrepRunOptions;
  dry: boolean;
  info: Awaited<ReturnType<RecordingSource["read"]>>;
  real: string;
  identity: { size: number; mtimeMs: number };
  plan: Plan;
  wanted: Set<string>;
  forced: Set<string>;
  meta: string;
  recordFile: string;
  /** What the record says, with this run's steps laid over. */
  record: PrepRecord;
  results: Map<string, StepResult>;
  /** What each fresh step took, for the index's provenance. */
  params: Map<string, Record<string, unknown>>;
  signal: AbortSignal;
  /** The recording's generation when the run began: a move or removal since (`retire`) means it commits nothing. */
  generation: number;
  /** The file the record on disk was written beside, whatever its recipe; null for a record from before it was kept, or none. */
  known: { size: number; mtimeMs: number } | null;
}

export class PrepRunner {
  private readonly builtins: Record<string, PrepBuiltin>;
  private readonly locks = new Map<string, Promise<unknown>>();
  /** The steps being made now, by recording and step: a second ask for one waits for the first, and finds it done. */
  private readonly making = new Map<string, Promise<void>>();
  /** Bumped by `retire` (a move or a removal): a run of an older generation commits nothing. */
  private readonly generations = new Map<string, number>();
  /** The runs going on for each recording, the lane's and the inline ones, so `retire` stops them all. */
  private readonly runs = new Map<string, Set<AbortController>>();
  private readonly now: () => Date;
  private readonly warn: (message: string) => void;

  constructor(private readonly o: PrepRunnerOptions) {
    this.warn = o.warn ?? ((message) => console.warn(message));
    this.builtins = o.builtins ?? {};
    this.now = o.now ?? (() => new Date());
  }

  /** The catalog as this runner can use it: a module whose built-in isn't registered here can't run, whatever its requirements say. */
  view(): CatalogView {
    const c = this.o.catalog;
    const usable = (cand: Candidate): Candidate =>
      "builtin" in cand.manifest.run && !this.builtins[cand.manifest.run.builtin] ? { ...cand, runs: { ok: false, why: `its built-in "${cand.manifest.run.builtin}" isn't registered in this engine` } } : cand;
    return { where: c.where, capabilities: () => c.capabilities(), candidates: (cap) => c.candidates(cap).map(usable) };
  }

  /** Every name a module in the catalog makes: what a sidecar beside a recording can be called, besides a step's renames (which its record keeps). */
  makeNames(): string[] {
    // Every module read, whether or not it runs on this machine: a sidecar may have been made on another.
    const c = this.o.catalog;
    const manifests = typeof c.entries === "function" ? c.entries().flatMap((e) => (e.manifest ? [e.manifest] : [])) : c.capabilities().flatMap((cap) => c.candidates(cap).map((x) => x.manifest));
    return [...new Set(manifests.flatMap((m) => m.makes.map((x) => x.name)))];
  }

  /** How a capability becomes one module here, as a step that names it (and pins `use`, when it does) would have it: the config's order, then priority. */
  resolve(capability: string, use?: string): Resolution {
    const view = this.view();
    return resolveCapability(view.candidates(capability), capability, { use, prefer: this.o.prefer?.[capability], where: view.where });
  }

  /**
   * The recording is moved or removed (prep-recipes#176 F8): every run of it is stopped, the lane's and the inline ones
   * a read started, and none of them commits anything from now on, even one whose module outlives its cancel; resolves
   * once a commit already under way has finished. The library calls it before and after it moves the files, so a run
   * that began between the two commits nothing either.
   */
  async retire(rec: string): Promise<void> {
    this.generations.set(rec, (this.generations.get(rec) ?? 0) + 1);
    for (const controller of this.runs.get(rec) ?? []) controller.abort();
    await this.locked(rec, async () => undefined);
  }

  /** Whether a run may no longer commit: cancelled, or its recording moved or removed since it began. */
  private stale(run: Run): boolean {
    return run.signal.aborted || (this.generations.get(run.rec) ?? 0) !== run.generation;
  }

  /** The plan, and what each step would do now, without running anything: `queued` for a step that would run, `done` and `hit` for one that wouldn't. */
  async preview(rec: string, recipe: PrepRecipe, options: Pick<PrepRunOptions, "only" | "force" | "params"> & { info?: RecordingInfo } = {}): Promise<PrepRunResult> {
    const { info, ...run } = options;
    return this.execute(rec, recipe, run, true, info);
  }

  /** Runs the recipe on the recording. Resolves with where each step ended; rejects with PrepError for what can't be planned, and never for a step that failed. */
  async run(rec: string, recipe: PrepRecipe, options: PrepRunOptions = {}): Promise<PrepRunResult> {
    return this.execute(rec, recipe, options, false);
  }

  /**
   * One step of a recipe, and what it reads, made now and inline: for a read that finds a sidecar missing (a waveform
   * asked for before the lane got to it). It never queues; a step the lane is making is waited for, not made twice.
   */
  async ensure(rec: string, recipe: PrepRecipe, step: string, signal?: AbortSignal, made?: MadeInline): Promise<StepResult> {
    const done = await this.run(rec, recipe, { only: [step], signal, made });
    return done.steps.find((s) => s.id === step)!;
  }

  // ---- the walk ---------------------------------------------------------------------------------------------

  private async execute(rec: string, recipe: PrepRecipe, opts: PrepRunOptions, dry: boolean, provided?: RecordingInfo): Promise<PrepRunResult> {
    const info = provided ?? (await this.o.library.read(rec));
    const real = await this.o.library.realPath(rec);
    if (!real) throw new PrepError(404, `${rec}'s file is gone.`);
    const meta = path.join(this.o.root, info.folder, META);
    const recordFile = path.join(meta, `${info.file}.prep.json`);
    const kept = await readJson<PrepRecord>(recordFile, this.warn);
    // The params a run gave over the recipe's, else the ones last given, so the library's own check plans what ran.
    const asked = opts.params ?? (kept?.recipe === recipe.id ? kept.params : undefined);
    const plan = planPrep(withParams(recipe, asked), info, this.view(), this.o.prefer);
    if (plan.errors.length > 0) throw new PrepPlanError(plan.errors);
    const known = new Set(plan.steps.map((s) => s.id));
    for (const id of [...(opts.only ?? []), ...(opts.force ?? [])]) if (!known.has(id)) throw new PrepError(404, `The prep "${recipe.id}" has no step "${id}": it has ${[...known].join(", ")}.`);
    // Up to the steps asked for, and what they read.
    const wanted = new Set<string>();
    const want = (id: string) => {
      if (wanted.has(id)) return;
      wanted.add(id);
      for (const need of plan.steps.find((s) => s.id === id)!.needs) want(need);
    };
    for (const s of plan.steps) if (!opts.only || opts.only.includes(s.id)) want(s.id);

    // Its own signal, so a move or removal (`retire`) stops it whoever started it.
    const controller = new AbortController();
    const given = opts.signal;
    if (given?.aborted) controller.abort(given.reason);
    else given?.addEventListener("abort", () => controller.abort(given.reason), { once: true });
    const run: Run = {
      rec,
      recipe,
      opts,
      dry,
      info,
      real,
      identity: await identity(real),
      plan,
      wanted,
      forced: new Set(opts.force ?? []),
      meta,
      recordFile,
      record: kept && kept.version === 1 && kept.recipe === recipe.id ? kept : { version: 1, recipe: recipe.id, steps: {} },
      results: new Map(),
      params: new Map(),
      signal: controller.signal,
      generation: this.generations.get(rec) ?? 0,
      known: kept?.recording ?? null,
    };
    const live = this.runs.get(rec) ?? new Set<AbortController>();
    this.runs.set(rec, live);
    if (!dry) live.add(controller);
    try {
      for (const s of plan.steps) {
        if (!wanted.has(s.id) || run.results.has(s.id)) continue;
        if (run.signal.aborted) {
          this.settle(run, s, { state: "cancelled", why: "Cancelled." });
          continue;
        }
        await this.step(run, s, false);
      }
    } finally {
      live.delete(controller);
      if (live.size === 0 && this.runs.get(rec) === live) this.runs.delete(rec);
    }
    return { plan, recorded: kept?.recipe ?? null, steps: plan.steps.flatMap((s) => (run.results.has(s.id) ? [run.results.get(s.id)!] : [])) };
  }

  /** Where a make's file is: beside the recording in `.meta/`, or, transient, in the engine's cache. */
  private outputFile(run: Run, s: PlanStep, make: PrepMake): string {
    const name = `${run.info.file}.${s.names[make.name]}.${ext(make)}`;
    const dir = make.transient ? path.join(this.o.cacheDir, "prep", run.info.folder, run.info.file) : run.meta;
    const file = path.join(dir, name);
    // Names are checked as preps and manifests are read; this is the last word: nothing is written outside the recording's own place.
    if (path.dirname(file) !== dir || path.basename(file) !== name) throw new PrepError(400, `${s.id}'s "${make.name}" output would be written outside ${make.transient ? "the recording's cache" : ".meta/"} (${s.names[make.name]}).`);
    return file;
  }

  private settle(run: Run, s: PlanStep, r: Partial<StepResult> & { state: PrepStepState }): StepResult {
    const result: StepResult = { id: s.id, hit: false, why: null, error: null, seconds: null, outputs: {}, key: null, ...r };
    run.results.set(s.id, result);
    run.opts.onProgress?.({ step: s.id, state: result.state, hit: result.hit, why: result.why ?? result.error, seconds: result.seconds, progress: null });
    return result;
  }

  private entry(s: PlanStep, state: PrepRecordStep["state"], more: Partial<PrepRecordStep> = {}): PrepRecordStep {
    return {
      capability: s.capability,
      module: s.module?.id ?? null,
      moduleVersion: s.module?.version ?? null,
      why: s.resolution.why,
      passedOver: s.resolution.passedOver,
      key: null,
      state,
      outputs: {},
      ranAt: this.now().toISOString(),
      seconds: null,
      ...more,
    };
  }

  /** One step, never made twice at once for a recording: one the lane or an `ensure` is making is waited for, its record read again, and then asked. */
  private async step(run: Run, s: PlanStep, forced: boolean): Promise<StepResult> {
    if (run.dry) return this.stepOf(run, s, forced);
    const key = `${run.rec}\0${s.id}`;
    for (let other = this.making.get(key); other; other = this.making.get(key)) await other;
    let release!: () => void;
    this.making.set(key, new Promise<void>((resolve) => (release = resolve)));
    try {
      // Its record as it is now, not as it was when this run began: another may have made the step since, waited for here or not.
      const disk = await readJson<PrepRecord>(run.recordFile, this.warn);
      if (disk && disk.version === 1 && disk.recipe === run.recipe.id && disk.steps[s.id]) run.record.steps[s.id] = disk.steps[s.id]!;
      return await this.stepOf(run, s, forced);
    } finally {
      this.making.delete(key);
      release();
    }
  }

  /** One step: skipped or unavailable where it can't run, a hit where its key matches, adopted where its output was made before there was a record, else run. */
  private async stepOf(run: Run, s: PlanStep, forced: boolean): Promise<StepResult> {
    const m = s.module;
    const note = (state: PrepRecordStep["state"], text: string, more: Partial<PrepRecordStep> = {}) => this.commit(run, s, this.entry(s, state, { ...more, ...(state === "failed" || state === "skipped" ? { error: text } : {}) }));
    if (s.resolution.outcome === "unavailable") {
      await note("unavailable", s.resolution.why);
      return this.settle(run, s, { state: "unavailable", why: s.resolution.why });
    }
    if (!m || s.resolution.outcome === "pin-failed") {
      await note("failed", s.resolution.why);
      return this.settle(run, s, { state: "failed", error: s.resolution.why, why: s.resolution.why });
    }
    if (s.skip) {
      await note("skipped", s.skip);
      return this.settle(run, s, { state: "skipped", why: s.skip });
    }
    const given = paramsWithDefaults(m, s.params);
    if ("error" in given) {
      await note("failed", given.error);
      return this.settle(run, s, { state: "failed", error: given.error, why: given.error });
    }
    const { params } = given;
    run.params.set(s.id, params);

    // What it reads, and the identity of each: a key is only as good as these.
    const inputs: PrepRequest["inputs"] = {};
    const reads: Record<string, unknown> = {};
    /** The spans of each take a saved query feeds, written to their files just before the module runs. */
    const queries = new Map<string, Span[]>();
    for (const take of m.takes) {
      const feed = s.feeds[take.name];
      if (!feed) {
        inputs[take.name] = null;
        reads[take.name] = null;
      } else if ("recording" in feed) {
        inputs[take.name] = { file: run.real, kind: "recording" };
        reads[take.name] = run.identity;
      } else if ("query" in feed) {
        const read = await this.queryFeed(run, feed.query);
        if ("error" in read) {
          const why = `${s.id} reads the saved query "@${normalizeHandle(feed.query)}" as its "${take.name}", and it can't be read: ${read.error}`;
          await note("failed", why);
          return this.settle(run, s, { state: "failed", error: why, why });
        }
        queries.set(take.name, read.spans);
        inputs[take.name] = { file: this.queryFile(run, s, take.name), kind: take.kind, ...(take.format ? { format: take.format } : {}), query: normalizeHandle(feed.query) };
        reads[take.name] = read.reads;
      } else {
        const up = run.results.get(feed.step)!;
        if (up.state === "queued" || up.state === "waiting" || up.state === "running") return this.settle(run, s, { state: "queued", why: `${feed.step} runs first` });
        const feeder = run.plan.steps.find((p) => p.id === feed.step)!;
        const made = up.state === "done" ? up.outputs[feeder.names[feed.make]!] : undefined;
        if (!made) {
          if (take.optional) {
            inputs[take.name] = null;
            reads[take.name] = null;
            continue;
          }
          const why = up.state === "skipped" ? (up.why ?? `${feed.step} was skipped`) : up.state === "failed" ? `${feed.step} failed` : `${feed.step} ${up.state === "unavailable" ? (feeder.module ? "waits for a download" : "has no module that runs here") : up.state}`;
          await note("skipped", why);
          return this.settle(run, s, { state: up.state === "cancelled" ? "cancelled" : "skipped", why });
        }
        inputs[take.name] = { file: made.file, kind: take.kind, ...(take.format ? { format: take.format } : {}) };
        reads[take.name] = { sha256: made.sha256 };
      }
    }
    // A file a param names (format "path") joins the key by its size and mtime.
    const props = (m.params.properties ?? {}) as Record<string, { format?: string }>;
    for (const [name, def] of Object.entries(props)) {
      const value = params[name];
      if (def?.format === "path" && typeof value === "string") reads[`param:${name}`] = await identity(value).catch(() => null);
    }

    const keyOf = () => sha256(canonical({ module: m.id, version: m.version, params, inputs: reads }));
    let key = keyOf();
    const prev = run.record.steps[s.id];
    if (!forced && !run.forced.has(s.id) && prev && prev.key === key && (prev.state === "skipped" || (prev.state === "done" && (await this.intact(run, s, m, prev))))) {
      const outputs = Object.fromEntries(Object.entries(prev.outputs).flatMap(([name, o]) => {
        const make = m.makes.find((x) => s.names[x.name] === name);
        return make ? [[name, { ...o, file: this.outputFile(run, s, make) }]] : [];
      }));
      return this.settle(run, s, { state: prev.state === "skipped" ? "skipped" : "done", hit: true, why: prev.state === "skipped" ? (prev.error ?? "Skipped.") : null, outputs, key, seconds: prev.seconds });
    }
    if (!prev && !forced && !run.forced.has(s.id)) {
      const adopted = await this.adopt(run, s, m, params, key);
      if (adopted) return adopted;
    }
    if (run.dry) return this.settle(run, s, { state: "queued", key });
    const own = Object.entries(props).filter(([, def]) => def?.format === "path").map(([name]) => params[name]);
    const waits = m.models && !(own.length > 0 && own.every(Boolean)) ? await this.waitsForModels(run, m.models) : null;
    if (waits) {
      // What an earlier run made of it is still good to read, so its record stays.
      if (prev?.state !== "done") await note("unavailable", waits);
      return this.settle(run, s, { state: "unavailable", why: waits });
    }

    // Heavy work waits at a step boundary while a render or film runs (ticket 155).
    const policy = this.o.yield ?? "heavy";
    let waitedFor: string | null = null;
    while (policy !== "none" && (policy === "all" || isHeavy(m)) && !run.signal.aborted) {
      const waitingOn = this.o.yieldTo?.() ?? null;
      if (!waitingOn) break;
      if (waitingOn !== waitedFor) run.opts.onProgress?.({ step: s.id, state: "waiting", why: `waits for ${waitingOn}`, progress: null });
      waitedFor = waitingOn;
      await new Promise((resolve) => setTimeout(resolve, this.o.pollMs ?? 500));
    }
    if (run.signal.aborted) return this.settle(run, s, { state: "cancelled", why: "Cancelled." });

    // A transient output a feeder made is gone: made again now that something needs it.
    let again = false;
    for (const take of m.takes) {
      const feed = s.feeds[take.name];
      if (!feed || "recording" in feed || "query" in feed || !inputs[take.name]) continue;
      const file = inputs[take.name]!.file;
      if (await stat(file).then(() => true, () => false)) continue;
      const feeder = run.plan.steps.find((p) => p.id === feed.step)!;
      const redone = await this.step(run, feeder, true);
      if (redone.state !== "done") {
        const why = `${feeder.id} had to be made again for ${s.id}, and ${redone.state === "failed" ? "failed" : redone.state}: ${redone.error ?? redone.why ?? ""}`.trim();
        await note("skipped", why);
        return this.settle(run, s, { state: redone.state === "cancelled" ? "cancelled" : "skipped", why });
      }
      const made = redone.outputs[feeder.names[feed.make]!]!;
      inputs[take.name] = { ...inputs[take.name]!, file: made.file };
      reads[take.name] = { sha256: made.sha256 };
      again = true;
    }
    if (again) key = keyOf();
    if (queries.size === 0) return this.runModule(run, s, m, params, inputs, reads, key);
    try {
      for (const [name, spans] of queries) {
        const file = inputs[name]!.file;
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, `${JSON.stringify(spans)}\n`);
      }
      return await this.runModule(run, s, m, params, inputs, reads, key);
    } finally {
      await rm(path.dirname(this.queryFile(run, s, "")), { recursive: true, force: true });
    }
  }

  /** Why a step can't run before `models` are downloaded; null when they are here, or nobody keeps count of them. */
  private async waitsForModels(run: Run, models: string[]): Promise<string | null> {
    return (await this.o.needs?.(models, { recording: run.rec, recipe: run.recipe.id, only: run.opts.only ?? null, ...(run.opts.params ? { params: run.opts.params } : {}), ...(run.opts.made ? { made: run.opts.made } : {}) })) ?? null;
  }

  /** Where the spans of a saved query are written for the take `take` of step `s`: beside the step's scratch, which a run empties. */
  private queryFile(run: Run, s: PlanStep, take: string): string {
    return path.join(this.o.cacheDir, "prep", run.info.folder, run.info.file, `queries-${s.id}`, `${take}.json`);
  }

  /**
   * A saved query read now over the recording's tracks (the recipe's queries and the owner's own, the owner's params
   * laid over its defaults). `reads` is what the key takes of it: the definition of every query it reaches, the params
   * it ran with, and the hash of each track body it read (a segments track as the owner's edits leave it).
   */
  private async queryFeed(run: Run, handle: string): Promise<{ spans: Span[]; reads: unknown } | { error: string }> {
    const h = normalizeHandle(handle);
    try {
      const loaded = await loadTracks(run.meta, run.rec, run.info.seconds);
      const read = readTracks(loaded, (await this.o.edits?.(run.rec)) ?? emptyEdits(run.rec), run.recipe.queries ?? []);
      const { params, result } = evaluateNamed(h, read.set);
      if (!Array.isArray(result)) return { error: `it returns a curve, and a take reads spans.` };
      const { handles, tracks } = queryReads(read.set.queries ?? [], h);
      const named = (read.set.queries ?? []).filter((q, i, all) => handles.includes(q.handle) && all.findIndex((o) => o.handle === q.handle) === i);
      const inputs = Object.fromEntries(
        tracks.sort().map((id) => {
          const body = read.set.tracks[id];
          return [id, body?.kind === "segments" ? { hash: read.read[id], laid: sha256(canonical(body.segments)) } : { hash: read.read[id] }];
        }),
      );
      const saved = Object.fromEntries(handles.sort().flatMap((x) => (read.set.saved?.[x] ? [[x, read.set.saved[x]]] : [])));
      return { spans: result, reads: { query: h, defined: named.sort((a, b) => a.handle.localeCompare(b.handle)), params, saved, inputs } };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * A step with no record whose outputs are beside the recording already (a library from before preps, or a folder
   * bound to another prep): taken as done and recorded with the key now, so nothing the library made is made again. A
   * step that makes only transient outputs (the 16 kHz WAV) is taken only for a step that reads it and is taken itself;
   * its outputs are known by its key, since the file is not kept, and are known by the same when it is made again.
   */
  private async adopt(run: Run, s: PlanStep, m: PrepModuleManifest, params: Record<string, unknown>, key: string): Promise<StepResult | null> {
    // A record written beside another file (a recording removed, and a new one brought in under its name) says its sidecars are that file's.
    if (run.known && (run.known.size !== run.identity.size || run.known.mtimeMs !== run.identity.mtimeMs)) return null;
    if (!(await this.adoptable(run, s, m))) return null;
    const made: Record<string, MadeOutput> = {};
    const recorded: PrepRecordStep["outputs"] = {};
    for (const make of m.makes) {
      const final = this.outputFile(run, s, make);
      const name = s.names[make.name]!;
      const out: MadeOutput = make.transient ? { file: final, sha256: transientIdentity(key), size: 0, mtimeMs: 0 } : { file: final, sha256: await sha256File(final), ...(await identity(final)) };
      made[name] = out;
      recorded[name] = { ...out, file: path.basename(final) };
    }
    if (!(await this.commit(run, s, this.entry(s, "done", { key, outputs: recorded }), await this.heads(run, s, m, params, key, made)))) return this.settle(run, s, { state: "cancelled", why: "Cancelled." });
    return this.settle(run, s, { state: "done", hit: true, outputs: made, key });
  }

  private async adoptable(run: Run, s: PlanStep, m: PrepModuleManifest): Promise<boolean> {
    const kept = m.makes.filter((make) => !make.transient);
    if (kept.length > 0) {
      for (const make of kept) if (!(await identity(this.outputFile(run, s, make)).then(() => true, () => false))) return false;
      return true;
    }
    for (const reader of run.plan.steps) {
      if (!reader.module || !reader.needs.includes(s.id) || run.record.steps[reader.id] || run.forced.has(reader.id)) continue;
      if (await this.adoptable(run, reader, reader.module)) return true;
    }
    return false;
  }

  /** Whether a step's outputs beside the recording are what the record says (a transient one is not asked for). */
  private async intact(run: Run, s: PlanStep, m: PrepModuleManifest, prev: PrepRecordStep): Promise<boolean> {
    for (const make of m.makes) {
      const name = s.names[make.name]!;
      const recorded = prev.outputs[name];
      if (!recorded) return false;
      if (make.transient) continue;
      const now = await identity(this.outputFile(run, s, make)).catch(() => null);
      if (!now || now.size !== recorded.size || now.mtimeMs !== recorded.mtimeMs) return false;
    }
    return true;
  }

  /** Runs one module and settles its outputs: parts checked, hashed, renamed; the record and the track index written. */
  private async runModule(run: Run, s: PlanStep, m: PrepModuleManifest, params: Record<string, unknown>, inputs: PrepRequest["inputs"], reads: Record<string, unknown>, key: string): Promise<StepResult> {
    const startedAt = this.now();
    const started = startedAt.toISOString();
    const outputs: Record<string, string> = {};
    const parts: { make: PrepMake; part: string; final: string }[] = [];
    // The module an earlier engine started for this very step, still running or ended having said how: followed, not started over (ticket 191).
    const flight = flightDir(this.o.cacheDir, run.info.folder, run.info.file, s.id);
    const adopt = "builtin" in m.run ? null : await adoptable(flight, key, m.run.command);
    for (const make of m.makes) {
      const final = this.outputFile(run, s, make);
      await mkdir(path.dirname(final), { recursive: true });
      if (!adopt) await rm(`${final}.part`, { force: true });
      outputs[make.name] = `${final}.part`;
      parts.push({ make, part: `${final}.part`, final });
    }
    const scratch = path.join(this.o.cacheDir, "prep", run.info.folder, run.info.file, `scratch-${s.id}`);
    const cache = path.join(this.o.cacheDir, "prep", "_modules", `${m.id}@${m.version}`);
    if (!adopt) await rm(scratch, { recursive: true, force: true });
    await mkdir(scratch, { recursive: true });
    await mkdir(cache, { recursive: true });
    const request: PrepRequest = {
      version: 1,
      recording: { path: run.rec, real: run.real, kind: run.info.kind, seconds: run.info.seconds, width: run.info.width, height: run.info.height },
      inputs,
      params,
      outputs,
      scratch,
      cache,
      models: modelsDir(this.o.cacheDir),
      tools: { ffmpeg: this.o.tools?.ffmpeg ?? hostMedia().ffmpeg, ffprobe: this.o.tools?.ffprobe ?? hostMedia().ffprobe, agent: this.o.tools?.agent ?? null },
    };
    run.opts.onProgress?.({ step: s.id, state: "running", startedAt: started, why: null, progress: null });

    const lines: PrepLine[] = [];
    const onLine = (line: PrepLine) => {
      if ("progress" in line) run.opts.onProgress?.({ step: s.id, state: "running", progress: { phase: line.progress.phase, fraction: line.progress.fraction ?? null, detail: line.progress.detail ?? null } });
      else lines.push(line);
    };
    const minutes = (run.info.seconds ?? 0) / 60;
    const limit = m.timeout ?? DEFAULT_TIMEOUT;
    const timeoutMs = (limit.base + limit.perMinute * minutes) * 1000;
    let failure: string | null = null;
    let detached = false;
    let needed: string[] | null = null;
    try {
      if ("builtin" in m.run) {
        const fn = this.builtins[m.run.builtin]!;
        await fn(request, onLine, run.signal).catch((error: unknown) => {
          if (error instanceof ModelNeeded) needed = error.models;
          if (!run.signal.aborted) lines.push({ failed: { message: error instanceof Error ? error.message : String(error) } });
        });
      } else {
        const dir = s.dir!;
        const env = childEnv({
          pass: [...(m.uses?.includes("agent") ? CLAUDE_SIGN_IN : []), ...(m.requires.env ?? [])],
          extra: { ...m.run.env, ...(m.uses?.includes("agent") ? this.o.agentEnv : {}) },
        });
        if (!adopt && m.run.setup && !(await this.setup(m, m.run.setup, dir, env, cache, run.signal))) failure = `${m.id}'s setup failed.`;
        if (!failure) {
          const out = await flyModule({ dir: flight, command: m.run.command, cwd: dir, env, request, key, adopt, signal: run.signal, timeoutMs, onLine, onSpawn: (pid) => run.opts.onProgress?.({ step: s.id, state: "running", pid }) });
          if (out.detached) detached = true;
          else if (out.timedOut) failure = `${m.id} ran past its limit of ${Math.round(timeoutMs / 1000)} s and was stopped.${tail(out.stderr)}`;
          else if (!run.signal.aborted && !lines.some((l) => "done" in l || "skipped" in l || "failed" in l)) failure = `${m.id} ended (${out.signal ?? `code ${out.code}`}) without saying done, skipped or failed.${tail(out.stderr)}`;
          else if (!run.signal.aborted && !out.adopted && out.code !== 0 && lines.some((l) => "done" in l)) failure = `${m.id} said done and then ended with code ${out.code}.${tail(out.stderr)}`;
        }
      }
    } finally {
      // A module left running for the next engine keeps its scratch, its outputs and its folder.
      if (!detached) {
        await rm(scratch, { recursive: true, force: true });
        await rm(flight, { recursive: true, force: true });
      }
    }
    const dropParts = () => Promise.all(parts.map((p) => rm(p.part, { force: true })));
    const seconds = Math.round((this.now().getTime() - startedAt.getTime()) / 100) / 10;
    if (detached) return this.settle(run, s, { state: "cancelled", why: "The engine stopped; the module was left running.", seconds });
    if (run.signal.aborted) {
      await dropParts();
      return this.settle(run, s, { state: "cancelled", why: "Cancelled.", seconds });
    }
    const waits = needed ? await this.waitsForModels(run, needed) : null;
    if (waits) {
      await dropParts();
      if (run.record.steps[s.id]?.state !== "done") await this.commit(run, s, this.entry(s, "unavailable"));
      return this.settle(run, s, { state: "unavailable", why: waits, seconds });
    }
    const end = lines.find((l) => "done" in l || "skipped" in l || "failed" in l);
    const fail = async (message: string) => {
      await dropParts();
      await this.commit(run, s, this.entry(s, "failed", { error: message, seconds }));
      return this.settle(run, s, { state: "failed", error: message, why: message, seconds });
    };
    if (failure) return fail(failure);
    if (end && "failed" in end) return fail(end.failed.message);
    if (end && "skipped" in end) {
      await dropParts();
      await this.commit(run, s, this.entry(s, "skipped", { key, seconds, error: end.skipped.reason }));
      return this.settle(run, s, { state: "skipped", why: end.skipped.reason, key, seconds });
    }
    const done = (end as { done: Extract<PrepLine, { done: unknown }>["done"] }).done;
    // Every make must be there and be what it says; nothing is renamed until all are.
    for (const { make, part } of parts) {
      const size = await stat(part).then((x) => x.size, () => -1);
      if (size < 0) return fail(`${m.id} said done without writing its "${make.name}" output.`);
      if (size === 0) return fail(`${m.id} wrote an empty "${make.name}" output.`);
      if (ext(make) === "json") {
        try {
          JSON.parse(await readFile(part, "utf8"));
        } catch (error) {
          return fail(`${m.id}'s "${make.name}" output isn't JSON: ${(error as Error).message}`);
        }
      }
    }
    const made: Record<string, MadeOutput> = {};
    const recorded: PrepRecordStep["outputs"] = {};
    const before = run.record.steps[s.id];
    const hashes = new Map<PrepMake, string>();
    for (const { make, part } of parts) {
      // A transient output made again from the same inputs keeps what it was known by (the bytes of one recorded before this rule, the key of one adopted), so the steps that read it stay hits.
      const kept = make.transient && before?.state === "done" && before.key === key ? before.outputs[s.names[make.name]!]?.sha256 : undefined;
      hashes.set(make, make.transient ? (kept ?? transientIdentity(key)) : await sha256File(part));
    }
    // Renamed into place under the record's lock, and only while the run may still commit: a module that outlived its cancel, or a recording moved or removed meanwhile, leaves nothing under the name it had.
    const placed = await this.commit(run, s, async () => {
      for (const { make, part, final } of parts) {
        const hash = hashes.get(make)!;
        await replaceFile(part, final);
        const id = await identity(final);
        const name = s.names[make.name]!;
        const labels = done.labels?.[make.name];
        made[name] = { file: final, sha256: hash, ...id, ...(labels ? { labels } : {}) };
        recorded[name] = { file: path.basename(final), sha256: hash, ...id, ...(labels ? { labels } : {}) };
      }
      return { entry: this.entry(s, "done", { key, outputs: recorded, seconds, ...(done.notes?.length ? { notes: done.notes } : {}) }), heads: await this.heads(run, s, m, params, key, made, done.tracks) };
    });
    if (!placed) {
      await dropParts();
      return this.settle(run, s, { state: "cancelled", why: "Cancelled.", seconds });
    }
    return this.settle(run, s, { state: "done", outputs: made, key, seconds });
  }

  /** The heads of the tracks a step made, for `.tracks.json`, each with its provenance from the record and its shape from what the module said (`done.tracks`) or the body. */
  private async heads(run: Run, s: PlanStep, m: PrepModuleManifest, params: Record<string, unknown>, key: string, made: Record<string, MadeOutput>, said: Record<string, PrepTrackShape> = {}): Promise<TrackHead[]> {
    const inputs = Object.values(s.feeds).flatMap((f) => {
      if (!f || !("step" in f)) return [];
      const feeder = run.plan.steps.find((p) => p.id === f.step)!;
      const make = feeder.module?.makes.find((x) => x.name === f.make);
      // A feeder not run yet in this run (a step the index is being rebuilt for, `rebuiltHeads`) is known by its record.
      const out = run.results.get(f.step)?.outputs[feeder.names[f.make]!] ?? run.record.steps[f.step]?.outputs[feeder.names[f.make]!];
      return make && make.kind !== "artifact" && out ? [{ track: feeder.names[f.make]!, hash: out.sha256 }] : [];
    });
    const heads: TrackHead[] = [];
    for (const make of m.makes.filter((x) => x.kind !== "artifact")) {
      const name = s.names[make.name]!;
      const labels = made[name]!.labels ?? make.labels ?? [];
      heads.push({
        id: name,
        kind: make.kind,
        recording: run.rec,
        file: path.basename(made[name]!.file),
        labels,
        ...(await shapeOf(make.kind, made[name]!.file, labels.length, said[make.name])),
        made: { capability: s.capability, module: m.id, implementation: m.name, version: m.version, params, inputs, hash: key, madeAt: this.now().toISOString() } satisfies Provenance,
      } as TrackHead);
    }
    return heads;
  }

  /**
   * The step's entry into the record on disk (read again under the lock, so an inline run and a lane's never write over
   * each other), and its tracks into the index; or, given `place`, its outputs renamed into place first and the entry
   * it answers. Nothing is written, and false answered, once the run may no longer commit (`stale`).
   */
  private async commit(run: Run, s: PlanStep, asked: PrepRecordStep | (() => Promise<{ entry: PrepRecordStep; heads: TrackHead[] }>), givenHeads: TrackHead[] = []): Promise<boolean> {
    const before = run.record.steps[s.id];
    const made = run.opts.madeBy ? { madeBy: run.opts.madeBy } : {};
    const given = typeof asked === "function" ? async () => ((r) => ({ ...r, entry: { ...r.entry, ...made } }))(await asked()) : { ...asked, ...made };
    if (typeof given !== "function") {
      if (run.dry) {
        run.record.steps[s.id] = given;
        return true;
      }
      // A step that came to the same thing again (still unavailable, still skipped for its media) writes nothing.
      if (before && givenHeads.length === 0 && canonical({ ...before, ranAt: null, madeBy: null }) === canonical({ ...given, ranAt: null, madeBy: null })) {
        run.record.steps[s.id] = given;
        return true;
      }
    }
    return this.locked(run.rec, async () => {
      if (this.stale(run)) return false;
      const { entry, heads } = typeof given === "function" ? await given() : { entry: given, heads: givenHeads };
      run.record.steps[s.id] = entry;
      const disk = await readJson<PrepRecord>(run.recordFile, this.warn);
      const base: PrepRecord = disk && disk.version === 1 && disk.recipe === run.recipe.id ? disk : { version: 1, recipe: run.recipe.id, steps: {} };
      base.steps[s.id] = entry;
      base.recording = run.identity;
      if (run.opts.params) base.params = run.opts.params;
      await writeAtomic(run.recordFile, base);
      if (heads.length > 0) {
        const indexFile = path.join(run.meta, `${run.info.file}.tracks.json`);
        // An index there isn't, or one that is empty or half-written, is made again from every step the record says is done, not from this one alone: a hit writes no heads, so a track left out now would never come back.
        const index = (await readJson<TrackIndex>(indexFile, this.warn)) ?? { recording: run.rec, seconds: run.info.seconds ?? 0, tracks: await this.rebuiltHeads(run, base, s) };
        index.recording = run.rec;
        index.seconds = run.info.seconds ?? index.seconds;
        // A head made again for the same output (a step adopted, its module not asked) keeps the shape its first head was told:
        // a curve's hop and start are the module's word, not the body's, and without them the reader takes 0.04 s from 0 and
        // every query on the curve reads the wrong seconds (comedy-pass 512: the panel show's laughs went to none after its words were heard again).
        const kept = (h: TrackHead): TrackHead => {
          const old = index.tracks.find((t) => t.id === h.id) as Record<string, unknown> | undefined;
          if (!old || (old.made as { hash?: unknown } | undefined)?.hash !== (h as { made?: { hash?: unknown } }).made?.hash) return h;
          const shape = Object.fromEntries(SHAPE.filter((k) => old[k] !== undefined && (h as unknown as Record<string, unknown>)[k] === undefined).map((k) => [k, old[k]]));
          return { ...h, ...shape } as TrackHead;
        };
        index.tracks = [...index.tracks.filter((t) => !heads.some((h) => h.id === t.id)), ...heads.map(kept)];
        await writeAtomic(indexFile, index);
      }
      return true;
    });
  }

  /**
   * The heads of every track the record says a step of this plan made (but `except`'s, which is being written now),
   * each from its output beside the recording: its shape from the body, its params the ones this run took or the
   * recipe's with their defaults. An output that isn't there any more is left out.
   */
  private async rebuiltHeads(run: Run, record: PrepRecord, except: PlanStep): Promise<TrackHead[]> {
    const heads: TrackHead[] = [];
    for (const p of run.plan.steps) {
      const entry = record.steps[p.id];
      const m = p.module;
      if (p.id === except.id || !m || entry?.state !== "done" || !entry.key || entry.module !== m.id) continue;
      const tracks = m.makes.filter((x) => x.kind !== "artifact");
      if (tracks.length === 0) continue;
      const ran = run.params.get(p.id);
      const given = ran ? { params: ran } : paramsWithDefaults(m, p.params);
      if ("error" in given) continue;
      const { params } = given;
      const made: Record<string, MadeOutput> = {};
      for (const make of tracks) {
        const name = p.names[make.name]!;
        const out = entry.outputs[name];
        const file = this.outputFile(run, p, make);
        if (out && (await stat(file).then((x) => x.isFile(), () => false))) made[name] = { ...out, file };
      }
      if (tracks.every((make) => made[p.names[make.name]!])) heads.push(...(await this.heads(run, p, m, params, entry.key, made)));
    }
    return heads;
  }

  /** Runs `work` after every earlier one for this recording: the record is read and written one at a time. */
  private locked<T>(key: string, work: () => Promise<T>): Promise<T> {
    const next = (this.locks.get(key) ?? Promise.resolve()).then(work, work);
    const tail = next.catch(() => undefined);
    this.locks.set(key, tail);
    void tail.then(() => {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    });
    return next;
  }

  /** A module's setup, once per version: a marker in its cache says it ran. */
  private async setup(m: PrepModuleManifest, command: string[], dir: string, env: NodeJS.ProcessEnv, cache: string, signal: AbortSignal): Promise<boolean> {
    const marker = path.join(cache, ".setup");
    if (await stat(marker).then(() => true, () => false)) return true;
    const out = await spawnModule(command, dir, { ...env, PREP_CACHE: cache }, null, signal, 30 * 60_000, () => undefined, () => undefined);
    if (out.code !== 0 || signal.aborted) return false;
    await writeFile(marker, `${m.version}\n`);
    return true;
  }
}

const tail = (stderr: string) => (stderr.trim() ? ` Its last words: ${stderr.trim().split("\n").slice(-8).join(" / ").slice(-600)}` : "");

interface Spawned {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  timedOut: boolean;
}

const isLine = (v: unknown): v is PrepLine => typeof v === "object" && v !== null && ("progress" in v || "done" in v || "skipped" in v || "failed" in v);

/**
 * Spawns a command in its own process group, the request on stdin, its stdout read as `PrepLine`s (anything else is
 * its log) and the last 64 KB of its stderr kept. An abort or the timeout sends SIGTERM to the group, and SIGKILL
 * five seconds after. Resolves when it has ended; whatever it left running in the group is killed then.
 */
function spawnModule(command: string[], cwd: string, env: NodeJS.ProcessEnv, request: PrepRequest | null, signal: AbortSignal, timeoutMs: number, onLine: (line: PrepLine) => void, onSpawn: (pid: number) => void): Promise<Spawned> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve({ code: null, signal: null, stderr: "", timedOut: false });
    const child = startProgram(command[0]!, command.slice(1), { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "";
    let timedOut = false;
    let resolved = false;
    const stop = (sig: NodeJS.Signals) => {
      stopTree(child, { group: true, signal: sig });
    };
    let killer: NodeJS.Timeout | null = null;
    const terminate = () => {
      stop("SIGTERM");
      killer ??= setTimeout(() => stop("SIGKILL"), KILL_AFTER_MS);
      killer.unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    timer.unref();
    signal.addEventListener("abort", terminate, { once: true });
    child.stdin.on("error", () => undefined);
    child.stdin.end(request ? JSON.stringify(request) : undefined);
    child.on("spawn", () => {
      try {
        os.setPriority(child.pid!, 10);
      } catch {
        /* a process that ended already, or a platform that won't */
      }
      onSpawn(child.pid!);
    });
    let buffered = "";
    child.stdout.on("data", (chunk: Buffer) => {
      buffered += chunk.toString();
      const at = buffered.lastIndexOf("\n");
      if (at < 0) return;
      for (const raw of buffered.slice(0, at).split("\n")) {
        const text = raw.trim();
        if (!text.startsWith("{")) continue;
        try {
          const parsed: unknown = JSON.parse(text);
          if (isLine(parsed)) onLine(parsed);
        } catch {
          /* its log */
        }
      }
      buffered = buffered.slice(at + 1);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-STDERR_TAIL);
    });
    let result: Spawned | null = null;
    const finish = () => {
      if (!result || resolved) return;
      resolved = true;
      clearTimeout(timer);
      if (killer) clearTimeout(killer);
      signal.removeEventListener("abort", terminate);
      // A last line without its newline.
      const text = buffered.trim();
      if (text.startsWith("{")) {
        try {
          const parsed: unknown = JSON.parse(text);
          if (isLine(parsed)) onLine(parsed);
        } catch {
          /* its log */
        }
      }
      stop("SIGKILL");
      resolve({ ...result, stderr });
    };
    child.on("error", (error) => {
      stderr += `\n${error.message}`;
      result ??= { code: null, signal: null, stderr, timedOut };
      finish();
    });
    child.on("exit", (code, sig) => {
      result = { code, signal: sig, stderr, timedOut };
      // Its pipes close with it, unless something it started holds them: don't wait for that.
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish();
      }, 1000).unref();
    });
    child.on("close", finish);
  });
}
