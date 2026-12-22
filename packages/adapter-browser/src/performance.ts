import type { CameraAction, ParameterSpec, ValueTypeSpec } from "@homestudio/contract";
import type { ActionLanding, Camera, Target, Verb as ProviderVerb, Vocabulary, WebAction, WebProvider } from "@homestudio/contract/browser";
import type { Locator, Page } from "playwright-core";
import { asExpression, cameraWords, FilmCancelled, FilmTimeout } from "./camera";
import { filmingPage, nameOfLocator, regionName, type FilmingCamera } from "./filming-page";

/**
 * A web performance becomes a recipe's default schedules: the gestures
 * someone played into a web app, as the producer's recorder wrote them (`Performance`, HomeStudio's
 * format), turned into click, double-click, right-click, drag, type, press and moment, paced the
 * house way rather than at the performer's speed, and cut at its clip markers into one schedule per
 * clip. A recorder may write events of its own besides (a command the app ran); the producer's
 * `event` hook reads them, as its verbs, and the pointer that asked for one becomes only its way there.
 *
 * HomeStudio owns this generic middle; the producer owns its vocabulary: a `who` is a key such as
 * `step:4` or `part:Wheel`, which the producer turns back into what's on screen when it films. A
 * recipe imports it and calls it on its performance, in one line:
 *
 *     const tour = fromPerformance(performance);
 *
 * then plays a clip's schedule on the camera with the producer's vocabulary:
 *
 *     film: (camera, { params }) => play(camera, tour.clips[0], vocabulary, params[tour.clips[0].name]),
 *
 * or, for a performance of several clips, films them all in one run, one shot per clip (a take):
 *
 *     film: (camera, { params }) => take(camera, tour, vocabulary, params),
 *
 * A producer with a provider passes it in the vocabulary's place: a schedule may then name its
 * verbs too, each run on the filming page (`filming-page.ts`), and land as an ordinary action.
 *
 * It imports nothing at run time but the camera's helpers and the filming page beside it, so a
 * producer's recipe may load it in the producer's own process.
 */

// ---- the performance, as a recorder writes it

/**
 * What a pointer press landed on, as the recorder saw it: what kind of thing it took it for and what
 * names it (`kind`, `args`), its box in CSS px, and where in it, as shares. A recorder that knows the
 * producer's words writes its `who` too, which is then used as it is; else the producer's `key`, else
 * `whoOf`, writes one from the kind and args.
 */
export interface PerformedTarget {
  who?: string;
  kind: string;
  args: Record<string, unknown>;
  box: [x: number, y: number, width: number, height: number];
  at: [x: number, y: number];
}

export interface Mods {
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}

/**
 * One input HomeStudio reads itself, `t` in ms since the recorder attached: the pointer, keys, the
 * wheel, the recorder's markers (clip, stop, moment) and a 3D view's samples. A `wheel` turned over
 * its target scrolls it. A `view` is a sample of a 3D view (taken every 100 ms while it moves, none
 * while it's still), in the producer's own shape: read past unless the recipe asks for its camera
 * (`ConvertOptions.camera`). A `camera-move` is the same thing a recorder that knows the move writes
 * once, when it is over: one person's move of the view as it was, from `t` to `until` ms, `from` the
 * view just before it and `to` the view it left, `keyframes` the views on the way when the path
 * curved (evenly spaced between `t` and `until`: they carry no times of their own). Read as `view`
 * samples would be, a move being one run: one camera action to `to` over `t..until`, a keyframe each
 * as an action of its own at its place, the last `to`; `from` is where the camera already is (the move
 * before it left it there), so an action moves "from wherever the camera was". Read past, like `view`,
 * unless the recipe asks for its camera.
 */
export type HouseEvent =
  | { type: "down"; t: number; x: number; y: number; button: "left" | "right" | "middle"; mods?: Mods; target: PerformedTarget }
  | { type: "move"; t: number; x: number; y: number }
  | { type: "up"; t: number; x: number; y: number }
  | { type: "key"; t: number; key: string; mods?: Mods; editable?: boolean }
  | { type: "clip"; t: number; name: string }
  | { type: "moment"; t: number; name: string }
  | { type: "stop"; t: number; title?: string }
  | { type: "wheel"; t: number; x?: number; y?: number; dy?: number; target?: PerformedTarget }
  | { type: "view"; t: number; view?: unknown }
  | { type: "camera-move"; t: number; until: number; from?: unknown; to?: unknown; keyframes?: readonly unknown[] };

/**
 * An event of the producer's own, of any type but the house's (`{type: "command", t, name, args}`
 * for a command the app ran): only the producer's `event` hook reads it. Without one, it's read past,
 * and `Converted.notes` says so.
 */
export interface ProducerEvent {
  type: string;
  t: number;
  [field: string]: unknown;
}

export type PerformedEvent = HouseEvent | ProducerEvent;

const HOUSE_EVENTS: ReadonlySet<string> = new Set<HouseEvent["type"]>(["down", "move", "up", "key", "clip", "moment", "stop", "wheel", "view", "camera-move"]);

/** Whether HomeStudio reads an event itself, rather than only a producer's hook. */
export const isHouseEvent = (e: PerformedEvent): e is HouseEvent => HOUSE_EVENTS.has(e.type);

/**
 * A web performance, HomeStudio's format: what a web producer's recorder writes (`<video>.recording.json`).
 * A recorder may keep fields of its own beside these (where it started, who recorded it).
 */
export interface Performance {
  version: number;
  video: string;
  about?: string;
  /** What the app is seeded with for it: a sample product, a seed. Each becomes a parameter with this default. */
  data?: Record<string, string | number>;
  viewport?: { width: number; height: number };
  events: PerformedEvent[];
  [field: string]: unknown;
}

// ---- what it becomes

export interface Point {
  x: number;
  y: number;
}

export type Verb = "click" | "double-click" | "right-click" | "drag" | "type" | "press" | "scroll" | "moment";

/**
 * One gesture, untimed: what to do and on whom, with what it carries. `who` is a vocabulary key
 * (`kind:value`), or HomeStudio's own `here:x,y` (a point of the page, as shares of it), `at:x,y` (a
 * point of the target's box, as shares of it) or `page` (whatever has focus). A moment's `who` is its name.
 */
export interface Gesture {
  who: string;
  /** A house verb, or one of the producer's provider's verbs, whose fields join the payload. */
  do: Verb | (string & {});
  /** type: what's typed. */
  text?: string;
  /** press: the key or chord, as Playwright names it (`Enter`, `Control+A`). */
  key?: string;
  /** drag: where the pointer goes, in CSS px of the layout size, the press first. */
  path?: Point[];
  /** scroll: how far the wheel turns over who, in CSS px, down positive. */
  dy?: number;
  /** A provider verb's own fields. */
  [field: string]: unknown;
}

/** A gesture at its second of the clip, held `hold` seconds (its whole length; a moment has none). */
export interface Action extends Gesture {
  t: number;
  hold?: number;
}

export interface Clip {
  name: string;
  /** What a `stop` that ends it called it, else what the recipe's `titles` call it. */
  title?: string;
  schedule: Action[];
  /**
   * Its camera track, when the recipe asked for it (`ConvertOptions.camera`): a keyframe where each
   * view move the performer made settles, the pose sampled there carried as it was.
   */
  camera?: CameraAction[];
  /**
   * Frames held after its last action: the performer's own hold before the `stop` that ends it, within
   * the house's `hold`. Without a stop, the house's `tail`.
   */
  tail?: number;
}

/** What's played unfilmed before the clip `before`: the setup between it and the clip before. */
export interface SetupGestures {
  before: string;
  gestures: Gesture[];
}

export interface Converted {
  video: string;
  about: string;
  /** Gestures before the first clip, played unfilmed while the recipe stages. */
  stage: Gesture[];
  clips: Clip[];
  setups: SetupGestures[];
  /** One schedule parameter per clip, named by the clip, then the performance's data, each with its default. */
  parameters: ParameterSpec[];
  /** The schedule's value type and the point its drags pass through. */
  valueTypes: ValueTypeSpec[];
  /** What was read past and why: the producer's events no hook read, by type. */
  notes: string[];
}

