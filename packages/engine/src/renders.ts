import { stopTree } from "./processes";
import { startHyperframes } from "./hyperframes-cli";
import { writeAtomic } from "./compositions/atomic";
import { madeByNow } from "./made-by";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Job, RenderJob, RenderQuality, RenderRange, RenderRecord, RenderRequest } from "@homestudio/contract/api";
import type { QueueRecord } from "./films";
import { HYPERFRAMES_CLI, hyperframesEnv } from "./compositions/check";
import { browserNeverRan, browserStartTimedOut, CHROME_RETRY_DELAYS, errorDetail, refuseBrowser, sleep, wakeBrowser } from "./render-browser";
import { type RangeDress, writeRangeRoot } from "./compositions/render-range";
import { SHOT_SEGMENT } from "./experiments";
import { MADE } from "./store";
import { RENDERER } from "./workers";
import { linksOut, missingRefs } from "./refs";
import { noRoom, writeFailure } from "./disk";
import { AAC, encode, encodeTimeout, execTimed, ffprobeOf, hostMedia, loudness, MediaError, probeArgs } from "./media";
import { replaceFile } from "./replace-file";
import { mapLimit } from "./map-limit";
import { type Notes, Remembered } from "./remembered";

/** Renders a composition's folder to an mp4. HomeStudio's is the HyperFrames CLI; tests give a fake. */
export interface Renderer {
  /** The HyperFrames version it renders with, for `render.json`. */
  readonly version: string;
  /** `entry`: the root file in the folder to render, `index.html` or a format's `index.<id>.html`. `outside`: it may play files kept outside the folder (footage on another drive). */
  render(folder: string, entry: string, output: string, quality: RenderQuality, onProgress: (percent: number, phase: string) => void, signal: AbortSignal, outside?: boolean): Promise<void>;
}

/** Renders a stills format (a carousel) into a folder of slides, beside a `stills.json`; tests give a fake. */
export interface StillsRenderer {
  /** The HyperFrames version that draws the slides, for `render.json`. */
  readonly version: string;
  /** `out`: the render's folder, made; the slides in it are `slide-01.jpg`… Answers them and their bytes. Throws what stops it, in words. */
  render(request: { composition: string; format: string; out: string; onProgress: (percent: number, phase: string) => void; signal: AbortSignal; range?: RenderRange | null }): Promise<{ files: string[]; bytes: number }>;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const PROGRESS = /(\d{1,3})%\s+(.+?)\s*$/;

/**
 * The files HyperFrames says it left out of the picture (`refs/…`, as written). It still ends well, with that picture black: a video, sound or
 * image kept outside the folder or in a private place it names, and anything else (a stylesheet's picture, a data script) only as not found.
 */
export function leftOutOf(said: string): string[] {
  const found = [
    /source is missing: it is outside the project folder.*?"src":"([^"]+)"/g,
    /references (refs\/.+?), which .*?it was left out of the render/g,
    /\[FileServer\] 404 Not Found: \/(refs\/[^\r\n]+)/g,
  ].flatMap((line) => [...said.matchAll(line)].map((m) => m[1]!));
  return [...new Set(found)];
}

/** A file's path from the text of a page. */
const decoded = (ref: string): string => {
  try {
    return decodeURIComponent(ref);
  } catch {
    return ref;
  }
};

/** What an export says that would play a file the video renderer may not read. The UI's `plainError` knows the two. */
const cantUse = (ref: string, why: string) => `The video renderer can't use ${decoded(ref)}: ${why}. Move it into HomeStudio's library, then export again.`;

/**
 * `hyperframes render`, the pinned CLI. It runs in its own process group, so cancelling stops its
 * Chrome workers too. Progress is its `NN%  <phase>` lines; a failure says its last lines. When the computer's own browser
 * won't run, it renders once more with the Chrome HyperFrames downloads.
 */
export function hyperframesRenderer(cli = HYPERFRAMES_CLI): Renderer {
  const attempt = (folder: string, entry: string, output: string, quality: RenderQuality, onProgress: (percent: number, phase: string) => void, signal: AbortSignal, outside: boolean) =>
    new Promise<void>((resolve, reject) => {
      // The owner's yes of 2026-12-25: a composition made here plays its footage from another drive, which HyperFrames calls trusting the
      // project (it keeps that in its own list, scripts included). Every other render is told to leave such files out, whatever that list says.
      const child = startHyperframes(["render", "-c", entry, "-o", output, "-q", quality, outside ? "--include-outside-files" : "--refuse-outside-files"], { cwd: folder, stdio: ["ignore", "pipe", "pipe"], env: hyperframesEnv() });
      let tail = "";
      const leftOut = new Set<string>();
      const read = (chunk: Buffer) => {
        const text = chunk.toString().replace(ANSI, "");
        tail = (tail + text).slice(-4000);
        for (const ref of leftOutOf(tail)) leftOut.add(ref);
        for (const line of text.split(/[\r\n]/)) {
          const m = PROGRESS.exec(line);
          if (m && line.includes("Downloading Chrome")) onProgress(0, `Downloading Chrome, ${m[1]}%`);
          else if (m) onProgress(Math.min(100, Number(m[1])), m[2]!);
        }
      };
      child.stdout.on("data", read);
      child.stderr.on("data", read);
      const stop = () => stopTree(child, { group: true, signal: "SIGTERM" });
      signal.addEventListener("abort", stop, { once: true });
      child.on("error", reject);
      child.on("exit", (code) => {
        signal.removeEventListener("abort", stop);
        if (signal.aborted) return reject(new Error("Cancelled."));
        // HyperFrames ends well with a black picture where it left footage out: that is no export. A file that isn't there at all isn't one it refused.
        const refused = [...leftOut].find((ref) => existsSync(path.join(folder, decoded(ref))));
        if (code === 0 && refused) reject(new Error(cantUse(refused, "it may not read the folder the file is kept in"), { cause: tail }));
        else if (code === 0) resolve();
        else reject(new Error(`hyperframes render ended with ${code}: ${tail.trim().split("\n").slice(-6).join("\n")}`, { cause: tail }));
      });
    });
  return {
    version: cli.split("@")[1] ?? cli,
    render: async (folder, entry, output, quality, onProgress, signal, outside = false) => {
      await wakeBrowser();
      if (signal.aborted) throw new Error("Cancelled.");
      await attempt(folder, entry, output, quality, onProgress, signal, outside);
    },
  };
}

/** Cuts `seconds` off the start of a render (a range's head, see `writeRangeRoot`), at the render's quality. */
export type HeadCutter = (input: string, output: string, seconds: number, quality: RenderQuality, signal: AbortSignal, length?: number) => Promise<void>;

