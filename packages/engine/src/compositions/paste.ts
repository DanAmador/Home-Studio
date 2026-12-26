import type { AudioClip, CompositionDetail, PasteItems, RemoveItems } from "@homestudio/contract/api";
import { copiesOf, freeSlot, pasteAsked, pasteNames, pastedPin, pastedText, pastedWords, pasteTrack, playingAt } from "@homestudio/contract/hand-edits";
import { canLift, keepAbove, leavesOf, overAt, placedLeaves, ROWS, rowTaken, slotsOf, sumUp } from "@homestudio/contract/scenes";
import { openComposition } from "@hyperframes/sdk";
import { anchorRef, parseAnchor } from "./anchor-ref";
import { dropOwnWordPins } from "./anchors";
import { adoptIfNeeded, audioOf, bringSound, followClipsIn, freeSounds, makeRoomIn, type PastedSound, pasteSoundsIn, recordSpans, rootIds, soundFirst, stepOf } from "./audio";
import { elementHtml, PIECE_OF } from "./cues";
import { cueElement } from "./elements";
import { type AboveRecord, CompositionError, type CompositionFolders, r3, type ShotRecord } from "./record";
import { copyFootageData, renamedScene, TRIMMED } from "./retime";
import { hostIn, mountOverlay, overlaysIn, SAID, sceneRel, syncHosts } from "./root";
import { newSlot, removeItems } from "./scenes";
import { clipPlaceIn, rowsFull, takenSlots } from "./tree";

/**
 * Copies put into a composition (editor-by-hand 825): clips, sounds and cue elements together, as one change, from this
 * composition or another. A clip's copy is a clip of its own from then on, as a split's second half is: its own file, its
 * own copy of its footage's data, its cues and the blocks over it, its title and how it fits each format, and its own copy
 * of the sounds linked to it. What only the original can be held to stays behind: a pinned start, the joint with the clip
 * before, a cue's pin to a word that isn't copied with it. The naming and the rules both sides must share are
 * `hand-edits.ts`'s, so the page shows the same paste.
 */

type Doc = Awaited<ReturnType<typeof openComposition>>;
type Attributes = Readonly<Record<string, string>>;

/** What is copied, read whole from the composition it is in before anything is written. */
export interface Copied {
  name: string;
  shots: ShotRecord[];
  above: AboveRecord[];
  /** Each clip asked for, in the order asked. */
  clips: ShotRecord[];
  /** Of every clip under those, by slot. */
  files: Map<string, string>;
  says: Map<string, Record<string, string>>;
  over: Map<string, { id: string; block: string; at: number; seconds: number; html: string }[]>;
  /** Every sound there, as `audioOf` lists them, each with the clip it goes with. */
  sounds: (AudioClip & { from: number; attributes: Attributes; voice: boolean })[];
  texts: { slot: string; id: string; el: Awaited<ReturnType<typeof cueElement>>["el"] }[];
}

export async function pasteItems(io: CompositionFolders, name: string, items: PasteItems): Promise<CompositionDetail> {
  const { clips = [], sounds = [], texts = [], before, after } = items;
  if (clips.length + sounds.length + texts.length === 0) throw new CompositionError(400, "Say what to paste: clips, sounds or cue elements.");
  if (before !== undefined && after !== undefined) throw new CompositionError(400, "Clips go before one clip or after one: say `before` or `after`, not both.");
  if ([...sounds, ...texts].some(({ start }) => !(Number.isFinite(start) && start >= 0))) throw new CompositionError(400, "A sound or a cue is pasted at 0 s or later.");
  for (const { start, row } of clips) {
    if (start === undefined && row !== undefined) throw new CompositionError(400, "A clip pasted in a row above needs its `start`.");
    if (start !== undefined && !(Number.isFinite(start) && start >= 0)) throw new CompositionError(400, "A clip is pasted at 0 s or later.");
    if (row !== undefined && !(Number.isInteger(row) && row >= 1 && row <= ROWS)) throw new CompositionError(400, `The rows above the main one are 1 to ${ROWS}.`);
  }
  const from = items.from ?? name;
  if (items.cut) return io.one(name, async () => pasteIn(io, name, items, ofCut(io, from, items, from !== name)));
  if (from === name) return io.one(name, async () => pasteIn(io, name, items, await copiedFrom(io, name, items, false)));
  // Read in its own queue, so none of its edits lands halfway through, and before this one's starts.
  const copied = await io.one(from, () => copiedFrom(io, from, items, true));
  return io.one(name, () => pasteIn(io, name, items, copied));
}