/** The house's pacing, in frames at 30 fps, every one of them overridable. */
export interface Pacing {
  /** The pointer's move to a target, before it clicks or drags. */
  move: number;
  /** After a click lands. */
  click: number;
  /** A pause shorter than this many ms isn't held; a longer one is held between `hold[0]` and `hold[1]` frames. */
  pause: number;
  hold: [number, number];
  /** A drag takes about as long as the performer's, between these. */
  drag: [number, number];
  perKey: number;
  /** After a key is pressed. */
  press: number;
  /** Held after the clip's last action when no `stop` ends it (or, given to `play`, always). */
  tail: number;
  /** A view move takes about as long as the performer's, between these. */
  view: [number, number];
  /** A scroll's turn of the wheel, after the pointer's move to what it scrolls. */
  scroll: number;
}

export const FPS = 30;
/** The parameter a take's recipe films one of its clips alone by; the browser adapter writes each take shot's own clip there. */
export const CLIP = "clip";
export const HOUSE_PACING: Pacing = { move: 18, click: 12, pause: 300, hold: [9, 90], drag: [18, 90], perKey: 2, press: 6, tail: 30, view: [12, 90], scroll: 18 };

/** Within this many CSS px of the press, a release is a click, not a drag. */
const CLICK_PX = 5;
/** A second press on the same target this soon after the first's release makes it a double click. */
const DOUBLE_MS = 400;
/** A drag's path keeps at most this many points, none a straight line would pass within `EPSILON` px of. */
const PATH_POINTS = 8;
const EPSILON = 4;

const VERBS: Verb[] = ["click", "double-click", "right-click", "drag", "type", "press", "scroll", "moment"];
/** Wheel turns this close together, over the same target, are one scroll. */
const WHEEL_GAP_MS = 350;
/** A 3D view is sampled this often while it moves. */
const VIEW_POLL_MS = 100;
/** No sample for this long, and a view move has settled: the view is still (a still view sends none). */
const VIEW_SETTLE_MS = 250;

export const POINT_TYPE: ValueTypeSpec = {
  name: "point",
  title: "Point",
  about: "A point of the page in CSS px, at its layout size.",
  fields: [
    { name: "x", type: { kind: "number" }, required: true },
    { name: "y", type: { kind: "number" }, required: true },
  ],
};

const HOUSE_ABOUT =
  "click, double-click, right-click: the pointer goes to who and clicks. drag: it presses at who and follows path. type: text goes into whatever has focus. press: key, a key or chord. scroll: the pointer goes to who and the wheel turns dy. moment: a beat named who. Each takes hold seconds, the move included.";
const WHO_ABOUT = "A key of the producer's vocabulary (step:4), here:x,y or at:x,y (shares of the page or of the target), or page.";
const HOUSE_FIELDS: ParameterSpec[] = [
  { name: "text", title: "Text", about: "type: what's typed.", type: { kind: "text" } },
  { name: "key", title: "Key", about: "press: a key or chord, such as Enter or Control+A.", type: { kind: "text" } },
  { name: "path", title: "Path", about: "drag: the points the pointer passes through, the press first.", type: { kind: "values", name: "point" } },
  { name: "dy", title: "Scroll by", about: "scroll: CSS px the wheel turns, down positive.", type: { kind: "number", unit: "px" } },
];

/**
 * A schedule's action type, `webAction`: the house verbs, and a provider's beside them. `do` is a
 * choice of both; each provider verb's fields join the payload, said to be its (one a house field
 * already names keeps the house's); `who` says which catalog kind a verb names. A producer with no
 * provider verbs has the house's alone.
 */
export function actionTypeOf(provider?: Pick<WebProvider<any>, "verbs"> | null): ValueTypeSpec {
  const verbs = Object.entries(provider?.verbs ?? {}).filter(([id]) => !(VERBS as string[]).includes(id));
  const named = verbs.filter(([, v]) => v.who).map(([id, v]) => `${id}: a ${v.who} (its catalog's)`);
  const own: ParameterSpec[] = [];
  const taken = new Set(["t", "who", "do", "hold", ...HOUSE_FIELDS.map((f) => f.name)]);
  for (const [id, verb] of verbs) {
    for (const field of verb.fields ?? []) {
      if (taken.has(field.name)) continue;
      taken.add(field.name);
      // Only its verb takes it, so no action has to.
      const { required: _required, ...rest } = field;
      own.push({ ...rest, about: `${id}: ${field.about ?? field.title ?? field.name}${field.required ? " (needed)" : ""}.` });
    }
  }
  const about = verbs.length ? `${HOUSE_ABOUT} ${verbs.map(([id, v]) => `${id}: ${v.about ?? v.title}.`).join(" ")}` : HOUSE_ABOUT;
  return {
    name: "webAction",
    title: "Action",
    about,
    fields: [
      { name: "t", title: "At", type: { kind: "number", min: 0, unit: "s" }, required: true, role: "moment" },
      { name: "who", title: "Who", about: named.length ? `${WHO_ABOUT} ${named.join("; ")}.` : WHO_ABOUT, type: { kind: "text" }, required: true },
      { name: "do", title: "Does", type: { kind: "choice", options: [...VERBS.map((id) => ({ id })), ...verbs.map(([id, v]) => ({ id, title: v.title }))] }, required: true },
      { name: "hold", title: "For", type: { kind: "number", min: 1 / FPS, unit: "s" } },
      ...HOUSE_FIELDS,
      ...own,
    ],
  };
}

/** The house's action type: a producer without a provider's verbs. */
export const ACTION_TYPE: ValueTypeSpec = actionTypeOf();

// ---- events into gestures


const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
const shares = (x: number, y: number) => `${round(x, 3)},${round(y, 3)}`;

/**
 * The house's reading of a recorded target as a `who`, when neither the recorder nor the producer's
 * `key` wrote one: `kind:value`, its args' values in order, those it lacks left out (`step:4`,
 * `cell:2,3`), or just `kind` when it has none (`play`). A target named by a point alone is that
 * point: `here:x,y` when its box is the whole page, else `at:x,y` of its box.
 */
export function whoOf(target: PerformedTarget, viewport = { width: 1280, height: 720 }): string {
  const args = Object.entries(target.args ?? {}).filter(([, v]) => v !== null && v !== undefined);
  const [bx, by, bw, bh] = target.box;
  const names = args.map(([k]) => k).sort().join();
  if (names === "x,y" && typeof target.args.x === "number" && typeof target.args.y === "number") {
    const page = Math.abs(bx) < 1 && Math.abs(by) < 1 && Math.abs(bw - viewport.width) < 1 && Math.abs(bh - viewport.height) < 1;
    return `${page ? "here" : "at"}:${shares(target.args.x, target.args.y)}`;
  }
  return args.length ? `${target.kind}:${args.map(([, v]) => String(v)).join(",")}` : target.kind;
}

/** Playwright's name for a key with its modifiers: `Enter`, `Control+A`, `Space`. A shifted character is already itself. */
function keyName(key: string, mods: Mods | undefined): string {
  const named = key === " " ? "Space" : key;
  const held = [mods?.ctrl && "Control", mods?.alt && "Alt", mods?.meta && "Meta", mods?.shift && named.length > 1 && "Shift"].filter(Boolean);
  return [...held, named].join("+");
}

const offLine = (p: Point, a: Point, b: Point) => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  return length === 0 ? Math.hypot(p.x - a.x, p.y - a.y) : Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / length;
};

