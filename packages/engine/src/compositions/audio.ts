import { existsSync } from "node:fs";
import { writeAtomic } from "./atomic";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AudioClip, AudioClipEdit, AudioFile, AudioPeaks, AudioTrack, AudioTrackEdit, CompositionAudio, CompositionDetail, CompositionShot, NewAudioClip, SoundSplit, Transcript } from "@homestudio/contract/api";
import { keptVoice, voiceTrack } from "@homestudio/contract/hand-edits";
import { findScene, isHolding, placedLeaves, placedScenes, type SceneSpan, spansWithAbove, trackWithRoom } from "@homestudio/contract/scenes";
import { soundPlay } from "@homestudio/contract/sound";
import { readRows } from "@homestudio/contract/rows";
import { analyseCarveDuck, analyseCarveDynamics, carveBandsToChain, carveProfile, mixCarveSources } from "@hyperframes/core/audio-carve";
import { defaultAudioFxParams, mintAudioFxNodeId, parseAudioFxChain, serializeAudioFxChain, type HfAudioFxChain, type HfAudioFxNode } from "@hyperframes/core/audio-fx";
import { openComposition } from "@hyperframes/sdk";
import { SHOT_SEGMENT, slug } from "../experiments";
import { Held } from "../held";
import { keptText } from "../kept-files";
import { MediaError, sound } from "../media";
import { stampOf } from "../remembered";
import { dropOwnWordPins } from "./anchors";
import { CompositionError, type CompositionFolders, type CompositionRecord, r3, type ShotRecord } from "./record";
import { isAboveHost } from "./root";
import { readTranscript, stateOf } from "./transcript";
import { carveBands } from "./carve-bands";
import type { Look } from "./look";
import { clipIn } from "./tree";

/**
 * A composition's sound on its timeline (HomeStudio#103), HyperFrames' own all through: HomeStudio
 * has no audio engine, it writes the elements HyperFrames mixes in preview and render.
 *
 * - A **clip** is an `<audio>` in the root (`index.html`), so every format plays it: `data-start`,
 *   `data-duration` in seconds of the composition and `data-media-start` in seconds of its file,
 *   `data-playback-rate` its speed (its pitch kept; its clip's, set by `setSpeed`), `data-volume` its
 *   gain, and `data-fade-in`/`data-fade-out` its fades.
 * - A **track** A1…An is an `<hf-audio-group id="track-a<n>">` bus its clips name in
 *   `data-audio-group`: the track's fader (`data-volume`), and its mute as `data-hidden`, which drops
 *   the bus from the mix. HomeStudio keeps the owner's own mute and solo beside it (`data-hs-muted`,
 *   `data-hs-solo`) and writes `data-hidden` from them, so a solo never loses a mute.
 * - A **voice** track (`data-hs-voice`) is what music ducks under; a **duck** track (`data-hs-duck`)
 *   has each of its clips carved by HyperFrames' voiceover carve against the voice tracks' buses, the
 *   same analysis its `carve.mjs` and Studio run (`@hyperframes/core/audio-carve`), written again after
 *   every change to the sound.
 * - A **file** dropped in is copied into `audio/` (kept out of the store's history, as footage is),
 *   with its waveform's peaks beside it (`<file>.peaks.json`), read once.
 */

export const AUDIO_DIR = "audio";
const KINDS: Record<string, string> = { ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".ogg": "audio/ogg" };
export const AUDIO_TYPES = KINDS;
const PEAKS_PER_SECOND = 100;
const CARVE_RATE = 48000;
const STRENGTH = 0.8;
const MAX_GAIN = 3.98;

const trackId = (n: number) => `track-a${n}`;
const trackOf = (id: string | undefined) => {
  const m = /^track-a(\d+)$/.exec(id ?? "");
  return m ? Number(m[1]) : null;
};
const num = (v: string | undefined, d: number) => (v !== undefined && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : d);
/** The track a sound is on: its bus's, else the one its row in the root says. */
const trackIn = (a: Readonly<Record<string, string>>) => trackOf(a["data-audio-group"]) ?? Math.max(1, num(a["data-track-index"], 10) - 9);
const has = (a: Readonly<Record<string, string>>, k: string) => a[k] !== undefined;
/** How many seconds of its file a sound plays in one of the timeline. */
const rateOf = (a: Readonly<Record<string, string>>) => {
  const rate = num(a["data-playback-rate"], 1);
  return rate > 0 ? rate : 1;
};

type Element = { tag: string; attributes: Readonly<Record<string, string>> };

/** The sound a root says: its tracks (buses) and clips, with the files in its folder. */
export function audioOf(elements: readonly Element[], files: AudioFile[]): CompositionAudio {
  const tracks = new Map<number, AudioTrack>();
  for (const e of elements) {
    const n = e.tag === "hf-audio-group" ? trackOf(e.attributes.id) : null;
    if (n === null) continue;
    const a = e.attributes;
    tracks.set(n, { n, id: trackId(n), label: a["data-label"] || `A${n}`, volume: num(a["data-volume"], 1), muted: has(a, "data-hs-muted"), solo: has(a, "data-hs-solo"), hidden: has(a, "data-hidden"), voice: has(a, "data-hs-voice"), duck: has(a, "data-hs-duck") });
  }
  const clips: AudioClip[] = [];
  for (const e of elements) {
    const a = e.attributes;
    if (e.tag !== "audio" || !a.id || a["data-start"] === undefined) continue;
    const n = trackIn(a);
    if (!tracks.has(n)) tracks.set(n, { n, id: trackId(n), label: `A${n}`, volume: 1, muted: false, solo: false, hidden: false, voice: false, duck: false });
    const src = a.src ?? "";
    clips.push({
      id: a.id,
      track: n,
      file: src.startsWith(`${AUDIO_DIR}/`) ? src.slice(AUDIO_DIR.length + 1) : src,
      src,
      start: num(a["data-start"], 0),
      duration: num(a["data-duration"], 0),
      mediaStart: num(a["data-media-start"], 0),
      ...(rateOf(a) !== 1 ? { rate: rateOf(a) } : {}),
      volume: num(a["data-volume"], 1),
      fadeIn: num(a["data-fade-in"], 0),
      fadeOut: num(a["data-fade-out"], 0),
      ducked: has(a, "data-fx-carve"),
      wordsOf: a["data-hs-words-of"] || a.id,
      recording: a["data-hs-recording"] || null,
      clip: a["data-hs-clip"] || null,
      ...(a["data-hs-clip"] === undefined ? { unmatched: true } : {}),
      ...(num(a["data-hs-file-from"], 0) > 0 ? { fileFrom: num(a["data-hs-file-from"], 0) } : {}),
    });
  }
  return { tracks: [...tracks.values()].sort((p, q) => p.n - q.n), clips: clips.sort((p, q) => p.track - q.track || p.start - q.start), files };
}

/** The sound tracks with a lock (`rows.ts`), said on the root: nothing new is put on them. */
export const lockedTracks = (elements: readonly Element[], tracks: readonly { n: number; voice: boolean }[]) => {
  const locked = readRows(elements.find((e) => e.attributes["data-hs-locked"] !== undefined)?.attributes).locked ?? [];
  return tracks.map(({ n, voice }) => ({ n, voice, locked: locked.includes(`a${n}`) }));
};

/** The sound files in a composition's `audio/`, each with its length once its peaks are read. */
export async function filesOf(io: CompositionFolders, name: string): Promise<AudioFile[]> {
  const dir = io.store.path(io.rel(name, AUDIO_DIR));
  const names = await readdir(dir).catch(() => [] as string[]);
  const out: AudioFile[] = [];
  for (const file of names.filter((f) => KINDS[path.extname(f).toLowerCase()]).sort()) {
    const peaks = await keptText(path.join(dir, `${file}.peaks.json`)).then((t) => JSON.parse(t) as AudioPeaks, () => null);
    out.push({ file, src: `${AUDIO_DIR}/${file}`, seconds: peaks?.seconds ?? null, transcript: stateOf(io, name, file, path.join(dir, file)) });
  }
  return out;
}

/** The media module's `sound` (media/index.ts), its failures said as a 400 the studio shows. */
export async function decode(ffmpeg: string, file: string, rate: number, from = 0, length?: number, timeoutMs?: number, tempo?: number): Promise<Float32Array> {
  try {
    return await sound(ffmpeg, file, rate, from, length, timeoutMs, tempo);
  } catch (error) {
    if (error instanceof MediaError) throw new CompositionError(400, error.message);
    throw error;
  }
}

/** A file's waveform: its loudest sample in each hundredth of a second, read once and kept beside it. */
export async function peaksOf(io: CompositionFolders, name: string, file: string): Promise<AudioPeaks> {
  await io.record(name);
  const at = fileIn(io, name, file);
  if (!existsSync(at)) throw new CompositionError(404, `"${name}" has no sound file "${file}".`);
  const cache = `${at}.peaks.json`;
  const kept = await keptText(cache).then((t) => JSON.parse(t) as AudioPeaks, () => null);
  if (kept) return kept;
  const rate = 8000;
  const made = peaksFrom(file, await decode(io.ffmpeg, at, rate), rate, PEAKS_PER_SECOND);
  await writeAtomic(cache, JSON.stringify(made));
  return made;
}

/** A waveform from decoded samples at `rate`: the loudest sample in each `1 / perSecond` of a second. */
export function peaksFrom(file: string, samples: Float32Array, rate: number, perSecond: number): AudioPeaks {
  const per = rate / perSecond;
  const peaks: number[] = [];
  for (let i = 0; i < samples.length; i += per) {
    let max = 0;
    for (let j = i; j < Math.min(samples.length, i + per); j++) max = Math.max(max, Math.abs(samples[j]!));
    peaks.push(Math.round(Math.min(1, max) * 1000) / 1000);
  }
  return { file, seconds: r3(samples.length / rate), perSecond, peaks };
}

