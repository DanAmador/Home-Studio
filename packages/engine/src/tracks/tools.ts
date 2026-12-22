import type { RecordingPrep } from "@homestudio/contract/api";
import { evaluateNamed, resolveParams, trackLines, trackSentences, type EvalTrack, type EvalWord, type QueryAnswer, type Span, type TrackSet } from "@homestudio/contract/tracks";
import { TrackError } from "./edits";
import type { TrackRead } from "./reader";

/**
 * What Claude is told of a recording's tracks (HomeStudio map prep-recipes, ticket 164): a brief of what is there and
 * how far its prep is, the transcript as numbered lines with where chosen queries' spans begin, and the spans a query
 * found with the words said in them. Nothing here is a body: a curve is never shown as numbers, only as each channel's
 * peak, and what a lane would draw of it is a query away. Pure over a `TrackRead`.
 */

const r3 = (x: number): number => Math.round(x * 1000) / 1000;

/** What the `track_query` tool answers at most, so a loose query can't fill a context. */
export const SPAN_CAP = 300;
/** Segments listed whole in the brief, up to this many in one track. */
const SEGMENT_CAP = 120;
/** Lines `track_lines` answers at most in one call. */
export const LINE_CAP = 400;
const WORDS_CUT = 240;

export interface BriefLabel {
  id: string;
  /** The owner's name for it, when he has given one. */
  name: string | null;
  /** The speaker or region it is linked to. */
  link: string | null;
  count?: number;
  seconds?: number;
  /** A curve channel's highest value, 0 to 1. */
  peak?: number;
  /** A region's usual place across the picture: the mean of its box's middle, 0 (left) to 1 (right). Who stands where, left to right. */
  x?: number;
}

export interface BriefSegment {
  id: string;
  label: string;
  start: number;
  end: number;
  seconds: number;
  title?: string;
  tags?: string[];
  /** The owner drew it, or changed it. */
  by?: "owner" | "edited";
  /** A sections segment the prep judged to make sense lifted out of its set. */
  standsAlone?: boolean;
  /** Who is on stage for a sections segment, as the host introduced them; "host" for the host's own. */
  performer?: string;
}

export interface BriefTrack {
  id: string;
  kind: string;
  /** Who made it, in words: the capability, the module that answered it and when. */
  made: string;
  summary: string;
  labels: BriefLabel[];
  /** A segments track, whole (up to a cap). */
  segments?: BriefSegment[];
  truncated?: true;
}

export interface BriefQuery {
  handle: string;
  label: string | null;
  returns: "curve" | "spans";
  /** Its knobs as they stand on this recording: the call's default, the recording's own value laid over it. */
  params: Record<string, number>;
  /** How many spans it finds now, and how long they are together; null for a curve or a query that can't be read. */
  count: number | null;
  seconds: number | null;
  problem?: string;
}

export interface TracksBrief {
  recording: string;
  seconds: number;
  tracks: BriefTrack[];
  queries: BriefQuery[];
  /** Each prep step of this recording and how it stands (`library`'s `prep`), null when no prep has run or is queued. */
  prep: RecordingPrep | null;
  /** The steps that are stale, queued, running or failed: what to say before cutting, and what `prep` re-runs. */
  notReady: { id: string; capability: string; state: string; why: string }[];
  problems: { track: string; message: string }[];
}

/** The steps of a prep that are not done: a result built on them may not be what the recording is now. */
export function notReady(prep: RecordingPrep | null | undefined): TracksBrief["notReady"] {
  return (prep?.steps ?? []).filter((s) => s.state === "stale" || s.state === "queued" || s.state === "running" || s.state === "failed").map((s) => ({ id: s.id, capability: s.capability, state: s.state, why: s.why }));
}

const when = (iso: string): string => (/^\d{4}-\d\d-\d\d/.exec(iso)?.[0] ?? iso);

