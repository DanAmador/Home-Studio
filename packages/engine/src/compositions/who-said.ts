import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { setPriority } from "node:os";
import path from "node:path";
import { placedLeaves } from "@homestudio/contract/scenes";
import type { Segment } from "@homestudio/contract/tracks";
import { BUILTIN_MODULES } from "../prep/builtins";
import { startProgram, stopTree } from "../processes";
import { modelsDir } from "../config";
import { gate } from "../map-limit";
import { META } from "../tracks/body";
import { FACES_TRACK, heardOf, tracksOf, voiceOf, WHO_SAID_TRACK, writeRegions, writeSegments } from "./plan-shots";
import { CompositionError, type CompositionFolders, r3 } from "./record";

/**
 * Who said each word (two-new-shows 443): for each scene of a picture with people over a stretch of a composition, the words of
 * its voice (the composition's voice clip, synced through the composition, else its own) each get the picture's person who said
 * them, from three signals and the conversation: each face scored by Light-ASD against the voice's own sound, how like each
 * person's voice it sounds (voices learned over the whole recording from the stretches the face model is sure of, clustered, so
 * a voice is a person wherever they stand), and the diarization label it falls in; joined over the words with a cost for a
 * change of speaker (cheap at a sentence's end or a pause, dear mid-sentence), the unsure lines decided by the agent from the
 * transcript. The work is the who-said module's (packages/prep-modules/who-said); this writes its answer as the voice
 * recording's `who-said` track, one segment a word (label the person, attrs the word, how sure, which signals voted), which
 * plan-shots reads.
 *
 * The slow half, studying the faces and scoring them against the sound, is kept by the module in fixed pieces of the recording
 * (one-look-fast 782), so each second is studied once whatever cuts ask for it. It runs outside the composition's queue, which is
 * held only to write the answer, and `Studies` fills in a recording's other pieces while nobody waits.
 */

export interface WhoSaidOptions {
  /** Seconds of the voice ([from, to]) whose sure stretches are kept out of learning the voices: a check's own stretch. */
  holdOut?: [number, number];
  /** The language the agent reads the words in ("German"); unsaid, it isn't told. */
  language?: string;
  /** The agent's model in place of the engine's. */
  model?: string;
  /** How alike two clusters of stretches must sound to be one voice (mean cosine): 0.5. */
  join?: number;
}

/** What the step runs with: the agent's command and env, the cache it keeps models' work in, ffmpeg. */
export interface WhoSaidTools {
  agent: string[] | null;
  agentEnv?: Record<string, string>;
  cacheDir: string;
  ffmpeg: string;
  ffprobe: string;
  /** Whether something the background must stand aside for is running: a render, a film. */
  busy?: () => boolean;
  warn?: (message: string) => void;
  /** Throws when the model that tells voices apart isn't here; it is never fetched unasked. Unsaid: not asked. */
  needsVoices?: () => Promise<void>;
}

export interface WhoSaidAnswer {
  scenes: { slot: string; voice: string; picture: string; words: number; people: Record<string, number>; unsure: number; notes: string[] }[];
}

const MODULE = path.join(BUILTIN_MODULES, "who-said");
/** How often the who-said module looks for faces, a second (its `sampleFps` default). */
const FACE_FPS = 10;
const VERSION = "1.0.0";

/**
 * How long the who-said module may run on a window of `seconds`: 20 minutes and three times the window (faces at 10 a second,
 * Light-ASD, the voices and the agent's calls). ponytail: a guess with room, not measured; a run past it is stopped and says so.
 */
const whoSaidTimeout = (seconds: number): number => 20 * 60_000 + Math.max(0, seconds) * 3000;

/**
 * Runs the who-said module on `request`, its progress lines dropped; answers its `done` notes or throws its failure. No window on
 * Windows; past `timeoutMs`, or when `signal` says so, it is stopped with everything it started (its ffmpeg, its Python), as its
 * own process group. `low` runs it at the priority a prep has, what it starts with it.
 */
