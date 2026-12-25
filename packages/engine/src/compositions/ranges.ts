import type { CompositionDetail, CutEdge, CutRange, CutRangeAdd, CutRecord, CutRecut, CutsFile, MadeBy, RangeRender, RangeSetState, RenderJob, RenderRecord, SourceRange } from "@homestudio/contract/api";
import { madeByNow as requestMadeBy } from "../made-by";
import { CompositionError, type CompositionFolders, r3 } from "./record";
import { recutSpan } from "./recut";
import { fileTime, type Placement, placementsOf, showTime } from "./show-time";
import { readTranscript } from "./transcript";
import { placedLeaves } from "@homestudio/contract/scenes";

/**
 * A source's cuts as ranges (gig-stress-test 348): a cut is a named range of its source composition, kept in `cuts.json` in the
 * source's folder, not a composition of its own until it is promoted (349). Adding one, moving its edges, setting its state and
 * removing it are each a change of the source, recorded in its `edits.jsonl`, so Undo and Redo take them back as any other edit.
 * Its renders aren't kept here: a render of a range says which (`cut` in its `render.json`), so Undo never loses one, and a range is
 * `rendered` by a finished render of its edges as they are now, `stale` by one of older edges.
 */

export const RANGES = "cuts.json";
/** The shortest range, as a render takes one. */
const MIN = 0.1;
const NAME_MAX = 200;
/** Two edges this close are the same edge. */
export const SAME = 0.002;

type Word = { start: number; end: number; text: string };

/** A word of the reference recording, in that recording's seconds. */
type PinWord = { id: string; start: number; end: number };

/** What a cut is pinned to in a show: its reference recording, that recording's words, and where the show plays it. */
export interface CutBasis {
  file: string | null;
  words: PinWord[];
  places: Placement[];
}

/** An edge pins to the word edge nearest it within this many seconds. */
const PIN = 0.3;
const bareId = (w: string) => w.slice(w.lastIndexOf(":") + 1);

/**
 * The recording a show's cuts are on (its heard voice with the most words, as `wordsOfVoices` picks; else the recording most of its
 * scenes play), its words in the recording's seconds, and the places the show plays it. No file for a show with no recording.
 */
export async function cutBasis(io: CompositionFolders, name: string): Promise<CutBasis> {
  let detail: CompositionDetail;
  try {
    detail = await io.read(name);
  } catch {
    return { file: null, words: [], places: [] };
  }
  const { clips, tracks } = detail.audio;
  const voices = clips.filter((c) => c.recording && tracks.find((t) => t.n === c.track)?.voice);
  const heardOf = (c: (typeof clips)[number]) => c.volume > 0 && !tracks.find((t) => t.n === c.track)?.hidden;
  const read = new Map<string, PinWord[]>();
  const wordsOf = async (c: (typeof clips)[number]): Promise<PinWord[]> => {
    const key = `${c.file}@${c.fileFrom ?? 0}`;
    if (!read.has(key)) {
      const t = await readTranscript(io, name, c.file).catch(() => null);
      read.set(key, (t?.words ?? []).map((w) => ({ id: bareId(w.id), start: r3(w.start + (c.fileFrom ?? 0)), end: r3(w.end + (c.fileFrom ?? 0)) })));
    }
    return read.get(key)!;
  };
  let best: { file: string; words: PinWord[] } | null = null;
  for (const heard of [true, false]) {
    for (const c of voices.filter((v) => heardOf(v) === heard)) {
      const words = await wordsOf(c);
      if (!best || words.length > best.words.length) best = { file: c.recording!, words };
    }
    if (best && best.words.length > 0) break;
  }
  const file = best?.file ?? placedLeaves(detail.shotsInOrder).find((l) => l.recording)?.recording ?? null;
  if (!file) return { file: null, words: [], places: [] };
  return { file, words: best?.file === file ? best.words : [], places: placementsOf(detail, file) };
}

/** The word edge of `words` nearest `t` (starts for a cut's start, ends for its end) within `PIN`. */
function nearestPin(words: readonly PinWord[], t: number, side: "start" | "end"): string | undefined {
  let best: PinWord | undefined;
  for (const w of words) if (Math.abs(w[side] - t) <= PIN && (!best || Math.abs(w[side] - t) < Math.abs(best[side] - t))) best = w;
  return best?.id;
}

