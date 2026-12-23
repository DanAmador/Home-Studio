import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { JobsView, RenderRecord } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { probeFile } from "../src/library";
import { encode, sound } from "../src/media";
import { ffmpegHeadCutter, ffmpegPiecesCutter, ffmpegShrinker } from "../src/renders";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Real sample footage tests for awkward phone recordings (716):
 * 1. 90-degree rotated display matrix (recorded landscape, meant to display portrait)
 * 2. Variable frame rate (VFR: 15 fps segment concatenated with 30 fps segment)
 * 3. 10-bit HDR (bt2020 / smpte2084 transfer characteristics)
 * 4. 4K UHD (3840x2160) with an exact 1 kHz audio sync beep at t = 0.45 s
 *
 * Fast probe / shrink / cut assertions run in standard `vitest`; full HyperFrames CLI renders
 * run under `HOMESTUDIO_CLI_TESTS=1` in the nightly `real-renderer` workflow (`pnpm test:real`).
 */

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const asked = process.env.HOMESTUDIO_CLI_TESTS === "1";
if (asked) process.env.HOME = userInfo().homedir;

let root = "";
let rotatedClip = "";
let vfrClip = "";
let hdrClip = "";
let uhd4kClip = "";

const abortNever = new AbortController().signal;
/** A cut stopped at 30 s and named (764): the Mac runner's ffmpeg 9.1 hung this file to its 120 s limit with no word of which step. */
async function bounded(what: string, run: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const signal = AbortSignal.timeout(30_000);
  try {
    await run(signal);
  } catch (error) {
    throw new Error(signal.aborted ? `${what} ran past 30 s` : `${what}: ${(error as Error).message}`);
  }
}

async function probeVideo(file: string): Promise<{ width: number; height: number; seconds: number; rotation: number }> {
  const info = await probeFile("ffprobe", file, "video", 30_000);
  return {
    width: info.width ?? 0,
    height: info.height ?? 0,
    seconds: info.seconds ?? 0,
    rotation: info.rotation ?? 0,
  };
}

/** First timestamp (in seconds) where 10 ms RMS energy crosses 0.05. */
async function beepOnsetSeconds(file: string): Promise<number | null> {
  const rate = 8000;
  const samples = await sound("ffmpeg", file, rate, 0, undefined, 30_000);
  const win = 80; // 10 ms
  for (let i = 0; i + win <= samples.length; i += win) {
    let sum = 0;
    for (let j = 0; j < win; j++) {
      const s = samples[i + j]!;
      sum += s * s;
    }
    if (Math.sqrt(sum / win) > 0.05) return i / rate;
  }
  return null;
}

/** Single RGB pixel sampled from normalised (xNorm, yNorm) in [0, 1) at `at` seconds. */
function pixelAt(file: string, xNorm: number, yNorm: number, at = 0.2): [number, number, number] {
  const filter = `crop=2:2:floor(iw*${xNorm}):floor(ih*${yNorm}),scale=1:1,format=rgb24`;
  const raw = execFileSync(
    "ffmpeg",
    ["-v", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", filter, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { maxBuffer: 64 * 1024, timeout: 30_000 },
  );
  return [raw[0]!, raw[1]!, raw[2]!];
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "homestudio-phone-footage-"));
  rotatedClip = path.join(root, "rotated.mp4");
  vfrClip = path.join(root, "vfr.mp4");
  hdrClip = path.join(root, "hdr.mp4");
  uhd4kClip = path.join(root, "uhd-4k.mp4");

  const beepFilter = (dur: number) => `aevalsrc=if(between(t\\,0.45\\,0.60)\\,0.5*sin(2*PI*1000*t)\\,0):d=${dur}:s=48000`;

  // 1. Rotated clip: encoded 640x360 with left half red / right half blue, remuxed with a 90-degree display matrix (360x640 upright).
  const rotatedRaw = path.join(root, "rotated-raw.mp4");
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", "color=c=red:s=320x360:d=1.2:r=30",
    "-f", "lavfi", "-i", "color=c=blue:s=320x360:d=1.2:r=30",
    "-f", "lavfi", "-i", beepFilter(1.2),
    "-filter_complex", "[0:v][1:v]hstack=inputs=2[v]",
    "-map", "[v]", "-map", "2:a",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k",
    rotatedRaw,
  ]);
  try {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-display_rotation", "90", "-i", rotatedRaw, "-c", "copy", rotatedClip]);
  } catch {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", rotatedRaw, "-c", "copy", "-metadata:s:v:0", "rotate=90", rotatedClip]);
  }

  // 2. Variable frame rate (VFR): 0.6s @ 15fps + 0.6s @ 30fps joined at different frame rates.
  const vfrA = path.join(root, "vfr-a.ts");
  const vfrB = path.join(root, "vfr-b.ts");
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", "color=c=green:s=320x240:d=0.6:r=15",
    "-f", "lavfi", "-i", beepFilter(0.6),
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k",
    vfrA,
  ]);
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", "color=c=green:s=320x240:d=0.6:r=30",
    "-f", "lavfi", "-i", "aevalsrc=0:d=0.6:s=48000",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k",
    vfrB,
  ]);
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-i", `concat:${vfrA}|${vfrB}`,
    "-c", "copy",
    vfrClip,
  ]);

  // 3. HDR 10-bit bt2020/smpte2084 clip (falls back to 8-bit bt2020 signalling only if x264 lacks 10-bit).
  try {
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "color=c=yellow:s=320x240:d=1.0:r=30",
      "-f", "lavfi", "-i", beepFilter(1.0),
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le",
      "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc",
      "-c:a", "aac", "-b:a", "128k",
      hdrClip,
    ]);
  } catch {
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "color=c=yellow:s=320x240:d=1.0:r=30",
      "-f", "lavfi", "-i", beepFilter(1.0),
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc",
      "-c:a", "aac", "-b:a", "128k",
      hdrClip,
    ]);
  }

  // 4. 4K UHD (3840x2160) with exact audio pulse at 0.45s.
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", "color=c=red:s=3840x2160:d=1.0:r=24",
    "-f", "lavfi", "-i", beepFilter(1.0),
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k",
    uhd4kClip,
  ]);
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