/**
 * Clips, sounds and cue elements deleted together and kept as they were, to be pasted here or in another composition as
 * often as asked (`PasteItems.cut`), an Undo between them or not. Their footage's data and sound files stay on disk for
 * Undo, so only what is in files the delete takes away is held.
 */
export async function cutItems(io: CompositionFolders, name: string, items: RemoveItems): Promise<CompositionDetail> {
  const { slots = [], sounds = [], texts = [] } = items;
  let took: Copied | null = null;
  const d = await removeItems(io, name, items, async () => {
    const at = { start: 0 };
    took = await copiedFrom(io, name, { clips: slots.map((slot) => ({ slot })), sounds: sounds.map((id) => ({ id, ...at })), texts: texts.map((t) => ({ ...t, ...at })) }, false);
  });
  if (took) io.cuts.set(name, took);
  return d;
}

/** What the last cut of a composition took, in the order it is asked for now. */
function ofCut(io: CompositionFolders, name: string, items: PasteItems, away: boolean): Copied {
  const { clips = [], sounds = [], texts = [] } = items;
  const cut = io.cuts.get(name);
  const gone = () => new CompositionError(409, `What was cut from "${name}" isn't kept any more: undo the cut, then cut again.`);
  if (!cut) throw gone();
  if (sounds.some(({ id }) => !cut.sounds.some((s) => s.id === id))) throw gone();
  const copied: Copied = {
    ...cut,
    clips: clips.map(({ slot }) => cut.clips.find((c) => c.slot === slot) ?? raise(gone())),
    texts: texts.map((t) => cut.texts.find((x) => x.slot === t.slot && x.id === t.id) ?? raise(gone())),
  };
  mayGo(copied, items, away);
  return copied;
}
const raise = (error: Error): never => {
  throw error;
};

async function copiedFrom(io: CompositionFolders, name: string, items: PasteItems, away: boolean): Promise<Copied> {
  const { clips = [], sounds = [], texts = [] } = items;
  const record = structuredClone(clips.length ? await io.writable(name) : await io.record(name));
  const elements = (await io.lookIndex(name)).getElements();
  const audio = audioOf(elements, []);
  const leaves = audio.clips.some((c) => c.unmatched) ? placedLeaves((await io.read(name)).shotsInOrder) : [];
  const copied: Copied = {
    name,
    shots: record.shots,
    above: record.above ?? [],
    clips: clips.map(({ slot }) => clipPlaceIn(record, slot, name).scene),
    files: new Map(),
    says: new Map(),
    over: new Map(),
    sounds: audio.clips.map((c) => {
      const attributes = elements.find((e) => e.tag === "audio" && e.attributes.id === c.id)!.attributes;
      return { ...c, from: r3((c.fileFrom ?? 0) + c.mediaStart), attributes, clip: c.unmatched ? stepOf(attributes, leaves) || null : c.clip, voice: audio.tracks.some((t) => t.n === c.track && t.voice) };
    }),
    texts: [],
  };
  for (const { id } of sounds) if (!copied.sounds.some((s) => s.id === id)) throw new CompositionError(404, `"${name}" has no audio clip "${id}".`);
  const leafSlots = new Set(leavesOf(copied.clips).map((l) => l.scene.slot));
  for (const slot of new Set(slotsOf(copied.clips))) {
    const host = await hostIn(io, name, slot);
    copied.says.set(slot, Object.fromEntries(Object.entries(host?.attributes ?? {}).filter(([k]) => SAID.test(k))));
    const over = [];
    for (const o of host ? overlaysIn(host.doc) : []) if (o.over === slot) over.push({ ...o, html: (await io.store.readText(io.rel(name, `compositions/${o.id}.html`))) ?? "" });
    copied.over.set(slot, over);
    if (!leafSlots.has(slot)) continue;
    const html = await io.store.readText(await sceneRel(io, name, slot));
    if (html === null) throw new CompositionError(409, `${slot} has no file yet, so there is nothing to copy.`);
    copied.files.set(slot, html);
  }
  mayGo(copied, items, away);
  for (const { slot, id } of texts) copied.texts.push({ slot, id, el: (await cueElement(io, name, slot, id)).el });
  return copied;
}