/** `pin` kept if its word is still there, still near `t`; else the nearest word's. */
const pinFor = (words: readonly PinWord[], t: number, side: "start" | "end", pin?: string): string | undefined => {
  const w = pin ? words.find((x) => x.id === pin) : undefined;
  return w && Math.abs(w[side] - t) <= PIN ? pin : nearestPin(words, t, side);
};

/** The word `pin` names, else a 400. */
export function pinnedWord(basis: CutBasis, pin: string, source: string): PinWord {
  const w = basis.words.find((x) => x.id === bareId(pin));
  if (!w) throw new CompositionError(400, basis.file ? `${basis.file} has no word "${pin}" in "${source}" to pin a cut to.` : `"${source}" has no recording with words to pin a cut to.`);
  return w;
}

/** A cut's edges at the show's seconds, `pin`s said when the cut asked by them: what `showTime` answers for each, `from` first. */
export function pinnedSeconds(basis: CutBasis, source: string, pins: { fromPin?: string; toPin?: string }): { from?: number; to?: number } {
  const place = (pin: string, side: "start" | "end", after = -Infinity) => {
    const w = pinnedWord(basis, pin, source);
    return showTime(basis.places, w[side], after, side === "end")?.at ?? r3(w[side]);
  };
  const from = pins.fromPin ? place(pins.fromPin, "start") : undefined;
  return { ...(from !== undefined ? { from } : {}), ...(pins.toPin ? { to: place(pins.toPin, "end", from) } : {}) };
}

type OutEdge = { from: CutEdge; to: CutEdge };
type OutSpan = { from: number; to: number };
type Edges = { from: CutEdge; to: CutEdge; start?: CutEdge; out?: OutEdge[] };
type Resolved = { from: number; to: number; start?: number; out?: OutSpan[] };

/** What a read of `cuts.json` found: the cuts as the API says them, their edges as kept, and the show's seconds they were worked out to. */
export interface RangesRead {
  ranges: CutRange[];
  stored: Map<string, Edges>;
  seconds: Map<string, Resolved>;
  basis: CutBasis;
  version: 1 | 2;
  /** The basis was worked out (a file with no cuts reads without one). */
  loaded?: true;
}

/** The cuts of one `cuts.json` file: version 1's in the show's seconds mapped to file times and words in memory only; version 2's worked out into the show's seconds. */
export async function readAll(io: CompositionFolders, name: string): Promise<RangesRead> {
  const file = await io.store.readJson<{ version?: number; ranges?: unknown[]; cuts?: unknown[] }>(io.rel(name, RANGES));
  const list = Array.isArray(file?.ranges) ? file.ranges : Array.isArray(file?.cuts) ? file.cuts : [];
  const version = file?.version === 2 ? 2 : 1;
  const out: RangesRead = { ranges: [], stored: new Map(), seconds: new Map(), basis: { file: null, words: [], places: [] }, version };
  if (list.length === 0) return out;
  const basis = await cutBasis(io, name);
  out.basis = basis;
  out.loaded = true;
  for (const item of list) {
    if (version === 1) {
      const { out: _v1Out, ...r } = item as CutRange;
      const edge = (s: number, side: "start" | "end"): CutEdge => {
        const t = basis.file ? fileTime(basis.places, s) : null;
        if (t === null) return { t: s };
        const pin = nearestPin(basis.words, t, side);
        return { t: r3(t), ...(pin ? { pin } : {}) };
      };
      const stored: Edges = { from: edge(r.from, "start"), to: edge(r.to, "end"), ...(r.start !== undefined ? { start: edge(r.start, "start") } : {}) };
      const shown: CutRange = { ...r, ...(basis.file ? { file: basis.file } : {}), ...(stored.from.pin ? { fromPin: stored.from.pin } : {}), ...(stored.to.pin ? { toPin: stored.to.pin } : {}) };
      out.ranges.push(shown);
      out.stored.set(r.id, stored);
      out.seconds.set(r.id, { from: r.from, to: r.to, ...(r.start !== undefined ? { start: r.start } : {}) });
      continue;
    }
    const { from, to, start, out: rawOut, detached, ...rest } = item as CutRecord;
    const places = rest.file && rest.file === basis.file ? basis.places : [];
    const live = (e: CutEdge): CutEdge => (e.pin && basis.file === rest.file && basis.words.length > 0 && !basis.words.some((w) => w.id === e.pin) ? { t: e.t } : e);
    const edges: Edges = { from: live(from), to: live(to), ...(start ? { start: live(start) } : {}) };
    const at = (e: CutEdge, after?: number, end = false): number => {
      if (!rest.file || places.length === 0) return e.t;
      const found = showTime(places, e.t, after, end);
      if (!found) return e.t;
      if (!found.cutAway || basis.words.length === 0) return found.at;
      // The word it sat on is gone from the show: it moves to the next word that stays (a `to`, the last one that stays before it).
      const word = end ? basis.words.findLast((w) => w.end <= found.t + 1e-3) : basis.words.find((w) => w.start >= found.t - 1e-3);
      const settled = word ? showTime(places, end ? word.end : word.start, after, end) : null;
      return settled && !settled.cutAway ? settled.at : found.at;
    };
    const f = at(edges.from);
    const t = Math.max(at(edges.to, f, true), f + MIN);
    const keptOut: OutEdge[] = [];
    const resolvedOut: OutSpan[] = [];
    for (const o of rawOut ?? []) {
      const pair = { from: live(o.from), to: live(o.to) };
      const of = r3(Math.max(f, Math.min(t, at(pair.from, f))));
      const ot = r3(Math.max(of, Math.min(t, at(pair.to, of, true))));
      if (ot > of + 1e-6) {
        keptOut.push(pair);
        resolvedOut.push({ from: of, to: ot });
      }
    }
    if (keptOut.length) edges.out = keptOut;
    const resolved: Resolved = {
      from: r3(f),
      to: r3(t),
      ...(edges.start ? { start: r3(Math.min(Math.max(at(edges.start, f), f), t)) } : {}),
      ...(resolvedOut.length ? { out: resolvedOut } : {}),
    };
    const shown: CutRange = { ...rest, ...resolved, ...(edges.from.pin ? { fromPin: edges.from.pin } : {}), ...(edges.to.pin ? { toPin: edges.to.pin } : {}), ...(detached ? { promoted: detached } : {}) } as CutRange;
    out.ranges.push(shown);
    out.stored.set(rest.id, edges);
    out.seconds.set(rest.id, { from: resolved.from, to: resolved.to, ...(resolved.start !== undefined ? { start: resolved.start } : {}), ...(resolved.out ? { out: resolved.out } : {}) });
  }
  return out;
}

