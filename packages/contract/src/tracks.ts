/**
 * Tracks and the queries over them (HomeStudio map prep-recipes, ticket 154): what the NLE and Claude read of a
 * recording. Five kinds of track (words, curve, events, segments, regions), and a query tree over them evaluated at read
 * time by `evaluate`, one pure function the page runs on every bar move and the engine runs for the API and MCP.
 * Nothing in the query layer starts a job: moving a bar changes the events, and no model runs again.
 *
 * Every time is seconds of the recording's own file, unless a field says frames. Nothing here knows a label: curves,
 * events and segments are named by label, and a query saved as "laughs" is data in a preset.
 */
import type { Transcript } from "./api";

// ---- the tracks ---------------------------------------------------------------------------------------------------

/** Who made a track (153's runner fills it): the capability asked for and what answered it on this machine. */
export interface Provenance {
  capability: string;
  /** module.json id. */
  module: string;
  implementation: string;
  version: string;
  params: Record<string, unknown>;
  /** The tracks (and evaluated queries) it read, at the hash it read. */
  inputs: { track: string; hash: string }[];
  /** The runner's cache key. */
  hash: string;
  madeAt: string;
}

export type TrackKind = "words" | "curve" | "events" | "segments" | "regions";

interface HeadBase {
  /** The output name the prep bound ("sounds", "speakers", "bits"); unique per recording, the same across re-runs. */
  id: string;
  /** "<folder>/<file>". */
  recording: string;
  /** The body, relative to the folder's .meta/. Bodies carry no header, so a regions body is FilmData exactly. */
  file: string;
  /** Labels it uses, in order: curve channels, event/segment labels, speaker ids S1…, region names P1…. Ids, never display names. */
  labels: string[];
  made: Provenance;
}

export type TrackHead = HeadBase &
  (
    | { kind: "words" }
    /** body: id.u8, channel-major Uint8, v = byte / 255. */
    | { kind: "curve"; hop: number; start: number; frames: number }
    | { kind: "events" }
    | { kind: "segments" }
    /** body: FilmData; row.frame is the recording's frame. */
    | { kind: "regions"; fps: number; sampleFps: number }
  );

/** .meta/<file>.tracks.json: the runner writes it, everything reads it first. */
export interface TrackIndex {
  recording: string;
  seconds: number;
  tracks: TrackHead[];
}

export interface TrackEvent {
  id: string;
  label: string;
  start: number;
  end: number;
  peak?: number;
  data?: Record<string, string | number | boolean>;
}

export interface Segment {
  /** Module-made "<track>-<n>", owner-made "o<n>". */
  id: string;
  /** "bit", "topic", "feature", or a speaker id S1 / "room". */
  label: string;
  start: number;
  end: number;
  title?: string;
  tags?: string[];
  /** What the model said of it (selfContained, closerLine, kind); never a score that depends on a query's params. */
  attrs?: Record<string, string | number | boolean>;
}

/** A filmed game's data track shape. `parameters.speakers: { S1: "P1" }` is the module's link of a speaker to a region. */
export interface FilmData {
  fps: number;
  width: number;
  height: number;
  parameters: Record<string, unknown>;
  rows: { frame: number; regions?: Record<string, [number, number, number, number]>; [column: string]: unknown }[];
}

/** A label as read: its id, the owner's name for it, and the speaker/region it is linked to. */
export interface LabelView {
  id: string;
  name: string | null;
  link: string | null;
}

/** The read view one GET answers: a head, its body with the owner's edits laid over, its labels. A curve's bytes come apart. */
export type Track = TrackHead & { names: LabelView[]; lost?: LostEdit[] } & (
    | { kind: "words"; transcript: Transcript }
    | { kind: "curve" }
    | { kind: "events"; events: TrackEvent[] }
    | { kind: "segments"; segments: (Segment & { by: "module" | "owner"; edited?: ("edges" | "title" | "tags")[] })[] }
    | { kind: "regions"; data: FilmData }
  );

/** The owner's edits on one recording's tracks: store recording-edits/<folder>/<file>.json, its own Undo scope. */
export interface TrackEdits {
  recording: string;
  /** Track id, then segment id. */
  segments: Record<string, Record<string, SegmentEdit>>;
  /** Track id: segments the owner drew. */
  added: Record<string, Segment[]>;
  /** Track id, then label id (S2, P1). */
  labels: Record<string, Record<string, LabelEdit>>;
  /** Query handle: its params here ({ laughs: { bar: 0.42 } }). */
  params: Record<string, Record<string, number>>;
  /** This recording's own. */
  queries: NamedTrackQuery[];
  lost?: LostEdit[];
}
/**
 * The words an owner's track edit goes by, in the engine's log of them and in the studio's Undo ("Undo a bit's edges"):
 * what a `PATCH …/tracks/edits` changed.
 */
export function patchLabel(patch: {
  segments?: Record<string, Record<string, { start?: number; end?: number; title?: string | null; tags?: string[] | null; removed?: boolean } | null>>;
  added?: object;
  labels?: object;
  params?: object;
  queries?: unknown;
}): string {
  const parts: string[] = [];
  const segments = Object.values(patch.segments ?? {}).flatMap((byId) => Object.values(byId));
  if (segments.some((c) => c && (c.start !== undefined || c.end !== undefined))) parts.push("a bit's edges");
  if (segments.some((c) => c && (c.title !== undefined || c.tags !== undefined))) parts.push("a title");
  if (segments.some((c) => c === null || c?.removed !== undefined)) parts.push("a bit removed");
  if (Object.keys(patch.added ?? {}).length > 0) parts.push("a bit drawn");
  if (Object.keys(patch.labels ?? {}).length > 0) parts.push("a speaker's name");
  if (Object.keys(patch.params ?? {}).length > 0) parts.push("the bar");
  if (patch.queries) parts.push("a saved query");
  return parts.length === 0 ? "track edit" : parts.join(" and ");
}

