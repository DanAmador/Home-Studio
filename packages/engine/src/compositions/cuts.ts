import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { madeByOfEdit } from "../made-by";
import * as z from "zod/v4";
import type { CompositionDetail, CompositionSummary, CutBringBack, CutRange, CutRangeAdd, CutRangeAnswer, CutRangeEdges, CutRangePromoted, CutRecut, CutFrame, CutRename, CutRestore, CutSplit, CutsFoldBack, CutState, CutTakeOut, CutUnit, MadeBy, RangeSetState, RenderJob, RenderRequest, SourceCut, SourceCuts, SourceDropped, SourceRange, WorkflowRun, WorkflowValues } from "@homestudio/contract/api";
import { QueryError } from "@homestudio/contract/tracks";
import { BrandError } from "../brands";
import { cutBits, placeStackSpan, planStackSpan, stackReach, stackReference, type CutBitsDeps, type StackTimeline } from "../cut-bits";
import { LibraryError, type Library } from "../library";
import type { ToolDeclaration } from "../operations";
import { listRenders, RenderRequestError } from "../renders";
import { StoreError, type Store } from "../store";
import { TrackError } from "../tracks/edits";
import { REJECTED } from "../workflows/conductor";
import { CompositionError, type Compositions } from "./compositions";
import { editing } from "./edits";
import { madeByNow as decisionMaker } from "../made-by";
import { answeredSince, bringBack, foldedRenders, joinNext, labelOf, listed, madeByNow, mark, moveEdges, newCutId, newRange, playedOf, pruneOut, rangeIn, setState, splitAt, takeOut, touch, wordsOfVoices } from "./ranges";
import { syncedOf } from "./recut";
import { r3 } from "./record";
import { CAROUSEL_SIZE } from "@homestudio/contract/carousel";
import type { EditEntry } from "./edits";
import { formatId } from "./project";
import { timelineOf } from "./timeline";
import { ONLY_A_PERSON } from "../parity";
import { replaceFile } from "../replace-file";

/**
 * A source's cuts (gig-stress-test 330 R2, 337): every composition whose `meta:source` names it (a composition, or a
 * recording's `<folder>/<file>`, its slash sent as %2F), by where it starts, with the source's kind and length; each cut's state
 * from its run's Review and its renders (any finished render of its current state makes it `rendered`, run or not; one older than
 * its last change is `stale`); and the units dropped by the items its cuts were fanned out of, each with its span in the source's
 * seconds. A dropped unit is restored as a new `proposed` cut that no run holds. Reads the compositions' meta, the run files in the store
 * and the renders folder; it never touches the conductor.
 */

export interface CutsDeps {
  compositions: Compositions;
  store: Store;
  rendersRoot: string;
  /** What `cut_bits` cuts a recording with. */
  bits: CutBitsDeps;
  /** Queues renders as `POST /api/renders` does (348: a range's render); none, and a range isn't rendered here. */
  render?: (request: RenderRequest) => Promise<RenderJob[]>;
  /** The render lane's jobs, live and ended: a range's renders still waiting, running or failed. */
  jobs?: () => RenderJob[];
  /** What Clean sound makes a cut's cleaned sound with (510): `Library` itself fits; none, and it is refused. */
  sound?: Pick<Library, "cleanSound" | "cutSound"> & Pick<CutBitsDeps["library"], "read">;
  /** What Better picture makes a recording's cleaned picture with (511): `Library` itself fits; none, and it is refused. */
  picture?: Pick<Library, "cleanPicture">;
  /** Told a person set the state of a range `run` made, on the range itself: that run's Review may wait on it. */
  decided?: (run: string, source: string, id: string, state: RangeSetState) => Promise<void>;
}

type Ref = { id: string; data?: Record<string, unknown> };
const RUN_ID = /^[\w.-]+$/;
const FINISHED = new Set(["done", "cached"]);
const TO_END = new Set(["planned", "queued", "running"]);
const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v : undefined);

const runOf = (store: Store, id: string): Promise<WorkflowRun | null> => (RUN_ID.test(id) ? store.readJson<WorkflowRun>(`workflow-runs/${id}.json`).catch(() => null) : Promise.resolve(null));
/** What a unit dropped is called in `meta:source`'s `dropped`: unit ids repeat from run to run. */
const droppedKey = (run: string, item: string, unit: string) => `${run}:${item}:${unit}`;

/** An edit that adds or takes away a format, by `formats.ts`'s labels (a carousel's format is its 4x5). */
const FORMAT_EDIT = /^(?:Composition: [^,]+, )?(?:(a carousel) too|in (\d+x\d+) too|no longer in (\d+x\d+))$/;
/** Whether an edit only added or took away a format other than `format` (null: the composition's own shape), its record alone: it changes nothing that format shows. */
export const otherFormat = (edit: Pick<EditEntry, "kind" | "label" | "files">, format: string | null): boolean => {
  const m = edit.kind === "edit" && edit.files.every((f) => f === "composition.json") ? FORMAT_EDIT.exec(edit.label) : null;
  return !!m && format !== (m[1] ? formatId(CAROUSEL_SIZE.width, CAROUSEL_SIZE.height) : (m[2] ?? m[3]));
};

/** An edit of a composition's meta alone (`setAbout`'s label): a cut's provenance, a project: nothing a render shows. */
const META_EDIT = /^(?:Composition: [^,]+, )?its meta$/;

/** The kind of a source: what its cuts say, else the store (a composition by that name), else its slash. */
const kindOf = (source: string, all: readonly CompositionSummary[], made: readonly CompositionSummary[]): SourceCuts["kind"] =>
  made[0]?.cut?.source.kind ?? (all.some((c) => c.name === source) ? "composition" : source.includes("/") ? "recording" : "composition");

/** A stack's timeline as a cut reads it. */
async function stackOf(compositions: Compositions, source: string): Promise<StackTimeline> {
  const stack = await compositions.read(source).catch(() => null);
  if (!stack) throw new CompositionError(409, `"${source}" isn't there now.`);
  return timelineOf(stack, await compositions.narration(source), await compositions.where(source)) as unknown as StackTimeline;
}

/**
 * How much later each recording plays in a range of a stack than the stack has it: Stack lays a camera or a room recorder at
 * the offset at its own middle, a set long out at its ends by its drift (55 ms at 31 ppm, 30 min from the middle), so a range
 * renders each clip by the offset at the range's middle, as a promoted cut places it (two-new-shows 437). None for a range no
 * run cut from a stack (no offsets to place by).
 */
export async function rangeShifts(deps: Pick<CutsDeps, "compositions" | "store">, source: string, range: Pick<CutRange, "madeBy">, played: { from: number; to: number }): Promise<Record<string, number> | undefined> {
  const synced = await syncedOf(deps.store, { source, run: range.madeBy.run, item: range.madeBy.item });
  if (!synced.clips.length) return undefined;
  const tl = await stackOf(deps.compositions, source);
  const reference = synced.reference ?? stackReference(tl, source);
  const { shift } = stackReach(tl, source, reference);
  const { shifts } = planStackSpan(tl, source, reference, synced.clips, { from: played.from + shift, to: played.to + shift });
  const moved = Object.entries(shifts).filter(([, d]) => Math.abs(d) >= 0.001);
  return moved.length ? Object.fromEntries(moved) : undefined;
}

