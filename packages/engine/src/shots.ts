import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type {
  ColumnType,
  DataColumn,
  ExperimentSummary,
  Health,
  ReviewFlag,
  ShotDetail,
  ShotList,
  ShotMedia,
  ShotSummary,
} from "@homestudio/contract/api";
import { sanitizeShotManifest, type Experiment, type FilmDone, type ShotManifest, type ShotResult } from "@homestudio/contract";
import type { ResolvedProducer } from "./config";
import { axesOf, expandExperiment, type Combination } from "./experiments";
import { placeShots, takeAndClip, type Placed, type ShotFolder } from "./shot-case";
import { whyInvalid } from "./validate";

/**
 * The shot browser's reading of a producer's shots folder. Every stage is derived
 * from the files on every read: the folders are the truth, so there is no index
 * to drift from them.
 */

const MANIFEST = "manifest.json";
const CLIP = "clip.mp4";
const STILL = "still.png";
/** A scene recipe's shot: a templated HyperFrames sub-composition, with the files it names beside it and its thumbnail. */
const SCENE = "scene.html";
const THUMB = "thumb.png";
const DATA = "data.json";
const EXPERIMENT = "experiment.json";
const SHOT_FILES = [MANIFEST, CLIP, STILL, SCENE, DATA];

/** What the store holds that a read of a producer's shots needs: HomeStudio's own, kept apart from the shots, which stay in the producer. */
export interface ShotContext {
  /** review.json: shot id → kept or dropped. A shot it doesn't name is new. */
  review: Record<string, "kept" | "dropped">;
  /** HomeStudio's experiments for this producer, by name. */
  experiments: Map<string, Experiment>;
  /** Why a shot is outdated, by its manifest (`outdated.ts`), or null. Without it, no shot is. */
  outdated?: (manifest: ShotManifest) => Promise<string | null>;
}

/** No store: nothing is reviewed and no experiment is HomeStudio's. */
export const NO_CONTEXT: ShotContext = { review: {}, experiments: new Map() };

export type ShotFile = "clip" | "still" | "scene" | "thumb" | "data" | "manifest";
const FILE_NAMES: Record<ShotFile, string> = { clip: CLIP, still: STILL, scene: SCENE, thumb: THUMB, data: DATA, manifest: MANIFEST };

/** `ShootingRange.cs` becomes `Shooting range`; `make-fixture-shot.mjs` becomes `Make fixture shot`. */
export function recipeLabel(recipe: string): string {
  const base = recipe.split("/").pop() ?? recipe;
  const stem = base.replace(/\.(cs|mjs|js|ts|json)$/i, "");
  const words = stem
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A shot id is folder names under the shots folder. Anything else could leave it. */
export function isSafeShotId(id: string): boolean {
  if (id === "" || id.length > 300) return false;
  const parts = id.split("/");
  return parts.length <= 2 && parts.every((p) => p !== "" && p !== "." && p !== ".." && !/[\\\0]/.test(p) && !p.startsWith("."));
}

export function shotDir(producer: ResolvedProducer, id: string): string | null {
  return isSafeShotId(id) ? path.join(producer.shotsDir, ...id.split("/")) : null;
}

/** The file of a shot, if it exists and really sits under the shots folder (symlinks included). */
export async function shotFile(producer: ResolvedProducer, id: string, which: ShotFile): Promise<string | null> {
  const dir = shotDir(producer, id);
  if (!dir) return null;
  const file = path.join(dir, FILE_NAMES[which]);
  try {
    const [real, root] = await Promise.all([realpath(file), realpath(producer.shotsDir)]);
    return real.startsWith(root + path.sep) ? real : null;
  } catch {
    return null;
  }
}

/**
 * The shot a film left in `folder`, as the `done` outcome it would have answered: a manifest the
 * schema accepts, and its clip, still or scene. `notBefore` leaves out a shot filmed earlier than that
 * moment, so an old shot in a reused folder isn't taken for the one just asked for.
 */
export async function finishedShot(folder: string, notBefore?: string): Promise<FilmDone | null> {
  const manifest = await readJson(path.join(folder, MANIFEST));
  if (!manifest.ok) return null;
  const sanitized = sanitizeShotManifest(manifest.value);
  if (whyInvalid("ShotManifest", sanitized.value) !== null) return null;
  const shot = sanitized.value as ShotManifest;
  if (notBefore !== undefined && !(Date.parse(shot.filmedAt) >= Date.parse(notBefore))) return null;
  const isFile = (name: string) => stat(path.join(folder, name)).then((s) => s.isFile(), () => false);
  const media = await Promise.all([isFile(CLIP), isFile(STILL), isFile(SCENE)]);
  return media.some(Boolean) ? { state: "done", folder, manifest: shot } : null;
}

/**
 * What a film left for `folder`, as the `done` outcome it would have answered: the shot in it, or
 * else a take's shots beside it. A take never makes its own folder: each clip's shot lands as
 * `<folder>-<clip>`, its manifest naming the take (the folder's name), so a restart or a retry
 * finds a take that landed by those (HomeStudio#86). The manifests don't keep the clips' order, so
 * the shots come in their folders' order, the first standing for the take.
 */
export async function landedFilm(folder: string, notBefore?: string): Promise<FilmDone | null> {
  const single = await finishedShot(folder, notBefore);
  if (single) return single;
  const take = path.basename(folder);
  const parent = path.dirname(folder);
  const shots: { folder: string; manifest: ShotManifest }[] = [];
  for (const name of await dirs(parent)) {
    if (!name.startsWith(`${take}-`)) continue;
    const shot = await finishedShot(path.join(parent, name), notBefore);
    if (shot && (shot.manifest as { take?: unknown }).take === take) shots.push({ folder: shot.folder, manifest: shot.manifest });
  }
  const [first] = shots;
  return first ? { state: "done", folder: first.folder, manifest: first.manifest, shots } : null;
}

async function dirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

async function filesIn(dir: string): Promise<Set<string>> {
  try {
    return new Set(await readdir(dir));
  } catch {
    return new Set();
  }
}

async function readJson(file: string): Promise<{ ok: true; value: unknown } | { ok: false; reason: string }> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    return { ok: false, reason: (error as NodeJS.ErrnoException).code ?? "unreadable" };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }
}

