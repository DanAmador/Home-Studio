import { createHash, randomUUID } from "node:crypto";
import type { LabelEdit, LostEdit, NamedTrackQuery, Segment, SegmentEdit, TrackEdits, TrackHead } from "@homestudio/contract/tracks";
import { normalizeHandle, queryProblems } from "@homestudio/contract/tracks";
import type { Store } from "../store";
import type { Loaded, LoadedBody } from "./body";

/**
 * The owner's edits on one recording's tracks (HomeStudio map prep-recipes, ticket 154): the store's
 * `recording-edits/<folder>/<file>.json`, kept apart from what the modules made so a prep run replaces the bodies and
 * never the owner's work. It holds segment edges, titles, tags, deletes and additions, label names and links, the
 * recording's query params and its own queries. `relay` finds the edits again after a run; `applyPatch` is the PATCH.
 */

export class TrackError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "TrackError";
  }
}

export const editsFile = (rec: string): string => `recording-edits/${rec}.json`;

export const emptyEdits = (recording: string): TrackEdits => ({ recording, segments: {}, added: {}, labels: {}, params: {}, queries: [] });

export async function readEdits(store: Store, rec: string): Promise<TrackEdits> {
  const kept = await store.readJson<Partial<TrackEdits>>(editsFile(rec));
  return { ...emptyEdits(rec), ...kept, recording: rec };
}

export const writeEdits = (store: Store, edits: TrackEdits): Promise<void> => store.writeJson(editsFile(edits.recording), edits);

/** What `QueryAnswer.read` says of the edits: a hash of them, changing when anything the owner edited does. */
export const editsVersion = (edits: TrackEdits): string => createHash("sha256").update(JSON.stringify(edits)).digest("hex");

// ---- spans of a label ---------------------------------------------------------------------------------------------

type Span = [number, number];
const round3 = (x: number): number => Math.round(x * 1000) / 1000;

/** Up to this many of a label's longest spans are kept as `LabelEdit.was`. */
const KEPT_SPANS = 20;

/** Where a label is in a body, as the module made it: a segments or events label's spans, a region's runs of rows. A curve's channel and a words track have none. */
export function labelSpans(head: TrackHead, body: LoadedBody, label: string): Span[] {
  if (body.kind === "segments") return body.segments.filter((s) => s.label === label).map((s): Span => [s.start, s.end]);
  if (body.kind === "events") return body.events.filter((e) => e.label === label).map((e): Span => [e.start, e.end]);
  if (body.kind === "regions" && head.kind === "regions") {
    const out: Span[] = [];
    let open: Span | null = null;
    for (const row of body.data.rows) {
      const there = row.regions?.[label] != null;
      const at = row.frame / head.fps;
      if (there) {
        if (open) open[1] = at + 1 / head.sampleFps;
        else out.push((open = [at, at + 1 / head.sampleFps]));
      } else open = null;
    }
    return out;
  }
  return [];
}

const longest = (spans: Span[]): Span[] =>
  [...spans]
    .sort((a, b) => b[1] - b[0] - (a[1] - a[0]))
    .slice(0, KEPT_SPANS)
    .sort((a, b) => a[0] - b[0])
    .map(([a, b]): Span => [round3(a), round3(b)]);

const overlap = (a: Span, b: Span): number => Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));

/** How much of `was` lies in `now`: the part of each old span the new ones cover, over the old spans' length. */
function covered(was: Span[], now: Span[]): number {
  const total = was.reduce((a, s) => a + (s[1] - s[0]), 0);
  if (total <= 0) return 0;
  return was.reduce((a, s) => a + Math.min(s[1] - s[0], now.reduce((x, n) => x + overlap(s, n), 0)), 0) / total;
}

const iou = (a: { start: number; end: number }, b: { start: number; end: number }): number => {
  const both = overlap([a.start, a.end], [b.start, b.end]);
  const either = a.end - a.start + (b.end - b.start) - both;
  return either > 0 ? both / either : 0;
};

// ---- finding the edits again after a run ---------------------------------------------------------------------------

const SAME = 0.0015;
const sameSegment = (s: Segment, was: SegmentEdit["was"]): boolean => Math.abs(s.start - was.start) <= SAME && Math.abs(s.end - was.end) <= SAME && (s.title ?? "") === (was.title ?? "");
const wasOf = (s: Segment): SegmentEdit["was"] => ({ start: s.start, end: s.end, ...(s.title !== undefined ? { title: s.title } : {}) });