function runModule(request: unknown, env: Record<string, string>, timeoutMs: number, o: { signal?: AbortSignal; low?: boolean } = {}): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const child = startProgram(process.execPath, [path.join(MODULE, "run.mjs")], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env }, signal: o.signal });
    if (o.low && child.pid) {
      try {
        setPriority(child.pid, 10);
      } catch {
        /* a process that ended already, or a platform that won't */
      }
    }
    let out = "";
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      stopTree(child, { group: true });
    }, timeoutMs);
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err = (err + c).slice(-2000)));
    child.stdin.on("error", () => undefined);
    child.stdin.end(JSON.stringify(request));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", () => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`who-said ran past its limit of ${Math.round(timeoutMs / 1000)} s and was stopped.`));
      const lines = out.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as { done?: { notes?: string[] }; failed?: { message: string } });
      const done = lines.find((l) => l.done);
      const failed = lines.find((l) => l.failed);
      if (done) resolve(done.done!.notes ?? []);
      else reject(new Error(`who-said: ${failed?.failed?.message ?? (err.trim() || "stopped with no answer")}`));
    });
  });
}

/** A recording's file on disk: its linked original, else the library's copy. */
async function fileOf(io: CompositionFolders, rec: string): Promise<string> {
  return (await io.refRoots.linked?.(rec)) ?? path.join(io.refRoots.library(), rec);
}

/** Seconds of a piece of scores (the module's SCORE_PIECE, pieces.mjs): the background asks for one at a time. */
const PIECE = 60;
/** How often the background looks whether something it must stand aside for has started or ended. */
const LOOK_MS = 1000;
/** Answers worked out at once: each holds the voice model and asks the agent. */
const ANSWERS = 3;

/** One picture heard with one voice: what a piece of the study is of. */
interface Pair {
  video: string;
  regions: string;
  audio: string;
  offset: number;
}

/** A recording's pieces still to study while nobody waits. */
interface Rest {
  key: string;
  pair: Pair;
  pieces: number[];
}

/**
 * The studying of recordings (one-look-fast 782): one study of a picture at a time, so two cuts that overlap find each other's
 * pieces instead of making them twice, and the rest of a picture a run has used filled in behind them, a piece at a time at low
 * priority. The background starts nothing while a cut is being studied or `busy` says a render or film runs, and a piece it is on
 * then is stopped and done again later.
 */
export class Studies {
  #turns = new Map<string, Promise<unknown>>();
  #waited = 0;
  #rests: Rest[] = [];
  #filled = new Set<string>();
  #now: { video: string; piece: number; done: Promise<void>; stop: AbortController } | null = null;
  #timer: NodeJS.Timeout | null = null;
  #stopped = false;
  #place = gate(ANSWERS);

  constructor(readonly tools: WhoSaidTools) {}

