import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { glob, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { CatalogResponse, CheckRequest, CheckResponse, DescribeResponse, FilmFailed, FilmOutcome, FilmProgress, FilmRequest, Parameters, Problem, Reached, RecordOutcome, RecordProgress, RecordRequest, ShotManifest, Start } from "@homestudio/contract";
import type { RecipeContext, Setup, WebRecorder } from "@homestudio/contract/browser";
import type { Browser, Page } from "playwright-core";
import { findMedia } from "@homestudio/engine/media";
import { FilmCancelled, FilmTimeout, FrameCamera, FPS, type FilmedShot } from "./camera";
import { checkParameters, withDefaults } from "./check";
import { launchChromium } from "./chromium";
import { Encoder, encoderTimeout } from "./encoder";
import { HARNESS } from "./harness";
import { PAGE } from "./page";
import { catalogOf, defaultStart, lastLearned, learnCatalog, openStart, placeOf, readSource, routeRecipe, START as START_PARAMETER, withProvider } from "./provider";
import { DEFAULT_RECIPES, loadProvider, loadRecipes, providerOf, RECIPE_NAME, recorderOf, toRecipeSpec, valueTypesOf, type AnyProvider, type AnyRecipe, type RecipeModule } from "./recipes";

/** What the recipes' process is told of its producer. */
export interface HostSettings {
  id: string;
  root: string;
  /** The app's URL, without a trailing slash. */
  url: string;
  recipes?: string;
  /** Its recorder's module, relative to `root`: the config's, else `record.ts` beside the recipes. */
  recorder?: string;
  /** Its provider's module, relative to `root`: the config's, else `provider.ts` beside the recipes. */
  provider?: string;
  /** Saved route films, a glob relative to `root`: each `*.film.json` is a recipe named after its file, when there is a provider. */
  films?: string;
  /** Where what its provider's catalog learns from a film's page is kept (`.catalog.json` in its shots folder); none, nothing is learned. */
  learned?: string;
  ffmpeg?: string;
}

/** HomeStudio's own folder, where a bundled ffmpeg sits (`vendor/ffmpeg`). */
const HOMESTUDIO = fileURLToPath(new URL("../../../", import.meta.url));
/** Where page time starts in every film, so a page's own dates read the same each time. */
const START = Date.parse("2026-01-05T09:00:00.000Z");
const SIZE = { width: 1280, height: 720, scale: 1.5 };
/** The parameter a take films one of its clips alone by, and each of its shots records its own clip in (`WebRecipe`). */
const CLIP = "clip";
/** A clip's name as the end of a folder's: `Pick and play` is `pick-and-play`. */
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "clip";

const exec = promisify(execFile);
export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
export const failed = (code: Problem["code"], text: string, problems: Problem[] = []): FilmOutcome => ({ state: "failed", code, problems, message: text });
/** What each shot of a run reached: its clip, its frames, and the actions and beats that landed. */
const reachedOf = (shots: FilmedShot[]): Reached[] =>
  shots.map((s) => ({ ...(s.named ? { clip: s.named } : {}), frames: s.rows.length, actions: s.actions, beats: s.beats }));
export const stageProblem = (text: string): Problem => ({ code: "stage_failed", parameter: null, message: text });

/** The producer's commit, or null outside git. */
export async function commitOf(root: string): Promise<string | null> {
  try {
    const { stdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: root });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * A web producer's recipes, imported and run in the process this lives in: the recipes' own
 * process (see `child.ts`), where tsx is registered with the producer's tsconfig, so a recipe's
 * imports resolve as they do in its repo. Each process imports the recipes once, as they are now.
 */
export class RecipeHost {
  private providing: Promise<{ provider: AnyProvider | null; why?: string }> | null = null;

  constructor(private readonly settings: HostSettings) {}

  /** The producer's provider, imported once: none when it has no provider module, and why when its module won't import. */
  private provider(): Promise<{ provider: AnyProvider | null; why?: string }> {
    this.providing ??= (async () => {
      const { root, recipes } = this.settings;
      const loaded = existsSync(root) ? await loadProvider(path.resolve(root, this.settings.provider ?? providerOf(recipes))) : null;
      if (!loaded) return { provider: null };
      if (!loaded.ok) {
        console.warn(`HomeStudio: ${this.settings.id}'s provider is left out: ${loaded.why}`);
        return { provider: null, why: loaded.why };
      }
      return { provider: loaded.provider };
    })();
    return this.providing;
  }

  /** What its recipes' parameters can name: the provider's places, verbs and own entries; empty without one. */
  async catalog(): Promise<CatalogResponse> {
    const { provider } = await this.provider();
    const base = { contract: 1 as const, producer: this.settings.id, commit: await commitOf(this.settings.root) };
    if (!provider) return { ...base, hash: "empty", kinds: {}, entries: [] };
    const learned = this.settings.learned ? await lastLearned(this.settings.learned) : null;
    return { ...base, ...(await catalogOf(provider, this.settings.url, learned)) };
  }

  async describe(): Promise<DescribeResponse> {
    const modules = await this.load();
    for (const m of modules) if (!m.ok) console.warn(`HomeStudio: ${this.settings.id}'s recipe ${m.name} is left out: ${m.why}`);
    const usable = modules.filter((m): m is Extract<RecipeModule, { ok: true }> => m.ok);
    return {
      contract: 1,
      producer: this.settings.id,
      commit: await commitOf(this.settings.root),
      // Its file, for HomeStudio to tell a shot filmed before it changed; the built-in page has none.
      recipes: usable.map((m) => ({ ...toRecipeSpec(m.name, m.recipe), ...(path.isAbsolute(m.file) ? { file: path.relative(this.settings.root, m.file).split(path.sep).join("/") } : {}) })),
      valueTypes: valueTypesOf(usable.map((m) => m.recipe)),
    };
  }

  /** Parameters against their specs, then the recipe's own `check`. No browser. */
  async check(request: CheckRequest): Promise<CheckResponse> {
    const found = await this.find(request.recipe);
    if ("problem" in found) return { ok: false, problems: [found.problem] };
    const problems = this.problems(found.recipe, request.parameters);
    return { ok: problems.length === 0, problems };
  }

  /**
   * The recipe found and its parameters checked, then `started`, then the film itself. `cancelled`
   * is asked at every frame.
   */
  async film(
    request: FilmRequest,
    progress: (phase: string, frames?: FilmProgress["frames"]) => void,
    started: () => void,
    cancelled: () => boolean,
  ): Promise<FilmOutcome> {
    const found = await this.find(request.recipe);
    if ("problem" in found) return failed(found.problem.code, found.problem.message, [found.problem]);
    const problems = this.problems(found.recipe, request.parameters);
    if (problems.length) return failed("invalid_parameter", problems.map((p) => p.message).join(" "), problems);
    started();
    return this.shoot(found.name, found.recipe, request, progress, cancelled);
  }

  /**
   * setup, a page, stage, the camera, film, the shot (or a take's shots, one per clip) written,
   * teardown. A dry film (verify) goes the same way with an encoder that writes nothing, and ends
   * verified with what each shot reached, or failed with a picture of the page in its folder.
   */
  private async shoot(
    name: string,
    recipe: AnyRecipe,
    request: FilmRequest,
    progress: (phase: string, frames?: FilmProgress["frames"]) => void,
    cancelled: () => boolean,
  ): Promise<FilmOutcome> {
    const url = this.settings.url;
    const params = withDefaults(recipe.parameters ?? [], request.parameters);
    const size = { ...SIZE, ...(typeof recipe.size === "function" ? recipe.size(params) : recipe.size) };
    const width = Math.round(size.width * size.scale);
    const height = Math.round(size.height * size.scale);
    if (width % 2 || height % 2) return failed("stage_failed", `The recipe's size films at ${width}x${height}; both sides must be even.`);

    const folder = path.resolve(request.folder);
    const dry = request.dry === true;
    // Filmed beside the shot under a hidden name, a folder a shot, then moved into place whole, so a failed film leaves no shot.
    const work = path.join(path.dirname(folder), `.${path.basename(folder)}.filming`);
    if (!dry) {
      await rm(work, { recursive: true, force: true });
      await mkdir(work, { recursive: true });
    }

    let browser: Browser | null = null;
    let page: Page | null = null;
    let camera: FrameCamera | null = null;
    /** The clip being encoded: one ffmpeg a shot, the last one closed as the next begins. */
    let encoder: { shot: number; out: Encoder } | null = null;
    let made: Setup<unknown> | null = null;
    let fixture: Setup<unknown> | null = null;
    let step = "launching the browser";
    try {
      progress("Opening the browser");
      browser = await launchChromium((phase) => progress(phase));
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: size.scale,
        locale: "en-US",
        timezoneId: "UTC",
        colorScheme: "light",
        reducedMotion: "no-preference",
        serviceWorkers: "block",
      });
      await context.clock.install({ time: START });
      await context.addInitScript(HARNESS);

      step = "setup";
      const { provider, why } = await this.provider();
      if (why) throw new Error(`the producer's provider ${why}`);
      if (provider?.fixtures) {
        progress("Setting up");
        fixture = await provider.fixtures.setup({ context, url, params });
      }
      if (recipe.setup) {
        progress("Setting up");
        made = await recipe.setup({ context, url, params });
      }
      // A provider's producer starts at a place: the recipe's start, else the provider's default.
      const start = provider?.places?.length ? ((params[START_PARAMETER] as Start | undefined) ?? defaultStart(provider)) : undefined;
      const ctx: RecipeContext<Parameters, unknown, unknown> = {
        url,
        params,
        setup: made?.value,
        ...(fixture ? { fixture: fixture.value } : {}),
        ...(provider && start ? { start, open: (p: Page) => openStart(p, provider, start, fixture?.value, url) } : {}),
      };
      page = await context.newPage();
      step = "stage";
      progress("Staging");
      if (recipe.stage) await recipe.stage(page, ctx);
      else if (ctx.open) await ctx.open(page);
      else throw new Error("it has no stage, and its producer no place to open");
      // What only the page shows (a sample's parts and steps), for the studio's pickers: asked once, never failing the film.
      if (provider?.catalog && this.settings.learned) {
        progress("Reading the catalog");
        await learnCatalog(provider, { url, page, fixture: fixture?.value, params, recipe: name }, this.settings.learned);
      }

      step = "film";
      // The engine's ffmpeg when it was handed one, else found as the engine finds it (the setting, the bundle beside HomeStudio, the PATH).
      const ffmpeg = this.settings.ffmpeg ?? findMedia(HOMESTUDIO).ffmpeg;
      // The shot's frames, when it says how long it is; an action that runs past its end films on.
      const seconds = typeof params.seconds === "number" && params.seconds > 0 ? params.seconds : null;
      const total = seconds ? Math.round(seconds * FPS) : null;
      camera = new FrameCamera(page, {
        scale: size.scale,
        read: readSource((await this.provider()).provider, recipe),
        regions: recipe.regions ? recipe.regions.toString() : null,
        sink: async (png, shot) => {
          if (dry) return;
          if (encoder?.shot !== shot) {
            const last = encoder;
            encoder = null;
            await last?.out.close();
            await mkdir(path.join(work, String(shot)), { recursive: true });
            encoder = { shot, out: new Encoder(ffmpeg, path.join(work, String(shot), "clip.mp4"), encoderTimeout(seconds)) };
          }
          await encoder.out.write(png);
        },
        onFrame: (frames) => (total ? progress("Filming", { done: frames, total: Math.max(total, frames) }) : progress(`Filming: ${frames} frames`, null)),
        cancelled,
      });
      progress("Filming");
      await camera.open();
      await recipe.film(camera, ctx);
      const shots = camera.shots;
      if (shots.every((s) => s.rows.length === 0)) return failed("stage_failed", "The recipe filmed no frames.");
      const silent = shots.find((s) => s.rows.length === 0);
      if (silent) return failed("stage_failed", `The clip "${silent.named?.name}" filmed no frames.`);
      if (dry) return { state: "verified", reached: reachedOf(shots) };

      step = "writing the shot";
      progress("Writing the shot");
      const last = encoder as { out: Encoder } | null;
      encoder = null;
      await last?.out.close();
      // A take films one shot per clip; with `clip` set, only that clip's shot is kept.
      const only = typeof params[CLIP] === "string" && params[CLIP] !== "" ? params[CLIP] : null;
      const kept = shots.map((shot, i) => ({ shot, i })).filter(({ shot }) => shots.length === 1 || only === null || shot.named?.name === only);
      if (kept.length === 0) return failed("stage_failed", `The take filmed no clip "${only}".`);
      const take = kept.length > 1;
      const base = path.basename(folder);
      const places = kept.map(({ shot, i }) => (take ? path.join(path.dirname(folder), `${base}-${slug(shot.named?.name ?? `clip-${i + 1}`)}`) : folder));
      if (new Set(places).size < places.length) return failed("stage_failed", "The take names one clip twice, so two of its shots would share a folder.");
      const taken = take ? places.find((p) => existsSync(p)) : undefined;
      if (taken) return failed("stage_failed", `The shot folder "${path.basename(taken)}" already exists, so nothing was filmed into it.`);
      const declaresClip = (recipe.parameters ?? []).some((p) => p.name === CLIP);
      const commit = (await commitOf(this.settings.root)) ?? "unknown";
      const filmedAt = new Date().toISOString();
      const manifestOf = (shot: FilmedShot): ShotManifest => ({
        recipe: name,
        parameters: take && declaresClip && shot.named ? { ...params, [CLIP]: shot.named.name } : params,
        commit,
        fps: FPS,
        width,
        height,
        frames: shot.rows.length,
        filmedAt,
        // The picture has no pointer: the data track's is drawn over it, by a cursor cue.
        pointer: "overlay",
        url,
        about: recipe.about,
        ...(take ? { take: base } : {}),
        ...(shot.named ? { clip: shot.named } : {}),
        beats: shot.beats,
        ...(shot.actions.length ? { actions: shot.actions } : {}),
        // The camera actions filmed into the picture, so a composition never applies one again as a zoom.
        ...(shot.camera.length ? { camera: shot.camera } : {}),
      });
      const landed = kept.map(({ shot, i }, j) => ({ folder: places[j]!, manifest: manifestOf(shot), from: path.join(work, String(i)), rows: shot.rows }));
      for (const l of landed) {
        await writeFile(path.join(l.from, "data.json"), JSON.stringify(l.rows));
        await writeFile(path.join(l.from, "manifest.json"), `${JSON.stringify(l.manifest, null, 2)}\n`);
      }
      await mkdir(path.dirname(folder), { recursive: true });
      for (const l of landed) await rename(l.from, l.folder);
      const [first] = landed;
      return { state: "done", folder: first!.folder, manifest: first!.manifest, ...(take ? { shots: landed.map((l) => ({ folder: l.folder, manifest: l.manifest })) } : {}) };
    } catch (error) {
      const outcome: FilmFailed =
        error instanceof FilmCancelled ? { state: "failed", code: "stage_failed", problems: [], message: error.message }
        : error instanceof FilmTimeout ? { state: "failed", code: "timeout", problems: [], message: error.message }
        : { state: "failed", code: "stage_failed", problems: [stageProblem(`The recipe's ${step} failed: ${message(error)}`)], message: `The recipe's ${step} failed: ${message(error)}` };
      if (camera) outcome.reached = reachedOf(camera.shots);
      // The action that threw, when `perform` or `play` saw it (see `named`).
      const failedAt = (error as { failedAt?: FilmFailed["failedAt"] } | null)?.failedAt;
      if (failedAt) outcome.failedAt = failedAt;
      // A dry film shows where it stopped: the page as it was, in the folder it was given.
      if (dry && page && !(error instanceof FilmCancelled)) {
        const file = path.join(folder, "failure.png");
        const shot = await mkdir(folder, { recursive: true })
          .then(() => page!.screenshot({ path: file, type: "png", timeout: 10_000 }))
          .then(() => true, () => false);
        if (shot) outcome.screenshot = file;
      }
      return outcome;
    } finally {
      (encoder as { out: Encoder } | null)?.out.kill();
      if (made?.teardown) await made.teardown().catch((error) => console.warn(`HomeStudio: ${name}'s teardown failed: ${message(error)}`));
      if (fixture?.teardown) await fixture.teardown().catch((error) => console.warn(`HomeStudio: the provider's fixture teardown failed: ${message(error)}`));
      await browser?.close().catch(() => undefined);
      if (!dry) await rm(work, { recursive: true, force: true });
    }
  }

  /**
   * A recording (HomeStudio#95): its name checked against the recipes there are, then the
   * producer's own recorder, which keeps the performance and writes its recipe on Done; then that
   * recipe, which must load like any other.
   */
  async record(request: RecordRequest, progress: (p: RecordProgress) => void, signal: AbortSignal): Promise<RecordOutcome> {
    const { name } = request;
    const refuse = (text: string): RecordOutcome => ({ state: "failed", message: text });
    if (!RECIPE_NAME.test(name)) return refuse(`A recording's name is its recipe's: lowercase letters and digits with single dashes, not "${name}".`);
    if (request.headless && !request.script) return refuse("Only a scripted performance can be recorded without a window.");
    if ((await this.load()).some((m) => m.name === name)) return refuse(`${this.settings.id} has a recipe called "${name}" already: name the recording something else.`);
    if (request.start) {
      // Where it starts is one of the provider's places; the recorder is given the request as it is, start and fixture parameters included.
      const { provider } = await this.provider();
      if (!provider?.places?.length) return refuse(`${this.settings.id} has no places to start a recording at.`);
      try {
        placeOf(provider, request.start.place);
      } catch (error) {
        return refuse(message(error));
      }
    }
    const file = path.resolve(this.settings.root, this.settings.recorder ?? recorderOf(this.settings.recipes));
    let recorder: WebRecorder;
    try {
      const mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
      // A CommonJS module's exports come back as `default`, so its own default export is `default.default`.
      let found = mod.default as { record?: unknown; default?: unknown } | undefined;
      if (found && typeof found.record !== "function" && "default" in found) found = found.default as typeof found;
      if (typeof found?.record !== "function") return refuse(`${path.basename(file)} exports no recorder: export default { record } satisfies WebRecorder.`);
      recorder = found as WebRecorder;
    } catch (error) {
      return refuse(`${path.basename(file)} doesn't import: ${message(error)}`);
    }
    let outcome: RecordOutcome;
    try {
      outcome = await recorder.record(request, { url: this.settings.url, progress, signal });
    } catch (error) {
      return refuse(`The recorder failed: ${message(error)}`);
    }
    if (outcome?.state !== "done") return outcome?.state === "cancelled" || outcome?.state === "failed" ? outcome : refuse("The recorder answered nothing HomeStudio knows.");
    const found = await this.find(outcome.recipe);
    if ("problem" in found) return refuse(`The performance is kept in ${outcome.performance}, but the recipe written from it can't be filmed: ${found.problem.message}`);
    return outcome;
  }

  private problems(recipe: AnyRecipe, parameters: Parameters): Problem[] {
    const problems = checkParameters(recipe.parameters ?? [], recipe.valueTypes ?? [], parameters);
    if (problems.length || !recipe.check) return problems;
    try {
      return recipe.check(withDefaults(recipe.parameters ?? [], parameters));
    } catch (error) {
      return [{ code: "invalid_parameter", parameter: null, message: `The recipe's check failed: ${message(error)}` }];
    }
  }

  /**
   * The producer's own recipe modules, each as its provider has it (a start, the fixture's
   * parameters, its verbs in a schedule), then the built-in `page` and, with a provider, `route`,
   * each unless one of its own is called that.
   */
  private async load(): Promise<RecipeModule[]> {
    const { root, recipes } = this.settings;
    const { provider } = await this.provider();
    const own = (existsSync(root) ? await loadRecipes(root, recipes ?? DEFAULT_RECIPES) : []).map((m) => (m.ok ? { ...m, recipe: withProvider(m.recipe, provider) } : m));
    const builtIn: RecipeModule[] = [
      { name: "page", file: "(built in)", ok: true, recipe: PAGE as AnyRecipe },
      ...(provider ? [{ name: "route", file: "(built in)", ok: true as const, recipe: withProvider(routeRecipe(provider), provider) }] : []),
    ];
    // A recipe file of its own wins over a film of the same name, and both over a built-in.
    const films = provider && this.settings.films && existsSync(root) ? (await loadFilms(root, this.settings.films, provider)).filter((f) => !own.some((m) => m.name === f.name)) : [];
    const before = [...own, ...films];
    return [...before, ...builtIn.filter((b) => !before.some((m) => m.name === b.name))];
  }

  /** One recipe, or the problem that says why it can't be filmed. */
  private async find(name: string): Promise<{ name: string; recipe: AnyRecipe } | { problem: Problem }> {
    const found = (await this.load()).find((m) => m.name === name);
    if (!found) return { problem: { code: "unknown_recipe", parameter: null, message: `${this.settings.id} has no recipe "${name}".` } };
    if (!found.ok) return { problem: stageProblem(found.why) };
    return { name: found.name, recipe: found.recipe };
  }
}