interface ExperimentFile {
  summary: Omit<ExperimentSummary, "recipeLabel" | "defined" | "cases">;
  valuesByShot: Map<string, Record<string, unknown>>;
  /** Whether experiment.json was there and an object. */
  found: boolean;
}

/** A producer's own experiment.json, as its filming wrote it beside the shots it made (the contract's `ProducerExperimentFile`). Read leniently. */
async function readExperimentFile(dir: string, id: string, childIds: string[]): Promise<ExperimentFile> {
  const summary: ExperimentFile["summary"] = { id, about: null, recipe: null, axes: [], shotIds: childIds };
  const valuesByShot = new Map<string, Record<string, unknown>>();
  const parsed = await readJson(path.join(dir, EXPERIMENT));
  if (!parsed.ok || typeof parsed.value !== "object" || parsed.value === null) return { summary, valuesByShot, found: false };
  const e = parsed.value as Record<string, unknown>;
  if (typeof e.about === "string") summary.about = e.about;
  if (typeof e.recipe === "string") summary.recipe = e.recipe;
  if (Array.isArray(e.axes)) {
    for (const a of e.axes) {
      const axis = (a ?? {}) as Record<string, unknown>;
      if (typeof axis.name !== "string" || !Array.isArray(axis.values)) continue;
      summary.axes.push({
        name: axis.name,
        parameter: typeof axis.parameter === "string" ? axis.parameter : null,
        values: axis.values,
      });
    }
  }
  if (Array.isArray(e.shots)) {
    for (const s of e.shots) {
      const shot = (s ?? {}) as Record<string, unknown>;
      if (typeof shot.shot === "string" && shot.values && typeof shot.values === "object") {
        valuesByShot.set(shot.shot, shot.values as Record<string, unknown>);
      }
    }
  }
  return { summary, valuesByShot, found: true };
}

/** A group folder as one description both the list and a shot's detail read from. */
interface Group {
  summary: ExperimentSummary;
  /** The case (and clip) a shot of this group films, by its id (`placeShots`, HomeStudio#88). */
  placeOf(id: string): Placed | null;
  /** What its case sets, when the group says. */
  valuesOf(id: string): Record<string, unknown> | null;
  /** Whether its cases are only what its shots' folders are named: nobody wrote them down. */
  derived: boolean;
}

/** The cases a group lists: those it defines, else those its shots make. */
const casesOf = (defined: Set<string>, childIds: string[], caseOfId: (id: string) => string) =>
  defined.size ? [...defined] : [...new Set(childIds.map(caseOfId))];

