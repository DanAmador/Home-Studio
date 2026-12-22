// The speaker models, fetched on first use into the store's shared models folder (the request's `models`), so the
// speakers module and who-said read the same files: pyannote segmentation 3.0 (about 7 MB) and NeMo TitaNet small
// (about 40 MB), from the sherpa-onnx releases on GitHub.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path, { delimiter } from "node:path";
import { promisify } from "node:util";

export const SEGMENTATION_FILE = "pyannote-segmentation-3-0.onnx";
export const EMBEDDING_FILE = "nemo_en_titanet_small.onnx";

const run = promisify(execFile);
const RELEASES = "https://github.com/k2-fsa/sherpa-onnx/releases/download";
export const SEGMENTATION_URL = `${RELEASES}/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2`;
export const SEGMENTATION_BYTES = 6_958_444;
export const SEGMENTATION_SHA256 = "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488";
export const SEGMENTATION_ONNX_BYTES = 5_992_913;
export const SEGMENTATION_ONNX_SHA256 = "220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079";
// The release's tag is spelled "recongition".
export const EMBEDDING_URL = `${RELEASES}/speaker-recongition-models/${EMBEDDING_FILE}`;
export const EMBEDDING_BYTES = 40_257_283;
export const EMBEDDING_SHA256 = "ad4a1802485d8b34c722d2a9d04249662f2ece5d28a7a039063ca22f515a789e";

async function sha256Of(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function fetchTo(url, file, bytes, sha256) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status}.`);
  // One part file a process, so two runs fetching at once don't write into each other.
  const part = `${file}.${process.pid}.part`;
  await writeFile(part, response.body);
  const { size } = await stat(part);
  if (size !== bytes || (await sha256Of(part)) !== sha256) {
    await rm(part, { force: true });
    throw new Error(`${url} did not match its pinned size and sha256 (${size} bytes).`);
  }
  await rename(part, file);
}

/** The system tar, found on the PATH by its file (Windows 10+ ships one as tar.exe): never started by bare name. */
export function tarOnPath() {
  const exe = process.platform === "win32" ? "tar.exe" : "tar";
  const found = (process.env.PATH ?? "").split(delimiter).filter(Boolean).map((d) => path.join(d, exe)).find((p) => existsSync(p));
  if (!found) throw new Error("No tar on the PATH to unpack the speaker model with.");
  return found;
}

async function fetchSegmentation(file) {
  const dir = `${file}.${process.pid}.unpacked`;
  const archive = `${dir}.tar.bz2`;
  await fetchTo(SEGMENTATION_URL, archive, SEGMENTATION_BYTES, SEGMENTATION_SHA256);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir);
  try {
    await run(tarOnPath(), ["-xjf", archive, "-C", dir]);
    const [folder] = await readdir(dir);
    await rename(path.join(dir, folder, "model.onnx"), file);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(archive, { force: true });
  }
}

/** The models' files in `<models>/sherpa-onnx/`, each fetched the first time it is asked for. */
export async function speakerModels(models, which = ["segmentation", "embedding"]) {
  if (!models) throw new Error("The request names no models folder: an engine older than the shared models folder ran this module.");
  const dir = path.join(models, "sherpa-onnx");
  await mkdir(dir, { recursive: true });
  const segmentation = path.join(dir, SEGMENTATION_FILE);
  const embedding = path.join(dir, EMBEDDING_FILE);
  if (which.includes("segmentation") && !existsSync(segmentation)) await fetchSegmentation(segmentation);
  if (which.includes("embedding") && !existsSync(embedding)) await fetchTo(EMBEDDING_URL, embedding, EMBEDDING_BYTES, EMBEDDING_SHA256);
  return { segmentation, embedding };
}