/** Keeps only `pieces` (seconds of `input`, in order) of a render, joining them with a short audio fade at each cut, at the render's quality. */
export type PiecesCutter = (input: string, output: string, pieces: { from: number; to: number }[], quality: RenderQuality, signal: AbortSignal, length?: number) => Promise<void>;

/** Cross-fade duration at each piece's ends so joins have no click (549). */
const PIECE_FADE = 0.01;

/** HyperFrames' encoder at each quality, near enough: the cut is encoded again only from where the range starts. */
const CUT_CRF: Record<RenderQuality, string> = { draft: "23", looks: "16", delivery: "12" };

/** ffmpeg, seeking exactly to the range's start and encoding from there. */
export function ffmpegHeadCutter(ffmpeg: string): HeadCutter {
  return async (input, output, seconds, quality, signal, length) => {
    const args = ["-v", "error", "-y", "-ss", String(seconds), "-i", input, "-c:v", "libx264", "-crf", CUT_CRF[quality], "-preset", quality === "draft" ? "veryfast" : "medium", "-pix_fmt", "yuv420p", ...AAC, "-b:a", "192k", "-movflags", "+faststart", output];
    try {
      await encode(ffmpeg, args, { timeoutMs: encodeTimeout(length), signal });
    } catch (error) {
      if (!(error instanceof MediaError)) throw error;
      throw new Error(signal.aborted ? "Cancelled." : `ffmpeg couldn't cut the range's start: ${error.message}`);
    }
  };
}

/** Whether `input` has an audio stream; defaults to true if `ffprobe` can't run so ffmpeg itself reports any real failure. */
async function hasAudioStream(ffmpeg: string, input: string, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) throw new Error("Cancelled.");
  try {
    const { stdout } = await execTimed(ffprobeOf(ffmpeg), probeArgs(input), 30_000, { signal });
    const parsed = JSON.parse(String(stdout)) as { streams?: { codec_type?: string }[] };
    return (parsed.streams ?? []).some((s) => s.codec_type === "audio");
  } catch (error) {
    if (signal.aborted) throw new Error("Cancelled.");
    void error;
    return true;
  }
}

/** ffmpeg, trimming each kept piece (`trim`/`atrim` + `setpts`/`asetpts`, 0.01 s `afade` at each end) and joining them with `concat`. */
export function ffmpegPiecesCutter(ffmpeg: string): PiecesCutter {
  return async (input, output, pieces, quality, signal, length) => {
    if (pieces.length === 0) throw new Error("No pieces to cut.");
    const audio = await hasAudioStream(ffmpeg, input, signal);
    const fmt = (n: number) => String(Math.round(n * 10000) / 10000);
    const chains: string[] = [];
    const inputs: string[] = [];
    pieces.forEach((p, i) => {
      const dur = Math.max(0.001, p.to - p.from);
      const fade = Math.min(PIECE_FADE, dur / 2);
      const fadeOut = Math.max(0, dur - fade);
      chains.push(`[0:v]trim=start=${fmt(p.from)}:end=${fmt(p.to)},setpts=PTS-STARTPTS[v${i}]`);
      if (audio) {
        chains.push(`[0:a]atrim=start=${fmt(p.from)}:end=${fmt(p.to)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=${fmt(fade)},afade=t=out:st=${fmt(fadeOut)}:d=${fmt(fade)}[a${i}]`);
        inputs.push(`[v${i}][a${i}]`);
      } else {
        inputs.push(`[v${i}]`);
      }
    });
    chains.push(`${inputs.join("")}concat=n=${pieces.length}:v=1:a=${audio ? 1 : 0}[v]${audio ? "[a]" : ""}`);
    const args = [
      "-v", "error", "-y", "-i", input,
      "-filter_complex", chains.join(";"),
      "-map", "[v]",
      ...(audio ? ["-map", "[a]"] : []),
      "-c:v", "libx264", "-crf", CUT_CRF[quality], "-preset", quality === "draft" ? "veryfast" : "medium", "-pix_fmt", "yuv420p",
      ...(audio ? [...AAC, "-b:a", "192k"] : []),
      "-movflags", "+faststart",
      output,
    ];
    try {
      await encode(ffmpeg, args, { timeoutMs: encodeTimeout(length), signal });
    } catch (error) {
      if (!(error instanceof MediaError)) throw error;
      throw new Error(signal.aborted ? "Cancelled." : `ffmpeg couldn't cut the taken-out words: ${error.message}`);
    }
  };
}

/** Shrinks a finished render to `width`x`height`, in place, at the render's quality, its sound copied. */
export type Shrinker = (file: string, width: number, height: number, quality: RenderQuality, signal: AbortSignal, length?: number) => Promise<void>;

/** The short edge a video render is shrunk to unless its request asks for full size (520: the owner's disk; a 2160x3840 render is ~190 MB for 45 s). */
export const SHORT_EDGE = 1080;

/** The size a `width`x`height` render is shrunk to: its short edge SHORT_EDGE, its shape kept, even sides; null for one no bigger than that. */
export function shrunkSize(width: number, height: number): { width: number; height: number } | null {
  const short = Math.min(width, height);
  if (!(short > SHORT_EDGE)) return null;
  const side = (n: number) => Math.round((n * SHORT_EDGE) / short / 2) * 2;
  return { width: side(width), height: side(height) };
}

/** ffmpeg, scaling with lanczos into `<file>.small.mp4` and then over the file. HyperFrames' `--resolution` only scales up, so the render is shrunk after. */
export function ffmpegShrinker(ffmpeg: string): Shrinker {
  return async (file, width, height, quality, signal, length) => {
    const out = `${file}.small.mp4`;
    const args = ["-v", "error", "-y", "-i", file, "-map", "0:v:0", "-map", "0:a?", "-vf", `scale=${width}:${height}:flags=lanczos`, "-c:v", "libx264", "-crf", CUT_CRF[quality], "-preset", quality === "draft" ? "veryfast" : "medium", "-pix_fmt", "yuv420p", "-c:a", "copy", "-movflags", "+faststart", out];
    try {
      await encode(ffmpeg, args, { timeoutMs: encodeTimeout(length), signal });
    } catch (error) {
      await rm(out, { force: true });
      if (!(error instanceof MediaError)) throw error;
      throw new Error(signal.aborted ? "Cancelled." : `ffmpeg couldn't shrink the render to ${width}x${height}: ${error.message}`);
    }
    await replaceFile(out, file);
  };
}

/** Sets a finished render's sound to `lufs` integrated, in place, picture untouched; a render with no sound is left. */
export type Normalizer = (file: string, lufs: number, signal: AbortSignal, say?: (phase: string) => void, length?: number) => Promise<void>;

/** The most gain loudness may add, dB: a bed recorded at -45 LUFS isn't brought up 31 dB into its own noise floor (ticket 325). */
export const MAX_GAIN_DB = 12;

