import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { Job, PrepJob } from "@homestudio/contract/api";
import type { PrepRecipe } from "@homestudio/contract/prep";
import { PrepCatalog } from "../src/prep/catalog";
import { PrepError } from "../src/prep/errors";
import { PrepLane } from "../src/prep/lane";
import { PrepRecipes } from "../src/prep/recipes";
import { PrepRunner } from "../src/prep/runner";
import { Store } from "../src/store";
import { analyserWorker } from "../src/workers";
import { laneRecords } from "../src/renders";
import { fixtureLibrary, NUMBERS, numbersManifest, SUMS, sumsManifest, until, writeModule } from "./prep-fixtures";

const REC = "inbox/clip.mp4";
let f: Awaited<ReturnType<typeof fixtureLibrary>>;
let lane: PrepLane;
let runner: PrepRunner;
let recipes: Map<string, PrepRecipe>;
let events: PrepJob[];
let saved: Job[][];
let ended: Job[];

const recipe = (count: Record<string, unknown> = { scale: 2 }, total: Record<string, unknown> = {}): PrepRecipe => ({
  id: "fake",
  name: "Fake",
  steps: [
    { id: "count", capability: "numbers", params: count },
    { id: "total", capability: "sums", params: total },
  ],
});

async function build(extra: () => Promise<void> = async () => undefined) {
  f = await fixtureLibrary();
  await writeModule(f.modules, numbersManifest(), NUMBERS);
  await writeModule(f.modules, sumsManifest(), SUMS);
  await extra();
  const catalog = new PrepCatalog({ folders: [f.modules] });
  await catalog.scan();
  runner = new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog });
  recipes = new Map([["fake", recipe()]]);
  events = [];
  saved = [];
  ended = [];
  lane = new PrepLane({
    runner,
    recipes: { get: async (id) => recipes.get(id) ?? null },
    emit: (job) => events.push(job),
    record: { saveJobs: (jobs) => void saved.push(jobs), ended: (job) => void ended.push(job) },
  });
}
const finished = (id: string) => until(() => lane.view().ended.some((j) => j.id === id), 15_000, `prep job ${id} to end`);
const job = (id: string) => [...lane.view().live, ...lane.view().ended].find((j) => j.id === id)!;
const ask = (more: Partial<Parameters<PrepLane["enqueue"]>[0]> = {}) => lane.enqueue({ recording: REC, recipe: "fake", trigger: "asked", ...more });

beforeEach(() => build());

