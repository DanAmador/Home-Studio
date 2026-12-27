import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { CompositionDetail, JobsView, Recording, RenderRecord } from "@homestudio/contract/api";
import { PHOTO_SECONDS } from "@homestudio/contract/hand-edits";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A photo on the timeline like a clip (editor-by-hand 839): 5 seconds without sound, as long as it's made, and shown whole
 * over a soft copy of itself where its shape isn't the video's. The photos are files as a camera writes them, each a colour at
 * its top and another at its bottom, so a picture shows whether it is whole.
 */

// A machine of GitHub's has no graphics chip: its Mac takes over four minutes for the two exports.
const EXPORTS = process.env.CI ? 600_000 : 240_000;
const LIMIT = EXPORTS + 60_000;
const EDIT = "/api/compositions/edit";
const media = new Map<string, Buffer>();
/** A JPEG with the mark a phone held upright writes (EXIF orientation 6): stored on its side, shown a quarter turn to the right. */
function turned(jpg: Buffer): Buffer {
  const exif = Buffer.from("457869660000" + "49492a0008000000" + "0100" + "120103000100000006000000" + "00000000", "hex");
  const head = Buffer.from([0xff, 0xe1, 0, exif.length + 2]);
  return Buffer.concat([jpg.subarray(0, 2), head, exif, jpg.subarray(2)]);
}
let engine: Engine;
let store: string;

beforeAll(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "homestudio-photo-"));
  const make = async (file: string, ...args: string[]) => {
    execFileSync("ffmpeg", ["-v", "error", "-y", ...args, path.join(dir, file)]);
    media.set(file, await readFile(path.join(dir, file)));
  };
  await make("clip.mp4", "-f", "lavfi", "-i", "color=c=white:size=640x360:rate=30:duration=2", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest");
  const two = (size: string) => ["-f", "lavfi", "-i", `color=c=red:size=${size}`, "-f", "lavfi", "-i", `color=c=blue:size=${size}`, "-filter_complex", "vstack", "-frames:v", "1"];
  await make("tall.jpg", ...two("400x400"), "-pix_fmt", "yuvj444p", "-q:v", "2");
  await make("wide.png", ...two("640x180"));
  // Stored in the video's own shape, red on the left: turned, it stands upright with red at its top.
  await make("phone.jpg", "-f", "lavfi", "-i", "color=c=red:size=320x360", "-f", "lavfi", "-i", "color=c=blue:size=320x360", "-filter_complex", "hstack", "-frames:v", "1", "-pix_fmt", "yuvj444p", "-q:v", "2");
  media.set("phone.jpg", turned(media.get("phone.jpg")!));
  await rm(dir, { recursive: true });
}, LIMIT);

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "none", words: [] }) });
  await ok("POST", "/api/compositions", { name: "edit", shots: [], width: 640, height: 360 });
  for (const [file, type] of [["clip.mp4", "video/mp4"], ["tall.jpg", "image/jpeg"], ["wide.png", "image/png"], ["phone.jpg", "image/jpeg"]] as const) await ok("POST", `/api/library/recordings?folder=mine&name=${file}`, media.get(file), { "content-type": type });
  await ok("POST", `${EDIT}/recordings`, { recordings: [{ recording: "mine/clip.mp4", as: "a" }, { recording: "mine/clip.mp4", as: "b" }] });
}, LIMIT);

afterEach(async () => {
  vi.unstubAllEnvs();
  await engine.close();
}, LIMIT);

const send = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
const ok = async <T = CompositionDetail>(...call: Parameters<typeof send>) => {
  const res = await send(...call);
  expect(res.statusCode, `${call[0]} ${call[1]}: ${res.body}`).toBeLessThan(300);
  return res.json() as T;
};
const lies = (d: CompositionDetail) => d.shotsInOrder.map((s) => [s.slot, s.start, s.seconds, s.head]);
const kept = (name: string) => readFile(path.join(store, "compositions/edit", name), "utf8");