describe("phone footage samples: probe, cut and shrink (716)", () => {
  it("probes upright dimensions on 90-degree rotated clips, plus VFR, HDR and 4K clips within duration tolerance", async () => {
    const rot = await probeVideo(rotatedClip);
    expect([rot.width, rot.height]).toEqual([360, 640]);
    expect(Math.abs(rot.rotation)).toBe(90);
    expect(Math.abs(rot.seconds - 1.2)).toBeLessThan(0.15);

    const vfr = await probeVideo(vfrClip);
    expect([vfr.width, vfr.height]).toEqual([320, 240]);
    expect(Math.abs(vfr.seconds - 1.2)).toBeLessThan(0.15);

    const hdr = await probeVideo(hdrClip);
    expect([hdr.width, hdr.height]).toEqual([320, 240]);
    expect(Math.abs(hdr.seconds - 1.0)).toBeLessThan(0.15);

    const uhd = await probeVideo(uhd4kClip);
    expect([uhd.width, uhd.height]).toEqual([3840, 2160]);
    expect(Math.abs(uhd.seconds - 1.0)).toBeLessThan(0.15);
  });

  it("cuts rotated, VFR and HDR samples while preserving length, upright orientation and audio sync offset", async () => {
    const headCut = ffmpegHeadCutter("ffmpeg");
    const piecesCut = ffmpegPiecesCutter("ffmpeg");

    // Head cut 0.2s off rotatedClip -> expect ~1.0s duration and beep shifted from 0.45s to ~0.25s, upright 360x640 with red & blue halves.
    const rotOut = path.join(root, "rot-cut.mp4");
    await bounded("the head cut of the rotated clip", (signal) => headCut(rotatedClip, rotOut, 0.2, "draft", signal, 1.2));
    const rotInfo = await probeVideo(rotOut);
    expect([rotInfo.width, rotInfo.height]).toEqual([360, 640]);
    expect(Math.abs(rotInfo.seconds - 1.0)).toBeLessThan(0.15);
    const rotBeep = await beepOnsetSeconds(rotOut);
    expect(rotBeep).not.toBeNull();
    expect(Math.abs(rotBeep! - 0.25)).toBeLessThan(0.08);
    // Upright frame must keep distinct red vs blue halves along the vertical axis.
    const topPx = pixelAt(rotOut, 0.5, 0.25, 0.2);
    const botPx = pixelAt(rotOut, 0.5, 0.75, 0.2);
    expect(Math.abs(topPx[0] - botPx[0]) + Math.abs(topPx[2] - botPx[2])).toBeGreaterThan(150);

    // Piece cut on VFR and HDR clips (head-only single kept piece [0.1, 0.9] -> 0.8s, beep at ~0.35s).
    for (const [label, src] of [
      ["vfr", vfrClip],
      ["hdr", hdrClip],
    ] as const) {
      const cutOut = path.join(root, `${label}-cut.mp4`);
      await bounded(`the pieces cut of the ${label} clip`, (signal) => piecesCut(src, cutOut, [{ from: 0.1, to: 0.9 }], "draft", signal, 1.2));
      const info = await probeVideo(cutOut);
      expect(Math.abs(info.seconds - 0.8)).toBeLessThan(0.15);
      const onset = await beepOnsetSeconds(cutOut);
      expect(onset, `${label} beep onset`).not.toBeNull();
      expect(Math.abs(onset! - 0.35), `${label} beep offset`).toBeLessThan(0.08);
    }
  });

  it("shrinks 4K footage to 1080p preserving length and audio sync offset", async () => {
    const target = path.join(root, "uhd-shrunk.mp4");
    await encode("ffmpeg", ["-v", "error", "-y", "-i", uhd4kClip, "-c", "copy", target], { timeoutMs: 30_000 });
    await ffmpegShrinker("ffmpeg")(target, 1920, 1080, "draft", abortNever, 1.0);
    const info = await probeVideo(target);
    expect([info.width, info.height]).toEqual([1920, 1080]);
    expect(Math.abs(info.seconds - 1.0)).toBeLessThan(0.15);
    const onset = await beepOnsetSeconds(target);
    expect(onset).not.toBeNull();
    expect(Math.abs(onset! - 0.45)).toBeLessThan(0.08);
  });
});

