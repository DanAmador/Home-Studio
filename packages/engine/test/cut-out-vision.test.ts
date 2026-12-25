import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PrepRecipe, PrepRecord } from "@homestudio/contract/prep";
import { PrepCatalog } from "../src/prep/catalog";
import type { Machine } from "../src/prep/machine";
import { resolveCapability } from "../src/prep/resolve";
import { PrepRunner, type RecordingSource } from "../src/prep/runner";

/**
 * Ticket 805: cut-out.person-vision prep module (Apple Vision person segmentation on macOS).
 * Verifies platform offering/pass-over reasons on macOS vs Linux/Windows, and on macOS runs the
 * real Swift + Apple Vision + ffmpeg pipeline through PrepRunner and direct `node run.mjs` invocation.
 */

const BUILTIN_MODULES = path.resolve(import.meta.dirname, "../../prep-modules");
const VISION_RUN_MJS = path.join(BUILTIN_MODULES, "cut-out-person-vision", "run.mjs");
const dirs: string[] = [];

afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

function fakeMachine(platform: string, arch: string, binaries: string[]): Machine {
  const has = new Set(binaries);
  return {
    platform,
    arch,
    memoryGB: 16,
    hasBinary: async (name) => has.has(name),
    hasCuda: async () => false,
    env: () => undefined,
    check: async () => ({ ok: true }),
  };
}

