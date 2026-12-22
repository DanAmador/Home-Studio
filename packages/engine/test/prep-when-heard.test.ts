import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import type { CompositionDetail, JobsView } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";
import { until } from "./prep-fixtures";

/**
 * A recording put on a cut while its folder's prep runs takes its words as soon as the prep's words step is done with,
 * not when the whole prep is (prep-recipes#176 F6): a stand-up's prep goes on to Vision and Claude after the words.
 */

let engine: Engine | null = null;
afterEach(async () => {
  await engine?.close();
  engine = null;
});

it("add_recording takes the words when the words step is done, while a slow step after it still runs", async () => {
  const media = await mkdtemp(path.join(tmpdir(), "media-"));
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=3:c=pink:a=0.5", "-ac", "1", path.join(media, "voiceover.wav")]);
  // slow.fake reads the words and waits for the test to let it go.
  const mods = await mkdtemp(path.join(tmpdir(), "mods-"));
  const release = path.join(mods, "release");
  await mkdir(path.join(mods, "slow.fake"), { recursive: true });
  await writeFile(
    path.join(mods, "slow.fake", "prep-module.json"),
    JSON.stringify({ id: "slow.fake", version: "1.0.0", name: "slow", capability: "slow", priority: 50, takes: [{ name: "words", kind: "words" }], makes: [{ name: "slow", kind: "artifact", format: "slow" }], params: { type: "object", properties: {} }, requires: {}, run: { command: ["node", "run.mjs"] } }),
  );
  await writeFile(
    path.join(mods, "slow.fake", "run.mjs"),
    `import { existsSync, readFileSync, writeFileSync } from "node:fs"; const req = JSON.parse(readFileSync(0, "utf8")); while (!existsSync(${JSON.stringify(release)})) await new Promise((r) => setTimeout(r, 25)); writeFileSync(req.outputs.slow, "{}"); console.log(JSON.stringify({ done: {} }));`,
  );
  const made = await makeProducer();
  const store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({
    config,
    adapters: { fake: { create: () => fake } },
    commitOf: async () => null,
    transcriber: async () => ({ model: "m", words: [{ id: "w0", text: "Hi", start: 0, end: 0.5 }] }),
    prep: { moduleFolders: [mods] },
  });
  const e = engine;
  const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => e.app.inject({ method, url, payload: payload as never });
  const jobs = async () => ((await call("GET", "/api/jobs")).json() as JobsView).lanes.preps;

  expect((await call("PUT", "/api/preps/standup", { id: "standup", name: "Stand-up", steps: [{ id: "probe", capability: "probe" }, { id: "audio", capability: "audio" }, { id: "hear", capability: "words" }, { id: "slow", capability: "slow" }] })).statusCode).toBe(200);
  expect((await call("PUT", "/api/library/folders/devlog/prep-binding", { prep: "standup" })).statusCode).toBe(200);
  expect((await call("POST", "/api/compositions", { name: "devlog", shots: [], width: 320, height: 180 })).statusCode).toBe(201);
  const dropped = await e.app.inject({ method: "POST", url: "/api/library/recordings?folder=devlog&name=voiceover.wav", payload: await readFile(path.join(media, "voiceover.wav")), headers: { "content-type": "application/octet-stream" } });
  expect(dropped.statusCode, dropped.body).toBe(201);
  const added = await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/voiceover.wav" });
  expect(added.statusCode, added.body).toBe(201);

  // The voice's words land while the slow step is still running.
  const transcript = async () => ((await call("GET", "/api/compositions/devlog")).json() as CompositionDetail).audio.files[0]?.transcript.state;
  await until(async () => (await transcript()) === "done", 10_000, "the voice's words");
  const live = await jobs();
  expect(live).toHaveLength(1);
  expect(live[0]!.steps.find((s) => s.id === "slow")?.state).toBe("running");
  expect(existsSync(release)).toBe(false);

  await writeFile(release, "");
  await until(async () => (await jobs()).length === 0, 15_000, "the prep to end");
});
