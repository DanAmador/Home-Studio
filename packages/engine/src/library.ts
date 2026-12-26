import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, cp, mkdir, open, readdir, readFile, realpath, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { noRoom } from "./disk";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import type { AudioPeaks, FolderBrought, LibraryFolder, MadeBy, LibraryListing, LibraryReading, Recording, RecordingPrep, Requester, Transcript, TranscriptState } from "@homestudio/contract/api";
import type { PrepRecord, PrepRecipe } from "@homestudio/contract/prep";
import { decode, peaksFrom } from "./compositions/audio";
import { slug } from "./experiments";
import { keptText } from "./kept-files";
import { linkOrCopy } from "./links";
import { PrepError } from "./prep/errors";
import type { PrepLane } from "./prep/lane";
import { queryReads } from "./prep/plan";
import { DEFAULT_PREP_ID, type PrepRecipes } from "./prep/recipes";
import type { MadeInline, PrepRunner, RecordingInfo } from "./prep/runner";
import type { Store } from "./store";
import type { Thumbnails } from "./thumbs";
import { execTimed, ffprobeOf, probeArgs, stretchAacArgs, TimedOut, voiceAacArgs } from "./media";
import { loadTracks } from "./tracks/body";
import { editsFile, readEdits } from "./tracks/edits";
import { workflowOf as builtinWorkflowOf } from "./workflows/builtins";
import { historyOf, logFile } from "./tracks/history";
import { madeByNow } from "./made-by";
import { mapLimit } from "./map-limit";
import { type Notes, Remembered } from "./remembered";
import { moveFile, replaceFile } from "./replace-file";

/** A folder's binding as `.meta/folder.json` says it. */
type Binding = { folder: string; prep: string; bound: boolean; project: string | null; madeBy?: MadeBy };

/**
 * The library (HomeStudio#112, ADR 0005): the owner's recordings, kept once in the store's
 * `library/<folder>/<file>` and referred to by compositions as `refs/library/<folder>/<file>`. A
 * recording is footage made outside HomeStudio, so it belongs to no producer. It comes in by a stream
 * (a drop in the browser), by being moved from a path on this machine, or by being linked where it is.
 * Beside it, in the folder's `.meta/`, are what is learned of it: `<file>.info.json` (kind, length, size
 * of the picture, whether it has a voice), `<file>.peaks.json` and `<file>.transcript.json`, and
 * `<file>.prep.json`, the record of what ran, and for a video `<file>.film.js`, its film as a script a scene loads
 * (`filmScript`). The whole folder is out of the store's git, as footage is.
 * What is learned is a prep (prep-recipes#158): on arrival the folder's prep (`.meta/folder.json`, else
 * `default`) is queued on the analyser, one recording at a time, and its modules make the sidecars. The
 * library asks for a prep and reads its sidecars; it hears nothing itself.
 */

export const LIBRARY = "library";
const META = ".meta";
const KINDS: Record<string, Recording["kind"]> = {
  ".mp4": "video", ".mov": "video", ".m4v": "video", ".webm": "video", ".mkv": "video",
  ".wav": "audio", ".mp3": "audio", ".m4a": "audio", ".aac": "audio", ".ogg": "audio", ".flac": "audio", ".aiff": "audio", ".aif": "audio",
  ".png": "image", ".jpg": "image", ".jpeg": "image", ".webp": "image", ".gif": "image",
};
export const RECORDING_TYPES = Object.keys(KINDS).join(", ");
const PEAKS_RATE = 8000;
const PEAKS_PER_SECOND = 100;
/** The words a prep makes are one step of it, found by its capability. */
const WORDS = "words";
/** How long a move or a removal waits for the prep it cancelled to let go of the recording's files. */
const LET_GO_MS = 5000;
/** The sidecars the library and the engine keep of a recording by name, whatever its prep: beside these, a sidecar is one a prep makes. */
const SIDECARS = ["info", "peaks", "transcript", "prep", "tracks", "film"];
/** The folder a recording goes in when none is said. */
export const INBOX = "inbox";

export class LibraryError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 507,
    message: string,
  ) {
    super(message);
    this.name = "LibraryError";
  }
}

export interface Info {
  kind: Recording["kind"];
  seconds: number | null;
  width: number | null;
  height: number | null;
  /** The picture's frames per second (ffprobe's r_frame_rate): what its data track's frames count in. Absent in a recording learned before it was kept, null for sound and pictures and a video it couldn't be learned of. */
  fps?: number | null;
  /** The turn a camera filmed the picture at, in degrees (ffprobe's display matrix, else the old `rotate` tag): `width` and `height` are already swapped for a quarter turn. Absent in a recording learned before it was read, null for sound and a video it couldn't be learned of. A photo learned before its turn was read has null, and one it couldn't be learned of 0. */
  rotation?: number | null;
  voice: boolean;
  linked: string | null;
  /** The linked original's size in bytes when it was linked: with its file name, what Find it matches a moved original by. Absent in a recording linked before it was kept (matched by name alone). */
  size?: number;
  addedAt: string;
}

/** How far a folder add is: what it is doing, and `done` of `total` of it (`total` null while the folder is still being looked through). */
export interface FolderProgress {
  phase: "looking" | "comparing" | "adding";
  done: number;
  total: number | null;
}

/** What a folder add did: `FolderBrought`, and `cancelled` when it was stopped (what was added before stays). */
export type FolderResult = FolderBrought & { cancelled?: true };

/** A folder add as a job the page can follow and stop. */
export interface FolderJob {
  id: string;
  from: string;
  state: "running" | "done" | "cancelled" | "failed";
  progress: FolderProgress;
  result?: FolderResult;
  error?: string;
}

/** What Find it did: the recordings re-pointed, and those it found no file for (with why). */
export interface FindResult {
  found: { recording: string; from: string; to: string; by: "name and size" | "name" }[];
  missing: { recording: string; why: string }[];
  cancelled?: true;
}

export interface LibraryOptions {
  store: Store;
  ffmpeg: string;
  /** The ffprobe beside that ffmpeg (the config's); left out, the one on the PATH. */
  ffprobe?: string;
  thumbs: Thumbnails;
  /** The engine's cache: what a prep keeps of a recording that isn't a sidecar (`prep/<folder>/<file>/`) goes when the recording does. */
  cacheDir: string;
  /** Told when anything in the library changes. */
  changed: () => void;
  /** Told what couldn't be done and wasn't the caller's to hear: a prep that wouldn't queue on arrival. */
  warn?: (message: string) => void;
  /** The compositions that play a recording (`<folder>/<file>`): one that is played is not moved or removed. */
  usedBy: (recording: string) => Promise<string[]>;
  /** Told when a recording is renamed or moved (`to` is its new name) or taken out (`to` null): the projects' picks of it follow or go with it (ADR 0010). */
  pickMoved?: (from: string, to: string | null) => Promise<void>;
}

/** A folder's name made safe, or an error: lowercase letters, digits and dashes. */
export function folderName(raw: string): string {
  const base = raw.trim();
  if (base === "") throw new LibraryError(400, "A recording goes in a folder: name one.");
  return slug(base);
}

/** A file's name made safe (lowercase, dashes, its own extension), or an error when it isn't media. */
export function fileName(raw: string): string {
  const given = path.basename(raw.trim());
  const ext = path.extname(given).toLowerCase();
  if (!KINDS[ext]) throw new LibraryError(400, `"${given}" isn't a recording HomeStudio knows: bring in ${RECORDING_TYPES}.`);
  return `${slug(path.basename(given, path.extname(given)))}${ext}`;
}

/** The original of a linked recording, from the library at `root` and the recording's `<folder>/<file>`; null for one that isn't linked or whose original is gone. */
export async function linkedOriginal(root: string, recording: string): Promise<string | null> {
  const [folder, file, ...rest] = recording.split("/");
  if (!folder || !file || rest.length > 0 || folder.startsWith(".") || file.startsWith(".")) return null;
  try {
    const info = JSON.parse(await readFile(path.join(root, folder, META, `${file}.info.json`), "utf8")) as Partial<Info>;
    return info.linked ? await realpath(info.linked) : null;
  } catch {
    return null;
  }
}

const exists = (file: string) => stat(file).then(() => true, () => false);

/** What the library asks of the prep: its lane, the runner for the step a read finds missing, and the preps saved. Wired by the engine once they are made, since the runner reads recordings through the library. */
export interface LibraryPrep {
  lane: Pick<PrepLane, "enqueue" | "cancelFor" | "liveFor" | "settled" | "stepSettled">;
  runner: Pick<PrepRunner, "ensure"> & Partial<Pick<PrepRunner, "makeNames" | "retire" | "preview">>;
  recipes: Pick<PrepRecipes, "get"> & Partial<Pick<PrepRecipes, "madeFrom">>;
}

/** The workflow id a binding names (`workflow:<id>`), or null when it names a prep. */
export const workflowOf = (binding: string): string | null => (binding.startsWith("workflow:") && /^[a-z0-9][a-z0-9-]*$/.test(binding.slice(9)) ? binding.slice(9) : null);

/** The kind of recording a file name is by its extension, or undefined when it isn't media. */
export const kindOfName = (name: string): Recording["kind"] | undefined => KINDS[path.extname(name).toLowerCase()];

/** The prep capability whose step makes a recording's cleaned sound (510). */
const CLEAN_SOUND = "clean-sound";
/** The prep capability whose step makes a recording's cleaned picture (511). */
const CLEAN_PICTURE = "clean-picture";
/** How long a probe may take before the file is taken as unreadable (`HOMESTUDIO_PROBE_TIMEOUT_MS` moves it, for tests); a linked file, which may be on a slow disk or still coming down from iCloud, gets longer. */
const PROBE_TIMEOUT_MS = 30_000;
const LINKED_PROBE_TIMEOUT_MS = 90_000;
/** A decode or a cut may take this long plus the file's own length: at the very worst it runs about as fast as the sound plays. A file of unknown length gets half an hour. */
const DECODE_GRACE_MS = 5 * 60_000;
const DECODE_UNKNOWN_MS = 30 * 60_000;

