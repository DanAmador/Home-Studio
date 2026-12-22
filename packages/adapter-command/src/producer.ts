import type { ChildProcess } from "node:child_process";
import path from "node:path";
import type {
  CatalogResponse,
  CheckRequest,
  CheckResponse,
  DescribeResponse,
  FilmHooks,
  FilmOutcome,
  FilmProgress,
  FilmRequest,
  Producer,
  StatusResponse,
} from "@homestudio/contract";
import { commandOfPid, ContractViolation, finishedShot, startProgram, stopPid, stopTree, whyInvalid, type Def } from "@homestudio/engine";

export interface CommandProducerOptions {
  /** How long a film may run before it's stopped. An hour when unsaid: a native app may plan for minutes before it films. */
  filmTimeoutMs?: number;
  /** How long describe, catalog, check and status may take. */
  askTimeoutMs?: number;
}

const FILM_TIMEOUT_MS = 60 * 60 * 1000;
const ASK_TIMEOUT_MS = 60 * 1000;

/** A command that didn't answer: it wasn't found, it exited without an answer, or it ran past its limit. */
export class CommandFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommandFailed";
  }
}

/** Every command producer, so the engine's exit takes their films with it (`close` does the same on purpose). */
const open = new Set<CommandProducer>();
process.once("exit", () => {
  for (const producer of open) producer.stopAll();
});

/** The last lines a command wrote to stderr, for a message. */
const tail = (text: string, lines = 12) => text.trim().split("\n").slice(-lines).join("\n");

/** A callback's own failure is never the film's. */
const quietly = (call: () => void) => {
  try {
    call();
  } catch {
    /* the caller's problem; the film goes on */
  }
};

/**
 * The Producer for a project that films itself through a command line (`CONTEXT.md`, "Producer
 * contract"): each operation runs the producer's own command with the operation's name after its
 * arguments, in the producer's folder. A request (check, film) goes in on stdin as JSON. The answer
 * comes back on stdout as JSON lines: describe, catalog, check and status write one, the answer; a
 * film writes `{"progress": FilmProgress}` lines as it goes and ends with `{"outcome": FilmOutcome}`.
 * stderr is the command's own log, kept for a message when it fails. Every answer is checked against
 * the contract's schema, so nothing the command gets wrong reaches a caller as data.
 *
 * A film's handle is its process id; `cancel` stops its process group. A native app
 * films this way: its command opens the app's own window, plays the recipe in it and encodes what it
 * drew.
 */
export class CommandProducer implements Producer {
  private readonly films = new Map<string, ChildProcess>();
  private readonly filmTimeoutMs: number;
  private readonly askTimeoutMs: number;

  constructor(
    private readonly id: string,
    private readonly folder: string,
    private readonly command: readonly string[],
    options: CommandProducerOptions = {},
  ) {
    if (command.length === 0) throw new Error(`Producer ${id} needs a "command": the program and its arguments, such as ["node", "homestudio/producer.mjs"].`);
    this.filmTimeoutMs = options.filmTimeoutMs ?? FILM_TIMEOUT_MS;
    this.askTimeoutMs = options.askTimeoutMs ?? ASK_TIMEOUT_MS;
    open.add(this);
  }

  /** Stops every film this producer started and forgets it: what the engine's close and exit call, so no film outlives it. */
  close(): void {
    this.stopAll();
    open.delete(this);
  }

  stopAll(): void {
    for (const child of this.films.values()) stop(child);
  }

  describe(): Promise<DescribeResponse> {
    return this.ask("describe", "DescribeResponse");
  }

  catalog(): Promise<CatalogResponse> {
    return this.ask("catalog", "CatalogResponse");
  }

  check(request: CheckRequest): Promise<CheckResponse> {
    return this.ask("check", "CheckResponse", request);
  }

  /** `filming` while one of this producer's own films runs, else the command's answer; a command that won't answer is `not_ready`. */
  async status(): Promise<StatusResponse> {
    if (this.films.size > 0) return { ready: false, refusal: "filming", detail: `HomeStudio is filming a shot with ${this.id}.` };
    try {
      return await this.ask<StatusResponse>("status", "StatusResponse");
    } catch (error) {
      if (error instanceof CommandFailed) return { ready: false, refusal: "not_ready", detail: error.message };
      throw error;
    }
  }