export interface SegmentEdit {
  was: { start: number; end: number; title?: string };
  start?: number;
  end?: number;
  title?: string;
  tags?: string[];
  removed?: true;
}
/** `was.spans`: up to 20 of the label's longest spans as the module made them, to find it again after a re-run renumbers. */
export interface LabelEdit {
  was: { spans: [number, number][] };
  name?: string;
  link?: string | null;
}
export interface LostEdit {
  track: string;
  label?: string;
  segment?: string;
  was: unknown;
  edit: Omit<SegmentEdit, "was"> | Omit<LabelEdit, "was">;
}

// ---- the query layer ----------------------------------------------------------------------------------------------

/** A number, or a param of the named query (a bar), optionally offset: off = { param: "bar", plus: -0.2 }. */
export type Num = number | { param: string; times?: number; plus?: number };

export type CurveQuery =
  | { op: "channel"; track: string; label: string }
  | { op: "max" | "mean"; of: CurveQuery[] }
  | { op: "median"; of: CurveQuery; seconds: Num }
  | { op: "ref"; handle: string; params?: Record<string, Num> };

export type SpanQuery =
  /** Hysteresis: a span starts above `on` and holds until the curve is at or under `off` (default `on`). */
  | { op: "above"; of: CurveQuery; on: Num; off?: Num }
  /** Events or segments; a label matches an id or an owner's name. */
  | { op: "spans"; track: string; labels?: string[]; tags?: string[] }
  | { op: "words"; track: string; speakers?: string[]; text?: string }
  | { op: "silences"; track: string; min?: Num }
  | { op: "minLength"; of: SpanQuery; seconds: Num }
  | { op: "mergeGaps"; of: SpanQuery; seconds: Num }
  | { op: "pad"; of: SpanQuery; before: Num; after: Num }
  /** Time intersection / union. */
  | { op: "and" | "or"; of: SpanQuery[] }
  /** Complement over the recording. */
  | { op: "not"; of: SpanQuery }
  | { op: "near"; of: SpanQuery; to: SpanQuery; within: Num; side?: "before" | "after" | "either" }
  /** Keep whole `of` spans that lie in an `in` span. */
  | { op: "within"; of: SpanQuery; in: SpanQuery }
  /** Relabel by linked label (S1 to P1 of track `to`); unlinked dropped. */
  | { op: "link"; of: SpanQuery; to: string }
  /** Z-scored within the recording. */
  | { op: "score"; of: SpanQuery; measures: Record<string, Measure>; rank?: Record<string, number> }
  | { op: "ref"; handle: string; params?: Record<string, Num> };

export type Measure =
  | { count: SpanQuery; perMinute?: true }
  | { share: SpanQuery }
  | { longest: SpanQuery }
  | { peak: CurveQuery }
  | { mean: CurveQuery }
  /** What follows the span's end: a closer. */
  | { after: SpanQuery; within: Num; take: "longest" | "first" };

export type TrackQuery = CurveQuery | SpanQuery;

export interface Span {
  start: number;
  end: number;
  label?: string;
  peak?: number;
  ids?: string[];
  scores?: Record<string, number>;
  rank?: number;
}

/** A saved query, as semantic-graph names them: id for identity, handle for references, label for people. */
export interface NamedTrackQuery {
  /** Stable, never shown. */
  id: string;
  /** Immutable, normalized ("laughs"); what a ref and an MCP call name. */
  handle: string;
  /** Editable display name ("Laughs"). */
  label?: string;
  returns: "curve" | "spans";
  /** Its knobs. `bar` names the curve the knob is drawn on as a draggable line. */
  params?: Record<string, { value: number; min?: number; max?: number; step?: number; bar?: CurveQuery }>;
  query: TrackQuery;
  /** Drawn under the clip; placed as Script moments. */
  show?: { lane?: true; script?: true };
}

export interface QueryAnswer {
  recording: string;
  handle: string | null;
  /** As resolved: call, then recording, then recipe default. */
  params: Record<string, number>;
  /** Capped at 300 for MCP, whole for the API. */
  spans: Span[];
  count: number;
  seconds: number;
  truncated?: true;
  /** Track id to body hash, plus "edits" to the edits' version. */
  read: Record<string, string>;
}

// ---- what the evaluator reads -------------------------------------------------------------------------------------

export interface EvalWord {
  id: string;
  text: string;
  start: number;
  end: number;
  /** A label id of the speakers track, as the read view sets it. */
  speaker?: string;
}

/**
 * One track as the evaluator holds it: the body decoded, no more. `names` are the owner's names and links of its
 * labels (`Track.names`); a words track carries the names of its speakers' track there, so `speakers: ["Heckler"]` finds them.
 */
export type EvalTrack = { id: string; labels: string[]; names?: LabelView[] } & (
  | { kind: "words"; words: EvalWord[] }
  | { kind: "curve"; hop: number; start: number; frames: number; bytes: Uint8Array }
  | { kind: "events"; events: TrackEvent[] }
  | { kind: "segments"; segments: Segment[] }
  | { kind: "regions"; data: FilmData }
);

