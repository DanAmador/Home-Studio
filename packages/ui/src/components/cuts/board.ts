import type { CompositionDetail, CompositionSummary, CutMark, CutState, Export, MadeBy, ProjectKind, SourceCut, SourceDropped, SourceRange, WorkflowItemState } from "@homestudio/contract/api";
import { devlogsHref } from "@/lib/library";
import { madeByWho } from "@/lib/made-by";
import { compositionsHref } from "@/lib/route";

/**
 * The Cuts board's reading of a source and its cuts (gig-stress-test 330 R6), kept apart from the page so it can be tested:
 * the counts by state, where each span sits on the source's strip, the reference recording the words and curve come from,
 * and the transcript of a cut with its unit's marks on it. Nothing here names a kind of unit:
 * the marks, groups and reasons are the picking step's own words.
 */

export const CUT_STATES: readonly CutState[] = ["proposed", "approved", "rejected", "rendered"];

/** How many cuts are in each state. */
export function stateCounts(cuts: readonly Pick<SourceCut, "state">[]): Record<CutState, number> {
  const counts: Record<CutState, number> = { proposed: 0, approved: 0, rejected: 0, rendered: 0 };
  for (const c of cuts) counts[c.state] += 1;
  return counts;
}

/** `7 cuts · 5 approved · 1 rejected · 1 rendered`: a source's cuts in a line, the states it has only. */
export function countsLine(counts: Record<CutState, number>): string {
  const total = CUT_STATES.reduce((n, s) => n + counts[s], 0);
  return [`${total} ${total === 1 ? "cut" : "cuts"}`, ...CUT_STATES.filter((s) => counts[s] > 0).map((s) => `${counts[s]} ${s}`)].join(" · ");
}

/** How many of the spans the lane draws are in each state (a range's `stale` is its own): what the header counts, so it says what the lane shows. */
export function spanCounts(spans: readonly LaneSpan[], stateOf: (cut: SourceCut) => CutState): Record<CutState | "stale", number> {
  const counts: Record<CutState | "stale", number> = { proposed: 0, approved: 0, rejected: 0, rendered: 0, stale: 0 };
  for (const s of spans) counts[s.kind === "range" ? s.range.state : stateOf(s.cut)] += 1;
  return counts;
}

/** A run's cuts by state, counted as its board's header counts them (its lane's spans): the one reading the project card, the Next line and the board share. */
export function runCutCounts(run: { sources: readonly { ranges: readonly SourceRange[]; cuts: readonly SourceCut[] }[] } | undefined): Record<CutState | "stale", number> {
  return spanCounts((run?.sources ?? []).flatMap((b) => laneSpans(b.ranges, b.cuts)), (c) => c.state);
}

/** A render item that is still to end: the cut needs no other render. */
const RENDERING: ReadonlySet<WorkflowItemState> = new Set(["planned", "queued", "running", "parked"]);

/** What "Export approved" asks a render of: the approved cuts (the engine says one is `rendered` by any finished render of its current state) with no render going, their run's or another. */
export function toRender<C extends Pick<SourceCut, "name" | "state" | "renders">>(cuts: readonly C[], going: ReadonlySet<string> = new Set()): C[] {
  return cuts.filter((c) => c.state === "approved" && !going.has(c.name) && !c.renders.some((r) => RENDERING.has(r.state)));
}

/** A cut whose finished render is of an older cut: it was edited (re-cut) since, and no render of it as it is now is done. */
export const renderStale = (cut: Pick<SourceCut, "renders" | "state">): boolean => cut.state !== "rendered" && cut.renders.some((r) => r.stale);

