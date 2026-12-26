import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import type { CaseRef, ClipCopyEdit, CompositionDetail, LiftClips, LowerClips, Mark, MoveAbove, NewComposition, RemoveItems, SceneVariables } from "@homestudio/contract/api";
import { freeSlot, movedAbove } from "@homestudio/contract/hand-edits";
import { canLift, findScene, isHolding, keepAbove, liftedStarts, overAt, ROWS, rowTaken, slotsOf } from "@homestudio/contract/scenes";
import { openComposition } from "@hyperframes/sdk";
import { runtimeScript, threeScript } from "@homestudio/runtime/bundle";
import { SHOT_SEGMENT, slug } from "../experiments";
import { dropRefs, shotRef } from "../refs";
import { shotFile } from "../shots";
import { aboutOf, projectNamed, whyNotAbout, withAbout } from "./about";
import { dropOwnWordPins } from "./anchors";
import { adoptIfNeeded, followClipsIn, makeRoomIn, recordSpans, removeClipsIn, soundsIn } from "./audio";
import { cuesOf, cursorHtml, pointerIsOverlay } from "./cues";
import { removeElementsIn } from "./elements";
import { wholeTexts } from "./texts";
import { filesReached } from "./player";
import { dataRef, dataScript, HYPER, indexHtml, slotHtml, STYLESHEET } from "./project";
import { CompositionError, type CompositionFolders, type CompositionRecord, hashOf, r3, type ShotRecord } from "./record";
import { holderFile, hostIn, overlaysIn, plan, sceneFile, sceneRel, syncHosts } from "./root";
import { cueHtmlOf, declareOn, SCENE_FILE, type SceneRoot, sceneRootOf, sceneSlotHtml, sceneVariables } from "./scene-shots";
import { aboveOf, clipIn, everySlot, levelIn, prune, raiseIn, resum, rowsFull, takenSlots } from "./tree";
import { LOG } from "./edits";
import { writeVariables } from "./variables";
import { moveFile } from "../replace-file";
import { programFile } from "../program-root";

/**
 * A HomeStudio composition's scenes, as its record keeps them: made from shots or from cases, added,
 * moved and taken out, each a slot with its footage copied in and its file under `compositions/`; and
 * a whole composition made, copied at another size, or given HomeStudio's current runtime.
 */

const require = createRequire(import.meta.url);

/** Makes a composition from shots, in the order given. */
export async function create(io: CompositionFolders, request: NewComposition): Promise<CompositionDetail> {
  const { name } = request;
  if (!SHOT_SEGMENT.test(name)) throw new CompositionError(400, `"${name}" can't name a composition: use lowercase letters, digits and single dashes.`);
  // An empty one needs its size said: its scenes come next, from recipes (POST …/scenes).
  if (request.shots.length === 0 && !(request.width && request.height)) throw new CompositionError(400, "A composition needs a shot, or its width and height to start empty and take its scenes from recipes.");
  const told = { title: request.title, about: request.about, language: request.language, ...(request.meta ? { meta: request.meta } : {}) };
  const why = whyNotAbout(told);
  if (why) throw new CompositionError(400, why);
  const project = projectNamed(request.project);
  if (request.producer !== undefined && !io.producerOf(request.producer)) throw new CompositionError(400, `No producer "${request.producer}" to make it under.`);
  await io.store.ensure();
  await io.ignoreCopies();
  return io.claim(name, () => io.one(name, async () => {
    // Every slot takes the composition's size: the one asked for, else the first shot's.
    const records: ShotRecord[] = [];
    let width = request.width;
    let height = request.height;
    for (const s of request.shots) {
      const record = await copyShot(io, name, s.producer, s.shot, records, request.spans, width, height);
      width ??= record.width;
      height ??= record.height;
      records.push(record);
    }
    const html = indexHtml(name, width!, height!, plan(records));
    const made = aboutOf(html, name);
    // "What is this video for?", asked when it's made, is its about; its title and language as said.
    // One made with no footage keeps the producer it was made under, so it lists there until its scenes say (HomeStudio#93).
    const meta = { ...made.meta, ...request.meta, ...(records.length === 0 && request.producer ? { producer: request.producer } : {}), ...(project ? { project } : {}) };
    await io.store.writeText(io.rel(name, "index.html"), withAbout(html, { ...made, title: told.title?.trim() || made.title, about: told.about?.trim() ?? "", language: told.language ?? made.language, meta }, told.language !== undefined));
    await copyHyper(io, name);
    await io.store.writeJson(io.rel(name, "composition.json"), { version: 1, name, createdAt: new Date().toISOString(), shots: records, ...(request.role ? { role: request.role } : {}) } satisfies CompositionRecord);
    return io.editRead(name, records.length ? `Composition: ${name}, ${records.length} ${records.length === 1 ? "shot" : "shots"}` : `Composition: ${name}, empty, ${width}×${height}`);
 }));
}

