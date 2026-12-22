import { mkdirSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// ponytail: one process-wide root, set once at start; per-call plumbing of the cache folder would touch a dozen constructors.
let root = path.join(tmpdir(), "homestudio");

/** Where the engine's temp files go: the cache folder's `tmp` (set at start), never the system's temp folder. */
export function setScratchRoot(dir: string): void {
  root = dir;
}

/** The temp root, made. */
export function scratchRoot(): string {
  mkdirSync(root, { recursive: true });
  return root;
}

/** A fresh folder of the run's own in the temp root; the caller removes it when done. */
export const scratchDir = (prefix: string): Promise<string> => mkdtemp(path.join(scratchRoot(), `${prefix}-`));