/** The sample ceiling the limiter holds the gained sound to: a true peak reads up to about a dB over it, and the AAC encode adds about half a dB, so a delivered render stays under -1 dBTP. ffmpeg 9.1's encoder can add 2.7 dB, so what came out is measured and the ceiling lowered by what it is over. */
const PEAK_LIMIT = 0.7;
const MAX_PEAK_DB = -1;
/** The passes more it may take only to bring the peak under. */
const PEAK_PASSES = 2;
/** The most times the gain and limiter are run, each time by what the last landed short of the target (within `CLOSE_DB` is done). */
const PASSES = 4;
const CLOSE_DB = 0.3;
/** How far under the target the limiter alone may leave a render before a compressor goes in front of it. */
const SHORT_DB = 0.7;
const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * ffmpeg: `loudnorm` measures the integrated loudness (its first pass), then the sound gets that one gain to the target and
 * a look-ahead limiter under it, so the laughs keep their size against the talk and only the peaks above the ceiling are trimmed.
 * ponytail: `loudnorm`'s own second pass isn't used: where the gain would clip (a room recorder's laughs, +0.6 dBTP measured)
 * it compresses and overshoots the true-peak target. The limiter trims loudness too (a live stage mic's short landed 1.9 dB
 * under, two-new-shows 437), so the result is measured and gained again by what it is short, up to `PASSES` times in all, and
 * sound still short of it goes through a gentle compressor first.
 */
export function ffmpegLoudness(ffmpeg: string): Normalizer {
  const said = async <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => {
    try {
      return await work;
    } catch (error) {
      if (!(error instanceof MediaError)) throw error;
      throw new Error(signal.aborted ? "Cancelled." : `ffmpeg couldn't set the loudness: ${error.message.split("\n").slice(-4).join("\n")}`);
    }
  };
  const run = (args: string[], signal: AbortSignal, length?: number) => said(encode(ffmpeg, ["-nostats", "-y", ...args], { timeoutMs: encodeTimeout(length), signal }), signal);
  // The integrated loudness of a file's sound, and its sound stream's line (none: no sound).
  const measure = async (file: string, signal: AbortSignal, length?: number) => {
    const heard = await said(loudness(ffmpeg, file, { timeoutMs: encodeTimeout(length), signal }), signal);
    return { audio: heard ? [heard.stream] : null, input: heard ? heard.lufs : NaN, peak: heard ? heard.peak : NaN };
  };
  return async (file, lufs, signal, say, length) => {
    const { audio, input } = await measure(file, signal, length);
    // No sound, or only silence: nothing to bring up.
    if (!audio || !Number.isFinite(input)) return;
    const target = Math.min(lufs, input + MAX_GAIN_DB);
    if (target < lufs) say?.(`Setting the loudness: ${r1(input)} LUFS raised ${MAX_GAIN_DB} dB at most, to ${r1(target)}, not the ${lufs} asked`);
    const out = `${file}.loud.mp4`;
    const bitrate = `${Math.max(128, Number(/(\d+) kb\/s/.exec(audio[0]!)?.[1]) || 192)}k`;
    // The gain, then the limiter, after `front`; gained again by what it landed short, the step scaled by how much the last step moved it.
    let ceiling = PEAK_LIMIT;
    const passes = async (front: string) => {
      let gain = target - input;
      let before: [number, number] | null = null;
      let landed = NaN;
      let over = 0;
      for (let pass = 1; pass <= PASSES || (over > 0 && pass <= PASSES + PEAK_PASSES); pass++) {
        await run(["-i", file, "-map", "0:v?", "-map", "0:a:0", "-c:v", "copy", "-af", `${front}volume=${Math.round(gain * 100) / 100}dB,alimiter=limit=${ceiling.toFixed(4)}:attack=5:release=60:level=disabled`, "-ar", "48000", ...AAC, "-b:a", bitrate, "-movflags", "+faststart", out], signal, length);
        const now = await measure(out, signal, length);
        landed = now.input;
        if (!Number.isFinite(landed)) break;
        over = Math.max(0, now.peak - MAX_PEAK_DB);
        if (over > 0) ceiling *= 10 ** (-(over + 0.1) / 20);
        if (Math.abs(target - landed) <= CLOSE_DB) {
          if (over === 0) break;
          continue; // loud enough: only the peak is brought down
        }
        const slope = before ? Math.min(1, Math.max(0.2, (landed - before[1]) / (gain - before[0] || 1))) : 1;
        before = [gain, landed];
        gain = Math.min(target - input + MAX_GAIN_DB, gain + (target - landed) / slope);
      }
      return landed;
    };
    // Sound whose peaks stand far over its loudness (a live stage mic: 21 dB) lands short however far the limiter is pushed: a
    // gentle compressor from 2 dB over its loudness first brings it to the target (two-new-shows 437).
    if (target - (await passes("")) > SHORT_DB) await passes(`acompressor=threshold=${Math.min(1, Math.max(0.001, 10 ** ((input + 2) / 20))).toFixed(4)}:ratio=3:attack=1:release=50:knee=4,`);
    await replaceFile(out, file);
  };
}

/**
 * The lanes write one `jobs.json`: each lane saves its own live jobs, and the file gets all of them,
 * films, then renders, then preps. Ended jobs and flushes pass straight through.
 */
export function laneRecords(files: QueueRecord): { films: QueueRecord; renders: QueueRecord; preps: QueueRecord } {
  let films: Job[] = [];
  let renders: Job[] = [];
  let preps: Job[] = [];
  const save = () => files.saveJobs([...films, ...renders, ...preps]);
  const lane = (set: (jobs: Job[]) => void): QueueRecord => ({
    saveJobs: (jobs) => {
      set(jobs);
      save();
    },
    ended: (job) => files.ended(job),
    flush: () => files.flush?.() ?? Promise.resolve(),
  });
  return { films: lane((jobs) => (films = jobs)), renders: lane((jobs) => (renders = jobs)), preps: lane((jobs) => (preps = jobs)) };
}

/** The request can't be queued: `400` a bad label, `404` no such composition or job, `409` a job that can't be cancelled, `507` no room on the disk for it (696). */
export class RenderRequestError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 507,
    message: string,
  ) {
    super(message);
    this.name = "RenderRequestError";
  }
}

