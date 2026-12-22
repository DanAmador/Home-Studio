// The command of the people-boxes.onnx prep module: reads a PrepRequest on stdin, has ffmpeg hand it the recording's
// upright picture at sampleFps squeezed to the 384x384 RF-DETR Nano reads, finds the people in each sample through
// onnxruntime-node and writes the detections the Apple module writes (a header, then {"t","frame","boxes":[[x,y,w,h,confidence]]}
// a sample, in pixels of the upright picture). Answers in the prep contract's JSON lines; the done line's note says which provider ran.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, open, rename, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";

const say = (line) => console.log(JSON.stringify(line));
class BoxesError extends Error {}

const SIZE = 384;
const FRAME_BYTES = SIZE * SIZE * 3;
/** RF-DETR's logits are COCO's 91 ids; 1 is person. */
export const PERSON = 1;
export const MODEL_FILE = "rfdetr_nano.onnx";
export const MODEL_URL = "https://huggingface.co/onnx-community/rfdetr_nano-ONNX/resolve/main/onnx/model.onnx";
export const MODEL_BYTES = 108_074_865;
export const MODEL_SHA256 = "9cbac6b11ce34a03034e4d5a24cfac5f18632fd6761d1311dd640232088d7fee";
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

/** onnxruntime's providers for a machine, best first. 235: Windows has dml and cpu only, a Mac coreml and cpu, Linux x64 cuda and cpu. */
export const providerOrder = (platform = process.platform) => (platform === "win32" ? ["dml", "cpu"] : platform === "darwin" ? ["coreml", "cpu"] : ["cuda", "cpu"]);