/** Everything a query reads: the recording's tracks, its length, the named queries a ref can reach, the recording's own params. */
export interface TrackSet {
  seconds: number;
  tracks: Record<string, EvalTrack>;
  /** Every query a ref may name: the recording's own, then each bound recipe's. */
  queries?: NamedTrackQuery[];
  /** The recording's params by query handle (`TrackEdits.params`). */
  saved?: Record<string, Record<string, number>>;
}

/** A curve as the evaluator makes it: 0–1 per frame, frame i covering [start + i·hop, start + (i+1)·hop). */
export interface Curve {
  hop: number;
  start: number;
  values: Float32Array;
}

/** Why a query can't be read: a track or handle that isn't there, a wrong kind, a missing param, a ref cycle. */
export class QueryError extends Error {
  override name = "QueryError";
}

// ---- small things -------------------------------------------------------------------------------------------------

const r3 = (x: number): number => Math.round(x * 1000) / 1000;
const EPS = 1e-9;

/** A handle as it is stored: lower case, no `@`, words joined by `-`. */
export const normalizeHandle = (s: string): string =>
  s
    .trim()
    .replace(/^@+/, "")
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

type Params = Record<string, number>;

function num(n: Num, p: Params): number {
  if (typeof n === "number") return n;
  const v = p[n.param];
  if (v === undefined || !Number.isFinite(v)) throw new QueryError(`param "${n.param}" has no value here`);
  return v * (n.times ?? 1) + (n.plus ?? 0);
}

/** `label` as a track knows it: an id, or the owner's name for one (case-insensitive). */
function labelMatches(t: EvalTrack, label: string | undefined, want: string): boolean {
  if (label === undefined) return false;
  if (label === want) return true;
  const w = want.toLowerCase();
  return (t.names ?? []).some((n) => n.id === label && n.name !== null && n.name.toLowerCase() === w);
}

const isCurveOp = (q: TrackQuery): boolean => q.op === "channel" || q.op === "max" || q.op === "mean" || q.op === "median";

// ---- spans --------------------------------------------------------------------------------------------------------

const byStart = (a: Span, b: Span): number => a.start - b.start || a.end - b.end;

function tidy(spans: Span[]): Span[] {
  return spans.filter((s) => s.end - s.start > EPS).sort(byStart);
}

/** Spans in time order, those that touch or overlap within `gap` made one; the first's label, every id, the greatest peak. */
function merged(spans: Span[], gap = 0): Span[] {
  const out: Span[] = [];
  for (const s of tidy(spans)) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end + gap + EPS) {
      last.end = Math.max(last.end, s.end);
      if (s.ids) last.ids = [...(last.ids ?? []), ...s.ids];
      if (s.peak !== undefined) last.peak = Math.max(last.peak ?? 0, s.peak);
    } else out.push({ ...s, ids: s.ids ? [...s.ids] : undefined });
  }
  return out.map(clean);
}

/** Drops the keys that are undefined, so a span compares equal to one written out by hand. */
function clean(s: Span): Span {
  const o: Span = { start: r3(s.start), end: r3(s.end) };
  if (s.label !== undefined) o.label = s.label;
  if (s.peak !== undefined) o.peak = s.peak;
  if (s.ids !== undefined) o.ids = s.ids;
  if (s.scores !== undefined) o.scores = s.scores;
  if (s.rank !== undefined) o.rank = s.rank;
  return o;
}

/** The parts of `a` inside `b` (both merged and in order): each keeps `a`'s label and ids. */
function clipTo(a: Span[], b: Span[]): Span[] {
  const out: Span[] = [];
  let j = 0;
  for (const s of a) {
    while (j < b.length && b[j]!.end <= s.start + EPS) j++;
    for (let k = j; k < b.length && b[k]!.start < s.end - EPS; k++) {
      const start = Math.max(s.start, b[k]!.start);
      const end = Math.min(s.end, b[k]!.end);
      if (end - start > EPS) out.push(clean({ ...s, start, end }));
    }
  }
  return out;
}

function union(sets: Span[][]): Span[] {
  const all = sets.flatMap((s, i) => s.map((x) => ({ x, i }))).sort((a, b) => byStart(a.x, b.x));
  const out: { span: Span; from: number }[] = [];
  for (const { x, i } of all) {
    if (x.end - x.start <= EPS) continue;
    const last = out[out.length - 1];
    if (last && x.start <= last.span.end + EPS) {
      last.span.end = Math.max(last.span.end, x.end);
      if (x.peak !== undefined) last.span.peak = Math.max(last.span.peak ?? 0, x.peak);
      // The left side's label and ids: those of the lowest set that reached into it.
      if (i < last.from) {
        last.from = i;
        last.span.label = x.label;
        last.span.ids = x.ids ? [...x.ids] : undefined;
      } else if (i === last.from && x.ids) last.span.ids = [...(last.span.ids ?? []), ...x.ids];
    } else out.push({ span: { ...x, ids: x.ids ? [...x.ids] : undefined }, from: i });
  }
  return out.map((o) => clean(o.span));
}

function complement(spans: Span[], seconds: number): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const s of merged(spans)) {
    if (s.start > at + EPS) out.push({ start: at, end: Math.min(s.start, seconds) });
    at = Math.max(at, s.end);
  }
  if (seconds > at + EPS) out.push({ start: at, end: seconds });
  return out.filter((s) => s.end - s.start > EPS).map(clean);
}

