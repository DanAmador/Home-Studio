import { once } from "node:events";
import { createInterface } from "node:readline";
import { startProgram, stopTree } from "../processes";
import type { AgentTurn, TurnAnswer } from "./session";

/** How much of stderr a failure quotes. */
export const STDERR_TAIL = 2000;
/** A session that ignores SIGTERM this long is killed. */
const KILL_AFTER_MS = 5000;

/** What reads an agent CLI's printed lines, and says what the turn came to once it ended. */
export interface LineReader {
  read(line: string): void;
  answer(code: number | null, stderr: string): TurnAnswer;
}

/**
 * Runs one turn of an agent CLI (Claude Code, Codex, Antigravity): starts it in the turn's folder, sends `input` on standard
 * input (Windows caps a command line near 32,000 characters; a transcript is far longer), hands each printed line to the turn
 * and to `reader`, and stops it when the turn is aborted.
 */
export async function runCli(command: string, args: string[], o: { turn: AgentTurn; env: NodeJS.ProcessEnv; input?: string; reader: LineReader }): Promise<TurnAnswer> {
  const { turn, reader } = o;
  // Through the engine's door (764): a Windows `claude.cmd` runs through cmd.exe, with no window, and Stop ends its whole tree.
  const child = startProgram(command, args, { cwd: turn.cwd, env: o.env, stdio: [o.input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
  if (o.input !== undefined) {
    // A CLI that ends before reading it all (or never starts) breaks the pipe; the close and `error` events say why.
    child.stdin.on("error", () => undefined);
    child.stdin.end(o.input);
  }
  let kill: NodeJS.Timeout | undefined;
  const stop = () => {
    stopTree(child, { group: true, signal: "SIGTERM" });
    kill = setTimeout(() => stopTree(child, { group: true }), KILL_AFTER_MS);
    kill.unref();
  };
  turn.signal.addEventListener("abort", stop, { once: true });

  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    turn.onLine(line);
    reader.read(line);
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => (stderr = (stderr + chunk).slice(-STDERR_TAIL)));

  try {
    const [code] = (await Promise.all([once(child, "close"), once(lines, "close")]))[0] as [number | null];
    return reader.answer(code, stderr);
  } catch (error) {
    // `spawn` failed: no such command, or not executable.
    return { ok: false, error: `Couldn't start ${command}: ${(error as Error).message}` };
  } finally {
    clearTimeout(kill);
    turn.signal.removeEventListener("abort", stop);
  }
}

/** The JSON a text holds: the text as it is, inside a code fence, or between its first brace and its last; undefined when none. */
export function jsonIn(text: unknown): unknown {
  if (typeof text !== "string") return undefined;
  const open = text.indexOf("{");
  const close = text.lastIndexOf("}");
  for (const piece of [text, /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1], open >= 0 && close > open ? text.slice(open, close + 1) : undefined]) {
    if (piece === undefined) continue;
    try {
      return JSON.parse(piece.trim());
    } catch {
      // the next way of reading it
    }
  }
  return undefined;
}