/** Appends shots, each with its marks as cues: at the end of the top level, or of the scenes inside `within`. */
export function addShots(io: CompositionFolders, name: string, shots: { producer: string; shot: string }[], spans?: NewComposition["spans"], within?: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const level = levelIn(record, within, name);
    const index = await io.openIndex(name);
    const width = Number(index.getRootElements()[0]?.attributes["data-width"] ?? 1920);
    const height = Number(index.getRootElements()[0]?.attributes["data-height"] ?? 1080);
    // A new slot is none at any depth.
    for (const s of shots) level.push(await copyShot(io, name, s.producer, s.shot, everyScene(record.shots), spans, width, height));
    resum(record);
    await io.writeRecord(name, record);
    await syncHosts(io, name, record);
    return io.editRead(name, `Composition: ${name}, ${shots.length} more${within === undefined ? "" : ` in ${within}`}`);
  });
}

/** Every scene of a tree, holders and the scenes inside them, depth-first. */
const everyScene = (level: ShotRecord[]): ShotRecord[] => level.flatMap((s) => [s, ...(isHolding(s) ? everyScene(s.scenes) : [])]);

/** A free slot name in the composition, made from `base`: what a new scene is called (and its case). */
export async function freeSlotFor(io: CompositionFolders, name: string, base: string): Promise<string> {
  const record = await io.writable(name);
  return freeSlot(slug(base), takenSlots(record, await io.around(name)));
}

/**
 * A scene made from a case before it's filmed (ADR 0002): its record names the case and no shot yet,
 * and its scene plays `shots/<slot>/` once the film lands there (`putFootage`). Until then its
 * footage is missing, as any missing footage is, and the timeline holds its place for `seconds`.
 */
export function addCaseScene(io: CompositionFolders, name: string, scene: { slot: string; producer: string; recipe: string; case: CaseRef; seconds: number; variables?: Omit<SceneVariables, "slot"> }): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    if (findScene(record.shots, scene.slot)) throw new CompositionError(409, `"${name}" has a scene "${scene.slot}" already.`);
    if (!SHOT_SEGMENT.test(scene.slot)) throw new CompositionError(400, `"${scene.slot}" can't name a scene.`);
    const own = await io.ownSize(name);
    const seconds = r3(Math.max(0.5, scene.seconds));
    record.shots.push({ slot: scene.slot, producer: scene.producer, shot: "", recipe: scene.recipe, seconds, fps: 30, width: own.width, height: own.height, filmedAt: null, marksHash: hashOf([]), case: scene.case });
    await io.store.writeText(io.rel(name, sceneFile(scene.slot, undefined)), slotHtml(scene.slot, own.width, own.height, seconds, [], undefined, dataRef(name, scene.slot)));
    await io.writeRecord(name, record);
    await syncHosts(io, name, record);
    // Its case's values as its variables from the start (spec Goal 16), in the same change.
    if (scene.variables) await writeVariables(io, name, { slot: scene.slot, ...scene.variables });
    return io.editRead(name, `Composition: ${name}, ${scene.slot} from case ${scene.case.case} of ${scene.case.experiment}, to film`);
  });
}

/**
 * A scene's own copy of its clip (title, what it shows) over its shot's: `data-clip-title` and
 * `data-clip-about` on its host, in `index.html` or the file of the scene it's inside. Null or empty goes
 * back to the shot's; left out stays.
 */