/**
 * The edits laid again on the bodies as they are now (154's re-run rule), a copy: a segment edit stays on its id when
 * its `was` still matches; otherwise it moves to the unclaimed segment with the greatest time overlap of at least a
 * half, and failing that it is lost. A label edit goes to the label whose spans cover at least half of `was.spans`
 * (best first, each label once), else it is lost. The owner's added segments, params and queries are never touched,
 * and an edit on a track that isn't there now waits for it: a run that failed half way must not lose anything.
 */
export function relay(loaded: Loaded, edits: TrackEdits): TrackEdits {
  const next = structuredClone(edits);
  const lost: LostEdit[] = [];
  for (const [track, byId] of Object.entries(edits.segments)) {
    const body = loaded.bodies.get(track);
    if (body?.kind !== "segments") continue;
    const now = new Map(body.segments.map((s) => [s.id, s]));
    const placed = new Map<string, SegmentEdit>();
    const pending: [string, SegmentEdit][] = [];
    for (const [id, edit] of Object.entries(byId)) {
      const there = now.get(id);
      if (there && sameSegment(there, edit.was)) placed.set(id, edit);
      else pending.push([id, edit]);
    }
    const pairs = pending.flatMap(([id, edit]) => [...now.values()].filter((s) => !placed.has(s.id)).map((s) => ({ id, edit, s, score: iou(s, edit.was) }))).filter((p) => p.score >= 0.5);
    pairs.sort((a, b) => b.score - a.score || a.s.start - b.s.start);
    const moved = new Set<string>();
    const taken = new Set<string>();
    for (const p of pairs) {
      if (moved.has(p.id) || taken.has(p.s.id) || placed.has(p.s.id)) continue;
      moved.add(p.id);
      taken.add(p.s.id);
      placed.set(p.s.id, { ...p.edit, was: wasOf(p.s) });
    }
    for (const [id, edit] of pending) {
      if (moved.has(id)) continue;
      const { was: _was, ...rest } = edit;
      lost.push({ track, segment: id, was: edit.was, edit: rest });
    }
    next.segments[track] = Object.fromEntries(placed);
    if (Object.keys(next.segments[track]).length === 0) delete next.segments[track];
  }
  for (const [track, byLabel] of Object.entries(edits.labels)) {
    const head = loaded.heads.find((h) => h.id === track);
    const body = loaded.bodies.get(track);
    if (!head || !body) continue;
    const labels = [...new Set([...head.labels, ...(body.kind === "segments" ? body.segments.map((s) => s.label) : body.kind === "events" ? body.events.map((e) => e.label) : [])])];
    const now = new Map(labels.map((l) => [l, labelSpans(head, body, l)]));
    const placed = new Map<string, LabelEdit>();
    const pairs: { label: string; edit: LabelEdit; to: string; score: number }[] = [];
    const bare: [string, LabelEdit][] = [];
    for (const [label, edit] of Object.entries(byLabel)) {
      if (edit.was.spans.length === 0) {
        bare.push([label, edit]);
        continue;
      }
      for (const to of labels) {
        const score = covered(edit.was.spans, now.get(to)!);
        if (score >= 0.5) pairs.push({ label, edit, to, score });
      }
    }
    pairs.sort((a, b) => b.score - a.score || Number(b.label === b.to) - Number(a.label === a.to));
    const moved = new Set<string>();
    for (const p of pairs) {
      if (moved.has(p.label) || placed.has(p.to)) continue;
      moved.add(p.label);
      placed.set(p.to, { ...p.edit, was: { spans: longest(now.get(p.to)!) } });
    }
    for (const [label, edit] of bare) {
      if (labels.includes(label) && !placed.has(label)) {
        moved.add(label);
        placed.set(label, edit);
      }
    }
    for (const [label, edit] of Object.entries(byLabel)) {
      if (moved.has(label)) continue;
      const { was: _was, ...rest } = edit;
      lost.push({ track, label, was: edit.was, edit: rest });
    }
    next.labels[track] = Object.fromEntries(placed);
    if (placed.size === 0) delete next.labels[track];
  }
  if (lost.length > 0) next.lost = [...(edits.lost ?? []), ...lost];
  return next;
}

// ---- the PATCH ----------------------------------------------------------------------------------------------------

/** `PATCH …/tracks/edits`: what to change, by track id, segment id, label id and query handle. `null` takes an edit or a part of one back. */
export interface TrackEditPatch {
  /** Track id, then segment id: a module segment's edges, title, tags or removal (`removed: true`; `false` brings it back). An owner-made segment is changed or (removed) dropped itself. */
  segments?: Record<string, Record<string, { start?: number; end?: number; title?: string | null; tags?: string[] | null; removed?: boolean } | null>>;
  /** Track id: segments the owner draws; each gets its id (`o1`, `o2`…). */
  added?: Record<string, { label: string; start: number; end: number; title?: string; tags?: string[] }[]>;
  /** Track id, then label id: the owner's name for it and what it is linked to (a speaker's region). */
  labels?: Record<string, Record<string, { name?: string | null; link?: string | null } | null>>;
  /** Query handle, then param: the value on this recording (a bar). `null` goes back to the recipe's. */
  params?: Record<string, Record<string, number | null>>;
  /** The recording's own queries: put (by id, else by handle) or remove (by handle). */
  queries?: { put?: NamedTrackQuery[]; remove?: string[] };
}

