import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { PrepRecipe, PrepRecord } from "@homestudio/contract/prep";
import { PrepCatalog } from "../src/prep/catalog";
import { PrepRunner, type RecordingSource } from "../src/prep/runner";

/**
 * Ticket 804: cut-out prep capability with its first tool, cut-out.screen-ffmpeg.
 * Exercises the real built-in prep module through PrepCatalog + PrepRunner + ffmpeg/ffprobe.
 */

const BUILTIN_MODULES = path.resolve(import.meta.dirname, "../../prep-modules");
const dirs: string[] = [];
let catalog: PrepCatalog;

beforeAll(async () => {
  catalog = new PrepCatalog({ builtin: [BUILTIN_MODULES] });
  const entries = await catalog.scan();
  const entry = entries.find((e) => e.id === "cut-out.screen-ffmpeg");
  expect(entry, "cut-out.screen-ffmpeg must be discovered in built-in prep modules").toBeDefined();
  expect(entry!.error).toBeNull();
  expect(entry!.runs).toEqual({ ok: true });
}, 60_000);

afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

function inside(x: number, y: number, b: Box): boolean {
  return x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h;
}

function makeVideo(file: string, opts: { width: number; height: number; seconds: number; bg: string; boxes: Box[] }) {
  const draws = opts.boxes.map((b) => `drawbox=x=${b.x}:y=${b.y}:w=${b.w}:h=${b.h}:color=${b.color}:t=fill`).join(",");
  execFileSync(
    "ffmpeg",
    [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", `color=c=${opts.bg}:s=${opts.width}x${opts.height}:d=${opts.seconds}:r=25`,
      ...(draws ? ["-vf", draws] : []),
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "14",
      file,
    ],
    { stdio: "pipe" },
  );
}

