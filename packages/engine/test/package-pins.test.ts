import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// What `pnpm package` puts in the download (scripts/pins.json). It brings no Chrome: exports use the computer's own, or HyperFrames downloads one.
const repo = path.resolve(import.meta.dirname, "../../..");
type File = { url: string; sha256: string };
const pins = JSON.parse(readFileSync(path.join(repo, "scripts/pins.json"), "utf8")) as Record<"node" | "ffmpeg", { version: string; files: Record<string, File[]> }>;

describe("the download's pinned programs", () => {
  it("are Node and ffmpeg, with no Chrome", () => expect(Object.keys(pins).sort()).toEqual(["ffmpeg", "node"]));

  it.each(["darwin-arm64", "win32-x64"])("names Node and ffmpeg for %s, each with a checksum", (platform) => {
    for (const tool of ["node", "ffmpeg"] as const) {
      const files = pins[tool].files[platform] ?? [];
      expect(files.length, tool).toBeGreaterThan(0);
      for (const file of files) {
        expect(file.url).toMatch(/^https:\/\//);
        expect(file.url).toContain(pins[tool].version);
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      }
    }
  });

  it("the notices name the ffmpeg and Node that are pinned", () => {
    const notices = readFileSync(path.join(repo, "THIRD_PARTY_NOTICES.md"), "utf8");
    for (const tool of ["node", "ffmpeg"] as const) expect(notices).toContain(pins[tool].version);
    expect(notices).toContain("autobuild-2026-08-31-13-27");
    expect(pins.ffmpeg.files["win32-x64"]![0]!.url).toContain("autobuild-2026-08-31-13-27");
  });
});