function makeClip(file: string, opts: { width: number; height: number; seconds: number; bg: string }) {
  execFileSync(
    "ffmpeg",
    [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", `color=c=${opts.bg}:s=${opts.width}x${opts.height}:d=${opts.seconds}:r=25`,
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "18",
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
  // Pass -c:v libvpx-vp9 before -i so ffmpeg decodes the WebM BlockAdditional alpha plane.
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

describe("cut-out.person-vision platform offering and pass-over", () => {
  it("is offered on a Mac with swift and node, while leaving cut-out.screen-ffmpeg as the default", async () => {
    const catalog = new PrepCatalog({
      builtin: [BUILTIN_MODULES],
      machine: fakeMachine("darwin", "arm64", ["swift", "node"]),
    });
    const entries = await catalog.scan();
    const vision = entries.find((e) => e.id === "cut-out.person-vision");
    expect(vision, "cut-out.person-vision must be discovered in built-in prep modules").toBeDefined();
    expect(vision!.error).toBeNull();
    expect(vision!.runs).toEqual({ ok: true });
    expect(vision!.manifest!.capability).toBe("cut-out");

    const candidates = catalog.candidates("cut-out");
    expect(candidates.map((c) => c.manifest.id)).toContain("cut-out.person-vision");
    expect(candidates.map((c) => c.manifest.id)).toContain("cut-out.screen-ffmpeg");

    // Green cloth key stays the default; Apple Vision is selectable via `use` or `prefer`.
    const defaultPick = resolveCapability(candidates, "cut-out", { where: catalog.where });
    expect(defaultPick.outcome).toBe("chosen");
    expect(defaultPick.module!.id).toBe("cut-out.screen-ffmpeg");

    const pinned = resolveCapability(candidates, "cut-out", { use: "cut-out.person-vision", where: catalog.where });
    expect(pinned.outcome).toBe("chosen");
    expect(pinned.module!.id).toBe("cut-out.person-vision");

    const preferred = resolveCapability(candidates, "cut-out", { prefer: ["cut-out.person-vision"], where: catalog.where });
    expect(preferred.outcome).toBe("chosen");
    expect(preferred.module!.id).toBe("cut-out.person-vision");
  });

  it("is passed over on Linux and Windows with the reason in words", async () => {
    for (const [platform, arch] of [["linux", "x64"], ["win32", "x64"]] as const) {
      const catalog = new PrepCatalog({
        builtin: [BUILTIN_MODULES],
        machine: fakeMachine(platform, arch, ["node"]),
      });
      const entries = await catalog.scan();
      const vision = entries.find((e) => e.id === "cut-out.person-vision");
      expect(vision).toBeDefined();
      expect(vision!.error).toBeNull();
      expect(vision!.runs).toEqual({ ok: false, why: `needs darwin, this is ${platform}` });

      const resolution = resolveCapability(catalog.candidates("cut-out"), "cut-out", { where: catalog.where });
      expect(resolution.outcome).toBe("chosen");
      expect(resolution.module!.id).toBe("cut-out.screen-ffmpeg");
      expect(resolution.passedOver).toContainEqual({
        module: "cut-out.person-vision",
        why: `can't run here: needs darwin, this is ${platform}`,
      });

      const pinned = resolveCapability(catalog.candidates("cut-out"), "cut-out", {
        use: "cut-out.person-vision",
        where: catalog.where,
      });
      expect(pinned.outcome).toBe("pin-failed");
      expect(pinned.why).toContain(`needs darwin, this is ${platform}`);
    }
  });

  it("says so in words on a Mac when swift is missing", async () => {
    const catalog = new PrepCatalog({
      builtin: [BUILTIN_MODULES],
      machine: fakeMachine("darwin", "arm64", ["node"]),
    });
    const entries = await catalog.scan();
    const vision = entries.find((e) => e.id === "cut-out.person-vision");
    expect(vision!.runs).toEqual({ ok: false, why: 'needs "swift" on PATH' });
  });
});

describe.runIf(process.platform === "darwin")("cut-out.person-vision on macOS", () => {
  it("builds and runs through PrepRunner and direct node run.mjs to write a VP9 WebM with a see-through background", async () => {
    const W = 320;
    const H = 180;
    const base = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-cutout-vision-")));
    dirs.push(base);
    const root = path.join(base, "library");
    const cacheDir = path.join(base, "cache");
    await mkdir(path.join(root, "inbox"), { recursive: true });

    const fileName = "room.mp4";
    const filePath = path.join(root, "inbox", fileName);
    const rec = `inbox/${fileName}`;
    makeClip(filePath, { width: W, height: H, seconds: 2, bg: "0x404850" });

    const catalog = new PrepCatalog({ builtin: [BUILTIN_MODULES] });
    await catalog.scan();
    const entry = catalog.entries().find((e) => e.id === "cut-out.person-vision");
    expect(entry?.runs).toEqual({ ok: true });

    const library: RecordingSource = {
      read: async (r) => {
        if (r !== rec) throw Object.assign(new Error(`No recording "${r}"`), { status: 404 });
        return { path: rec, folder: "inbox", file: fileName, kind: "video", seconds: 2, width: W, height: H };
      },
      realPath: async (r) => (r === rec ? filePath : null),
    };

    const runner = new PrepRunner({ library, root, cacheDir, catalog });
    const recipe: PrepRecipe = {
      id: "cut-out-vision-test",
      name: "Cut out person",
      steps: [{ id: "cut-out", capability: "cut-out", use: "cut-out.person-vision", params: { from: 0.5, to: 1.5 } }],
    };

    const run = await runner.run(rec, recipe);
    const step = run.steps[0]!;
    expect(step.state, step.error ?? step.why ?? "").toBe("done");

    const sidecar = (name: string) => path.join(root, "inbox", ".meta", `${fileName}.${name}`);
    const record = JSON.parse(await readFile(sidecar("prep.json"), "utf8")) as PrepRecord;
    expect(record.steps["cut-out"]!.module).toBe("cut-out.person-vision");
    expect(record.steps["cut-out"]!.notes?.[0]).toMatch(/Apple Vision accurate/);

    const out = sidecar("cut-out.webm");
    expect(existsSync(out)).toBe(true);

    const info = probeVideo(out);
    expect(info.format.format_name).toContain("webm");
    expect(info.streams[0]!.codec_name).toBe("vp9");
    expect(info.streams[0]!.width).toBe(W);
    expect(info.streams[0]!.height).toBe(H);
    expect(info.streams[0]!.tags?.alpha_mode).toBe("1");
    expect(Number(info.format.duration)).toBeGreaterThan(0.85);
    expect(Number(info.format.duration)).toBeLessThan(1.15);

    const rgba = decodeFirstFrameRgba(out);
    expect(rgba.length).toBe(W * H * 4);
    // Empty room background (no person) must be see-through.
    expect(rgba[(10 * W + 10) * 4 + 3]).toBe(0);

    // Also verify direct CLI invocation (`node packages/prep-modules/cut-out-person-vision/run.mjs`) reusing the built cache.
    const moduleCache = path.join(cacheDir, "prep", "_modules", "cut-out.person-vision@1.0.0");
    const cliOut = path.join(base, "direct.webm");
    const cliStdout = execFileSync("node", [VISION_RUN_MJS, filePath, cliOut, "--from", "0", "--to", "1"], {
      env: { ...process.env, PREP_CACHE: moduleCache },
      encoding: "utf8",
    });
    const lastLine = JSON.parse(cliStdout.trim().split("\n").at(-1)!);
    expect(lastLine.done).toBeDefined();
    expect(existsSync(cliOut)).toBe(true);
    const cliInfo = probeVideo(cliOut);
    expect(cliInfo.format.format_name).toContain("webm");
    expect(cliInfo.streams[0]!.codec_name).toBe("vp9");
    expect(cliInfo.streams[0]!.tags?.alpha_mode).toBe("1");
  }, 180_000);
});
