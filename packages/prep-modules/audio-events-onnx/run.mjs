// The command of the audio-events.onnx prep module: reads a PrepRequest on stdin, hears the recording's 16 kHz sound in
// windows with CED-mini through onnxruntime-node and writes the audio-events curve the Apple module writes: a Uint8 per
// label per frame (the model's confidence 0...1 as 0...255), channel-major, a frame a window. Answers in the prep
// contract's JSON lines; the done line's note says which provider ran.
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { wavFormat, wavSamples } from "../wav.mjs";

const say = (line) => console.log(JSON.stringify(line));
class EventsError extends Error {}

const RATE = 16000;
/** The curve's names, each the index of its class in AudioSet's 527 (the order CED's logits come in). */
export const CLASSES = { speech: 0, laughter: 16, giggling: 18, snicker: 19, belly_laugh: 20, chuckle_chortle: 21, clapping: 63, cheering: 66, applause: 67, crowd: 69, music: 137 };
export const MODEL_FILE = "ced-mini.onnx";
export const MODEL_URL = "https://huggingface.co/mispeech/ced-mini/resolve/main/model.onnx";
export const MODEL_BYTES = 10_890_069;
export const MODEL_SHA256 = "2a86374dbe1fa03e96b0acf6a02618ac71852d12aa3d72a030b062ff1e5c5434";

/** onnxruntime's providers for a machine, best first. 235: Windows has dml and cpu only, a Mac coreml and cpu, Linux x64 cuda and cpu. */
export const providerOrder = (platform = process.platform) => (platform === "win32" ? ["dml", "cpu"] : platform === "darwin" ? ["coreml", "cpu"] : ["cuda", "cpu"]);

