// The clean-picture.ffmpeg module's command (ticket 511): reads a PrepRequest on stdin, denoises the recording's picture with
// hqdn3d, grades it with the night-lift LUT and writes an HEVC mp4 (VideoToolbox, or libx265 where ffmpeg has none) at outputs["clean-picture"], answering in
// the prep contract's JSON lines.
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { encoderArgs } from "./encoder.mjs";
import { stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/** HyperFrames' night-lift at 0.6, temperature −0.06, read off its own grade in Chrome (see the file's head): baked in, a render's grade costs nothing. */
const LUT = fileURLToPath(new URL("night-lift.cube", import.meta.url));

const say = (line) => console.log(JSON.stringify(line));

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const { recording, inputs, params, outputs, tools } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const out = outputs?.["clean-picture"];
  if (!out || !inputs?.recording) return say({ failed: { message: "The request has no recording input and clean-picture output." } });
  const seconds = recording.seconds ?? 0;
  // ffmpeg turns the picture upright by its rotation tag, so the file it writes has none and plays the same way up.
  // The LUT reads and writes bt709 RGB, the way the render reads the footage, and the file says bt709 for it.
  const grade = params.grade ? `,scale=in_color_matrix=bt709:in_range=tv,format=rgb24,lut3d=file='${LUT.replace(/'/g, "\\'")}',scale=out_color_matrix=bt709:out_range=tv,format=yuv420p` : "";
  // The encoder the runner's ffmpeg offers, asked once per run: VideoToolbox on a Mac, libx265 elsewhere.
  const listing = await promisify(execFile)(tools.ffmpeg, ["-hide_banner", "-encoders"], { maxBuffer: 1 << 20 }).then((r) => r.stdout, () => "");
  const args = ["-nostdin", "-hide_banner", "-loglevel", "error", "-progress", "pipe:1", "-nostats", "-y", "-i", inputs.recording.file, "-map", "0:v:0", "-an", "-sn", "-dn", "-fps_mode", "passthrough", "-vf", `hqdn3d=${params.denoise}${grade}`, ...encoderArgs(listing, params.quality), "-tag:v", "hvc1", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", "-movflags", "+faststart", "-f", "mp4", out];
  const child = spawn(tools.ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"] });
  let tail = "";
  let last = 0;
  child.stderr.on("data", (chunk) => (tail = `${tail}${chunk}`.slice(-2000)));
  child.stdout.on("data", (chunk) => {
    const us = [...String(chunk).matchAll(/out_time_us=(\d+)/g)].at(-1)?.[1];
    const at = us ? Number(us) / 1e6 : 0;
    if (seconds > 0 && at - last >= 10) {
      last = at;
      say({ progress: { phase: "denoise", fraction: Math.min(1, at / seconds), detail: `${Math.round(at)} of ${Math.round(seconds)} s` } });
    }
  });
  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", resolve);
  });
  if (code !== 0) return say({ failed: { message: `ffmpeg stopped (${code}): ${tail.trim()}` } });
  const { size } = await stat(out);
  say({ done: { notes: [`${Math.round(seconds)} s denoised (hqdn3d=${params.denoise})${params.grade ? ", graded night-lift" : ""}, HEVC ${/hevc_videotoolbox/.test(listing) ? `q ${params.quality}` : "libx265"}; ${Math.round(size / 1e6)} MB.`] } });
}

main().catch((error) => {
  say({ failed: { message: `clean-picture.ffmpeg: ${error?.stack ?? error}` } });
  process.exitCode = 1;
});