/** The ranges `cuts.json` keeps, in the order it keeps them, their edges in the show's seconds; none when it isn't there. A file that isn't JSON is refused (StoreError), never written over. A read never writes. */
/** The ranges a `cuts.json`'s text holds, by id and name alone: what the lists say of them, without the words and clips they are pinned to. */
export function cutsIn(text: string | null): { id: string; name: string }[] {
  try {
    const file = JSON.parse(text ?? "null") as { ranges?: unknown; cuts?: unknown } | null;
    const list = Array.isArray(file?.ranges) ? file.ranges : Array.isArray(file?.cuts) ? file.cuts : [];
    return (list as { id: string; name: string }[]).map(({ id, name }) => ({ id, name }));
  } catch {
    return [];
  }
}

export async function readRanges(io: CompositionFolders, name: string): Promise<CutRange[]> {
  return (await readAll(io, name)).ranges;
}

/**
 * Writes `ranges` as `cuts.json` version 2: an edge within `SAME` of what `read` worked out keeps its stored file time and pin; one that
 * moved gets the file time its show second plays and the word nearest it (or the one a `fromPin`/`toPin` names, when it is near).
 */
export async function writeRanges(io: CompositionFolders, name: string, ranges: readonly CutRange[], read: RangesRead): Promise<void> {
  if (!read.loaded) read.basis = await cutBasis(io, name);
  const { basis } = read;
  const records: CutRecord[] = ranges.map((r) => {
    const before = read.seconds.get(r.id);
    const kept = read.stored.get(r.id);
    const edge = (s: number, was: number | undefined, old: CutEdge | undefined, side: "start" | "end", asked?: string): CutEdge => {
      if (old && was !== undefined && Math.abs(s - was) <= SAME) return old;
      const t = basis.file && (r.file ?? basis.file) === basis.file ? fileTime(basis.places, s) : null;
      if (t === null) return { t: r3(s) };
      const pin = pinFor(basis.words, t, side, asked);
      return { t: r3(t), ...(pin ? { pin } : {}) };
    };
    const { from, to, start, out: rangeOut, fromPin, toPin, promoted, file, ...rest } = r;
    const stamped = file ?? basis.file ?? undefined;
    const outEdges: OutEdge[] | undefined = rangeOut?.length
      ? rangeOut.map((o) => {
          const hit = before?.out?.findIndex((b) => Math.abs(b.from - o.from) <= SAME && Math.abs(b.to - o.to) <= SAME) ?? -1;
          if (hit >= 0 && kept?.out?.[hit]) return kept.out[hit]!;
          return { from: edge(o.from, undefined, undefined, "start"), to: edge(o.to, undefined, undefined, "end") };
        })
      : undefined;
    return {
      ...rest,
      ...(stamped ? { file: stamped } : {}),
      from: edge(from, before?.from, kept?.from, "start", fromPin),
      to: edge(to, before?.to, kept?.to, "end", toPin),
      ...(start !== undefined ? { start: edge(start, before?.start, kept?.start, "start") } : {}),
      ...(outEdges?.length ? { out: outEdges } : {}),
      ...(promoted ? { detached: promoted } : {}),
    };
  });
  await io.store.writeJson(io.rel(name, RANGES), { version: 2, ranges: records } satisfies CutsFile);
}

