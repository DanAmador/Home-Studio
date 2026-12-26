import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { loadavg } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, ExportsView, JobsView, LibraryListing, LibraryReading, ProjectRecordings, ProjectsAnswer, RenderJob } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import type { Renderer } from "../src/renders";
import { createEngine, type Engine, type EngineOptions } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

const COMPOSITIONS = 70;
const FOLDERS = 10;
const PER_FOLDER = 20;
/** The seeded recordings, and the one they are copies of. */
const RECORDINGS = FOLDERS * PER_FOLDER + 1;
const APP = fileURLToPath(new URL("../../app/", import.meta.url));
const UI = fileURLToPath(new URL("../../ui/dist/index.html", import.meta.url));

let store: string;
let made: Awaited<ReturnType<typeof makeProducer>>;
let engine: Engine | null = null;

/** Renders until it is stopped: an export still running when the engine closes. */
const endless: Renderer = {
  version: "t",
  render: (_folder, _entry, _output, _quality, _progress, signal) => new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("stopped")), { once: true })),
};

const start = (over: Partial<EngineOptions> = {}, ffprobe?: string) => {
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", name: "Test Lab", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const words = Array.from({ length: 3000 }, (_, i) => ({ text: `w${i}`, from: i * 0.001, to: i * 0.001 + 0.0005 }));
  return createEngine({
    config: ffprobe ? { ...config, ffprobe } : config,
    adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } },
    commitOf: async () => null,
    transcriber: async () => ({ model: "m", words }) as never,
    renderer: endless,
    ...over,
  });
};
const get = async <T>(url: string): Promise<T> => {
  const answer = await engine!.app.inject({ url });
  expect(answer.statusCode, `${url}: ${answer.body.slice(0, 300)}`).toBe(200);
  return answer.json() as T;
};

/** What a new version, or files put in by hand, leaves to do: every recording is to be probed again. */
async function forgetProbes() {
  for (const folder of await readdir(path.join(store, "library"))) {
    if (folder.startsWith(".")) continue;
    const meta = path.join(store, "library", folder, ".meta");
    for (const file of await readdir(meta)) if (/\.(info\.json|film\.js)$/.test(file)) await rm(path.join(meta, file));
  }
}

// Written by the engine itself: one recording it prepped and one composition it made, then copied with all that is kept beside them.
beforeAll(async () => {
  made = await makeProducer();
  store = await makeStore();
  engine = await start();
  const take = path.join(path.dirname(store), "take.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=4", "-f", "lavfi", "-i", "sine=duration=4", "-pix_fmt", "yuv420p", "-shortest", take]);
  const dropped = await engine.app.inject({ method: "POST", url: "/api/library/recordings?folder=gig&name=take.mp4", payload: await readFile(take), headers: { "content-type": "application/octet-stream" } });
  expect(dropped.statusCode).toBeLessThan(300);
  await vi.waitFor(async () => expect((await get<JobsView>("/api/jobs")).ended.map((j) => `${j.kind} ${j.state}`)).toEqual(["prep done"]), { timeout: 20_000, interval: 200 });
  const shots = Array.from({ length: 8 }, () => ({ producer: "t", shot: "alpha" }));
  expect((await engine.app.inject({ method: "POST", url: "/api/compositions", payload: { name: "c0", shots } })).statusCode).toBeLessThan(300);
  await engine.close();
  engine = null;

  const from = path.join(store, "library/gig");
  const beside = (await readdir(path.join(from, ".meta"))).filter((f) => f.startsWith("take.mp4"));
  const kept = { preserveTimestamps: true };
  await Promise.all(
    Array.from({ length: FOLDERS }, async (_, f) => {
      const to = path.join(store, "library", `gig-${f}`);
      await mkdir(path.join(to, ".meta"), { recursive: true });
      for (let i = 0; i < PER_FOLDER; i++) {
        await cp(path.join(from, "take.mp4"), path.join(to, `take-${i}.mp4`), kept);
        for (const file of beside) await cp(path.join(from, ".meta", file), path.join(to, ".meta", file.replace("take.mp4", `take-${i}.mp4`)), kept);
      }
    }),
  );
  for (let i = 1; i < COMPOSITIONS; i++) await cp(path.join(store, "compositions/c0"), path.join(store, "compositions", `c${i}`), { recursive: true, ...kept });
}, 120_000);

// One engine on the store at a time: a test that failed lets go of it too.
afterEach(async () => {
  await engine?.close();
  engine = null;
});

