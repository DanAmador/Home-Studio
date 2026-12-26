import { spawn } from "node:child_process";
import { mkdir, open, readFile, rm } from "node:fs/promises";
import path from "node:path";
import type { Writable } from "node:stream";
import { isPlainWav, wavFormat, wavSamples } from "@homestudio/prep-modules/wav.mjs";
import sharp from "sharp";
import { stopTree } from "../processes";
import { execTimed, TimedOut } from "./run";
import { replaceFile } from "../replace-file";

/**
 * The media module (leans-on-packages 451): every ffmpeg call the engine makes goes through here, each with an argument
 * list and no shell, no window on Windows, a time limit and a stop that ends the whole program. The functions:
 * `sound` (samples in memory), `still` (one picture by time), `loudness` (how loud a file is), `encode` (any cut,
 * filter or encode, from a file or a pipe). `findMedia` (where.ts) says which ffmpeg; `execTimed` (run.ts) is the
 * runner for output read whole; stopTree (../processes.ts) stops a tree.
 */
export { execTimed, TimedOut } from "./run";
export { ffprobeOf, findMedia, hostMedia, installedBrowser, type MediaTools } from "./where";

/** A media call that failed or ran out of time, with what ffmpeg said last, in words. */
export class MediaError extends Error {
  constructor(message: string, readonly timedOut = false) {
    super(message);
  }
}

/** The time a cut or encode gets by default: 5 minutes plus three times the input's length, or half an hour when it isn't known. */
export const encodeTimeout = (seconds?: number | null): number => (seconds == null ? 30 * 60_000 : 5 * 60_000 + seconds * 3000);

/** The last `bytes` of a text: what ffmpeg printed last, which says why it failed. */
const tail = (text: string, bytes = 4096) => (text.length > bytes ? text.slice(-bytes) : text).trim();

export interface EncodeOptions {
  /** How long it may run, ms (`encodeTimeout` of the input's length is the usual). */
  timeoutMs: number;
  signal?: AbortSignal;
  /** Fed through stdin as it runs (the filmer's frames): `feed` writes to it and ends it. */
  feed?: (stdin: Writable) => Promise<void> | void;
}

/**
 * Runs ffmpeg with `args` (after `-nostdin -hide_banner`, unless it is fed through stdin) and answers what it printed
 * on stderr, which holds the numbers a filter prints (loudness, SSIM). Rejects with MediaError on a failure, the time
 * limit or a stop, each said with ffmpeg's last words; the program is stopped with everything it started.
 */