export function setClipCopy(io: CompositionFolders, name: string, slot: string, edit: ClipCopyEdit): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    if (!clipIn(record, slot)) throw new CompositionError(404, `"${name}" has no scene "${slot}".`);
    for (const v of [edit.title, edit.about]) if (v !== undefined && v !== null && (typeof v !== "string" || v.length > 2000)) throw new CompositionError(400, "A clip's title and what it shows are text of at most 2000 characters.");
    const host = await hostIn(io, name, slot);
    if (!host) throw new CompositionError(404, `"${name}" has no host for "${slot}".`);
    for (const [key, v] of [["data-clip-title", edit.title], ["data-clip-about", edit.about]] as const) {
      if (v !== undefined) host.doc.setAttribute(host.id, key, v === null || v.trim() === "" ? null : v.trim());
    }
    await io.store.writeText(host.rel, host.doc.serialize());
    return io.editRead(name, `Composition: ${name}, ${slot}'s clip copy`);
  });
}

/**
 * Clips (each with everything inside it and its linked sound), sounds and cue elements taken out together, as one
 * change Undo takes back whole. Everything asked for is found before anything is written, so a refused delete
 * leaves the composition as it was. A cue element on a scene that goes, goes with it, and one cut in pieces goes whole. `first` runs once it is known
 * that they can go, while they are still there.
 */
export function removeItems(io: CompositionFolders, name: string, items: RemoveItems, first?: () => Promise<unknown>): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const slots = [...new Set(items.slots ?? [])];
    const sounds = [...new Set(items.sounds ?? [])];
    const asked = items.texts ?? [];
    if (slots.length + sounds.length + asked.length === 0) throw new CompositionError(400, "Say what to delete: scenes, sounds or cue elements.");
    // Tried on a copy of the record first: what isn't there, or a cut left with no scene, is refused here.
    const gone = new Set(slots.length ? takeOut(await io.writable(name), slots, name).gone : []);
    const texts = (await wholeTexts(io, name, asked)).filter((t) => !gone.has(t.slot));
    if (sounds.length) await soundsIn(io, name, sounds);
    await first?.();
    if (texts.length) await removeElementsIn(io, name, texts);
    if (slots.length + sounds.length) {
      await adoptIfNeeded(io, name);
      await dropOwnWordPins(io, name);
    }
    if (sounds.length) await removeClipsIn(io, name, sounds);
    if (slots.length) {
      const before = recordSpans(await io.writable(name));
      await removeIn(io, name, slots);
      await followClipsIn(io, name, before, recordSpans(await io.record(name)));
    }
    const said = [...slots.map((s) => `without ${s}`), ...sounds.map((id) => `audio ${id} removed`), ...asked.map((t) => `cue ${t.id} removed`)];
    return io.editRead(name, `Composition: ${name}, ${said.length === 1 ? said[0] : `${said.length} things deleted`}`);
  });
}

/** Scenes taken out of a record in memory, holders left with none too: every slot that went, and the holders emptied. */
function takeOut(record: CompositionRecord, slots: readonly string[], name: string): { gone: string[]; emptied: string[] } {
  const found = slots.map((slot) => {
    const clip = clipIn(record, slot);
    if (!clip) throw new CompositionError(404, `"${name}" has no shot "${slot}".`);
    return clip;
  });
  const gone = [...new Set(slotsOf(found))];
  for (const slot of slots) {
    // One inside another that went already is gone with it.
    const at = findScene(record.shots, slot);
    if (at) at.siblings.splice(at.index, 1);
  }
  if (record.above) record.above = record.above.filter((a) => !slots.includes(a.slot));
  const emptied = prune(record);
  if (record.shots.length === 0) throw new CompositionError(409, "A composition keeps at least one shot.");
  resum(record);
  return { gone, emptied };
}

/**
 * Scenes taken out inside a change already queued (`io.one`) and left for it to commit: each goes from its
 * level with everything inside it, a holder left with no scenes goes too, and the files of all of them.
 * A composition keeps at least one scene at the top level.
 */
export async function removeIn(io: CompositionFolders, name: string, slots: readonly string[]): Promise<void> {
  const record = await io.writable(name);
  const { gone, emptied } = takeOut(record, slots, name);
  // Read while the hosts still say which file each scene plays.
  const rels = await Promise.all(gone.map((s) => sceneRel(io, name, s)));
  await io.writeRecord(name, record);
  await syncHosts(io, name, record);
  for (const rel of [...rels, ...emptied.map((s) => io.rel(name, holderFile(s)))]) await rm(io.store.path(rel), { force: true });
}

