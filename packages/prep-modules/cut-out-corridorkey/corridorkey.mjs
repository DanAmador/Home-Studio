// Helpers for cut-out.corridorkey (ticket 806): validates a user-installed CorridorKey 2.0 folder,
// builds CorridorKey CLI invocations, probes alpha-bearing videos (ProRes 4444, RGBA, VP9 alpha),
// and converts them into the standard VP9 alpha WebM sidecar. HomeStudio never downloads or bundles CorridorKey.
import { execFile, spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const CORRIDORKEY_ENV = "CORRIDORKEY_DIR";
export const CORRIDORKEY_ENTRY = "infer.py";

const ALPHA_PIX_FMT_RE = /^(yuva|rgba|bgra|argb|abgr|gbrap|ayuv|ya\d)/i;
const VIDEO_EXT_RANK = new Map([
  [".mov", 0],
  [".mkv", 1],
  [".webm", 2],
  [".mp4", 3],
]);

/** Whether an ffmpeg pixel format carries an alpha channel (e.g. ProRes 4444's yuva444p10le). */
export function isAlphaPixelFormat(pixFmt) {
  return typeof pixFmt === "string" && ALPHA_PIX_FMT_RE.test(pixFmt.trim());
}

/** Validates that a user-supplied CorridorKey 2.0 folder exists and holds its infer.py entrypoint. */
export function inspectCorridorKeyDir(rawDir) {
  const dir = typeof rawDir === "string" ? rawDir.trim() : "";
  if (!dir) {
    return {
      ok: false,
      detail: `needs ${CORRIDORKEY_ENV} to point at your CorridorKey 2.0 folder`,
    };
  }
  const resolved = path.resolve(dir);
  let stats;
  try {
    stats = statSync(resolved);
  } catch {
    return {
      ok: false,
      detail: `${CORRIDORKEY_ENV} points to "${resolved}", which does not exist`,
    };
  }
  if (!stats.isDirectory()) {
    return {
      ok: false,
      detail: `${CORRIDORKEY_ENV} points to "${resolved}", which is not a folder`,
    };
  }
  const entryScript = path.join(resolved, CORRIDORKEY_ENTRY);
  if (!existsSync(entryScript)) {
    return {
      ok: false,
      detail: `${CORRIDORKEY_ENV} ("${resolved}") does not contain ${CORRIDORKEY_ENTRY}; install CorridorKey 2.0 yourself and point ${CORRIDORKEY_ENV} at its folder`,
    };
  }
  return { ok: true, dir: resolved, entryScript };
}

/** Picks the Python binary for a CorridorKey folder: explicit override, its local venv, or PATH. */
export function findPython(corridorKeyDir, explicitPython, platform = process.platform) {
  if (typeof explicitPython === "string" && explicitPython.trim()) return explicitPython.trim();
  const candidates =
    platform === "win32"
      ? [
          path.join(corridorKeyDir, "venv", "Scripts", "python.exe"),
          path.join(corridorKeyDir, ".venv", "Scripts", "python.exe"),
        ]
      : [
          path.join(corridorKeyDir, "venv", "bin", "python"),
          path.join(corridorKeyDir, "venv", "bin", "python3"),
          path.join(corridorKeyDir, ".venv", "bin", "python"),
          path.join(corridorKeyDir, ".venv", "bin", "python3"),
        ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return platform === "win32" ? "python" : "python3";
}

/** Resolves and validates the chosen stretch [from, to] against the recording's total duration. */
export function resolveStretch(from, to, totalSeconds) {
  const start = typeof from === "number" && Number.isFinite(from) ? from : 0;
  if (start < 0) return { error: `Invalid stretch: 'from' (${start} s) cannot be negative.` };
  if (typeof to === "number" && Number.isFinite(to)) {
    if (to <= start) return { error: `Invalid stretch: 'to' (${to} s) must be greater than 'from' (${start} s).` };
  }
  if (typeof totalSeconds === "number" && Number.isFinite(totalSeconds) && totalSeconds > 0) {
    if (start >= totalSeconds) {
      return { error: `Invalid stretch: 'from' (${start} s) is past the end of the recording (${totalSeconds.toFixed(2)} s).` };
    }
    const end = typeof to === "number" && Number.isFinite(to) ? Math.min(to, totalSeconds) : totalSeconds;
    return { from: start, duration: Math.max(0, end - start) };
  }
  const duration = typeof to === "number" && Number.isFinite(to) ? to - start : null;
  return { from: start, duration };
}

/** Probes the primary video stream of a file and reports whether it carries an alpha channel. */
export async function probeVideoStream(ffprobe, file) {
  const { stdout } = await execFileAsync(
    ffprobe,
    [
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "format=duration:stream=codec_name,pix_fmt,width,height:stream_tags=alpha_mode",
      "-of", "json",
      file,
    ],
    { maxBuffer: 1 << 20 },
  );
  const parsed = JSON.parse(stdout);
  const stream = parsed.streams?.[0];
  if (!stream) {
    return { codec: null, pixFmt: null, width: null, height: null, duration: null, hasAlpha: false };
  }
  const durationNum = Number(parsed.format?.duration);
  const pixFmt = typeof stream.pix_fmt === "string" ? stream.pix_fmt : null;
  const alphaMode = stream.tags?.alpha_mode === "1";
  return {
    codec: typeof stream.codec_name === "string" ? stream.codec_name : null,
    pixFmt,
    width: typeof stream.width === "number" ? stream.width : null,
    height: typeof stream.height === "number" ? stream.height : null,
    duration: Number.isFinite(durationNum) && durationNum > 0 ? durationNum : null,
    hasAlpha: isAlphaPixelFormat(pixFmt) || alphaMode,
  };
}

/** Builds CorridorKey 2.0 CLI arguments for infer.py. */
export function buildCorridorKeyArgs({ entryScript, input, outputDir, extraArgs = [] }) {
  return [entryScript, "--input", input, "--output_dir", outputDir, ...extraArgs];
}

/** Builds ffmpeg arguments to convert a see-through video (e.g. ProRes 4444) into the standard VP9 alpha WebM. */
export function buildAlphaToWebmArgs({ input, output, from = 0, duration = null, crf = 28, codec = null }) {
  const args = ["-nostdin", "-hide_banner", "-loglevel", "error", "-progress", "pipe:1", "-nostats", "-y"];
  if (from > 0) args.push("-ss", String(from));
  // WebM VP9 alpha requires libvpx-vp9 explicitly as the input decoder so ffmpeg preserves the alpha plane.
  if (codec === "vp9") args.push("-c:v", "libvpx-vp9");
  args.push("-i", input);
  if (duration !== null && duration > 0) args.push("-t", String(duration));
  args.push(
    "-map", "0:v:0",
    "-an", "-sn", "-dn",
    "-vf", "format=yuva420p",
    "-c:v", "libvpx-vp9",
    "-pix_fmt", "yuva420p",
    "-b:v", "0",
    "-crf", String(crf),
    "-deadline", "realtime",
    "-cpu-used", "5",
    "-row-mt", "1",
    "-auto-alt-ref", "0",
    "-f", "webm",
    output,
  );
  return args;
}

/** Converts an alpha-bearing video (ProRes 4444, RGBA, VP9 alpha, etc.) into a VP9 alpha WebM. */
export async function convertAlphaToWebm({ ffmpeg, ffprobe, input, output, from = 0, duration = null, crf = 28, onProgress }) {
  const info = await probeVideoStream(ffprobe, input);
  if (!info.hasAlpha) {
    return {
      ok: false,
      error: `The video "${path.basename(input)}" has no see-through alpha channel (pixel format: ${info.pixFmt ?? "unknown"}). Provide a see-through video such as ProRes 4444.`,
    };
  }

  const args = buildAlphaToWebmArgs({ input, output, from, duration, crf, codec: info.codec });
  const targetSeconds = duration ?? info.duration ?? 0;

  const child = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"] });
  let tail = "";
  let last = 0;
  child.stderr.on("data", (chunk) => {
    tail = `${tail}${chunk}`.slice(-2000);
  });
  child.stdout.on("data", (chunk) => {
    if (!onProgress || targetSeconds <= 0) return;
    const us = [...String(chunk).matchAll(/out_time_us=(\d+)/g)].at(-1)?.[1];
    const at = us ? Number(us) / 1e6 : 0;
    if (at - last >= 5) {
      last = at;
      onProgress(Math.min(0.99, at / targetSeconds), `${Math.round(at)} of ${Math.round(targetSeconds)} s`);
    }
  });

  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", resolve);
  });
  if (code !== 0) {
    return { ok: false, error: `ffmpeg stopped (${code}) while converting see-through video to WebM: ${tail.trim()}` };
  }
  return { ok: true, info };
}

/** Walks CorridorKey's output directory and returns the first see-through video file (preferring ProRes 4444 .mov). */
export async function findAlphaOutputInDir(dir, ffprobe) {
  const candidates = [];
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (VIDEO_EXT_RANK.has(ext)) candidates.push({ file: full, rank: VIDEO_EXT_RANK.get(ext) });
      }
    }
  }
  await walk(dir);
  candidates.sort((a, b) => a.rank - b.rank || a.file.localeCompare(b.file));

  for (const candidate of candidates) {
    try {
      const info = await probeVideoStream(ffprobe, candidate.file);
      if (info.hasAlpha) return { found: true, file: candidate.file, info };
    } catch {
      // Ignore unreadable or non-video files in output dir.
    }
  }
  return { found: false, files: candidates.map((c) => path.basename(c.file)) };
}