/** A file's path in the composition's `audio/`, refusing a name that isn't one of its files. */
export function fileIn(io: CompositionFolders, name: string, file: string): string {
  if (file !== path.basename(file) || file.startsWith(".") || !KINDS[path.extname(file).toLowerCase()]) throw new CompositionError(400, `"${file}" isn't a sound file's name: an .mp3, .wav, .m4a or .ogg in the composition's audio folder.`);
  return io.store.path(io.rel(name, `${AUDIO_DIR}/${file}`));
}

/**
 * A sound file dropped in, copied into the composition's `audio/` under a name of its own (the same
 * bytes again reuse their file), its peaks read; with `place`, put on a track at a moment as well.
 */
export function addFile(io: CompositionFolders, name: string, given: string, bytes: Buffer, place?: { track: number; start: number }): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const { dir, file } = await keepFile(io, name, given, bytes);
    const peaks = await peaksOf(io, name, file).catch(async (error: unknown) => {
      // Not sound after all: it goes again.
      await rm(path.join(dir, file), { force: true });
      throw error;
    });
    if (!place) return io.read(name);
    return edit(io, name, `${file} on A${place.track} at ${r3(place.start)} s`, (root) => {
      placeClip(root, { file, track: place.track, start: place.start }, peaks.seconds, undefined, false, 0, "");
    });
  });
}

/** A sound file's bytes kept in the composition's `audio/` under a name of their own (the same bytes again reuse their file). */
export async function keepFile(io: CompositionFolders, name: string, given: string, bytes: Buffer): Promise<{ dir: string; file: string }> {
  await io.extendable(name);
  const ext = path.extname(given).toLowerCase();
  if (given !== path.basename(given) || given.includes("..") || !KINDS[ext]) throw new CompositionError(400, `"${given}" can't be added: drop an .mp3, .wav, .m4a or .ogg.`);
  if (bytes.length === 0) throw new CompositionError(400, `"${given}" is empty.`);
  await io.store.ignore(`compositions/*/${AUDIO_DIR}/`);
  const dir = io.store.path(io.rel(name, AUDIO_DIR));
  await mkdir(dir, { recursive: true });
  const stem = slug(path.basename(given, path.extname(given)));
  let file = `${stem}${ext}`;
  for (let n = 2; ; n++) {
    const at = path.join(dir, file);
    if (!existsSync(at)) {
      await writeAtomic(at, bytes);
      break;
    }
    if ((await readFile(at)).equals(bytes)) break;
    file = `${stem}-${n}${ext}`;
  }
  return { dir, file };
}

/**
 * A recording's voice put on a voice track at `start` (HomeStudio#112), inside the composition's queue so
 * it is one change with whatever the caller wrote before it: the voice kept as a sound file (cut once from
 * the recording, mono), its words beside it when the library has heard them already, and a clip of it on
 * the first voice track, or on a new one made a voice. `what` is the change's name in the history.
 *
 * With `from`, the clip names the recording it is the voice of (`data-hs-recording`, which is what a word
 * cut finds the scene by, prep-recipes#168) and plays only a slice of it: from `mediaStart` for `duration`
 * seconds of the file, which are the recording's own seconds. `bytes` null puts a clip on the voice file
 * `given` the composition keeps already (a set cut into many bits has one file, never one per bit).
 */
export async function placeVoice(
  io: CompositionFolders,
  name: string,
  given: string,
  bytes: Buffer | null,
  start: number,
  words: Transcript | null,
  what: string,
  from?: { recording: string; clip?: string; mediaStart?: number; duration?: number; fileFrom?: number },
): Promise<{ detail: CompositionDetail; file: string }> {
  const { file, seconds } = await keepVoice(io, name, given, bytes, words);
  const detail = await edit(io, name, what, (root) => {
    const elements = root.doc.getElements();
    const n = voiceTrack(lockedTracks(elements, elements.flatMap((e) => (e.tag === "hf-audio-group" && trackOf(e.attributes.id) !== null ? [{ n: trackOf(e.attributes.id)!, voice: has(e.attributes, "data-hs-voice") }] : []))));
    ensureTrack(root, n, true);
    placeClip(root, { file, track: n, start, ...(from?.mediaStart !== undefined ? { mediaStart: from.mediaStart } : {}), ...(from?.duration !== undefined ? { duration: from.duration } : {}) }, seconds, from?.recording, true, from?.fileFrom, from?.clip ?? "");
  });
  return { detail, file };
}

/** A voice's file kept with its words, or with no `bytes` the one that is there already: what it is called, and how long it is. */
export async function keepVoice(io: CompositionFolders, name: string, given: string, bytes: Buffer | null, words: Transcript | null): Promise<{ file: string; seconds: number }> {
  if (!bytes && !existsSync(fileIn(io, name, given))) throw new CompositionError(404, `"${name}" has no sound file "${given}" to put a voice on.`);
  const file = bytes ? (await keepFile(io, name, given, bytes)).file : given;
  const heard = `${fileIn(io, name, file)}.transcript.json`;
  if (words && !existsSync(heard)) await writeAtomic(heard, JSON.stringify({ ...words, file }, null, 1));
  return { file, seconds: (await peaksOf(io, name, file)).seconds };
}

/**
 * The voice file the composition keeps of a recording that covers `need` (seconds of the recording), when a clip names the recording it is the voice of:
 * so another slice of it reuses the file. `base` is the recording's second the file's own 0 is (`data-hs-file-from`; 0 for a whole voice).
 */
export async function voiceFileOf(io: CompositionFolders, name: string, recording: string, need: { from: number; to: number }): Promise<{ file: string; base: number } | null> {
  const held = new Map<string, { file: string; from: number; to: number }>();
  for (const e of (await io.lookIndex(name)).getElements()) {
    const src = e.attributes.src ?? "";
    if (e.tag !== "audio" || e.attributes["data-hs-recording"] !== recording || !src.startsWith(`${AUDIO_DIR}/`)) continue;
    const file = src.slice(AUDIO_DIR.length + 1);
    const from = num(e.attributes["data-hs-file-from"], 0);
    // A file somebody took away can't be played again.
    const peaks = held.has(file) ? null : await peaksOf(io, name, file).catch(() => null);
    if (peaks) held.set(file, { file, from, to: r3(from + peaks.seconds) });
  }
  const kept = keptVoice([...held.values()], need);
  return kept && { file: kept.file, base: kept.from };
}

type Doc = Awaited<ReturnType<typeof openComposition>>;
interface Root {
  doc: Doc;
  rootId: string | null;
}

/** The root opened, changed by `change`, written, mixed again (mutes, solos, carves) and committed: one change. */
async function edit(io: CompositionFolders, name: string, what: string, change: (root: Root) => void | Promise<void>): Promise<CompositionDetail> {
  await editIn(io, name, change);
  return io.editRead(name, `Composition: ${name}, ${what}`);
}

/** `edit`'s change made and written, left for the change it is part of to commit; the change is mixed once, when it is whole (`mixIn`). */
async function editIn(io: CompositionFolders, name: string, change: (root: Root) => void | Promise<void>): Promise<void> {
  // A brought-in composition takes sound in its store copy too (HomeStudio#106).
  await io.extendable(name);
  const rel = io.rel(name, "index.html");
  const doc = await openComposition((await io.store.readText(rel)) ?? "");
  const root: Root = { doc, rootId: doc.getRootElements()[0]?.id ?? null };
  await change(root);
  io.unmixed.add(name);
  await io.store.writeText(rel, doc.serialize());
  hearAhead(io, name, doc);
}

/** The root mixed again after what an edit did to its sound (`editIn`): once for the edit, however many steps it took. */
export async function mixIn(io: CompositionFolders, name: string): Promise<void> {
  if (!io.unmixed.has(name)) return;
  const doc = await io.openIndex(name);
  await mix(io, name, { doc, rootId: doc.getRootElements()[0]?.id ?? null });
  await io.store.writeText(io.rel(name, "index.html"), doc.serialize());
  io.unmixed.delete(name);
}

const groupOf = (doc: Look, n: number) => doc.getElements().find((e) => e.tag === "hf-audio-group" && e.attributes.id === trackId(n));
const clipOf = (doc: Look, id: string) => doc.getElements().find((e) => e.tag === "audio" && e.attributes.id === id);

/** Track `n`'s bus, made if it's new; `voice` makes a new one a voice. */
function ensureTrack(root: Root, n: number, voice = false): void {
  if (!Number.isInteger(n) || n < 1 || n > 99) throw new CompositionError(400, "A track is A1 to A99.");
  if (!groupOf(root.doc, n)) root.doc.addElement(root.rootId, 999, `<hf-audio-group id="${trackId(n)}" data-label="${voice ? "Voice" : `A${n}`}"${voice ? ' data-hs-voice=""' : ""}></hf-audio-group>`);
}

/**
 * The clip on track `n` that one playing from `start` for `duration` seconds would overlap, `self` aside: HyperFrames'
 * lint warns of two sounds overlapping on one track, so the owner's clips go down and move only where theirs is free.
 * Butted is free.
 */
function inTheWay(doc: Look, n: number, start: number, duration: number, self?: string) {
  return doc.getElements().find((e) => {
    if (e.tag !== "audio" || e.attributes.id === self || e.attributes["data-audio-group"] !== trackId(n)) return false;
    const s = span(e.attributes);
    return start < s.start + s.duration - 0.001 && s.start < start + duration - 0.001;
  });
}