/**
 * The parts of `span` that no cut the owner approved or changed by hand (790) plays, the cut `id` itself aside: what a run's step for that
 * cut may change of the show both play, so a clip kept or changed while the run goes on stays as it was left (785). Scraps under a frame or two are left out. Pure.
 */
export function unkept(ranges: readonly CutRange[], id: string, span: { from: number; to: number }): { from: number; to: number }[] {
  let parts = [span];
  for (const r of ranges)
    if (r.id !== id && (r.state === "approved" || (r.edited && r.state !== "rejected"))) parts = parts.flatMap((p) => [{ from: p.from, to: Math.min(p.to, r.from) }, { from: Math.max(p.from, r.to), to: p.to }].filter((x) => x.to - x.from > 0.05));
  return parts.sort((a, b) => a.from - b.from);
}

/** `work` over each stretch the cut `id` may change of `span` (`unkept`), read in the source's queue as an approval is written; a stretch refused (409) is passed over unless every one is. */
export async function onUnkept<T>(io: CompositionFolders, name: string, id: string, span: { from: number; to: number }, work: (part: { from: number; to: number }) => Promise<T>): Promise<T[]> {
  const done: T[] = [];
  let refused: unknown;
  for (const part of unkept(await readRanges(io, name), id, span)) {
    try {
      done.push(await work(part));
    } catch (error) {
      if (!(error instanceof CompositionError && error.status === 409)) throw error;
      refused = error;
    }
  }
  if (done.length === 0 && refused) throw refused;
  return done;
}

/** Changes the source's ranges as one edit labelled `label` (or what it says once `change` ran), in the source's queue: what `change` answers, once it is kept for Undo. */
export function changeRanges<T>(io: CompositionFolders, name: string, label: string | (() => string), change: (ranges: CutRange[]) => T | Promise<T>): Promise<T> {
  return io.one(name, async () => {
    await io.record(name);
    const read = await readAll(io, name);
    const ranges = read.ranges;
    const answer = await change(ranges);
    ranges.sort((a, b) => a.from - b.from || a.to - b.to);
    await writeRanges(io, name, ranges, read);
    await io.edits.record(name, typeof label === "string" ? label : label());
    return answer;
  });
}

/**
 * Called first in a change that cuts a span out of the show (`rangeIn`, `voiceCutIn`; inside the change's queue, kept for the change's own
 * Undo): a version 1 file is turned into version 2 now, while the show's seconds still mean what they did, and each cut with an edge in
 * the span `start`..`end` (the show's seconds) is marked edited by whoever is cutting; its edge is then worked out onto the next kept moment.
 */
export async function markCutAway(io: CompositionFolders, name: string, span: { start: number; end: number }): Promise<void> {
  const read = await readAll(io, name);
  if (read.ranges.length === 0) return;
  const E = 1e-3;
  let hit = false;
  for (const r of read.ranges) {
    const at = read.seconds.get(r.id)!;
    const inside = (at.from >= span.start - E && at.from < span.end - E) || (at.to > span.start + E && at.to <= span.end + E) || (at.start !== undefined && at.start >= span.start - E && at.start < span.end - E);
    if (!inside) continue;
    touch(r, requestMadeBy());
    hit = true;
  }
  if (hit || read.version === 1) await writeRanges(io, name, read.ranges, read);
}

