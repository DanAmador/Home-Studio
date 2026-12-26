import { editing } from "./edits";
import { runFile, startProgram, stopTree } from "../processes";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CompositionAudio, CompositionDetail, NarrationBrief, NarrationVoice, Transcript, TranscriptDispute, TranscriptState, TranscriptWord, WordEdit } from "@homestudio/contract/api";
import { soundPlay } from "@homestudio/contract/sound";
import { anchoredWords } from "./anchors";
import { wavBytes } from "@homestudio/prep-modules/wav.mjs";
import { tarOnPath } from "@homestudio/prep-modules/speakers-sherpa/models.mjs";
import { decode, fileIn } from "./audio";
import { hyperframesCommand } from "../hyperframes-cli";
import { hyperframesEnv } from "./check";
import { fileWithOnsets } from "./onsets";
import { detectLanguage } from "./languages";
import { PARAKEET_DIR, PARAKEET_FILES, parakeetUrl } from "./parakeet";
import { CompositionError, type CompositionFolders, ModelNeeded, r3 } from "./record";
import { activeConfiguration, offersStep, type Configuration } from "../configuration";
import { EARLY, heardAgain, twoModels, vote } from "./two-models";
import { keptText } from "../kept-files";
import { replaceFile } from "../replace-file";

/**
 * A voice clip's words (HomeStudio#105). A sound file on a voice track is transcribed once, by itself,
 * with Parakeet through sherpa-onnx (`sherpaParakeet`, parakeet.ts), and German again with Whisper large-v3
 * (`speechTranscriber`). Its words go beside the file as `<file>.transcript.json`, with the silences its
 * waveform has, found against its own noise floor. Parakeet runs a
 * word on to where the next begins, pause and all, on an 80 ms grid, so a word's edges are moved out
 * of the silences, and where it left room between two words a short quiet there is where they meet.
 * One file is transcribed at a time; the page hears each step as an engine event.
 */

/** What a transcription can be told: where it has got to (0 to 1), and when to stop. */
export interface HearOptions {
  progress?: (fraction: number) => void;
  signal?: AbortSignal;
  /** The language it's known to be in, when it is: `de` is heard by Whisper alone (`speechTranscriber`). */
  language?: string;
}

/**
 * Words with times in seconds of the file, as `hyperframes transcribe` writes `transcript.json`. `hearAgain`, where the transcriber
 * has it (`speechTranscriber`'s), hears a stretch of a file again by the vote of differently padded windows (comedy-pass 530).
 */
export interface Transcriber {
  (audio: string, options?: HearOptions): Promise<{ model: string; words: { id?: string; text: string; start: number; end: number }[]; madeUp?: MadeUp[]; disputes?: TranscriptDispute[]; reheard?: Reheard; gaps?: WordGap[] }>;
  hearAgain?: (audio: string, span: { from: number; to: number }, signal?: AbortSignal) => Promise<HeardAgain>;
}

/**
 * How many stretches where Parakeet's words were kept Whisper heard again (comedy-pass 522), how many of them took Whisper's words, and
 * how many had no reading most of its windows agreed on (530; said only when there were some).
 */
export interface Reheard { stretches: number; took: number; undecided?: number }

/**
 * A stretch of a file heard again by Whisper on `PADS.length` windows (530): each window's words over the stretch (seconds of the file,
 * `readings`), the words most of them agree on (null when no reading has a majority) and how many agree.
 */
export interface HeardAgain { words: { text: string; start: number; end: number }[] | null; agree: number; of: number; readings: string[] }

/** A stretch where someone spoke and no word came out, heard again on the leveled sound (516): `heard` is what was put in (empty: nothing). */
export interface WordGap { from: number; to: number; stretched?: string; heard: string }

/** A stretch Whisper wrote that nobody said (two-new-shows#439), and what Parakeet heard there instead (empty: nothing, so it was dropped). */
export interface MadeUp { from: number; to: number; wrote: string; heard: string }

const RATE = 16000;
const FRAME = 0.01;
/** A pause is 0.2 s or more of quiet; quiet is 12 dB over the noise floor, never louder than 20 dB under the speech. */
const MIN_SILENCE = 0.2;
const OVER_FLOOR_DB = 12;
const UNDER_SPEECH_DB = 20;
/**
 * The longest stretch of sound HyperFrames 0.8.106 transcribes in one go: it sets the decode timeout to
 * max(30 min, seconds × 2000 ms) with the seconds read from the WAV's bytes, so past 900 s the timeout is no integer
 * and Node refuses it (prep-recipes#174). `chunked`'s default; Parakeet no longer goes through HyperFrames (457) and
 * Whisper is heard in pieces of 2 minutes, so nothing the engine runs is cut at 14 minutes now.
 */