let engine: Engine | undefined;
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

describe.skipIf(!asked)("phone footage rendered through the real renderer (716)", () => {
  it("renders rotated, VFR, HDR and 4K samples through HyperFrames checking length, orientation and audio sync", async () => {
    const made = await makeProducer();
    const store = await makeStore();
    const cases = [
      { id: "rotated", clip: rotatedClip, w: 360, h: 640, dur: 1.2, beep: 0.45 },
      { id: "vfr", clip: vfrClip, w: 320, h: 240, dur: 1.2, beep: 0.45 },
      { id: "hdr", clip: hdrClip, w: 320, h: 240, dur: 1.0, beep: 0.45 },
      { id: "uhd4k", clip: uhd4kClip, w: 1920, h: 1080, dur: 1.0, beep: 0.45 },
    ] as const;

    const config = resolveConfig({ port: 80, store, cacheDir: path.join(root, "cache"), producers: [{ id: "p", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, {});
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "p") } }, commitOf: async () => null, transcriber: async () => ({ model: "none", words: [] }) });
    const call = (method: "GET" | "POST", url: string, payload?: unknown) => engine!.app.inject({ method, url, payload: payload as never });

    for (const c of cases) {
      // As a phone's clip comes in: a recording, whose voice plays beside its picture. A filmed shot has no sound of its own.
      const added = await call("POST", `/api/library/recordings?folder=phone&name=${c.id}.mp4`, await readFile(c.clip));
      expect(added.statusCode, added.body).toBe(201);
      const composed = await call("POST", "/api/compositions", { name: c.id, shots: [], width: c.w, height: c.h });
      expect(composed.statusCode, composed.body).toBe(201);
      const placed = await call("POST", `/api/compositions/${c.id}/recordings`, { recording: `phone/${c.id}.mp4` });
      expect(placed.statusCode, placed.body).toBe(201);
      const queued = await call("POST", "/api/renders", { composition: c.id, quality: "draft", requestedBy: "ui" });
      expect(queued.statusCode, queued.body).toBe(202);
    }

    for (const c of cases) {
      const job = async () => ((await call("GET", "/api/jobs")).json() as JobsView).ended.find((j) => j.kind === "render" && j.composition === c.id);
      await vi.waitFor(async () => expect(await job(), c.id).toBeDefined(), { timeout: 240_000, interval: 500 });
      expect(await job(), c.id).toMatchObject({ state: "done", error: null });
      const done = ((await call("GET", `/api/renders?composition=${c.id}`)).json() as RenderRecord[])[0]!;
      const mp4 = path.join(store, "renders", c.id, done.format ?? "", done.id, done.file ?? "render.mp4");
      const info = await probeVideo(mp4);
      expect(info.width, c.id).toBe(c.w);
      expect(info.height, c.id).toBe(c.h);
      expect(Math.abs(info.seconds - c.dur), c.id).toBeLessThan(0.2);
      const onset = await beepOnsetSeconds(mp4);
      expect(onset, c.id).not.toBeNull();
      expect(Math.abs(onset! - c.beep), c.id).toBeLessThan(0.12);
    }
  }, 300_000);
});
