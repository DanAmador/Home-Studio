import type { CompositionSummary, Export, FilmJob, RenderJobState, WorkflowRunListing } from "@homestudio/contract/api";
import { plainError, plainLine } from "@/components/workflows/errors";
import { aspectLabel, sizeLabel } from "@/lib/format";
import { languageName } from "@/lib/language-name";

/** The exports page's words and filters, kept apart from the page so they can be tested. */

/** What the state chips group: what is going on now, what finished, and what didn't. */
export type StateFilter = "all" | "live" | "done" | "problems";

export const STATE_FILTERS: { id: StateFilter; word: string }[] = [
  { id: "all", word: "All" },
  { id: "live", word: "Running or waiting" },
  { id: "done", word: "Done" },
  { id: "problems", word: "Failed or cancelled" },
];

export interface ExportFilters {
  composition: string | null;
  format: string | null;
  /** The producer: for a render the one its composition is made from, for a film the one that filmed it. */
  producer: string | null;
  /** What the composition is part of (`meta:project`): a series, a show, a campaign. Renders only. */
  project: string | null;
  /** The source the compositions were cut from (330 R6): the renders of a Cuts board's cuts. Renders only. */
  source?: string | null;
  /** The workflow run that made them (`?run=<id>`): its exports, and its zip. Renders only. */
  run?: string | null;
  state: StateFilter;
}

const STATES = new Set<string>(STATE_FILTERS.map((s) => s.id));

/** The filters a hash's query holds: `?composition=teaser&format=9x16&state=done`. */
export function filtersOf(params: URLSearchParams): ExportFilters {
  const state = params.get("state") ?? "all";
  return {
    composition: params.get("composition") || null,
    format: params.get("format") || null,
    producer: params.get("producer") || null,
    project: params.get("project") || null,
    ...(params.get("source") ? { source: params.get("source") } : {}),
    ...(params.get("run") ? { run: params.get("run") } : {}),
    state: STATES.has(state) ? (state as StateFilter) : "all",
  };
}

/** The query the filters make; a filter left at "all" says nothing. */
export function paramsOf(filters: ExportFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.composition) params.set("composition", filters.composition);
  if (filters.format) params.set("format", filters.format);
  if (filters.producer) params.set("producer", filters.producer);
  if (filters.project) params.set("project", filters.project);
  if (filters.source) params.set("source", filters.source);
  if (filters.run) params.set("run", filters.run);
  if (filters.state !== "all") params.set("state", filters.state);
  return params;
}

const inGroup = (state: RenderJobState, group: StateFilter): boolean =>
  group === "all" || (group === "live" && (state === "queued" || state === "rendering")) || (group === "done" && state === "done") || (group === "problems" && (state === "failed" || state === "cancelled"));

/** What a render doesn't say about the composition it is of: who made it, and what it is part of. */
export interface CompositionFacts {
  producers: readonly string[];
  project: string | null;
  /** The source it was cut from, when it is a cut. */
  source?: string | null;
}

const NO_FACTS: CompositionFacts = { producers: [], project: null };

/** The producer filter's pick for compositions cut from the owner's own recordings, which name no producer. */
export const RECORDINGS = "@recordings";

/** Whether a composition is the picked producer's; one the store has lost is no one's, not even the recordings'. */
function ofProducer(of: CompositionFacts | undefined, producer: string): boolean {
  if (!of) return false;
  return producer === RECORDINGS ? of.producers.length === 0 : of.producers.includes(producer);
}

/** Each composition's facts, by its name: what the filters, the options and the groups read. */
export function factsOf(compositions: readonly CompositionSummary[]): Map<string, CompositionFacts> {
  return new Map(compositions.map((c) => [c.name, { producers: c.producers, project: c.project, ...(c.cut ? { source: c.cut.source.source } : {}) }]));
}

/**
 * The exports the filters keep. An export says nothing about producers or projects, so the compositions' are
 * passed in: a composition that isn't there any more is of none, so a picked producer or project drops it. An
 * empty map is no knowledge yet — the compositions haven't been read — so those filters wait rather than
 * emptying the list.
 */