export async function sourceCuts(deps: CutsDeps, source: string): Promise<SourceCuts> {
  const { compositions, store } = deps;
  const all = await compositions.list();
  const made = all.filter((c) => c.cut?.source.source === source);
  const kind = kindOf(source, all, made);
  const runs = new Map<string, WorkflowRun | null>();
  for (const id of new Set(made.flatMap((c) => c.cut!.source.run ?? []))) runs.set(id, await runOf(store, id));
  const dropped: SourceDropped[] = [];
  const read = new Set<string>();
  let stack: StackTimeline | null | undefined;
  const cuts: SourceCut[] = [];
  for (const c of made) {
    const { from, to, run: id, item, restored } = c.cut!.source;
    const run = id ? runs.get(id) : null;
    // The items of a node that take this cut on a port: its Review, its renders.
    const on = (node: string, port: string) => (run?.items ?? []).filter((i) => run!.nodes.find((n) => n.id === i.node)?.node === node && [i.inputs?.[port]].flat().some((v) => v?.id === c.name));
    const review = on("review", "composition")[0];
    // Its renders on disk (finished, still there) are the renders whatever made them; each is stale once the composition was edited after it
    // began, by an edit that changes what its format shows: another format added or taken away (the run's carousel adding its stills) doesn't (339).
    const log = await compositions.editLog(c.name).catch(() => []);
    const disk = (await listRenders(deps.rendersRoot, c.name)).filter((r) => r.file !== null || (r.files?.length ?? 0) > 0);
    const staled = (render: string | undefined) => {
      const r = disk.find((x) => x.id === render);
      return r && log.some((e) => Date.parse(r.startedAt) < Date.parse(e.at) && !otherFormat(e, r.format) && !META_EDIT.test(e.label)) ? ({ stale: true } as const) : {};
    };
    const items = on("render", "approved").flatMap((i) => {
      const done = [i.outputs?.render ?? []].flat();
      return done.length > 0 ? done.map((r) => ({ item: i.id, state: i.state, render: r.id, format: (r.data?.format as string | null | undefined) ?? null, ...staled(r.id) })) : [{ item: i.id, state: i.state }];
    });
    const outside = disk.filter((r) => !items.some((i) => "render" in i && i.render === r.id)).map((r) => ({ state: "done" as const, render: r.id, format: r.format, ...staled(r.id) }));
    const renders = [...items, ...outside];
    const rendered = renders.some((r) => FINISHED.has(r.state) && !("stale" in r));
    const state: CutState = review?.state === "skipped" && review.error?.startsWith(REJECTED) ? "rejected" : rendered ? "rendered" : review && FINISHED.has(review.state) ? "approved" : "proposed";
    // What the item it was fanned out of dropped, once per item.
    const parent = run?.items.find((i) => i.id === run.items.find((x) => x.id === item)?.parent);
    // Item ids repeat from run to run: an item is its run's (340).
    if (run && parent && !read.has(`${run.id}:${parent.id}`)) {
      read.add(`${run.id}:${parent.id}`);
      for (const d of [parent.outputs?.dropped ?? []].flat() as Ref[]) {
        const data = d.data ?? {};
        const recording = text(data.recording) ?? null;
        let span: { from: number | null; to: number | null } = { from: null, to: null };
        if (typeof data.from === "number" && typeof data.to === "number") {
          if (kind === "recording") {
            if (recording === null || recording === source) span = { from: data.from, to: data.to };
          } else if (recording !== null) {
            // A stack's seconds are its reference's less where it plays it from.
            stack ??= await stackOf(compositions, source).catch(() => null);
            const shift = stack ? (() => { try { return stackReach(stack, source, recording).shift; } catch { return null; } })() : null;
            if (shift !== null) span = { from: r3(data.from - shift), to: r3(data.to - shift) };
          }
        }
        dropped.push({ unit: d.id, reason: String(data.reason ?? ""), run: run.id, item: parent.id, title: text(data.title) ?? null, recording, ...span });
      }
    }
    // What made it (352): its log's first line. A cut whose meta:source names a run and whose first line says an agent made it is that run's item's (R6):
    // a run's call before 352 was logged as an agent's. One promoted by a person stays the person's.
    const first = log[0] ? madeByOfEdit(log[0]) : null;
    const madeBy = id && first?.by === "claude" ? { by: "run" as const, at: first?.at ?? log[0]?.at ?? "", run: id, ...(item ? { item } : {}), ...(first?.tool ? { tool: first.tool } : {}) } : first;
    cuts.push({ name: c.name, title: c.title, from, to, seconds: r3(to - from), unit: c.cut!.unit, state, ...(id ? { run: id } : {}), ...(item ? { item } : {}), ...(madeBy && madeBy.at ? { madeBy } : {}), ...(review ? { review: review.id } : {}), ...(restored ? { restored } : {}), renders });
  }
  for (const d of dropped) {
    const by = made.find((c) => c.cut?.source.dropped === droppedKey(d.run, d.item, d.unit));
    if (by) d.restored = by.name;
  }
  const length = kind === "composition" ? (all.find((c) => c.name === source)?.seconds ?? 0) : await compositions.library?.read(source).then((r) => r.seconds ?? 0, () => 0);
  // A composition's own cuts as ranges (348); the cut compositions above are the promoted ones.
  const ranges = kind === "composition" && all.some((c) => c.name === source) ? await rangesOf(deps, source, length ?? 0) : [];
  return { source, kind, seconds: length ?? 0, cuts: cuts.sort((a, b) => a.from - b.from || a.name.localeCompare(b.name)), ranges, dropped };
}

/** A source composition's ranges as the listing says them (`ranges.ts`), each a run's Review is parked on with that Review (349). */
async function rangesOf(deps: CutsDeps, source: string, seconds: number): Promise<SourceRange[]> {
  const kept = await deps.compositions.ranges(source);
  // A range folded back from a cut composition (350) has that composition's renders too, kept where they were.
  const folded = (await Promise.all(kept.map(async (r) => (r.foldedFrom ? foldedRenders(r, await listRenders(deps.rendersRoot, r.foldedFrom.composition)) : [])))).flat();
  const sourceJobs = (deps.jobs?.() ?? []).filter((j) => j.composition === source);
  const ranges = listed(kept, seconds, [...(await listRenders(deps.rendersRoot, source)), ...folded], sourceJobs);
  const runs = new Map<string, WorkflowRun | null>();
  for (const id of new Set(ranges.flatMap((r) => r.madeBy.run ?? []))) runs.set(id, await runOf(deps.store, id));
  return ranges.map((r) => {
    const run = r.madeBy.run ? runs.get(r.madeBy.run) : null;
    // Parked while other items of its run go on (a render): the run's file says each item's state.
    const review = run && run.state !== "cancelled" ? run.items.find((i) => i.state === "parked" && i.parked === "review" && [i.inputs?.cut].flat().some((v) => v?.kind === "cut" && v.id === r.id && v.data?.source === source)) : undefined;
    return { ...r, ...(review ? { review: { run: run!.id, item: review.id } } : {}), ...(run && runExports(run, source, r) ? { runExports: true as const } : {}) };
  });
}

/**
 * Whether `run` renders the cut by itself once it is kept, and that render is still to end: its render waits, runs or is still to be
 * planned, and nothing before it is stopped, bar the Review it is kept at. One kept already goes on only when the run takes that as its answer.
 */
export function runExports(run: WorkflowRun, source: string, range: SourceRange): boolean {
  if ((run.state !== "running" && run.state !== "parked") || range.state === "rejected") return false;
  const kind = new Map((run.nodes ?? []).map((n) => [n.id, n.node]));
  const holds = (v: WorkflowValues[string] | undefined) => !!v && !Array.isArray(v) && v.kind === "cut" && v.id === range.id && v.data?.source === source;
  // Its steps' keys: another one after a step that takes every cut at once and hands each on.
  const keys = new Set(run.items.filter((i) => holds(i.inputs?.cut) || holds(i.outputs?.cut)).map((i) => i.key));
  const chain = run.items.filter((i) => keys.has(i.key));
  if (chain.length === 0 || chain.some((i) => i.state === "parked" && i.parked !== "review")) return false;
  const renders = chain.filter((i) => kind.get(i.node) === "render");
  const coming = renders.length > 0 ? renders.some((i) => TO_END.has(i.state)) : [...kind.values()].includes("render") && !chain.some((i) => i.state === "failed" || i.state === "skipped") && run.items.some((i) => TO_END.has(i.state));
  // One exported before anyone kept it still waits for that yes.
  if (!coming || !range.approved) return coming && range.state === "proposed";
  return !chain.some((i) => i.state === "parked") && (answeredSince(range, run) === "approved" || chain.some((i) => kind.get(i.node) === "review" && FINISHED.has(i.state)));
}

type CutSound = { clean?: boolean; laughs?: number | "off"; room?: number; run?: string; item?: string; node?: string };

/**
 * The cleaned voice files a cut plays (510): for each voice of a recording it plays, that recording's cleaned sound (its prep's
 * `clean-sound` step, made once and cached) cut to the same seconds as the source's voice file, kept beside it in `audio/` under
 * a name of what it was cut from, so a second cut of the same source finds it there. Answers them by the source's `src`.
 */
async function cleanSounds(deps: CutsDeps, source: string, id: string, params: Record<string, unknown>): Promise<Record<string, string>> {
  if (!deps.sound) throw new CompositionError(409, "This engine can't clean a recording's sound.");
  const detail = await deps.compositions.read(source);
  const played = playedOf(rangeIn(await deps.compositions.ranges(source), id, source), detail.seconds);
  const voices = new Map<string, { recording: string; fileFrom: number; file: string }>();
  for (const c of detail.audio.clips) if (c.recording && c.start < played.to && c.start + c.duration > played.from) voices.set(c.src, { recording: c.recording, fileFrom: c.fileFrom ?? 0, file: c.file });
  if (voices.size === 0) throw new CompositionError(409, `The cut ${id} plays no voice of a recording to clean.`);
  const out: Record<string, string> = {};
  for (const [src, v] of voices) {
    const made = await deps.sound.cleanSound(v.recording, params);
    const seconds = detail.audio.files.find((f) => f.src === src)?.seconds ?? ((await deps.sound.read(v.recording)).seconds ?? 0) - v.fileFrom;
    const stem = v.file.replace(/\.[^.]*$/, "");
    const file = `${stem}.clean-${createHash("sha256").update(`${made.sha256}|${v.fileFrom}|${seconds}`).digest("hex").slice(0, 10)}.m4a`;
    const at = path.join(deps.compositions.folder(source), "audio", file);
    if (!existsSync(at)) {
      // Cut beside it under another name, then put in place, so a cut that stops halfway is never taken for one that's done.
      const part = path.join(path.dirname(at), `.${file}.${process.pid}.part.m4a`);
      try {
        await deps.sound.cutSound(made.file, part, v.fileFrom, seconds);
        await replaceFile(part, at);
      } finally {
        await rm(part, { force: true });
      }
    }
    out[src] = `audio/${file}`;
  }
  return out;
}

type CutPicture = { better?: boolean; grade?: boolean; run?: string; item?: string; node?: string };

/**
 * The cleaned pictures a cut's footage plays (511): for each recording a scene of it plays in the cut, that recording's cleaned
 * picture (its prep's `clean-picture` step, made once and cached), by `refs/library/…` beside the recording. By recording.
 * ponytail: a scene's own scenes (a group's) aren't looked into, as `writeRangeRoot` doesn't swap them.
 */
async function cleanPictures(deps: CutsDeps, source: string, id: string, params: Record<string, unknown>): Promise<Record<string, string>> {
  if (!deps.picture) throw new CompositionError(409, "This engine can't clean a recording's picture.");
  const detail = await deps.compositions.read(source);
  const played = playedOf(rangeIn(await deps.compositions.ranges(source), id, source), detail.seconds);
  const recordings = new Set(detail.shotsInOrder.flatMap((s) => (s.recording && s.start < played.to && s.start + s.seconds > played.from ? [s.recording] : [])));
  if (recordings.size === 0) throw new CompositionError(409, `The cut ${id} plays no footage of a recording to clean.`);
  const out: Record<string, string> = {};
  for (const rec of recordings) {
    const made = await deps.picture.cleanPicture(rec, params);
    // The runner writes it in the recording's library folder's `.meta/`, which `refs/library/` reaches for a linked recording too.
    out[rec] = `refs/library/${path.posix.dirname(rec)}/.meta/${path.basename(made.file)}`;
  }
  return out;
}

