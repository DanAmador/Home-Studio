/// <reference lib="dom" />
/**
 * What a web producer writes so HomeStudio's browser adapter can film it. Types only.
 *
 * A web producer keeps its recipes in its own repo, one module per recipe
 * (`<name>.recipe.ts`, default-exporting a `WebRecipe`). HomeStudio imports each module in a
 * process of its own for that producer, with the producer's tsconfig, as ES or CommonJS as the
 * producer's repo loads it, so a recipe may import the producer's own code
 * (its page objects, its login). A recipe gets the page, the camera and its parameters as
 * arguments; `import type` from here is erased. The one thing it may import from HomeStudio at run
 * time is the performance converter, `@homestudio/adapter-browser/performance`, which turns a
 * recorded performance into its default schedules and plays them through the producer's vocabulary.
 *
 * HomeStudio owns the browser, the frame-locked camera, the shot folder and the data track. The
 * recipe owns what only its app knows: how to sign in, what to open, when the page is ready, and
 * what to do on camera.
 */
import type { BrowserContext, Locator, Page } from "playwright-core";
import type { CatalogEntry, CatalogKind, ParameterSpec, Parameters, Problem, ValueTypeSpec } from "./generated";
import type { RecordOutcome, RecordProgress, RecordRequest, Start } from "./producer";

/**
 * A web producer's entry in `homestudio.config.json`, past the keys every producer has
 * (`id`, `name`, `path`, `adapter: "browser"`, `shotsDir`). The adapter reads these from `settings`.
 * A website may leave out `path`: its recipes and shots then live in HomeStudio's store, under
 * `sites/<id>/recipes/` and `sites/<id>/shots/`, as a site added by its URL in the studio does.
 * Every website also has the browser adapter's built-in `page` recipe.
 */
export interface BrowserProducerSettings {
  /** Where the producer's app answers, e.g. `http://localhost:4200`. HomeStudio never starts the app. */
  url: string;
  /** The recipe modules, as a glob relative to the producer's path. Default `homestudio/*.recipe.ts`. */
  recipes?: string;
  /** The tsconfig whose `paths` the recipes' imports resolve through, relative to the producer's path. Default `tsconfig.json`. */
  tsconfig?: string;
  /** Its recorder's module (a `WebRecorder`), relative to the producer's path. Default `record.ts` in the recipes' folder; none there, no Record. */
  recorder?: string;
  /** Its provider's module (a `WebProvider`), relative to the producer's path. Default `provider.ts` in the recipes' folder; none there, no provider. */
  provider?: string;
  /** Saved route films, a glob relative to the producer's path (`homestudio/films/*.film.json`): each is a recipe named after its file, with its start, fixture and schedule as defaults. Needs a provider. */
  films?: string;
}

/** The page's size in CSS px and how many device px each one films at. Default 1280x720 at 1.5, a 1920x1080 shot. */
export interface WebShotSize {
  width: number;
  height: number;
  scale?: number;
}

/** Given to `setup`, before any page is open. */
export interface SetupContext<P extends Parameters = Parameters> {
  /** The browser context the film runs in, already on HomeStudio's fixed clock, viewport and locale. */
  context: BrowserContext;
  /** The producer's `url`. */
  url: string;
  params: P;
}

/** What `setup` made, for the later steps, and how to undo it. */
export interface Setup<S = undefined> {
  /** Anything the later steps need: a signed-in user, a product's id. */
  value: S;
  /** Runs once the film has ended, whether it filmed, failed or was cancelled. */
  teardown?(): Promise<void>;
}

/** Given to `stage` and `film`. */
export interface RecipeContext<P extends Parameters = Parameters, S = undefined, F = unknown> {
  url: string;
  params: P;
  /** `setup`'s value, or undefined when the recipe has no setup. */
  setup: S;
  /** The provider's fixture (its `fixtures.setup` value), or undefined when the producer has no provider or it makes none. */
  fixture?: F;
  /** Where the film starts, its `start` parameter: one of the provider's places and its params. */
  start?: Start;
  /** Opens `start` on `page` as its place opens, and resolves once it's ready. What a recipe with no `stage` does. */
  open?(page: Page): Promise<void>;
}