/** Refuses what can't be pasted where it's asked. */
function mayGo(copied: Copied, { clips = [] }: PasteItems, away: boolean): void {
  const { name } = copied;
  for (const { scene } of leavesOf(copied.clips)) {
    const copies = copiesOf(scene, copied.over.get(scene.slot)!.length > 0);
    if (copies === "nowhere") throw new CompositionError(409, `${scene.slot} plays ${scene.composition ? `the composition ${scene.composition}` : "a scene"} that HyperFrames can play only once in a composition, so it can't be pasted.`);
    if (away && copies !== "anywhere") throw new CompositionError(409, `${scene.slot} plays more than a recording, so it stays in "${name}": only a clip of a recording can be pasted into another composition.`);
  }
  if (away && slotsOf(copied.clips).some((slot) => copied.over.get(slot)!.length)) throw new CompositionError(409, `A block with something over it stays in "${name}": only clips of recordings can be pasted into another composition.`);
  for (const [i, { slot, start }] of clips.entries()) if (start !== undefined && !canLift(copied.clips[i]!, copied.over.get(slot)!.length > 0)) throw new CompositionError(409, `${slot} goes on the main row: only a clip of a recording, with no block over it, goes in a row above.`);
}

/** The paste made and committed. All of it is worked out first, then the sound is written, then the rest: refused, nothing has changed. */
async function pasteIn(io: CompositionFolders, name: string, items: PasteItems, copied: Copied): Promise<CompositionDetail> {
  const { clips = [], sounds = [], texts = [], before, after } = items;
  const away = copied.name !== name;
  const own = clips.length ? await io.writable(name) : await io.record(name);
  const record = structuredClone(own);
  const beside = before ?? after;
  const index = beside === undefined ? record.shots.length : record.shots.findIndex((s) => s.slot === beside) + (after === undefined ? 0 : 1);
  if (beside !== undefined && !record.shots.some((s) => s.slot === beside)) throw new CompositionError(404, `"${name}" has no scene "${beside}" on its main row.`);

  // The names: those asked for checked, then a free one for the rest.
  const here = audioOf((await io.lookIndex(name)).getElements(), []);
  const cut = items.cut ? [...slotsOf(copied.shots), ...copied.above.map((c) => c.slot), ...copied.sounds.flatMap((c) => [c.id, c.wordsOf])] : [];
  const taken = [...takenSlots(record, await io.around(name)), ...(await rootIds(io, name)), ...cut];
  const slotNames = clips.flatMap(({ slot, as, names = {} }, i) => {
    const held = new Set(slotsOf([copied.clips[i]!]).filter((s) => s !== slot));
    return [...(as !== undefined ? [as] : []), ...Object.entries(names).flatMap(([k, v]) => (held.has(k) ? [v] : []))];
  });
  slotNames.forEach((slot, i) => newSlot(name, slot, [...taken, ...slotNames.slice(0, i)]));
  const soundNames = pasteAsked({ clips, sounds });
  for (const slot of slotNames) soundNames.splice(soundNames.indexOf(slot), 1);
  await freeSounds(io, name, [...slotNames, ...soundNames], taken);
  const names = pasteNames({ clips, sounds }, { clips: [...copied.shots, ...copied.above], sounds: copied.sounds }, [...taken, ...here.clips.map((c) => c.wordsOf)]);
  if (!names) throw new CompositionError(400, "`names` calls what comes with a clip: the sounds linked to it, and the clips it holds.");

  // The new clips, in the record and as the files they'll be.
  const spans = recordSpans(own);
  const docs = new Map<string, Doc>();
  const says: Record<string, Record<string, string>> = {};
  const size = away ? await io.ownSize(name) : null;
  const copyOf = async (scene: ShotRecord, i: number): Promise<ShotRecord> => {
    const slot = names.clips[i]!.get(scene.slot)!;
    says[slot] = copied.says.get(scene.slot)!;
    const file = copied.files.get(scene.slot);
    if (file !== undefined) docs.set(slot, await sceneCopy(file, scene, slot, names.clips[i]!, names.linked[i]!, copied, name, size));
    const inside: ShotRecord[] = [];
    for (const s of scene.scenes ?? []) inside.push(await copyOf(s, i));
    const { row: _, over: __, at: ___, ...clip } = structuredClone(scene) as ShotRecord & Partial<AboveRecord>;
    return { ...clip, slot, ...(scene.scenes ? { scenes: inside } : {}) };
  };
  const came: ShotRecord[] = [];
  for (const [i, scene] of copied.clips.entries()) came.push(await copyOf(scene, i));
  record.shots.splice(index, 0, ...came.filter((_, i) => clips[i]!.start === undefined));
  sumUp(record.shots);
  keepAbove(spans, record.shots, record.above ?? []);
  const raised: string[] = [];
  for (const [i, { start, row }] of clips.entries()) {
    if (start === undefined) continue;
    const clip: AboveRecord = { ...came[i]!, row: 0, ...overAt(record.shots, r3(start), came[i]!.seconds) };
    const others = [...recordSpans(record).values()];
    const at = recordSpans({ shots: record.shots, above: [clip] }).get(clip.slot)!.start;
    const free = Array.from({ length: ROWS }, (_, n) => n + 1).find((n) => n >= (row ?? 1) && !rowTaken(n, at, clip.seconds, others));
    if (free === undefined) throw rowsFull();
    record.above = [...(record.above ?? []), { ...clip, row: free }];
    raised.push(clip.slot);
  }
  const now = recordSpans(record);

  // The sounds that come with the clips, as far from their starts as they were, then those put down by themselves.
  const tracks = here.tracks.map(({ n, voice }) => ({ n, voice }));
  const onTrack = (s: Copied["sounds"][number], asked?: number) => {
    const n = asked ?? (away ? pasteTrack(tracks, { n: s.track, voice: s.voice }) : s.track);
    const voice = (away || !!items.cut) && s.voice;
    if (!tracks.some((t) => t.n === n)) tracks.push({ n, voice });
    tracks.sort((a, b) => a.n - b.n);
    return { track: n, voice };
  };
  const were = recordSpans(copied);
  type Down = PastedSound & { file: string };
  const down: Down[] = names.linked.flatMap((linked, i) =>
    copied.sounds.flatMap((s) => {
      const id = linked.get(s.id);
      if (id === undefined) return [];
      const clip = names.clips[i]!.get(s.clip!)!;
      const start = r3(Math.max(0, now.get(clip)!.start + s.start - were.get(s.clip!)!.start));
      return [{ id, start, clip, wordsOf: pastedWords(copied.sounds, linked, s), file: s.file, attributes: s.attributes, ...onTrack(s) }];
    }),
  );
  const alone = (): Down[] =>
    sounds.map(({ id, start, track }, i) => {
      const s = copied.sounds.find((x) => x.id === id)!;
      const as = names.sounds[i]!;
      return { id: as, start: r3(start), clip: null, wordsOf: as, file: s.file, attributes: s.attributes, ...onTrack(s, track) };
    });

  // The cue elements, each on the clip that plays at its moment, a new one or one that was there.
  const files = new Map<string, Doc>();
  if (texts.length) {
    const leaves: readonly { slot: string; start: number; seconds: number }[] = record.source ? placedLeaves((await io.read(name)).shotsInOrder) : leavesOf(record.shots).map((l) => ({ slot: l.scene.slot, ...now.get(l.scene.slot)! }));
    for (const [i, text] of texts.entries()) {
      const clip = playingAt(leaves, text.start);
      if (!clip) throw new CompositionError(400, `"${name}" plays no clip at ${text.start} s to put a cue on.`);
      let doc = docs.get(clip.slot);
      if (!doc) {
        const rel = await sceneRel(io, name, clip.slot);
        doc = files.get(rel) ?? (await openComposition((await io.store.readText(rel)) ?? ""));
        files.set(rel, doc);
      }
      addText(doc, copied.texts[i]!.el, text, clip, { from: copied.name, to: name });
    }
  }

  await soundFirst(io, name, async () => {
    if (clips.length + sounds.length === 0) return;
    await adoptIfNeeded(io, name);
    if (clips.length) await followClipsIn(io, name, spans, now);
    const at = new Map<string, string>();
    const put = async (some: Down[]) => {
      if (away) for (const { file } of some) if (!at.has(file)) at.set(file, await bringSound(io, copied.name, name, file));
      await pasteSoundsIn(io, name, some.map((s) => ({ ...s, file: at.get(s.file) ?? null })));
    };
    await put(down);
    if (raised.length) {
      await makeRoomIn(io, name, raised);
      tracks.splice(0, tracks.length, ...audioOf((await io.lookIndex(name)).getElements(), []).tracks.map(({ n, voice }) => ({ n, voice })));
    }
    await put(alone());
  });
  for (const [slot, doc] of docs) await io.store.writeText(io.rel(name, `compositions/${slot}.html`), doc.serialize());
  for (const [rel, doc] of files) await io.store.writeText(rel, doc.serialize());
  if (clips.length) {
    for (const map of names.clips) for (const [was, slot] of map) if (docs.has(slot)) await copyFootageData(io, copied.name, was, slot, name);
    await io.writeRecord(name, record);
    await syncHosts(io, name, record, says);
    for (const map of names.clips) {
      for (const [was, slot] of map) {
        for (const o of copied.over.get(was)!) await mountOverlay(io, name, slot, { block: o.block, at: o.at, seconds: o.seconds, file: (id) => ownScene(o.html, o.id, id) });
      }
    }
  }
  if (clips.length + sounds.length) await dropOwnWordPins(io, name);
  const said = [...came.map((s) => s.slot), ...names.sounds.map((id) => `audio ${id}`), ...texts.map((t) => `cue ${t.id}`)];
  return io.editRead(name, `Composition: ${name}, ${said.length === 1 ? said[0] : `${said.length} things`} pasted${away ? ` from ${copied.name}` : ""}`);
}

