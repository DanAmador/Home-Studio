// Shared helpers for the cut-out prep modules (tickets 804, 806): stretch bounds validation,
// alpha-channel video probing (ProRes 4444, RGBA, VP9 alpha), and conversion to the standard VP9 alpha WebM sidecar.
// Plain JS beside wav.mjs so any cut-out module runs it with node alone without cross-module imports.
import { execFile, spawn } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const ALPHA_PIX_FMT_RE = /^(yuva|rgba|bgra|argb|abgr|gbrap|ayuv|ya\d)/i;

/** Whether an ffmpeg pixel format carries an alpha channel (e.g. ProRes 4444's yuva444p10le/12le). */
export function isAlphaPixelFormat(pixFmt) {
  return typeof pixFmt === "string" && ALPHA_PIX_FMT_RE.test(pixFmt.trim());
}

/** Resolves and validates the chosen stretch `[from, to]` against the recording's total duration. */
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