/** A point on the page, in CSS px. */
export interface Point {
  x: number;
  y: number;
}

/** Where the pointer goes: an element (its centre, or a share of its box) or a point. */
export type Target = Locator | Point | { locator: Locator; at: { x: number; y: number } };

/**
 * The frame-locked camera. Page time stands still between frames: every call films whole
 * frames at 30 fps, each one a screenshot of a page that has stopped moving, with its data row
 * read from the same paused page. No pointer is drawn into the shot: each row records it, and a
 * composition's `cursor` cue draws it (the manifest says `pointer: "overlay"`).
 *
 * The app's own waits run in page time, so `locator.waitFor()` inside `film` can hang: nothing
 * advances between frames. Film until a condition holds instead (`until`).
 */
export interface Camera {
  /** The page being filmed. Read it; act on it through the camera, so every change lands on a frame. */
  readonly page: Page;
  /** Frames filmed so far in this shot. */
  readonly frame: number;

  /** Films `frames` frames with nothing else happening. */
  hold(frames: number): Promise<void>;
  /**
   * Films frames until `done` is true, checking once per frame, and returns how many it filmed.
   * Fails the film after `max` frames (default 450, 15 s).
   */
  until(done: () => boolean | Promise<boolean>, options?: { max?: number }): Promise<number>;
  /** Eases the pointer to a target over `frames` frames (default 18), following it if it moves. Waits for it to appear, filming. */
  moveTo(target: Target, options?: { frames?: number }): Promise<void>;
  /** Clicks where the pointer is, then films `after` frames (default 12). */
  click(options?: { after?: number; button?: "left" | "right"; count?: 1 | 2 }): Promise<void>;
  /** Presses at the pointer, eases to the target (or along a path of points, through each in turn) over `frames` frames, and releases. */
  drag(to: Target | Point[], options?: { frames?: number }): Promise<void>;
  /** Types into whatever has focus, `perKey` frames a character (default 2). */
  type(text: string, options?: { perKey?: number }): Promise<void>;
  /** Presses one key or chord, e.g. `Enter` or `Control+A`, then films `after` frames (default 6). */
  press(key: string, options?: { after?: number }): Promise<void>;
  /** Scrolls the element under the pointer by `dy` CSS px over `frames` frames (default 18). */
  scroll(dy: number, options?: { frames?: number }): Promise<void>;
  /** Runs `run` in slow motion: page time advances 1/`factor` of a frame per frame. */
  slow(factor: number, run: () => Promise<void>): Promise<void>;
  /** Runs `run` with the camera off: page time still advances, but no frames are filmed or read. */
  unfilmed(run: () => Promise<void>): Promise<void>;
  /** Names the next frame filmed. It lands in that frame's row as `beat`, and in the manifest's beats. */
  beat(name: string): Camera;
  /** Adds a note to the next frame's row, for people. */
  note(text: string): Camera;
  /**
   * Names the next frame filmed as where an action lands: its words go in that row's `action`
   * (a data-track event), and the manifest's `actions` list it with its frame, verb, who and region.
   */
  act(action: ActionLanding): Camera;
  /**
   * Names the next frame filmed as where a camera action filmed into the picture begins (HomeStudio#98):
   * its words ("frame Details, close") go in that row's `camera` (a data-track event), and the manifest's
   * `camera` lists it, so a composition never applies it again as a zoom. Words left out are made from
   * its verb, who and size.
   */
  cameraAction(action: CameraLanding): Camera;
  /**
   * Measures `target`'s box on every frame from now on, as `name` in each row's `regions` (null while it isn't on the page).
   * With `acted`, it is also what the action just landed acted on: that action's region, when it has none (a helper verb's
   * first click), so the camera can frame it.
   */
  region(name: string, target: Locator, options?: { acted?: boolean }): Camera;
  /**
   * Names the clip this shot films, and its title, for the manifest. Naming another clip once this
   * one has frames cuts: its shot ends, and a new shot begins for the new clip, at frame 0 and t 0,
   * with its own beats, actions and regions (a recipe's `regions` go on). A film that names several
   * clips this way is a take: one run, one shot per clip, each written beside the folder HomeStudio
   * named, as `<folder>-<clip>`, its manifest naming the take (that folder's name) and its clip.
   */
  clip(name: string, title?: string): Camera;
}

