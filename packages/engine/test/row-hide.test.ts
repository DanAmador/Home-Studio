import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, JobsView, RenderRecord } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A row can be hidden or locked (editor-by-hand 842): hidden, it is out of the picture and the export; both are saved
 * with the edit and undone as one change. The main row plays red and a row above it blue, so the export says which shows.
 */

const LIMIT = 300_000;
const EDIT = "/api/compositions/edit";
const media = new Map<string, Buffer>();
let engine: Engine;
let store: string;

beforeAll(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "homestudio-row-hide-"));
  for (const [colour, seconds] of [["red", 3], ["blue", 1]] as const) {
    const file = path.join(dir, `${colour}.mp4`);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=${colour}:size=640x360:rate=30:duration=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=400:duration=${seconds}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file]);
    media.set(colour, await readFile(file));
  }
  await rm(dir, { recursive: true });
}, LIMIT);

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "none", words: [] }) });
  await ok("POST", "/api/compositions", { name: "edit", shots: [], width: 640, height: 360 });
  for (const colour of media.keys()) {
    await ok("POST", `/api/library/recordings?folder=clips&name=${colour}.mp4`, media.get(colour), { "content-type": "video/mp4" });
    await ok("POST", `${EDIT}/recordings`, { recording: `clips/${colour}.mp4` });
  }
  // Red on the main row from 0 to 3, blue above it from 1 to 2.
  await ok("POST", `${EDIT}/lift`, { slots: ["blue"], at: 1 });
}, LIMIT);

afterEach(async () => {
  vi.unstubAllEnvs();
  await engine.close();
}, LIMIT);

const send = (method: "GET" | "PUT" | "POST" | "PATCH", url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
const ok = async <T = CompositionDetail>(...call: Parameters<typeof send>) => {
  const res = await send(...call);
  expect(res.statusCode, `${call[0]} ${call[1]}: ${res.body}`).toBeLessThan(300);
  return res.json() as T;
};
const row = (name: string, change: { locked?: boolean; hidden?: boolean }) => ok("PATCH", `${EDIT}/rows/${name}`, change);
const rows = async () => (await ok("GET", EDIT)).rows;

/** How much of the picture at `at` seconds is not the colour: 0 to 1. */
function unlike(mp4: string, at: number, [R, G, B]: [number, number, number]): number {
  const pixels = execFileSync("ffmpeg", ["-v", "error", "-ss", String(at), "-i", mp4, "-frames:v", "1", "-vf", "scale=160:90,format=rgb24", "-f", "rawvideo", "-"]);
  expect(pixels.length, `a frame at ${at} s`).toBe(160 * 90 * 3);
  let other = 0;
  for (let i = 0; i < pixels.length; i += 3) if (Math.hypot(pixels[i]! - R, pixels[i + 1]! - G, pixels[i + 2]! - B) > 80) other++;
  return other / (160 * 90);
}
const RED: [number, number, number] = [255, 0, 0];
const BLUE: [number, number, number] = [0, 0, 255];

/** An export of the composition as it is, the `count`th of this test. */
async function exported(label: string, count: number): Promise<string> {
  await ok("POST", "/api/renders", { composition: "edit", quality: "draft", requestedBy: "ui", formats: ["16x9"], languages: ["en"], label });
  const ended = await vi.waitFor(
    async () => {
      const renders = (await ok<JobsView>("GET", "/api/jobs")).ended.filter((j) => j.kind === "render");
      expect(renders).toHaveLength(count);
      return renders;
    },
    { timeout: 200_000, interval: 500 },
  );
  expect(ended.map((j) => j.error)).toEqual(ended.map(() => null));
  const done = (await ok<RenderRecord[]>("GET", "/api/renders?composition=edit")).find((r) => r.label === label);
  expect(done, `the export "${label}"`).toBeDefined();
  return path.join(store, "renders/edit", done!.format ?? "", done!.id, done!.file ?? "render.mp4");
}

describe("a row's lock and eye", () => {
  it("are saved with the edit, each one change Undo takes back", async () => {
    expect(await rows()).toBeUndefined();
    expect((await row("above1", { hidden: true })).rows).toEqual({ hidden: ["above1"] });
    expect((await row("main", { locked: true })).rows).toEqual({ locked: ["main"], hidden: ["above1"] });
    await ok("POST", `${EDIT}/undo`);
    expect(await rows()).toEqual({ hidden: ["above1"] });
    await ok("POST", `${EDIT}/undo`);
    expect(await rows()).toBeUndefined();
    await ok("POST", `${EDIT}/redo`);
    expect(await rows()).toEqual({ hidden: ["above1"] });
  }, LIMIT);

  it("refuse a row there is not, and an eye on a row that has none", async () => {
    for (const [name, change, code] of [["above9", { locked: true }, 404], ["main", { hidden: true }, 400], ["a1", { hidden: true }, 400], ["text", {}, 400]] as const) {
      expect((await send("PATCH", `${EDIT}/rows/${name}`, change)).statusCode, name).toBe(code);
    }
    expect(await rows()).toBeUndefined();
  }, LIMIT);

  it("leave a hidden row above and a hidden text row out of the export, and put them back when shown", async () => {
    // The HyperFrames CLI's package cache and browser live in the real home.
    vi.stubEnv("HOME", userInfo().homedir);
    await ok("PUT", `${EDIT}/cues`, { slot: "red", cue: { id: "red-word", kind: "caption", start: 0.1, duration: 0.8, text: "SEEN WORDS HERE", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null } });

    const shown = await exported("shown", 1);
    expect(unlike(shown, 0.5, RED), "the text over red").toBeGreaterThan(0.01);
    expect(unlike(shown, 1.5, BLUE), "blue above").toBeLessThan(0.01);

    await row("above1", { hidden: true });
    await row("text", { hidden: true });
    const hidden = await exported("hidden", 2);
    expect(unlike(hidden, 0.5, RED), "no text").toBeLessThan(0.001);
    expect(unlike(hidden, 1.5, RED), "no blue").toBeLessThan(0.001);

    await row("above1", { hidden: false });
    await row("text", { hidden: false });
    const again = await exported("again", 3);
    expect(unlike(again, 0.5, RED)).toBeGreaterThan(0.01);
    expect(unlike(again, 1.5, BLUE)).toBeLessThan(0.01);
  }, LIMIT * 2);
});