export const CHUNK_SECONDS = 14 * 60;
/** A piece is cut at the quietest 100 ms within this many seconds either side of where it would end. */
const CUT_SLACK = 5;
const CUT_SPAN = 0.1;
/** The shortest quiet between two words Parakeet left room between that is taken as their boundary. */
const GAP = 0.05;
/** Parakeet's time grid: its encoder's 80 ms frames. */
const GRID = 0.08;
const SENTENCE_END = /[.?!…]["'”’)\]]*$/;

export const transcriptPath = (io: CompositionFolders, name: string, file: string) => `${fileIn(io, name, file)}.transcript.json`;

/**
 * The owner's edits to a file's words (HomeStudio#73), kept apart from what Parakeet made: in
 * `words/<file>.json` in the composition's folder, which its history keeps (the transcript beside the
 * sound file is out of it), so a word edit is part of the change it makes and one undo takes it back.
 * Each edit is kept by the word's id with the word as Parakeet made it (`was`), so it's laid only on
 * that word, and found again by its text and time when the file is transcribed again.
 */
interface WordEdits {
  file: string;
  edits: Record<string, { was: Said; text?: string; start?: number; end?: number; byHand?: true }>;
  /** Edits not found again after transcribing again. */
  lost?: { text: string; start: number; end: number; edit: WordEdit }[];
}
type Said = { text: string; start: number; end: number };

const EDITS_DIR = "words";
const editsRel = (io: CompositionFolders, name: string, file: string) => io.rel(name, `${EDITS_DIR}/${file}`) + ".json";
const sameWord = (a: Said, b: Said) => a.text === b.text && Math.abs(a.start - b.start) < 0.0015 && Math.abs(a.end - b.end) < 0.0015;
const editOf = (e: WordEdits["edits"][string]): WordEdit => ({ ...(e.text !== undefined ? { text: e.text } : {}), ...(e.start !== undefined ? { start: e.start } : {}), ...(e.end !== undefined ? { end: e.end } : {}) });

async function readEdits(io: CompositionFolders, name: string, file: string): Promise<WordEdits | null> {
  const text = await io.store.readText(editsRel(io, name, file));
  return text ? (JSON.parse(text) as WordEdits) : null;
}

/** The edits written, or taken away once there are none: written in the change, committed with it. */
async function writeEdits(io: CompositionFolders, name: string, edits: WordEdits): Promise<void> {
  if (Object.keys(edits.edits).length === 0 && !edits.lost?.length) await io.store.remove(editsRel(io, name, edits.file));
  else await io.store.writeText(editsRel(io, name, edits.file), `${JSON.stringify({ ...edits, ...(edits.lost?.length ? {} : { lost: undefined }) }, null, 1)}\n`);
}

/** The owner's word edits on `from` laid on `to` too, a file of the same recording that begins `by` s earlier and has these words. */
export async function carryEdits(io: CompositionFolders, name: string, from: string, to: string, by: number, words: readonly TranscriptWord[]): Promise<void> {
  const kept = await readEdits(io, name, from);
  if (!kept) return;
  const later = <T extends { start?: number; end?: number }>(x: T): T => ({ ...x, ...(x.start !== undefined ? { start: r3(x.start + by) } : {}), ...(x.end !== undefined ? { end: r3(x.end + by) } : {}) });
  const has = await readEdits(io, name, to);
  const edits = { ...has?.edits };
  for (const [id, e] of Object.entries(kept.edits)) {
    // A word the old file's edge cut short has its whole length in the new one.
    const now = words.find((w) => w.id === id && w.text === e.was.text);
    edits[id] = { ...later(e), was: now ? { text: now.text, start: now.start, end: now.end } : later(e.was) };
  }
  const lost = [...(has?.lost ?? []), ...(kept.lost ?? []).map((l) => ({ ...later(l), edit: later(l.edit) }))];
  await writeEdits(io, name, { file: to, edits, ...(lost.length ? { lost } : {}) });
}

/** The words with the owner's edits on them: a correction keeps what Parakeet heard, a retime says so. Pure. */
function withEdits(t: Transcript, edits: WordEdits | null): Transcript {
  if (!edits) return t;
  const words = t.words.map((w): TranscriptWord => {
    const e = edits.edits[w.id];
    if (!e || !sameWord(e.was, w)) return w;
    const out: TranscriptWord = { ...w };
    if (e.text !== undefined) Object.assign(out, { text: e.text, heard: w.text });
    if (e.byHand) out.byHand = true;
    if (e.start !== undefined || e.end !== undefined) Object.assign(out, { start: e.start ?? w.start, end: e.end ?? w.end, retimed: true });
    return out;
  });
  return { ...t, words, ...(edits.lost?.length ? { lost: edits.lost } : {}) };
}

/** What Parakeet made of a file, as it came; the short quiets found once for one made before they were kept. */
export async function readMade(io: CompositionFolders, name: string, file: string): Promise<Transcript | null> {
  const at = transcriptPath(io, name, file);
  const t = await keptText(at).then((x) => JSON.parse(x) as Transcript, () => null);
  if (!t || t.quiets) return t;
  t.quiets = silencesIn(await decode(io.ffmpeg, fileIn(io, name, file), RATE), RATE, GAP);
  await writeFile(`${at}.part`, JSON.stringify(t, null, 1));
  await replaceFile(`${at}.part`, at);
  return t;
}

/** Where a file's transcript stands: a job on it, else whether one is kept beside it. */
export function stateOf(io: CompositionFolders, name: string, file: string, at: string): TranscriptState {
  return io.transcripts.get(`${name}/${file}`) ?? (existsSync(`${at}.transcript.json`) ? { state: "done" } : { state: "none" });
}

/**
 * A file's transcript with the owner's edits on it, or null when it has none yet. Given the composition's sound, a file that is
 * a recording's voice has its words start where each is heard, as the recording's onsets say where they're kept (445).
 */
export async function readTranscript(io: CompositionFolders, name: string, file: string, audio?: CompositionAudio): Promise<Transcript | null> {
  const t = await readMade(io, name, file);
  const edited = t && withEdits(t, await readEdits(io, name, file));
  return edited && audio ? fileWithOnsets(io, edited, file, audio) : edited;
}

/** The loudness of each 10 ms of a recording, in dB (never below -100). */
export function loudnessDb(samples: Float32Array, rate: number): number[] {
  const per = Math.round(rate * FRAME);
  const db: number[] = [];
  for (let i = 0; i + per <= samples.length; i += per) {
    let sum = 0;
    for (let j = i; j < i + per; j++) sum += samples[j]! * samples[j]!;
    db.push(Math.max(-100, 10 * Math.log10(sum / per + 1e-12)));
  }
  return db;
}

/** The quiet stretches of a recording, 0.2 s or more, against its own noise floor: 10 ms frames' loudness, the floor its 10th percentile. */
export function silencesIn(samples: Float32Array, rate: number, minSeconds = MIN_SILENCE): { start: number; end: number }[] {
  const db = loudnessDb(samples, rate);
  if (db.length === 0) return [];
  const sorted = [...db].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.1)]!;
  const speech = sorted[Math.floor(sorted.length * 0.95)]!;
  const quiet = Math.min(Math.max(floor + OVER_FLOOR_DB, -60), speech - UNDER_SPEECH_DB);
  const out: { start: number; end: number }[] = [];
  let from = -1;
  for (let i = 0; i <= db.length; i++) {
    const still = i < db.length && db[i]! < quiet;
    if (still && from < 0) from = i;
    if (!still && from >= 0) {
      if ((i - from) * FRAME >= minSeconds - 1e-9) out.push({ start: r3(from * FRAME), end: r3(Math.min(i * FRAME, samples.length / rate)) });
      from = -1;
    }
  }
  return out;
}

/** The most room (s) between two words that a short quiet in it may border; a longer gap is a pause. */
const ROOM = 0.5;

/**
 * A word's edges moved out of the silences: a word never starts or ends inside a pause, nor a grid
 * step past one. Parakeet starts the first word after a pause early, sometimes wholly inside the
 * pause: that word starts where the pause ends, keeping its length, and the words after it start no
 * earlier than it ends.
 */
export function fitWords(words: { id?: string; text: string; start: number; end: number }[], silences: { start: number; end: number }[], gaps: { start: number; end: number }[] = []): TranscriptWord[] {
  let floor = 0;
  // Where Parakeet left room between two words and the waveform has a short quiet there, that's the boundary.
  const edged = words.map((w) => ({ ...w }));
  for (let i = 0; i + 1 < edged.length; i++) {
    const a = edged[i]!;
    const b = edged[i + 1]!;
    // Only room inside a run of words: across a longer pause the first short quiet in it is no border, and the word after the
    // pause would be pulled back into it (445: "Und" laid 0.6 s early, over a laugh).
    if (b.start - a.end < 0.01 || b.start - a.end > ROOM) continue;
    const g = gaps.find((g) => g.end > a.end - GRID && g.start < b.start + GRID && g.start > a.start && g.end < b.end);
    if (!g) continue;
    a.end = g.start;
    b.start = g.end;
  }
  return edged.map((w, i) => {
    let { start, end } = w;
    const length = end - start;
    for (const s of silences) {
      // A silence its start falls in, or one ending within a grid step after it: the word starts where it ends.
      if (s.start <= start + GRID && s.end > start && s.end < end + GRID) {
        // A word Parakeet put wholly inside the pause keeps its length after it.
        if (end <= s.end + 0.02) end = s.end + length;
        start = s.end;
      }
      // One its end falls in, or one ending within a grid step before it: the word ends where it begins.
      if (s.start > start && s.start < end && s.end >= end - GRID) end = s.start;
    }
    start = Math.max(start, floor);
    end = Math.max(end, start + 0.01);
    floor = end;
    return { id: w.id && /^w\d+$/.test(w.id) ? w.id : `w${i}`, text: w.text, start: r3(start), end: r3(end), confidence: null };
  });
}

/** A sound file heard by `transcriber` and fitted to its own waveform: its words, silences and quiets, ready to keep as `<file>.transcript.json`. `file` is what the transcript calls it. */
export async function transcriptOf(transcriber: Transcriber, ffmpeg: string, audio: string, file: string, options?: HearOptions): Promise<Transcript> {
  const [heard, samples] = await Promise.all([transcriber(audio, options), decode(ffmpeg, audio, RATE)]);
  const silences = silencesIn(samples, RATE);
  const quiets = silencesIn(samples, RATE, GAP);
  return { file, engine: "parakeet", model: heard.model, seconds: r3(samples.length / RATE), words: fitWords(heard.words, silences, quiets), silences, quiets, madeAt: new Date().toISOString(), ...(heard.madeUp ? { madeUp: heard.madeUp } : {}), ...(heard.disputes ? { disputes: heard.disputes } : {}), ...(heard.reheard ? { reheard: heard.reheard } : {}), ...(heard.gaps ? { gaps: heard.gaps } : {}) };
}

/** Asks for a file's transcript: queued behind any other, unless one is on its way or (unless `again`) kept already. `signal` stops it, quietly: the file has no transcript after. */
export function transcribe(io: CompositionFolders, name: string, file: string, again: boolean, signal?: AbortSignal): boolean {
  const at = fileIn(io, name, file);
  if (!existsSync(at)) throw new CompositionError(404, `"${name}" has no sound file "${file}".`);
  const now = stateOf(io, name, file, at).state;
  if (now === "queued" || now === "running" || (!again && now !== "none")) return false;
  if (!io.transcriber) throw new CompositionError(409, "This engine has no transcriber.");
  const key = `${name}/${file}`;
  const set = (state: TranscriptState | null) => {
    if (state) io.transcripts.set(key, state);
    else io.transcripts.delete(key);
    io.transcriptChanged(name, file, state ?? stateOf(io, name, file, at));
  };
  set({ state: "queued", since: new Date().toISOString() });
  const transcriber = io.transcriber;
  io.transcribing = io.transcribing.then(async () => {
    if (signal?.aborted) return set(null);
    set({ state: "running", since: new Date().toISOString() });
    try {
      const made = await transcriptOf(transcriber, io.ffmpeg, at, file, { signal });
      const out = `${at}.transcript.json`;
      const before = await readMade(io, name, file).catch(() => null);
      await writeFile(`${out}.part`, JSON.stringify(made, null, 1));
      await replaceFile(`${out}.part`, out);
      // What holds to its words, and the captions, placed before it's said to be done.
      await io.afterWords(name, file, before).catch(() => undefined);
      set(null);
    } catch (error) {
      if (signal?.aborted) return set(null);
      if (error instanceof ModelNeeded) io.waitsForModel(error.models, name, file, again);
      set({ state: "failed", error: error instanceof Error ? error.message : String(error) });
    }
  });
  return true;
}