/** The brand kits a cut's look names (514); an engine without them refuses one. */
function brandsOf(deps: CutsDeps): NonNullable<CutBitsDeps["brands"]> {
  if (!deps.bits.brands) throw new CompositionError(409, "This engine has no brand kits.");
  return deps.bits.brands;
}

/** What a range's change answers: that range as it is now (null once removed) and every range of the source. */
async function answerOf(deps: CutsDeps, source: string, id: string): Promise<CutRangeAnswer> {
  const ranges = await rangesOf(deps, source, (await deps.compositions.read(source)).seconds);
  return { range: ranges.find((r) => r.id === id) ?? null, ranges };
}

const span = (r: { from: number; to: number }) => `${r3(r.from)}–${r3(r.to)} s`;

/** `<recording's file name>-<performer>-<unit id>` as a composition's name, as cut-bits' node names a short. */
const nameOf = (unit: Ref): string => {
  const performer = text(unit.data?.performer);
  const file = String(unit.data?.recording ?? "").split("/").pop()!.replace(/\.[^.]*$/, "");
  return [file, performer?.toLowerCase() === "unknown" ? undefined : performer, unit.id].filter((p) => p !== undefined).join("-").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
};

/** What a cut holds, from a unit's data: why, its marks, its score and group, as the step that picked it named them. */
const unitOf = (unit: Ref, convert: (t: number) => number): CutUnit => {
  const d = unit.data ?? {};
  const marks = (Array.isArray(d.marks) ? d.marks : []).filter((m): m is CutUnit["marks"][number] => typeof m?.name === "string" && Number.isFinite(m?.at));
  const reason = text(d.reason)?.slice(0, 500);
  const group = text(d.group);
  return { ...(reason !== undefined ? { reason } : {}), marks: marks.map((m) => ({ ...m, at: convert(m.at) })), ...(typeof d.score === "number" ? { score: d.score } : {}), ...(group !== undefined ? { group } : {}) };
};

/**
 * A unit a run dropped, cut as a kept one is (cut-bits: a recording's segment, or a stack's span as a recut places it), into a new
 * composition that no run holds: `meta:source` says `restored`, and which unit, and `meta:unit` what the step said of it (its
 * reason is why it was dropped). It is `proposed` on the board; approving it there is rendering it. The conductor is not touched.
 * Answers the new composition.
 */
export async function restoreCut(deps: CutsDeps, source: string, request: CutRestore): Promise<CompositionDetail> {
  const { compositions, store } = deps;
  const run = await runOf(store, request.run);
  const item = run?.items.find((i) => i.id === request.item);
  if (!run || !item) throw new CompositionError(404, `Run "${request.run}" has no item "${request.item}".`);
  const unit = ([item.outputs?.dropped ?? []].flat() as Ref[]).find((d) => d.id === request.unit);
  if (!unit) throw new CompositionError(404, `Item "${request.item}" of run "${request.run}" dropped no unit "${request.unit}".`);
  const { from, to } = unit.data ?? {};
  const recording = text(unit.data?.recording);
  if (typeof from !== "number" || typeof to !== "number" || !(to > from) || !recording) throw new CompositionError(409, `"${request.unit}" has no span of a recording to cut.`);
  const all = await compositions.list();
  const kind = kindOf(source, all, all.filter((c) => c.cut?.source.source === source));
  const key = droppedKey(request.run, request.item, request.unit);
  const again = all.find((c) => c.cut?.source.source === source && c.cut.source.dropped === key);
  if (again) throw new CompositionError(409, `"${request.unit}" is restored already, as "${again.name}".`);
  const taken = new Set(all.map((c) => c.name));
  const base = nameOf(unit);
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
  const mark = { restored: true as const, dropped: key };

  if (kind === "recording") {
    if (recording !== source) throw new CompositionError(400, `"${request.unit}" is of ${recording}, not ${source}.`);
    await cutBits(deps.bits, source, { name, segments: [unit.id], span: { from, to }, ...(text(unit.data?.track) ? { track: text(unit.data!.track) } : {}), source: mark, unit: unitOf(unit, (t) => t) });
    return compositions.read(name);
  }
  // A stack: the span of its reference, planned before anything is written, as cut-bits' node plans one.
  const tl = await stackOf(compositions, source);
  const kin = run.items.find((i) => (i.inputs?.composition as Ref | undefined)?.id === source)?.id;
  const synced = await syncedOf(store, { source, run: request.run, ...(kin ? { item: kin } : {}) });
  const plan = planStackSpan(tl, source, recording, synced.clips, { from, to });
  const own = (t: number) => r3(t - plan.shift);
  const meta = { source: JSON.stringify({ source, kind: "composition", from: own(plan.from), to: own(plan.to), ...mark }), unit: JSON.stringify(unitOf(unit, own)) };
  await compositions.create({ name, shots: [], width: tl.width, height: tl.height, meta, role: "copy" });
  try {
    await compositions.asOneChange(name, `cut ${request.unit} of ${source}, restored`, () =>
      placeStackSpan(
        { addRecording: (rec, span) => compositions.addRecording(name, rec, undefined, span), editClip: (id, change) => compositions.editAudioClip(name, id, change), editTrack: (n, change) => compositions.editAudioTrack(name, n, change) },
        plan,
      ),
    );
  } catch (error) {
    await compositions.remove(name).catch(() => undefined);
    throw error;
  }
  return compositions.read(name);
}

export interface CutsBackfill {
  /** False for a dry run: nothing was written. */
  apply: boolean;
  /** The cuts that lacked provenance and got it (or would), by the run item that cut them. */
  cuts: { name: string; source: string; from: number; to: number; run: string; item: string; reason?: string }[];
  /** The cuts a run made that stay without it, and why. */
  kept: { name: string; run: string; why: string }[];
}

/**
 * Gives the cuts made before provenance existed (f35f72c, ticket 331) their `meta:source` and `meta:unit` from the run that cut them
 * (gig-stress-test 342): each finished cut-bits item's bit (its span, reason, performer, group) and the composition it made, written as
 * cut-bits writes them now (a stack's span in the stack's seconds, a recording's in its own). A composition that has provenance, or is no
 * longer there, is left alone, so it can run twice. `apply` false lists what it would write. Each write is one meta edit (Undo takes it back).
 * ponytail: a composition is taken to be the item's by its name alone; one deleted and made again by hand under the same name is
 * given the old run's span.
 */
