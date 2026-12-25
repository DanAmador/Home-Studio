// The cut-out.corridorkey module's command (ticket 806): reads a PrepRequest on stdin,
// runs the user's own CorridorKey 2.0 install on an NVIDIA GPU (or takes a see-through ProRes 4444 video made elsewhere),
// and writes a VP9 WebM with a see-through background to outputs["cut-out"].
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { convertAlphaToWebm, probeVideoStream, resolveStretch } from "../cut-out.mjs";
import {
  buildCorridorKeyArgs,
  CORRIDORKEY_ENV,
  findAlphaOutputInDir,
  findPython,
  inspectCorridorKeyDir,
} from "./corridorkey.mjs";

const say = (line) => console.log(JSON.stringify(line));

async function trimStretch(ffmpeg, input, output, from, duration) {
  const args = ["-nostdin", "-hide_banner", "-loglevel", "error", "-y"];
  if (from > 0) args.push("-ss", String(from));
  args.push("-i", input);
  if (duration !== null && duration > 0) args.push("-t", String(duration));
  args.push("-map", "0:v:0", "-an", "-sn", "-dn", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "14", output);

  const child = spawn(ffmpeg, args, { stdio: ["ignore", "ignore", "pipe"] });
  let tail = "";
  child.stderr.on("data", (chunk) => {
    tail = `${tail}${chunk}`.slice(-2000);
  });
  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", resolve);
  });
  if (code !== 0) throw new Error(`ffmpeg stopped (${code}) while trimming stretch: ${tail.trim()}`);
}

