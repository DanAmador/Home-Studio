import { cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import type { CompositionDetail, ElementTimes } from "@homestudio/contract/api";
import { isHolding, sceneOf as sceneOfDetail, slotsOf } from "@homestudio/contract/scenes";
import { openComposition } from "@hyperframes/sdk";
import { footageTag, isFootageSrc } from "../refs";
import { dropOwnWordPins } from "./anchors";
import { adoptIfNeeded, followClipsIn, recordSpans, soundFirst, soundPerSceneIn } from "./audio";
import { reachSoundIn, type VoiceSource } from "./recordings";
import { footageEnd, sceneData } from "./scene-length";
import { repin } from "./comments";
import { CompositionError, type CompositionFolders, type CompositionRecord, r3, type ShotRecord } from "./record";
import { holderFile, holderHtml, hostIn, hostOf, sceneFile, sceneRel, syncHosts } from "./root";
import { holderRecord, leafUnder, levelIn, resum, sceneIn, takenSlots } from "./tree";
import { unanchorMoved } from "./elements";
import { freeSlot } from "./scenes";
import { PIECE_OF } from "./cues";

/**
 * Retiming a composition's scenes on its timeline (HomeStudio#102), the CapCut way: the scenes butt end
 * to end on the main track, so whatever changes a scene's length moves the ones after it.
 *
 * - A scene's **head** is how far into its footage it starts: its footage's `data-media-start`
 *   (HyperFrames' own trim). Trimming it keeps the scene's end where it was in the footage.
 * - Its **speed** is its footage's `data-playback-rate`: a scene second plays `rate` seconds of footage.
 * - A **split** makes two scenes of one, playing the same shot either side of a moment.
 * - The scenes' **order**, set whole, and several cues' **times** at once.
 *
 * A scene's cues, camera keyframes and captions ride with it: they're in its own file, timed in its
 * seconds, so a move takes them along, and a head trim or a change of speed retimes each one to stay
 * on the moment of the footage it was on. One trimmed out is kept, hidden (`data-hidden="trimmed"`,
 * which HyperFrames plays as hidden), with where it would start (`data-trimmed-from`, before the
 * scene's start), so letting the head out again brings it back as it was. Each edit is one change.
 */

type Doc = Awaited<ReturnType<typeof openComposition>>;

/** HomeStudio's word for a cue trimmed out of its scene: hidden, never deleted. */
export const TRIMMED = "trimmed";
const EPS = 1e-6;

/** A scene's footage element: its `<video>` playing its shot's clip, by a reference to the producer's or the composition's own copy. */
export function footageOf(doc: Doc, slot: string) {
  return doc.getElements().find((e) => e.tag === "video" && isFootageSrc(slot, e.attributes.src));
}

/** How far into its footage a scene starts and how fast it plays it, from its footage element. */
export function playOf(attributes: Readonly<Record<string, string>> | undefined): { head: number; rate: number } {
  const head = Number(attributes?.["data-media-start"] ?? 0) - Number(attributes?.["data-start"] ?? 0);
  const rate = Number(attributes?.["data-playback-rate"] ?? 1);
  return { head: Number.isFinite(head) && head > 0 ? r3(head) : 0, rate: Number.isFinite(rate) && rate > 0 ? rate : 1 };
}

/** The same from a scene file's text: what the detail reads for each scene. */
export function playOfHtml(html: string, slot: string): { head: number; rate: number } {
  const tag = footageTag(html, slot);
  if (!tag) return { head: 0, rate: 1 };
  const attrs = Object.fromEntries([...tag.matchAll(/\s([a-z-]+)="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]));
  return playOf(attrs);
}

/**
 * Every cue in a scene retimed by `map` (a scene second before, to one after) and its lengths by
 * `scale`: each where it truly starts (before any trim of the head) mapped, then laid on the scene,
 * shown from the scene's start when it begins before it, hidden when it ends before it.
 */
export function retimeCues(doc: Doc, map: (t: number) => number, scale: number, only?: ReadonlySet<string>): void {
  for (const el of doc.getElements()) {
    const a = el.attributes;
    if (!a["data-cue"] || a["data-start"] === undefined || (only && !only.has(a.id ?? ""))) continue;
    const from = a["data-trimmed-from"] !== undefined ? Number(a["data-trimmed-from"]) : null;
    const trimmed = a["data-hidden"] === TRIMMED;
    const start = from ?? Number(a["data-start"]);
    const shown = Number(a["data-duration"] ?? 0);
    // A cue hidden by a trim keeps its whole length; one shown from the scene's start, what's left of it.
    const duration = from === null || trimmed ? shown : shown - from;
    if (!Number.isFinite(start) || !Number.isFinite(duration)) continue;
    const at = r3(map(start));
    const length = r3(duration * scale);
    if (at >= -EPS) {
      doc.setTiming(el.id, { start: Math.max(0, at), duration: length });
      doc.setAttribute(el.id, "data-trimmed-from", null);
      if (trimmed) doc.setAttribute(el.id, "data-hidden", null);
    } else if (at + length <= EPS) {
      doc.setTiming(el.id, { start: 0, duration: length });
      doc.setAttribute(el.id, "data-trimmed-from", String(at));
      // A cue someone hid themselves (HyperFrames Studio's eye) stays theirs.
      if (a["data-hidden"] === undefined || trimmed) doc.setAttribute(el.id, "data-hidden", TRIMMED);
    } else {
      doc.setTiming(el.id, { start: 0, duration: r3(at + length) });
      doc.setAttribute(el.id, "data-trimmed-from", String(at));
      if (trimmed) doc.setAttribute(el.id, "data-hidden", null);
    }
  }
}

/** How long a scene's footage runs, in seconds of the footage: its data track's rows, else unknown. */
async function footageSeconds(io: CompositionFolders, name: string, slot: string): Promise<number> {
  return footageEnd(await sceneData(io, name, slot));
}

async function openScene(io: CompositionFolders, name: string, slot: string) {
  const rel = await sceneRel(io, name, slot);
  const doc = await openComposition((await io.store.readText(rel)) ?? "");
  const root = doc.getRootElements()[0];
  const video = footageOf(doc, slot);
  return { rel, doc, root, video, ...playOf(video?.attributes) };
}

/** Whether a scene plays footage of its own, which a trim of its head or a split needs. */
export async function playsFootage(io: CompositionFolders, name: string, slot: string): Promise<boolean> {
  return !!(await openScene(io, name, slot)).video;
}

async function sceneOf(io: CompositionFolders, name: string, slot: string): Promise<{ record: CompositionRecord; shot: ShotRecord; siblings: ShotRecord[]; path: string[] }> {
  const record = await io.writable(name);
  const { scene, siblings, path } = sceneIn(record, slot, name);
  return { record, shot: scene, siblings, path };
}

/** The scene's length set in its record and its root, the holders it's inside summed again. */
async function lengthen(io: CompositionFolders, name: string, record: CompositionRecord, shot: ShotRecord, doc: Doc, rootId: string | undefined, seconds: number): Promise<void> {
  shot.seconds = r3(seconds);
  if (rootId) doc.setAttribute(rootId, "data-duration", String(shot.seconds));
  resum(record);
  await io.writeRecord(name, record);
}

/**
 * Where a scene starts in its footage (`head`, seconds of the footage), its end staying where it was
 * in the footage: trimming the head shortens the scene, letting it out lengthens it, and the scenes
 * after it follow. Its cues keep to their moments; those trimmed out are kept hidden. Its sound is there as far
 * as it's let out (`reachSoundIn`).
 */
export function setHead(io: CompositionFolders, source: VoiceSource, name: string, slot: string, head: number): Promise<CompositionDetail> {
  return io.one(name, async () => {
    if (!Number.isFinite(head) || head < 0) throw new CompositionError(400, "A scene's head is 0 or more seconds into its footage.");
    const beforeRecord = await io.writable(name);
    const found = sceneIn(beforeRecord, slot, name);
    const leafSlot = isHolding(found.scene) ? leafUnder(found.scene, 0).leaf.slot : found.scene.slot;
    const before = recordSpans(beforeRecord.shots);
    const beforePlay = await openScene(io, name, leafSlot);
    const slots = new Set([slot, leafSlot]);
    await soundFirst(io, name, async () => {
      await adoptIfNeeded(io, name);
      if (!beforePlay.video) return;
      await soundPerSceneIn(io, name, found.path);
      await reachSoundIn(io, source, name, before, { slots, by: (beforePlay.head - r3(head)) / (beforePlay.rate || 1), at: "head" });
    });
    const to = await headIn(io, name, slot, head);
    const by = r3((to - beforePlay.head) / (beforePlay.rate || 1));
    const after = recordSpans((await io.record(name)).shots);
    await followClipsIn(io, name, before, after, Math.abs(by) > 1e-6 ? { headTrim: { slots, by } } : undefined);
    await dropOwnWordPins(io, name);
    return io.editRead(name, `Composition: ${name}, ${slot} starts ${to} s into its footage`);
  });
}

/** `setHead`'s change made, inside a change already queued (`io.one`) and left for it to commit: where the scene now starts in its footage. */
export async function headIn(io: CompositionFolders, name: string, slot: string, head: number): Promise<number> {
  if (!Number.isFinite(head) || head < 0) throw new CompositionError(400, "A scene's head is 0 or more seconds into its footage.");
  const { record, shot } = await sceneOf(io, name, slot);
  // A scene that holds scenes starts where its first one does: its head is that one's.
  if (isHolding(shot)) return headIn(io, name, leafUnder(shot, 0).leaf.slot, head);
  const s = await openScene(io, name, slot);
  if (!s.video) throw new CompositionError(409, `${slot} plays no footage of its own to trim.`);
  const fps = shot.fps || 30;
  const end = Math.min(s.head + shot.seconds * s.rate, await footageSeconds(io, name, slot));
  const to = r3(Math.max(0, Math.min(head, end - s.rate / fps)));
  const by = (to - s.head) / s.rate;
  s.doc.setAttribute(s.video.id, "data-media-start", String(to));
  retimeCues(s.doc, (t) => t - by, 1);
  await lengthen(io, name, record, shot, s.doc, s.root?.id, (end - to) / s.rate);
  await io.store.writeText(s.rel, s.doc.serialize());
  await syncHosts(io, name, record);
  return to;
}

/**
 * How fast a scene plays its footage (0.1 to 10, HyperFrames' bounds): its length and every cue's time
 * scale so each stays on its moment of the footage, held within the footage it has. Its linked sound plays
 * at that speed with it, its pitch kept, and the sounds linked to the scenes after it move with them.
 */
export function setSpeed(io: CompositionFolders, name: string, slot: string, rate: number): Promise<CompositionDetail> {
  return io.one(name, async () => {
    if (!Number.isFinite(rate) || rate < 0.1 || rate > 10) throw new CompositionError(400, "A scene's speed is from 0.1 to 10 times.");
    const { record, shot, path } = await sceneOf(io, name, slot);
    if (isHolding(shot)) throw new CompositionError(409, "A holding scene has no speed of its own: set it on one of its scenes.");
    const s = await openScene(io, name, slot);
    if (!s.video) throw new CompositionError(409, `${slot} plays no footage of its own to speed up.`);
    const to = r3(rate);
    const before = recordSpans(record.shots);
    await adoptIfNeeded(io, name);
    await soundPerSceneIn(io, name, path);
    const scale = s.rate / to;
    const footage = (await footageSeconds(io, name, slot)) - s.head;
    s.doc.setAttribute(s.video.id, "data-playback-rate", to === 1 ? null : String(to));
    retimeCues(s.doc, (t) => t * scale, scale);
    await lengthen(io, name, record, shot, s.doc, s.root?.id, Math.min(shot.seconds * scale, footage / to));
    await io.store.writeText(s.rel, s.doc.serialize());
    await syncHosts(io, name, record);
    await followClipsIn(io, name, before, recordSpans(record.shots), { speed: { slot, from: s.rate, to } });
    await dropOwnWordPins(io, name);
    return io.editRead(name, `Composition: ${name}, ${slot} at ${to}×`);
  });
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** An id of a scene's file as it is once the file is another slot's (`renamedScene`): its own, one it prefixes, or any other prefixed with the new slot. */
export const renamedId = (id: string, from: string, to: string): string => (id === from ? to : id.startsWith(`${from}-`) ? `${to}${id.slice(from.length)}` : `${to}-${id}`);

/** A scene's file made another slot's: its ids, its timeline's key, its footage's and data's paths. */
export function renamedScene(html: string, from: string, to: string): string {
  const f = escapeRe(from);
  return html
    .replace(/\sid="([^"]*)"/g, (_, id: string) => ` id="${renamedId(id, from, to)}"`)
    .replace(new RegExp(`#${f}-`, "g"), `#${to}-`)
    .replace(new RegExp(`data-composition-id="${f}"`, "g"), `data-composition-id="${to}"`)
    .replace(new RegExp(`data-hs-slot="${f}"`, "g"), `data-hs-slot="${to}"`)
    .replace(new RegExp(`(["'](?:refs/composition/[^/"']+/)?)shots/${f}/`, "g"), `$1shots/${to}/`)
    .replace(new RegExp(`__timelines\\["${f}"\\]`, "g"), `__timelines["${to}"]`)
    .replace(new RegExp(`timeline\\("${f}"\\)`, "g"), `timeline("${to}")`)
    .replace(/\sdata-hf-id="[^"]*"/g, "");
}

/** A scene's copied footage data (`shots/<slot>/`, git-ignored) copied for another slot, never moved, its data keyed by that slot. */
async function copyFootageData(io: CompositionFolders, name: string, slot: string, to: string): Promise<void> {
  const dir = io.store.path(io.rel(name, `shots/${slot}`));
  const toDir = io.store.path(io.rel(name, `shots/${to}`));
  if (!existsSync(dir)) return;
  await cp(dir, toDir, { recursive: true });
  for (const f of await readdir(toDir)) {
    if (!f.endsWith(".js")) continue;
    const file = `${toDir}/${f}`;
    await writeFile(file, (await readFile(file, "utf8")).replaceAll(`window.__homestudioData[${JSON.stringify(slot)}]`, `window.__homestudioData[${JSON.stringify(to)}]`));
  }
}

/** What a scene's host says of it beyond where it is: what a half of it says too. */
const SAID = ["data-clip-title", "data-clip-about", "data-variable-values"] as const;

/**
 * Splits a scene at `at` (seconds of it), keeping one block (scenes made of scenes): a top-level scene
 * becomes a scene of its two halves, in its place with its title and anchor; a scene inside another gets
 * its second half beside it there; and a scene that holds scenes splits the one under the cut. Each half
 * plays the same shot, with its own copy of every cue (those before the cut kept hidden in the second).
 */
export function splitScene(io: CompositionFolders, name: string, slot: string, at: number): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const { cut, first, next } = await splitIn(io, name, slot, at);
    return io.editRead(name, `Composition: ${name}, ${slot} split at ${cut} s into ${first} and ${next}`);
  });
}

/** `splitScene`'s change made, inside a change already queued and left for it to commit: where the scene that was cut was cut, it (`first`), and the new one after it. */
export async function splitIn(io: CompositionFolders, name: string, slot: string, at: number): Promise<{ cut: number; first: string; next: string }> {
  const record = await io.writable(name);
  const found = sceneIn(record, slot, name);
  if (isHolding(found.scene)) {
    const under = leafUnder(found.scene, at);
    return { ...(await splitApart(io, name, under.leaf.slot, under.at)), first: under.leaf.slot };
  }
  if (found.path.length > 0) return { ...(await splitApart(io, name, slot, at)), first: slot };
  return splitToHolder(io, name, slot, at);
}

/** Refused unless `at` is a frame or more inside the scene and the scene plays footage of its own. */
async function splittable(io: CompositionFolders, name: string, shot: ShotRecord, at: number) {
  const fps = shot.fps || 30;
  const cut = r3(at);
  if (!Number.isFinite(at) || cut < 1 / fps - EPS || cut > shot.seconds - 1 / fps + EPS) throw new CompositionError(400, `A split is a moment inside ${shot.slot}, a frame or more from either end (0 to ${shot.seconds} s).`);
  const s = await openScene(io, name, shot.slot);
  if (!s.video) throw new CompositionError(409, `${shot.slot} plays no footage of its own to split.`);
  return { cut, s };
}

/**
 * A top-level scene `s` split: it becomes a scene that holds its halves, keeping its slot, its title, its
 * anchor and its place. Its footage plays on in `s-a` (its file renamed, its data copied, never moved, since
 * `shots/` is git-ignored and Undo must find it), with what its host said of it; what was pinned to it (a
 * comment on one of its elements, an anchor on one of its moments) follows to `s-a`. Then `s-a` splits beside itself.
 */
async function splitToHolder(io: CompositionFolders, name: string, slot: string, at: number): Promise<{ cut: number; first: string; next: string }> {
  const record = await io.writable(name);
  const found = sceneIn(record, slot, name);
  const shot = found.scene;
  const { s } = await splittable(io, name, shot, at);
  const taken = takenSlots(record, await io.around(name));
  const first = freeSlot(`${slot}-a`, taken);
  const next = freeSlot(`${slot}-b`, [...taken, first]);
  const host = await hostIn(io, name, slot);
  // It keeps its title: the one its shot gave it, written on its host, when its host said none.
  const title = host?.attributes["data-clip-title"] ? null : (sceneOfDetail((await io.read(name)).shotsInOrder, slot)?.copy.title ?? null);

  await copyFootageData(io, name, slot, first);
  await io.store.writeText(io.rel(name, holderFile(first)), renamedScene(s.doc.serialize(), slot, first));
  if (s.rel !== io.rel(name, holderFile(slot))) await rm(io.store.path(s.rel), { force: true });
  const size = await io.ownSize(name);
  await io.store.writeText(io.rel(name, holderFile(slot)), holderHtml(slot, size.width, size.height, []));
  found.siblings[found.index] = holderRecord(slot, [{ ...shot, slot: first }], size);
  await io.writeRecord(name, record);
  await syncHosts(io, name, record);

  // What its host said of its clip goes with the footage to its first half; its own host keeps its title.
  const own = await hostIn(io, name, slot);
  if (own && title) {
    own.doc.setAttribute(own.id, "data-clip-title", title);
    await io.store.writeText(own.rel, own.doc.serialize());
  }
  const made = await hostIn(io, name, first);
  if (made && host) {
    for (const k of SAID) if (host.attributes[k] !== undefined) made.doc.setAttribute(made.id, k, host.attributes[k]!);
    await io.store.writeText(made.rel, made.doc.serialize());
  }
  await repin(io, name, slot, first, (id) => renamedId(id, slot, first));
  await reanchorMoments(io, name, slot, first);
  const { cut } = await splitApart(io, name, first, at, next);
  return { cut, first, next };
}

/** Every anchor held to a moment of `from`'s footage (`moment:<from>/…`, on a host or a cue) held to `to`'s instead: the scene its footage plays in now. */
async function reanchorMoments(io: CompositionFolders, name: string, from: string, to: string): Promise<void> {
  const record = await io.writable(name);
  const held = new RegExp(`(\\sdata-anchor(?:-end)?=")moment:${escapeRe(from)}/`, "g");
  const rels = [io.rel(name, "index.html"), ...(await Promise.all(slotsOf(record.shots).map((slot) => sceneRel(io, name, slot))))];
  for (const rel of new Set(rels)) {
    const text = await io.store.readText(rel);
    if (!text?.includes(`moment:${from}/`)) continue;
    const next = text.replace(held, `$1moment:${to}/`);
    if (next !== text) await io.store.writeText(rel, next);
  }
}

/**
 * A scene split at `at` beside itself, at its own level: it ends there, and a new scene after it (`next`,
 * else a free slot) starts there in the footage, at its speed, with its own copy of the footage's data and
 * of every cue. What a range cut through a scene does; inside a holder, what a split does.
 */
export async function splitApart(io: CompositionFolders, name: string, slot: string, at: number, named?: string): Promise<{ cut: number; next: string }> {
  const { record, shot, siblings } = await sceneOf(io, name, slot);
  const { cut, s } = await splittable(io, name, shot, at);
  const next = named ?? freeSlot(slot, takenSlots(record, await io.around(name)));

  // Its footage's data, copied for the new scene, keyed by the new slot.
  await copyFootageData(io, name, slot, next);

  // A cue the cut runs through plays on as a piece on each side (a cue ends with its scene): both say which cue they are.
  const through = s.doc.getElements().filter((el) => {
    const a = el.attributes;
    if (!a["data-cue"] || a["data-start"] === undefined || a["data-hidden"] !== undefined) return false;
    const start = Number(a["data-start"]);
    return start < cut - EPS && start + Number(a["data-duration"] ?? 0) > cut + EPS;
  });
  for (const el of through) s.doc.setAttribute(el.id, PIECE_OF, el.attributes[PIECE_OF] ?? el.attributes.id ?? el.id);

  // The new scene: the old one's file under its slot, its head at the cut.
  const after = await openComposition(renamedScene(s.doc.serialize(), slot, next));
  const video = footageOf(after, next);
  if (video) after.setAttribute(video.id, "data-media-start", String(r3(s.head + cut * s.rate)));
  retimeCues(after, (t) => t - cut, 1);
  const afterRoot = after.getRootElements()[0];
  if (afterRoot) after.setAttribute(afterRoot.id, "data-duration", String(r3(shot.seconds - cut)));
  await io.store.writeText(io.rel(name, sceneFile(next, undefined)), after.serialize());

  // The old one ends at the cut, and so do the pieces of a cue it ran through (their ends held to nothing now).
  for (const el of through) {
    s.doc.setTiming(el.id, { duration: r3(cut - Number(el.attributes["data-start"])) });
    s.doc.setAttribute(el.id, "data-anchor-end", null);
  }
  const host = await hostOf(io, name, slot);
  siblings.splice(siblings.indexOf(shot) + 1, 0, { ...shot, slot: next, seconds: r3(shot.seconds - cut) });
  await lengthen(io, name, record, shot, s.doc, s.root?.id, cut);
  await io.store.writeText(s.rel, s.doc.serialize());
  await syncHosts(io, name, record);
  // The new scene says what the old one said of its clip, and takes its variables' values.
  const made = await hostIn(io, name, next);
  if (made && host) {
    for (const k of SAID) if (host[k] !== undefined) made.doc.setAttribute(made.id, k, host[k]!);
    await io.store.writeText(made.rel, made.doc.serialize());
  }
  return { cut, next };
}

/** A level's scenes in a new order, given whole, every scene of it once: the top level, or the scenes inside `within`. A holding scene moves with everything inside it. */
export function setOrder(io: CompositionFolders, name: string, slots: string[], within?: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const level = levelIn(record, within, name);
    const have = level.map((s) => s.slot);
    if (slots.length !== have.length || new Set(slots).size !== slots.length || slots.some((s) => !have.includes(s))) {
      throw new CompositionError(400, `An order names every scene of ${within === undefined ? `"${name}"` : within} once: ${have.join(", ")}.`);
    }
    const before = recordSpans(record.shots);
    await adoptIfNeeded(io, name);
    level.splice(0, level.length, ...slots.map((slot) => level.find((s) => s.slot === slot)!));
    await io.writeRecord(name, record);
    await syncHosts(io, name, record);
    const after = recordSpans(record.shots);
    await followClipsIn(io, name, before, after);
    await dropOwnWordPins(io, name);
    return io.editRead(name, `Composition: ${name}, ${within === undefined ? "scenes" : `${within}'s scenes`} in a new order`);
  });
}

