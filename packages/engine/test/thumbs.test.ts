import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Thumbnails } from "../src/thumbs";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "thumbs-"));
  // Red for its first second, then blue.
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=64x48:d=1:r=25", "-f", "lavfi", "-i", "color=blue:s=64x48:d=2:r=25", "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v]", "-map", "[v]", "-c:v", "mjpeg", path.join(dir, "clip.mov")]);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

it("cuts a .mov thumbnail at the asked time, not frame 0", async () => {
  const jpeg = await new Thumbnails(path.join(dir, "cache"), "ffmpeg").get("p", "a", path.join(dir, "clip.mov"), 2);
  expect(jpeg).not.toBeNull();
  const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", jpeg!, "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  expect(rgb[2]!).toBeGreaterThan(150);
  expect(rgb[0]!).toBeLessThan(80);
});