export function mustBeFree(doc: Look, n: number, start: number, duration: number, self?: string): void {
  const other = inTheWay(doc, n, start, duration, self);
  if (!other) return;
  const s = span(other.attributes);
  throw new CompositionError(409, `A${n} already plays ${other.attributes.id} from ${r3(s.start)} s to ${r3(s.start + s.duration)} s. Put this clip before or after it, or on another track.`);
}

/**
 * A file put on a track as a clip under a free id; `recording` names the library recording it is the voice of. A clip
 * that would overlap another on its track is refused unless `overlap` (a recording's voice, which follows its scene).
 */
function placeClip(root: Root, clip: NewAudioClip, seconds: number, recording?: string, overlap = false, fileFrom = 0, linkedClip?: string): string {
  ensureTrack(root, clip.track);
  const taken = new Set(root.doc.getElements().map((e) => e.attributes.id).filter(Boolean));
  const base = slug(clip.file.replace(/\.[^.]+$/, ""));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  const from = Math.max(0, Math.min(clip.mediaStart ?? 0, seconds - 0.01));
  const duration = r3(Math.max(0.01, Math.min(clip.duration ?? seconds - from, seconds - from)));
  if (!(clip.start >= 0)) throw new CompositionError(400, "A clip starts at 0 s or later.");
  if (!overlap) mustBeFree(root.doc, clip.track, r3(clip.start), duration);
  root.doc.addElement(
    root.rootId,
    999,
    `<audio id="${id}" src="${AUDIO_DIR}/${clip.file}" data-start="${r3(clip.start)}" data-duration="${duration}"${from > 0 ? ` data-media-start="${r3(from)}"` : ""} data-track-index="${9 + clip.track}" data-audio-group="${trackId(clip.track)}"${recording ? ` data-hs-recording="${escapeAttr(recording)}"` : ""}${fileFrom > 0 ? ` data-hs-file-from="${r3(fileFrom)}"` : ""}${linkedClip !== undefined ? ` data-hs-clip="${escapeAttr(linkedClip)}"` : ""}></audio>`,
  );
  return id;
}

/** A file placed on a track (made if it's new) at a moment. */
export function addClip(io: CompositionFolders, name: string, clip: NewAudioClip): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const peaks = await peaksOf(io, name, clip.file);
    return edit(io, name, `${clip.file} on A${clip.track} at ${r3(clip.start)} s`, (root) => void placeClip(root, clip, peaks.seconds, undefined, false, 0, ""));
  });
}

/** A clip moved, trimmed at either end, faded, given a gain, or put on another track; never onto another clip of its track. */
export function editClip(io: CompositionFolders, name: string, id: string, change: AudioClipEdit): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const index = await io.lookIndex(name);
    const el = clipOf(index, id);
    if (!el) throw new CompositionError(404, `"${name}" has no audio clip "${id}".`);
    const src = el.attributes.src ?? "";
    const seconds = src.startsWith(`${AUDIO_DIR}/`) ? (await peaksOf(io, name, src.slice(AUDIO_DIR.length + 1))).seconds : Infinity;
    for (const [k, v] of Object.entries(change)) if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) throw new CompositionError(400, `A clip's ${k} is a number, 0 or more.`);
    if (change.volume !== undefined && change.volume > MAX_GAIN) throw new CompositionError(400, `A clip's gain is 0 to ${MAX_GAIN} (+12 dB).`);
    return edit(io, name, `audio ${id}`, (root) => {
      const now = clipOf(root.doc, id)!;
      const a = now.attributes;
      const set = (k: string, v: string | null) => root.doc.setAttribute(now.id, k, v);
      const from = Math.min(change.mediaStart ?? num(a["data-media-start"], 0), Math.max(0, seconds - 0.01));
      const most = (seconds - from) / rateOf(a);
      const duration = Math.max(0.01, Math.min(change.duration ?? num(a["data-duration"], most), most));
      // Only a clip that moves or changes length can land on another; one already overlapping still takes a gain or a fade.
      if (change.start !== undefined || change.duration !== undefined || change.mediaStart !== undefined || change.track !== undefined) {
        mustBeFree(root.doc, change.track ?? trackOf(a["data-audio-group"]) ?? 0, r3(change.start ?? num(a["data-start"], 0)), r3(duration), a.id);
      }
      if (change.track !== undefined) {
        ensureTrack(root, change.track);
        set("data-audio-group", trackId(change.track));
      }
      // Timing is the SDK's own to set.
      root.doc.setTiming(now.id, { ...(change.start !== undefined ? { start: r3(change.start) } : {}), ...(change.track !== undefined ? { trackIndex: 9 + change.track } : {}) });
      set("data-media-start", from > 0 ? String(r3(from)) : null);
      set("data-duration", String(r3(duration)));
      if (change.volume !== undefined) set("data-volume", change.volume === 1 ? null : String(Math.round(change.volume * 1e6) / 1e6));
      for (const [k, v] of [["data-fade-in", change.fadeIn], ["data-fade-out", change.fadeOut]] as const) if (v !== undefined) set(k, v > 0 ? String(r3(Math.min(v, duration))) : null);
    });
  });
}

/** Refuses (404) the first of these sounds the timeline doesn't have. */
export async function soundsIn(io: CompositionFolders, name: string, ids: readonly string[]): Promise<void> {
  const index = await io.lookIndex(name);
  for (const id of ids) if (!clipOf(index, id)) throw new CompositionError(404, `"${name}" has no audio clip "${id}".`);
}

/** The sounds of clips put in another row, each on a track where it lies on no other sound (`trackWithRoom`), of two that start together the first by name: inside a change already queued. */
export async function makeRoomIn(io: CompositionFolders, name: string, slots: readonly string[]): Promise<void> {
  const elements = (await io.lookIndex(name)).getElements();
  const { clips, ...heard } = audioOf(elements, []);
  const tracks = lockedTracks(elements, heard.tracks);
  const moves = new Map<string, { n: number; voice: boolean }>();
  const theirs = clips.filter((x) => x.clip && slots.includes(x.clip)).sort((a, b) => a.track - b.track || a.start - b.start || (a.id < b.id ? -1 : 1));
  for (const c of theirs) {
    const n = trackWithRoom(c, clips, tracks);
    if (n === c.track) continue;
    const voice = tracks.some((t) => t.n === c.track && t.voice);
    if (!tracks.some((t) => t.n === n)) tracks.push({ n, voice, locked: false });
    tracks.sort((a, b) => a.n - b.n);
    moves.set(c.id, { n, voice });
    c.track = n;
  }
  if (moves.size === 0) return;
  await editIn(io, name, (root) => {
    for (const [id, { n, voice }] of moves) {
      ensureTrack(root, n, voice);
      const el = clipOf(root.doc, id)!;
      root.doc.setAttribute(el.id, "data-audio-group", trackId(n));
      root.doc.setTiming(el.id, { trackIndex: 9 + n });
    }
  });
}

/** Sounds taken off the timeline, left for the change it is part of to commit; their files stay in `audio/`. */
export function removeClipsIn(io: CompositionFolders, name: string, ids: readonly string[]): Promise<void> {
  return editIn(io, name, (root) => {
    for (const id of ids) {
      const el = clipOf(root.doc, id);
      if (el) root.doc.removeElement(el.id);
    }
  });
}

/**
 * Which clip a sound belongs to, set by hand (editor-by-hand 819): a scene's slot links it, so it moves, trims and
 * goes with that scene; null unlinks it for good (`data-hs-clip=""`, which matching never touches). It stays where
 * it is either way. The sounds never matched yet are matched first, as on any first change.
 */
export function linkClip(io: CompositionFolders, name: string, id: string, clip: string | null): Promise<CompositionDetail> {
  return io.one(name, async () => {
    if (clip !== null) {
      const scene = clipIn(await io.writable(name), clip);
      if (!scene) throw new CompositionError(404, `"${name}" has no scene "${clip}".`);
      if (isHolding(scene)) throw new CompositionError(409, `"${clip}" holds scenes: link the sound to one of them (${scene.scenes.map((s) => s.slot).join(", ")}).`);
    }
    await soundsIn(io, name, [id]);
    await adoptIfNeeded(io, name);
    // A scene held to a word of its own sound lets go: before an unlink, while the sound is still its own, or once linked.
    if (clip === null) await dropOwnWordPins(io, name);
    await editIn(io, name, (root) => root.doc.setAttribute(clipOf(root.doc, id)!.id, "data-hs-clip", clip ?? ""));
    if (clip !== null) await dropOwnWordPins(io, name);
    return io.editRead(name, `Composition: ${name}, audio ${id} ${clip === null ? "unlinked" : `linked to ${clip}`}`);
  });
}

const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/**
 * Where a cut between two words falls (HomeStudio#104, #73), seconds of the file: the middle of the
 * longest quiet between them (`a` the word before's end, `b` the word after's start), else halfway
 * between them, else where they meet. Pure.
 */
export function quietMiddle(a: number, b: number, quiets: readonly { start: number; end: number }[]): number {
  if (b - a < 0.001) return b;
  let best: { start: number; end: number } | null = null;
  for (const q of quiets) {
    const start = Math.max(q.start, a);
    const end = Math.min(q.end, b);
    if (end - start > 0.005 && (!best || end - start > best.end - best.start)) best = { start, end };
  }
  return best ? (best.start + best.end) / 2 : (a + b) / 2;
}

/** A piece of a voice clip, which words cut into pieces of one file: where it plays, and from where in its file. */
export interface VoicePiece {
  id: string;
  start: number;
  duration: number;
  from: number;
  /** How many seconds of its file it plays in one; 1 when left out. */
  rate?: number;
  /** The recording's second its file's own 0 is, when the file is a slice of it (`data-hs-file-from`); 0 when it is the whole voice. */
  base?: number;
}