/** A stretch of a sound file (`from`, `to`, seconds of the file) heard again by the transcriber's vote of windows (530); changes nothing. */
export async function hearAgain(io: CompositionFolders, name: string, file: string, from: number, to: number): Promise<HeardAgain> {
  const at = fileIn(io, name, file);
  if (!existsSync(at)) throw new CompositionError(404, `"${name}" has no sound file "${file}".`);
  if (!(to > from)) throw new CompositionError(400, "`to` must be after `from`.");
  // ponytail: the same short windows the transcriber uses; a longer stretch is refused rather than heard in pieces.
  if (to - from > SHORT_SECONDS) throw new CompositionError(400, `A stretch heard again is ${SHORT_SECONDS} s at most.`);
  const hear = io.transcriber?.hearAgain;
  if (!hear) throw new CompositionError(409, "This engine's transcriber can't hear a stretch again.");
  return hear(at, { from, to });
}

/**
 * Every file a voice clip plays aloud that has no transcript yet, asked for (318: a muted clip is never heard, so its sound isn't:
 * it is asked for when the clip's gain rises, by the edit that does it). A file that clips play and none plays aloud on a voice
 * track any more has the job this asked for stopped, if it hasn't finished. Answers whether any was asked for.
 */
export function transcribeVoices(io: CompositionFolders, name: string, audio: CompositionAudio): boolean {
  if (!io.transcriber) return false;
  const voices = new Set(audio.tracks.filter((t) => t.voice).map((t) => t.n));
  const aloud = new Set(audio.clips.filter((c) => voices.has(c.track) && c.volume > 0).map((c) => c.file));
  for (const c of audio.clips) if (!aloud.has(c.file)) io.hearing.get(`${name}/${c.file}`)?.abort();
  const files = new Set([...aloud].filter((file) => audio.files.some((f) => f.file === file && f.transcript.state === "none")));
  let asked = false;
  for (const file of files) {
    const stop = new AbortController();
    io.hearing.set(`${name}/${file}`, stop);
    asked = transcribe(io, name, file, false, stop.signal) || asked;
  }
  return asked;
}

/** A composition's narration: each voice clip's words in seconds of the composition, its sentences and pauses. */
export async function narrationOf(io: CompositionFolders, name: string, audio: CompositionAudio): Promise<NarrationBrief> {
  const voices = new Set(audio.tracks.filter((t) => t.voice).map((t) => t.n));
  const anchored = await anchoredWords(io, name);
  const out: NarrationVoice[] = [];
  for (const c of audio.clips.filter((c) => voices.has(c.track)).sort((p, q) => p.start - q.start || p.track - q.track)) {
    const state = audio.files.find((f) => f.file === c.file)?.transcript.state ?? "none";
    const t = state === "done" ? await readTranscript(io, name, c.file, audio) : null;
    const { from, to, rate, ...play } = soundPlay(c);
    const at = (s: number) => r3(play.at(s));
    const words = (t?.words ?? []).filter((w) => (w.start + w.end) / 2 >= from && (w.start + w.end) / 2 < to).map((w) => ({ id: `${c.wordsOf}:${w.id}`, text: w.text, start: at(w.start), end: at(w.end), confidence: w.confidence, ...(w.heard !== undefined ? { heard: w.heard } : {}), ...(w.byHand ? { byHand: w.byHand } : {}), ...(w.retimed ? { retimed: true } : {}), anchored: anchored.get(`${c.wordsOf}:${w.id}`) ?? [] }));
    const sentences: NarrationVoice["sentences"] = [];
    let first = 0;
    words.forEach((w, i) => {
      if (!SENTENCE_END.test(w.text) && i < words.length - 1) return;
      const run = words.slice(first, i + 1);
      sentences.push({ text: run.map((x) => x.text).join(" "), start: run[0]!.start, end: w.end, words: [run[0]!.id, w.id] });
      first = i + 1;
    });
    const pauses = (t?.silences ?? [])
      .filter((s) => s.end > from && s.start < to)
      .map((s) => ({ start: at(s.start), end: at(s.end) }))
      .filter((s) => s.end - s.start >= MIN_SILENCE - 1e-9)
      .map((s) => ({ ...s, seconds: r3(s.end - s.start), after: words.filter((w) => w.end <= s.start + 1e-6).at(-1)?.id ?? null, before: words.find((w) => w.start >= s.end - 1e-6)?.id ?? null }));
    // Each dispute among its words, in its words' ids and the composition's seconds (516).
    const inClip = new Set(words.map((w) => w.id));
    const disputes = (t?.disputes ?? []).flatMap((d) => {
      const kept = d.kept.map((id) => `${c.wordsOf}:${id}`).filter((id) => inClip.has(id));
      return kept.length > 0 ? [{ ...d, from: at(d.from), to: at(d.to), kept }] : [];
    });
    out.push({ clip: c.id, track: c.track, file: c.file, start: c.start, end: r3(c.start + c.duration), mediaStart: c.mediaStart, ...(rate !== 1 ? { rate } : {}), transcript: state, words, sentences, pauses, ...(disputes.length ? { disputes } : {}) });
  }
  return { composition: name, voices: out };
}

/**
 * A word corrected or its edges moved (HomeStudio#106, #73), as one of the owner's edits: a correction
 * changes its text and nothing else; its edges (seconds of its file) never run past its neighbours nor
 * its file, and what is anchored to it, and the captions, follow as one change. The edit is in the
 * composition's history, so undo takes it back with what followed.
 */
export function editWord(io: CompositionFolders, name: string, file: string, id: string, change: WordEdit): Promise<CompositionDetail> {
  return io.one(name, async () => {
    await io.extendable(name);
    const made = await readMade(io, name, file);
    if (!made) throw new CompositionError(404, `"${file}" in "${name}" has no transcript yet.`);
    const edits = (await readEdits(io, name, file)) ?? { file, edits: {} };
    const t = withEdits(made, edits);
    const i = t.words.findIndex((w) => w.id === id);
    if (i < 0) throw new CompositionError(404, `${file} has no word "${id}".`);
    const w = t.words[i]!;
    const was = made.words[i]!;
    const text = change.text?.replace(/\s+/g, " ").trim();
    if (text !== undefined && (text === "" || text.length > 100)) throw new CompositionError(400, "A word is 1 to 100 characters.");
    const start = r3(change.start ?? w.start);
    const end = r3(change.end ?? w.end);
    if (!(start >= 0 && end > start && end <= t.seconds + 1e-6)) throw new CompositionError(400, `A word runs from 0 s or later to after its start, within its file (${t.seconds} s).`);
    if (start < (t.words[i - 1]?.end ?? 0) - 1e-6 || end > (t.words[i + 1]?.start ?? Infinity) + 1e-6) throw new CompositionError(400, `"${w.text}" can't run over the words either side of it.`);
    const e = edits.edits[id] && sameWord(edits.edits[id]!.was, was) ? { ...edits.edits[id]! } : { was: { text: was.text, start: was.start, end: was.end } };
    if (text !== undefined) {
      if (text === was.text) delete e.text;
      else e.text = text;
    }
    for (const [k, v] of [["start", start], ["end", end]] as const) {
      if (change[k] === undefined) continue;
      if (Math.abs(v - was[k]) < 0.0005) delete e[k];
      else e[k] = v;
    }
    // Whose correction it is (790): a run's check of the words leaves one made by hand alone.
    if (text !== undefined && editing.getStore()?.by !== "run") e.byHand = true;
    const next: WordEdits = { ...edits, edits: { ...edits.edits } };
    // One put back by hand to what was heard is kept as said, so no run corrects it again.
    if (e.text === undefined && e.start === undefined && e.end === undefined && !e.byHand) delete next.edits[id];
    else next.edits[id] = e;
    await writeEdits(io, name, next);
    const what = text !== undefined && text !== w.text ? `"${w.text}" (${id} of ${file}) corrected to "${text}"` : `"${w.text}" (${id} of ${file}) retimed to ${start}–${end} s`;
    return io.editRead(name, `Composition: ${name}, ${what}`);
  });
}

