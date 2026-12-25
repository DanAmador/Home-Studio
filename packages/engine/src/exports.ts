import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { reveal, revealCommand } from "./processes";
import type { Export, ExportShot, ExportsView, LinkedFootage, MadeBy, RenderJob, RenderJobState, RenderRecord, ShotLineage } from "@homestudio/contract/api";
import type { ResolvedProducer } from "./config";
import { SHOT_SEGMENT } from "./experiments";
import { FORMAT_DIR, listRenders } from "./renders";
import { scanShots, shotFile, type ShotContext } from "./shots";
import type { ZipEntry } from "./zip";

/**
 * Exports: every render of every composition as one list (`GET /api/exports`). The renders are the folders under
 * `<store>/renders` and their `render.json`; the jobs are the render lane's, for what has no folder (waiting, running,
 * failed, cancelled). Nothing is kept of its own, so the list can't drift from either.
 */

/** A shot a render played, as `render.json` names it. */
export interface ShotRef {
  producer: string;
  shot: string;
}

/** What the shots' folders say of each shot now, by `<producer>/<shot>`; a shot it doesn't answer is one that's gone. */
export type LineageReader = (refs: ShotRef[]) => Promise<Map<string, ShotLineage>>;

/** What a composition's scenes play now: the cases each scene's elements name, by slot, and the composition's newest edit. */
export interface SceneFootage {
  head: string | null;
  slots: ReadonlyMap<string, readonly LinkedFootage[]>;
}

export interface ExportSources {
  /** `<store>/renders`. */
  root: string;
  /** Each composition's title, by name; a composition it lacks is gone. */
  titles: ReadonlyMap<string, string>;
  /** The render each composition ships in each format (its `delivery.json`), by composition then format. Without it, nothing ships. */
  ships?: ReadonlyMap<string, Readonly<Record<string, string>>>;
  /** The render lane's jobs: the live ones and the ones that ended. */
  jobs: readonly RenderJob[];
  /** Without it, no shot has a lineage. */
  lineage?: LineageReader;
  /** What a composition's scenes play now; null when the composition is gone. Without it, no scene lists footage. */
  footage?: (composition: string) => Promise<SceneFootage | null>;
  /** The cuts' names now, by id, of a source composition (its `cuts.json`); without it, an export keeps the name its render.json holds. */
  cutNames?: (composition: string) => Promise<ReadonlyMap<string, string>>;
}

export interface ExportQuery {
  composition?: string;
  format?: string;
  state?: RenderJobState;
  batch?: string;
  /** Only what a workflow run made (its id). */
  run?: string;
  /** Only what started (or, waiting, was asked for) at or after this moment, ISO. */
  since?: string;
  limit?: number;
  /** Follow each shot to its recipe and case. */
  lineage?: boolean;
}

const lineageKey = (ref: ShotRef) => `${ref.producer}/${ref.shot}`;

const GONE: ShotLineage = { found: false, recipe: null, recipeLabel: null, experiment: null, case: null, take: null, clip: null, parameters: null, values: null, commit: null, filmedAt: null };

const encode = (parts: (string | null)[]) => parts.filter(Boolean).map((p) => encodeURIComponent(p!)).join("/");

/** A render on disk's id: its folders, as the renders routes name them. */
const pathId = (composition: string, format: string | null, render: string) => [composition, format, render].filter(Boolean).join("/");

const shotsOf = (record: RenderRecord): ExportShot[] => record.shots.map((s) => ({ ...s }));

/** What an export renders, and what to call it: the cut's name now, else the one its render kept, else the cut's label, else the render's label, else the composition's title. */
function whatOf(composition: string, cut: string | null, kept: string | undefined, label: string | null, title: string | null, now: ReadonlyMap<string, string> | undefined): Pick<Export, "of" | "name"> {
  return { of: { composition, ...(cut ? { cut } : {}) }, name: (cut ? (kept ?? now?.get(cut)) : undefined) ?? label ?? title ?? composition };
}

