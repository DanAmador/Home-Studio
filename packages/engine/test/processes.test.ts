import { describe, expect, it } from "vitest";
import { commandOfPid, startProgram, stopPid, stopTree } from "../src/processes";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (fn: () => boolean, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end && !fn(); ) await new Promise((r) => setTimeout(r, 25));
  return fn();
};
/** A shell that starts a sleeping grandchild and tells its pid. */
const withGrandchild = (o = {}) => startProgram(process.execPath, ["-e", 'const c=require("child_process").spawn("sleep",["60"],{stdio:"ignore"});console.log(c.pid);setInterval(()=>{},1e3)'], { stdio: ["ignore", "pipe", "pipe"], ...o });
const pidOf = (child: ReturnType<typeof withGrandchild>) => new Promise<number>((resolve) => child.stdout.once("data", (b: Buffer) => resolve(Number(b.toString().trim()))));

describe.skipIf(process.platform === "win32")("the one door for programs", () => {
  it("stopTree with the group ends the program and what it started", async () => {
    const child = withGrandchild();
    const grand = await pidOf(child);
    stopTree(child, { group: true, signal: "SIGTERM" });
    expect(await until(() => !alive(grand))).toBe(true);
    expect(await until(() => child.exitCode !== null || child.signalCode !== null)).toBe(true);
  });

  it("an abort signal stops it as a stop does", async () => {
    const stop = new AbortController();
    const child = withGrandchild({ signal: stop.signal });
    const grand = await pidOf(child);
    stop.abort();
    expect(await until(() => !alive(grand))).toBe(true);
  });

  it("a time limit stops a program that runs past it", async () => {
    const child = withGrandchild({ timeoutMs: 400 });
    const grand = await pidOf(child);
    expect(await until(() => !alive(grand))).toBe(true);
  });

  it("stopPid and commandOfPid reach a program known by its id only", async () => {
    const child = withGrandchild();
    const grand = await pidOf(child);
    expect(await commandOfPid(child.pid!)).toContain("node");
    expect(stopPid(child.pid!, "SIGTERM")).toBe(true);
    expect(await until(() => !alive(grand))).toBe(true);
    expect(await commandOfPid(2 ** 22 - 3)).toBe("");
  });
});