/** How long a probe of a file may take: longer for one linked where it is, outside the library. */
export const probeTimeout = (linked = false): number => Number(process.env.HOMESTUDIO_PROBE_TIMEOUT_MS) || (linked ? LINKED_PROBE_TIMEOUT_MS : PROBE_TIMEOUT_MS);
/** How long a decode or a cut of a recording of `seconds` may take. */
export const decodeTimeout = (seconds: number | null | undefined): number => seconds == null ? DECODE_UNKNOWN_MS : DECODE_GRACE_MS + seconds * 1000;

/** What is said of a path that didn't answer in time: the likely causes and what to do about each. */
const unanswered = (shown: string, timeoutMs: number) =>
  `HomeStudio can't read ${shown}: it didn't answer in ${Number((timeoutMs / 1000).toFixed(1))} s (a privacy prompt, or a file still downloading from iCloud). If macOS is asking to let HomeStudio into that folder, allow it (System Settings → Privacy & Security → Files and Folders); if the file is in iCloud, download it first; then try again.`;

/** `work` (a read of a path on this machine), or a LibraryError naming the likely cause when it hasn't answered in `ms`; the read itself can't be cancelled and is let go. */
function within<T>(ms: number, shown: string, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new LibraryError(400, unanswered(shown, ms))), ms)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const MEGABYTE = 1 << 20;
/** A file's first and last megabyte hashed: what tells two files of one size apart cheaply. */
async function sampleOf(file: string, size: number): Promise<string> {
  const fh = await open(file, "r");
  try {
    const hash = createHash("md5");
    const buf = Buffer.alloc(MEGABYTE);
    for (const at of [0, Math.max(0, size - MEGABYTE)]) hash.update(buf.subarray(0, (await fh.read(buf, 0, MEGABYTE, at)).bytesRead));
    return hash.digest("hex");
  } finally {
    await fh.close();
  }
}