/** Who is making a range now: a run's item when the body says so (with the tool and prompt its run header carries, 352), Claude through an MCP tool, else the person in the studio. */
export function madeByNow(asked: Pick<CutRangeAdd, "run" | "item" | "node" | "workflow">, at = new Date()): MadeBy {
  const now = requestMadeBy(at);
  if (!asked.run) return now;
  const header = now.by === "run" && now.run === asked.run ? now : null;
  return { ...header, by: "run", at: now.at, run: asked.run, ...(asked.item ? { item: asked.item } : {}), ...(asked.node ? { node: asked.node } : {}), ...(asked.workflow ? { workflow: asked.workflow } : {}) };
}

/** `m:ss` of a moment, as a default name says it. */
const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

/** A render label of a range's name: lowercase letters and digits with single dashes, its id when its name has none. */
export const labelOf = (range: Pick<CutRange, "id" | "name">): string =>
  range.name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || range.id;

/** A fresh cut id, guaranteed distinct from `existing` when given. */
export function newCutId(existing: readonly Pick<CutRange, "id">[] = []): string {
  const taken = new Set(existing.map((r) => r.id));
  for (;;) {
    const id = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    if (!taken.has(id)) return id;
  }
}

const newId = () => newCutId();

/** Checks a span of a source `seconds` long. */
function checkSpan(from: number, to: number, seconds: number): void {
  if (!(Number.isFinite(from) && Number.isFinite(to) && from >= 0 && to - from >= MIN))
    throw new CompositionError(400, `A cut runs from a second of its source to one at least ${MIN} s later: ${from} to ${to} s isn't one.`);
  if (seconds > 0 && from >= seconds) throw new CompositionError(400, `A cut starts before its source ends (${seconds} s), not at ${from} s.`);
}

/** A new range, proposed, from what `asked` says. */
export function newRange(asked: CutRangeAdd & { from: number; to: number }, seconds: number, madeBy: MadeBy): CutRange {
  const to = seconds > 0 ? Math.min(asked.to, seconds) : asked.to;
  checkSpan(asked.from, to, seconds);
  const name = asked.name?.trim() || `Cut at ${clock(asked.from)}`;
  if (name.length > NAME_MAX) throw new CompositionError(400, `A cut's name is at most ${NAME_MAX} characters.`);
  if (asked.start !== undefined && !(asked.start >= asked.from && asked.start < to)) throw new CompositionError(400, `A cut's \`start\` is a moment inside it, from ${asked.from} to ${to} s.`);
  return {
    id: newId(),
    name,
    from: r3(asked.from),
    to: r3(to),
    ...(asked.fromPin ? { fromPin: asked.fromPin } : {}),
    ...(asked.toPin ? { toPin: asked.toPin } : {}),
    ...(asked.start !== undefined ? { start: r3(asked.start) } : {}),
    ...(asked.unit ? { unit: asked.unit } : {}),
    state: "proposed",
    madeBy,
    ...(asked.formats?.length ? { formats: asked.formats } : {}),
  };
}

/** The range by its id, else a 404. */
export function rangeIn(ranges: readonly CutRange[], id: string, source: string): CutRange {
  const range = ranges.find((r) => r.id === id);
  if (!range) throw new CompositionError(404, `"${source}" has no cut "${id}".`);
  return range;
}

/**
 * A range's edges moved as `request` says, by `recut.ts`'s maths: seconds, or an edge by the source's words or sentences or its
 * own marks (`unit`). Nothing is placed again: a range is only its edges. Its `start` goes when it no longer falls inside.
 */
export function moveEdges(range: CutRange, request: CutRecut, words: readonly Word[], seconds: number): { from: number; to: number } {
  const span = recutSpan(request, { from: range.from, to: range.to }, words, range.unit?.marks ?? []);
  const from = r3(Math.max(0, span.from));
  const to = r3(seconds > 0 ? Math.min(span.to, seconds) : span.to);
  checkSpan(from, to, seconds);
  return { from, to };
}

/** Sets a range's state, `by` whoever decided it; a range promoted to a composition is that composition's to review. */
export function setState(range: CutRange, state: RangeSetState, by: MadeBy): void {
  if (!["proposed", "approved", "rejected"].includes(state)) throw new CompositionError(400, "A cut's state is set to proposed, approved or rejected; rendered is read from its renders.");
  range.state = state;
  if (state === "proposed") delete range.decided;
  else range.decided = by;
}

