import { existsSync } from "node:fs";
import { writeAtomic } from "./atomic";
import { readFile, rm, writeFile } from "node:fs/promises";
import { scratchRoot } from "../scratch";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { AddedRecording, AddRecordings, CompositionDetail, Recording, RecordingSpan, Transcript } from "@homestudio/contract/api";
import { addAsks, addRefusal, placesAbove, playsFor, voiceTrack, voiceWindow } from "@homestudio/contract/hand-edits";
import { findScene, isHolding, keepAbove, overAt, ROWS_FULL, sumUp } from "@homestudio/contract/scenes";
import { slug } from "../experiments";
import { LibraryError, type Library } from "../library";
import { speakWords } from "./languages";
import { dropOwnWordPins } from "./anchors";
import { freshRuntime } from "./continuous";
import { adoptIfNeeded, audioOf, lockedTracks, fileIn, followClipsIn, freeSounds, keepFile, keepVoice, type LinkedVoice, linkedVoicesIn, makeRoomIn, mustBeFree, type PastedSound, pasteSoundsIn, peaksOf, placeVoice, recordSpans, repointVoiceIn, rootIds, type SceneSpan, soundFirst, voiceFileOf } from "./audio";
import { carryEdits, readMade, transcribe, transcriptPath } from "./transcript";
import { dataRef, dataScript, slotHtml } from "./project";
import { CompositionError, type CompositionFolders, hashOf, r3, type ShotRecord } from "./record";
import { settleFilmsIn } from "./recording-film";
import { sceneFile, syncHosts } from "./root";
import { freeSlot, newSlot } from "./scenes";
import { levelEnd } from "./level";
import { everyLeaf, levelIn, resum, rowsFull, takenSlots } from "./tree";

/**
 * A library recording put on a composition (HomeStudio#112, ADR 0005). A recording with a picture
 * becomes a scene that plays it by reference (`refs/library/<folder>/<file>`), as long as it is, with
 * no producer and no shot; only its data track, an empty script keyed by the slot, is written into the
 * composition. A recording with a voice also puts its voice on a voice track under the scene, with its
 * words when the library has heard them. All of it is one change.
 *
 * The voice is cut once from the recording as a small sound file in the composition's `audio/` (not
 * a reference: the voice track, its transcript, the captions and the word cuts work on files there).
 * The scene's own picture is muted, so the voice is heard once. Its clip names the recording it is the voice
 * of (`data-hs-recording`), which is how a word cut finds the scene to cut the picture of (`word-cut.ts`).
 *
 * A photo (editor-by-hand 839) is a scene too: 5 s of it at first (`PHOTO_SECONDS`), without sound, and as long as it's made.
 *
 * `called` names the scene's slot (a bit's scene is named for its bit); it is slugged and made unique like any slot.
 *
 * With a `span`, a slice of the recording: the scene plays from `span.from` for `to - from` seconds of it
 * (its head is `from`, as a trimmed scene's is) and its voice clip plays the same slice of the one voice file
 * the composition keeps of that recording, so a set cut into many bits has one file and a scene and a clip for
 * each. Both stay in step, which a word cut needs.
 *
 * The voice of a slice is cut as a slice (318): the span and a little either side of it (`voiceWindow`), a file of its own that begins at the
 * recording's `base` second (the clip's `data-hs-file-from`, which a word cut reads to keep its seconds in step with the scene's),
 * and the words the library heard are cut to it with their ids as the recording has them, so none is heard again. A later slice
 * the file covers plays it; one it doesn't gets a file of its own. The clip's `mediaStart` is in the file's seconds.
 *
 * `addRecording` puts one at the end; `addRecordings` a list at a place, under the names it is given.
 */

/** The words the library heard in a recording, kept beside a composition's sound file cut from its voice. */
export async function takeWords(io: CompositionFolders, library: Library, name: string, file: string, recording: string, window?: RecordingSpan): Promise<void> {
  const words = await library.transcriptOf(recording);
  await writeAtomic(`${fileIn(io, name, file)}.transcript.json`, JSON.stringify({ ...(window ? sliced(words, window) : words), file }, null, 1));
}

