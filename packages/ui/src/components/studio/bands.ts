import type { AudioClip, CompositionShot, RecordingPrep } from "@homestudio/contract/api";
import { soundPlay } from "@homestudio/contract/sound";
import { decimate, normalizeHandle, type CurveQuery, type EvalTrack, type FilmData, type NamedTrackQuery, type Segment, type Span, type TrackEvent, type TrackSet } from "@homestudio/contract/tracks";
import type { CurveBytes, ListedTrack, TrackEditPatch, TracksListing } from "@/lib/api";
import { regionWords } from "./camera";

/**
 * A recording's tracks drawn as bands under its clip on the timeline and in the library's preview (prep-recipes#161),
 * the pure part: which bands a recording has, where each piece of a cut scene shows its slice of the recording, the
 * curves' columns and the spans' blocks as one path each, the colours of labels and speakers, what a bar's query reads,
 * and the edits a drag or a rename sends. Everything is in seconds of the recording's own file until it is placed.
 * Generic (149): a bar is any saved query's param with a curve to draw it on, segments are any segments track, and
 * speakers are the segments track a speakers module made. People are a regions track: when each person has a box.
 */

const r3 = (x: number) => Math.round(x * 1000) / 1000;

// ---- where a recording plays --------------------------------------------------------------------------------------

/** One stretch of a recording on the cut: a piece of its scene, the slice `[from, to)` of the recording it plays, from `start` for `seconds`. */
export interface Piece {
  key: string;
  start: number;
  seconds: number;
  /** Seconds of the recording: what the piece plays, `head` to `head + seconds × rate`. */
  from: number;
  to: number;
  rate: number;
}

/** The pieces that play `recording`, in time order: every placed leaf of it, a cut scene's pieces each with its own slice (168). */
export function piecesOf(leaves: readonly Pick<CompositionShot, "slot" | "start" | "seconds" | "head" | "rate" | "recording">[], recording: string): Piece[] {
  return leaves
    .filter((l) => l.recording === recording && l.seconds > 0)
    .map((l) => {
      const rate = l.rate || 1;
      return { key: l.slot, start: l.start, seconds: l.seconds, from: l.head, to: l.head + l.seconds * rate, rate };
    })
    .sort((a, b) => a.start - b.start);
}

/** A second of the recording where a piece plays it, in seconds of the composition (the play mapping, 154). */
export const onCut = (p: Pick<Piece, "start" | "from" | "rate">, second: number): number => p.start + (second - p.from) / p.rate;

/** What a sound clip draws: the seconds of its file it plays, and how wide one of them is. */
export interface SoundBand {
  from: number;
  to: number;
  pxPerSec: number;
}

/** A sound clip's band where a second of the timeline is `pxPerSec` wide: at twice its speed a second of its file is half that. */
export function soundBand(c: Pick<AudioClip, "duration" | "mediaStart" | "rate">, pxPerSec: number): SoundBand {
  const { from, to, rate } = soundPlay({ ...c, start: 0 });
  return { from, to, pxPerSec: pxPerSec / rate };
}

/** Where a word of a sound's file lies on its band, in pixels from the clip's left, cut off at the band's ends; never too thin to see. */
export function wordBox(w: { start: number; end: number }, band: SoundBand): { left: number; width: number } {
  const start = Math.max(band.from, w.start);
  return { left: (start - band.from) * band.pxPerSec, width: Math.max(2, (Math.min(band.to, w.end) - start) * band.pxPerSec) };
}

/** The recordings a composition plays, each once, in the order they first play. */
export function recordingsOf(leaves: readonly Pick<CompositionShot, "recording" | "start">[]): string[] {
  return [...new Set([...leaves].sort((a, b) => a.start - b.start).flatMap((l) => (l.recording ? [l.recording] : [])))];
}

/**
 * A piece as drawn: `left` and `width` in pixels of the plot, the slice of the recording across them. The library's preview
 * is one place, the whole recording across the preview's width.
 */
export interface Place {
  key: string;
  left: number;
  width: number;
  from: number;
  to: number;
}