// ---- curves -------------------------------------------------------------------------------------------------------

function channelOf(t: EvalTrack, label: string): Curve {
  if (t.kind !== "curve") throw new QueryError(`track "${t.id}" is ${t.kind}, not a curve`);
  let i = t.labels.indexOf(label);
  if (i < 0) i = t.labels.findIndex((l) => labelMatches(t, l, label));
  if (i < 0) throw new QueryError(`track "${t.id}" has no channel "${label}"`);
  const values = new Float32Array(t.frames);
  const from = i * t.frames;
  for (let f = 0; f < t.frames; f++) values[f] = (t.bytes[from + f] ?? 0) / 255;
  return { hop: t.hop, start: t.start, values };
}

/** `c` read on `on`'s grid, 0 where it has no frame. */
function onGrid(c: Curve, on: Curve): Float32Array {
  if (c.hop === on.hop && c.start === on.start && c.values.length === on.values.length) return c.values;
  const out = new Float32Array(on.values.length);
  for (let i = 0; i < out.length; i++) {
    const f = Math.floor((on.start + i * on.hop - c.start) / c.hop + EPS);
    out[i] = f >= 0 && f < c.values.length ? c.values[f]! : 0;
  }
  return out;
}

/** The median of a window of 2·radius+1 frames (narrower at the ends), kept as a sorted window that slides. */
function slidingMedian(values: Float32Array, radius: number): Float32Array {
  const n = values.length;
  if (radius <= 0 || n === 0) return values;
  const out = new Float32Array(n);
  const win = new Float32Array(Math.min(n, 2 * radius + 1) + 1);
  let len = 0;
  const insert = (v: number) => {
    let lo = 0;
    let hi = len;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (win[mid]! < v) lo = mid + 1;
      else hi = mid;
    }
    win.copyWithin(lo + 1, lo, len);
    win[lo] = v;
    len++;
  };
  const remove = (v: number) => {
    let lo = 0;
    let hi = len;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (win[mid]! < v) lo = mid + 1;
      else hi = mid;
    }
    win.copyWithin(lo, lo + 1, len);
    len--;
  };
  for (let i = 0; i < Math.min(n, radius); i++) insert(values[i]!);
  for (let i = 0; i < n; i++) {
    if (i - radius - 1 >= 0) remove(values[i - radius - 1]!);
    if (i + radius < n) insert(values[i + radius]!);
    out[i] = len & 1 ? win[len >> 1]! : (win[(len >> 1) - 1]! + win[len >> 1]!) / 2;
  }
  return out;
}

function aboveSpans(c: Curve, on: number, off: number): Span[] {
  const out: Span[] = [];
  const v = c.values;
  off = Math.min(off, on);
  let from = -1;
  let peak = 0;
  const close = (to: number) => out.push({ start: r3(c.start + from * c.hop), end: r3(c.start + to * c.hop), peak: r3(peak) });
  for (let i = 0; i < v.length; i++) {
    const x = v[i]!;
    if (from < 0) {
      if (x > on) {
        from = i;
        peak = x;
      }
    } else if (x > off) {
      if (x > peak) peak = x;
    } else {
      close(i);
      from = -1;
    }
  }
  if (from >= 0) close(v.length);
  return out;
}

/** The frames of `c` that `[a, b)` covers, as a half-open range. */
function frames(c: Curve, a: number, b: number): [number, number] {
  const i0 = Math.max(0, Math.floor((a - c.start) / c.hop + EPS));
  const i1 = Math.min(c.values.length, Math.ceil((b - c.start) / c.hop - EPS));
  return [i0, Math.max(i0, i1)];
}

// ---- the evaluator ------------------------------------------------------------------------------------------------

interface Ctx {
  set: TrackSet;
  memo: Map<string, Curve | Span[]>;
  stack: string[];
}

function track(ctx: Ctx, id: string): EvalTrack {
  const t = ctx.set.tracks[id];
  if (!t) throw new QueryError(`no track "${id}" on this recording`);
  return t;
}

function named(ctx: Ctx, handle: string): NamedTrackQuery {
  const h = normalizeHandle(handle);
  const q = (ctx.set.queries ?? []).find((n) => n.handle === h);
  if (!q) throw new QueryError(`no query "@${h}"`);
  return q;
}

/** A named query's params as they stand: its defaults, then the recording's, then `over`. */
export function resolveParams(q: NamedTrackQuery, saved?: TrackSet["saved"], over?: Params): Params {
  const out: Params = {};
  for (const [k, v] of Object.entries(q.params ?? {})) out[k] = v.value;
  Object.assign(out, saved?.[q.handle], over);
  return out;
}

function enter<T extends Curve | Span[]>(ctx: Ctx, q: NamedTrackQuery, ref: { params?: Record<string, Num> }, p: Params, want: "curve" | "spans"): T {
  if (q.returns !== want) throw new QueryError(`@${q.handle} returns ${q.returns}, and is used where ${want} is needed`);
  if (ctx.stack.includes(q.handle)) throw new QueryError(`query cycle: ${[...ctx.stack, q.handle].map((h) => `@${h}`).join(" → ")}`);
  const over: Params = {};
  for (const [k, n] of Object.entries(ref.params ?? {})) over[k] = num(n, p);
  const child = resolveParams(q, ctx.set.saved, over);
  const key = `${q.handle}|${JSON.stringify(child)}`;
  const hit = ctx.memo.get(key);
  if (hit) return hit as T;
  ctx.stack.push(q.handle);
  try {
    const out = want === "curve" ? curve(ctx, q.query as CurveQuery, child) : spans(ctx, q.query as SpanQuery, child);
    ctx.memo.set(key, out);
    return out as T;
  } finally {
    ctx.stack.pop();
  }
}