it("goes in between two clips for 5 seconds without sound, and is made as long as asked, split, moved up, taken back and copied", async () => {
  const sounds = (await ok("GET", EDIT)).audio.clips.length;
  // A composition from before photos has an older runtime, which would crop one.
  await writeFile(path.join(store, "compositions/edit/.hyper/homestudio-cues.js"), "/* older */");
  let d = await ok("POST", `${EDIT}/recordings`, { recordings: [{ recording: "mine/tall.jpg", as: "photo" }], before: "b" });
  expect(await kept(".hyper/homestudio-cues.js")).not.toBe("/* older */");
  expect(lies(d)).toEqual([["a", 0, 2, 0], ["photo", 2, PHOTO_SECONDS, 0], ["b", 7, 2, 0]]);
  expect(d.audio.clips).toHaveLength(sounds);
  const photo = d.shotsInOrder[1]!;
  expect(photo.recording).toBe("mine/tall.jpg");
  expect(photo.footageSeconds).toBeUndefined();
  expect(photo.noFootage).toBeUndefined();

  d = await ok("PUT", `${EDIT}/scenes/photo/length`, { seconds: 20 });
  expect(lies(d)[1]).toEqual(["photo", 2, 20, 0]);
  d = await ok("POST", `${EDIT}/scenes/photo/split`, { at: 8, next: "rest" });
  expect(lies(d)).toEqual([["a", 0, 2, 0], ["photo", 2, 8, 0], ["rest", 10, 12, 8], ["b", 22, 2, 0]]);
  // Its start let out again, and its end past where it was first cut.
  d = await ok("PUT", `${EDIT}/scenes/rest/head`, { head: 5 });
  d = await ok("PUT", `${EDIT}/scenes/rest/length`, { seconds: 40 });
  expect(lies(d)[2]).toEqual(["rest", 10, 40, 5]);
  d = await ok("POST", `${EDIT}/lift`, { slots: ["rest"], row: 1, at: 1 });
  expect(d.above).toMatchObject([{ slot: "rest", row: 1, start: 1 }]);
  await ok("POST", `${EDIT}/undo`);
  d = await ok("GET", EDIT);
  expect(lies(d)[2]).toEqual(["rest", 10, 40, 5]);
  d = await ok("POST", `${EDIT}/paste`, { clips: [{ slot: "photo", as: "twin" }], after: "b" });
  expect(lies(d).at(-1)).toEqual(["twin", 52, 8, 0]);
  expect(d.shotsInOrder.at(-1)).toMatchObject({ recording: "mine/tall.jpg" });
  expect(d.audio.clips).toHaveLength(sounds);
}, LIMIT);

it("goes at the end with the first route too, and not in a sound row nor as a part", async () => {
  const composition = await ok("POST", `${EDIT}/recordings`, { recording: "mine/wide.png" });
  expect(lies(composition).at(-1)).toEqual(["wide", 4, PHOTO_SECONDS, 0]);
  for (const [body, why] of [[{ recordings: [{ recording: "mine/wide.png" }], start: 30, track: 1 }, /no sound/], [{ recordings: [{ recording: "mine/wide.png", span: { from: 0, to: 2 } }] }, /is a photo/]] as const) {
    const res = await send("POST", `${EDIT}/recordings`, body);
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatch(why);
  }
}, LIMIT);

it("is as large as it is seen when a phone turned it, also one the library learned before it read the turn", async () => {
  const size = async () => {
    const r = await ok<Recording>("GET", "/api/library/recordings/mine/phone.jpg");
    return [r.width, r.height];
  };
  expect(await size()).toEqual([360, 640]);
  const info = path.join(store, "library/mine/.meta/phone.jpg.info.json");
  await writeFile(info, JSON.stringify({ ...JSON.parse(await readFile(info, "utf8")), width: 640, height: 360, rotation: null }));
  expect(await size()).toEqual([360, 640]);
  expect(JSON.parse(await readFile(info, "utf8"))).toMatchObject({ width: 360, height: 640, rotation: -90 });
}, LIMIT);

/** The colour of a spot of the picture, shares of its width and height, `at` seconds in. */
function colour(mp4: string, at: number, x: number, y: number): number[] {
  return [...execFileSync("ffmpeg", ["-v", "error", "-ss", String(at), "-i", mp4, "-frames:v", "1", "-vf", `crop=8:8:(iw-8)*${x}:(ih-8)*${y},scale=1:1,format=rgb24`, "-f", "rawvideo", "-"])];
}
const RED = [255, 0, 0];
const BLUE = [0, 0, 255];
const far = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]!));