/**
 * The owner's edits laid again on a file transcribed again (HomeStudio#73), before its change is
 * committed: each stays on its word if that word came back as it was, else goes to the word with the
 * same text nearest where it was (within a second); one found nowhere is kept as lost, for the page to
 * say. Answers how many were lost, and where each word of the file before went (its old id to its new),
 * which anchors and caption overrides naming words are moved by (HomeStudio#194); a word found nowhere maps to null when `before` says what the file had. `before` is the file's
 * words as they were; without it only the edited words are mapped.
 */
export async function keepEdits(io: CompositionFolders, name: string, file: string, before?: Transcript | null): Promise<{ lost: number; ids: Map<string, string | null> }> {
  const edits = await readEdits(io, name, file);
  const made = await readMade(io, name, file);
  const ids = new Map<string, string | null>();
  if (!made) return { lost: 0, ids };
  const norm = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const mid = (x: Said) => (x.start + x.end) / 2;
  const heard = made.words.map((w) => ({ w, n: norm(w.text) }));
  const claimed = new Set<string>();
  const old: (Said & { id: string })[] = before?.words ?? Object.entries(edits?.edits ?? {}).map(([id, e]) => ({ id, ...e.was }));
  // A word that came back as it was stays; the rest, the edited first, go to the word with the same text nearest where they were.
  for (const o of old) {
    const w = made.words.find((x) => x.id === o.id && sameWord(o, x));
    if (w) ids.set(o.id, w.id), claimed.add(w.id);
  }
  for (const o of [...old].sort((a, b) => Number(!!edits?.edits[b.id]) - Number(!!edits?.edits[a.id]))) {
    if (ids.has(o.id)) continue;
    const n = norm(o.text);
    const found = heard
      .filter((x) => x.n === n && Math.abs(mid(x.w) - mid(o)) <= 1 && !claimed.has(x.w.id))
      .sort((a, b) => Math.abs(mid(a.w) - mid(o)) - Math.abs(mid(b.w) - mid(o)))[0];
    if (found) ids.set(o.id, found.w.id), claimed.add(found.w.id);
  }
  // With the file's words as they were, a word with no match is gone (null), not a word left to whichever now has its id.
  if (before) for (const o of old) if (!ids.has(o.id)) ids.set(o.id, null);
  if (!edits) return { lost: 0, ids };
  const next: WordEdits = { file, edits: {} };
  const lost: NonNullable<WordEdits["lost"]> = [];
  const pending = [...Object.entries(edits.edits).map(([id, e]) => ({ id, was: e.was, edit: editOf(e), byHand: e.byHand })), ...(edits.lost ?? []).map((l) => ({ id: null, was: { text: l.text, start: l.start, end: l.end }, edit: l.edit, byHand: undefined }))];
  for (const p of pending) {
    const to = p.id ? ids.get(p.id) : undefined;
    const found =
      (to ? made.words.find((w) => w.id === to) : undefined) ??
      (p.id
        ? undefined
        : made.words
            .filter((w) => norm(w.text) === norm(p.was.text) && Math.abs(mid(w) - mid(p.was)) <= 1 && !next.edits[w.id])
            .sort((a, b) => Math.abs(mid(a) - mid(p.was)) - Math.abs(mid(b) - mid(p.was)))[0]);
    if (found) next.edits[found.id] = { was: { text: found.text, start: found.start, end: found.end }, ...p.edit, ...(p.byHand ? { byHand: true } : {}) };
    else lost.push({ ...p.was, edit: p.edit });
  }
  if (lost.length) next.lost = lost;
  await writeEdits(io, name, next);
  return { lost: lost.length, ids };
}

/** The edits transcribing again couldn't find, let go of. One change. */
export function forgetLost(io: CompositionFolders, name: string, file: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    await io.extendable(name);
    const edits = await readEdits(io, name, file);
    if (edits?.lost?.length) {
      await writeEdits(io, name, { ...edits, lost: undefined });
      await io.edit(name, `Composition: ${name}, let go of ${edits.lost.length} word ${edits.lost.length === 1 ? "edit" : "edits"} ${file} lost when transcribed again`);
    }
    return io.read(name);
  });
}

/**
 * Where to cut sound into pieces of at most `max` seconds: a piece is cut at the quietest 100 ms within `slack`
 * seconds either side of `slack` seconds short of `max`, so none is longer than `max` and a cut falls in a pause where
 * there is one. Seconds into the sound; none for sound that fits.
 */
export function cutPoints(samples: Float32Array, rate: number, max = CHUNK_SECONDS, slack = CUT_SLACK): number[] {
  const db = loudnessDb(samples, rate);
  const span = Math.max(1, Math.round(CUT_SPAN / FRAME));
  const total = samples.length / rate;
  const cuts: number[] = [];
  let from = 0;
  while (total - from > max + 1e-9) {
    const aim = from + max - slack;
    const first = Math.max(Math.ceil(from / FRAME) + 1, Math.ceil((aim - slack) / FRAME));
    const last = Math.min(db.length - span, Math.floor((aim + slack) / FRAME) - span);
    // The quietest `span` frames in the window, by their mean loudness (the earliest of equals).
    let sum = 0;
    for (let i = first; i < first + span; i++) sum += db[i]!;
    let best = first;
    let least = sum;
    for (let i = first + 1; i <= last; i++) {
      sum += db[i + span - 1]! - db[i - 1]!;
      if (sum < least - 1e-9) {
        least = sum;
        best = i;
      }
    }
    from = r3((best + span / 2) * FRAME);
    cuts.push(from);
  }
  return cuts;
}

/**
 * `hear` for sound of any length (prep-recipes#174): what fits in `maxSeconds` is heard as it is, and longer sound is
 * cut where `cutPoints` says into 16 kHz WAV files in a scratch folder of its own under `scratchRoot` (removed
 * after), each heard by `hear` on its own, and the words put back in one list with each piece's start added. Word ids
 * are left for `fitWords` to number in one run, since every piece would start again at w0.
 */