describe("PrepLane", () => {
  it("runs a job to done, and the next ask queues nothing because every step is a hit", async () => {
    const queued = (await ask())!;
    expect(queued).toMatchObject({ kind: "prep", lane: "preps", recording: REC, recipe: "fake", state: "queued", worker: "analyser", trigger: "asked", requestedBy: "agent" });
    expect(queued.steps.map((s) => [s.id, s.module, s.state])).toEqual([["count", "numbers.fake", "queued"], ["total", "sums.fake", "queued"]]);
    await finished(queued.id);

    const done = job(queued.id);
    expect(done).toMatchObject({ state: "done", error: null, handle: null, cancelling: false });
    expect(done.steps.map((s) => [s.id, s.state, s.hit])).toEqual([["count", "done", false], ["total", "done", false]]);
    expect(done.steps[0]!.seconds).toBeGreaterThanOrEqual(0);
    expect(await f.ran()).toEqual(["numbers", "sums"]);
    // It was announced as it went, written down when it began and when it ended, and its history line written once.
    expect(events.map((e) => e.state)).toContain("running");
    expect(saved.at(-1)).toEqual([]);
    expect(ended.map((j) => j.id)).toEqual([queued.id]);
    expect(await ask()).toBeNull();
    expect(lane.view().live).toEqual([]);
  });

  it("a prep by another recipe whose outputs are all current rewrites the record without running anything (359)", async () => {
    recipes.set("other", { ...recipe(), id: "other", name: "Other" });
    const first = (await ask())!;
    await finished(first.id);
    const file = path.join(f.root, "inbox", ".meta", "clip.mp4.prep.json");
    expect(JSON.parse(await readFile(file, "utf8")).recipe).toBe("fake");
    expect(await ask({ recipe: "other" })).toBeNull();
    expect(JSON.parse(await readFile(file, "utf8")).recipe).toBe("other");
    expect(await f.ran()).toEqual(["numbers", "sums"]);
  });

  it("runs a job with the params it was asked with over the recipe's, and a retry or the next ask plans with them too", async () => {
    const queued = (await ask({ params: { count: { scale: 5 } } }))!;
    expect(queued.params).toEqual({ count: { scale: 5 } });
    await finished(queued.id);
    expect(job(queued.id).state).toBe("done");
    // The recipe says scale 2: the ask without params is a hit on what ran with 5, an ask with `{}` is not.
    expect(await ask()).toBeNull();
    const again = (await ask({ params: {} }))!;
    expect(again.steps.map((s) => [s.id, s.state])).toEqual([["count", "queued"], ["total", "queued"]]);
    await finished(again.id);
    await expect(ask({ params: { nope: { scale: 1 } } })).rejects.toThrow(/has no step "nope" to give params/);
  });

  it("re-runs only a changed step and what it changed, and a forced step on its own", async () => {
    await finished((await ask())!.id);
    await f.ran();
    recipes.set("fake", recipe({ scale: 2 }, { bucket: 20 }));
    const second = (await ask())!;
    // The plan, made at enqueue, already says which step is a hit.
    expect(second.steps.map((s) => [s.id, s.state, s.hit])).toEqual([["count", "done", true], ["total", "queued", false]]);
    await finished(second.id);
    expect(job(second.id).steps.map((s) => [s.id, s.state, s.hit])).toEqual([["count", "done", true], ["total", "done", false]]);
    expect(await f.ran()).toEqual(["sums"]);
    const forced = (await ask({ only: ["count"], force: ["count"] }))!;
    await finished(forced.id);
    expect(await f.ran()).toEqual(["numbers"]);
    expect(job(forced.id).steps.map((s) => s.id)).toEqual(["count"]);
  });

  it("merges a request into the recording's waiting job, and queues one follow-up behind a running one", async () => {
    await build(async () => {
      await writeModule(f.modules, numbersManifest({ params: { type: "object", properties: { scale: { type: "integer", default: 1 }, note: { type: "string", default: "" } } } }), NUMBERS.replace('say({ done: {} });', 'await new Promise((r) => setTimeout(r, 600));\nsay({ done: {} });'));
    });
    const first = (await ask())!;
    await until(() => lane.running()?.id === first.id);
    const follow = (await ask({ only: ["count"], force: ["count"] }))!;
    expect(follow.id).not.toBe(first.id);
    // A third while one is waiting joins it: `only` is the union, or everything when either was everything.
    const merged = (await ask({ only: ["total"], force: ["total"] }))!;
    expect(merged.id).toBe(follow.id);
    expect(merged).toMatchObject({ only: ["count", "total"], force: ["count", "total"] });
    expect((await ask())!.only).toBeNull();
    expect(lane.view().live.map((j) => j.id)).toEqual([first.id, follow.id]);
    await finished(follow.id);
  });

  it("puts a request with `next` before the arrivals waiting, and `runNext` refuses the job already running", async () => {
    await build(async () => {
      await writeModule(f.modules, numbersManifest(), NUMBERS.replace('say({ done: {} });', 'await new Promise((r) => setTimeout(r, 500));\nsay({ done: {} });'));
    });
    const first = (await ask())!;
    await until(() => lane.running()?.id === first.id);
    const arrival = (await ask({ recording: "inbox/two.mp4", trigger: "arrival" }))!;
    const asked = (await ask({ recording: "inbox/three.mp4", only: ["count"], next: true }))!;
    expect(lane.view().live.map((j) => j.id)).toEqual([first.id, asked.id, arrival.id]);
    expect(() => lane.runNext(first.id)).toThrow(PrepError);
    // `runNext` moves one up, behind the running job.
    expect(lane.runNext(arrival.id).id).toBe(arrival.id);
    expect(lane.view().live.map((j) => j.id)).toEqual([first.id, arrival.id, asked.id]);
    await finished(asked.id);
    expect(lane.view().ended.map((j) => j.recording).reverse()).toEqual([REC, "inbox/two.mp4", "inbox/three.mp4"]);
  });

  it("refuses a prep that isn't there, and a recording that isn't", async () => {
    await expect(ask({ recipe: "nope" })).rejects.toMatchObject({ status: 404, message: 'No prep "nope".' });
    await expect(ask({ recording: "inbox/other.mp4" })).rejects.toThrow(/no recording/);
    expect(() => lane.cancel("nope")).toThrow(/No prep job/);
  });

  it("cancels a running job by killing its module's whole process group, and the step ends cancelled", async () => {
    const pids = path.join(f.base, "pids.json");
    await build(async () => {
      await writeModule(f.modules, numbersManifest(), `
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const req = JSON.parse(readFileSync(0, "utf8"));
// Something it started, in the same group: it holds the module's stdout, so only a group kill reaches it.
const child = spawn("sleep", ["300"], { stdio: "inherit" });
writeFileSync(${JSON.stringify(pids)}, JSON.stringify({ module: process.pid, child: child.pid }));
writeFileSync(req.outputs.numbers, "{}");
setInterval(() => {}, 1000);
`);
    });
    const queued = (await ask())!;
    await until(() => readFile(pids, "utf8").then(() => true, () => false), 10_000, "the module to start");
    const { module, child } = JSON.parse(await readFile(pids, "utf8")) as { module: number; child: number };
    await until(() => lane.running()?.handle?.pid === module, 5000, "the lane to know its pid");
    expect(analyserWorker(lane.running(), lane.waitingOn())).toMatchObject({ id: "analyser", kind: "analyser", state: "analysing", job: { id: queued.id, recording: REC, step: "count" } });

    const answer = lane.cancel(queued.id);
    expect(answer.cancelling).toBe(true);
    await finished(queued.id);
    const gone = (pid: number) => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    };
    await until(() => gone(module) && gone(child), 8000, "the module and what it started to be gone");
    expect(job(queued.id)).toMatchObject({ state: "cancelled", handle: null });
    expect(job(queued.id).steps.map((s) => [s.id, s.state])).toEqual([["count", "cancelled"], ["total", "cancelled"]]);
    expect(lane.running()).toBeNull();
    expect(() => lane.cancel(queued.id)).toThrow(/has ended cancelled/);
    // Nothing retried by itself; a retry is a new job of the same request.
    expect(lane.view().live).toEqual([]);
  });

  it("takes a waiting job off the list on cancel, and tries a failed or cancelled one again as a new job", async () => {
    await build(async () => {
      await writeModule(f.modules, numbersManifest(), NUMBERS.replace('say({ done: {} });', 'await new Promise((r) => setTimeout(r, 400));\nsay({ done: {} });'));
    });
    const first = (await ask())!;
    await until(() => lane.running()?.id === first.id);
    const waiting = (await ask({ only: ["count"], force: ["count"] }))!;
    expect(lane.cancel(waiting.id).state).toBe("cancelled");
    expect(lane.view().live.map((j) => j.id)).toEqual([first.id]);
    await finished(first.id);
    await expect(lane.retry(first.id)).rejects.toThrow(/finished/);
    const retried = await lane.retry(waiting.id);
    expect(retried).toMatchObject({ trigger: "retry", retryOf: waiting.id, only: ["count"] });
    await expect(lane.retry(waiting.id)).rejects.toThrow(/already being tried again/);
    await finished(retried.id);
    expect(job(retried.id).state).toBe("done");
  });

  it("fails a job whose step failed, with the step's words, and keeps what finished before it", async () => {
    await build(async () => {
      await writeModule(f.modules, sumsManifest(), `import { readFileSync } from "node:fs";\nJSON.parse(readFileSync(0, "utf8"));\nconsole.log(JSON.stringify({ failed: { message: "out of memory" } }));`);
    });
    const queued = (await ask())!;
    await finished(queued.id);
    expect(job(queued.id)).toMatchObject({ state: "failed", error: "out of memory" });
    expect(job(queued.id).steps.map((s) => [s.id, s.state])).toEqual([["count", "done"], ["total", "failed"]]);
    // What finished is a hit on the retry.
    expect((await lane.retry(queued.id)).steps.map((s) => [s.id, s.hit])).toEqual([["count", true], ["total", false]]);
  });

  it("starts again with what a previous engine left: a running job first and queued, its finished steps hits", async () => {
    await finished((await ask())!.id);
    await f.ran();
    ended.length = 0;
    const left = (id: string, over: Partial<PrepJob>): PrepJob => ({
      kind: "prep", lane: "preps", id, recording: REC, recipe: "fake", only: null, force: [], trigger: "arrival", state: "queued", steps: [], error: null, handle: null, cancelling: false, retryOf: null,
      requestedBy: "ui", worker: "analyser", commits: { homestudio: null }, enqueuedAt: "2026-10-27T00:00:00.000Z", startedAt: null, endedAt: null, ...over,
    });
    const running = left("left-running", { state: "running", startedAt: "2026-10-27T00:00:00.000Z", force: ["total"], handle: { step: "total", pid: 1, lines: "", stderr: "" } });
    // A new engine: a lane of its own over the same files.
    lane = new PrepLane({ runner, recipes: { get: async (id) => recipes.get(id) ?? null }, emit: (j) => events.push(j), record: { saveJobs: () => undefined, ended: (j) => void ended.push(j) } });
    lane.start({ jobs: [left("left-waiting", {}), running, left("left-cancelling", { cancelling: true })], ended: [left("old", { state: "done" })] });
    expect(lane.view().ended.map((j) => [j.id, j.state])).toEqual([["old", "done"], ["left-cancelling", "cancelled"]].reverse());
    await finished("left-running");
    await finished("left-waiting");
    // The running job went first, and only its forced step ran again: the other was a hit.
    expect(ended.map((j) => j.id)).toEqual(["left-cancelling", "left-running", "left-waiting"]);
    expect(job("left-running")).toMatchObject({ state: "done", handle: null });
    expect(job("left-running").steps.map((s) => [s.id, s.hit])).toEqual([["count", true], ["total", false]]);
    expect(await f.ran()).toEqual(["sums"]);
  });

  it("answers settled and liveFor from its jobs", async () => {
    const queued = (await ask())!;
    expect(lane.liveFor(REC)).toMatchObject({ id: queued.id });
    expect(lane.liveFor("inbox/else.mp4")).toBeNull();
    expect(await lane.settled(REC, "count")).toBe("done");
    expect(lane.liveFor(REC)).toBeNull();
    expect(await lane.settled(REC, "ghost")).toBeNull();
  });
});