/** A whole file's md5, streamed. */
async function md5Of(file: string): Promise<string> {
  const hash = createHash("md5");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** What ffprobe says of a file as a recording of `kind`: its length, picture, frame rate and whether it has sound. Throws LibraryError `400` when it can't be read or has no picture (or, for sound, no sound) in it, or when it doesn't answer in time (macOS holding it behind a privacy prompt, or a file still coming down from iCloud); `shown` is the path that error names, when the file probed is a copy of the one the owner gave. */
export async function probeFile(ffprobe: string, file: string, kind: Recording["kind"], timeoutMs = probeTimeout(), shown = file): Promise<Pick<Info, "kind" | "seconds" | "width" | "height" | "fps" | "rotation" | "voice">> {
  let stdout: string;
  try {
    stdout = String((await execTimed(ffprobe, probeArgs(file, kind === "image"), timeoutMs, { maxBuffer: 16 * 1024 * 1024 })).stdout);
  } catch (error) {
    if (error instanceof TimedOut) throw new LibraryError(400, unanswered(shown, timeoutMs));
    throw new LibraryError(400, `${path.basename(file)} can't be read as ${kind === "image" ? "a picture" : kind}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
  }
  const out = JSON.parse(stdout) as { frames?: { side_data_list?: { rotation?: number }[] }[]; streams?: { codec_type?: string; width?: number; height?: number; duration?: string; r_frame_rate?: string; tags?: { rotate?: string }; side_data_list?: { rotation?: number }[] }[]; format?: { duration?: string } };
  const video = out.streams?.find((s) => s.codec_type === "video");
  const audio = out.streams?.some((s) => s.codec_type === "audio") ?? false;
  if (kind === "audio" ? !audio : !video) throw new LibraryError(400, `${path.basename(file)} has no ${kind === "audio" ? "sound" : "picture"} in it.`);
  const seconds = Number(out.format?.duration ?? video?.duration);
  // A phone filmed upright stores the picture sideways with a turn of ±90: it plays, and ffmpeg's frames come out, the other way round.
  // A photo says its turn on its frame (839).
  const said = [...(video?.side_data_list ?? []), ...(out.frames?.[0]?.side_data_list ?? [])];
  const turn = Number(said.find((d) => d.rotation !== undefined)?.rotation ?? video?.tags?.rotate ?? 0) || 0;
  const sideways = Math.abs(Math.round(turn / 90)) % 2 === 1;
  const [width, height] = sideways ? [video?.height, video?.width] : [video?.width, video?.height];
  return { kind, seconds: kind === "image" ? null : Number.isFinite(seconds) ? Math.round(seconds * 1000) / 1000 : null, width: width ?? null, height: height ?? null, fps: kind === "video" ? rateOf(video?.r_frame_rate) : null, rotation: kind === "audio" ? null : turn, voice: audio };
}

/** A recording's waveform from its sound: its loudest sample in each hundredth of a second. */
export async function peaksOfRecording(ffmpeg: string, rec: string, real: string, seconds?: number | null): Promise<AudioPeaks> {
  return peaksFrom(rec, await decode(ffmpeg, real, PEAKS_RATE, 0, undefined, decodeTimeout(seconds)), PEAKS_RATE, PEAKS_PER_SECOND);
}

/** Whether a recording's info holds all a probe keeps: a video's frame rate, and the turn a video's or a photo's size is read after. */
const learnt = (info: Info): boolean => (info.kind === "image" ? typeof info.rotation === "number" : info.kind !== "video" || (info.fps !== undefined && info.rotation !== undefined));

export class Library {
  readonly root: string;
  private readonly ffprobe: string;
  private prep: LibraryPrep | null = null;
  /** Starts a run of a saved workflow on a recording: wired once the engine has its conductor. */
  private startWorkflow: ((workflow: string, recording: string) => Promise<void>) | null = null;
  /** What each recording's film script was made from (its index's stamp and frame rate), so a read that finds it made from the same writes nothing. */
  private readonly filmFrom = new Map<string, string>();
  /** A recording's film script writes, one at a time. */
  private readonly filming = new Map<string, Promise<unknown>>();
  /** A recording's info learned and written, one at a time. */
  private readonly infoing = new Map<string, Promise<unknown>>();
  /** The steps a recording's prep would run again, by what that was worked out from (`staleSteps`): worked out once for a record, not at each read. */
  private readonly staled = new Map<string, { from: string; steps: Map<string, string | null> }>();

  /** What the list says of each recording, whether each file `.meta/` knows is a linked one, and each folder's binding, until their files change (781). */
  private readonly kept = new Remembered<Recording>();
  private readonly keptLinks = new Remembered<boolean>();
  private readonly keptBindings = new Remembered<{ prep?: unknown; project?: unknown; madeBy?: unknown }>();

  constructor(private readonly o: LibraryOptions) {
    this.root = o.store.path(LIBRARY);
    this.ffprobe = o.ffprobe ?? ffprobeOf(o.ffmpeg);
  }

  /** Hands the library the prep it queues arrivals on and asks for the steps a read finds missing. Until then it learns only what it probes itself. */
  wire(prep: LibraryPrep): void {
    this.prep = prep;
    // What was read without it says no prep's state.
    this.kept.only(new Set());
    // Start of the engine: what went missing while it was off is looked for again (an unplugged drive that is back needs no Find it).
    void this.recheckMissing().catch(() => undefined);
  }

  /** Folder adds being followed or lately finished, by id. */
  private readonly jobs = new Map<string, { job: FolderJob; stop: AbortController }>();

  /** Hands the library how to start a run of a saved workflow on a recording (ticket 271): the engine makes the conductor after the library, so it is given here. */
  wireWorkflows(start: (workflow: string, recording: string) => Promise<void>): void {
    this.startWorkflow = start;
  }

  private dir = (folder: string) => path.join(this.root, folder);
  private metaOf = (rec: string, what: "info" | "peaks" | "transcript" | "prep") => {
    const [folder, file] = split(rec);
    return path.join(this.dir(folder), META, `${file}.${what}.json`);
  };

  // ---- reading ----------------------------------------------------------------------------------------------

  private folderNames = async (): Promise<string[]> => (await readdir(this.root, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name).sort();

  /** How far the first read of everything after a start is (856); null when none goes on. */
  reading: LibraryReading["reading"] = null;
  private stopped = false;

  /** Reads every recording once, so the first page that lists them finds them read; `reading` says how far it is. */
  async readAll(): Promise<number> {
    this.reading = { done: 0, total: null };
    try {
      let total = 0;
      for (const name of await this.folderNames()) total += (await this.filesIn(name)).length;
      this.reading = { done: 0, total };
      await this.list(undefined, () => {
        if (this.reading) this.reading = { done: Math.min(total, this.reading.done + 1), total };
      });
      return total;
    } finally {
      this.reading = null;
    }
  }

  /** Begins reading no further recording for `readAll`: the engine is closing. */
  stop(): void {
    this.stopped = true;
  }

  /**
   * Each folder, the project it is in and its recordings by name, each with whether its file is gone: all a list of projects
   * needs, without reading (and probing) any recording, so it answers while `readAll` goes on (856).
   */
  async outline(): Promise<{ name: string; project: string | null; recordings: { path: string; missing: boolean }[] }[]> {
    return mapLimit(await this.folderNames(), 4, async (name) => ({
      name,
      project: (await this.folderBinding(name)).project,
      recordings: await mapLimit(await this.filesIn(name), 8, async (file) => {
        const rec = `${name}/${file}`;
        if (await exists(path.join(this.dir(name), file))) return { path: rec, missing: false };
        const linked = (await this.infoFile(rec))?.linked;
        return { path: rec, missing: !linked || !(await exists(linked)) };
      }),
    }));
  }

  /** Every folder and its recordings, those whose folder or file name holds `q` (any case) when it's given; `read` is told of each one read. */
  async list(q?: string, read?: () => void): Promise<LibraryListing> {
    const want = q?.trim().toLowerCase();
    const folders: LibraryFolder[] = [];
    const there = new Set<string>();
    const names = await this.folderNames();
    for (const name of names) {
      const files = await this.filesIn(name);
      for (const file of files) there.add(`${name}/${file}`);
      const asked = files.map((file) => `${name}/${file}`).filter((rec) => !want || rec.toLowerCase().includes(want));
      const recordings = (
        await mapLimit(asked, 4, async (rec) => {
          if (read && this.stopped) return null;
          const found = await this.listed(rec).catch(() => null);
          read?.();
          return found;
        })
      ).filter((r) => r !== null);
      if (recordings.length > 0 || (!want && files.length === 0)) {
        const binding = await this.folderBinding(name);
        folders.push({ name, recordings, project: binding.project, ...(binding.madeBy ? { madeBy: binding.madeBy } : {}) });
      }
    }
    this.kept.only(there);
    this.keptLinks.only(there);
    this.keptBindings.only(new Set(names));
    return { folders };
  }

  /** A recording as `read` has it, from memory until a file it was read from changes (781). One a prep is working on now is read. */
  private listed(rec: string): Promise<Recording> {
    if (this.prep?.lane.liveFor(rec)) return this.read(rec);
    return this.kept.get(rec, (notes) => this.read(rec, notes));
  }

  /** The recordings of a folder by file name: its media files, and the linked ones its `.meta/` knows. */
  private async filesIn(folder: string): Promise<string[]> {
    const real = (await readdir(this.dir(folder), { withFileTypes: true }).catch(() => [])).filter((e) => e.isFile() && !e.name.startsWith(".") && KINDS[path.extname(e.name).toLowerCase()]).map((e) => e.name);
    const linked = (await readdir(path.join(this.dir(folder), META)).catch(() => [] as string[])).filter((f) => f.endsWith(".info.json")).map((f) => f.slice(0, -".info.json".length));
    const known = new Set(real);
    for (const f of linked) {
      if (known.has(f)) continue;
      const rec = `${folder}/${f}`;
      const linked = await this.keptLinks.get(rec, async (notes) => {
        await notes.file(this.metaOf(rec, "info"));
        return !!(await this.infoFile(rec))?.linked;
      });
      if (linked) known.add(f);
    }
    return [...known].sort();
  }

  private async infoFile(rec: string): Promise<Info | null> {
    return keptText(this.metaOf(rec, "info")).then((t) => JSON.parse(t) as Info, () => null);
  }

  /** The linked recordings whose original can't be reached now, in `folder` or all of them, each with what it was linked to. */
  async missingRecordings(folder?: string): Promise<{ recording: string; linked: string; size?: number }[]> {
    const out: { recording: string; linked: string; size?: number }[] = [];
    const names = folder ? [folder] : await this.folderNames();
    for (const name of names) {
      for (const file of await this.filesIn(name)) {
        const rec = `${name}/${file}`;
        if (await this.realPath(rec)) continue;
        const info = await this.infoFile(rec);
        if (info?.linked) out.push({ recording: rec, linked: info.linked, ...(info.size !== undefined ? { size: info.size } : {}) });
      }
    }
    return out;
  }

  /** Looks again for what is missing, at start: says how many (and tells the page, which shows them) so a drive that came back or is still gone is known, not found out at a film. */
  async recheckMissing(): Promise<number> {
    const gone = await this.missingRecordings();
    if (gone.length > 0) {
      this.o.warn?.(`${gone.length} linked recording${gone.length === 1 ? " is" : "s are"} missing their original: ${gone.slice(0, 5).map((g) => g.recording).join(", ")}${gone.length > 5 ? ", …" : ""}. Find it in the Library re-points them.`);
      this.o.changed();
    }
    return gone.length;
  }

  /**
   * Find it: the missing recordings of one file (`recording`) or a whole folder (`folder`) re-pointed at where their originals now are,
   * searched for under `searchIn` (a directory on this machine, its directories inside it too) by the original's file name and, when it
   * was kept, its size. Of several matches the one with the shortest path. One walk serves them all. Nothing is moved or copied.
   */
  async findIt(searchIn: string, scope: { recording?: string; folder?: string }, signal?: AbortSignal): Promise<FindResult> {
    if (!path.isAbsolute(searchIn)) throw new LibraryError(400, "Give the folder to look in as an absolute path on this machine.");
    const base = await realpath(searchIn).catch(() => null);
    if (!base || !(await stat(base)).isDirectory()) throw new LibraryError(404, `${searchIn} isn't a folder on this machine.`);
    let wanted = await this.missingRecordings(scope.recording ? split(scope.recording)[0] : scope.folder);
    if (scope.recording) wanted = wanted.filter((w) => w.recording === scope.recording);
    const result: FindResult = { found: [], missing: [] };
    if (wanted.length === 0) {
      if (scope.recording) await this.read(scope.recording);
      return result;
    }
    const names = new Set(wanted.map((w) => path.basename(w.linked)));
    const seen = new Map<string, { at: string; size: number }[]>();
    const walk = async (dir: string): Promise<void> => {
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (signal?.aborted) return;
        if (e.name.startsWith(".")) continue;
        const at = path.join(dir, e.name);
        if (at === this.root) continue;
        if (e.isDirectory()) await walk(at);
        else if (e.isFile() && names.has(e.name)) {
          const size = (await stat(at).catch(() => null))?.size;
          if (size !== undefined) seen.set(e.name, [...(seen.get(e.name) ?? []), { at, size }]);
        }
      }
    };
    await walk(base);
    if (signal?.aborted) result.cancelled = true;
    const taken = new Set<string>();
    for (const w of wanted) {
      if (signal?.aborted) break;
      const all = (seen.get(path.basename(w.linked)) ?? []).filter((c) => !taken.has(c.at)).sort((a, b) => a.at.length - b.at.length || a.at.localeCompare(b.at));
      const hit = w.size === undefined ? all[0] : all.find((c) => c.size === w.size);
      if (!hit) {
        result.missing.push({ recording: w.recording, why: all.length > 0 ? `${path.basename(w.linked)} is under ${base}, but not at the size it was linked at.` : `${path.basename(w.linked)} isn't under ${base}.` });
        continue;
      }
      taken.add(hit.at);
      const to = await realpath(hit.at);
      await this.oneAtATime(this.infoing, w.recording, async () => {
        const info = await this.infoFile(w.recording);
        if (info) await this.writeInfo(w.recording, { ...info, linked: to, size: hit.size });
      });
      result.found.push({ recording: w.recording, from: w.linked, to, by: w.size === undefined ? "name" : "name and size" });
    }
    if (result.found.length > 0) this.o.changed();
    return result;
  }

  /** The file a recording's bytes are in: its own, or its original when linked. Null when there is none. */
  async realPath(rec: string): Promise<string | null> {
    const [folder, file] = split(rec);
    const own = path.join(this.dir(folder), file);
    if (await exists(own)) return own;
    return linkedOriginal(this.root, rec);
  }

  /** One recording as the page shows it, its information learned (probed) the first time it's asked for. */
  async read(rec: string, notes?: Notes): Promise<Recording> {
    const [folder, file] = split(rec);
    // Its own file, what is known of it, and what its film script is made from.
    for (const from of [path.join(this.dir(folder), file), ...["info.json", "tracks.json", "film.js"].map((what) => path.join(this.dir(folder), META, `${file}.${what}`))]) await notes?.file(from);
    const real = await this.realPath(rec);
    const linked = (await this.infoFile(rec))?.linked ?? null;
    if (!real && !linked) throw new LibraryError(404, `The library has no recording "${rec}".`);
    if (linked) await notes?.file(linked);
    const info = real ? await this.info(rec, real) : ((await this.infoFile(rec)) as Info);
    // Its film script follows what its prep made: the one a recording learned before it was kept gets it here, and a regions track that came since.
    if (real && info.kind === "video") await this.filmScript(rec).catch((error: unknown) => {
        notes?.passing();
        this.o.warn?.(`The film of ${rec} wasn't written: ${error instanceof Error ? error.message : String(error)}`);
      });
    const prepared = await this.prepView(rec, { path: rec, folder, file, kind: info.kind, seconds: info.seconds, width: info.width, height: info.height, voice: info.voice }, notes);
    return {
      path: rec,
      folder,
      file,
      kind: info.kind,
      seconds: info.seconds,
      width: info.width,
      height: info.height,
      size: real ? (await stat(real)).size : 0,
      voice: info.voice,
      transcript: prepared.transcript,
      prep: prepared.prep,
      linked: info.linked,
      missing: !real,
      ref: `refs/${LIBRARY}/${rec}`,
      thumbnail: real && info.kind !== "audio" ? `/api/library/recordings/${rec.split("/").map(encodeURIComponent).join("/")}/thumbnail` : null,
      addedAt: info.addedAt,
    };
  }

  /**
   * What the prep says of a recording, from its live job and its record: the transcript's state (its words step queued
   * or running, else failed in the record, else a transcript beside it, else none) and every step as `Recording.prep`.
   * A step's state is the live job's while it is queued or running, and the record's otherwise.
   */
  private async prepView(rec: string, known?: RecordingInfo, notes?: Notes): Promise<{ transcript: TranscriptState; prep: RecordingPrep | null }> {
    for (const what of ["prep", "transcript"] as const) await notes?.file(this.metaOf(rec, what));
    const record = await this.readSidecar<PrepRecord>(this.metaOf(rec, "prep"));
    const job = this.prep?.lane.liveFor(rec) ?? null;
    if (job) notes?.passing();
    const live = job?.steps.find((s) => s.capability === WORDS);
    const kept = record ? Object.values(record.steps).find((s) => s.capability === WORDS) : undefined;
    let transcript: TranscriptState;
    if (job && live && (live.state === "queued" || live.state === "waiting")) transcript = { state: "queued", since: job.enqueuedAt };
    else if (job && live?.state === "running") transcript = { state: "running", since: live.startedAt ?? job.startedAt ?? job.enqueuedAt };
    else if (kept?.state === "failed") transcript = { state: "failed", error: kept.error ?? kept.why };
    else transcript = (await exists(this.metaOf(rec, "transcript"))) ? { state: "done" } : { state: "none" };
    // A record of another recipe than the job's says nothing of the job's steps.
    const saved = record && (!job || record.recipe === job.recipe) ? record : null;
    const ids = [...new Set([...(job?.steps.map((s) => s.id) ?? []), ...Object.keys(saved?.steps ?? {})])];
    if (ids.length === 0) return { transcript, prep: null };
    // A step the record says is done, that the prep would run again now (its params, module, inputs or the owner's bar changed), is stale.
    const stale = !job && saved && known ? await this.staleSteps(rec, known, saved, notes) : null;
    const steps = ids.map((id): RecordingPrep["steps"][number] => {
      const j = job?.steps.find((s) => s.id === id);
      const r = saved?.steps[id];
      const running = j?.state === "queued" || j?.state === "waiting" ? "queued" : j?.state === "running" ? "running" : null;
      const state = running ?? (r?.state === "done" && stale?.has(id) ? "stale" : r?.state) ?? (j && j.state !== "cancelled" ? j.state : "queued");
      // A stale step says why when it is known (a bar the owner moved since it ran); else what it says of its module.
      const said = state === "failed" || state === "skipped" ? (r?.error ?? j?.why ?? r?.why) : state === "stale" ? (stale?.get(id) ?? r?.why) : (r?.why ?? j?.why);
      return { id, capability: r?.capability ?? j?.capability ?? id, module: j?.module ?? r?.module ?? null, why: said ?? "", state: state as RecordingPrep["steps"][number]["state"], progress: running === "running" ? (j?.progress ?? null) : null, ...(r?.madeBy ? { madeBy: r.madeBy } : {}) };
    });
    return { transcript, prep: { recipe: job?.recipe ?? record!.recipe, steps } };
  }

  /**
   * The ids of the steps `record` says are done that its recipe would run again now: the runner's own key check, run dry
   * on the recording as the read has it (the runner is handed it, since asking the library for it would be this read
   * again). Worked out once for what it depends on (the record's size and time, the recipe, the file, the owner's
   * edits, the size and time of each output the record names) and kept; none when the prep can't be asked or planned.
   */
  private async staleSteps(rec: string, known: RecordingInfo, record: PrepRecord, notes?: Notes): Promise<Map<string, string | null> | null> {
    const runner = this.prep?.runner;
    if (!runner?.preview || !Object.values(record.steps).some((s) => s.state === "done")) return null;
    try {
      const said = this.prep!.recipes.madeFrom?.(record.recipe);
      if (said) {
        await notes?.file(said.file);
        notes?.value("recipe", said.now);
      } else notes?.passing();
      await notes?.file(this.o.store.path(editsFile(rec)));
      const recipe: PrepRecipe | null = (await this.prep!.recipes.get(record.recipe)) ?? null;
      if (!recipe) return null;
      const at = async (file: string) => stat(file).then((s) => `${s.size}:${s.mtimeMs}`, () => "none");
      // Each recorded output too: a sidecar made again, or changed by hand, moves what the steps that read it are keyed on.
      const meta = path.dirname(this.metaOf(rec, "prep"));
      for (const o of Object.values(record.steps).flatMap((s) => Object.values(s.outputs ?? {}))) if (typeof o.file === "string" && path.basename(o.file) === o.file) await notes?.file(path.join(meta, o.file));
      const outputs = await Promise.all(
        Object.values(record.steps)
          .flatMap((s) => Object.values(s.outputs ?? {}))
          .map(async (o) => `${o.file}=${typeof o.file === "string" && path.basename(o.file) === o.file ? await at(path.join(meta, o.file)) : "none"}`),
      );
      const from = [await at(this.metaOf(rec, "prep")), JSON.stringify(recipe), await at((await this.realPath(rec)) ?? ""), await at(this.o.store.path(editsFile(rec))), ...outputs.sort()].join("|");
      const kept = this.staled.get(rec);
      if (kept?.from === from) return kept.steps;
      const preview = await runner.preview(rec, recipe, { info: known });
      const ids = preview.steps.filter((s) => s.state === "queued" && record.steps[s.id]?.state === "done").map((s) => s.id);
      const moved = ids.length > 0 ? await this.movedBars(rec, recipe, record) : new Map<string, string>();
      const steps = new Map(ids.map((id) => [id, moved.get(id) ?? null]));
      this.staled.set(rec, { from, steps });
      return steps;
    } catch {
      notes?.passing();
      return null;
    }
  }

  /**
   * For each step that takes a saved query's spans (`from: "query:laughs"`), the bars the owner has moved on what it
   * reads since that step ran, in words ("the bar of @laughs was moved (bar 0.6 → 0.5) after it ran"): why it would
   * run again. A step whose reads were not moved since is left out.
   */
  private async movedBars(rec: string, recipe: PrepRecipe, record: PrepRecord): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const editedAt = await stat(this.o.store.path(editsFile(rec))).then((s) => s.mtimeMs, () => null);
    if (editedAt === null) return out;
    const edits = await readEdits(this.o.store, rec).catch(() => null);
    if (!edits) return out;
    const queries = [...(recipe.queries ?? []), ...(edits.queries ?? [])];
    for (const step of recipe.steps) {
      const ran = Date.parse(record.steps[step.id]?.ranAt ?? "");
      if (!(editedAt > ran)) continue;
      const handles = Object.values(step.from ?? {}).flatMap((v) => (typeof v === "string" && v.startsWith("query:") ? queryReads(queries, v.slice("query:".length)).handles : []));
      const said = [...new Set(handles)].flatMap((h) => {
        const q = queries.find((x) => x.handle === h);
        const changed = Object.entries(edits.params?.[h] ?? {}).filter(([k, v]) => q?.params?.[k] && v !== q.params[k]!.value);
        return changed.length ? [`the bar of @${h} was moved (${changed.map(([k, v]) => `${k} ${q!.params![k]!.value} → ${v}`).join(", ")}) after it ran`] : [];
      });
      if (said.length) out.set(step.id, said.join("; "));
    }
    return out;
  }

  /** A sidecar's JSON, or null when there is none, or it is empty or isn't JSON (told: a damaged record is no record, and no read of a recording may fail on it). */
  private async readSidecar<T>(file: string): Promise<T | null> {
    const text = await keptText(file).catch(() => null);
    if (text === null) return null;
    try {
      return JSON.parse(text) as T;
    } catch (error) {
      this.o.warn?.(`${file} is ${text.trim() === "" ? "empty" : `not JSON (${error instanceof Error ? error.message : String(error)})`}, so it is taken as not there.`);
      return null;
    }
  }

  /** The prep a folder runs: `prep` in the folder's `.meta/folder.json`, else `default`. A folder bound to a workflow preps, when a prep is asked for by hand, with the recipe of that workflow's prep step (else `default`); on arrival its workflow runs instead. */
  async prepOfFolder(folder: string): Promise<string> {
    const { prep } = await this.folderBinding(folder);
    const id = workflowOf(prep);
    if (id === null) return prep;
    const recipe = (await builtinWorkflowOf(this.o.store, id).catch(() => null))?.nodes.find((n) => n.node === "prep")?.params?.recipe;
    return typeof recipe === "string" && recipe !== "" ? recipe : DEFAULT_PREP_ID;
  }

  /** The recipe that last prepped a recording (its live job's, else its record's), else the one its folder runs. */
  async recipeOfRecording(rec: string): Promise<string> {
    return this.prep?.lane.liveFor(rec)?.recipe ?? (await this.readSidecar<PrepRecord>(this.metaOf(rec, "prep")))?.recipe ?? this.prepOfFolder(split(rec)[0]);
  }

  /**
   * A folder's binding: the prep it names in `.meta/folder.json` (`bound`), else `default`. A workflow is named `workflow:<id>` in the same field, so an old file reads as the prep it names.
   * `project` is the project it is in, as set in the same file (gig-stress-test 347), else null: its own name is its project then.
   */
  async folderBinding(folder: string): Promise<Binding> {
    const said = await this.bindingOf(folder);
    const project = typeof said.project === "string" && said.project.trim() !== "" ? said.project.trim() : null;
    const madeBy = said.madeBy && typeof said.madeBy === "object" ? { madeBy: said.madeBy as MadeBy } : {};
    return typeof said.prep === "string" && said.prep !== "" ? { folder, prep: said.prep, bound: true, project, ...madeBy } : { folder, prep: DEFAULT_PREP_ID, bound: false, project, ...madeBy };
  }

  /** What `.meta/folder.json` says, as written; nothing for none, or one that isn't JSON. */
  private bindingOf = (folder: string): Promise<{ prep?: unknown; project?: unknown; madeBy?: unknown }> =>
    this.keptBindings.get(folder, async (notes) => {
      await notes.file(this.bindingFile(folder));
      const said = await readFile(this.bindingFile(folder), "utf8").then((t) => JSON.parse(t) as unknown, () => null).catch(() => null);
      return said && typeof said === "object" ? said : {};
    });

  /** `.meta/folder.json` written whole (staged, then renamed) with what is set of `prep` and `project`, and what set it now (352); taken away when neither is. */
  private async writeBinding(folder: string, binding: { prep?: unknown; project?: unknown; madeBy?: unknown }): Promise<void> {
    const file = this.bindingFile(folder);
    const kept: Record<string, unknown> = Object.fromEntries(Object.entries(binding).filter(([k, v]) => k !== "madeBy" && typeof v === "string" && v !== ""));
    if (Object.keys(kept).length > 0) kept.madeBy = madeByNow();
    if (Object.keys(kept).length === 0) {
      await rm(file, { force: true });
      return;
    }
    await mkdir(path.dirname(file), { recursive: true });
    const staged = `${file}.${randomUUID()}.tmp`;
    await writeFile(staged, `${JSON.stringify(kept, null, 1)}\n`);
    await replaceFile(staged, file);
  }

  /**
   * Puts a folder in a project (gig-stress-test 347): its recordings, and the compositions made of them that name no project
   * of their own, are in it. Null or "" takes it off, and the folder's own name is its project again. Its prep binding is kept.
   * Made if the folder isn't there yet, as a prep binding is. Throws LibraryError `400` for a folder name that isn't one, or a name past 100 characters.
   */
  async browseVideoSeconds(file: string): Promise<number | null> {
    return (await probeFile(this.ffprobe, file, "video", 5000)).seconds;
  }

  async setFolderProject(folder: string, project: string | null): Promise<Binding> {
    if (folder.startsWith(".") || folderName(folder) !== folder) throw new LibraryError(400, `"${folder}" isn't a library folder's name: lowercase letters, digits and dashes.`);
    const name = project?.trim() ?? "";
    if (name.length > 100) throw new LibraryError(400, "A project's name is at most 100 characters.");
    await this.writeBinding(folder, { ...(await this.bindingOf(folder)), project: name });
    this.o.changed();
    return this.folderBinding(folder);
  }

  /**
   * Binds a folder to a prep (prep-recipes#163), made if it isn't there yet so a prep can be bound before the first drop;
   * null takes the binding off, and the folder runs `default`. Runs nothing: the recordings already there keep what
   * they have until a prep of the folder is asked for. `prep` may be `workflow:<id>` (ticket 271): each recording that then arrives
   * starts a run of that saved workflow. Throws LibraryError `400` for a folder name that isn't one, `404` for a workflow not saved.
   */
  async bindFolder(folder: string, prep: string | null): Promise<Binding> {
    if (folder.startsWith(".") || folderName(folder) !== folder) throw new LibraryError(400, `"${folder}" isn't a library folder's name: lowercase letters, digits and dashes.`);
    const workflow = prep === null ? null : workflowOf(prep);
    if (workflow !== null && !(await builtinWorkflowOf(this.o.store, workflow).catch(() => null))) throw new LibraryError(404, `No workflow "${workflow}".`);
    // Its project, set beside the prep, stays.
    await this.writeBinding(folder, { ...(await this.bindingOf(folder)), prep: prep ?? "" });
    this.o.changed();
    return this.folderBinding(folder);
  }

  private bindingFile = (folder: string) => path.join(this.dir(folder), META, "folder.json");

  /**
   * What is known of a file, read from its `.meta/` or probed and kept. Throws when ffprobe finds no media in it and
   * nothing was known of it before; one known before its frame rate or turn was kept, which ffprobe can't read now, keeps what
   * was known, with null for what it couldn't learn, so it isn't probed again. The file is written whole (`.part`, then renamed) and one recording's at a time, so a page read meanwhile
   * never finds half of it.
   */
  private async info(rec: string, real: string, linked: string | null = null): Promise<Info> {
    const kept = await this.infoFile(rec);
    if (kept && learnt(kept)) return kept;
    return this.oneAtATime(this.infoing, rec, async () => {
      // Another read may have learned it while this one waited.
      const now = await this.infoFile(rec);
      if (now && learnt(now)) return now;
      let probed: Awaited<ReturnType<typeof probeFile>>;
      try {
        probed = await probeFile(this.ffprobe, real, KINDS[path.extname(real).toLowerCase()]!, probeTimeout(linked !== null || !real.startsWith(this.root + path.sep)));
      } catch (error) {
        if (!now) throw error;
        this.o.warn?.(`${rec}'s frame rate couldn't be learned, so what was known of it stands: ${error instanceof Error ? error.message : String(error)}`);
        // Kept as tried: a file that can't be read (a link to a file still in iCloud) isn't probed again at every read (gig-stress-test 325).
        const tried: Info = { ...now, fps: now.fps ?? null, rotation: now.rotation ?? (now.kind === "image" ? 0 : null) };
        await this.writeInfo(rec, tried);
        return tried;
      }
      // Learned before its frame rate or turn was kept: those, and the picture's size the turn changes, are learned now, the rest left as it was.
      const made: Info = now ? { ...now, fps: probed.fps, rotation: probed.rotation, width: probed.width, height: probed.height } : { ...probed, linked, addedAt: new Date((await stat(real)).mtimeMs).toISOString() };
      await this.writeInfo(rec, made);
      return made;
    });
  }

  /** A recording's `info.json` written whole: a `.part` beside it, renamed over it. */
  private async writeInfo(rec: string, info: Info): Promise<void> {
    const at = this.metaOf(rec, "info");
    await mkdir(path.dirname(at), { recursive: true });
    await writeFile(`${at}.part`, JSON.stringify(info, null, 1));
    await replaceFile(`${at}.part`, at);
  }

  /** Runs `work` after every earlier one of `chains` for `rec`. */
  private oneAtATime<T>(chains: Map<string, Promise<unknown>>, rec: string, work: () => Promise<T>): Promise<T> {
    const pending = (chains.get(rec) ?? Promise.resolve()).then(work, work);
    const tail = pending.catch(() => undefined);
    chains.set(rec, tail);
    void tail.then(() => {
      if (chains.get(rec) === tail) chains.delete(rec);
    });
    return pending;
  }

  /** A video's frames per second, which a data track is indexed by: its picture's own rate (30 when it can't be told). Learned and kept the first time it's asked for. */
  async fpsOf(rec: string): Promise<number> {
    const real = await this.realPath(rec);
    if (!real) throw new LibraryError(404, `The library has no recording "${rec}".`);
    return (await this.info(rec, real)).fps || 30;
  }

  /**
   * Its film as a script a scene loads (`.meta/<file>.film.js`, prep-recipes#171): `window.__homestudioFilms["<folder>/<file>"]`
   * is its frame rate, picture size, frame count, parameters and data rows. Made when it is probed, with no rows, and again when
   * a regions track (the people module's) lands beside it, so a scene that loads it plays the film as it is now. It is one script
   * for the whole recording, however many scenes play pieces of it. Nothing is written when it would come out as it is, and with no
   * `again` nothing is read when what it was made from has not changed (the track index and the rate). A recording that is not a
   * video, or a linked one gone missing, has none.
   */
  async filmScript(rec: string, again = false): Promise<void> {
    const [folder, file] = split(rec);
    const pending = (this.filming.get(rec) ?? Promise.resolve()).then(async () => {
      const real = await this.realPath(rec);
      if (!real) return;
      const info = await this.info(rec, real);
      if (info.kind !== "video") return;
      const meta = path.join(this.dir(folder), META);
      const at = path.join(meta, `${file}.film.js`);
      const index = await stat(path.join(meta, `${file}.tracks.json`)).then((x) => `${x.mtimeMs}:${x.size}`, () => "");
      const from = `${index}|${info.fps ?? ""}|${info.seconds ?? ""}`;
      if (!again && this.filmFrom.get(rec) === from && (await exists(at))) return;
      const loaded = await loadTracks(meta, rec, info.seconds).catch(() => null);
      // The people track, else the first regions track it has: its boxes are in the pixels it names.
      const head = loaded?.heads.find((h) => h.kind === "regions" && h.id === "regions") ?? loaded?.heads.find((h) => h.kind === "regions");
      const body = head ? loaded?.bodies.get(head.id) : undefined;
      const data = body?.kind === "regions" && Array.isArray(body.data.rows) ? body.data : null;
      const fps = Number(data?.fps) > 0 ? Number(data!.fps) : info.fps || 30;
      const parameters = data?.parameters && typeof data.parameters === "object" ? data.parameters : {};
      const said = Number(parameters.frames);
      const film = {
        fps,
        width: Number(data?.width) > 0 ? Number(data!.width) : (info.width ?? 0),
        height: Number(data?.height) > 0 ? Number(data!.height) : (info.height ?? 0),
        frames: Number.isFinite(said) && said > 0 ? Math.floor(said) : Math.round((info.seconds ?? 0) * fps),
        parameters,
        rows: data?.rows ?? [],
      };
      const text = `window.__homestudioFilms = window.__homestudioFilms || {};\nwindow.__homestudioFilms[${JSON.stringify(rec)}] = ${JSON.stringify(film)};\n`;
      if ((await readFile(at, "utf8").catch(() => null)) !== text) {
        await mkdir(meta, { recursive: true });
        await writeFile(`${at}.part`, text);
        await replaceFile(`${at}.part`, at);
      }
      this.filmFrom.set(rec, from);
    });
    const tail = pending.catch(() => undefined);
    this.filming.set(rec, tail);
    void tail.then(() => {
      if (this.filming.get(rec) === tail) this.filming.delete(rec);
    });
    return pending;
  }

  // ---- bringing in ------------------------------------------------------------------------------------------

  /** A recording streamed in (a drop in the browser) under `folder`, named `name`. */
  async bringStream(folder: string, name: string, bytes: Readable): Promise<Recording> {
    const dir = this.dir(folderName(folder));
    const file = fileName(name);
    await mkdir(path.join(this.root, ".incoming"), { recursive: true });
    const staged = path.join(this.root, ".incoming", `${randomUUID()}${path.extname(file)}`);
    try {
      await pipeline(bytes, createWriteStream(staged));
      return await this.settle(staged, dir, file, null, "ui");
    } finally {
      await rm(staged, { force: true });
    }
  }

  /** The folders the owner added (by bringing a directory in), kept in the library so they outlast a restart. */
  private allowedFile(): string {
    return path.join(this.root, ".allowed-folders.json");
  }

  private async allowedFolders(): Promise<string[]> {
    const list: unknown = await readFile(this.allowedFile(), "utf8").then((t) => JSON.parse(t) as unknown, () => []);
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  }

  private async allow(dir: string): Promise<void> {
    const have = await this.allowedFolders();
    if (have.includes(dir)) return;
    await mkdir(this.root, { recursive: true });
    await writeFile(this.allowedFile(), JSON.stringify([...have, dir], null, 2));
  }

  /** What Claude brings in must lie under a folder the owner added: the owner's own bring (ui, cli) is theirs to choose. */
  private async mustBeAllowed(real: string, requestedBy: Requester): Promise<void> {
    if (requestedBy !== "agent") return;
    if ((await this.allowedFolders()).some((dir) => real === dir || real.startsWith(dir + path.sep))) return;
    throw new LibraryError(409, `${real} isn't in a folder you've added to HomeStudio, so Claude won't bring it in. Add its folder in the Library first, then ask again.`);
  }

  /** Refuses (`507`) footage the library's disk has no room for, with the room it needs (696): before a byte is copied. */
  mustHaveRoom(bytes: number, what: string): void {
    const refused = noRoom(this.root, bytes, what);
    if (refused) throw new LibraryError(507, refused);
  }

  /** A file on this machine copied into the library, or with `link` pointed at where it is. The original is never moved or deleted. */
  async bringPath(from: string, folder: string, name: string | undefined, link: boolean, requestedBy: Requester = "agent"): Promise<Recording> {
    if (!path.isAbsolute(from)) throw new LibraryError(400, "Give the file's absolute path on this machine.");
    const real = await realpath(from).catch(() => null);
    if (!real || !(await stat(real)).isFile()) throw new LibraryError(404, `${from} isn't a file on this machine.`);
    if (real.startsWith(this.root + path.sep)) throw new LibraryError(409, `${from} is in the library already.`);
    await this.mustBeAllowed(real, requestedBy);
    const dir = this.dir(folderName(folder));
    const file = fileName(name ?? path.basename(real));
    if (link) return this.settle(null, dir, file, real, requestedBy);
    this.mustHaveRoom((await stat(real)).size, `a copy of ${path.basename(real)}`);
    await mkdir(path.join(this.root, ".incoming"), { recursive: true });
    const staged = path.join(this.root, ".incoming", `${randomUUID()}${path.extname(file)}`);
    try {
      await copyFile(real, staged);
      return await this.settle(staged, dir, file, null, requestedBy, real);
    } finally {
      await rm(staged, { force: true });
    }
  }

  /**
   * Every media file in a directory on this machine linked, where it is, into one folder (named for the directory unless `folder` is):
   * the files of the directory itself, or with `recursive` those of the directories inside it too (all in the one folder). Never moved,
   * since the directory is the owner's, in Downloads perhaps. A file byte for byte another's is left out: of two files of one size the
   * first and last megabyte are compared, and only when those match the whole of both, so a folder of different files is never read through.
   * Of copies the one with the shortest path is kept. Dotfiles and what isn't media are not taken. A file already linked into the
   * folder from where it is counts as a copy, so adding a folder twice adds nothing.
   */
  async bringFolder(from: string, folder: string | undefined, recursive: boolean, requestedBy: Requester = "agent", opts: { signal?: AbortSignal; onProgress?: (p: FolderProgress) => void } = {}): Promise<FolderResult> {
    const { signal, onProgress } = opts;
    const say = (phase: FolderProgress["phase"], done: number, total: number | null) => onProgress?.({ phase, done, total });
    if (!path.isAbsolute(from)) throw new LibraryError(400, "Give the folder's absolute path on this machine.");
    const ms = probeTimeout(true);
    const real = await within(ms, from, realpath(from).catch(() => null));
    if (!real || !(await within(ms, from, stat(real))).isDirectory()) throw new LibraryError(404, `${from} isn't a folder on this machine.`);
    if (real === this.root || real.startsWith(this.root + path.sep)) throw new LibraryError(409, `${from} is in the library already.`);
    await this.mustBeAllowed(real, requestedBy);
    if (requestedBy !== "agent") await this.allow(real);
    const into = folderName(folder ?? path.basename(real));
    const out: FolderResult = { folder: into, added: [], duplicates: [], refused: [] };
    type Found = { file: string; real: string; size: number; sample?: string; full?: string };
    const found: Found[] = [];
    // ponytail: a symlink to a file or a directory is not followed.
    const walk = async (dir: string): Promise<void> => {
      for (const e of await within(ms, dir, readdir(dir, { withFileTypes: true }))) {
        if (signal?.aborted) return;
        const at = path.join(dir, e.name);
        const file = path.relative(real, at).split(path.sep).join("/");
        if (e.name.startsWith(".")) continue;
        if (e.isDirectory()) {
          if (recursive) await walk(at);
        } else if (e.isFile()) {
          if (!kindOfName(e.name)) out.refused.push({ file, why: "isn't footage, sound or a picture HomeStudio takes." });
          else
            try {
              found.push({ file, real: at, size: (await within(ms, at, stat(at))).size }), say("looking", found.length, null);
            } catch (error) {
              out.refused.push({ file, why: error instanceof Error ? error.message : String(error) });
            }
        }
      }
    };
    say("looking", 0, null);
    await walk(real);
    const stopped = (): FolderResult => ((out.cancelled = true), out);
    if (signal?.aborted) return stopped();
    found.sort((a, b) => a.file.length - b.file.length || a.file.localeCompare(b.file));
    // Those linked into the folder already from where they are come first: a file is a copy of one of them as of one of its own batch.
    const kept: Found[] = [];
    for (const f of await this.filesIn(into)) {
      const linked = (await this.infoFile(`${into}/${f}`))?.linked;
      const size = linked ? (await stat(linked).catch(() => null))?.size : undefined;
      if (linked && size !== undefined) kept.push({ file: `${into}/${f}`, real: linked, size });
    }
    // Two files are one when they agree in size, in first and last megabyte, and in the whole: each step read only when the one before agreed.
    const same = async (a: Found, b: Found) => {
      a.sample ??= await within(ms, a.real, sampleOf(a.real, a.size));
      b.sample ??= await within(ms, b.real, sampleOf(b.real, b.size));
      if (a.sample !== b.sample) return false;
      // The sample read already answered, so the whole read isn't timed.
      a.full ??= await md5Of(a.real);
      b.full ??= await md5Of(b.real);
      return a.full === b.full;
    };
    const fresh: Found[] = [];
    let compared = 0;
    for (const f of found) {
      say("comparing", compared++, found.length);
      if (signal?.aborted) return stopped();
      try {
        let twin = kept.find((k) => k.real === f.real);
        for (const k of twin ? [] : kept)
          if (k.size === f.size && (await same(k, f))) {
            twin = k;
            break;
          }
        if (twin) out.duplicates.push({ file: f.file, of: twin.file });
        else kept.push(f), fresh.push(f);
      } catch (error) {
        out.refused.push({ file: f.file, why: error instanceof Error ? error.message : String(error) });
      }
    }
    let adding = 0;
    for (const f of fresh) {
      say("adding", adding++, fresh.length);
      if (signal?.aborted) return stopped();
      try {
        out.added.push(await this.bringPath(f.real, into, undefined, true, requestedBy));
      } catch (error) {
        out.refused.push({ file: f.file, why: error instanceof Error ? error.message : String(error) });
      }
    }
    say("adding", fresh.length, fresh.length);
    return out;
  }

  /** A folder add run as a job: it answers at once with the job, which `folderJob` follows (n of m) and `cancelFolderJob` stops, what it added before staying. */
  startFolderJob(from: string, folder: string | undefined, recursive: boolean, requestedBy: Requester = "agent"): FolderJob {
    const stop = new AbortController();
    const job: FolderJob = { id: randomUUID(), from, state: "running", progress: { phase: "looking", done: 0, total: null } };
    this.jobs.set(job.id, { job, stop });
    for (const id of [...this.jobs.keys()].slice(0, -20)) if (this.jobs.get(id)!.job.state !== "running") this.jobs.delete(id);
    void this.bringFolder(from, folder, recursive, requestedBy, { signal: stop.signal, onProgress: (p) => void (job.progress = p) }).then(
      (result) => {
        job.result = result;
        job.state = result.cancelled ? "cancelled" : "done";
      },
      (error: unknown) => {
        job.state = "failed";
        job.error = error instanceof Error ? error.message : String(error);
      },
    );
    return job;
  }

  folderJob(id: string): FolderJob {
    const held = this.jobs.get(id);
    if (!held) throw new LibraryError(404, `There is no folder add "${id}".`);
    return held.job;
  }

  cancelFolderJob(id: string): FolderJob {
    const held = this.jobs.get(id);
    if (!held) throw new LibraryError(404, `There is no folder add "${id}".`);
    if (held.job.state === "running") held.stop.abort();
    return held.job;
  }

  /** `staged` (or, linked, `original`) probed and put in `dir` as the first free name from `file`; its folder's prep queued. */
  private async settle(staged: string | null, dir: string, file: string, original: string | null, requestedBy: Requester, shown?: string): Promise<Recording> {
    const folder = path.basename(dir);
    const source = staged ?? original!;
    const probed = await probeFile(this.ffprobe, source, kindOfName(file)!, probeTimeout(staged === null), shown);
    // A store made before the library keeps its footage out of git too.
    await this.o.store.ignore(`${LIBRARY}/`);
    await mkdir(path.join(dir, META), { recursive: true });
    const stem = path.basename(file, path.extname(file));
    const ext = path.extname(file);
    let name = file;
    for (let n = 2; ; n++) {
      try {
        // Taking a name is atomic: of two arriving as one name, one gets it and the other the next.
        if (staged) await linkOrCopy(staged, path.join(dir, name), { hard: true, exclusive: true });
        else if (await exists(path.join(dir, name))) throw Object.assign(new Error("taken"), { code: "EEXIST" });
        else await writeFile(this.metaOf(`${folder}/${name}`, "info"), "", { flag: "wx" });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        name = `${stem}-${n}${ext}`;
      }
    }
    const rec = `${folder}/${name}`;
    // Edits a recording of this name left behind (one removed before they went with it) are not this one's.
    await this.editsToTrash(rec);
    const info: Info = { ...probed, linked: original, ...(original ? { size: (await stat(original)).size } : {}), addedAt: new Date().toISOString() };
    await this.oneAtATime(this.infoing, rec, () => this.writeInfo(rec, info));
    // Its film is known from the probe: its real rate, size and frames, and no rows until a prep finds some.
    await this.filmScript(rec).catch((error: unknown) => this.o.warn?.(`The film of ${rec} wasn't written: ${error instanceof Error ? error.message : String(error)}`));
    this.o.changed();
    await this.arrived(rec, "arrival", requestedBy);
    return this.read(rec);
  }

  /**
   * A recording came in or moved: its folder's prep is queued, or, for a new file in a folder bound to a workflow, a run of
   * that workflow with it as input (ticket 271). An arrival happens once per file and nothing prepped again comes back here,
   * so a workflow starts once per file. A workflow that is gone or won't start is said, and the file is prepped with the
   * default as any other, so nothing is left unprepped in the inbox. A move into the folder preps with the default.
   * It wasn't the caller's to fail on, so a prep that won't queue is said and the recording stays.
   */
  private async arrived(rec: string, trigger: "arrival" | "moved", requestedBy: Requester): Promise<void> {
    const workflow = trigger === "arrival" && this.startWorkflow ? workflowOf((await this.folderBinding(split(rec)[0])).prep) : null;
    if (workflow !== null) {
      try {
        await this.startWorkflow!(workflow, rec);
        return;
      } catch (error) {
        this.o.warn?.(`The workflow "${workflow}" wasn't started on ${rec}, so it is prepped with the default: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (!this.prep) return;
    try {
      await this.prep.lane.enqueue({ recording: rec, recipe: await this.prepOfFolder(split(rec)[0]), trigger, requestedBy });
    } catch (error) {
      this.o.warn?.(`The prep of ${rec} wasn't queued: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // ---- what is learned of one ------------------------------------------------------------------------------

  /** A recording's waveform: its loudest sample in each hundredth of a second, kept once its prep has made it (asked for now, outside the queue, when it hasn't). */
  async peaksOf(rec: string): Promise<AudioPeaks> {
    const real = await this.realPath(rec);
    if (!real) throw new LibraryError(404, `The library has no recording "${rec}" to read.`);
    const kept = () => readFile(this.metaOf(rec, "peaks"), "utf8").then((t) => JSON.parse(t) as AudioPeaks, () => null);
    const had = await kept();
    if (had) return had;
    const info = await this.info(rec, real);
    if (!info.voice) throw new LibraryError(404, `${rec} has no sound, so no waveform.`);
    const prep = this.prep;
    const recipe = prep ? await prep.recipes.get(await this.prepOfFolder(split(rec)[0])) : null;
    const step = recipe?.steps.find((s) => s.capability === "peaks");
    if (prep && recipe && step) {
      const made = await prep.runner.ensure(rec, recipe, step.id).catch((error: unknown) => {
        if (error instanceof PrepError) throw new LibraryError(error.status, error.message);
        throw error;
      });
      if (made.state !== "done") throw new LibraryError(400, made.error ?? made.why ?? `${rec}'s waveform couldn't be made.`);
    } else {
      // A prep with no waveform step still has the page's waveform.
      await mkdir(path.dirname(this.metaOf(rec, "peaks")), { recursive: true });
      await writeFile(this.metaOf(rec, "peaks"), JSON.stringify(await peaksOfRecording(this.o.ffmpeg, rec, real, info.seconds)));
    }
    const made = await kept();
    if (!made) throw new LibraryError(404, `${rec} has no waveform.`);
    return made;
  }

  /** A recording's words, as the voice clips' are, called by the recording's name. */
  async transcriptOf(rec: string): Promise<Transcript> {
    await this.read(rec);
    const text = await readFile(this.metaOf(rec, "transcript"), "utf8").catch(() => null);
    if (!text) throw new LibraryError(404, `${rec} has no transcript yet.`);
    return { ...(JSON.parse(text) as Transcript), file: rec };
  }

  /** A picture of it: a frame of a video, the picture itself. Null for sound. */
  async thumbnailOf(rec: string): Promise<string | null> {
    const real = await this.realPath(rec);
    if (!real) throw new LibraryError(404, `The library has no recording "${rec}".`);
    const info = await this.info(rec, real);
    if (info.kind === "audio") return null;
    return this.o.thumbs.get("library", rec, real, (info.seconds ?? 0) * 0.3);
  }

  /**
   * Asks for its words: the words step of the recipe that last prepped it (else its folder's prep), so it keeps that recipe and its queries, queued behind the others on the analyser, forced when
   * `again` and else only if its transcript isn't made already. Answers whether a job was queued (or one waiting took
   * the request); false for a prep with no words in it.
   */
  async transcribe(rec: string, again: boolean): Promise<boolean> {
    const prep = this.prep;
    if (!prep) return false;
    const id = await this.recipeOfRecording(rec);
    const words = (await prep.recipes.get(id))?.steps.find((s) => s.capability === WORDS);
    if (!words) return false;
    try {
      const job = await prep.lane.enqueue({ recording: rec, recipe: id, only: [words.id], force: again ? [words.id] : [], trigger: "asked", requestedBy: "ui" });
      return job !== null;
    } catch (error) {
      if (error instanceof PrepError) throw new LibraryError(error.status, error.message);
      throw error;
    }
  }

  /** The voice of a recording as a sound file in `into`, cut once from its picture (`<stem>.m4a`, mono); with `span`, only those seconds of it, its time 0 the span's `from`. */
  async voiceTo(rec: string, into: string, span?: { from: number; to: number }): Promise<void> {
    const real = await this.realPath(rec);
    if (!real) throw new LibraryError(404, `The library has no recording "${rec}".`);
    const info = await this.info(rec, real).catch(() => null);
    try {
      await execTimed(this.o.ffmpeg, voiceAacArgs(real, into, span), decodeTimeout(info?.seconds));
    } catch (error) {
      if (error instanceof TimedOut) throw new LibraryError(400, `ffmpeg didn't finish cutting ${rec}'s voice in time.`);
      throw new LibraryError(400, `ffmpeg couldn't cut ${rec}'s voice: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    }
  }

  /**
   * A recording's cleaned sound (510): its prep's `clean-sound` step with `params` over the step's own (see `madeByStep`).
   * ponytail: inline, not on the prep lane, so it isn't held back while a render runs; about 7 s a minute of sound the first time.
   */
  cleanSound(rec: string, params: Record<string, unknown>): Promise<{ file: string; sha256: string }> {
    return this.madeByStep(rec, CLEAN_SOUND, params, "sound couldn't be cleaned");
  }

  /** A recording's cleaned picture (511): its prep's `clean-picture` step, as `cleanSound`; about 55 s a minute of 4K the first time. */
  cleanPicture(rec: string, params: Record<string, unknown>): Promise<{ file: string; sha256: string }> {
    return this.madeByStep(rec, CLEAN_PICTURE, params, "picture couldn't be cleaned");
  }

  /** What was asked for with `cleanSound` or `cleanPicture` and waited for a model's download, made now: asked for again, it is in the cache. */
  async madeByHand(rec: string, { capability, params }: MadeInline): Promise<void> {
    await (capability === CLEAN_PICTURE ? this.cleanPicture(rec, params) : this.cleanSound(rec, params));
  }

  /**
   * The file a recording's prep step of `capability` makes (named as the capability), with `params` over the step's own, made
   * now, inline, when its cache doesn't hold it, and answered as the file beside the recording and its sha256. A recipe with no
   * such step gets one for this run (the runner keeps the recording's record, of the same recipe).
   */
  private async madeByStep(rec: string, capability: string, params: Record<string, unknown>, failed: string): Promise<{ file: string; sha256: string }> {
    const prep = this.prep;
    if (!prep) throw new LibraryError(409, `This engine has no prep to make a recording's ${capability} with.`);
    const recipe = await prep.recipes.get(await this.recipeOfRecording(rec));
    if (!recipe) throw new LibraryError(409, `${rec}'s prep isn't there now.`);
    const own = recipe.steps.find((s) => s.capability === capability);
    const step = { id: capability, capability, ...own, params: { ...own?.params, ...params } };
    const made = await prep.runner.ensure(rec, { ...recipe, steps: [...recipe.steps.filter((s) => s !== own), step] }, step.id, undefined, { capability, params }).catch((error: unknown) => {
      if (error instanceof PrepError) throw new LibraryError(error.status, error.message);
      throw error;
    });
    const out = made.outputs[capability];
    if (made.state === "unavailable" && made.why) throw new LibraryError(409, `${rec}'s ${failed}: ${made.why}`);
    if (made.state !== "done" || !out) throw new LibraryError(400, `${rec}'s ${failed}: ${(made.error ?? made.why ?? made.state).replace(/\.$/, "")}.`);
    return { file: out.file, sha256: out.sha256 };
  }

  /** `seconds` of a sound file from `from` as a stereo m4a in `into`, encoded again so it starts on that very sample. */
  async cutSound(file: string, into: string, from: number, seconds: number): Promise<void> {
    try {
      await execTimed(this.o.ffmpeg, stretchAacArgs(file, into, from, seconds), decodeTimeout(seconds));
    } catch (error) {
      throw new LibraryError(400, `ffmpeg couldn't cut the cleaned sound: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    }
  }

  // ---- moving and removing ----------------------------------------------------------------------------------

  /** Renamed in its folder, moved to another, or both. A recording a composition plays stays where it is, since they refer to it by where it is. */
  async move(rec: string, change: { name?: string; folder?: string }): Promise<Recording> {
    await this.read(rec);
    const [folder, file] = split(rec);
    if (change.name !== undefined && path.extname(change.name) !== "" && path.extname(change.name).toLowerCase() !== path.extname(file)) throw new LibraryError(400, `Renaming keeps a recording's type: ${file} stays ${path.extname(file)}.`);
    const to = `${change.folder !== undefined ? folderName(change.folder) : folder}/${change.name !== undefined ? fileName(change.name.includes(".") ? change.name : `${change.name}${path.extname(file)}`) : file}`;
    if (to === rec) return this.read(rec);
    const using = await this.o.usedBy(rec);
    if (using.length > 0) throw new LibraryError(409, `${rec} is played by ${using.join(", ")}; they refer to it by where it is, so it stays put.`);
    const [toFolder, toFile] = split(to);
    if (await exists(path.join(this.dir(toFolder), toFile)) || (await this.infoFile(to))) throw new LibraryError(409, `The library has a recording ${to} already.`);
    // Its prep stops first: what it was making is made again where the recording goes, and every step that finished is a hit there.
    const cancelled = await this.letGo(rec);
    // No run of it commits under this name from here on, not even one a page read started, nor a module that outlived its cancel.
    await this.prep?.runner.retire?.(rec);
    await mkdir(path.join(this.dir(toFolder), META), { recursive: true });
    if (await exists(path.join(this.dir(folder), file))) await moveFile(path.join(this.dir(folder), file), path.join(this.dir(toFolder), toFile));
    // Everything learned of it, whatever made it, goes with it: `.meta/<file>.*`, but what a module is writing right now.
    for (const name of await this.sidecarsOf(folder, file)) {
      if (/\.(part|tmp)$/.test(name)) continue;
      await moveFile(path.join(this.dir(folder), META, name), path.join(this.dir(toFolder), META, `${toFile}${name.slice(file.length)}`)).catch(() => undefined);
    }
    await this.renamedInIndex(to, toFile, file);
    await this.editsMoved(rec, to);
    // And none that began while it moved.
    await this.prep?.runner.retire?.(rec);
    // Its film script names the recording it is of: made again where it is now.
    this.filmFrom.delete(rec);
    await this.filmScript(to, true).catch(() => undefined);
    await rm(this.transient(rec), { recursive: true, force: true });
    await this.tidy(folder);
    await this.o.pickMoved?.(rec, to);
    this.o.changed();
    if (toFolder !== folder || cancelled) await this.arrived(to, "moved", "ui");
    return this.read(to);
  }

  /** Taken out of the library: its file and what was learned of it (a linked recording's original is left where it is). Refused while a composition plays it. */
  async remove(rec: string): Promise<void> {
    await this.read(rec);
    const using = await this.o.usedBy(rec);
    if (using.length > 0) throw new LibraryError(409, `${rec} is played by ${using.join(", ")}; take it off them first.`);
    const [folder, file] = split(rec);
    await this.letGo(rec);
    await this.prep?.runner.retire?.(rec);
    // Its sidecars are found before its file goes, while it is still a recording of the folder.
    const sidecars = await this.sidecarsOf(folder, file);
    // The file goes to the store's trash (`.trash/recordings/<folder>/<file>-<when>`), not for good: Restore in Settings puts it back.
    const own = path.join(this.dir(folder), file);
    if (await exists(own)) await toTrash(this.o.store, `recordings/${folder}`, file, own);
    for (const name of sidecars) await rm(path.join(this.dir(folder), META, name), { force: true });
    await this.prep?.runner.retire?.(rec);
    // The owner's names, edges and bars on its tracks go to the store's trash, so a recording brought in later under its name starts with none.
    await this.editsToTrash(rec);
    this.filmFrom.delete(rec);
    await rm(this.transient(rec), { recursive: true, force: true });
    await this.tidy(folder);
    await this.o.pickMoved?.(rec, null);
    this.o.changed();
  }

  /** Where a prep keeps what it made of a recording that isn't a sidecar (the 16 kHz sound). */
  private transient = (rec: string) => path.join(this.o.cacheDir, "prep", ...split(rec));

  /**
   * Every file in the folder's `.meta/` that is about this recording: `<file>.<name>.<ext>` (and what is being written
   * of one, `.part` or `.tmp` after it), where `name` is a sidecar the library or engine keeps or one a prep makes (in
   * its record, its track index or any module's makes). Never one of another recording's whose name starts with this
   * one's (`talk.mp4.mov`'s beside `talk.mp4`), nor a name that is itself a recording in the folder.
   */
  private async sidecarsOf(folder: string, file: string): Promise<string[]> {
    const names = await readdir(path.join(this.dir(folder), META)).catch(() => [] as string[]);
    const others = (await this.filesIn(folder)).filter((r) => r !== file);
    const known = new Set<string>([...SIDECARS, ...(this.prep?.runner.makeNames?.() ?? [])]);
    const record = await this.readSidecar<PrepRecord>(path.join(this.dir(folder), META, `${file}.prep.json`));
    for (const step of Object.values(record?.steps ?? {})) for (const name of Object.keys(step.outputs ?? {})) known.add(name);
    const index = await this.readSidecar<{ tracks?: { id?: string }[] }>(path.join(this.dir(folder), META, `${file}.tracks.json`));
    for (const t of index?.tracks ?? []) if (typeof t.id === "string") known.add(t.id);
    return names.filter((n) => {
      if (!n.startsWith(`${file}.`) || others.includes(n) || others.some((r) => r.length > file.length && n.startsWith(`${r}.`))) return false;
      const m = /^([a-z0-9][a-z0-9-]*)\.([a-z0-9]+)(?:\.part|\.[0-9a-f-]{36}\.tmp)?$/.exec(n.slice(file.length + 1));
      return m !== null && known.has(m[1]!);
    });
  }

  /** The prep of a recording stopped, and given a moment to let go of its files: how many jobs it had. */
  private async letGo(rec: string): Promise<number> {
    const lane = this.prep?.lane;
    if (!lane) return 0;
    const cancelled = lane.cancelFor(rec);
    if (cancelled > 0) await Promise.race([lane.settled(rec, WORDS), new Promise((resolve) => setTimeout(resolve, LET_GO_MS).unref())]);
    return cancelled;
  }

  /** The track index of a recording that was renamed or moved: the recording's name, and the file each track is in, say where it is now. */
  private async renamedInIndex(to: string, toFile: string, was: string): Promise<void> {
    const [folder] = split(to);
    const at = path.join(this.dir(folder), META, `${toFile}.tracks.json`);
    const text = await readFile(at, "utf8").catch(() => null);
    if (!text) return;
    const index = JSON.parse(text) as { recording?: string; tracks?: { recording?: string; file?: string }[] };
    index.recording = to;
    for (const t of index.tracks ?? []) {
      t.recording = to;
      if (t.file?.startsWith(`${was}.`)) t.file = `${toFile}${t.file.slice(was.length)}`;
    }
    await writeFile(`${at}.part`, `${JSON.stringify(index, null, 1)}\n`);
    await replaceFile(`${at}.part`, at);
  }

  /**
   * The owner's edits on a moved recording's tracks (the store's `recording-edits/<folder>/<file>.json`, prep-recipes#154)
   * and their log go with it: written under its new name, saying it, and taken from the old. Edits already under the new name (left by a
   * recording removed before they went with it) go to the trash first.
   */
  private async editsMoved(rec: string, to: string): Promise<void> {
    await this.editsToTrash(to);
    historyOf(this.o.store).forget(rec);
    for (const [from, into] of [
      [editsFile(rec), editsFile(to)],
      [logFile(rec), logFile(to)],
    ] as const) {
      const text = await readFile(this.o.store.path(from), "utf8").catch(() => null);
      if (text === null) continue;
      // The edits say which recording they are of; the log is lines of what happened and says nothing of it.
      if (from === editsFile(rec)) await this.o.store.writeJson(into, { ...(JSON.parse(text) as object), recording: to });
      else await this.o.store.writeText(into, text);
      await rm(this.o.store.path(from), { force: true });
    }
    await rmdir(path.dirname(this.o.store.path(editsFile(rec)))).catch(() => undefined);
  }

  /** A recording's edits and their log moved to the store's `.trash/recording-edits/<folder>/<file>-<when>.json` (and `.log.jsonl`), never deleted, as a removed composition's folder is: putting the file back brings them back. */
  private async editsToTrash(rec: string): Promise<void> {
    historyOf(this.o.store).forget(rec);
    const [folder, file] = split(rec);
    const when = new Date().toISOString().replace(/[:.]/g, "-");
    for (const [from, ext] of [
      [editsFile(rec), "json"],
      [logFile(rec), "log.jsonl"],
    ] as const) {
      const at = this.o.store.path(from);
      if (!(await exists(at))) continue;
      const trash = this.o.store.path(path.join(".trash", "recording-edits", folder));
      await mkdir(trash, { recursive: true });
      await moveFile(at, path.join(trash, `${file}-${when}.${ext}`));
    }
    await rmdir(path.dirname(this.o.store.path(editsFile(rec)))).catch(() => undefined);
  }

  /** A folder with nothing left in it goes too. */
  private async tidy(folder: string): Promise<void> {
    await rmdir(path.join(this.dir(folder), META)).catch(() => undefined);
    await rmdir(this.dir(folder)).catch(() => undefined);
  }

  /** Whether its words are on their way: its prep has the words step queued or running. */
  isHearing(rec: string): boolean {
    const now = this.prep?.lane.liveFor(rec)?.steps.find((s) => s.capability === WORDS)?.state;
    return now === "queued" || now === "waiting" || now === "running";
  }

  /**
   * Waits for its words step to be done with (the step of its folder's prep that has the words capability, or any live
   * prep's words step), not for the steps after it, then answers whether this recording's words came out.
   */
  async whenHeard(rec: string): Promise<boolean> {
    const prep = this.prep;
    if (prep) {
      const words = (await prep.recipes.get(await this.recipeOfRecording(rec)))?.steps.find((s) => s.capability === WORDS)?.id;
      await prep.lane.stepSettled(rec, (s) => s.id === words || s.capability === WORDS);
    }
    return (await this.prepView(rec)).transcript.state === "done";
  }
}

/** ffprobe's `30000/1001` as frames per second, or null when it says none (`0/0`). */
function rateOf(raw: string | undefined): number | null {
  const [n, d] = (raw ?? "").split("/").map(Number);
  const rate = n! / (d || 1);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

/** `folder/file` into its two parts, or an error when it isn't one. */
export function split(rec: string): [string, string] {
  const parts = rec.split("/");
  if (parts.length !== 2 || parts.some((p) => p === "" || p.startsWith(".") || p !== path.basename(p))) throw new LibraryError(400, `"${rec}" isn't a recording: use <folder>/<file>.`);
  return [parts[0]!, parts[1]!];
}

/** What a trashed name is stamped with: sorts oldest first, and survives as a file name. */
export const trashStamp = (): string => new Date().toISOString().replace(/[:.]/g, "-");

/**
 * Moves a file or folder to the store's `.trash/<kind>/<name>-<when>` and answers where it went. A rename, or a copy and
 * removal where the trash is on another disk than the file.
 */
export async function toTrash(store: Store, kind: string, name: string, from: string): Promise<string> {
  const to = store.path(`.trash/${kind}/${name}-${trashStamp()}`);
  await mkdir(path.dirname(to), { recursive: true });
  try {
    await moveFile(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    await cp(from, to, { recursive: true });
    await rm(from, { recursive: true, force: true });
  }
  return to;
}