/** What the lane needs to know of a composition and the world around it when it renders. */
export interface RenderContext {
  /** The composition's folder, or null if there's no such composition. */
  folderOf(composition: string): string | null;
  /** What `render.json` records of the composition: its picture, length and shots. */
  describe(composition: string): Promise<Pick<RenderRecord, "width" | "height" | "seconds" | "shots">>;
  /** Writes a format's root in the composition's folder and answers its file and size (ADR 0003). The lane removes the file once the render ends. */
  formatRoot?(composition: string, format: string): Promise<{ entry: string; width: number; height: number }>;
  /** The picture size of a format that renders to slides, not a video (`kind: "stills"`); null for any other format. */
  stillsOf?(composition: string, format: string): Promise<{ width: number; height: number } | null>;
  /** Links what the composition refers to into its folder for the length of the render (ADR 0005); answers what takes the links out. `entry` is the root being rendered. */
  linkRefs?(composition: string, entry: string): Promise<() => Promise<void>>;
  /** Whether the composition, and each one it holds, was made here and not brought in: only then may a render play files from outside its folder. Asked once its files are linked. */
  madeHere?(composition: string): Promise<boolean>;
  /** Each producer's commit now, by id. */
  producerCommits(producers: string[]): Promise<Record<string, string | null>>;
  /** The composition's newest edit now (its edit log): the composition as it is rendered. */
  lastEdit(composition: string): Promise<string | null>;
  /** What its captions show (in `range`, the whole cut when null) that must never be posted, in plain words (427); null for none. */
  captionWarning?(composition: string, range: RenderRange | null): Promise<string | null>;
  /** The brand a range's look names, as its render dresses the range in it (514); without it a range with a look fails with that said. */
  rangeLook?(brand: string): Promise<RangeDress>;
}

export interface RenderLaneOptions {
  /** `<store>/renders`. */
  root: string;
  renderer: Renderer;
  /** Renders a stills format; without it a stills format fails with that said. */
  stills?: StillsRenderer;
  /** How long a render may run before it is stopped, in ms, from its video's seconds; `renderLimit` when unsaid. */
  limit?: (seconds: number) => number;
  /** Cuts a range's head off its render; ffmpeg's when unsaid. */
  cut?: HeadCutter;
  /** Keeps only the played pieces of a render when a range has `out` stretches; ffmpeg's when unsaid. */
  cutPieces?: PiecesCutter;
  /** Sets a video render's sound to its job's `loudness`; without it the render is left as the renderer mixed it. */
  normalize?: Normalizer;
  /** Shrinks a video render bigger than 1080p to a short edge of 1080 unless its job asks for `full`; without it the render is left at its size. */
  shrink?: Shrinker;
  context: RenderContext;
  emit: (job: RenderJob) => void;
  record?: QueueRecord;
  now?: () => Date;
  /** Null when the bytes fit on the disk under a folder, else the refusal in words (696); the disk's own free space (`noRoom`) when unsaid. */
  noRoom?: (dir: string, needed: number, what: string) => string | null;
  /** Delays (ms) before retrying when Chrome fails to start in time (W5); defaults to `CHROME_RETRY_DELAYS` (two retries). */
  retryDelays?: readonly number[];
}

/** Bits a render's video spends on each pixel of each frame, by quality: a rough H.264 rate, generous rather than tight (696). */
const BITS_PER_PIXEL: Record<RenderQuality, number> = { draft: 0.015, looks: 0.03, delivery: 0.07 };
/** Full copies of a render on the disk at once while it works: the renderer's, a range's cut, the shrink and the loudness pass (696). */
export const RENDER_COPIES = 4;

/** The bytes one finished render of `seconds` at `width`x`height` is expected to take, at 30 frames a second. */
export function renderBytes(seconds: number, width: number, height: number, quality: RenderQuality): number {
  return Math.ceil((Math.max(0, seconds) * Math.max(1, width) * Math.max(1, height) * 30 * BITS_PER_PIXEL[quality]) / 8);
}

/** What `count` renders of one composition need free while they run: each one's finished file, and the working copies of the one rendering. */
export const roomForRenders = (one: number, count: number): number => one * (Math.max(1, count) + RENDER_COPIES - 1);

const LIVE: ReadonlySet<string> = new Set(["queued", "rendering"]);
const KEPT_ENDED = 50;
/** Failed renders kept beyond the last KEPT_ENDED that ended, so a failed request can be tried again after the window has passed. */
export const KEPT_FAILED = 50;
const LABEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** The shortest range a render takes, in seconds. */
const MIN_RANGE = 0.1;
/** Integrated LUFS a render's sound is set to when its request doesn't say: what a phone plays well; a draft too, so a preview isn't heard quieter than its delivery. */
const SOCIAL_LUFS = -14;
/** How long a render may run before it is stopped, in ms: ten minutes and twenty for each second of video. */
export const renderLimit = (seconds: number): number => 10 * 60_000 + Math.max(0, seconds) * 20_000;

