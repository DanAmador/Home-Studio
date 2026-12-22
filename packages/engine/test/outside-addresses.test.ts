import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OUTSIDE_ADDRESSES, hyperframesEnv } from "../src/compositions/check";

const packages = path.join(__dirname, "../..");
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === "dist") return [];
    const file = path.join(dir, name);
    return statSync(file).isDirectory() ? walk(file) : /\.(ts|tsx|html)$/.test(name) ? [file] : [];
  });
const NOT_OUTSIDE = /^(localhost|127\.0\.0\.1|www\.w3\.org|example\.com|x|engine)$/;

describe("outside addresses", () => {
  it("starts the renderer tool with reporting off", () => {
    expect(hyperframesEnv()).toMatchObject({ HYPERFRAMES_NO_TELEMETRY: "1", DO_NOT_TRACK: "1" });
    for (const file of ["renders.ts", "compositions/check.ts"]) {
      const source = readFileSync(path.join(__dirname, "../src", file), "utf8");
      const starts = source.match(/\b(spawn|execFile|startProgram|runFile|startHyperframes|runCli)\(/g)?.length ?? 0;
      expect(source.match(/env: hyperframesEnv\(\)/g)?.length ?? 0, file).toBe(starts);
    }
  });

  it("names every host a source file can contact, and a new one fails", () => {
    const found = new Set<string>();
    for (const dir of readdirSync(packages)) {
      const src = path.join(packages, dir, "src");
      try { statSync(src); } catch { continue; }
      for (const file of walk(src)) for (const m of readFileSync(file, "utf8").matchAll(/https?:\/\/([A-Za-z0-9.-]+)/g)) found.add(m[1]!.replace(/\.$/, ""));
    }
    const unlisted = [...found].filter((host) => !NOT_OUTSIDE.test(host) && !OUTSIDE_ADDRESSES[host]);
    expect(unlisted, "add the host to OUTSIDE_ADDRESSES in compositions/check.ts, which the Setup page lists").toEqual([]);
  });
});