const bad = (message: string): never => {
  throw new TrackError(400, message);
};
const finite = (v: unknown, what: string): number => (typeof v === "number" && Number.isFinite(v) ? v : bad(`${what} must be a number.`));
const tidyTags = (v: unknown, what: string): string[] =>
  Array.isArray(v) && v.every((t) => typeof t === "string" && t.trim() !== "") ? [...new Set((v as string[]).map((t) => t.trim()))] : bad(`${what} must be a list of tags.`);
const tidyTitle = (v: unknown, what: string): string => (typeof v === "string" && v.trim() !== "" && v.length <= 300 ? v.trim() : bad(`${what} must be a title of 300 characters or fewer.`));

/** The patch applied to a copy of `edits`, checked against the tracks as they are. Throws a 400 or 404 and changes nothing when anything in it is wrong. */
export function applyPatch(loaded: Loaded, edits: TrackEdits, patch: TrackEditPatch, recipeQueries: NamedTrackQuery[] = []): TrackEdits {
  const next = structuredClone(edits);
  const track = (id: string, kind?: TrackHead["kind"]): { head: TrackHead; body: LoadedBody } => {
    const head = loaded.heads.find((h) => h.id === id);
    const body = loaded.bodies.get(id);
    if (!head || !body) throw new TrackError(404, `This recording has no track "${id}".`);
    if (kind && head.kind !== kind) bad(`Track "${id}" is a ${head.kind} track, not ${kind}.`);
    return { head, body };
  };

  for (const [id, byId] of Object.entries(patch.segments ?? {})) {
    const body = track(id, "segments").body;
    const module = body.kind === "segments" ? body.segments : [];
    for (const [segment, change] of Object.entries(byId)) {
      const mine = next.added[id]?.find((s) => s.id === segment);
      const made = module.find((s) => s.id === segment);
      if (!mine && !made) throw new TrackError(404, `Track "${id}" has no segment "${segment}".`);
      if (change === null) {
        if (mine) bad(`"${segment}" is the owner's own segment: remove it with removed: true.`);
        delete next.segments[id]?.[segment];
        continue;
      }
      if (change.start !== undefined) finite(change.start, "start");
      if (change.end !== undefined) finite(change.end, "end");
      if (mine) {
        if (change.removed === true) {
          next.added[id] = next.added[id]!.filter((s) => s.id !== segment);
          continue;
        }
        if (change.start !== undefined) mine.start = round3(change.start);
        if (change.end !== undefined) mine.end = round3(change.end);
        if (change.title !== undefined) {
          if (change.title === null) delete mine.title;
          else mine.title = tidyTitle(change.title, "title");
        }
        if (change.tags !== undefined) {
          if (change.tags === null) delete mine.tags;
          else mine.tags = tidyTags(change.tags, "tags");
        }
        if (!(mine.start >= 0 && mine.end > mine.start)) bad(`"${segment}" must start at 0 s or later and end after it starts.`);
        continue;
      }
      const edit: SegmentEdit = next.segments[id]?.[segment] ?? { was: wasOf(made!) };
      if (change.start !== undefined) edit.start = round3(change.start);
      if (change.end !== undefined) edit.end = round3(change.end);
      if (change.title !== undefined) {
        if (change.title === null) delete edit.title;
        else edit.title = tidyTitle(change.title, "title");
      }
      if (change.tags !== undefined) {
        if (change.tags === null) delete edit.tags;
        else edit.tags = tidyTags(change.tags, "tags");
      }
      if (change.removed === true) edit.removed = true;
      else if (change.removed === false) delete edit.removed;
      const start = edit.start ?? made!.start;
      const end = edit.end ?? made!.end;
      if (!(start >= 0 && end > start)) bad(`"${segment}" must start at 0 s or later and end after it starts.`);
      if (edit.start === undefined && edit.end === undefined && edit.title === undefined && edit.tags === undefined && edit.removed === undefined) delete next.segments[id]?.[segment];
      else (next.segments[id] ??= {})[segment] = edit;
    }
    if (next.segments[id] && Object.keys(next.segments[id]).length === 0) delete next.segments[id];
  }

  for (const [id, drawn] of Object.entries(patch.added ?? {})) {
    track(id, "segments");
    const list = (next.added[id] ??= []);
    let n = list.reduce((m, s) => Math.max(m, Number(/^o(\d+)$/.exec(s.id)?.[1] ?? 0)), 0);
    for (const d of drawn) {
      if (typeof d.label !== "string" || d.label.trim() === "") bad("A segment drawn by hand has a label.");
      const start = finite(d.start, "start");
      const end = finite(d.end, "end");
      if (!(start >= 0 && end > start)) bad("A segment drawn by hand must start at 0 s or later and end after it starts.");
      list.push({ id: `o${++n}`, label: d.label.trim(), start: round3(start), end: round3(end), ...(d.title !== undefined ? { title: tidyTitle(d.title, "title") } : {}), ...(d.tags !== undefined ? { tags: tidyTags(d.tags, "tags") } : {}) });
    }
    if (list.length === 0) delete next.added[id];
  }

  for (const [id, byLabel] of Object.entries(patch.labels ?? {})) {
    const { head, body } = track(id);
    const labels = new Set([...head.labels, ...(body.kind === "segments" ? [...body.segments, ...(next.added[id] ?? [])].map((s) => s.label) : body.kind === "events" ? body.events.map((e) => e.label) : [])]);
    for (const [label, change] of Object.entries(byLabel)) {
      if (!labels.has(label)) throw new TrackError(404, `Track "${id}" has no label "${label}".`);
      if (change === null) {
        delete next.labels[id]?.[label];
        continue;
      }
      const edit: LabelEdit = next.labels[id]?.[label] ?? { was: { spans: longest(labelSpans(head, body, label)) } };
      if (change.name !== undefined) {
        if (change.name === null) delete edit.name;
        else {
          const name = typeof change.name === "string" ? change.name.trim() : "";
          if (name === "" || name.length > 100) bad("A name is 1 to 100 characters.");
          const taken = [...labels].find((l) => l !== label && (l.toLowerCase() === name.toLowerCase() || (next.labels[id]?.[l]?.name ?? "").toLowerCase() === name.toLowerCase()));
          if (taken) throw new TrackError(409, `"${name}" already names ${taken} on track "${id}".`);
          edit.name = name;
        }
      }
      if (change.link !== undefined) {
        if (change.link === null) edit.link = null;
        else {
          const to = typeof change.link === "string" ? change.link : "";
          if (!loaded.heads.some((h) => h.id !== id && h.labels.includes(to))) throw new TrackError(404, `No other track has a label "${to}" to link ${label} to.`);
          edit.link = to;
        }
      }
      if (edit.name === undefined && edit.link === undefined) delete next.labels[id]?.[label];
      else (next.labels[id] ??= {})[label] = edit;
    }
    if (next.labels[id] && Object.keys(next.labels[id]).length === 0) delete next.labels[id];
  }

  if (patch.queries) {
    for (const h of patch.queries.remove ?? []) {
      const handle = normalizeHandle(h);
      if (!next.queries.some((q) => q.handle === handle)) throw new TrackError(404, `This recording has no query of its own called @${handle}.`);
      next.queries = next.queries.filter((q) => q.handle !== handle);
      delete next.params[handle];
    }
    for (const put of patch.queries.put ?? []) {
      if (!put || typeof put !== "object" || typeof put.handle !== "string" || !put.query || (put.returns !== "curve" && put.returns !== "spans")) bad("A query has a handle, what it returns (curve or spans) and its query.");
      const query: NamedTrackQuery = { ...put, id: put.id ?? randomUUID() };
      const same = next.queries.find((q) => q.id === query.id);
      if (same && same.handle !== query.handle) bad(`@${same.handle} keeps its handle: a handle never changes. Make a new query instead.`);
      next.queries = [...next.queries.filter((q) => q.id !== query.id && q.handle !== query.handle), query];
    }
    const problems = queryProblems([...next.queries, ...recipeQueries]);
    if (problems.length > 0) bad(problems.join(" "));
  }

  for (const [handle, byParam] of Object.entries(patch.params ?? {})) {
    const query = [...next.queries, ...recipeQueries].find((q) => q.handle === normalizeHandle(handle));
    if (!query) throw new TrackError(404, `No query is called @${handle}.`);
    for (const [param, value] of Object.entries(byParam)) {
      if (!query.params?.[param]) bad(`@${query.handle} has no param "${param}".`);
      if (value === null) delete next.params[query.handle]?.[param];
      else (next.params[query.handle] ??= {})[param] = finite(value, `${param}`);
    }
    if (next.params[query.handle] && Object.keys(next.params[query.handle]!).length === 0) delete next.params[query.handle];
  }
  return next;
}
