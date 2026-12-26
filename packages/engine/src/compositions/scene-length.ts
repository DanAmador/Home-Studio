import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CompositionDetail, DataColumn, SceneData } from "@homestudio/contract/api";
import { findScene, isHolding } from "@homestudio/contract/scenes";
import { openComposition } from "@hyperframes/sdk";
import { footageTag } from "../refs";
import { columnsOf, shotFile } from "../shots";
import { dropOwnWordPins } from "./anchors";
import { adoptIfNeeded, followClipsIn, makeRoomIn, recordSpans, sceneSpansOf, soundFirst, soundPerSceneIn } from "./audio";
import { endingWith, reachSoundIn, type VoiceSource } from "./recordings";
import { CompositionError, type CompositionFolders, r3 } from "./record";
import { isSceneHost, sceneRel, startsOf, syncHosts } from "./root";
import { aboveOf, clipIn, clipPlaceIn, leafUnder, mustFitAbove, resum } from "./tree";

/**
 * How long a scene plays against its footage: what the footage recorded and where in its clip the
 * scene starts (its trim), and the scene's length, held within the footage it has.
 */

/**
 * A scene's data track as the page that holds it was parsed: its text is kept with what was made of it
 * (the parse, its columns, the region names its rows measure), so a scene picked again, or its rows
 * asked for after its summary, doesn't parse and scan a megabyte of JSON again. Compared by the text itself,
 * so a footage filmed again is read again.
 */
interface Parsed {
  text: string;
  payload: Record<string, unknown> | null;
  rows?: Record<string, unknown>[];
  columns?: DataColumn[];
  regions?: string[];
}
const parsed = new Map<string, Parsed>();
const KEPT = 24;

function parsedOf(rel: string, text: string | null): Parsed | null {
  if (!text) return null;
  const kept = parsed.get(rel);
  if (kept && kept.text === text) {
    parsed.delete(rel);
    parsed.set(rel, kept);
    return kept;
  }
  let payload: Record<string, unknown> | null = null;
  try {
    payload = JSON.parse(text.slice(text.lastIndexOf("] = ") + 4).trim().replace(/;$/, "")) as Record<string, unknown>;
  } catch {
    payload = null;
  }
  const next: Parsed = { text, payload };
  parsed.set(rel, next);
  while (parsed.size > KEPT) parsed.delete(parsed.keys().next().value as string);
  return next;
}

const rowsOf = (p: Parsed | null): Record<string, unknown>[] => {
  if (!p) return [];
  return (p.rows ??= (p.payload?.rows as Record<string, unknown>[] | undefined) ?? []);
};

/** Everything a scene's footage recorded but its rows: the rows themselves are read from `track` only when asked for. */
async function readScene(io: CompositionFolders, name: string, slot: string) {
  const record = await io.record(name);
  // Its scene as the record lists it; a brought-in project's are read off its files, as its detail lists them.
  const scene = record.source ? (await io.read(name)).shotsInOrder.find((s) => s.slot === slot) : clipIn(record, slot);
  if (!scene) throw new CompositionError(404, `"${name}" has no scene "${slot}".`);
  let manifest: Record<string, unknown> | null = null;
  let track: Parsed | null = null;
  let fps = 30;
  // A brought-in project's scene, or one adopted from it, keeps its shot as the project's own copy.
  const own = !!record.source || !!(scene.authored && scene.shot);
  if (own) {
    const rel = io.rel(name, `.hyper/shots/${scene.shot}.js`);
    track = parsedOf(rel, await io.store.readText(rel));
    manifest = (track?.payload?.manifest as Record<string, unknown> | undefined) ?? null;
    fps = Number(manifest?.fps) || 30;
  } else {
    const rel = io.rel(name, `shots/${slot}/data.js`);
    // A library recording's scene points its data at the recording's film (`recording-film.ts`): the film's own script is read, which is the same text after `] = `.
    const film = scene.recording ? await readFile(path.join(io.refRoots.library(), scene.recording.split("/")[0]!, ".meta", `${scene.recording.split("/")[1]}.film.js`), "utf8").catch(() => null) : null;
    track = film ? parsedOf(`library:${scene.recording}`, film) : parsedOf(rel, await io.store.readText(rel));
    fps = Number(track?.payload?.fps) || 30;
    const producer = io.producerOf(scene.producer);
    const file = producer && scene.shot ? await shotFile(producer, scene.shot, "manifest") : null;
    manifest = file ? (JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>) : null;
  }
  const html = (await io.store.readText(await sceneRel(io, name, slot))) ?? "";
  const footage = footageTag(html, own ? scene.shot : slot) ?? "";
  const attr = (n: string) => Number(new RegExp(`\\s${n}="([^"]*)"`).exec(footage)?.[1] ?? 0) || 0;
  const trim = Number(/\sdata-trim="(\d+)"/.exec(html)?.[1] ?? 0) || 0;
  const rate = attr("data-playback-rate");
  const recording = record.source ? undefined : clipIn(record, slot)?.footage;
  const columns = (): DataColumn[] => {
    if (!track) return [];
    return (track.columns ??= columnsOf(rowsOf(track)));
  };
  return {
    track,
    columns,
    head: {
      slot,
      shot: scene.shot,
      fps,
      clipOffset: r3(attr("data-media-start") - attr("data-start") || trim / fps),
      rate: rate > 0 ? rate : 1,
      ...(recording !== undefined ? { footageSeconds: recording } : {}),
      recipe: typeof manifest?.recipe === "string" ? manifest.recipe : null,
      parameters: manifest && typeof manifest.parameters === "object" ? (manifest.parameters as Record<string, unknown>) : null,
    },
  };
}