/** A transcript cut to a window of the recording (its words, pauses and quiets whose middle is in it), in the window's own seconds; word ids stay the recording's, which `cut_words` names. */
function sliced(t: Transcript, win: RecordingSpan): Transcript {
  const length = r3(win.to - win.from);
  const cut = <T extends { start: number; end: number }>(xs: T[]): T[] =>
    xs.filter((x) => (x.start + x.end) / 2 >= win.from && (x.start + x.end) / 2 < win.to).map((x) => ({ ...x, start: r3(Math.max(0, x.start - win.from)), end: r3(Math.min(length, x.end - win.from)) }));
  return { ...t, seconds: length, words: cut(t.words), silences: cut(t.silences), ...(t.quiets ? { quiets: cut(t.quiets) } : {}) };
}

/** What the library refused, as the composition's refusal; anything else as it is. */
const refusal = (error: unknown): unknown => (error instanceof LibraryError ? new CompositionError(error.status === 507 ? 409 : error.status, error.message) : error);

/** Where a composition's voices come from: the library, and who gives a file its words when the library is still hearing its recording. */
export interface VoiceSource {
  library: Library | null;
  hear(name: string, file: string, recording: string, library: Library, window: RecordingSpan): void;
}

/** A clip about to be let out: the scenes whose linked sound goes with it (`slots`), and by how much of the timeline at its head or its end. */
export interface LetOut {
  slots: ReadonlySet<string>;
  by: number;
  at: "head" | "end";
}

/**
 * Before a clip is let out (editor-by-hand 822), inside a change already queued: when its linked sound will play seconds its file
 * doesn't hold, the voice is cut again from the recording with those too (and a little past them), and every piece that played the old
 * file plays the new one, its words with the ids they had. The new file has a name of its own, since `audio/` is out of the
 * history: Undo goes back to the old one. With the recording gone it's refused, before the edit writes anything.
 */
export async function reachSoundIn(io: CompositionFolders, source: VoiceSource, name: string, spans: ReadonlyMap<string, SceneSpan>, out: LetOut): Promise<void> {
  if (!(out.by > 1e-6)) return;
  const files = new Map<string, LinkedVoice[]>();
  for (const v of await linkedVoicesIn(io, name, out.slots, spans)) files.set(`${v.file} ${v.recording}`, [...(files.get(`${v.file} ${v.recording}`) ?? []), v]);
  for (const voices of files.values()) {
    const { recording, file, base } = voices[0]!;
    const holds = { from: base, to: r3(base + (await peaksOf(io, name, file)).seconds) };
    const needs = voices.map((v) => (out.at === "head" ? { from: v.base + v.from - out.by * v.rate, to: v.base + v.to } : { from: v.base + v.from, to: v.base + v.from + (spans.get(v.clip)!.seconds - v.lag + out.by) * v.rate }));
    const rec = await source.library?.read(recording).catch((error: unknown) => {
      if (error instanceof LibraryError && error.status === 404) return null;
      throw refusal(error);
    });
    const gone = !rec || rec.missing;
    const length = rec?.seconds ?? everyLeaf(await io.record(name)).find((s) => s.recording === recording)?.footage ?? Infinity;
    const from = Math.max(0, Math.min(...needs.map((n) => n.from)));
    const to = Math.min(length, Math.max(...needs.map((n) => n.to)));
    const early = from < holds.from - 0.001;
    // A recording's sound may stop a little before its picture: that isn't sound the file lacks.
    const late = to > holds.to + (to > length - 0.05 ? END_SLACK : 0.05);
    if (!early && !late) continue;
    if (gone) throw new CompositionError(409, `${recording} isn't in the library any more, and only its sound from ${Math.round(holds.from * 10) / 10} s to ${Math.round(holds.to * 10) / 10} s was kept: the clip can't be let out past that.`);
    const wide = voiceWindow({ from, to }, length);
    const window = { from: early ? wide.from : holds.from, to: late ? wide.to : holds.to };
    await recutVoiceIn(io, source, name, recording, { file, holds }, window);
  }
}

/** The most a recording's sound may stop before its picture does, in seconds. ponytail: a guess, past any codec's padding. */
const END_SLACK = 0.5;

/** The scenes that end where this one does, going down: itself, and the last one it holds, and so on. */
export function endingWith(record: { shots: Parameters<typeof findScene>[0] }, slot: string): Set<string> {
  const slots = new Set([slot]);
  for (let s = findScene(record.shots, slot)?.scene; s && isHolding(s); s = s.scenes.at(-1)) slots.add(s.scenes.at(-1)!.slot);
  return slots;
}

