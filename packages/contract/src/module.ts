import type { CatalogEntry, DataRow, ParameterSpec, RecipeSpec } from "./index";
import type { DataColumn } from "./api";

/**
 * A producer module's types (`CONTEXT.md`, "Producer module"): code a producer keeps in its own repo
 * for HomeStudio to load beside the contract. A module imports only these types from HomeStudio, so
 * nothing of HomeStudio's runs in it; it resolves `@homestudio/contract/module` through a path alias
 * in its own tsconfig. HomeStudio bundles it and loads its named exports: `hints` for the recipe
 * editor, `cueKinds` for the composition runtime.
 */

/**
 * How the recipe editor reads a recipe: which lane a parameter sits on, its words, which plain
 * numbers are clip times, which data columns belong to which lane, and what happened in a shot.
 * A recipe's declarations in the contract (its `groups`, `columns`, `length`, and each parameter's
 * `group`, `title`, `short`, `role` and `itemLabels`) fill most of it (`declared.ts`); a producer's
 * own hints add what the contract can't say yet, and the generic reading fills the rest.
 *
 * Only `lanes` and `laneOf` are required; everything else falls back to the generic reading.
 */
export interface RecipeHints {
  // ---- tracks ---------------------------------------------------------------------------------------------------------

  /** The lanes, in the order they're drawn. A lane none of the recipe's parameters lands on is left out. */
  lanes(recipe: RecipeSpec): LaneHint[];
  /** The lane a parameter sits on: one of `lanes`' ids. */
  laneOf(spec: ParameterSpec, recipe: RecipeSpec): string;
  /** The lane for what spans the whole shot: its single moments are guides through every lane, and problems that name no parameter land on it. The first lane when unsaid. */
  globalLane?: string;
  /** The sections a lane's properties are grouped in, by parameter name. A parameter no section names lands in "More". */
  sections?(lane: string): { title: string; names: string[] }[];
  /** A few facts for a lane's header, so it says what it holds before it's opened. */
  summary?(lane: string, values: Values, catalog: CatalogEntry[] | null): SummaryChip[];

  // ---- words ----------------------------------------------------------------------------------------------------------

  /** A parameter in plain words. It may depend on the values (what a hand holds decides whether it fires or swings). */
  words?(spec: ParameterSpec, values: Values, catalog: CatalogEntry[] | null): Words | null;
  /** A data column in plain words, on its lane's row. */
  columnWords?(column: string): string | null;
  /** The label of one entry of a list parameter, such as a hand. */
  itemLabel?(spec: ParameterSpec, index: number): string | null;

  // ---- time -----------------------------------------------------------------------------------------------------------

  /** A plain number that is a second of the clip. `times` parameters always are. */
  isClipTime?(spec: ParameterSpec): boolean;
  /** The parameter that is the clip's length in seconds. */
  lengthParameter?: string;
  /** Which data column shows what a row of keyframes did, drawn as bars under its keys. */
  echo?(spec: ParameterSpec, columns: DataColumn[]): Runs | null;

  // ---- results --------------------------------------------------------------------------------------------------------

  /** The data columns drawn under a lane. Generic: every column, under the first lane. */
  columnsOf?(lane: string, columns: DataColumn[]): DataColumn[];
  /** What a lane's one-line result strip draws, and what it opens into. Generic: its columns. */
  result?(lane: string, data: ShotData): ResultView | null;
  /** What happened in a shot, found in its data track, for marks to be pinned to. Generic: nothing. */
  events?(rows: DataRow[], columns: DataColumn[]): DataEvent[];
  /** How each kind of event is named and drawn. */
  eventKinds?: Record<string, EventKind>;

  // ---- values ---------------------------------------------------------------------------------------------------------

  /** An older manifest's text form of a value (`Barrel+Barrel`, `Bat{cards:Yank}`) as the JSON the editor works on; undefined when it can't. */
  readText?(spec: ParameterSpec, text: string, catalog: CatalogEntry[] | null): unknown;
  /** The recipe an older manifest names by its script, by the script's kebab-case name (`shooting-range` is `range`). */
  recipeAliases?: Record<string, string>;
  /** The catalog kind a `tuning` parameter's knobs are entries of. */
  tuningKind?: string;
}