/** The most of a place drawn while the scroller's width isn't known yet (`view.to` Infinity): a zoomed-in hour is millions of pixels. */
const UNKNOWN_VIEW = 6000;

/** The part of a place on screen, in pixels from its left: `view` is the plot's span in view (pixels of the plot). */
export function visibleCols(place: Pick<Place, "left" | "width">, view: { from: number; to: number }): { c0: number; c1: number } | null {
  const c0 = Math.max(0, Math.floor(view.from - place.left));
  const c1 = Math.min(place.width, view.to === Infinity ? Math.max(0, view.from - place.left) + UNKNOWN_VIEW : Math.ceil(view.to - place.left));
  return c1 > c0 ? { c0, c1 } : null;
}

// ---- drawing ------------------------------------------------------------------------------------------------------

/** Columns this many pixels apart: a curve is drawn as one bar per column, not per frame. */
export const COL = 2;

/**
 * A curve across a place as one SVG path: one vertical bar per `COL` pixels of `[c0, c1)`, from the least to the most value in
 * the frames the column covers (decimated min/max, 154: the page max-pools the whole channel itself, no pyramid). `values` are
 * the frames (bytes with `scale` 1/255, or an evaluated curve's 0–1); `h` is the band's height, 1 at its top.
 */
export function curvePath(values: ArrayLike<number>, scale: number, curve: { hop: number; start: number }, place: Pick<Place, "width" | "from" | "to">, c0: number, c1: number, h: number): string {
  if (values.length === 0 || place.width <= 0 || c1 <= c0) return "";
  const perPx = (place.to - place.from) / place.width;
  const cols = Math.max(1, Math.ceil((c1 - c0) / COL));
  const s0 = place.from + c0 * perPx;
  const s1 = place.from + Math.min(place.width, c0 + cols * COL) * perPx;
  const f0 = Math.max(0, Math.floor((s0 - curve.start) / curve.hop));
  const f1 = Math.min(values.length, Math.ceil((s1 - curve.start) / curve.hop));
  if (f1 <= f0) return "";
  const { min, max } = decimate(values, cols, f0, f1, scale);
  const parts: string[] = [];
  for (let i = 0; i < cols; i++) {
    const lo = Math.max(0, Math.min(1, min[i]!));
    const hi = Math.max(lo, Math.min(1, max[i]!));
    // Nothing heard draws nothing: a silent stretch is the band's floor, not a line of dots.
    if (hi < 0.004) continue;
    const top = (1 - hi) * h;
    const len = Math.max(0.75, (hi - lo) * h);
    parts.push(`M${c0 + i * COL + 0.5} ${+top.toFixed(2)}v${+len.toFixed(2)}`);
  }
  return parts.join("");
}

/** Spans across a place as one path of blocks, `[y, y + h)`, only those in `[c0, c1)`; each at least a pixel wide. */
export function spansPath(spans: readonly Pick<Span, "start" | "end">[], place: Pick<Place, "width" | "from" | "to">, c0: number, c1: number, y: number, h: number): string {
  const pps = place.width / Math.max(1e-9, place.to - place.from);
  const parts: string[] = [];
  for (const s of spans) {
    if (s.end <= place.from || s.start >= place.to) continue;
    const x0 = (Math.max(place.from, s.start) - place.from) * pps;
    const x1 = Math.max(x0 + 1, (Math.min(place.to, s.end) - place.from) * pps);
    if (x1 < c0 - 1 || x0 > c1 + 1) continue;
    parts.push(`M${+x0.toFixed(2)} ${y}H${+x1.toFixed(2)}V${y + h}H${+x0.toFixed(2)}Z`);
  }
  return parts.join("");
}

