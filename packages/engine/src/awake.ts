import type { ChildProcess } from "node:child_process";
import { startProgram } from "./processes";

/** Keeps the Mac awake while films are queued or running (HomeStudio#9). The engine says when; the app chooses how. */
export interface KeepAwake {
  set(on: boolean): void;
  stop(): void;
}

/**
 * macOS's `caffeinate`, holding the display awake too, because UI shots record the Game View. It is
 * tied to the engine's pid (`-w`), so it lets go even if the engine dies without stopping it.
 */
export function caffeinate(run: (args: string[]) => ChildProcess = (args) => startProgram("caffeinate", args, { stdio: "ignore", detached: false })): KeepAwake {
  let child: ChildProcess | null = null;
  const stop = () => {
    child?.kill();
    child = null;
  };
  return {
    set(on) {
      if (!on) return stop();
      if (child) return;
      const started = run(["-d", "-i", "-w", String(process.pid)]);
      child = started;
      // No caffeinate (not a Mac): filming goes on, the Mac may sleep. A stopped one that exits late forgets nothing newer.
      const gone = () => {
        if (child === started) child = null;
      };
      started.on("error", gone);
      started.on("exit", gone);
    },
    stop,
  };
}
