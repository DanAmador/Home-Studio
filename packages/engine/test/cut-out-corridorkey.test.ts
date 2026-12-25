import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PrepRecipe, PrepRecord } from "@homestudio/contract/prep";
import { PrepCatalog } from "../src/prep/catalog";
import type { Machine } from "../src/prep/machine";
import { resolveCapability } from "../src/prep/resolve";
import { PrepRunner, type RecordingSource } from "../src/prep/runner";

/**
 * Ticket 806: cut-out.corridorkey prep module.
 * Exercises real PrepCatalog, resolveCapability, PrepRunner, check.mjs, ffmpeg (prores_ks + libvpx-vp9), and ffprobe.
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const BUILTIN_MODULES = path.resolve(import.meta.dirname, "../../prep-modules");
const CORRIDORKEY_MODULE_DIR = path.join(BUILTIN_MODULES, "cut-out-corridorkey");
const dirs: string[] = [];

afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function inside(x: number, y: number, b: Box): boolean {
  return x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h;
}

/** Creates a machine stand-in that runs a module's real `check` command with the given env. */
function makeMachine(opts: { cuda: boolean; env?: Record<string, string | undefined>; platform?: string; arch?: string }): Machine {
  const envMap = opts.env ?? {};
  return {
    platform: opts.platform ?? "linux",
    arch: opts.arch ?? "x64",
    memoryGB: 32,
    hasBinary: async (name) => name === "node",
    hasCuda: async () => opts.cuda,
    env: (name) => envMap[name],
    check: (command, cwd) =>
      new Promise((resolve) => {
        const mergedEnv: NodeJS.ProcessEnv = { ...process.env };
        for (const [k, v] of Object.entries(envMap)) {
          if (v === undefined) delete mergedEnv[k];
          else mergedEnv[k] = v;
        }
        execFile(command[0]!, command.slice(1), { cwd, env: mergedEnv, timeout: 10_000 }, (error, stdout) => {
          if (error) return resolve({ ok: false, detail: `its check failed: ${error.message.split("\n")[0]}` });
          try {
            const answer = JSON.parse(stdout) as { ok?: unknown; detail?: unknown };
            resolve({ ok: answer.ok === true, ...(typeof answer.detail === "string" ? { detail: answer.detail } : {}) });
          } catch {
            resolve({ ok: false, detail: "its check didn't answer JSON" });
          }
        });
      }),
  };
}

/** Generates a real see-through ProRes 4444 .mov (yuva444p10le) with opaque subject boxes over a transparent background. */
function makeProRes4444WithAlpha(file: string, opts: { width: number; height: number; seconds: number; boxes: Box[] }) {
  const { width, height, seconds, boxes } = opts;
  const fgExpr = boxes
    .map((b) => `between(X,${b.x},${b.x + b.w - 1})*between(Y,${b.y},${b.y + b.h - 1})`)
    .join("+");
  const filter = [
    `format=rgba`,
    `geq=r='if(${fgExpr},210,0)':g='if(${fgExpr},150,0)':b='if(${fgExpr},110,0)':a='if(${fgExpr},255,0)'`,
    `format=yuva444p10le`,
  ].join(",");

  execFileSync(
    "ffmpeg",
    [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", `color=c=black:s=${width}x${height}:d=${seconds}:r=25`,
      "-vf", filter,
      "-c:v", "prores_ks",
      "-profile:v", "4444",
      "-pix_fmt", "yuva444p10le",
      file,
    ],
    { stdio: "pipe" },
  );
}