/** Spans (segments, events) that show in a place, with where they are in it in pixels: the blocks a segments band draws. */
export function blocksIn<T extends { start: number; end: number }>(spans: readonly T[], place: Pick<Place, "width" | "from" | "to">, c0: number, c1: number): { span: T; x: number; w: number; cutStart: boolean; cutEnd: boolean }[] {
  const pps = place.width / Math.max(1e-9, place.to - place.from);
  const out: { span: T; x: number; w: number; cutStart: boolean; cutEnd: boolean }[] = [];
  for (const s of spans) {
    if (s.end <= place.from || s.start >= place.to) continue;
    const x = (Math.max(place.from, s.start) - place.from) * pps;
    const w = Math.max(2, (Math.min(place.to, s.end) - Math.max(place.from, s.start)) * pps);
    if (x + w < c0 - 12 || x > c1 + 12) continue;
    out.push({ span: s, x, w, cutStart: s.start < place.from, cutEnd: s.end > place.to });
  }
  return out;
}

// ---- colours ------------------------------------------------------------------------------------------------------

/** The colours labels take in order: the studio's chart tokens, then more of the same lightness. */
export const LABEL_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "oklch(0.78 0.13 20)", "oklch(0.8 0.12 150)", "oklch(0.78 0.11 250)", "oklch(0.82 0.12 95)", "oklch(0.76 0.12 320)"];
/** Who nobody overlaps (`room`, the off-mic words): never a speaker's colour. */
export const ROOM_COLOR = "var(--muted-foreground)";

/**
 * A label's colour by its place among a track's labels (`room` set apart), so the speakers band and the transcript give a
 * speaker the same colour: both read it from the same track's labels.
 */
export function labelColor(labels: readonly string[], label: string): string {
  if (label === "room") return ROOM_COLOR;
  const i = labels.filter((l) => l !== "room").indexOf(label);
  return i < 0 ? ROOM_COLOR : LABEL_COLORS[i % LABEL_COLORS.length]!;
}

/** The speaker of a stretch of the recording: the label of the speakers segments it overlaps most, `room` when none does (the reader's rule, 154). */
export function speakerAt(segments: readonly Pick<Segment, "label" | "start" | "end">[], start: number, end: number): string {
  const by = new Map<string, number>();
  for (const s of segments) {
    const o = Math.min(end, s.end) - Math.max(start, s.start);
    if (o > 0) by.set(s.label, (by.get(s.label) ?? 0) + o);
  }
  let speaker = "room";
  let most = 0;
  for (const [label, o] of by) if (o > most) [speaker, most] = [label, o];
  return speaker;
}

/** A label as the owner calls it: their name for it, else its id. */
export const labelName = (t: Pick<ListedTrack, "names">, label: string): string => t.names.find((n) => n.id === label)?.name ?? label;

// ---- which bands ---------------------------------------------------------------------------------------------------

/** A saved query's knob drawn as a line to drag on a curve: the query, its param, and the curve it is drawn on. */
export interface Bar {
  handle: string;
  label: string;
  param: string;
  curve: CurveQuery;
  min: number;
  max: number;
  step: number;
}

/** What a curve band can show: a bar's curve (with its bar and its query's spans), or one of the track's own channels. */
export type CurveOption = { id: string; label: string } & ({ bar: Bar } | { channel: string });

export type Band =
  | { kind: "curve"; key: string; track: ListedTrack; options: CurveOption[] }
  | { kind: "events"; key: string; track: ListedTrack }
  | { kind: "query"; key: string; handle: string; label: string }
  | { kind: "segments"; key: string; track: ListedTrack; speakers: boolean }
  | { kind: "people"; key: string; track: ListedTrack };

/** Whether a band is open until the owner folds it: a curve with a bar to drag, and segments (bits, speakers). The rest start folded. */
export const openByDefault = (b: Band): boolean => b.kind === "segments" || (b.kind === "curve" && b.options.some((o) => "bar" in o));

/** A speakers module's segments: one colour per speaker, renamed by the label (S2 is "Heckler"), not by each segment. */
export const isSpeakers = (t: Pick<ListedTrack, "kind" | "made">): boolean => t.kind === "segments" && t.made?.capability === "speakers";

/** A sections module's segments: the bits of a set, each of which can be made a short of its own. */
export const isBits = (t: Pick<ListedTrack, "kind" | "made">): boolean => t.kind === "segments" && t.made?.capability === "sections";