/** From the exports list: each composition's newest finished video (its file), and those with a render queued or rendering. */
export function rendersOf(exports: readonly Pick<Export, "composition" | "state" | "file" | "endedAt">[]): { files: Map<string, string>; going: Set<string> } {
  const files = new Map<string, string>();
  const ended = new Map<string, string>();
  const going = new Set<string>();
  for (const e of exports) {
    if (e.state === "queued" || e.state === "rendering") going.add(e.composition);
    if (e.state === "done" && e.file && (e.endedAt ?? "") >= (ended.get(e.composition) ?? "")) {
      files.set(e.composition, e.file);
      ended.set(e.composition, e.endedAt ?? "");
    }
  }
  return { files, going };
}

/** A cut's render that is going: queued or running in its run. */
export const renderGoing = (cut: Pick<SourceCut, "renders">): boolean => cut.renders.some((r) => r.state === "queued" || r.state === "running" || r.state === "planned");

/** A span on a lane: where it starts and how wide it is, as fractions of the source's length, and its row, so spans that overlap stack. */
export interface Placed<T> {
  item: T;
  left: number;
  width: number;
  row: number;
}

/** Packs spans into as few rows as don't overlap, first fit, in start order. */
export function packRows<T extends { from: number; to: number }>(items: readonly T[]): T[][];
export function packRows<T>(items: readonly T[], span: (t: T) => { from: number; to: number }): T[][];
export function packRows<T>(items: readonly T[], span?: (t: T) => { from: number; to: number }): T[][] {
  const getSpan = span ?? ((t: any) => ({ from: t.from, to: t.to }));
  const rows: { end: number; items: T[] }[] = [];
  const sorted = [...items].sort((a, b) => getSpan(a).from - getSpan(b).from || getSpan(a).to - getSpan(b).to);
  for (const item of sorted) {
    const { from, to } = getSpan(item);
    const row = rows.find((r) => r.end <= from);
    if (row) {
      row.items.push(item);
      row.end = to;
    } else {
      rows.push({ end: to, items: [item] });
    }
  }
  return rows.map((r) => r.items);
}

/**
 * Spans laid on a lane of the source's length, in time order: each takes the first row free where it starts. A span is at
 * least `min` wide (a fraction), so a short one can still be clicked, and that width counts when rows are shared.
 */
export function placeSpans<T extends { from: number; to: number }>(items: readonly T[], seconds: number, min = 0.006): { placed: Placed<T>[]; rows: number } {
  const length = seconds > 0 ? seconds : Math.max(1, ...items.map((i) => i.to));
  const ends: number[] = [];
  const placed = [...items]
    .sort((a, b) => a.from - b.from || a.to - b.to)
    .map((item) => {
      const left = Math.min(1, Math.max(0, item.from / length));
      const width = Math.max(min, Math.min(1 - left, (item.to - item.from) / length));
      let row = ends.findIndex((end) => end <= left + 1e-9);
      if (row < 0) row = ends.push(0) - 1;
      ends[row] = left + width;
      return { item, left, width, row };
    });
  return { placed, rows: Math.max(1, ends.length) };
}

/** The recording a source's words and curves are read from, and how its seconds sit: the recording's second is the source's plus `shift`. */
export interface Reference {
  recording: string;
  shift: number;
  /** A composition's: its voice clip's sound file, whose transcript holds the composition's own words (as corrected). */
  file?: string;
}

/**
 * A source's reference recording. A recording is its own. A composition's is the recording of its longest voice clip that is
 * heard (a voice track not hidden or silent, the clip not silent): the one the picking step read, for a take's stack.
 * None when it has no such clip.
 */
export function referenceOf(source: { kind: "recording"; recording: string } | { kind: "composition"; detail: Pick<CompositionDetail, "audio"> }): Reference | null {
  if (source.kind === "recording") return { recording: source.recording, shift: 0 };
  const voices = new Set(source.detail.audio.tracks.filter((t) => t.voice && !t.hidden && t.volume > 0).map((t) => t.n));
  const clip = source.detail.audio.clips
    .filter((c) => c.recording && voices.has(c.track) && c.volume > 0)
    .sort((a, b) => b.duration - a.duration)[0];
  return clip?.recording ? { recording: clip.recording, shift: clip.mediaStart + (clip.fileFrom ?? 0) - clip.start, file: clip.file } : null;
}