function curve(ctx: Ctx, q: CurveQuery, p: Params): Curve {
  switch (q.op) {
    case "channel":
      return channelOf(track(ctx, q.track), q.label);
    case "max":
    case "mean": {
      if (q.of.length === 0) throw new QueryError(`${q.op} needs at least one curve`);
      const cs = q.of.map((c) => curve(ctx, c, p));
      const base = cs[0]!;
      const grids = cs.map((c) => onGrid(c, base));
      const values = new Float32Array(base.values.length);
      for (let i = 0; i < values.length; i++) {
        let acc = grids[0]![i]!;
        for (let k = 1; k < grids.length; k++) {
          const x = grids[k]![i]!;
          acc = q.op === "max" ? (x > acc ? x : acc) : acc + x;
        }
        values[i] = q.op === "mean" ? acc / grids.length : acc;
      }
      return { hop: base.hop, start: base.start, values };
    }
    case "median": {
      const c = curve(ctx, q.of, p);
      const seconds = num(q.seconds, p);
      return { hop: c.hop, start: c.start, values: slidingMedian(c.values, Math.round(seconds / c.hop / 2)) };
    }
    case "ref":
      return enter<Curve>(ctx, named(ctx, q.handle), q, p, "curve");
  }
}

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}'\s]/gu, " ").replace(/\s+/g, " ").trim();

function spans(ctx: Ctx, q: SpanQuery, p: Params): Span[] {
  switch (q.op) {
    case "above": {
      const on = num(q.on, p);
      return aboveSpans(curve(ctx, q.of, p), on, q.off === undefined ? on : num(q.off, p));
    }
    case "spans": {
      const t = track(ctx, q.track);
      if (t.kind !== "events" && t.kind !== "segments") throw new QueryError(`track "${t.id}" is ${t.kind}; spans reads events or segments`);
      const rows: (TrackEvent | Segment)[] = t.kind === "events" ? t.events : t.segments;
      const tags = q.tags;
      return tidy(
        rows
          .filter((r) => !q.labels || q.labels.some((l) => labelMatches(t, r.label, l)))
          .filter((r) => !tags || (t.kind === "segments" && (r as Segment).tags?.some((x) => tags.includes(x))))
          .map((r) => ({ start: r.start, end: r.end, label: r.label, ids: [r.id], ...("peak" in r && r.peak !== undefined ? { peak: r.peak } : {}) })),
      ).map(clean);
    }
    case "words": {
      const t = track(ctx, q.track);
      if (t.kind !== "words") throw new QueryError(`track "${t.id}" is ${t.kind}, not words`);
      const ok = (w: EvalWord) => !q.speakers || q.speakers.some((s) => w.speaker === s || (w.speaker !== undefined && labelMatches(t, w.speaker, s)));
      const mk = (ws: EvalWord[]): Span => clean({ start: ws[0]!.start, end: ws[ws.length - 1]!.end, label: ws[0]!.speaker, ids: ws.map((w) => w.id) });
      const words = t.words.filter(ok);
      const phrase = q.text === undefined ? [] : norm(q.text).split(" ").filter(Boolean);
      if (phrase.length === 0) return tidy(words.map((w) => mk([w])));
      // A phrase matches whole words in a row (of the filtered ones, so speakers can't be skipped over).
      const toks = words.map((w) => norm(w.text).split(" ").filter(Boolean));
      const out: Span[] = [];
      for (let i = 0; i < words.length; i++) {
        let k = 0;
        let j = i;
        while (j < words.length && k < phrase.length) {
          const ts = toks[j]!;
          if (ts.length === 0) {
            j++;
            continue;
          }
          if (!ts.every((x, m) => x === phrase[k + m])) break;
          k += ts.length;
          j++;
        }
        if (k === phrase.length) out.push(mk(words.slice(i, j)));
      }
      return tidy(out);
    }
    case "silences": {
      const t = track(ctx, q.track);
      const min = q.min === undefined ? 0.2 : num(q.min, p);
      const ends: Span[] =
        t.kind === "words"
          ? t.words.map((w) => ({ start: w.start, end: w.end }))
          : t.kind === "events" || t.kind === "segments"
            ? (t.kind === "events" ? t.events : t.segments).map((r) => ({ start: r.start, end: r.end }))
            : (() => {
                throw new QueryError(`track "${t.id}" is ${t.kind}; silences reads words, events or segments`);
              })();
      // Gaps between what was said: the recording's two ends are not pauses.
      const out: Span[] = [];
      let at = -1;
      for (const s of merged(ends)) {
        if (at >= 0 && s.start - at >= min - EPS) out.push({ start: at, end: s.start });
        at = Math.max(at, s.end);
      }
      return out.map(clean);
    }
    case "minLength": {
      const seconds = num(q.seconds, p);
      return spans(ctx, q.of, p).filter((s) => s.end - s.start >= seconds - EPS);
    }
    case "mergeGaps":
      return merged(spans(ctx, q.of, p), num(q.seconds, p));
    case "pad": {
      const before = num(q.before, p);
      const after = num(q.after, p);
      return spans(ctx, q.of, p).map((s) => clean({ ...s, start: Math.max(0, s.start - before), end: Math.min(ctx.set.seconds, s.end + after) }));
    }
    case "and": {
      if (q.of.length === 0) return [];
      const [first, ...rest] = q.of.map((c) => tidy(spans(ctx, c, p)));
      let out = first!;
      for (const r of rest) out = clipTo(out, merged(r));
      return out;
    }
    case "or":
      return union(q.of.map((c) => tidy(spans(ctx, c, p))));
    case "not":
      return complement(spans(ctx, q.of, p), ctx.set.seconds);
    case "near": {
      const within = num(q.within, p);
      const to = merged(spans(ctx, q.to, p));
      const side = q.side ?? "either";
      return spans(ctx, q.of, p).filter((s) =>
        to.some((t) => {
          const after = t.start <= s.start + EPS && s.start - t.end <= within + EPS;
          const before = s.start <= t.start + EPS && t.start - s.end <= within + EPS;
          return side === "after" ? after : side === "before" ? before : after || before || (s.start < t.end && t.start < s.end);
        }),
      );
    }
    case "within": {
      const into = merged(spans(ctx, q.in, p));
      return spans(ctx, q.of, p).filter((s) => into.some((i) => s.start >= i.start - EPS && s.end <= i.end + EPS));
    }
    case "link": {
      const to = track(ctx, q.to);
      const links = linkMap(ctx.set, to);
      const out: Span[] = [];
      for (const s of spans(ctx, q.of, p)) {
        const target = s.label === undefined ? undefined : links.get(s.label);
        if (target !== undefined) out.push({ ...s, label: target });
      }
      return out;
    }
    case "score":
      return scored(ctx, q, p);
    case "ref":
      return enter<Span[]>(ctx, named(ctx, q.handle), q, p, "spans");
  }
}