/**
 * Clips of the main row put in a row above it (editor-by-hand 826), each with its linked sound, as far apart as they were:
 * the main row closes up behind them, and each is over the clip it now starts on. Everything is checked before anything is written.
 */
export function liftClips(io: CompositionFolders, name: string, { slots, row, at }: LiftClips): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    if (!slots?.length) throw new CompositionError(400, "Say which clips to lift.");
    if (row !== undefined && !(Number.isInteger(row) && row >= 1 && row <= ROWS)) throw new CompositionError(400, `The rows above the main one are 1 to ${ROWS}.`);
    if (at !== undefined && !(Number.isFinite(at) && at >= 0)) throw new CompositionError(400, "A clip starts at 0 or later.");
    const before = recordSpans(record);
    const clips: ShotRecord[] = [];
    for (const slot of [...new Set(slots)]) {
      const clip = findScene(record.shots, slot)?.scene;
      if (!clip) throw new CompositionError(404, `"${name}" has no clip "${slot}" on its main row.`);
      const host = await hostIn(io, name, slot);
      if (!canLift(clip, !!host && overlaysIn(host.doc).some((o) => o.over === slot))) throw new CompositionError(409, `${slot} stays on the main row: only a clip of a recording, with no block over it, goes in a row above.`);
      clips.push(clip);
    }
    clips.sort((a, b) => before.get(a.slot)!.start - before.get(b.slot)!.start);
    const moved = clips.map((c) => c.slot);
    const { emptied } = takeOut(record, moved, name);
    const end = record.shots.reduce((n, s) => n + s.seconds, 0);
    const starts = liftedStarts(clips.map((c) => before.get(c.slot)!), end, at);
    if (!starts) throw new CompositionError(409, "Those clips lie too far apart for what would be left under them.");
    const others = lifted(record, before);
    const fits = (n: number) => !clips.some((c, i) => rowTaken(n, starts[i]!, c.seconds, others));
    const to = Array.from({ length: ROWS }, (_, i) => i + 1).find((n) => n >= (row ?? 1) && fits(n));
    if (to === undefined) throw rowsFull();
    record.above = [...(record.above ?? []), ...clips.map((c, i) => ({ ...c, row: to, ...overAt(record.shots, starts[i]!, c.seconds) }))];
    await rerow(io, name, record, before, moved, emptied);
    return io.editRead(name, `Composition: ${name}, ${moved.length === 1 ? moved[0] : `${moved.length} clips`} lifted to row ${to}`);
  });
}

/** Where the clips above are once the main row has changed, as `writeRecord` will put them. */
function lifted(record: CompositionRecord, before: ReturnType<typeof recordSpans>) {
  const above = structuredClone(record.above ?? []);
  keepAbove(before, record.shots, above);
  return [...recordSpans({ shots: record.shots, above }).values()];
}

/** Clips of the rows above put in the main row, end to end in the order they start, before or after a clip of it, at its end when neither is said. */
export function lowerClips(io: CompositionFolders, name: string, { slots, before: ahead, after: behind }: LowerClips): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    if (!slots?.length) throw new CompositionError(400, "Say which clips to lower.");
    if (ahead !== undefined && behind !== undefined) throw new CompositionError(400, "Before one clip or after one, not both.");
    const before = recordSpans(record);
    for (const slot of slots) if (!record.above?.some((a) => a.slot === slot)) throw new CompositionError(404, `"${name}" has no clip "${slot}" in a row above.`);
    const clips = record.above!.filter((a) => slots.includes(a.slot)).sort((a, b) => before.get(a.slot)!.start - before.get(b.slot)!.start);
    const beside = ahead ?? behind;
    const at = beside === undefined ? record.shots.length : record.shots.findIndex((s) => s.slot === beside) + (behind === undefined ? 0 : 1);
    if (beside !== undefined && !record.shots.some((s) => s.slot === beside)) throw new CompositionError(404, `"${name}" has no scene "${beside}" on its main row.`);
    record.above = record.above!.filter((a) => !clips.includes(a));
    record.shots.splice(at, 0, ...clips.map(({ row: _, over: __, at: ___, ...clip }) => clip));
    const moved = clips.map((c) => c.slot);
    await rerow(io, name, record, before, moved);
    return io.editRead(name, `Composition: ${name}, ${moved.length === 1 ? moved[0] : `${moved.length} clips`} brought down to the main row`);
  });
}