export async function backfillCuts(deps: CutsDeps, apply: boolean): Promise<CutsBackfill> {
  const { compositions, store } = deps;
  const there = new Map((await compositions.list()).map((c) => [c.name, c]));
  const stacks = new Map<string, StackTimeline | null>();
  const result: CutsBackfill = { apply, cuts: [], kept: [] };
  for (const file of (await store.list("workflow-runs")).filter((n) => n.endsWith(".json")).sort()) {
    const run = await store.readJson<WorkflowRun>(`workflow-runs/${file}`).catch(() => null);
    for (const item of run?.items ?? []) {
      if (run!.nodes.find((n) => n.id === item.node)?.node !== "cut-bits" || !FINISHED.has(item.state)) continue;
      const out = [item.outputs?.composition ?? []].flat()[0] as Ref | undefined;
      if (!out || !there.has(out.id) || there.get(out.id)!.cut) continue;
      const name = out.id;
      const bit = [item.inputs?.bit ?? []].flat()[0] as Ref | undefined;
      const stack = [item.inputs?.composition ?? []].flat()[0] as Ref | undefined;
      try {
        const span = stack ? out.data : bit?.data;
        const { from, to } = span ?? {};
        if (!bit || typeof from !== "number" || typeof to !== "number" || !(to > from)) throw new Error("its run item has no span");
        let shift = 0;
        if (stack) {
          const reference = text(stack.data?.recording);
          if (!stacks.has(stack.id)) stacks.set(stack.id, await stackOf(compositions, stack.id).catch(() => null));
          const tl = stacks.get(stack.id);
          if (!reference || !tl) throw new Error(`"${stack.id}" or its reference recording isn't there now`);
          shift = stackReach(tl, stack.id, reference).shift;
        }
        const own = (t: number) => r3(t - shift);
        const recording = text(bit.data?.recording);
        const source = stack ? stack.id : recording;
        if (!source) throw new Error("its bit names no recording");
        const unit = unitOf(bit, own);
        const hasUnit = unit.reason !== undefined || unit.marks.length > 0 || unit.score !== undefined || unit.group !== undefined;
        const provenance = { source, kind: stack ? "composition" : "recording", from: own(from), to: own(to), run: run!.id, item: item.id };
        if (apply) await compositions.setAbout(name, { meta: { ...(await compositions.read(name)).meta, source: JSON.stringify(provenance), ...(hasUnit ? { unit: JSON.stringify(unit) } : {}) } });
        there.delete(name);
        result.cuts.push({ name, source, from: provenance.from, to: provenance.to, run: run!.id, item: item.id, ...(unit.reason ? { reason: unit.reason } : {}) });
      } catch (error) {
        result.kept.push({ name, run: run!.id, why: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return result;
}

/**
 * Fold back (gig-stress-test 350): the cut compositions of a source (or of every source) made ranges of it again. Each one gets a
 * range on its source, unless a range is linked to it already (promoted to it, or named by its `meta:source.cut`): its span in the
 * source's seconds, why it was picked, its state (rejected, approved once its run's Review went on or it was rendered, else proposed),
 * named `<performer> · <bit title>` from the run item that cut it (else its title), made by that item. Then the range records
 * `foldedFrom` (the composition and the span it played) in place of `promoted`, and the composition goes to the store's trash as a
 * delete does; its renders stay where they are and are listed as the range's, and Exports keeps listing them under its run. One edit
 * of each source, which Undo takes back. A composition another holds as a scene isn't folded, nor one the person changed since it was
 * cut unless `edited` says so (`kept`, its range linked to it as promoted). Dry unless `apply`.
 * ponytail: a run's parked Review on a folded composition isn't dropped (a delete's `removed` hook): the owner's gig run is done.
 */
export async function foldBack(deps: CutsDeps, request: { source?: string; apply?: boolean; edited?: boolean }): Promise<CutsFoldBack> {
  const { compositions, store } = deps;
  const apply = request.apply === true;
  const all = await compositions.list();
  const there = new Set(all.map((c) => c.name));
  if (request.source !== undefined && !there.has(request.source)) throw new CompositionError(404, `There is no composition "${request.source}".`);
  const sources = [...new Set(all.flatMap((c) => (c.cut?.source.kind === "composition" && there.has(c.cut.source.source) ? [c.cut.source.source] : [])))]
    .filter((s) => request.source === undefined || s === request.source)
    .sort();
  const result: CutsFoldBack = { apply, ranges: [], folded: [], kept: [] };
  const runs = new Map<string, WorkflowRun | null>();
  for (const source of sources) {
    const listing = await sourceCuts(deps, source);
    const existing = await compositions.ranges(source);
    const sourceLog = await compositions.editLog(source).catch(() => [] as EditEntry[]);
    type Plan = { name: string; composition: string; linked?: string; range?: CutRange; fold: boolean; played: { from: number; to: number } };
    const plans: Plan[] = [];
    for (const c of listing.cuts) {
      const provenance = all.find((x) => x.name === c.name)!.cut!.source;
      const linked = existing.find((r) => r.promoted === c.name || r.foldedFrom?.composition === c.name || (provenance.cut !== undefined && r.id === provenance.cut));
      let range: CutRange | undefined;
      if (!linked) {
        if (c.run && !runs.has(c.run)) runs.set(c.run, await runOf(store, c.run));
        const run = c.run ? runs.get(c.run) : null;
        const bit = [run?.items.find((i) => i.id === c.item)?.inputs?.bit ?? []].flat()[0] as Ref | undefined;
        const performer = text(bit?.data?.performer);
        const title = text(bit?.data?.title);
        const name = (title ? [performer?.toLowerCase() === "unknown" ? undefined : performer, title].filter(Boolean).join(" · ") : c.title).slice(0, 200);
        const madeBy: MadeBy = c.run
          ? { by: "run", at: c.madeBy?.at ?? run?.startedAt ?? new Date().toISOString(), run: c.run, ...(c.item ? { item: c.item } : {}), ...(c.madeBy?.tool ? { tool: c.madeBy.tool } : {}), ...(run?.workflow ? { workflow: run.workflow } : {}) }
          : (c.madeBy ?? madeByNow({}));
        const state = c.state === "rejected" ? "rejected" : c.state === "proposed" ? "proposed" : "approved";
        try {
          range = { ...newRange({ name, from: c.from, to: c.to, ...(c.unit ? { unit: c.unit } : {}) }, listing.seconds, madeBy), state };
        } catch (error) {
          result.kept.push({ source, composition: c.name, why: error instanceof Error ? error.message : String(error) });
          continue;
        }
        result.ranges.push({ source, name, composition: c.name, from: range.from, to: range.to, state, ...(c.run ? { run: c.run } : {}), ...(c.item ? { item: c.item } : {}) });
      }
      const holders = await compositions.placesOf(c.name);
      // What the person changed on it since it was cut (a meta edit, its provenance, aside): it would be gone from view with it, so it
      // is folded only when asked (`edited`); its range is linked to it meanwhile.
      const log = await compositions.editLog(c.name).catch(() => [] as EditEntry[]);
      // Cut by then: its first line, or, promoted from a range (349), the source's promote edit, which follows the placing of its clips.
      const promotedAt = sourceLog.findLast((e) => e.label.endsWith(` promoted to ${c.name}`))?.at;
      const since = Date.parse(promotedAt ?? log[0]?.at ?? "");
      const changed = log.slice(1).filter((e) => Date.parse(e.at) > since && madeByOfEdit(e).by === "person" && !META_EDIT.test(e.label));
      const fold = holders.length === 0 && (changed.length === 0 || request.edited === true);
      if (holders.length > 0) result.kept.push({ source, composition: c.name, why: `${holders.map((h) => h.composition).join(", ")} hold${holders.length === 1 ? "s" : ""} it as a scene` });
      else if (!fold)
        result.kept.push({ source, composition: c.name, why: `changed by you since it was cut (${changed.length} edit${changed.length === 1 ? "" : "s"}: ${changed.map((e) => e.label).join("; ").slice(0, 300)}): fold it too with \`edited: true\`` });
      // Linked already and staying: nothing to change.
      if (linked && !fold) continue;
      const target = linked ?? range!;
      const played = linked ? playedOf(linked, listing.seconds) : { from: range!.from, to: range!.to };
      plans.push({ name: target.name, composition: c.name, ...(linked ? { linked: linked.id } : {}), ...(range ? { range } : {}), fold, played });
      if (fold) result.folded.push({ source, name: target.name, composition: c.name, renders: (await listRenders(deps.rendersRoot, c.name)).length, personEdits: changed.length });
    }
    if (!apply || plans.length === 0) continue;
    const added = plans.filter((p) => p.range).length;
    const folding = plans.filter((p) => p.fold);
    const label = [added ? `${added} cut${added === 1 ? "" : "s"} made ranges` : "", folding.length ? `${folding.length} folded back from ${folding.length === 1 ? "its composition" : "their compositions"}` : ""].filter(Boolean).join(", ");
    await compositions.changeRanges(source, `cuts: ${label}`, (ranges) => {
      for (const p of plans) {
        const r = p.range ?? rangeIn(ranges, p.linked!, source);
        if (p.range) ranges.push(p.range);
        if (p.fold) {
          r.foldedFrom = { composition: p.composition, from: p.played.from, to: p.played.to };
          delete r.promoted;
        } else r.promoted = p.composition;
      }
    });
    // Then off the list, into the trash: the ranges say where their renders are first, so a fold stopped half way is finished by running it again.
    for (const p of folding) await compositions.remove(p.composition, true);
  }
  return result;
}

/**
 * Promote (gig-stress-test 349, T14): a range made a composition of its own, on demand, by today's cut path: a new composition the
 * source's shape, the range's span of the source placed on it as a stack's cut is placed (`placeStackSpan`), each clip in sync by the
 * offsets of the run that marked it. It says what it was cut from (`meta:source`, with the range's id) and holds (`meta:unit`), and
 * the range says `promoted`: an edit of the source Undo takes back. The new composition stays when that is undone (nothing is lost);
 * it is still listed under the source as a cut of it. Named `as`, else after the range (`-2`, `-3`… when that is taken).
 */
export async function promoteRange(deps: CutsDeps, source: string, id: string, as?: string): Promise<CutRangePromoted> {
  const { compositions } = deps;
  const range = rangeIn(await compositions.ranges(source), id, source);
  if (range.promoted && (await compositions.read(range.promoted).then(() => true, () => false))) throw new CompositionError(409, `The cut "${range.name}" is the composition "${range.promoted}" already: open it there.`);
  const detail = await compositions.read(source);
  const tl = await stackOf(compositions, source);
  const synced = await syncedOf(deps.store, { source, run: range.madeBy.run, item: range.madeBy.item });
  const reference = synced.reference ?? stackReference(tl, source);
  const { shift } = stackReach(tl, source, reference);
  const played = playedOf(range, detail.seconds);
  const plan = planStackSpan(tl, source, reference, synced.clips, { from: played.from + shift, to: played.to + shift });
  const own = (t: number) => r3(t - plan.shift);
  const from = range.madeBy.by === "run" && range.madeBy.run ? { run: range.madeBy.run, ...(range.madeBy.item ? { item: range.madeBy.item } : {}) } : {};
  const meta = {
    source: JSON.stringify({ source, kind: "composition", from: own(plan.from), to: own(plan.to), ...from, cut: range.id }),
    ...(range.unit ? { unit: JSON.stringify(range.unit) } : {}),
  };
  const base = as ?? labelOf(range);
  let name = base;
  for (let n = 2; ; n++) {
    try {
      await compositions.create({ name, shots: [], width: detail.width, height: detail.height, title: range.name, meta, role: "copy" });
      break;
    } catch (error) {
      if (as !== undefined || n > 50 || !(error instanceof CompositionError && error.status === 409)) throw error;
      name = `${base}-${n}`;
    }
  }
  await placeStackSpan({ addRecording: (rec, s) => compositions.addRecording(name, rec, undefined, s), editClip: (clip, change) => compositions.editAudioClip(name, clip, change), editTrack: (n, change) => compositions.editAudioTrack(name, n, change) }, plan);
  await compositions.changeRanges(source, `cut "${range.name}" promoted to ${name}`, (ranges) => {
    const r = rangeIn(ranges, id, source);
    r.promoted = name;
  });
  return { ...(await answerOf(deps, source, id)), composition: name };
}

/** `GET /api/compositions/:name/cuts` and `POST …/cuts/restore`. */
export function registerCuts(app: FastifyInstance, deps: CutsDeps): void {
  const fail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof LibraryError || error instanceof TrackError || error instanceof CompositionError || error instanceof BrandError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message });
    if (error instanceof QueryError) return reply.code(400).send({ error: "bad_request", message: error.message });
    if (error instanceof RenderRequestError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : error.status === 507 ? "no_room" : "bad_request", message: error.message });
    if (error instanceof StoreError) return reply.code(409).send({ error: "conflict", message: error.message });
    throw error;
  };
  app.get<{ Params: { name: string } }>("/api/compositions/:name/cuts", { config: { tool: RANGE_TOOLS.list } }, async (req, reply): Promise<SourceCuts | FastifyReply> => {
    try {
      return await sourceCuts(deps, req.params.name);
    } catch (error) {
      return fail(reply, error);
    }
  });

  // A source's cuts as ranges of it (348): each change one edit of the source, which Undo takes back.
  type Ranged = { Params: { name: string; id: string } };
  const marks = { type: "array", maxItems: 100, items: { type: "object", required: ["name", "at"], additionalProperties: false, properties: { name: { type: "string", maxLength: 200 }, at: { type: "number" }, word: { type: "string" } } } } as const;
  const unit = { type: "object", additionalProperties: false, properties: { reason: { type: "string", maxLength: 2000 }, marks, score: { type: "number" }, group: { type: "string", maxLength: 200 } } } as const;
  const addBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      name: { type: "string", maxLength: 200 },
      from: { type: "number", minimum: 0 },
      to: { type: "number", minimum: 0 },
      fromPin: { type: "string", pattern: "^([^:]+:)?w[0-9]+$" },
      toPin: { type: "string", pattern: "^([^:]+:)?w[0-9]+$" },
      start: { type: "number", minimum: 0 },
      unit,
      formats: { type: "array", maxItems: 10, items: { type: "string", pattern: "^\\d+x\\d+$" } },
      run: { type: "string", minLength: 1 },
      item: { type: "string", minLength: 1 },
      node: { type: "string", minLength: 1 },
      workflow: { type: "string", minLength: 1 },
    },
  } as const;
  app.post<{ Params: { name: string }; Body: CutRangeAdd }>("/api/compositions/:name/cuts/ranges", { schema: { body: addBody }, config: { tool: RANGE_TOOLS.add } }, async (req, reply) => {
    try {
      const source = req.params.name;
      // Its edges by seconds of the show, or by the words it sits on (544): a pin is worked out through the show's clips.
      const pinned = await deps.compositions.pinnedSeconds(source, { ...(req.body.fromPin ? { fromPin: req.body.fromPin } : {}), ...(req.body.toPin ? { toPin: req.body.toPin } : {}) });
      const from = pinned.from ?? req.body.from;
      const to = pinned.to ?? req.body.to;
      if (from === undefined || to === undefined) throw new CompositionError(400, "A cut says where it runs: `from` and `to` in seconds, or `fromPin` and `toPin`, the words it starts and ends on.");
      const bare = (pin?: string) => (pin ? { pin: pin.slice(pin.lastIndexOf(":") + 1) } : {});
      const sourceDetail = await deps.compositions.read(source);
      const range = newRange({ ...req.body, from, to, fromPin: bare(req.body.fromPin).pin, toPin: bare(req.body.toPin).pin, ...(req.body.unit ? { unit: { ...req.body.unit, marks: req.body.unit.marks ?? [] } } : {}) }, sourceDetail.seconds, madeByNow(req.body));
      if (!range.look && sourceDetail.meta.brandFrom && sourceDetail.meta.brand && deps.bits.brands) {
        if (await deps.bits.brands.read(sourceDetail.meta.brand).then(() => true, () => false)) range.look = { brand: sourceDetail.meta.brand };
      }
      // A run of a workflow marks its cut in place of the ones its earlier runs marked that no one touched (349).
      const marking = !!(req.body.workflow && req.body.run && req.body.item);
      let label = "";
      const done = await deps.compositions.changeRanges(source, () => label, (ranges) => {
        if (!marking) {
          ranges.push(range);
          label = `cut "${range.name}" added, ${span(range)}`;
          return { replaced: [] as string[] };
        }
        const made = mark(ranges, range);
        const kept = made.kept ? ranges.find((r) => r.id === made.kept) : undefined;
        const gone = made.replaced.length ? `, ${made.replaced.length} untouched one${made.replaced.length === 1 ? "" : "s"} of an earlier run replaced` : "";
        label = kept ? `cut "${kept.name}" kept, touched since its run${gone}` : `cut "${range.name}" added, ${span(range)}${gone}`;
        return made;
      });
      const answer = await answerOf(deps, source, done.kept ?? range.id);
      return reply.code(201).send(marking ? { ...answer, replaced: done.replaced, ...(done.kept ? { kept: done.kept } : {}) } : answer);
    } catch (error) {
      return fail(reply, error);
    }
  });
  const edgesBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      from: { type: "number", minimum: 0 },
      to: { type: "number", minimum: 0 },
      fromPin: { type: "string", pattern: "^([^:]+:)?w[0-9]+$" },
      toPin: { type: "string", pattern: "^([^:]+:)?w[0-9]+$" },
      edge: { type: "string", enum: ["start", "end"] },
      by: { type: "string", enum: ["word", "sentence", "unit"] },
      step: { type: "integer", minimum: -50, maximum: 50 },
      start: { type: "number", minimum: 0 },
      run: { type: "string", minLength: 1 },
      item: { type: "string", minLength: 1 },
      node: { type: "string", minLength: 1 },
    },
  } as const;
  app.post<Ranged & { Body: CutRangeEdges }>("/api/compositions/:name/cuts/ranges/:id/edges", { schema: { body: edgesBody }, config: { tool: RANGE_TOOLS.edges } }, async (req, reply) => {
    try {
      const { name: source, id } = req.params;
      const { run, item, node, ...body } = req.body;
      const bareWord = (pin: string) => pin.slice(pin.lastIndexOf(":") + 1);
      const by = madeByNow({ run, item, node });
      // The moment it plays from (a hook), set alone (349): nothing else moves.
      if ("start" in body) {
        const start = body.start;
        let label = "";
        await deps.compositions.changeRanges(source, () => label, (ranges) => {
          const range = rangeIn(ranges, id, source);
          if (!(start >= range.from && start < range.to)) throw new CompositionError(400, `A cut's start is a moment inside it, from ${range.from} to ${range.to} s; ${start} s isn't.`);
          range.start = r3(start);
          touch(range, by);
          label = `cut "${range.name}" plays from ${range.start} s`;
        });
        return await answerOf(deps, source, id);
      }
      // Its edges by the words they sit on: the same as seconds of the show, worked out through its clips (544).
      if ("fromPin" in body || "toPin" in body) {
        const { fromPin, toPin } = body as { fromPin?: string; toPin?: string };
        const pinned = await deps.compositions.pinnedSeconds(source, { ...(fromPin ? { fromPin } : {}), ...(toPin ? { toPin } : {}) });
        const { from, to } = pinned;
        let label = "";
        await deps.compositions.changeRanges(source, () => label, async (ranges) => {
          const range = rangeIn(ranges, id, source);
          const old = { from: range.start ?? range.from, to: range.to };
          Object.assign(range, moveEdges(range, { ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) }, [], (await deps.compositions.read(source)).seconds));
          if (fromPin) range.fromPin = bareWord(fromPin);
          if (toPin) range.toPin = bareWord(toPin);
          if (range.start !== undefined && !(range.start >= range.from && range.start < range.to)) delete range.start;
          pruneOut(range);
          touch(range, by);
          await deps.compositions.refollow(source, range, old);
          label = `cut "${range.name}" now ${span(range)}`;
        });
        return await answerOf(deps, source, id);
      }
      const { seconds, audio } = await deps.compositions.read(source);
      const heard = new Set(audio.clips.filter((c) => c.volume > 0 && !audio.tracks.find((t) => t.n === c.track)?.hidden).map((c) => c.id));
      const words = "edge" in body && body.by !== "unit" ? wordsOfVoices((await deps.compositions.narration(source)).voices, heard) : [];
      if ("edge" in body && body.by !== "unit" && words.length === 0) throw new CompositionError(409, `"${source}" has no words to move a cut's edge by: none of its voices has a transcript yet.`);
      let label = "";
      await deps.compositions.changeRanges(source, () => label, async (ranges) => {
        const range = rangeIn(ranges, id, source);
        const old = { from: range.start ?? range.from, to: range.to };
        Object.assign(range, moveEdges(range, body as CutRecut, words, seconds));
        if (range.start !== undefined && !(range.start >= range.from && range.start < range.to)) delete range.start;
        pruneOut(range);
        touch(range, by);
        await deps.compositions.refollow(source, range, old);
        label = `cut "${range.name}" now ${span(range)}`;
      });
      return await answerOf(deps, source, id);
    } catch (error) {
      return fail(reply, error);
    }
  });
  const stateBody = { type: "object", required: ["state"], additionalProperties: false, properties: { state: { type: "string", enum: ["proposed", "approved", "rejected"] }, run: { type: "string", minLength: 1 }, item: { type: "string", minLength: 1 }, node: { type: "string", minLength: 1 } } } as const;
  app.put<Ranged & { Body: { state: RangeSetState; run?: string; item?: string; node?: string } }>("/api/compositions/:name/cuts/ranges/:id/state", { schema: { body: stateBody }, config: { tool: RANGE_TOOLS.state } }, async (req, reply) => {
    try {
      const { name: source, id } = req.params;
      const { state, ...at } = req.body;
      const by = madeByNow(at);
      const decision = decisionMaker();
      let label = "";
      const run = await deps.compositions.changeRanges(source, () => label, (ranges) => {
        const range = rangeIn(ranges, id, source);
        setState(range, state, decision);
        touch(range, by);
        label = `cut "${range.name}" ${state}`;
        return range.madeBy.run;
      });
      if (run && decision.by === "person") await deps.decided?.(run, source, id, state);
      return await answerOf(deps, source, id);
    } catch (error) {
      return fail(reply, error);
    }
  });
  app.delete<Ranged>("/api/compositions/:name/cuts/ranges/:id", { config: { tool: RANGE_TOOLS.remove } }, async (req, reply) => {
    try {
      const { name: source, id } = req.params;
      let label = "";
      await deps.compositions.changeRanges(source, () => label, (ranges) => {
        const range = rangeIn(ranges, id, source);
        ranges.splice(ranges.indexOf(range), 1);
        label = `cut "${range.name}" removed`;
      });
      return await answerOf(deps, source, id);
    } catch (error) {
      return fail(reply, error);
    }
  });
  const renderBody = {
    type: "object",
    additionalProperties: false,
    properties: { quality: { type: "string", enum: ["draft", "looks", "delivery"] }, formats: { type: "array", minItems: 1, maxItems: 8, items: { type: "string", pattern: "^\\d+x\\d+$" } }, languages: { type: "array", minItems: 1, maxItems: 16, items: { type: "string", maxLength: 35 } }, run: { type: "string", minLength: 1 }, full: { type: "boolean" } },
  } as const;
  app.post<Ranged & { Body: { quality?: RenderRequest["quality"]; formats?: string[]; languages?: string[]; run?: string; full?: boolean } | undefined }>("/api/compositions/:name/cuts/ranges/:id/render", { schema: { body: renderBody }, config: { tool: RANGE_TOOLS.render } }, async (req, reply) => {
    try {
      const { name: source, id } = req.params;
      if (!deps.render) throw new CompositionError(409, "This engine renders nothing.");
      const detail = await deps.compositions.read(source);
      const range = rangeIn(await deps.compositions.ranges(source), id, source);
      // The source's own shape, 9:16 when it has that (a take's stack is 9:16 already), unless the range says its formats.
      // A run asks for its formats (a carousel's 4x5 slides, 349).
      const formats = req.body?.formats ?? range.formats ?? [detail.formats.some((f) => f.id === "9x16") ? "9x16" : detail.formats[0]!.id];
      // The source's own captions render from the range's moment, in the range's look when it has one (514: render-range dresses its copy).
      const played = playedOf(range, detail.seconds);
      const shifts = await rangeShifts(deps, source, range, played);
      for (const file of Object.values(range.pictures ?? {})) if (!(await deps.compositions.resolveRef(file))) throw new CompositionError(409, `The cleaned picture ${file} isn't there now: run Better picture on the cut again.`);
      if (range.look) await brandsOf(deps).read(range.look.brand);
      const jobs = await deps.render({ composition: source, label: labelOf(range), range: { ...played, ...(range.out?.length ? { out: range.out } : {}), ...(shifts ? { shifts } : {}), ...(range.sounds ? { sounds: range.sounds } : {}), ...(range.pictures ? { pictures: range.pictures } : {}), ...(range.look ? { look: range.look } : {}) }, formats, cut: range.id, name: range.name, ...(req.body?.quality ? { quality: req.body.quality } : {}), ...(req.body?.languages ? { languages: req.body.languages } : {}), ...(req.body?.run ? { run: req.body.run } : {}), ...(req.body?.full ? { full: true } : {}), requestedBy: (editing.getStore()?.by ?? "studio") === "studio" ? "ui" : "agent" });
      return reply.code(202).send({ jobs, ...(await answerOf(deps, source, id)) });
    } catch (error) {
      return fail(reply, error);
    }
  });
  const soundBody = {
    type: "object",
    additionalProperties: false,
    properties: { clean: { type: "boolean" }, laughs: { anyOf: [{ type: "number", minimum: -30, maximum: 24 }, { const: "off" }] }, room: { type: "number", minimum: -60, maximum: 0 }, run: { type: "string", minLength: 1 }, item: { type: "string", minLength: 1 }, node: { type: "string", minLength: 1 } },
  } as const;
  app.post<Ranged & { Body: CutSound | undefined }>("/api/compositions/:name/cuts/ranges/:id/sound", { schema: { body: soundBody }, config: { tool: RANGE_TOOLS.sound } }, async (req, reply) => {
    try {
      const { name: source, id } = req.params;
      const { clean = true, laughs, room, run, item, node } = req.body ?? {};
      const sounds = clean ? await cleanSounds(deps, source, id, { ...(laughs !== undefined ? { laughs } : {}), ...(room !== undefined ? { room } : {}) }) : null;
      let label = "";
      await deps.compositions.changeRanges(source, () => label, (ranges) => {
        const range = rangeIn(ranges, id, source);
        if (sounds) range.sounds = sounds;
        else delete range.sounds;
        touch(range, madeByNow({ run, item, node }));
        label = `cut "${range.name}" plays ${sounds ? "the cleaned sound" : "the sound as recorded"}`;
      });
      return await answerOf(deps, source, id);
    } catch (error) {
      return fail(reply, error);
    }
  });
  const pictureBody = {
    type: "object",
    additionalProperties: false,
    properties: { better: { type: "boolean" }, grade: { type: "boolean" }, run: { type: "string", minLength: 1 }, item: { type: "string", minLength: 1 }, node: { type: "string", minLength: 1 } },
  } as const;
  app.post<Ranged & { Body: CutPicture | undefined }>("/api/compositions/:name/cuts/ranges/:id/picture", { schema: { body: pictureBody }, config: { tool: RANGE_TOOLS.picture } }, async (req, reply) => {
    try {
      const { name: source, id } = req.params;
      const { better = true, grade, run, item, node } = req.body ?? {};
      const pictures = better ? await cleanPictures(deps, source, id, grade !== undefined ? { grade } : {}) : null;
      let label = "";
      await deps.compositions.changeRanges(source, () => label, (ranges) => {
        const range = rangeIn(ranges, id, source);
        if (pictures) range.pictures = pictures;
        else delete range.pictures;
        touch(range, madeByNow({ run, item, node }));
        label = `cut "${range.name}" plays ${pictures ? "the better picture" : "the picture as recorded"}`;
      });
      return await answerOf(deps, source, id);
    } catch (error) {
      return fail(reply, error);
    }
  });
  const lookBody = {
    type: "object",
    required: ["brand"],
    additionalProperties: false,
    properties: { brand: { anyOf: [{ type: "string", minLength: 1, maxLength: 100 }, { type: "null" }] }, endSeconds: { type: "number", minimum: 0, maximum: 10 }, run: { type: "string", minLength: 1 }, item: { type: "string", minLength: 1 }, node: { type: "string", minLength: 1 } },
  } as const;
  app.post<Ranged & { Body: { brand: string | null; endSeconds?: number; run?: string; item?: string; node?: string } }>("/api/compositions/:name/cuts/ranges/:id/look", { schema: { body: lookBody }, config: { tool: RANGE_TOOLS.look } }, async (req, reply) => {
    try {
      const { name: source, id } = req.params;
      const { brand, endSeconds = 0, run, item, node } = req.body;
      if (endSeconds !== 0 && !(endSeconds >= 0.5)) throw new CompositionError(400, "endSeconds is 0 (no end card) or 0.5 to 10 seconds.");
      const kit = brand ? await brandsOf(deps).read(brand) : null;
      let label = "";
      await deps.compositions.changeRanges(source, () => label, (ranges) => {
        const range = rangeIn(ranges, id, source);
        if (kit) range.look = { brand: kit.id, ...(endSeconds > 0 ? { endSeconds } : {}) };
        else delete range.look;
        touch(range, madeByNow({ run, item, node }));
        label = kit ? `cut "${range.name}" in the look of ${kit.name}${endSeconds > 0 ? ` with its end card` : ""}` : `cut "${range.name}" without a look`;
      });
      return await answerOf(deps, source, id);
    } catch (error) {
      return fail(reply, error);
    }
  });
  const wordOrSecond = { anyOf: [{ type: "number", minimum: 0 }, { type: "string", pattern: "^([^:]+:)?w[0-9]+$" }] } as const;
  const runFields = { run: { type: "string", minLength: 1 }, item: { type: "string", minLength: 1 }, node: { type: "string", minLength: 1 } } as const;
  const outBody = { type: "object", required: ["from", "to"], additionalProperties: false, properties: { from: wordOrSecond, to: wordOrSecond, ...runFields } } as const;
  app.post<Ranged & { Body: CutTakeOut }>("/api/compositions/:name/cuts/ranges/:id/out", { schema: { body: outBody }, config: { tool: RANGE_TOOLS.out } }, async (req, reply) => {
    try {
      const { name: source, id } = req.params;
      const { from, to, run, item, node } = req.body;
      const pins = typeof from === "string" || typeof to === "string"
        ? await deps.compositions.pinnedSeconds(source, { ...(typeof from === "string" ? { fromPin: from } : {}), ...(typeof to === "string" ? { toPin: to } : {}) })
        : {};
      const spanFrom = typeof from === "number" ? from : pins.from!;
      const spanTo = typeof to === "number" ? to : pins.to!;
      let label = "";
      await deps.compositions.changeRanges(source, () => label, (ranges) => {
        const idx = ranges.indexOf(rangeIn(ranges, id, source));
        const updated = takeOut(ranges[idx]!, { from: spanFrom, to: spanTo });
        touch(updated, madeByNow({ run, item, node }));
        ranges[idx] = updated;
        label = `cut "${updated.name}" took out ${span({ from: spanFrom, to: spanTo })}`;
      });
      return await answerOf(deps, source, id);
    } catch (error) {
      return fail(reply, error);
    }
  });
  const backBody = { type: "object", additionalProperties: false, properties: { at: { type: "integer", minimum: 0 }, ...runFields } } as const;
  app.post<Ranged & { Body: CutBringBack | undefined }>("/api/compositions/:name/cuts/ranges/:id/back", { schema: { body: backBody }, config: { tool: RANGE_TOOLS.back } }, async (req, reply) => {
    try {
      const { name: source, id } = req.params;
      const { at, run, item, node } = req.body ?? {};
      let label = "";
      await deps.compositions.changeRanges(source, () => label, (ranges) => {
        const idx = ranges.indexOf(rangeIn(ranges, id, source));
        const updated = bringBack(ranges[idx]!, at);
        touch(updated, madeByNow({ run, item, node }));
        ranges[idx] = updated;
        label = at !== undefined ? `cut "${updated.name}" brought back stretch ${at}` : `cut "${updated.name}" brought taken-out words back`;
      });
      return await answerOf(deps, source, id);
    } catch (error) {
      return fail(reply, error);
    }
  });
  const splitBody = { type: "object", required: ["at"], additionalProperties: false, properties: { at: wordOrSecond, ...runFields } } as const;
  app.post<Ranged & { Body: CutSplit }>("/api/compositions/:name/cuts/ranges/:id/split", { schema: { body: splitBody }, config: { tool: RANGE_TOOLS.split } }, async (req, reply) => {
    try {
      const { name: source, id } = req.params;
      const { at, run, item, node } = req.body;
      const t = typeof at === "number" ? at : (await deps.compositions.pinnedSeconds(source, { fromPin: at })).from!;
      let label = "";
      await deps.compositions.changeRanges(source, () => label, (ranges) => {
        const idx = ranges.indexOf(rangeIn(ranges, id, source));
        const [left, right] = splitAt(ranges[idx]!, t, newCutId(ranges));
        const by = madeByNow({ run, item, node });
        touch(left, by);
        touch(right, by);
        ranges.splice(idx, 1, left, right);
        label = `cut "${left.name}" split at ${r3(t)} s`;
      });
      return await answerOf(deps, source, id);
    } catch (error) {
      return fail(reply, error);
    }
  });
  // The small changes a review makes by hand (790): what the cut is called, and its framing a little left or right.
  const nameBody = { type: "object", required: ["name"], additionalProperties: false, properties: { name: { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" }, ...runFields } } as const;
  app.put<Ranged & { Body: CutRename }>("/api/compositions/:name/cuts/ranges/:id/name", { schema: { body: nameBody }, config: { tool: RANGE_TOOLS.rename } }, async (req, reply) => {
    try {
      const { name: source, id } = req.params;
      const { name, ...at } = req.body;
      let label = "";
      await deps.compositions.changeRanges(source, () => label, (ranges) => {
        const range = rangeIn(ranges, id, source);
        const was = range.name;
        range.name = name.replace(/\s+/g, " ").trim();
        touch(range, madeByNow(at));
        label = `cut "${was}" renamed to "${range.name}"`;
      });
      return await answerOf(deps, source, id);
    } catch (error) {
      return fail(reply, error);
    }
  });
  const frameBody = { type: "object", required: ["by"], additionalProperties: false, properties: { by: { type: "number", minimum: -1, maximum: 1 }, ...runFields } } as const;
  app.post<Ranged & { Body: CutFrame }>("/api/compositions/:name/cuts/ranges/:id/frame", { schema: { body: frameBody }, config: { tool: RANGE_TOOLS.frame } }, async (req, reply) => {
    try {
      const { name: source, id } = req.params;
      const { by, ...at } = req.body;
      let label = "";
      await deps.compositions.changeRanges(source, () => label, async (ranges) => {
        const range = rangeIn(ranges, id, source);
        if (!(await deps.compositions.shiftFraming(source, { from: range.start ?? range.from, to: range.to }, by))) throw new CompositionError(409, `The picture of "${range.name}" can't go further ${by < 0 ? "left" : "right"}.`);
        range.framed = r3((range.framed ?? 0) + by);
        if (range.framed === 0) delete range.framed;
        touch(range, madeByNow(at));
        label = `cut "${range.name}" framed further ${by < 0 ? "left" : "right"}`;
      });
      return await answerOf(deps, source, id);
    } catch (error) {
      return fail(reply, error);
    }
  });
  const joinBody = { type: "object", additionalProperties: false, properties: runFields } as const;
  app.post<Ranged & { Body: { run?: string; item?: string; node?: string } | undefined }>("/api/compositions/:name/cuts/ranges/:id/join", { schema: { body: joinBody }, config: { tool: RANGE_TOOLS.join } }, async (req, reply) => {
    try {
      const { name: source, id } = req.params;
      const { run, item, node } = req.body ?? {};
      let label = "";
      await deps.compositions.changeRanges(source, () => label, (ranges) => {
        ranges.sort((a, b) => a.from - b.from || a.to - b.to);
        const idx = ranges.indexOf(rangeIn(ranges, id, source));
        const next = ranges[idx + 1];
        if (!next) throw new CompositionError(409, `There's no cut after "${ranges[idx]!.name}" to join it with.`);
        const merged = joinNext(ranges[idx]!, next);
        touch(merged, madeByNow({ run, item, node }));
        ranges.splice(idx, 2, merged);
        label = `cut "${merged.name}" joined with "${next.name}"`;
      });
      return await answerOf(deps, source, id);
    } catch (error) {
      return fail(reply, error);
    }
  });
  const promoteBody = { type: "object", additionalProperties: false, properties: { as: { type: "string", pattern: "^[a-z0-9]+(-[a-z0-9]+)*$", maxLength: 100 } } } as const;
  app.post<Ranged & { Body: { as?: string } | undefined }>("/api/compositions/:name/cuts/ranges/:id/promote", { schema: { body: promoteBody }, config: { tool: RANGE_TOOLS.promote } }, async (req, reply) => {
    try {
      return reply.code(201).send(await promoteRange(deps, req.params.name, req.params.id, req.body?.as));
    } catch (error) {
      return fail(reply, error);
    }
  });
  // Dry unless `apply` is true.
  app.post<{ Body: { apply?: boolean } }>("/api/cuts/backfill", { schema: { body: { type: "object", additionalProperties: false, properties: { apply: { type: "boolean" } } } } }, async (req, reply) => {
    try {
      return await backfillCuts(deps, req.body?.apply === true);
    } catch (error) {
      return fail(reply, error);
    }
  });
  app.post<{ Body: { source?: string; apply?: boolean; edited?: boolean } | undefined }>(
    "/api/cuts/fold-back",
    { schema: { body: { type: "object", additionalProperties: false, properties: { source: { type: "string", minLength: 1 }, apply: { type: "boolean" }, edited: { type: "boolean" } } } }, config: { tool: FOLD_BACK_TOOL } },
    async (req, reply) => {
      try {
        return await foldBack(deps, req.body ?? {});
      } catch (error) {
        return fail(reply, error);
      }
    },
  );
  app.post<{ Params: { name: string }; Body: CutRestore }>(
    "/api/compositions/:name/cuts/restore",
    {
      schema: { body: { type: "object", required: ["run", "item", "unit"], additionalProperties: false, properties: { run: { type: "string", minLength: 1 }, item: { type: "string", minLength: 1 }, unit: { type: "string", minLength: 1 } } } },
      // 352: the board's "Bring back" of a dropped unit.
      config: { tool: { name: "restore_cut", set: "cut", undo: false, title: "Bring back a dropped unit", description: "Makes a cut of the source from a unit a run's picking step dropped (its `run`, `item` and `unit`, from `cuts`' `dropped`), as the Cuts board's Bring back does: no run holds it, so approving it is rendering it. Answers the cut.", args: { run: "The run that dropped it.", item: "The item that dropped it.", unit: "The unit's id." } } },
    },
    async (req, reply) => {
      try {
        return reply.code(201).send(await restoreCut(deps, req.params.name, req.body));
      } catch (error) {
        return fail(reply, error);
      }
    },
  );
}

const sourceArg = z.string().describe("The source composition's name, from `composition` without a name: a take's stack, or any composition cut into parts.");
const idArg = z.string().describe("The cut's id, from `cuts`' `ranges`.");
const MADE = "Answers the range (its `madeBy` says what made it: a person, Claude by a tool, or a run's item) and every range of the source.";
const UNDONE = "One change of the source, which Undo takes back.";

/** `POST /api/cuts/fold-back` as a tool (350). */
const FOLD_BACK_TOOL: ToolDeclaration = {
  name: "fold_back_cuts", set: "cut",
  title: "Fold cut compositions back into ranges",
  description:
    "Destructive when `apply` is true: makes the cut compositions of a source (every source when `source` is left out) ranges of it again, each named, spanned, explained and stated as its cut was and made by the run item that cut it, " +
    "then moves each composition a range was promoted to into the store's trash; its renders stay, listed as the range's and in Exports. A composition another holds as a scene stays, and so does one the owner changed since it was cut unless `edited` is true (ask him first). " +
    "Without `apply` it changes nothing and answers what it would do: `ranges` added, `folded` compositions (with their renders and the person's edits each has), `kept`. One change per source, which Undo takes back (the trashed compositions come back from the trash by hand).",
  effect: "destroy",
  args: { source: "The source composition's name; every source with cut compositions when left out.", apply: "true to do it; a dry run when left out.", edited: "true to fold the compositions the owner changed since they were cut too (his changes go to the trash with them)." },
};

/** The ranges' routes as MCP tools (348): what the studio's Cuts lane does, Claude does by these. */
const RANGE_TOOLS = {
  list: {
    name: "cuts", set: "cut",
    title: "A source's cuts",
    description:
      "A source's cuts: `ranges`, its cuts as named ranges of it (each with its edges in the source's seconds, why it was picked, its state, what made it and its renders), " +
      "`cuts`, the cuts promoted to compositions of their own (`meta:source` names the source), and `dropped`, the units a run left out.",
    effect: "read",
    args: { name: "The source composition's name (or a library recording's `<folder>/<file>`)." },
  },
  add: {
    name: "add_cut", set: "cut",
    title: "Add a cut to a source",
    description: `Marks a range of a source composition as a cut, \`proposed\`: \`from\` and \`to\` in the source's seconds, a \`title\` (\`Cut at m:ss\` when left out), and why it was picked (\`unit\`). Nothing is cut or copied: a cut is a range of its source until it is promoted. ${MADE} ${UNDONE}`,
    input: {
      name: sourceArg,
      title: z.string().max(200).optional().describe("What the cut is called."),
      from: z.number().min(0).describe("Where it starts, in the source's seconds."),
      to: z.number().min(0).describe("Where it ends, in the source's seconds."),
      start: z.number().min(0).optional().describe("A later moment it plays from (the hook), inside it."),
      unit: z
        .object({ reason: z.string().max(2000).optional(), marks: z.array(z.object({ name: z.string(), at: z.number(), word: z.string().optional() })).max(100).optional(), score: z.number().optional(), group: z.string().max(200).optional() })
        .optional()
        .describe("Why it was picked, its marks in the source's seconds, its score and group."),
    },
    request: (args: Record<string, unknown>) => {
      const { name, title, ...body } = args;
      return { params: { name }, body: { ...body, ...(title !== undefined ? { name: title } : {}) } };
    },
  },
  edges: {
    name: "edit_cut_edges", set: "cut",
    title: "Move a cut's edges",
    description:
      "Moves a range cut's edges on its source: `from` and or `to` in the source's seconds, or `edge` (`start`, `end`) `by` a `word` or `sentence` of the source's words, or a `unit` (its own marks), `step` times, earlier when negative. " +
      "Or `start` alone: the moment inside it that it plays and renders from (the hook). " +
      `Nothing is placed again: the cut is its edges, and a render of it reads as out of date. Refused (409) when there's no word, sentence or mark that way. ${MADE} ${UNDONE}`,
    input: {
      name: sourceArg,
      id: idArg,
      from: z.number().min(0).optional().describe("Where it starts, in the source's seconds."),
      to: z.number().min(0).optional().describe("Where it ends, in the source's seconds."),
      edge: z.enum(["start", "end"]).optional().describe("The edge to move, instead of `from` and `to`."),
      by: z.enum(["word", "sentence", "unit"]).optional().describe("What the edge moves by."),
      step: z.number().int().min(-50).max(50).optional().describe("How many, earlier when negative."),
      start: z.number().min(0).optional().describe("Alone, instead of moving an edge: the moment inside it that it plays from (the hook), in the source's seconds."),
    },
  },
  state: {
    name: "set_cut_state", set: "cut",
    title: "Mark a cut approved or rejected",
    description: `Marks a cut \`proposed\`, \`approved\` or \`rejected\`. ${ONLY_A_PERSON}: it still waits for them. (Rendered and stale are read from its renders.) ${MADE} ${UNDONE}`,
    args: { id: "The cut's id, from `cuts`' `ranges`.", state: "proposed, approved or rejected." },
    // A workflow's item says what set it; nobody else does.
    omit: ["run", "item", "node"],
  },
  remove: {
    name: "remove_cut", set: "cut",
    title: "Remove a cut",
    description: `Destructive: takes a range cut off its source. Its renders stay in Exports. ${MADE} ${UNDONE}`,
    effect: "destroy",
    args: { id: "The cut's id, from `cuts`' `ranges`." },
  },
  out: {
    name: "take_out_words", set: "cut",
    title: "Take words out inside a cut",
    description:
      `Takes a stretch of words out inside one cut alone (\`from\` to \`to\`, each a word id \`w<n>\` or a show second), without changing the show: playback, captions and export skip it, and it can be brought back later. Refuses a stretch touching the cut's \`from\` or \`to\` (move its edge instead). ${MADE} ${UNDONE}`,
    args: {
      id: "The cut's id, from `cuts`' `ranges`.",
      from: "Where the taken-out stretch starts: a word id (`w<n>`) or a show second.",
      to: "Where it ends: a word id (`w<n>`) or a show second.",
    },
    omit: ["run", "item", "node"],
  },
  back: {
    name: "bring_back_words", set: "cut",
    title: "Bring taken-out words back",
    description: `Brings back words taken out inside a cut: the stretch at index \`at\` in its \`out\` list, or all of them when \`at\` is left out. ${MADE} ${UNDONE}`,
    args: {
      id: "The cut's id, from `cuts`' `ranges`.",
      at: "Index (0-based) in the cut's `out` list to bring back; leave out to bring every stretch back.",
    },
    omit: ["run", "item", "node"],
  },
  split: {
    name: "split_cut", set: "cut",
    title: "Split a cut into two",
    description: `Splits one cut into two cuts at \`at\` (a word id \`w<n>\` or a show second): the left keeps its id, the right gets a new id, \` (2)\` on its name, and copies of its look, formats, sounds, pictures, camera follow and unit. ${MADE} ${UNDONE}`,
    args: {
      id: "The cut's id, from `cuts`' `ranges`.",
      at: "Where to split: a word id (`w<n>`) or a show second.",
    },
    omit: ["run", "item", "node"],
  },
  rename: {
    name: "rename_cut", set: "cut",
    title: "Rename a cut",
    description: `Gives a range cut another name (\`title\`), which its file is called when it's exported. ${MADE} ${UNDONE}`,
    input: { name: sourceArg, id: idArg, title: z.string().min(1).max(200).describe("What the cut is called.") },
    request: ({ name, id, title }: Record<string, unknown>) => ({ params: { name, id }, body: { name: title } }),
  },
  frame: {
    name: "frame_cut", set: "cut",
    title: "Frame a cut left or right",
    description: `Moves the picture a range cut shows further left (\`by\` under 0) or right, as a share of the filmed picture's width (0.05 is a nudge), over the cut alone: its zoom and who it follows stay. Refused (409) when there's no more picture that way. ${MADE} ${UNDONE}`,
    args: { id: "The cut's id, from `cuts`' `ranges`.", by: "How far, a share of the picture's width: under 0 is left." },
    omit: ["run", "item", "node"],
  },
  join: {
    name: "join_cuts", set: "cut",
    title: "Join a cut with the next one",
    description: `Joins a cut with the next cut by time: extends it to the next cut's end, puts any gap between them into its \`out\` stretches, and removes the next cut. ${MADE} ${UNDONE}`,
    args: { id: "The cut's id, from `cuts`' `ranges`." },
    omit: ["run", "item", "node"],
  },
  promote: {
    name: "promote_cut", set: "cut", undo: false,
    title: "Make a cut a composition",
    description:
      "Makes a range cut a composition of its own, for editing it deeply (cut words, add scenes, music) or using it in another composition: its span of the source placed on a new composition in the source's shape, every camera and lapel in sync, named after the cut (`as` names it). " +
      "The new composition says what it was cut from, and the cut says `promoted`: one change of the source, which Undo takes back (the composition stays). Refused (409) for a cut promoted already. Answers the new composition's name and the cut.",
    args: { id: "The cut's id, from `cuts`' `ranges`.", as: "The new composition's name: lowercase letters, digits and single dashes. After the cut's name when left out." },
  },
  sound: {
    name: "clean_sound", set: "cut",
    title: "Clean a cut's sound",
    description:
      "Points a range cut's render at its recording's cleaned sound (510): the voice split out by DPDFNet and made clearer, the room (the recording less the voice, in its stereo, no low end) quiet under the talk and riding up with each laugh, eased in and out; a render brings it to −14 LUFS. " +
      "The cleaned sound is made once a recording (its prep's `clean-sound` step, about 7 s a minute of sound the first time, cached after) and cut to the cut's voice file. `clean: false` puts the cut back on the sound as recorded. " +
      `${MADE} ${UNDONE}`,
    input: {
      name: sourceArg,
      id: idArg,
      clean: z.boolean().optional().describe("False plays the sound as recorded again; true (the default) the cleaned sound."),
      laughs: z.union([z.number().min(-30).max(24), z.literal("off")]).optional().describe("The room's level at a full laugh, dB (10 unless said); off holds it at `room` all through."),
      room: z.number().min(-60).max(0).optional().describe("The room's level with no laugh, dB (−12 unless said)."),
    },
  },
  picture: {
    name: "better_picture", set: "cut",
    title: "Make a cut's picture better",
    description:
      "Points a range cut's render at its recording's cleaned picture (511): less noise in the shadows (ffmpeg's hqdn3d, the same frames and size) and a light lift for a dim room (HyperFrames' night-lift grade at 0.6, a touch cooler, baked in as a LUT), so a render costs no more than today's. " +
      "The cleaned picture is made once a recording (its prep's `clean-picture` step, about 55 s a minute of 4K the first time, cached after). `better: false` puts the cut back on the picture as recorded; `grade: false` plays a cleaned picture with no lift (made once more for the recording). " +
      `${MADE} ${UNDONE}`,
    input: {
      name: sourceArg,
      id: idArg,
      better: z.boolean().optional().describe("False plays the picture as recorded again; true (the default) the cleaned one."),
      grade: z.boolean().optional().describe("False plays the cleaned picture with no lift; true (the default) with it."),
    },
  },
  look: {
    name: "set_cut_look", set: "cut",
    title: "Dress a cut in a brand's look",
    description:
      "Dresses a range cut in a brand kit's look (`brands` lists them) when it renders, with nothing copied into its source (the whole show keeps its own look): its captions in the brand's style (its display font in capitals, its text colour, the word being said lit in its title colour). " +
      "No title card and no tag. With `endSeconds` the brand's end card (its own, else the stock one) plays after the cut's end for that long, and the voice and the captions end at the cut's end; without it, no end card and the render is the cut alone. " +
      `\`brand: null\` takes the look off. A render made before reads as out of date. ${MADE} ${UNDONE}`,
    args: { id: "The cut's id, from `cuts`' `ranges`.", brand: "The brand kit's id, from `brands`; null takes the look off.", endSeconds: "How long the brand's end card plays after the cut, 0.5 to 10 s; 0 or left out, no end card." },
    omit: ["run", "item", "node"],
  },
  render: {
    name: "render_cut", set: "cut", undo: false,
    title: "Render a cut",
    description:
      "Renders a range cut straight from its source, in the source's own shape (9:16 when it has it) or the cut's `formats`, labelled with its name: its captions play from its moment, in the cut's look when it has one (`set_cut_look`: the brand's caption style, and its end card when asked), else as the source has them. " +
      "Answers the render jobs and the range, its `renders` listing them; Exports lists each under the source.",
    openWorld: true,
    args: { id: "The cut's id, from `cuts`' `ranges`.", quality: "draft, looks (the default) or delivery.", formats: "Format ids of the source, from `composition`'s formats; the cut's own (9x16 when the source has it) when left out.", languages: "The source's languages to render it in, one render per format and language; every one when left out.", full: "true to render at the source's own size (4K for a 2160x3840 one), only when the owner asks for it; 1080p short edge when left out." },
    omit: ["run"],
  },
} satisfies Record<string, ToolDeclaration>;