describe("starting with a full library", () => {
  // A stand-in ffprobe that waits is a shell script.
  it.skipIf(process.platform === "win32")("answers a composition and the projects while the library is still being read, and says how far that is", async () => {
    await forgetProbes();
    const go = path.join(path.dirname(store), "go");
    const held = path.join(path.dirname(store), "held-ffprobe");
    await writeFile(held, `#!/bin/sh\nwhile [ ! -e "${go}" ]; do sleep 0.05; done\nexec ffprobe "$@"\n`);
    await chmod(held, 0o755);
    engine = await start({ startLater: true }, held);
    try {
      expect(await get<LibraryReading>("/api/library-reading")).toEqual({ reading: { done: 0, total: null } });
      await engine.start();
      await vi.waitFor(async () => expect(await get<LibraryReading>("/api/library-reading")).toEqual({ reading: { done: 0, total: RECORDINGS } }), { timeout: 10_000 });

      expect((await get<CompositionDetail>("/api/compositions/c0")).shotsInOrder).toHaveLength(8);
      const { projects } = await get<ProjectsAnswer>("/api/projects-list");
      expect(projects.flatMap((p) => p.folders).reduce((n, f) => n + f.recordings, 0)).toBe(RECORDINGS);
      // What Start editing on a project's page goes by, in the order the page lists them.
      const { recordings } = await get<ProjectRecordings>("/api/projects/gig-1/recordings");
      expect(recordings).toHaveLength(PER_FOLDER);
      // None waited for it: not one recording has been read yet.
      expect(await get<LibraryReading>("/api/library-reading")).toEqual({ reading: { done: 0, total: RECORDINGS } });

      await writeFile(go, "");
      await vi.waitFor(async () => expect(await get<LibraryReading>("/api/library-reading")).toEqual({ reading: null }), { timeout: 60_000, interval: 100 });
      expect((await get<LibraryListing>("/api/library")).folders.flatMap((f) => f.recordings)).toHaveLength(RECORDINGS);
      const listed = (await get<LibraryListing>("/api/library")).folders.find((f) => f.name === "gig-1")!.recordings;
      expect(recordings).toEqual(listed.map((r) => ({ path: r.path, kind: r.kind })));
    } finally {
      await writeFile(go, "");
      await engine.close();
      engine = null;
    }
    const log = await readFile(path.join(store, "logs/engine.log"), "utf8");
    for (const part of ["prep", "compositions", "renders", "runs", "library"]) expect(log).toMatch(new RegExp(`info start: ${part} \\d+ ms`));
  }, 120_000);

  it("lets nothing in before the exports the last engine left are taken up", async () => {
    engine = await start();
    const asked = await engine.app.inject({ method: "POST", url: "/api/renders", payload: { composition: "c0", quality: "draft" } });
    expect(asked.statusCode, asked.body).toBeLessThan(300);
    const mine = (asked.json() as RenderJob[])[0]!.id;
    const waits = (view: ExportsView) => view.exports.map((e) => e.id);
    expect(waits(await get<ExportsView>("/api/exports"))).toContain(mine);
    await engine.close();

    engine = await start({ startLater: true });
    let answered = false;
    const early = get<ExportsView>("/api/exports").then((view) => ((answered = true), view));
    await new Promise((yes) => setTimeout(yes, 200));
    expect(answered).toBe(false);
    await engine.start();
    const view = await early;
    expect(waits(view)).toContain(mine);
    await engine.close();

    // Closed before it ever started: what waits is refused, and the export is still there for the next one.
    engine = await start({ startLater: true });
    const refused = engine.app.inject({ url: "/api/exports" });
    await new Promise((yes) => setTimeout(yes, 50));
    await engine.close();
    expect((await refused).statusCode).toBe(503);
    engine = await start();
    expect(waits(await get<ExportsView>("/api/exports"))).toContain(mine);
    await engine.close();
    engine = null;
  }, 60_000);

  // The app as it is started, from its first line: loading the program counts too.
  it.runIf(process.env.HOMESTUDIO_TIMED === "1")("serves the first page within 5 seconds and the project list within 8", async () => {
    await forgetProbes();
    const slow = Number(process.env.HOMESTUDIO_HAND_SLOW || 1);
    const port = await new Promise<number>((yes) => {
      const free = createServer().listen(0, "127.0.0.1", () => {
        const { port } = free.address() as { port: number };
        free.close(() => yes(port));
      });
    });
    const base = path.dirname(store);
    const file = path.join(base, "homestudio.config.json");
    await writeFile(file, JSON.stringify({ port, store, cacheDir: path.join(base, "cache"), configuration: "everything", producers: [] }));
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("HOMESTUDIO_") && !name.startsWith("VITEST") && name !== "NODE_ENV"));
    const began = performance.now();
    const app = spawn(process.execPath, ["--import", pathToFileURL(path.join(APP, "node_modules/tsx/dist/loader.mjs")).href, "src/main.ts"], { cwd: APP, env: { ...env, HOMESTUDIO_CONFIG: file, HOMESTUDIO_NO_OPEN: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    for (const out of [app.stdout, app.stderr]) out.on("data", (d) => (said += d));
    const ended = new Promise<void>((yes) => app.once("exit", () => yes()));
    try {
      const reach = async (url: string): Promise<Response> => {
        for (;;) {
          if (app.exitCode !== null) throw new Error(`HomeStudio stopped: ${said}`);
          const answer = await fetch(`http://127.0.0.1:${port}${url}`).catch(() => null);
          if (answer) return answer;
          await new Promise((yes) => setTimeout(yes, 20));
        }
      };
      // The screens when they are built, else the guide: a page of the program's own, by the same server.
      const page = await reach(existsSync(UI) ? "/" : "/guide/");
      expect(page.status).toBe(200);
      expect(await page.text()).toMatch(/^<!doctype html>/i);
      const first = performance.now() - began;
      const list = await reach("/api/projects-list");
      expect(list.status).toBe(200);
      const { projects } = (await list.json()) as ProjectsAnswer;
      const second = performance.now() - began;
      expect(projects.flatMap((p) => p.compositions)).toHaveLength(COMPOSITIONS);
      process.stderr.write(`first page ${Math.round(first)} ms, project list ${Math.round(second)} ms, load ${loadavg()[0]!.toFixed(1)}\n`);
      expect(first).toBeLessThan(5_000 * slow);
      expect(second).toBeLessThan(8_000 * slow);
    } finally {
      app.kill("SIGTERM");
      await ended;
    }
    const lines = (await readFile(path.join(store, "logs/engine.log"), "utf8")).split("\n").filter((l) => l.includes("start: "));
    process.stderr.write(`${lines.slice(-10).map((l) => l.slice(l.indexOf("start: "))).join("\n")}\n`);
    for (const part of ["configuration", "parts"]) expect(lines.some((l) => l.includes(`start: ${part} `))).toBe(true);
  }, 120_000);
});