function labelsOf(track: TrackRead["tracks"][number], body: EvalTrack | undefined): BriefLabel[] {
  const named = new Map(track.names.map((n) => [n.id, n]));
  const counts = new Map<string, { count: number; seconds: number }>();
  const add = (label: string, seconds: number) => {
    const c = counts.get(label) ?? { count: 0, seconds: 0 };
    counts.set(label, { count: c.count + 1, seconds: c.seconds + seconds });
  };
  const peaks = new Map<string, number>();
  const xs = new Map<string, number>();
  if (body?.kind === "segments") for (const s of body.segments) add(s.label, s.end - s.start);
  else if (body?.kind === "events") for (const e of body.events) add(e.label, e.end - e.start);
  else if (body?.kind === "regions") {
    const per = 1 / (track.kind === "regions" ? track.sampleFps : 30);
    const width = body.data.width > 0 ? body.data.width : 1;
    for (const row of body.data.rows)
      for (const [label, box] of Object.entries(row.regions ?? {})) {
        if (!box) continue;
        add(label, per);
        if (Array.isArray(box) && box.length === 4) xs.set(label, (xs.get(label) ?? 0) + (Number(box[0]) + Number(box[2]) / 2) / width);
      }
  } else if (body?.kind === "curve") {
    track.labels.forEach((label, i) => {
      let top = 0;
      for (let f = 0; f < body.frames; f++) top = Math.max(top, body.bytes[i * body.frames + f]!);
      peaks.set(label, r3(top / 255));
    });
  }
  return track.labels.map((id) => {
    const n = named.get(id);
    const c = counts.get(id);
    const p = peaks.get(id);
    const x = xs.get(id);
    return { id, name: n?.name ?? null, link: n?.link ?? null, ...(c ? { count: c.count, seconds: r3(c.seconds) } : {}), ...(p !== undefined ? { peak: p } : {}), ...(x !== undefined && c ? { x: r3(x / c.count) } : {}) };
  });
}

function summaryOf(track: TrackRead["tracks"][number], labels: BriefLabel[], seconds: number): string {
  switch (track.kind) {
    case "words": {
      const n = track.transcript.words.length;
      const who = track.names.length > 0 ? `, spoken by ${track.names.map((l) => l.name ?? l.id).join(", ")}` : "";
      return `${n} words${who}`;
    }
    case "curve":
      return `a curve of ${track.frames} frames every ${track.hop} s, ${labels.length} channels, peaks ${labels.map((l) => `${l.name ?? l.id} ${l.peak ?? 0}`).join(", ")}; read it through a query`;
    case "events":
      return `${track.events.length} events of ${labels.map((l) => l.name ?? l.id).join(", ") || "no label"}`;
    case "segments": {
      const total = track.segments.reduce((a, s) => a + (s.end - s.start), 0);
      return `${track.segments.length} segments (${labels.map((l) => l.name ?? l.id).join(", ")}) covering ${r3(total)} s of ${r3(seconds)} s`;
    }
    case "regions":
      return `regions ${labels.map((l) => (l.name ?? l.id) + (l.link ? ` (${l.link})` : "")).join(", ")} over ${track.data.rows.length} rows at ${track.fps} fps`;
  }
}

/** A recording's tracks as Claude reads them: no body, a curve as its peaks, segments whole, each saved query read now. */
export function tracksBrief(read: TrackRead, prep: RecordingPrep | null): TracksBrief {
  const tracks = read.tracks.map((t): BriefTrack => {
    const labels = labelsOf(t, read.set.tracks[t.id]);
    const made = `${t.made.capability}: ${t.made.module} ${t.made.version}${t.made.implementation ? ` (${t.made.implementation})` : ""}, ${when(t.made.madeAt)}`;
    const out: BriefTrack = { id: t.id, kind: t.kind, made, summary: summaryOf(t, labels, read.seconds), labels };
    if (t.kind === "segments") {
      const all = t.segments.map((s): BriefSegment => ({ id: s.id, label: s.label, start: r3(s.start), end: r3(s.end), seconds: r3(s.end - s.start), ...(s.title !== undefined ? { title: s.title } : {}), ...(s.tags?.length ? { tags: s.tags } : {}), ...(typeof s.attrs?.standsAlone === "boolean" ? { standsAlone: s.attrs.standsAlone } : {}), ...(typeof s.attrs?.performer === "string" ? { performer: s.attrs.performer } : {}), ...(s.by === "owner" ? { by: "owner" as const } : s.edited?.length ? { by: "edited" as const } : {}) }));
      out.segments = all.slice(0, SEGMENT_CAP);
      if (all.length > SEGMENT_CAP) out.truncated = true;
    }
    return out;
  });
  const queries = (read.set.queries ?? []).map((q): BriefQuery => {
    const base = { handle: q.handle, label: q.label ?? null, returns: q.returns, params: resolveParams(q, read.set.saved) };
    if (q.returns !== "spans") return { ...base, count: null, seconds: null };
    try {
      const { result } = evaluateNamed(q.handle, read.set);
      const spans = result as Span[];
      return { ...base, count: spans.length, seconds: r3(spans.reduce((a, s) => a + (s.end - s.start), 0)) };
    } catch (error) {
      return { ...base, count: null, seconds: null, problem: (error as Error).message };
    }
  });
  return { recording: read.recording, seconds: read.seconds, tracks, queries, prep, notReady: notReady(prep), problems: read.problems };
}