/** A clip's file as its copy's: every name its own, each cue a cue by itself, held to what was copied with it or to nothing. */
async function sceneCopy(html: string, scene: ShotRecord, slot: string, slots: ReadonlyMap<string, string>, linked: ReadonlyMap<string, string>, from: Copied, to: string, size: { width: number; height: number } | null): Promise<Doc> {
  const own = scene.authored ? ownScene(html, scene.slot, slot) : renamedScene(html, scene.slot, slot);
  const doc = await openComposition(own.replaceAll(`refs/composition/${from.name}/`, `refs/composition/${to}/`));
  if (size) doc.dispatch({ type: "setCompositionMetadata", ...size });
  for (const el of doc.getElements()) {
    if (el.attributes[PIECE_OF] !== undefined) doc.setAttribute(el.id, PIECE_OF, null);
    for (const attribute of ["data-anchor", "data-anchor-end"]) {
      const a = parseAnchor(el.attributes[attribute]);
      if (!a) continue;
      const pin = pastedPin(a.moment ? { moment: a.moment } : { clip: a.clip }, slots, linked, from.sounds);
      doc.setAttribute(el.id, attribute, pin && anchorRef(pin.clip ? `${pin.clip}:${a.id}` : `moment:${pin.moment}`, a.edge, a.frames));
    }
  }
  return doc;
}