/** A word in the source's seconds. */
export interface SourceWord {
  id: string;
  text: string;
  start: number;
  end: number;
  /** What the transcriber heard, when a person (or a step) corrected it. */
  heard?: string;
}

/** The reference recording's words in the source's seconds: those that fall in it. */
export function sourceWords(words: readonly SourceWord[], ref: Reference, seconds: number): SourceWord[] {
  return words.map((w) => ({ id: w.id, text: w.text, start: w.start - ref.shift, end: w.end - ref.shift, ...(w.heard ? { heard: w.heard } : {}) })).filter((w) => w.end > 0 && w.start < seconds);
}

/** How far before a word a click on it plays from: the breath before it, so the word is heard whole and the picture leads into it. */
export const WORD_LEAD = 0.3;
/** Where a click on a word plays from, in the source's seconds. */
export const playFromWord = (w: Pick<SourceWord, "start">): number => Math.max(0, w.start - WORD_LEAD);
/** How long after a word ends it still shows as the one playing, through a pause; past that, none is. */
const WORD_HOLD = 1;

/** The word playing at `t`: the last one started, while it is said or in the pause after it (a second at most). Words in time order. */
export function wordAt<W extends Pick<SourceWord, "start" | "end">>(words: readonly W[], t: number): W | null {
  let found: W | null = null;
  for (const w of words) {
    if (w.start > t) break;
    found = w;
  }
  return found && t <= found.end + WORD_HOLD ? found : null;
}

/** A piece of a cut's transcript: a word, with the marks that start on it, or a moment mark that names no word, where it falls. */
export type Piece = { kind: "word"; word: SourceWord; marks: CutMark[] } | { kind: "moment"; at: number; marks: CutMark[] };

/**
 * A cut's transcript: the words of its span (their middle in it), each mark on the word it names (or, naming none of the
 * span, the first word from its time) and a mark with no word as a moment of its own before the first word after it.
 */
export function markedWords(words: readonly SourceWord[], from: number, to: number, marks: readonly CutMark[]): Piece[] {
  const span = words.filter((w) => (w.start + w.end) / 2 >= from && (w.start + w.end) / 2 < to);
  const on = new Map<string, CutMark[]>();
  const moments: CutMark[] = [];
  for (const m of [...marks].sort((a, b) => a.at - b.at)) {
    const word = (m.word && span.find((w) => w.id === m.word)) || (m.word ? span.find((w) => w.end > m.at) : undefined);
    if (word) on.set(word.id, [...(on.get(word.id) ?? []), m]);
    else moments.push(m);
  }
  const pieces: Piece[] = [];
  let next = 0;
  for (const w of span) {
    const here: CutMark[] = [];
    while (next < moments.length && moments[next]!.at <= w.start) here.push(moments[next++]!);
    if (here.length) pieces.push({ kind: "moment", at: here[0]!.at, marks: here });
    pieces.push({ kind: "word", word: w, marks: on.get(w.id) ?? [] });
  }
  if (next < moments.length) pieces.push({ kind: "moment", at: moments[next]!.at, marks: moments.slice(next) });
  return pieces;
}

/** Each mark name's tone (0–4, the chart colours), by where it first appears over the cuts: one name keeps one colour on the board. */
export function markTones(cuts: readonly Pick<SourceCut, "unit">[]): Map<string, number> {
  const tones = new Map<string, number>();
  for (const c of cuts) for (const m of c.unit?.marks ?? []) if (!tones.has(m.name)) tones.set(m.name, tones.size % 5);
  return tones;
}

/** The cut before or after one, in time order, or the first when none is picked; null past either end. */
export function neighbour(cuts: readonly Pick<SourceCut, "name">[], current: string | null, step: 1 | -1): string | null {
  if (cuts.length === 0) return null;
  const at = cuts.findIndex((c) => c.name === current);
  if (at < 0) return cuts[step === 1 ? 0 : cuts.length - 1]!.name;
  return cuts[at + step]?.name ?? null;
}