export interface LinesRequest {
  /** Saved queries whose spans begin are marked in the text as `[HANDLE n s]`. */
  markers?: string[];
  /** Params for the markers, by handle, over the recording's own. */
  params?: Record<string, Record<string, number>>;
  /** Only the lines that start at or after this second of the recording. */
  from?: number;
  /** Only the lines that start before this second. */
  to?: number;
  /** The words track to read; the recording's first when left out. */
  track?: string;
  /** Pause, in seconds, that ends a line; 1 by default. */
  gap?: number;
  limit?: number;
  /** Every word carries its id in the text, `w123:so`, so a run inside a line can be named; a line carries its first and last word's ids otherwise. */
  words?: boolean;
}

export interface LinesAnswer {
  recording: string;
  /** `12 3:41 <w120-w131> Heckler: …` (the words' ids, `w120` alone for a line of one word), the number being the line's place in the whole transcript, whatever range was asked. */
  lines: string[];
  /** How many lines the whole transcript has, and the line numbers these are. */
  total: number;
  first: number | null;
  last: number | null;
  /** Each marker handle and how many spans it has in the whole recording. */
  markers: { handle: string; count: number }[];
  /** The speakers in the text: id and the owner's name. */
  speakers: { id: string; name: string | null }[];
  /** Cut at `limit` lines: ask again from this second. */
  truncated?: true;
  next?: number;
}

/** A line with the ids of its first and last words after the clock: `12 3:41 <w120-w131> …`. */
function withIds(line: string, words: EvalWord[]): string {
  const first = words[0]!.id;
  const last = words[words.length - 1]!.id;
  return line.replace(/^(\d+ \S+ )/, `$1<${first === last ? first : `${first}-${last}`}> `);
}

/** The transcript as numbered lines, with where the chosen queries' spans begin written into them. */
export function linesOf(read: TrackRead, req: LinesRequest): LinesAnswer {
  const words = Object.values(read.set.tracks).filter((t): t is Extract<EvalTrack, { kind: "words" }> => t.kind === "words" && (req.track === undefined || t.id === req.track));
  const track = words[0];
  if (!track) throw new TrackError(404, req.track ? `${read.recording} has no words track "${req.track}".` : `${read.recording} has no words yet: run its prep (\`prep\`) first.`);
  const markers = (req.markers ?? []).map((handle) => {
    const { query, result } = evaluateNamed(handle, read.set, req.params?.[handle]);
    if (!Array.isArray(result)) throw new TrackError(400, `@${query.handle} returns a curve, which can't be marked in text: ask for a query that returns spans.`);
    return { handle: query.handle, spans: result };
  });
  const names: Record<string, string> = {};
  for (const n of track.names ?? []) if (n.name) names[n.id] = n.name;
  // A word's id leads its text, so a sentence still ends where its last word's text does.
  const all = trackLines(req.words ? track.words.map((w) => ({ ...w, text: `${w.id}:${w.text}` })) : track.words, markers, { names, gap: req.gap });
  const sentences = trackSentences(track.words, { gap: req.gap });
  const limit = Math.min(req.limit ?? LINE_CAP, LINE_CAP);
  const from = req.from ?? 0;
  const to = req.to ?? Infinity;
  const picked = sentences.filter((s) => s.start >= from && s.start < to);
  const shown = picked.slice(0, limit);
  const out: LinesAnswer = {
    recording: read.recording,
    lines: shown.map((s) => (req.words ? all[s.n - 1]! : withIds(all[s.n - 1]!, s.words))),
    total: all.length,
    first: shown[0]?.n ?? null,
    last: shown.at(-1)?.n ?? null,
    markers: markers.map((m) => ({ handle: m.handle, count: m.spans.length })),
    speakers: (track.names ?? []).map((n) => ({ id: n.id, name: n.name })),
  };
  if (picked.length > shown.length) {
    out.truncated = true;
    out.next = r3(picked[shown.length]!.start);
  }
  return out;
}

/** A span's words: what is said between its edges (a word counts where its middle is), shortened. */
export function wordsIn(words: EvalWord[], span: { start: number; end: number }): string {
  const said = words.filter((w) => (w.start + w.end) / 2 >= span.start && (w.start + w.end) / 2 < span.end).map((w) => w.text).join(" ");
  return said.length > WORDS_CUT ? `${said.slice(0, WORDS_CUT).trimEnd()}…` : said;
}

/** A query's answer with what is said in each span added to it. */
export function withWordsOn(set: TrackSet, found: QueryAnswer): QueryAnswer & { spans: (Span & { words?: string })[] } {
  const words = Object.values(set.tracks).find((t): t is Extract<EvalTrack, { kind: "words" }> => t.kind === "words")?.words ?? [];
  return { ...found, spans: found.spans.map((s) => ({ ...s, words: wordsIn(words, s) })) };
}