it("is in the export: made 20 seconds, split and faded in and out of, whole over a soft copy of itself, wide and tall", async () => {
  // The HyperFrames CLI's package cache and browser live in the real home.
  vi.stubEnv("HOME", userInfo().homedir);
  await ok("POST", `${EDIT}/recordings`, { recordings: [{ recording: "mine/tall.jpg", as: "photo" }, { recording: "mine/wide.png", as: "flat" }], before: "b" });
  await ok("POST", `${EDIT}/recordings`, { recordings: [{ recording: "mine/phone.jpg", as: "phone" }], after: "b" });
  await ok("PUT", `${EDIT}/scenes/photo/length`, { seconds: 20 });
  await ok("POST", `${EDIT}/scenes/photo/split`, { at: 8, next: "rest" });
  // White fades into the tall photo, and the wide one into white.
  await ok("PUT", `${EDIT}/scenes/photo/joint`, { transition: "crossfade", blend: 0.4 });
  await ok("PUT", `${EDIT}/scenes/b/joint`, { transition: "crossfade", blend: 0.8 });
  await ok("POST", `${EDIT}/formats`, { width: 360, height: 640 });
  await ok("POST", "/api/renders", { composition: "edit", quality: "draft", requestedBy: "ui", formats: ["16x9", "9x16"] });
  const ended = await vi.waitFor(
    async () => {
      const jobs = (await ok<JobsView>("GET", "/api/jobs")).ended.filter((j) => j.kind === "render");
      expect(jobs).toHaveLength(2);
      return jobs;
    },
    { timeout: EXPORTS, interval: 500 },
  );
  expect(ended.map((j) => [j.state, j.error])).toEqual(ended.map(() => ["done", null]));
  const done = await ok<RenderRecord[]>("GET", "/api/renders?composition=edit");
  const file = (format: string) => {
    const r = done.find((x) => x.format === format)!;
    return path.join(store, "renders/edit", format, r.id, r.file ?? "render.mp4");
  };
  // A soft copy: the photo's colour there, much darker, and not black.
  const soft = (rgb: number[], of: number[], what: string) => {
    const i = of.indexOf(255);
    expect(rgb[i], `${what}: ${rgb}`).toBeGreaterThan(60);
    expect(rgb[i], `${what}: ${rgb}`).toBeLessThan(190);
    expect(Math.max(...rgb.filter((_, k) => k !== i)), `${what}: ${rgb}`).toBeLessThan(60);
  };
  const near = (rgb: number[], of: number[], what: string) => expect(far(rgb, of), `${what}: ${rgb}`).toBeLessThan(80);
  const [wide, tall] = [file("16x9"), file("9x16")];
  // Part white and part the photo's red, while one fades into the other.
  for (const at of [2.2, 27.4]) {
    const [r, g, b] = colour(wide, at, 0.5, 0.2) as [number, number, number];
    expect(r, `at ${at}: ${[r, g, b]}`).toBeGreaterThan(200);
    for (const v of [g, b]) expect(v > 30 && v < 225, `at ${at}: ${[r, g, b]}`).toBe(true);
  }
  // White to 2 s, the tall photo to 22 (cut at 10), the wide one to 27, white after.
  for (const mp4 of [wide, tall]) for (const at of [1, 28]) near(colour(mp4, at, 0.5, 0.5), [255, 255, 255], `${mp4} at ${at}`);
  for (const at of [2.5, 9.8, 10.2, 21.5]) {
    near(colour(wide, at, 0.5, 0.02), RED, `wide, top at ${at}`);
    near(colour(wide, at, 0.5, 0.98), BLUE, `wide, bottom at ${at}`);
    soft(colour(wide, at, 0.05, 0.1), RED, `wide, side at ${at}`);
    soft(colour(wide, at, 0.95, 0.9), BLUE, `wide, side at ${at}`);
  }
  // Of the video's own shape it fills the picture to its corners.
  near(colour(wide, 25, 0, 0), RED, "wide, the wide photo's corner");
  near(colour(wide, 25, 1, 1), BLUE, "wide, the wide photo's corner");
  // The phone's, stored in the video's shape and seen upright: from 29 s, whole between its soft sides, and filling the tall one.
  near(colour(wide, 31, 0.5, 0.02), RED, "wide, the phone's top");
  near(colour(wide, 31, 0.5, 0.98), BLUE, "wide, the phone's bottom");
  soft(colour(wide, 31, 0.05, 0.1), RED, "wide, beside the phone's");
  soft(colour(wide, 31, 0.95, 0.9), BLUE, "wide, beside the phone's");
  near(colour(tall, 31, 0, 0), RED, "tall, the phone's corner");
  near(colour(tall, 31, 1, 1), BLUE, "tall, the phone's corner");
  // In the tall one each is whole too: nothing of it is cut off (1:2 in 9:16 leaves a little at the sides).
  for (const at of [9.8, 21.5]) {
    near(colour(tall, at, 0.08, 0.02), RED, `tall, top at ${at}`);
    near(colour(tall, at, 0.92, 0.98), BLUE, `tall, bottom at ${at}`);
  }
  near(colour(tall, 25, 0.02, 0.45), RED, "tall, the wide photo");
  near(colour(tall, 25, 0.98, 0.55), BLUE, "tall, the wide photo");
  soft(colour(tall, 25, 0.5, 0.05), RED, "tall, above the wide photo");
  soft(colour(tall, 25, 0.5, 0.95), BLUE, "tall, under the wide photo");
}, LIMIT);