async function sha256Of(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function modelFile(models, own) {
  if (own) return own;
  if (!models) throw new EventsError("The request names no models folder: an engine older than the shared models folder ran this module.");
  const dir = path.join(models, "ced");
  const file = path.join(dir, MODEL_FILE);
  if (existsSync(file)) return file;
  await mkdir(dir, { recursive: true });
  const response = await fetch(MODEL_URL, { redirect: "follow" });
  if (!response.ok || !response.body) throw new EventsError(`${MODEL_URL} answered ${response.status}.`);
  const part = `${file}.${process.pid}.part`;
  await writeFile(part, response.body);
  const { size } = await stat(part);
  if (size !== MODEL_BYTES || (await sha256Of(part)) !== MODEL_SHA256) {
    await rm(part, { force: true });
    throw new EventsError(`${MODEL_URL} did not match its pinned size and sha256 (${size} bytes).`);
  }
  await rename(part, file);
  return file;
}

/** Makes a session on `provider`, with what onnxruntime wants of it. */
const session = (ort, file, provider) =>
  ort.InferenceSession.create(file, {
    executionProviders: [provider],
    // DirectML wants no memory pattern and no parallel execution, and one run at a time.
    enableMemPattern: provider !== "dml",
    executionMode: "sequential",
    graphOptimizationLevel: "all",
    logSeverityLevel: 3,
  });

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const { inputs, params, outputs } = request;
  const out = outputs?.["audio-events"];
  if (!out || !inputs?.audio) throw new EventsError("The request has no audio input and audio-events output.");
  const labels = params.labels;
  const unknown = labels.filter((l) => !(l in CLASSES));
  if (unknown.length) throw new EventsError(`The model has no label ${unknown.map((l) => `"${l}"`).join(", ")}; it has ${Object.keys(CLASSES).join(", ")}.`);

  const buffer = await readFile(inputs.audio.file);
  const format = wavFormat(buffer);
  if (!format || format.rate !== RATE || format.channels !== 1) throw new EventsError("The audio input isn't the 16 kHz mono WAV the prep's audio step makes.");
  const samples = wavSamples(buffer);
  const seconds = samples.length / RATE;
  if (samples.length === 0) return say({ skipped: { reason: "The recording has no sound." } });

  say({ progress: { phase: "models", detail: "CED-mini, from the store's models folder (fetched there the first time)" } });
  const file = await modelFile(request.models, params.model);
  const require = createRequire(import.meta.url);
  const ort = require("onnxruntime-node");

  const window = Math.round(params.windowSeconds * RATE);
  const step = Math.max(1, Math.round(params.windowSeconds * (1 - params.overlap) * RATE));
  // Only whole windows, as Apple's classifier hears them; a sound shorter than one is padded with silence to be one.
  const count = samples.length < window ? 1 : Math.floor((samples.length - window) / step) + 1;
  const order = params.providers?.length ? params.providers : providerOrder();
  // The first provider that makes a session and hears every window wins: a provider that makes one and then fails on a
  // run (CoreML does on a batch it can't shape) is passed over and the next one hears the whole sound again.
  const scores = new Float32Array(count * labels.length);
  const passed = [];
  let provider = null;
  for (const candidate of order) {
    try {
      say({ progress: { phase: "hearing", detail: `${count} windows on ${candidate}` } });
      const model = await session(ort, file, candidate);
      for (let from = 0; from < count; from += params.batch) {
        const n = Math.min(params.batch, count - from);
        const waves = new Float32Array(n * window);
        for (let k = 0; k < n; k++) waves.set(samples.subarray((from + k) * step, (from + k) * step + window), k * window);
        // The output is named logits but already holds the 0...1 probabilities (a cat's clip scores 0.93 on Cat).
        const { logits } = await model.run({ waveform: new ort.Tensor("float32", waves, [n, window]) });
        const classes = logits.dims[1];
        for (let k = 0; k < n; k++) labels.forEach((label, c) => (scores[(from + k) * labels.length + c] = Math.min(1, logits.data[k * classes + CLASSES[label]] * params.gain)));
        say({ progress: { phase: "hearing", percent: Math.min(99, Math.round(((from + n) / count) * 100)) } });
      }
      provider = candidate;
      break;
    } catch (error) {
      passed.push(`${candidate}: ${String(error?.message ?? error).split("\n")[0].slice(0, 200)}`);
    }
  }
  if (!provider) throw new EventsError(`No onnxruntime provider (${order.join(", ")}) can run the model: ${passed.join("; ")}.`);

  // As the Apple module's curve: the windows' own hop and a start half a hop before the first centre, or frames of an asked hop, each taking the window centred nearest it.
  const windowHop = step / RATE;
  const first = window / RATE / 2;
  const asked = params.hop;
  const hop = asked ?? windowHop;
  const start = asked === undefined ? Math.max(0, first - windowHop / 2) : 0;
  const frames = asked === undefined ? count : Math.max(1, Math.ceil(seconds / hop));
  const body = Buffer.alloc(frames * labels.length);
  for (let i = 0; i < frames; i++) {
    let k = i;
    if (asked !== undefined) {
      const t = (i + 0.5) * hop;
      k = Math.max(0, Math.min(count - 1, Math.round((t - first) / windowHop)));
    }
    for (let c = 0; c < labels.length; c++) body[c * frames + i] = Math.max(0, Math.min(255, Math.round(scores[k * labels.length + c] * 255)));
  }
  await writeFile(out, body);
  const r3 = (x) => Math.round(x * 1000) / 1000;
  say({
    done: {
      labels: { "audio-events": labels },
      tracks: { "audio-events": { hop, start, frames } },
      notes: [
        `${count} windows of ${params.windowSeconds} s every ${r3(windowHop)} s as ${frames} frames of ${r3(hop)} s from ${r3(start)} s, on the ${provider} provider of onnxruntime (${process.platform} ${process.arch}).`,
        ...(passed.length ? [`Passed over: ${passed.join("; ")}.`] : []),
      ],
    },
  });
}

main().catch((error) => {
  say({ failed: { message: error instanceof EventsError ? error.message : `audio-events.onnx: ${error?.stack ?? error}` } });
  process.exitCode = 1;
});