/**
 * What a scene's footage recorded, read from the composition's own copy: a brought-in project's
 * `.hyper/shots/<shot>.js` (its manifest and rows), or HomeStudio's `shots/<slot>/data.js` with its
 * shot's manifest. `clipOffset` is where in its clip the scene starts, from the footage's
 * `data-media-start` less its `data-start`, so a moment of the clip lands on the scene's time.
 */
export async function sceneData(io: CompositionFolders, name: string, slot: string): Promise<SceneData> {
  const { track, columns, head } = await readScene(io, name, slot);
  const rows = rowsOf(track);
  return { slot: head.slot, shot: head.shot, fps: head.fps, clipOffset: head.clipOffset, rate: head.rate, rows, ...(head.footageSeconds !== undefined ? { footageSeconds: head.footageSeconds } : {}), columns: columns(), recipe: head.recipe, parameters: head.parameters };
}

/**
 * A scene's data without its rows, for what shows the moment a scene is picked: everything
 * `sceneData` answers but `rows`, with how many rows there are and the names its rows measure in
 * their `regions` (what the camera can frame). The rows come from `sceneRows`, when something plots or reads them.
 */
export type SceneSummary = Omit<SceneData, "rows"> & { rowCount: number; regions: string[] };

export async function sceneSummary(io: CompositionFolders, name: string, slot: string): Promise<SceneSummary> {
  const { track, columns, head } = await readScene(io, name, slot);
  const rows = rowsOf(track);
  const regions = track ? (track.regions ??= regionsOf(rows)) : [];
  return { ...head, rowCount: rows.length, columns: columns(), regions };
}

/** The names a track's rows measure in their `regions`, in the order they first do. */
function regionsOf(rows: Record<string, unknown>[]): string[] {
  const names = new Set<string>();
  for (const row of rows) {
    const regions = row.regions;
    if (regions && typeof regions === "object") for (const n of Object.keys(regions)) names.add(n);
  }
  return [...names];
}

/**
 * A scene's rows by column: `frame` of each row, then the named columns (all of them when none are
 * named), each a list the length of the rows. With `presence`, an object column (the regions of
 * a picture, a detector's finds) keeps only which of its keys are set, each as 1: all that a "who
 * comes and goes" reading needs of it, at a fifth of the size.
 */
export interface SceneRows {
  slot: string;
  fps: number;
  rowCount: number;
  frames: number[];
  columns: Record<string, unknown[]>;
}

export async function sceneRows(io: CompositionFolders, name: string, slot: string, names?: string[], presence = false): Promise<SceneRows> {
  const { track, columns, head } = await readScene(io, name, slot);
  const rows = rowsOf(track);
  const all = columns();
  const wanted = names ? names.filter((n) => n !== "frame") : all.map((c) => c.name).filter((n) => n !== "frame");
  const objects = new Set(presence ? all.filter((c) => c.type === "object").map((c) => c.name) : []);
  const present = (v: unknown): unknown => {
    if (!v || typeof v !== "object") return v ?? null;
    const keys: Record<string, 1> = {};
    for (const [k, x] of Object.entries(v)) if (x != null) keys[k] = 1;
    return keys;
  };
  return {
    slot,
    fps: head.fps,
    rowCount: rows.length,
    frames: rows.map((r) => Number(r.frame)),
    columns: Object.fromEntries(wanted.map((n) => [n, rows.map((r) => (objects.has(n) ? present(r[n]) : (r[n] === undefined ? null : r[n])))])),
  };
}

/** How long a scene's footage runs, in seconds of it: a recording's own length, else its data track's rows, else unknown. */
export const footageEnd = (data: Pick<SceneData, "rows" | "fps" | "footageSeconds">): number => data.footageSeconds ?? (data.rows.length > 0 ? data.rows.length / data.fps : Infinity);

/**
 * How long a scene plays: its end trimmed (or let out again, up to its footage's end). The scenes
 * after it follow it, and its sound is there as far as it plays (`reachSoundIn`). HomeStudio's compositions time it in their record and the scene's root; a
 * brought-in one's host in its copy of index.html, the scenes timed after it moving with it.
 */
