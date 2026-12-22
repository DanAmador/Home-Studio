// The clean-sound.dpdfnet module's command (ticket 510): reads a PrepRequest on stdin; splits the voice out of the recording's
// sound with DPDFNet in pieces, rides the room on the laugh curve, mixes the two again with ffmpeg and writes the stereo m4a to
// outputs["clean-sound"], answering in the prep contract's JSON lines.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readSync, statSync, writeSync } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { sherpaPackage } from "../speakers-sherpa/speakers.mjs";
import { joinPieces, laughCurve, MID_FILTER, mixGraph, piecesOf, RATE, roomGains, writeEnvelope } from "./clean-sound.mjs";

const say = (line) => console.log(JSON.stringify(line));
class CleanError extends Error {}

const MODEL_FILE = "dpdfnet2_48khz_hr.onnx";
const MODEL_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/speech-enhancement-models/${MODEL_FILE}`;
const MODEL_SHA256 = "0b399f8a58dc4d70d8cd97541f5c39869406145193b957d00a03b66070944928";
/** Seconds either side of a piece DPDFNet hears to settle in, not kept. */
const OVERLAP = 2;
/** Seconds two pieces cross-fade over at their join. */
const FADE = 0.1;
/** Seconds the room's level holds between two readings of the laugh curve. */
const STEP = 0.01;

/** DPDFNet's 48 kHz model in `<models>/sherpa-onnx/`, fetched the first time and checked against its sha256. */
async function modelOf(models) {
  if (!models) throw new CleanError("The request names no models folder.");
  const dir = path.join(models, "sherpa-onnx");
  const file = path.join(dir, MODEL_FILE);
  if (existsSync(file)) return file;
  await mkdir(dir, { recursive: true });
  say({ progress: { phase: "model", detail: `DPDFNet, from ${MODEL_URL} (fetched once)` } });
  const response = await fetch(MODEL_URL, { redirect: "follow" });
  if (!response.ok) throw new CleanError(`${MODEL_URL} answered ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (sha !== MODEL_SHA256) throw new CleanError(`${MODEL_URL} isn't the model it was (sha256 ${sha}, not ${MODEL_SHA256}).`);
  const part = `${file}.${process.pid}.part`;
  await writeFile(part, bytes);
  await rename(part, file);
  return file;
}

/** Runs ffmpeg to the end; its last lines in the error when it fails. */
function ffmpeg(bin, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let tail = "";
    child.stderr.on("data", (chunk) => (tail = `${tail}${chunk}`.slice(-2000)));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new CleanError(`ffmpeg stopped (${code}): ${tail.trim()}`))));
  });
}

