import { rm } from "node:fs/promises";
import type { CompositionDetail, CutMark, CutRecut, CutSource } from "@homestudio/contract/api";
import { leavesOf, placedLeaves, slotsOf } from "@homestudio/contract/scenes";
import { openComposition } from "@hyperframes/sdk";
import type { Store } from "../store";
import { placeStackSpan, planStackSpan, stackReach, stackReference, type StackTimeline, type SyncedClip } from "../cut-bits";
import { carryOverrides, overriddenWords } from "./anchors";
import type { Compositions } from "./compositions";
import { CompositionError, type CompositionFolders, r3, type ShotRecord } from "./record";
import { holderFile, sceneRel, syncHosts } from "./root";
import { timelineOf } from "./timeline";
import { prune, resum } from "./tree";

/**
 * A cut cut again from its source (gig-stress-test 330 R5, 332): its span moved, by seconds or an edge by words, sentences or
 * its own marks, and placed again as it was cut. A cut of a stack is placed as cut-bits places one (`placeStackSpan`): the
 * reference's sound, every camera scene in the span and every other sound there, each in sync at the cut's middle by the
 * stack's Sync offsets and drift, so picture and sound move together; a cut of a recording is its scene and its voice. What
 * the cut placed of its source goes (the scenes that play a recording, the sounds of one) and the rest stays where it was: its
 * name, a look's cards and the root's look, the captions' host with its settings (`data-reveal`, overrides), its formats and
 * its meta, `meta:source` saying the new span. One change, one Undo. The run that cut it is not told: its Review stands, and
 * a render of it reads as out of date as any render of an edited composition does.
 */

/** A sentence ends on a word ending so, as the narration reads one. */
const SENTENCE_END = /[.?!…]["'”’)\]]*$/;
/** What an end moved by words or sentences keeps after its last word: the cut's sound fades out over its last 0.4 s. */
const BREATH = 0.5;
const FRAME = 1 / 30;
const EPS = 0.001;

type Word = { start: number; end: number; text: string };
type Span = { from: number; to: number };

/** The span `request` asks for, from the cut's `now`, by the source's words and the cut's marks, each in the source's seconds. */
export function recutSpan(request: CutRecut, now: Span, words: readonly Word[], marks: readonly CutMark[]): Span {
  const asked = request as { from?: number; to?: number; edge?: string; by?: string; step?: number };
  if (asked.edge === undefined ? asked.by !== undefined || asked.step !== undefined : asked.by === undefined || asked.step === undefined || asked.from !== undefined || asked.to !== undefined)
    throw new CompositionError(400, "Move the cut by `from` and or `to`, or move one `edge` `by` a `step`: not both, and an edge with both its `by` and its `step`.");
  if (!("edge" in request)) {
    if (request.from === undefined && request.to === undefined) throw new CompositionError(400, "Say where the cut goes: `from` and or `to`, or an `edge` moved `by` a `step`.");
    return { from: request.from ?? now.from, to: request.to ?? now.to };
  }
  const { edge, by, step } = request;
  if (!Number.isInteger(step) || step === 0 || Math.abs(step) > 50) throw new CompositionError(400, "A `step` is a whole number from -50 to 50, not 0: earlier when negative.");
  const sorted = [...words].sort((a, b) => a.start - b.start);
  const atMarks = [...marks].map((m) => m.at).sort((a, b) => a - b);
  // Where an edge can be: a word's or a sentence's start or end, or a mark.
  const edges =
    by === "unit"
      ? atMarks
      : edge === "start"
        ? sorted.filter((w, i) => by === "word" || i === 0 || SENTENCE_END.test(sorted[i - 1]!.text)).map((w) => w.start)
        : sorted.filter((w, i) => by === "word" || i === sorted.length - 1 || SENTENCE_END.test(w.text)).map((w) => w.end);
  // The edge the cut is on now: its start; its end's last word (a breath, or a laugh's tail, after it), or its last mark (the tail kept).
  const anchor = edge === "start" ? now.from : by === "unit" ? (atMarks.filter((t) => t <= now.to + EPS).at(-1) ?? now.to) : (sorted.filter((w) => w.end <= now.to + EPS).at(-1)?.end ?? now.to);
  let at = anchor;
  for (let n = 0; n < Math.abs(step); n++) {
    const next = step < 0 ? edges.filter((t) => t < at - EPS).at(-1) : edges.find((t) => t > at + EPS);
    if (next === undefined) throw new CompositionError(409, `There's no ${by === "unit" ? "mark" : by} ${step < 0 ? "before" : "after"} ${r3(at)} s of the source to move the cut's ${edge} to.`);
    at = next;
  }
  if (edge === "start") return { from: r3(at), to: now.to };
  if (by === "unit") return { from: now.from, to: r3(at + (now.to - anchor)) };
  // A breath after the word, never into the next one.
  const after = sorted.find((w) => w.start > at + EPS)?.start ?? Infinity;
  return { from: now.from, to: r3(Math.min(at + BREATH, after)) };
}

/** The stack's reference and Sync's placement of its clips, from the run item that cut it (the stack it was given); none when no run did. */
export async function syncedOf(store: Pick<Store, "readJson">, source: Pick<CutSource, "source" | "run" | "item">): Promise<{ reference?: string; clips: SyncedClip[] }> {
  if (!source.run || !source.item || !/^[\w.-]+$/.test(source.run)) return { clips: [] };
  type Item = { id: string; inputs?: { composition?: { id?: string; data?: { recording?: unknown; clips?: unknown } } } };
  const run = await store.readJson<{ items?: Item[] }>(`workflow-runs/${source.run}.json`).catch(() => null);
  const given = run?.items?.find((i) => i.id === source.item)?.inputs?.composition;
  if (given?.id !== source.source) return { clips: [] };
  const clips = (Array.isArray(given.data?.clips) ? given.data.clips : []).filter((c): c is SyncedClip => typeof c?.recording === "string" && Number.isFinite(c.offset_s)).map((c) => ({ recording: c.recording, offset_s: c.offset_s, drift_ppm: Number.isFinite(c.drift_ppm) ? c.drift_ppm : 0 }));
  return { ...(typeof given.data?.recording === "string" ? { reference: given.data.recording } : {}), clips };
}

/**
 * What a cut placed of its source taken off, as one change, ready to be placed again: every top-level scene that plays a
 * recording (or holds one that does) with its host and files, and every sound clip of a recording. The rest stays: the scenes
 * before them (a look's title card), the sound tracks, the captions' host and its settings, an overlay's host (left for the
 * scene placed again in its slot). The scenes after them (a look's end card) are taken out of the record for now, so what is
 * placed goes on where the cut was, its sound under it (`putBack` puts them back). Answers those, what their hosts said, and
 * the second the span starts at.
 */
export function clearCut(io: CompositionFolders, name: string): Promise<{ after: ShotRecord[]; said: Record<string, Record<string, string>>; at: number }> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const plays = (s: ShotRecord) => leavesOf([s]).some((l) => !!l.scene.recording);
    const first = record.shots.findIndex(plays);
    const before = first < 0 ? record.shots : record.shots.slice(0, first);
    const after = first < 0 ? [] : record.shots.slice(first).filter((s) => !plays(s));
    const gone = new Set(slotsOf(record.shots.filter(plays)));
    const rels = await Promise.all([...gone].map((s) => sceneRel(io, name, s)));
    record.shots = before;
    const emptied = prune(record);
    resum(record);
    await io.writeRecord(name, record);
    const rel = io.rel(name, "index.html");
    const doc = await openComposition((await io.store.readText(rel)) ?? "");
    const said: Record<string, Record<string, string>> = {};
    for (const e of doc.getElements()) {
      const id = e.attributes["data-composition-id"] ?? "";
      if (after.some((s) => s.slot === id) && e.attributes["data-composition-src"]) said[id] = { ...e.attributes };
      if ((e.tag === "audio" && e.attributes["data-hs-recording"]) || (gone.has(id) && e.attributes["data-composition-src"])) doc.removeElement(e.id);
    }
    await io.store.writeText(rel, doc.serialize());
    for (const r of [...rels, ...emptied.map((s) => io.rel(name, holderFile(s)))]) await rm(io.store.path(r), { force: true });
    await io.edit(name, `Composition: ${name}, its cut taken off to be cut again`);
    return { after, said, at: r3(before.reduce((n, s) => n + s.seconds, 0)) };
  });
}