/** Which label of `to` each label of the other tracks is linked to: the module's (`parameters.speakers`), then the owner's, which win. */
function linkMap(set: TrackSet, to: EvalTrack): Map<string, string> {
  const out = new Map<string, string>();
  const mine = new Set(to.labels);
  if (to.kind === "regions") {
    const said = to.data.parameters?.speakers;
    if (said && typeof said === "object") for (const [k, v] of Object.entries(said)) if (typeof v === "string") out.set(k, v);
  }
  for (const t of Object.values(set.tracks))
    for (const n of t.names ?? []) {
      if (n.link !== null && t !== to && mine.has(n.link)) out.set(n.id, n.link);
      else if (n.link !== null && t === to && !out.has(n.link)) out.set(n.link, n.id);
    }
  return out;
}

function scored(ctx: Ctx, q: Extract<SpanQuery, { op: "score" }>, p: Params): Span[] {
  const base = spans(ctx, q.of, p);
  const names = Object.keys(q.measures);
  const raw: Record<string, number[]> = {};
  for (const name of names) raw[name] = measure(ctx, q.measures[name]!, base, p);
  const z: Record<string, number[]> = {};
  for (const name of names) {
    const xs = raw[name]!;
    const mean = xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length || 1));
    z[name] = xs.map((x) => (sd > EPS ? (x - mean) / sd : 0));
  }
  const out = base.map((s, i) => {
    const scores: Record<string, number> = {};
    for (const name of names) scores[name] = r3(z[name]![i]!);
    return { ...s, scores };
  });
  if (q.rank) {
    const total = base.map((_, i) => Object.entries(q.rank!).reduce((a, [k, w]) => a + w * (z[k]?.[i] ?? 0), 0));
    const order = total.map((t, i) => ({ t, i })).sort((a, b) => b.t - a.t || a.i - b.i);
    order.forEach((o, place) => (out[o.i]!.rank = place + 1));
  }
  return out.map(clean);
}

const overlaps = (a: Span, b: Span): boolean => b.end > a.start + EPS && b.start < a.end - EPS;

function measure(ctx: Ctx, m: Measure, base: Span[], p: Params): number[] {
  if ("count" in m) {
    const set = spans(ctx, m.count, p);
    return base.map((s) => {
      const n = set.filter((x) => overlaps(s, x)).length;
      return m.perMinute ? n / Math.max((s.end - s.start) / 60, EPS) : n;
    });
  }
  if ("share" in m) {
    const set = merged(spans(ctx, m.share, p));
    return base.map((s) => set.reduce((a, x) => a + Math.max(0, Math.min(s.end, x.end) - Math.max(s.start, x.start)), 0) / Math.max(s.end - s.start, EPS));
  }
  if ("longest" in m) {
    const set = spans(ctx, m.longest, p);
    return base.map((s) => set.reduce((a, x) => Math.max(a, Math.min(s.end, x.end) - Math.max(s.start, x.start)), 0));
  }
  if ("peak" in m || "mean" in m) {
    const c = curve(ctx, ("peak" in m ? m.peak : m.mean) as CurveQuery, p);
    return base.map((s) => {
      const [i0, i1] = frames(c, s.start, s.end);
      if (i1 <= i0) return 0;
      let peak = 0;
      let sum = 0;
      for (let i = i0; i < i1; i++) {
        const x = c.values[i]!;
        sum += x;
        if (x > peak) peak = x;
      }
      return "peak" in m ? peak : sum / (i1 - i0);
    });
  }
  const set = spans(ctx, m.after, p);
  const within = num(m.within, p);
  return base.map((s) => {
    const next = set.filter((x) => x.start >= s.end - EPS && x.start <= s.end + within + EPS);
    if (next.length === 0) return 0;
    const lens = next.map((x) => x.end - x.start);
    return m.take === "first" ? lens[0]! : Math.max(...lens);
  });
}