function ofRecord(record: RenderRecord, job: RenderJob | undefined, title: string | null, ships: boolean, names?: ReadonlyMap<string, string>): Export {
  const format = record.format ?? null;
  return {
    ...whatOf(record.composition, record.cut ?? job?.cut ?? null, record.name ?? job?.name, record.label, title, names),
    ships,
    id: pathId(record.composition, format, record.id),
    composition: record.composition,
    title,
    format,
    render: record.id,
    label: record.label,
    state: "done",
    quality: record.quality,
    range: record.range ?? null,
    batch: record.batch ?? null,
    run: record.run ?? job?.run ?? null,
    cut: record.cut ?? job?.cut ?? null,
    width: record.width,
    height: record.height,
    seconds: record.seconds,
    bytes: record.bytes,
    file: record.file ? `/api/renders/${encode([record.composition, format, record.id])}/${record.file}` : null,
    // A stills render (a carousel) lists its slides where an mp4 would be; its `stills.json` is served beside them.
    ...(record.files ? { files: record.files.map((f) => `/api/renders/${encode([record.composition, format, record.id])}/${f}`) } : {}),
    progress: null,
    error: null,
    ...(record.warning ? { warning: record.warning } : {}),
    job: job?.id ?? null,
    requestedBy: job?.requestedBy ?? null,
    ...madeByOf(record, job),
    enqueuedAt: job?.enqueuedAt ?? null,
    startedAt: record.startedAt,
    endedAt: job?.endedAt ?? null,
    renderSeconds: record.renderSeconds,
    hyperframes: record.hyperframes,
    commits: record.commits,
    shots: shotsOf(record),
  };
}

/**
 * What made a render (352): its render.json's, else its job's; one made by a run before this was kept is the run's, as its `run`
 * says (R6). Nothing is guessed for any other older render.
 */
function madeByOf(record: RenderRecord, job: RenderJob | null | undefined): { madeBy?: MadeBy } {
  const made = record.madeBy ?? job?.madeBy ?? (record.run ? { by: "run" as const, at: record.startedAt, run: record.run } : undefined);
  return made ? { madeBy: made } : {};
}

function ofJob(job: RenderJob, title: string | null, names?: ReadonlyMap<string, string>): Export {
  return {
    ...whatOf(job.composition, job.cut ?? null, job.name, job.label, title, names),
    // A render that has no folder yet can't be the one that ships.
    ships: false,
    id: job.id,
    composition: job.composition,
    title,
    format: job.format,
    render: job.render,
    label: job.label,
    state: job.state,
    quality: job.quality,
    range: job.range ?? null,
    batch: job.batch ?? null,
    run: job.run ?? null,
    cut: job.cut ?? null,
    width: null,
    height: null,
    seconds: null,
    bytes: null,
    file: null,
    progress: job.progress,
    error: job.error,
    ...(job.warning ? { warning: job.warning } : {}),
    job: job.id,
    requestedBy: job.requestedBy,
    ...(job.madeBy ? { madeBy: job.madeBy } : {}),
    enqueuedAt: job.enqueuedAt,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    renderSeconds: null,
    hyperframes: null,
    commits: { homestudio: job.commits.homestudio, producers: {} },
    shots: [],
  };
}

/** The moment an export happened, for ordering and `since`: when it started, else when it was asked for. */
const when = (e: Export) => e.startedAt ?? e.enqueuedAt ?? "";

const LIVE_ORDER: Partial<Record<RenderJobState, number>> = { rendering: 0, queued: 1 };

/** Every composition with renders on disk. */
async function compositionsWithRenders(root: string): Promise<string[]> {
  try {
    return (await readdir(root)).filter((name) => SHOT_SEGMENT.test(name));
  } catch {
    return [];
  }
}

