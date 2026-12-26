import { chmod, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const SCRIPT = path.join(import.meta.dirname, "fake-codex.mjs");

export interface CodexCall {
  args: string[];
  prompt: string;
  cwd: string;
  home: string | null;
}

/** Installs the fake Codex in `dir` as npm would: a `codex` file, or a `codex.cmd` on Windows. Its env names its plan and its log. */
export async function installCodex(dir: string, plan: { when: string; say?: unknown; fail?: string; comments?: string }[]) {
  const windows = process.platform === "win32";
  const command = path.join(dir, windows ? "codex.cmd" : "codex");
  await writeFile(command, windows ? `@"${process.execPath}" "${SCRIPT}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${SCRIPT}" "$@"\n`);
  await chmod(command, 0o755);
  const env = { FAKE_CODEX_PLAN: path.join(dir, "plan.json"), FAKE_CODEX_LOG: path.join(dir, "calls.jsonl") };
  await writeFile(env.FAKE_CODEX_PLAN, JSON.stringify(plan));
  const calls = async (): Promise<CodexCall[]> => (await readFile(env.FAKE_CODEX_LOG, "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as CodexCall);
  return { command, env, calls };
}