/** Several cue elements' times at once (a picked few dragged together), as one change. */
export function setTimes(io: CompositionFolders, name: string, edits: ElementTimes["edits"]): Promise<CompositionDetail> {
  return io.one(name, async () => {
    await io.record(name);
    const bySlot = new Map<string, ElementTimes["edits"]>();
    for (const e of edits) bySlot.set(e.slot, [...(bySlot.get(e.slot) ?? []), e]);
    const docs: { rel: string; doc: Doc }[] = [];
    for (const [slot, list] of bySlot) {
      const host = await hostOf(io, name, slot);
      if (!host) throw new CompositionError(404, `"${name}" has no scene "${slot}".`);
      const rel = io.rel(name, sceneFile(slot, host));
      const doc = await openComposition((await io.store.readText(rel)) ?? "");
      for (const e of list) {
        const el = doc.getElements().find((x) => x.attributes.id === e.id && x.attributes["data-cue"]);
        if (!el) throw new CompositionError(404, `${slot} has no cue "${e.id}".`);
        if ((e.start !== undefined && !(e.start >= 0)) || (e.duration !== undefined && !(e.duration > 0))) throw new CompositionError(400, "A cue starts at 0 or later and lasts longer than 0.");
        unanchorMoved(doc, el, e.start, e.duration);
        doc.setTiming(el.id, { ...(e.start !== undefined ? { start: r3(e.start) } : {}), ...(e.duration !== undefined ? { duration: r3(e.duration) } : {}) });
      }
      docs.push({ rel, doc });
    }
    for (const d of docs) await io.store.writeText(d.rel, d.doc.serialize());
    return io.editRead(name, `Composition: ${name}, ${edits.length} ${edits.length === 1 ? "cue" : "cues"} moved`);
  });
}