/** Clips of the rows above put at another moment or in other rows, together, as far apart as they were in both; one that lands on another goes a row up. */
export function moveAbove(io: CompositionFolders, name: string, { slots, at, row }: MoveAbove): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    if (!slots?.length) throw new CompositionError(400, "Say which clips to move.");
    if (at !== undefined && !(Number.isFinite(at) && at >= 0)) throw new CompositionError(400, "A clip starts at 0 or later.");
    for (const slot of slots) if (!aboveOf(record, slot)) throw new CompositionError(404, `"${name}" has no clip "${slot}" in a row above.`);
    const before = recordSpans(record);
    const clips = record.above!.filter((a) => slots.includes(a.slot));
    const moved = clips.map((c) => c.slot);
    const to = movedAbove(clips.map((c) => ({ ...before.get(c.slot)!, row: c.row })), aboveOf(record, moved[0]!)!.end, { at, row });
    if (typeof to === "string") throw new CompositionError(409, `Those clips can't go there: ${to}.`);
    clips.forEach((c, i) => Object.assign(c, { row: to[i]!.row }, overAt(record.shots, to[i]!.start, c.seconds)));
    if (raiseIn(record, before, moved).full) throw rowsFull();
    await rerow(io, name, record, before, moved);
    return io.editRead(name, `Composition: ${name}, ${moved.length === 1 ? moved[0] : `${moved.length} clips`} moved above`);
  });
}

/**
 * Two clips above never overlap in one row, whatever the change under way did to them or to the main row: the later one goes
 * up, and their sounds lie on tracks with room. A change `byHand` that leaves one with no row to go to is taken back and
 * refused; any other leaves it where it is, for the next edit of it. Run as the change settles.
 */
export async function seatAbove(io: CompositionFolders, name: string, byHand: boolean): Promise<void> {
  const record = await io.record(name).catch(() => null);
  if (!record?.above?.length) return;
  const was = await io.edits.before(name, "composition.json");
  const { moved, full } = raiseIn(record, recordSpans(was ? (JSON.parse(was.toString()) as CompositionRecord) : record));
  if (full && byHand) {
    await io.edits.takeBack(name);
    await io.restored(name);
    throw rowsFull();
  }
  if (moved) {
    await io.writeRecord(name, record);
    await syncHosts(io, name, record);
  }
  await makeRoomIn(io, name, record.above.map((a) => a.slot));
}

/** Clips in another row, in the record already: the files written, the sounds after their clips, those that moved each on a track with room. */
async function rerow(io: CompositionFolders, name: string, record: CompositionRecord, before: ReturnType<typeof recordSpans>, moved: string[], emptied: string[] = []): Promise<void> {
  // While the record on disk still says where the clips were.
  await adoptIfNeeded(io, name);
  await dropOwnWordPins(io, name);
  await io.writeRecord(name, record);
  await syncHosts(io, name, record);
  await followClipsIn(io, name, before, recordSpans(record));
  await makeRoomIn(io, name, moved);
  for (const slot of emptied) await rm(io.store.path(io.rel(name, holderFile(slot))), { force: true });
}

/** Moves a scene to `to` in the order of its level, everything inside it with it; the rest keep theirs. */
export function moveShot(io: CompositionFolders, name: string, slot: string, to: number): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const found = findScene(record.shots, slot);
    if (!found) throw new CompositionError(404, `"${name}" has no shot "${slot}".`);
    const before = recordSpans(record);
    await adoptIfNeeded(io, name);
    const [moved] = found.siblings.splice(found.index, 1);
    found.siblings.splice(Math.max(0, Math.min(to, found.siblings.length)), 0, moved!);
    await io.writeRecord(name, record);
    await syncHosts(io, name, record);
    const after = recordSpans(record);
    await followClipsIn(io, name, before, after);
    await dropOwnWordPins(io, name);
    return io.editRead(name, `Composition: ${name}, ${slot} moved`);
  });
}