/** Ramer–Douglas–Peucker: the points a straight line between their neighbours passes within `epsilon` px of are dropped. */
function rdp(path: Point[], epsilon: number): Point[] {
  if (path.length < 3) return path;
  let far = 0;
  let index = 0;
  for (let i = 1; i < path.length - 1; i++) {
    const d = offLine(path[i]!, path[0]!, path.at(-1)!);
    if (d > far) [far, index] = [d, i];
  }
  if (far <= epsilon) return [path[0]!, path.at(-1)!];
  return [...rdp(path.slice(0, index + 1), epsilon).slice(0, -1), ...rdp(path.slice(index), epsilon)];
}

/** A drag's path, simplified until it has at most `PATH_POINTS` points. */
export function simplify(path: Point[]): Point[] {
  let epsilon = EPSILON;
  let out = rdp(path, epsilon);
  while (out.length > PATH_POINTS) out = rdp(path, (epsilon *= 2));
  return out.map((p) => ({ x: round(p.x, 1), y: round(p.y, 1) }));
}

/** What a producer's `event` hook is told beside the event. */
export interface EventContext {
  /** The performance's viewport, CSS px. */
  viewport: { width: number; height: number };
  /** A pointer target's who as the converter writes it: the recorder's own, else the producer's `key`, else `whoOf`'s. */
  who(target: PerformedTarget): string;
}

/**
 * A producer's reading of one performed event, before HomeStudio's own: a gesture (or several) in
 * its place, usually one of the provider's verbs (`{do: "select-part", who: "part:Battery"}`); `null`
 * to drop it; `undefined` to leave it to the house (a producer's own event left so is read past,
 * with a note). A gesture's `t` is ignored (it's paced the house way); its `hold`, in seconds, is
 * kept. It's asked about every event but the clip and stop markers, which cut the performance.
 */
export type EventHook = (event: PerformedEvent, context: EventContext) => Gesture | readonly Gesture[] | null | undefined;

/**
 * A gesture as the house read it, for a producer's `fold`: its times in ms (the performance's clock),
 * and the event it began on (the press, the first key, the producer's own event), with whatever the
 * recorder wrote on it (a target's locator, its facets).
 */
export interface ReadGesture {
  gesture: Gesture;
  start: number;
  end: number;
  event?: PerformedEvent;
}

/** A run a producer's `fold` replaces: the gestures `from` to `to` it was handed (indexes, both included), as `gesture`. */
export interface Fold {
  from: number;
  to: number;
  gesture: Gesture;
}

/** What a producer's `fold` is told beside a section's gestures. */
export interface FoldContext {
  /** Every event of the performance, the ones no gesture was read from too (what the app did: its requests, its routes). */
  events: readonly PerformedEvent[];
  viewport: { width: number; height: number };
}

/**
 * A producer's reading of a stage's, clip's or setup's gestures, in order (moments and view moves
 * left out): the runs it recognises, each as one gesture. Runs that overlap one before them, or fall
 * outside what it was handed, are passed over.
 */
export type FoldHook = (gestures: readonly ReadGesture[], context: FoldContext) => readonly Fold[];

/** A pointer action this many ms or less before a producer event's gesture is the way there (`absorbs`). */
export const ABSORB_MS = 500;

/** House gestures a producer event's gesture may stand for: what the pointer or a key did to ask for it. */
const ABSORBABLE = new Set<string>(["click", "double-click", "right-click", "drag", "press"]);

/**
 * The house's pairing rule (`ConvertOptions.absorbs`): a click, double-click, right-click, drag or
 * key press that ended at most `ABSORB_MS` before a producer event's gesture is its way there, when
 * it acted on that gesture's own who (the row of the part it selects), on a point rather than a thing
 * (`at:`/`here:`, a pick in a canvas), or was a key (the chord that ran it).
 */
export function absorbs(before: Gesture, by: Gesture, gap: number): boolean {
  if (!ABSORBABLE.has(before.do) || gap < 0 || gap > ABSORB_MS) return false;
  return before.do === "press" || before.who === by.who || /^(?:at|here):/.test(before.who);
}

/** How a recipe asks for its keys: `key` writes a target's who the producer's way, or leaves it to `whoOf` by answering nothing. */
export interface ConvertOptions {
  pacing?: Partial<Pacing>;
  key?: (target: PerformedTarget) => string | null | undefined;
  /**
   * The producer's reading of an event, asked first (`EventHook`): how a recorder's own events (a
   * command the app ran) become the provider's verbs. The gesture it gives for a producer's event
   * takes in the house gesture right before it that `absorbs` says asked for it: that click is left
   * out, and the verb is at its place, paced as it was (its move included), so the pointer's way to
   * the click becomes the verb's way to its subject. Any other gesture it gives is paced as a click,
   * unless it says its `hold`.
   */
  event?: EventHook;
  /**
   * Whether `before`, the house gesture right before a producer event's gesture `by` and ended `gap`
   * ms before it, was its way there and is left out. The house's `absorbs` unless said.
   */
  absorbs?: (before: Gesture, by: Gesture, gap: number) => boolean;
  /**
   * The producer's reading of runs of gestures (`FoldHook`), asked once per stage, clip and setup
   * after every event is read: a run it names becomes the one gesture it gives, usually one of the
   * provider's verbs (four clicks and some typing that were one of its test helpers), at the run's
   * first gesture's place, as long as the run's gestures took at house pacing.
   */
  fold?: FoldHook;
  /**
   * Clip titles by clip name, for a clip whose `stop` has none: a recipe passes what its own files
   * say (a tutorial's outline); HomeStudio reads nothing of its own for them.
   */
  titles?: Record<string, string>;
  /**
   * The performer's view moves as each clip's camera track (HomeStudio#99), for a producer that films
   * a pose in the picture: a list of its `cameraAction` value type (which the recipe declares, its
   * `pose` field the shape of the performance's view samples), a view parameter named
   * `<clip>-camera`. A view move is a run of view samples a drag or a turn of the wheel began; it
   * becomes one camera action where it settles (no sample for `settle` ms, 250 unless said), `do`
   * the producer's `verb` (`view` unless said), carrying the pose sampled last as it is, moved to over
   * about the motion's length (the house's `view` frames). The drag or wheel that made it is left out
   * of the schedule; a view the app moved itself (a step's own camera, eased in when Play is
   * pressed) is left to the gesture that made it. A clip after a view move in the stage or a setup
   * opens on its pose, at once.
   */
  camera?: boolean | { verb?: string; settle?: number };
}

/** The camera track parameter of a clip. */
export const cameraTrack = (clip: string) => `${clip}-camera`;

/**
 * A gesture, or a view move (its pose), at the performer's times. `frames`, when set, is its length
 * at house pacing (a producer's gesture); else its gesture's own. `house` marks a gesture the house
 * read, which a producer's gesture may absorb.
 */
type Timed = { gesture: Gesture | null; pose?: unknown; start: number; end: number; pointer: boolean; frames?: number; house?: boolean; event?: PerformedEvent };
type Section = { kind: "stage" } | { kind: "clip"; name: string; title?: string; stop?: number } | { kind: "setup" };
/** A run of view samples, none of them `settle` ms after the one before: one move, settled at `last`. */
type Run = { first: number; last: number; pose: unknown; taken: boolean; of?: PerformedEvent };

/** The view samples, cut into runs where the view was still for `settle` ms. */
function runsOf(events: readonly PerformedEvent[], settle: number): Run[] {
  const runs: Run[] = [];
  for (const e of events) {
    if (isHouseEvent(e) && e.type === "camera-move") {
      // One move is a run of its own, a piece to each keyframe and to `to`; every piece begins where the move did, so whatever began the move takes them all.
      if (e.to === undefined) continue;
      const poses = [...(e.keyframes ?? []), e.to];
      const span = Math.max(0, e.until - e.t);
      poses.forEach((pose, i) => runs.push({ first: e.t, last: Math.round(e.t + (span * (i + 1)) / poses.length), pose, taken: false, of: e }));
      continue;
    }
    if (!isHouseEvent(e) || e.type !== "view" || e.view === undefined) continue;
    const run = runs.at(-1);
    if (run && e.t - run.last <= settle) Object.assign(run, { last: e.t, pose: e.view });
    else runs.push({ first: e.t, last: e.t, pose: e.view, taken: false });
  }
  return runs;
}