/** The scenes `clearCut` took out after the cut put back after it, their hosts saying what they said. */
function putBack(io: CompositionFolders, name: string, after: ShotRecord[], said: Record<string, Record<string, string>>): Promise<void> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    record.shots.push(...after);
    resum(record);
    await io.writeRecord(name, record);
    await syncHosts(io, name, record, said);
    await io.edit(name, `Composition: ${name}, ${after.map((s) => s.slot).join(", ")} after the cut again`);
  });
}

/** The cut `name` cut again from its source as `request` says (see the top of this file). */
export async function recut(io: CompositionFolders, compositions: Compositions, name: string, request: CutRecut): Promise<CompositionDetail> {
  const detail = await compositions.read(name);
  const cut = detail.cut;
  if (!cut) throw new CompositionError(409, `"${name}" isn't a cut: it names no source it was cut from (\`meta:source\`) to cut it again from.`);
  const library = compositions.library;
  if (!library) throw new CompositionError(409, "This engine has no library.");
  const { source } = cut;
  const marks = cut.unit?.marks ?? [];
  const wordsOf = async (rec: string, shift: number): Promise<Word[]> => ("edge" in request && request.by !== "unit" ? (await library.transcriptOf(rec)).words.map((w) => ({ text: w.text, start: w.start - shift, end: w.end - shift })) : []);
  let now: Span = { from: source.from, to: source.to };
  let span: Span;
  let place: (at: number) => Promise<unknown>;
  if (source.kind === "composition") {
    // A stack: its seconds are its reference's less `shift`; the span is planned on the reference's.
    const stack = await compositions.read(source.source).catch(() => null);
    if (!stack) throw new CompositionError(409, `"${name}" was cut from "${source.source}", which isn't there now.`);
    const tl = timelineOf(stack, await compositions.narration(source.source), await compositions.where(source.source)) as unknown as StackTimeline;
    const synced = await syncedOf(io.store, source);
    // The reference the run gave it, else the sound the cut plays on A1 that no scene of it plays (cut-bits put it there).
    const cameras = new Set(placedLeaves(detail.shotsInOrder).map((l) => l.recording));
    const reference = synced.reference ?? detail.audio.clips.find((k) => k.track === 1 && k.volume > 0 && k.recording && !cameras.has(k.recording))?.recording ?? stackReference(tl, source.source);
    const { shift } = stackReach(tl, source.source, reference);
    span = recutSpan(request, now, await wordsOf(reference, shift), marks);
    const plan = planStackSpan(tl, source.source, reference, synced.clips, { from: span.from + shift, to: span.to + shift });
    span = { from: r3(plan.from - shift), to: r3(plan.to - shift) };
    place = (at) =>
      placeStackSpan(
        { addRecording: (rec, s) => compositions.addRecording(name, rec, undefined, s), editClip: (id, change) => compositions.editAudioClip(name, id, change), editTrack: (n, change) => compositions.editAudioTrack(name, n, change) },
        plan,
        at,
      );
  } else {
    // A recording: the span it plays now is its scenes' (a hook trim starts it later than it was cut).
    const rec = source.source;
    const info = await library.read(rec);
    const played = placedLeaves(detail.shotsInOrder).filter((l) => l.recording === rec);
    if (played.length) now = { from: played[0]!.head, to: r3(played.at(-1)!.head + played.at(-1)!.seconds * played.at(-1)!.rate) };
    span = recutSpan(request, now, await wordsOf(rec, 0), marks);
    span = { from: r3(Math.max(0, span.from)), to: r3(Math.min(span.to, info.seconds ?? span.to)) };
    const called = played[0]?.slot;
    // Its voice goes on under its scene, at the end of what is before it.
    place = () => compositions.addRecording(name, rec, undefined, span, called);
  }
  if (!(span.to - span.from >= FRAME)) throw new CompositionError(400, `A cut runs from a second of its source to a later one: ${span.from} to ${span.to} s isn't one.`);
  if (Math.abs(span.from - now.from) < EPS && Math.abs(span.to - now.to) < EPS) return detail;

  const head = (await compositions.editHead(name))?.id ?? null;
  try {
    return await compositions.asOneChange(name, `cut again from ${span.from} to ${span.to} s of ${source.source}`, async () => {
      const words = await overriddenWords(io, name);
      const kept = await clearCut(io, name);
      await place(kept.at);
      if (kept.after.length) await putBack(io, name, kept.after, kept.said);
      // A sound the library has no words for (a lapel no prep heard) is heard now: its words placed are part of this change, not one Undo takes first.
      await io.transcribing;
      // The caption overrides on the old clips' words go with their words to the new clips (337).
      await carryOverrides(io, name, words);
      return compositions.setAbout(name, { meta: { ...detail.meta, source: JSON.stringify({ ...source, from: span.from, to: span.to }) } });
    });
  } catch (error) {
    // A placement that failed half way is taken back, so the cut is as it was.
    for (let n = 0; n < 100 && ((await compositions.editHead(name))?.id ?? null) !== head; n++) await compositions.undo(name).catch(() => undefined);
    throw error;
  }
}