  async film(request: FilmRequest, onProgress?: (progress: FilmProgress) => void, hooks?: FilmHooks): Promise<FilmOutcome> {
    const status = await this.status();
    if (!status.ready) return { state: "refused", code: status.refusal ?? "not_ready", ...(status.detail ? { message: status.detail } : {}) };
    const asked = new Date().toISOString();
    let outcome: unknown = null;
    let run: Run;
    try {
      run = this.run("film", request, this.filmTimeoutMs, (line) => {
        if ("progress" in line) {
          if (whyInvalid("FilmProgress", line.progress) === null) quietly(() => onProgress?.(line.progress as FilmProgress));
        } else if ("outcome" in line) outcome = line.outcome;
      });
    } catch (error) {
      return { state: "refused", code: "not_ready", message: error instanceof Error ? error.message : String(error) };
    }
    const handle = String(run.child.pid);
    this.films.set(handle, run.child);
    quietly(() => hooks?.onStarted?.(handle));
    try {
      const ended = await run.ended;
      if (outcome === null) {
        // It died before it answered, but the shot may have landed first: only one filmed since it was asked for counts.
        const landed = await finishedShot(request.folder, asked);
        if (landed) return landed;
        const why = ended.timedOut ? `ran past ${this.filmTimeoutMs} ms` : ended.signal ? `was stopped (${ended.signal})` : `exited ${ended.code} without an outcome`;
        return { state: "failed", code: ended.timedOut ? "timeout" : "stage_failed", problems: [], message: `${this.id}'s film ${why}.${ended.stderr ? `\n${tail(ended.stderr)}` : ""}` };
      }
      const why = whyInvalid("FilmOutcome", outcome);
      if (why) throw new ContractViolation(`${this.id}'s film answered something the contract rejects: ${why}`);
      return outcome as FilmOutcome;
    } finally {
      this.films.delete(handle);
    }
  }

  /** Stops the film's process group; the film then ends as stopped, unless its shot already landed. */
  async cancel(handle: string): Promise<string> {
    const child = this.films.get(handle);
    if (child) {
      if (child.exitCode !== null) return "That film isn't running.";
      stop(child);
      return "Stopped the film.";
    }
    // A film of an engine that restarted: its handle is a process id this producer no longer holds. It is stopped only
    // while that process is still this producer's program (a reused id isn't), so a requeued film never runs beside it.
    const pid = Number(handle);
    if (!Number.isInteger(pid) || pid <= 1) return "That film isn't running.";
    const line = await commandOfPid(pid);
    if (!line.includes(path.basename(this.command[0]!))) return "That film isn't running.";
    if (!stopPid(pid, "SIGTERM")) return "That film isn't running.";
    return "Stopped the film left from before the restart.";
  }

  /** Runs one operation that answers in a single line, and returns the answer if the schema's definition accepts it. */
  private async ask<T>(operation: string, def: Def, request?: unknown): Promise<T> {
    let answer: unknown = undefined;
    const run = this.run(operation, request, this.askTimeoutMs, (line) => {
      answer = line;
    });
    const ended = await run.ended;
    if (answer === undefined) {
      const why = ended.timedOut ? `ran past ${this.askTimeoutMs} ms` : `exited ${ended.code ?? ended.signal} without an answer`;
      throw new CommandFailed(`${this.id}'s ${operation} ${why}.${ended.stderr ? `\n${tail(ended.stderr)}` : ""}`);
    }
    const why = whyInvalid(def, answer);
    if (why) throw new ContractViolation(`${this.id}'s ${operation} answered something the contract rejects: ${why}`);
    return answer as T;
  }

  /** Starts the command for one operation, feeding it the request and each JSON line it writes to `onLine`. Throws CommandFailed when it can't start. */
  private run(operation: string, request: unknown, timeoutMs: number, onLine: (line: Record<string, unknown>) => void): Run {
    const [program, ...args] = this.command;
    const child = startProgram(program!, [...args, operation], { cwd: this.folder, stdio: ["pipe", "pipe", "pipe"], env: process.env });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const read = (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      let newline: number;
      while ((newline = stdout.indexOf("\n")) >= 0) {
        const text = stdout.slice(0, newline).trim();
        stdout = stdout.slice(newline + 1);
        if (!text.startsWith("{")) continue;
        try {
          const parsed = JSON.parse(text) as unknown;
          if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) onLine(parsed as Record<string, unknown>);
        } catch {
          /* not one of its answers: a line of its own log */
        }
      }
    };
    child.stdout!.on("data", read);
    child.stderr!.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-64 * 1024);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      stop(child);
    }, timeoutMs);
    const ended = new Promise<Ended>((resolve) => {
      child.on("error", (error) => {
        clearTimeout(timer);
        resolve({ code: null, signal: null, timedOut, stderr: `${stderr}\n${this.command.join(" ")}: ${error.message}` });
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        if (stdout.trim()) read(Buffer.from("\n"));
        resolve({ code, signal, timedOut, stderr });
      });
    });
    child.stdin!.on("error", () => {
      /* it exited before reading its request; its exit says why */
    });
    child.stdin!.end(request === undefined ? "" : JSON.stringify(request));
    return { child, ended };
  }
}

interface Ended {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stderr: string;
}

interface Run {
  child: ChildProcess;
  ended: Promise<Ended>;
}

/** Stops a command and whatever it started (its process group), the app it opened too. */
function stop(child: ChildProcess) {
  stopTree(child, { group: true, signal: "SIGTERM" });
}