/** Each shot of a group with its manifest, by the ids of its shot folders. */
const shotFoldersOf = (dir: string, childIds: string[]): Promise<ShotFolder[]> =>
  Promise.all(childIds.map(async (id) => ({ folder: id.split("/")[1]!, manifest: await readFile(path.join(dir, id.split("/")[1]!, MANIFEST), "utf8").then((t) => JSON.parse(t) as unknown, () => null) })));

/** HomeStudio's own definition of a group, over the shots in its folder (none yet, for an experiment that hasn't been filmed). */
function storedGroup(name: string, definition: Experiment, childIds: string[], shots: ShotFolder[] = []): Group {
  let combos: Combination[] = [];
  try {
    combos = expandExperiment(definition);
  } catch {
    /* a definition that no longer expands groups by its folder alone */
  }
  const values = new Map(combos.map((c) => [c.name, c.values]));
  const defined = new Set(values.keys());
  const placed = placeShots(shots, defined);
  const placeOf = (id: string) => placed.get(id.split("/")[1]!) ?? null;
  const caseOfId = (id: string) => placeOf(id)?.case ?? id.split("/")[1]!;
  return {
    summary: {
      id: name,
      about: definition.about ?? null,
      recipe: definition.recipe,
      recipeLabel: null,
      defined: "store",
      cases: casesOf(defined, childIds, caseOfId),
      axes: axesOf(definition.axes ?? {}).map(({ name: axis, parameter, values: v }) => ({ name: axis, parameter, values: v })),
      shotIds: childIds,
    },
    placeOf,
    valuesOf: (id) => values.get(caseOfId(id)) ?? null,
    derived: defined.size === 0,
  };
}

/** A group folder as HomeStudio's store defines it, else as the producer's own experiment.json does, else as its shots alone say. */
async function readGroup(dir: string, name: string, childIds: string[], context: ShotContext): Promise<Group> {
  const definition = context.experiments.get(name);
  const shots = await shotFoldersOf(dir, childIds);
  if (definition) return storedGroup(name, definition, childIds, shots);

  // The producer's own experiment.json, read leniently; its shots[].shot names the cases.
  const file = await readExperimentFile(dir, name, childIds);
  const defined = new Set([...file.valuesByShot.keys()].map((id) => id.split("/")[1]!));
  const placed = placeShots(shots, defined);
  const placeOf = (id: string) => placed.get(id.split("/")[1]!) ?? null;
  const caseOfId = (id: string) => placeOf(id)?.case ?? id.split("/")[1]!;
  return {
    summary: { ...file.summary, recipeLabel: null, defined: file.found ? "producer" : null, cases: casesOf(defined, childIds, caseOfId) },
    placeOf,
    // A take's shot is as its take's folder would be.
    valuesOf: (id) => file.valuesByShot.get(`${name}/${placeOf(id)?.as ?? id.split("/")[1]!}`) ?? null,
    derived: defined.size === 0,
  };
}

/** The recipe of a group in words: as its shots' manifests name it, else as its definition does. */
const labelOf = (summary: ExperimentSummary, shots: ShotSummary[]): string | null =>
  shots.find((s) => s.recipeLabel !== null)?.recipeLabel ?? (summary.recipe ? recipeLabel(summary.recipe) : null);

/** The ids of the shot folders in a group's folder. */
async function childrenOf(producer: ResolvedProducer, group: string): Promise<string[]> {
  const dir = path.join(producer.shotsDir, group);
  const children: string[] = [];
  for (const child of await dirs(dir)) {
    if (isShotFolder(await filesIn(path.join(dir, child)))) children.push(`${group}/${child}`);
  }
  return children;
}