export function encode(ffmpeg: string, args: string[], o: EncodeOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, [...(o.feed ? [] : ["-nostdin"]), "-hide_banner", ...args], { stdio: [o.feed ? "pipe" : "ignore", "ignore", "pipe"], windowsHide: true });
    let err = "";
    let why: string | null = null;
    const stop = (reason: string) => {
      why ??= reason;
      stopTree(child);
    };
    const timer = setTimeout(() => stop(`ffmpeg didn't finish in ${Math.round(o.timeoutMs / 1000)} s`), o.timeoutMs);
    const abort = () => stop("Cancelled.");
    if (o.signal?.aborted) abort();
    o.signal?.addEventListener("abort", abort, { once: true });
    child.stderr!.on("data", (chunk: Buffer) => {
      err += chunk.toString("utf8");
      if (err.length > 1 << 22) err = err.slice(-(1 << 21));
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", abort);
      reject(new MediaError(`ffmpeg couldn't start: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", abort);
      if (why) reject(new MediaError(why === "Cancelled." ? why : `${why}: ${tail(err).split("\n").slice(-2).join(" ")}`.replace(/: $/, ""), why !== "Cancelled."));
      else if (code !== 0) reject(new MediaError(tail(err) || `ffmpeg ended with code ${code}`));
      else resolve(err);
    });
    if (o.feed) {
      child.stdin!.on("error", () => undefined);
      Promise.resolve(o.feed(child.stdin!)).catch((error) => stop(`feeding ffmpeg failed: ${error instanceof Error ? error.message : String(error)}`));
    }
  });
}

/**
 * One picture from a file at `at` seconds, seeking by time in every container (an mp4 and a .mov alike), to `out` (its
 * extension says JPEG or PNG), written through a part file so a reader never sees half of it. `filter` is ffmpeg's
 * -vf (a crop, a scale), `quality` its -q:v for a JPEG. 30 s unless said.
 */
export async function still(ffmpeg: string, file: string, at: number | null, out: string, o: { filter?: string; quality?: number; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<string> {
  await mkdir(path.dirname(out), { recursive: true });
  const part = `${out}.${process.pid}.part${path.extname(out)}`;
  try {
    await encode(ffmpeg, ["-v", "error", "-y", ...(at === null ? [] : ["-ss", at.toFixed(3)]), "-i", file, "-frames:v", "1", ...(o.filter ? ["-vf", o.filter] : []), ...(o.quality !== undefined ? ["-q:v", String(o.quality)] : []), part], { timeoutMs: o.timeoutMs ?? 30_000, signal: o.signal });
    await replaceFile(part, out);
    return out;
  } finally {
    await rm(part, { force: true });
  }
}

/**
 * A picture file cut, resized and written as JPEG (or PNG, by `out`'s extension) in-process, through a part file. `crop` is
 * [x, y, width, height]; then either `size` (exactly that, Lanczos) or `within` (shrunk to fit a square of that side, never
 * enlarged). `quality` is the JPEG's, 1-100. `input` may be a Buffer. Sharp, not ffmpeg: only a video frame needs ffmpeg.
 */
export async function picture(input: string | Buffer, out: string, o: { crop?: [number, number, number, number]; size?: { width: number; height: number }; within?: number; quality?: number } = {}): Promise<string> {
  await mkdir(path.dirname(out), { recursive: true });
  const part = `${out}.${process.pid}.part${path.extname(out)}`;
  try {
    let image = sharp(input, { failOn: "error" }).rotate();
    if (o.crop) image = image.extract({ left: o.crop[0], top: o.crop[1], width: o.crop[2], height: o.crop[3] });
    if (o.size) image = image.resize(o.size.width, o.size.height, { fit: "fill", kernel: "lanczos3" });
    else if (o.within) image = image.resize(o.within, o.within, { fit: "inside", withoutEnlargement: true });
    await (/\.png$/i.test(out) ? image.png() : image.jpeg({ quality: o.quality ?? 92, mozjpeg: true })).toFile(part);
    await replaceFile(part, out);
    return out;
  } finally {
    await rm(part, { force: true });
  }
}

/** The pixel size of a picture file, from its header; null when it isn't one sharp reads. */
export async function pictureSize(file: string): Promise<{ width: number; height: number } | null> {
  try {
    const { width, height, orientation } = await sharp(file).metadata();
    if (!width || !height) return null;
    return orientation && orientation >= 5 ? { width: height, height: width } : { width, height };
  } catch {
    return null;
  }
}

/** How loud a file is: its integrated loudness (LUFS), its true peak (dBTP) and its sound stream's line, or null when it has no sound. */
export async function loudness(ffmpeg: string, file: string, o: { timeoutMs: number; signal?: AbortSignal }): Promise<{ lufs: number; peak: number; stream: string } | null> {
  let said: string;
  try {
    said = await encode(ffmpeg, ["-nostats", "-i", file, "-map", "0:a:0?", "-af", "loudnorm=print_format=json", "-f", "null", "-"], o);
  } catch (error) {
    if (error instanceof MediaError && /does not contain any stream/.test(error.message)) return null;
    throw error;
  }
  const stream = /Stream #0:\d+.*Audio:.*/.exec(said)?.[0];
  if (!stream) return null;
  const json = said.slice(said.lastIndexOf("{"), said.lastIndexOf("}") + 1);
  const heard = JSON.parse(json) as { input_i: string; input_tp: string };
  return { lufs: Number(heard.input_i), peak: Number(heard.input_tp), stream };
}

/** A decode of a file whose length isn't known gets half an hour; the library hands one it knows 5 min and the file's own length. */
const SOUND_TIMEOUT_MS = 30 * 60_000;

/** ffmpeg's filters that play a sound `tempo` times as fast with its pitch kept: none at 1, one step per halving since one goes no slower than 0.5. */
function atempo(tempo: number): string[] {
  const steps: string[] = [];
  for (; tempo < 0.5; tempo /= 0.5) steps.push("atempo=0.5");
  return tempo === 1 ? steps : [...steps, `atempo=${tempo}`];
}

/**
 * A sound file decoded to mono floats at `rate`, `from` seconds in for `length` seconds (all of it unless said). Sample 0 is the
 * file's own time 0: a camera's sound that starts after its picture (an AAC track 0.134 s late) is padded with silence up to
 * where it starts, so a moment of the sound sits at the picture's time. A sound-only file starts at 0 and decodes as it did.
 * Held whole in memory, up to 1 GiB (about 4.6 hours at 16 kHz). A 16-bit mono WAV already at `rate` (the prep's shared
 * 16 kHz sound, a piece the engine wrote) is read as it is, without ffmpeg. `tempo` plays it that many times as fast, its
 * pitch kept: `from` is still the file's seconds, `length` what comes out.
 */
export async function sound(ffmpeg: string, file: string, rate: number, from = 0, length?: number, timeoutMs = SOUND_TIMEOUT_MS, tempo = 1): Promise<Float32Array> {
  if (tempo === 1 && await isWavAt(file, rate)) return wavSamples(await readFile(file), rate, from, length);
  const args = ["-nostdin", "-v", "error", ...(from > 0 ? ["-ss", String(from)] : []), "-i", file, "-vn", "-ac", "1", "-ar", String(rate), "-af", ["aresample=async=1:first_pts=0", ...atempo(tempo)].join(","), ...(length !== undefined ? ["-t", String(length)] : []), "-f", "f32le", "-"];
  let stdout: Buffer;
  try {
    stdout = Buffer.from((await execTimed(ffmpeg, args, timeoutMs, { encoding: "buffer", maxBuffer: 1 << 30 })).stdout as Buffer);
  } catch (error) {
    if (error instanceof TimedOut) throw new MediaError(`ffmpeg didn't finish reading ${path.basename(file)} in ${Math.round(timeoutMs / 1000)} s.`, true);
    throw new MediaError(`ffmpeg couldn't read ${path.basename(file)}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
  }
  return new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.length / 4));
}

/** Whether a file is a 16-bit mono WAV at `rate`, from its first 64 KB. */
async function isWavAt(file: string, rate: number): Promise<boolean> {
  if (!/\.wav$/i.test(file)) return false;
  const fh = await open(file, "r").catch(() => null);
  if (!fh) return false;
  try {
    const head = Buffer.alloc(65536);
    const { bytesRead } = await fh.read(head, 0, head.length, 0);
    return isPlainWav(wavFormat(head.subarray(0, bytesRead), (await fh.stat()).size), rate);
  } finally {
    await fh.close();
  }
}

/** ffprobe's whole answer about a file as JSON, its format and streams (the library's `probeFile` reads it); for a `picture` its frame too, the only place a photo's turn is said. */
export const probeArgs = (file: string, picture = false): string[] => ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", ...(picture ? ["-show_frames", "-read_intervals", "%+#1"] : []), file];

/** A file's sound as a 16 kHz mono wav, sample 0 its own time 0 (a sound that starts after its picture is padded with silence up to where it starts), for the transcriber and the prep's sound readers. */
export const wav16kArgs = (input: string, out: string): string[] => ["-v", "error", "-y", "-i", input, "-vn", "-ac", "1", "-ar", "16000", "-af", "aresample=async=1:first_pts=0", "-f", "wav", out];

/**
 * AAC as every encode here writes it. The coder is named because ffmpeg 9.1's new default never returns from some mono sound
 * (a tone after silence, on Mac and Windows); twoloop was the default before it.
 */
export const AAC = ["-c:a", "aac", "-aac_coder", "twoloop"];

/** A recording's voice as mono aac at 96k, from `span` of it when given (seconds of the file). */
export const voiceAacArgs = (input: string, out: string, span?: { from: number; to: number } | null): string[] => ["-v", "error", "-y", ...(span ? ["-ss", String(span.from), "-t", String(span.to - span.from)] : []), "-i", input, "-vn", "-ac", "1", ...AAC, "-b:a", "96k", out];

/** `seconds` of a file's sound from `from`, as 48 kHz aac at 256k with its index up front (a stretch a composition plays). */
export const stretchAacArgs = (input: string, out: string, from: number, seconds: number): string[] => ["-v", "error", "-y", "-i", input, "-ss", String(from), "-t", String(seconds), "-vn", ...AAC, "-b:a", "256k", "-ar", "48000", "-movflags", "+faststart", out];