/** A voice clip as a word cut reads it: its file, the one family of pieces its words are named by, and the recording it is the voice of, if it says so. */
export interface VoiceOf {
  file: string;
  family: string;
  recording: string | null;
  /** The pieces of the family, in order of where they play. */
  pieces: VoicePiece[];
}

export async function voiceOf(io: CompositionFolders, name: string, id: string): Promise<VoiceOf> {
  const index = await io.lookIndex(name);
  const named = clipOf(index, id);
  if (!named) throw new CompositionError(404, `"${name}" has no audio clip "${id}".`);
  const src = named.attributes.src ?? "";
  const family = named.attributes["data-hs-words-of"] || id;
  const pieces = index
    .getElements()
    .filter((e) => e.tag === "audio" && e.attributes.src === src && (e.attributes["data-hs-words-of"] || e.attributes.id) === family)
    .map((e) => ({ id: e.attributes.id!, ...span(e.attributes), base: num(e.attributes["data-hs-file-from"], 0) }))
    .sort((p, q) => p.start - q.start);
  return { file: src.startsWith(`${AUDIO_DIR}/`) ? src.slice(AUDIO_DIR.length + 1) : src, family, recording: named.attributes["data-hs-recording"] || null, pieces };
}

/** Pieces of a voice told they are the voice of a recording (`data-hs-recording`): a clip put on before the recording was written on it, adopted once a cut finds it in step with the recording's scene. */
export async function tagVoice(io: CompositionFolders, name: string, ids: readonly string[], recording: string): Promise<void> {
  await editIn(io, name, (root) => {
    for (const id of ids) {
      const el = clipOf(root.doc, id);
      if (el) root.doc.setAttribute(el.id, "data-hs-recording", recording);
    }
  });
}

/**
 * Words cut out of a voice clip's sound alone (HomeStudio#104, #106, #73), non-destructively: the piece of
 * the clip that plays them is split around them, its file never rewritten, from the middle of the quiet
 * before the first word to the middle of the quiet after the last, so what's left of the two pauses makes
 * one (a cut at the piece's own edge takes it from there). The second piece is a new `<audio>` named for
 * the clip its words are named by (`data-hs-words-of`), so anchors and caption overrides on its words
 * hold. The two meet with a 10 ms fade either side (butted, not overlapped: HyperFrames' lint warns of
 * two sounds overlapping on one track), and the voice clips after the cut move up by what was cut.
 * Anchors on later words follow as the change settles; anchors on a cut word sit at the join.
 *
 * Made inside a change already queued (`io.one`) and left for it to commit (`word-cut.ts` is the change):
 * `first` to `last` are places in the transcript's words. What was said, for the change's name.
 */
export async function voiceCutIn(io: CompositionFolders, name: string, id: string, first: number, last: number): Promise<string> {
  const index = await io.lookIndex(name);
  const named = clipOf(index, id);
  if (!named) throw new CompositionError(404, `"${name}" has no audio clip "${id}".`);
  const src = named.attributes.src ?? "";
  const file = src.startsWith(`${AUDIO_DIR}/`) ? src.slice(AUDIO_DIR.length + 1) : src;
  const transcript = await readTranscript(io, name, file);
  if (!transcript) throw new CompositionError(409, `${id}'s file has no words yet to cut.`);
  const mid = (transcript.words[first]!.start + transcript.words[first]!.end) / 2;
  const family = named.attributes["data-hs-words-of"] || id;
  const piece = index
    .getElements()
    .filter((e) => e.tag === "audio" && e.attributes.src === src && (e.attributes.id === family || (e.attributes["data-hs-words-of"] || e.attributes.id) === family))
    .find((e) => {
      const s = playOf(e.attributes);
      return mid >= s.from && mid < s.to;
    });
  if (!piece) throw new CompositionError(409, `"${transcript.words[first]!.text}" doesn't play: it's cut already, or trimmed off.`);
  const p = playOf(piece.attributes);
  const plays = (w: { start: number; end: number } | undefined) => !!w && (w.start + w.end) / 2 >= p.from && (w.start + w.end) / 2 < p.to;
  const before = transcript.words[first - 1];
  const after = transcript.words[last + 1];
  const from = plays(before) ? quietMiddle(before!.end, transcript.words[first]!.start, transcript.quiets) : p.from;
  const end = plays(after) ? quietMiddle(transcript.words[last]!.end, after!.start, transcript.quiets) : p.to;
  if (end - from < 0.01) throw new CompositionError(400, "There's nothing to cut there.");
  // `from` and `end` are the file's seconds; these are the timeline's.
  const removed = (end - from) / p.rate;
  const at = p.at(from);
  await (await import("./ranges")).markCutAway(io, name, { start: at, end: at + removed });
  const words = transcript.words.slice(first, last + 1).map((w) => w.text).join(" ");
  await editIn(io, name, (root) => {
    const now = clipOf(root.doc, piece.attributes.id!)!;
    const voices = new Set(root.doc.getElements().filter((g) => g.tag === "hf-audio-group" && has(g.attributes, "data-hs-voice")).map((g) => g.attributes.id));
    const above = aboveIn(root.doc);
    // The voice clips after the cut move up, those of a clip in a row above aside: that one doesn't.
    for (const c of root.doc.getElements()) {
      if (c.tag !== "audio" || c.id === now.id || !voices.has(c.attributes["data-audio-group"]) || c.attributes["data-start"] === undefined || above.has(c.attributes["data-hs-clip"] ?? "")) continue;
      const start = num(c.attributes["data-start"], 0);
      if (start >= at + removed - 1e-6) root.doc.setTiming(c.id, { start: r3(start - removed) });
    }
    const head = (from - p.from) / p.rate;
    const tail = (p.to - end) / p.rate;
    const set = (k: string, v: string | null) => root.doc.setAttribute(now.id, k, v);
    if (head < 0.01) {
      // Cut from its first word: it starts later in its file, where it was.
      set("data-media-start", String(r3(end)));
      set("data-duration", String(r3(tail)));
      return;
    }
    set("data-duration", String(r3(head)));
    if (tail < 0.01) return;
    set("data-fade-out", "0.01");
    const taken = new Set(root.doc.getElements().map((e) => e.attributes.id).filter(Boolean));
    let next = `${family}-2`;
    for (let n = 3; taken.has(next); n++) next = `${family}-${n}`;
    const kept = Object.entries(piece.attributes).filter(([k]) => !["id", "data-hf-id", "data-start", "data-duration", "data-media-start", "data-fade-in", "data-fade-out", "data-hs-words-of"].includes(k));
    const attrs: [string, string][] = [["id", next], ...kept, ["data-start", String(r3(at))], ["data-duration", String(r3(tail))], ["data-media-start", String(r3(end))], ["data-fade-in", "0.01"], ...(has(piece.attributes, "data-fade-out") ? [["data-fade-out", piece.attributes["data-fade-out"]!] as [string, string]] : []), ["data-hs-words-of", family]];
    root.doc.addElement(root.rootId, 999, `<audio ${attrs.map(([k, v]) => `${k}="${escapeAttr(v)}"`).join(" ")}></audio>`);
  });
  return words;
}

/**
 * A range of the timeline (`start` to `end`, seconds of the composition) taken out of the sound on every
 * track, as `cut_range` takes it out of the picture: a clip inside it goes, one it cuts into is trimmed
 * (starting later in its file when cut at its head), one it cuts through is split around it as words
 * are (the second piece named for the first's words, the two meeting with a 10 ms fade), and every clip
 * after it moves up by its length. Made inside a change already queued, left for it to commit; how many
 * clips it touched. The sound of a clip in a row above is left whole: the range is the main row's. `own` keeps it to the sounds of recordings, or to those it says. A range of no length
 * only cuts them there: the two pieces play on as the one did, so neither fades at the join. `names` is what
 * the second pieces are called, by the sound's id, and `reserved` ids a free one is none of.
 */