/** What an action did, as `act` records it: its verb, its who (a vocabulary key), its words ("Click Details": what it acted on as the producer's vocabulary names it, else as the page does, else its key), and the region who is measured as. */
export interface ActionLanding {
  do: string;
  who: string;
  words: string;
  region?: string;
}

/** A camera action as `cameraAction` records it: its verb, what it framed (its who), its shot size, and its words. */
export interface CameraLanding {
  do: string;
  who?: string;
  size?: "wide" | "medium" | "close" | number;
  words?: string;
}

/**
 * One recipe of a web producer: a module's default export. Its name is the module's file name
 * without `.recipe.ts`. Write it as `export default { ... } satisfies WebRecipe<P, S>`.
 *
 * The steps, in order: `setup`, a fresh page on the running clock, `stage`, the camera opens
 * (the clock pauses), `film`, the shot is written, `teardown`.
 *
 * A recipe that films a take (several clips, `Camera.clip`) declares a parameter named `clip`, a
 * choice of its clips, so each of its shots can be filmed again alone: set, only the shot of that
 * clip is kept (the clips before it are filmed as in the take, then dropped), and each shot of a
 * take records its own clip there, so its case films that shot. The converter's `take` does both.
 */
export interface WebRecipe<P extends Parameters = Parameters, S = undefined> {
  /** One sentence, for people. */
  about: string;
  /** The parameters it takes, typed. A parameter's value reaches `params` already checked against its type. */
  parameters?: ParameterSpec[];
  /**
   * The value types its parameters name (`{ kind: "values", name }`), such as a schedule of
   * actions. They join `describe.valueTypes`, and each value is checked against its fields before
   * it reaches `params`, unchanged.
   */
  valueTypes?: ValueTypeSpec[];
  /** Its own rules that span parameters, in words. `check` enforces them. */
  rules?: string[];
  /** Enforces `rules` without a browser: the problems, or none. */
  check?(params: P): Problem[];
  /** The page's window and how many device px each CSS px films at; or that, from the parameters, when the picture's size is one (a view). */
  size?: WebShotSize | ((params: P) => WebShotSize);
  /** Makes what the film needs in the app (signs in, creates a throwaway product). Runs before the page opens. */
  setup?(context: SetupContext<P>): Promise<Setup<S>>;
  /**
   * Opens the page and brings it to where the shot begins, on the running clock, unfilmed. It
   * resolves when the page is ready: loaded, settled, nothing spinning. A producer with a provider
   * may leave it out: its `start` place is opened (`RecipeContext.open`).
   */
  stage?(page: Page, context: RecipeContext<P, S>): Promise<void>;
  /** What happens on camera. The shot is every frame filmed until it resolves. */
  film(camera: Camera, context: RecipeContext<P, S>): Promise<void>;
  /**
   * The recipe's own fields for each frame's data row, read in the page. It is sent to the page
   * as source, so it can't use anything from the module around it.
   */
  read?(): Record<string, unknown>;
  /**
   * Boxes to measure on each frame, read in the page like `read`. Each lands in the row's
   * `regions` in shot px, or null when the element isn't there.
   */
  regions?(): Record<string, Element | null>;
}

/**
 * Every web shot's data row: frame, page time, and what the camera knows, then the recipe's
 * `read` fields beside them.
 */
export interface WebDataRow {
  frame: number;
  /** Shot time in seconds; it advances slower than `frame / 30` in slow motion. */
  t: number;
  speed: number;
  /** Where the pointer is, in shot px as the regions are, and whether it's pressed. Shots filmed before `pointer: "overlay"` in their manifest have it in CSS px, and their pointer drawn into the picture. */
  pointer: { x: number; y: number; down: boolean };
  regions?: Record<string, [x: number, y: number, width: number, height: number] | null>;
  beat?: string;
  note?: string;
  /** The words of the action that lands on this frame. */
  action?: string;
  /** Its verb and who (`click:testid:details`), which name its event in a mark's pin while its words may change. */
  action_key?: string;
  /** The words of the camera action filmed into the picture that begins on this frame. */
  camera?: string;
  /** Its verb and who (`frame:testid:details`), which name its event. */
  camera_key?: string;
  [field: string]: unknown;
}