/**
 * Writes a shot's sub-composition with its marks as cues, playing the producer's clip where it is kept
 * (ADR 0005: referred to, never copied), and returns what's noted of it. Only its data track is written
 * into the composition, as a script keyed by the slot, which the cue runtime reads without fetching anything.
 */
export async function copyShot(
  io: CompositionFolders,
  name: string,
  producerId: string,
  shot: string,
  taken: ShotRecord[],
  spans: NewComposition["spans"] | undefined,
  width?: number,
  height?: number,
): Promise<ShotRecord> {
  const producer = io.producerOf(producerId);
  if (!producer) throw new CompositionError(404, `No producer "${producerId}".`);
  const [clip, scene, data, manifestFile] = await Promise.all([shotFile(producer, shot, "clip"), shotFile(producer, shot, "scene"), shotFile(producer, shot, "data"), shotFile(producer, shot, "manifest")]);
  if (!(clip || scene) || !manifestFile) throw new CompositionError(404, `${producerId} has no filmed shot "${shot}" (a clip or a scene, and a manifest).`);
  const manifest = JSON.parse(await readFile(manifestFile, "utf8")) as Record<string, unknown>;
  const fps = Number(manifest.fps) || 30;
  const frames = Number(manifest.frames) || 0;
  const w = Number(manifest.width) || 1920;
  const h = Number(manifest.height) || 1080;
  const seconds = r3(frames / fps);
  const around = await io.around(name);
  if (!clip && scene) {
    // A scene recipe's shot: played by reference through a wrapper (`scene-shots.ts`), named apart from the scene it holds.
    const root = sceneRootOf(await readFile(scene, "utf8"));
    if (!root) throw new CompositionError(409, `${producerId}'s shot "${shot}" is a scene with no root (an element with data-composition-id).`);
    const ids = [...taken.flatMap((t) => [t.slot, t.scene ?? ""]), ...around];
    if (ids.includes(root.id)) {
      throw new CompositionError(409, `The scene of ${producerId}'s shot "${shot}" (${root.id}) plays in "${name}" already, and HyperFrames keys a scene's variables by its id: film its case again for a second use (a scene films in a moment).`);
    }
    const slot = freeSlot(slug(shot.split("/").pop() ?? shot), [...ids, root.id]);
    await wrapScene(io, name, slot, producerId, shot, seconds || root.seconds || 4, { width: width ?? w, height: height ?? h });
    return { slot, producer: producerId, shot, recipe: typeof manifest.recipe === "string" ? manifest.recipe : null, seconds: seconds || root.seconds || 4, fps, width: w, height: h, filmedAt: typeof manifest.filmedAt === "string" ? manifest.filmedAt : null, marksHash: hashOf([]), scene: root.id };
  }
  if (!clip) throw new CompositionError(404, `${producerId} has no filmed shot "${shot}" (a clip and a manifest).`);
  const slot = freeSlot(slug(shot.split("/").pop() ?? shot), [...taken.map((t) => t.slot), ...around]);
  const rows = data ? (JSON.parse(await readFile(data, "utf8")) as unknown[]) : [];
  await io.store.writeText(io.rel(name, `shots/${slot}/data.js`), dataScript(slot, fps, w, h, rows));
  const marks = await io.files.marks(producerId, shot).catch(() => [] as Mark[]);
  const cues = [...cuesOf(marks, slot, fps, spans?.[`${producerId}/${shot}`]), ...(pointerIsOverlay(manifest) ? [cursorHtml(slot, seconds)] : [])];
  await io.store.writeText(io.rel(name, sceneFile(slot, undefined)), slotHtml(slot, width ?? w, height ?? h, seconds, cues, shotRef(producerId, shot, "clip.mp4"), dataRef(name, slot)));
  return {
    slot,
    producer: producerId,
    shot,
    recipe: typeof manifest.recipe === "string" ? manifest.recipe : null,
    seconds,
    fps,
    width: w,
    height: h,
    filmedAt: typeof manifest.filmedAt === "string" ? manifest.filmedAt : null,
    marksHash: hashOf(marks),
  };
}