/** `work`, or the cancel, whichever comes first: Cancel during set-up ends the render at once, not when the step is done. */
const until = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((resolve, reject) => {
    const stop = () => reject(new Error("Cancelled."));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** `out` stretches clipped to `[from, to]`, sorted and merged. */
function clipOut(out: readonly { from: number; to: number }[], from: number, to: number): { from: number; to: number }[] {
  const sorted = out
    .map((o) => ({ from: Math.max(from, o.from), to: Math.min(to, o.to) }))
    .filter((o) => o.to > o.from + 1e-6)
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: { from: number; to: number }[] = [];
  for (const s of sorted) {
    const prev = merged.at(-1);
    if (prev && s.from <= prev.to + 1e-6) prev.to = Math.max(prev.to, s.to);
    else merged.push(s);
  }
  return merged;
}

/** Complement of `out` within `from..to` (extending to `to + tail` for an end card), shifted by `head - from` into render-file seconds. */
export function keptPieces(from: number, to: number, head: number, out: readonly { from: number; to: number }[], tail = 0): { from: number; to: number }[] {
  const shift = head - from;
  const clipped = clipOut(out, from, to);
  const pieces: { from: number; to: number }[] = [];
  let cursor = from;
  for (const o of clipped) {
    if (o.from > cursor + 1e-6) pieces.push({ from: r3(cursor + shift), to: r3(o.from + shift) });
    cursor = Math.max(cursor, o.to);
  }
  if (to + tail > cursor + 1e-6) pieces.push({ from: r3(cursor + shift), to: r3(to + tail + shift) });
  else if (tail > 0 && pieces.length > 0) pieces[pieces.length - 1]!.to = r3(to + tail + shift);
  return pieces;
}
const copy = <T>(job: T): T => structuredClone(job);
const pad = (n: number) => String(n).padStart(2, "0");
/** `20261005-121900`, in local time, like a default shot name. */
const stamp = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

/**
 * The renders lane (HomeStudio#9, #31): one render at a time on the renderer, beside the films lane.
 * A render goes into `renders/<composition>/<id>/` as `render.mp4` and `render.json`, and is never
 * overwritten: an id that's taken gets `-2`. A failed or cancelled render leaves no folder. A render
 * that was running when the engine stopped is rendered again first, into a new folder.
 */
export class RenderLane {
  private readonly jobs: RenderJob[] = [];
  private readonly waiting: RenderJob[] = [];
  private readonly ended: string[] = [];
  private current: { job: RenderJob; abort: AbortController } | null = null;
  private stopped = false;
  private readonly now: () => Date;
  private readonly record: QueueRecord;

  constructor(private readonly options: RenderLaneOptions) {
    this.now = options.now ?? (() => new Date());
    this.record = options.record ?? { saveJobs: () => undefined, ended: () => undefined };
  }

  /** Takes up what a previous engine left. A render it was running starts again first; its half-written folder goes. */
  async start(saved: { jobs: Job[]; ended: Job[] }): Promise<void> {
    for (const job of saved.ended) if (job.kind === "render") this.remember(copy(job));
    const again: RenderJob[] = [];
    for (const job of saved.jobs) {
      if (job.kind !== "render" || !LIVE.has(job.state) || this.find(job.id)) continue;
      const taken = copy(job);
      if (taken.state === "rendering") {
        if (taken.render) await rm(path.join(this.options.root, taken.composition, taken.format ?? "", taken.render), { recursive: true, force: true });
        Object.assign(taken, { state: "queued", render: null, progress: null, startedAt: null });
        again.unshift(taken);
      } else again.push(taken);
    }
    for (const job of again) {
      this.jobs.push(job);
      this.waiting.push(job);
    }
    this.persist();
    this.pump();
  }

  /**
   * Refuses (`507`) `count` renders of a composition the disk has no room for, with the room they need (696): asked before
   * they are queued, so a full disk is said at once and not by a render failing half way. A composition it can't read is
   * let through: `enqueue` and the render say what is wrong with it.
   */
  async checkRoom(composition: string, request: { range?: RenderRange | null; quality?: RenderQuality }, count = 1): Promise<void> {
    const described = await this.options.context.describe(composition).catch(() => null);
    if (!described) return;
    const range = request.range ?? null;
    const seconds = range ? Math.max(0, Math.min(range.to, described.seconds) - range.from) : described.seconds;
    const one = renderBytes(seconds, described.width, described.height, request.quality ?? "looks");
    const refused = (this.options.noRoom ?? noRoom)(this.options.root, roomForRenders(one, count), count > 1 ? `${count} renders of "${composition}"` : `a render of "${composition}"`);
    if (refused) throw new RenderRequestError(507, refused);
  }

  /** Queues one render of one format (null: the composition's `index.html` as it is). `retryOf` names the failed or cancelled job it renders again. */
  enqueue(request: Omit<RenderRequest, "formats" | "run" | "cut"> & { format?: string | null; batch?: string | null; retryOf?: string | null; run?: string | null; cut?: string | null }, homestudioCommit: string | null = null): RenderJob {
    if (!this.options.context.folderOf(request.composition)) throw new RenderRequestError(404, `No composition "${request.composition}".`);
    const label = request.label?.trim() || null;
    if (label !== null && !LABEL.test(label)) throw new RenderRequestError(400, `"${label}" can't end a render's name: use lowercase letters and digits with single dashes.`);
    const range = request.range ?? null;
    if (range && !(Number.isFinite(range.from) && Number.isFinite(range.to) && range.from >= 0 && range.to - range.from >= MIN_RANGE))
      throw new RenderRequestError(400, `A range to render goes from a second of the composition to a later one, ${MIN_RANGE} s or more on; ${range.from} to ${range.to} isn't one.`);
    if (range?.out?.some((o) => !(Number.isFinite(o.from) && Number.isFinite(o.to) && o.to > o.from)))
      throw new RenderRequestError(400, "Each stretch in a range's `out` must run from a second to a later one.");
    const job: RenderJob = {
      kind: "render",
      lane: "renders",
      id: randomUUID(),
      composition: request.composition,
      label,
      render: null,
      state: "queued",
      progress: null,
      error: null,
      quality: request.quality ?? "looks",
      format: request.format ?? null,
      range: range && { from: r3(range.from), to: r3(range.to), ...(range.out?.length ? { out: range.out.map((o) => ({ from: r3(o.from), to: r3(o.to) })) } : {}), ...(range.shifts && Object.keys(range.shifts).length ? { shifts: range.shifts } : {}), ...(range.sounds && Object.keys(range.sounds).length ? { sounds: range.sounds } : {}), ...(range.pictures && Object.keys(range.pictures).length ? { pictures: range.pictures } : {}), ...(range.look ? { look: range.look } : {}) },
      loudness: request.loudness === undefined ? SOCIAL_LUFS : request.loudness,
      ...(request.full ? { full: true } : {}),
      batch: request.batch ?? null,
      retryOf: request.retryOf ?? null,
      run: request.run ?? null,
      cut: request.cut ?? null,
      ...(request.cut && request.name ? { name: request.name } : {}),
      requestedBy: request.requestedBy ?? "agent",
      // What asked for it (352): the request's maker, kept into its render.json.
      madeBy: madeByNow(this.now()),
      worker: RENDERER,
      commits: { homestudio: homestudioCommit },
      enqueuedAt: this.now().toISOString(),
      startedAt: null,
      endedAt: null,
    };
    this.jobs.push(job);
    this.waiting.push(job);
    this.options.emit(copy(job));
    this.persist();
    const queued = copy(job);
    // Said while it waits (427), so it can be stopped before it renders; found again as it renders.
    void this.warn(job, job.range ?? null);
    this.pump();
    return queued;
  }

  /** Stops a waiting render at once, or a running one by stopping the renderer. Throws RenderRequestError `404` or `409` (ended). */
  cancel(id: string): RenderJob {
    const job = this.find(id);
    if (!job) throw new RenderRequestError(404, `No render job "${id}".`);
    if (!LIVE.has(job.state)) throw new RenderRequestError(409, `The render of "${job.composition}" has ended ${job.state}, so it can't be cancelled.`);
    if (this.current?.job === job) this.current.abort.abort();
    else {
      this.waiting.splice(this.waiting.indexOf(job), 1);
      this.end(job, "cancelled", {});
    }
    return copy(job);
  }

  /**
   * Makes a waiting render the next to run, behind the one running. Throws RenderRequestError `404` for a job it
   * doesn't have, `409` for one rendering or ended. One already next stays where it is.
   */
  runNext(id: string): RenderJob {
    const job = this.find(id);
    if (!job) throw new RenderRequestError(404, `No render job "${id}".`);
    if (this.current?.job === job) throw new RenderRequestError(409, `The render of "${job.composition}" is rendering now, so it can't be put next.`);
    if (!LIVE.has(job.state)) throw new RenderRequestError(409, `The render of "${job.composition}" has ended ${job.state}, so it can't be put next.`);
    const at = this.waiting.indexOf(job);
    if (at > 0) {
      this.waiting.splice(at, 1);
      this.waiting.unshift(job);
      this.change(job, {});
    }
    return copy(job);
  }

  /**
   * Renders a failed or cancelled job again: a new job of the same request (its composition, format, range, quality,
   * label and batch), queued behind the others. Throws RenderRequestError `404` for a job it doesn't have, `409` for
   * one that is waiting, rendering or done (a done one is rendered again from its render), or already retried and
   * still waiting or rendering. `format` is the one to render in when it isn't the job's own (a job made before formats).
   */
  retry(id: string, requestedBy: RenderRequest["requestedBy"] = "agent", homestudioCommit: string | null = null, format?: string | null): RenderJob {
    const job = this.find(id);
    if (!job) throw new RenderRequestError(404, `No render job "${id}".`);
    if (LIVE.has(job.state)) throw new RenderRequestError(409, `The render of "${job.composition}" is ${job.state === "queued" ? "waiting" : "rendering"}, so there is nothing to retry.`);
    if (job.state === "done") throw new RenderRequestError(409, `The render of "${job.composition}" finished, so there is nothing to retry: render it again.`);
    if (this.live().some((j) => j.retryOf === id)) throw new RenderRequestError(409, `The render of "${job.composition}" is already being tried again.`);
    return this.enqueue(
      { composition: job.composition, label: job.label ?? undefined, quality: job.quality, range: job.range ?? undefined, loudness: job.loudness, full: job.full, format: format === undefined ? job.format : format, batch: job.batch ?? null, retryOf: id, run: job.run ?? null, cut: job.cut ?? null, name: job.name, requestedBy },
      homestudioCommit,
    );
  }

  /**
   * Deletes a finished render: its folder goes. Throws RenderRequestError
   * `404` for a render it doesn't have, or a name that isn't one folder's, and `409` for one still rendering.
   */
  async remove(composition: string, format: string | null, id: string): Promise<void> {
    const name = [composition, format, id].filter(Boolean).join("/");
    if (!SHOT_SEGMENT.test(composition) || (format !== null && !FORMAT_DIR.test(format)) || !SHOT_SEGMENT.test(id)) throw new RenderRequestError(404, `No render "${name}".`);
    if (this.live().some((j) => j.composition === composition && (j.format ?? null) === format && j.render === id)) throw new RenderRequestError(409, `The render "${name}" is still rendering: cancel it instead.`);
    const folder = path.join(this.options.root, composition, format ?? "", id);
    if (!existsSync(folder)) throw new RenderRequestError(404, `No render "${name}".`);
    await rm(folder, { recursive: true, force: true });
  }

  /** The render running now, if any. */
  running(): RenderJob | null {
    return this.current ? copy(this.current.job) : null;
  }

  /** The lane's live jobs, running first, and the renders that ended, newest first. */
  view(): { live: RenderJob[]; ended: RenderJob[] } {
    return { live: this.live().map(copy), ended: [...this.ended].reverse().map((id) => copy(this.find(id)!)) };
  }

  /** Starts nothing more; a running render is stopped. */
  stop(): void {
    this.stopped = true;
    this.current?.abort.abort();
  }

  private live(): RenderJob[] {
    return [...(this.current ? [this.current.job] : []), ...this.waiting];
  }

  private find(id: string): RenderJob | undefined {
    return this.jobs.find((j) => j.id === id);
  }

  private persist(): void {
    this.record.saveJobs(this.live().map(copy));
  }

  /** Its caption warning (427) on the job, as its captions are now; what it says, or null. A check that fails says nothing. */
  private async warn(job: RenderJob, range: RenderRange | null): Promise<string | null> {
    const warning = (await this.options.context.captionWarning?.(job.composition, range).catch(() => null)) ?? null;
    if (LIVE.has(job.state) && (job.warning ?? null) !== warning) this.change(job, { warning });
    return warning;
  }

  private change(job: RenderJob, patch: Partial<RenderJob>): void {
    Object.assign(job, patch);
    this.options.emit(copy(job));
    this.persist();
  }

  private pump(): void {
    if (this.stopped || this.current) return;
    const job = this.waiting.shift();
    if (!job) return;
    const abort = new AbortController();
    this.current = { job, abort };
    void this.run(job, abort.signal);
  }

  /** A free id under the composition's renders (of its format): the start time and label, then `-2`, `-3`. */
  private async freeId(dir: string, label: string | null, at: Date): Promise<string> {
    const base = [stamp(at), label].filter(Boolean).join("-");
    let id = base;
    for (let n = 2; existsSync(path.join(dir, id)); n++) id = `${base}-${n}`;
    return id;
  }

  /** One render, start to end. Never rejects. */
  private async run(job: RenderJob, signal: AbortSignal): Promise<void> {
    const { context, renderer, root } = this.options;
    const startedAt = this.now();
    let folder: string | null = null;
    let timedOut = false;
    let limitMs = 0;
    try {
      if (signal.aborted) throw new Error("Cancelled.");
      const source = context.folderOf(job.composition);
      if (!source) throw new Error(`The composition "${job.composition}" is gone.`);
      const dir = path.join(root, job.composition, job.format ?? "");
      const id = await this.freeId(dir, job.label, startedAt);
      folder = path.join(dir, id);
      await mkdir(folder, { recursive: true });
      this.change(job, { state: "rendering", render: id, startedAt: startedAt.toISOString(), progress: { percent: 0, phase: "Starting" } });
      await this.record.flush?.();

      // The composition's edit state as the render begins (712): an edit made while it renders is then an edit since, not one the render has.
      const editAtStart = await until(context.lastEdit(job.composition), signal);
      const described = await until(context.describe(job.composition), signal);
      let last = -1;
      // A range is held to the composition; one that is all of it is the whole cut, unless it has taken-out stretches (549), plays sounds (510) or pictures (511) of its own, or has a look (514).
      let range: RenderRange | null = job.range ?? null;
      if (range) {
        if (range.from >= described.seconds) throw new Error(`The range starts at ${range.from} s, after "${job.composition}" ends (${described.seconds} s).`);
        range = range.from <= 0 && range.to >= described.seconds && !range.out?.length && !range.sounds && !range.pictures && !range.look ? null : { ...range, to: Math.min(range.to, described.seconds) };
      }
      if (range) {
        const { from, to } = range;
        const dropped = range.out?.length ? clipOut(range.out, from, to).reduce((sum, o) => sum + (o.to - o.from), 0) : 0;
        // A look's end card plays after the range (514).
        Object.assign(described, { seconds: r3(Math.max(0, to - from - dropped) + (range.look?.endSeconds ?? 0)), shots: described.shots.filter((s) => s.start < to && s.start + s.seconds > from) });
      }
      // Room on the disk once more as it starts (696): a render that waited in the queue may find the disk filled meanwhile.
      if (!(job.format && (await context.stillsOf?.(job.composition, job.format)))) {
        const refused = (this.options.noRoom ?? noRoom)(root, roomForRenders(renderBytes(described.seconds, described.width, described.height, job.quality), 1), `a render of "${job.composition}"`);
        if (refused) throw new Error(refused);
      }
      const warning = await until(this.warn(job, range), signal);
      // A stills format renders to slides in the render's folder, its own way: nothing of a video's root or links; a range (a cut's, 349) is the caption groups in it.
      const stills = job.format ? await context.stillsOf?.(job.composition, job.format) : null;
      if (stills) {
        if (!this.options.stills) throw new Error("This engine can't render stills.");
        const made = await this.options.stills.render({
          composition: job.composition,
          format: job.format!,
          out: folder,
          range,
          onProgress: (percent, phase) => {
            if (percent === last || this.stopped) return;
            last = percent;
            this.change(job, { progress: { percent, phase } });
          },
          signal,
        });
        if (signal.aborted) throw new Error("Cancelled.");
        const producers = [...new Set(described.shots.map((s) => s.producer))];
        const record: RenderRecord = {
          version: 1,
          id,
          composition: job.composition,
          label: job.label,
          file: null,
          files: made.files,
          bytes: made.bytes,
          ...described,
          width: stills.width,
          height: stills.height,
          seconds: 0,
          quality: job.quality,
          format: job.format,
          range,
          batch: job.batch ?? null,
          ...(job.cut ? { cut: job.cut } : {}),
          ...(job.cut && job.name ? { name: job.name } : {}),
          run: job.run ?? null,
          ...(job.madeBy ? { madeBy: job.madeBy } : {}),
          ...(warning ? { warning } : {}),
          commits: { homestudio: job.commits.homestudio, edit: editAtStart, producers: await context.producerCommits(producers) },
          hyperframes: this.options.stills.version,
          startedAt: startedAt.toISOString(),
          renderSeconds: Math.round((this.now().getTime() - startedAt.getTime()) / 100) / 10,
        };
        await writeAtomic(path.join(folder, "render.json"), `${JSON.stringify(record, null, 2)}\n`);
        this.end(job, "done", { progress: { percent: 100, phase: "Done" } });
        return;
      }
      // A format renders its own root, generated from the cut; its picture is the format's.
      let entry = "index.html";
      if (job.format) {
        if (!context.formatRoot) throw new Error("This engine can't render formats.");
        const root = await context.formatRoot(job.composition, job.format);
        entry = root.entry;
        Object.assign(described, { width: root.width, height: root.height });
      }
      const output = path.join(folder, "render.mp4");
      let unlink: (() => Promise<void>) | null = null;
      // A range renders its own root, made from the one above; what it starts early is cut off after.
      let made: { files: string[]; head: number } = { files: [], head: 0 };
      const generated = entry;
      try {
        if (range) {
          const dress = range.look ? await context.rangeLook?.(range.look.brand) : undefined;
          const ranged = await writeRangeRoot(source, entry, range, dress);
          made = ranged;
          entry = ranged.entry;
          if (signal.aborted) throw new Error("Cancelled.");
        }
        const activeOut = range?.out?.length ? clipOut(range.out, range.from, range.to) : [];
        const pieces = activeOut.length ? keptPieces(range!.from, range!.to, made.head, activeOut, range?.look?.endSeconds ?? 0) : null;
        if (pieces && pieces.length === 0) throw new Error("Nothing left in the range after taking out its `out` stretches.");
        const needsCut = made.head > 0 || pieces !== null;
        if (signal.aborted) throw new Error("Cancelled.");
        let outside = false;
        const linking = context.linkRefs?.(job.composition, entry);
        if (linking) {
          try {
            unlink = await until(linking, signal);
          } catch (error) {
            // Cancelled while it linked: the links it makes are taken out when it ends.
            if (!unlink) void linking.then((undo) => undo(), () => undefined);
            throw error;
          }
          // Footage that isn't there (a drive unplugged) is named now, not by the renderer's own code halfway through.
          const gone = await missingRefs(source);
          if (gone.length) throw new Error(`Can't render "${job.composition}": ${gone.length === 1 ? "a recording it plays isn't" : `${gone.length} recordings it plays aren't`} there${gone.length > 8 ? ` (the first 8: ${gone.slice(0, 8).join(", ")})` : ` (${gone.join(", ")})`}. Plug the drive in or bring them back, then render again.`);
          const elsewhere = await linksOut(source);
          outside = elsewhere.length > 0 && ((await context.madeHere?.(job.composition)) ?? false);
          // Refused now: the renderer would leave it out and end well, with a black picture.
          if (elsewhere.length && !outside) throw new Error(cantUse(elsewhere[0]!, "it is on another drive, and this video was brought in from elsewhere"));
          if (signal.aborted) throw new Error("Cancelled.");
        }
        limitMs = (this.options.limit ?? renderLimit)(described.seconds);
        const timer = setTimeout(() => {
          timedOut = true;
          this.current?.abort.abort();
        }, limitMs);
        timer.unref();
        try {
          const delays = this.options.retryDelays ?? CHROME_RETRY_DELAYS;
          for (let attempt = 0; ; attempt++) {
            try {
              await renderer.render(
                source,
                entry,
                needsCut ? path.join(folder, "range.mp4") : output,
                job.quality,
                (percent, phase) => {
                  // Only whole steps, so a render doesn't announce every frame.
                  if (percent === last || this.stopped) return;
                  last = percent;
                  this.change(job, { progress: { percent, phase } });
                },
                signal,
                outside,
              );
              break;
            } catch (error) {
              const detail = errorDetail(error);
              if (signal.aborted || timedOut || attempt >= delays.length || !browserStartTimedOut(detail)) throw error;
              // On the last retry, drop a broken installed browser so HyperFrames can fall back to its own Chrome.
              if (attempt === delays.length - 1 && browserNeverRan(detail)) refuseBrowser();
              last = -1;
              this.change(job, { progress: { percent: 0, phase: `Waiting for Chrome, trying again (${attempt + 2}/${delays.length + 1})` } });
              await sleep(delays[attempt]!, signal);
            }
          }
        } finally {
          clearTimeout(timer);
        }
        if (needsCut && !signal.aborted) {
          if (pieces) {
            this.change(job, { progress: { percent: 99, phase: "Cutting taken-out words" } });
            await (this.options.cutPieces ?? ffmpegPiecesCutter(hostMedia().ffmpeg))(path.join(folder, "range.mp4"), output, pieces, job.quality, signal, described.seconds);
          } else {
            this.change(job, { progress: { percent: 99, phase: "Cutting the range's start" } });
            await (this.options.cut ?? ffmpegHeadCutter(hostMedia().ffmpeg))(path.join(folder, "range.mp4"), output, made.head, job.quality, signal, described.seconds);
          }
          await rm(path.join(folder, "range.mp4"), { force: true });
        }
        // ponytail: a range with a head is encoded twice (cut, then shrunk); folding the scale into the cut would save one encode.
        const smaller = job.full ? null : shrunkSize(described.width, described.height);
        if (smaller && this.options.shrink && !signal.aborted) {
          this.change(job, { progress: { percent: 99, phase: `Shrinking it to ${smaller.width}x${smaller.height}` } });
          await this.options.shrink(output, smaller.width, smaller.height, job.quality, signal, described.seconds);
          Object.assign(described, smaller);
        }
        if (job.loudness != null && this.options.normalize && !signal.aborted) {
          this.change(job, { progress: { percent: 99, phase: "Setting the loudness" } });
          await this.options.normalize(output, job.loudness, signal, (phase) => this.change(job, { progress: { percent: 99, phase } }), described.seconds);
        }
      } finally {
        await unlink?.().catch(() => undefined);
        // A format's root, and a range's, live only while it renders: left beside index.html, HyperFrames' lint finds two roots (multiple_root_compositions).
        for (const file of [...made.files, ...(generated !== "index.html" ? [generated] : [])]) await rm(path.join(source, file), { force: true });
        // The wound copies' folder too: one render runs at a time, so it holds only this render's.
        if (made.files.length > 1) await rm(path.join(source, MADE, "range"), { recursive: true, force: true });
      }
      if (signal.aborted) throw new Error("Cancelled.");

      const producers = [...new Set(described.shots.map((s) => s.producer))];
      const record: RenderRecord = {
        version: 1,
        id,
        composition: job.composition,
        label: job.label,
        file: "render.mp4",
        bytes: (await stat(output)).size,
        ...described,
        quality: job.quality,
        format: job.format,
        range,
        batch: job.batch ?? null,
        ...(job.full ? { full: true } : {}),
        run: job.run ?? null,
        ...(job.cut ? { cut: job.cut } : {}),
        ...(job.cut && job.name ? { name: job.name } : {}),
        ...(job.madeBy ? { madeBy: job.madeBy } : {}),
        ...(warning ? { warning } : {}),
        commits: { homestudio: job.commits.homestudio, edit: editAtStart, producers: await context.producerCommits(producers) },
        hyperframes: renderer.version,
        startedAt: startedAt.toISOString(),
        renderSeconds: Math.round((this.now().getTime() - startedAt.getTime()) / 100) / 10,
      };
      // Written once.
      await writeAtomic(path.join(folder, "render.json"), `${JSON.stringify(record, null, 2)}\n`);
      this.end(job, "done", { progress: { percent: 100, phase: "Done" } });
    } catch (error) {
      if (folder) await rm(folder, { recursive: true, force: true }).catch(() => undefined);
      if (this.stopped) return;
      if (timedOut) this.end(job, "failed", { render: null, error: `The render ran past its limit of ${Math.round(limitMs / 60000)} minutes and was stopped. Try a shorter range or a lower quality.` });
      else if (signal.aborted) this.end(job, "cancelled", { render: null });
      // A full disk said plainly (696), not as the errno of whichever write hit it.
      else this.end(job, "failed", { render: null, error: writeFailure(error) ?? (error instanceof Error ? error.message : String(error)) });
    } finally {
      if (this.current?.job === job) this.current = null;
      this.pump();
    }
  }

  private end(job: RenderJob, state: "done" | "failed" | "cancelled", patch: Partial<RenderJob>): void {
    if (this.current?.job === job) this.current = null;
    this.ended.push(job.id);
    this.change(job, { ...patch, state, endedAt: this.now().toISOString() });
    this.record.ended(copy(job));
    this.prune();
  }

  private remember(job: RenderJob): void {
    this.jobs.push(job);
    this.ended.push(job.id);
    this.prune();
  }

  /** The last KEPT_ENDED that ended, and beyond them the newest KEPT_FAILED failed ones. */
  private prune(): void {
    if (this.ended.length <= KEPT_ENDED) return;
    const outside = this.ended.slice(0, -KEPT_ENDED);
    const spared = new Set<string>();
    for (let i = outside.length - 1; i >= 0 && spared.size < KEPT_FAILED; i--) if (this.find(outside[i]!)?.state === "failed") spared.add(outside[i]!);
    for (const id of outside) {
      if (spared.has(id)) continue;
      this.ended.splice(this.ended.indexOf(id), 1);
      this.jobs.splice(this.jobs.findIndex((j) => j.id === id), 1);
    }
  }
}

/** A format's folder under a composition's renders: its id, `16x9`, or with a language once the composition speaks more than one (`16x9.es`, ADR 0008). */
export const FORMAT_DIR = /^\d+x\d+(\.[a-z]{2,3}(-[a-z0-9]{1,8})*)?$/;

/**
 * Every `render.json` of a composition, newest first: in a format's folder (`<format>/<id>/`), or, made
 * before formats, straight under the composition. A folder without one is a render still running, or one a crash left.
 */
export async function listRenders(root: string, composition: string): Promise<RenderRecord[]> {
  const dir = path.join(root, composition);
  if (!SHOT_SEGMENT.test(composition) || !existsSync(dir)) return [];
  const kept = remembered.get(dir) ?? remembered.set(dir, new Remembered()).get(dir)!;
  const folders: [string, string | null][] = [];
  for (const name of await readdir(dir)) {
    if (!FORMAT_DIR.test(name)) folders.push([path.join(dir, name), null]);
    else for (const id of await readdir(path.join(dir, name)).catch(() => [] as string[])) folders.push([path.join(dir, name, id), name]);
  }
  const records = (await mapLimit(folders, 4, ([folder, format]) => kept.get(folder, (notes) => readRender(folder, format, notes)))).filter((r) => r !== null);
  kept.only(new Set(folders.map(([folder]) => folder)));
  return records.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** Each render as read, by its composition's folder then its own, until its `render.json` changes. */
const remembered = new Map<string, Remembered<RenderRecord | null>>();

async function readRender(folder: string, format: string | null, notes: Notes): Promise<RenderRecord | null> {
  const file = path.join(folder, "render.json");
  await notes.file(file);
  try {
    const record = JSON.parse(await readFile(file, "utf8")) as RenderRecord;
    // One written by hand can leave facts out (a trailer's, 2026-12-18): it lists with what it has, and never takes the pages that read every render down with it.
    const startedAt = record.startedAt ?? (await stat(file)).mtime.toISOString();
    return { ...record, format: record.format ?? format, startedAt, shots: record.shots ?? [], bytes: record.bytes ?? 0, renderSeconds: record.renderSeconds ?? 0, commits: record.commits ?? { homestudio: null, producers: {} } };
  } catch {
    // No record: running, or half-written.
    return null;
  }
}