function makeOpaqueVideo(file: string, opts: { width: number; height: number; seconds: number }) {
  execFileSync(
    "ffmpeg",
    [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", `color=c=0x00b140:s=${opts.width}x${opts.height}:d=${opts.seconds}:r=25`,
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
      "-select_streams", "v:0",
      "-show_entries", "format=format_name,duration:stream=codec_name,pix_fmt,width,height:stream_tags=alpha_mode",
      "-of", "json",
      file,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(raw) as {
    format: { format_name: string; duration: string };
    streams: { codec_name: string; pix_fmt: string; width: number; height: number; tags?: { alpha_mode?: string } }[];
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

function assertAlphaMatchesBoxes(rgba: Buffer, width: number, height: number, boxes: Box[]) {
  expect(rgba.length).toBe(width * height * 4);
  let wrong = 0;
  let fgTotal = 0;
  let fgSolid = 0;
  let bgTotal = 0;
  let bgClear = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = rgba[(y * width + x) * 4 + 3]!;
      const fg = boxes.some((b) => inside(x, y, b));
      if ((a >= 128) !== fg) wrong++;

      const deepFg = boxes.some((b) => x >= b.x + 4 && x < b.x + b.w - 4 && y >= b.y + 4 && y < b.y + b.h - 4);
      if (deepFg) {
        fgTotal++;
        if (a >= 245) fgSolid++;
      }
      const farBg = boxes.every((b) => x < b.x - 4 || x >= b.x + b.w + 4 || y < b.y - 4 || y >= b.y + b.h + 4);
      if (farBg) {
        bgTotal++;
        if (a <= 10) bgClear++;
      }
    }
  }

  expect(wrong / (width * height), `wrong alpha pixels: ${wrong}/${width * height}`).toBeLessThan(0.002);
  expect(fgSolid / fgTotal, "subject interior must stay solid").toBeGreaterThan(0.999);
  expect(bgClear / bgTotal, "background must stay see-through").toBeGreaterThan(0.999);
}

async function setupRunner(fileName: string, seconds: number, width: number, height: number, catalog: PrepCatalog) {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-ck-")));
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
  return { base, rec, filePath, runner, sidecar };
}

const cutOutRecipe = (params: Record<string, unknown> = {}): PrepRecipe => ({
  id: "cut-out-corridorkey-test",
  name: "Cut out",
  steps: [{ id: "cut-out", capability: "cut-out", params }],
});

describe("cut-out.corridorkey availability gating (Done when #1)", () => {
  it("is passed over with a reason in words when nvidia-smi does not answer, even if CORRIDORKEY_DIR is set", async () => {
    const ckDir = await realpath(await mkdtemp(path.join(tmpdir(), "fake-ck-dir-")));
    dirs.push(ckDir);
    await writeFile(path.join(ckDir, "infer.py"), "# stub\n");

    const catalog = new PrepCatalog({
      builtin: [BUILTIN_MODULES],
      machine: makeMachine({ cuda: false, env: { CORRIDORKEY_DIR: ckDir }, platform: "darwin", arch: "arm64" }),
    });
    const entries = await catalog.scan();
    const ck = entries.find((e) => e.id === "cut-out.corridorkey");
    expect(ck?.error).toBeNull();
    expect(ck?.runs).toEqual({ ok: false, why: "needs cuda, which this machine hasn't" });

    const res = resolveCapability(catalog.candidates("cut-out"), "cut-out");
    expect(res.outcome).toBe("chosen");
    expect(res.module?.id).toBe("cut-out.screen-ffmpeg");
    expect(res.passedOver).toContainEqual({
      module: "cut-out.corridorkey",
      why: expect.stringMatching(/needs cuda/i),
    });
  });

  it("is passed over with a reason in words when nvidia-smi answers but CORRIDORKEY_DIR is not set", async () => {
    const catalog = new PrepCatalog({
      builtin: [BUILTIN_MODULES],
      machine: makeMachine({ cuda: true, env: { CORRIDORKEY_DIR: undefined } }),
    });
    const entries = await catalog.scan();
    const ck = entries.find((e) => e.id === "cut-out.corridorkey");
    expect(ck?.error).toBeNull();
    expect(ck?.runs).toEqual({ ok: false, why: "needs the environment variable CORRIDORKEY_DIR" });

    const res = resolveCapability(catalog.candidates("cut-out"), "cut-out");
    expect(res.outcome).toBe("chosen");
    expect(res.module?.id).toBe("cut-out.screen-ffmpeg");
    expect(res.passedOver).toContainEqual({
      module: "cut-out.corridorkey",
      why: expect.stringMatching(/CORRIDORKEY_DIR/),
    });
  });

  it("is passed over with a reason in words when CORRIDORKEY_DIR does not hold CorridorKey (no infer.py)", async () => {
    const emptyDir = await realpath(await mkdtemp(path.join(tmpdir(), "empty-ck-dir-")));
    dirs.push(emptyDir);

    const catalog = new PrepCatalog({
      builtin: [BUILTIN_MODULES],
      machine: makeMachine({ cuda: true, env: { CORRIDORKEY_DIR: emptyDir } }),
    });
    const entries = await catalog.scan();
    const ck = entries.find((e) => e.id === "cut-out.corridorkey");
    expect(ck?.error).toBeNull();
    expect(ck?.runs?.ok).toBe(false);
    if (ck?.runs && !ck.runs.ok) {
      expect(ck.runs.why).toMatch(/infer\.py/);
    }

    const res = resolveCapability(catalog.candidates("cut-out"), "cut-out");
    expect(res.module?.id).toBe("cut-out.screen-ffmpeg");
    expect(res.passedOver).toContainEqual({
      module: "cut-out.corridorkey",
      why: expect.stringMatching(/infer\.py/),
    });
  });

  it("is offered and wins over cut-out.screen-ffmpeg when nvidia-smi answers and CORRIDORKEY_DIR is valid", async () => {
    const ckDir = await realpath(await mkdtemp(path.join(tmpdir(), "valid-ck-dir-")));
    dirs.push(ckDir);
    await writeFile(path.join(ckDir, "infer.py"), "# CorridorKey entrypoint\n");

    const catalog = new PrepCatalog({
      builtin: [BUILTIN_MODULES],
      machine: makeMachine({ cuda: true, env: { CORRIDORKEY_DIR: ckDir } }),
    });
    const entries = await catalog.scan();
    const ck = entries.find((e) => e.id === "cut-out.corridorkey");
    expect(ck?.error).toBeNull();
    expect(ck?.runs).toEqual({ ok: true });

    const res = resolveCapability(catalog.candidates("cut-out"), "cut-out");
    expect(res.outcome).toBe("chosen");
    expect(res.module?.id).toBe("cut-out.corridorkey");
    expect(res.passedOver).toContainEqual({
      module: "cut-out.screen-ffmpeg",
      why: expect.stringMatching(/lower priority/i),
    });
  });
});

describe("cut-out.corridorkey ProRes 4444 -> VP9 alpha WebM conversion (Done when #2)", () => {
  it("converts a see-through ProRes 4444 file brought in (e.g. from the paid Mac app) into a WebM see-through in the same places", async () => {
    const W = 320;
    const H = 180;
    const subject: Box = { x: 100, y: 36, w: 120, h: 120 };

    // On a Mac without NVIDIA, cut-out.corridorkey is passed over and cut-out.screen-ffmpeg takes the see-through ProRes 4444 directly.
    const catalog = new PrepCatalog({
      builtin: [BUILTIN_MODULES],
      machine: makeMachine({ cuda: false, platform: "darwin", arch: "arm64" }),
    });
    await catalog.scan();

    const { rec, filePath, runner, sidecar } = await setupRunner("mac-corridorkey.mov", 2, W, H, catalog);
    makeProRes4444WithAlpha(filePath, { width: W, height: H, seconds: 2, boxes: [subject] });

    const srcInfo = probeVideo(filePath);
    expect(srcInfo.streams[0]!.codec_name).toBe("prores");
    expect(srcInfo.streams[0]!.pix_fmt).toMatch(/^yuva444p(10|12)le$/);

    const run = await runner.run(rec, cutOutRecipe({ from: 0.5, to: 1.5 }));
    const step = run.steps[0]!;
    expect(step.state, step.error ?? step.why ?? "").toBe("done");

    const out = sidecar("cut-out.webm");
    expect(existsSync(out)).toBe(true);
    const outInfo = probeVideo(out);
    expect(outInfo.format.format_name).toContain("webm");
    expect(outInfo.streams[0]!.codec_name).toBe("vp9");
    expect(outInfo.streams[0]!.tags?.alpha_mode).toBe("1");
    expect(Number(outInfo.format.duration)).toBeGreaterThan(0.85);
    expect(Number(outInfo.format.duration)).toBeLessThan(1.15);

    const rgba = decodeFirstFrameRgba(out);
    assertAlphaMatchesBoxes(rgba, W, H, [subject]);
  }, 60_000);

  it("runs the user's CorridorKey folder on CUDA and converts its ProRes 4444 output into a matching see-through WebM", async () => {
    const W = 320;
    const H = 180;
    const subject: Box = { x: 80, y: 24, w: 160, h: 132 };

    const ckDir = await realpath(await mkdtemp(path.join(tmpdir(), "harness-ck-")));
    dirs.push(ckDir);

    // Pre-generate a real ProRes 4444 clip (cutout) and an opaque clip (default alpha/fg) that our test infer.py harness
    // copies into --output_dir according to CorridorKey 2.0's real --outputs semantics (default: alpha + fg; cutout only when asked).
    const proresFixture = path.join(ckDir, "fixture_prores4444.mov");
    makeProRes4444WithAlpha(proresFixture, { width: W, height: H, seconds: 1, boxes: [subject] });
    const opaqueFixture = path.join(ckDir, "fixture_opaque.mp4");
    makeOpaqueVideo(opaqueFixture, { width: W, height: H, seconds: 1 });

    // A tiny node-executed harness script named infer.py (invoked via params.python = process.execPath so no Python install is required for CI).
    // Mirrors CorridorKey 2.0's CLI: defaults to opaque alpha + fg videos, and only writes the see-through ProRes 4444 cutout when --outputs includes cutout.
    await writeFile(
      path.join(ckDir, "infer.py"),
      [
        'const fs = require("node:fs");',
        'const path = require("node:path");',
        'const args = process.argv.slice(2);',
        'const outIdx = args.indexOf("--output_dir");',
        'const inIdx = args.indexOf("--input");',
        'if (outIdx < 0 || inIdx < 0) process.exit(2);',
        'if (!fs.existsSync(args[inIdx + 1])) process.exit(3);',
        'let requested = ["alpha", "fg"];',
        'const outputsEq = args.find((a) => a.startsWith("--outputs="));',
        'const outputsIdx = args.indexOf("--outputs");',
        'if (outputsEq) {',
        '  requested = outputsEq.slice("--outputs=".length).split(/[\\s,]+/).filter(Boolean);',
        '} else if (outputsIdx >= 0) {',
        '  requested = [];',
        '  for (let i = outputsIdx + 1; i < args.length && !args[i].startsWith("--"); i++) requested.push(args[i]);',
        '}',
        'const outDir = args[outIdx + 1];',
        'for (const kind of requested) {',
        '  if (kind === "cutout") {',
        '    fs.copyFileSync(path.join(__dirname, "fixture_prores4444.mov"), path.join(outDir, "keyed_cutout.mov"));',
        '  } else {',
        '    fs.copyFileSync(path.join(__dirname, "fixture_opaque.mp4"), path.join(outDir, `keyed_${kind}.mp4`));',
        '  }',
        '}',
      ].join("\n"),
    );

    const prevCkDir = process.env.CORRIDORKEY_DIR;
    process.env.CORRIDORKEY_DIR = ckDir;
    try {
      const catalog = new PrepCatalog({
        builtin: [BUILTIN_MODULES],
        machine: makeMachine({ cuda: true, env: { CORRIDORKEY_DIR: ckDir } }),
      });
      await catalog.scan();

      const { rec, filePath, runner, sidecar } = await setupRunner("rant.mp4", 2, W, H, catalog);
      makeOpaqueVideo(filePath, { width: W, height: H, seconds: 2 });

      // First prove the harness rejects runs that omit cutout (CorridorKey 2.0's default alpha+fg outputs).
      const noCutoutRun = await runner.run(
        rec,
        cutOutRecipe({ from: 0.5, to: 1.5, python: process.execPath, extraArgs: ["--outputs", "alpha", "fg"] }),
      );
      expect(noCutoutRun.steps[0]!.state).toBe("failed");
      expect(noCutoutRun.steps[0]!.error).toMatch(/without writing a see-through video.*keyed_alpha\.mp4.*keyed_fg\.mp4/);

      // Default invocation must pass --outputs cutout and convert the resulting ProRes 4444 into a VP9 alpha WebM.
      const run = await runner.run(rec, cutOutRecipe({ from: 0.5, to: 1.5, python: process.execPath }));
      const step = run.steps[0]!;
      expect(step.state, step.error ?? step.why ?? "").toBe("done");

      const record = JSON.parse(await readFile(sidecar("prep.json"), "utf8")) as PrepRecord;
      expect(record.steps["cut-out"]!.module).toBe("cut-out.corridorkey");
      expect(record.steps["cut-out"]!.notes?.[0]).toMatch(/CorridorKey 2\.0 \(prores yuva444p(10|12)le\)/);

      const out = sidecar("cut-out.webm");
      expect(existsSync(out)).toBe(true);
      const outInfo = probeVideo(out);
      expect(outInfo.format.format_name).toContain("webm");
      expect(outInfo.streams[0]!.codec_name).toBe("vp9");
      expect(outInfo.streams[0]!.tags?.alpha_mode).toBe("1");

      const rgba = decodeFirstFrameRgba(out);
      assertAlphaMatchesBoxes(rgba, W, H, [subject]);
    } finally {
      if (prevCkDir === undefined) delete process.env.CORRIDORKEY_DIR;
      else process.env.CORRIDORKEY_DIR = prevCkDir;
    }
  }, 60_000);

  it("converts an external ProRes 4444 file passed via params.source directly to WebM without running CorridorKey", async () => {
    const W = 320;
    const H = 180;
    const subject: Box = { x: 110, y: 30, w: 100, h: 120 };

    const ckDir = await realpath(await mkdtemp(path.join(tmpdir(), "source-ck-")));
    dirs.push(ckDir);
    await writeFile(path.join(ckDir, "infer.py"), "process.exit(99); // must not be called when params.source is set\n");

    const externalProRes = path.join(ckDir, "paid-mac-app-export.mov");
    makeProRes4444WithAlpha(externalProRes, { width: W, height: H, seconds: 1, boxes: [subject] });

    const prevCkDir = process.env.CORRIDORKEY_DIR;
    process.env.CORRIDORKEY_DIR = ckDir;
    try {
      const catalog = new PrepCatalog({
        builtin: [BUILTIN_MODULES],
        machine: makeMachine({ cuda: true, env: { CORRIDORKEY_DIR: ckDir } }),
      });
      await catalog.scan();

      const { rec, filePath, runner, sidecar } = await setupRunner("camera.mp4", 1, W, H, catalog);
      makeOpaqueVideo(filePath, { width: W, height: H, seconds: 1 });

      const run = await runner.run(rec, cutOutRecipe({ source: externalProRes }));
      const step = run.steps[0]!;
      expect(step.state, step.error ?? step.why ?? "").toBe("done");

      const out = sidecar("cut-out.webm");
      const rgba = decodeFirstFrameRgba(out);
      assertAlphaMatchesBoxes(rgba, W, H, [subject]);
    } finally {
      if (prevCkDir === undefined) delete process.env.CORRIDORKEY_DIR;
      else process.env.CORRIDORKEY_DIR = prevCkDir;
    }
  }, 60_000);
});

describe("no CorridorKey files in the repo or packaged app (Done when #3)", () => {
  it("contains only HomeStudio's small JS/JSON wrapper in packages/prep-modules/cut-out-corridorkey, with no CorridorKey code, weights, or downloader", async () => {
    const entries = (await readdir(CORRIDORKEY_MODULE_DIR)).sort();
    expect(entries).toEqual(["check.mjs", "corridorkey.mjs", "prep-module.json", "run.mjs"]);

    let totalBytes = 0;
    for (const name of entries) {
      const full = path.join(CORRIDORKEY_MODULE_DIR, name);
      const st = await stat(full);
      expect(st.isFile()).toBe(true);
      totalBytes += st.size;

      const text = await readFile(full, "utf8");
      // Must never download, clone, or bundle CorridorKey.
      expect(text).not.toMatch(/github\.com\/nikopueringer|huggingface\.co|corridorkey\.com/i);
      expect(text).not.toMatch(/\b(fetch\(|curl\b|wget\b|git\s+clone|pip\s+install)\b/i);
    }
    expect(totalBytes).toBeLessThan(30_000);
  });

  it("packages/prep-modules and scripts/package.mjs never copy or bundle any CorridorKey binaries, python files, or weights", async () => {
    const forbiddenExts = new Set([".py", ".pth", ".pt", ".ckpt", ".safetensors", ".whl"]);
    const modEntries = await readdir(CORRIDORKEY_MODULE_DIR, { withFileTypes: true });
    for (const entry of modEntries) {
      expect(entry.isDirectory(), `unexpected subdirectory ${entry.name}`).toBe(false);
      expect(forbiddenExts.has(path.extname(entry.name).toLowerCase())).toBe(false);
    }

    const packageScript = await readFile(path.join(REPO_ROOT, "scripts/package.mjs"), "utf8");
    expect(packageScript).not.toMatch(/corridorkey/i);
  });
});