/** A voice cut again from its recording over a wider `window`, in the old file's place. */
async function recutVoiceIn(io: CompositionFolders, source: VoiceSource, name: string, recording: string, was: { file: string; holds: RecordingSpan }, window: RecordingSpan): Promise<void> {
  const library = source.library!;
  const scratch = path.join(scratchRoot(), `${randomUUID()}.m4a`);
  let file: string;
  try {
    await library.voiceTo(recording, scratch, window);
    file = (await keepFile(io, name, `${path.basename(recording, path.extname(recording))}.m4a`, await readFile(scratch))).file;
  } catch (error) {
    throw refusal(error);
  } finally {
    await rm(scratch, { force: true });
  }
  if (file === was.file) return;
  const old = await readMade(io, name, was.file);
  const heard = await library.transcriptOf(recording).catch(() => null);
  const words = old ? widened(old, heard, was.holds, window) : heard && sliced(heard, window);
  if (words && !existsSync(transcriptPath(io, name, file))) await writeAtomic(transcriptPath(io, name, file), JSON.stringify({ ...words, file }, null, 1));
  await carryEdits(io, name, was.file, file, r3(was.holds.from - window.from), words?.words ?? []);
  await repointVoiceIn(io, name, recording, { file: was.file, base: was.holds.from }, { file, base: window.from });
  if (heard) return;
  // The library has no words for the stretch: taken when it has heard them, else heard here. Those the old file had stand till then.
  if (library.isHearing(recording)) source.hear(name, file, recording, library, window);
  else if (old && io.transcriber) transcribe(io, name, file, true);
}

/** A file's transcript over a wider window of its recording: its own words with their ids, and the library's (`heard`) for what the file didn't hold. */
function widened(old: Transcript, heard: Transcript | null, holds: RecordingSpan, window: RecordingSpan): Transcript {
  const by = holds.from - window.from;
  const later = <T extends { start: number; end: number }>(x: T): T => ({ ...x, start: r3(x.start + by), end: r3(x.end + by) });
  const all = heard ? sliced(heard, window) : null;
  const own = old.words.map((w) => {
    // A word the old file's edge cut short is whole now.
    const whole = w.start <= 0.001 || w.end >= old.seconds - 0.001 ? all?.words.find((x) => x.id === w.id && x.text === w.text) : undefined;
    return whole ?? later(w);
  });
  const ids = new Set(own.map((w) => w.id));
  let next = 0;
  const fresh = (id: string) => {
    while (ids.has(id)) id = `w${1 + Math.max(next, ...[...ids].map((x) => Number(x.slice(1)) || 0))}`;
    next = Math.max(next, Number(id.slice(1)) || 0);
    ids.add(id);
    return id;
  };
  const added = (all?.words ?? []).filter((w) => (w.start + w.end) / 2 < by || (w.start + w.end) / 2 >= by + holds.to - holds.from).map((w) => ({ ...w, id: fresh(w.id) }));
  const quiets = all ? all.quiets : old.quiets?.map(later);
  return { ...old, seconds: r3(window.to - window.from), words: [...own, ...added].sort((a, b) => a.start - b.start), silences: all ? all.silences : old.silences.map(later), ...(quiets ? { quiets } : {}) };
}

/** The compositions whose scenes play a recording (`<folder>/<file>`). */
export async function playing(io: CompositionFolders, recording: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of await io.folders()) {
    const record = await io.record(name).catch(() => null);
    if (record && everyLeaf(record).some((s) => s.recording === recording)) out.push(name);
  }
  return out;
}

/** A scene's slot as asked for: `called` slugged and short, else the recording's file stem. */
function slotWord(called: string | undefined, stem: string): string {
  const word = called === undefined || called.trim() === "" ? "" : slug(called).slice(0, 60).replace(/-+$/, "");
  return word === "" || word === "none" ? slug(stem) : word;
}

/** What a recording put on a composition came to: the composition, and the sound file its voice is, if it has one, and whether its words came with it. */
export interface Added {
  composition: CompositionDetail;
  voice: AddedVoice | null;
}

export interface AddedVoice {
  file: string;
  words: boolean;
  /** Of a slice, the seconds of the recording its file holds. */
  window?: RecordingSpan;
}