/** Every bar the saved queries have: a param that says the curve it is drawn on. */
export function barsOf(queries: readonly NamedTrackQuery[]): Bar[] {
  return queries.flatMap((q) =>
    Object.entries(q.params ?? {}).flatMap(([param, p]) => (p.bar ? [{ handle: q.handle, label: q.label ?? q.handle, param, curve: p.bar, min: p.min ?? 0, max: p.max ?? 1, step: p.step ?? 0.01 }] : [])),
  );
}

/**
 * The bands of a recording, top to bottom: a curve band per curve track (its bars first, then its channels), the segments
 * tracks (speakers last), the people (a regions track: who is on screen when), the events tracks, and the saved queries
 * shown on a lane that no bar already draws. Words have a band of their own elsewhere (the voice's word band).
 */
export function bandsOf(listing: Pick<TracksListing, "tracks" | "queries">): Band[] {
  const bars = barsOf(listing.queries);
  const reads = (b: Bar) => needsOf({ op: "above", of: b.curve, on: 0 }, listing.queries);
  const curves: Band[] = listing.tracks
    .filter((t) => t.kind === "curve")
    .map((t) => ({
      kind: "curve" as const,
      key: `curve:${t.id}`,
      track: t,
      options: [
        ...bars.filter((b) => reads(b).channels.has(t.id)).map((b): CurveOption => ({ id: `bar:${b.handle}:${b.param}`, label: b.label, bar: b })),
        ...t.labels.map((l): CurveOption => ({ id: `channel:${l}`, label: labelName(t, l), channel: l })),
      ],
    }));
  const segments: Band[] = listing.tracks
    .filter((t) => t.kind === "segments")
    .sort((a, b) => Number(isSpeakers(a)) - Number(isSpeakers(b)))
    .map((t) => ({ kind: "segments" as const, key: `segments:${t.id}`, track: t, speakers: isSpeakers(t) }));
  const people: Band[] = listing.tracks.filter((t) => t.kind === "regions").map((t) => ({ kind: "people" as const, key: `people:${t.id}`, track: t }));
  const events: Band[] = listing.tracks.filter((t) => t.kind === "events").map((t) => ({ kind: "events" as const, key: `events:${t.id}`, track: t }));
  const barred = new Set(bars.map((b) => b.handle));
  const queries: Band[] = listing.queries
    .filter((q) => q.show?.lane && q.returns === "spans" && !barred.has(q.handle))
    .map((q) => ({ kind: "query" as const, key: `query:${q.handle}`, handle: q.handle, label: q.label ?? q.handle }));
  return [...curves, ...segments, ...people, ...events, ...queries];
}

// ---- what a query reads, and the set the page evaluates it on -------------------------------------------------------

/** The tracks a query reads (through its refs too): curve channels by track, the other tracks whole. */
export interface Needs {
  channels: Map<string, Set<string>>;
  tracks: Set<string>;
}

/** What `query` reads, its refs followed through `queries` (each once, so a cycle ends). */
export function needsOf(query: unknown, queries: readonly NamedTrackQuery[], into: Needs = { channels: new Map(), tracks: new Set() }, seen = new Set<string>()): Needs {
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (x === null || typeof x !== "object") return;
    const o = x as Record<string, unknown>;
    if (o.op === "channel" && typeof o.track === "string" && typeof o.label === "string") {
      (into.channels.get(o.track) ?? into.channels.set(o.track, new Set()).get(o.track)!).add(o.label);
      return;
    }
    if (o.op === "ref" && typeof o.handle === "string") {
      const h = normalizeHandle(o.handle);
      const q = queries.find((n) => n.handle === h);
      if (q && !seen.has(h)) {
        seen.add(h);
        walk(q.query);
      }
      return;
    }
    if (typeof o.track === "string") into.tracks.add(o.track);
    if (o.op === "link" && typeof o.to === "string") into.tracks.add(o.to);
    for (const v of Object.values(o)) walk(v);
  };
  walk(query);
  return into;
}