export function filterExports(list: readonly Export[], filters: ExportFilters, facts: ReadonlyMap<string, CompositionFacts> = new Map()): Export[] {
  const known = facts.size > 0;
  const byProducer = known ? filters.producer : null;
  const byProject = known ? filters.project : null;
  const bySource = known ? filters.source : null;
  return list.filter((e) => {
    const of = facts.get(e.composition) ?? NO_FACTS;
    return (
      (!filters.composition || e.composition === filters.composition) &&
      (!filters.format || e.format === filters.format) &&
      (!filters.run || e.run === filters.run) &&
      (!byProducer || ofProducer(facts.get(e.composition), byProducer)) &&
      (!byProject || of.project === byProject) &&
      (!bySource || of.source === bySource || (e.composition === bySource && Boolean(e.cut))) &&
      inGroup(e.state, filters.state)
    );
  });
}

/**
 * Where "Download all as .zip" goes for the renders on show, or null when none is finished. The engine filters by run, composition
 * and format itself, so those ride as they are; what only the page knows (producer, project, source) can't, so then the shown
 * renders' ids go instead.
 */
export function zipHref(shown: readonly Export[], filters: ExportFilters): string | null {
  const done = shown.filter((e) => e.state === "done" && (e.file || e.files?.length));
  if (done.length === 0) return null;
  const params = new URLSearchParams();
  if (filters.producer || filters.project || filters.source) for (const e of done) params.append("id", e.id);
  else for (const key of ["run", "composition", "format"] as const) if (filters[key]) params.set(key, filters[key]!);
  const query = params.toString();
  return `/api/exports/zip${query ? `?${query}` : ""}`;
}

/**
 * The producers the renders are made from, in name order: what the renders' producer filter offers. Renders of a
 * composition cut from recordings add `RECORDINGS` last.
 */
export function renderProducersOf(list: readonly Export[], facts: ReadonlyMap<string, CompositionFacts>): string[] {
  const seen = new Set<string>();
  let recordings = false;
  for (const e of list) {
    const of = facts.get(e.composition);
    if (of && of.producers.length === 0) recordings = true;
    for (const p of of?.producers ?? []) seen.add(p);
  }
  return recordings ? [...[...seen].sort(), RECORDINGS] : [...seen].sort();
}