export async function listExports(sources: ExportSources, query: ExportQuery = {}): Promise<ExportsView> {
  const names = query.composition ? [query.composition] : await compositionsWithRenders(sources.root);
  const records = (await Promise.all(names.map((name) => listRenders(sources.root, name)))).flat();
  const title = (composition: string) => sources.titles.get(composition) ?? null;

  const jobs = sources.jobs.filter((j) => !query.composition || j.composition === query.composition);
  const made = new Map<string, RenderJob>();
  for (const job of jobs) if (job.state === "done" && job.render) made.set(pathId(job.composition, job.format, job.render), job);

  const shipped = (r: RenderRecord) => (r.format ? sources.ships?.get(r.composition)?.[r.format] === r.id : false);
  const cutNames = new Map<string, ReadonlyMap<string, string>>();
  if (sources.cutNames) {
    const withCuts = new Set([...records.map((r) => (r.cut ? r.composition : null)), ...jobs.map((j) => (j.cut ? j.composition : null))]);
    await Promise.all([...withCuts].flatMap((c) => (c ? [sources.cutNames!(c).then((m) => cutNames.set(c, m), () => undefined)] : [])));
  }
  const all: Export[] = records.map((r) => ofRecord(r, made.get(pathId(r.composition, r.format ?? null, r.id)), title(r.composition), shipped(r), cutNames.get(r.composition)));
  // What has no render.json: waiting, running, or ended without one. A done job whose render is deleted has nothing to list,
  // and a failed or cancelled one that a retry has taken up is that retry's now.
  const retried = new Set(sources.jobs.flatMap((j) => (j.retryOf ? [j.retryOf] : [])));
  for (const job of jobs) if (job.state !== "done" && !retried.has(job.id)) all.push(ofJob(job, title(job.composition), cutNames.get(job.composition)));

  const kept = all.filter(
    (e) =>
      (!query.format || e.format === query.format) &&
      (!query.state || e.state === query.state) &&
      (!query.batch || e.batch === query.batch) &&
      (!query.run || e.run === query.run) &&
      (!query.since || when(e) >= query.since),
  );
  // The running render, then the queue in the order it runs (the lane's order), then the rest newest first.
  const live = kept.filter((e) => e.state in LIVE_ORDER);
  live.sort((a, b) => LIVE_ORDER[a.state]! - LIVE_ORDER[b.state]!);
  const rest = kept.filter((e) => !(e.state in LIVE_ORDER)).sort((a, b) => when(b).localeCompare(when(a)));
  const ordered = [...live, ...rest];
  const exports = query.limit !== undefined ? ordered.slice(0, Math.max(0, query.limit)) : ordered;

  if (query.lineage && sources.lineage) await withLineage(exports, sources.lineage, sources.footage);
  return { exports, total: ordered.length };
}

/**
 * Sets the lineage of every shot, and the footage each scene plays, asking once for each distinct shot and
 * once for each composition. A film a scene plays is a shot of its producer's, so its lineage is read with the others.
 */
async function withLineage(exports: Export[], read: LineageReader, footageOf?: ExportSources["footage"]): Promise<void> {
  const named = exports.filter((e) => e.shots.length > 0);
  if (named.length === 0) return;
  const footage = new Map<string, SceneFootage | null>();
  if (footageOf) {
    await Promise.all([...new Set(named.map((e) => e.composition))].map(async (name) => footage.set(name, await footageOf(name).catch(() => null))));
  }
  const refs = new Map<string, ShotRef>();
  for (const e of named) for (const s of e.shots) refs.set(lineageKey(s), { producer: s.producer, shot: s.shot });
  for (const found of footage.values()) {
    for (const list of found?.slots.values() ?? []) for (const f of list) if (f.playing) refs.set(lineageKey({ producer: f.producer, shot: f.playing }), { producer: f.producer, shot: f.playing });
  }
  const lineages = await read([...refs.values()]);
  for (const e of named) {
    const now = footage.get(e.composition) ?? null;
    for (const s of e.shots) {
      s.lineage = lineages.get(lineageKey(s)) ?? GONE;
      if (!footageOf) continue;
      s.footage = (now?.slots.get(s.slot) ?? []).map((f) => ({
        ref: f.ref,
        producer: f.producer,
        experiment: f.case.experiment,
        case: f.case.case,
        media: f.media,
        saved: f.saved,
        playing: f.playing,
        outdated: f.outdated,
        lineage: f.playing ? (lineages.get(lineageKey({ producer: f.producer, shot: f.playing })) ?? null) : null,
      }));
    }
    if (footageOf) e.asRendered = now && e.commits.edit ? now.head === e.commits.edit : null;
  }
}

/**
 * The video file on disk for a finished export (`<root>/<composition>/<format>/<render>/<file>`), or null for an
 * export that isn't done or has no single video file (such as a stills carousel).
 */
export function exportVideoPath(root: string, e: Pick<Export, "state" | "composition" | "format" | "render" | "file">): string | null {
  if (e.state !== "done" || !e.render || !e.file) return null;
  const file = decodeURIComponent(e.file.slice(e.file.lastIndexOf("/") + 1));
  if (!file) return null;
  return path.join(root, e.composition, e.format ?? "", e.render, file);
}

/**
 * What a zip of exports holds: each finished render's mp4 as `<composition>-<format>.mp4`, a stills render's slides in a folder
 * `<composition>-<format>/slide-1.jpg`; a second render of the same composition and format is `-2`. `files` are the render
 * folders' (`root/<composition>/<format>/<render>/`); nothing that isn't done has one.
 */
