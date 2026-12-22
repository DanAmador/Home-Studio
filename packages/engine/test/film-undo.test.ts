import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import type { EditEntry } from "../src/compositions/edits";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A scene made before the film was shared, corrected when the player reads its composition (prep-recipes#172), is a follow:
 * Undo passes over it to the owner's own change, and the next read of the player finds the scene right and writes nothing, so
 * Redo stays and the log doesn't grow. Needs ffmpeg on PATH.
 */

let engine: Engine | null = null;

afterEach(async () => {
  await engine?.close();
  engine = null;
});

it("lets Undo take back the owner's change past the film corrected on open, and corrects it only once", async () => {
  const made = await makeProducer();
  const store = await makeStore();
  const media = path.join(path.dirname(store), "media-film-undo");
  await mkdir(media, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30000/1001:duration=2", "-pix_fmt", "yuv420p", path.join(media, "ntsc.mp4")]);
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const start = () => createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, transcriber: async () => ({ model: "m", words: [] }) });
  const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) => engine!.app.inject({ method, url, payload: payload as never });
  const folder = path.join(store, "compositions", "devlog");
  const history = async () => ((await call("GET", "/api/compositions/devlog")).json() as CompositionDetail).history!;
  const log = async () => (await readFile(path.join(folder, "edits.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as EditEntry);
  const open = () => call("GET", "/api/compositions/devlog/files/index.html");

  engine = await start();
  await call("POST", "/api/compositions", { name: "devlog", shots: [], width: 1280, height: 720 });
  await engine.app.inject({ method: "POST", url: "/api/library/recordings?folder=devlog&name=ntsc.mp4", payload: await readFile(path.join(media, "ntsc.mp4")), headers: { "content-type": "video/mp4" } });
  await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/ntsc.mp4" });
  // The scene as the commits before the shared film wrote it.
  const sceneFile = path.join(folder, "compositions", "ntsc.html");
  await writeFile(sceneFile, (await readFile(sceneFile, "utf8")).replace(/\s*<script src="refs\/library\/devlog\/\.meta\/ntsc\.mp4\.film\.js"><\/script>/, ""));
  await writeFile(path.join(folder, "shots", "ntsc", "data.js"), 'window.__homestudioData = window.__homestudioData || {};\nwindow.__homestudioData["ntsc"] = {"fps":30,"width":1280,"height":720,"rows":[]};\n');
  await engine.close();

  // An engine started on that store: the owner's own change, then the composition opened in the player.
  engine = await start();
  expect((await call("PATCH", "/api/compositions/devlog", { title: "Owner's title" })).statusCode).toBe(200);
  await open();
  const settled = (await log()).at(-1)!;
  expect(settled).toMatchObject({ kind: "follow", label: "its recordings' films by reference", by: "engine", files: ["compositions/ntsc.html"] });
  expect((await readFile(sceneFile, "utf8")).includes("ntsc.mp4.film.js")).toBe(true);

  // Undo takes back the owner's change, not the engine's.
  const undone = await call("POST", "/api/compositions/devlog/undo");
  expect(undone.statusCode, undone.body).toBe(200);
  expect((undone.json() as { undid: string }).undid).not.toBe("its recordings' films by reference");
  const lines = (await log()).length;
  await open();
  // The scene is right, so opening it again writes nothing: Redo still holds the owner's change.
  expect((await log()).length).toBe(lines);
  expect((await history()).redo).toBe((undone.json() as { undid: string }).undid);
  expect((await readFile(sceneFile, "utf8")).includes("ntsc.mp4.film.js")).toBe(true);
});