/**
 * Writes a scene's file as the wrapper that plays a producer's scene-shot where the shot keeps it
 * (`scene-shots.ts`, ADR 0005): its cues kept from what the file held, the scene's variables declared
 * on it, and an empty data track. Answers the scene's root.
 */
export async function wrapScene(io: CompositionFolders, name: string, slot: string, producerId: string, shot: string, seconds: number, size: { width: number; height: number }): Promise<SceneRoot> {
  const producer = io.producerOf(producerId);
  const file = producer ? await shotFile(producer, shot, "scene") : null;
  if (!file) throw new CompositionError(404, `${producerId} has no scene shot "${shot}".`);
  const html = await readFile(file, "utf8");
  const root = sceneRootOf(html);
  if (!root) throw new CompositionError(409, `${producerId}'s shot "${shot}" is a scene with no root (an element with data-composition-id).`);
  const rel = await sceneRel(io, name, slot);
  const before = (await io.store.readText(rel)) ?? "";
  const wrapper = sceneSlotHtml(slot, size.width, size.height, seconds, { ref: shotRef(producerId, shot, SCENE_FILE), root }, cueHtmlOf(before), dataRef(name, slot));
  await io.store.writeText(rel, await declareOn(wrapper, await sceneVariables(html)));
  await io.store.writeText(io.rel(name, `shots/${slot}/data.js`), dataScript(slot, 30, root.width, root.height, []));
  return root;
}

/** GSAP, the cue runtime and the stylesheet into `.hyper/`. */
export async function copyHyper(io: CompositionFolders, name: string): Promise<void> {
  await mkdir(io.store.path(io.rel(name, ".hyper")), { recursive: true });
  await copyFile(require.resolve("gsap/dist/gsap.min.js"), io.store.path(io.rel(name, HYPER.gsap)));
  await io.store.writeText(io.rel(name, HYPER.cues), await runtimeScript(programFile("cues")));
  await io.store.writeText(io.rel(name, HYPER.css), STYLESHEET);
}

/** `copyHyper` for what isn't there yet: a project HomeStudio adopts keeps its own GSAP and scripts. */
export async function copyHyperMissing(io: CompositionFolders, name: string): Promise<void> {
  await mkdir(io.store.path(io.rel(name, ".hyper")), { recursive: true });
  if ((await io.store.readText(io.rel(name, HYPER.gsap))) === null) await copyFile(require.resolve("gsap/dist/gsap.min.js"), io.store.path(io.rel(name, HYPER.gsap)));
  if ((await io.store.readText(io.rel(name, HYPER.cues))) === null) await io.store.writeText(io.rel(name, HYPER.cues), await runtimeScript(programFile("cues")));
  if ((await io.store.readText(io.rel(name, HYPER.css))) === null) await io.store.writeText(io.rel(name, HYPER.css), STYLESHEET);
}

/** Brings a composition's runtime up to HomeStudio's current one. */
export async function refreshRuntime(io: CompositionFolders, name: string): Promise<void> {
  await io.writable(name);
  await copyHyper(io, name);
  await copyThree(io, name, true);
}