export function chunked(hear: Transcriber, o: { ffmpeg: string; scratchRoot: string; maxSeconds?: number; slack?: number }): Transcriber {
  const max = o.maxSeconds ?? CHUNK_SECONDS;
  return async (audio, options) => {
    const samples = await decode(o.ffmpeg, audio, RATE);
    if (samples.length / RATE <= max) return hear(audio, options);
    const edges = [0, ...cutPoints(samples, RATE, max, o.slack).map((c) => Math.round(c * RATE)), samples.length];
    const dir = path.join(o.scratchRoot, randomUUID());
    await mkdir(dir, { recursive: true });
    try {
      const pieces = edges.length - 1;
      let model = "";
      const words: { text: string; start: number; end: number }[] = [];
      for (let i = 0; i < pieces; i++) {
        options?.signal?.throwIfAborted();
        const piece = path.join(dir, `piece-${i}.wav`);
        await writeFile(piece, wavBytes(samples.subarray(edges[i], edges[i + 1]), RATE));
        const heard = await hear(piece, { signal: options?.signal, progress: (f) => options?.progress?.((i + f) / pieces) });
        const offset = edges[i]! / RATE;
        model ||= heard.model;
        for (const w of heard.words) words.push({ text: w.text, start: r3(w.start + offset), end: r3(w.end + offset) });
        options?.progress?.((i + 1) / pieces);
      }
      return { model, words };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

/** One run of the HyperFrames CLI in `cwd`: whether it said `ok`, its last JSON line, and all it printed. A test passes its own. */
export type HyperframesCli = (args: string[], cwd: string, o: { signal?: AbortSignal; timeout: number }) => Promise<{ ok: boolean; json: Record<string, unknown> | null; text: string }>;

/** The CLI runs in a process group of its own and a stop or a timeout ends the group, so the transcriber under it stops hearing on. */
export const installedCli: HyperframesCli = (args, cwd, o) => runCli(...hyperframesCommand(args), cwd, o, (code, json) => code === 0 && json?.ok === true);

/** A command run in a process group of its own, ended with its group on a stop or a timeout; `ok` says from its exit code and last JSON line whether it did its job. */
const runCli = (command: string, args: string[], cwd: string, o: { signal?: AbortSignal; timeout: number }, ok: (code: number | null, json: Record<string, unknown> | null) => boolean): ReturnType<HyperframesCli> =>
  new Promise((resolve) => {
    const child = startProgram(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: hyperframesEnv() });
    let stdout = "";
    let stderr = "";
    // Whisper prints its download's progress on stderr, a line a few KB: only its end is kept.
    child.stdout.on("data", (b: Buffer) => (stdout = (stdout + b.toString()).slice(-16 * 1024 * 1024)));
    child.stderr.on("data", (b: Buffer) => (stderr = (stderr + b.toString()).slice(-64 * 1024)));
    let ended = "";
    const end = (why: string) => {
      ended ||= why;
      stopTree(child, { group: true, signal: "SIGTERM" });
    };
    const stop = () => end("stopped");
    const timer = setTimeout(() => end(`timed out after ${Math.round(o.timeout / 60_000)} min`), o.timeout);
    if (o.signal?.aborted) stop();
    else o.signal?.addEventListener("abort", stop, { once: true });
    const done = (code: number | null, error?: Error, signal?: NodeJS.Signals | null) => {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", stop);
      const line = stdout.trim().split("\n").reverse().find((l) => l.startsWith("{"));
      let json: Record<string, unknown> | null = null;
      try {
        json = line ? (JSON.parse(line) as Record<string, unknown>) : null;
      } catch {
        json = null;
      }
      const exit = code === 0 || error ? "" : `${command} ended ${signal ? `by ${signal}` : `with code ${code}`}`;
      resolve({ ok: !ended && ok(code, json), json, text: [error?.message, stdout, stderr, ended, exit].filter(Boolean).join("\n").trim() });
    };
    child.on("error", (error) => done(null, error));
    child.on("close", (code, signal) => done(code, undefined, signal));
  });

/**
 * whisper.cpp's own CLI, found as HyperFrames finds it (`HYPERFRAMES_WHISPER_PATH`, the PATH, Homebrew's), and Whisper's model in
 * the store's models folder: Whisper's words are heard with them directly so each word is timed from the sound (DTW, 445), which
 * `hyperframes transcribe` can't ask for. Null when either is missing: German then goes through HyperFrames as before, and
 * English is heard by Parakeet alone (516).
 */
export function whisperDtw(models?: string): DtwWhisper | null {
  if (!models) return null;
  const model = path.join(models, "whisper", `ggml-${WHISPER_MODEL}.bin`);
  if (!existsSync(model)) return null;
  const exe = process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
  const env = process.env.HYPERFRAMES_WHISPER_PATH;
  const found = [
    ...(env ? [env] : []),
    ...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, exe)),
    // Last resort on a Mac whose PATH misses Homebrew (a fallback, named as such).
    ...(process.platform === "darwin" ? ["/opt/homebrew/bin/whisper-cli", "/usr/local/bin/whisper-cli"] : []),
  ].find((p) => existsSync(p));
  if (!found) return null;
  // Flash attention is off: whisper.cpp times tokens by DTW only without it. Non-speech tokens are left out, as HyperFrames does.
  // No text of the piece before is given (-mc 0, 516): on the panel show that took the loops from 1000 lines to none, the times as they were.
  return (wav, out, o) => runCli(found, ["-m", model, "-l", o.language, "-nfa", "-dtw", DTW_PRESET, "--suppress-nst", "-mc", "0", "-ojf", "-of", out, "-np", "-f", wav], path.dirname(out), o, (code) => code === 0);
}

/** Runs whisper.cpp over a 16 kHz WAV in `language`, writing `<out>.json` with each token's DTW time. A test passes its own. */
export type DtwWhisper = (wav: string, out: string, o: { signal?: AbortSignal; timeout: number; language: string }) => ReturnType<HyperframesCli>;

/** whisper.cpp's alignment heads for large-v3. */
const DTW_PRESET = "large.v3";

/**
 * Words from whisper.cpp's full JSON (`-ojf`): a token that starts with a space starts a word, the others (pieces of a word,
 * its punctuation) join it; a word starts at its first token's DTW time (centiseconds) and lasts to the next word's start in its
 * segment, or to its segment's end. Bracketed tokens (`[_BEG_]`) and untimed ones are skipped; starts never go back in time.
 */
export function dtwWords(json: unknown): { text: string; start: number; end: number }[] {
  type Token = { text?: string; t_dtw?: number };
  type Segment = { offsets?: { from?: number; to?: number }; tokens?: Token[] };
  const segments = ((json as { transcription?: Segment[] })?.transcription ?? []) as Segment[];
  const words: { text: string; start: number; end: number }[] = [];
  let floor = 0;
  for (const seg of segments) {
    const inSeg: { text: string; start: number }[] = [];
    for (const t of seg.tokens ?? []) {
      const text = t.text ?? "";
      if (text.startsWith("[_") || typeof t.t_dtw !== "number" || t.t_dtw < 0) continue;
      if (text.startsWith(" ") || inSeg.length === 0) {
        if (!text.trim()) continue;
        floor = Math.max(floor, t.t_dtw / 100);
        inSeg.push({ text: text.trim(), start: floor });
      } else inSeg[inSeg.length - 1]!.text += text;
    }
    const segEnd = (seg.offsets?.to ?? 0) / 1000;
    inSeg.forEach((w, i) => {
      const next = inSeg[i + 1]?.start ?? Math.max(segEnd, w.start + 0.3);
      words.push({ text: w.text, start: r3(w.start), end: r3(Math.max(next, w.start + 0.05)) });
    });
  }
  return words.filter((w) => /[\p{L}\p{N}]/u.test(w.text));
}

/**
 * Seconds of sound either side of a stretch Whisper hears again (522), so it hears the words in their sentence: one window for each, and
 * the stretch takes the words most of them agree on (530: one window of 2 s heard the panel show's "I respect it. Nice!" as "I raised my kids.";
 * four of other paddings all heard "I respect it").
 */
export const PADS = [2, 3.5, 5];

/** The longest piece Whisper hears at once (430). */
export const SHORT_SECONDS = 120;

/** Whisper's model for German (HomeStudio two-new-shows#421): ~3.1 GB in HyperFrames' own cache, downloaded the first time it's asked for. */
export const WHISPER_MODEL = "large-v3";

/** One file fetched for a model download (or a `.tar.bz2` archive unpacked to `file`). */
export interface ModelDownloadFile {
  url: string;
  file: string;
  bytes: number;
  sha256?: string;
  sha1?: string;
  /** When the downloaded file is a `.tar.bz2` archive, the member unpacked into `file` with its expected size and sha256. */
  unpack?: { entry: string; bytes: number; sha256: string };
}

/** A model the studio downloads: what it is for, where from, how big, and the checksum its file(s) must have. */
export interface ModelDownload {
  id: string;
  name: string;
  why: string;
  /** What it is for, after "HomeStudio needs a one-time download to". */
  to: string;
  optional?: boolean;
  url: string;
  bytes: number;
  sha256?: string;
  sha1?: string;
  /** Where it is kept: the shared models folder (primary file for multi-file models). */
  file: string;
  /** Every file belonging to this model. */
  files?: ModelDownloadFile[];
}

const SHERPA_RELEASES = "https://github.com/k2-fsa/sherpa-onnx/releases/download";

/** Whether the active configuration turns on comedy/laugh steps and therefore needs the laugh detector model (648). */
export const needsLaughModel = (configuration: Configuration = activeConfiguration()): boolean =>
  offersStep(configuration, "check-joke") || offersStep(configuration, "more-clips");

/** The downloads a first run needs for the loaded configuration (648, 769): Parakeet, speakers, laughs (when comedy steps are on), people, the sound cleaner (when Clean sound is on), and optional Whisper for German. */
export function modelDownloads(models: string, configuration: Configuration = activeConfiguration()): ModelDownload[] {
  const needsWords = offersStep(configuration, "words") || offersStep(configuration, "check-words");
  if (!needsWords) return [];
  return allModels(models).filter((m) => (m.id !== "laughs" || needsLaughModel(configuration)) && (m.id !== "clean-sound" || offersStep(configuration, "clean-sound")));
}

/** The id of the model that hears German. */
export const GERMAN_MODEL = `whisper-${WHISPER_MODEL}`;