async function runCorridorKey({ python, entryScript, corridorKeyDir, input, outputDir, extraArgs }) {
  const args = buildCorridorKeyArgs({ entryScript, input, outputDir, extraArgs });
  const child = spawn(python, args, { cwd: corridorKeyDir, stdio: ["ignore", "pipe", "pipe"] });
  let tail = "";
  const keep = (chunk) => {
    tail = `${tail}${chunk}`.slice(-2000);
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);

  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", resolve);
  });
  if (code !== 0) {
    return { ok: false, error: `CorridorKey stopped (${code}): ${tail.trim()}` };
  }
  return { ok: true };
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const { recording, inputs, params, outputs, scratch, tools } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const out = outputs?.["cut-out"];
  if (!out || !inputs?.recording) {
    return say({ failed: { message: "The request has no recording input and cut-out output." } });
  }

  const crf = params.crf ?? 28;
  const externalSource = typeof params.source === "string" && params.source.trim() ? path.resolve(params.source.trim()) : null;

  // Path A1: an explicit see-through video made elsewhere (e.g. CorridorKey's paid Mac app ProRes 4444).
  if (externalSource) {
    if (!existsSync(externalSource)) {
      return say({ failed: { message: `The see-through source file "${externalSource}" does not exist.` } });
    }
    const sourceInfo = await probeVideoStream(tools.ffprobe, externalSource);
    const stretch = resolveStretch(params.from, params.to, sourceInfo.duration);
    if ("error" in stretch) return say({ failed: { message: stretch.error } });

    say({ progress: { phase: "encode", fraction: 0.1, detail: "Converting see-through video to VP9 alpha WebM" } });
    const converted = await convertAlphaToWebm({
      ffmpeg: tools.ffmpeg,
      ffprobe: tools.ffprobe,
      input: externalSource,
      output: out,
      from: stretch.from,
      duration: stretch.duration,
      crf,
      onProgress: (fraction, detail) => say({ progress: { phase: "encode", fraction: 0.1 + 0.9 * fraction, detail } }),
    });
    if (!converted.ok) return say({ failed: { message: converted.error } });

    const { size } = await stat(out);
    return say({
      done: {
        notes: [
          `Imported see-through video (${converted.info.codec ?? "video"} ${converted.info.pixFmt ?? "alpha"}) directly to VP9 alpha WebM (${(size / 1e6).toFixed(2)} MB).`,
        ],
      },
    });
  }

  const input = inputs.recording.file;
  const inputInfo = await probeVideoStream(tools.ffprobe, input);
  const totalSeconds =
    typeof recording?.seconds === "number" && recording.seconds > 0 ? recording.seconds : inputInfo.duration;

  const stretch = resolveStretch(params.from, params.to, totalSeconds);
  if ("error" in stretch) return say({ failed: { message: stretch.error } });

  // Path A2: the recording itself is already a see-through video (e.g. ProRes 4444 dropped into the library).
  if (inputInfo.hasAlpha) {
    say({ progress: { phase: "encode", fraction: 0.1, detail: "Converting see-through recording to VP9 alpha WebM" } });
    const converted = await convertAlphaToWebm({
      ffmpeg: tools.ffmpeg,
      ffprobe: tools.ffprobe,
      input,
      output: out,
      from: stretch.from,
      duration: stretch.duration,
      crf,
      onProgress: (fraction, detail) => say({ progress: { phase: "encode", fraction: 0.1 + 0.9 * fraction, detail } }),
    });
    if (!converted.ok) return say({ failed: { message: converted.error } });

    const { size } = await stat(out);
    return say({
      done: {
        notes: [
          `Imported see-through recording (${inputInfo.codec ?? "video"} ${inputInfo.pixFmt ?? "alpha"}) directly to VP9 alpha WebM (${(size / 1e6).toFixed(2)} MB).`,
        ],
      },
    });
  }

  // Path B: run the user's own CorridorKey 2.0 installation and convert its ProRes 4444 output to VP9 alpha WebM.
  const ck = inspectCorridorKeyDir(process.env[CORRIDORKEY_ENV]);
  if (!ck.ok) return say({ failed: { message: ck.detail } });

  const needsTrim =
    stretch.from > 0 || (stretch.duration !== null && totalSeconds !== null && stretch.duration < totalSeconds - 0.05);
  let keyInput = input;
  if (needsTrim) {
    say({ progress: { phase: "trim", fraction: 0.05, detail: "Trimming chosen stretch before running CorridorKey" } });
    keyInput = path.join(scratch, "stretch.mp4");
    await trimStretch(tools.ffmpeg, input, keyInput, stretch.from, stretch.duration);
  }

  const ckOutDir = path.join(scratch, "corridorkey-out");
  await mkdir(ckOutDir, { recursive: true });

  const python = findPython(ck.dir, params.python);
  say({ progress: { phase: "corridorkey", fraction: 0.15, detail: "Running CorridorKey 2.0" } });
  const ckResult = await runCorridorKey({
    python,
    entryScript: ck.entryScript,
    corridorKeyDir: ck.dir,
    input: keyInput,
    outputDir: ckOutDir,
    extraArgs: Array.isArray(params.extraArgs) ? params.extraArgs : [],
  });
  if (!ckResult.ok) return say({ failed: { message: ckResult.error } });

  const found = await findAlphaOutputInDir(ckOutDir, tools.ffprobe);
  if (!found.found) {
    const saw = found.files.length ? ` (found: ${found.files.join(", ")})` : " (output folder was empty)";
    return say({
      failed: { message: `CorridorKey 2.0 finished without writing a see-through video${saw}.` },
    });
  }

  say({ progress: { phase: "encode", fraction: 0.75, detail: "Converting CorridorKey output to VP9 alpha WebM" } });
  const converted = await convertAlphaToWebm({
    ffmpeg: tools.ffmpeg,
    ffprobe: tools.ffprobe,
    input: found.file,
    output: out,
    from: 0,
    duration: null,
    crf,
    onProgress: (fraction, detail) => say({ progress: { phase: "encode", fraction: 0.75 + 0.24 * fraction, detail } }),
  });
  if (!converted.ok) return say({ failed: { message: converted.error } });

  const { size } = await stat(out);
  const stretchLabel =
    stretch.duration !== null
      ? `${stretch.from.toFixed(1)}–${(stretch.from + stretch.duration).toFixed(1)} s (${stretch.duration.toFixed(1)} s)`
      : `from ${stretch.from.toFixed(1)} s`;
  say({
    done: {
      notes: [
        `${stretchLabel}, CorridorKey 2.0 (${found.info.codec ?? "video"} ${found.info.pixFmt ?? "alpha"}) → VP9 alpha WebM (${(size / 1e6).toFixed(2)} MB).`,
      ],
    },
  });
}

main().catch((error) => {
  say({ failed: { message: `cut-out.corridorkey: ${error?.stack ?? error}` } });
  process.exitCode = 1;
});
