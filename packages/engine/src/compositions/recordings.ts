import { existsSync } from "node:fs";
import { writeAtomic } from "./atomic";
import { readFile, rm, writeFile } from "node:fs/promises";
import { scratchRoot } from "../scratch";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { CompositionDetail, RecordingSpan, Transcript } from "@homestudio/contract/api";
import { leavesOf } from "@homestudio/contract/scenes";
import { slug } from "../experiments";
import { LibraryError, type Library } from "../library";
import { speakWords } from "./languages";
import { fileIn, peaksOf, placeVoice, voiceFileOf } from "./audio";
import { dataRef, dataScript, slotHtml } from "./project";
import { CompositionError, type CompositionFolders, hashOf, r3 } from "./record";
import { settleFilmsIn } from "./recording-film";
import { sceneFile, syncHosts } from "./root";
import { freeSlot } from "./scenes";
import { levelEnd } from "./level";
import { levelIn, resum, takenSlots } from "./tree";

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
 * `called` names the scene's slot (a bit's scene is named for its bit); it is slugged and made unique like any slot.
 *
 * With a `span`, a slice of the recording: the scene plays from `span.from` for `to - from` seconds of it
 * (its head is `from`, as a trimmed scene's is) and its voice clip plays the same slice of the one voice file
 * the composition keeps of that recording, so a set cut into many bits has one file and a scene and a clip for
 * each. Both stay in step, which a word cut needs.
 *
 * The voice of a slice is cut as a slice (318): the span and `MARGIN` either side of it, a file of its own that begins at the
 * recording's `base` second (the clip's `data-hs-file-from`, which a word cut reads to keep its seconds in step with the scene's),
 * and the words the library heard are cut to it with their ids as the recording has them, so none is heard again. A later slice
 * the file covers plays it; one it doesn't gets a file of its own. The clip's `mediaStart` is in the file's seconds.
 */

/** What a sliced voice keeps of the recording either side of its span, so a word cut or a trim has a little to move into. ponytail: 2 s is a guess; a longer trim past it is refused as past the file's end. */
const MARGIN = 2;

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

/** The compositions whose scenes play a recording (`<folder>/<file>`). */
export async function playing(io: CompositionFolders, recording: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of await io.folders()) {
    const record = await io.record(name).catch(() => null);
    if (record && leavesOf(record.shots).some((l) => l.scene.recording === recording)) out.push(name);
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
  voice: { file: string; words: boolean; /** Of a slice, the seconds of the recording its file holds. */ window?: RecordingSpan } | null;
}

export function addRecording(io: CompositionFolders, library: Library, name: string, recording: string, within?: string, slice?: RecordingSpan, called?: string): Promise<Added> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const level = levelIn(record, within, name);
    let rec;
    try {
      rec = await library.read(recording);
    } catch (error) {
      if (error instanceof LibraryError) throw new CompositionError(error.status === 507 ? 409 : error.status, error.message);
      throw error;
    }
    if (rec.missing) throw new CompositionError(409, `${recording} is linked to ${rec.linked}, which isn't there now.`);
    if (rec.kind === "image") throw new CompositionError(400, `${recording} is a picture: only recordings that play (video, sound) can be put on a composition yet.`);
    const stem = path.basename(rec.file, path.extname(rec.file));
    const start = levelEnd(record, within, name);
    if (rec.kind === "video" && !(rec.seconds && rec.seconds > 0)) throw new CompositionError(400, `${recording} has no length to play.`);
    if (slice) {
      const { from, to } = slice;
      if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from) throw new CompositionError(400, "A span runs from a second of the recording to a later one, 0 or more.");
      if (rec.seconds && to > rec.seconds + 0.05) throw new CompositionError(400, `${recording} is ${r3(rec.seconds)} s long: a span ends within it.`);
    }
    // Its voice first, cut from the recording with the words the library heard: if that fails, nothing is written.
    const voice = path.join(scratchRoot(), `${randomUUID()}.m4a`);
    try {
      let bytes: Buffer | null = null;
      let words: Transcript | null = null;
      // A slice of a recording whose voice the composition keeps already plays that file again.
      const kept = rec.voice && slice ? await voiceFileOf(io, name, recording, slice) : null;
      const win = rec.voice && slice ? { from: r3(Math.max(0, slice.from - MARGIN)), to: r3(rec.seconds ? Math.min(rec.seconds, slice.to + MARGIN) : slice.to + MARGIN) } : undefined;
      if (rec.voice && !kept) {
        try {
          await library.voiceTo(recording, voice, win);
          bytes = await readFile(voice);
          words = await library.transcriptOf(recording).then((t) => (win ? sliced(t, win) : t), () => null);
        } catch (error) {
          if (error instanceof LibraryError) throw new CompositionError(error.status === 507 ? 409 : error.status, error.message);
          throw error;
        }
      }
      let slot: string | null = null;
      if (rec.kind === "video") {
        const own = await io.ownSize(name);
        const seconds = slice ? r3(slice.to - slice.from) : r3(rec.seconds!);
        slot = freeSlot(slotWord(called, stem), takenSlots(record, await io.around(name)));
        // The recording's own rate and size and as many frames as it has, so the runtime reaches the frame a cue or a camera key names: no row on any of them yet.
        const fps = await library.fpsOf(recording);
        await io.store.writeText(io.rel(name, `shots/${slot}/data.js`), dataScript(slot, fps, rec.width ?? own.width, rec.height ?? own.height, [], Math.round(r3(rec.seconds!) * fps)));
        await io.store.writeText(io.rel(name, sceneFile(slot, undefined)), slotHtml(slot, own.width, own.height, seconds, [], rec.ref, dataRef(name, slot), slice?.from ?? 0));
        level.push({ slot, producer: "", shot: "", recipe: null, seconds, fps: 30, width: own.width, height: own.height, filmedAt: null, marksHash: hashOf([]), recording, footage: r3(rec.seconds!) });
        resum(record);
        await io.writeRecord(name, record);
        await syncHosts(io, name, record);
        // The scene loads the recording's shared film in this same change, not in an edit of its own the first time it's opened (HomeStudio#172).
        await settleFilmsIn(io, library, name, record);
      }
      // A composition that doesn't say its language yet speaks the one its first words are in; one the owner set stays.
      if (words) await speakWords(io, name, words.words.map((w) => w.text));
      if (!bytes && !kept) {
        await io.edit(name, `Composition: ${name}, ${recording} as ${slot}`);
        return { composition: await io.read(name), voice: null };
      }
      const at = slot ? start : 0;
      const what = slot ? `${recording} as ${slot}, its voice on a voice track` : `${recording} as a voice at ${at} s`;
      const base = kept ? kept.base : (win?.from ?? 0);
      const placed = await placeVoice(io, name, kept?.file ?? `${stem}.m4a`, bytes, at, words, what, { recording, clip: slot ?? "", ...(slice ? { mediaStart: r3(slice.from - base), duration: r3(slice.to - slice.from), fileFrom: base } : {}) });
      const heard = kept ? existsSync(`${fileIn(io, name, kept.file)}.transcript.json`) : words !== null;
      const window = slice ? { from: base, to: r3(base + (await peaksOf(io, name, placed.file)).seconds) } : undefined;
      return { composition: placed.detail, voice: { file: placed.file, words: heard, ...(window ? { window } : {}) } };
    } finally {
      await rm(voice, { force: true });
    }
  });
}
