import { execFile } from "node:child_process";
import { stopTree } from "../processes";

/** What a timed command was killed for running past. */
export class TimedOut extends Error {
  constructor(readonly command: string, readonly ms: number) {
    super(`${command} didn't answer within ${Math.round(ms / 1000)} s.`);
  }
}

/**
 * The media module's one runner (leans-on-packages 451): `execFile` with an argument list and no shell, no window on
 * Windows, that gives up. Past `timeoutMs` the process is stopped outright (`stopTree`: a process stuck behind a macOS
 * privacy prompt may not exit on a polite signal) and the promise rejects with TimedOut at once, without waiting for
 * the pipes to close, since a child of a killed script can hold them open. `signal` stops it the same way.
 */
export function execTimed(command: string, args: string[], timeoutMs: number, options: { encoding?: "buffer"; maxBuffer?: number; signal?: AbortSignal } = {}): Promise<{ stdout: string | Buffer }> {
  const { signal, ...rest } = options;
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { ...rest, windowsHide: true, killSignal: "SIGKILL", ...(signal ? { signal } : {}) }, (error, stdout) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve({ stdout });
    });
    const timer = setTimeout(() => {
      stopTree(child);
      child.stdout?.destroy();
      child.stderr?.destroy();
      reject(new TimedOut(command, timeoutMs));
    }, timeoutMs);
  });
}