/** A channel's id on a track: the label itself, or the label the owner named so (the evaluator matches either). */
export function channelId(t: Pick<ListedTrack, "labels" | "names">, want: string): string | null {
  if (t.labels.includes(want)) return want;
  const w = want.toLowerCase();
  return t.names.find((n) => n.name?.toLowerCase() === w && t.labels.includes(n.id))?.id ?? null;
}

/**
 * The set the page evaluates a bar's query on: the listing's saved queries and the owner's params, a curve track's channels
 * laid where the evaluator reads them (channel-major, those not fetched left at 0, which no query reads), and the other
 * tracks as their bodies read. Null until everything the query needs is there.
 */
export function trackSet(listing: Pick<TracksListing, "seconds" | "tracks" | "queries" | "params">, needs: Needs, channels: ReadonlyMap<string, CurveBytes>, bodies: ReadonlyMap<string, EvalTrack>): TrackSet | null {
  const tracks: Record<string, EvalTrack> = {};
  for (const [id, labels] of needs.channels) {
    const head = listing.tracks.find((t) => t.id === id);
    if (!head || head.kind !== "curve") continue;
    const first = channels.get(`${id}\n${[...labels].map((l) => channelId(head, l)).find((l) => l !== null)}`);
    const frames = head.frames || first?.frames || 0;
    const bytes = new Uint8Array(head.labels.length * frames);
    for (const want of labels) {
      const l = channelId(head, want);
      if (l === null) continue;
      const got = channels.get(`${id}\n${l}`);
      if (!got) return null;
      bytes.set(got.bytes.subarray(0, frames), head.labels.indexOf(l) * frames);
    }
    tracks[id] = { id, labels: head.labels, names: head.names, kind: "curve", hop: head.hop || first?.hop || 0.04, start: head.start ?? first?.start ?? 0, frames, bytes };
  }
  for (const id of needs.tracks) {
    if (tracks[id]) continue;
    const body = bodies.get(id);
    if (!body) return null;
    tracks[id] = body;
  }
  return { seconds: listing.seconds, tracks, queries: listing.queries, saved: listing.params };
}

/** A track as read (`GET …/tracks/:id`) as the evaluator holds it: its body, no more. Null for a curve, whose bytes come apart. */
export function evalTrackOf(t: { id: string; kind: string; labels: string[]; names?: ListedTrack["names"] } & Record<string, unknown>): EvalTrack | null {
  const base = { id: t.id, labels: t.labels, names: t.names };
  switch (t.kind) {
    case "words": {
      const words = ((t.transcript as { words?: { id: string; text: string; start: number; end: number; speaker?: string }[] } | undefined)?.words ?? []).map((w) => ({ id: w.id, text: w.text, start: w.start, end: w.end, ...(w.speaker ? { speaker: w.speaker } : {}) }));
      return { ...base, kind: "words", words };
    }
    case "events":
      return { ...base, kind: "events", events: (t.events as TrackEvent[] | undefined) ?? [] };
    case "segments":
      return { ...base, kind: "segments", segments: (t.segments as Segment[]) ?? [] };
    case "regions":
      return { ...base, kind: "regions", data: t.data as (EvalTrack & { kind: "regions" })["data"] };
    default:
      return null;
  }
}

// ---- the bar ------------------------------------------------------------------------------------------------------

/** What a bar stands at and what it finds, in words for the band's label: `bar 0.60 · 62 found`, `counting…` until its query is read. */
export const barWords = (value: number, found: number | null): string => `bar ${value.toFixed(2)} · ${found === null ? "counting…" : `${found} found`}`;

/** A bar's value from where the pointer is in the band: 1 at its top, held in `[min, max]` and on its `step`. */
export function barValue(y: number, h: number, bar: Pick<Bar, "min" | "max" | "step">): number {
  const raw = 1 - y / Math.max(1, h);
  const stepped = bar.step > 0 ? Math.round(raw / bar.step) * bar.step : raw;
  return r3(Math.min(bar.max, Math.max(bar.min, stepped)));
}

