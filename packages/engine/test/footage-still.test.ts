import { execFileSync } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { still } from "../src/media";

/** The frame cut by time, (N - 0.5) / fps, is the frame select=eq(n,N) chose (footage.ts cutStills). Needs ffmpeg on PATH. */
describe("a frame cut by time", () => {
  it("is the frame the old select by number chose", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "frame-"));
    const clip = path.join(dir, "c.mp4");
    // 30 frames at 25 fps, each a flat colour that changes every frame.
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:size=64x64:rate=25:duration=1.2", "-vf", "geq=r='mod(N*37,256)':g='mod(N*91,256)':b='mod(N*13,256)',format=yuv420p", "-c:v", "libx264", "-qp", "0", clip]);
    for (const n of [0, 1, 7, 19, 29]) {
      const old = path.join(dir, `old${n}.png`);
      execFileSync("ffmpeg", ["-v", "error", "-y", "-i", clip, "-vf", `select=eq(n\\,${n})`, "-frames:v", "1", old]);
      const made = await still("ffmpeg", clip, Math.max(0, n - 0.5) / 25, path.join(dir, `new${n}.png`));
      expect((await readFile(made)).equals(await readFile(old))).toBe(true);
    }
  });
});
