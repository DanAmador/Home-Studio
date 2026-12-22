import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Job, PrepJob } from "@homestudio/contract/api";
import type { PrepRecipe } from "@homestudio/contract/prep";
import { PrepCatalog } from "../src/prep/catalog";
import { DETACH, flightDir } from "../src/prep/flight";
import { PrepLane } from "../src/prep/lane";
import { PrepRunner } from "../src/prep/runner";
import { stopPid } from "../src/processes";
import { fixtureLibrary, numbersManifest, SUMS, sumsManifest, until, writeModule } from "./prep-fixtures";

/**
 * A prep step running when the engine restarts is picked up, not started over (loose-ends 191): the module of a step
 * outlives an engine that stops, and a fresh runner or lane on the same store follows it to its end; one that died
 * meanwhile is run again. Needs `node`.
 */

const REC = "inbox/clip.mp4";
let f: Awaited<ReturnType<typeof fixtureLibrary>>;
const pids: number[] = [];

/** numbers.fake, slow: it says it started, works for `SLOW_MS`, then writes its output and says done. */
const SLOW = `
import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
const req = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(process.env.RUN_LOG, "numbers\\n");
const say = (line) => console.log(JSON.stringify(line));
say({ progress: { phase: "counting", fraction: 0.1 } });
await new Promise((r) => setTimeout(r, 1500));
say({ progress: { phase: "counting", fraction: 0.9 } });
writeFileSync(req.outputs.numbers, JSON.stringify({ n: statSync(req.recording.real).size * req.params.scale }));
say({ done: {} });
`;

const recipe = (): PrepRecipe => ({
  id: "fake",
  name: "Fake",
  steps: [
    { id: "count", capability: "numbers", params: { scale: 2 } },
    { id: "total", capability: "sums", params: {} },
  ],
});

/** A runner over the fixture, as a new engine makes one. */
async function engine(): Promise<PrepRunner> {
  const catalog = new PrepCatalog({ folders: [f.modules] });
  await catalog.scan();
  return new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog });
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Runs the recipe on `runner`, lets go (as an engine stopping does) once the module has a pid, and answers the pid and what the run said. */
async function leave(runner: PrepRunner) {
  const stop = new AbortController();
  let pid = 0;
  const run = runner.run(REC, recipe(), {
    signal: stop.signal,
    onProgress: (e) => {
      if (e.pid) {
        pid = e.pid;
        pids.push(pid);
        stop.abort(DETACH);
      }
    },
  });
  const result = await run;
  // The module has started working, not only been spawned.
  await until(async () => (await readFile(f.log, "utf8")).includes("numbers"), 10_000, "the module to start");
  return { pid, result };
}

beforeEach(async () => {
  f = await fixtureLibrary();
  await writeModule(f.modules, numbersManifest(), SLOW);
  await writeModule(f.modules, sumsManifest(), SUMS);
});

afterEach(() => {
  for (const pid of pids.splice(0)) {
    stopPid(pid); // its group on a Mac or Linux, its tree on Windows (764)
  }
});

