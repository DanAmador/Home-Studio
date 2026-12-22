import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/** One door for outside programs (one-clean-program 562): only media/ and processes.ts start one; the rest ask them. */
const SRC = fileURLToPath(new URL("../src", import.meta.url));
const PACKAGES = path.resolve(SRC, "../..");

/** Git, and the parakeet hearer until 516 is resolved. The agent command lines and the comment pass go through the door since 764 (a Windows claude.cmd). */
const ALLOWED = new Set(["git.ts", "compositions/parakeet.ts"]);

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : /\.(ts|tsx|mjs)$/.test(e.name) ? [path.join(dir, e.name)] : []));
const IMPORTS = /^(?!import type).*(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'](?:node:)?child_process["']/m;

it("no file outside media/ and processes.ts imports child_process, bar the agent command lines and git", () => {
  const rel = (f: string) => path.relative(SRC, f).split(path.sep).join("/");
  const found = walk(SRC).filter((f) => IMPORTS.test(readFileSync(f, "utf8"))).map(rel);
  const outside = found.filter((f) => !f.startsWith("media/") && f !== "processes.ts" && !ALLOWED.has(f));
  expect(outside).toEqual([]);
});

it("an adapter starts its programs through the engine's door too", () => {
  const adapter = path.join(PACKAGES, "adapter-command/src");
  expect(walk(adapter).filter((f) => IMPORTS.test(readFileSync(f, "utf8")))).toEqual([]);
});
