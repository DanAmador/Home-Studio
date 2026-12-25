import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Where HomeStudio's own files are (765): the one place that knows. The app runs from the source tree (`pnpm dev`) or from
 * a program folder, where the engine and the app are one bundled `main.mjs` with their files laid out beside it. Nothing
 * else in the engine or the app finds a file by where its own source sits: a bundle has no such place.
 */

/** Each piece the program reads at run time: where it is in the source tree, and where in a program folder. */
const FILES = {
  prepModules: { source: "packages/prep-modules", packaged: "prep-modules" },
  configurations: { source: "packages/engine/configurations", packaged: "configurations" },
  /** The built screens. */
  ui: { source: "packages/ui/dist", packaged: "ui" },
  guide: { source: "docs/guide", packaged: "docs/guide" },
  /** A composition's cue runtime: its source here, already built in a program folder. */
  cues: { source: "packages/runtime/src/index.ts", packaged: "runtime/homestudio-cues.js" },
  three: { source: "packages/runtime/src/three.ts", packaged: "runtime/three-gpu.js" },
  neverCaptioned: { source: "packages/engine/src/compositions/never-captioned.txt", packaged: "never-captioned.txt" },
  /** The comment pass's instructions. */
  workComments: { source: ".claude/commands/work-comments.md", packaged: ".claude/commands/work-comments.md" },
} as const;
export type ProgramFile = keyof typeof FILES;

const HERE = fileURLToPath(import.meta.url);

/** The program's folder: `HOMESTUDIO_HOME`, else the folder of the running bundle, else the source tree's root. */
export function programRoot(env: NodeJS.ProcessEnv = process.env): string {
  const set = env.HOMESTUDIO_HOME?.trim();
  if (set) return path.resolve(set);
  // Bundled, this code is main.mjs itself; from source it is still packages/engine/src/program-root.ts.
  return path.basename(HERE) === "program-root.ts" ? path.resolve(path.dirname(HERE), "../../..") : path.dirname(HERE);
}

/** Whether the program runs from a program folder, not the source tree. */
export const isPackaged = (env: NodeJS.ProcessEnv = process.env): boolean => !existsSync(path.join(programRoot(env), "pnpm-workspace.yaml"));

/**
 * The plug-ins beside the app (758): each folder of `plugins/`, or of the folder HOMESTUDIO_PLUGINS names. One may hold
 * screens (`ui/`, built in by packages/ui), configurations (`configurations/<id>/`) and adapters (`adapters.ts`). None is fine.
 */
export function pluginFolders(env: NodeJS.ProcessEnv = process.env): string[] {
  const root = env.HOMESTUDIO_PLUGINS?.trim() ? path.resolve(env.HOMESTUDIO_PLUGINS.trim()) : path.join(programRoot(env), "plugins");
  if (!existsSync(root)) return [];
  // A plug-in may be a link to its own checkout, so what a name leads to is not asked here.
  return readdirSync(root).filter((name) => !name.startsWith(".")).sort().map((name) => path.join(root, name));
}

/** One piece's full path in the folder the program runs from; whether it exists is the caller's to check. */
export const programFile = (name: ProgramFile, env: NodeJS.ProcessEnv = process.env): string =>
  path.join(programRoot(env), FILES[name][isPackaged(env) ? "packaged" : "source"]);