const isHouseVerb = (verb: string) => (VERBS as string[]).includes(verb);

/** The performance's inputs as timed gestures, each in the section it fell in; what was read past goes in `notes`. */
function gesturesOf(
  performance: Performance,
  options: ConvertOptions,
  settle: number | null,
  pacing: Pacing,
  notes: string[],
): { section: Section; timed: Timed[]; start: number; end: number }[] {
  const viewport = performance.viewport ?? { width: 1280, height: 720 };
  const keyOf = (target: PerformedTarget) => target.who || options.key?.(target) || whoOf(target, viewport);
  const events = performance.events;
  // The producer's reading of each event, asked first: what it answers isn't the house's to read.
  const hook = options.event;
  const context: EventContext = { viewport, who: keyOf };
  const answers = events.map((e) => (hook && e.type !== "clip" && e.type !== "stop" ? hook(e, context) : undefined));
  const runs = settle === null ? [] : runsOf(events.filter((_, i) => answers[i] === undefined), settle);
  const pairs = options.absorbs ?? absorbs;
  const unread = new Map<string, number>();
  const sections: { section: Section; timed: Timed[]; start: number; end: number }[] = [];
  const hasClips = events.some((e) => e.type === "clip");
  let current: (typeof sections)[number] = { section: hasClips ? { kind: "stage" } : { kind: "clip", name: "clip-1" }, timed: [], start: events[0]?.t ?? 0, end: events[0]?.t ?? 0 };
  sections.push(current);
  const open = (section: Section, t: number) => {
    current.end = t;
    current = { section, timed: [], start: t, end: t };
    sections.push(current);
  };
  /** A press not yet released; `absorbed` is the producer's gesture that took it as its way there, which ends where it's let go. */
  let pressed: { down: Extract<HouseEvent, { type: "down" }>; path: Point[]; who: string; absorbed?: Timed } | null = null;
  let focus = "page";
  /** The view moves a gesture from `from` began, as camera items from `from` on; none when it began none. */
  const moves = (from: number, began: (run: Run) => boolean): Timed[] => {
    let start = from;
    return runs.filter((r) => !r.taken && began(r)).map((r) => {
      r.taken = true;
      const item = { gesture: null, pose: r.pose, start, end: r.last, pointer: false };
      start = r.last;
      return item;
    });
  };
  /**
   * A producer's gestures for `e`, timed at it. The first of them, for a producer's own event, takes
   * the place of the house gesture right before it that asked for it (`absorbs`): that gesture leaves
   * the schedule, and this one has its times and is paced as it was, so the schedule keeps its timing.
   * Any other is paced as a click (its move included) unless it says its hold.
   */
  const producerGestures = (e: PerformedEvent, given: readonly Gesture[]) => {
    given.forEach((raw, i) => {
      const { t: _t, hold, ...gesture } = raw as Gesture & { t?: unknown };
      const own = typeof hold === "number" && hold > 0 ? Math.max(1, Math.round(hold * FPS)) : undefined;
      const item: Timed = { gesture, start: e.t, end: e.t, pointer: true, event: e };
      const frames = own ?? (isHouseVerb(gesture.do) ? undefined : pacing.move + pacing.click);
      if (frames !== undefined) item.frames = frames;
      if (i === 0 && !isHouseEvent(e)) {
        const index = current.timed.findLastIndex((x) => x.gesture?.do !== "moment");
        const before = current.timed[index];
        if (pressed && !pressed.absorbed && pairs({ who: pressed.who, do: pressed.down.button === "right" ? "right-click" : "click" }, gesture, 0)) {
          // Pressed and not yet let go: the press is its way there, and its release ends it.
          pressed.absorbed = item;
          item.start = pressed.down.t;
        } else if (before?.house && before.gesture && pairs(before.gesture, gesture, e.t - before.end)) {
          current.timed.splice(index, 1);
          Object.assign(item, { start: before.start, end: before.end, pointer: before.pointer, frames: own ?? lengthOf(before.gesture, before.end - before.start, pacing) });
        }
      }
      current.timed.push(item);
    });
  };

  events.forEach((e, i) => {
    current.end = Math.max(current.end, e.t);
    const answer = answers[i];
    if (answer === null) return;
    if (answer !== undefined) {
      producerGestures(e, Array.isArray(answer) ? answer : [answer as Gesture]);
      return;
    }
    if (!isHouseEvent(e)) {
      unread.set(e.type, (unread.get(e.type) ?? 0) + 1);
      return;
    }
    if (e.type === "camera-move") {
      // A move nothing the pointer is doing began (the wheel's and a drag's are taken by their own events) stands at its own time; a press's, at its release.
      if (!pressed && settle !== null) current.timed.push(...moves(e.t, (r) => r.of === e));
    } else if (e.type === "clip") open({ kind: "clip", name: e.name }, e.t);
    else if (e.type === "stop") {
      if (current.section.kind === "clip") {
        if (e.title) current.section.title = e.title;
        current.section.stop = e.t;
      }
      open({ kind: "setup" }, e.t);
    } else if (e.type === "moment") current.timed.push({ gesture: { who: e.name, do: "moment" }, start: e.t, end: e.t, pointer: false });
    else if (e.type === "down") pressed = { down: e, path: [{ x: e.x, y: e.y }], who: keyOf(e.target) };
    else if (e.type === "move") pressed?.path.push({ x: e.x, y: e.y });
    else if (e.type === "up" && pressed) {
      const { down, who, absorbed } = pressed;
      const path = [...pressed.path, { x: e.x, y: e.y }];
      pressed = null;
      focus = who;
      if (absorbed) {
        absorbed.end = e.t;
        return;
      }
      const moved = Math.max(...path.map((p) => Math.hypot(p.x - down.x, p.y - down.y)));
      if (moved > CLICK_PX) {
        // A drag that moved the view is that view move: the view's samples begin while it's pressed.
        const turned = moves(down.t, (r) => r.first >= down.t && r.first <= e.t + VIEW_POLL_MS);
        current.timed.push(...(turned.length ? turned : [{ gesture: { who, do: "drag" as const, path: simplify(path) }, start: down.t, end: e.t, pointer: true, house: true, event: down }]));
        return;
      }
      const last = current.timed.at(-1);
      if (down.button === "left" && last?.house && last.gesture?.do === "click" && last.gesture.who === who && down.t - last.end < DOUBLE_MS) {
        last.gesture.do = "double-click";
        last.end = e.t;
        return;
      }
      current.timed.push({ gesture: { who, do: down.button === "right" ? "right-click" : "click" }, start: down.t, end: e.t, pointer: true, house: true, event: down });
    } else if (e.type === "wheel") {
      // A turn of the wheel during a view move it began (or one its burst began) is that move.
      if (settle !== null && runs.some((r) => r.first <= e.t + settle && r.last >= e.t)) {
        current.timed.push(...moves(e.t, (r) => r.first >= e.t && r.first <= e.t + settle));
        return;
      }
      if (typeof e.dy !== "number" || (!e.target && (e.x === undefined || e.y === undefined))) return;
      const who = e.target ? keyOf(e.target) : `here:${shares(e.x! / viewport.width, e.y! / viewport.height)}`;
      const last = current.timed.at(-1);
      if (last?.house && last.gesture?.do === "scroll" && last.gesture.who === who && e.t - last.end < WHEEL_GAP_MS) {
        last.gesture.dy = (last.gesture.dy ?? 0) + e.dy;
        last.end = e.t;
      } else current.timed.push({ gesture: { who, do: "scroll", dy: e.dy }, start: e.t, end: e.t, pointer: true, house: true, event: e });
    } else if (e.type === "key") {
      const typed = e.editable === true && e.key.length === 1 && !e.mods?.ctrl && !e.mods?.meta && !e.mods?.alt;
      const last = current.timed.at(-1);
      if (typed && last?.house && last.gesture?.do === "type") {
        last.gesture.text += e.key;
        last.end = e.t;
      } else if (typed) current.timed.push({ gesture: { who: focus, do: "type", text: e.key }, start: e.t, end: e.t, pointer: false, house: true, event: e });
      else current.timed.push({ gesture: { who: focus, do: "press", key: keyName(e.key, e.mods) }, start: e.t, end: e.t, pointer: false, house: true, event: e });
    }
  });
  for (const [type, n] of unread) notes.push(`${n} ${type} event${n === 1 ? " was" : "s were"} read past: no event hook reads ${n === 1 ? "it" : "them"}.`);
  if (options.fold) for (const section of sections) section.timed = folded(section.timed, options.fold, { events, viewport }, pacing);
  return sections;
}