// ---- the entry points ---------------------------------------------------------------------------------------------

/**
 * Reads `query` over `tracks`, with `params` as the values its `{ param }` numbers take. A curve query gives a Curve and a
 * span query gives Spans in time order; a ref gives what the named query it names returns. Throws a QueryError for a
 * track or handle that isn't there, a kind that doesn't fit, a param with no value or a ref cycle. It reads, and starts nothing.
 */
export function evaluate(query: TrackQuery, tracks: TrackSet, params: Params = {}): Curve | Span[] {
  const ctx: Ctx = { set: tracks, memo: new Map(), stack: [] };
  return isCurveQuery(query, tracks) ? curve(ctx, query as CurveQuery, params) : spans(ctx, query as SpanQuery, params);
}

export function evaluateCurve(query: CurveQuery, tracks: TrackSet, params: Params = {}): Curve {
  return curve({ set: tracks, memo: new Map(), stack: [] }, query, params);
}

export function evaluateSpans(query: SpanQuery, tracks: TrackSet, params: Params = {}): Span[] {
  return spans({ set: tracks, memo: new Map(), stack: [] }, query, params);
}

function isCurveQuery(q: TrackQuery, set: TrackSet): boolean {
  if (q.op !== "ref") return isCurveOp(q);
  return (set.queries ?? []).find((n) => n.handle === normalizeHandle(q.handle))?.returns === "curve";
}

/** A saved query read with its params as they stand: the call's, then the recording's, then its own defaults. */
export function evaluateNamed(handle: string, tracks: TrackSet, over?: Params): { query: NamedTrackQuery; params: Params; result: Curve | Span[] } {
  const h = normalizeHandle(handle);
  const query = (tracks.queries ?? []).find((n) => n.handle === h);
  if (!query) throw new QueryError(`no query "@${h}"`);
  const params = resolveParams(query, tracks.saved, over);
  const ctx: Ctx = { set: tracks, memo: new Map(), stack: [h] };
  const result = query.returns === "curve" ? curve(ctx, query.query as CurveQuery, params) : spans(ctx, query.query as SpanQuery, params);
  return { query, params, result };
}

/**
 * What a query call answers (the MCP `track_query`, `POST …/tracks/query`): the spans, how many and how long, capped when
 * `cap` is given. `read` is what the caller hashed of the bodies; the evaluator knows none.
 */
export function answer(
  tracks: TrackSet,
  call: { recording: string; handle?: string; query?: SpanQuery; params?: Params; cap?: number; read?: Record<string, string> },
): QueryAnswer {
  let found: Span[];
  let params: Params;
  let handle: string | null = null;
  if (call.handle !== undefined) {
    const r = evaluateNamed(call.handle, tracks, call.params);
    if (!Array.isArray(r.result)) throw new QueryError(`@${r.query.handle} returns a curve; ask for spans`);
    found = r.result;
    params = r.params;
    handle = r.query.handle;
  } else {
    if (!call.query) throw new QueryError("a query call names a handle or gives a query");
    params = call.params ?? {};
    found = evaluateSpans(call.query, tracks, params);
  }
  const out: QueryAnswer = {
    recording: call.recording,
    handle,
    params,
    spans: call.cap !== undefined ? found.slice(0, call.cap) : found,
    count: found.length,
    seconds: r3(found.reduce((a, s) => a + (s.end - s.start), 0)),
    read: call.read ?? {},
  };
  if (call.cap !== undefined && found.length > call.cap) out.truncated = true;
  return out;
}

// ---- refs ---------------------------------------------------------------------------------------------------------

/** Every handle a query names, in the order met. Walks the whole tree, measures included. */
export function collectRefs(query: TrackQuery | Measure): string[] {
  const out: string[] = [];
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (x === null || typeof x !== "object") return;
    const o = x as Record<string, unknown>;
    if (o.op === "ref" && typeof o.handle === "string") out.push(normalizeHandle(o.handle));
    for (const [k, v] of Object.entries(o)) if (k !== "params" || o.op !== "ref") walk(v);
  };
  walk(query);
  return out;
}

/** The first ref cycle among `queries`, as the handles round it (a, b, a), or null. Run at save, as semantic-graph's `collectQueryRefs` is. */
export function findRefCycle(queries: NamedTrackQuery[]): string[] | null {
  const by = new Map(queries.map((q) => [q.handle, q]));
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (h: string): string[] | null => {
    const at = path.indexOf(h);
    if (at >= 0) return [...path.slice(at), h];
    if (done.has(h)) return null;
    const q = by.get(h);
    if (!q) return null;
    path.push(h);
    for (const r of collectRefs(q.query)) {
      const c = visit(r);
      if (c) return c;
    }
    path.pop();
    done.add(h);
    return null;
  };
  for (const q of queries) {
    const c = visit(q.handle);
    if (c) return c;
  }
  return null;
}

