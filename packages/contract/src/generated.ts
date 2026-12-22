/* Generated from schema/homestudio.schema.json by scripts/generate.mjs. Do not edit. */

/**
 * The contract version a producer speaks. HomeStudio refuses a producer whose version it doesn't know.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "Contract".
 */
export type Contract = 1;
/**
 * Nothing happened; try later. The queue retries refusals. busy: what films it is doing something else for now (a Unity Editor in Play or compiling); the detail says what. filming: it is filming for HomeStudio. halted: the owner put it on hold. not_ready: it can't be reached or isn't set up.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "Refusal".
 */
export type Refusal = "busy" | "filming" | "halted" | "not_ready";
/**
 * Don't retry. The queue surfaces failures. unsupported: the producer can't do what was asked, such as a dry film.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "Failure".
 */
export type Failure =
  | "invalid_parameter"
  | "unknown_recipe"
  | "stage_failed"
  | "timeout"
  | "frames_mismatch"
  | "scenes_changed"
  | "unsupported";
/**
 * A kind the producer's catalog declares, e.g. item or weaponCard. The contract itself has no game words.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "CatalogKindName".
 */
export type CatalogKindName = string;
/**
 * What a parameter holds. A parameter that names game content declares which catalog it draws from; it isn't a plain string. Undeclared parameters report as text.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ParameterType".
 */
export type ParameterType =
  | NumberType
  | IntegerType
  | BooleanType
  | TextType
  | ChoiceType
  | ChoicesType
  | TimesType
  | NumbersType
  | SizeType
  | ColourType
  | EntryType
  | EntriesType
  | StepsType
  | TuningType
  | ValueRef
  | ValueRefs;
/**
 * Whether a take's build worked, did nothing, or broke, as reported by its producer.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ShotResultStatus".
 */
export type ShotResultStatus = "worked" | "nothing" | "broke";
/**
 * A film ends in a shot or a code; a dry one in verified or a code.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "FilmOutcome".
 */
export type FilmOutcome = FilmDone | FilmVerified | FilmRefused | FilmFailed;
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "DataTrack".
 */
export type DataTrack = DataRow[];
/**
 * A written set of variations over one recipe: cases, axes, or cases crossed with axes. HomeStudio expands it, names each shot after its case and values, checks every combination, and sends single film calls.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "Experiment".
 */
export type Experiment = ExperimentOfCases | ExperimentOfAxes;

/**
 * Contract 1 (MVP draft). The five operations a producer answers (describe, catalog, check, film, status), the codes, parameter kinds, value types and experiments, and the shot folder they meet at.
 */
export interface HomeStudioProducerContract {
  [k: string]: unknown;
}
/**
 * One thing wrong with a recipe or its parameters. `message` is for people and is never matched on.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "Problem".
 */
export interface Problem {
  code: Failure;
  /**
   * The parameter at fault, or null when the problem is the recipe's own.
   */
  parameter: string | null;
  message: string;
  /**
   * For a catalog kind, the ids that would have been accepted.
   */
  allowed?: string[];
}
/**
 * Parameter values travel as JSON, never as k=v;k=v.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "Parameters".
 */