function probeVideo(file: string) {
  const raw = execFileSync(
    "ffprobe",
    [
      "-v", "error",
      "-show_entries", "format=format_name,duration:stream=codec_name,width,height:stream_tags=alpha_mode",
      "-of", "json",
      file,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(raw) as {
    format: { format_name: string; duration: string };
    streams: { codec_name: string; width: number; height: number; tags?: { alpha_mode?: string } }[];
  };
}

function decodeFirstFrameRgba(webmFile: string): Buffer {
  // libvpx-vp9 must be chosen explicitly as the decoder so ffmpeg reads the WebM BlockAdditional alpha plane.
  return execFileSync(
    "ffmpeg",
    [
      "-nostdin", "-hide_banner", "-loglevel", "error",
      "-c:v", "libvpx-vp9", "-i", webmFile,
      "-frames:v", "1",
      "-f", "rawvideo", "-pix_fmt", "rgba",
      "pipe:1",
    ],
    { maxBuffer: 1280 * 720 * 8 },
  );
}

async function setupRunner(fileName: string, seconds: number, width: number, height: number) {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-cutout-")));
  dirs.push(base);
  const root = path.join(base, "library");
  await mkdir(path.join(root, "inbox"), { recursive: true });
  const filePath = path.join(root, "inbox", fileName);
  const rec = `inbox/${fileName}`;

  const library: RecordingSource = {
    read: async (r) => {
      if (r !== rec) throw Object.assign(new Error(`No recording "${r}"`), { status: 404 });
      return { path: rec, folder: "inbox", file: fileName, kind: "video", seconds, width, height };
    },
    realPath: async (r) => (r === rec ? filePath : null),
  };

  const runner = new PrepRunner({ library, root, cacheDir: path.join(base, "cache"), catalog });
  const sidecar = (name: string) => path.join(root, "inbox", ".meta", `${fileName}.${name}`);
  return { rec, filePath, runner, sidecar };
}

const cutOutRecipe = (params: Record<string, unknown> = {}): PrepRecipe => ({
  id: "cut-out-test",
  name: "Cut out",
  steps: [{ id: "cut-out", capability: "cut-out", params }],
});

describe("cut-out.screen-ffmpeg prep module", () => {
  it("keys a made-up green screen on a chosen stretch with under 0.2% wrong pixels, solid dark clothes, and a see-through VP9 WebM", async () => {
    const W = 1280;
    const H = 720;
    const head: Box = { x: 520, y: 96, w: 240, h: 208, color: "0xd49b72" };
    const darkClothes: Box = { x: 416, y: 304, w: 448, h: 416, color: "0x181818" };

    const { rec, filePath, runner, sidecar } = await setupRunner("green.mp4", 4, W, H);
    makeVideo(filePath, { width: W, height: H, seconds: 4, bg: "0x00b140", boxes: [darkClothes, head] });

    const run = await runner.run(rec, cutOutRecipe({ from: 1, to: 3 }));
    const step = run.steps[0]!;
    expect(step.state, step.error ?? step.why ?? "").toBe("done");

    const record = JSON.parse(await readFile(sidecar("prep.json"), "utf8")) as PrepRecord;
    expect(record.steps["cut-out"]!.module).toBe("cut-out.screen-ffmpeg");

    const out = sidecar("cut-out.webm");
    expect(existsSync(out)).toBe(true);

    // Done when #2: WebM with a see-through background, as long as the stretch asked for (2 s, not 5 s).
    const info = probeVideo(out);
    expect(info.format.format_name).toContain("webm");
    expect(info.streams[0]!.codec_name).toBe("vp9");
    expect(info.streams[0]!.tags?.alpha_mode).toBe("1");
    const duration = Number(info.format.duration);
    expect(duration).toBeGreaterThan(1.85);
    expect(duration).toBeLessThan(2.15);

    // Done when #1: under 0.2% of pixels are wrong and dark clothes stay solid.
    const rgba = decodeFirstFrameRgba(out);
    expect(rgba.length).toBe(W * H * 4);

    let wrong = 0;
    let darkTotal = 0;
    let darkSolid = 0;
    let bgTotal = 0;
    let bgClear = 0;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const a = rgba[(y * W + x) * 4 + 3]!;
        const fg = inside(x, y, head) || inside(x, y, darkClothes);
        const opaque = a >= 128;
        if (opaque !== fg) wrong++;

        if (x >= darkClothes.x + 2 && x < darkClothes.x + darkClothes.w - 2 && y >= darkClothes.y + 2 && y < darkClothes.y + darkClothes.h - 2) {
          darkTotal++;
          if (a >= 245) darkSolid++;
        }
        if (!fg && x < darkClothes.x - 4) {
          bgTotal++;
          if (a === 0) bgClear++;
        }
      }
    }

    const wrongRate = wrong / (W * H);
    expect(wrongRate, `wrong pixels: ${wrong}/${W * H} (${(wrongRate * 100).toFixed(4)}%)`).toBeLessThan(0.002);
    expect(darkSolid / darkTotal, "dark clothes must stay solid").toBeGreaterThan(0.999);
    expect(bgClear / bgTotal, "green background must be see-through").toBeGreaterThan(0.999);
  }, 30_000);

  it("auto-detects a blue screen cloth and keys it to a see-through WebM", async () => {
    const W = 320;
    const H = 180;
    const subject: Box = { x: 100, y: 40, w: 120, h: 140, color: "0x202020" };

    const { rec, filePath, runner, sidecar } = await setupRunner("blue.mp4", 2, W, H);
    makeVideo(filePath, { width: W, height: H, seconds: 2, bg: "0x0047bb", boxes: [subject] });

    const run = await runner.run(rec, cutOutRecipe({ from: 0.5, to: 1.5 }));
    const step = run.steps[0]!;
    expect(step.state, step.error ?? step.why ?? "").toBe("done");

    const record = JSON.parse(await readFile(sidecar("prep.json"), "utf8")) as PrepRecord;
    expect(record.steps["cut-out"]!.notes?.[0]).toMatch(/read blue cloth/);

    const info = probeVideo(sidecar("cut-out.webm"));
    expect(info.format.format_name).toContain("webm");
    expect(info.streams[0]!.tags?.alpha_mode).toBe("1");
    expect(Number(info.format.duration)).toBeGreaterThan(0.85);
    expect(Number(info.format.duration)).toBeLessThan(1.15);

    const rgba = decodeFirstFrameRgba(sidecar("cut-out.webm"));
    const bgAlpha = rgba[(10 * W + 10) * 4 + 3]!;
    const fgAlpha = rgba[(110 * W + 160) * 4 + 3]!;
    expect(bgAlpha).toBe(0);
    expect(fgAlpha).toBe(255);
  }, 30_000);

  it("says so in words when a recording has no green or blue cloth behind the person", async () => {
    const W = 320;
    const H = 180;
    const head: Box = { x: 130, y: 24, w: 60, h: 52, color: "0xd49b72" };
    const shirt: Box = { x: 104, y: 76, w: 112, h: 104, color: "0x181818" };

    const { rec, filePath, runner, sidecar } = await setupRunner("room.mp4", 2, W, H);
    // Warm neutral room wall instead of a green or blue cloth.
    makeVideo(filePath, { width: W, height: H, seconds: 2, bg: "0x7a7065", boxes: [shirt, head] });

    const run = await runner.run(rec, cutOutRecipe({ from: 0, to: 1 }));
    const step = run.steps[0]!;
    expect(step.state).toBe("failed");
    expect(step.error).toMatch(/no green or blue cloth found behind the person/i);
    expect(existsSync(sidecar("cut-out.webm"))).toBe(false);

    const record = JSON.parse(await readFile(sidecar("prep.json"), "utf8")) as PrepRecord;
    expect(record.steps["cut-out"]!.state).toBe("failed");
    expect(record.steps["cut-out"]!.error).toMatch(/no green or blue cloth found behind the person/i);
  }, 30_000);
});