/** What letting the bar go sends: the recording's own value for the query's param (154: the recording's, not the recipe's). */
export const barPatch = (bar: Pick<Bar, "handle" | "param">, value: number): TrackEditPatch => ({ params: { [bar.handle]: { [bar.param]: r3(value) } } });

// ---- segments -----------------------------------------------------------------------------------------------------

/** The least a segment lasts when an edge is dragged: a tenth of a second. */
export const MIN_SEGMENT = 0.1;

/** An edge dragged to `t` (seconds of the recording), held inside the recording and short of the other edge. */
export function dragEdge(seg: Pick<Segment, "start" | "end">, edge: "start" | "end", t: number, seconds: number): number {
  return r3(edge === "start" ? Math.max(0, Math.min(seg.end - MIN_SEGMENT, t)) : Math.min(seconds > 0 ? seconds : Infinity, Math.max(seg.start + MIN_SEGMENT, t)));
}

/** What letting an edge go sends: that one edge of that segment, kept apart from what the module made. */
export const edgePatch = (track: string, segment: string, edge: "start" | "end", t: number): TrackEditPatch => ({ segments: { [track]: { [segment]: { [edge]: r3(t) } } } });

/** A segment's title retyped: empty gives back the module's (`null`). */
export const titlePatch = (track: string, segment: string, title: string): TrackEditPatch => ({ segments: { [track]: { [segment]: { title: title.trim() || null } } } });

/** A label renamed (a speaker called "Heckler"): empty takes the owner's name off. */
export const labelPatch = (track: string, label: string, name: string): TrackEditPatch => ({ labels: { [track]: { [label]: { name: name.trim() || null } } } });

// ---- people --------------------------------------------------------------------------------------------------------

/** One person of a regions track: their label (P1), and the stretches of the recording they have a box in, in seconds. */
export interface Presence {
  label: string;
  spans: { start: number; end: number }[];
  /** How long they are on screen in all. */
  seconds: number;
}

/**
 * Who is on screen when, from a regions track's rows (FilmData, `row.frame` the recording's frame): a person is there from a
 * row with their box until the next row, or one row's step on when the next is further (a gap in the sampling), and the rows
 * in a row they are in make one span. Every label of the track, in its order (one never seen has no spans), then any box the
 * labels don't name.
 */
export function presenceOf(data: Pick<FilmData, "fps" | "rows">, labels: readonly string[]): Presence[] {
  const fps = data.fps > 0 ? data.fps : 30;
  const rows = [...data.rows].sort((a, b) => a.frame - b.frame);
  const gaps = rows.slice(1).map((r, i) => r.frame - rows[i]!.frame).filter((g) => g > 0).sort((a, b) => a - b);
  // The sampling's step: the middle gap, so a stretch with no rows (nobody tracked, a cut) doesn't become a long box.
  const step = gaps.length ? gaps[gaps.length >> 1]! : 1;
  const by = new Map<string, { start: number; end: number }[]>(labels.map((l) => [l, []]));
  rows.forEach((row, i) => {
    const next = rows[i + 1]?.frame ?? Infinity;
    const start = row.frame / fps;
    const end = Math.min(next, row.frame + step) / fps;
    for (const [label, box] of Object.entries(row.regions ?? {})) {
      if (!box) continue;
      const spans = by.get(label) ?? by.set(label, []).get(label)!;
      const last = spans.at(-1);
      if (last && start - last.end < 1e-6) last.end = Math.max(last.end, end);
      else spans.push({ start, end });
    }
  });
  return [...by].map(([label, spans]) => {
    const kept = spans.map((s) => ({ start: r3(s.start), end: r3(s.end) }));
    return { label, spans: kept, seconds: r3(kept.reduce((a, s) => a + s.end - s.start, 0)) };
  });
}

/** A person as the band labels them: `P1 · Ben` where the owner named them, else `P1` (the Camera lane's Who picker's words). */
export const personWords = (t: Pick<ListedTrack, "names">, label: string): string => regionWords(label, Object.fromEntries(t.names.flatMap((n) => (n.name ? [[n.id, n.name]] : []))));

// ---- a bit made a short ----------------------------------------------------------------------------------------------