/** A recording read and its voice cut, with nothing written in the composition yet. */
interface Brought {
  rec: Recording;
  /** Its file's name without the ending. */
  stem: string;
  slice: RecordingSpan | undefined;
  /** How long what is put on plays. */
  seconds: number;
  /** Its voice: the bytes cut for it, or a file the composition keeps already, which begins at the recording's `base` second. */
  voice: { bytes: Buffer | null; file: string; base: number; words: Transcript | null } | null;
}

/** A recording checked, then its voice cut with the words the library heard: when it can't be put on (`addRefusal`), that is known before anything is written. */
async function bring(io: CompositionFolders, library: Library, name: string, recording: string, slice?: RecordingSpan, soundOnly?: boolean): Promise<Brought> {
  try {
    const rec = await library.read(recording);
    const refused = addRefusal(rec, slice, soundOnly);
    if (refused) throw new CompositionError(rec.missing ? 409 : 400, refused);
    const stem = path.basename(rec.file, path.extname(rec.file));
    const brought = { rec, stem, slice, seconds: playsFor(rec, slice) };
    if (!rec.voice) return { ...brought, voice: null };
    // A slice of a recording whose voice the composition keeps already plays that file again.
    const kept = slice ? await voiceFileOf(io, name, recording, slice) : null;
    if (kept) return { ...brought, voice: { bytes: null, ...kept, words: null } };
    const win = slice && voiceWindow(slice, rec.seconds);
    const scratch = path.join(scratchRoot(), `${randomUUID()}.m4a`);
    try {
      await library.voiceTo(recording, scratch, win);
      const words = await library.transcriptOf(recording).then((t) => (win ? sliced(t, win) : t), () => null);
      return { ...brought, voice: { bytes: await readFile(scratch), file: `${stem}.m4a`, base: win?.from ?? 0, words } };
    } finally {
      await rm(scratch, { force: true });
    }
  } catch (error) {
    throw refusal(error);
  }
}

/** The scene that plays what was brought, its files written: what the record says of it. */
async function sceneOf(io: CompositionFolders, library: Library, name: string, slot: string, { rec, seconds, slice }: Brought): Promise<ShotRecord> {
  const own = await io.ownSize(name);
  const scene = { slot, producer: "", shot: "", recipe: null, seconds, fps: 30, width: own.width, height: own.height, filmedAt: null, marksHash: hashOf([]), recording: rec.path };
  if (rec.kind === "image") {
    await io.store.writeText(io.rel(name, `shots/${slot}/data.js`), dataScript(slot, 30, rec.width ?? 0, rec.height ?? 0, []));
    await io.store.writeText(io.rel(name, sceneFile(slot, undefined)), slotHtml(slot, own.width, own.height, seconds, [], rec.ref, dataRef(name, slot), 0, undefined, true));
    // A composition made before photos keeps a runtime that would crop one.
    await freshRuntime(io, name);
    // It says no length of its footage: a photo has no end.
    return scene;
  }
  // The recording's own rate and size and as many frames as it has, so the runtime reaches the frame a cue or a camera key names: no row on any of them yet.
  const fps = await library.fpsOf(rec.path);
  await io.store.writeText(io.rel(name, `shots/${slot}/data.js`), dataScript(slot, fps, rec.width ?? own.width, rec.height ?? own.height, [], Math.round(r3(rec.seconds!) * fps)));
  await io.store.writeText(io.rel(name, sceneFile(slot, undefined)), slotHtml(slot, own.width, own.height, seconds, [], rec.ref, dataRef(name, slot), slice?.from ?? 0));
  return { ...scene, footage: r3(rec.seconds!) };
}

/** The file a voice went into, whether it has its words, and which seconds of the recording it holds. */
async function voiceAdded(io: CompositionFolders, name: string, file: string, { voice, slice }: Brought): Promise<AddedVoice> {
  const words = voice!.words !== null || (!voice!.bytes && existsSync(transcriptPath(io, name, file)));
  return { file, words, ...(slice ? { window: { from: voice!.base, to: r3(voice!.base + (await peaksOf(io, name, file)).seconds) } } : {}) };
}

