// The cut-out.screen-ffmpeg module's command (ticket 804): reads a PrepRequest on stdin,
// detects the green or blue cloth colour from the chosen stretch (failing in plain words if none is behind the person),
// keys it with ffmpeg's chromakey + despill, and writes a VP9 WebM with a see-through background to outputs["cut-out"].
import { execFile, spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import { convertAlphaToWebm, probeVideoStream } from "../cut-out-corridorkey/corridorkey.mjs";
import {
  buildKeyArgs,
  detectClothColor,
  normalizeHexColor,
  resolveStretch,
  SAMPLE_HEIGHT,
  SAMPLE_WIDTH,
  sampleTimestamps,
  screenTypeFromHex,
} from "./screen.mjs";

const execFileAsync = promisify(execFile);
const say = (line) => console.log(JSON.stringify(line));

async function probeDuration(ffprobe, file) {
  try {
    const { stdout } = await execFileAsync(
      ffprobe,
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file],
      { maxBuffer: 1 << 16 },
    );
    const n = Number(stdout.trim());
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

async function sampleFrame(ffmpeg, file, timestamp) {
  const args = ["-nostdin", "-hide_banner", "-loglevel", "error"];
  if (timestamp > 0) args.push("-ss", String(timestamp));
  args.push(
    "-i", file,
    "-frames:v", "1",
    "-vf", `scale=${SAMPLE_WIDTH}:${SAMPLE_HEIGHT}:flags=area`,
    "-f", "rawvideo",
    "-pix_fmt", "rgb24",
    "pipe:1",
  );
  const { stdout } = await execFileAsync(ffmpeg, args, { encoding: "buffer", maxBuffer: SAMPLE_WIDTH * SAMPLE_HEIGHT * 4 });
  return stdout;
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const { recording, inputs, params, outputs, tools } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const out = outputs?.["cut-out"];
  if (!out || !inputs?.recording) {
    return say({ failed: { message: "The request has no recording input and cut-out output." } });
  }

  const input = inputs.recording.file;
  const totalSeconds = typeof recording?.seconds === "number" && recording.seconds > 0
    ? recording.seconds
    : await probeDuration(tools.ffprobe, input);

  const stretch = resolveStretch(params.from, params.to, totalSeconds);
  if ("error" in stretch) return say({ failed: { message: stretch.error } });

  // A see-through video made elsewhere (such as CorridorKey's paid Mac app ProRes 4444) already has its alpha channel:
  // convert it directly to the same VP9 alpha WebM instead of chroma-keying.
  const streamInfo = await probeVideoStream(tools.ffprobe, input).catch(() => null);
  if (streamInfo?.hasAlpha) {
    say({ progress: { phase: "encode", fraction: 0.1, detail: "Converting see-through video to VP9 alpha WebM" } });
    const converted = await convertAlphaToWebm({
      ffmpeg: tools.ffmpeg,
      ffprobe: tools.ffprobe,
      input,
      output: out,
      from: stretch.from,
      duration: stretch.duration,
      crf: params.crf ?? 28,
      onProgress: (fraction, detail) => say({ progress: { phase: "encode", fraction: 0.1 + 0.9 * fraction, detail } }),
    });
    if (!converted.ok) return say({ failed: { message: converted.error } });
    const { size } = await stat(out);
    return say({
      done: {
        notes: [
          `Imported see-through video (${streamInfo.codec ?? "video"} ${streamInfo.pixFmt ?? "alpha"}) directly to VP9 alpha WebM (${(size / 1e6).toFixed(2)} MB).`,
        ],
      },
    });
  }

  let color;
  let screen;
  let detectedRatio = null;

  if (params.color) {
    color = normalizeHexColor(params.color);
    screen = params.screen === "auto" ? screenTypeFromHex(color) : params.screen;
  } else {
    say({ progress: { phase: "sample", fraction: 0.05, detail: "Reading the cloth colour from the picture" } });
    const times = sampleTimestamps(stretch.from, stretch.duration);
    const frames = await Promise.all(times.map((t) => sampleFrame(tools.ffmpeg, input, t)));
    const detected = detectClothColor(frames, SAMPLE_WIDTH, SAMPLE_HEIGHT, params.screen ?? "auto");
    if (!detected.found) return say({ failed: { message: detected.reason } });
    color = detected.color;
    screen = detected.screen;
    detectedRatio = detected.ratio;
  }

  const targetSeconds = stretch.duration ?? totalSeconds ?? 0;
  const args = buildKeyArgs({
    input,
    output: out,
    from: stretch.from,
    duration: stretch.duration,
    color,
    screen,
    similarity: params.similarity ?? 0.07,
    blend: params.blend ?? 0.035,
    crf: params.crf ?? 28,
  });

  const child = spawn(tools.ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"] });
  let tail = "";
  let last = 0;
  child.stderr.on("data", (chunk) => (tail = `${tail}${chunk}`.slice(-2000)));
  child.stdout.on("data", (chunk) => {
    const us = [...String(chunk).matchAll(/out_time_us=(\d+)/g)].at(-1)?.[1];
    const at = us ? Number(us) / 1e6 : 0;
    if (targetSeconds > 0 && at - last >= 5) {
      last = at;
      say({
        progress: {
          phase: "key",
          fraction: Math.min(0.99, 0.1 + 0.9 * (at / targetSeconds)),
          detail: `${Math.round(at)} of ${Math.round(targetSeconds)} s`,
        },
      });
    }
  });

  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", resolve);
  });
  if (code !== 0) return say({ failed: { message: `ffmpeg stopped (${code}): ${tail.trim()}` } });

  const { size } = await stat(out);
  const stretchLabel = stretch.duration !== null
    ? `${stretch.from.toFixed(1)}–${(stretch.from + stretch.duration).toFixed(1)} s (${stretch.duration.toFixed(1)} s)`
    : `from ${stretch.from.toFixed(1)} s`;
  const sourceLabel = detectedRatio !== null
    ? `read ${screen} cloth ${color} (${Math.round(detectedRatio * 100)}% of edges)`
    : `${screen} cloth ${color}`;
  say({
    done: {
      notes: [
        `${stretchLabel}, ${sourceLabel}, chromakey similarity ${params.similarity ?? 0.07} blend ${params.blend ?? 0.035}, despill=${screen}, VP9 alpha WebM (${(size / 1e6).toFixed(2)} MB).`,
      ],
    },
  });
}

main().catch((error) => {
  say({ failed: { message: `cut-out.screen-ffmpeg: ${error?.stack ?? error}` } });
  process.exitCode = 1;
});
