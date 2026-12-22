import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

// What `pnpm package` puts in the download (scripts/pins.json). A HyperFrames update that moves to another Chrome fails here,
// not on the day of a release.
const repo = path.resolve(import.meta.dirname, "../../..");
type File = { url: string; sha256: string };
const pins = JSON.parse(readFileSync(path.join(repo, "scripts/pins.json"), "utf8")) as Record<"node" | "ffmpeg" | "chrome", { version: string; files: Record<string, File[]> }>;

describe("the download's pinned programs", () => {
  it.each(["darwin-arm64", "win32-x64"])("names Node, ffmpeg and Chrome for %s, each with a checksum", (platform) => {
    for (const tool of ["node", "ffmpeg", "chrome"] as const) {
      const files = pins[tool].files[platform] ?? [];
      expect(files.length, tool).toBeGreaterThan(0);
      for (const file of files) {
        expect(file.url).toMatch(/^https:\/\//);
        expect(file.url).toContain(pins[tool].version);
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      }
    }
  });

  it("pins the Chrome the installed HyperFrames asks for", () => {
    const dist = path.join(path.dirname(createRequire(import.meta.url).resolve("hyperframes/package.json")), "dist");
    const names = readdirSync(dist).filter((f) => f.endsWith(".js"));
    expect(names.some((f) => readFileSync(path.join(dist, f), "utf8").includes(pins.chrome.version))).toBe(true);
  });

  it("the notices name the ffmpeg, Node and Chrome that are pinned", () => {
    const notices = readFileSync(path.join(repo, "THIRD_PARTY_NOTICES.md"), "utf8");
    for (const tool of ["node", "ffmpeg", "chrome"] as const) expect(notices).toContain(pins[tool].version);
    expect(notices).toContain("autobuild-2026-08-31-13-27");
    expect(pins.ffmpeg.files["win32-x64"]![0]!.url).toContain("autobuild-2026-08-31-13-27");
  });
});
