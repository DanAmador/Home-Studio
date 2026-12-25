import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, RenderRecord } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { hyperframesRenderer } from "../src/renders";
import { FakeProducer } from "./fake-producer";
import { makeStore } from "./fixtures";

/**
 * The real HyperFrames CLI (the pin in `compositions/check.ts`) rendering a composition whose clip is a
 * reference. Following a link out of a project is not a
 * HyperFrames contract (its bundler refuses links on purpose), so this is what fails if an upgrade
 * closes it, instead of a devlog. It needs ffmpeg, the CLI (npx fetches it once) and a minute, so it
 * runs only when asked: `HOMESTUDIO_CLI_TESTS=1 pnpm --filter @homestudio/engine test refs-render`.
 */
const asked = process.env.HOMESTUDIO_CLI_TESTS === "1";
// The suite gives each file a home of its own; the CLI's package cache and its browser live in the real one.
if (asked) process.env.HOME = userInfo().homedir;

let engine: Engine | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  await engine?.close();
});

/** The middle pixel of a render's first frame, as red, green, blue. */
const pixelOf = (video: string): number[] => [...execFileSync("ffmpeg", ["-loglevel", "error", "-i", video, "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1024 })];

describe.skipIf(!asked)("a composition whose clip is a reference", () => {
  it("renders at 16:9 and 9:16 with HyperFrames reading the clip through a link, and leaves no link or copy behind", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "homestudio-refs-render-"));
    const project = path.join(root, "project");
    const shots = path.join(project, "shots");
    const shot = path.join(shots, "red");
    await mkdir(shot, { recursive: true });
    // A solid red clip, 1 second at 30 fps: whatever the render shows of it can only come from this file.
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=red:size=640x360:rate=30:duration=1", "-pix_fmt", "yuv420p", path.join(shot, "clip.mp4")]);
    await writeFile(path.join(shot, "manifest.json"), JSON.stringify({ recipe: "red.mjs", parameters: {}, commit: "c0ffee", fps: 30, width: 640, height: 360, frames: 30, filmedAt: "2026-10-09T12:00:00.000Z" }));
    await writeFile(path.join(shot, "data.json"), "[]");

    const store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: project, shotsDir: shots }] }, project, {});
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
    const call = (method: "GET" | "POST", url: string, payload?: unknown) => engine!.app.inject({ method, url, payload: payload as never });

    expect((await call("POST", "/api/compositions", { name: "red", shots: [{ producer: "t", shot: "red" }] })).statusCode).toBe(201);
    expect((await call("POST", "/api/compositions/red/formats", { width: 360, height: 640 })).statusCode).toBe(201);
    const folder = path.join(store, "compositions", "red");
    expect(existsSync(path.join(folder, "shots", "red", "clip.mp4"))).toBe(false);

    await call("POST", "/api/renders", { composition: "red", quality: "draft", requestedBy: "ui" });
    await vi.waitFor(async () => expect(((await call("GET", "/api/renders?composition=red")).json() as RenderRecord[]).length).toBe(2), { timeout: 240_000, interval: 2000 });
    const records = (await call("GET", "/api/renders?composition=red")).json() as RenderRecord[];
    expect(records.map((r) => r.format).sort()).toEqual(["16x9", "9x16"]);
    for (const r of records) {
      const [red, green, blue] = pixelOf(path.join(store, "renders", "red", r.format ?? "", r.id, r.file ?? "render.mp4"));
      expect(red, `${r.format}: the clip is in the picture`).toBeGreaterThan(150);
      expect(green).toBeLessThan(90);
      expect(blue).toBeLessThan(90);
    }
    expect(existsSync(path.join(folder, "refs"))).toBe(false);
    expect(((await call("GET", "/api/compositions/red")).json() as CompositionDetail).footage[0]).toMatchObject({ present: true });
  }, 300_000);
});

describe.skipIf(!asked)("footage the renderer may not read (editor-by-hand 817)", () => {
  // In a folder that starts with a dot HyperFrames refuses it even when told it may play files from outside.
  it.each([
    ["a video", "take 1.mp4", (src: string) => `<video id="v" class="clip" data-start="0" data-duration="0.2" data-track-index="0" muted playsinline src="${src}"></video>`],
    ["a stylesheet's picture", "back drop.png", (src: string) => `<div id="v" class="clip" data-start="0" data-duration="0.2" data-track-index="0" style="width:320px;height:180px;background:url('${src}')"></div>`],
  ])("fails the export, not a black picture, for %s", async (_what, name, html) => {
    const root = await mkdtemp(path.join(tmpdir(), "homestudio-left-out-"));
    const folder = path.join(root, "video");
    await mkdir(path.join(root, ".hidden"));
    await mkdir(path.join(folder, "refs", "library", "D"), { recursive: true });
    const kept = path.join(root, ".hidden", name);
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=red:size=320x180:rate=30:duration=1", ...(name.endsWith("png") ? ["-frames:v", "1"] : ["-pix_fmt", "yuv420p"]), kept]);
    await symlink(kept, path.join(folder, "refs", "library", "D", name));
    await writeFile(
      path.join(folder, "index.html"),
      `<!doctype html><html><head><meta charset="utf-8" /></head><body style="margin:0"><div id="root" data-composition-id="main" data-start="0" data-duration="0.2" data-width="320" data-height="180">${html(`refs/library/D/${encodeURIComponent(name)}`)}</div><script>window.__timelines = window.__timelines || {}; window.__timelines["main"] = { duration: () => 0.2, seek() {}, pause() {}, play() {}, time: () => 0, totalTime() {} };</script></body></html>`,
    );
    // The CLI writes the folder down as trusted: in a list of this test's, not the user's own.
    vi.stubEnv("HYPERFRAMES_CONFIG_DIR", path.join(root, "config"));
    await expect(hyperframesRenderer().render(folder, "index.html", path.join(root, "out.mp4"), "draft", () => undefined, new AbortController().signal, true)).rejects.toThrow(`The video renderer can't use refs/library/D/${name}: it may not read the folder`);
  }, 120_000);
});