export function addRecording(io: CompositionFolders, library: Library, name: string, recording: string, within?: string, slice?: RecordingSpan, called?: string): Promise<Added> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const level = levelIn(record, within, name);
    const start = levelEnd(record, within, name);
    // Its voice first: if that fails, nothing is written.
    const brought = await bring(io, library, name, recording, slice);
    const { rec, stem, voice } = brought;
    let slot: string | null = null;
    if (rec.kind !== "audio") {
      slot = freeSlot(slotWord(called, stem), takenSlots(record, await io.around(name)));
      level.push(await sceneOf(io, library, name, slot, brought));
      resum(record);
      await io.writeRecord(name, record);
      await syncHosts(io, name, record);
      // The scene loads the recording's shared film in this same change, not in an edit of its own the first time it's opened (HomeStudio#172).
      await settleFilmsIn(io, library, name, record);
    }
    // A composition that doesn't say its language yet speaks the one its first words are in; one the owner set stays.
    if (voice?.words) await speakWords(io, name, voice.words.words.map((w) => w.text));
    if (!voice) {
      await io.edit(name, `Composition: ${name}, ${recording} as ${slot}`);
      return { composition: await io.read(name), voice: null };
    }
    const at = slot ? start : 0;
    const what = slot ? `${recording} as ${slot}, its voice on a voice track` : `${recording} as a voice at ${at} s`;
    const placed = await placeVoice(io, name, voice.file, voice.bytes, at, voice.words, what, { recording, clip: slot ?? "", ...(slice ? { mediaStart: r3(slice.from - voice.base), duration: r3(slice.to - slice.from), fileFrom: voice.base } : {}) });
    return { composition: placed.detail, voice: await voiceAdded(io, name, placed.file, brought) };
  });
}

/** What a list of recordings put on a composition came to: the composition, and each voice with the recording it is of. */
export interface AddedList {
  composition: CompositionDetail;
  voices: (AddedVoice & { recording: string })[];
}

/** One of the list: `called` is a scene's name to make a free one of, for who didn't choose its name (`as`). */
type RecordingToAdd = AddedRecording & { called?: string };
export type RecordingsToAdd = Omit<AddRecordings, "recordings"> & { recordings: RecordingToAdd[] };

/**
 * Recordings put in at a place, whole or a part of each, one after another (editor-by-hand 828): beside a clip of the main
 * row, in a row above, or their sound alone in a sound row. One change, all or none: every one is read, its voice cut and its
 * place found before anything is written, and a refusal names the recording it is about. The rules both sides must share are
 * `hand-edits.ts`'s, so the page shows the same.
 */