/** A moment mark's breath after it: what "End after the next mark" leaves past a mark that names no word, so a reaction can land. */
export const MOMENT_TAIL = 1.5;

/**
 * "End after the next mark": the cut's new end, after the first of its marks past `at` (the player's moment, in the source's
 * seconds) — the end of the word it names, or the moment plus a breath — within the source. Null when no mark is after it.
 */
export function endAfterNextMark(marks: readonly CutMark[], words: readonly SourceWord[], at: number, seconds: number): number | null {
  const mark = [...marks].sort((a, b) => a.at - b.at).find((m) => m.at > at + 0.05);
  if (!mark) return null;
  const word = mark.word ? words.find((w) => w.id === mark.word) : undefined;
  return Math.min(seconds, word ? word.end : mark.at + MOMENT_TAIL);
}

/** The sources compositions were cut from, with how many cuts each has: what Compositions links to their boards by. */
export function cutSourcesOf(compositions: readonly Pick<CompositionSummary, "cut">[]): Map<string, { kind: "composition" | "recording"; count: number }> {
  const sources = new Map<string, { kind: "composition" | "recording"; count: number }>();
  for (const c of compositions) {
    if (!c.cut) continue;
    const { source, kind } = c.cut.source;
    sources.set(source, { kind, count: (sources.get(source)?.count ?? 0) + 1 });
  }
  return sources;
}

/**
 * The recordings a project's Clips tab lists beside its shows (760): those a composition of the project was cut from. `clipsProjectOf`
 * sends a recording's board only to a project this lists it in, so its link never lands on a tab without its cuts.
 */
export function cutRecordingsOf(compositions: readonly Pick<CompositionSummary, "cut" | "project">[], project: string): string[] {
  return [...cutSourcesOf(compositions.filter((c) => c.project === project))].flatMap(([source, { kind }]) => (kind === "recording" ? [source] : []));
}

/** The project whose Clips tab lists a source's cuts: a show's own, a recording's from the cuts made of it (the named `cut`'s first); null when none does. */
export function clipsProjectOf(source: string, compositions: readonly Pick<CompositionSummary, "name" | "cut" | "project">[], cut?: string | null): string | null {
  const show = compositions.find((c) => c.name === source);
  if (show) return show.project;
  const cuts = compositions.filter((c) => c.project && c.cut?.source.kind === "recording" && c.cut.source.source === source);
  return (cuts.find((c) => c.name === cut) ?? cuts[0])?.project ?? null;
}

/** A composition's studio. */
export const studioHref = (c: Pick<CompositionSummary, "name" | "producers">): string => (c.producers[0] ? compositionsHref(c.producers[0], c.name) : devlogsHref(c.name));