export interface Parameters {
  [k: string]: unknown;
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "NumberType".
 */
export interface NumberType {
  kind: "number";
  min?: number;
  max?: number;
  unit?: string;
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "IntegerType".
 */
export interface IntegerType {
  kind: "integer";
  min?: number;
  max?: number;
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "BooleanType".
 */
export interface BooleanType {
  kind: "boolean";
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "TextType".
 */
export interface TextType {
  kind: "text";
  /**
   * How the text is read, when it isn't plain.
   */
  markup?: string;
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ChoiceOption".
 */
export interface ChoiceOption {
  id: string;
  title?: string;
}
/**
 * One choice from a list.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ChoiceType".
 */
export interface ChoiceType {
  kind: "choice";
  options: ChoiceOption[];
}
/**
 * Several choices from a list.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ChoicesType".
 */
export interface ChoicesType {
  kind: "choices";
  options: ChoiceOption[];
  max?: number;
}
/**
 * A list of times, in seconds of the clip, each at least 0.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "TimesType".
 */
export interface TimesType {
  kind: "times";
}
/**
 * A list of numbers of any sign, `length` of them when it says: a vector, a quaternion (a pose's position and rotation, HomeStudio#99).
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "NumbersType".
 */
export interface NumbersType {
  kind: "numbers";
  length?: number;
}
/**
 * A frame size written WxH, both sides even and at least 2.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "SizeType".
 */
export interface SizeType {
  kind: "size";
}
/**
 * A colour written #RRGGBB.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ColourType".
 */
export interface ColourType {
  kind: "colour";
}
/**
 * One catalog entry of a kind, optionally limited to a tag.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "EntryType".
 */
export interface EntryType {
  kind: "entry";
  of: CatalogKindName;
  tag?: string;
}
/**
 * A list of catalog entries of a kind: ordered, repeats allowed.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "EntriesType".
 */
export interface EntriesType {
  kind: "entries";
  of: CatalogKindName;
  tag?: string;
  max?: number;
}
/**
 * An ordered list of steps, each a catalog entry of a kind written {"step": id, "at"?: spot, "knobs"?: {knob id: value}}: where it goes, one of the entry's facts.at (the first when left out), and the knobs it changes, from the entry's facts.knobs.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "StepsType".
 */
export interface StepsType {
  kind: "steps";
  of: CatalogKindName;
  max?: number;
}
/**
 * Tuning: knob values ({knob: value}), or one A/B candidate. Its knobs are entries of a catalog kind, or listed in facts.knobs of the entry another field of the same value picks.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "TuningType".
 */
export interface TuningType {
  kind: "tuning";
  /**
   * The catalog kind its knobs are entries of.
   */
  knobs?: string;
  /**
   * In a value type: the field whose catalog entry lists the knobs, in its facts.knobs (a weapon's item lists its own tree's knobs).
   */
  from?: string;
}
/**
 * A value type the producer declares in describe.valueTypes, by name.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ValueRef".
 */
export interface ValueRef {
  kind: "value";
  name: string;
}
/**
 * A list of values of a declared value type, with an optional maximum.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ValueRefs".
 */
export interface ValueRefs {
  kind: "values";
  name: string;
  max?: number;
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ParameterSpec".
 */
export interface ParameterSpec {
  name: string;
  title?: string;
  about?: string;
  type: ParameterType;
  default?: unknown;
  required?: boolean;
  /**
   * True for the parameters every recipe takes: size, tuning, loadout.
   */
  universal?: boolean;
  /**
   * The id of the recipe group it sits in, a lane in HomeStudio's editor. Without one it sits in the recipe's main group.
   */
  group?: string;
  /**
   * A word or two for it, where its title doesn't fit (a guide on the timeline).
   */
  short?: string;
  /**
   * moment: a number that is a second of the clip, drawn on the timeline. view: what the shot is filmed through (the picture's size, the camera); changing it moves only what is seen, never the game, so a case never holds it (ADR 0003). A list of the producer's `cameraAction` value type with role view is a camera track filmed in the picture (HomeStudio#98). variable: in a recipe whose shot is a scene, a HyperFrames variable of its scene.html, which a composition changes per use without filming again; every other parameter is baked into the scene when it is filmed.
   */
  role?: "moment" | "view" | "variable";
  /**
   * For a list parameter: what each entry is, in order ("R hand", "L hand").
   */
  itemLabels?: string[];
}
/**
 * A shape richer than one name or number, built from catalog kinds. A game's may be its weapon: an item with its cards. One name is shared: a producer that films camera actions in the picture declares a value type named `cameraAction`, shaped as CameraAction says, whose `do` is a choice of the verbs it films (`frame`, `wide`, and its own, such as `orbit`) and whose `pose`, if it has one, names the pose type it films.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ValueTypeSpec".
 */
export interface ValueTypeSpec {
  name: string;
  title?: string;
  about?: string;
  /**
   * How the text form reads, for people and manifests, e.g. Bat{cards:LeadCore+Featherweight}.
   */
  text?: string;
  fields: ParameterSpec[];
}
/**
 * What a recipe needs in order to film.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "Needs".
 */
export interface Needs {
  /**
   * It films what is on screen, so the display must be awake.
   */
  ui: boolean;
  /**
   * The scene it films in, or null.
   */
  stage: string | null;
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "RecipeSpec".
 */
export interface RecipeSpec {
  /**
   * What its shots are: scene for a recipe whose shot is a scene (scene.html, a HyperFrames sub-composition, its parameters with role variable kept as the scene's variables); a clip or a still when unsaid.
   */
  media?: "clip" | "still" | "scene";
  name: string;
  about: string;
  /**
   * The recipe's own source file, relative to the producer's folder, when it is one. A shot filmed before the file last changed is outdated.
   */
  file?: string;
  needs: Needs;
  parameters: ParameterSpec[];
  /**
   * The recipe's own rules that span parameters, in words. check enforces them.
   */
  rules?: string[];
  /**
   * How its parameters are grouped for people, in the order they're shown. Each group is a lane in HomeStudio's editor.
   */
  groups?: GroupSpec[];
  /**
   * The id of the group for what spans the whole shot, and for parameters that name no group. The first group when unsaid.
   */
  main?: string;
  /**
   * The parameter that is the clip's length in seconds, if one is.
   */
  length?: string;
  /**
   * The data track's columns, in words, each in the group it belongs to. A column not listed sits in the main group.
   */
  columns?: ColumnSpec[];
  /**
   * Other names older manifests know the recipe by, such as its script's (`shooting-range` for `range`).
   */
  aliases?: string[];
  /**
   * What counts as something happening in its data track, as rules over its columns, in the order one frame's events are listed. HomeStudio pins marks to them.
   */
  events?: EventRule[];
}
/**
 * A group of a recipe's parameters: a body, the stage, the camera. Producers name their own.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "GroupSpec".
 */
export interface GroupSpec {
  id: string;
  title: string;
  /**
   * Two or three letters, for its chip.
   */
  short?: string;
  /**
   * What it is, in a sentence.
   */
  about?: string;
  /**
   * How its parameters are grouped in its properties. A parameter no section names goes last.
   */
  sections?: {
    title: string;
    parameters: string[];
  }[];
}
/**
 * One column of a recipe's data track, in words.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ColumnSpec".
 */
export interface ColumnSpec {
  name: string;
  title?: string;
  /**
   * The id of the group it belongs to.
   */
  group?: string;
}
/**
 * One kind of event read from the data track. `columns` names the columns it reads: an exact name, or one `*` that stands for the event's subject (`*Damage`: `fatDamage` is the fat body's).
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "EventRule".
 */
export interface EventRule {
  /**
   * Its id: `hit`, `landing`. An event's id is its kind, subject (or `key`) and count, so it stays the same in a shot filmed again.
   */
  kind: string;
  /**
   * What it's called on the timeline: `hit`, `lands`.
   */
  label: string;
  /**
   * A Lucide icon's name (`swords`, `log-in`).
   */
  icon?: string;
  columns: string;
  /**
   * rises: a number column goes up by more than `by` from one row to the next. on: a boolean column turns true. appears and leaves: a key of an object column (who is in the picture) comes or goes, and the key is the subject. says: a text column holds words on a frame (a web shot's `beat` or `note`), and the words are the subject.
   */
  when: "rises" | "on" | "appears" | "leaves" | "says";
  /**
   * rises: by more than this. 0 when unsaid.
   */
  by?: number;
  /**
   * on: only when the column last changed at least this many frames before (a body skipping along the ground isn't landing). leaves: gone for at least this many frames, not a flicker. 0 and 1 when unsaid.
   */
  gap?: number;
  /**
   * says: a text column whose words on the same frame name the event in its id in place of its words (a web action's verb and who, `click:testid:details`), so a mark keeps to it when its words change. Its words stay its subject. A shot without the column has ids by its words.
   */
  key?: string;
  /**
   * Its words. `{by}` is how much a number rose; `{rest}` is what follows the subject in the column's name, in lower case (`pressed {rest}`: `pressed right`).
   */
  detail?: string;
  /**
   * Too small to pin a mark to or snap a key to.
   */
  minor?: boolean;
}
/**
 * The `experiment.json` a producer that films experiments itself writes in the experiment's folder, beside the shots it made. HomeStudio reads it for any producer, leniently: a field missing or of the wrong type is left out, and HomeStudio's own saved experiments come first.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ProducerExperimentFile".
 */
export interface ProducerExperimentFile {
  about?: string;
  recipe?: string;
  /**
   * The grid's axes: a name, the parameter it varies if it says, and its values.
   */
  axes?: {
    name: string;
    parameter?: string;
    values: unknown[];
    [k: string]: unknown;
  }[];
  /**
   * Each shot it made, by its id under the shots folder (`exp/case`), with the values that made it.
   */
  shots?: {
    shot: string;
    values?: {
      [k: string]: unknown;
    };
    [k: string]: unknown;
  }[];
  [k: string]: unknown;
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "CatalogKind".
 */
export interface CatalogKind {
  title: string;
  /**
   * How the producer matches a name to an entry.
   */
  nameBy: string;
}
/**
 * Ids are what HomeStudio sends back; titles are only for display. Tags mark subsets (holdable, round, launcher, wearable, blast).
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "CatalogEntry".
 */
export interface CatalogEntry {
  kind: CatalogKindName;
  id: string;
  title: string;
  text: string | null;
  tags: string[];
  /**
   * Kind-specific facts. Pickers use them to grey out what won't fit.
   */
  facts: {
    [k: string]: unknown;
  };
  /**
   * Where a picture comes from; never inlined. Null means none, and in the MVP it is always null.
   */
  picture: {
    [k: string]: unknown;
  } | null;
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "DescribeResponse".
 */
export interface DescribeResponse {
  contract: Contract;
  producer: string;
  commit: string | null;
  recipes: RecipeSpec[];
  valueTypes: ValueTypeSpec[];
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "CatalogResponse".
 */
export interface CatalogResponse {
  contract: Contract;
  producer: string;
  commit: string | null;
  /**
   * Of the entries, so HomeStudio can skip re-reading an unchanged catalog.
   */
  hash: string;
  kinds: {
    [k: string]: CatalogKind;
  };
  entries: CatalogEntry[];
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "CheckRequest".
 */
export interface CheckRequest {
  recipe: string;
  parameters: Parameters;
}
/**
 * check never enters Play. It answers per parameter, including the recipe's own rules that span parameters.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "CheckResponse".
 */
export interface CheckResponse {
  ok: boolean;
  problems: Problem[];
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "FilmRequest".
 */
export interface FilmRequest {
  recipe: string;
  parameters: Parameters;
  /**
   * The absolute folder HomeStudio names. The producer writes clip.mp4, data.json and manifest.json there, or for a scene recipe scene.html (a templated HyperFrames sub-composition, its root's data-composition-id unique to the shot) with the files it names beside it, instead of clip.mp4; a take writes one shot per clip beside it instead, each in `<folder>-<clip>`. A dry film writes no shot: only failure.png there, when it fails with a page to show.
   */
  folder: string;
  /**
   * Verify: the same film down the same path, with nothing kept. It ends verified or failed, saying what each shot of the run reached. A producer that can't fails it as unsupported.
   */
  dry?: boolean;
}
/**
 * What one shot of a run reached before it ended: its clip, the frames it ran, and each action and beat that landed, on its frame. A take's run has one per clip.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "Reached".
 */
export interface Reached {
  clip?: {
    name: string;
    title?: string;
  };
  frames: number;
  actions: {
    frame: number;
    do: string;
    who: string;
    words: string;
    region?: string;
  }[];
  beats: {
    name: string;
    frame: number;
  }[];
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "FilmProgress".
 */
export interface FilmProgress {
  phase: string;
  /**
   * Frames done out of total, or null before the total is known.
   */
  frames: null | {
    done: number;
    total: number;
  };
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "FilmDone".
 */
export interface FilmDone {
  state: "done";
  folder: string;
  manifest: ShotManifest;
  /**
   * A take: every shot one run filmed, one per clip, in order, each in its own folder beside the one HomeStudio named. folder and manifest are the first's. Absent for a single shot.
   */
  shots?: {
    folder: string;
    manifest: ShotManifest;
  }[];
}
/**
 * manifest.json: the recipe, parameters and commit a shot came from. Older manifests name the recipe by its script path.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ShotManifest".
 */
export interface ShotManifest {
  recipe: string;
  parameters: Parameters;
  commit: string;
  fps: number;
  width: number;
  height: number;
  frames: number;
  /**
   * An ISO 8601 timestamp.
   */
  filmedAt: string;
  /**
   * A short name for the take to show on screen, written by the producer.
   */
  label?: string;
  result?: ShotResult;
  /**
   * The camera actions filmed into the picture, each on the frame it began (HomeStudio#98), so a composition never applies one again as a zoom. Each is also a `camera` event in the data track.
   */
  camera?: CameraLanding[];
  [k: string]: unknown;
}
/**
 * How the take went, written by the producer (worked, nothing, or broke, with an optional one-line note).
 */
export interface ShotResult {
  status: ShotResultStatus;
  /**
   * An optional one-line note explaining the result.
   */
  note?: string;
}
/**
 * A camera action filmed into the picture, as a shot records it: the frame it began, what it did to what, at what size, in words ("frame Details, close").
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "CameraLanding".
 */
export interface CameraLanding {
  frame: number;
  do: string;
  who?: string;
  size?: ("wide" | "medium" | "close") | number;
  words: string;
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "FilmRefused".
 */
export interface FilmRefused {
  state: "refused";
  code: Refusal;
  message?: string;
}
/**
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "FilmFailed".
 */
export interface FilmFailed {
  state: "failed";
  code: Failure;
  problems: Problem[];
  message?: string;
  /**
   * What each shot of the run reached before it failed, once filming began.
   */
  reached?: Reached[];
  /**
   * A dry film's picture of the page when it failed: an absolute path, in the folder it was given.
   */
  screenshot?: string;
  /**
   * The action that threw, when the run knows which: in the recipe's stage (`index` its place in the stage's actions), in the setup played before `clip` (unfilmed), or in `clip`'s schedule. `residue` says why the action is not version-proof, when the producer's provider says so.
   */
  failedAt?: {
    section: "stage" | "setup" | "clip";
    clip?: string;
    index: number;
    do: string;
    who: string;
    residue?: string;
  };
}
/**
 * A dry film that ran to its end. Nothing was kept.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "FilmVerified".
 */
export interface FilmVerified {
  state: "verified";
  reached: Reached[];
}
/**
 * Ready, or a refusal code.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "StatusResponse".
 */
export interface StatusResponse {
  ready: boolean;
  refusal: null | Refusal;
  /**
   * For people, e.g. a blocking dialog's title.
   */
  detail: string | null;
}
/**
 * How a take went, as measured and written by its producer: a one-word outcome and an optional one-line note.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ShotResult".
 */
export interface ShotResult1 {
  status: ShotResultStatus;
  /**
   * An optional one-line note explaining the result.
   */
  note?: string;
}
/**
 * A camera action (HomeStudio#97): a keyframe of a shot's camera track. It frames `who` at a shot size, moving there over `move` frames with a GSAP ease from wherever the camera was, and stays until the next one or the shot's end, following its subject or holding still. `frame` and `wide` (the whole picture again) are every producer's; any other verb (`orbit`, `dolly`, `view`) is a producer's own, filmed in the picture. Applied after, it is a composition's zoom cue; filmed, a list of them is a view parameter.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "CameraAction".
 */
export interface CameraAction {
  /**
   * When it begins, in seconds of the clip.
   */
  t: number;
  /**
   * frame, wide, or a verb the producer films in the picture.
   */
  do: string;
  /**
   * What it frames: the name actions use (a vocabulary key, a region), regions joined with +, or all. None for wide.
   */
  who?: string;
  /**
   * Whom a fixed framing (a crop without a who) shows, regions joined with +: the Camera lane's name for the key. Written as the key's data-shows; the picture ignores it.
   */
  shows?: string;
  /**
   * The shot size: the share of the frame the subject's box fills on its binding side, in the frame's own shape. wide 0.35, medium 0.6, close 0.85, or any share over 0 and up to 1.
   */
  size?: ("wide" | "medium" | "close") | number;
  /**
   * The part of `who`'s box it frames, as shares of that box (0,0,1,1 is all of it, the default): the top half of a person's body box is their head and shoulders. Without a who, a fixed part of the picture, as shares of it. Written as the key's data-crop. Applied after only.
   */
  crop?: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  /**
   * Seconds of the composition it takes to get there: 0.4 when unsaid, 0 at once. Written as the key's data-blend, so the camera carries over a scene cut.
   */
  blend?: number;
  /**
   * Deprecated: use blend. Frames of the footage it takes to get there, converted to blend with the scene's rate (frames / 30 / rate).
   */
  move?: number;
  /**
   * A GSAP ease's name (power2.inOut, sine.out); a smooth step when unsaid.
   */
  ease?: string;
  /**
   * Whether it follows its subject as it moves. Applied after, it does unless false; in the picture it holds unless the producer offers a follow.
   */
  follow?: boolean;
  /**
   * A whip pan: its move smears across, a motion blur strongest where it moves fastest and none where it starts or lands. Written as the key's data-blur. Applied after only.
   */
  blur?: boolean;
  /**
   * A producer-typed pose to move to (a 3D view's position and rotation, a rig's), in the producer's own shape, filmed in the picture only.
   */
  pose?: {
    [k: string]: unknown;
  };
}
/**
 * One row of data.json: one per frame of the shot, taken from the same run as the footage. Columns beyond frame and t are the producer's own.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "DataRow".
 */
export interface DataRow {
  frame: number;
  t: number;
  [k: string]: unknown;
}
/**
 * One named variation: the parameters it changes from the recipe's defaults.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "Case".
 */
export interface Case {
  name: string;
  set: Parameters;
  /**
   * The experiment's view it is filmed through, by name (ADR 0003). Its view parameters come from there, not from set.
   */
  view?: string;
}
/**
 * An experiment's views by name: each the view parameters (size, camera) a case can be filmed through. wide, tall, wide-body.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "Views".
 */
export interface Views {
  [k: string]: Parameters;
}
/**
 * A grid of parameters with their values. A parameter holding a map (tuning) varies by key: {"tuning": {"characterHeight": [1.6, 2.1]}}. Same shape as a producer's own experiment files.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "Axes".
 */
export interface Axes {
  [k: string]:
    | unknown[]
    | {
        [k: string]: unknown[];
      };
}
/**
 * An experiment with cases, and perhaps axes to cross them with.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ExperimentOfCases".
 */
export interface ExperimentOfCases {
  about?: string;
  recipe: string;
  fixed?: Parameters;
  cases: Case[];
  axes?: Axes;
  views?: Views;
}
/**
 * An experiment with a grid of axes, and perhaps cases crossed with it.
 *
 * This interface was referenced by `HomeStudioProducerContract`'s JSON-Schema
 * via the `definition` "ExperimentOfAxes".
 */
export interface ExperimentOfAxes {
  about?: string;
  recipe: string;
  fixed?: Parameters;
  cases?: Case[];
  axes: Axes;
  views?: Views;
}