/** Every model a step can need, whatever the configuration offers. */
export function allModels(models: string): ModelDownload[] {
  const parakeetFiles: ModelDownloadFile[] = PARAKEET_FILES.map((f) => ({
    url: parakeetUrl(f.name),
    file: path.join(models, PARAKEET_DIR, f.name),
    bytes: f.bytes,
    sha256: f.sha256,
  }));
  const speakersFiles: ModelDownloadFile[] = [
    {
      url: `${SHERPA_RELEASES}/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2`,
      file: path.join(models, "sherpa-onnx", "pyannote-segmentation-3-0.onnx"),
      bytes: 6_958_444,
      sha256: "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488",
      unpack: { entry: "model.onnx", bytes: 5_992_913, sha256: "220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079" },
    },
    {
      url: `${SHERPA_RELEASES}/speaker-recongition-models/nemo_en_titanet_small.onnx`,
      file: path.join(models, "sherpa-onnx", "nemo_en_titanet_small.onnx"),
      bytes: 40_257_283,
      sha256: "ad4a1802485d8b34c722d2a9d04249662f2ece5d28a7a039063ca22f515a789e",
    },
  ];
  const laughsFile: ModelDownloadFile = {
    url: "https://huggingface.co/mispeech/ced-mini/resolve/main/model.onnx",
    file: path.join(models, "ced", "ced-mini.onnx"),
    bytes: 10_890_069,
    sha256: "2a86374dbe1fa03e96b0acf6a02618ac71852d12aa3d72a030b062ff1e5c5434",
  };
  const peopleFile: ModelDownloadFile = {
    url: "https://huggingface.co/onnx-community/rfdetr_nano-ONNX/resolve/main/onnx/model.onnx",
    file: path.join(models, "rfdetr", "rfdetr_nano.onnx"),
    bytes: 108_074_865,
    sha256: "9cbac6b11ce34a03034e4d5a24cfac5f18632fd6761d1311dd640232088d7fee",
  };
  const cleanSoundFile: ModelDownloadFile = {
    url: `${SHERPA_RELEASES}/speech-enhancement-models/dpdfnet2_48khz_hr.onnx`,
    file: path.join(models, "sherpa-onnx", "dpdfnet2_48khz_hr.onnx"),
    bytes: 10_596_848,
    sha256: "0b399f8a58dc4d70d8cd97541f5c39869406145193b957d00a03b66070944928",
  };
  const whisperFile: ModelDownloadFile = {
    url: `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${WHISPER_MODEL}.bin`,
    file: path.join(models, "whisper", `ggml-${WHISPER_MODEL}.bin`),
    bytes: 3_095_033_483,
    sha1: "ad82bf6a9043ceed055076d0fd39f5f186ff8062",
  };
  return [
    {
      id: "parakeet",
      name: "Parakeet (English speech)",
      why: "Turns speech into words and captions.",
      to: "hear the words in your videos",
      url: parakeetFiles[0]!.url,
      file: parakeetFiles[0]!.file,
      bytes: parakeetFiles.reduce((sum, f) => sum + f.bytes, 0),
      sha256: parakeetFiles[0]!.sha256,
      files: parakeetFiles,
    },
    {
      id: "speakers",
      name: "Speakers (pyannote & TitaNet)",
      why: "Tells who is speaking when several people are on mic.",
      to: "tell who is speaking",
      url: speakersFiles[0]!.url,
      file: speakersFiles[0]!.file,
      bytes: speakersFiles.reduce((sum, f) => sum + f.bytes, 0),
      sha256: speakersFiles[0]!.sha256,
      files: speakersFiles,
    },
    {
      id: "laughs",
      name: "Audience laughs (CED-mini)",
      why: "Finds laughs and applause in a show.",
      to: "find laughs and applause",
      url: laughsFile.url,
      file: laughsFile.file,
      bytes: laughsFile.bytes,
      sha256: laughsFile.sha256,
      files: [laughsFile],
    },
    {
      id: "people",
      name: "People framing (RF-DETR Nano)",
      why: "Keeps the comic in frame when cropping to vertical.",
      to: "find the people in your videos",
      url: peopleFile.url,
      file: peopleFile.file,
      bytes: peopleFile.bytes,
      sha256: peopleFile.sha256,
      files: [peopleFile],
    },
    {
      id: "clean-sound",
      name: "Clean sound (DPDFNet)",
      why: "Takes the noise of the room out of a recording's sound.",
      to: "clean the sound of your videos",
      url: cleanSoundFile.url,
      file: cleanSoundFile.file,
      bytes: cleanSoundFile.bytes,
      sha256: cleanSoundFile.sha256,
      files: [cleanSoundFile],
    },
    {
      id: GERMAN_MODEL,
      name: `Whisper ${WHISPER_MODEL}`,
      why: "Only for German.",
      to: "hear German",
      optional: true,
      url: whisperFile.url,
      file: whisperFile.file,
      bytes: whisperFile.bytes,
      sha1: whisperFile.sha1,
      files: [whisperFile],
    },
  ];
}

const filesOf = (m: ModelDownload): ModelDownloadFile[] =>
  m.files?.length ? m.files : [{ url: m.url, file: m.file, bytes: m.bytes, sha256: m.sha256, sha1: m.sha1 }];

async function hashOf(file: string, algorithm: "sha1" | "sha256"): Promise<string> {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function fileMatches(file: string, bytes: number, sha256?: string, sha1?: string): Promise<boolean> {
  const info = await stat(file).catch(() => null);
  if (info?.isFile() !== true || info.size !== bytes) return false;
  if (sha256) return (await hashOf(file, "sha256")) === sha256;
  if (sha1) return (await hashOf(file, "sha1")) === sha1;
  return true;
}

/** Every file of `m` is in place at its size: enough to say it is here, since only a download whose checksum held is put in place. */
export async function modelIsThere(m: ModelDownload): Promise<boolean> {
  for (const f of filesOf(m)) if ((await stat(f.file).catch(() => null))?.size !== (f.unpack?.bytes ?? f.bytes)) return false;
  return true;
}

/** Every file of `m` is whole: its size and checksum match the model's. */
export async function modelIsHere(m: ModelDownload): Promise<boolean> {
  for (const f of filesOf(m)) {
    const ok = f.unpack ? await fileMatches(f.file, f.unpack.bytes, f.unpack.sha256) : await fileMatches(f.file, f.bytes, f.sha256, f.sha1);
    if (!ok) return false;
  }
  return true;
}

/**
 * Downloads `m` to its file(s): into `<file>.part`, carried on from what a failed try left (a Range request), checked against
 * the checksum, unpacked if needed, then put in place. A lost network or a bad checksum throws, and the part stays for the retry (a bad one is removed).
 */
export async function downloadModel(m: ModelDownload, onProgress: (done: number, total: number) => void = () => {}, signal?: AbortSignal, fetchFn: typeof fetch = fetch): Promise<void> {
  let completed = 0;
  for (const f of filesOf(m)) {
    const already = f.unpack ? await fileMatches(f.file, f.unpack.bytes, f.unpack.sha256) : await fileMatches(f.file, f.bytes, f.sha256, f.sha1);
    if (already) {
      completed += f.bytes;
      onProgress(completed, m.bytes);
      continue;
    }
    await mkdir(path.dirname(f.file), { recursive: true });
    const part = `${f.file}.part`;
    let have = (await stat(part).catch(() => null))?.size ?? 0;
    if (have > f.bytes) {
      await rm(part, { force: true });
      have = 0;
    }
    if (have < f.bytes) {
      const res = await fetchFn(f.url, { signal, redirect: "follow", headers: have > 0 ? { Range: `bytes=${have}-` } : {} });
      if (!res.ok || !res.body) throw new Error(`${new URL(f.url).host} answered ${res.status}`);
      if (have > 0 && res.status !== 206) {
        await rm(part, { force: true });
        have = 0;
      }
      const out = createWriteStream(part, { flags: have > 0 ? "a" : "w" });
      try {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!out.write(value)) await new Promise<void>((r) => out.once("drain", () => r()));
          have += value.length;
          onProgress(completed + have, m.bytes);
        }
      } finally {
        await new Promise<void>((r) => out.end(() => r()));
      }
    }
    if (!(await fileMatches(part, f.bytes, f.sha256, f.sha1))) {
      await rm(part, { force: true });
      throw new Error(`${m.name} did not arrive whole (size or checksum differs). Try again.`);
    }
    if (f.unpack) {
      const dir = `${f.file}.${process.pid}.unpacked`;
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      try {
        await new Promise<void>((resolve, reject) => runFile(tarOnPath(), ["-xjf", part, "-C", dir], {}, (err) => (err ? reject(err) : resolve())));
        const [folder] = await readdir(dir);
        const extracted = path.join(dir, folder!, f.unpack.entry);
        if (!(await fileMatches(extracted, f.unpack.bytes, f.unpack.sha256))) {
          throw new Error(`${m.name} unpacked with an unexpected size or checksum. Try again.`);
        }
        await replaceFile(extracted, f.file);
      } finally {
        await rm(dir, { recursive: true, force: true });
        await rm(part, { force: true });
      }
    } else {
      await replaceFile(part, f.file);
    }
    completed += f.bytes;
    onProgress(completed, m.bytes);
  }
}

