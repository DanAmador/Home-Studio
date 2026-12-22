import { commandOfPid, startProgram, stopPid } from "../processes";
import { closeSync, openSync } from "node:fs";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PrepLine, PrepRequest } from "@homestudio/contract/prep";

/**
 * A module in flight (HomeStudio map loose-ends, ticket 191): a step's module process kept so that an engine that
 * stops, or dies, mid-step leaves it running and the next engine finishes the step instead of starting it over.
 *
 * Nothing the module holds is a pipe to the engine. Its request is a file it reads as stdin and its stdout and stderr
 * are files, all in one folder beside the step's scratch in the cache (`<cache>/prep/<folder>/<file>/run-<step>/`,
 * never the store), with `run.json` saying who it is (its pid, the key of the step it runs for and when it started).
 * The engine follows the module by reading its `out.log` and asking whether the pid is alive; a new engine does the
 * same from `run.json`. A module that ended while no engine looked has said how in `out.log`.
 *
 * `abort(DETACH)` on the run's signal stops following and leaves the process group alone; any other abort, and the
 * timeout, send it SIGTERM and SIGKILL five seconds after, as before.
 */

export const DETACH = "detach";

const POLL_MS = 100;
const KILL_AFTER_MS = 5000;
const STDERR_TAIL = 64 * 1024;

export interface Flight {
  pid: number;
  key: string;
  command: string[];
  /** Epoch ms. */
  startedMs: number;
}

export interface Flown {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  timedOut: boolean;
  /** Following stopped on `DETACH`; the module was left running and nothing of it is settled. */
  detached?: boolean;
  /** Taken up from an earlier engine: its exit code is not known, only what it said. */
  adopted?: boolean;
}

export const flightDir = (cacheDir: string, folder: string, file: string, step: string): string => path.join(cacheDir, "prep", folder, file, `run-${step}`);

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};


const isLine = (v: unknown): v is PrepLine => typeof v === "object" && v !== null && ("progress" in v || "done" in v || "skipped" in v || "failed" in v);
const linesOf = (text: string): PrepLine[] =>
  text.split("\n").flatMap((raw) => {
    if (!raw.trim().startsWith("{")) return [];
    try {
      const parsed: unknown = JSON.parse(raw.trim());
      return isLine(parsed) ? [parsed] : [];
    } catch {
      return [];
    }
  });

/**
 * The module of an earlier engine still to follow for this step, or null when there is none: it has to be the same
 * step (its key), and either still running, as the pid says and what it is, or ended having said how.
 */
export async function adoptable(dir: string, key: string, command: string[]): Promise<Flight | null> {
  let found: Flight;
  try {
    found = JSON.parse(await readFile(path.join(dir, "run.json"), "utf8")) as Flight;
  } catch {
    return null;
  }
  if (found.key !== key || !Number.isInteger(found.pid) || found.pid <= 0 || found.command?.join("\0") !== command.join("\0")) return null;
  if (alive(found.pid) && (await commandOfPid(found.pid)).includes(path.basename(command[0]!))) return found;
  const said = linesOf(await readFile(path.join(dir, "out.log"), "utf8").catch(() => ""));
  return said.some((l) => "done" in l || "skipped" in l || "failed" in l) ? found : null;
}

export interface FlyOptions {
  dir: string;
  command: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  request: PrepRequest;
  key: string;
  /** Follow this module instead of starting one. */
  adopt: Flight | null;
  signal: AbortSignal;
  timeoutMs: number;
  onLine: (line: PrepLine) => void;
  onSpawn: (pid: number) => void;
}

/** How long a module seen gone is waited on for its exit code (764). */
const EXIT_WAIT_MS = 2000;