describe("laneRecords", () => {
  it("writes the films, the renders and the preps into one jobs list", () => {
    const written: Job[][] = [];
    const lanes = laneRecords({ saveJobs: (jobs) => void written.push(jobs), ended: () => undefined });
    const j = (id: string, kind: "film" | "render" | "prep") => ({ id, kind }) as unknown as Job;
    lanes.preps.saveJobs([j("p", "prep")]);
    lanes.films.saveJobs([j("f", "film")]);
    lanes.renders.saveJobs([j("r", "render")]);
    expect(written.at(-1)!.map((x) => x.id)).toEqual(["f", "r", "p"]);
  });
});

describe("PrepRecipes", () => {
  it("saves a prep as <store>/preps/<id>.json, lists it beside the engine's own, and refuses what isn't one", async () => {
    const root = path.join(f.base, "store");
    const store = new Store(root);
    const own: PrepRecipe = { id: "default", name: "Default", steps: [{ id: "probe", capability: "probe" }] };
    const preps = new PrepRecipes(store, { default: own });
    expect(await preps.list()).toEqual([own]);
    await preps.save("standup", { id: "standup", name: "Stand-up", steps: [{ id: "words", capability: "words" }, { id: "bits", capability: "sections", params: { prompt: "bits" }, from: { words: "words" } }], queries: [{ handle: "laughs" }] });
    expect(JSON.parse(await readFile(path.join(root, "preps", "standup.json"), "utf8"))).toMatchObject({ id: "standup", steps: [{ id: "words" }, { id: "bits", params: { prompt: "bits" } }] });
    expect((await preps.list()).map((r) => r.id)).toEqual(["default", "standup"]);
    expect((await preps.get("standup"))!.name).toBe("Stand-up");
    expect(await preps.get("default")).toEqual(own);
    expect(await preps.get("../escape")).toBeNull();
    await expect(preps.save("standup", { id: "other", name: "X", steps: [{ id: "a", capability: "a" }] })).rejects.toMatchObject({ status: 400 });
    await expect(preps.save("x", { id: "x", name: "X", steps: [] })).rejects.toThrow(/at least one step/);
    await expect(preps.save("x", { id: "x", name: "X", steps: [{ id: "a", capability: "a" }, { id: "a", capability: "b" }] })).rejects.toThrow(/used twice/);
    await expect(preps.save("default", { ...own })).rejects.toMatchObject({ status: 409 });
    await expect(preps.remove("default")).rejects.toMatchObject({ status: 409 });
    await preps.remove("standup");
    await expect(preps.remove("standup")).rejects.toMatchObject({ status: 404 });
    // Pure data: the manifest of a module is not a prep.
    expect(await preps.list()).toEqual([own]);
  });
});