describe("a module left running by an engine that stopped", () => {
  it("is followed to its end by the next runner: the step is done once, never run again", async () => {
    const first = await engine();
    const left = await leave(first);
    // The run ended cancelled, the module went on, and its folder and the half-way state are kept for the next engine.
    expect(left.result.steps.map((s) => [s.id, s.state])).toEqual([["count", "cancelled"], ["total", "cancelled"]]);
    expect(alive(left.pid)).toBe(true);
    expect(existsSync(flightDir(f.cacheDir, "inbox", "clip.mp4", "count"))).toBe(true);
    expect(await f.ran()).toEqual(["numbers"]);

    const next = await engine();
    const seen: number[] = [];
    const result = await next.run(REC, recipe(), { onProgress: (e) => void (e.pid && seen.push(e.pid)) });
    expect(result.steps.map((s) => [s.id, s.state])).toEqual([["count", "done"], ["total", "done"]]);
    // Only sums ran: numbers started once, the module the first engine left.
    expect(await f.ran()).toEqual(["sums"]);
    // The only module it spawned is sums'.
    expect(seen).toHaveLength(1);
    expect(seen).not.toContain(left.pid);
    expect(JSON.parse(await readFile(path.join(f.root, "inbox", ".meta", "clip.mp4.numbers.json"), "utf8"))).toEqual({ n: 2000 });
    expect(existsSync(flightDir(f.cacheDir, "inbox", "clip.mp4", "count"))).toBe(false);
    expect(existsSync(path.join(f.root, "inbox", ".meta", "clip.mp4.numbers.json.part"))).toBe(false);
    // And it is recorded as any step is: the run after it is all hits.
    expect((await (await engine()).run(REC, recipe())).steps.map((s) => s.hit)).toEqual([true, true]);
  });

  it("is taken up after it ended on its own while no engine looked, from what it said", async () => {
    const left = await leave(await engine());
    await until(() => !alive(left.pid), 10_000, "the left module to end");
    const result = await (await engine()).run(REC, recipe());
    expect(result.steps.map((s) => [s.id, s.state])).toEqual([["count", "done"], ["total", "done"]]);
    expect(await f.ran()).toEqual(["numbers", "sums"]);
  });

  it("is run again when it died before it said how it ended", async () => {
    const left = await leave(await engine());
    stopPid(left.pid);
    await until(() => !alive(left.pid), 5000, "the left module to die");
    expect(await f.ran()).toEqual(["numbers"]);
    const result = await (await engine()).run(REC, recipe());
    expect(result.steps.map((s) => [s.id, s.state])).toEqual([["count", "done"], ["total", "done"]]);
    expect(await f.ran()).toEqual(["numbers", "sums"]);
  });

  it("is stopped by a cancel of the run that follows it, as any module is", async () => {
    const left = await leave(await engine());
    const cancel = new AbortController();
    const run = (await engine()).run(REC, recipe(), { signal: cancel.signal });
    await new Promise((r) => setTimeout(r, 400));
    cancel.abort();
    const result = await run;
    expect(result.steps[0]!.state).toBe("cancelled");
    await until(() => !alive(left.pid), 8000, "the module to be stopped");
    expect(existsSync(flightDir(f.cacheDir, "inbox", "clip.mp4", "count"))).toBe(false);
  });
});

describe("a fresh lane on the same store, as after an engine restart", () => {
  it("finishes the job that was running without starting its step over", async () => {
    const jobs: Job[][] = [];
    const lane = (runner: PrepRunner) =>
      new PrepLane({
        runner,
        recipes: { get: async () => recipe() },
        emit: () => undefined,
        record: { saveJobs: (j) => void jobs.push(j), ended: () => undefined },
      });
    const first = lane(await engine());
    first.start({ jobs: [], ended: [] });
    const queued = (await first.enqueue({ recording: REC, recipe: "fake", trigger: "asked" }))!;
    await until(() => first.running()?.handle != null, 10_000, "the module to start");
    pids.push(first.running()!.handle!.pid);
    await until(async () => (await readFile(f.log, "utf8")).includes("numbers"), 10_000, "the module to start working");
    first.stop();
    await until(() => first.running() === null, 10_000, "the first lane to let go");
    expect(alive(pids[0]!)).toBe(true);
    // What the first engine wrote down: the job running, as the next engine finds it.
    const left = jobs.findLast((j) => j.length > 0)!;
    expect(left.map((j) => [j.id, j.state])).toEqual([[queued.id, "running"]]);

    const ended: PrepJob[] = [];
    const second = new PrepLane({ runner: await engine(), recipes: { get: async () => recipe() }, emit: () => undefined, record: { saveJobs: () => undefined, ended: (j) => void ended.push(j as PrepJob) } });
    second.start({ jobs: left, ended: [] });
    await until(() => ended.length === 1, 15_000, "the job to end");
    expect(ended[0]).toMatchObject({ id: queued.id, state: "done" });
    expect(ended[0]!.steps.map((s) => [s.id, s.state])).toEqual([["count", "done"], ["total", "done"]]);
    expect(await f.ran()).toEqual(["numbers", "sums"]);
  });
});
