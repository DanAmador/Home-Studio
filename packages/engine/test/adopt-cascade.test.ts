import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import type { JobsView } from "@homestudio/contract/api";
import type { PrepRecord } from "@homestudio/contract/prep";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";
import { until } from "./prep-fixtures";

/**
 * A library from before preps keeps what it learned (prep-recipes#176 F2): a recording whose transcript was adopted is
 * not heard again when another step needs the 16 kHz sound and it is made again, since a transient output is known by
 * the key of the step that makes it and not by its bytes; and words heard again that come out the same leave every
 * step after them a hit (the transcript's madeAt is not what tells one transcript from another).
 */

let media: string;
let mods: string;
let store: string;
let engine: Engine;
let cacheDir: string;
let heard: string[];
let listened: string;

const listenModule = (id: string, take: { name: string; kind: string; format?: string }) => ({
  id,
  version: "1.0.0",
  name: id,
  capability: id.split(".")[0],
  priority: 50,
  takes: [take],
  makes: [{ name: id.split(".")[0], kind: "artifact", format: id.split(".")[0] }],
  params: { type: "object", properties: {} },
  requires: {},
  run: { command: ["node", "run.mjs"] },
});
// The log path is written into the script: a prep module runs with a small environment, not this process's.
const listenScript = (name: string) =>
  `import { appendFileSync, readFileSync, writeFileSync } from "node:fs"; const req = JSON.parse(readFileSync(0, "utf8")); const input = Object.values(req.inputs)[0]; readFileSync(input.file); appendFileSync(${JSON.stringify(listened)}, "${name}\\n"); writeFileSync(Object.values(req.outputs)[0], "{}"); console.log(JSON.stringify({ done: {} }));`;

beforeAll(async () => {
  media = await mkdtemp(path.join(tmpdir(), "media-"));
  listened = path.join(await mkdtemp(path.join(tmpdir(), "listened-")), "log");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=3", "-f", "lavfi", "-i", "anoisesrc=d=3:c=pink:a=0.5", "-pix_fmt", "yuv420p", "-shortest", path.join(media, "camera.mp4")]);
  mods = await mkdtemp(path.join(tmpdir(), "mods-"));
  for (const [id, take] of [
    ["listen.fake", { name: "audio", kind: "artifact", format: "pcm-16k-mono" }],
    ["count.fake", { name: "words", kind: "words" }],
  ] as const) {
    await mkdir(path.join(mods, id), { recursive: true });
    await writeFile(path.join(mods, id, "prep-module.json"), JSON.stringify(listenModule(id, take)));
    await writeFile(path.join(mods, id, "run.mjs"), listenScript(id));
  }
});

beforeEach(async () => {
  heard = [];
  await writeFile(listened, "");
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  cacheDir = config.cacheDir;
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({
    config,
    adapters: { fake: { create: () => fake } },
    commitOf: async () => null,
    transcriber: async (audio: string) => {
      heard.push(audio);
      return { model: "m", words: [{ id: "w0", text: "Hi", start: 0, end: 0.5 }] };
    },
    prep: { moduleFolders: [mods] },
  });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const idle = () => until(async () => ((await call("GET", "/api/jobs")).json() as JobsView).lanes.preps.length === 0, 15_000, "the preps to end");
const ran = async () => (await readFile(listened, "utf8")).split("\n").filter(Boolean);
const meta = () => path.join(store, "library", "devlog", ".meta", "camera.mp4");

async function bring(): Promise<void> {
  const res = await engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=devlog&name=camera.mp4`, payload: await readFile(path.join(media, "camera.mp4")), headers: { "content-type": "application/octet-stream" } });
  expect(res.statusCode, res.body).toBe(201);
  await idle();
  expect(heard).toHaveLength(1);
}

it("an adopted transcript is not heard again once the sound is made for another step", async () => {
  await bring();
  // A library from before preps: sidecars, no record, no cached sound.
  await rm(`${meta()}.prep.json`);
  await rm(`${meta()}.tracks.json`);
  await rm(path.join(cacheDir, "prep"), { recursive: true, force: true });
  const put = await call("PUT", "/api/preps/plus", { id: "plus", name: "Plus", steps: [{ id: "probe", capability: "probe" }, { id: "audio", capability: "audio" }, { id: "peaks", capability: "peaks" }, { id: "words", capability: "words" }, { id: "listen", capability: "listen" }] });
  expect(put.statusCode, put.body).toBe(200);

  const first = await call("POST", "/api/library/recordings/devlog/camera.mp4/prep", { recipe: "plus" });
  expect(first.statusCode, first.body).toBe(202);
  await idle();
  expect(heard).toHaveLength(1);
  expect(await ran()).toEqual(["listen.fake"]);
  const record = JSON.parse(await readFile(`${meta()}.prep.json`, "utf8")) as PrepRecord;
  expect(record.steps.words?.state).toBe("done");
  expect(record.steps.listen?.state).toBe("done");

  // Asked again, every step is a hit: nothing is heard, nothing listens.
  const second = await call("POST", "/api/library/recordings/devlog/camera.mp4/prep", { recipe: "plus" });
  expect(second.statusCode, second.body).toBe(200);
  await idle();
  expect(heard).toHaveLength(1);
  expect(await ran()).toEqual(["listen.fake"]);

  // The sound gone from the cache and the listening forced: the sound is made again, and the words still stand.
  await rm(path.join(cacheDir, "prep"), { recursive: true, force: true });
  const forced = await call("POST", "/api/library/recordings/devlog/camera.mp4/prep", { recipe: "plus", steps: ["listen"], force: true });
  expect(forced.statusCode, forced.body).toBe(202);
  await idle();
  expect(await ran()).toEqual(["listen.fake", "listen.fake"]);
  const third = await call("POST", "/api/library/recordings/devlog/camera.mp4/prep", { recipe: "plus" });
  expect(third.statusCode, third.body).toBe(200);
  expect(heard).toHaveLength(1);
});

it("words heard again that come out the same leave the steps after them a hit", async () => {
  await bring();
  const put = await call("PUT", "/api/preps/counted", { id: "counted", name: "Counted", steps: [{ id: "probe", capability: "probe" }, { id: "audio", capability: "audio" }, { id: "words", capability: "words" }, { id: "count", capability: "count" }] });
  expect(put.statusCode, put.body).toBe(200);
  const first = await call("POST", "/api/library/recordings/devlog/camera.mp4/prep", { recipe: "counted" });
  expect(first.statusCode, first.body).toBe(202);
  await idle();
  expect(await ran()).toEqual(["count.fake"]);
  const before = await readFile(`${meta()}.transcript.json`, "utf8");

  // A little later, so a new madeAt would differ.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const again = await call("POST", "/api/library/recordings/devlog/camera.mp4/prep", { recipe: "counted", steps: ["words"], force: true });
  expect(again.statusCode, again.body).toBe(202);
  await idle();
  expect(heard.length).toBeGreaterThan(1);
  expect(await readFile(`${meta()}.transcript.json`, "utf8")).toBe(before);
  const after = await call("POST", "/api/library/recordings/devlog/camera.mp4/prep", { recipe: "counted" });
  expect(after.statusCode, after.body).toBe(200);
  await idle();
  expect(await ran()).toEqual(["count.fake"]);
});
