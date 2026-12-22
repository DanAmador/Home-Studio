import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encode, loudness, MediaError, sound, still } from "../src/media";

/** The media module's functions on small files ffmpeg makes here (leans-on-packages 451, step 2). */

let dir: string;
let mov: string;
let tone: string;
let silentPicture: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "media-"));
  mov = path.join(dir, "clip.mov");
  // A clip whose frame number shows: red for its first second, then blue.
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=64x48:d=1:r=25", "-f", "lavfi", "-i", "color=blue:s=64x48:d=2:r=25", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v]", "-map", "[v]", "-map", "2:a", "-c:v", "mjpeg", "-c:a", "pcm_s16le", mov]);
  tone = path.join(dir, "tone.wav");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-ar", "48000", tone]);
  silentPicture = path.join(dir, "silent.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=gray:s=64x48:d=1:r=25", "-c:v", "libx264", "-pix_fmt", "yuv420p", silentPicture]);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("still", () => {
  it("takes the frame at a time in a .mov, not its first frame", async () => {
    const out = await still("ffmpeg", mov, 2, path.join(dir, "late.png"));
    const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", out, "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    // Blue, not red: the seek landed past the first second.
    expect(rgb[2]!).toBeGreaterThan(150);
    expect(rgb[0]!).toBeLessThan(80);
    expect((await readdir(dir)).filter((f) => f.includes(".part"))).toEqual([]);
  });

  it("leaves no file and says why when the file can't be read", async () => {
    await expect(still("ffmpeg", path.join(dir, "none.mov"), 1, path.join(dir, "none.jpg"))).rejects.toBeInstanceOf(MediaError);
    expect(existsSync(path.join(dir, "none.jpg"))).toBe(false);
    expect((await readdir(dir)).filter((f) => f.includes(".part"))).toEqual([]);
  });
});

describe("loudness", () => {
  it("measures a tone, and says null for a picture with no sound", async () => {
    const got = await loudness("ffmpeg", tone, { timeoutMs: 30_000 });
    expect(got?.stream).toMatch(/Audio:/);
    // A full-scale sine is about -3 LUFS; ffmpeg's sine source plays at 1/8 of full scale, about -21.
    expect(got!.lufs).toBeGreaterThan(-30);
    expect(got!.lufs).toBeLessThan(0);
    expect(await loudness("ffmpeg", silentPicture, { timeoutMs: 30_000 })).toBeNull();
  });
});

describe("encode", () => {
  it("answers what ffmpeg printed, and says ffmpeg's own last words when it fails", async () => {
    const said = await encode("ffmpeg", ["-i", tone, "-af", "volumedetect", "-f", "null", "-"], { timeoutMs: 30_000 });
    expect(said).toMatch(/mean_volume/);
    await expect(encode("ffmpeg", ["-i", path.join(dir, "none.wav"), "-f", "null", "-"], { timeoutMs: 30_000 })).rejects.toThrow(/No such file/);
  });

  it("stops at its time limit, and when asked, saying which", async () => {
    const slow = ["-re", "-f", "lavfi", "-i", "sine=duration=60", "-f", "null", "-"];
    const started = Date.now();
    const late = await encode("ffmpeg", slow, { timeoutMs: 300 }).catch((e: unknown) => e);
    expect(late).toBeInstanceOf(MediaError);
    expect((late as MediaError).timedOut).toBe(true);
    expect((late as Error).message).toMatch(/didn't finish in 0 s/);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    await expect(encode("ffmpeg", slow, { timeoutMs: 30_000, signal: stop.signal })).rejects.toThrow("Cancelled.");
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("takes its input through a pipe it is fed", async () => {
    const out = path.join(dir, "piped.wav");
    const samples = Buffer.alloc(16000 * 2);
    await encode("ffmpeg", ["-v", "error", "-y", "-f", "s16le", "-ar", "16000", "-ac", "1", "-i", "-", out], {
      timeoutMs: 30_000,
      feed: (stdin) => {
        stdin.end(samples);
      },
    });
    expect(existsSync(out)).toBe(true);
  });
});

describe("sound", () => {
  it("decodes to mono floats at the rate asked, and a stretch of it", async () => {
    const all = await sound("ffmpeg", tone, 8000);
    expect(all.length).toBeGreaterThan(8000 * 1.95);
    expect(all.length).toBeLessThan(8000 * 2.05);
    const part = await sound("ffmpeg", tone, 8000, 0.5, 1);
    expect(part.length).toBeGreaterThan(8000 * 0.95);
    expect(part.length).toBeLessThan(8000 * 1.05);
    await expect(sound("ffmpeg", path.join(dir, "none.wav"), 8000)).rejects.toThrow(/couldn't read none\.wav/);
  });
});