/** A section's gestures with the runs the producer's `fold` recognised each made one, at its first gesture's place and as long as the run took at house pacing. */
function folded(timed: Timed[], fold: FoldHook, context: FoldContext, pacing: Pacing): Timed[] {
  const at = timed.flatMap((x, i) => (x.gesture && x.gesture.do !== "moment" ? [i] : []));
  if (at.length === 0) return timed;
  const handed = at.map((i): ReadGesture => {
    const x = timed[i]!;
    return { gesture: x.gesture!, start: x.start, end: x.end, ...(x.event ? { event: x.event } : {}) };
  });
  const runs = [...fold(handed, context)].filter((f) => Number.isInteger(f.from) && Number.isInteger(f.to) && f.from >= 0 && f.to >= f.from && f.to < at.length).sort((a, b) => a.from - b.from);
  const out: Timed[] = [];
  let next = 0;
  let after = -1;
  for (const run of runs) {
    if (run.from <= after) continue;
    const [first, last] = [at[run.from]!, at[run.to]!];
    out.push(...timed.slice(next, first));
    const inside = timed.slice(first, last + 1);
    const gestures = inside.filter((x) => x.gesture && x.gesture.do !== "moment");
    const frames = gestures.reduce((sum, x) => sum + (x.frames ?? lengthOf(x.gesture!, x.end - x.start, pacing)), 0);
    const { t: _t, hold, ...gesture } = run.gesture as Gesture & { t?: unknown };
    const own = typeof hold === "number" && hold > 0 ? Math.max(1, Math.round(hold * FPS)) : undefined;
    out.push({ gesture, start: inside[0]!.start, end: inside.at(-1)!.end, pointer: inside[0]!.pointer, frames: own ?? Math.max(1, frames) });
    // A moment marked during the run stays, right after it.
    const end = inside.at(-1)!.end;
    out.push(...inside.filter((x) => x.gesture?.do === "moment" || !x.gesture).map((x) => ({ ...x, start: Math.max(x.start, end), end: Math.max(x.end, end) })));
    next = last + 1;
    after = run.to;
  }
  out.push(...timed.slice(next));
  return out;
}

/** A stage, clip or setup of a performance, as the converter reads it before pacing. */
export interface ReadSection {
  kind: "stage" | "clip" | "setup";
  /** A clip's name. */
  name?: string;
  gestures: ReadGesture[];
}

/**
 * A performance's gestures as the converter reads them, before they're paced into schedules: each
 * section's, at the performer's own times, with the producer's hooks (`event`, `fold`) applied. A
 * recorder shows the person what it made of what they did with it, as they go.
 */
export function readGestures(performance: Performance, options: ConvertOptions = {}): ReadSection[] {
  const pacing = { ...HOUSE_PACING, ...options.pacing };
  const settle = options.camera ? ((options.camera === true ? undefined : options.camera.settle) ?? VIEW_SETTLE_MS) : null;
  return gesturesOf(performance, options, settle, pacing, []).map(({ section, timed }) => ({
    kind: section.kind,
    ...(section.kind === "clip" ? { name: section.name } : {}),
    gestures: timed.flatMap((x): ReadGesture[] => (x.gesture ? [{ gesture: x.gesture, start: x.start, end: x.end, ...(x.event ? { event: x.event } : {}) }] : [])),
  }));
}

// ---- gestures into schedules

const framesOf = (ms: number) => Math.round((ms * FPS) / 1000);
const clamp = (v: number, [lo, hi]: [number, number]) => Math.min(hi, Math.max(lo, v));
const seconds = (frames: number) => round(frames / FPS, 3);

/** A gesture's length in frames, the pointer's move included; `ms` is how long the performer took. */
function lengthOf(g: Gesture, ms: number, pacing: Pacing): number {
  switch (g.do) {
    case "click":
    case "double-click":
    case "right-click":
      return pacing.move + pacing.click;
    case "drag":
      return pacing.move + clamp(framesOf(ms), pacing.drag);
    case "type":
      return pacing.perKey * Math.max(1, [...(g.text ?? "")].length);
    case "press":
      return pacing.press;
    case "scroll":
      return pacing.move + pacing.scroll;
    case "moment":
      return 0;
    default:
      // A provider's verb takes what it takes: a frame at least, then whatever it films.
      return 1;
  }
}

/**
 * A clip's gestures and view moves at house pacing: each pause before one held 0.3 to 3 s (less the
 * pointer's move), then its own length. The gestures are its schedule, the view moves its camera.
 */
function schedule(timed: Timed[], from: number, pacing: Pacing, verb: string): { actions: Action[]; camera: CameraAction[] } {
  let frame = 0;
  let before = from;
  const actions: Action[] = [];
  const camera: CameraAction[] = [];
  for (const { gesture, pose, start, end, pointer, frames } of timed) {
    const pause = start - before - (pointer ? (pacing.move * 1000) / FPS : 0);
    const held = pause < pacing.pause ? 0 : clamp(framesOf(pause), pacing.hold);
    const length = frames ?? (gesture ? lengthOf(gesture, end - start, pacing) : clamp(framesOf(end - start), pacing.view));
    const t = frame + held;
    frame = t + length;
    before = end;
    if (gesture) actions.push({ t: seconds(t), ...gesture, ...(length > 0 ? { hold: seconds(length) } : {}) });
    else camera.push({ t: seconds(t), do: verb, pose: pose as CameraAction["pose"], move: length });
  }
  return { actions, camera };
}

/**
 * Turns a web performance into its recipe's default schedules, one per clip, at house pacing
 * (`pacing` overrides any of it). `key` writes a target's who the producer's way (`testid:details`
 * rather than `testid:data-testid,details`); where it answers nothing, the who is `whoOf`'s. `event`
 * reads an event the producer's way first (its own events, as its verbs). `camera` keeps the
 * performer's view moves as each clip's camera track.
 */