async function summarize(
  producer: ResolvedProducer,
  id: string,
  group: string | null,
  placing: Group | null,
  review: ReviewFlag,
  outdated?: ShotContext["outdated"],
): Promise<{ summary: ShotSummary; manifest: ShotManifest | null }> {
  const dir = path.join(producer.shotsDir, ...id.split("/"));
  const files = await filesIn(dir);
  const media: ShotMedia = files.has(CLIP) ? "clip" : files.has(STILL) ? "still" : files.has(SCENE) ? "scene" : "none";
  const health: Health[] = [];

  let manifest: ShotManifest | null = null;
  let label: string | null = null;
  let result: ShotResult | null = null;
  if (!files.has(MANIFEST)) {
    health.push({ code: "no_manifest", level: "error", message: "manifest.json is missing, so nothing says how this shot was made." });
  } else {
    const read = await readJson(path.join(dir, MANIFEST));
    if (!read.ok) {
      health.push({ code: "bad_manifest", level: "error", message: `manifest.json can't be read: ${read.reason}` });
    } else {
      const sanitized = sanitizeShotManifest(read.value);
      const why = whyInvalid("ShotManifest", sanitized.value);
      if (why) {
        health.push({ code: "bad_manifest", level: "error", message: `manifest.json ${why}` });
      } else {
        manifest = sanitized.value as ShotManifest;
        label = sanitized.label;
        result = sanitized.result;
        if (sanitized.resultProblem) {
          health.push({ code: "bad_result", level: "warn", message: sanitized.resultProblem });
        }
      }
    }
  }
  if (media === "none") {
    health.push({ code: "no_media", level: "error", message: `None of ${CLIP}, ${STILL} or ${SCENE} is there.` });
  }
  // A scene has no data track: nothing ran to record one.
  if (!files.has(DATA) && media !== "scene") {
    health.push({ code: "no_data", level: "warn", message: "data.json is missing, so there is no data track." });
  }
  // The case and clip it films, read as marks, refills and second films read them (HomeStudio#88): a take's
  // shot (`a-again`) films its take's case with its own clip named.
  const { take, clip } = placing?.placeOf(id) ?? takeAndClip(manifest);
  const caseName = placing?.placeOf(id)?.case ?? null;
  const caseValues = placing?.valuesOf(id) ?? null;
  const values = caseValues && clip !== null ? { ...caseValues, clip } : caseValues;

  const stale = manifest && outdated ? await outdated(manifest).catch(() => null) : null;
  if (stale) health.push({ code: "outdated", level: "warn", message: stale });

  const sizes = await Promise.all(
    [CLIP, STILL, SCENE, DATA, MANIFEST].filter((f) => files.has(f)).map((f) => stat(path.join(dir, f)).then((s) => s.size, () => 0)),
  );

  const summary: ShotSummary = {
    id,
    producer: producer.id,
    name: id.split("/").pop() ?? id,
    group,
    case: caseName,
    take,
    clip,
    review,
    media,
    hasData: files.has(DATA),
    hasManifest: files.has(MANIFEST),
    recipe: manifest?.recipe ?? null,
    recipeLabel: manifest ? recipeLabel(manifest.recipe) : null,
    label,
    result,
    width: manifest?.width ?? null,
    height: manifest?.height ?? null,
    fps: manifest?.fps ?? null,
    frames: manifest?.frames ?? null,
    durationSeconds: manifest ? manifest.frames / manifest.fps : null,
    commit: manifest?.commit ?? null,
    filmedAt: manifest?.filmedAt ?? null,
    sizeBytes: sizes.reduce((a, b) => a + b, 0),
    values,
    health,
  };
  return { summary, manifest };
}

const isShotFolder = (files: Set<string>) => SHOT_FILES.some((f) => files.has(f));

/** Every shot in the producer's shots folder, and the experiments some of them belong to. */
export async function scanShots(producer: ResolvedProducer, context: ShotContext = NO_CONTEXT): Promise<ShotList> {
  const shots: ShotSummary[] = [];
  const experiments: ExperimentSummary[] = [];
  const reviewOf = (id: string): ReviewFlag => context.review[id] ?? "new";

  const top = await dirs(producer.shotsDir);
  await Promise.all(
    top.map(async (name) => {
      const dir = path.join(producer.shotsDir, name);
      const files = await filesIn(dir);
      if (isShotFolder(files) && !files.has(EXPERIMENT)) {
        shots.push((await summarize(producer, name, null, null, reviewOf(name), context.outdated)).summary);
        return;
      }
      const children = await childrenOf(producer, name);
      if (children.length === 0 && !files.has(EXPERIMENT)) return;
      const group = await readGroup(dir, name, children, context);
      const made = await Promise.all(
        children.map((id) => summarize(producer, id, name, group, reviewOf(id), context.outdated)),
      );
      const summaries = made.map((m) => m.summary);
      // Cases nobody wrote down are what its shots film, a take's shots their take's.
      if (group.derived) group.summary.cases = [...new Set(summaries.map((s) => s.case!))];
      group.summary.recipeLabel = labelOf(group.summary, summaries);
      experiments.push(group.summary);
      shots.push(...summaries);
    }),
  );

  // An experiment HomeStudio has written down and not filmed yet has no folder, or none with a shot in it.
  for (const [name, definition] of context.experiments) {
    if (experiments.some((e) => e.id === name)) continue;
    const { summary } = storedGroup(name, definition, []);
    summary.recipeLabel = labelOf(summary, []);
    experiments.push(summary);
  }

  shots.sort((a, b) => a.id.localeCompare(b.id));
  experiments.sort((a, b) => a.id.localeCompare(b.id));
  return { producer: producer.id, scannedAt: new Date().toISOString(), shots, experiments };
}