/** Given to a recorder's `record`. */
export interface RecordContext {
  /** The producer's `url`. */
  url: string;
  /** Says how the recording goes: the app open, each clip started and stopped, each moment. */
  progress(progress: RecordProgress): void;
  /** Aborted when HomeStudio cancels: close the window, keep nothing, answer `cancelled`. */
  signal: AbortSignal;
}

/**
 * A web producer's recorder (HomeStudio#95): its module's default export, `record.ts` beside its
 * recipes unless its config names another. It runs in the recipes' own process, so it may use the
 * producer's own recorder as it is: open the app in a window of its own, let a person (or a script,
 * `request.script`) play a performance, and on Done keep the performance where the producer keeps
 * them and write a recipe module from it beside the others, for the owner to edit. HomeStudio then
 * describes that recipe like any other.
 */
export interface WebRecorder {
  record(request: RecordRequest, context: RecordContext): Promise<RecordOutcome>;
}

// ---- the provider: a web producer's own places, verbs and words

/**
 * The producer's words for what can be acted on: what a key names on its
 * page, a Locator or a point of one, or null when it names nothing it knows. HomeStudio answers
 * `here:x,y` and `page` itself. A vocabulary is for a thing to click on; anything more is a verb.
 *
 * `nameOf`, when a producer gives it, is what the app calls what a key names ("the Details button"),
 * for an action's words: it wins over the name the page gives the target, and answering nothing
 * leaves the page's. Set it on the function: `vocabulary.nameOf = (who) => …`.
 */
export type Vocabulary = ((who: string, page: Page) => Target | null) & {
  nameOf?: (who: string) => string | null | undefined;
};

/**
 * One action of a schedule, as a recipe's `webAction` value type holds it: when (`t`, seconds of the
 * clip), on whom (`who`), what (`do`: a house verb such as click or type, or one of the provider's
 * verbs), how long (`hold`), and the payload its verb takes (the house's `text`, `key`, `path`, `dy`,
 * or a provider verb's own `fields`).
 */
export interface WebAction {
  t?: number;
  who: string;
  do: string;
  hold?: number;
  [field: string]: unknown;
}

/**
 * A web producer's provider: its module's default
 * export, `provider.ts` beside its recipes unless its config names another. It runs in the recipes'
 * own process, so it may import the producer's own code: its e2e suite's helpers, its page objects.
 * Recipes keep working without one; with one, a schedule names the app's own operations, and every
 * recipe of the producer can start at any of its places.
 */