export function zipEntries(root: string, exports: readonly Export[]): ZipEntry[] {
  const taken = new Map<string, number>();
  const entries: ZipEntry[] = [];
  for (const e of exports) {
    const urls = e.files ?? (e.file ? [e.file] : []);
    if (e.state !== "done" || !e.render || urls.length === 0) continue;
    const base = `${e.composition}-${e.format ?? "cut"}`;
    const n = (taken.get(base) ?? 0) + 1;
    taken.set(base, n);
    const stem = n === 1 ? base : `${base}-${n}`;
    for (const url of urls) {
      const file = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
      entries.push({ name: e.files ? `${stem}/${file}` : `${stem}${path.extname(file)}`, file: path.join(root, e.composition, e.format ?? "", e.render, file) });
    }
  }
  return entries;
}

/** The folders a path id names: `<composition>/<format>/<render>`, or `<composition>/<render>` for a render made before formats. */
function parsePathId(id: string): { composition: string } | null {
  const parts = id.split("/");
  if (parts.length < 2 || parts.length > 3) return null;
  const [composition, ...rest] = parts;
  const render = rest[rest.length - 1]!;
  const format = rest.length === 2 ? rest[0]! : null;
  if (!SHOT_SEGMENT.test(composition!) || !SHOT_SEGMENT.test(render) || (format !== null && !FORMAT_DIR.test(format))) return null;
  return { composition: composition! };
}

/** One export by its id (a render's path, or its job's id), with every shot's lineage; null when there is none. */
export async function readExport(sources: ExportSources, id: string): Promise<Export | null> {
  const parsed = parsePathId(id);
  const job = parsed ? null : sources.jobs.find((j) => j.id === id);
  const composition = parsed?.composition ?? job?.composition;
  if (!composition) return null;
  const { exports } = await listExports(sources, { composition, lineage: true });
  return exports.find((e) => e.id === id) ?? null;
}

/**
 * Reads shots' lineage off their producers' shots folders: one scan of each producer's folder, and each wanted
 * shot's manifest for the parameters it was filmed with. A shot or a producer it can't find is left out.
 */
export function shotLineages(producerOf: (id: string) => ResolvedProducer | null, contextOf: (id: string) => Promise<ShotContext>): LineageReader {
  return async (refs) => {
    const found = new Map<string, ShotLineage>();
    const wanted = new Map<string, Set<string>>();
    for (const { producer, shot } of refs) wanted.set(producer, (wanted.get(producer) ?? new Set()).add(shot));
    await Promise.all(
      [...wanted].map(async ([id, shots]) => {
        const producer = producerOf(id);
        if (!producer) return;
        const list = await scanShots(producer, await contextOf(id)).catch(() => null);
        if (!list) return;
        const summaries = new Map(list.shots.map((s) => [s.id, s]));
        await Promise.all(
          [...shots].map(async (shot) => {
            const summary = summaries.get(shot);
            if (!summary) return;
            found.set(lineageKey({ producer: id, shot }), {
              found: true,
              recipe: summary.recipe,
              recipeLabel: summary.recipeLabel,
              experiment: summary.group,
              case: summary.case,
              take: summary.take,
              clip: summary.clip,
              parameters: await parametersOf(producer, shot),
              values: summary.values,
              commit: summary.commit,
              filmedAt: summary.filmedAt,
            });
          }),
        );
      }),
    );
    return found;
  };
}

async function parametersOf(producer: ResolvedProducer, shot: string): Promise<ShotLineage["parameters"]> {
  try {
    const file = await shotFile(producer, shot, "manifest");
    if (!file) return null;
    const manifest = JSON.parse(await readFile(path.resolve(file), "utf8")) as { parameters?: ShotLineage["parameters"] };
    return manifest.parameters ?? null;
  } catch {
    return null;
  }
}

/** What opens a folder in the system's file manager on this OS, or null on a Linux with no display (a server): the one door's Reveal of a folder. */
export function fileManagerCommand(folder: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): { command: string; args: string[] } | null {
  const cmd = revealCommand(folder, "folder", platform, env);
  return cmd && { command: cmd.command, args: cmd.args };
}

/** Opens a folder in the file manager; answers whether one was started (false: no display, or none to start). */
export const openFolder = (folder: string): Promise<boolean> => reveal(folder, "folder");