async function sha256Of(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function modelFile(models, own) {
  if (own) return own;
  if (!models) throw new BoxesError("The request names no models folder: an engine older than the shared models folder ran this module.");
  const dir = path.join(models, "rfdetr");
  const file = path.join(dir, MODEL_FILE);
  if (existsSync(file)) return file;
  await mkdir(dir, { recursive: true });
  const response = await fetch(MODEL_URL, { redirect: "follow" });
  if (!response.ok || !response.body) throw new BoxesError(`${MODEL_URL} answered ${response.status}.`);
  const part = `${file}.${process.pid}.part`;
  await writeFile(part, response.body);
  const { size } = await stat(part);
  if (size !== MODEL_BYTES || (await sha256Of(part)) !== MODEL_SHA256) {
    await rm(part, { force: true });
    throw new BoxesError(`${MODEL_URL} did not match its pinned size and sha256 (${size} bytes).`);
  }
  await rename(part, file);
  return file;
}

const session = (ort, file, provider) =>
  ort.InferenceSession.create(file, {
    executionProviders: [provider],
    // DirectML wants no memory pattern and no parallel execution, and one run at a time.
    enableMemPattern: provider !== "dml",
    executionMode: "sequential",
    graphOptimizationLevel: "all",
    logSeverityLevel: 3,
  });

/** The picture's upright size and its frame rate, from ffprobe: a phone clip is stored sideways and ffmpeg turns it upright. */
async function probe(ffprobe, file) {
  const { stdout } = await promisify(execFile)(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,avg_frame_rate,r_frame_rate:stream_tags=rotate:stream_side_data=rotation", "-of", "json", file], { maxBuffer: 1 << 20 });
  const s = JSON.parse(stdout).streams?.[0];
  if (!s) return null;
  const rotation = Math.abs(Number(s.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? s.tags?.rotate ?? 0)) % 360;
  const [n, d] = String(s.avg_frame_rate && s.avg_frame_rate !== "0/0" ? s.avg_frame_rate : s.r_frame_rate).split("/").map(Number);
  const fps = n > 0 && d > 0 ? n / d : 30;
  const turned = rotation === 90 || rotation === 270;
  return { width: turned ? s.height : s.width, height: turned ? s.width : s.height, fps };
}

/** A number with at most `places` decimals and no float noise. */
const num = (x, places) => String(Math.round(x * 10 ** places) / 10 ** places);

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const { inputs, params, outputs, tools, recording } = request;
  const out = outputs?.detections;
  const input = inputs?.recording?.file ?? recording?.real;
  if (!out || !input) throw new BoxesError("The request has no recording input and detections output.");

  const facts = await probe(tools.ffprobe, input).catch(() => null);
  if (!facts) return say({ skipped: { reason: "The recording has no picture." } });
  const { width, height, fps } = facts;
  const length = recording?.seconds ?? 0;
  const startAt = params.start ?? 0;
  const until = params.seconds > 0 && length > 0 ? Math.min(length, startAt + params.seconds) : length;
  if (length > 0 && startAt >= length) throw new BoxesError(`The recording is ${length} s long and the module was asked to start at ${startAt} s.`);

  say({ progress: { phase: "models", detail: "RF-DETR Nano, from the store's models folder (fetched there the first time)" } });
  const file = await modelFile(request.models, params.model);
  const require = createRequire(import.meta.url);
  const ort = require("onnxruntime-node");

  // The first provider that makes a session and runs a blank picture wins; the rest are passed over.
  const order = params.providers?.length ? params.providers : providerOrder();
  const passed = [];
  let provider = null;
  let model = null;
  const blank = () => new ort.Tensor("float32", new Float32Array(3 * SIZE * SIZE), [1, 3, SIZE, SIZE]);
  for (const candidate of order) {
    try {
      model = await session(ort, file, candidate);
      await model.run({ pixel_values: blank() });
      provider = candidate;
      break;
    } catch (error) {
      passed.push(`${candidate}: ${String(error?.message ?? error).split("\n")[0].slice(0, 200)}`);
    }
  }
  if (!provider) throw new BoxesError(`No onnxruntime provider (${order.join(", ")}) can run the model: ${passed.join("; ")}.`);

  const args = ["-nostdin", "-hide_banner", "-loglevel", "error", ...(startAt > 0 ? ["-ss", String(startAt)] : []), ...(params.seconds > 0 ? ["-t", String(params.seconds)] : []), "-i", input, "-map", "0:v:0", "-an", "-sn", "-dn", "-vf", `fps=${params.sampleFps},scale=${SIZE}:${SIZE}:flags=bilinear`, "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"];
  const child = spawn(tools.ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"] });
  let tail = "";
  child.stderr.on("data", (c) => (tail = `${tail}${c}`.slice(-2000)));
  const closed = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });

  const sink = await open(out, "w");
  const frameCount = Math.round(length * fps);
  await sink.write(`{"detector":"rfdetr-nano","width":${num(width, 1)},"height":${num(height, 1)},"fps":${num(fps, 3)},"sampleFps":${num(params.sampleFps, 3)},"seconds":${num(Math.max(0, until - startAt), 3)},"frames":${frameCount}}\n`);

  const plane = SIZE * SIZE;
  const tensor = new Float32Array(3 * plane);
  let pending = Buffer.alloc(0);
  let samples = 0;
  let reported = -1;
  const look = async (rgb) => {
    for (let i = 0; i < plane; i++) for (let c = 0; c < 3; c++) tensor[c * plane + i] = (rgb[i * 3 + c] / 255 - MEAN[c]) / STD[c];
    const { pred_boxes: boxes, logits } = await model.run({ pixel_values: new ort.Tensor("float32", tensor, [1, 3, SIZE, SIZE]) });
    const queries = logits.dims[1];
    const classes = logits.dims[2];
    const found = [];
    for (let q = 0; q < queries; q++) {
      const score = 1 / (1 + Math.exp(-logits.data[q * classes + PERSON]));
      if (score < params.minConfidence) continue;
      const [cx, cy, w, h] = boxes.data.subarray(q * 4, q * 4 + 4);
      const x0 = Math.max(0, (cx - w / 2) * width);
      const y0 = Math.max(0, (cy - h / 2) * height);
      const x1 = Math.min(width, (cx + w / 2) * width);
      const y1 = Math.min(height, (cy + h / 2) * height);
      if (x1 > x0 && y1 > y0) found.push(`[${num(x0, 1)},${num(y0, 1)},${num(x1 - x0, 1)},${num(y1 - y0, 1)},${num(score, 3)}]`);
    }
    const t = startAt + samples / params.sampleFps;
    await sink.write(`{"t":${num(t, 3)},"frame":${Math.round(t * fps)},"boxes":[${found.join(",")}]}\n`);
    samples += 1;
    const percent = until > startAt ? Math.min(99, Math.floor(((t - startAt) / (until - startAt)) * 100)) : 0;
    if (percent > reported) {
      reported = percent;
      say({ progress: { phase: "looking", fraction: percent / 100, detail: `on ${provider}` } });
    }
  };
  try {
    for await (const chunk of child.stdout) {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= FRAME_BYTES) {
        await look(pending.subarray(0, FRAME_BYTES));
        pending = pending.subarray(FRAME_BYTES);
      }
    }
    const code = await closed;
    if (code !== 0) throw new BoxesError(`ffmpeg stopped (${code}): ${tail.trim()}`);
  } finally {
    await sink.close();
  }
  if (samples === 0) throw new BoxesError(`No picture was read between ${startAt} s and ${until || "the end"} s.`);
  say({
    done: {
      notes: [
        `${samples} samples at ${params.sampleFps} a second over ${num(until - startAt, 1)} s of a ${Math.round(width)}x${Math.round(height)} picture at ${num(fps, 3)} fps, by RF-DETR Nano on the ${provider} provider of onnxruntime (${process.platform} ${process.arch}).`,
        ...(passed.length ? [`Passed over: ${passed.join("; ")}.`] : []),
      ],
    },
  });
}

main().catch((error) => {
  say({ failed: { message: error instanceof BoxesError ? error.message : `people-boxes.onnx: ${error?.stack ?? error}` } });
  process.exitCode = 1;
});