export function setSceneLength(io: CompositionFolders, source: VoiceSource, name: string, slot: string, seconds: number): Promise<CompositionDetail> {
  return io.one(name, async () => {
    if (!Number.isFinite(seconds) || seconds <= 0) throw new CompositionError(400, "A scene lasts longer than 0 s.");
    const beforeRecord = await io.record(name);
    const before = beforeRecord.source ? sceneSpansOf((await io.read(name)).shotsInOrder) : recordSpans(beforeRecord);
    const up = aboveOf(beforeRecord, slot);
    if (up) mustFitAbove(beforeRecord, { row: up.clip.row, start: up.start, seconds: heldTo(await sceneData(io, name, slot), seconds) }, [slot]);
    if (before.has(slot)) {
      await soundFirst(io, name, async () => {
        await adoptIfNeeded(io, name);
        await soundPerSceneIn(io, name, findScene(beforeRecord.shots, slot)?.path ?? []);
        const slots = endingWith(beforeRecord, slot);
        const last = [...slots].at(-1)!;
        const more = seconds - before.get(slot)!.seconds;
        if (more > 0) await reachSoundIn(io, source, name, before, { slots, by: heldTo(await sceneData(io, name, last), before.get(last)!.seconds + more) - before.get(last)!.seconds, at: "end" });
      });
    }
    const length = await lengthIn(io, name, slot, seconds);
    const afterRecord = await io.record(name);
    const after = afterRecord.source ? sceneSpansOf((await io.read(name)).shotsInOrder) : recordSpans(afterRecord);
    await followClipsIn(io, name, before, after);
    if (up) await makeRoomIn(io, name, [slot]);
    await dropOwnWordPins(io, name);
    return io.editRead(name, `Composition: ${name}, ${slot} lasts ${length} s`);
  });
}

/** How long a scene asked to last `seconds` plays: held within the footage it has, a frame at least. */
function heldTo(data: SceneData, seconds: number): number {
  const footage = footageEnd(data) !== Infinity ? (footageEnd(data) - data.clipOffset) / data.rate : Infinity;
  return r3(Math.max(1 / data.fps, Math.min(seconds, footage)));
}

/** `setSceneLength`'s change made, inside a change already queued (`io.one`) and left for it to commit: how long the scene now plays. */
export async function lengthIn(io: CompositionFolders, name: string, slot: string, seconds: number): Promise<number> {
  if (!Number.isFinite(seconds) || seconds <= 0) throw new CompositionError(400, "A scene lasts longer than 0 s.");
  const record = await io.record(name);
  const held = record.source ? null : findScene(record.shots, slot)?.scene;
  if (held && isHolding(held)) {
    // A scene that holds scenes ends where its last one does: that one takes up the change, a frame at least.
    const last = leafUnder(held, held.seconds).leaf;
    const rest = held.seconds - last.seconds;
    return r3(rest + (await lengthIn(io, name, last.slot, Math.max(1 / (last.fps || 30), seconds - rest))));
  }
  const data = await sceneData(io, name, slot).catch(() => null);
  if (!data) throw new CompositionError(404, `"${name}" has no scene "${slot}".`);
  const length = heldTo(data, seconds);
  if (record.source) {
    const index = await io.openIndex(name);
    const host = index.getElements().find((e) => e.attributes["data-composition-id"] === slot && isSceneHost(e.attributes));
    if (!host) throw new CompositionError(404, `"${name}" has no host for "${slot}".`);
    index.setAttribute(host.id, "data-duration", String(length));
    const elements = index.getElements();
    const startOf = startsOf(elements.map((e) => e.attributes));
    const end = elements.filter((e) => isSceneHost(e.attributes)).reduce((m, e) => Math.max(m, startOf(e.attributes.id ?? "") + Number(e.attributes["data-duration"] ?? 0)), 0);
    const root = index.getRootElements()[0];
    if (root) index.setAttribute(root.id, "data-duration", String(r3(end)));
    await io.store.writeText(io.rel(name, "index.html"), index.serialize());
  } else {
    const s = clipPlaceIn(record, slot, name).scene;
    s.seconds = length;
    resum(record);
    const rel = await sceneRel(io, name, slot);
    const doc = await openComposition((await io.store.readText(rel)) ?? "");
    const root = doc.getRootElements()[0];
    if (root) doc.setAttribute(root.id, "data-duration", String(length));
    // A scene recipe's shot plays as long as the scene that holds it: past its own end it holds its last frame.
    const held = doc.getElements().find((e) => e.attributes.id === `${slot}-scene` && e.attributes["data-composition-src"]);
    if (held) doc.setAttribute(held.id, "data-duration", String(length));
    await io.store.writeText(rel, doc.serialize());
    await io.writeRecord(name, record);
    await syncHosts(io, name, record);
  }
  return length;
}