/** `renamedScene` for HTML someone wrote: its style and its script name its elements by their ids, so those are renamed there too. */
function ownScene(html: string, from: string, to: string): string {
  const ids = [...html.matchAll(/\sid=(["'])(.*?)\1/g)].map((m) => m[2]!).filter((id) => id !== from && !id.startsWith(`${from}-`));
  const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let out = renamedScene(html, from, to)
    .replace(new RegExp(`#${escaped(from)}(?![\\w-])`, "g"), `#${to}`)
    .replace(new RegExp(`((?:data-composition-id|data-hs-slot)=|__timelines\\[)'${escaped(from)}'`, "g"), `$1'${to}'`)
    .replace(new RegExp(`(getElementById\\(\\s*["'\`])${escaped(from)}(?=["'\`-])`, "g"), `$1${to}`);
  for (const id of new Set(ids)) {
    out = out.replace(new RegExp(`#${escaped(id)}(?![\\w-])`, "g"), `#${to}-${id}`).replace(new RegExp(`(getElementById\\(\\s*["'\`])${escaped(id)}(?=["'\`])`, "g"), `$1${to}-${id}`);
  }
  return out;
}

/** A cue element put on a clip at a second of the composition, held to nothing and shown whole. */
function addText(doc: Doc, el: Copied["texts"][number]["el"], text: NonNullable<PasteItems["texts"]>[number], clip: { slot: string; start: number }, refs: { from: string; to: string }): void {
  const ids = doc.getElements().flatMap((e) => e.attributes.id ?? []);
  if (text.as !== undefined) newSlot(clip.slot, text.as, ids);
  const attributes: Record<string, string> = { ...el.attributes, id: text.as ?? freeSlot(pastedText(text, clip.slot), ids), "data-start": String(r3(text.start - clip.start)) };
  for (const k of [PIECE_OF, "data-anchor", "data-anchor-end", "data-trimmed-from", "data-hf-id"]) delete attributes[k];
  if (attributes["data-hidden"] === TRIMMED) delete attributes["data-hidden"];
  doc.addElement(doc.getRootElements()[0]?.id ?? null, 999, elementHtml(el, attributes).replaceAll(`refs/composition/${refs.from}/`, `refs/composition/${refs.to}/`));
}