export async function cutRangeIn(io: CompositionFolders, name: string, start: number, end: number, own: boolean | ((a: Readonly<Record<string, string>>) => boolean) = false, names: Readonly<Record<string, string>> = {}, reserved: readonly string[] = []): Promise<number> {
  const index = await io.lookIndex(name);
  const above = aboveIn(index);
  const only = typeof own === "function" ? own : (a: Readonly<Record<string, string>>) => (!own || a["data-hs-recording"] !== undefined) && !above.has(a["data-hs-clip"] ?? "");
  if (!index.getElements().some((e) => e.tag === "audio" && only(e.attributes) && num(e.attributes["data-start"], 0) + num(e.attributes["data-duration"], 0) > start + 1e-6)) return 0;
  let touched = 0;
  await editIn(io, name, (root) => {
    const length = end - start;
    const taken = new Set([...root.doc.getElements().map((e) => e.attributes.id).filter(Boolean), ...Object.values(names), ...reserved]);
    // In the order `audioOf` lists them, so the page gives the pieces the same free names (`applyEdit`).
    const sounds = root.doc.getElements().filter((e) => e.tag === "audio" && e.attributes["data-start"] !== undefined && only(e.attributes));
    for (const c of sounds.sort((x, y) => trackIn(x.attributes) - trackIn(y.attributes) || span(x.attributes).start - span(y.attributes).start)) {
      // As it was, before any of this change is set on it.
      const a = { ...c.attributes };
      const p = span(a);
      const until = p.start + p.duration;
      const set = (k: string, v: string | null) => root.doc.setAttribute(c.id, k, v);
      if (until <= start + 1e-6) continue;
      touched++;
      if (p.start >= end - 1e-6) root.doc.setTiming(c.id, { start: r3(p.start - length) });
      else if (p.start >= start - 1e-6 && until <= end + 1e-6) root.doc.removeElement(c.id);
      else if (p.start >= start - 1e-6) {
        // Cut at its head: it plays on from the range's end, where the range began.
        root.doc.setTiming(c.id, { start: r3(start) });
        set("data-media-start", String(r3(playOf(a).second(end))));
        set("data-duration", String(r3(until - end)));
      } else if (until <= end + 1e-6) set("data-duration", String(r3(start - p.start)));
      else {
        // Cut through: the piece before the range, and a new one for the piece after it.
        const [head, tail] = [r3(start - p.start), r3(until - end)];
        const join = length > 1e-6;
        const fadeOut = num(a["data-fade-out"], 0);
        set("data-duration", String(head));
        set("data-fade-out", join ? "0.01" : null);
        if (num(a["data-fade-in"], 0) > head) set("data-fade-in", String(head));
        const family = a["data-hs-words-of"] || a.id || "clip";
        let next = names[a.id ?? ""];
        for (let n = 2; next === undefined; n++) if (!taken.has(`${family}-${n}`)) next = `${family}-${n}`;
        taken.add(next);
        const kept = Object.entries(a).filter(([k]) => !["id", "data-hf-id", "data-start", "data-duration", "data-media-start", "data-fade-in", "data-fade-out", "data-hs-words-of"].includes(k));
        const attrs: [string, string][] = [["id", next], ...kept, ["data-start", String(r3(start))], ["data-duration", String(tail)], ["data-media-start", String(r3(playOf(a).second(end)))], ...(join ? [["data-fade-in", "0.01"] as [string, string]] : []), ...(fadeOut > 0 ? [["data-fade-out", String(Math.min(fadeOut, tail))] as [string, string]] : []), ["data-hs-words-of", family]];
        addAudio(root, attrs);
      }
    }
  });
  return touched;
}

/** An `<audio>` with these attributes put in the root. */
const addAudio = (root: Root, attributes: readonly [string, string][]) => root.doc.addElement(root.rootId, 999, `<audio ${attributes.map(([k, v]) => `${k}="${escapeAttr(v)}"`).join(" ")}></audio>`);

/** A sound to copy in: another's attributes under its own id, moment, track and clip. */
export interface PastedSound {
  id: string;
  /** The sound its words are named by, itself or one copied with it. */
  wordsOf: string;
  start: number;
  track: number;
  /** Whether its track, when it is new, is a voice. */
  voice: boolean;
  /** The clip it goes with; null for one put down by itself, which another sound may be in the way of. */
  clip: string | null;
  attributes: Readonly<Record<string, string>>;
  /** Its file in `audio/`, when that isn't the one the attributes name. */
  file: string | null;
}

/** Copies of sounds put on the timeline, left for the change they are part of to commit: each plays what its original does, at its speed, gain and fades. */
export async function pasteSoundsIn(io: CompositionFolders, name: string, sounds: readonly PastedSound[]): Promise<void> {
  if (sounds.length === 0) return;
  await editIn(io, name, (root) => {
    for (const { id, wordsOf, start, track, voice, clip, attributes: a, file } of sounds) {
      ensureTrack(root, track, voice);
      if (clip === null) mustBeFree(root.doc, track, start, span(a).duration);
      const own: Record<string, string> = { id, "data-start": String(start), "data-track-index": String(9 + track), "data-audio-group": trackId(track), "data-hs-clip": clip ?? "", ...(file !== null ? { src: `${AUDIO_DIR}/${file}` } : {}), ...(wordsOf !== id ? { "data-hs-words-of": wordsOf } : {}) };
      addAudio(root, Object.entries({ ...Object.fromEntries(Object.entries(a).filter(([k]) => k !== "data-hf-id" && k !== "data-hs-words-of")), ...own }));
    }
  });
}

/** A sound file of another composition kept in this one's `audio/` too, with its peaks and its words: the name it has here. */
export async function bringSound(io: CompositionFolders, from: string, name: string, given: string): Promise<string> {
  const source = fileIn(io, from, given);
  if (!existsSync(source)) throw new CompositionError(404, `"${from}" has no sound file "${given}".`);
  const file = (await keepFile(io, name, given, await readFile(source))).file;
  const at = fileIn(io, name, file);
  const peaks = existsSync(`${at}.peaks.json`) ? null : await readFile(`${source}.peaks.json`, "utf8").then((t) => JSON.parse(t) as AudioPeaks, () => null);
  if (peaks) await writeAtomic(`${at}.peaks.json`, JSON.stringify({ ...peaks, file }));
  const words = await readTranscript(io, from, given);
  if (words && !existsSync(`${at}.transcript.json`)) await writeAtomic(`${at}.transcript.json`, JSON.stringify({ ...words, file }, null, 1));
  return file;
}

/** Every id in the composition's root: what a new clip's or sound's is none of. */
export async function rootIds(io: CompositionFolders, name: string): Promise<string[]> {
  return (await io.lookIndex(name)).getElements().flatMap((e) => (e.attributes.id ? [e.attributes.id] : []));
}

/** Refuses ids asked for as new sounds': one that can't name a sound, one said twice, one in `taken`, or one a sound's words are named by. */
export async function freeSounds(io: CompositionFolders, name: string, ids: readonly string[], taken: readonly string[]): Promise<void> {
  const used = new Set([...taken, ...(await io.lookIndex(name)).getElements().flatMap((e) => e.attributes["data-hs-words-of"] || [])]);
  for (const id of ids) {
    if (!SHOT_SEGMENT.test(id)) throw new CompositionError(400, `"${id}" can't name a sound: lowercase letters, digits and single dashes.`);
    if (used.has(id)) throw new CompositionError(409, `"${name}" has something named "${id}" already.`);
    used.add(id);
  }
}

/** The shortest piece of a sound a cut leaves; one nearer than this to a sound's end is at its end. */
const SLIVER = 0.01;

/**
 * The sounds linked to `slot` cut at `at` (seconds of the composition), where a split makes `next` of the rest of it:
 * what plays from there on is linked to `next`. Inside a change already queued, before the scene itself is split.
 */
export async function splitLinkedIn(io: CompositionFolders, name: string, slot: string, next: string, at: number, names: Readonly<Record<string, string>> = {}): Promise<void> {
  const linked = (a: Readonly<Record<string, string>>) => a["data-hs-clip"] === slot;
  await cutRangeIn(io, name, at, at, (a) => linked(a) && runsThrough(a, at), names, [next]);
  const after = (e: Element) => e.tag === "audio" && linked(e.attributes) && has(e.attributes, "data-start") && span(e.attributes).start >= at - SLIVER;
  if (!(await io.lookIndex(name)).getElements().some(after)) return;
  await editIn(io, name, (root) => {
    for (const c of root.doc.getElements()) if (after(c)) root.doc.setAttribute(c.id, "data-hs-clip", next);
  });
}

const runsThrough = (a: Readonly<Record<string, string>>, at: number) => {
  const s = span(a);
  return s.start < at - SLIVER && s.start + s.duration > at + SLIVER;
};

/**
 * A sound cut in two at `at` (seconds of the composition), by itself: the picture stays whole. The second piece is
 * `next`, else a free id; it plays on where the first ends, at its speed, and is linked to the clip the first is.
 */
export function splitSound(io: CompositionFolders, name: string, id: string, { at, next }: SoundSplit): Promise<CompositionDetail> {
  return io.one(name, async () => {
    await io.extendable(name);
    await soundsIn(io, name, [id]);
    const s = span(clipOf(await io.lookIndex(name), id)!.attributes);
    const cut = r3(at);
    if (!Number.isFinite(at) || cut < s.start + 1 / 30 - 1e-3 || cut > s.start + s.duration - 1 / 30 + 1e-3) {
      throw new CompositionError(400, `A split is a moment inside ${id}, a frame or more from either end (${r3(s.start)} to ${r3(s.start + s.duration)} s of the composition).`);
    }
    if (next !== undefined) await freeSounds(io, name, [next], [...(await rootIds(io, name)), ...(await io.around(name))]);
    await adoptIfNeeded(io, name);
    await cutRangeIn(io, name, cut, cut, (a) => a.id === id, next === undefined ? {} : { [id]: next });
    await dropOwnWordPins(io, name);
    return io.editRead(name, `Composition: ${name}, audio ${id} split at ${cut} s`);
  });
}

/**
 * Lets audio clips at or after `at` out earlier by `add` seconds when a scene's head is trimmed earlier:
 * a clip starting at `at` with room before its `data-media-start` extends its head by up to `add`, and any
 * clip after `at` (or the remainder a clip couldn't let out) shifts later by `add` so sound stays in step.
 */
export async function extendHeadIn(io: CompositionFolders, name: string, at: number, add: number, own = false): Promise<number> {
  if (add <= 1e-6) return 0;
  const index = await io.lookIndex(name);
  if (!index.getElements().some((e) => e.tag === "audio" && e.attributes["data-start"] !== undefined && (!own || e.attributes["data-hs-recording"] !== undefined) && num(e.attributes["data-start"], 0) >= at - 1e-6)) return 0;
  let touched = 0;
  await editIn(io, name, (root) => {
    for (const c of root.doc.getElements()) {
      if (c.tag !== "audio" || c.attributes["data-start"] === undefined) continue;
      if (own && c.attributes["data-hs-recording"] === undefined) continue;
      const p = span(c.attributes);
      if (p.start < at - 1e-6) continue;
      touched++;
      if (Math.abs(p.start - at) <= 0.05 && p.from > 1e-6) {
        const letOut = Math.min(add, p.from / p.rate);
        root.doc.setAttribute(c.id, "data-media-start", String(r3(p.from - letOut * p.rate)));
        root.doc.setAttribute(c.id, "data-duration", String(r3(p.duration + letOut)));
        if (add - letOut > 1e-6) root.doc.setTiming(c.id, { start: r3(p.start + (add - letOut)) });
      } else {
        root.doc.setTiming(c.id, { start: r3(p.start + add) });
      }
    }
  });
  return touched;
}

