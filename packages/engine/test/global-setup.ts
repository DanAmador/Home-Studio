import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    /** The real git behind macOS's /usr/bin/git shim, or null where there is no shim to skip. */
    realGit: string | null;
    /** This run's temp folder: setup.ts makes it each test file's TMPDIR, and it goes when the run ends. */
    runTmp: string;
  }
}

/**
 * On macOS, /usr/bin/git is xcrun's shim, and xcrun keeps one cache per user ($TMPDIR/xcrun_db)
 * with entries per HOME. setup.ts gives each test file a home of its own, so every file's git
 * calls would miss that cache and rewrite it under its lock: with the suite's files (and other
 * packages' suites) running at once, git calls wait in line for seconds and tests time out. xcrun
 * names the real git once here, with the owner's HOME, and setup.ts puts it first on PATH.
 *
 * Every temp folder a test makes (its home, stores, projects, shots, and the engine's own scratch)
 * lands in one folder for the run, which is removed when the run ends, so runs don't pile
 * homestudio-* folders up in the system's temp. The teardown runs after every test file has
 * finished; the retries outlast a child that is still letting go of a file as it exits.
 */
export default function setup(project: TestProject): () => Promise<void> {
  let realGit: string | null = null;
  if (process.platform === "darwin") {
    try {
      realGit = execFileSync("xcrun", ["--find", "git"], { encoding: "utf8", timeout: 10_000 }).trim() || null;
    } catch {
      /* no developer tools: git is whatever PATH finds */
    }
  }
  project.provide("realGit", realGit);
  const runTmp = realpathSync(mkdtempSync(path.join(tmpdir(), "homestudio-test-run-")));
  project.provide("runTmp", runTmp);
  return () => rm(runTmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
