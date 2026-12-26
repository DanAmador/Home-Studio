/**
 * The engine's local HTTP API, as the UI sees it. Types only.
 * The UI talks to nothing else, so another app's shell can show it and add its own pages.
 *
 * Every stage here is derived from the files on each read: the folders are the truth.
 */
import type { RowSettings } from "./rows";
import type { CameraAction, CheckResponse, Experiment, FilmOutcome, FilmProgress, ParameterSpec, Parameters, Problem, Refusal, ShotManifest, ShotResult, ShotResultStatus } from "./generated";
export type { ShotResult, ShotResultStatus };
import type { StillsSettings } from "./carousel";
import type { RecordOutcome } from "./producer";
import type { PrepModuleManifest, PrepRecipe } from "./prep";

/** The key of the adapter that films it, as registered with the engine: `unity`, or any a shell adds. */
export type ProducerAdapter = string;

export interface ProducerSummary {
  id: string;
  name: string;
  /** Absolute path of the producer's project on disk. */
  path: string;
  adapter: ProducerAdapter;
  /** What films for it, named for people as its adapter names it: "live Editor" for Unity, "browser" for a web app; "worker" when the adapter gives no name. */
  worker: string;
  /** Absolute path of the folder its shots are read from, in place. */
  shotsDir: string;
  shotsDirExists: boolean;
  /** Where the UI loads its producer module from, bundled; null when it has none. */
  module: string | null;
  /** Its own look while it's open in the studio (HomeStudio#94); null: HomeStudio's. */
  theme: ProducerThemeSummary | null;
  /** What kind of producer it is, as its adapter names itself ("Unity", "Web app", "Command") (619); falls back to `adapter`. */
  adapterLabel?: string;
  /** It offers Record: its recorder plays a performance into its app and writes a recipe from it (HomeStudio#95). */
  record: boolean;
  /** The brand kit new compositions in its project start with (618); null when it names none. */
  brand?: string | null;
}

/** One line of a producer check (`POST /api/producers/:id/check`, 619). */
export interface ProducerCheckLine {
  id: "path" | "worker" | "recipe";
  label: string;
  ok: boolean;
  detail: string;
}

/** Result of checking a producer (`POST /api/producers/:id/check`, 619). */
export interface ProducerCheckResult {
  producer: string;
  ok: boolean;
  lines: ProducerCheckLine[];
}

/**
 * A record run (HomeStudio#95): a performance played in a producer's recorder, as the engine follows
 * it: one at a time per producer, kept in memory until the next (a run ends with the engine that started it).
 * `POST /api/producers/:id/record` starts one (a `RecordRequest`), `GET` gives the last,
 * `POST …/record/cancel` stops it keeping nothing.
 */
export interface RecordRun {
  id: string;
  producer: string;
  /** The performance's and its recipe's name. */
  name: string;
  about: string | null;
  state: "recording" | "done" | "cancelled" | "failed";
  /** The app is open in the recorder's window. */
  open: boolean;
  /** Its clips in order: each one's title once its performer named it, and whether it is being recorded now. */
  clips: { name: string; title: string | null; recording: boolean }[];
  /** The moments marked, by name. */
  moments: string[];
  cancelling: boolean;
  startedAt: string;
  endedAt: string | null;
  /** How it ended: the performance kept and the recipe written, or why nothing was. */
  outcome: RecordOutcome | null;
}

/**
 * One recipe of a verify-all run (HomeStudio#220): `refused` when check said no to its defaults (nothing queued; `problems` say why),
 * `queued` and `running` while its dry film waits and plays, `verified` when every action was reached (`frames` and `beats` counted
 * over its shots), `failed` when its verify failed or never ran (`firstFailure` is the first action the run failed at, `message` why in words when no action is to blame).
 */
export interface VerifyAllRecipe {
  recipe: string;
  state: "verified" | "failed" | "refused" | "running" | "queued";
  /** The dry film job, absent for a refused recipe. */
  job?: string;
  /** check's problems, for a refused recipe. */
  problems?: Problem[];
  /**
   * Where a failed verify stopped: the section (the recipe's `stage`, the `setup` played unfilmed before a clip, or a `clip`'s schedule), the clip
   * (the setup's, or its schedule parameter when no clip is named; null in the stage), the action's place in its section, what it does and to whom, and the job's words for why.
   * `residue` says why the action is not version-proof, when the producer's provider says so.
   */
  firstFailure?: { section: "stage" | "setup" | "clip"; clip: string | null; index: number; do: string; who: string; why: string; residue?: string };
  /** Why a failed one failed, in words, when it did not fail at an action (a failure at one carries it as `firstFailure.why`). */
  message?: string;
  /** A verified recipe's frames run and beats marked, over all its shots. */
  frames?: number;
  beats?: number;
}

/** A verify-all run: every recipe of a producer checked on its defaults, a dry film queued for each that passed. Kept in memory until the engine stops. */
export interface VerifyAllReport {
  run: string;
  producer: string;
  startedAt: string;
  /** `running` while any recipe is queued or running; `done` when every one has ended. */
  state: "running" | "done";
  counts: Record<VerifyAllRecipe["state"], number>;
  recipes: VerifyAllRecipe[];
}

/** What `POST /api/producers/:id/verify-all` answers (a 202): the run to read, and each recipe's dry film job or why none was queued. */
export interface VerifyAllStarted {
  run: string;
  producer: string;
  startedAt: string;
  jobs: { recipe: string; job: string; shot: string }[];
  refused: { recipe: string; problems: Problem[] }[];
}

/** A producer's theme, served from its own folder: a CSS file setting HomeStudio's variables, its logo, and the colour scheme it's written for. */
export interface ProducerThemeSummary {
  /** Where the studio loads its CSS from; the files it names beside it are served there too. */
  css: string;
  /** Its logo, for the header; null when it has none. */
  logo: string | null;
  scheme: "light" | "dark";
}

/** `offline`: nothing to talk to. `busy`: it answered with a refusal. */
export type ProducerState = "ready" | "busy" | "offline";

export interface ProducerStatus {
  state: ProducerState;
  ready: boolean;
  refusal: Refusal | null;
  /** For people: why it is busy or offline. */
  detail: string | null;
  /** What the adapter knows of what it talks to, for people, in order: the Unity adapter's pid, port, mode and Unity version. */
  details: Record<string, string>;
  checkedAt: string;
}

export type HealthLevel = "warn" | "error";

export type HealthCode =
  | "no_manifest"
  | "bad_manifest"
  | "bad_result"
  | "no_media"
  | "no_data"
  | "bad_data"
  | "rows_differ"
  | "outdated";

export interface Health {
  code: HealthCode;
  level: HealthLevel;
  message: string;
}

/**
 * `clip`: clip.mp4. `still`: still.png (UI shots). `scene`: scene.html, a templated HyperFrames
 * sub-composition a scene recipe filmed, with the files it names beside it and its thumbnail
 * (thumb.png); its `variable` parameters stay its HyperFrames variables. `none`: none of them.
 */
export type ShotMedia = "clip" | "still" | "scene" | "none";

/** A shot's review: `new` until someone keeps or drops it. Nothing is deleted. `new` is the absence of a flag: review.json stores kept and dropped only (ruling S2). */
export type ReviewFlag = "new" | "kept" | "dropped";

export interface ReviewRequest {
  producer: string;
  /** The shot's id under the producer's shots folder. */
  shot: string;
  flag: ReviewFlag;
}

/** What a mark does: punch in on a spot, outline a region, put words on the picture, or note the moment. */
export type MarkKind = "zoom" | "highlight" | "caption" | "note";

/**
 * What a mark is pinned to: a frame or a range of its shot, which it stays with, or an event on the
 * shot's data track (`hit:fat#2`) with frames before and after it, which it can follow into a newer
 * shot of the same case.
 */
export type MarkPin =
  | { type: "frame"; frame: number }
  | { type: "range"; from: number; to: number }
  | { type: "event"; event: string; before: number; after: number };

/** A box on the picture, or on a target's box: x and y of its top-left, its width and height, each a share (0..1). */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Where a mark's words sit: just above or below its box (moving with its target), at the top, middle
 * or bottom of the picture, or centred on a spot of it (shares of the picture).
 */
export type TextAt = "above" | "below" | "top" | "middle" | "bottom" | { x: number; y: number };

/**
 * A note pinned to a moment of a shot, in the shape of a HyperFrames cue (issue #39): it exports as
 * `class="clip cue" data-cue=<kind> data-start data-duration data-target data-crop data-pad`.
 * Flat on purpose: it keeps every kind's fields, so changing its kind loses nothing.
 */
export interface Mark {
  id: string;
  kind: MarkKind;
  pin: MarkPin;
  /** The caption's words, the highlight's label, the zoom's reason, the note itself. */
  text: string;
  /**
   * What it is on: a region the shot's data track records every frame (its `regions` column), by name.
   * The zoom follows it and the words move with it. Null: the box sits on the picture itself.
   */
  target: string | null;
  /** The box: a share of the target's box (0,0,1,1 is all of it), or of the picture when there's no target. `data-crop`. */
  crop: Box;
  /** Zoom: room around the box, as a share of its size. `data-pad`. */
  pad: number;
  /** Where the words sit. */
  textAt: TextAt;
}

/**
 * One shot's marks. `GET /api/marks` answers it and `PUT /api/marks` replaces them all. The store keeps
 * those pinned to a frame or a range with the shot (`producers/<producer>/marks/<shot>.json`) and those
 * pinned to an event with the shot's case (`producers/<producer>/case-marks/<experiment>/<case>.json`),
 * so every shot of the case shows them (ADR 0004).
 */
export interface ShotMarks {
  producer: string;
  shot: string;
  /** The case its event marks belong to; null for a shot of none, whose marks all stay with it. Answered, never sent. */
  case?: CaseRef | null;
  marks: Mark[];
}

export interface ShotSummary {
  /** Its folder under the shots folder: `cover`, or `exp/case` inside an experiment. */
  id: string;
  producer: string;
  /** The last segment of the id. */
  name: string;
  /** The experiment folder it sits in, if any. */
  group: string | null;
  /** The case of its experiment it films (`a-home-run` for `cover-proof/a-home-run-2`); null for a shot filmed alone. A shot of a take films its take's case (`a` for `exp/a-again`), its clip named. */
  case: string | null;
  /** The take it's a shot of (its manifest's `take`, the folder its run was named), when one run filmed several; null otherwise. */
  take: string | null;
  /** The clip of its take it is (its manifest's `clip.name`), or null. */
  clip: string | null;
  review: ReviewFlag;
  media: ShotMedia;
  hasData: boolean;
  hasManifest: boolean;
  /** The manifest's recipe as written (older manifests name a script path). */
  recipe: string | null;
  /** The recipe in words: `ShootingRange.cs` becomes `Shooting range`. */
  recipeLabel: string | null;
  /** Short name for the take to show on screen, written by the producer. */
  label: string | null;
  /** How the take went (`worked`, `nothing`, or `broke`, with optional note), written by the producer. */
  result: ShotResult | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  frames: number | null;
  durationSeconds: number | null;
  commit: string | null;
  filmedAt: string | null;
  sizeBytes: number;
  /** The experiment's axis values that made this shot. */
  values: Record<string, unknown> | null;
  health: Health[];
}

export interface ExperimentAxisSummary {
  name: string;
  parameter: string | null;
  values: unknown[];
}

export interface ExperimentSummary {
  id: string;
  about: string | null;
  recipe: string | null;
  /** The recipe in words, as its shots' manifests name it, else as its definition does: the group it sits under. */
  recipeLabel: string | null;
  /** Where it was written: HomeStudio's store, the producer's own experiment.json, or nowhere (a folder of shots). */
  defined: "store" | "producer" | null;
  /** Its cases in order: the definition's, else its shots' cases. */
  cases: string[];
  axes: ExperimentAxisSummary[];
  shotIds: string[];
}

export interface ShotList {
  producer: string;
  scannedAt: string;
  shots: ShotSummary[];
  experiments: ExperimentSummary[];
}

export type ColumnType = "number" | "boolean" | "text" | "object";

export interface DataColumn {
  name: string;
  type: ColumnType;
  /** For numbers, over every row. */
  min: number | null;
  max: number | null;
  /** The same value on every row: nothing to plot. */
  constant: boolean;
}

export interface ShotDetail {
  shot: ShotSummary;
  manifest: ShotManifest | null;
  rows: number;
  columns: DataColumn[];
  experiment: ExperimentSummary | null;
}

/** `queued` includes a job a refusal sent back to wait for a retry. `refused` is a job refused until the queue gave up. `cancelled` is one asked to stop before its shot landed. */
export type FilmJobState = "queued" | "checking" | "filming" | "done" | "refused" | "failed" | "cancelled";

/** Who asked for a job: the UI, the `hs` CLI, or anything else that called the API (an agent). */
export type Requester = "ui" | "cli" | "agent";
export type Lane = "films" | "renders" | "preps";
export type JobKind = "film" | "experiment" | "render" | "prep";

/** One refusal that cost an attempt. Waiting on a hold costs none. */
export interface JobRefusal {
  at: string;
  code: Refusal;
  message: string | null;
}

/** The producer's commit when a try began (the shot's own once it lands), and HomeStudio's when the job was enqueued. */
export interface JobCommits {
  producer: string | null;
  homestudio: string | null;
}

/** One shot the engine's queue films, one job at a time across producers. */
export interface FilmJob {
  kind: "film";
  lane: "films";
  id: string;
  producer: string;
  recipe: string;
  parameters: Parameters;
  /** The shot's id under the producer's shots folder, e.g. `cover-20261002-031500` or `cover-untried/a-floated`. */
  shot: string;
  state: FilmJobState;
  /** How many refusals cost it an attempt; `refusals` has each one. */
  attempts: number;
  /** Each refusal that cost an attempt, oldest first; `attempts` is how many. */
  refusals: JobRefusal[];
  progress: FilmProgress | null;
  /** What the producer answered: set when the film ends, and while a refused job waits to retry. Null if it threw. */
  outcome: FilmOutcome | null;
  /** check's problems when check said no, so nothing was filmed; or the error that stopped the film. */
  problems: Problem[];
  /**
   * What check refused that the film went on without: an item or card the producer no longer has, taken out
   * of the setting naming it, or a setting left to its default. `parameters` is then what was filmed. Never
   * on a verify, which reports check's problems instead.
   */
  skipped?: Problem[];
  /** The experiment job that made it, or null. */
  parent: string | null;
  requestedBy: Requester;
  /** The worker that films it: `<producer>/live-editor`. */
  worker: string;
  commits: JobCommits;
  /** A try has reached the producer's film, so the folder may hold that try's work. */
  filmStarted: boolean;
  /** Cancel was asked and the film hasn't stopped yet. */
  cancelling: boolean;
  /** The producer's id for the film while it runs (the Unity adapter's Editor job id), kept so a restart can reattach. */
  handle: string | null;
  /** A verify: the same film with nothing kept. It ends `done` with a `verified` outcome, or `failed`; its `shot` only names it. */
  dry?: boolean;
  /** Each schedule action's status from this run, once it ended: what landed, what failed, what was never reached. Null when it can't be told. */
  statuses?: ScheduleStatus[] | null;
  enqueuedAt: string;
  /** When the current try began; null while it waits in the queue. */
  startedAt: string | null;
  endedAt: string | null;
}

/** `shot` names the folder (one or two lowercase segments joined by `/`); without it the engine names one. Without `requestedBy` the job is recorded as an agent's. */
export interface FilmJobRequest {
  producer: string;
  recipe: string;
  parameters: Parameters;
  shot?: string;
  requestedBy?: Requester;
  /** Verify: film it dry, keeping nothing. `shot` then only names the job (a case's `<experiment>/<case>`), and may be a shot that exists. */
  dry?: boolean;
}

/** `reached`: its event landed. `failed`: the run failed there, the first action it never reached. `not_reached`: the run ended before it. */
export type ActionStatus = "reached" | "failed" | "not_reached";

/** One schedule action as a run left it: its place in the schedule, what it is, and its status, with the frame it landed on. */
export interface ScheduleActionStatus {
  index: number;
  t: number;
  do: string;
  who: string;
  status: ActionStatus;
  /** Its landing frame in its shot, when reached. */
  frame: number | null;
  /** What it did in words, as the run said, when reached. */
  words: string | null;
}

/** A schedule parameter's actions as a run left them: the clip whose shot played it, if a take's. */
export interface ScheduleStatus {
  parameter: string;
  clip: string | null;
  actions: ScheduleActionStatus[];
}

/** `rendering` is the HyperFrames render running. A failed or cancelled render leaves no folder. */
export type RenderJobState = "queued" | "rendering" | "done" | "failed" | "cancelled";