export type { SceneSpan } from "@homestudio/contract/scenes";

/** Every scene's absolute start and duration from a composition's record, holders and leaves alike, and the clips above (`row`). */
export const recordSpans = (record: Pick<CompositionRecord, "shots" | "above">) => spansWithAbove(record.shots, record.above);

/** The clips above that `index.html` hosts, by slot: a cut of the main row leaves the sounds that go with them alone. */
const aboveIn = (doc: Look): Set<string> => new Set(doc.getElements().flatMap((e) => (isAboveHost(e.attributes) ? [e.attributes["data-composition-id"]!] : [])));

/** Every scene's absolute start and duration from a read detail, holders and leaves alike. */
export function sceneSpansOf(shots: readonly CompositionShot[]): Map<string, SceneSpan> {
  return new Map(placedScenes(shots).map((s) => [s.slot, { start: s.start, seconds: s.seconds }]));
}

type LeafLike = Pick<CompositionShot, "slot" | "start" | "seconds" | "head" | "rate" | "recording">;

/** The leaf a sound with no `data-hs-clip` yet is in step with: same recording, normal speed, less than one frame apart, the longest over it; "" for none. */
export function stepOf(a: Readonly<Record<string, string>>, leaves: readonly LeafLike[]): string {
  const rec = a["data-hs-recording"];
  if (!rec) return "";
  const p = span(a);
  const base = num(a["data-hs-file-from"], 0);
  let best: { slot: string; overlap: number } | null = null;
  for (const leaf of leaves) {
    if (leaf.recording !== rec) continue;
    if (Math.abs((leaf.rate || 1) - 1) > 1e-6) continue;
    const overlap = Math.min(p.start + p.duration, leaf.start + leaf.seconds) - Math.max(p.start, leaf.start);
    if (overlap <= 1e-6) continue;
    const off = Math.abs((leaf.start - leaf.head) - (p.start - (p.from + base)));
    if (off >= 1 / 30) continue;
    if (!best || overlap > best.overlap) best = { slot: leaf.slot, overlap };
  }
  return best?.slot ?? "";
}

/**
 * Adopts legacy audio clips that have no `data-hs-clip` attribute at all, once, before the edit mutates
 * the timeline: same recording, normal speed, less than one frame apart, and overlapping -> linked to that
 * leaf; everything else (music, narration, lapel mics, out-of-sync) gets `data-hs-clip=""` so it is never
 * linked by itself.
 */
export async function adoptIfNeeded(io: CompositionFolders, name: string, leaves?: readonly LeafLike[]): Promise<void> {
  const index = await io.lookIndex(name);
  const unadopted = index.getElements().some((e) => e.tag === "audio" && e.attributes["data-start"] !== undefined && e.attributes["data-hs-clip"] === undefined);
  if (!unadopted) return;
  const list = leaves ?? placedLeaves((await io.read(name)).shotsInOrder);
  await editIn(io, name, (root) => {
    for (const c of root.doc.getElements()) {
      if (c.tag !== "audio" || c.attributes["data-start"] === undefined || c.attributes["data-hs-clip"] !== undefined) continue;
      root.doc.setAttribute(c.id, "data-hs-clip", stepOf(c.attributes, list));
    }
  });
}

/**
 * Moves, trims or removes every `<audio>` linked to a clip (`data-hs-clip` non-empty) to follow the
 * scene change from `before` to `after`. Unlinked sounds (`data-hs-clip=""`) are untouched. `speed` is a clip
 * now playing at `to` that played at `from`: its sound plays at `to` too, from the same second of its file, as far
 * from the clip's start as that moment now is, and no longer than the clip where it ended with it. The pieces of a
 * sound split by itself (`splitSound`) are trimmed as the one sound they were: the first alone at the head, the last
 * alone at the end, the others moving with them, and a piece trimmed out whole goes.
 */
export async function followClipsIn(
  io: CompositionFolders,
  name: string,
  before: ReadonlyMap<string, SceneSpan>,
  after: ReadonlyMap<string, SceneSpan>,
  opts?: { headTrim?: { slots: ReadonlySet<string>; by: number }; speed?: { slot: string; from: number; to: number } },
): Promise<void> {
  const index = await io.lookIndex(name);
  const audioEls = index.getElements().filter((e) => e.tag === "audio" && e.attributes["data-start"] !== undefined && !!e.attributes["data-hs-clip"]);
  if (audioEls.length === 0) return;

  const headTrim = opts?.headTrim && Math.abs(opts.headTrim.by) > 1e-6 ? opts.headTrim : null;
  const needPeaks = new Map<string, string>();
  let anyChange = false;
  for (const c of audioEls) {
    const clip = c.attributes["data-hs-clip"]!;
    const was = before.get(clip);
    if (!was) continue;
    const now = after.get(clip);
    if (!now) {
      anyChange = true;
      continue;
    }
    const isHead = !!headTrim && headTrim.slots.has(clip);
    const deltaStart = r3(now.start - was.start);
    const deltaLen = r3(now.seconds - was.seconds);
    if (isHead || opts?.speed?.slot === clip || Math.abs(deltaStart) > 1e-6 || Math.abs(deltaLen) > 1e-6) anyChange = true;
    if (isHead || Math.abs(deltaLen) > 1e-6) {
      const src = c.attributes.src ?? "";
      if (src.startsWith(`${AUDIO_DIR}/`)) needPeaks.set(c.attributes.id!, src.slice(AUDIO_DIR.length + 1));
    }
  }
  if (!anyChange) return;

  const fileSeconds = new Map<string, number>();
  for (const [id, file] of needPeaks) {
    const peaks = await peaksOf(io, name, file).catch(() => null);
    if (peaks) fileSeconds.set(id, peaks.seconds);
  }

  await editIn(io, name, (root) => {
    const familyOf = (a: Readonly<Record<string, string>>) => `${a["data-hs-clip"]} ${a["data-hs-words-of"] || a.id}`;
    const pieces = audioEls.map((e) => ({ family: familyOf(e.attributes), start: span(e.attributes).start }));
    for (const c of root.doc.getElements()) {
      if (c.tag !== "audio" || c.attributes["data-start"] === undefined) continue;
      const clip = c.attributes["data-hs-clip"];
      if (!clip) continue;
      const was = before.get(clip);
      if (!was) continue;
      const now = after.get(clip);
      if (!now) {
        root.doc.removeElement(c.id);
        continue;
      }
      const a = c.attributes;
      const p = span(a);
      const kin = pieces.filter((q) => q.family === familyOf(a));
      const [follows, leads] = [kin.some((q) => q.start < p.start - 1e-6), kin.some((q) => q.start > p.start + 1e-6)];
      const deltaStart = r3(now.start - was.start);
      if (opts?.speed?.slot === clip) {
        const { from, to } = opts.speed;
        const start = r3(Math.max(0, now.start + (p.start - was.start) * (from / to)));
        const room = p.start + p.duration <= was.start + was.seconds + 1 / 30 ? now.start + now.seconds - start : Infinity;
        const newDur = r3(Math.max(0.01, Math.min((p.duration * p.rate) / to, room)));
        root.doc.setAttribute(c.id, "data-playback-rate", to === 1 ? null : String(to));
        root.doc.setTiming(c.id, { start });
        root.doc.setAttribute(c.id, "data-duration", String(newDur));
        for (const fade of ["data-fade-in", "data-fade-out"]) if (num(a[fade], 0) > newDur) root.doc.setAttribute(c.id, fade, String(newDur));
        continue;
      }
      if (headTrim && headTrim.slots.has(clip)) {
        // A piece after another one first moves up into what was trimmed before it, or back by what was let out there.
        const moved = follows ? Math.max(-lagOf(p, was), -headTrim.by) : 0;
        const by = follows ? Math.max(0, headTrim.by + moved) : headTrim.by;
        if (leads && by > p.duration - SLIVER) {
          root.doc.removeElement(c.id);
          continue;
        }
        if (moved !== 0 && by <= 1e-6) {
          root.doc.setTiming(c.id, { start: r3(Math.max(0, p.start + deltaStart + moved)) });
          continue;
        }
        const fileSec = fileSeconds.get(a.id!) ?? Infinity;
        if (by > 0) {
          const newFrom = r3(Math.min(p.from + by * p.rate, Math.max(0, fileSec - 0.01)));
          const newDur = r3(Math.max(0.01, Math.min(p.duration - by, (fileSec - newFrom) / p.rate)));
          root.doc.setAttribute(c.id, "data-media-start", newFrom > 0 ? String(newFrom) : null);
          root.doc.setAttribute(c.id, "data-duration", String(newDur));
          if (Math.abs(deltaStart + moved) > 1e-6) root.doc.setTiming(c.id, { start: r3(Math.max(0, p.start + deltaStart + moved)) });
        } else {
          const add = -by;
          const letOut = Math.min(add, p.from / p.rate);
          const newFrom = r3(p.from - letOut * p.rate);
          const newDur = r3(Math.min(p.duration + letOut, (fileSec - newFrom) / p.rate));
          root.doc.setAttribute(c.id, "data-media-start", newFrom > 0 ? String(newFrom) : null);
          root.doc.setAttribute(c.id, "data-duration", String(newDur));
          const shift = r3(deltaStart + (add - letOut));
          if (Math.abs(shift) > 1e-6) root.doc.setTiming(c.id, { start: r3(Math.max(0, p.start + shift)) });
        }
        continue;
      }
      if (Math.abs(deltaStart) > 1e-6) {
        root.doc.setTiming(c.id, { start: r3(Math.max(0, p.start + deltaStart)) });
      }
      const deltaLen = r3(now.seconds - was.seconds);
      if (Math.abs(deltaLen) > 1e-6) {
        const fileSec = fileSeconds.get(a.id!) ?? Infinity;
        // A sound that starts later than its clip still ends with it.
        const room = now.seconds - lagOf(p, was);
        if (follows && room < SLIVER) {
          root.doc.removeElement(c.id);
          continue;
        }
        const newDur = r3(Math.max(0.01, Math.min(room, leads ? p.duration : (fileSec - p.from) / p.rate)));
        root.doc.setAttribute(c.id, "data-duration", String(newDur));
        if (num(a["data-fade-out"], 0) > newDur) root.doc.setAttribute(c.id, "data-fade-out", String(newDur));
      }
    }
  });
}