export interface WebProvider<F = unknown> {
  /**
   * The app's origins by name, for places on more than one (`composer`, `viewer`). A place on an app
   * not named here opens on the producer's `url`. A function is given that `url` at run time, so an
   * origin can be derived from it (the viewer on the composer's host).
   */
  apps?: Record<string, string> | ((url: string) => Record<string, string>);
  /** Where a film or a recording starts when nothing names a place: one of `places`, with its params. Left out, the first place. */
  start?: Start;
  /**
   * Value types its verbs' fields and its places' params name (`{ kind: "value", name: "cameraView" }`):
   * declared beside every recipe's own (a recipe's of the same name wins) and the built-in `route` recipe's.
   */
  valueTypes?: ValueTypeSpec[];
  /** What a film needs made before its page opens (the user signed in, a product from a sample): typed parameters every recipe of the producer takes, and a teardown. */
  fixtures?: { parameters: ParameterSpec[]; setup(context: SetupContext): Promise<Setup<F>> };
  /** Where a film or a recording can start: an app's route with its parameters, and how it's opened and known ready. */
  places?: Place<F>[];
  /** What a schedule can do besides the house pointer verbs, by the name a schedule's `do` gives: test helpers, and commands where the app has them. */
  verbs?: Record<string, Verb<F>>;
  /** Words for a thing to click on, for the house verbs and a verb's `who`. */
  vocabulary?: Vocabulary;
  /** Per-frame fields for the data track, read in the page as a recipe's `read` is, before the recipe's own. Sent as source: it can't use the module around it. */
  state?(): Record<string, unknown>;
  /** Why an action that failed is not version-proof (it names something by its locator, a point, a hook, a style), or null when it is. Asked when an action of a stage, a setup or a clip throws; the answer joins the failure. */
  residueOf?(action: WebAction): string | null;
  /**
   * Entries its parameters can name beyond its places and verbs, with their kinds. Asked without a
   * page for what it always offers (its samples); and during every film and Verify, once the stage
   * is done, with the live page, its fixture and the film's parameters, for what only a page shows
   * (that sample's parts and steps). HomeStudio keeps what a page added, by the fixture's
   * parameters, and offers the last of it, marked learned, beside what it always offers. A throw or
   * a slow answer there never fails the film.
   */
  catalog?(context: ProviderCatalogContext<F>): Promise<ProviderCatalog>;
}

/** What a provider's `catalog` is asked with: the producer's url, and in a film the page, once staged. */
export interface ProviderCatalogContext<F = unknown> {
  url: string;
  /** A film's page after its stage, on the running clock; absent when the studio asks. */
  page?: Page;
  /** That film's fixture. */
  fixture?: F;
  /** That film's parameters, its fixture's among them. */
  params?: Parameters;
}

/** What a provider's `catalog` adds: its own kinds and their entries. */
export interface ProviderCatalog {
  kinds?: Record<string, CatalogKind>;
  entries: CatalogEntry[];
}

/** One place of the app: a route with its parameters, opened and known ready by a helper the app's tests already use. */
export interface Place<F = unknown> {
  id: string;
  title: string;
  about?: string;
  /** Which of the provider's `apps` it is on; none, the producer's `url`. */
  app?: string;
  /** Its route on that origin, `:name` a parameter and `:name?` one that may be left out: `/explorer/product/:productId/:tab?`. A needed one is filled from `params`, else from the fixture's field of its name; an optional one from `params` only, and left out (with its slash) when they don't name it. */
  route: string;
  /** The parameters its route takes that the fixture doesn't fill. */
  params?: ParameterSpec[];
  /** Opens it, on the running clock, and resolves once it's ready; `url` is its route filled in. Left out, the page goes to `url` and waits for its load. */
  open?(page: Page, args: { fixture: F; params: Record<string, unknown>; url: string }): Promise<void>;
}

/**
 * One of the producer's own operations, named by a schedule's `do`: a test helper, or a command.
 * Filmed, `run` is given the filming page, which films what the helper does as it is: its clicks go
 * through the camera's pointer, its waits film frames in page time until they hold, its
 * `waitForTimeout` holds frames. Unfilmed (a recipe's stage), the real page. One definition serves both.
 */
export interface Verb<F = unknown> {
  title: string;
  about?: string;
  /** Its arguments, as fields of the schedule's action, typed for the studio's inspector. */
  fields?: ParameterSpec[];
  /** The catalog kind its `who` names (`part`, `step`, `place`), when it names one. */
  who?: string;
  /** Whether it is a test helper or one of the app's commands, as its catalog entry is tagged. Left out, a command when it has `settled`, else a helper. */
  kind?: "helper" | "command";
  /** Does it. A helper verb is one line: `run: (page, a) => requestReview(page, a.email as string)`. */
  run(page: Page, action: WebAction, fixture: F): Promise<void>;
  /**
   * In the page: is the app done with it? Only a verb that doesn't wait for itself needs it (a
   * command); it's checked once a frame. Sent as source: it can't use the module around it.
   */
  settled?(): boolean;
  /** Where the pointer goes, and shows a press, before a verb that doesn't click for itself (a command): the row, the button. On the real page. */
  subject?(action: WebAction, page: Page): Target | null;
}
