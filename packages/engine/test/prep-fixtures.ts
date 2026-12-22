import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PrepModuleManifest } from "@homestudio/contract/prep";
import type { RecordingSource } from "../src/prep/runner";

/** A prep module's manifest with the parts a test doesn't care about filled in. */
export const manifest = (over: Partial<PrepModuleManifest> & { id: string }): PrepModuleManifest => ({
  version: "1.0.0",
  name: over.id,
  capability: over.id.split(".")[0]!,
  priority: 50,
  takes: [],
  makes: [{ name: over.id.split(".")[0]!, kind: "artifact", format: over.id.split(".")[0]! }],
  params: { type: "object", properties: {} },
  requires: {},
  run: { command: ["node", "run.mjs"] },
  ...over,
});

/** Writes a module folder: its `prep-module.json` and the script it runs (`run.mjs`). */
export async function writeModule(root: string, m: PrepModuleManifest, script: string | null = null): Promise<string> {
  const dir = path.join(root, m.id);
  await mkdir(dir, { recursive: true });
  // A module is started with a small environment, not the engine's: the run log's path is given on purpose.
  const withLog = "builtin" in m.run || !process.env.RUN_LOG ? m : { ...m, run: { ...m.run, env: { RUN_LOG: process.env.RUN_LOG, ...m.run.env } } };
  await writeFile(path.join(dir, "prep-module.json"), JSON.stringify(withLog, null, 1));
  if (script !== null) await writeFile(path.join(dir, "run.mjs"), script);
  return dir;
}

/** What every fake module's script starts with: its request, and a line in the run log saying it ran. */
const HEAD = (name: string) => `
import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
const req = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(process.env.RUN_LOG, "${name}\\n");
const say = (line) => console.log(JSON.stringify(line));
`;

/** numbers.fake: the recording's size times `scale`. `note` changes the key and not the output. */
export const NUMBERS = HEAD("numbers") + `
say({ progress: { phase: "counting", fraction: 0.5 } });
writeFileSync(req.outputs.numbers, JSON.stringify({ n: statSync(req.recording.real).size * req.params.scale }));
say({ done: {} });
`;

/** sums.fake: the numbers divided into buckets, a track of events. */
export const SUMS = HEAD("sums") + `
const n = JSON.parse(readFileSync(req.inputs.numbers.file, "utf8")).n;
writeFileSync(req.outputs.sums, JSON.stringify([{ id: "e1", label: "total", start: 0, end: Math.floor(n / req.params.bucket) }]));
say({ done: { labels: { sums: ["total"] } } });
`;

export const numbersManifest = (over: Partial<PrepModuleManifest> = {}) =>
  manifest({
    id: "numbers.fake",
    takes: [{ name: "recording", kind: "recording" }],
    params: { type: "object", properties: { scale: { type: "integer", default: 1 }, note: { type: "string", default: "" } }, additionalProperties: false },
    ...over,
  });

export const sumsManifest = (over: Partial<PrepModuleManifest> = {}) =>
  manifest({
    id: "sums.fake",
    takes: [{ name: "numbers", kind: "artifact", format: "numbers" }],
    makes: [{ name: "sums", kind: "events", labels: ["total"] }],
    params: { type: "object", properties: { bucket: { type: "integer", default: 10 } }, additionalProperties: false },
    ...over,
  });

/** A throwaway library with one 1000-byte recording `inbox/clip.mp4`, and a RecordingSource over it. */
export async function fixtureLibrary() {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-prep-")));
  const root = path.join(base, "library");
  await mkdir(path.join(root, "inbox"), { recursive: true });
  const real = path.join(root, "inbox", "clip.mp4");
  // Three recordings of 1000 bytes: the one most tests use, and two to queue beside it.
  const names = ["clip.mp4", "two.mp4", "three.mp4"];
  for (const name of names) await writeFile(path.join(root, "inbox", name), Buffer.alloc(1000, 1));
  const library: RecordingSource = {
    read: async (rec) => {
      const [folder, file] = rec.split("/");
      if (folder !== "inbox" || !names.includes(file!)) throw Object.assign(new Error(`The library has no recording "${rec}".`), { status: 404 });
      return { path: rec, folder: folder!, file: file!, kind: "video", seconds: 12, width: 320, height: 180 };
    },
    realPath: async (rec) => (rec.startsWith("inbox/") && names.includes(rec.slice(6)) ? path.join(root, rec) : null),
  };
  const modules = path.join(base, "modules");
  await mkdir(modules);
  const log = path.join(base, "runs.log");
  await writeFile(log, "");
  // The fake modules' scripts append to it; writeModule hands it to each module's environment.
  process.env.RUN_LOG = log;
  return {
    base,
    root,
    real,
    library,
    modules,
    cacheDir: path.join(base, "cache"),
    log,
    /** What ran since the last call, in order. */
    ran: async () => {
      const lines = (await readFile(log, "utf8")).split("\n").filter(Boolean);
      await writeFile(log, "");
      return lines;
    },
  };
}

/** Polls until `ok` is true, or throws after `ms`. */
export async function until(ok: () => boolean | Promise<boolean>, ms = 10_000, what = "the condition"): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