/** How long Whisper large-v3 may take over a piece of at most `CHUNK_SECONDS`, model download included the first time. */
const WHISPER_TIMEOUT_MS = 90 * 60_000;

/**
 * The transcriber the engine runs. `parakeet` hears it whole (the engine's is `sherpaParakeet`: sherpa-onnx in a process of its
 * own, no npx and no pieces; leans-on-packages 457). Whisper large-v3 runs in a scratch folder of its own under `scratchRoot`,
 * removed after, in pieces of 2 minutes (`chunked`): whisper.cpp itself where it's installed, else the pinned HyperFrames CLI.
 * English is heard by both at once where whisper.cpp is here (comedy-pass 516: four Parakeet hearings shared every everyday
 * phrase it got wrong, "my advice so far" as "my cell phone", and Whisper heard them right): Whisper's words are kept with its
 * times, and where the two differ the span is a dispute (`twoModels`) for Check the words; without whisper.cpp, Parakeet alone.
 * Parakeet code-switches accented German into English (two-new-shows#421), so sound whose words it heard are mostly German
 * (`detectLanguage`, German leading at all) is heard by Whisper large-v3 told it's German, and those are the words (the model says
 * which). Sound said to be German (`options.language`) goes to Whisper alone. Whisper's runtime and model come with its first run.
 */