/** Starts the module (or takes up the one `adopt` names) and follows it until it has ended, or until `DETACH`. */
export async function flyModule(o: FlyOptions): Promise<Flown> {
  const gone = (detached: boolean): Flown => ({ code: null, signal: null, stderr: "", timedOut: false, ...(detached ? { detached } : {}) });
  if (o.signal.aborted) return gone(o.signal.reason === DETACH);
  const out = path.join(o.dir, "out.log");
  const err = path.join(o.dir, "err.log");
  let exited: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  let wake: () => void = () => undefined;
  let spawnError = "";
  let pid: number;
  let startedMs: number;
  if (o.adopt) {
    ({ pid, startedMs } = o.adopt);
  } else {
    await rm(o.dir, { recursive: true, force: true });
    await mkdir(o.dir, { recursive: true });
    await writeFile(path.join(o.dir, "request.json"), JSON.stringify(o.request));
    const fds = [openSync(path.join(o.dir, "request.json"), "r"), openSync(out, "w"), openSync(err, "w")];
    let child;
    try {
      child = startProgram(o.command[0]!, o.command.slice(1), { cwd: o.cwd, env: o.env, stdio: fds });
    } finally {
      for (const fd of fds) closeSync(fd);
    }
    child.on("error", (error) => {
      spawnError = `\n${error.message}`;
      exited = { code: null, signal: null };
      wake();
    });
    child.on("exit", (code, signal) => {
      exited = { code, signal };
      wake();
    });
    child.unref();
    startedMs = Date.now();
    pid = child.pid ?? 0;
    if (pid > 0) {
      await writeFile(path.join(o.dir, "run.json"), JSON.stringify({ pid, key: o.key, command: o.command, startedMs } satisfies Flight));
      try {
        os.setPriority(pid, 10);
      } catch {
        /* a process that ended already, or a platform that won't */
      }
      o.onSpawn(pid);
    }
  }

  const stop = (sig: NodeJS.Signals) => {
    stopPid(pid, sig);
  };
  let timedOut = false;
  let detached = false;
  let killer: NodeJS.Timeout | null = null;
  const terminate = () => {
    stop("SIGTERM");
    killer ??= setTimeout(() => stop("SIGKILL"), KILL_AFTER_MS);
    killer.unref();
  };
  const timer = setTimeout(() => {
    timedOut = true;
    terminate();
  }, Math.max(1000, o.timeoutMs - (Date.now() - startedMs)));
  timer.unref();
  const onAbort = () => {
    if (o.signal.reason === DETACH) detached = true;
    else terminate();
    wake();
  };
  o.signal.addEventListener("abort", onAbort, { once: true });
  // Aborted while it was being spawned (an engine stopping as the module starts).
  if (o.signal.aborted) onAbort();

  let offset = 0;
  let carry = Buffer.alloc(0);
  const readNew = async () => {
    const file = await open(out, "r").catch(() => null);
    if (!file) return;
    try {
      const { size } = await file.stat();
      if (size <= offset) return;
      const chunk = Buffer.alloc(size - offset);
      await file.read(chunk, 0, chunk.length, offset);
      offset = size;
      carry = Buffer.concat([carry, chunk]);
    } finally {
      await file.close();
    }
    const at = carry.lastIndexOf(10);
    if (at < 0) return;
    for (const line of linesOf(carry.subarray(0, at).toString())) o.onLine(line);
    carry = carry.subarray(at + 1);
  };

  try {
    for (;;) {
      await readNew();
      if (detached) return { ...gone(true), adopted: !!o.adopt };
      if (exited || pid <= 0 || !alive(pid)) {
        // What it wrote as it ended, and a last line without its newline.
        await readNew();
        for (const line of linesOf(carry.toString())) o.onLine(line);
        break;
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(resolve, POLL_MS).unref();
      });
    }
  } finally {
    clearTimeout(timer);
    if (killer) clearTimeout(killer);
    o.signal.removeEventListener("abort", onAbort);
  }
  // On Windows a process is gone from the pid table before Node hears its exit, where a Mac or Linux keeps it a zombie
  // until then: a module it started itself is waited on for its code, so one that ended well isn't read as code null (764).
  if (!exited && !o.adopt && pid > 0 && !detached) {
    await new Promise<void>((resolve) => {
      wake = resolve;
      setTimeout(resolve, EXIT_WAIT_MS).unref();
    });
  }
  // Whatever it left running in the group is killed now.
  if (pid > 0) stop("SIGKILL");
  const text = await readFile(err, "utf8").catch(() => "");
  const done = exited as { code: number | null; signal: NodeJS.Signals | null } | null;
  return { code: done?.code ?? null, signal: done?.signal ?? null, stderr: (text + spawnError).slice(-STDERR_TAIL), timedOut, ...(o.adopt ? { adopted: true } : {}) };
}