export function fromPerformance(performance: Performance, options: ConvertOptions = {}): Converted {
  const pacing = { ...HOUSE_PACING, ...options.pacing };
  const lens = options.camera ? { verb: "view", settle: VIEW_SETTLE_MS, ...(options.camera === true ? {} : options.camera) } : null;
  const notes: string[] = [];
  const sections = gesturesOf(performance, options, lens?.settle ?? null, pacing, notes);
  const clips: Clip[] = [];
  const setups: SetupGestures[] = [];
  let setup: Gesture[] = [];
  const stage: Gesture[] = [];
  // The pose the last view move outside a clip left: the next clip opens on it.
  let opening: unknown;
  const gestures = (timed: Timed[]) => {
    for (const x of timed) if (!x.gesture) opening = x.pose;
    return timed.flatMap((x) => (x.gesture ? [x.gesture] : []));
  };
  for (const { section, timed, start } of sections) {
    if (section.kind === "stage") stage.push(...gestures(timed));
    else if (section.kind === "setup") setup.push(...gestures(timed));
    else {
      if (setup.length && clips.length) setups.push({ before: section.name, gestures: setup });
      setup = [];
      const title = section.title ?? options.titles?.[section.name];
      // The clip ends where the performer stopped it: their hold after its last gesture, within the house's.
      const last = Math.max(start, ...timed.map((x) => x.end));
      const tail = section.stop === undefined ? undefined : clamp(framesOf(section.stop - last), pacing.hold);
      const { actions, camera } = schedule(timed, start, pacing, lens?.verb ?? "view");
      const opens: CameraAction[] = lens && opening !== undefined ? [{ t: 0, do: lens.verb, pose: opening as CameraAction["pose"], move: 0 }] : [];
      opening = undefined;
      clips.push({ name: section.name, ...(title ? { title } : {}), schedule: actions, ...(lens ? { camera: [...opens, ...camera] } : {}), ...(tail === undefined ? {} : { tail }) });
    }
  }
  const parameters: ParameterSpec[] = [
    ...clips.flatMap((c): ParameterSpec[] => [
      {
        name: c.name,
        title: c.title ?? c.name,
        about: `What happens in the clip ${c.name}, each action at its second of the shot.`,
        type: { kind: "values", name: ACTION_TYPE.name },
        default: c.schedule,
      },
      ...(c.camera
        ? [{
            name: cameraTrack(c.name),
            title: `${c.title ?? c.name} · camera`,
            about: `The camera in the clip ${c.name}, filmed in the picture: each camera action a keyframe at its second of the shot, held until the next.`,
            type: { kind: "values", name: "cameraAction" },
            role: "view",
            default: c.camera,
          } satisfies ParameterSpec]
        : []),
    ]),
    // A take: unset, every clip films, each its own shot; set, only that clip's shot is kept (`take`).
    ...(clips.length > 1
      ? [{
          name: CLIP,
          title: "Clip",
          about: "Films this clip alone: the clips before it play as in the take, and only its shot is kept. Unset, the whole take films, one shot per clip.",
          type: { kind: "choice", options: clips.map((c) => ({ id: c.name, ...(c.title ? { title: c.title } : {}) })) },
        } satisfies ParameterSpec]
      : []),
    ...Object.entries(performance.data ?? {}).map(([name, value]): ParameterSpec => ({
      name,
      about: `What the app is seeded with for ${performance.video}.`,
      type: typeof value === "number" ? { kind: "number" } : { kind: "text" },
      default: value,
    })),
  ];
  return { video: performance.video, about: performance.about || `The ${performance.video} performance.`, stage, clips, setups, parameters, valueTypes: [ACTION_TYPE, POINT_TYPE], notes };
}

// ---- playing a schedule

/** The producer's vocabulary (the contract's): what a key names on its page. HomeStudio answers `here:x,y` and `page` itself. */
export type { Vocabulary } from "@homestudio/contract/browser";

/**
 * What plays a schedule: the producer's vocabulary alone (a thing to click on, for the house verbs),
 * or its provider, whose verbs a schedule's `do` may name besides, and whose vocabulary the house
 * verbs use.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Performer = Vocabulary | WebProvider<any>;

/** A performer's vocabulary and verbs. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function cast(performer: Performer): { vocabulary: Vocabulary; verbs: Record<string, ProviderVerb<any>> } {
  if (typeof performer === "function") return { vocabulary: performer, verbs: {} };
  return { vocabulary: performer.vocabulary ?? (() => null), verbs: performer.verbs ?? {} };
}

/** Longer than this, a target's name is a container's whole text, not a name: the words keep to its key. */
const NAME_CHARS = 40;

export { regionName };

/**
 * What an action did, in words: `Click Details`, `Type "hi" into the note field`, `Press Enter`. What
 * it acted on is `name` (the vocabulary's, else the page's), trimmed, when there's one short enough to
 * read; else its key's words (`Click step 3`).
 */
export function wordsOf(action: Gesture, name?: string | null): string {
  const what = whatOf(action.who, name);
  switch (action.do) {
    case "type":
      return `Type ${JSON.stringify(action.text ?? "")}${action.who === "page" ? "" : ` into ${what}`}`;
    case "press":
      return `Press ${action.key ?? ""}`;
    case "moment":
      return action.who;
    default:
      return `${action.do[0]!.toUpperCase()}${action.do.slice(1)} ${what}`;
  }
}

/** What an action acted on, in words: `name` when it's short enough to read, else its key's words (`step 3`, `Details` for `getByRole('button', { name: 'Details' })`). */
function whatOf(who: string, name?: string | null): string {
  const named = name?.replace(/\s+/g, " ").trim();
  if (named && named.length <= NAME_CHARS) return named;
  return locatorWords(who) ?? who.replace(":", " ").replace(/,/g, ", ");
}

/**
 * A `who` of Playwright locator code, as codegen writes it, in words: the last link's name, text,
 * label or test id (`getByRole('button', { name: 'Details' })` is `Details`, `getByTestId('add-step')`
 * `add step`). Null for anything else.
 */