export function speechTranscriber(scratchRoot: string, ffmpeg: string, parakeet: Transcriber, cli: HyperframesCli = installedCli, dtw: DtwWhisper | null = cli === installedCli ? whisperDtw() : null, again?: Transcriber): Transcriber {
  const onceIn = (language: string): Transcriber => async (audio, options) => {
    const dir = path.join(scratchRoot, randomUUID());
    await mkdir(dir, { recursive: true });
    try {
      const signal = options?.signal;
      // Heard by whisper.cpp itself, each word timed from the sound (445): Whisper's own word times run a line on over the
      // pause before it, so its words came on before they were said.
      if (dtw) {
        const wav = path.join(dir, "piece.wav");
        await writeFile(wav, wavBytes(await decode(ffmpeg, audio, RATE), RATE));
        // whisper.cpp now and then ends early on a piece it hears fine the next time: it gets a second try, and a piece it fails
        // twice is heard by HyperFrames' Whisper instead, its words timed as before, rather than the whole recording failing.
        for (let attempt = 0; attempt < 2; attempt++) {
          const done = await dtw(wav, path.join(dir, "out"), { signal, timeout: WHISPER_TIMEOUT_MS, language });
          signal?.throwIfAborted();
          if (done.ok) return { model: `whisper-${WHISPER_MODEL}`, words: dtwWords(JSON.parse(await readFile(path.join(dir, "out.json"), "utf8"))) };
          console.warn(`whisper-cli failed on ${path.basename(audio)} (try ${attempt + 1} of 2): ${done.text.split("\n").slice(-2).join(" ")}`);
        }
      }
      // No whisper.cpp here, or it failed twice: HyperFrames' Whisper hears it.
      const args = ["transcribe", audio, "--engine", "whisper", "--model", WHISPER_MODEL, "--language", language, "--timeout", String(WHISPER_TIMEOUT_MS), "--dir", dir, "--json"];
      const done = await cli(args, dir, { signal, timeout: WHISPER_TIMEOUT_MS + 60_000 });
      signal?.throwIfAborted();
      if (!done.ok) throw new Error(String(done.json?.error ?? (done.text.split("\n").slice(-3).join(" ") || "hyperframes transcribe failed")));
      const words = JSON.parse(await readFile(path.join(dir, "transcript.json"), "utf8")) as { id?: string; text: string; start: number; end: number }[];
      return { model: `whisper-${String(done.json?.model ?? WHISPER_MODEL)}`, words };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  const pieces = { ffmpeg, scratchRoot: path.join(scratchRoot, "pieces") };
  // Whisper hears in pieces of 2 minutes at most (430): over 14 minute pieces Whisper large-v3's word times drift, up to 2.7 s early
  // on one bit of a stand-up night, so captions came before the words; in 2 minute pieces they sit within ~0.2 s of the voice. A short piece
  // is also heard right where a 10 minute one loops (another of its bits).
  const whisperIn = (language: string) => chunked(onceIn(language), { ...pieces, maxSeconds: SHORT_SECONDS });
  const german = whisperIn("de");
  const english = whisperIn("en");
  // Whisper on a short window of its own, the same DTW command (522); a test passes its own.
  const rehear = again ?? onceIn("en");
  type Words = { text: string; start: number; end: number }[];
  /** `words` with each of `spans` of `audio` heard again by `hear`, its words put back at the span's time. */
  const patched = async (audio: string, words: Words, spans: { from: number; to: number }[], hear: (piece: string) => Promise<Words>, signal?: AbortSignal, log?: (s: { from: number; to: number }, wrote: Words, heard: Words) => void): Promise<Words> => {
    if (spans.length === 0) return words;
    const dir = path.join(pieces.scratchRoot, randomUUID());
    await mkdir(dir, { recursive: true });
    try {
      for (const [i, s] of spans.entries()) {
        signal?.throwIfAborted();
        const piece = path.join(dir, `loop-${i}.wav`);
        await writeFile(piece, wavBytes(await decode(ffmpeg, audio, RATE, s.from, s.to - s.from), RATE));
        const inside = (await hear(piece)).map((w) => ({ text: w.text, start: r3(w.start + s.from), end: r3(w.end + s.from) })).filter((w) => w.start < s.to);
        log?.(s, words.filter((w) => w.start >= s.from && w.start < s.to), inside);
        words = [...words.filter((w) => w.start < s.from), ...inside, ...words.filter((w) => w.start >= s.to)];
      }
      return words;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  /** Whisper's words with each stretch it looped over heard again in short pieces, and by Parakeet only where Whisper loops there again (`loopSpans`). */
  const mended = async (whisper: Transcriber, audio: string, heard: { model: string; words: Words }, signal?: AbortSignal) => {
    const again = async (piece: string): Promise<Words> => {
      const words = (await whisper(piece, { signal })).words;
      return patched(piece, words, loopSpans(words), async (p) => (await parakeet(p, { signal })).words, signal);
    };
    const looped = await patched(audio, heard.words, loopSpans(heard.words), again, signal);
    // Then each line Whisper made up is heard by Parakeet alone, or dropped when Parakeet hears nothing there (439).
    const madeUp: MadeUp[] = [];
    const words = await patched(audio, looped, madeUpSpans(looped), async (p) => (await parakeet(p, { signal })).words, signal, (s, wrote, now) =>
      madeUp.push({ from: s.from, to: s.to, wrote: wrote.map((w) => w.text).join(" "), heard: now.map((w) => w.text).join(" ") }));
    return { model: heard.model, words, ...(madeUp.length ? { madeUp } : {}) };
  };
  /**
   * Each stretch where Parakeet's words were kept heard again by Whisper alone (522): Whisper large-v3 heard nothing for 17 s of the panel show
   * in its 2-minute piece, where on a 21 s window it hears every word. Windows padded `pad` s each side, ones that overlap joined (at
   * most `SHORT_SECONDS`), a window it fails left out; lines it loops or makes up there are not kept. Words in the recording's seconds.
   */
  const heardAgainIn = async (audio: string, stretches: { from: number; to: number }[], pad: number, signal?: AbortSignal): Promise<Words> => {
    const windows: { from: number; to: number }[] = [];
    for (const s of [...stretches].sort((a, b) => a.from - b.from)) {
      const w = { from: Math.max(0, s.from - pad), to: s.to + pad };
      const last = windows.at(-1);
      if (last && w.from <= last.to && w.to - last.from <= SHORT_SECONDS) last.to = Math.max(last.to, w.to);
      else windows.push(w);
    }
    const dir = path.join(pieces.scratchRoot, randomUUID());
    await mkdir(dir, { recursive: true });
    try {
      const words: Words = [];
      for (const [i, w] of windows.entries()) {
        signal?.throwIfAborted();
        const piece = path.join(dir, `again-${i}.wav`);
        await writeFile(piece, wavBytes(await decode(ffmpeg, audio, RATE, w.from, w.to - w.from), RATE));
        try {
          const heard = (await rehear(piece, { signal })).words;
          const bad = [...loopSpans(heard), ...madeUpSpans(heard)];
          for (const x of heard) if (!bad.some((b) => x.start >= b.from && x.start < b.to)) words.push({ text: x.text, start: r3(x.start + w.from), end: r3(x.end + w.from) });
        } catch (error) {
          signal?.throwIfAborted();
          console.warn(`Whisper couldn't hear ${path.basename(audio)} again from ${w.from} s, Parakeet's words stay there: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return words;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  /** The stretches heard again once per padding of `PADS` (530): each padding's words, for `heardAgain`'s vote. */
  const hearings = async (audio: string, stretches: { from: number; to: number }[], signal?: AbortSignal): Promise<Words[]> => {
    const out: Words[] = [];
    for (const pad of PADS) out.push(await heardAgainIn(audio, stretches, pad, signal));
    return out;
  };
  /** One stretch of a file heard again by the same vote (530), for Check the words' unsure lines. */
  const hearAgain = async (audio: string, span: { from: number; to: number }, signal?: AbortSignal): Promise<HeardAgain> => {
    const readings = (await hearings(audio, [span], signal)).map((ws) => ws.filter((w) => w.start >= span.from - EARLY - 1e-9 && w.start < span.to));
    const won = vote(readings);
    return { words: won ? readings[won.at]! : null, agree: won?.agree ?? 0, of: PADS.length, readings: readings.map((ws) => ws.map((w) => w.text).join(" ")) };
  };
  const transcriber: Transcriber = async (audio, options) => {
    const signal = options?.signal;
    if (options?.language === "de") return mended(german, audio, await german(audio, options), signal);
    // Both models at once; the progress is Whisper's, the slower one. Whisper's hearing stops with the job, with Parakeet's failing, and on German.
    const stop = new AbortController();
    const stopIt = () => stop.abort(signal?.reason);
    signal?.addEventListener("abort", stopIt, { once: true });
    const both = dtw ? english(audio, { ...options, signal: stop.signal }) : null;
    both?.catch(() => undefined);
    try {
      const heard = await parakeet(audio, both ? { signal } : options);
      // German that only leads is German: Parakeet's English in it is what it heard wrong (one mostly English slice: 26 German common words to 20 English).
      if (detectLanguage(heard.words.map((w) => w.text), 1) === "de") {
        stop.abort();
        // ponytail: the progress starts again at 0 for the second hearing; one scale over both would need Whisper's speed known up front.
        options?.progress?.(0);
        return mended(german, audio, await german(audio, options), signal);
      }
      if (!both) return heard;
      const whisper = await mended(english, audio, await both, signal);
      const first = twoModels(whisper.words, heard.words);
      // Where Parakeet's words were kept, Whisper hears it again on short windows of each padding, and the words most of them agree on go in (522, 530).
      const stretches = first.parakeet.map((i) => first.disputes[i]!);
      const lined = stretches.length > 0 ? heardAgain(first, await hearings(audio, stretches, signal)) : { ...first, took: 0, undecided: 0 };
      const reheard = { stretches: stretches.length, took: lined.took, ...(lined.undecided ? { undecided: lined.undecided } : {}) };
      return { model: `${whisper.model}+${heard.model}`, words: lined.words, ...(whisper.madeUp ? { madeUp: whisper.madeUp } : {}), ...(heard.gaps ? { gaps: heard.gaps } : {}), disputes: lined.disputes, ...(stretches.length > 0 ? { reheard } : {}) };
    } finally {
      stop.abort();
      signal?.removeEventListener("abort", stopIt);
    }
  };
  transcriber.hearAgain = hearAgain;
  return transcriber;
}

/**
 * Where Whisper looped (two-new-shows#416: on an 82 min German show it wrote one sentence 142 times over 7 minutes, and another
 * 600 times over 10): each run of one sentence said `times` or more times in a row, from its first word to the word after it,
 * runs closer than 5 s joined. A chant the room really repeats three times is heard again too, which only costs the time.
 */
export function loopSpans(words: { text: string; start: number; end: number }[], times = 3): { from: number; to: number }[] {
  const sentences: { text: string; first: number; last: number }[] = [];
  let first = 0;
  words.forEach((w, i) => {
    if (!/[.?!…]["“”»]?$/.test(w.text) && i < words.length - 1) return;
    sentences.push({ text: words.slice(first, i + 1).map((x) => x.text.toLowerCase()).join(" "), first, last: i });
    first = i + 1;
  });
  const spans: { from: number; to: number }[] = [];
  for (let i = 0; i < sentences.length; ) {
    let j = i;
    while (j + 1 < sentences.length && sentences[j + 1]!.text === sentences[i]!.text) j++;
    if (j - i + 1 >= times) {
      const from = words[sentences[i]!.first]!.start;
      const to = words[sentences[j]!.last + 1]?.start ?? words[sentences[j]!.last]!.end;
      const last = spans.at(-1);
      if (last && from - last.to < 5) last.to = to;
      else spans.push({ from, to });
    }
    i = j + 1;
  }
  return spans;
}


/**
 * Lines Whisper writes over silence, applause and laughter, that nobody said (two-new-shows#439: the stand-up night's captions held
 * "Untertitelung des ZDF, 2020" and "Vertraue und glaube, es hilft, es heilt die göttliche Kraft!"). One place, per language,
 * matched on the words with punctuation off and capitals folded. A new one is a line here. Energy and Whisper's own
 * no-speech field were tried and left out: the stand-up night's real short answers sit just as quiet, and the CLI's json carries none.
 */
export const MADE_UP_LINES: RegExp[] = [
  // German
  /untertitel(ung|n)?( im auftrag)?( des| der| von)?( zdf| ard| wdr| swr| ndr| br| orf| funk| amara\.org)*( \d{4})?/,
  /vertraue und glaube es hilft es heilt die göttliche kraft/,
  /vielen dank (fürs|für das|für ihre|für eure) (zuschauen|zusehen|aufmerksamkeit)/,
  /copyright (wdr|zdf|ard|swr|ndr|br)( \d{4})?/,
  /(swr|wdr|ndr|zdf) \d{4}/,
  // English
  /thank(s| you) (so much )?for (watching|listening)/,
  /(please )?subscribe to (my|our|the) channel/,
  /subtitles? (by|made by|provided by) (the )?(amara\.org|zdf|ard|wdr)( community)?/,
  // Any
  /amara\.org( community)?/,
];

/**
 * Where `MADE_UP_LINES` match in `words`: from the match's first word to the word after it, ones closer than 2 s joined. Pure.
 * A line with a name in it that Whisper ran into the next sentence (no full stop) is cut at the pattern's end.
 */
export function madeUpSpans(words: { text: string; start: number; end: number }[]): { from: number; to: number }[] {
  const norm = words.map((w) => w.text.toLowerCase().replace(/[.,!?…"“”»«:;]/g, ""));
  const text = norm.join(" ");
  const starts: number[] = [];
  let at = 0;
  for (const n of norm) { starts.push(at); at += n.length + 1; }
  const spans: { from: number; to: number }[] = [];
  for (const re of MADE_UP_LINES) {
    for (const m of text.matchAll(new RegExp(re.source, "g"))) {
      const end = m.index! + m[0].length;
      const first = starts.findLastIndex((x) => x <= m.index!);
      const last = starts.findLastIndex((x) => x < end);
      spans.push({ from: words[first]!.start, to: words[last + 1]?.start ?? words[last]!.end });
    }
  }
  spans.sort((a, b) => a.from - b.from);
  const out: { from: number; to: number }[] = [];
  for (const s of spans) {
    const last = out.at(-1);
    if (last && s.from - last.to < 2) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
}
