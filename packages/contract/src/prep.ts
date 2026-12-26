/**
 * Prep (HomeStudio map prep-recipes, ticket 153): what the library learns of a recording and how. A **prep module** is
 * a folder holding `prep-module.json` and the code it runs; the runner resolves a capability ("words", "people") to
 * one module that can run on this machine, runs it as a command (the request as JSON on stdin, JSON lines on stdout,
 * its outputs written to the `.part` paths it was given) and keeps what it made as sidecars beside the recording, in
 * the library folder's `.meta/`, with one record of everything that ran (`<file>.prep.json`).
 *
 * The name `module.ts` stays the producer module's: a bare "module" in code is that one, and this file says "prep
 * module" everywhere. A prep is a recipe of steps saved in the store (`preps/<id>.json`, pure data); the engine
 * knows no label, prompt or preset, each lives as params in such a file.
 */

import type { MadeBy } from "./api";
import type { NamedTrackQuery } from "./tracks";

/** A track kind, a name ticket 154 owns ("words" | "curve" | "events" | "segments" | "regions"); this file never defines its schema. */
export type TrackKind = string;

/** prep-module.json: one implementation of one capability. */
export interface PrepModuleManifest {
  /** "<capability>.<implementation>", kebab-case parts: "people-boxes.vision". Unique across every module folder. */
  id: string;
  /** Semver of what it writes. A change invalidates every output it made (it is in the cache key). */
  version: string;
  name: string;
  about?: string;
  /** What it computes, named in preps: "words", "audio-events", "speakers", "people-boxes", "people", "sections", "cut-out". */
  capability: string;
  /** Higher wins among the implementations that can run here. Built-ins use 0–100. */
  priority: number;
  takes: PrepTake[];
  makes: PrepMake[];
  /** JSON Schema (draft 2020-12) for one object. Its defaults are applied before hashing. A string property with format "path" names a file whose size and mtime join the key. */
  params: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties?: false };
  requires: PrepRequirements;
  /**
   * What of the engine's it calls beyond its request. `agent`: it runs `tools.agent`, so the agent's environment (the
   * config's `agent.env`, the account it answers on) is added to this module's own, and never written into a request.
   */
  uses?: "agent"[];
  /**
   * The engine's models it reads from `PrepRequest.models`, by id ("speakers"; `allModels` in transcript.ts). The step waits until
   * they were downloaded, unless every param that names a file is given: then it runs on the caller's own.
   */
  models?: string[];
  run: PrepRun;
  /** The run is stopped after base + perMinute × the recording's minutes. Default: 600 s + 60 s per minute. */
  timeout?: { base: number; perMinute: number };
}

export interface PrepTake {
  /** The key it is handed under in PrepRequest.inputs. */
  name: string;
  /** "recording" is the media file itself. "artifact" is a non-track file, matched by format. Anything else is a 154 track kind. */
  kind: "recording" | "artifact" | TrackKind;
  /** For an artifact: "info", "pcm-16k-mono", "detections". */
  format?: string;
  /** For "recording": the media it can read. A recording of another kind skips the step. */
  media?: ("video" | "audio" | "image")[];
  /** For "recording": it reads the sound, so a recording with none (a screen capture, a picture) skips the step. */
  sound?: boolean;
  /** A missing input is handed as null instead of skipping the step. */
  optional?: boolean;
}

export interface PrepMake {
  /** The sidecar's name: .meta/<file>.<name>.<ext>. One prep may not make a name twice (a step's `outputs` renames). */
  name: string;
  kind: "artifact" | TrackKind;
  format?: string;
  /** Default "json". */
  ext?: string;
  /** Kept in <cacheDir>/prep/ and not beside the recording. Made again only when a later step has to run (the 16 kHz WAV). */
  transient?: boolean;
  /** The labels it usually writes, for pickers. The output itself says which ones it wrote. */
  labels?: string[];
}