/** A producer's own hints: anything a recipe doesn't declare in the contract yet. */
export type ProducerHints = Partial<RecipeHints>;

export type Values = Record<string, unknown>;

/** One swimlane: a body, the stage, the camera; or, for a producer HomeStudio has no hints for, a group of parameters. */
export interface LaneHint {
  id: string;
  title: string;
  /** Two or three letters, for its chip. */
  short: string;
  /** What the lane is, in a sentence. */
  blurb?: string;
  /** A CSS colour. Without one the editor takes the next of its palette. */
  color?: string;
}

/** A parameter in plain words: its label, a shorter one for a guide on the ruler, and what its tooltip says it does. */
export interface Words {
  label: string;
  short?: string;
  hint?: string;
}

/** One fact on a lane's header: "Right: Revolver +2", or a colour swatch. */
export interface SummaryChip {
  text: string;
  title?: string;
  /** A `#RRGGBB` drawn as a swatch instead of the text. */
  colour?: string;
}

/** The frames where a column is `when`: a key row's echo, or a body's time in the air. */
export interface Runs {
  column: string;
  when: boolean;
  label: string;
}

/** Something that happened in a shot, found in its data track: a blow, a body leaving the picture. */
export interface DataEvent {
  /** `hit:fat#2`: stable across a shot filmed again, which is what lets a mark follow it into a newer shot. */
  id: string;
  kind: string;
  /** Who or what it happened to. A lane's id draws it in that lane's colour. */
  subject: string;
  /** Which one of its kind and subject this is, from 1, and of how many. */
  nth: number;
  of: number;
  frame: number;
  detail: string;
  /** Too small to pin a mark to or snap a key to (a body touching down after a hop). */
  minor?: boolean;
}

export interface EventKind {
  label: string;
  /** A Lucide icon's name (`swords`, `log-in`). */
  icon?: string;
}

export interface ShotData {
  columns: DataColumn[];
  rows: DataRow[];
  events: DataEvent[];
}

/** What a lane's result strip draws in one line, and the rows it opens into. */
export interface ResultView {
  heading: string;
  sub?: string;
  /** A number column drawn as a line along the strip. */
  line?: string;
  /** Runs of a boolean column drawn along its bottom. */
  runs?: Runs;
  /** The events ticked along it. */
  events?: (event: DataEvent) => boolean;
  /** A column whose value at the playhead sits beside the heading. */
  now?: string;
  rows: ResultRow[];
}

export type ResultRow =
  | { kind: "column"; column: string }
  | { kind: "events"; id: string; label: string; sub?: string; events: (event: DataEvent) => boolean }
  /** When `key` of an object column is set: who is in the picture. */
  | { kind: "presence"; column: string; key: string; label: string; sub?: string };

/** A box of the picture, as shares of its width and height. */
export interface CueBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * What a producer's own cue kind is handed every frame, as HomeStudio's cue runtime hands it
 * (`packages/runtime`, `DrawContext`). Typed without the DOM, so the engine can read these types too.
 */
export interface CueDrawContext {
  /** The cue's element in the page: an `HTMLElement`. */
  el: unknown;
  /** Seconds into the shot. */
  t: number;
  frame: number;
  row: DataRow | undefined;
  /** How present the cue is: 0 off, easing to 1 while on. */
  presence: number;
  /** A box of the picture where the camera shows it, in pixels of the frame. */
  project: (box: CueBox) => CueBox;
  /** A region's box at this frame, followed and eased; null while it's out of the picture. */
  region: (name: string) => CueBox | null;
}

/** Draws a producer's own kind of cue in a composition (a game's `stat`, a body's numbers under it). */
export type CueDrawer = (context: CueDrawContext) => void;

/** What a producer module may export. Every export is optional; a module with none changes nothing. */
export interface ProducerModule {
  hints?: ProducerHints;
  /** Cue kinds by name, drawn by HomeStudio's cue runtime in compositions HomeStudio makes. */
  cueKinds?: Record<string, CueDrawer>;
  /** The brand kit this producer's projects start in (618), when its config entry doesn't name another. */
  brand?: string;
}