/** One shot's summary without reading its data track. Null when the folder isn't a shot. */
export async function readShotSummary(producer: ResolvedProducer, id: string, context: ShotContext = NO_CONTEXT): Promise<ShotSummary | null> {
  const dir = shotDir(producer, id);
  if (!dir || !isShotFolder(await filesIn(dir))) return null;
  const review = context.review[id] ?? "new";
  const folder = id.includes("/") ? (id.split("/")[0] ?? null) : null;
  if (!folder) return (await summarize(producer, id, null, null, review, context.outdated)).summary;
  const group = await readGroup(path.join(producer.shotsDir, folder), folder, await childrenOf(producer, folder), context);
  return (await summarize(producer, id, folder, group, review, context.outdated)).summary;
}

export function columnsOf(rows: Record<string, unknown>[]): DataColumn[] {
  const order: string[] = [];
  const stats = new Map<
    string,
    { type: ColumnType | null; min: number; max: number; first: string | undefined; constant: boolean }
  >();
  for (const row of rows) {
    for (const [name, v] of Object.entries(row)) {
      let s = stats.get(name);
      if (!s) {
        s = { type: null, min: Infinity, max: -Infinity, first: undefined, constant: true };
        stats.set(name, s);
        order.push(name);
      }
      if (v === null || v === undefined) continue;
      const type: ColumnType =
        typeof v === "number" ? "number" : typeof v === "boolean" ? "boolean" : typeof v === "string" ? "text" : "object";
      s.type ??= type;
      if (type === "number" && Number.isFinite(v)) {
        s.min = Math.min(s.min, v as number);
        s.max = Math.max(s.max, v as number);
      }
      const key = type === "object" ? JSON.stringify(v) : String(v);
      if (s.first === undefined) s.first = key;
      else if (s.first !== key) s.constant = false;
    }
  }
  return order.map((name) => {
    const s = stats.get(name)!;
    const numeric = s.type === "number" && Number.isFinite(s.min);
    return {
      name,
      type: s.type ?? "text",
      min: numeric ? s.min : null,
      max: numeric ? s.max : null,
      constant: s.constant,
    };
  });
}

export async function readShotDetail(producer: ResolvedProducer, id: string, context: ShotContext = NO_CONTEXT): Promise<ShotDetail | null> {
  const dir = shotDir(producer, id);
  if (!dir || !isShotFolder(await filesIn(dir))) return null;

  const folder = id.includes("/") ? (id.split("/")[0] ?? null) : null;
  const group = folder ? await readGroup(path.join(producer.shotsDir, folder), folder, await childrenOf(producer, folder), context) : null;
  const { summary, manifest } = await summarize(
    producer,
    id,
    folder,
    group,
    context.review[id] ?? "new",
    context.outdated,
  );
  // Only this shot is summarized here, so the group's recipe in words is the one this shot's manifest names.
  const experiment = group && { ...group.summary, recipeLabel: labelOf(group.summary, [summary]) };
  let rows = 0;
  let columns: DataColumn[] = [];
  if (summary.hasData) {
    const read = await readJson(path.join(dir, DATA));
    const why = read.ok ? whyInvalid("DataTrack", read.value) : read.reason;
    if (!read.ok || why) {
      summary.health.push({ code: "bad_data", level: "error", message: `data.json ${why ?? "is invalid"}` });
    } else {
      const data = read.value as Record<string, unknown>[];
      rows = data.length;
      columns = columnsOf(data);
      if (manifest && rows !== manifest.frames) {
        summary.health.push({
          code: "rows_differ",
          level: "warn",
          message: `data.json has ${rows} rows but the manifest says ${manifest.frames} frames.`,
        });
      }
    }
  }
  return { shot: summary, manifest, rows, columns, experiment };
}