/** A film file's name, and so its recipe's: the file's, without `.film.json`. */
const filmName = (file: string) => path.basename(file).replace(/\.film\.json$/, "");

/**
 * Saved route films as recipes: the built-in `route` recipe with the film's start, fixture
 * parameters and schedule as its defaults. A film file is `{ about?, start?, fixture?, schedule }`;
 * one that doesn't read, or whose name isn't a recipe's, is left out and says why.
 */
export async function loadFilms(root: string, pattern: string, provider: AnyProvider): Promise<RecipeModule[]> {
  const files: string[] = [];
  for await (const file of glob(pattern, { cwd: root })) files.push(path.resolve(root, file));
  files.sort();
  return Promise.all(
    files.map(async (file): Promise<RecipeModule> => {
      const name = filmName(file);
      const bad = (why: string): RecipeModule => ({ name, file, ok: false, why });
      if (!RECIPE_NAME.test(name)) return bad(`"${name}" isn't a recipe's name: lowercase letters and digits with single dashes.`);
      let film: { about?: unknown; start?: unknown; fixture?: unknown; schedule?: unknown };
      try {
        film = JSON.parse(await readFile(file, "utf8"));
      } catch (e) {
        return bad(`it isn't JSON: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (typeof film !== "object" || film === null || !Array.isArray(film.schedule)) return bad("it has no `schedule` list.");
      const base = withProvider(routeRecipe(provider), provider);
      const fixture = typeof film.fixture === "object" && film.fixture !== null ? (film.fixture as Record<string, unknown>) : {};
      const given: Record<string, unknown> = { ...fixture, schedule: film.schedule, ...(film.start ? { start: film.start } : {}) };
      const parameters = (base.parameters ?? []).map((p) => (p.name in given ? { ...p, default: given[p.name] } : p));
      const about = typeof film.about === "string" ? film.about : `The saved film ${name}: its start, its fixture and its schedule are the defaults.`;
      return { name, file, ok: true, recipe: { ...base, about, parameters } as AnyRecipe };
    }),
  );
}
