import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it } from "vitest";
import { caffeinate } from "../src/awake";

/** A stand-in child that records being killed and can be made to exit. */
function fakes() {
  const started: (EventEmitter & { killed: boolean; args: string[] })[] = [];
  const run = (args: string[]) => {
    const child = Object.assign(new EventEmitter(), { killed: false, args, kill: () => ((child.killed = true), true) });
    started.push(child);
    return child as unknown as ChildProcess;
  };
  return { started, run };
}

describe("caffeinate", () => {
  it("starts one caffeinate, tied to the engine's pid and holding the display, while on, and stops it when off", () => {
    const { started, run } = fakes();
    const awake = caffeinate(run);
    awake.set(true);
    awake.set(true);
    expect(started.map((c) => c.args)).toEqual([["-d", "-i", "-w", String(process.pid)]]);
    awake.set(false);
    expect(started[0]!.killed).toBe(true);
  });

  it("starts again after the last one exited, and a stopped one that exits late forgets nothing newer", () => {
    const { started, run } = fakes();
    const awake = caffeinate(run);
    awake.set(true);
    started[0]!.emit("exit");
    awake.set(true);
    awake.set(false);
    awake.set(true);
    started[1]!.emit("exit"); // the one stopped above, exiting now
    awake.set(true);
    expect(started).toHaveLength(3);
    awake.stop();
    expect(started[2]!.killed).toBe(true);
  });
});