/** Whether a document loads the 3D script: a `<script src>` naming it, not one in a comment. */
const loadsThree = (html: string) => /<script\b[^>]*\ssrc\s*=\s*["']?(?:\.{0,2}\/)*\.hyper\/three-gpu\.js(?=["'?#\s>])/i.test(html.replace(/<!--[\s\S]*?-->/g, ""));

/**
 * three.js into `.hyper/` when a scene loads it: one of its own, or of a composition it holds at any level, since those load
 * it from this folder. One already there is kept, so a film keeps the three.js it was made with, until `again` (a refresh).
 */
export async function copyThree(io: CompositionFolders, name: string, again = false): Promise<void> {
  const file = io.rel(name, HYPER.three);
  if (!again && existsSync(io.store.path(file))) return;
  const html = await io.store.readText(io.rel(name, "index.html"));
  if (html === null) return;
  if (![html, ...(await filesReached(io, name, html)).values()].some(loadsThree)) return;
  await io.store.writeText(file, await threeScript(programFile("three")));
}

/** A composition copied under a new name at another size (the 9:16 copy). Its cues follow regions, so they re-frame. */
export async function copy(io: CompositionFolders, name: string, to: string, width: number, height: number): Promise<CompositionDetail> {
  if (!SHOT_SEGMENT.test(to)) throw new CompositionError(400, `"${to}" can't name a composition: use lowercase letters, digits and single dashes.`);
  return io.claim(to, async () => {
    // The source is read and copied in its own queue, so none of its edits lands halfway through.
    const record = await io.one(name, async () => {
      const source = await io.writable(name);
      // The links a run has in `refs/` right now are not part of it.
      const refs = io.store.path(io.rel(name, "refs"));
      // Nor is its edit log: the copy's history starts with it.
      const log = io.store.path(io.rel(name, LOG));
      await cp(io.store.path(io.dir(name)), io.store.path(io.dir(to)), { recursive: true, filter: (from) => from !== refs && from !== log });
      return source;
    });
    return io.one(to, async () => {
      const index = io.rel(to, "index.html");
      for (const rel of [index, ...(await Promise.all(everySlot(record).map((slot) => sceneRel(io, to, slot))))]) {
        const doc = await openComposition((await io.store.readText(rel)) ?? "");
        const root = doc.getRootElements()[0];
        if (!root) continue;
        doc.dispatch({ type: "setCompositionMetadata", width, height });
        // What a scene names of its own composition by reference (its data) is the copy's own.
        let html = doc.serialize().replaceAll(`refs/composition/${name}/`, `refs/composition/${to}/`);
        if (rel === index) {
          html = html
            .replace(`data-composition-id="${name}"`, `data-composition-id="${to}"`)
            .replace(/<meta name="viewport" content="[^"]*"/, `<meta name="viewport" content="width=${width}, height=${height}"`)
            .replace(`window.__timelines["${name}"]`, `window.__timelines["${to}"]`);
          // Titled apart from its source, so the two never read as one on the list.
          const about = aboutOf(html, name);
          html = withAbout(html, { ...about, title: `${about.title} (copy)` });
        }
        await io.store.writeText(rel, html);
      }
      await io.writeRecord(to, { ...record, name: to, createdAt: new Date().toISOString() });
      await io.settle(to);
      await io.mix(to);
      await io.edits.created(to, `a ${width}×${height} copy of ${name}`);
      await io.afterEdit(to);
      return io.read(to);
    });
  });
}

/**
 * A composition taken off the list: its folder moved to the store's `.trash/compositions/<name>-<when>`,
 * never deleted, since the store keeps no history; putting the folder back brings it back.
 */
export function remove(io: CompositionFolders, name: string, keepRenders = false): Promise<void> {
  if (!SHOT_SEGMENT.test(name)) return Promise.reject(new CompositionError(400, `"${name}" can't name a composition.`));
  return io.one(name, async () => {
    await io.record(name);
    const when = new Date().toISOString().replace(/[:.]/g, "-");
    const trash = io.store.path(".trash/compositions");
    await mkdir(trash, { recursive: true });
    await dropRefs(io.folder(name));
    await moveFile(io.store.path(io.dir(name)), path.join(trash, `${name}-${when}`));
    // Its renders go with it, to `.trash/renders/<name>-<when>`: a render of a composition that is gone is an export nobody can find.
    const renders = io.store.path(`renders/${name}`);
    // Kept when a fold-back (350) made them its range's: they stay where they are, listed as the range's.
    if (!keepRenders && existsSync(renders)) {
      await mkdir(io.store.path(".trash/renders"), { recursive: true });
      await moveFile(renders, io.store.path(`.trash/renders/${name}-${when}`));
    }
    // Nothing to log: the folder, its edit log with it, is gone.
  }, { outside: false });
}

/** `slot`, asked for as a new scene's, refused when it can't name one or is taken. */
export function newSlot(name: string, slot: string, taken: string[]): string {
  if (!SHOT_SEGMENT.test(slot)) throw new CompositionError(400, `"${slot}" can't name a scene: lowercase letters, digits and single dashes.`);
  if ([...taken, "captions"].includes(slot)) throw new CompositionError(409, `"${name}" has a scene "${slot}" already, or plays one so named.`);
  return slot;
}

export { freeSlot };