export function locatorWords(who: string): string | null {
  if (!/^(?:getBy[A-Z][A-Za-z]*|locator)\(/.test(who.trim())) return null;
  const links = [...who.matchAll(/(getBy[A-Z][A-Za-z]*|locator)\((['"])((?:\\.|(?!\2).)*)\2(?:,\s*\{[^}]*?name:\s*(['"])((?:\\.|(?!\4).)*)\4)?/g)];
  const last = links.at(-1);
  if (!last) return null;
  const [, method, , value = "", , name] = last;
  if (name) return name.replace(/\\(.)/g, "$1");
  return method === "getByTestId" ? value.replace(/[-_]+/g, " ") : value.replace(/\\(.)/g, "$1");
}

/** One of a verb's arguments in words, or null when the action leaves it out or it says nothing a reader could use (a pose, a list of numbers). */
function argWords(field: ParameterSpec, value: unknown): string | null {
  if (typeof value === "boolean") return value ? (field.title ?? field.name).toLowerCase() : null;
  if (Array.isArray(value)) {
    const each = value.map((v) => argWords(field, v)).filter((v): v is string => v !== null);
    return each.length ? each.join(" and ") : null;
  }
  // A number is words (a speed, a count) unless it is geometry: where on a page it went, in px, is no caption.
  if (typeof value === "number") return (field.type.kind === "number" || field.type.kind === "integer") && !("unit" in field.type && field.type.unit === "px") ? String(round(value, 3)) : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const type = field.type;
  if (type.kind === "text") {
    const text = value.replace(/\s+/g, " ").trim();
    return JSON.stringify(text.length > NAME_CHARS ? `${text.slice(0, NAME_CHARS - 1)}…` : text);
  }
  if (type.kind === "choice" || type.kind === "choices") return type.options.find((o) => o.id === value)?.title ?? value;
  if (type.kind === "entry" || type.kind === "entries") return value.replace(/^[a-z-]+:/, "");
  return null;
}

/**
 * A provider verb's words: its title, what it acted on and its arguments (`Select Battery`, `Add a
 * shape annotation: arrow`, `Save the name: "Grace"`), or its title alone when it acts on nothing and
 * takes nothing (`Request a review`). An argument that reads as a pose or a list of numbers is left
 * out: the words say what was done, not every number it took.
 */
export function verbWords(verb: ProviderVerb<any>, action: Gesture, name?: string | null): string {
  const args = (verb.fields ?? []).map((f) => argWords(f, action[f.name])).filter((w): w is string => w !== null);
  const on = action.who && action.who !== "page" ? ` ${whatOf(action.who, name)}` : "";
  return `${verb.title}${on}${args.length ? `: ${args.join(", ")}` : ""}`;
}

/** An in-page predicate as an expression that calls it, whether it was written `() => …` or as a method. */
const called = (predicate: () => boolean) => `(${asExpression(predicate.toString())})()`;

/** A moment this close to a beat the film marks itself (0.2 s) is the one that stays. */
const MOMENT_FRAMES = Math.round(0.2 * FPS);

const isPointer = (verb: string) => verb === "click" || verb === "double-click" || verb === "right-click" || verb === "drag" || verb === "scroll";

/** What `who` is on the page: HomeStudio's own `here:x,y` (shares of the page), else the vocabulary's word for it. */
function targetOf(who: string, page: Page, vocabulary: Vocabulary): Target | null {
  const here = /^here:([\d.]+),([\d.]+)$/.exec(who);
  if (here) {
    const size = page.viewportSize() ?? { width: 1280, height: 720 };
    return { x: Number(here[1]) * size.width, y: Number(here[2]) * size.height };
  }
  if (who === "page") return null;
  return vocabulary(who, page);
}

function needTarget(action: Gesture, page: Page, vocabulary: Vocabulary): Target {
  const target = targetOf(action.who, page, vocabulary);
  if (!target) throw new Error(`The vocabulary has no word for "${action.who}", which ${action.do} needs.`);
  return target;
}

const locatorOf = (target: Target | null): Locator | null =>
  !target || ("x" in target && typeof target.x === "number") ? null : "locator" in target && "at" in target ? target.locator : (target as Locator);

/**
 * Runs one action, and when it throws marks the error with where: the action's section, place in it, what it does and to whom, and
 * the provider's `residueOf` for it. The film's outcome carries the mark (`failedAt`), so a report names the action that broke, a
 * stage's or a setup's too. A cancel and a timeout are no action's fault; the first mark stays (a verb's own steps are not actions).
 */
async function named<T>(run: () => Promise<T>, performer: Performer, g: Gesture, at: { section: "stage" | "setup" | "clip"; clip?: string; index: number }): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Error && !(error instanceof FilmCancelled) && !(error instanceof FilmTimeout) && !("failedAt" in error)) {
      let residue: string | null = null;
      try {
        residue = typeof performer === "function" ? null : (performer.residueOf?.(g as WebAction) ?? null);
      } catch {
        // A hook that throws says nothing: the failure is still the action's.
      }
      Object.assign(error, { failedAt: { ...at, do: g.do, who: g.who, ...(residue ? { residue } : {}) } });
    }
    throw error;
  }
}

/**
 * Plays gestures unfilmed, on the running clock, as a recipe's `stage` or a setup does before the
 * camera opens: clicks, drags and keys through Playwright, each where the vocabulary says.
 */
export async function perform(page: Page, gestures: readonly Gesture[], performer: Performer, options: { fixture?: unknown } = {}): Promise<void> {
  const { vocabulary, verbs } = cast(performer);
  for (const [index, g] of gestures.entries()) {
    if (g.do === "moment") continue;
    await named(() => performOne(page, g, vocabulary, verbs, options), performer, g, { section: "stage", index });
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function performOne(page: Page, g: Gesture, vocabulary: Vocabulary, verbs: Record<string, ProviderVerb<any>>, options: { fixture?: unknown }): Promise<void> {
  const verb = verbs[g.do];
  if (verb) {
    // A verb unfilmed: the real page, on the running clock; its own waits are real ones.
    await verb.run(page, g as WebAction, options.fixture);
    if (verb.settled) await page.waitForFunction(called(verb.settled));
    return;
  }
  if (g.do === "type") await page.keyboard.type(g.text ?? "");
  else if (g.do === "press") await page.keyboard.press(g.key ?? "");
  else {
    const target = needTarget(g, page, vocabulary);
    const point = await pointOf(target);
    if (g.do === "scroll") {
      await page.mouse.move(point.x, point.y);
      await page.mouse.wheel(0, g.dy ?? 0);
    } else if (g.do === "drag") {
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      for (const p of (g.path ?? []).slice(1)) await page.mouse.move(p.x, p.y, { steps: 4 });
      await page.mouse.up();
    } else await page.mouse.click(point.x, point.y, { button: g.do === "right-click" ? "right" : "left", clickCount: g.do === "double-click" ? 2 : 1 });
  }
}

/** A target's point on the page now, in CSS px, once it's there. */
async function pointOf(target: Target): Promise<Point> {
  if ("x" in target && typeof target.x === "number") return { x: target.x, y: target.y };
  const { locator, at } = "locator" in target && "at" in target ? target : { locator: target as Locator, at: { x: 0.5, y: 0.5 } };
  await locator.first().scrollIntoViewIfNeeded();
  const box = await locator.first().boundingBox();
  if (!box) throw new Error("A target has no box on the page.");
  return { x: box.x + box.width * at.x, y: box.y + box.height * at.y };
}

/**
 * The name the page gives a target, as it is now: its aria-label, else what labels it, else its text
 * (or an image's alt, its title, an input's placeholder). Null for a point, or a target not on the page.
 */
async function nameOnPage(target: Target | null): Promise<string | null> {
  const locator = locatorOf(target);
  return locator ? nameOfLocator(locator) : null;
}

/**
 * Does one gesture on camera over `length` frames, the pointer's move to who included, filming or not as the camera is.
 * Resolves to a provider verb's words when it was filmed (its action landed), else null: only those mark a beat.
 */
async function gesture(camera: Camera, a: Gesture, length: number, performer: Performer, pacing: Pacing, landing: Omit<ActionLanding, "words"> | null, fixture?: unknown): Promise<string | null> {
  if (a.do === "moment") return null;
  const { vocabulary, verbs } = cast(performer);
  const verb = verbs[a.do];
  if (verb) return verbGesture(camera as FilmingCamera, a, length, verb, vocabulary, pacing, landing, fixture);
  // A pointer goes to who first: the house's move, or what's left of a shorter action but a frame.
  const move = isPointer(a.do) ? Math.min(pacing.move, Math.max(1, length - 1)) : 0;
  const target = isPointer(a.do) ? needTarget(a, camera.page, vocabulary) : null;
  if (move && target) await camera.moveTo(target, { frames: move });
  const rest = Math.max(1, length - move);
  if (landing) {
    // Its words name what it acts on as the app does: the vocabulary's name, else the page's, read now, else the key.
    const name = vocabulary.nameOf?.(a.who) || (await nameOnPage(target ?? (a.who === "page" || a.do === "press" ? null : targetOf(a.who, camera.page, vocabulary))));
    camera.act({ ...landing, words: wordsOf(a, name) });
  }
  switch (a.do) {
    case "click":
    case "double-click":
    case "right-click":
      await camera.click({ after: rest, button: a.do === "right-click" ? "right" : "left", count: a.do === "double-click" ? 2 : 1 });
      break;
    case "drag":
      await camera.drag((a.path ?? []).slice(1), { frames: rest });
      break;
    case "type":
      await camera.type(a.text ?? "", { perKey: Math.max(1, Math.floor(rest / Math.max(1, [...(a.text ?? "")].length))) });
      break;
    case "press":
      await camera.press(a.key ?? "", { after: rest });
      break;
    case "scroll":
      await camera.scroll(a.dy ?? 0, { frames: rest });
      break;
  }
  return null;
}

/**
 * Does one of the provider's verbs on camera, as an ordinary action: the pointer eases to its
 * `subject` and shows a press there when it has one (a command, which clicks nothing itself), the
 * action lands with its words, then the verb runs on the filming page, which films what it does,
 * and an in-page `settled` is waited for, frame by frame, in page time. Resolves to the action's
 * words, when it landed, once the verb has returned (a helper) and is settled (a command).
 */
async function verbGesture(
  camera: FilmingCamera,
  a: Gesture,
  length: number,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  verb: ProviderVerb<any>,
  vocabulary: Vocabulary,
  pacing: Pacing,
  landing: Omit<ActionLanding, "words"> | null,
  fixture: unknown,
): Promise<string | null> {
  const subject = verb.subject?.(a as WebAction, camera.page) ?? null;
  // The house's move to its subject, or what's left of a shorter hold but a frame.
  if (subject) await camera.moveTo(subject, { frames: typeof a.hold === "number" ? Math.min(pacing.move, Math.max(1, length - 1)) : pacing.move });
  let words: string | null = null;
  if (landing) {
    const target = subject ?? (a.who === "page" ? null : targetOf(a.who, camera.page, vocabulary));
    const name = vocabulary.nameOf?.(a.who) || (await nameOnPage(target));
    words = verbWords(verb, a, name);
    camera.act({ ...landing, words });
  }
  if (subject) await camera.showPress({ after: Math.min(3, pacing.click) });
  await verb.run(filmingPage(camera, pacing), a as WebAction, fixture);
  const settled = verb.settled;
  if (settled) await camera.until(async () => Boolean(await camera.page.evaluate(called(settled))));
  return words;
}

/**
 * How a producer films one of its camera actions in the picture (HomeStudio#99): moves its own camera
 * to the action's pose (or framing) over the action's `move` frames, filming them (at once when it's
 * 0). `play` has already named the frame it begins on as a camera action. `words`, when given, says
 * what each one did ("orbit to the wheel"); else the camera's are made from its verb, who and size.
 */
export type FilmCamera = ((camera: Camera, action: CameraAction) => Promise<void>) & {
  words?: (action: CameraAction) => string | null | undefined;
};

export interface PlayOptions {
  pacing?: Partial<Pacing>;
  /** The provider's fixture (the recipe's `context.fixture`), for its verbs. */
  fixture?: unknown;
  /** The clip's camera track (its default is the clip's own `camera`), filmed in the picture through `filmCamera`. */
  track?: readonly CameraAction[];
  filmCamera?: FilmCamera;
}

/**
 * Films a clip's schedule (its default, or the one a composition gave): each action at its second,
 * through the producer's vocabulary. Every who it names is measured as a region on every frame,
 * every action lands as an event with its words, a moment is a beat, and after the last action the
 * clip's own tail is held (the performer's, up to its stop), else the house's. Its camera track's
 * keyframes are filmed among the actions, each at its second through the producer's `filmCamera`,
 * each a camera event where it begins; a keyframe and an action at the same second, the keyframe first.
 * The film marks beats itself, named by the action's words (a repeat in the clip `-2`, `-3`): where
 * a provider verb has returned and settled, helper or command, and where a camera action has ended;
 * a pointer verb marks none, and a moment of the schedule within 0.2 s of one marks it instead.
 */
export async function play(camera: Camera, clip: Clip, performer: Performer, schedule: readonly Action[] = clip.schedule, options: PlayOptions = {}): Promise<void> {
  const pacing = { ...HOUSE_PACING, ...options.pacing };
  const { page } = camera;
  const { vocabulary, verbs } = cast(performer);
  camera.clip(clip.name, clip.title);
  const regions = new Map<string, string>();
  for (const a of schedule) {
    if (a.do === "moment" || regions.has(a.who)) continue;
    // A verb's subject is where it acts; else what its who names, as for a house verb.
    const subject = verbs[a.do]?.subject?.(a as WebAction, page) ?? null;
    const locator = locatorOf(subject ?? (a.who === "page" ? null : targetOf(a.who, page, vocabulary)));
    if (!locator) continue;
    regions.set(a.who, regionName(a.who));
    camera.region(regionName(a.who), locator);
  }
  const frames = (s: number) => Math.round(s * FPS);
  const track = options.track ?? clip.camera ?? [];
  const filmCamera = options.filmCamera;
  if (track.length && !filmCamera) throw new Error(`The clip ${clip.name} has a camera track, but nothing films it: give play a filmCamera.`);
  type Item = { camera: CameraAction } | { action: Action };
  const items: Item[] = [...track.map((c) => ({ camera: c })), ...schedule.map((a) => ({ action: a }))];
  const at = (i: Item) => ("camera" in i ? i.camera.t : i.action.t);
  items.sort((x, y) => at(x) - at(y) || Number("action" in x) - Number("action" in y));
  // Beats a film marks by itself, none where a person's moment is: a provider verb's end and a camera action's end.
  const momentFrames = schedule.filter((a) => a.do === "moment").map((a) => frames(a.t));
  const beatNames = new Set(schedule.filter((a) => a.do === "moment").map((a) => a.who));
  const mark = (words: string, next: Item | undefined, landsAt: number) => {
    const frame = camera.frame;
    // The next item, when it is a moment, lands no sooner than the frame this one has held to.
    const coming = next && "action" in next && next.action.do === "moment" ? [Math.max(landsAt, frames(next.action.t))] : [];
    if ([...momentFrames, ...coming].some((m) => Math.abs(m - frame) <= MOMENT_FRAMES)) return;
    let name = words;
    for (let n = 2; beatNames.has(name); n++) name = `${words}-${n}`;
    beatNames.add(name);
    camera.beat(name);
  };
  let end = 0;
  for (const [i, item] of items.entries()) {
    const start = frames(at(item));
    if (camera.frame < start) await camera.hold(start - camera.frame);
    if ("camera" in item) {
      const c = item.camera;
      const words = filmCamera!.words?.(c);
      camera.cameraAction({ do: c.do, ...(c.who ? { who: c.who } : {}), ...(c.size !== undefined ? { size: c.size } : {}), ...(words ? { words } : {}) });
      await filmCamera!(camera, c);
      const move = Math.max(0, Math.round(c.move ?? 12));
      end = Math.max(end, start + move);
      if (camera.frame < start + move) await camera.hold(start + move - camera.frame);
      mark(words || cameraWords({ do: c.do, ...(c.who ? { who: c.who } : {}), ...(c.size !== undefined ? { size: c.size } : {}) }), items[i + 1], camera.frame);
      continue;
    }
    const a = item.action;
    if (a.do === "moment") {
      camera.beat(a.who);
      momentFrames.push(camera.frame);
      end = Math.max(end, start);
      continue;
    }
    const length = Math.max(1, frames(a.hold ?? lengthOf(a, 0, pacing) / FPS));
    end = Math.max(end, start + length);
    const region = regions.get(a.who);
    const landing = { do: a.do, who: a.who, ...(region ? { region } : {}) };
    const words = await named(() => gesture(camera, a, length, performer, pacing, landing, options.fixture), performer, a, { section: "clip", clip: clip.name, index: schedule.indexOf(a) });
    if (words !== null) mark(words, items[i + 1], Math.max(camera.frame, start + length));
    if (camera.frame < start + length) await camera.hold(start + length - camera.frame);
    // A verb takes what it takes: the tail is held after it, however long it filmed.
    if (verbs[a.do]) end = Math.max(end, camera.frame);
  }
  const last = end + (options.pacing?.tail ?? clip.tail ?? pacing.tail);
  if (camera.frame < last) await camera.hold(last - camera.frame);
}

/**
 * Films a take: every clip in turn, each its own shot (the camera cuts as each is named), with
 * each clip's schedule from `params` (named after the clip) or its default, its camera track likewise
 * (`<clip>-camera`, filmed through `options.filmCamera`), and the setup before a clip played
 * unfilmed, at house pacing, between the shots. With `params.clip` set, it stops after
 * that clip, and the browser adapter keeps only that clip's shot.
 */
export async function take(camera: Camera, converted: Pick<Converted, "clips" | "setups">, performer: Performer, params: Record<string, unknown> = {}, options: Omit<PlayOptions, "track"> = {}): Promise<void> {
  const pacing = { ...HOUSE_PACING, ...options.pacing };
  const only = typeof params[CLIP] === "string" && params[CLIP] !== "" ? params[CLIP] : null;
  if (only !== null && !converted.clips.some((c) => c.name === only)) throw new Error(`The take has no clip "${only}".`);
  for (const clip of converted.clips) {
    const setup = converted.setups.find((s) => s.before === clip.name);
    if (setup) {
      await camera.unfilmed(async () => {
        for (const [index, g] of setup.gestures.entries()) {
          await named(() => gesture(camera, g, Math.max(1, lengthOf(g, 0, pacing)), performer, pacing, null, options.fixture), performer, g, { section: "setup", clip: clip.name, index });
        }
      });
    }
    const track = (params[cameraTrack(clip.name)] as CameraAction[] | undefined) ?? clip.camera;
    await play(camera, clip, performer, (params[clip.name] as Action[] | undefined) ?? clip.schedule, { ...options, ...(track ? { track } : {}) });
    if (clip.name === only) break;
  }
}

export { filmingPage, type FilmingCamera, type FilmingPacing } from "./filming-page";