  /** Studies `from`..`to` of a picture, somebody waiting: after the study of that picture before it, if one runs. */
  async study(pair: Pair, from: number, to: number): Promise<void> {
    const before = this.#turns.get(pair.video) ?? Promise.resolve();
    this.#waited++;
    const mine = before.then(async () => {
      // The piece the background is on, or its margins, may be one of these: let it end rather than study it twice.
      const now = this.#now;
      if (now?.video === pair.video && now.piece >= Math.floor(from / PIECE) - 1 && now.piece <= Math.floor(to / PIECE) + 1) await now.done;
      await this.#run(pair, from, to);
    });
    const settled = mine.catch(() => undefined);
    this.#turns.set(pair.video, settled);
    try {
      await mine;
    } finally {
      this.#waited--;
      if (this.#turns.get(pair.video) === settled) this.#turns.delete(pair.video);
      this.#pump();
    }
  }

  /** `run`, once fewer than ANSWERS others are at it. */
  async answer<T>(run: () => Promise<T>): Promise<T> {
    const give = await this.#place();
    try {
      return await run();
    } finally {
      give();
    }
  }

  /** Leaves `pieces` of a picture to be studied while nobody waits; once for each picture, people track and voice. */
  async fill(pair: Pair, pieces: number[]): Promise<void> {
    const made = await stat(pair.regions).then((x) => x.mtimeMs, () => 0);
    const key = JSON.stringify([pair, made]);
    if (this.#stopped || this.#filled.has(key) || this.#rests.some((r) => r.key === key)) return;
    this.#rests.push({ key, pair, pieces });
    this.#pump();
  }

  /** Stops the background for good: the engine is closing. The pieces it finished stay. */
  stop(): void {
    this.#stopped = true;
    this.#rests = [];
    if (this.#timer) clearTimeout(this.#timer);
    this.#now?.stop.abort();
  }

  #later(): void {
    if (this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (this.#now && this.tools.busy?.()) this.#now.stop.abort();
      this.#pump();
    }, LOOK_MS);
    this.#timer.unref();
  }

  #pump(): void {
    const rest = this.#rests[0];
    if (this.#stopped || !rest) return;
    if (this.#now) return this.#later();
    // The cut being studied starts this again when it ends.
    if (this.#waited > 0) return;
    if (this.tools.busy?.()) return this.#later();
    const piece = rest.pieces[0];
    if (piece === undefined) {
      this.#rests.shift();
      this.#filled.add(rest.key);
      return this.#pump();
    }
    const stop = new AbortController();
    const done = this.#run(rest.pair, piece * PIECE, (piece + 1) * PIECE, stop.signal).then(
      () => void rest.pieces.shift(),
      (error: unknown) => {
        if (stop.signal.aborted) return;
        // Not worth trying piece after piece: the next cut studies what it needs and says what is wrong.
        this.#rests.shift();
        this.tools.warn?.(`Studying the rest of ${path.basename(rest.pair.video)} stopped: ${error instanceof Error ? error.message : String(error)}`);
      },
    );
    this.#now = {
      video: rest.pair.video,
      piece,
      stop,
      done: done.finally(() => {
        this.#now = null;
        this.#pump();
      }),
    };
    this.#later();
  }

  async #run(pair: Pair, from: number, to: number, signal?: AbortSignal): Promise<void> {
    const { cacheDir, ffmpeg, ffprobe } = this.tools;
    const scratch = await mkdtemp(path.join(cacheDir, "who-said-"));
    try {
      const request = { only: "study", picture: { video: pair.video, regions: pair.regions, from, to }, voice: { audio: pair.audio }, offset: pair.offset, params: {}, cache: moduleCache(cacheDir), models: modelsDir(cacheDir), scratch, tools: { ffmpeg, ffprobe } };
      await runModule(request, {}, whoSaidTimeout(to - from), { signal, low: !!signal });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
}

const moduleCache = (cacheDir: string): string => path.join(cacheDir, "prep", "_modules", `who-said@${VERSION}`);

/** The pieces with words in them outside `from`..`to` (seconds of the picture): the ones after it first, where the next cut most often is. */
function restOf(words: { start: number; end: number }[], offset: number, from: number, to: number): number[] {
  const [first, last] = [Math.floor(from / PIECE), Math.ceil(to / PIECE) - 1];
  const all = new Set(words.flatMap((w) => [Math.floor((w.start + offset) / PIECE), Math.floor((w.end + offset) / PIECE)]));
  const rest = [...all].filter((n) => n >= 0 && (n < first || n > last)).sort((a, b) => a - b);
  return [...rest.filter((n) => n > last), ...rest.filter((n) => n < first)];
}

/**
 * Finds who said each word of every scene of a recording with people that plays in `from`..`to` (seconds of the composition;
 * all of it when unsaid), and writes it as the voice recording's `who-said` track there. Refused (409) where no scene has
 * people and words. The composition's queue is held to read it and to write each answer, not while its picture is studied: an edit
 * meanwhile goes through, and the answer is the recording's own, so it stands whatever the edit moved.
 */
export async function whoSaidIn(io: CompositionFolders, name: string, span: { from?: number; to?: number }, opts: WhoSaidOptions, studies: Studies): Promise<WhoSaidAnswer> {
  const { tools } = studies;
  const detail = await io.one(name, () => io.read(name));
  const end = detail.seconds ?? Infinity;
  const from = Math.max(0, span.from ?? 0);
  const to = Math.min(end, span.to ?? end);
  if (!(to > from)) throw new CompositionError(400, "from must come before to, inside the composition.");
  const out: WhoSaidAnswer["scenes"] = [];
  for (const scene of placedLeaves(detail.shotsInOrder)) {
    const picture = scene.recording;
    if (!picture) continue;
    const a = Math.max(from, scene.start);
    const b = Math.min(to, scene.start + scene.seconds);
    if (!(b > a)) continue;
    const rate = scene.rate > 0 ? scene.rate : 1;
    // ponytail: a voice played faster or slower than its picture isn't one offset; such a scene is passed over.
    if (Math.abs(rate - 1) > 1e-6) continue;
    const window = { from: scene.head + (a - scene.start), to: scene.head + (b - scene.start) };
    const { recording: voice, toPicture } = voiceOf(detail, scene);
    const offset = toPicture(0);
    const [seen, heard] = await Promise.all([tracksOf(io, picture).catch(() => null), heardOf(io, voice).catch(() => null)]);
    const regions = seen?.tracks.find((t) => t.kind === "regions");
    const speaking = seen?.tracks.find((t) => t.kind === "segments" && t.made?.capability === "speaking");
    const words = heard?.tracks.find((t) => t.kind === "words");
    const speakers = heard?.tracks.find((t) => t.kind === "segments" && t.made?.capability === "speakers");
    if (!regions || words?.kind !== "words" || !words.transcript.words.length) continue;
    const meta = (rec: string) => path.join(io.refRoots.library(), rec.split("/")[0]!, META);
    const video = await fileOf(io, picture);
    const pair: Pair = { video, regions: path.join(meta(picture), regions.file), audio: await fileOf(io, voice), offset: r3(offset) };
    const said = words.transcript.words.filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end));
    // The slow half first. Where nobody says a word there is nothing to study for.
    if (said.some((w) => w.end > window.from - offset && w.start < window.to - offset)) {
      await studies.study(pair, window.from, window.to);
      if (speakers) await studies.fill(pair, restOf(said, offset, window.from, window.to));
    }
    const scratch = await mkdtemp(path.join(tools.cacheDir, "who-said-"));
    try {
      await writeFile(path.join(scratch, "words.json"), JSON.stringify(words.transcript.words.map((w) => ({ id: w.id, text: w.text, start: w.start, end: w.end }))));
      await writeFile(path.join(scratch, "speakers.json"), JSON.stringify(speakers?.kind === "segments" ? speakers.segments.map((s) => ({ label: s.label, start: s.start, end: s.end })) : []));
      const answer = path.join(scratch, "out.json");
      const request = {
        picture: {
          video,
          regions: pair.regions,
          ...(speaking ? { speaking: path.join(meta(picture), speaking.file) } : {}),
          from: window.from,
          to: window.to,
        },
        voice: { audio: pair.audio, words: path.join(scratch, "words.json"), speakers: path.join(scratch, "speakers.json") },
        offset,
        params: { ...opts },
        out: answer,
        facesOut: path.join(scratch, "faces.jsonl"),
        cache: moduleCache(tools.cacheDir),
        models: modelsDir(tools.cacheDir),
        scratch: path.join(scratch, "work"),
        tools: { ffmpeg: tools.ffmpeg, ffprobe: tools.ffprobe, agent: tools.agent },
      };
      await mkdir(request.scratch, { recursive: true });
      await tools.needsVoices?.();
      const notes = await studies.answer(() => runModule(request, tools.agentEnv ?? {}, whoSaidTimeout(window.to - window.from)));
      const made = JSON.parse(await readFile(answer, "utf8")) as { segments: Segment[]; words: { confidence: number }[] };
      const voiceWindow = { from: window.from - offset, to: window.to - offset };
      const labels = [...new Set(made.segments.map((s) => s.label))].sort();
      // The faces it found, kept as the picture's faces track (446): Plan shots and Follow speakers frame a person from their face.
      const found = await readFile(request.facesOut, "utf8").catch(() => null);
      await io.one(name, async () => {
        await writeSegments(io, voice, { id: WHO_SAID_TRACK, labels, module: "who-said", implementation: "HomeStudio who-said (Light-ASD, TitaNet, the agent)", version: VERSION }, voiceWindow, made.segments, { picture, offset: r3(offset), ...opts });
        if (found && regions.kind === "regions") {
          const { fps, width, height } = regions.data;
          const rows = found
            .split("\n")
            .filter((l) => l.startsWith("{"))
            .map((l) => JSON.parse(l) as { t: number; faces?: Record<string, number[]> })
            .map((l) => ({ frame: Math.round(l.t * fps), regions: Object.fromEntries(Object.entries(l.faces ?? {}).map(([p, b]) => [p, b.slice(0, 4).map((v) => Math.round(v * 10) / 10)])) }))
            .filter((r) => Object.keys(r.regions).length > 0);
          await writeRegions(io, picture, { id: FACES_TRACK, labels: [], module: "who-said", implementation: "HomeStudio who-said (Apple Vision faces)", version: VERSION, fps, sampleFps: FACE_FPS, width, height }, window, rows, { sampleFps: FACE_FPS });
        }
      });
      const people: Record<string, number> = {};
      for (const s of made.segments) people[s.label] = (people[s.label] ?? 0) + 1;
      out.push({ slot: scene.slot, voice, picture, words: made.segments.length, people, unsure: made.segments.filter((s) => Number(s.attrs?.confidence) < 0.75).length, notes });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
  if (out.length === 0) throw new CompositionError(409, `Nobody to hear in "${name}" there: no scene in ${r3(from)}–${r3(to)} s has a people track and words. Prep the recording's people and words first.`);
  return { scenes: out };
}