/** A composition's name from a bit's title: lowercase letters, digits and single dashes, short enough to read; `short` when the title has none of those. */
export function shortName(title: string | null | undefined): string {
  const slug = (title ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug.slice(0, 60).replace(/-+$/g, "") || "short";
}

/** `name`, or the first of `name-2`, `name-3`… that no composition has. */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) if (!taken.has(`${name}-${n}`)) return `${name}-${n}`;
}

// ---- the prep's state on a band ------------------------------------------------------------------------------------

/** The prep step that makes a track, and how it stands when that is worth saying on the band: queued, running, stale or failed. */
export function stepState(prep: RecordingPrep | null | undefined, t: Pick<ListedTrack, "made">): { state: "queued" | "running" | "stale" | "failed"; words: string } | null {
  if (!prep || !t.made) return null;
  const step = prep.steps.find((s) => s.module === t.made.module && s.capability === t.made.capability) ?? prep.steps.find((s) => s.capability === t.made.capability);
  if (!step) return null;
  switch (step.state) {
    case "queued":
      return { state: "queued", words: "queued" };
    case "running": {
      const f = step.progress?.fraction;
      return { state: "running", words: f !== null && f !== undefined ? `running ${Math.round(f * 100)}%` : "running" };
    }
    case "stale":
      return { state: "stale", words: "stale" };
    case "failed":
      return { state: "failed", words: "failed" };
    default:
      return null;
  }
}

// ---- who said a word ----------------------------------------------------------------------------------------------

/**
 * `speakerAt` made quick for every word of a voice: the segments by start, with the latest end so far, so a word looks only
 * at the segments that can reach it.
 */
export function speakerLookup(segments: readonly Pick<Segment, "label" | "start" | "end">[]): (start: number, end: number) => string {
  // By start, each with its place in the track, so the segments a word meets are weighed in the track's order (a tie goes as the reader's).
  const sorted = segments.map((s, i) => ({ s, i })).sort((a, b) => a.s.start - b.s.start);
  const reach: number[] = [];
  let most = -Infinity;
  for (const { s } of sorted) reach.push((most = Math.max(most, s.end)));
  return (start, end) => {
    // The last segment that starts before the word ends.
    let lo = 0;
    let hi = sorted.length - 1;
    let last = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid]!.s.start < end) {
        last = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    const near: { s: Pick<Segment, "label" | "start" | "end">; i: number }[] = [];
    for (let k = last; k >= 0 && reach[k]! > start; k--) near.push(sorted[k]!);
    return speakerAt(near.sort((a, b) => a.i - b.i).map((n) => n.s), start, end);
  };
}

const stemOf = (path: string): string => {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
};

/**
 * The recording a voice file is the voice of, as the composition says it: the clip's own `data-hs-recording` (`AudioClip.recording`),
 * of any clip that plays the file. Only for a voice put on before that was written is it guessed from the file's name (`recordingOfVoice`).
 */
export function voiceRecording(file: string, clips: readonly Pick<AudioClip, "file" | "recording">[], leaves: readonly Pick<CompositionShot, "recording">[], library: readonly string[]): string | null {
  const said = clips.find((c) => c.file === file && c.recording)?.recording;
  return said ?? recordingOfVoice(file, leaves, library);
}

/**
 * The recording a voice file is the voice of, guessed: the voice is put on as `audio/<stem>.m4a` for the recording `<folder>/<stem>.<ext>`
 * (`add_recording`), so a recording a scene plays with that stem, else the one library recording that has it. Null when none
 * or more than one fits.
 */
export function recordingOfVoice(file: string, leaves: readonly Pick<CompositionShot, "recording">[], library: readonly string[]): string | null {
  const stem = stemOf(file);
  const played = [...new Set(leaves.flatMap((l) => (l.recording && stemOf(l.recording) === stem ? [l.recording] : [])))];
  if (played.length === 1) return played[0]!;
  if (played.length > 1) return null;
  const known = library.filter((r) => stemOf(r) === stem);
  return known.length === 1 ? known[0]! : null;
}