/**
 * A head trim of a cut's scene (audit F2, 336 N1), a stack's or a recording's: its first scene's head moved is its span's start
 * moved by as much, so it is a recut and every clip, the voice too, moves with the picture, and `meta:source` says the new
 * start; a later scene's head would move the picture and not the sound, so it is refused. Null when the composition isn't a
 * cut or the scene isn't one it placed: the head is trimmed as any scene's is.
 */
export async function headAsRecut(io: CompositionFolders, compositions: Compositions, name: string, slot: string, head: number): Promise<CompositionDetail | null> {
  const detail = await compositions.read(name).catch(() => null);
  const cut = detail?.cut;
  if (!detail || !cut) return null;
  const own = cut.source.kind === "composition" ? (l: { recording?: string }) => !!l.recording : (l: { recording?: string }) => l.recording === cut.source.source;
  const played = placedLeaves(detail.shotsInOrder).filter(own);
  // A scene that holds scenes trims its first one's head.
  const leaf = played.find((l) => l.slot === slot || l.path?.includes(slot));
  if (!leaf) return null;
  if (leaf !== played[0]) throw new CompositionError(409, `${slot} is a later scene of a cut of "${cut.source.source}": its head moves the picture and not the sound. Move the cut's start with \`recut\` instead.`);
  if (!Number.isFinite(head) || head < 0) throw new CompositionError(400, "A scene's head is 0 or more seconds into its footage.");
  // A recording's scene plays it in its own seconds: its head is the span's start.
  return recut(io, compositions, name, { from: r3(cut.source.kind === "composition" ? cut.source.from + head - leaf.head : head) });
}
