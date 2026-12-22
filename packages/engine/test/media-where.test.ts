import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execTimed, TimedOut } from "../src/media/run";
import { findMedia, onPath } from "../src/media/where";
import { stopTree } from "../src/processes";

/** Where ffmpeg comes from and how a program and its children are stopped (leans-on-packages 451, step 1). */

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "media-where-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const program = async (file: string) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "#!/bin/sh\n");
  await chmod(file, 0o755);
};

describe("finding ffmpeg", () => {
  // Its fake is a #!/bin/sh script, which Windows has no program to start (764): the Mac and Linux jobs prove it.
  it.skipIf(process.platform === "win32")("takes the setting first, a bundle next, then the PATH, each with the ffprobe beside it", async () => {
    const bin = path.join(dir, "bin");
    await program(path.join(bin, "ffmpeg"));
    await program(path.join(bin, "ffprobe"));
    const root = path.join(dir, "app");
    const pathOnly = { PATH: bin };
    expect(findMedia(root, pathOnly, "darwin", "arm64")).toEqual({ ffmpeg: path.join(bin, "ffmpeg"), ffprobe: path.join(bin, "ffprobe"), from: "path" });

    const bundle = path.join(root, "vendor", "ffmpeg", "darwin-arm64");
    await program(path.join(bundle, "ffmpeg"));
    await program(path.join(bundle, "ffprobe"));
    expect(findMedia(root, pathOnly, "darwin", "arm64")).toEqual({ ffmpeg: path.join(bundle, "ffmpeg"), ffprobe: path.join(bundle, "ffprobe"), from: "bundled" });

    const own = path.join(dir, "own", "ffmpeg");
    await program(own);
    // A set ffmpeg with no ffprobe beside it: the PATH's ffprobe.
    expect(findMedia(root, { ...pathOnly, HOMESTUDIO_FFMPEG: own }, "darwin", "arm64")).toEqual({ ffmpeg: own, ffprobe: path.join(bin, "ffprobe"), from: "setting" });
    // A bare name set is looked up on the PATH; one that isn't there stays as written, so its first run says it's missing.
    expect(findMedia(root, { ...pathOnly, HOMESTUDIO_FFMPEG: "ffmpeg" }, "darwin", "arm64").ffmpeg).toBe(path.join(bin, "ffmpeg"));
    expect(findMedia(root, { ...pathOnly, HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" }, "darwin", "arm64").ffmpeg).toBe("homestudio-no-such-ffmpeg");
  });

  it("keeps the bare names when there is none anywhere", () => {
    expect(findMedia(path.join(dir, "app"), { PATH: path.join(dir, "empty") }, "darwin", "arm64")).toEqual({ ffmpeg: "ffmpeg", ffprobe: "ffprobe", from: "missing" });
  });

  it("finds ffmpeg.exe on a Windows PATH through PATHEXT, and a bundled one with ffprobe.exe beside it", async () => {
    const bin = path.join(dir, "win");
    await program(path.join(bin, "ffmpeg.exe"));
    await program(path.join(bin, "ffprobe.exe"));
    expect(onPath("ffmpeg", { Path: bin, PATHEXT: ".COM;.EXE;.BAT" }, "win32")).toBe(path.join(bin, "ffmpeg.exe"));
    expect(onPath("ffmpeg", { PATH: bin }, "darwin")).toBeNull();
    const root = path.join(dir, "app");
    const bundle = path.join(root, "vendor", "ffmpeg", "win32-x64");
    await program(path.join(bundle, "ffmpeg.exe"));
    await program(path.join(bundle, "ffprobe.exe"));
    expect(findMedia(root, { Path: "" }, "win32", "x64")).toEqual({ ffmpeg: path.join(bundle, "ffmpeg.exe"), ffprobe: path.join(bundle, "ffprobe.exe"), from: "bundled" });
  });
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (ok: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  return ok();
};

describe.skipIf(process.platform === "win32")("stopping a program and what it started", () => {
  it("stops a whole process group, the children too", async () => {
    // A shell that starts a sleep and writes its pid, then waits on it.
    const child = spawn("sh", ["-c", "sleep 30 & echo $!; wait"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
    const grandchild = await new Promise<number>((resolve) => child.stdout!.once("data", (d: Buffer) => resolve(Number(String(d).trim()))));
    expect(alive(grandchild)).toBe(true);
    stopTree(child, { group: true });
    expect(await until(() => !alive(grandchild))).toBe(true);
    expect(await until(() => child.exitCode !== null || child.signalCode !== null)).toBe(true);
  });

  it("counts a program that already ended as stopped", async () => {
    const child = spawn("true");
    await new Promise((r) => child.once("exit", r));
    expect(() => stopTree(child, { group: true })).not.toThrow();
    expect(() => stopTree(child)).not.toThrow();
  });

  it("gives up on a command past its time limit and stops it", async () => {
    const started = Date.now();
    await expect(execTimed("sleep", ["30"], 200)).rejects.toBeInstanceOf(TimedOut);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