/** Why `queries` can't be saved, in words: a duplicate handle, a ref to nothing, a ref cycle. Empty when they can. */
export function queryProblems(queries: NamedTrackQuery[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const q of queries) {
    if (q.handle !== normalizeHandle(q.handle) || q.handle === "") problems.push(`"${q.handle}" is not a handle: ${normalizeHandle(q.handle) || "nothing"} is`);
    if (seen.has(q.handle)) problems.push(`two queries are called @${q.handle}`);
    seen.add(q.handle);
  }
  for (const q of queries) for (const r of collectRefs(q.query)) if (!seen.has(r)) problems.push(`@${q.handle} names @${r}, which is not there`);
  const cycle = findRefCycle(queries);
  if (cycle) problems.push(`query cycle: ${cycle.map((h) => `@${h}`).join(" → ")}`);
  return problems;
}

// ---- for the page and for Claude ----------------------------------------------------------------------------------

/**
 * `values` (a curve's frames, or a channel's bytes with `scale` 1/255) cut into `bins` buckets over frames [from, to):
 * the least and the most in each, which is what a lane draws per pixel. A bucket always holds at least one frame, so
 * more bins than frames repeats frames and never leaves a gap.
 */
export function decimate(values: ArrayLike<number>, bins: number, from = 0, to = values.length, scale = 1): { min: Float32Array; max: Float32Array } {
  const n = Math.max(0, Math.min(values.length, to) - Math.max(0, from));
  const b = Math.max(1, Math.floor(bins));
  const min = new Float32Array(b);
  const max = new Float32Array(b);
  if (n === 0) return { min, max };
  const lo0 = Math.max(0, from);
  for (let i = 0; i < b; i++) {
    const lo = lo0 + Math.min(n - 1, Math.floor((i * n) / b));
    const hi = Math.min(lo0 + n, Math.max(lo + 1, lo0 + Math.ceil(((i + 1) * n) / b)));
    let mn = Infinity;
    let mx = -Infinity;
    for (let k = lo; k < hi; k++) {
      const v = values[k]!;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    min[i] = mn * scale;
    max[i] = mx * scale;
  }
  return { min, max };
}

/** A curve as a string of digits, 0–9, the most in each of `bins` buckets: what Claude is shown of a curve when it asks (`?bins=120`). */
export function sketch(values: ArrayLike<number>, bins: number, from = 0, to = values.length, scale = 1): string {
  return Array.from(decimate(values, bins, from, to, scale).max, (v) => String(Math.max(0, Math.min(9, Math.round(v * 9))))).join("");
}

export interface LineSentence {
  /** 1-based, the number a line is quoted by. */
  n: number;
  start: number;
  end: number;
  speaker?: string;
  words: EvalWord[];
}

/** Words cut into sentences: at a word ending in . ? ! … once past it, a pause of `gap` seconds, or another speaker. */
export function trackSentences(words: EvalWord[], opts: { gap?: number } = {}): LineSentence[] {
  const gap = opts.gap ?? 1;
  const out: LineSentence[] = [];
  let cur: EvalWord[] = [];
  const flush = () => {
    if (cur.length === 0) return;
    out.push({ n: out.length + 1, start: cur[0]!.start, end: cur[cur.length - 1]!.end, speaker: cur[0]!.speaker, words: cur });
    cur = [];
  };
  for (const w of words) {
    const last = cur[cur.length - 1];
    if (last && (w.speaker !== last.speaker || w.start - last.end >= gap)) flush();
    cur.push(w);
    if (/[.?!…]["')\]]*$/.test(w.text)) flush();
  }
  flush();
  return out;
}

const clock = (t: number): string => {
  const s = Math.floor(t);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
};

/**
 * What Claude and the sections module read: the words as numbered sentences, `12 3:41 Heckler: …`, and the spans of
 * each handle written into the text where they begin as `[HANDLE n s]`, n the span's place among that handle's spans
 * and s its length in seconds. A marker goes after the last word that began before its span, so a laugh that comes in
 * on the end of a punchline stands at the end of that line, and one before the first word stands at the start of line 1.
 * `names` turns a speaker id into the owner's name for it.
 */
export function trackLines(
  words: EvalWord[],
  markers: { handle: string; spans: Span[] }[] = [],
  opts: { names?: Record<string, string>; gap?: number } = {},
): string[] {
  const sentences = trackSentences(words, opts);
  // After which word (by index into `words`) each marker goes; -1 is before the first.
  const after = new Map<number, { at: number; text: string }[]>();
  const index = new Map<EvalWord, number>(words.map((w, i) => [w, i]));
  for (const { handle, spans: ss } of markers) {
    [...ss].sort(byStart).forEach((s, i) => {
      let lo = 0;
      let hi = words.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (words[mid]!.start < s.start - EPS) lo = mid + 1;
        else hi = mid;
      }
      const list = after.get(lo - 1) ?? [];
      list.push({ at: s.start, text: `[${handle.toUpperCase()} ${i + 1} ${r3(Math.round((s.end - s.start) * 10) / 10)}s]` });
      after.set(lo - 1, list);
    });
  }
  const mark = (i: number): string =>
    (after.get(i) ?? [])
      .sort((a, b) => a.at - b.at)
      .map((m) => ` ${m.text}`)
      .join("");
  return sentences.map((s, k) => {
    let text = k === 0 ? mark(-1).trim() : "";
    for (const w of s.words) text += `${text ? " " : ""}${w.text}${mark(index.get(w)!)}`;
    const who = s.speaker === undefined ? "" : `${opts.names?.[s.speaker] ?? s.speaker}: `;
    return `${s.n} ${clock(s.start)} ${who}${text.trim()}`;
  });
}