/**
 * After a range cut or word cut splits linked sound, links each linked piece (`data-hs-clip` non-empty)
 * to the leaf clip it now lies under. Unlinked sounds (`data-hs-clip=""`) stay unlinked, and those of a clip in a row above stay its own.
 */
export async function relinkUnderIn(
  io: CompositionFolders,
  name: string,
  leaves: readonly Pick<CompositionShot, "slot" | "start" | "seconds" | "recording">[],
  which: (a: Readonly<Record<string, string>>) => boolean = () => true,
): Promise<void> {
  const index = await io.lookIndex(name);
  const above = aboveIn(index);
  const only = (a: Readonly<Record<string, string>>) => which(a) && !above.has(a["data-hs-clip"] ?? "");
  const pick = (a: Readonly<Record<string, string>>): string | null => {
    const p = span(a);
    const rec = a["data-hs-recording"] || null;
    let bestSame: { slot: string; overlap: number } | null = null;
    let bestAny: { slot: string; overlap: number } | null = null;
    for (const l of leaves) {
      const overlap = Math.min(p.start + p.duration, l.start + l.seconds) - Math.max(p.start, l.start);
      if (overlap <= 1e-6) continue;
      if (rec !== null && l.recording === rec && (!bestSame || overlap > bestSame.overlap)) bestSame = { slot: l.slot, overlap };
      if (!bestAny || overlap > bestAny.overlap) bestAny = { slot: l.slot, overlap };
    }
    return (bestSame ?? bestAny)?.slot ?? null;
  };
  const needsUpdate = index.getElements().some((e) => {
    if (e.tag !== "audio" || e.attributes["data-start"] === undefined || !e.attributes["data-hs-clip"] || !only(e.attributes)) return false;
    const under = pick(e.attributes);
    return under !== null && under !== e.attributes["data-hs-clip"];
  });
  if (!needsUpdate) return;
  await editIn(io, name, (root) => {
    for (const c of root.doc.getElements()) {
      if (c.tag !== "audio" || c.attributes["data-start"] === undefined || !c.attributes["data-hs-clip"] || !only(c.attributes)) continue;
      const under = pick(c.attributes);
      if (under !== null && under !== c.attributes["data-hs-clip"]) root.doc.setAttribute(c.id, "data-hs-clip", under);
    }
  });
}

/**
 * A sound linked to a block of scenes (a clip split in two before editor-by-hand 823 kept one sound, linked to the block) cut where they meet, each
 * piece linked to the scene it lies under: before one of them alone changes its speed or its ends, since one sound plays one
 * stretch at one speed. `holders` are the blocks the scene is in, none for a scene on the timeline itself.
 */
export async function soundPerSceneIn(io: CompositionFolders, name: string, holders: readonly string[]): Promise<void> {
  if (holders.length === 0) return;
  const blocks = new Set(holders);
  const leaves = placedLeaves((await io.read(name)).shotsInOrder).filter((l) => l.path?.some((p) => blocks.has(p)));
  const held = (a: Readonly<Record<string, string>>) => blocks.has(a["data-hs-clip"] ?? "");
  for (const leaf of leaves.slice(1)) await cutRangeIn(io, name, leaf.start, leaf.start, held);
  await relinkUnderIn(io, name, leaves, held);
}

/** What an edit does to the sound before anything else of it is written: when it's refused there, the sound is as it was. */
export async function soundFirst(io: CompositionFolders, name: string, change: () => Promise<void>): Promise<void> {
  const rel = io.rel(name, "index.html");
  const was = await io.store.readText(rel);
  try {
    await change();
  } catch (error) {
    if (was !== null) await io.store.writeText(rel, was);
    throw error;
  }
}

/** A track's name, fader, mute, solo, and whether it's a voice or ducks under one. */
export function editTrack(io: CompositionFolders, name: string, n: number, change: AudioTrackEdit): Promise<CompositionDetail> {
  return io.one(name, async () => {
    if (change.volume !== undefined && !(change.volume >= 0 && change.volume <= MAX_GAIN)) throw new CompositionError(400, `A track's gain is 0 to ${MAX_GAIN} (+12 dB).`);
    if (change.label !== undefined && (typeof change.label !== "string" || change.label.length > 60)) throw new CompositionError(400, "A track's name is at most 60 characters.");
    return edit(io, name, `track A${n}`, (root) => {
      ensureTrack(root, n);
      const g = groupOf(root.doc, n)!;
      const set = (k: string, on: boolean | undefined) => on !== undefined && root.doc.setAttribute(g.id, k, on ? "" : null);
      if (change.volume !== undefined) root.doc.setAttribute(g.id, "data-volume", change.volume === 1 ? null : String(Math.round(change.volume * 1e6) / 1e6));
      set("data-hs-muted", change.muted);
      set("data-hs-solo", change.solo);
      set("data-hs-voice", change.voice);
      // A voice track doesn't duck under itself.
      set("data-hs-duck", change.voice ? false : change.duck);
      const label = change.label?.trim() || g.attributes["data-label"] || `A${n}`;
      // A track named for what it is: a voice track is "Voice" until it's named otherwise.
      const named = change.voice === true && label === `A${n}` ? "Voice" : change.voice === false && label === "Voice" ? `A${n}` : label;
      root.doc.setAttribute(g.id, "data-label", named);
    });
  });
}

/** Mutes and solos into each bus's `data-hidden`, and every ducked track's clips carved again against the voices. */
async function mix(io: CompositionFolders, name: string, root: Root): Promise<void> {
  const groups = root.doc.getElements().filter((e) => e.tag === "hf-audio-group" && trackOf(e.attributes.id) !== null);
  const soloing = groups.some((g) => has(g.attributes, "data-hs-solo"));
  for (const g of groups) {
    const out = has(g.attributes, "data-hs-muted") || (soloing && !has(g.attributes, "data-hs-solo"));
    if (out !== has(g.attributes, "data-hidden")) root.doc.setAttribute(g.id, "data-hidden", out ? "" : null);
  }
  const { clips, ducked, voices, sources } = duckingIn(root.doc);
  for (const bed of clips) {
    if (ducked.includes(bed)) await carve(io, name, root, bed.id, voices, sources);
    else if (has(bed.attributes, "data-fx-carve")) uncarve(root, bed.id);
  }
}

/** The sounds on the timeline: which duck, under which voices, and the voices' tracks. */
function duckingIn(doc: Look) {
  const all = doc.getElements();
  const tracks = (mark: string) => all.filter((e) => e.tag === "hf-audio-group" && trackOf(e.attributes.id) !== null && has(e.attributes, mark)).map((g) => g.attributes.id!);
  const clips = all.filter((e) => e.tag === "audio" && e.attributes.id && e.attributes["data-start"] !== undefined);
  const on = (ids: string[]) => clips.filter((c) => ids.includes(c.attributes["data-audio-group"] ?? ""));
  const sources = tracks("data-hs-voice");
  return { clips, ducked: on(tracks("data-hs-duck")), voices: on(sources), sources };
}

const plays = (voice: Element, bed: Element) => {
  const v = span(voice.attributes);
  const b = span(bed.attributes);
  return v.start < b.start + b.duration && v.start + v.duration > b.start;
};

const span = (a: Readonly<Record<string, string>>) => ({ start: num(a["data-start"], 0), duration: num(a["data-duration"], 0), from: num(a["data-media-start"], 0), rate: rateOf(a) });
/** A sound's span with `soundPlay`'s ways between its file's seconds and the timeline's. */
const playOf = (a: Readonly<Record<string, string>>) => {
  const s = span(a);
  return { ...s, ...soundPlay({ ...s, mediaStart: s.from }) };
};

/** How long after its scene's start a sound starts, 0 when it doesn't. */
const lagOf = (sound: { start: number }, scene: SceneSpan): number => Math.max(0, sound.start - scene.start);

/** A sound a recording gave, linked to a scene: the file it plays, the second of the recording that file starts at (`base`), and the file seconds it plays. */
export interface LinkedVoice {
  clip: string;
  recording: string;
  file: string;
  base: number;
  lag: number;
  from: number;
  to: number;
  rate: number;
}