/** The index head of the curve the step was given, from the recording's `.tracks.json` beside it (its id is the sidecar's name). */
async function curveHead(file, recording) {
  const name = path.basename(recording.path);
  const base = path.basename(file);
  const id = base.startsWith(`${name}.`) ? base.slice(name.length + 1).replace(/\.u8$/, "") : base.replace(/\.u8$/, "");
  // ponytail: the request carries no head of an input track, so it is read from the index the runner keeps beside its body.
  const index = JSON.parse(await readFile(path.join(path.dirname(file), `${name}.tracks.json`), "utf8"));
  const head = index.tracks?.find((t) => t.id === id);
  if (!head?.labels || !head.frames || !head.hop) throw new CleanError(`The curve "${id}" has no head in ${name}.tracks.json.`);
  return head;
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const { inputs, params, outputs, scratch, tools } = request;
  const out = outputs?.["clean-sound"];
  if (!out || !inputs?.recording || !inputs?.events) throw new CleanError("The request has no recording and events inputs and clean-sound output.");
  const bin = tools.ffmpeg;
  const model = params.model || (await modelOf(request.models));
  const sherpaDir = sherpaPackage(params.sherpaDir);
  const sherpa = createRequire(path.join(sherpaDir, "package.json"))(sherpaDir);

  // 1. The sound as one channel at 48 kHz, float, what DPDFNet hears.
  say({ progress: { phase: "reading", detail: "the sound, at 48 kHz" } });
  const mid = path.join(scratch, "mid.f32");
  await ffmpeg(bin, ["-i", inputs.recording.file, "-map", "0:a:0", "-vn", "-af", MID_FILTER, "-f", "f32le", mid]);
  const total = statSync(mid).size / 4;
  const seconds = total / RATE;

  // 2. The voice, in pieces (the whole of a long show at once takes GBs), each settled in on a little either side.
  const denoiser = new sherpa.OfflineSpeechDenoiser({ model: { dpdfnet: { model, attenuationLimitDb: 0 }, numThreads: params.threads, debug: 0, provider: "cpu" } });
  const voice = path.join(scratch, "voice.f32");
  const pieces = piecesOf(total, Math.round(params.piece * RATE), OVERLAP * RATE);
  const inFd = openSync(mid, "r");
  const outFd = openSync(voice, "w");
  try {
    // The model gives a few samples short at a piece's end (it ends on its frame): those read as silence.
    const hear = (p, k) => {
      say({ progress: { phase: "voice", fraction: k / pieces.length, detail: `${Math.round(p.start / RATE)}–${Math.round(p.end / RATE)} s of ${Math.round(seconds)}` } });
      const samples = new Float32Array(p.end - p.start);
      readSync(inFd, new Uint8Array(samples.buffer), 0, samples.byteLength, p.start * 4);
      return denoiser.run({ samples, sampleRate: RATE, enableExternalBuffer: false }).samples;
    };
    joinPieces(pieces, FADE * RATE, hear, (part) => writeSync(outFd, new Uint8Array(part.buffer, part.byteOffset, part.byteLength)));
  } finally {
    closeSync(inFd);
    closeSync(outFd);
  }

  // 3. The room's level from the laugh curve, as an envelope the mix multiplies it by, unless the laughs are off.
  const ride = params.laughs !== "off";
  const envelope = path.join(scratch, "room.f32");
  if (ride) {
    say({ progress: { phase: "laughs", detail: "the room's level on the laugh curve" } });
    const head = await curveHead(inputs.events.file, request.recording);
    const curve = laughCurve(await readFile(inputs.events.file), head);
    const fd = openSync(envelope, "w");
    try {
      writeEnvelope(roomGains(curve, seconds, { room: params.room, laughs: params.laughs, step: STEP }), STEP, (part) => writeSync(fd, new Uint8Array(part.buffer, part.byteOffset, part.byteLength)));
    } finally {
      closeSync(fd);
    }
  }

  // 4. The voice and the room mixed again, stereo.
  say({ progress: { phase: "mixing", detail: "voice and room" } });
  await ffmpeg(bin, ["-i", inputs.recording.file, "-f", "f32le", "-ar", String(RATE), "-ac", "1", "-i", voice, ...(ride ? ["-f", "f32le", "-ar", String(RATE), "-ac", "1", "-i", envelope] : []), "-filter_complex", mixGraph({ room: params.room, ride }), "-map", "[mix]", "-ar", String(RATE), "-c:a", "aac", "-b:a", "256k", "-f", "mp4", "-movflags", "+faststart", out]);
  const { size } = await stat(out);
  say({ done: { notes: [`${Math.round(seconds)} s cleaned in ${pieces.length} piece${pieces.length === 1 ? "" : "s"}; laughs ${params.laughs === "off" ? "off" : `${params.laughs} dB`}, room ${params.room} dB; ${Math.round(size / 1e6)} MB.`] } });
}

main().catch((error) => {
  say({ failed: { message: error instanceof CleanError || error?.constructor?.name === "SpeakersError" ? error.message : `clean-sound.dpdfnet: ${error?.stack ?? error}` } });
  process.exitCode = 1;
});