/** The projects the renders belong to, in name order; a composition that says none isn't one. */
export function projectsOf(list: readonly Export[], facts: ReadonlyMap<string, CompositionFacts>): string[] {
  const seen = new Set<string>();
  for (const e of list) {
    const project = facts.get(e.composition)?.project;
    if (project) seen.add(project);
  }
  return [...seen].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

/** A row of a films table. The picked one carries a bar in the primary colour down its left edge as well as a tint, so it reads at a glance. */
export const rowClass = (picked: boolean): string =>
  `cursor-pointer border-b border-l-2 last:border-b-0 transition-colors hover:bg-accent/40 ${picked ? "border-l-primary bg-primary/15" : "border-l-transparent"}`;

/** A second of a composition as the page says it: `1:07.4`. */
export function clock(seconds: number): string {
  const t = Math.max(0, Math.round(seconds * 10) / 10);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 10 ? "0" : ""}${s.toFixed(1)}`;
}

/** What a cut export is called: its range's name on the Cuts board, falling back to its slugged label with dashes as spaces. */
export function cutNameOf(e: Pick<Export, "cut" | "label"> & { composition?: string }, names: ReadonlyMap<string, string> = new Map()): string | null {
  if (!e.cut) return null;
  const named = (e.composition ? names.get(`${e.composition}:${e.cut}`) : undefined) ?? names.get(e.cut);
  if (named) return named;
  return e.label ? e.label.replace(/-+/g, " ").trim() || null : null;
}

/** YouTube's own upload page: where a clip is posted by hand (756). */
export const YOUTUBE_UPLOAD_URL = "https://www.youtube.com/upload";

/** The export a render's file belongs to, read from its address: `/api/renders/<composition>/<format>/<render>/render.mp4`. */
export const exportIdOfFile = (file: string): string => file.replace(/^\/api\/renders\//, "").split("/").slice(0, -1).map(decodeURIComponent).join("/");

/** The clips a list of exports holds that can be uploaded, each by its newest finished video (the list is newest first): one clip exported three times is one. */
export function uploadsOf<E extends Pick<Export, "composition" | "cut" | "range" | "state" | "file">>(list: readonly E[]): E[] {
  const newest = new Map<string, E>();
  for (const e of list) {
    const clip = JSON.stringify([e.composition, e.cut ?? e.range ?? null]);
    if (e.state === "done" && e.file && !newest.has(clip)) newest.set(clip, e);
  }
  return [...newest.values()];
}

/** What a render is called: its label, else the stretch of the composition it shows. */
export function exportName(e: Pick<Export, "label" | "range">): string {
  return e.label ?? (e.range ? `${clock(e.range.from)} – ${clock(e.range.to)}` : "Whole video");
}

/** `9:16 · 1080×1920`, or what's known of it: a render that hasn't started has no picture yet, and one made before formats no format. */
/** A render's format key (`16x9`, or `16x9.es` once the composition speaks more than one language, ADR 0008) as its format and language. */
export function splitFormat(key: string): { format: string; language: string | null } {
  const dot = key.lastIndexOf(".");
  return dot > 0 ? { format: key.slice(0, dot), language: key.slice(dot + 1) } : { format: key, language: null };
}

/** The language a render speaks, its tag; null when its composition kept to one. */
export const languageOf = (e: { format: string | null }): string | null => (e.format ? splitFormat(e.format).language : null);

/** A format key as people read it: `16:9`, or `16:9 · Spanish`. */
export function formatWords(key: string): string {
  const { format, language } = splitFormat(key);
  return `${format.replace("x", ":")}${language ? ` · ${languageName(language)}` : ""}`;
}

export function shapeOf(e: Pick<Export, "format" | "width" | "height">): string {
  const ratio = e.width && e.height ? aspectLabel(e.width, e.height) : e.format ? splitFormat(e.format).format.replace("x", ":") : null;
  const size = e.width && e.height ? sizeLabel(e.width, e.height) : null;
  return [ratio, size].filter(Boolean).join(" · ") || "—";
}

export const STATE_WORD: Record<RenderJobState, string> = { queued: "Waiting", rendering: "Rendering", done: "Done", failed: "Failed", cancelled: "Cancelled" };

/** An export's failure or cancellation as one plain line, with its raw text for Details. */
export function exportError(e: Pick<Export, "state" | "error">): { line: string; details: string | null; canRetry: boolean } | null {
  if (e.state === "cancelled") {
    const raw = e.error?.trim() || null;
    return { line: plainLine(raw ?? "Cancelled."), details: raw, canRetry: true };
  }
  if (e.state !== "failed" && !e.error) return null;
  const raw = e.error?.trim() || null;
  if (!raw) return { line: "The export failed. Try again.", details: null, canRetry: true };
  const plain = plainError(raw);
  return { line: plainLine(raw), details: raw, canRetry: plain.again };
}

/** The other formats rendered for the same request. */
export function siblingsOf(list: readonly Export[], e: Pick<Export, "id" | "batch" | "composition">): Export[] {
  return e.batch ? list.filter((o) => o.batch === e.batch && o.composition === e.composition && o.id !== e.id) : [];
}

/** A commit as people read it. */
export const shortSha = (sha: string | null | undefined): string => (sha ? sha.slice(0, 7) : "—");

/** A composition as the filter offers it: what it is called, whose it is and how many renders it holds. */
export interface CompositionOption {
  name: string;
  title: string;
  producers: readonly string[];
  renders: number;
}

/**
 * The compositions the list holds, in the order they are read (by title, not by the slug underneath, which is
 * what made the old list look unsorted); with a producer picked, only that producer's. Each says whose it is and
 * how many renders it holds, so a one-render throwaway doesn't read like a deliverable (the audit's F7).
 */
export function compositionsOf(list: readonly Export[], narrow: Pick<ExportFilters, "producer" | "project"> = { producer: null, project: null }, facts: ReadonlyMap<string, CompositionFacts> = new Map()): CompositionOption[] {
  const seen = new Map<string, CompositionOption>();
  const known = facts.size > 0;
  for (const e of list) {
    const of = facts.get(e.composition) ?? NO_FACTS;
    if (known && narrow.producer && !ofProducer(facts.get(e.composition), narrow.producer)) continue;
    if (known && narrow.project && of.project !== narrow.project) continue;
    const had = seen.get(e.composition);
    if (had) had.renders += 1;
    else seen.set(e.composition, { name: e.composition, title: e.title ?? e.composition, producers: of.producers, renders: 1 });
  }
  return [...seen.values()].sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) || a.name.localeCompare(b.name));
}

/** The formats the list holds, in order of appearance. */
export function formatsOf(list: readonly Export[]): string[] {
  return [...new Set(list.map((e) => e.format).filter((f): f is string => !!f))].sort();
}

/** When a render was made: what the list orders by. */
export const madeAt = (e: Pick<Export, "startedAt" | "enqueuedAt">): string | null => e.startedAt ?? e.enqueuedAt;

/** A stills render (a carousel): its slides, not an mp4. */
export const slidesOf = (e: Export): string[] => e.files ?? [];

/** Which video an export is of: a composition's cut (or stretch of it) at one shape and language, under one label. Exporting it again makes no new video. */
export const videoKey = (e: Pick<Export, "composition" | "cut" | "range" | "format" | "label">): string => JSON.stringify([e.composition, e.cut ?? e.range ?? null, e.format, e.label]);

/** A finished video: its newest finished export, and how many exports of it the list holds. */
export interface Video {
  latest: Export;
  exports: number;
}

const newestFirst = (a: Export, b: Export): number => (madeAt(b) ?? "").localeCompare(madeAt(a) ?? "");

/**
 * The list as the page shows it. `videos`: one for each video with a finished export, newest first. `live`: running or waiting, in the
 * engine's queue order. `failed` and `cancelled`: a video whose newest export that ended did so badly, with nothing running for it now.
 */
export function videosOf(list: readonly Export[]): { videos: Video[]; live: Export[]; failed: Export[]; cancelled: Export[] } {
  const by = new Map<string, Export[]>();
  for (const e of list) {
    const had = by.get(videoKey(e));
    if (had) had.push(e);
    else by.set(videoKey(e), [e]);
  }
  const videos: Video[] = [];
  const failed: Export[] = [];
  const cancelled: Export[] = [];
  const live = list.filter((e) => e.state === "queued" || e.state === "rendering");
  for (const all of by.values()) {
    const ended = all.filter((e) => e.state !== "queued" && e.state !== "rendering").sort(newestFirst);
    const done = ended.find((e) => e.state === "done");
    if (done) videos.push({ latest: done, exports: all.length });
    if (ended.length < all.length) continue;
    if (ended[0]?.state === "failed") failed.push(ended[0]);
    else if (ended[0]?.state === "cancelled") cancelled.push(ended[0]);
  }
  return { videos: videos.sort((a, b) => newestFirst(a.latest, b.latest)), live, failed: failed.sort(newestFirst), cancelled: cancelled.sort(newestFirst) };
}

// ---- films: the takes the producers' Editors film ----------------------------------------------------------------

/** Which of the state chips a film job is under: still to end, landed, or ended without a shot (failed, refused, cancelled). */
export function filmGroup(job: Pick<FilmJob, "state">): Exclude<StateFilter, "all"> {
  if (job.state === "queued" || job.state === "checking" || job.state === "filming") return "live";
  return job.state === "done" ? "done" : "problems";
}

/** The film jobs a producer and a state chip keep, in the order given (the engine's: newest first). */
export function filterFilms(jobs: readonly FilmJob[], filters: Pick<ExportFilters, "producer" | "state">): FilmJob[] {
  return jobs.filter((j) => (!filters.producer || j.producer === filters.producer) && (filters.state === "all" || filmGroup(j) === filters.state));
}

/** The producers that filmed any of them, in name order. */
export function filmProducersOf(jobs: readonly FilmJob[]): string[] {
  return [...new Set(jobs.map((j) => j.producer))].sort();
}

/** Frames done as a share of the total, 0 to 100; null before the Editor says the total. */
export function filmPercent(job: Pick<FilmJob, "progress">): number | null {
  const frames = job.progress?.frames;
  return frames && frames.total > 0 ? Math.min(100, Math.round((frames.done / frames.total) * 100)) : null;
}

/** How long a film took, from its try beginning to its ending, in seconds; null while it runs or before it began. */
export function filmSeconds(job: Pick<FilmJob, "startedAt" | "endedAt">): number | null {
  if (!job.startedAt || !job.endedAt) return null;
  const s = (Date.parse(job.endedAt) - Date.parse(job.startedAt)) / 1000;
  return Number.isFinite(s) && s >= 0 ? Math.round(s * 10) / 10 : null;
}

/**
 * The finished exports nothing wants any more: their composition is gone (`names` holds those that are there), or their cut was
 * removed from its source or rejected. `cuts` holds each loaded source's cuts by id with their state; a source not in it is not judged.
 */
export function leftovers(list: readonly Export[], names: ReadonlySet<string>, cuts: ReadonlyMap<string, ReadonlyMap<string, string>>): Export[] {
  return list.filter((e) => {
    if (e.state !== "done" || !e.render) return false;
    if (!names.has(e.composition)) return true;
    if (!e.cut) return false;
    const state = cuts.get(e.composition)?.get(e.cut);
    return cuts.has(e.composition) && (state === undefined || state === "rejected");
  });
}