/** The recordings' sounds linked to these scenes (`spans` says where each scene is). */
export async function linkedVoicesIn(io: CompositionFolders, name: string, slots: ReadonlySet<string>, spans: ReadonlyMap<string, SceneSpan>): Promise<LinkedVoice[]> {
  return (await io.lookIndex(name)).getElements().flatMap((e) => {
    const a = e.attributes;
    const clip = a["data-hs-clip"] ?? "";
    const recording = a["data-hs-recording"];
    const scene = spans.get(clip);
    if (e.tag !== "audio" || a["data-start"] === undefined || !recording || !scene || !slots.has(clip) || !a.src?.startsWith(`${AUDIO_DIR}/`)) return [];
    const play = playOf(a);
    return [{ clip, recording, file: a.src.slice(AUDIO_DIR.length + 1), base: num(a["data-hs-file-from"], 0), lag: lagOf(play, scene), from: play.from, to: play.to, rate: play.rate }];
  });
}

/** Every piece that plays `was` of a recording plays `now` instead, the same seconds of the recording. All of them, so they stay one family of words. */
export async function repointVoiceIn(io: CompositionFolders, name: string, recording: string, was: { file: string; base: number }, now: { file: string; base: number }): Promise<void> {
  await editIn(io, name, ({ doc }) => {
    for (const { id, tag, attributes: a } of doc.getElements()) {
      if (tag !== "audio" || a["data-hs-recording"] !== recording || a.src !== `${AUDIO_DIR}/${was.file}`) continue;
      const from = r3(num(a["data-media-start"], 0) + was.base - now.base);
      const own = a.id;
      doc.setAttribute(id, "src", `${AUDIO_DIR}/${now.file}`);
      // The SDK names an element again when its id was its old file's name; its words' pins and corrections are kept by the id it had.
      if (own) doc.setAttribute(id, "id", own);
      doc.setAttribute(id, "data-media-start", from > 0 ? String(from) : null);
      doc.setAttribute(id, "data-hs-file-from", now.base > 0 ? String(now.base) : null);
    }
  });
}

/** The carve's nodes and lanes taken off a clip; anything built by hand on it stays. */
function uncarve(root: Root, id: string): void {
  const el = root.doc.getElements().find((e) => e.id === id)!;
  const { chain, lanes } = withoutCarve(el.attributes);
  root.doc.setAttribute(id, "data-fx-carve", null);
  root.doc.setAttribute(id, "data-fx-chain", chain.nodes.length ? serializeAudioFxChain(chain) : null);
  root.doc.setAttribute(id, "data-automation", lanes.length ? JSON.stringify({ version: 1, lanes }) : null);
}

function withoutCarve(a: Readonly<Record<string, string>>): { chain: HfAudioFxChain; lanes: { target: string }[] } {
  const nodes = a["data-fx-chain"] ? parseAudioFxChain(a["data-fx-chain"]).nodes : [];
  const stale = nodes.filter((n) => n.fromCarve && n.id).map((n) => `fx.${n.id}.`);
  let lanes: { target: string }[] = [];
  try {
    lanes = a["data-automation"] ? ((JSON.parse(a["data-automation"]) as { lanes?: { target: string }[] }).lanes ?? []) : [];
  } catch {
    lanes = [];
  }
  return { chain: { version: 1, nodes: nodes.filter((n) => !n.fromCarve) }, lanes: lanes.filter((l) => !stale.some((p) => String(l.target).startsWith(p))) };
}

/** A stretch of a sound file as a clip plays it, and the file's stamp: all its samples are made from. */
interface Heard {
  file: string;
  stamp: string;
  from: number;
  duration: number;
  rate: number;
}

/** How a bed ducks under its voices: the bands dipped, the bed's level, and each band's level as the voices speak. */
interface Ducking {
  bands: ReturnType<typeof carveBands>;
  duck: ReturnType<typeof analyseCarveDuck>;
  dynamics: ReturnType<typeof analyseCarveDynamics>;
}

/** The stretches the mix last heard, so an edit decodes only the clips it changed: 256 MB, some 23 minutes of sound. */
const HEARD = new Held<Float32Array>(256 * 2 ** 20, (samples) => samples.byteLength);
/** The duckings last worked out: the same bed under the same voices ducks as it did. */
const DUCKINGS = new Held<{ ducking: Ducking | null }>(32);

/** The stretches being decoded now, so one asked for twice is decoded once. */
const HEARING = new Map<string, Promise<Float32Array>>();

/** What a sound plays, on the timeline's clock: at its speed, its pitch kept. */
async function heardOf(io: CompositionFolders, name: string, a: Readonly<Record<string, string>>): Promise<Heard> {
  const { from, duration, rate } = span(a);
  const file = io.store.path(io.rel(name, a.src ?? ""));
  return { file, stamp: await stampOf(file), from, duration, rate };
}

async function heard(ffmpeg: string, h: Heard): Promise<Float32Array> {
  const key = JSON.stringify(h);
  const kept = HEARD.get(key) ?? HEARING.get(key);
  if (kept) return kept;
  const hearing = decode(ffmpeg, h.file, CARVE_RATE, h.from, h.duration, undefined, h.rate)
    .then((samples) => HEARD.set(key, samples))
    .finally(() => HEARING.delete(key));
  HEARING.set(key, hearing);
  return hearing;
}

/** Decodes what the mix is going to hear while the rest of the edit is made. One that can't be read is the mix's to refuse. */
function hearAhead(io: CompositionFolders, name: string, doc: Look): void {
  const { ducked, voices } = duckingIn(doc);
  for (const e of new Set(ducked.flatMap((bed) => [bed, ...voices.filter((v) => plays(v, bed))]))) {
    heardOf(io, name, e.attributes).then((h) => heard(io.ffmpeg, h)).catch(() => undefined);
  }
}

/** How `bed` ducks under `voices`, each `at` seconds after the bed starts; null when nothing is heard over it. */
async function duckingOf(ffmpeg: string, bed: Heard, voices: (Heard & { at: number })[]): Promise<Ducking | null> {
  const key = JSON.stringify([bed, voices]);
  const kept = DUCKINGS.get(key);
  if (kept) return kept.ducking;
  const profile = carveProfile(STRENGTH);
  const [under, ...said] = await Promise.all([heard(ffmpeg, bed), ...voices.map(({ at: _, ...v }) => heard(ffmpeg, v))]);
  const voice = mixCarveSources(said.map((samples, i) => ({ samples, offsetSeconds: voices[i]!.at })), CARVE_RATE);
  if (voice.length === 0) return DUCKINGS.set(key, { ducking: null }).ducking;
  const bands = carveBands(voice, CARVE_RATE, profile);
  return DUCKINGS.set(key, {
    ducking: { bands, duck: profile.duckDb > 0 ? analyseCarveDuck(voice, under!, CARVE_RATE, profile, 0) : [], dynamics: analyseCarveDynamics(voice, CARVE_RATE, bands) },
  }).ducking;
}

/**
 * One bed clip carved against the voices playing over it, as HyperFrames' `carve.mjs` does: the voices
 * summed onto the bed's clock, dips where they speak and a level match under them, each an envelope
 * that follows the speech, written as the bed's `data-fx-carve`, `data-fx-chain` and `data-automation`.
 * A bed no voice plays over has its carve taken off.
 */
async function carve(io: CompositionFolders, name: string, root: Root, id: string, voices: Element[], sources: string[]): Promise<void> {
  const bedEl = root.doc.getElements().find((e) => e.id === id)!;
  const bed = span(bedEl.attributes);
  const over = voices.filter((v) => plays(v, bedEl));
  if (over.length === 0) return uncarve(root, id);
  const [under, ...said] = await Promise.all([bedEl, ...over].map((e) => heardOf(io, name, e.attributes)));
  const ducking = await duckingOf(io.ffmpeg, under!, said.map((v, i) => ({ ...v, at: span(over[i]!.attributes).start - bed.start })));
  if (!ducking) return uncarve(root, id);
  const { bands, duck, dynamics } = ducking;
  const kept = withoutCarve(bedEl.attributes);
  let claimed: HfAudioFxChain = { version: 1, nodes: kept.chain.nodes };
  const mint = (node: HfAudioFxNode): HfAudioFxNode => {
    const made = { ...node, id: mintAudioFxNodeId(claimed), fromCarve: true };
    claimed = { version: 1, nodes: [...claimed.nodes, made] };
    return made;
  };
  const bandNodes = bands.map((b) => mint(carveBandsToChain([b]).nodes[0]!));
  const duckNode = duck.length > 0 ? mint({ type: "gain", enabled: true, params: { ...defaultAudioFxParams("gain"), gain: 0 } } as HfAudioFxNode) : null;
  const chain: HfAudioFxChain = { version: 1, nodes: [...bandNodes, ...(duckNode ? [duckNode] : []), ...kept.chain.nodes] };
  const laneFor = (nodeId: string, points: { t: number; v: number }[]) => {
    const timed = points.map((p) => ({ t: Number(p.t.toFixed(3)), v: p.v })).filter((p) => p.t >= 0);
    if ((timed[0]?.t ?? 0) > 0) timed.unshift({ t: 0, v: 0 });
    return timed.length > 1 ? [{ target: `fx.${nodeId}.gain`, points: timed }] : [];
  };
  const lanes = [
    ...kept.lanes,
    ...dynamics.flatMap((d, i) => (bandNodes[i]?.id ? laneFor(bandNodes[i]!.id!, d.points) : [])),
    ...(duckNode?.id ? laneFor(duckNode.id, duck) : []),
  ];
  root.doc.setAttribute(id, "data-fx-carve", JSON.stringify({ enabled: true, sources, strength: STRENGTH }));
  root.doc.setAttribute(id, "data-fx-chain", serializeAudioFxChain(chain));
  root.doc.setAttribute(id, "data-automation", lanes.length ? JSON.stringify({ version: 1, lanes }) : null);
}
