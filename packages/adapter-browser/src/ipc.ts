import { fork } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { CheckRequest, FilmProgress, FilmRequest, RecordProgress, RecordRequest } from "@homestudio/contract";
import type { HostSettings } from "./host";

/** What the engine's side asks of the recipes' process: one request, and for a film or a recording, perhaps a cancel. */
export type ToRecipes =
  | { op: "describe"; settings: HostSettings }
  | { op: "catalog"; settings: HostSettings }
  | { op: "check"; settings: HostSettings; request: CheckRequest }
  | { op: "film"; settings: HostSettings; request: FilmRequest }
  | { op: "record"; settings: HostSettings; request: RecordRequest }
  | { op: "cancel" };

/** What the recipes' process answers: a film's start and progress, or a recording's, as they happen, then its one answer. */
export type FromRecipes = { type: "started" } | { type: "progress"; progress: FilmProgress } | { type: "recording"; progress: RecordProgress } | { type: "done"; value: unknown };

const CHILD = fileURLToPath(new URL("./child.ts", import.meta.url));
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

/** A request sent to a recipes' process, its answer, and the process itself while it runs. */
export interface RecipesRun {
  answer: Promise<unknown>;
  cancel(): void;
}

/**
 * Starts the recipes' process for one request: `node --import tsx` on `child.ts`, in the producer's
 * folder, with its tsconfig as `TSX_TSCONFIG_PATH` (none when the producer has no such file).
 * Rejects when the process ends without answering, with the last of what it said on stderr.
 */
export function runRecipes(request: Exclude<ToRecipes, { op: "cancel" }>, tsconfig: string, onMessage: (m: FromRecipes) => void = () => undefined): RecipesRun {
  const root = request.settings.root;
  const env = { ...process.env };
  const config = path.resolve(root, tsconfig);
  if (existsSync(config)) env.TSX_TSCONFIG_PATH = config;
  else delete env.TSX_TSCONFIG_PATH;
  const child = fork(CHILD, [], {
    cwd: existsSync(root) ? root : path.dirname(CHILD),
    env,
    execArgv: ["--import", TSX],
    stdio: ["ignore", "inherit", "pipe", "ipc"],
  });
  const said: string[] = [];
  child.stderr?.on("data", (d: Buffer) => {
    process.stderr.write(d);
    said.push(d.toString());
    if (said.length > 40) said.shift();
  });
  const answer = new Promise<unknown>((resolve, reject) => {
    let answered = false;
    child.on("message", (m: FromRecipes) => {
      if (m.type === "done") {
        answered = true;
        resolve(m.value);
      } else onMessage(m);
    });
    child.on("error", (error) => {
      if (!answered) reject(error);
    });
    child.on("exit", (code, signal) => {
      if (answered) return;
      const tail = said.join("").trim().split("\n").slice(-3).join(" ");
      reject(new Error(`The recipes' process ended without answering (${signal ?? `code ${code}`})${tail ? `: ${tail}` : "."}`));
    });
  });
  child.send(request);
  return {
    answer,
    cancel: () => {
      if (child.connected) child.send({ op: "cancel" } satisfies ToRecipes);
    },
  };
}