/** An output's name, as a make names it or a step's `outputs` renames it: one segment of a file's name, never a path. */
export const OUTPUT_NAME = /^[a-z0-9][a-z0-9-]*$/;
/** The sidecars the engine writes itself (the record, the track index, the film script): no output is called one. */
export const ENGINE_SIDECARS: readonly string[] = ["prep", "tracks", "film"];
/** The sidecars the library reads by name, each with the capability that makes it: only a module of that capability makes one, or a step renames to one. */
export const LIBRARY_SIDECARS: Readonly<Record<string, string>> = { info: "probe", peaks: "peaks", transcript: "words" };

/** What is wrong with `name` as the sidecar name of an output of `capability` (`.meta/<file>.<name>.<ext>`), or null when nothing is. */
export function outputNameProblem(name: unknown, capability: string): string | null {
  if (typeof name !== "string" || !OUTPUT_NAME.test(name)) return `${JSON.stringify(name)} isn't an output's name: lowercase letters, digits and dashes, which end a file's name.`;
  if (ENGINE_SIDECARS.includes(name)) return `"${name}" is the engine's own sidecar (${ENGINE_SIDECARS.join(", ")}): name the output something else.`;
  const owner = LIBRARY_SIDECARS[name];
  if (owner !== undefined && owner !== capability) return `"${name}" is the library's ${owner} sidecar, made only by a ${owner} step: name the output something else.`;
  return null;
}

export interface PrepRequirements {
  os?: ("darwin" | "linux" | "win32")[];
  arch?: ("arm64" | "x64")[];
  /** Any one of these: "metal" (Apple silicon GPU/ANE, CoreML), "cuda" (nvidia-smi answers) or "directml" (Windows, any DirectX 12 card). Unsaid: the CPU is enough. */
  gpu?: ("metal" | "cuda" | "directml")[];
  /** Programs on PATH or in the config's tool folders: ["uv"], ["swift"], ["claude"]. */
  binaries?: string[];
  /** Environment variable names that must be set. Values are never recorded. */
  env?: string[];
  memoryGB?: number;
  /** Run in the module folder for anything the fields above can't say. Answers {"ok": boolean, "detail"?: string} within 10 s. */
  check?: string[];
}

export type PrepRun =
  /** Spawned in the module folder as its own process group, with `env` added to the engine's. `setup` runs once per version before the first run (swift build, uv sync, a model download). */
  | { command: string[]; env?: Record<string, string>; setup?: string[] }
  /** Only for manifests inside packages/prep-modules: an engine function with the same request and lines (probe, audio, peaks, words). */
  | { builtin: string };

/** What a module gets on stdin, as one JSON document. */
export interface PrepRequest {
  version: 1;
  recording: { path: string; real: string; kind: "video" | "audio" | "image"; seconds: number | null; width: number | null; height: number | null };
  /** The take's name mapped to the absolute file, or null for a missing optional input. `query` is the handle of the saved query whose spans the file holds, when the step took one ("laughs"). */
  inputs: Record<string, { file: string; kind: string; format?: string; query?: string } | null>;
  /** Validated against `params`, with defaults applied. */
  params: Record<string, unknown>;
  /** The make's name mapped to the absolute .part path it must write. */
  outputs: Record<string, string>;
  /** Emptied after the run. */
  scratch: string;
  /** Kept across runs for this module and version: models, built binaries. */
  cache: string;
  /** Shared by every module and kept across versions: model files fetched once, in the store (`.homestudio/cache/models`). */
  models: string;
  /** `agent`: the agent's command (Claude Code's, Codex's or Antigravity's, told by its file's name), with `--model` and the config's model after it; its environment reaches only a module that `uses` it. */
  tools: { ffmpeg: string; ffprobe: string; agent: string[] | null };
}

/**
 * What a module says of the track a make wrote, by the make's name, so the index's head is not guessed: a curve's `hop`
 * (seconds a frame), `start` (seconds into the recording the first frame begins) and `frames`; a regions track's `fps`
 * (the recording's) and `sampleFps` (how often the detector looked). Left out, the runner reads what it can off the body.
 */