export async function addRecordings(io: CompositionFolders, library: Library, name: string, { recordings, ...place }: RecordingsToAdd): Promise<AddedList> {
  const { before, after, start, row, track } = place;
  const refused = addAsks({ recordings, ...place });
  if (refused) throw new CompositionError(400, refused);
  return io.one(name, async () => {
    const inRow = track !== undefined;
    const own = inRow ? await io.record(name) : await io.writable(name);
    const record = structuredClone(own);
    const beside = before ?? after;
    const index = beside === undefined ? record.shots.length : record.shots.findIndex((s) => s.slot === beside) + (after === undefined ? 0 : 1);
    if (beside !== undefined && !record.shots.some((s) => s.slot === beside)) throw new CompositionError(404, `"${name}" has no scene "${beside}" on its main row.`);
    if (start !== undefined && !inRow && record.shots.length === 0) throw new CompositionError(409, `"${name}" has nothing on its main row for a clip to lie over.`);

    const came: Brought[] = [];
    for (const { recording, span } of recordings) came.push(await bring(io, library, name, recording, span, inRow).catch((error: unknown) => naming(recording, error)));

    // The names: those asked for checked, then a free one for the rest.
    const root = await io.lookIndex(name);
    const here = audioOf(root.getElements(), []);
    const taken = [...takenSlots(record, await io.around(name)), ...(await rootIds(io, name)), ...here.clips.map((c) => c.wordsOf)];
    const slots: string[] = [];
    const sounds: string[] = [];
    for (const [i, { recording, as, sound }] of recordings.entries()) {
      try {
        if (!inRow && as !== undefined) taken.push(newSlot(name, as, taken));
        if (came[i]!.voice && sound !== undefined) {
          await freeSounds(io, name, [sound], taken);
          taken.push(sound);
        }
      } catch (error) {
        naming(recording, error);
      }
    }
    const free = (as: string | undefined, base: string) => {
      const id = as ?? freeSlot(base, taken);
      taken.push(id);
      return id;
    };
    for (const [i, { as, called, sound }] of recordings.entries()) {
      if (!inRow) slots.push(free(as, slotWord(called, came[i]!.stem)));
      sounds.push(came[i]!.voice ? free(sound, slug(came[i]!.stem)) : "");
    }

    // Where each goes: refused here, nothing has changed.
    const spans = recordSpans(own);
    const starts: number[] = [];
    if (inRow) {
      let at = r3(start!);
      for (const [i, { seconds }] of came.entries()) {
        try {
          mustBeFree(root, track, at, seconds);
        } catch (error) {
          naming(recordings[i]!.recording, error);
        }
        starts.push(at);
        at = r3(at + seconds);
      }
    }
    const places = start !== undefined && !inRow ? placesAbove(came.map((c) => c.seconds), { start, row }, r3(record.shots.reduce((n, s) => n + s.seconds, 0)), [...spans.values()]) : null;
    if (places === ROWS_FULL) throw rowsFull();
    if (typeof places === "string") throw new CompositionError(409, `The recordings can't go in at ${start} s: ${places}.`);

    const scenes: ShotRecord[] = [];
    if (!inRow) for (const [i, brought] of came.entries()) scenes.push(await sceneOf(io, library, name, slots[i]!, brought));
    if (places) {
      record.above = [...(record.above ?? []), ...scenes.map((s, i) => ({ ...s, row: places.row, ...overAt(record.shots, places.starts[i]!, s.seconds) }))];
    } else if (!inRow) {
      record.shots.splice(index, 0, ...scenes);
      sumUp(record.shots);
      keepAbove(spans, record.shots, record.above ?? []);
    }
    const now = recordSpans(record);

    const voices: AddedList["voices"] = [];
    await soundFirst(io, name, async () => {
      await adoptIfNeeded(io, name);
      await followClipsIn(io, name, spans, now);
      const down: PastedSound[] = [];
      for (const [i, brought] of came.entries()) {
        const { rec, voice, slice, seconds } = brought;
        if (!voice) continue;
        const kept = await keepVoice(io, name, voice.file, voice.bytes, voice.words);
        const mediaStart = r3(Math.max(0, (slice?.from ?? 0) - voice.base));
        const attributes = {
          "data-duration": String(r3(Math.max(0.01, Math.min(seconds, kept.seconds - mediaStart)))),
          ...(mediaStart > 0 ? { "data-media-start": String(mediaStart) } : {}),
          "data-hs-recording": rec.path,
          ...(voice.base > 0 ? { "data-hs-file-from": String(voice.base) } : {}),
        };
        const id = sounds[i]!;
        down.push({ id, wordsOf: id, start: inRow ? starts[i]! : now.get(slots[i]!)!.start, track: track ?? voiceTrack(lockedTracks(root.getElements(), here.tracks)), voice: true, clip: inRow ? null : slots[i]!, attributes, file: kept.file });
        voices.push({ recording: rec.path, ...(await voiceAdded(io, name, kept.file, brought)) });
      }
      await pasteSoundsIn(io, name, down);
      if (places) await makeRoomIn(io, name, slots);
    });
    if (!inRow) {
      await io.writeRecord(name, record);
      await syncHosts(io, name, record);
      await settleFilmsIn(io, library, name, record);
    }
    for (const { voice } of came) if (voice?.words) await speakWords(io, name, voice.words.words.map((w) => w.text));
    await dropOwnWordPins(io, name);
    const what = recordings.length === 1 ? recordings[0]!.recording : `${recordings.length} recordings`;
    const where = inRow ? ` on A${track}` : places ? ` in row ${places.row}` : beside === undefined ? "" : ` ${before === undefined ? "after" : "before"} ${beside}`;
    return { composition: await io.editRead(name, `Composition: ${name}, ${what} put in${where}`), voices };
  });
}

/** What refused one of a list, saying which when it doesn't. */
function naming(recording: string, error: unknown): never {
  if (error instanceof CompositionError && !error.message.includes(recording)) throw new CompositionError(error.status, `${recording}: ${error.message}`);
  throw error;
}