/** `12:03`: a moment of the source, to the second; `12:03.4` with `tenths`. */
export function at(seconds: number, tenths = false): string {
  const t = Math.max(0, tenths ? Math.round(seconds * 10) / 10 : Math.round(seconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const ss = tenths ? s.toFixed(1).padStart(4, "0") : String(Math.floor(s)).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/**
 * The state a cut shows (gig-stress-test 340): the engine's, but a cut no run holds (a restored unit) whose render is going is
 * approved, as approving it is rendering it; and a state the owner just set (`held`, with the engine's state when he set it)
 * stands until the engine says something else, so the board never flashes back to what it was.
 */
export function shownState(cut: Pick<SourceCut, "name" | "state" | "review" | "renders">, going: ReadonlySet<string>, held?: ReadonlyMap<string, { state: CutState; from: CutState }>): CutState {
  const hold = held?.get(cut.name);
  if (hold && hold.from === cut.state) return hold.state;
  if (!cut.review && cut.state === "proposed" && (renderGoing(cut) || going.has(cut.name))) return "approved";
  return cut.state;
}

/** The held states the engine has caught up with (it says something else than when they were set): to let go. */
export function caughtUp(held: ReadonlyMap<string, { state: CutState; from: CutState }>, cuts: readonly Pick<SourceCut, "name" | "state">[]): string[] {
  const now = new Map(cuts.map((c) => [c.name, c.state]));
  return [...held].filter(([name, h]) => now.get(name) !== h.from).map(([name]) => name);
}

/** What "Approve all proposed" approves: each proposed cut, by its run's Review (`review`) or, no run holding it, by a render at 9:16 (`render`). */
export function toApprove<C extends Pick<SourceCut, "name" | "review" | "run">>(cuts: readonly C[], shown: (c: C) => CutState): { cut: C; by: "review" | "render" }[] {
  return cuts.filter((c) => shown(c) === "proposed").map((cut) => ({ cut, by: cut.review && cut.run ? ("review" as const) : ("render" as const) }));
}

/** What "Approve all proposed" approves among a board's ranges: each proposed range, in its source. */
export function rangesToApprove<E extends { source: string; range: Pick<SourceRange, "state"> }>(ranges: readonly E[]): E[] {
  return ranges.filter((e) => e.range.state === "proposed");
}

/** A range's identity across shows: its source and id together, since copying a show copies its cut ids. */
export const rangeRef = (source: string, id: string): string => `${source}/${id}`;

/** Ranges currently queued or rendering, keyed by `<composition>/<cut>` so two shows sharing a cut id do not collide. */
export function goingRangeExportsOf(exports: readonly Pick<Export, "composition" | "state" | "cut">[]): Set<string> {
  return new Set(
    exports.flatMap((e) => ((e.state === "queued" || e.state === "rendering") && e.cut ? [rangeRef(e.composition, e.cut)] : [])),
  );
}

/** What "Export approved" asks a render of among a board's ranges: the approved ranges (including one whose older render is stale) with no render going. */
export function rangesToExport<E extends { source: string; range: Pick<SourceRange, "id" | "state" | "approved" | "renders"> }>(entries: readonly E[], goingExports: ReadonlySet<string> = new Set()): E[] {
  return entries.filter((e) => (e.range.state === "approved" || (e.range.state === "stale" && e.range.approved === true)) && !goingExports.has(e.range.id) && !goingExports.has(rangeRef(e.source, e.range.id)) && !e.range.renders.some((r) => r.state === "queued" || r.state === "rendering"));
}

/** A Continue refused because its item isn't parked any more: it was approved (or rejected) already, by another click or tab. */
export const alreadyDone = (error: unknown): boolean => error instanceof Error && "status" in error && (error as { status: number }).status === 409 && /isn't parked/.test(error.message);

/** `Approved 4 cuts` and, when some were already, `· 1 was approved already`. */
export function approvedLine(approved: number, already: number): string {
  const head = approved > 0 || already === 0 ? `Approved ${approved} ${approved === 1 ? "cut" : "cuts"}` : "";
  const tail = already > 0 ? `${already} ${already === 1 ? "was" : "were"} approved already` : "";
  return [head, tail].filter(Boolean).join(" · ").replace(/^./, (c) => c.toUpperCase());
}

/** The dropped unit a restored cut was made from, by the cut's name: its run, item, unit and title. */
export function restoredFrom<D extends Pick<SourceDropped, "restored">>(dropped: readonly D[], cut: string): D | null {
  return dropped.find((d) => d.restored === cut) ?? null;
}

/** The cuts of every source of a board, in its order (by source, then by where each starts), each with its source. */
export function boardCuts<C>(boards: readonly { source: string; cuts: readonly C[] }[]): { source: string; cut: C }[] {
  return boards.flatMap((b) => b.cuts.map((cut) => ({ source: b.source, cut })));
}

/** A range's state as it shows: the five, stale being a render of older edges. */
export type RangeState = SourceRange["state"];

/** Who or what made a range, in words: "you", "Claude (add_cut)", "run <run> · <node>". */
export function madeByWords(m: MadeBy): string {
  // One set of words for every Made by (352).
  return madeByWho(m);
}

/** The range's render going (waiting or running), its newest finished one to play (of its edges as they are, else an older one), and whether that one is stale. */
export function rangeRenders(range: Pick<SourceRange, "renders">): { going: boolean; failed: boolean; file: string | null; stale: boolean } {
  const done = range.renders.filter((r) => r.state === "done" && r.file);
  const fresh = done.find((r) => !r.stale) ?? done[0];
  return { going: range.renders.some((r) => r.state === "queued" || r.state === "rendering"), failed: range.renders.some((r) => r.state === "failed"), file: fresh?.file ?? null, stale: !!fresh?.stale };
}

/** What "Add a cut" adds of the range marked, in seconds: none when nothing is marked or it is shorter than a render takes. */
export function markedCut(marked: { start: number; end: number } | null): { from: number; to: number } | null {
  if (!marked) return null;
  const from = Math.round(marked.start * 1000) / 1000;
  const to = Math.round(marked.end * 1000) / 1000;
  return to - from >= 0.1 ? { from, to } : null;
}

/** The lane's spans: the ranges and the cuts promoted to compositions (`kind`), each keyed so the two never clash (and across shows when `source` is given). */
export type LaneSpan =
  | { kind: "range"; key: string; source?: string; from: number; to: number; range: SourceRange }
  | { kind: "promoted"; key: string; source?: string; from: number; to: number; cut: SourceCut };
export function laneSpans(ranges: readonly SourceRange[], cuts: readonly SourceCut[], source?: string): LaneSpan[] {
  // A composition a range was promoted to is that range's block (349): it says "promoted → open" when picked.
  const promoted = new Set(ranges.flatMap((r) => r.promoted ?? []));
  return [
    ...ranges.map((range) => ({
      kind: "range" as const,
      key: `range:${source ? rangeRef(source, range.id) : range.id}`,
      ...(source !== undefined ? { source } : {}),
      from: range.from,
      to: range.to,
      range,
    })),
    ...cuts
      .filter((cut) => !promoted.has(cut.name))
      .map((cut) => ({
        kind: "promoted" as const,
        key: `cut:${cut.name}`,
        ...(source !== undefined ? { source } : {}),
        from: cut.from,
        to: cut.to,
        cut,
      })),
  ].sort((a, b) => a.from - b.from || a.to - b.to);
}

/** Resolves a `?cut=` parameter (`<source>/<id>`, promoted composition name, or legacy `<id>`) against a board's ranges and cuts. */
export function matchCutParam<
  R extends { source: string; range: Pick<SourceRange, "id"> },
  C extends { source: string; cut: Pick<SourceCut, "name"> },
>(
  param: string,
  ranges: readonly R[],
  cuts: readonly C[],
): { kind: "range"; entry: R } | { kind: "cut"; entry: C } | null {
  const exactRange = ranges.find((e) => rangeRef(e.source, e.range.id) === param);
  if (exactRange) return { kind: "range", entry: exactRange };
  const exactCut = cuts.find((e) => e.cut.name === param || rangeRef(e.source, e.cut.name) === param);
  if (exactCut) return { kind: "cut", entry: exactCut };
  const fallbackRange = ranges.find((e) => e.range.id === param);
  if (fallbackRange) return { kind: "range", entry: fallbackRange };
  return null;
}

/** One unified shape for both kinds of cut spans shown in the cut panel (548). */
export interface CutPanel {
  key: string;
  kind: "range" | "promoted";
  title: string;
  from: number;
  to: number;
  seconds: number;
  start?: number;
  state: CutState | "stale";
  unit: SourceCut["unit"];
  madeBy?: MadeBy;
  edited?: MadeBy;
  review?: { run: string; item: string } | string | null;
  run?: string | null;
  item?: string | null;
  copy: string | null;
  foldedFrom?: { composition: string };
  restored?: boolean;
  range?: SourceRange;
  cut?: SourceCut;
}

/** One shape for both kinds of spans (ranges and promoted cuts) to draw one panel (548). */
export function cutPanelOf(span: LaneSpan, stateOf: (c: SourceCut) => CutState = (c) => c.state): CutPanel {
  if (span.kind === "range") {
    const r = span.range;
    return {
      key: span.key,
      kind: "range",
      title: r.name,
      from: span.from,
      to: span.to,
      seconds: r.seconds,
      ...(r.start !== undefined ? { start: r.start } : {}),
      state: r.state,
      unit: r.unit ?? null,
      madeBy: r.madeBy,
      ...(r.edited ? { edited: r.edited } : {}),
      review: r.review ?? null,
      run: r.review?.run ?? (r.madeBy?.by === "run" ? r.madeBy.run : null),
      copy: r.promoted ?? null,
      ...(r.foldedFrom ? { foldedFrom: r.foldedFrom } : {}),
      range: r,
    };
  }
  const c = span.cut;
  return {
    key: span.key,
    kind: "promoted",
    title: c.title,
    from: span.from,
    to: span.to,
    seconds: c.seconds,
    state: stateOf(c),
    unit: c.unit,
    ...(c.madeBy ? { madeBy: c.madeBy } : {}),
    review: c.review ?? null,
    run: c.run ?? null,
    item: c.item ?? null,
    copy: c.name,
    restored: c.restored,
    cut: c,
  };
}

/** The span `step` after the one picked (its `key`), in the lanes' order (the board's sources, then time): the first or the last when none is picked, none past either end. What ↓ and ↑ pick on the board. */
export function nextSpan<S extends { key: string }>(spans: readonly S[], current: string | null, step: 1 | -1): S | null {
  if (spans.length === 0) return null;
  const at = spans.findIndex((s) => s.key === current);
  if (at < 0) return spans[step === 1 ? 0 : spans.length - 1]!;
  return spans[at + step] ?? null;
}

/** The span a board opens on: the first that waits on the owner (proposed), else the first. */
export function openingSpan(spans: readonly LaneSpan[], stateOf: (cut: SourceCut) => CutState): LaneSpan | null {
  return spans.find((s) => (s.kind === "range" ? s.range.state : stateOf(s.cut)) === "proposed") ?? spans[0] ?? null;
}

/**
 * A run's progress as one sentence in the owner's units: cuts waiting for review, cuts done, steps failed ("64 cuts waiting for your review · 558 cuts done · 2 steps failed").
 * Its items are the cuts, so the counts behind it (planned, cached, skipped) stay behind the board's detail toggle.
 */
export function runProgressLine(counts: Partial<Record<string, number>>, state?: string): string {
  const n = (s: string) => counts[s] ?? 0;
  const waiting = n("parked");
  const done = n("done") + n("cached");
  const failed = n("failed");
  const plural = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const parts = [
    waiting > 0 ? `${plural(waiting, "cut", "cuts")} waiting for your review` : "",
    done > 0 ? `${plural(done, "cut", "cuts")} done` : "",
    failed > 0 ? plural(failed, "step failed", "steps failed") : "",
  ].filter(Boolean);
  if (parts.length > 0) return parts.join(" · ");
  return state === "running" || state === "queued" ? "Finding cuts…" : "No cuts yet";
}

/** How many words a range named after its file shows as its title. */
const TITLE_WORDS = 7;

/**
 * A range's name as the board shows it: a name that is only a file's stem (no space in it, such as "en-20251115-ask-the-panel-hall-more-3")
 * gives way to its first words from where it plays, quoted; a name a person or a step gave ("round · Spending Christmas") stays.
 */
export function rangeTitle(range: Pick<SourceRange, "name" | "from" | "to" | "start">, words: readonly SourceWord[] | null): string {
  if (/\s/.test(range.name) || !words) return range.name;
  const from = range.start ?? range.from;
  const said = words.filter((w) => (w.start + w.end) / 2 >= from && (w.start + w.end) / 2 < range.to).map((w) => w.text.trim()).filter(Boolean);
  if (said.length === 0) return range.name;
  return `“${said.slice(0, TITLE_WORDS).join(" ")}${said.length > TITLE_WORDS ? "…" : ""}”`;
}

/**
 * Builds a cut span and name from two word ids in `words` (either order): `from` is the earlier word's start,
 * `to` is the later word's end, and `name` is `rangeTitle` without outer quotes. Returns null when either id is missing
 * or the span is empty.
 */
export function cutFromWords(words: readonly SourceWord[], first: string, last: string): { from: number; to: number; name: string } | null {
  const a = words.findIndex((w) => w.id === first);
  const b = words.findIndex((w) => w.id === last);
  if (a < 0 || b < 0) return null;
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const from = Math.round(Math.min(words[lo]!.start, words[hi]!.start) * 1000) / 1000;
  const to = Math.round(Math.max(words[lo]!.end, words[hi]!.end) * 1000) / 1000;
  if (!(to > from)) return null;
  const raw = rangeTitle({ name: "cut", from, to }, words);
  const name = raw.startsWith("“") && raw.endsWith("”") ? raw.slice(1, -1) : raw;
  return { from, to, name };
}

export type SoundGroupName = "Laughter" | "Applause" | "Crowd" | "Speech" | "Music" | (string & {});

const SOUND_GROUP_OF: Record<string, SoundGroupName> = {
  laughter: "Laughter",
  giggling: "Laughter",
  snicker: "Laughter",
  belly_laugh: "Laughter",
  chuckle_chortle: "Laughter",
  applause: "Applause",
  cheering: "Applause",
  clapping: "Applause",
  crowd: "Crowd",
  speech: "Speech",
  music: "Music",
};

/** Sound groups that only one kind of project has a use for (611); the rest show everywhere. ponytail: a table until the detector's labels carry kinds. */
const SOUND_GROUP_KINDS: Record<string, readonly ProjectKind[]> = { Laughter: ["show"] };

/** The groups a project of `kind` shows first, and the ones it keeps under "Other kinds"; outside a project (no kind) all are shown. */
export function soundGroupsFor<G extends { name: string }>(groups: readonly G[], kind: ProjectKind | undefined): { shown: G[]; other: G[] } {
  const suits = (g: G) => !kind || !SOUND_GROUP_KINDS[g.name] || SOUND_GROUP_KINDS[g.name]!.includes(kind);
  return { shown: groups.filter(suits), other: groups.filter((g) => !suits(g)) };
}

/** Folds the detector's sub-kinds into Laughter, Applause, Crowd, Speech, Music, or a capitalised name for any other label. */
export function soundGroups(labels: readonly string[]): { name: SoundGroupName; labels: string[] }[] {
  const groups = new Map<SoundGroupName, string[]>();
  for (const label of labels) {
    const key = SOUND_GROUP_OF[label.toLowerCase()] ?? (label.charAt(0).toUpperCase() + label.slice(1).replace(/_/g, " "));
    const had = groups.get(key);
    if (had) {
      if (!had.includes(label)) had.push(label);
    } else {
      groups.set(key, [label]);
    }
  }
  return [...groups].map(([name, list]) => ({ name, labels: list }));
}

/** Element-wise maximum of several curve bin arrays. */
export function mergeCurves(curves: readonly (readonly number[])[]): number[] {
  const nonEmpty = curves.filter((c) => c.length > 0);
  if (nonEmpty.length === 0) return [];
  const length = Math.max(...nonEmpty.map((c) => c.length));
  const out = new Array<number>(length).fill(0);
  for (const curve of nonEmpty) {
    for (let i = 0; i < curve.length; i++) {
      if (curve[i]! > out[i]!) out[i] = curve[i]!;
    }
  }
  return out;
}
