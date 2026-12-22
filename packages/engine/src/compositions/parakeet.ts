import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, statSync } from "node:fs";
import { mkdir, open, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isPlainWav, wavBytes, wavFormat } from "../../../prep-modules/wav.mjs";
import { decode } from "./audio";
import type { Transcriber, WordGap } from "./transcript";
import { programFile } from "../program-root";
import { replaceFile } from "../replace-file";

/**
 * Parakeet TDT 0.6B v3 heard through sherpa-onnx-node directly (leans-on-packages 457): the same int8 files at the same
 * revision HyperFrames 0.8.106 pins, run by `packages/prep-modules/words.parakeet/hear.mjs` in a process of its own,
 * which hears sound of any length in windows of about a minute. On a 14-minute English set it gave HyperFrames' 2068
 * words with the same times (456), and a 17-minute one HyperFrames refuses (its timeout over 15 minutes) in 46 s.
 */
export const PARAKEET_MODEL = "parakeet-tdt-0.6b-v3";
export const PARAKEET_DIR = "parakeet-tdt-0.6b-v3-int8";
const REPO = "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8";
const REVISION = "2bda32ec70b097a55adaa07d9a7173915b43cc78";
export const parakeetUrl = (name: string) => `https://huggingface.co/${REPO}/resolve/${REVISION}/${name}`;
/** Each file's size and sha256, as pinned (about 670 MB in all). */
export const PARAKEET_FILES = [
  { name: "encoder.int8.onnx", bytes: 652184281, sha256: "acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247" },
  { name: "decoder.int8.onnx", bytes: 11845275, sha256: "179e50c43d1a9de79c8a24149a2f9bac6eb5981823f2a2ed88d655b24248db4e" },
  { name: "joiner.int8.onnx", bytes: 6355277, sha256: "3164c13fc2821009440d20fcb5fdc78bff28b4db2f8d0f0b329101719c0948b3" },
  { name: "tokens.txt", bytes: 93939, sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d" },
];
const HEAR = path.join(programFile("prepModules"), "words.parakeet", "hear.mjs");
const RATE = 16000;

async function sha256Of(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Fetches a file to `to`, through a part file of this process's own. */
export type Fetcher = (url: string, to: string, signal?: AbortSignal) => Promise<void>;
const fetchFile: Fetcher = async (url, to, signal) => {
  const response = await fetch(url, { redirect: "follow", signal });
  if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status}.`);
  await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream), createWriteStream(to));
};

/**
 * Parakeet's folder in the store's models folder, each file fetched from Hugging Face the first time it's missing or the
 * wrong size, and kept only when its sha256 is the pinned one. A file of the right size is trusted without hashing it again.
 */
export async function ensureParakeet(models: string, o: { signal?: AbortSignal; fetcher?: Fetcher } = {}): Promise<string> {
  const dir = path.join(models, PARAKEET_DIR);
  await mkdir(dir, { recursive: true });
  for (const file of PARAKEET_FILES) {
    const at = path.join(dir, file.name);
    if (statSync(at, { throwIfNoEntry: false })?.size === file.bytes) continue;
    const part = `${at}.${process.pid}-${randomUUID().slice(0, 8)}.part`;
    try {
      await (o.fetcher ?? fetchFile)(parakeetUrl(file.name), part, o.signal);
      const size = statSync(part, { throwIfNoEntry: false })?.size;
      if (size !== file.bytes || (await sha256Of(part)) !== file.sha256) throw new Error(`Parakeet's ${file.name} didn't match its pinned size and sha256 (${size} bytes), so it was thrown away: try again.`);
      await replaceFile(part, at);
    } finally {
      await rm(part, { force: true });
    }
  }
  return dir;
}

/** Runs hear.mjs on a WAV: its words, its progress passed on; a stop or the time limit ends it. A test passes its own. */
export type Hear = (input: { wav: string; model: string; ffmpeg?: string }, o: { signal?: AbortSignal; timeoutMs: number; progress?: (fraction: number) => void; gaps?: (gaps: WordGap[]) => void }) => Promise<{ text: string; start: number; end: number }[]>;

export const hearMjs: Hear = (input, o) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HEAR], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let words: { text: string; start: number; end: number }[] | null = null;
    let failed: string | null = null;
    let rest = "";
    let err = "";
    const stop = () => child.kill("SIGKILL");
    const timer = setTimeout(() => {
      failed = `Parakeet didn't finish in ${Math.round(o.timeoutMs / 60_000)} minutes.`;
      stop();
    }, o.timeoutMs);
    o.signal?.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      const lines = (rest + chunk.toString("utf8")).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const said = JSON.parse(line) as { progress?: number; words?: typeof words; gaps?: WordGap[]; failed?: string };
        if (typeof said.progress === "number") o.progress?.(said.progress);
        if (said.words) words = said.words;
        if (said.gaps) o.gaps?.(said.gaps);
        if (said.failed) failed = said.failed;
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      err = (err + chunk.toString("utf8")).slice(-2000);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", stop);
      if (o.signal?.aborted) reject(o.signal.reason ?? new Error("stopped"));
      else if (code === 0 && words) resolve(words);
      else reject(new Error(`Parakeet failed: ${failed ?? (err.trim().split("\n").at(-1) || `exit ${code}`)}`));
    });
    child.stdin.end(JSON.stringify(input));
  });

/**
 * The Transcriber for Parakeet: a 16 kHz mono WAV as it is, any other sound decoded once to one in a scratch folder
 * of its own under `scratchRoot` (removed after), heard whole by `hear` with the store's Parakeet. No pieces: the windows are hear.mjs's.
 */
export function sherpaParakeet(o: { models: string; scratchRoot: string; ffmpeg: string; hear?: Hear; fetcher?: Fetcher }): Transcriber {
  return async (audio, options) => {
    const signal = options?.signal;
    const model = await ensureParakeet(o.models, { signal, fetcher: o.fetcher });
    const dir = path.join(o.scratchRoot, randomUUID());
    await mkdir(dir, { recursive: true });
    try {
      // The prep's shared 16 kHz sound is handed over as it is; anything else is decoded to one first.
      const plain = await plainWavSeconds(audio);
      let wav = audio;
      let seconds = plain ?? 0;
      if (plain === null) {
        const samples = await decode(o.ffmpeg, audio, RATE);
        signal?.throwIfAborted();
        wav = path.join(dir, "sound.wav");
        await writeFile(wav, wavBytes(samples, RATE));
        seconds = samples.length / RATE;
      }
      let gaps: WordGap[] | undefined;
      const words = await (o.hear ?? hearMjs)({ wav, model, ffmpeg: o.ffmpeg }, { signal, timeoutMs: Math.max(30 * 60_000, seconds * 2000), progress: options?.progress, gaps: (g) => (gaps = g) });
      return { model: PARAKEET_MODEL, words, ...(gaps ? { gaps } : {}) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

/** A 16 kHz 16-bit mono WAV's length in seconds, from its first 64 KB; null for anything else. */
async function plainWavSeconds(file: string): Promise<number | null> {
  if (!/\.wav$/i.test(file)) return null;
  const fh = await open(file, "r").catch(() => null);
  if (!fh) return null;
  try {
    const head = Buffer.alloc(65536);
    const { bytesRead } = await fh.read(head, 0, head.length, 0);
    const format = wavFormat(head.subarray(0, bytesRead), (await fh.stat()).size);
    return format && isPlainWav(format, RATE) ? (format.end - format.data) / 2 / RATE : null;
  } finally {
    await fh.close();
  }
}