/**
 * What a person said of a cut `run` made since it started, before or without its Review asking: the answer there. Claude's word isn't
 * one (a run waits on the owner's own yes), nor is a yes to another run's cut. Null when nobody did.
 */
export const answeredSince = (range: Pick<SourceRange, "state" | "approved" | "decided" | "madeBy">, run: { id: string; startedAt: string }): "approved" | "rejected" | null =>
  range.madeBy.run !== run.id || range.decided?.by !== "person" || range.decided.at < run.startedAt ? null : range.state === "rejected" ? "rejected" : range.approved ? "approved" : null;

/** Merges overlapping or adjacent `out` stretches in time order. */
function mergeOut(spans: readonly OutSpan[]): OutSpan[] {
  const sorted = spans
    .filter((o) => Number.isFinite(o.from) && Number.isFinite(o.to) && o.to > o.from + 1e-6)
    .map((o) => ({ from: r3(o.from), to: r3(o.to) }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const out: OutSpan[] = [];
  for (const s of sorted) {
    const prev = out.at(-1);
    if (prev && s.from <= prev.to + SAME) prev.to = r3(Math.max(prev.to, s.to));
    else out.push(s);
  }
  return out;
}

/** Takes a stretch `span` out inside `range` (merging overlaps); refuses a span touching `from` or `to`. Pure. */
export function takeOut(range: CutRange, span: OutSpan): CutRange {
  if (!(Number.isFinite(span.from) && Number.isFinite(span.to) && span.to > span.from + 1e-6))
    throw new CompositionError(400, `A taken-out stretch runs from a second to a later one: ${span.from} to ${span.to} s isn't one.`);
  if (span.from <= range.from + SAME || span.to >= range.to - SAME)
    throw new CompositionError(400, `A taken-out stretch must lie inside "${range.name}" (${range.from}–${range.to} s) without touching its edges; move the cut's edges instead.`);
  return { ...range, out: mergeOut([...(range.out ?? []), span]) };
}

/** Brings back one taken-out stretch by index `at`, or all of them when `at` is left out. Pure. */
export function bringBack(range: CutRange, at?: number): CutRange {
  const { out: current, ...rest } = range;
  if (at === undefined) return rest;
  const list = current ?? [];
  if (!Number.isInteger(at) || at < 0 || at >= list.length) throw new CompositionError(400, `Cut "${range.name}" has no taken-out stretch at index ${at}.`);
  const next = list.filter((_, i) => i !== at);
  return next.length ? { ...rest, out: next } : rest;
}

/** Splits `range` at `t` into `[left, right]`: left keeps its id; right copies look, formats, sounds, pictures, followed and unit, with `newId` and ` (2)`. Pure. */
export function splitAt(range: CutRange, t: number, newId = newCutId()): [CutRange, CutRange] {
  if (!Number.isFinite(t)) throw new CompositionError(400, `Where to split "${range.name}" must be a second inside it.`);
  const hit = (range.out ?? []).find((o) => o.from - SAME <= t && t <= o.to + SAME);
  const leftTo = hit ? hit.from : r3(t);
  const rightFrom = hit ? hit.to : r3(t);
  if (!(leftTo - range.from >= MIN - 1e-6 && range.to - rightFrom >= MIN - 1e-6))
    throw new CompositionError(400, `Can't split "${range.name}" at ${r3(t)} s: each half must be at least ${MIN} s long.`);
  const leftOut = (range.out ?? []).filter((o) => o.to < leftTo - SAME);
  const rightOut = (range.out ?? []).filter((o) => o.from > rightFrom + SAME);
  const { toPin: _lToPin, out: _lOut, start: lStart, ...leftBase } = range;
  const left: CutRange = {
    ...structuredClone(leftBase),
    to: leftTo,
    ...(lStart !== undefined && lStart < leftTo - SAME ? { start: lStart } : {}),
    ...(leftOut.length ? { out: leftOut.map((o) => ({ ...o })) } : {}),
  };
  const rightName = range.name.length + 4 > NAME_MAX ? `${range.name.slice(0, NAME_MAX - 4)} (2)` : `${range.name} (2)`;
  const right: CutRange = {
    id: newId,
    name: rightName,
    ...(range.file ? { file: range.file } : {}),
    from: rightFrom,
    to: range.to,
    ...(range.toPin ? { toPin: range.toPin } : {}),
    ...(range.start !== undefined && range.start >= rightFrom - SAME && range.start < range.to - SAME ? { start: range.start } : {}),
    ...(rightOut.length ? { out: rightOut.map((o) => ({ ...o })) } : {}),
    ...(range.unit ? { unit: structuredClone(range.unit) } : {}),
    state: range.state,
    madeBy: { ...range.madeBy },
    ...(range.edited ? { edited: { ...range.edited } } : {}),
    ...(range.formats ? { formats: [...range.formats] } : {}),
    ...(range.followed ? { followed: structuredClone(range.followed) } : {}),
    ...(range.framed ? { framed: range.framed } : {}),
    ...(range.sounds ? { sounds: { ...range.sounds } } : {}),
    ...(range.pictures ? { pictures: { ...range.pictures } } : {}),
    ...(range.look ? { look: structuredClone(range.look) } : {}),
  };
  return [left, right];
}

/** Joins `a` with the next cut `b`: extends `a.to` to `b.to`, puts any gap `a.to..b.from` into `a.out` alongside `b.out`. Pure. */
export function joinNext(a: CutRange, b: CutRange): CutRange {
  const newTo = r3(Math.max(a.to, b.to));
  const gap = b.from - a.to > SAME ? [{ from: r3(a.to), to: r3(b.from) }] : [];
  const merged = mergeOut([...(a.out ?? []), ...gap, ...(b.out ?? [])]).filter((o) => o.from > a.from + SAME && o.to < newTo - SAME);
  const toPin = b.to >= a.to ? b.toPin : a.toPin;
  const { out: _aOut, toPin: _aToPin, ...rest } = a;
  return {
    ...rest,
    to: newTo,
    ...(toPin ? { toPin } : {}),
    ...(merged.length ? { out: merged } : {}),
  };
}

/** Drops any `out` stretch that no longer lies strictly inside `range.from..range.to` after an edge move. */
export function pruneOut(range: CutRange): void {
  if (!range.out) return;
  const kept = range.out.filter((o) => o.from > range.from + SAME && o.to < range.to - SAME);
  if (kept.length) range.out = kept;
  else delete range.out;
}

/** The part of the source a range's render shows: from its `start` (the hook) when it has one, to its end. */
export const playedOf = (range: Pick<CutRange, "from" | "to" | "start">, seconds: number): { from: number; to: number } => ({ from: range.start ?? range.from, to: seconds > 0 ? Math.min(range.to, seconds) : range.to });

const folderOf = (r: RenderRecord): string => `/api/renders/${[r.composition, r.format, r.id].filter(Boolean).map((p) => encodeURIComponent(p!)).join("/")}`;
const fileOf = (r: RenderRecord): string | undefined => (r.file ? `${folderOf(r)}/${r.file}` : undefined);

/**
 * The renders of the composition a range was folded back from (350), as that range's: each made of the span the range played then,
 * in the source's seconds (a render of part of the composition, that part of it).
 */
export function foldedRenders(range: Pick<CutRange, "id" | "foldedFrom">, records: readonly RenderRecord[]): RenderRecord[] {
  const f = range.foldedFrom;
  if (!f) return [];
  return records.map((r) => ({ ...r, cut: range.id, range: r.range ? { from: r3(f.from + r.range.from), to: r3(Math.min(f.to, f.from + r.range.to)) } : { from: f.from, to: f.to } }));
}

/**
 * The ranges as the listing says them: each with its renders (its finished ones from the source's `render.json`s, its jobs still
 * waiting, running or failed), its state read from them, and its length.
 */
export function listed(ranges: readonly CutRange[], seconds: number, records: readonly RenderRecord[], jobs: readonly RenderJob[]): SourceRange[] {
  return ranges.map((range) => {
    const played = playedOf(range, seconds);
    const moved = (from: number, to: number) => Math.abs(from - played.from) > SAME || Math.abs(to - played.to) > SAME;
    // A render of other sound (510: cleaned since, or put back as recorded), picture (511), look (514) or taken-out stretches (549) is out of date too.
    const normOut = (out: readonly { from: number; to: number }[] | undefined) => (out ?? []).map((o) => ({ from: r3(o.from), to: r3(o.to) }));
    const plays = (r: Pick<CutRange, "sounds" | "pictures" | "look" | "out"> | null | undefined) => JSON.stringify([r?.sounds ?? {}, r?.pictures ?? {}, r?.look ?? {}, normOut(r?.out)]);
    const resounded = (r: RenderRecord) => plays(r.range) !== plays(range);
    const done: RangeRender[] = records
      .filter((r) => r.cut === range.id)
      .map((r) => {
        const span = r.range ?? { from: 0, to: seconds };
        return {
          state: "done",
          render: r.id,
          format: r.format ?? null,
          from: span.from,
          to: span.to,
          ...(fileOf(r) ? { file: fileOf(r) } : {}),
          ...(r.files?.length ? { files: r.files.map((f) => `${folderOf(r)}/${f}`) } : {}),
          ...(moved(span.from, span.to) || resounded(r) ? { stale: true as const } : {}),
        };
      });
    const retried = new Set(jobs.flatMap((j) => (j.retryOf ? [j.retryOf] : [])));
    const going: RangeRender[] = jobs
      .filter((j) => j.cut === range.id && j.state !== "done" && !retried.has(j.id))
      .map((j) => ({ state: j.state, job: j.id, format: j.format, from: j.range?.from ?? 0, to: j.range?.to ?? seconds }));
    const state: SourceRange["state"] = range.state === "rejected" ? "rejected" : done.some((r) => !r.stale) ? "rendered" : done.length > 0 ? "stale" : range.state;
    const cutOut = (range.out ?? []).reduce((sum, o) => sum + (o.to - o.from), 0);
    return { ...range, state, ...(range.state === "approved" ? { approved: true as const } : {}), seconds: r3(Math.max(0, range.to - range.from - cutOut)), renders: [...going, ...done] };
  });
}

/**
 * The words a range's edges move by, in the source's seconds: its heard voice with the most words (on a take's stack, the room's
 * recorder; a camera's own mic, silent under it, isn't heard), else its wordiest voice.
 */
export function wordsOfVoices(voices: readonly { clip: string; words: readonly Word[] }[], heard: ReadonlySet<string>): Word[] {
  // ponytail: one voice, the wordiest heard; a source whose sentences are split over voices moves by that one's.
  const wordiest = (vs: readonly { words: readonly Word[] }[]) => [...vs].sort((a, b) => b.words.length - a.words.length)[0]?.words ?? [];
  const words = wordiest(voices.filter((v) => heard.has(v.clip)));
  return [...(words.length ? words : wordiest(voices))];
}


/** A change of a range by `by`: anyone but the run that made it touches it (349), so a re-run of that run's workflow keeps it. */
export function touch(range: CutRange, by: MadeBy): void {
  if (by.by === "run" && by.run === range.madeBy.run) return;
  range.edited = by;
}

/** Proposed, never promoted or folded back from a composition (350), and no one but its run changed it: a re-run of its workflow may replace it. */
export const untouched = (range: CutRange): boolean => range.state === "proposed" && !range.edited && !range.promoted && !range.foldedFrom;

/** Two cuts are the same clip when they share this much of the shorter one (790). */
const SAME_CLIP = 0.5;

/** The step a run's item is of: its id up to `@`. */
const stepOf = (item: string | undefined) => item?.split("@")[0];

/**
 * A run marking `range` on a source that has `ranges` (349): the ranges of the same workflow's step marked by its earlier runs (or by
 * this item before a restart) that no one touched go, and `range` is added; but when one someone touched covers the same moment (790),
 * it is kept and nothing is added. Item ids are often a place in a list (`more-1`), so a touched cut of the same item elsewhere in the
 * show is another clip, and one of another item over the same moment is this one. Answers what went and what was kept.
 */
export function mark(ranges: CutRange[], range: CutRange): { replaced: string[]; kept?: string } {
  const by = range.madeBy;
  const ours = ranges.filter((r) => r.madeBy.by === "run" && r.madeBy.workflow === by.workflow && stepOf(r.madeBy.item) === stepOf(by.item) && (r.madeBy.run !== by.run || r.madeBy.item === by.item));
  const shared = (r: CutRange) => Math.min(r.to, range.to) - Math.max(r.from, range.from);
  const kept = ours
    .filter((r) => !untouched(r) && shared(r) > 0 && (r.madeBy.item === by.item || shared(r) >= SAME_CLIP * Math.min(r.to - r.from, range.to - range.from)))
    .sort((a, b) => shared(b) - shared(a))[0];
  const gone = ours.filter(untouched);
  for (const r of gone) ranges.splice(ranges.indexOf(r), 1);
  if (!kept) ranges.push(range);
  return { replaced: gone.map((r) => r.id), ...(kept ? { kept: kept.id } : {}) };
}
