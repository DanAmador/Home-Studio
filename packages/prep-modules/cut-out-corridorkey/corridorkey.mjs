// Helpers for cut-out.corridorkey (ticket 806): validates a user-installed CorridorKey 2.0 folder,
// builds CorridorKey CLI invocations, and locates its see-through ProRes 4444 output.
// HomeStudio never downloads or bundles CorridorKey.
import { existsSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { probeVideoStream } from "../cut-out.mjs";

export const CORRIDORKEY_ENV = "CORRIDORKEY_DIR";
export const CORRIDORKEY_ENTRY = "infer.py";

const VIDEO_EXT_RANK = new Map([
  [".mov", 0],
  [".mkv", 1],
  [".webm", 2],
  [".mp4", 3],
]);

/** Validates that a user-supplied CorridorKey 2.0 folder exists and holds its infer.py entrypoint. */
export function inspectCorridorKeyDir(rawDir) {
  const dir = typeof rawDir === "string" ? rawDir.trim() : "";
  if (!dir) {
    return {
      ok: false,
      detail: `needs ${CORRIDORKEY_ENV} to point at your CorridorKey 2.0 folder`,
    };
  }
  const resolved = path.resolve(dir);
  let stats;
  try {
    stats = statSync(resolved);
  } catch {
    return {
      ok: false,
      detail: `${CORRIDORKEY_ENV} points to "${resolved}", which does not exist`,
    };
  }
  if (!stats.isDirectory()) {
    return {
      ok: false,
      detail: `${CORRIDORKEY_ENV} points to "${resolved}", which is not a folder`,
    };
  }
  const entryScript = path.join(resolved, CORRIDORKEY_ENTRY);
  if (!existsSync(entryScript)) {
    return {
      ok: false,
      detail: `${CORRIDORKEY_ENV} ("${resolved}") does not contain ${CORRIDORKEY_ENTRY}; install CorridorKey 2.0 yourself and point ${CORRIDORKEY_ENV} at its folder`,
    };
  }
  return { ok: true, dir: resolved, entryScript };
}

/** Picks the Python binary for a CorridorKey folder: explicit override, its local venv, or PATH. */
export function findPython(corridorKeyDir, explicitPython, platform = process.platform) {
  if (typeof explicitPython === "string" && explicitPython.trim()) return explicitPython.trim();
  const candidates =
    platform === "win32"
      ? [
          path.join(corridorKeyDir, "venv", "Scripts", "python.exe"),
          path.join(corridorKeyDir, ".venv", "Scripts", "python.exe"),
        ]
      : [
          path.join(corridorKeyDir, "venv", "bin", "python"),
          path.join(corridorKeyDir, "venv", "bin", "python3"),
          path.join(corridorKeyDir, ".venv", "bin", "python"),
          path.join(corridorKeyDir, ".venv", "bin", "python3"),
        ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return platform === "win32" ? "python" : "python3";
}

/** Builds CorridorKey 2.0 CLI arguments for infer.py, asking for the see-through ProRes 4444 cutout by default. */
export function buildCorridorKeyArgs({ entryScript, input, outputDir, extraArgs = [] }) {
  const args = [entryScript, "--input", input, "--output_dir", outputDir];
  // CorridorKey 2.0 defaults to writing opaque alpha + fg videos; the see-through ProRes 4444 file needs --outputs cutout.
  const hasOutputsFlag = extraArgs.some((arg) => arg === "--outputs" || arg.startsWith("--outputs="));
  if (!hasOutputsFlag) {
    args.push("--outputs", "cutout");
  }
  return [...args, ...extraArgs];
}

/** Walks CorridorKey's output directory and returns the first see-through video file (preferring ProRes 4444 .mov). */
export async function findAlphaOutputInDir(dir, ffprobe) {
  const candidates = [];
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (VIDEO_EXT_RANK.has(ext)) candidates.push({ file: full, rank: VIDEO_EXT_RANK.get(ext) });
      }
    }
  }
  await walk(dir);
  candidates.sort((a, b) => a.rank - b.rank || a.file.localeCompare(b.file));

  for (const candidate of candidates) {
    try {
      const info = await probeVideoStream(ffprobe, candidate.file);
      if (info.hasAlpha) return { found: true, file: candidate.file, info };
    } catch {
      // Ignore unreadable or non-video files in output dir.
    }
  }
  return { found: false, files: candidates.map((c) => path.basename(c.file)) };
}