/** A composition rendered to an mp4 by the renderer, one at a time, into `renders/<composition>/<render>/`. */
export interface RenderJob {
  kind: "render";
  lane: "renders";
  id: string;
  composition: string;
  /** Named by the person who asked; it ends the render's id. */
  label: string | null;
  /** The render's id and folder name: its start time plus the label, `20261005-121900-teaser`. Set when it starts. */
  render: string | null;
  state: RenderJobState;
  /** The renderer's own words for where it is, and how far along. */
  progress: { percent: number; phase: string } | null;
  /** Why it failed, in words. */
  error: string | null;
  /** Caption words it shows that must never be posted (427), said in plain words; null or unsaid for none. Found when it is asked for and again as it renders. */
  warning?: string | null;
  quality: RenderQuality;
  /** The format it renders; null for a job queued before formats. `<format>.<language>` (`16x9.es`) once the composition speaks more than one language (ADR 0008). */
  format: string | null;
  /** The part of the composition it renders; null (or unsaid, for a job queued before ranges) for the whole cut. */
  range?: RenderRange | null;
  /** The integrated loudness its sound is set to, in LUFS; null for a render left as mixed, unsaid (a job queued before loudness) too. */
  loudness?: number | null;
  /** Render at the composition's own size (4K for a 2160x3840 composition); unsaid or false, a video bigger than 1080p is shrunk to a short edge of 1080 (520: the owner's disk). */
  full?: boolean;
  /** The request it was one of: each format asked for at once is a job of its own, with the same batch. */
  batch?: string | null;
  /** The failed or cancelled job this one renders again (`POST /api/render-jobs/:id/retry`); null or unsaid for a render asked for as new. */
  retryOf?: string | null;
  /** The workflow run that made it; null or unsaid for a render not made by a run. */
  run?: string | null;
  /** The cut (a range of the composition, its id in the composition's `cuts.json`) it renders; null or unsaid for any other render. */
  cut?: string | null;
  /** The cut's name, set with `cut`; kept into the render's `render.json`. */
  name?: string;
  requestedBy: Requester;
  /** What asked for it (352): a person, Claude by a tool, a run's item; unsaid for one asked for before this was kept. */
  madeBy?: MadeBy;
  worker: string;
  commits: { homestudio: string | null };
  enqueuedAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

/** HyperFrames' quality presets: `draft` to look quickly, `looks` its default, `delivery` for upload. */
export type RenderQuality = "draft" | "looks" | "delivery";

/** A stretch of a composition to render, in its seconds, `from` before `to`. */
export interface RenderRange {
  from: number;
  to: number;
  /** Stretches taken out inside this cut alone (549), in the composition's seconds: dropped from captions, and cut out after the render. */
  out?: { from: number; to: number }[];
  /** Seconds each recording's footage and sound play later in it than the composition has them, by recording (`<folder>/<file>`): a stack's clips put in sync at the range's middle by Sync's offsets and drift (two-new-shows 437). */
  shifts?: Record<string, number>;
  /** Sound files the range plays in place of the composition's, by the composition's `src` (510: a cut's cleaned sound). */
  sounds?: Record<string, string>;
  /** Picture files the range's footage plays in place of each recording's, by recording (`<folder>/<file>`), as `refs/library/…` paths (511: a cut's cleaned picture, its grade baked in). */
  pictures?: Record<string, string>;
  /** The look the range is dressed in at render (514): its captions in the brand's style, and the brand's end card after its end for `endSeconds` when it has one. */
  look?: RangeLook;
}

/** A range's look (514): a brand kit's caption style on the range's captions, nothing copied into its source; the brand's end card after the range only when `endSeconds` says how long (none when absent). */
export interface RangeLook {
  brand: string;
  endSeconds?: number;
}

export interface RenderRequest {
  composition: string;
  label?: string;
  quality?: RenderQuality;
  /** Only this part of the composition; the whole cut when unsaid. */
  range?: RenderRange;
  /** Integrated LUFS the render's sound is set to, true peak under -1.5 dBTP; -14 (social) when unsaid, null to leave it as mixed. */
  loudness?: number | null;
  /** Render at the composition's own size (4K for a 2160x3840 composition); unsaid or false, a video bigger than 1080p is shrunk to a short edge of 1080 (520: the owner's disk). */
  full?: boolean;
  /** The formats to render, one job each; every one of the composition's when unsaid. */
  formats?: string[];
  /** The languages to render (ADR 0008), one job per format and language; every one of the composition's when unsaid. A composition of one language renders it under its format's name alone. */
  languages?: string[];
  requestedBy?: Requester;
  /** The workflow run that asks for it (set by the conductor); unsaid for a render asked for by a person or an agent. */
  run?: string;
  /** The cut it renders, a range of the composition by its id (set by `…/cuts/ranges/:id/render`); unsaid for any other render. */
  cut?: string;
  /** The cut's name, kept into the render's `render.json` with `cut`; unsaid for any other render. */
  name?: string;
}

/** `render.json`, beside `render.mp4`: what was rendered, from what, and how long it took. Kept for every render, even once its mp4 is pruned. */
export interface RenderRecord {
  version: 1;
  id: string;
  composition: string;
  label: string | null;
  /** The mp4's name in the render's folder; null once pruned, and for a stills format's, which has `files`. */
  file: string | null;
  /** A stills format's slides, in the render's folder in order (`slide-01.jpg`…), beside its `stills.json`. */
  files?: string[];
  bytes: number;
  width: number;
  height: number;
  seconds: number;
  quality: RenderQuality;
  /** The format it was rendered in; null for a render made before formats. */
  format: string | null;
  /** The part of the composition it shows, in the composition's seconds; null (or unsaid, for a render made before ranges) for the whole cut. `seconds` is its own length. */
  range?: RenderRange | null;
  /** The request it was one of, shared by the formats rendered for it (unsaid before batches). */
  batch?: string | null;
  /** Rendered at the composition's own size, asked for (`full`); unsaid for one shrunk to a short edge of 1080, or one that was 1080p or smaller already. `width` and `height` are the file's. */
  full?: boolean;
  /** The workflow run that made it; null or unsaid for a render not made by a run. */
  run?: string | null;
  /** The cut (a range of the composition, its id in `cuts.json`) it renders; null or unsaid for any other render. */
  cut?: string | null;
  /** The cut's name when it renders one, kept so the export keeps its name when the cut is renamed or gone; unsaid for any other render. */
  name?: string;
  /** What asked for it (352): a person, Claude by a tool, a run's item; unsaid for one asked for before this was kept. */
  madeBy?: MadeBy;
  /** Caption words it showed that must never be posted (427), in plain words; unsaid for none. */
  warning?: string;
  /** The shots it used, as the composition placed them: each scene's film as it played, a newer film of its case put in since or else the shot it was made from, and when that film was filmed. */
  shots: { slot: string; producer: string; shot: string; start: number; seconds: number; filmedAt: string | null }[];
  commits: {
    homestudio: string | null;
    /** The store's commit when the render ran, for a render made before the edit log. */
    store?: string | null;
    /** The composition's newest edit in its edit log when the render ran: the composition as rendered. */
    edit?: string | null;
    /** Each producer's commit when the render ran. */
    producers: Record<string, string | null>;
  };
  hyperframes: string;
  startedAt: string;
  renderSeconds: number;
}

// ---- preps --------------------------------------------------------------------------------------------------------

/** `waiting`: a heavy step held back while a render or film runs. `unavailable`: no module for it runs on this machine. */
export type PrepStepState = "queued" | "waiting" | "running" | "done" | "skipped" | "failed" | "unavailable" | "cancelled";
export type PrepJobState = "queued" | "running" | "done" | "failed" | "cancelled";

export interface PrepJobStep {
  /** The recipe's step id, or an implicit feeder's capability. */
  id: string;
  capability: string;
  /** The resolved prep module, null when unavailable. */
  module: string | null;
  state: PrepStepState;
  /** Done from the cache: nothing ran. */
  hit: boolean;
  progress: { phase: string; fraction: number | null; detail: string | null } | null;
  /** Why skipped, unavailable, waiting or failed, in words. */
  why: string | null;
  startedAt: string | null;
  seconds: number | null;
}

/** One prep of one recording on the analyser, one at a time (HomeStudio map prep-recipes, ticket 155). */
export interface PrepJob {
  kind: "prep";
  lane: "preps";
  id: string;
  /** `<folder>/<file>`. */
  recording: string;
  /** A prep id: "default" or `<store>/preps/<id>.json`. */
  recipe: string;
  /** Run up to these steps (and their feeders); null runs every step. */
  only: string[] | null;
  /** These steps run even when their key matches. */
  force: string[];
  /** Params for steps over the recipe's, by step id (`{ bits: { cast: "…" } }`); the recipe's own when absent. */
  params?: Record<string, Record<string, unknown>>;
  trigger: "arrival" | "moved" | "asked" | "retry";
  state: PrepJobState;
  /** The plan in run order, made at enqueue and made again when it starts. */
  steps: PrepJobStep[];
  /** The first failed step's message. */
  error: string | null;
  /** The module process running now. Its output files come with reattaching after a restart, which is not built: a restart runs the step again. */
  handle: { step: string; pid: number; lines: string; stderr: string } | null;
  cancelling: boolean;
  retryOf: string | null;
  requestedBy: Requester;
  /** What asked for it (352): a person, Claude by `prep`, a run's item; the engine for an arrival. Unsaid before this was kept. */
  madeBy?: MadeBy;
  worker: "analyser";
  commits: { homestudio: string | null };
  enqueuedAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

/** `POST /api/library/recordings/:folder/:file/prep`. 202 PrepJob, or 200 `{ queued: false, recording }` when nothing would run. */
export interface PrepJobRequest {
  recipe?: string;
  /** Params for steps over the recipe's, by step id: kept with the recording's prep, so a later prep without them runs with them. */
  params?: Record<string, Record<string, unknown>>;
  steps?: string[];
  force?: boolean;
  next?: boolean;
  requestedBy?: Requester;
}

/** `POST /api/library/folders/:folder/prep`: every recording whose plan has a stale or missing step (all of them with `all`). */
export interface FolderPrepRequest {
  recipe?: string;
  all?: boolean;
  force?: boolean;
  requestedBy?: Requester;
}

export interface FolderPrepAnswer {
  queued: PrepJob[];
  /** Recordings that already have a live job. */
  current: string[];
}

/** What a recording's prep says of itself (`Recording.prep`): its record overlaid with the live job. Filled by the library once it asks the lane; null until then. */
export interface RecordingPrep {
  recipe: string;
  /** Each step; `madeBy` what asked for the prep that last wrote it (352), unsaid before that was kept. */
  steps: { id: string; capability: string; module: string | null; why: string; state: "done" | "stale" | "queued" | "running" | "skipped" | "failed" | "unavailable"; progress: PrepJobStep["progress"]; madeBy?: MadeBy }[];
}

/** How a capability becomes one module on this machine (prep-recipes#153): the one chosen and why, and why each other was passed over. */
export interface PrepCapabilityChoice {
  capability: string;
  /** The module that would run here; null when none can. */
  module: string | null;
  why: string;
  passedOver: { module: string; why: string }[];
  /** `unavailable`: nothing runs here (a prep goes on without it); `pin-failed`: a pinned module can't run (the step fails). */
  outcome: "chosen" | "unavailable" | "pin-failed";
}

/** One module folder as `GET /api/prep/modules` lists it. */
export interface PrepModuleEntry {
  id: string;
  dir: string;
  builtin: boolean;
  manifest: PrepModuleManifest | null;
  error: string | null;
  runs: { ok: true } | { ok: false; why: string } | null;
}

/** `GET /api/prep/modules`: every module found, and each capability as this machine resolves it with no pin (prep-recipes#163). */
export interface PrepModulesAnswer {
  modules: PrepModuleEntry[];
  capabilities: PrepCapabilityChoice[];
}

/** A prep a module ships as data (`<module>/presets/<id>.json`): read-only; using one saves a copy in the store as the owner's (prep-recipes#163). */
export interface PrepPreset {
  id: string;
  /** The id of the module whose folder ships it. */
  shippedBy: string;
  file: string;
  /** Null when the file isn't a prep, and `error` says why. */
  recipe: PrepRecipe | null;
  error: string | null;
}

/** `GET /api/prep/presets`. */
export interface PrepPresetsAnswer {
  presets: PrepPreset[];
}

/** The recordings of one folder bound to a prep whose plan has a step to run: what "Re-run on N" preps. */
export interface StalePrepFolder {
  folder: string;
  recordings: string[];
}

/** `PUT /api/preps/:id`: the prep as saved, and the recordings in the folders bound to it that it left with a step to run. Nothing runs by itself (155). */
export interface PrepSaveAnswer {
  prep: PrepRecipe;
  stale: StalePrepFolder[];
}

/** Which prep a library folder runs on arrival (`library/<folder>/.meta/folder.json`). */
export interface FolderBinding {
  folder: string;
  /** The prep's id: `default` when the folder names none. */
  prep: string;
  /** Whether the folder names its prep, rather than falling back to `default`. */
  bound: boolean;
  /** The project the folder is in, as set (`PUT /api/library/folders/:folder/project`); null (or unsaid) when it names none, and the folder's own name is its project. Its recordings, and the compositions made of them, are in it. */
  project?: string | null;
  /** What last set its prep or project (352); unsaid for a binding set before this was kept. */
  madeBy?: MadeBy;
}

/** `PUT /api/library/folders/:folder/project` and `PUT /api/compositions/:name/project`: a project's name, or null (or "") to take the one set off. */
export interface ProjectRequest {
  project: string | null;
}

/** What put a composition in its project (gig-stress-test 347): its own `meta:project`, its footage's library folder, or its producer. */
export type ProjectSource = "meta" | "folder" | "producer";

/**
 * A project as `GET /api/projects-list` lists it (gig-stress-test 347): derived, nothing stored but a composition's `meta:project`
 * and a folder's `project`. `name` null is Loose: the compositions no project holds.
 */
export interface ProjectSummary {
  name: string | null;
  /** What it is for (607): the stored kind, else a guess from what it holds (`kindGuessed`); Loose has none. */
  kind?: ProjectKind;
  /** True when `kind` was worked out from the project's contents, not chosen. */
  kindGuessed?: boolean;
  /** Its id: its name (ADR 0010 keys the one projects.json by name); null for Loose. */
  id?: string | null;
  /** What it is called as people read it: the stored title, else its name made readable (`gig-night` is `Gig night`). Loose is `Loose`. */
  title?: string;
  /** The brand its runs look like; unsaid until set. */
  brand?: string;
  /** The preset its runs start from; unsaid until set. */
  preset?: string;
  /** The workflow it runs by default (ticket 580); unsaid until set. */
  workflow?: ProjectWorkflow;
  /** When it was made: the stored time, else when its entry was made; null for one worked out from folders and compositions. */
  createdAt?: string | null;
  /** Its compositions' names, newest change first. */
  compositions: string[];
  /** How many of them are cuts (they say the span of a source they were cut from). */
  cuts: number;
  /** The library folders in it, each with how many recordings it holds. */
  folders: { name: string; recordings: number }[];
  /** The producers whose footage put compositions in it. */
  producers: string[];
  /** What put its compositions and folders in it. */
  from: ProjectSource[];
  /** When its newest render began; null with none. */
  lastRender: string | null;
  /** Its newest composition's `updatedAt`; null with none. */
  updatedAt: string | null;
  /** The single recordings and shots picked for it (ADR 0010), in the order they were picked; a folder in it, whole, is in `folders`. */
  picks: ProjectPickSummary[];
  /** The filmed takes its compositions play (a producer's shot in a scene), for its Footage tab; each can be read into lines (ticket 566). */
  takes?: ProjectTake[];
}

/** What a project is for (607): a recording in and clips out, a producer's recipes in and a captioned film out, shots and a full timeline, or nothing set. */
export type ProjectKind = "show" | "tutorial" | "trailer" | "blank";
export const PROJECT_KINDS: readonly ProjectKind[] = ["show", "tutorial", "trailer", "blank"];

/** The workflow a project runs by default, with the preset it starts from. */
export interface ProjectWorkflow {
  id: string;
  preset?: string;
}

/** `PATCH /api/projects/:name` (the `edit_project` tool): what changes; a field left out stays, null takes `brand`, `preset` or `workflow` off. A rename changes only the title, never the name. */
export interface ProjectEdit {
  title?: string;
  brand?: string | null;
  preset?: string | null;
  workflow?: ProjectWorkflow | null;
  kind?: ProjectKind;
}

/** What a composition is in its project: a show (made from a recording, holds cuts), a film (authored, scene by scene) or a copy (detached from a cut). */
export type CompositionRole = "show" | "film" | "copy";

/** One thing picked for a project: a library recording by its name (`<folder>/<file>`), or a producer's shot by its producer and its id (its folder under the shots, `cover` or `exp/case`). A pick only points; nothing is copied. */
export type ProjectPick = { kind: "recording"; recording: string } | { kind: "shot"; producer: string; shot: string };

/** A pick as the projects answer lists it: who picked it, and `missing` when it points at a linked recording whose original is gone or a shot whose folder is gone. */
export type ProjectPickSummary = ProjectPick & { madeBy: MadeBy; missing?: boolean };

/** `POST /api/projects`: a project made with nothing in it. 409 for a name a project already has. */
export interface NewProjectRequest {
  name: string;
  /** What it is for; left out it is guessed from what the project comes to hold. */
  kind?: ProjectKind;
}

/** `PUT /api/projects/:name/picks`: picks put in and taken out, answered with the project's `ProjectSummary`. A pick already there, or a recording in a folder the project holds, is not written; one not there is not an error to take out. */
export interface ProjectPicksRequest {
  add?: ProjectPick[];
  remove?: ProjectPick[];
}

/** `GET /api/projects-list` and the `projects` tool: every project, the latest work first, Loose last. */
export interface ProjectsAnswer {
  projects: ProjectSummary[];
}

/** `PUT /api/library/folders/:folder/prep-binding`: a prep's id, or null to fall back to `default`. */
export interface FolderBindingRequest {
  prep: string | null;
}

/** `GET` and `PUT /api/library/folders/:folder/prep-binding`: the binding, and the recordings already in the folder whose plan under it has a step to run. Binding runs none of them. */
export interface FolderBindingAnswer extends FolderBinding {
  waiting: string[];
}

/** `GET /api/prep/bindings`: every library folder's binding. */
export interface FolderBindingsAnswer {
  bindings: FolderBinding[];
}

/** `GET /api/library/recordings/:folder/:file/prep`: what the folder's prep would do to the recording now, nothing run. */
export interface RecordingPrepPlan {
  recording: string;
  recipe: string;
  steps: {
    id: string;
    capability: string;
    /** Added because a step needs what it makes, not named in the prep. */
    implicit: boolean;
    module: string | null;
    /** `queued`: it would run (never run, or its params, module or inputs changed); `done`: a hit. */
    state: PrepStepState;
    why: string | null;
    passedOver: { module: string; why: string }[];
  }[];
  /** What keeps the prep from being planned at all. */
  errors: string[];
}

/** Every kind of job the queue keeps. */
export type Job = FilmJob | RenderJob | PrepJob;

// ---- exports ------------------------------------------------------------------------------------------------------

/**
 * What a render's shot was made from, read off its producer's shots folder now. The render keeps only the shot's
 * id (`RenderRecord.shots`); this follows the id to its recipe, case and the parameters it was filmed with.
 */
export interface ShotLineage {
  /** The shot's folder is still in the producer's shots folder. False: the render is all that's left of it, and the rest is null. */
  found: boolean;
  recipe: string | null;
  /** The recipe in words: `Shooting range`. */
  recipeLabel: string | null;
  /** The experiment folder it sits in, if any. */
  experiment: string | null;
  /** The case of that experiment it films, if any. */
  case: string | null;
  take: string | null;
  clip: string | null;
  /** The manifest's parameters: what the recipe was filmed with. */
  parameters: Parameters | null;
  /** The experiment's axis values that made it. */
  values: Record<string, unknown> | null;
  /** The producer's commit when it was filmed. */
  commit: string | null;
  /** When it was filmed, by its manifest now; later than the render's own `filmedAt` when it has been filmed again since. */
  filmedAt: string | null;
}

/** One case of the producer's footage an authored scene plays (`data-case`), and the film it plays now. */
export interface ExportFootage {
  /** As the scene's elements write it: `game:playtest/open-title`. */
  ref: string;
  producer: string;
  experiment: string;
  case: string;
  media: "clip" | "still";
  /** Its case is saved in the producer's store. An unsaved case's recipe and values are its playing film's manifest's. */
  saved: boolean;
  /** The producer's shot its elements play, by reference (`playtest/open-title-re`); null for a copy in the composition's own folder. */
  playing: string | null;
  /** Why the film it plays is outdated, in words; null when it isn't, or can't be told. */
  outdated: string | null;
  /** What the playing film was made from; null when it isn't a shot of the producer's now. */
  lineage: ShotLineage | null;
}

/**
 * One scene of an export, as the composition placed it. A scene of a shot has its shot's `lineage`. An authored
 * scene's `shot` is only the slot's nominal one: what it plays is its `footage`, each case with its film's lineage.
 */
export interface ExportShot {
  slot: string;
  producer: string;
  shot: string;
  start: number;
  seconds: number;
  /** When the film the render played was made. */
  filmedAt: string | null;
  /** With lineage asked for. */
  lineage?: ShotLineage;
  /** The cases an authored scene plays; with lineage asked for. */
  footage?: ExportFootage[];
}

/**
 * One render of a composition in one format, as the exports list shows it: the mp4 and its `render.json` once
 * rendered, or the job that will make it, is making it, or failed to. `GET /api/exports`.
 */
export interface Export {
  /** What it renders: the composition, and the cut of it when it is one (a range's id in `cuts.json`). */
  of: { composition: string; cut?: string };
  /** What to call it: the cut's name when it is a cut's, else its label, else its title. */
  name: string;
  /**
   * `<composition>/<format>/<render>` for a render on disk (`<composition>/<render>` made before formats). A render
   * that has none yet, or never had one (queued, failed, cancelled), is its job's id.
   */
  id: string;
  composition: string;
  /** The composition's title as people read it; null when it is gone. */
  title: string | null;
  format: string | null;
  /** The render's folder name; null while it waits, and for one that failed or was cancelled. */
  render: string | null;
  label: string | null;
  state: RenderJobState;
  quality: RenderQuality;
  range: RenderRange | null;
  /** The request it was one of: the formats asked for at once share it. */
  batch: string | null;
  /** The workflow run that made this render, null for one not made by a run. */
  run: string | null;
  /** The cut of the composition it renders (a range, its id in `cuts.json`); null for any other render. */
  cut?: string | null;
  width: number | null;
  height: number | null;
  /** Its length. */
  seconds: number | null;
  bytes: number | null;
  /** Where the engine serves the mp4: set once it is done. */
  file: string | null;
  /** A stills render's slides in order, where the engine serves each; the folder's, for a render that has them. */
  files?: string[];
  progress: { percent: number; phase: string } | null;
  /** Why it failed, in words. */
  error: string | null;
  /** Caption words it shows that must never be posted (427), in plain words: its render.json's once rendered, its job's before; unsaid for none. */
  warning?: string | null;
  /** The render job that made it, while the engine remembers the job (the last 50 that ended); null for an older render. */
  job: string | null;
  requestedBy: Requester | null;
  /** What made it (352): from its `render.json`, else its job; unsaid for a render made before this was kept. */
  madeBy?: MadeBy;
  enqueuedAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  /** How long the renderer took, in seconds. */
  renderSeconds: number | null;
  /** The HyperFrames version that rendered it. */
  hyperframes: string | null;
  commits: RenderRecord["commits"];
  shots: ExportShot[];
  /** Whether this is the render the composition ships in its format (its `delivery.json` picks it). */
  ships: boolean;
  /**
   * With lineage asked for: whether the composition is as this render left it (its newest edit is the render's
   * `commits.edit`), so each scene's `footage` is exactly what the render played. False: the footage listed is what
   * the composition plays now, edited since. Null when it can't be told (the composition is gone, or the render has no edit).
   */
  asRendered?: boolean | null;
}

/** `GET /api/exports`: the live ones first (rendering, then the queue), then the rest newest first. `total` is before `limit`. */
export interface ExportsView {
  exports: Export[];
  total: number;
}

export interface JobsView {
  /** Each lane's live jobs in the order they run: the running one first, then the queue. */
  lanes: { films: FilmJob[]; renders: RenderJob[]; preps: PrepJob[] };
  /** Jobs that ended, newest first: the last 50. */
  ended: Job[];
}

/** `GET /api/assistants`: the address an AI tool connects to, and each tool that has asked it, newest first. */
export interface AssistantsView {
  url: string;
  seen: { name: string; at: string }[];
}

// ---- workers and hold ---------------------------------------------------------------------------------------------

/** Why a producer is on hold: the owner's switch, or an Editor that answered `halted`. Either way, only the owner clears it. */
export type HoldReason = "owner" | "halted";

/** A producer on hold films nothing new; its jobs wait without spending attempts. */
export interface Hold {
  producer: string;
  reason: HoldReason;
  /** For people: what the producer said when it halted. */
  detail: string | null;
  since: string;
}

export interface HoldRequest {
  on: boolean;
}

/**
 * What a worker is doing, from what HomeStudio already knows (the queue, the holds, the producer's
 * last status), never from a probe of its own. `unknown` is a worker whose producer hasn't been asked yet.
 */
export type WorkerState = "free" | "checking" | "filming" | "rendering" | "held" | "halted" | "busy" | "unreachable" | "unknown" | "analysing" | "yielding";

/** A producer's live Editor, which films its jobs one at a time, the renderer, which renders compositions one at a time, or the analyser, which preps recordings one at a time. */
export interface Worker {
  id: string;
  kind: "live-editor" | "renderer" | "analyser";
  /** The producer whose films it runs; null for the renderer and the analyser. */
  producer: string | null;
  state: WorkerState;
  /** For people: what it is busy with, why it is unreachable, or why it halted. */
  detail: string | null;
  /** The job it runs now: a film's shot and recipe, a render's composition, or a prep's recording and the step it is on. */
  job: { id: string; shot: string; recipe: string } | { id: string; composition: string } | { id: string; recording: string; step: string | null } | null;
  hold: Hold | null;
}

/** What the owner is looking at on a composition's page when they talk to Claude: the playhead, and the shot or cue picked. */
export interface ViewContext {
  /** The playhead, in seconds of the composition. */
  time: number;
  picked: { kind: "shot"; slot: string } | { kind: "cue"; slot: string; id: string } | null;
}

/**
 * What's picked in the studio (HomeStudio#107): scenes by slot, cues and camera keyframes by scene and id,
 * audio clips by id, tracks by number, a voice's words as `<clip>:w<n>`.
 */
export interface StudioSelection {
  scenes: string[];
  cues: { slot: string; id: string }[];
  camera: { slot: string; id: string }[];
  audioClips: string[];
  tracks: number[];
  words: string[];
  /** Comments picked (HomeStudio#113), by id. */
  comments: string[];
  /** The range marked on the timeline (I and O, or a drag on the ruler), seconds of the composition; absent when none is. */
  range?: TimeRange;
  /** The element of a scene picked on the picture (a double-click in the player); absent when none is. */
  elements?: ElementPick[];
}

/**
 * An element of a scene's file picked on the picture: its scene `slot`, its `id`, else (an element without one) its
 * `path` from the scene's root, each step its tag and place among its parent's children of that tag, from 1
 * (`div[1]/div[3]`), and the playhead when it was picked (seconds of the composition).
 */
export interface ElementPick {
  slot: string;
  id?: string;
  path?: string;
  time: number;
}

/** A stretch of a composition's time, seconds of it, `start` before `end`: what the studio marks with I and O and `cut_range` takes out. */
export interface TimeRange {
  start: number;
  end: number;
}

/**
 * A mention (HomeStudio#114): one picked thing put into what the owner says to Claude, in the shapes
 * `StudioSelection` uses, so Claude is given what it names and not only its words. `label` is the chip's
 * short name (`@twins 40–50 s`, `@words "then we"`, `@A2 clip 1`, `@comment c3`); the engine makes one when it is left out.
 */
export type Mention =
  | { kind: "scene"; slot: string; label?: string }
  | { kind: "cue"; slot: string; id: string; label?: string }
  | { kind: "camera"; slot: string; id: string; label?: string }
  /** A run of a voice's words, `<clip>:w<n>` as `StudioSelection.words`. */
  | { kind: "words"; words: string[]; label?: string }
  | { kind: "audioClip"; id: string; label?: string }
  | { kind: "track"; n: number; label?: string }
  | { kind: "comment"; id: string; label?: string }
  /** A box drawn on the picture (shares of it) at a moment (seconds of the composition). */
  | { kind: "box"; x: number; y: number; w: number; h: number; time: number; label?: string }
  /** A range of the timeline (seconds of the composition): resolved to the scenes, cues, words and clips it covers. */
  | { kind: "range"; start: number; end: number; label?: string }
  /** A line of the Script (T3.1), by its `ScriptMoment.id`. */
  | { kind: "moment"; id: string; label?: string }
  /**
   * An element of a scene's file by its id (`#round1-t7`, `CompositionShot.sceneElements`), in scene `slot`, else the scene that has it;
   * or one without an id by its `path` from scene `slot`'s root (`ElementPick.path`). `time` is when it was picked, seconds of the composition.
   */
  | { kind: "element"; id?: string; path?: string; slot?: string; time?: number; label?: string };

/** A mention as its composition resolves it: what it names (`found` false when it names nothing there now, and `note` says why), and its chip's label. */
export type ResolvedMention = { label: string; kind: Mention["kind"]; found: boolean; note?: string } & Record<string, unknown>;

/** `POST /api/compositions/:name/mentions` and the MCP tool `mention`: the mentions resolved, in order. */
export interface MentionsAnswer {
  composition: string;
  mentions: ResolvedMention[];
}

/** Who wrote a comment or an answer to one. */
export type CommentWho = "owner" | "claude";

/** A comment's box on the picture, as fractions of it (0,0 is the top left, 1,1 the bottom right). */
export interface CommentBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One answer in a comment's thread. */
export interface CommentAnswer {
  who: CommentWho;
  words: string;
  at: string;
}

/** An edit made for a comment: the commit in the composition's history, and what it did. */
export interface CommentAnsweredBy {
  /** The edit, in the composition's edit log. */
  id: string;
  what: string;
}

/**
 * A comment (HomeStudio#113): what needs changing, pinned to a span of a composition (seconds of it),
 * and to a box on the picture or one element of a scene if it says so (a cue, or one its file names by
 * id: `#round1-t7`, written so in its words). The owner or Claude writes one; it
 * stays open until resolved. Kept in the composition's folder (`comments.json`), so in its history.
 * `answeredBy` is the edits made for it (`answers` on the edit routes and tools), live while it's open
 * and as they were when it was resolved.
 */
export interface Comment {
  id: string;
  start: number;
  end: number;
  box?: CommentBox;
  /** The scene's `slot` and the element's `id`: a cue's, or one of its `sceneElements`. */
  element?: { slot: string; id: string };
  words: string;
  who: CommentWho;
  state: "open" | "resolved";
  at: string;
  thread: CommentAnswer[];
  answeredBy: CommentAnsweredBy[];
  resolvedAt?: string;
  /** When the owner last changed its words, span, box or element: after Claude's last answer, it no longer waits on the owner. */
  editedAt?: string;
}

/** `POST /api/compositions/:name/comments`: `who` is the owner unless said. */
export interface NewComment {
  start: number;
  end?: number;
  box?: CommentBox;
  element?: { slot: string; id: string };
  words: string;
  who?: CommentWho;
}

/** `PATCH …/comments/:id`: what the owner changes of one; a `null` box or element takes it away. */
export interface CommentEdit {
  start?: number;
  end?: number;
  words?: string;
  box?: CommentBox | null;
  element?: { slot: string; id: string } | null;
}

/**
 * `GET /api/threads` and the MCP tool `threads`: the open comments of every composition that still need
 * work, the owner having spoken last (`waiting` ones, Claude last, wait on the owner and are left out unless
 * asked for). Short: enough to plan a pass and ask `comment_brief` for each.
 */
export interface CommentThread {
  composition: string;
  id: string;
  start: number;
  end: number;
  /** The comment's words, or the owner's last answer when there is one, cut to 300 characters. */
  words: string;
  /** Claude spoke last, and the owner hasn't changed it since: it waits on the owner. */
  waiting: boolean;
  /** Edits made for it so far. */
  answeredBy: number;
}

/** One scene a comment's span covers, as its brief tells it: enough to edit it without reading the whole scene. */
export interface CommentBriefScene {
  slot: string;
  /** authored (HTML of its own, `edit_scene_html`), scene (a scene recipe's), composition (another composition), footage (a shot with HomeStudio's cues). */
  kind: "authored" | "scene" | "composition" | "footage";
  /** Its file, relative to the composition's folder. */
  file: string;
  /** Composition seconds the scene plays, and the part of the comment inside it in the scene's own seconds. */
  start: number;
  end: number;
  inScene: { start: number; end: number };
  /** The scene file's own description (its first HTML comment), shortened. */
  about?: string;
  /** What it plays: each video or picture's src, and the producer's shot and recipe behind it when known. */
  media: { src: string; producer?: string; shot?: string; recipe?: string; parameters?: Record<string, unknown> }[];
  /** Its timeline's lines placed inside the span (a tween or set at a position there), `L<line>: …`, at most 40. */
  lines: string[];
  /** The markup of the elements those lines move, `L<line>: …`. */
  elements: string[];
  /** Lines left out past the 40. */
  more?: number;
}

/** `GET /api/compositions/:name/comments/:id/brief` and the MCP tool `comment_brief`: one comment in a couple of thousand tokens at most (its thread's last four answers), keyed so a pass that holds it can skip it. */
export interface CommentBrief {
  composition: string;
  /** Changes whenever anything in the brief does: pass it back as `since` and an unchanged brief answers `{ key, unchanged: true }`. */
  key: string;
  comment: { id: string; start: number; end: number; words: string; box?: CommentBox; element?: { slot: string; id: string }; thread: CommentAnswer[]; answeredBy: number };
  waiting: boolean;
  scenes: CommentBriefScene[];
  /** The Script's moments in the span (not comments), at most 30. */
  moments: { at: number; slot: string; kind: string; text: string }[];
  /** Where the change most likely lives: the composition (scene HTML, timing, cues) or the producer (new footage, an object or asset in the game, a recipe change), and why. A guess: read the words. */
  fix: { likely: "composition" | "producer"; why: string };
}

/** What the comment routes answer: the comment acted on (null after taking one away) and every comment of the composition. */
export interface CommentsAnswer {
  comment: Comment | null;
  comments: Comment[];
}

/**
 * `GET /api/studio` and the MCP tool `studio_state` (HomeStudio#107): what the studio page shows now, as it
 * last published it (`PUT /api/studio`, debounced), kept in memory only. `open` is false until a page has.
 */
export type StudioState =
  | { open: false }
  | {
      open: true;
      /** The composition the page has open and playing; `time` and `frame` are its playhead (the target's, in its own seconds, when there is one). */
      composition: string;
      time: number;
      frame: number;
      format?: string;
      /**
       * The composition being edited when the owner has gone inside one that `composition` holds
       * (HomeStudio#115): edits, Undo and what's picked are this one's. `path` is the way down from
       * `composition`, each composition then the scene holding the next (`["devlog", "segment"]`).
       */
      target?: string;
      path?: string[];
      selection: StudioSelection;
      at: string;
    };

/** `PUT /api/studio`: the page's composition, playhead in seconds, format and picks; a pick left out is none. */
export interface StudioPublish {
  composition: string;
  /** The composition edited from inside `composition`, and the way down to it (HomeStudio#115). */
  target?: string;
  path?: string[];
  time: number;
  format?: string;
  selection: Partial<StudioSelection>;
}

/** One thing said or done in a conversation, in order. */
export type ConversationEntry =
  /** What the owner asked, and what the page showed them then. */
  | { kind: "user"; at: string; text: string; view: ViewContext | null; mentions?: Mention[]; planFirst?: boolean }
  /** Claude's words. */
  | { kind: "text"; at: string; text: string }
  /** A tool Claude used: its name, its input in short, and what it gave back in short once it has. */
  | { kind: "tool"; at: string; id: string; name: string; input: string; result: string | null; error: boolean }
  /**
   * A change one of the turn's tools made to the composition (T4.2): the tool, the commit's plain words (as Undo names it),
   * and where on the timeline when its input says so: the scene, the cue, and `time` in seconds of the composition.
   * `at` is when, as on every entry.
   */
  | { kind: "change"; at: string; tool: string; subject: string; slot?: string; cue?: string; time?: number }
  /**
   * A turn ended: how long it took and what it cost, or why it failed. `before` and `after` are the composition's
   * newest commit when the turn started and once its end was committed (T4.3), the same when it changed nothing;
   * `undone` once "Undo this turn" put the composition back to `before`.
   */
  | { kind: "end"; at: string; ok: boolean; seconds: number | null; costUsd: number | null; error: string | null; before?: string | null; after?: string; undone?: boolean };

/**
 * Claude in a composition (issue #51): one conversation per composition, its turns run in the background
 * in the composition's folder with HomeStudio's composition tools. Its first turn is told the timeline.
 */
export interface Conversation {
  composition: string;
  /** The agent's session it resumes; null before its first turn. */
  sessionId: string | null;
  /** The agent and account that hold that session (`InstalledAgent.id`): another can't resume it, so the next message starts afresh. */
  agent?: string;
  model: string;
  /** A turn is running. */
  running: boolean;
  /** HomeStudio's MCP server as the session saw it: connected, or how it failed. Null before the first turn reported it. */
  mcp: { url: string; status: string | null; tools: string[] };
  /** The skills of the plugins it was given (HyperFrames', say), as the session reported them. */
  skills: string[];
  /** What the owner pastes in a terminal to keep talking to the same session there. */
  resume: string | null;
  startedAt: string | null;
  updatedAt: string | null;
  entries: ConversationEntry[];
}

/** The AI agents HomeStudio can run its steps on (777). */
export type AgentKind = "claude" | "codex" | "agy";
/** How strong a model a step wants, by the names Claude's have: quick, usual, best. */
export type AgentTier = "haiku" | "sonnet" | "opus";

/** One agent on this machine: a program and the account it signs in with. */
export interface InstalledAgent {
  /** `claude`, `codex`, `agy`, or `<kind>-<name>` for an account of its own folder (`~/.claude-work`). */
  id: string;
  kind: AgentKind;
  /** As a person knows it: "Claude Code", "Codex (work)". */
  name: string;
  command: string;
  /** Null when it can't be told without asking it. */
  signedIn: boolean | null;
  /** The model it runs per tier. */
  models: Record<AgentTier, string>;
  /** A plain line to read before picking it: how to sign in, or what it does without asking. */
  note: string | null;
  /** What the settings say to use. */
  chosen: boolean;
  /** What this engine runs its steps on now; a choice made through `POST /api/agents` counts at once. */
  running: boolean;
}

/** `GET /api/agents`, and what `POST /api/agents` (`{ id }`, the one to use) answers. */
export interface AgentsView {
  agents: InstalledAgent[];
}

/** `POST /api/agents/signin` (`{ id }`): the agent's own sign-in was opened, and what to do next. */
export interface AgentSignIn {
  message: string;
}

/** One external program the studio needs, found or missing. */
export interface ProgramStatus {
  id: string;
  name: string;
  ok: boolean;
  detail: string;
}

/** `GET /api/programs`: the external programs the engine checked. AI agents are listed separately on `GET /api/agents`. */
export interface ProgramsView {
  programs: ProgramStatus[];
}

/** `POST /api/compositions/:name/conversation`: what the owner tells Claude, and what the page shows. */
export interface ConversationMessage {
  text: string;
  view?: ViewContext;
  /** What the owner pointed at (HomeStudio#114): resolved to what it names in the turn Claude is given. */
  mentions?: Mention[];
  /** "Ask before big changes" (D-3): an edit touching more than one scene is answered with a plan first, and waits for "go". */
  planFirst?: boolean;
}

/**
 * A comment pass (`POST /api/comment-passes`): the studio's "Work comments" button running the assistant
 * the owner chose with `/work-comments` on a composition's open comments, everything it does kept as entries to read.
 */
export interface CommentPass {
  id: string;
  /** The composition worked, or null for every composition's. */
  composition: string | null;
  /** The assistant working it, by name: "Codex". */
  agent: string;
  state: "running" | "done" | "failed" | "stopped";
  startedAt: string;
  endedAt?: string;
  /** The assistant's last words when it ends: its result, or why it failed. */
  outcome?: string;
  /** What it cost, as the CLI reports it, in US dollars. */
  costUsd?: number;
  entries: CommentPassEntry[];
}

/** `GET /api/comment-passes`: the last passes, the assistant the next one would use, and why it can't do one (null: it can). */
export interface CommentPassList {
  passes: Omit<CommentPass, "entries">[];
  agent: string | null;
  cannot: string | null;
}

/** One thing a pass did: what it said, a tool it called (its arguments in short), a tool's error, a group's report. */
export interface CommentPassEntry {
  at: string;
  /** "pass" for the pass itself, else the label of the group (subagent) that did it. */
  who: string;
  kind: "text" | "tool" | "error" | "report";
  text: string;
}

export type EngineEvent =
  | { type: "hello" }
  /** A comment pass changed: ask for it again. */
  | { type: "comment-pass"; id: string }
  /** A sound file's beats were analysed (or the analysis failed and was let go): ask the Script again. */
  | { type: "beats"; name: string; file: string }
  /** A composition's files changed while a Claude session ran in it. */
  /** A composition's files changed while a Claude session ran in it; `by` "inspector" when the studio's own inspector wrote them (it already patched the live player). */
  | { type: "composition-files"; name: string; by?: "inspector" }
  /** A sound file's transcript was queued, started, written or failed (HomeStudio#105). */
  | { type: "transcript"; name: string; file: string; transcript: TranscriptState }
  /** The library changed: a recording came in, moved, was removed, or its transcript moved on (HomeStudio#112). */
  | { type: "library" }
  /** A model was needed, put off, started, arrived or failed: ask for the models again. */
  | { type: "models" }
  /** A composition's conversation with Claude changed: a message, a tool call, a turn's end. */
  | { type: "conversation"; conversation: Conversation }
  | { type: "hold"; producer: string; hold: Hold | null }
  | { type: "shots-changed"; producer: string }
  | { type: "status"; producer: string; status: ProducerStatus }
  | { type: "job"; job: Job }
  | { type: "agent"; job: AgentJob }
  | { type: "review"; producer: string; shot: string; flag: ReviewFlag }
  /** A record run started, said something, or ended. */
  | { type: "record"; run: RecordRun }
  /** A workflow run changed: an item moved (`item`), or the run itself. */
  | { type: "workflow"; run: WorkflowRunSummary; item?: WorkflowItem };

// ---- saved values and variations ------------------------------------------------------------------------------------

/**
 * Values of a producer's value types (a game's weapon), saved by name to use in any recipe that
 * takes that type: value type → name → value. Kept in the store, per producer.
 */
export type SavedValues = Record<string, Record<string, unknown>>;

export interface SaveValueRequest {
  producer: string;
  /** The value type's name, as the producer declares it. */
  type: string;
  name: string;
  value: unknown;
}

/** An experiment saved in the store: a variation of one recipe, kept to film again or copy. */
export interface SavedExperiment {
  name: string;
  experiment: Experiment;
}

/** One combination of an experiment, as its film would send it, and what the producer's check said. */
export interface ExperimentCase {
  /** The case's name, which names its shot: `<experiment>/<name>`. */
  name: string;
  /** What it changes, for people: the case's own parameters and its point on the grid. */
  values: Record<string, unknown>;
  parameters: Parameters;
  /** The producer's answer; null when it couldn't be asked (`unchecked` says why). */
  check: CheckResponse | null;
  /** Why it wasn't checked: the producer's refusal (busy, filming…). The queue checks it again before it films. */
  unchecked?: { code: Refusal; message: string };
}

export interface ExperimentCheck {
  /** Every combination, or none when the experiment can't be expanded. */
  cases: ExperimentCase[];
  /** True when it expands and no case's check failed. A case the producer couldn't check doesn't make it false. */
  ok: boolean;
  /** Why it can't be expanded, in words: an empty axis, a case that sets what an axis varies, too many shots. */
  problems: string[];
}

export interface ExperimentRequest {
  producer: string;
  /** Names the experiment's folder and its file in the store: lowercase letters, digits and single dashes. */
  name: string;
  experiment: Experiment;
  /** Also queue one film per case, when every case passed its check. Default false: save and check only. */
  queue?: boolean;
  requestedBy?: Requester;
}

/** `POST /api/experiments/from-shots`: the cases saved from a producer's shots, by experiment, and the shots no case could be made from. */
export interface CasesFromShots {
  experiments: {
    name: string;
    recipe: string;
    /** The cases added, each with the shot its values came from. */
    added: { case: string; from: string }[];
    /** Cases saved whose check failed: they won't film as they are. `*` when the experiment wouldn't expand. */
    failed: { case: string; problems: string[] }[];
  }[];
  left: { id: string; why: string }[];
}

export interface ExperimentAnswer extends ExperimentCheck {
  name: string;
  /** The films queued, one per case, into `<experiment>/<case>` (`<case>-2` when the case was filmed before). */
  jobs: FilmJob[];
}

// ---- agent jobs ----------------------------------------------------------------------------------------------------

/**
 * `running`: the session is answering (its first turn, or the fix-up). `checking`: the producer's
 * check is asked about each proposed case. An agent job never films: the owner queues the cases.
 */
export type AgentJobState = "queued" | "running" | "checking" | "done" | "failed" | "cancelled";

/** `POST /api/agent/variations`: ask the agent for cases that vary a recipe toward the owner's sentence. */
export interface VariationsRequest {
  producer: string;
  recipe: string;
  /** The owner's sentence: "three weapons that knock the bulky body out fastest". */
  prompt: string;
  /** The recipe's parameter values as the form holds them now; each case changes some of them. */
  values: Parameters;
  /** The shot the owner started from, if any, for the agent to read. */
  fromShot?: string;
}

/** One case the agent proposed: only the parameters it changes from the request's values. */
export interface ProposedCase {
  /** Lowercase letters, digits and single dashes: it names the case's shot. */
  name: string;
  set: Record<string, unknown>;
  /** One sentence: why this case answers the owner's sentence. */
  why: string;
}

/** A proposed case and what the producer's check said of its values merged over the request's. */
export interface CheckedCase extends ProposedCase {
  /** Null when it couldn't be asked; `unchecked` says why. */
  check: CheckResponse | null;
  unchecked?: { code: Refusal; message: string };
}

export interface VariationsResult {
  cases: CheckedCase[];
}

/** One agent job: a local Claude Code session, one transcript from its first turn to its fix-up, kept in the store. */
/** What an agent job's session is asked to do: vary a recipe, or edit a composition (issue #30). */
export interface ComposeRequest {
  composition: string;
  /** What the owner wants of the composition, in words. */
  brief: string;
}

/** One change a compose session made, or one shot it needs that isn't filmed, and why. */
export interface ComposeLine {
  what: string;
  why: string;
}

/** A compose session's answer. */
export interface ComposeAnswer {
  summary: string;
  changes: ComposeLine[];
  /** Shots the brief needs that no filmed shot gives: the owner films them. */
  missingShots: ComposeLine[];
}

export interface ComposeResult extends ComposeAnswer {
  /** What `hyperframes check` said of the composition the session left: passed, or its findings. */
  check: { passed: boolean; findings: string };
}

interface AgentJobBase {
  id: string;
  state: AgentJobState;
  /** The CLI's session: every turn of the job resumes it, so the whole exchange is one transcript. */
  sessionId: string;
  /** Where the session runs: the producer's folder, or the composition's. */
  cwd: string;
  /** What to paste in a terminal to open the session again. */
  resume: string;
  model: string;
  /** Turns taken: 1, or 2 when the answer was sent back once to be fixed. */
  turns: number;
  enqueuedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  /** Why it failed or was cancelled, in words. */
  error: string | null;
}

export interface VariationsJob extends AgentJobBase {
  kind: "variations";
  input: VariationsRequest;
  result: VariationsResult | null;
}

export interface ComposeJob extends AgentJobBase {
  kind: "compose";
  input: ComposeRequest;
  result: ComposeResult | null;
}

export type AgentJob = VariationsJob | ComposeJob;

// ---- compositions (issue #30) -----------------------------------------------------------------------------------------

/**
 * A mark as a cue in a composition: the same fields as the shot's mark, but timed in seconds of its
 * shot's slot instead of pinned. Its element is `class="clip cue" data-cue=<kind> data-start
 * data-duration data-target data-crop data-pad data-text-at`, with its words as text.
 */
export interface Cue {
  /** The element's id in the slot's sub-composition: `<slot>-<mark id>`. */
  id: string;
  /** `wide` is a camera key back to the whole picture, written as `data-cue="zoom" data-camera="wide"` (scenes-blend 393). */
  kind: MarkKind | "wide";
  /**
   * Seconds of the composition it takes to blend from the track's previous value to this cue's (`data-blend`),
   * with `ease` (`data-ease`, a GSAP ease's name). Absent: an old cue, which plays as it always has. A new zoom
   * or wide key says 0.4 when none is given.
   */
  blend?: number;
  ease?: string;
  start: number;
  duration: number;
  text: string;
  target: string | null;
  crop: Box;
  pad: number;
  textAt: TextAt;
  /** The mark it was copied from, when it was. */
  mark: string | null;
  /**
   * A format's own box and place for the words, by format id (issue #10): a cue is authored once, and a
   * format other than the composition's own may move its box or its words into that format's safe
   * zones. Its element keeps them as `data-crop-<format>` and `data-text-at-<format>`, which that
   * format's copy of the scene plays in place of the shared ones. Left out: none has its own.
   */
  formats?: Record<string, CueFormat>;
}

/** One format's own values of a cue; a field left out plays the shared one. */
export interface CueFormat {
  crop?: Box;
  textAt?: TextAt;
}

/**
 * `PUT /api/compositions/:name/cues`. Without `format` it adds the cue or replaces the one with its id.
 * With a format other than the composition's own, it sets only that format's own values of the cue
 * with its id, to `cue.formats[format]`: a field left out (or no entry) gives the format the shared one.
 */
export interface SetCue {
  slot: string;
  cue: Cue;
  format?: string;
}

/** How a scene joins the one before it (scenes-blend 393): `data-transition` on its host. `cut` costs nothing. */
export type SceneTransition = "cut" | "crossfade" | "slide-left" | "slide-right" | "push";

/**
 * A scene host's joint fields, `data-blend` (seconds of the composition, as a cue's), `data-ease`, `data-carry`
 * (`false` starts the scene wide instead of at the view the scene before ended on) and `data-transition`. Absent: none said.
 */
export interface SceneJoint {
  blend?: number;
  ease?: string;
  carry?: boolean;
  transition?: SceneTransition;
}

/** `PUT /api/compositions/:name/scenes/:slot/joint`: a field given sets it, null takes it away, one left out stays. */
export interface SetSceneJoint {
  blend?: number | null;
  ease?: string | null;
  carry?: boolean | null;
  transition?: SceneTransition | null;
  /** More scenes set the same way in the same change: one Undo takes them all back. */
  also?: string[];
}

/** One shot in a composition, in its order. The shot's files are copied into the project, so it never changes under it. */
/**
 * One block mounted over a scene (HomeStudio#144): the host it plays as, the block of HyperFrames' registry
 * it is, how far into the covered scene it begins and how long it plays there — its own length, or what was
 * left of the scene if that is less. Its second of the whole cut is the scene's `start` plus `at`.
 */
export interface MountedOverlay {
  /** Its host's id, `<scene slot>-over`: unique in the composition, and what names it in an edit. */
  slot: string;
  /** The registry's name for the block it plays. */
  block: string;
  /** Seconds into the scene it covers, not seconds of the cut. */
  at: number;
  seconds: number;
}

export interface CompositionShot {
  /** Its sub-composition's id and file name (`compositions/<slot>.html`), unique in the composition. */
  slot: string;
  producer: string;
  shot: string;
  /** The library recording it plays (`<folder>/<file>`), by reference, when it is one (HomeStudio#112); it then has no producer and no shot. */
  recording?: string;
  /** The composition it plays, when it is another composition put inside this one (HomeStudio#115): it then has no producer and no shot, and lasts as long as that composition, or less. */
  composition?: string;
  /** The scene a scene recipe filmed, when its shot is one: its scene.html's root id. The composition plays that file where the shot keeps it, by reference. */
  scene?: string;
  /** True for an authored scene: HyperFrames HTML that belongs to this composition alone, written and edited in place (`add_authored_scene`); no producer, no shot. */
  authored?: boolean;
  recipe: string | null;
  /** When it starts in the composition and how long it runs, in seconds. */
  start: number;
  seconds: number;
  /**
   * How far into its footage it starts, in seconds of the footage (its footage's `data-media-start`),
   * and how fast it plays it (`data-playback-rate`, 1 unless said): a scene second `t` shows footage
   * second `head + t × rate` (HomeStudio#102).
   */
  head: number;
  rate: number;
  /** How long its footage is, in seconds of the footage: as far as its end can be let out. Absent when unknown, and for a scene that plays none. */
  footageSeconds?: number;
  /** True for a scene that plays no footage of its own (words, a page, another composition): its head, speed and middle can't be cut. */
  noFootage?: boolean;
  /** Its footage's frames a second, when not 30. */
  fps?: number;
  width: number;
  height: number;
  filmedAt: string | null;
  cues: Cue[];
  /**
   * Every cue element in its scene, HomeStudio's kinds or not (a brought-in project's `ring` or `stat`),
   * as the element says it: what the cue editor shows and edits property by property.
   */
  elements: CueElement[];
  /**
   * The scene's HyperFrames variables (`data-composition-variables` on its root): its case's values,
   * declared so HyperFrames Studio shows them and a cue's words can bind to one (`data-var-text`).
   */
  variables: CompositionVariable[];
  /** This scene's values of them (`data-variable-values` on its host); a variable left out plays its default. */
  values: Record<string, VariableValue>;
  /**
   * The block of HyperFrames' registry the scene was made from (`data-block` on the scene's own root,
   * HomeStudio#123), by its name alone: the registry is unversioned, so there is no version to say. Absent for
   * a scene no block made — a hand-made scene is still a hand-made scene, and nothing is guessed from its file.
   */
  block?: string;
  /**
   * The registry's components applied to the scene, in the order they were applied (`data-components` on its
   * own root, one attribute holding the list). Absent where none is.
   */
  components?: string[];
  /**
   * The blocks of HyperFrames' registry mounted **over** this scene (HomeStudio#144), in the order their
   * hosts stand in the file: each one covers the scene from `at` seconds into it, for `seconds`. An overlay
   * is not a scene and so is not in `shotsInOrder` — it belongs to the scene it covers, by its own host's
   * `data-over`, which is why it hangs here and not at the top. Absent where none is.
   */
  overlays?: MountedOverlay[];
  /** The shot's marks have changed since they were copied in as cues. */
  marksChanged: boolean;
  /** How this scene joins the one before it, from its host's `data-blend`, `data-ease`, `data-carry` and `data-transition`; absent when it says none. */
  joint?: SceneJoint;
  /**
   * Its camera track applied after (HomeStudio#98): the camera actions its `data-camera` zoom cues say,
   * in order, `t` in seconds of the scene. Each holds until the next, the last to the scene's end.
   */
  camera: CameraAction[];
  /** Its clip's copy as cards and the brief use it: the scene's own where it says one, else its shot's. */
  copy: ClipCopy;
  /** Where that comes from: what the shot's manifest says (its clip's title, the performance's about), and what the scene says over it (`data-clip-title`/`data-clip-about` on its host). */
  copyOf: { shot: ClipCopy; scene: ClipCopy };
  /** The word its start is held to (HomeStudio#106), from `data-anchor` on its host; absent when none. */
  anchor?: AnchorState;
  /**
   * Seconds it holds its last frame past its footage (HomeStudio#106), when a word after it holds the
   * next scene's start later than its footage runs: the voice leads, nothing is filmed again by itself.
   * Absent when it doesn't. The studio flags it, red past 1 s.
   */
  hold?: number;
  /**
   * The elements of its own file that an id names and its timing places (a brought-in, authored or
   * scene recipe's scene's `#round1-t7`, `#round1-h10-brute`), read-only: what a comment's `#id` and the
   * `element` mention name. Its cue elements are in `elements`, not here. Absent for a scene of footage
   * with HomeStudio's cues, whose cues are its elements.
   */
  sceneElements?: SceneElement[];
  /**
   * The producer's footage an authored scene plays in elements of its own that name the case filming it
   * (`<video data-case="game:playtest/open-title">`), one per case: its parameters are that case's, edited
   * and filmed again in place (`set_footage_parameters`, `refilm_footage`). Absent when it names none.
   */
  footage?: LinkedFootage[];
  /**
   * A holding scene's scenes, in order, each `start` from the holder's start: its own file hosts them end
   * to end, the way `index.html` hosts the top level. A holding scene plays no footage of its own, its
   * `seconds` is its scenes' together, and its scenes may hold scenes too. Absent on a scene that plays something.
   */
  scenes?: CompositionShot[];
  /** The holding scenes it is inside, outermost first; absent at the top level. */
  path?: string[];
  /**
   * A leaf of producer footage: the films it can play, by reference, the one it was made with first. Bringing
   * in another only adds to this list, and choosing one sets `playing`; nothing is overwritten or deleted.
   */
  alternatives?: SceneAlternative[];
  /** Which of `alternatives` plays; 0 when absent. */
  playing?: number;
}

/**
 * One film a scene can play (the spec's case, shot and film): `shot` is the producer's shot that is the
 * film, as each film of a case is a shot of its own. Its case goes with it, so a refilm films the one that
 * plays and marks follow the case they belong to (ADR 0004). Null when the shot names no saved case.
 */
export interface SceneAlternative {
  producer: string;
  case: CaseRef | null;
  shot: string;
  filmedAt: string | null;
}

/**
 * `GET /api/compositions/:name/scenes/:slot/alternatives`: what a leaf scene can play. `alternatives` it
 * holds (the one it was made with first) with the one `playing`, and `offered`, films it doesn't hold yet:
 * the other films of the playing case and the newest film of each other case of its experiment.
 */
export interface SceneChoices {
  slot: string;
  alternatives: SceneAlternative[];
  playing: number;
  offered: SceneAlternative[];
}

/** `POST /api/compositions/:name/scenes/:slot/alternatives`: a film added beside the ones the scene holds, by reference, and chosen to play when `play`. */
export interface AddAlternative {
  shot: string;
  /** The scene's own producer when unsaid. */
  producer?: string;
  play?: boolean;
}

/** `PUT /api/compositions/:name/scenes/:slot/alternatives/playing`: which of the scene's alternatives plays, by its index. */
export interface ChooseAlternative {
  playing: number;
}

/**
 * `PUT /api/compositions/:name/scenes/:slot/footage/choice`: one linked element of an authored scene plays
 * another case (`ref`, as `data-case` writes it), its film `shot`, else that case's newest film. The element
 * keeps what it played before among its alternatives.
 */
export interface LinkedChoice {
  element: string;
  ref: string;
  shot?: string;
}

/** A shot the Swap strip offers for one footage element. */
export interface FootageCandidate {
  /** The producer's shot, `<experiment>/<folder>`. */
  shot: string;
  producer: string;
  /** The case it is a film of, as `data-case` writes it. */
  ref: string;
  /** Other films of the element's case, other cases of its experiment, other experiments of the same recipe. */
  group: "case" | "experiment" | "recipe";
  filmedAt: string;
  review: "new" | "kept" | "dropped";
  outdated: string | null;
  /** Whether it has the element's sync moment, so a swap keeps the action on its second. */
  hasSync: boolean;
  /** Whether it's what the element plays now. */
  playing: boolean;
}

/** `GET /api/compositions/:name/scenes/:slot/footage/candidates?element=<id>` */
export interface FootageCandidates {
  element: string;
  sync: string | null;
  candidates: FootageCandidate[];
}

/** `PUT /api/compositions/:name/scenes/:slot/footage/swap`: one element made to play another shot, kept in sync on a moment. */
export interface SwapFootage {
  element: string;
  shot: string;
  /** The element's producer when unsaid. */
  producer?: string;
  /** The moment to keep on its second; the element's own sync when unsaid. */
  sync?: string;
}

export interface SwapAnswer {
  detail: CompositionDetail;
  /** Whether the sync moment was kept on its second. */
  synced: boolean;
  /** Why it wasn't, in words; null when it was. */
  note: string | null;
}

/** `POST /api/compositions/:name/scenes/:slot/footage/pass`: a linked case filmed through a format's view. */
export interface FootagePass {
  case: string;
  format: string;
  requestedBy?: "ui" | "cli" | "agent";
}

/** One case a format's game footage plays, and what the format needs of it. */
export interface FormatNeedsCase {
  ref: string;
  /** The clips that play it: their scene and element, and the scene's title for people. */
  clips: { slot: string; element: string; label: string }[];
  state: "plays" | "needs" | "outdated" | "uncased";
  /** The pass shot when one is filmed. */
  pass: string | null;
  /** Where Auto's crop loses the action meanwhile, seconds of the composition. */
  losesAction: LostSpan[];
}

/** `GET /api/compositions/:name/formats/:format/needs`: what a format other than the composition's own needs. */
export interface FormatNeeds {
  format: string;
  /** Game footage, one row per case. */
  footage: FormatNeedsCase[];
  /** Clips and stills framed by crop: no size, no case, or a still. */
  crop: { slot: string; element: string; label: string; media: "clip" | "still"; target: string | null }[];
}

/** `POST /api/compositions/:name/formats/:format/passes`: Film all, one pass per case that needs one. */
export interface FormatPassesAnswer {
  queued: { ref: string; job: FilmJob }[];
  playing: number;
  skipped: { ref: string; why: string }[];
}

/** `POST /api/compositions/:name/scenes/group`: neighbouring scenes of one level, in order, made one scene that holds them. */
export interface GroupScenes {
  slots: string[];
  /** The holding scene's title; the first scene's, followed by "…", when unsaid. */
  title?: string;
}

/** The holding scene an add or a reorder acts in, by its slot; the top level when absent. */
export interface Within {
  in?: string;
}

/** `PUT /api/compositions/:name/order`: every scene of one level, each once, in their new order. */
export interface SceneOrder extends Within {
  slots: string[];
}

/**
 * Footage an authored scene plays that names its case: each `<video>` or still `<img>` of the scene's file
 * with `data-case="<producer>:<experiment>/<case>"`. A film of the case lands as every such element's `src`.
 */
export interface LinkedFootage {
  /** As the elements write it: `game:playtest/open-title`. */
  ref: string;
  producer: string;
  case: CaseRef;
  /** The recipe its experiment films; null when the producer's store holds no such experiment or case. */
  recipe: string | null;
  /** What the case films with now (its experiment's fixed values under its own); null when it isn't saved. */
  values: Record<string, unknown> | null;
  /** Whether its case is saved in the producer's store. An unsaved case's recipe and values are its playing film's manifest's, saved the first time it's filmed. */
  saved: boolean;
  media: "clip" | "still";
  /** The producer's shot its elements play now, by reference (`playtest/open-title`); null for a copy in the composition's own folder. */
  playing: string | null;
  /** The newest film of its case, when it was filmed after the one its elements play: on offer (`use_footage_film`), never put in by itself. Null when there's none newer. */
  newest: string | null;
  /** Why the film its elements play is outdated (its recipe's file, or an app path its producer declares, changed since it was filmed), in words; null when it isn't, or can't be told. Not in the composition's `/outdated`: Refilm outdated films only the composition's own shots. */
  outdated: string | null;
  /** The elements playing it, in the file's order: id ("" for one without), tag, src, and a clip's timing in the scene (`data-start`, `data-media-start`, `data-playback-rate`). */
  elements: {
    id: string;
    tag: "video" | "img";
    src: string;
    start: number;
    mediaStart: number;
    rate: number;
    /** Its length in the scene (`data-duration`), seconds. */
    duration: number;
    /** The moment it's cut on: its `data-sync`, else the first event inside its played span; absent when its film has none. */
    sync?: string;
    /** The cases this element can go back to (`data-case` and `src` as it played them), the one it was made with first; absent until another was chosen. */
    alternatives?: { ref: string; src: string }[];
  }[];
}

/** `GET /api/compositions/:name/scenes/:slot/footage`: a scene's linked footage, each with its recipe's parameters (null when the producer can't say them now). */
export interface SceneFootage {
  slot: string;
  footage: (LinkedFootage & { parameters: ParameterSpec[] | null })[];
}

/** `PUT /api/compositions/:name/scenes/:slot/footage`: a linked footage's parameters changed in its case (a null takes one back to the experiment's or the recipe's), and filmed again when `refilm`. */
export interface FootageParametersRequest {
  case: string;
  values: Record<string, unknown>;
  refilm?: boolean;
  requestedBy?: "ui" | "cli" | "agent";
}

/** What setting or filming a linked footage did: the case saved (and its check's problems, when it refuses: then nothing films), the film queued. */
export interface FootageAnswer {
  footage: LinkedFootage;
  problems: string[];
  job: FilmJob | null;
}

/**
 * An element of a scene's file named by an id (HomeStudio's comments pin to it as `#id`), and when it is
 * on: from its own `data-start`/`data-duration` and the GSAP tweens that name it by `#id` (first to last),
 * else as the nearest timed element holding it is. Seconds of its scene.
 */
export interface SceneElement {
  id: string;
  /** Its tag: `div`, `video`, `em`. */
  tag: string;
  start: number;
  duration: number;
  /** Its words, cut short; null for none. */
  text: string | null;
}

/**
 * What holds a scene's start, a cue's start or end or a camera keyframe to a word of a voice clip
 * (HomeStudio#106), and where it lands now. It's written `data-anchor="<clip>:w<n>/<start|end>±<frames>"`
 * on the element (a cue's end in `data-anchor-end`), and HomeStudio places the element again whenever the
 * words or the voice clips change.
 */
export interface AnchorState {
  /** As written, `voice:w12/start+3`. */
  ref: string;
  /** `<clip>:w<n>`: the voice clip its words are named by (the one it was cut from, for a piece of a cut) and the word's id; `moment:<id>` for a moment. */
  word: string;
  /** The Script moment it holds to instead of a word (T3.3), by its id; `text` is then the moment's words ("graph appears"). */
  moment?: string;
  edge: "start" | "end";
  /** Frames after the word's edge (before it when negative), at 30 a second. */
  frames: number;
  /** The word as heard, or null when it can't be found. */
  text: string | null;
  /** Where it lands, in seconds of the composition; null when its word can't be found. */
  at: number | null;
  /** When its word is said, in seconds of its sound's file, or its moment happens, in seconds of its footage: where it lands after an edit is worked out from it (`./hand-edits`). Absent when it can't be found. */
  heard?: { start: number; end: number };
  /**
   * Why it isn't where it says, if it isn't: `cut` its word was cut (or trimmed off its clip), so it sits
   * at the join; `missing` its clip or word is gone, so the element stays where it was; `first` the first
   * scene always starts at 0; `conflict` it would put a scene before the one before it; `outside` it lands
   * outside its scene, so it's held at the scene's edge.
   */
  flag: "cut" | "missing" | "first" | "conflict" | "outside" | null;
}

/**
 * `PUT /api/compositions/:name/anchors` (and the MCP tool `set_anchor`): holds something to a word, or
 * lets it go with `word` null. A scene's start (`slot` alone, never the first scene), a cue's or camera
 * keyframe's start (`id`), or a cue's end (`id` and `end`). Any composition, a brought-in one too.
 */
export interface SetAnchor {
  slot: string;
  id?: string;
  end?: boolean;
  /** `<clip>:w<n>`, as `narration_brief` names words; null lets it go where it is. */
  word?: string | null;
  /**
   * Or a moment of the Script (T3.3), by its id as `script` lists it: held to it as to a word, and following
   * it when its scene is retimed or trimmed. A scene's start holds only to a moment of a scene before it.
   * A sentence's id is its first word, held as that word. Null lets it go, as `word` null does.
   */
  moment?: string | null;
  /** Which edge of the word (or the moment, for one with an end): its start unless said. */
  edge?: "start" | "end";
  /** Frames after the edge, negative for before; 0 unless said. */
  frames?: number;
}

/**
 * A composition's captions (HomeStudio#106): what it shows of its voice clips' words, on the rail. One
 * root caption host (`data-track-kind="captions"`) plays `compositions/captions.html`, which HomeStudio
 * writes from the words every time they change, grouped by the embedded-captions rules: a group
 * envelops its words, is on screen 0.5 s or more, and each word keeps its own times. Only the owner's
 * overrides are kept, on the host: words hidden (still heard), words shown as other text, breaks.
 */
export interface CaptionTrack {
  src: string;
  /** Hidden by HyperFrames' eye (`data-hidden` on the host): it neither plays nor renders. */
  hidden: boolean;
  groups: CaptionGroup[];
  /** Word ids (`<clip>:w<n>`) hidden from the captions. */
  hide: string[];
  /** What a word shows instead of what was said ("15%" for "fifteen percent"), by word id. */
  text: Record<string, string>;
  /** Word ids a group starts at, whatever the grouping would say. */
  breaks: string[];
}

export interface CaptionGroup {
  id: string;
  /** On screen from `start` to `end`, seconds of the composition. */
  start: number;
  end: number;
  /** The word ids it shows, in order, and its text as shown. */
  words: string[];
  text: string;
}

/** `PATCH /api/compositions/:name/captions`: overrides by word id; `false` or null takes one away. */
export interface CaptionEdit {
  hide?: Record<string, boolean>;
  text?: Record<string, string | null>;
  breaks?: Record<string, boolean>;
}

/**
 * `POST /api/compositions/:name/audio/clips/:id/cut`: words cut out of a voice, `from` to `to` (one word
 * when `to` is left out), as `w<n>` or `<clip>:w<n>`, from the middle of the quiet before the first to the
 * middle of the quiet after the last (HomeStudio#73), so the pause either side keeps half of itself and the
 * two halves make one; the sound after the cut moves up, and what is anchored to later words with it
 * (HomeStudio#104, #106). The clip is split around them, its file never rewritten.
 *
 * When the voice is a library recording's (`data-hs-recording`) and is in step with a scene of that
 * recording, the picture is cut with it (prep-recipes#168): the scene splits into pieces that play the same
 * recording, every sound on every track is cut at the same frame-snapped seconds, and what follows closes up,
 * as `cut_range` does. Everything is one change, so one Undo.
 */
export interface WordCut {
  /** The first word of a run; leave out to say every run in `runs`. */
  from?: string;
  /** The run's last word; `from` alone when left out. */
  to?: string;
  /** More runs cut in the same change, so one Undo covers them all: any words of the same voice, across joins too. */
  runs?: { from: string; to?: string }[];
  /** The sound only, even where the voice is a recording's in step with its scene: the picture stays. Without it, a voice out of step with its scene is refused (409). */
  soundOnly?: boolean;
}

/**
 * `PATCH /api/compositions/:name/audio/files/:file/transcript/words/:id`: a word corrected (`text`, its
 * times and anchors stay) or its edges moved (seconds of its file). Kept as the owner's edits, in the
 * composition's history, so undo takes a word edit back (HomeStudio#73).
 */
export interface WordEdit {
  start?: number;
  end?: number;
  /** The word as it was said, where Parakeet heard it wrong. Parakeet's own text again takes the correction off. */
  text?: string;
}

export type VariableValue = string | number | boolean;

/** A HyperFrames variable's declaration, as HyperFrames Studio edits it. */
export interface CompositionVariable {
  id: string;
  type: "string" | "number" | "boolean" | "color" | "enum";
  label: string;
  default: VariableValue;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  /** For `enum`, the values it may take. */
  options?: { value: string; label: string }[];
}

/**
 * `PUT /api/compositions/:name/variables`: one scene's variables. `declared` replaces its declarations
 * whole; `values` sets this scene's values, a null taking one away. Either may be left out.
 */
export interface SceneVariables {
  slot: string;
  declared?: CompositionVariable[];
  values?: Record<string, VariableValue | null>;
}

/**
 * A cue as its element says it (`class="clip cue" data-cue=<kind>`): its timing, its other `data-*`
 * attributes as properties, and its words. Whatever runtime plays it (HomeStudio's, or a brought-in
 * project's own) reads the same attributes, so editing them edits the cue without knowing its kind.
 */
export interface CueElement {
  /** The element's id in its scene. */
  id: string;
  /** `data-cue`: `zoom`, `caption`, or a project's own kind (`ring`, `stat`). */
  kind: string;
  /** In seconds of its scene. */
  start: number;
  duration: number;
  /** Its `data-*` attributes other than `data-cue`, `data-start` and `data-duration`, by name without `data-`. */
  props: Record<string, string>;
  /** Its words: its own text, or each child's when it's made of parts (a caption's kicker, title, sub), named by the part's first class. */
  words: CueWords[];
  /** One of HomeStudio's own kinds, which its cue runtime plays and the `Cue` shape reads. */
  native: boolean;
  /** The cue it is a piece of (`data-piece-of`), when a cut runs through that: pieces that touch are one text to edit (editor-by-hand 840). */
  pieceOf?: string;
  /** The word its start is held to (`data-anchor`, HomeStudio#106), and its end's (`data-anchor-end`); absent when none. */
  anchor?: AnchorState;
  anchorEnd?: AnchorState;
}

export interface CueWords {
  /** The part's first class (`sk-title`), or null for the element's own text. */
  part: string | null;
  text: string;
}

/**
 * `PATCH /api/compositions/:name/elements`: one cue element changed in place. A field left out is left
 * as it is. It works on any composition, a brought-in one too: the store's copy is HomeStudio's to edit.
 */
export interface CueElementEdit {
  slot: string;
  id: string;
  kind?: string;
  start?: number;
  duration?: number;
  /** `data-*` attributes by name without `data-`; null takes one away. */
  props?: Record<string, string | null>;
  /** New words for parts the element has, matched by `part`. */
  words?: CueWords[];
}

/**
 * `GET /api/compositions/:name/scenes/:slot/data`: what a scene's footage recorded, from the
 * composition's own copy, with the recipe and settings it was filmed with. `clipOffset` is how far
 * into its clip the scene starts (a trimmed clip): a clip second `t` plays at scene second `t - clipOffset`.
 */
export interface SceneData {
  slot: string;
  shot: string;
  fps: number;
  clipOffset: number;
  /** How fast the scene plays its clip (HomeStudio#102): clip second `t` plays at scene second `(t - clipOffset) / rate`. */
  rate: number;
  rows: Record<string, unknown>[];
  /** How long the footage runs, when it's known without rows: a library recording's length (HomeStudio#112). */
  footageSeconds?: number;
  columns: DataColumn[];
  /** The manifest's recipe as written (a script path in older ones), and its parameters. */
  recipe: string | null;
  parameters: Record<string, unknown> | null;
}

/**
 * `PATCH /api/compositions/:name/elements/times`: several cue elements' times at once, as one change (HomeStudio#102). `start`
 * is in seconds of the scene `slot` and may lie before it or past its end: the cue goes to the scene that plays then. One
 * that runs over a cut plays on across it, a piece on each side; naming any piece moves and trims it whole.
 */
export interface ElementTimes {
  edits: { slot: string; id: string; start?: number; duration?: number }[];
}

/**
 * `POST /api/compositions/:name/scenes/:slot/split`: the scene split at `at`, seconds of it, into two neighbours playing
 * the same shot, the sounds linked to it cut there too. `next` is the second one's slot and `nextSounds` the ids of the
 * sounds' second pieces, by the sound's id: used as asked, refused (409) when taken, a free one when left out.
 */
export interface SceneSplit {
  at: number;
  next?: string;
  nextSounds?: Record<string, string>;
}

/** `POST /api/compositions/:name/audio/clips/:id/split`: a sound cut in two at `at`, seconds of the composition, by itself. `next` is the second piece's id, as `SceneSplit`'s. */
export interface SoundSplit {
  at: number;
  next?: string;
}

/**
 * `POST /api/compositions/:name/range/cut` and the MCP tool `cut_range`: a range taken out of the
 * timeline, everything after it closing up, as one change. Scenes it covers go, scenes it cuts into
 * are trimmed or split around it (their cues riding with them), and audio clips on every track are
 * cut the same way, so picture and sound stay together.
 */
export type RangeCut = TimeRange;

/** A cue element, by its scene's slot and its id. */
export interface CueElementRef {
  slot: string;
  id: string;
}

/** `POST /api/compositions/:name/delete`: scenes (each with its linked sound), sounds by audio clip id, and cue elements, deleted as one change. */
export interface RemoveItems {
  slots?: string[];
  sounds?: string[];
  texts?: CueElementRef[];
  /** Kept to be pasted (`PasteItems.cut`), until the next cut of this composition or the engine stops. */
  cut?: true;
}

/**
 * A clip in a row above the main one: a recording's, over the clip of the main row it starts on (`over`), `at` seconds
 * into it. `start` is in seconds of the composition. It plays until it ends, whatever plays under it, and no longer than the main row.
 */
export interface AboveShot extends CompositionShot {
  /** 1 to 3, the top one. */
  row: number;
  over: string;
  at: number;
}

/**
 * `POST /api/compositions/:name/lift` and the MCP tool `lift_clips`: clips of the main row put in a row above it, each
 * with its linked sound, as one change. The main row closes up behind them.
 */
export interface LiftClips {
  slots: string[];
  /** 1 to 3, or the next one up with room for them all; the lowest when left out. */
  row?: number;
  /** Where the first of them starts, in seconds of the composition once the main row has closed up; where it played when left out. The others keep their distance from it. */
  at?: number;
}

/**
 * `POST /api/compositions/:name/above/move` and the MCP tool `move_clips_above`: clips of the rows above moved together, to
 * another moment, another row or both, each with its linked sound, as one change. One that lands on another
 * goes to the next row with room over it; refused (409) when there is none.
 */
export interface MoveAbove {
  slots: string[];
  /** Where the first of them starts, in seconds of the composition; where it is when left out. The others keep their distance from it. */
  at?: number;
  /** 1 to 3: the row of the lowest of them, the others as many rows above it as they were; their own rows when left out. */
  row?: number;
}

/** `POST /api/compositions/:name/lower` and the MCP tool `lower_clips`: clips of the rows above put in the main row, end to end in the order they start, as one change. */
export interface LowerClips {
  slots: string[];
  /** The clip of the main row they go before, or after; at the end when neither is said. */
  before?: string;
  after?: string;
}

/**
 * `POST /api/compositions/:name/paste` and the MCP tool `paste_items`: copies of clips, sounds and cue elements put into
 * the composition as one change. What is copied must still be there, unless a cut took it (`cut`). A new thing's name is used as asked, refused (409)
 * when taken, a free one when left out.
 */
export interface PasteItems {
  /** The composition they are copied from; this one when left out. From another, a clip must play recordings alone. */
  from?: string;
  /** What its last cut took (`RemoveItems.cut`), as it was then; its names are as taken as if it were still there. */
  cut?: true;
  /** The clip of the main row the clips go before, or after; at the end when neither is said. */
  before?: string;
  after?: string;
  /**
   * In the order they will play. `names` calls what comes with one, by the name it has: its linked sounds, and the clips a block holds.
   * One with a `start` goes in a row above, at that second of the composition with the clips in: in `row`, 1 to 3, or the
   * lowest with room; on another clip it goes a row up. Only a clip that plays a recording alone can; refused (409) when no row is free.
   */
  clips?: { slot: string; as?: string; names?: Record<string, string>; start?: number; row?: number }[];
  /** Each by itself, at `start` seconds of the composition with the clips in, on its own track or `track`. */
  sounds?: { id: string; as?: string; start: number; track?: number }[];
  /** Each at `start` seconds of the composition with the clips in, on the clip that plays then. */
  texts?: { slot: string; id: string; as?: string; start: number }[];
}

/** `POST /api/compositions/:name/elements/copy`: a cue element copied beside itself under a new id, at `start` (its own when unsaid). */
export interface CueElementCopy {
  slot: string;
  id: string;
  start?: number;
}

export interface CompositionSummary {
  name: string;
  /** What it's called, as people read it: its `index.html`'s `<title>`, its name until it's given one. */
  title: string;
  /** What the video is for, in a sentence or two: asked when it's made, its `<meta name="description">`. */
  about: string;
  width: number;
  height: number;
  seconds: number;
  shots: number;
  /**
   * The producers it is made from, read off its footage: each scene's shot's producer, a brought-in
   * project's own. One with no footage yet names the producer it was made under (`meta:producer`), or none.
   * The studio lists it under each.
   */
  producers: string[];
  /**
   * The project it is in (gig-stress-test 347): what a piece of work is for — a gig, a tutorial series, a game, a campaign.
   * Its own `<meta name="meta:project">` when it says one (`Move to project`), else the project of the library folder its
   * footage comes from (that folder's `project`, else the folder's name), else its first producer's name; null when none
   * of these is there (it is Loose). Several compositions share one, and the exports list groups and filters by it.
   * A producer is who made the footage; a project is what the work is part of.
   */
  project: string | null;
  /** What made `project`: its own `meta:project`, its footage's library folder, or its producer; unsaid when it is Loose. */
  projectFrom?: ProjectSource;
  updatedAt: string;
  /** Show, film or copy: stored when it is made, worked out on read for an older one. */
  role: CompositionRole;
  /** Set on a cut (gig-stress-test 330 R2): the span of its source it was cut from and the unit it holds, from its `meta:source` and `meta:unit`. */
  cut?: CutProvenance;
}

/**
 * Where a cut came from (gig-stress-test 330 R2): a cut is a composition made from a span of a source, a composition (a
 * take's stack) or a library recording. Times are the source's own seconds. `run` and `item` are the workflow run and its
 * item that cut it, when one did.
 */
export interface CutSource {
  source: string;
  kind: "composition" | "recording";
  from: number;
  to: number;
  run?: string;
  item?: string;
  /** Set on a cut restored from a unit a run dropped (gig-stress-test 337): no run holds it, and `dropped` is that unit's id. */
  restored?: true;
  dropped?: string;
  /** Set on a cut promoted from a range of its source (349): that range's id, whose `promoted` names this composition. */
  cut?: string;
}

/** A named moment of a unit, in the source's seconds: what the step that picked it calls it (its own words), and the word it starts on, when it names one. */
export interface CutMark {
  name: string;
  at: number;
  word?: string;
}

/** What a cut holds: why it was picked, its marks, its score and the group it was picked in, as the picking step gives them. */
export interface CutUnit {
  reason?: string;
  marks: CutMark[];
  score?: number;
  group?: string;
}

export interface CutProvenance {
  source: CutSource;
  unit: CutUnit | null;
}

/**
 * `POST /api/compositions/:cut/recut` (gig-stress-test 332): a cut cut again from its source, its span moved to `from` and
 * `to` (the source's seconds; a side left out stays), or one edge moved by `step` words, sentences or units (its own
 * marks), earlier when negative. Its name, captions settings, look, formats and meta stay, its `meta:source` says the new
 * span, and it is one change. Answers the composition as it is after.
 */
export type CutRecut = { from?: number; to?: number } | { edge: "start" | "end"; by: "word" | "sentence" | "unit"; step: number };

/** A cut's state on the Cuts board: its run's Review parked (proposed), Continued (approved) or dropped (rejected), or a render of it done (rendered). A cut no Review holds is proposed. */
export type CutState = "proposed" | "approved" | "rejected" | "rendered";

/** One cut of a source, as `GET /api/compositions/:source/cuts` lists it. */
export interface SourceCut {
  name: string;
  title: string;
  from: number;
  to: number;
  seconds: number;
  unit: CutUnit | null;
  state: CutState;
  run?: string;
  item?: string;
  /** What made it (352): its edit log's first entry; unsaid for one made before the log kept it. */
  madeBy?: MadeBy;
  /** The Review item that holds it, which Continue and drop take. */
  review?: string;
  /** Set on a cut restored from a dropped unit (337): no run holds it, so approving it is rendering it. */
  restored?: true;
  /**
   * Its renders: its run's render items, each with its state and, once done, its render's id and format, and a render made outside the run (no `item`).
   * A finished render older than the composition's last change is `stale` (337); the cut is `rendered` only by one that isn't.
   */
  renders: { item?: string; state: WorkflowItemState; render?: string; format?: string | null; stale?: true }[];
}

/** A unit a run's picking step left out, with its span in the source's seconds when its value says one (337), and `restored` as the cut made from it. */
export interface SourceDropped {
  unit: string;
  reason: string;
  run: string;
  item: string;
  title: string | null;
  /** The recording the span is of, as the step named it. */
  recording: string | null;
  from: number | null;
  to: number | null;
  restored?: string;
}

/** `POST /api/compositions/:source/cuts/restore` (337): a dropped unit, by the run and item that dropped it, cut into a new `proposed` cut that no run holds. */
export interface CutRestore {
  run: string;
  item: string;
  unit: string;
}

/** `GET /api/compositions/:source/cuts`: the cuts made from a source (a composition, or a recording's `<folder>/<file>`), by where they start, and the units the runs that cut them dropped, each with why. */
export interface SourceCuts {
  source: string;
  /** What the source is and how long it plays (0 when it is gone): a composition, or a library recording. */
  kind: "composition" | "recording";
  seconds: number;
  /** The cuts made as compositions of their own (promoted): every composition whose `meta:source` names this source. */
  cuts: SourceCut[];
  /** The cuts that are ranges of this source (gig-stress-test 348), from its `cuts.json`, by where they start; none for a recording. */
  ranges: SourceRange[];
  dropped: SourceDropped[];
}

/**
 * What made a thing (gig-stress-test 348, one shape for everything since 352's "Made by"): a person on a page, Claude through
 * an MCP tool (`tool`; `turn` when it was the studio drawer's turn), a workflow run's item (`run`, `item`, `node`), the engine
 * on its own (an arrival's prep, a follow), or a change made outside HomeStudio. `at` is when. Taken once per request
 * (`made-by.ts`), and written into the record the thing already has; nothing is guessed for what was made before it was.
 */
export interface MadeBy {
  by: "person" | "claude" | "run" | "engine" | "outside";
  at: string;
  /** The MCP tool it was made through (a run's call names its node's tool too). */
  tool?: string;
  /** Claude's studio drawer turn. */
  turn?: number;
  run?: string;
  /** The run's item: `<step>@<key>`. */
  item?: string;
  /** The registry node and its version when it ran: `cut-bits@2.0.0`. */
  node?: string;
  /** The workflow the run ran (349): a re-run of it on the same source replaces its ranges no one touched. */
  workflow?: string;
  /** The sha256 of the prompt the run's node asked Claude with, resolved (a pick's, a check's), when it asked one. */
  promptHash?: string;
}

/** One line of a composition's history (352), oldest first: an edit, an undo or redo of one (`of`), a follow or an outside change, with what made it. */
export interface HistoryEntry {
  id: string;
  at: string;
  kind: "edit" | "follow" | "outside" | "undo" | "redo";
  label: string;
  /** The files it changed, in the composition's folder. */
  files: string[];
  /** For an undo or a redo: the edit it takes back or brings back. */
  of?: string;
  /** The comment it answers. */
  answers?: string;
  madeBy: MadeBy;
}

/** `GET /api/compositions/:name/history` and the `history` tool: its edit log, newest last, `limit` lines at most. Its first line, when the log goes back to its making, is what made it. */
export interface CompositionHistory {
  name: string;
  entries: HistoryEntry[];
  /** How many lines the log holds in all. */
  total: number;
}

/** What a range's state is set to: proposed, approved or rejected. Rendered and stale are read from its renders. */
export type RangeSetState = "proposed" | "approved" | "rejected";

/**
 * A cut as a range of its source (gig-stress-test 348), as `cuts.json` in the source composition's folder keeps it: its edges in
 * the source's seconds (`start`, a later moment it starts playing from, the hook), why it was picked (`unit`), the state set on it,
 * who made it, the formats it renders in (the source's when unsaid), and the composition it was promoted to, if it was.
 */
export interface CutRange {
  id: string;
  name: string;
  /** The recording file (`<folder>/<file>`) the cut is on (544): its edges are kept in that file's seconds, pinned to words, and worked out into the show's seconds. Absent: a show with no recording to pin to, whose edges are its own seconds. */
  file?: string;
  /** In the show's seconds, worked out through the show's clips (never stored as such). */
  from: number;
  to: number;
  /** The words its edges sit on (`w<n>`, a line of `file`), when they sit on one. */
  fromPin?: string;
  toPin?: string;
  start?: number;
  /** Stretches taken out inside this cut alone (549), in the show's seconds (worked out from `CutRecord.out`). */
  out?: { from: number; to: number }[];
  unit?: CutUnit;
  state: RangeSetState;
  madeBy: MadeBy;
  formats?: string[];
  promoted?: string;
  /** The last change made to it by anyone but the run that made it (349): an edge moved, its state set. A re-run keeps a range someone touched. */
  edited?: MadeBy;
  /** Who set its state to approved or rejected, and when; gone once it is proposed again. A person's answer given while its run still works on it is the run's Review's answer too. */
  decided?: MadeBy;
  /**
   * The cut composition it was folded back from (350): that composition went to the store's trash, and its renders, kept where they
   * were, are this range's, made of the span it played then (`from`..`to`, the source's seconds). A re-run never replaces it.
   */
  foldedFrom?: { composition: string; from: number; to: number };
  /** The camera follow's options when its span was followed (507): moving its edges follows the new span again with them. Absent: never followed. */
  followed?: Record<string, unknown>;
  /** How far its framing was moved by hand (790), a share of the filmed picture's width: under 0 left, over 0 right. Its edges moving keep it. */
  framed?: number;
  /** Clean sound (510): the cleaned voice file its render plays in place of each of the source's (`audio/<file>`, by the source's). Absent: the sound as recorded. */
  sounds?: Record<string, string>;
  /** Better picture (511): the cleaned picture its render's footage plays in place of each recording's (`refs/library/…`, by `<folder>/<file>`). Absent: the picture as recorded. */
  pictures?: Record<string, string>;
  /** A look (514): its captions in the brand's style at render, and the brand's end card after it when `endSeconds` is set. Absent: the source's own captions, no card. */
  look?: RangeLook;
}

/** One end of a cut as `cuts.json` version 2 keeps it (544): `t` in its file's own seconds is the truth, `pin` the word it sits on. */
export interface CutEdge {
  t: number;
  pin?: string;
}

/** A cut as `cuts.json` version 2 keeps it (544): `CutRange` with its edges as file times, and `promoted` as `detached`. */
export type CutRecord = Omit<CutRange, "from" | "to" | "start" | "fromPin" | "toPin" | "promoted" | "out"> & {
  from: CutEdge;
  to: CutEdge;
  start?: CutEdge;
  /** Stretches taken out inside this cut alone (549). */
  out?: { from: CutEdge; to: CutEdge }[];
  /** The composition it was copied to (Detach a copy); version 1 called it `promoted`. */
  detached?: string;
};

/** `cuts.json` as written from the first edit on: the list stays under `ranges`; version 1 had the same list in the show's seconds. */
export interface CutsFile {
  version: 2;
  ranges: CutRecord[];
}

/** A range's render: its job while it waits, runs or failed, its render once done (`file` to play), and `stale` when the range's edges moved since. */
export interface RangeRender {
  state: RenderJobState;
  job?: string;
  render?: string;
  format: string | null;
  from: number;
  to: number;
  file?: string;
  /** A stills render's slides (a carousel), to look at where an mp4 would play. */
  files?: string[];
  stale?: true;
}

/** A range as `GET /api/compositions/:source/cuts` lists it: its state read with its renders (rendered by a finished render of its edges as they are, stale by one of older edges). */
export interface SourceRange extends Omit<CutRange, "state"> {
  state: CutState | "stale";
  /** Its stored state is approved (the owner's Continue or approval on the lane): `state` says rendered once a render hides that, so a Publish that takes an approved cut reads this (497). */
  approved?: true;
  seconds: number;
  renders: RangeRender[];
  /** The Review of the run that made it, parked on it now (349): approving or rejecting it there goes on with that run. */
  review?: { run: string; item: string };
  /** The run that made it renders it by itself once it is kept, and that render is still to end: nobody has to ask for one. */
  runExports?: true;
}

/**
 * `POST /api/cuts/fold-back {source?, apply?}` (350): cut compositions back into ranges of their sources. Each cut composition of a
 * source (`meta:source`) gets a range there, its span, why and state, made by the run item that cut it (`ranges`), unless one is linked
 * already; then each composition a range was promoted to goes to the store's trash and its renders become that range's (`folded`). A
 * composition another one holds as a scene stays, and so does one the person changed since it was cut unless `edited` is true (`kept`,
 * its range linked to it as promoted). One edit per source, which Undo takes back. Dry unless `apply` is true.
 */
export interface CutsFoldBack {
  apply: boolean;
  ranges: { source: string; name: string; composition: string; from: number; to: number; state: RangeSetState; run?: string; item?: string }[];
  folded: { source: string; name: string; composition: string; renders: number; personEdits: number }[];
  kept: { source: string; composition: string; why: string }[];
}

/** `POST /api/compositions/:source/cuts/ranges`: a new range, `proposed`, named `Cut at <from>` when no name is said. `run`/`item`/`node` say a workflow made it. */
export interface CutRangeAdd {
  name?: string;
  /** In the show's seconds; or leave it out and say `fromPin`, the word it starts on (a `w<n>` of the show's reference recording). */
  from?: number;
  to?: number;
  fromPin?: string;
  toPin?: string;
  start?: number;
  unit?: CutUnit;
  formats?: string[];
  run?: string;
  item?: string;
  node?: string;
  /**
   * The workflow of the run that marks it (349), with `run` and `item`: the add replaces that workflow's ranges from its earlier runs
   * that are still proposed and that no one touched (`edited`, `promoted`), and adds none when one of the same item was kept.
   */
  workflow?: string;
}

/** `POST …/cuts/ranges/:id/edges`: its edges moved as a recut moves them, or `start`, the moment it plays from (a hook), set alone; `run`/`item`/`node` say a run did it. */
export type CutRangeEdges = (CutRecut | { start: number } | { fromPin?: string; toPin?: string }) & { run?: string; item?: string; node?: string };

/** `POST …/cuts/ranges/:id/out` (549): takes a stretch of words out inside this cut alone (`w<n>`, `<clip>:w<n>`, or show seconds). */
export interface CutTakeOut {
  from: string | number;
  to: string | number;
  run?: string;
  item?: string;
  node?: string;
}

/** `POST …/cuts/ranges/:id/back` (549): brings one taken-out stretch back by its index in `out`, or all of them when `at` is left out. */
export interface CutBringBack {
  at?: number;
  run?: string;
  item?: string;
  node?: string;
}

/** `POST …/cuts/ranges/:id/split` (549): splits one cut into two at a word (`w<n>`, `<clip>:w<n>`) or a show second. */
export interface CutSplit {
  at: string | number;
  run?: string;
  item?: string;
  node?: string;
}

/** `PUT …/cuts/ranges/:id/name` (790): what the cut is called. */
export interface CutRename {
  name: string;
  run?: string;
  item?: string;
  node?: string;
}

/** `POST …/cuts/ranges/:id/frame` (790): its picture moved left (under 0) or right by a share of the filmed picture's width. */
export interface CutFrame {
  by: number;
  run?: string;
  item?: string;
  node?: string;
}

/** What a range's change answers: the range as it is now, and the source's every range. A run's add says the ranges it replaced, or the one it kept in its place (349). */
export interface CutRangeAnswer {
  range: SourceRange | null;
  ranges: SourceRange[];
  replaced?: string[];
  kept?: string;
}

/** `POST …/cuts/ranges/:id/promote` (349): the range made a composition of its own, linked both ways (its `meta:source`, the range's `promoted`). */
export interface CutRangePromoted extends CutRangeAnswer {
  composition: string;
}

/**
 * `GET /api/workflow-runs/:run/cuts` (gig-stress-test 340): every source a run cut, each as `GET /api/compositions/:source/cuts`
 * lists it but kept to this run: its cuts, the cuts restored from units it dropped, and the units it dropped. By source name.
 */
export interface RunCuts {
  run: string;
  sources: SourceCuts[];
}

/** Where a finished video is delivered. */
export type DeliveryDestination = "hubspot" | "youtube" | "tiktok";

/**
 * A destination's connected account, as the studio shows it. The engine keeps the secret that lets it act as the
 * account (a refresh token) in the store and never sends it, so nothing here can leak it.
 */
export interface DestinationConnection {
  /** Who is connected: the account's email, as Google names it. */
  account: string;
  /** When the account was connected (ISO). */
  connectedAt: string;
  /**
   * Whether the destination's API project has passed the audit that lets it publish publicly. Until it has, what
   * is sent goes up private and the owner publishes it by hand.
   */
  audited: boolean;
}

/**
 * What the engine knows of a destination's connection. `connected` is the only state that carries the account, and
 * `no-credentials` is the engine's own lack (no OAuth client in its environment), which no sign-in can mend.
 */
export interface ConnectionStatus extends Partial<DestinationConnection> {
  state: "no-credentials" | "disconnected" | "connected";
}

/** `GET /api/connections`: each destination the engine can hold a connection to, and where it stands. */
export interface Connections {
  youtube?: ConnectionStatus;
}

/** Loaded configuration summary (`GET /api/configuration`, `POST .../reload`, `POST .../switch`, 646). */
export interface ConfigurationSummary {
  id: string;
  name: string;
  look: string;
  /** The kinds New project offers, in order. */
  projectKinds: string[];
  /** False: the page hides the owner's and developer's parts until they are switched on in Settings. */
  ownerTools: boolean;
  fixed: boolean;
  counts: {
    steps: number;
    workflows: number;
    producers: number;
    destinations: number;
    looks: number;
  };
  /** Configurations available to switch to; omitted when `fixed` is true. */
  available?: { id: string; name: string }[];
}

/** One command or code step inside a single-file configuration export that must be reviewed before trusting (647). */
export interface ConfigurationRiskyStep {
  id: string;
  name: string;
  kind: "command" | "code";
  detail: string;
}

/** A portable configuration archive (`GET /api/configuration/export`, 647): never holds credentials or footage. */
export interface ConfigurationBundle {
  kind: "homestudio-configuration";
  version: 1;
  configuration: Record<string, unknown>;
  workflows: Record<string, unknown>;
  steps: Record<string, string | Record<string, unknown>>;
  presets: Record<string, unknown>;
  runPresets?: Record<string, unknown>;
  preps?: Record<string, unknown>;
  brands: Record<string, unknown>;
}

/** `POST /api/configuration/import` answer (647). */
export interface ConfigurationImportAnswer {
  imported: boolean;
  requiresConfirmation: boolean;
  summary: {
    id: string;
    name: string;
    counts: { steps: number; workflows: number; presets: number; preps: number; looks: number };
  };
  riskySteps: ConfigurationRiskyStep[];
  configuration?: ConfigurationSummary;
}

/**
 * `DELETE /api/connections/youtube`. The engine forgets the account whether or not Google could be asked to withdraw
 * the grant, so `revoked` is what says if the grant is also gone from Google's side.
 */
export interface Disconnected extends Connections {
  revoked: boolean;
}

/** A fact a destination wants that isn't one of the fields below: a product, a campaign, a channel. */
export interface DeliveryField {
  key: string;
  value: string;
}

/** What a video says about itself where it is posted. */
export interface DeliveryMetadata {
  title: string;
  description: string;
  tags: string[];
}

/** A render that has been sent to a destination, and where it landed. */
export interface SentVideo {
  destination: DeliveryDestination;
  /** The format it was sent as (`9x16`), and the render of it: a render's folder name, as `CompositionDelivery.ships` names one. */
  format: string;
  render: string;
  /** The destination's own id for it, and the address it can be opened at. */
  videoId: string;
  url: string;
  /** When it was sent (ISO). */
  at: string;
}

/** `POST /api/compositions/:name/send/youtube`: the formats to send (none named, every one that ships), and whether to send a take again that is already up. */
export interface SendToYouTube {
  formats?: string[];
  replace?: boolean;
}

/**
 * The body of an engine refusal. `leftNothingUp` is on the answer to a send only where the engine knows that the
 * failure left nothing on the owner's channel that `message` does not name; it is absent where it does not know,
 * and absent must never be read as "something went up" or as "nothing did".
 */
export interface ErrorAnswer {
  error: string;
  message: string;
  leftNothingUp?: true;
}

/**
 * What a send did: the videos now up, and what YouTube made of each one's privacy by format. `privacy` is YouTube's
 * word and not the request's: a project that has not passed the audit has its uploads forced private whatever was
 * asked, and null is a response that did not say.
 */
export interface SentToYouTube {
  sent: SentVideo[];
  privacy: Record<string, string | null>;
}

/**
 * What a composition goes out as, and which of its renders goes (HomeStudio#118). The metadata belongs to the
 * video, not to a take of it: it is written once, and every render of the composition is delivered with it. Which
 * take ships is per format, because a 9:16 and a 16:9 are different cuts of the same video, and so may be the
 * words they go out with: a format can say its own title, description or tags where the shared ones won't do.
 *
 * Kept in the composition's folder (`delivery.json`). Not an edit: picking the take that ships doesn't change the
 * cut, so it must not make every render of it read "edited since this render".
 */
export interface CompositionDelivery {
  /** The title it is published under; empty, and the composition's own title goes. */
  title: string;
  /** What it says where it is posted; empty, and the composition's `about` goes. */
  description: string;
  tags: string[];
  /** The CRM record it is linked to: a URL or an id. */
  record: string;
  fields: DeliveryField[];
  destinations: DeliveryDestination[];
  /**
   * The render that ships, by format (`9x16`): the render's folder name, as an `Export`'s `render`. A format
   * with no pick isn't here. A pick whose render has been deleted stays until it is picked again, and no export
   * answers to it.
   */
  ships: Record<string, string>;
  /**
   * What a format says in place of the shared title, description and tags, by format (`9x16`). A field a format
   * leaves empty is the shared one's, and a format with no entry says all of it the shared way.
   */
  formats: Record<string, DeliveryMetadata>;
  /** Whether the video is made for kids, which YouTube asks of every upload and the owner alone can answer. */
  madeForKids: boolean;
  /** The YouTube category it is filed under, as YouTube numbers them; 28 (Science & Technology) until said. */
  categoryId: string;
  /**
   * What has been sent, oldest first. The engine appends to it when an upload lands and nothing edits it: a
   * video sent again leaves the first one up at its destination, and its link here is the only way back to it.
   */
  sent: SentVideo[];
  /** When any of this was last written; null while nothing has been. */
  updatedAt: string | null;
}

/** `PUT /api/compositions/:name/delivery`: only what is named is changed. */
export interface CompositionDeliveryEdit {
  title?: string;
  description?: string;
  tags?: string[];
  record?: string;
  fields?: DeliveryField[];
  destinations?: DeliveryDestination[];
  /** The render that ships in a format; null takes that format's pick away. Formats left unnamed keep theirs. */
  ships?: Record<string, string | null>;
  /** What a format says of its own; only the fields named change, and null takes the format's whole entry away. There is no `sent` here: it is not the owner's to write. */
  formats?: Record<string, { title?: string; description?: string; tags?: string[] } | null>;
  madeForKids?: boolean;
  categoryId?: string;
}

/** `POST /api/compositions/import`: a HyperFrames project in a producer's folder, brought into the store as it is. */
export interface ImportComposition {
  producer: string;
  /** The project's folder, relative to the producer's: `video/videos/concept`. */
  path: string;
  /** Its name in the store; the folder's name when unsaid. */
  name?: string;
}

/** A saved case, by its experiment and its name: what a shot was filmed from, and can be filmed again from. */
export interface CaseRef {
  experiment: string;
  case: string;
  /** The clip of a take it films, when its recipe films a take: each clip's shots are that clip's films of the case (HomeStudio#88). */
  clip?: string;
}

/** How one column of a data track differs between two films of a case (issue #49). */
export interface ColumnDrift {
  name: string;
  /** Rows where it differs past its tolerance. */
  rows: number;
  /** The largest difference, for numbers and boxes; null for a value that simply isn't the same. */
  most: number | null;
  /** The first frame it differs on. */
  firstFrame: number;
}

/** Two films of one case compared (a case and its second film): their data tracks row by row, their clips frame by frame. */
export interface FilmComparison {
  /** Shot ids: the first film and a later one. */
  a: string;
  b: string;
  data: { rowsA: number; rowsB: number; drift: ColumnDrift[]; passed: boolean } | { error: string };
  /** SSIM of the clips: over all frames, and the worst frame. Skipped across views, whose pictures differ by design. */
  frames: { ssim: number; worst: number; worstFrame: number; frames: number; passed: boolean } | { error: string } | { skipped: string };
  /**
   * The views the two films were filmed through, by the experiment's names (ADR 0003), when it has views.
   * Two views of one case are a view check: the same game, so the same data track; their pictures aren't compared.
   */
  views?: { a: string | null; b: string | null };
  passed: boolean;
}

/** `POST /api/determinism`: does each recipe film the same twice? Every case with two films or more. */
export interface DeterminismReport {
  producer: string;
  at: string;
  /** Data rows match when positions are within this (1 mm, in metres), boxes within a pixel. */
  tolerance: { number: number; box: number; ssim: number };
  cases: { case: string; recipe: string | null; comparisons: FilmComparison[]; passed: boolean }[];
  /** Cases filmed only once: nothing to compare yet. */
  once: string[];
  /** Where the report was kept in the store, as Markdown. */
  file: string | null;
}

/** One shot a composition plays: its file there or not, and the case it can be filmed again from. */
export interface Footage {
  /** Its name in the composition: a HomeStudio slot, or a brought-in project's shot (`shots/<shot>/`). */
  shot: string;
  producer: string;
  media: "clip" | "still" | "scene";
  /** Its clip, still or scene is there. */
  present: boolean;
  case: CaseRef | null;
  /**
   * Each format other than the composition's own, and whether this shot has its own pass there: the
   * same case filmed through the view for the format's shape (ADR 0003). A format without one crops the film.
   */
  passes: { format: string; present: boolean }[];
}

/** `POST /api/compositions/:name/refilm`: options for refilming footage. */
export interface RefilmRequest {
  requestedBy?: "ui" | "cli" | "agent";
  shots?: string[];
  overwrite?: boolean;
  /** Film each outdated shot's case again, and offer the new film beside the one it plays: never put in by itself (ADR 0002). */
  outdated?: boolean;
  /** Film the shots' passes for this format (its id, `9x16`) instead of their films: each case through the view for the format's shape. */
  format?: string;
}

/** `POST /api/compositions/:name/refilm`: the missing shots put back from earlier films, those filming now, and those with no case to film. */
export interface Refilm {
  copied: string[];
  queued: { shot: string; job: string }[];
  uncased: string[];
}

/**
 * `GET /api/compositions/:name/outdated`: each shot a composition plays, whether its film is
 * outdated (its recipe's file, or an app path its producer declares, changed since the film's
 * commit), and a newer film of its case to offer in its place, which goes in only when asked.
 */
export interface FootageOutdated {
  /** Its name in the composition, as `Footage.shot`. */
  shot: string;
  producer: string;
  /** The producer's shot it plays, when known. */
  playing: string | null;
  /** Why its film is outdated, in words; null when it isn't, or can't be told. */
  outdated: string | null;
  /** A film of its case newer than the one it plays, offered to put in, and whether that one is outdated too. */
  newer: { shot: string; filmedAt: string | null; outdated: string | null } | null;
}

/** `PUT /api/compositions/:name/footage/:shot`: puts a film of the shot's case in, in place of the one it plays (an offered newer film). */
export interface UseFootage {
  shot: string;
}

/** Where a composition brought in from a producer came from: its folder in the producer's repo and the commit then. */
export interface CompositionSource {
  producer: string;
  path: string;
  commit: string | null;
}

/** One picture shape a composition renders in (ADR 0003): every format plays the same cut, framed for its shape. */
export interface CompositionFormat {
  /** `16x9`, `9x16`, `1x1`: its aspect, reduced. */
  id: string;
  width: number;
  height: number;
  /** `stills`: it renders to a folder of slides, not a video (`@homestudio/contract/carousel`); unsaid, a video. */
  kind?: "stills";
  stills?: StillsSettings;
}

/**
 * A line (ADR 0008): an element whose words a person reads on the picture, a cue caption or a text element of an authored
 * scene, addressed by its scene's file and its `data-hf-id`. Its own language's words are its text; another's are its
 * `data-text-<language>`.
 */
export interface CompositionLine {
  /** Its scene's file in the composition's folder, `compositions/cut.html`. */
  src: string;
  /** Its `data-hf-id`; an element without one is addressed `#<its id attribute>`, which a re-save keeps. */
  id: string;
  /** Its own `id` attribute, where it has one (`cut-caption`). */
  element: string | null;
  /** What it is on the card, from its id or class: "Kicker", "Title", "Call"; never a raw id where a word fits. */
  label: string;
  /** "voice": a caption group of what the voice says (speaks-languages 404), `src` the caption track's file and `id` its first word's (`<clip>:w<n>`). */
  kind: "caption" | "text" | "voice";
  /** A voice line's start, in seconds of the composition: where its group comes on. */
  at?: number;
  /** Its words by language; a language it has none in is left out. */
  text: Record<string, string>;
  /** The languages it has no words in: it plays its own language's there. */
  missing: string[];
  /** Its own-language text holds inline markup other than `<br>` (a coloured span): an edit may need to replace it (408). */
  styled?: boolean;
  /** A styled line's inner HTML, for `keepStyling` (contract/styled) to say whether an edit keeps the markup. */
  markup?: string;
  /** The languages whose words were written from other words than its own now (a voice line, 405): worth a look. */
  stale?: string[];
}

/** `GET /api/compositions/:name/lines`: its languages, its own first, and its lines with the words of each. */
export interface CompositionLines {
  languages: string[];
  lines: CompositionLine[];
  /** How many lines have no words in each language besides its own. */
  missing: Record<string, number>;
}

/** `PUT /api/compositions/:name/lines`: one line's words in one language; "" takes another language's words away (it plays its own's again). */
export interface LineEdit {
  src: string;
  id: string;
  language: string;
  text: string;
}

/** A stretch of a format where no crop of the wide film holds the action, in seconds of the composition. */
export interface LostSpan {
  from: number;
  to: number;
}

/** What frames a picture in a scene (ADR 0003): a shot's window onto its film, or a zoom cue. */
export interface FramingElement {
  /** Its place among the scene's framed elements, which an edit names. */
  index: number;
  kind: "shot" | "zoom" | "footage";
  /** Footage: its element's id in the scene ("" when it has none). */
  element?: string;
  /** Footage: the case it plays, as `data-case` writes it, or as its shot's folder places it. */
  ref?: string | null;
  /** Footage, by format id (formats other than the composition's own): where a crop of its film can't hold the action, in seconds of the composition. Empty when it always can. */
  losesAction?: Record<string, LostSpan[]>;
  /** Footage, by format id: whether a pass of its case through that format's view is filmed and plays there. */
  passes?: Record<string, boolean>;
  /** Footage: a clip (video) or a still (img). */
  media?: "clip" | "still";
  /** Footage, by format id (formats other than the composition's own): whether that format needs a pass of its case (a clip made at a size, with no pass playing or an outdated one). */
  needsPass?: Record<string, boolean>;
  /** Footage, by format id: the pass that format plays, and whether its case has changed since; null when none is filmed. */
  pass?: Record<string, { shot: string; outdated: boolean } | null>;
  /** For people: the shot it shows, or the cue's id. */
  label: string;
  /** The footage it frames, by its name in the composition. */
  shot: string | null;
  /** Its own values, which the composition's own format plays: a target (`rect:x,y,w,h` in film pixels, or region names joined by `+`) and the room round it. */
  shared: { target: string | null; pad: number | null };
  /** A format's own values, by format id, where it has them (`data-target-16x9`, `data-pad-16x9`). */
  formats: Record<string, { target?: string; pad?: number }>;
  /** The film it frames: its size, and the regions its data track records, to aim at. */
  film: { width: number; height: number } | null;
  regions: string[];
  /** Footage of a library recording: its regions as the recording's tracks name them, P1 and on, with the owner's name for each (`name`) and the speaker it is linked to (`link`). */
  regionLabels?: { id: string; name: string | null; link: string | null }[];
}

export interface FramingScene {
  /** Its sub-composition file, which an edit names. */
  src: string;
  /** Its host's id: the slot the timeline shows. */
  slot: string;
  start: number;
  seconds: number;
  elements: FramingElement[];
}

/** `PUT /api/compositions/:name/framing`: one format's own target and room for one element; null takes it away, so the format plays the shared value. */
export interface FramingEdit {
  src: string;
  index: number;
  format: string;
  target?: string | null;
  pad?: number | null;
}

/** A row locked or unlocked, hidden or shown; a field left out stays. */
export interface SetRow {
  locked?: boolean;
  hidden?: boolean;
}

export interface CompositionDetail extends CompositionSummary {
  /** The language its words are in (a BCP 47 tag, `<html lang>`): the language its captions and cards are written in. `en` until said. */
  language: string;
  /** Free facts about the video for whoever composes it (`<meta name="meta:<key>">`): its product, its channel. */
  meta: Record<string, string>;
  shotsInOrder: CompositionShot[];
  /** The clips in the rows above the main one, by row, then by start; absent where none is. Each plays over the main row, under the captions. */
  above?: AboveShot[];
  /** The rows locked and hidden; absent when none is. */
  rows?: RowSettings;
  /** Where the player loads it from: the engine serves the project's folder. */
  src: string;
  /** The project's folder on disk, to open it in HyperFrames Studio (`npx hyperframes preview` there). */
  folder: string;
  /** Set for a project brought in from a producer as it was: HomeStudio plays and renders it, and doesn't edit it. */
  source: CompositionSource | null;
  /** Every shot it plays, with the case each can be filmed again from. */
  footage: Footage[];
  /** The shapes it renders in, its own (`index.html`'s) first. The player plays one with `?format=<id>`. */
  formats: CompositionFormat[];
  /** The languages its words are kept in (ADR 0008), its own first; unsaid while it speaks only its own (`language`). The player plays one with `?language=<tag>`. */
  languages?: string[];
  /** Its sound (HomeStudio#103): the audio tracks and clips in its root, and the files in its `audio/` folder. */
  audio: CompositionAudio;
  /** Its captions from its voice clips' words (HomeStudio#106); null until a voice has words. */
  captions: CaptionTrack | null;
  /** What the studio's player plays, for the page to tell whether an edit changed its picture and how (`player.ts`); absent from an older engine. */
  player?: PlayerDocument;
  /** Where its history stands: the last change's commit, and the subjects of what Undo would take back and Redo bring back. */
  history?: {
    head: string | null;
    undo: string | null;
    redo: string | null;
    /** Which change Undo would take back, and those Redo would bring back, the next first: how the page knows its own edits among them (editor-by-hand 830). */
    undoId?: string;
    redos?: { id: string; label: string }[];
  };
  /** What made it (352 R5): its edit log's first entry, read as a MadeBy; unsaid when its log doesn't go back to its making. */
  madeBy?: MadeBy;
}

/**
 * The player document's inputs, hashed: `version` changes with anything it plays, `shape` with anything but the
 * timing attributes of its timed elements, which `times` lists by the scene they're in ("" for the root) and id.
 * Two versions of one shape differ only in times, which the page patches into the live player.
 */
export interface PlayerDocument {
  version: string;
  shape: string;
  times: PlayerTimes[];
}
export interface PlayerTimes {
  scope: string;
  id: string;
  attrs: Record<string, string>;
}

/**
 * A composition's sound, all HyperFrames' own (HomeStudio#103): each clip an `<audio>` in its root,
 * which every format plays, timed in seconds of the composition; each track A1…An an
 * `<hf-audio-group>` bus its clips belong to (`data-audio-group`), carrying the track's gain and
 * its mute (`data-hidden`, which drops the bus from the mix); and the files dropped into its
 * `audio/` folder, each with its waveform's peaks beside it.
 */
export interface CompositionAudio {
  tracks: AudioTrack[];
  clips: AudioClip[];
  files: AudioFile[];
}

export interface AudioTrack {
  /** Its number: A1 is 1. Its clips' `data-track-index` is 9 + n, under the scenes' in HyperFrames Studio. */
  n: number;
  /** Its bus's id, `track-a<n>`: what a carve names as its voice. */
  id: string;
  label: string;
  /** The bus's fader, `data-volume`: 1 is unity, up to 3.98 (+12 dB). */
  volume: number;
  /** The owner muted it, or soloed it; `hidden` is whether it's out of the mix now (muted, or another track soloed). */
  muted: boolean;
  solo: boolean;
  hidden: boolean;
  /** A voice track: what music ducks under. Its clips are voices a transcript can read (HomeStudio#104). */
  voice: boolean;
  /** A music track ducked under the voice tracks: each clip carved by HyperFrames' voiceover carve. */
  duck: boolean;
}

export interface AudioClip {
  /** Its `<audio>` element's id. */
  id: string;
  track: number;
  /** Its file in `audio/`, and its `src`. */
  file: string;
  src: string;
  /** When it starts in the composition, how long it plays, and from where in its file, in seconds. */
  start: number;
  duration: number;
  mediaStart: number;
  /** How fast it plays its file, its pitch kept (`data-playback-rate`), when not 1: its clip's speed. `start` and `duration` are the timeline's seconds, so it plays `duration * rate` seconds of its file (`soundPlay`, ./sound). */
  rate?: number;
  /** Its gain, `data-volume`: 1 is unity, 0 silence, up to 3.98. */
  volume: number;
  /** Its fades, `data-fade-in` and `data-fade-out`, in seconds. */
  fadeIn: number;
  fadeOut: number;
  /** It carries a voiceover carve (its track ducks under the voice). */
  ducked: boolean;
  /**
   * The clip its words are named by (`<clip>:w<n>`): its own id, or for a piece of a voice clip a cut
   * made, the clip it was cut from (`data-hs-words-of`), so anchors and overrides hold through a cut and its undo.
   */
  wordsOf: string;
  /** The library recording it is the voice of (`<folder>/<file>`, `data-hs-recording`), when it is one: which recording's speakers colour its words. */
  recording?: string | null;
  /** The scene slot this sound belongs to (`data-hs-clip`), or null when unlinked. */
  clip?: string | null;
  /** The recording's second its file's own 0 is, when the file is a slice of it (`data-hs-file-from`); left out for a whole voice. `mediaStart` is in the file's seconds, so the recording's are `fileFrom + mediaStart`. */
  fileFrom?: number;
  /** True for a sound of an edit made before sounds were linked, which the next edit of a clip matches to one (no `data-hs-clip` at all); `clip` is null then too. */
  unmatched?: boolean;
  /** The stretch its file holds, in seconds of what it plays: the recording's (`fileFrom` on), or the file's own for any other sound. Absent until the file's length is read. */
  holds?: { from: number; to: number };
  /** How long what it plays is, in the same seconds: the whole recording, or the end of what its file holds for any other sound or once the recording is gone. */
  footageSeconds?: number;
  /** True when its recording isn't in the library any more: only what its file holds can be played. */
  recordingGone?: boolean;
}

export interface AudioFile {
  /** Its name in `audio/`, and its `src` there. */
  file: string;
  src: string;
  /** How long it plays, once its peaks are read. */
  seconds: number | null;
  /** Its words (HomeStudio#105): none yet, being transcribed, transcribed (`<file>.transcript.json` beside it), or failed. */
  transcript: TranscriptState;
}

/**
 * Where a sound file's transcript stands. A file on a voice track is transcribed by itself once; the
 * clip's inspector asks again. `queued` and `running` say since when; `failed` says why.
 */
export type TranscriptState =
  | { state: "none" }
  | { state: "queued" | "running"; since: string }
  | { state: "done" }
  | { state: "failed"; error: string };

/**
 * `GET /api/compositions/:name/audio/files/:file/transcript` (HomeStudio#105): a recording's words with
 * times, from Parakeet through sherpa-onnx (Whisper for German), with the owner's edits on them (HomeStudio#73).
 * What Parakeet made is kept as it came, `audio/<file>.transcript.json`, out of the store's history; the
 * owner's corrections and retimes are kept apart in `words/<file>.json`, in the composition's history,
 * so undo takes them back. Times are seconds of the file; a clip plays a word at
 * `start + (t − mediaStart) / rate` of the composition.
 */
export interface Transcript {
  file: string;
  engine: "parakeet";
  model: string;
  /** The file's length. */
  seconds: number;
  /** In order. `id` is HyperFrames' (`w0`, `w1`…) and is kept through edits; `confidence` is null, since Parakeet gives none. */
  words: TranscriptWord[];
  /** Where the waveform is quiet for 0.2 s or more, against its own noise floor: the pauses. */
  silences: { start: number; end: number }[];
  /** Where it's quiet for 50 ms or more, the pauses among them: where a cut falls and a word's edge snaps (HomeStudio#73). */
  quiets: { start: number; end: number }[];
  madeAt: string;
  /** Lines Whisper made up over silence or laughter (two-new-shows#439), each with what Parakeet heard there instead ("" when nothing, so it was dropped). */
  madeUp?: { from: number; to: number; wrote: string; heard: string }[];
  /** Where the two models that heard it (comedy-pass 516: Whisper large-v3, kept, and Parakeet) heard different words: for Check the words to settle by sense. */
  disputes?: TranscriptDispute[];
  /** How many stretches where Parakeet's words were kept Whisper heard again on short windows (comedy-pass 522), how many took Whisper's words, and how many had no reading most windows agreed on (530). */
  reheard?: { stretches: number; took: number; undecided?: number };
  /** Stretches where someone spoke and no word came out, each heard again on the leveled sound (comedy-pass 516): what was put in (`heard`, "" when nothing) and the word that was stretched over it, if one was. */
  gaps?: { from: number; to: number; stretched?: string; heard: string }[];
  /**
   * The owner's edits that couldn't be found again after it was transcribed again: the word they were
   * on (as Parakeet first heard it, seconds of the file) and what was made of it. Kept until it's
   * transcribed again or they're let go (`DELETE …/transcript/lost`).
   */
  lost?: { text: string; start: number; end: number; edit: WordEdit }[];
}

/**
 * A span two models heard differently (comedy-pass 516). `split`: both heard words and they differ in more than filler; the
 * words kept are the first model's. `gap`: only the second heard words, for 0.6 s or more, and they were put in. `kept` are the
 * kept words' ids (`w<n>`), `readings` what each model heard (by model: `whisper`, `parakeet`; the kept model's first), seconds of the file.
 * Where Parakeet's words were kept and Whisper heard the stretch again on its own and heard words (522), it is a split whose kept
 * words are that hearing's, its readings `whisper again` first, then `parakeet`, then `whisper` (its first reading) where it had one.
 * It is heard on three windows of different padding, and taken only where most agree (530); where none has a majority, Parakeet's words
 * stay and each window's reading is beside them, `whisper again 1`, `whisper again 2`, `whisper again 3`.
 */
export interface TranscriptDispute {
  kind: "split" | "gap";
  from: number;
  to: number;
  kept: string[];
  readings: Record<string, string>;
}

export interface TranscriptWord {
  id: string;
  text: string;
  start: number;
  end: number;
  confidence: number | null;
  /** What Parakeet heard, when the owner corrected it. */
  heard?: string;
  /** Its edges were moved by the owner. */
  retimed?: boolean;
  /** Corrected by someone, not by a run (790): a run's check of the words leaves it as it is. */
  byHand?: true;
}

/**
 * The MCP tool `narration_brief` (HomeStudio#105): a composition's narration, for composing to it. Each
 * voice clip (a clip on a voice track) with its words in seconds of the composition (only those it
 * plays, after its trims), its sentences and its pauses. `anchored` lists what holds on to a word
 * (HomeStudio#106): `scene:<slot>`, `cue:<slot>/<id>`, `cue-end:<slot>/<id>` or `camera:<slot>/<id>`.
 */
export interface NarrationBrief {
  composition: string;
  voices: NarrationVoice[];
}

export interface NarrationVoice {
  clip: string;
  track: number;
  file: string;
  /** Where it plays in the composition, and from where in its file. */
  start: number;
  end: number;
  mediaStart: number;
  /** How many seconds of its file it plays in one, when not 1. */
  rate?: number;
  transcript: TranscriptState["state"];
  /** `id` is `<clip>:<word id>`, the clip its words are named by (`AudioClip.wordsOf`). */
  /** `heard` is what Parakeet heard when the owner corrected the word; `retimed` says the owner moved its edges (HomeStudio#73). */
  words: { id: string; text: string; start: number; end: number; confidence: number | null; heard?: string; retimed?: boolean; byHand?: true; anchored: string[] }[];
  /** Ended by a word ending in . ? ! or …; `words` are its first and last word's ids. */
  sentences: { text: string; start: number; end: number; words: [string, string] }[];
  /** The silences it plays, between the words either side (null at its edges). */
  pauses: { start: number; end: number; seconds: number; after: string | null; before: string | null }[];
  /** Where two models heard its words differently (comedy-pass 516): `kept` in its words' ids, times in the composition's seconds. */
  disputes?: TranscriptDispute[];
}

/** `GET /api/compositions/:name/audio/files/:file/peaks`: a file's waveform, its loudest sample (0..1) in each slice of a second. */
export interface AudioPeaks {
  file: string;
  seconds: number;
  perSecond: number;
  peaks: number[];
}

/** `POST /api/compositions/:name/audio/clips`: a file placed on a track (made if it's new) at `start`. */
export interface NewAudioClip {
  file: string;
  track: number;
  start: number;
  mediaStart?: number;
  duration?: number;
}

/** `PATCH /api/compositions/:name/audio/clips/:id`: a field left out stays as it is. */
export interface AudioClipEdit {
  track?: number;
  start?: number;
  duration?: number;
  mediaStart?: number;
  volume?: number;
  fadeIn?: number;
  fadeOut?: number;
}

/** `PATCH /api/compositions/:name/audio/tracks/:n`: a field left out stays as it is. */
export interface AudioTrackEdit {
  label?: string;
  volume?: number;
  muted?: boolean;
  solo?: boolean;
  voice?: boolean;
  duck?: boolean;
}

export interface NewComposition {
  /** Its folder's name: lowercase letters, digits and single dashes. */
  name: string;
  /** What it is in its project; stored. Left out, it is worked out when read. */
  role?: CompositionRole;
  shots: { producer: string; shot: string }[];
  /** The picture; the first shot's when unsaid. */
  width?: number;
  height?: number;
  /**
   * Where each mark pinned to a data-track event sits, in frames, by `<producer>/<shot>` then mark id.
   * The page that knows the shot's events sends it; a mark pinned to an event it doesn't place comes in hidden.
   */
  spans?: Record<string, Record<string, { from: number; to: number }>>;
  /** What it's called; its name when unsaid. */
  title?: string;
  /** "What is this video for?", answered when it's made. */
  about?: string;
  /** Its words' language, a BCP 47 tag; `en` when unsaid. */
  language?: string;
  /** The producer it is made under: one made with no shots keeps it as `<meta name="meta:producer">`, so it lists under it until its footage says. */
  producer?: string;
  /** The project it is made in, kept as its own (`meta:project`) whatever footage comes first; left out, its footage says. At most 100 characters. */
  project?: string;
  /** Free facts it is made with (`<meta name="meta:<key>">`): a cut's `source` and `unit` (330 R2). */
  meta?: Record<string, string>;
}

/** `PATCH /api/compositions/:name`: what the video is called, what it's for, its language and its meta, each left as it is when unsaid. `meta` is replaced whole. */
export interface CompositionAboutEdit {
  title?: string;
  about?: string;
  language?: string;
  meta?: Record<string, string>;
}

/** A clip's copy: its title and what it shows, for cards and the brief. Null where nothing says one. */
export interface ClipCopy {
  title: string | null;
  about: string | null;
}

/**
 * What a filmed shot did, in words (the MCP tool `shot_brief`, HomeStudio#83): a brief
 * as data for a compose agent. Read from the shot's manifest, data track and marks; times in seconds
 * of the shot, frames from 0, boxes `[x, y, width, height]` in the shot's pixels.
 */
export interface ShotBrief {
  producer: string;
  shot: string;
  recipe: string | null;
  /** The take it's a shot of, and its clip's name, when one run filmed several. */
  take: string | null;
  clip: string | null;
  copy: ClipCopy;
  fps: number;
  frames: number;
  seconds: number;
  width: number;
  height: number;
  /** Each action where it landed: its verb, its who (a vocabulary key), its words, and the region it acted on with its box then (on the last frame before that showed it, when the action took it off the screen). `event` is the id a mark pins to. */
  actions: { event: string; frame: number; at: number; do: string; who: string; words: string; region: string | null; box: [number, number, number, number] | null }[];
  beats: { event: string; name: string; frame: number; at: number }[];
  /**
   * Each camera action filmed into the picture (HomeStudio#98), on the frame it began, in words ("frame
   * Details, close"): the shot's camera already moved there, so a composition never stacks a zoom on it.
   */
  camera: { event: string; frame: number; at: number; do: string; who: string | null; size: CameraAction["size"] | null; words: string }[];
  /** Each region the data track records: the first and last frame it's in the picture, and on how many. */
  regions: { name: string; from: number; to: number; frames: number }[];
  /** The marks people pinned, placed: `on` is the words of the event it's pinned to (its id when the shot doesn't say), `from`/`to` null when the shot lacks that event. */
  marks: { id: string; kind: MarkKind; text: string; target: string | null; on: string | null; from: number | null; to: number | null }[];
}

/**
 * One line of a composition's Script (T3.1): something said, done or marked, in seconds of the
 * composition. A scene's moments come from its shot's brief, placed as `start + (clipSecond − head) / rate`
 * and kept only while that falls inside the scene; a scene playing another composition shows that one's,
 * shifted. `id` stays the same across a refilm: `<slot>/action:<verb>:<who>#n` for an action (as a mark
 * pins to one, ADR 0004), `<slot>/beat:<name>#n` and `<slot>/mark:<id>` for a beat and a mark, a sentence's
 * first word (`<clip>:w<n>`) and a comment's id.
 */
export interface ScriptMoment {
  id: string;
  at: number;
  /** Sentences, marks over a range, and comments have one. */
  end?: number;
  kind: "sentence" | "action" | "beat" | "mark" | "comment" | "step";
  /** The scene it falls in: the innermost, when scenes hold scenes. */
  slot: string;
  /** The scene slots from the top level down to the innermost it falls in; its last is `slot`. */
  path: string[];
  /** Where it comes from: an audio track's clip (a sentence of a voice, a beat of music), the scene's footage, a mark, a comment. */
  source: MomentSource;
  /** "Click the Details button", the sentence's words, the beat's name, the mark's note, the comment's words. */
  text: string;
  /** Where it comes from: the shot and its second, a sentence's first and last word (`<clip>:w<n>`), the comment. */
  ref: { shot?: string; clipSecond?: number; words?: [string, string]; comment?: string };
  /** The ids of the lines it covers (`GET …/script/lines`): a sentence's word ids, an action's or step's line id. */
  lines?: string[];
}

/**
 * One timed piece of text on a file (ticket 565): a heard word, a recorded action, a sound, a step. Times are the file's own seconds.
 * `id` is unique on the file (`w12`, `a3`, `s7`, `st2`); `file` is a library ref `<folder>/<file>` or a shot ref `<producer>/<shot>`.
 */
export interface Line {
  id: string;
  file: string;
  start: number;
  end: number;
  kind: "word" | "action" | "sound" | "step";
  /** The word; "Click Annotation"; "laughter"; the step's title. */
  text: string;
  /** The speaker, or the actor of an action (`page`). */
  who?: string;
  /** Kind-specific: `{peak}` of a sound, `{do, region}` of an action, `{heard}` of a corrected word. */
  data?: Record<string, unknown>;
}

export type LineKind = Line["kind"];

/**
 * `GET /api/lines?file=&kinds=&from=&to=` and `GET /api/compositions/:name/script/lines?kinds=`: lines in order of `start`. On a composition,
 * each line is also placed (`at`, `until` in the composition's seconds) in the scene `slot` (`path` from the top) it falls in.
 * `note` says why a file has none ("has neither a voice nor recorded actions").
 */
export interface LinesAnswer {
  file?: string;
  lines: (Line & { at?: number; until?: number; slot?: string; path?: string[] })[];
  note?: string;
}

/** A filmed take in a project's Footage: the composition and slot that plays it, its shot, and whether its clip is on disk. */
export interface ProjectTake {
  composition: string;
  slot: string;
  shot: string;
  present: boolean;
}

/** Where a Script moment comes from: `track` is the audio track's id (`track-a1`) and `clip` its clip's. */
export type MomentSource = { kind: "audio"; track: string; clip: string } | { kind: "footage" } | { kind: "mark" } | { kind: "comment" };

/** `GET /api/compositions/:name/script` and the MCP tool `script` (T3.1): the composition's moments, sorted by `at`. Comments are its open ones. */
export interface Script {
  composition: string;
  seconds: number;
  moments: ScriptMoment[];
}

/**
 * `PUT /api/compositions/:name/scenes/:slot/camera`: a scene's camera track applied after, whole
 * (HomeStudio#98). Each action, `t` in seconds of the scene, becomes a `data-camera` zoom cue lasting
 * until the next one or the scene's end: `frame` a `who` (a region, regions joined with +, or all) at
 * a shot size, or `wide`. An empty list takes the track away.
 */
export interface SetCamera {
  actions: CameraAction[];
}

/** `PUT /api/compositions/:name/scenes/:slot/copy`: a scene's own copy over its shot's; a null or empty one goes back to the shot's, one left out stays. */
export interface ClipCopyEdit {
  title?: string | null;
  about?: string | null;
}

/**
 * A recording in the library (HomeStudio#112, ADR 0005): footage made outside HomeStudio, kept once in the
 * store's `library/<folder>/` (or linked where it is, `linked`), and referred to by compositions as
 * `refs/library/<folder>/<file>`. It belongs to no producer. One with a voice is transcribed when it comes in.
 */
export interface Recording {
  /** `<folder>/<file>`: its name in the library, what the library routes and `add_recording` call it by. */
  path: string;
  folder: string;
  file: string;
  kind: "video" | "audio" | "image";
  /** How long it plays; null for a picture. */
  seconds: number | null;
  width: number | null;
  height: number | null;
  /** Bytes. */
  size: number;
  /** It has sound, so it is transcribed. */
  voice: boolean;
  /** Its words: queued, being heard, done (`GET …/transcript`) or failed. */
  transcript: TranscriptState;
  /** What its prep did and is doing; null, or unsaid, until the library fills it (ticket 158). */
  prep?: RecordingPrep | null;
  /** Where the original is, when the library points at it instead of holding it. */
  linked: string | null;
  /** A linked recording whose original is gone. */
  missing: boolean;
  /** What a composition's files call it: `refs/library/<folder>/<file>`. */
  ref: string;
  /** Where its thumbnail is served, when it has a picture. */
  thumbnail: string | null;
  addedAt: string;
}

export interface LibraryFolder {
  name: string;
  recordings: Recording[];
  /** Its project as set (gig-stress-test 347); null or unsaid when it names none, and its own name is its project. */
  project?: string | null;
  /** What last set its prep binding or project (352); unsaid when nothing has, or before this was kept. */
  madeBy?: MadeBy;
}

/** `GET /api/library?q=`: the folders and their recordings, those whose folder or file name holds `q` when it's given. */
export interface LibraryListing {
  folders: LibraryFolder[];
}

/** `GET /api/projects/:name/recordings`: the recordings a project holds (its folders' and its picks) whose file is there, in the library's order. Known without reading any, so also while the library is first read. */
export interface ProjectRecordings {
  recordings: Pick<Recording, "path" | "kind">[];
}

/** `GET /api/library-reading`: how far the engine's first read of the library after it starts is; null once everything is read. `total` is null until the recordings are counted. */
export interface LibraryReading {
  reading: { done: number; total: number | null } | null;
}

/** `POST /api/library/recordings/from-path`: a file on the engine's machine, moved into the library, or linked where it is. */
export interface BringIn {
  path: string;
  /** The folder it goes in; `inbox` when unsaid. */
  folder?: string;
  /** Point at the file where it is instead of moving it (footage on another disk). */
  link?: boolean;
  /** Its name in the folder; its own unless said. */
  name?: string;
}

/** `POST /api/library/folders/from-path`: every media file in a directory on the engine's machine, linked where it is into one library folder. */
export interface BringFolder {
  path: string;
  /** The folder they go in; the directory's own name when unsaid. */
  folder?: string;
  /** Take the directories inside it too (their files all go in the one folder); only its own files when unsaid. */
  recursive?: boolean;
}

/** What `GET /api/library/browse` lists: a folder's sub-folders (no path: where footage usually is). `parent` null at the top; '' goes back to that start list. */
export interface FolderBrowse {
  path: string;
  parent: string | null;
  entries: { name: string; path: string }[];
  videos?: { name: string; seconds: number | null }[];
  platform?: string;
}

/** What `POST /api/library/folders/from-path` did, each file by its path inside the directory. */
export interface FolderBrought {
  /** The library folder they went in. */
  folder: string;
  added: Recording[];
  /** Left out as byte for byte a copy of `of`: another file of the directory that was added, or a recording linked into the folder already. */
  duplicates: { file: string; of: string }[];
  /** Left out, with why: not media, unreadable, no picture, or macOS holding it behind a privacy prompt. */
  refused: { file: string; why: string }[];
}

/** What the owner's own file window brought in (`POST /api/library/pick-files`): what they picked, linked where it is. */
export interface FilesPicked {
  /** False where no window can open: the page offers the browser's picker, which copies. */
  window: boolean;
  added: Recording[];
  refused: { file: string; why: string }[];
}

/** `PATCH /api/library/recordings/:folder/:file`: renamed in its folder, moved to another, or both. A recording a composition plays stays where it is. */
export interface RecordingMove {
  name?: string;
  folder?: string;
}

/** `POST /api/compositions/:name/recordings`: a recording put on the composition by reference, as a scene at the end; one with a voice puts its voice on a voice track with its words. */
export interface NewRecordingScene extends Within {
  /** `<folder>/<file>`, from `library`. */
  recording: string;
  /** Only this slice of the recording, for a scene that plays from `from` for `to - from` seconds of it, with its voice over the same slice (prep-recipes#164). The whole recording when left out. */
  span?: RecordingSpan;
  /** What the scene's slot is called: slugged and made unique among the composition's slots, so a bit's scene is named for its bit (prep-recipes#164). The recording's file name when left out. */
  slot?: string;
}

/**
 * The same route with a list and a place (editor-by-hand 828): library recordings, whole or a part of each, put in one after
 * another as one change, all or none. Without a place they go at the end of the main row.
 * - On the main row, `before` or `after` one of its clips; what follows moves up.
 * - In a row above, with `start` (seconds of the composition): in `row`, 1 to 3, or the lowest with room for them all.
 * - In a sound row, with `start` and `track`: only their sound, linked to no clip; refused (409) when another sound is there.
 *
 * A clip's sound goes under it on the first voice track, linked to it. One that is sound alone goes in a sound row only.
 * A photo is a clip of 5 seconds without sound that can be made as long as you like: no `span`, and never in a sound row.
 */
export interface AddRecordings {
  recordings: AddedRecording[];
  before?: string;
  after?: string;
  start?: number;
  row?: number;
  track?: number;
}

/** One recording of an `AddRecordings`. Its names are used as asked, refused (409) when taken, free ones when left out. */
export interface AddedRecording {
  /** `<folder>/<file>`, from `library`. */
  recording: string;
  span?: RecordingSpan;
  /** What its clip is called; unread in a sound row, where it has none. */
  as?: string;
  /** What its sound is called; unread for one without sound. */
  sound?: string;
}

/** A slice of a recording, in the recording's own seconds. */
export interface RecordingSpan {
  from: number;
  to: number;
}

/**
 * `POST /api/library/recordings/:folder/:file/bits` (prep-recipes#164): a new composition made of a recording's segments,
 * each one a scene by reference at its edges, in order, with the recording's voice under them. An existing composition is never touched.
 */
export interface CutBits {
  /** The new composition's name: lowercase letters, digits and single dashes. A name that is taken is a 409. */
  name: string;
  /** The segments track to cut; the one a `sections` step made when left out. */
  track?: string;
  /** Cut only these segments (their ids in the track), in time order; every segment when neither this nor `query` is given. */
  segments?: string[];
  /** Cut only the segments a saved query's spans name (the spans' `ids`), such as a scored one filtered to the best. */
  query?: string;
  /** A saved query that scores the segments (a `score` query over the track): each scene's answer carries its scores and rank. */
  score?: string;
  /** With one segment: cut this span of the recording instead of the segment's own edges (a unit inside a segment ends where it ends, gig-stress-test 338). */
  span?: RecordingSpan;
  /** Its title, as the studio shows it. */
  title?: string;
  /** Cut from the words or segments even where the prep says they are stale, queued or running. */
  stale?: boolean;
  /** Dress the cut in a brand kit's look as it is made (prep-recipes#178): its title is the one bit's title when one bit is cut, else the composition's. */
  look?: ApplyLook;
  /** The run and item cutting it, for its `meta:source` (330 R2), which names the recording and the span cut either way. */
  source?: { run?: string; item?: string; restored?: true; dropped?: string };
  /** What it holds, for its `meta:unit`: why it was picked and its marks, as the picking step gave them. */
  unit?: CutUnit;
}

/** One scene of a bits composition: the segment it plays and why it might be picked. */
export interface CutBit {
  slot: string;
  segment: string;
  title: string | null;
  tags: string[];
  /** The recording's own seconds it plays, from and to. */
  from: number;
  to: number;
  /** Its length. */
  seconds: number;
  /** Where it starts in the composition, seconds. */
  at: number;
  /** What `score` gave it (z-scores within the recording by measure) and its rank, when a score query was named. */
  scores?: Record<string, number>;
  rank?: number;
}

export interface CutBitsAnswer {
  composition: string;
  recording: string;
  track: string;
  bits: CutBit[];
  /** The composition's length. */
  seconds: number;
  /** Segments left out because they are shorter than a frame, with their ids. */
  skipped: string[];
  /** The score query used, if any. */
  scoredBy: string | null;
  /** The steps the prep said were stale, queued or running, when `stale` cut over them. */
  staleSteps: { id: string; state: string }[];
  /** Whether the recording's voice is on a voice track under the scenes. */
  voice: boolean;
  /** The look it was dressed in, when `look` was asked: a change of its own after the cut's, so the first Undo takes the look off. */
  look?: AppliedLook;
}

/**
 * A brand kit (prep-recipes#178): what a show or channel looks like, as values the store keeps
 * (`<store>/brands/<id>.json`, beside the formulas): its name and tagline, its colours, its fonts and a
 * picture (a logo or a poster, kept beside it). A look is made from one; nothing in code names a brand.
 */
export interface BrandKit {
  /** Its name made a file name: lowercase letters, digits and single dashes. */
  id: string;
  /** The show's or channel's name, as written: what a title card and an end card show. */
  name: string;
  /** A line under the name ("live every Thursday"); absent when it has none. */
  tagline?: string;
  colours: BrandColours;
  fonts: BrandFonts;
  /** A call to action an end card says when the look is given none ("tickets: link in bio"). */
  call?: string;
  /** Its picture's file name in the store's `brands/` folder, put with `PUT /api/brands/:id/picture`; absent until one is. */
  picture?: string;
  /** Its own designed end card's file name in `brands/` (`<id>.endcard.html`), put with `PUT /api/brands/:id/endcard`; a look uses it in place of the stock card. */
  endCard?: string;
  /** When it was last written, ISO. */
  savedAt: string;
  /** What last wrote it (352); unsaid for a kit written before this was kept. */
  madeBy?: MadeBy;
}

/** A brand's colours, each a hex colour (`#rgb`, `#rrggbb` or with alpha). */
export interface BrandColours {
  /** The ground a card is laid on, and where its gradient goes (`backgroundTo`, the ground alone when absent). */
  background: string;
  backgroundTo?: string;
  /** The display lettering: the name on a card, the title over the cut, a word lit in the captions. */
  title: string;
  /** The display lettering's offset shadow, and the ground of a tag. */
  shadow: string;
  /** Plain words: a tagline, the captions, a name on a tag. */
  text: string;
}

/** A brand's fonts, by family name: any Google Fonts family, which the renderer fetches by its name. */
export interface BrandFonts {
  /** The name, the titles, the captions. */
  display: string;
  /** A tagline and a call to action; the display font when absent. */
  text?: string;
}

/** `PUT /api/brands/:id`: a brand kit written whole, made or replaced. */
export interface SaveBrandKit {
  name: string;
  tagline?: string;
  colours: BrandColours;
  fonts: BrandFonts;
  call?: string;
  /** Write over a kit there is by this id. An agent's call is refused without it (409); the owner's page always may. What the kit had goes to the store's `.trash/brands/`. */
  replace?: boolean;
}

export interface BrandKitList {
  brands: BrandKit[];
}

/**
 * How a composition's captions are dressed (prep-recipes#178), on its caption host as `data-caption-style`:
 * the rail's font, colours and size, and the word being said lit, each word staying lit once it is said.
 * The rail's place and grouping stay the rail's.
 */
export interface CaptionStyle {
  /** A font family (any Google Fonts family the renderer fetches by name). */
  font?: string;
  /** The words' colour, and a said word's (`lit`): hex colours. */
  colour?: string;
  lit?: string;
  /** An offset shadow under the letters, a hex colour; none when absent. */
  shadow?: string;
  /** The box behind a line, a hex colour; no box at all when `false`, the rail's own when absent. */
  box?: string | false;
  /** Written in capitals. */
  upper?: boolean;
  /** Only the word being said lit: each goes back to `colour` as the next is said; every said word stays lit when absent. */
  now?: boolean;
  /** The rail's size times this, 0.5–2; 1 when absent. */
  scale?: number;
}

/**
 * `POST /api/compositions/:name/look`: a brand's look put on a composition, as one change Undo takes back
 * whole: an opening title card, the captions dressed in the brand, a tag over the first footage scene with
 * the bit's title and the performer's name, and an end card. Applied again, it dresses the same parts anew.
 */
export interface ApplyLook {
  /** The brand kit's id. */
  brand: string;
  /** The bit's title; the composition's title when absent, unless that is only its name. */
  title?: string;
  /** Who is on screen, as written: never guessed, so the tag says only the brand's name when absent. */
  performer?: string;
  /** The end card's call to action; the brand's own when absent, none when neither says one. */
  call?: string;
  /** How long the title card and the end card play, seconds. */
  titleSeconds?: number;
  endSeconds?: number;
  /** False puts on neither card and moves nothing, for a composition with title and end cards of its own: the captions, the cue captions and the tag only. True when absent. */
  cards?: boolean;
}

export interface AppliedLook {
  brand: { id: string; name: string };
  /** The slots the look's parts are: its title card, its end card (null without cards), and the tag over the first footage scene (null where there was no footage scene). */
  title: string | null;
  end: string | null;
  tag: string | null;
  /** Whether the caption rail (the words of the voice) was dressed: false for a composition with no rail yet. Cue captions take the brand's fonts and colours either way. */
  captions: boolean;
  /** Whether the voice and every other sound were moved later by the new title card's length, to stay with the picture. */
  shifted: number;
  composition: CompositionDetail;
}

/** What a workflow item carries between nodes (HomeStudio workflows map, ticket 247). `stills` and `shots` are for the carousel and film nodes (254, 269); `cut` is a range of a source composition, `{ id, data: { source } }` (349). */
export type ValueKind = "recording" | "tracks" | "bit" | "offsets" | "composition" | "cut" | "approved" | "render" | "stills" | "shots" | "text" | "brand" | "words";

/** One input or output of a node: a list output into a single input fans out, one item each. */
export interface NodePort {
  name: string;
  kind: ValueKind;
  list?: true;
  /** A take a step may leave unwired: it is read only when its `from` names it. */
  optional?: true;
  description: string;
}

/** Who does a node's work: HomeStudio (native), Claude from a prompt the owner edits (prompt), the owner at a stop (gate), or files made (output). */
export type NodeKind = "native" | "prompt" | "gate" | "output";

/**
 * What a step says it made, so a run shows its result by that and not by the step's name: `words` (the voice's words), `who` (who said each),
 * `shots` (the shots planned), `camera` (the camera's follows), `cuts` (cuts of a source), `render` (a video; a draft when its `quality` is draft),
 * `tracks` (what was read from a recording, for the timeline), `sync-review` (a review of how sure the sync was). A step that says none shows its values only.
 */
export type ShowsAs = "words" | "who" | "shots" | "camera" | "cuts" | "render" | "tracks" | "sync-review";

/** A node as `GET /api/nodes` lists it: what the palette and Claude read, without the functions that run it. */
export interface WorkflowNode {
  /** `cut-bits`; a prep module's manifest id (`words.parakeet`). */
  id: string;
  /** What the screens call it: plain words, the id staying what saved workflows say (`cut-bits` is Mark cuts). */
  name: string;
  /** One plain sentence of twelve words or fewer, no ticket numbers or model names: what a step card shows; `about` is the long text behind More. */
  summary: string;
  /** Where in a piece of work it belongs: a prep module is `read`. */
  stage: "bring-in" | "read" | "find" | "review" | "dress" | "export" | "glue";
  /** Joins the cache key. */
  version: string;
  about: string;
  takes: NodePort[];
  makes: NodePort[];
  /** A JSON Schema object with defaults and descriptions: the prep-module.json shape. */
  params: Record<string, unknown>;
  lane: "instant" | "analyser" | "agent" | "renderer" | "film" | "none";
  /** The MCP tool on its route that does it; null where nothing runs it alone (review, a prep module inside a recipe, the Claude node). */
  tool: string | null;
  /** Whether what it makes is kept by what it read. */
  cache: boolean;
  /** What it makes, in the words a run's screens draw by (`words` shows the words on the timeline); unsaid: the run shows its values only. */
  shows?: ShowsAs;
  /** The palette's group (a verb): null for the Workflow node, which the Workflows tab lists. */
  family: "source" | "analyse" | "choose" | "make" | "shape" | "gate" | "out" | null;
  /** What the palette groups and badges by (the family is the verb, kept for old workflows): null for the Workflow node, which the Workflows tab lists. */
  kind: NodeKind | null;
  /** Left off the palette's Steps list (494) but kept here and in the registry: it still runs and a saved workflow that names it still loads (glue the run adds, an old name, a prep part). */
  hidden?: boolean;
  /** A prep recipe's own part (`words.parakeet`), not a step to pick: a Prep workflow lists it (500, 501). */
  prepPart?: boolean;
  /** Old step ids that resolve to this step (560): a saved workflow or run naming one still checks, plans and runs through this step. */
  was?: string[];
  /** What it needs of the machine and the recording's tracks (561). */
  needs?: StepNeeds;
  /** Where the step came from (644): `"configuration"` for a file in `<configuration>/steps/`, `"built-in"` (or omitted) otherwise. */
  from?: "built-in" | "configuration";
  /** Whether this machine can run it, filled by the engine on `GET /api/nodes`: `why` is the plain reason it can't. */
  runs?: { ok: true } | { ok: false; why: string };
  /** The tracks of `needs.tracks` this machine can't make (no prep module for them runs here), so the step goes on `needs.without`. */
  lacks?: string[];
}

/** What a step needs of the machine and of the tracks a recording has (561): the engine says from it, before a run, whether this machine can run it. */
export interface StepNeeds {
  /** The systems it runs on; unsaid: any. */
  os?: ("darwin" | "linux" | "win32")[];
  /** Any one of these must be here: "metal", "cuda" or "directml"; unsaid: the CPU is enough. */
  gpu?: ("metal" | "cuda" | "directml")[];
  /** Programs on PATH (`swift`, `uv`). */
  programs?: string[];
  /** Models it asks for, in words, for the reason shown when it can't run. */
  models?: string[];
  /** Tracks of the recording it reads (`people`, `speaking`, `audio-events`, `pose`); a missing one never makes the step unavailable, `without` says what it does instead. */
  tracks?: string[];
  /** What the step does when a track of `tracks` is missing (`centre framing`, `skips with a note`). */
  without?: string;
  /** The tracks are read only when the step has this param (Pick moments: `curve`): a step without it has nothing to go without. */
  ifParam?: string;
}

/** `GET /api/nodes`. */
export interface NodesAnswer {
  nodes: WorkflowNode[];
}

/** One value a workflow item carries: a recording's `<folder>/<file>`, a composition's name, a bit's segment id; `data` is what the next node needs of where it came from. */
export interface WorkflowValue {
  kind: ValueKind;
  id: string;
  data?: Record<string, unknown>;
}
/** A node's inputs or outputs, by port: one value, or a list. */
export type WorkflowValues = Record<string, WorkflowValue | WorkflowValue[]>;

/** One step of a workflow (an entry of its `nodes`): a node of the registry, where each of its inputs comes from, and its params. */
export interface WorkflowStep {
  /** The step's own id in the workflow, unique in it: `cut`. */
  id: string;
  /** The registry node it runs: `cut-bits`. */
  node: string;
  /** Input port ← `<step id>.<output port>` of a step above it, or a run input's name; a port left out reads the run input of its own name. Several sources (a list) feed one list port, which collects them. */
  from?: Record<string, string | string[]>;
  params?: Record<string, unknown>;
}

/** The six kinds of job a workflow is filed under, in the order the Workflows page lists them (493). */
export const WORKFLOW_TAGS = ["prep", "line-up", "find-moments", "finish", "publish", "check"] as const;
export type WorkflowTag = (typeof WORKFLOW_TAGS)[number];

/** `workflows/<id>.json` in the store (HomeStudio workflows map, ticket 248): steps in run order, each reading only from those above it. */
export interface Workflow {
  id: string;
  name: string;
  /** One line in plain words, shown on the workflow's card (493); `about` is the long text that opens under it. */
  summary?: string;
  /** What kind of job it is (493): the page and a recording's Run list group by it. Unsaid for the owner's own, which sit under "Yours". */
  tag?: WorkflowTag;
  about?: string;
  nodes: WorkflowStep[];
  /** The open inputs a run binds: `{ recording: "recording" }`. */
  inputs?: Record<string, ValueKind>;
  /** Where the page draws each step; only the page writes it. */
  layout?: Record<string, { x: number; y: number }>;
  /** True in the list and a read for a workflow that ships with the engine and is not saved in the store; saving one under its id makes the owner's own copy, which wins. */
  builtin?: true;
  /** Where it came from (645): `"configuration"` for one saved inside a configuration folder, which travels with it and lists beside starting workflows without a built-in wall. */
  from?: "built-in" | "configuration";
  /** What last saved it (352); unsaid for a built-in, and for one saved before this was kept. */
  madeBy?: MadeBy;
  /** The workflow it was first saved as a copy of, and that one's hash then (352): a built-in's Edit a copy. Kept by later saves. */
  copiedFrom?: { id: string; workflowHash: string };
  /**
   * The ways to run it (steps-and-workflows 495), one picked at Run (`preset` on the request): each its own steps and inputs in
   * place of these, or, with no `nodes`, these. Unsaid, a run runs these. Find moments holds Stand-up, Talk and Every moment.
   */
  presets?: WorkflowPreset[];
  /** What the author says of each question of the run form, by the run input it asks (579): the label, example and help that replace the ones the step's own definition gives. */
  form?: Record<string, { label?: string; example?: string; help?: string }>;
  /** The id of the preset the run form opens on (579), a built-in one or the user's. */
  defaultPreset?: string;
  /** Left off the lists a person picks from (495): it still loads, plans and runs by its id (an old id kept for runs and workflows that name it). */
  hidden?: true;
  /** Set only on a Prep workflow (steps-and-workflows 500): a prep recipe the engine draws as a workflow on every read, never stored. `recipe` is the recipe's id (a Run runs it through the `prep` step), `implicit` the steps the planner added, `errors` the plan's own problems. */
  prep?: { recipe: string; implicit: string[]; errors: string[]; variations?: PrepVariation[] };
}

/** One variation of the one Prep (537): the recipe it runs and the steps of it that are switched on; the others of the drawing are greyed. `own` is a recipe of the owner's store. */
export interface PrepVariation {
  id: string;
  name: string;
  recipe: string;
  steps: string[];
  own?: true;
}

/** One way to run a workflow (495): a name to pick at Run, and its own steps and inputs, or the workflow's when it has no `nodes`. */
export interface WorkflowPreset {
  /** `stand-up`: lower case, digits and dashes. */
  id: string;
  name: string;
  /** One line in plain words: what it finds. */
  summary?: string;
  nodes?: WorkflowStep[];
  inputs?: Record<string, ValueKind>;
  /** What the author says of the questions this preset's own inputs ask (553), as the workflow's `form` does for its own. */
  form?: Record<string, { label?: string; example?: string; help?: string }>;
}

/** One question of a workflow's run form (579), worked out from the workflow: an open input, or a setting left open to the run. */
export interface FormQuestion {
  /** The run input it binds. */
  id: string;
  /** The id of the first step that reads it. */
  step: string;
  label: string;
  example?: string;
  help?: string;
  kind: ValueKind;
  /** False when only optional takes read it: the run goes without it. */
  required: boolean;
  /** The step setting's own default, for an open param. */
  default?: unknown;
}

/** A way to run a workflow as saved answers (579): `built-in` ones are the workflow's `presets` (their steps, no answers), `you` ones are saved in the store, answers on top of a built-in's steps (`steps`) or the bare workflow. */
export interface RunPreset {
  id: string;
  name: string;
  summary?: string;
  answers: WorkflowValues;
  by: "built-in" | "you";
  /** The built-in preset whose steps the answers sit on. */
  steps?: string;
}

/** `GET /api/workflows/:id/form`: the questions of the preset picked, the presets the workflow has (yours first) and the one picked. */
export interface WorkflowForm {
  questions: FormQuestion[];
  presets: RunPreset[];
  preset: string | null;
  /** Why a run of that preset would be refused for want of an AI agent, by the rule that refuses it; null when it can run (755). */
  agent: string | null;
}

/** `POST /api/workflows/:id/presets`. */
export interface SaveRunPresetRequest {
  name: string;
  answers: WorkflowValues;
  /** The built-in preset these answers sit on. */
  steps?: string;
  /** Where to save it (645): `"store"` (default) or `"configuration"`. */
  where?: "store" | "configuration";
}

/** The workflow as its preset `preset` runs it: that preset's steps and inputs in place of its own, with no presets left. Unsaid, the workflow; null for a preset it hasn't. */
export function withPreset(workflow: Workflow, preset?: string | null): Workflow | null {
  if (!preset) return workflow;
  const p = workflow.presets?.find((x) => x.id === preset);
  if (!p) return null;
  const { presets: _presets, defaultPreset: _default, ...rest } = workflow;
  const form = { ...workflow.form, ...p.form };
  return { ...rest, nodes: p.nodes ?? workflow.nodes, inputs: p.inputs ?? workflow.inputs, ...(Object.keys(form).length ? { form } : {}) };
}

export type WorkflowItemState = "planned" | "queued" | "running" | "parked" | "done" | "cached" | "failed" | "skipped";

/** One step run over one value: the comedian set's prep is one item, its cut-bits one per bit. */
export interface WorkflowItem {
  /** `<step>@<key>`. */
  id: string;
  /** The workflow's step id. */
  node: string;
  /** The item whose list this one was fanned out of; null for one that wasn't. */
  parent: string | null;
  /** Its lineage, stable across reruns: `run` for the run's own, `bit:<segment id>` for a bit's, deeper ones joined by `/`. */
  key: string;
  state: WorkflowItemState;
  parked?: "review" | "capped" | "producer";
  /** The lane jobs its tool answered, while queued or running and after. */
  jobs?: string[];
  inputs: WorkflowValues;
  inputHash?: string;
  cacheKey?: string;
  /** Its node's version when it ran (352); with the step's node, what `MadeBy.node` names. */
  nodeVersion?: string;
  /** The sha256 of the prompt it asked Claude with, resolved (352); unsaid for a node that asks none. */
  promptHash?: string;
  outputs?: WorkflowValues;
  /** The ids of the sibling items a collecting step left out because they failed or made nothing (286). */
  leftOut?: string[];
  error?: string;
  /** When it started: when its job left the queue, or its call or Claude turn began; a cached item's is when the cache answered. */
  startedAt?: string;
  endedAt?: string;
  /** What a node that asks Claude itself asked and was answered (inspects-runs 447), each turn in order; a cached item keeps the turns that made it. Unsaid for a node that asks none, and for a run made before this was kept. */
  asked?: WorkflowAsk[];
}

/** One Claude turn a workflow item took (inspects-runs 447): the prompt as sent, and the answer or why the turn failed. */
export interface WorkflowAsk {
  prompt: string;
  /** Claude's structured answer, as it came. */
  answer?: unknown;
  error?: string;
  startedAt: string;
  endedAt: string;
}

/** How a run got its project (ADR 0010): the request named it (`asked`), or the first of its inputs that has one (`inputs`). Unsaid when it has none. */
export type RunProjectSource = "asked" | "inputs";

export type WorkflowRunState = "running" | "parked" | "done" | "failed" | "cancelled";

/** `workflow-runs/<id>.json`, written on every item change. */
export interface WorkflowRun {
  id: string;
  workflow: string;
  /** The sha256 of the workflow as it was when Run was pressed; `nodes` are its steps then, which the run keeps to. */
  workflowHash: string;
  /** The workflow's preset it ran as (495), when Run picked one: `nodes` are that preset's steps. */
  preset?: string;
  nodes: WorkflowStep[];
  input: WorkflowValues;
  /** Per step id: params for this run only. */
  overrides: Record<string, Record<string, unknown>>;
  /** Claude calls: an agent item takes one when it queues, and parks `capped` at the cap. */
  claude: { cap: number; used: number };
  state: WorkflowRunState;
  /** A step id when the run starts from the middle: that step's inputs are the run's, by port name. */
  startedFrom?: string;
  /** What steps of it go without on this machine when it started (706), each in a sentence. */
  notes?: string[];
  items: WorkflowItem[];
  /** Who pressed Run (352): a person, Claude by `run_workflow`, a folder's arrival (the engine); unsaid for a run made before this was kept. */
  madeBy?: MadeBy;
  /** The project that started it (ADR 0010, 482), kept when Run was pressed; null is Loose. Unsaid for a run made before this was kept: it is worked out on read from its inputs. */
  project?: string | null;
  projectFrom?: RunProjectSource;
  startedAt: string;
  endedAt?: string;
}

/** What `run_status` answers by default (462): where the run is in a few hundred bytes. The whole run is `GET /api/workflow-runs/:run`, or `item` with `detail: "full"` for one item. */
export interface WorkflowRunBrief {
  id: string;
  workflow: string;
  state: WorkflowRunState;
  counts: Partial<Record<WorkflowItemState, number>>;
  claude: { cap: number; used: number };
  /** Pass this back as `since` to hear only what changes after it. */
  at: string;
  /** Items that started or ended after `since`; unsaid when `since` wasn't given. */
  changed?: { id: string; state: WorkflowItemState; error?: string }[];
  failed: { id: string; error?: string }[];
  running: { id: string; progress?: { percent?: number; phase?: string } }[];
  parked: { id: string; why?: string }[];
  /** True when `wait_seconds` ran out with nothing changed. */
  unchanged?: boolean;
}

/** A run in a word: what the `workflow` event says. */
export interface WorkflowRunSummary {
  id: string;
  workflow: string;
  /** The preset it ran as (495), when one was picked. */
  preset?: string;
  state: WorkflowRunState;
  counts: Partial<Record<WorkflowItemState, number>>;
  /** Said while a step before a Review is still working: more clips may come to wait on the owner (`stillFinding`). */
  finding?: true;
  claude: { cap: number; used: number };
}

/** Whether a step before one of the run's Reviews is queued or running, so more may still come to wait on the owner; a render after a yes is not that. */
export function stillFinding(run: Pick<WorkflowRun, "nodes" | "items">): boolean {
  const before = new Set<string>();
  const add = (id: string) => {
    for (const from of Object.values(run.nodes.find((n) => n.id === id)?.from ?? {}).flat()) {
      const feeder = from.split(".")[0]!;
      if (!before.has(feeder)) add((before.add(feeder), feeder));
    }
  };
  for (const n of run.nodes) if (n.node === "review") add(n.id);
  return run.items.some((i) => (i.state === "queued" || i.state === "running") && before.has(i.node));
}

/** `GET /api/workflow-runs`: a run as the list tells it, with what waits on the owner: each parked Review item and the composition it asks about. */
export interface WorkflowRunListing extends WorkflowRunSummary {
  startedAt: string;
  endedAt?: string;
  /** Who pressed Run (inspects-runs 448): unsaid for a run made before this was kept. */
  madeBy?: MadeBy;
  /** The run's project, null for Loose (482); always answered. `projectFrom` is unsaid when it has none. */
  project: string | null;
  projectFrom?: RunProjectSource;
  /** The run's input in a few words for the Runs list: the recordings' or compositions' names, "" when it has none. */
  inputLabel: string;
  /** What it ran on, as a short key: the same for two runs of the same recordings (and stretch of one), whatever else they were asked. Without a recording, the same only when the whole input is. */
  ranOn: string;
  /** The items parked on a Review (or capped, or a producer): what the run waits on the owner for. */
  parked: number;
  /** The compositions waiting on a Review, each with the item that Continue takes. */
  waiting: { item: string; composition: string; cut?: string }[];
}

/** `POST /api/workflows/:id/plan` and `/run`. */
export interface WorkflowRunRequest {
  /** One of the workflow's `presets` by id (495): the run runs its steps. Unsaid, the workflow's own. */
  preset?: string;
  input?: WorkflowValues;
  overrides?: Record<string, Record<string, unknown>>;
  startFrom?: string;
  /** The project Run was pressed in (482): a name a project has, or null for none (Loose). Unsaid, the first input that has a project gives it. */
  project?: string | null;
}

/** Try on one clip (581): the most seconds of a recording a try runs on. */
export const TRY_MOST_SECONDS = 60;

/** A try's stretch (581): a recording and the seconds of it the run reads, in the file's own seconds. */
export interface RunStretch {
  recording: string;
  from: number;
  to: number;
}

/**
 * The stretch a run is a try on (581): the first recording among its inputs sent with `data.from` and `data.to`; null for a whole run.
 * Its steps read only the words and segments inside it, its cuts are kept on the run (never the source's), and nothing is dressed,
 * reviewed or exported. The engine refuses one longer than `TRY_MOST_SECONDS`.
 */
export function stretchOf(input: WorkflowValues | undefined): RunStretch | null {
  for (const v of Object.values(input ?? {})) {
    for (const ref of ([] as WorkflowValue[]).concat(v)) {
      const { from, to } = ref?.data ?? {};
      if (ref?.kind === "recording" && typeof from === "number" && typeof to === "number") return { recording: ref.id, from, to };
    }
  }
  return null;
}

/** `POST /api/workflows/:id/plan`: what a run would make now, running nothing. Steps below a list that isn't made yet are `waiting`, their Claude calls not counted. */
export interface WorkflowPlan {
  items: WorkflowItem[];
  claude: { calls: number; cap: number };
  waiting: string[];
}

/** `POST /api/workflow-runs/:run/continue`: one parked item, or all of them. */
export interface WorkflowContinueRequest {
  item?: string;
  all?: boolean;
  /** With `item` only, one that waits on a review: what it makes on these ports in place of what it would, checked against its node's makes (the offsets Review sync nudges). */
  outputs?: WorkflowValues;
  /** With `item` only, one that waits on a review: reject it. It ends skipped, "rejected by the owner", and nothing below it runs (330 R4). */
  drop?: boolean;
  /**
   * With `item` only, one the owner rejected (gig-stress-test 340): bring it back. It waits on its review again and what its
   * reject skipped below it is planned again; a run that had ended with it waits on the owner again.
   */
  undrop?: boolean;
}

/** A row of Settings' Storage panel (696): one kind of thing that takes room on the disk. */
export type StorageRowId = "trash" | "caches" | "snapshots" | "proxies" | "models" | "old";

export interface StorageRow {
  id: StorageRowId;
  label: string;
  /** What it is and what Clear does, in a sentence. */
  about: string;
  /** What it takes, its links counted as links: what Clear frees. */
  bytes: number;
  /** The folder it is in, for the owner to look. */
  where: string;
}

/**
 * `GET /api/models`: the models the configuration's steps run on. `done` counts bytes of a download under way. `line` is what the page
 * says of them in one line: something needs these and they are offered, or they are loading; null when there is nothing to say.
 */
export interface ModelsView {
  line: {
    state: "offered" | "loading";
    models: string[];
    /** What they are for, after "to": "hear the words in your videos". */
    to: string;
    bytes: number;
    done: number;
    error: string | null;
  } | null;
  models: { id: string; name: string; why: string; optional: boolean; bytes: number; here: boolean; running: boolean; done: number; error: string | null }[];
}

/** `GET /api/storage`: each row, what the store's disk has free (null when it can't be asked) and the cache's folder. */
export interface StorageView {
  rows: StorageRow[];
  free: number | null;
  cacheDir: string;
}

/** `GET /api/post-folder` and `PUT /api/post-folder`: the folder approved exports and their captions are copied into for posting by hand. */
export interface PostFolderView {
  /** Absolute path of the chosen folder, or null when none is chosen. */
  folder: string | null;
  /** Whether the chosen folder currently exists on disk. */
  exists: boolean;
}

/** One export copied into the post folder, with its matching caption text file. */
export interface SavedExportFile {
  /** The export's id. */
  id: string;
  /** The video filename written in the post folder. */
  video: string;
  /** The caption text filename written in the post folder. */
  caption: string;
  /** Whether this replaced a pair HomeStudio had previously written for the same clip. */
  replaced: boolean;
}

/** `POST /api/exports/save-to-folder`: the folder and the video/caption pairs written in order. */
export interface SaveToFolderResult {
  folder: string;
  saved: SavedExportFile[];
}

/** One thing Claude can do: an MCP tool. */
export interface ToolLine {
  name: string;
  /** What it is called, in plain words. */
  title: string;
  /** The id of its group in `ToolsView.groups`. */
  group: string;
  does: "reads" | "changes" | "deletes";
  /** Undo takes back what it changed. False for one that only reads. */
  undo: boolean;
}

/** `GET /api/tools`: what Claude can do in HomeStudio, and what only a person can. */
export interface ToolsView {
  /** In the order a page lists them; each has at least one tool. */
  groups: { id: string; title: string }[];
  tools: ToolLine[];
  onlyYou: { what: string; why: string }[];
}