export interface PrepTrackShape {
  hop?: number;
  start?: number;
  frames?: number;
  fps?: number;
  sampleFps?: number;
}

/** What a module writes to stdout, one JSON object per line. Anything else is its log. stderr is kept for a failure's message. */
export type PrepLine =
  | { progress: { phase: string; fraction?: number; detail?: string } }
  | { done: { labels?: Record<string, string[]>; tracks?: Record<string, PrepTrackShape>; notes?: string[] } }
  | { skipped: { reason: string } }
  | { failed: { message: string } };

/** store preps/<id>.json */
export interface PrepRecipe {
  id: string;
  name: string;
  about?: string;
  steps: PrepStep[];
  /** How a clip of a recording prepped with this recipe shows its captions: `words` brings each word on at its own start, else a group whole. */
  captions?: { reveal?: "words" | "groups" };
  /** 154's saved queries that ship with this preset, as the `NamedTrackQuery` objects themselves (154's seam ruling, which amends 153's names). */
  queries?: NamedTrackQuery[];
  /** Set when the owner's copy was saved from a shipped preset (315): which one, and what it was then. */
  from?: PrepOrigin;
  /** Set on read, never stored: the shipped preset it came from has changed since (315). */
  behind?: PrepBehind;
}

/** Where a saved copy came from: the shipped preset (`<module>/<id>`), its canonical hash then, and the preset itself then, which is what the owner's own edits are told from. */
export interface PrepOrigin {
  preset: string;
  hash: string;
  base?: PrepRecipe;
}

/** What differs between a saved copy's shipped preset and what it was (or, with no record, the copy): paths like `steps.bits.params.cast`. */
export interface PrepBehind {
  preset: string;
  changed: string[];
}

/** `POST /api/preps/:id/update-from-preset`: the copy as written, what the shipped preset changed in it, and what stayed the owner's (paths as in `PrepBehind`). Nothing runs by itself. */
export interface PrepUpdateAnswer {
  prep: PrepRecipe;
  changed: string[];
  kept: string[];
  stale: { folder: string; recordings: string[] }[];
}

export interface PrepStep {
  /** Unique in the recipe: "words", "laughter", "bits". */
  id: string;
  capability: string;
  /** Pins one implementation. If it can't run here, the step fails and says why. It never falls back. */
  use?: string;
  params?: Record<string, unknown>;
  /** Names the feeder of a take when more than one could feed it: a step id, or "query:<name>" for one of 154's saved queries. */
  from?: Record<string, string>;
  /** Renames a make's sidecar, so one prep can run two implementations side by side. */
  outputs?: Record<string, string>;
}

/** .meta/<file>.prep.json: what ran on this recording, and the cache. */
export interface PrepRecord {
  version: 1;
  recipe: string;
  steps: Record<string, PrepRecordStep>;
  /** The recording's file as it was when a step last wrote here (of the original, when linked): a sidecar is adopted only beside the file it was made of. Absent in a record from before it was kept. */
  recording?: { size: number; mtimeMs: number };
  /** Params a run gave steps over the recipe's (step id → params), kept so the plan the library checks against is the one that ran. Absent: the recipe's own. */
  params?: Record<string, Record<string, unknown>>;
}

export interface PrepRecordStep {
  capability: string;
  module: string | null;
  moduleVersion: string | null;
  /** "people-boxes.vision: first that runs here (darwin arm64, metal)"; or why nothing could run. */
  why: string;
  passedOver: { module: string; why: string }[];
  key: string | null;
  state: "done" | "skipped" | "failed" | "unavailable";
  outputs: Record<string, { file: string; sha256: string; size: number; mtimeMs: number; labels?: string[] }>;
  ranAt: string | null;
  seconds: number | null;
  error?: string;
  /** What the module said of what it made (`done.notes`), as "300 disputes (292 splits, 8 gaps)" (516). */
  notes?: string[];
  /** What asked for the prep that wrote it (352): its job's maker; unsaid for a step written before this was kept. */
  madeBy?: MadeBy;
}
