import { existsSync } from "node:fs";
import { readFile, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { PrepRecipe, PrepRecord } from "@homestudio/contract/prep";
import type { TrackIndex } from "@homestudio/contract/tracks";
import { PrepCatalog } from "../src/prep/catalog";
import { PrepPlanError } from "../src/prep/errors";
import { PrepRunner, type PrepEvent, type PrepRunOptions } from "../src/prep/runner";
import { fixtureLibrary, manifest, NUMBERS, numbersManifest, SUMS, sumsManifest, writeModule } from "./prep-fixtures";

const REC = "inbox/clip.mp4";
let f: Awaited<ReturnType<typeof fixtureLibrary>>;
let runner: PrepRunner;
const meta = (name: string) => path.join(f.root, "inbox", ".meta", `clip.mp4.${name}`);
const json = async <T>(file: string) => JSON.parse(await readFile(file, "utf8")) as T;

/** count (numbers, scale 2) then total (sums, bucket 10): 1000 bytes × 2 ÷ 10 = 200. */
const recipe = (count: Record<string, unknown> = { scale: 2 }, total: Record<string, unknown> = {}): PrepRecipe => ({
  id: "fake",
  name: "Fake",
  steps: [
    { id: "count", capability: "numbers", params: count },
    { id: "total", capability: "sums", params: total },
  ],
});

async function build(extra: (modules: string) => Promise<void> = async () => undefined, options: Partial<ConstructorParameters<typeof PrepRunner>[0]> = {}) {
  f = await fixtureLibrary();
  await writeModule(f.modules, numbersManifest(), NUMBERS);
  await writeModule(f.modules, sumsManifest(), SUMS);
  await extra(f.modules);
  const catalog = new PrepCatalog({ folders: [f.modules] });
  await catalog.scan();
  runner = new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog, ...options });
}

/** The states a run came to, by step. */
const states = (r: Awaited<ReturnType<PrepRunner["run"]>>) => Object.fromEntries(r.steps.map((s) => [s.id, s.hit ? "hit" : s.state]));

beforeEach(() => build());

describe("PrepRunner, two fake command modules on a fixture recording", () => {
  it("runs both, writes their sidecars, the record and the track index, and the second run is a cache hit", async () => {
    const first = await runner.run(REC, recipe());
    expect(states(first)).toEqual({ count: "done", total: "done" });
    expect(await f.ran()).toEqual(["numbers", "sums"]);
    expect(await json(meta("numbers.json"))).toEqual({ n: 2000 });
    expect(await json(meta("sums.json"))).toEqual([{ id: "e1", label: "total", start: 0, end: 200 }]);
    // Nothing is left half-written.
    expect(existsSync(`${meta("numbers.json")}.part`)).toBe(false);

    const record = await json<PrepRecord>(meta("prep.json"));
    expect(record).toMatchObject({ version: 1, recipe: "fake", steps: { count: { module: "numbers.fake", moduleVersion: "1.0.0", state: "done" }, total: { module: "sums.fake", state: "done" } } });
    expect(record.steps.count!.why).toMatch(/^numbers.fake: the only one, and it runs here/);
    expect(record.steps.count!.key).toMatch(/^[0-9a-f]{64}$/);
    expect(record.steps.total!.outputs.sums).toMatchObject({ file: "clip.mp4.sums.json", labels: ["total"], size: expect.any(Number) });

    // The track index has the events track, with where it came from, and not the artifact.
    const index = await json<TrackIndex>(meta("tracks.json"));
    expect(index).toMatchObject({ recording: REC, seconds: 12 });
    expect(index.tracks.map((t) => t.id)).toEqual(["sums"]);
    expect(index.tracks[0]).toMatchObject({ kind: "events", file: "clip.mp4.sums.json", labels: ["total"], made: { capability: "sums", module: "sums.fake", version: "1.0.0", params: { bucket: 10 }, hash: record.steps.total!.key } });

    const second = await runner.run(REC, recipe());
    expect(states(second)).toEqual({ count: "hit", total: "hit" });
    expect(await f.ran()).toEqual([]);
  });

  it("says what a run would do without running it, so a prep with nothing to run queues no job", async () => {
    const before = await runner.preview(REC, recipe());
    expect(before.steps.map((s) => [s.id, s.state, s.hit])).toEqual([["count", "queued", false], ["total", "queued", false]]);
    expect(await f.ran()).toEqual([]);
    expect(existsSync(meta("prep.json"))).toBe(false);
    await runner.run(REC, recipe());
    await f.ran();
    const after = await runner.preview(REC, recipe());
    expect(after.steps.map((s) => [s.id, s.state, s.hit])).toEqual([["count", "done", true], ["total", "done", true]]);
    // A changed param is seen before anything runs: its step and what reads it would run.
    const changed = await runner.preview(REC, recipe({ scale: 3 }));
    expect(changed.steps.map((s) => [s.id, s.state])).toEqual([["count", "queued"], ["total", "queued"]]);
    expect((await runner.preview(REC, recipe({ scale: 2 }, { bucket: 20 }))).steps.map((s) => [s.id, s.state])).toEqual([["count", "done"], ["total", "queued"]]);
  });

  it("re-runs only the steps after a changed param, and stops at an output that didn't change", async () => {
    await runner.run(REC, recipe());
    await f.ran();

    // A param of the last step: only it runs.
    expect(states(await runner.run(REC, recipe({ scale: 2 }, { bucket: 20 })))).toEqual({ count: "hit", total: "done" });
    expect(await f.ran()).toEqual(["sums"]);
    expect(await json(meta("sums.json"))).toEqual([{ id: "e1", label: "total", start: 0, end: 100 }]);

    // A param of the first step that changes what it writes: both run.
    expect(states(await runner.run(REC, recipe({ scale: 3 }, { bucket: 20 })))).toEqual({ count: "done", total: "done" });
    expect(await f.ran()).toEqual(["numbers", "sums"]);

    // A param that changes the key and not the output: the step runs, and what reads it is a hit (early cutoff).
    expect(states(await runner.run(REC, recipe({ scale: 3, note: "again" }, { bucket: 20 })))).toEqual({ count: "done", total: "hit" });
    expect(await f.ran()).toEqual(["numbers"]);

    expect(states(await runner.run(REC, recipe({ scale: 3, note: "again" }, { bucket: 20 })))).toEqual({ count: "hit", total: "hit" });
  });

  it("applies a module's defaults before hashing: saying a default is the same as leaving it out", async () => {
    await runner.run(REC, recipe());
    await f.ran();
    expect(states(await runner.run(REC, recipe({ scale: 2, note: "" }, { bucket: 10 })))).toEqual({ count: "hit", total: "hit" });
    expect(await f.ran()).toEqual([]);
  });

  it("`force` runs the steps named even when the key matches, and `only` runs up to a step and its feeders", async () => {
    await runner.run(REC, recipe());
    await f.ran();
    // Forced, it writes the same bytes: what reads it is a hit.
    expect(states(await runner.run(REC, recipe(), { force: ["count"] }))).toEqual({ count: "done", total: "hit" });
    expect(await f.ran()).toEqual(["numbers"]);
    const only = await runner.run(REC, recipe({ scale: 5 }), { only: ["count"] });
    expect(only.steps.map((s) => s.id)).toEqual(["count"]);
    expect(await f.ran()).toEqual(["numbers"]);
    // The last step asked for brings its feeders.
    await rm(meta("numbers.json"));
    expect((await runner.run(REC, recipe({ scale: 5 }), { only: ["total"] })).steps.map((s) => s.id)).toEqual(["count", "total"]);
    await expect(runner.run(REC, recipe(), { only: ["ghost"] })).rejects.toThrow(/no step "ghost"/);
  });

  it("misses when an output is gone or changed on disk, or the recording changed, and hits across a cutoff only on sha256", async () => {
    await runner.run(REC, recipe());
    await f.ran();
    await rm(meta("sums.json"));
    expect(states(await runner.run(REC, recipe()))).toEqual({ count: "hit", total: "done" });
    await f.ran();
    // Rewritten by hand: the recorded size and mtime no longer match.
    await writeFile(meta("numbers.json"), '{"n":1}');
    expect(states(await runner.run(REC, recipe()))).toEqual({ count: "done", total: "hit" });
    await f.ran();
    // The recording touched: its identity is size and mtime.
    const later = new Date(Date.now() + 60_000);
    await utimes(f.real, later, later);
    expect(states(await runner.run(REC, recipe()))).toEqual({ count: "done", total: "hit" });
    expect(await f.ran()).toEqual(["numbers"]);
    await writeFile(f.real, Buffer.alloc(2000, 1));
    expect(states(await runner.run(REC, recipe()))).toEqual({ count: "done", total: "done" });
    expect(await json(meta("sums.json"))).toEqual([{ id: "e1", label: "total", start: 0, end: 400 }]);
  });

  it("keeps a transient output out of the library, and makes it again only when a later step has to run", async () => {
    await runner.run(REC, recipe());
    await f.ran();
    await writeModule(f.modules, manifest({ id: "pcm.fake", takes: [{ name: "recording", kind: "recording" }], makes: [{ name: "pcm", kind: "artifact", format: "pcm", ext: "txt", transient: true }] }), `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const req = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(process.env.RUN_LOG, "pcm\\n");
writeFileSync(req.outputs.pcm, "samples");
console.log(JSON.stringify({ done: {} }));`);
    await writeModule(f.modules, manifest({ id: "heard.fake", takes: [{ name: "pcm", kind: "artifact", format: "pcm" }], makes: [{ name: "heard", kind: "words" }], params: { type: "object", properties: { model: { type: "string", default: "a" } } } }), `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const req = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(process.env.RUN_LOG, "heard " + readFileSync(req.inputs.pcm.file, "utf8") + "\\n");
writeFileSync(req.outputs.heard, JSON.stringify({ words: [] }));
console.log(JSON.stringify({ done: {} }));`);
    const catalog = new PrepCatalog({ folders: [f.modules] });
    await catalog.scan();
    runner = new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog });
    const words = (model: string): PrepRecipe => ({ id: "w", name: "W", steps: [{ id: "heard", capability: "heard", params: { model } }] });

    // The feeder is implicit, and what it made is not beside the recording.
    const first = await runner.run(REC, words("a"));
    expect(first.steps.map((s) => [s.id, s.state])).toEqual([["pcm", "done"], ["heard", "done"]]);
    expect(existsSync(meta("pcm.txt"))).toBe(false);
    const pcm = first.steps[0]!.outputs.pcm!.file;
    expect(pcm).toContain(path.join(f.cacheDir, "prep", "inbox", "clip.mp4"));
    expect(existsSync(pcm)).toBe(true);
    await f.ran();

    // Gone from the cache, and nothing needs it: both are hits.
    await rm(pcm);
    expect(states(await runner.run(REC, words("a")))).toEqual({ pcm: "hit", heard: "hit" });
    expect(await f.ran()).toEqual([]);
    // A param change: the step that reads it has to run, so what it reads is made again first.
    expect(states(await runner.run(REC, words("b")))).toEqual({ pcm: "done", heard: "done" });
    expect(await f.ran()).toEqual(["pcm", "heard samples"]);
  });

  it("reports progress and state on the way", async () => {
    const events: PrepEvent[] = [];
    await runner.run(REC, recipe(), { onProgress: (e) => events.push(e) });
    const count = events.filter((e) => e.step === "count");
    expect(count.map((e) => e.state)).toEqual(expect.arrayContaining(["running", "done"]));
    expect(count.find((e) => e.progress)).toMatchObject({ state: "running", progress: { phase: "counting", fraction: 0.5, detail: null } });
    expect(count.find((e) => e.pid !== undefined)!.pid).toBeGreaterThan(0);
    expect(events.at(-1)).toMatchObject({ step: "total", state: "done", hit: false });
  });
});

describe("PrepRunner, what goes wrong", () => {
  const boom = (body: string) => `import { readFileSync } from "node:fs";\nconst req = JSON.parse(readFileSync(0, "utf8"));\n${body}`;
  const withModules = async (id: string, script: string, over: Partial<Parameters<typeof manifest>[0]> = {}) => {
    await writeModule(f.modules, manifest({ id, takes: [{ name: "recording", kind: "recording" }], ...over }), script);
    const catalog = new PrepCatalog({ folders: [f.modules] });
    await catalog.scan();
    runner = new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog });
  };
  const one = (capability: string): PrepRecipe => ({ id: "x", name: "X", steps: [{ id: "s", capability }, { id: "after", capability: "sums" }] });

  it("fails a step that ends without a closing line, with the tail of its stderr, and skips what reads it", async () => {
    await withModules("numbers.fake", boom(`console.error("model missing: weights.bin"); process.exit(3);`), { params: { type: "object", properties: {} } });
    const r = await runner.run(REC, recipe({}));
    expect(states(r)).toEqual({ count: "failed", total: "skipped" });
    expect(r.steps[0]!.error).toMatch(/ended \(code 3\) without saying done, skipped or failed\. Its last words: model missing: weights.bin/);
    expect(r.steps[1]!.why).toBe("count failed");
    const record = await json<PrepRecord>(meta("prep.json"));
    expect(record.steps.count).toMatchObject({ state: "failed", key: null });
    expect(existsSync(`${meta("numbers.json")}.part`)).toBe(false);
  });

  it("takes the failed line's own words, and a `skipped` line skips what reads it with the same reason, written nowhere", async () => {
    await withModules("numbers.fake", boom(`console.log(JSON.stringify({ failed: { message: "the model refused" } })); process.exit(0);`), { params: { type: "object", properties: {} } });
    expect((await runner.run(REC, recipe({}))).steps[0]).toMatchObject({ state: "failed", error: "the model refused" });
    await withModules("numbers.fake", boom(`console.log("log line that is not a protocol line"); console.log(JSON.stringify({ skipped: { reason: "no sound in the video" } }));`), { params: { type: "object", properties: {} } });
    const skipped = await runner.run(REC, recipe({}));
    expect(skipped.steps.map((s) => [s.id, s.state, s.why])).toEqual([["count", "skipped", "no sound in the video"], ["total", "skipped", "no sound in the video"]]);
    expect(existsSync(meta("numbers.json"))).toBe(false);
    // A module's own skip is cached: the second run doesn't ask it again.
    await f.ran();
    expect(states(await runner.run(REC, recipe({})))).toEqual({ count: "hit", total: "skipped" });
  });

  it("fails an output that is missing or isn't what it says, and params that don't fit", async () => {
    await withModules("numbers.fake", boom(`console.log(JSON.stringify({ done: {} }));`), { params: { type: "object", properties: { scale: { type: "integer" } }, additionalProperties: false } });
    expect((await runner.run(REC, recipe({}))).steps[0]!.error).toMatch(/said done without writing its "numbers" output/);
    await withModules("numbers.fake", boom(`import { writeFileSync } from "node:fs"; writeFileSync(req.outputs.numbers, "not json"); console.log(JSON.stringify({ done: {} }));`), { params: { type: "object", properties: {} } });
    expect((await runner.run(REC, recipe({}))).steps[0]!.error).toMatch(/"numbers" output isn't JSON/);
    expect(existsSync(meta("numbers.json"))).toBe(false);
    expect((await runner.run(REC, recipe({ scale: "many" }))).steps[0]!.error).toMatch(/params don't fit/);
  });

  it("stops a module that runs past its limit", async () => {
    await withModules("numbers.fake", boom(`setInterval(() => {}, 1000);`), { params: { type: "object", properties: {} }, timeout: { base: 0.3, perMinute: 0 } });
    const r = await runner.run(REC, recipe({}));
    expect(r.steps[0]).toMatchObject({ state: "failed" });
    expect(r.steps[0]!.error).toMatch(/ran past its limit/);
  });

  it("is unavailable, not failed, when no module runs here, and failed when the step pinned one that can't", async () => {
    await writeModule(f.modules, numbersManifest({ requires: { os: [process.platform === "win32" ? "darwin" : "win32"] } }), NUMBERS);
    const catalog = new PrepCatalog({ folders: [f.modules] });
    await catalog.scan();
    runner = new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog });
    const r = await runner.run(REC, recipe());
    expect(r.steps.map((s) => [s.id, s.state])).toEqual([["count", "unavailable"], ["total", "skipped"]]);
    expect(r.steps[1]!.why).toMatch(/count has no module that runs here/);
    expect((await json<PrepRecord>(meta("prep.json"))).steps.count).toMatchObject({ state: "unavailable", module: null });
    const pinned = await runner.run(REC, { ...recipe(), steps: [{ id: "count", capability: "numbers", use: "numbers.fake" }] });
    expect(pinned.steps[0]).toMatchObject({ state: "failed", error: expect.stringMatching(/pins numbers.fake, which can't run here: needs (win32|darwin)/) });
  });

  it("refuses a recipe that can't be planned, and a manifest whose built-in isn't registered can't run", async () => {
    await expect(runner.run(REC, { id: "x", name: "X", steps: [{ id: "a", capability: "numbers" }, { id: "b", capability: "numbers" }] })).rejects.toBeInstanceOf(PrepPlanError);
    await writeModule(`${f.base}/builtin`, manifest({ id: "probe.ffprobe", makes: [{ name: "info", kind: "artifact", format: "info" }], run: { builtin: "probe" } }));
    const catalog = new PrepCatalog({ builtin: [`${f.base}/builtin`] });
    await catalog.scan();
    const bare = new PrepRunner({ library: f.library, root: f.root, cacheDir: f.cacheDir, catalog });
    const probe: PrepRecipe = { id: "p", name: "P", steps: [{ id: "probe", capability: "probe" }] };
    expect((await bare.run(REC, probe)).steps[0]).toMatchObject({ state: "unavailable", why: expect.stringContaining('built-in "probe" isn\'t registered') });
    // Registered, it runs as an engine function with the same request and lines.
    const registered = new PrepRunner({
      library: f.library,
      root: f.root,
      cacheDir: f.cacheDir,
      catalog,
      builtins: {
        probe: async (request, line) => {
          line({ progress: { phase: "probing" } });
          await writeFile(request.outputs.info!, JSON.stringify({ seconds: request.recording.seconds }));
          line({ done: {} });
        },
      },
    });
    expect((await registered.run(REC, probe)).steps[0]).toMatchObject({ state: "done" });
    expect(await json(meta("info.json"))).toEqual({ seconds: 12 });
  });

  it("stops at an abort: the module's group gets SIGTERM, its parts are removed, and the sidecars it had stay", async () => {
    await runner.run(REC, recipe());
    await f.ran();
    await withModules("numbers.fake", boom(`import { writeFileSync } from "node:fs"; writeFileSync(req.outputs.numbers, "half"); setInterval(() => {}, 1000);`), { params: { type: "object", properties: { scale: { type: "integer", default: 1 } } } });
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 400);
    const r = await runner.run(REC, recipe({ scale: 7 }), { signal: abort.signal });
    expect(r.steps.map((s) => [s.id, s.state])).toEqual([["count", "cancelled"], ["total", "cancelled"]]);
    expect(existsSync(`${meta("numbers.json")}.part`)).toBe(false);
    // What the step had before is as it was.
    expect(await json(meta("numbers.json"))).toEqual({ n: 2000 });
    expect(await json<PrepRecord>(meta("prep.json"))).toMatchObject({ steps: { count: { state: "done" } } });
  });

  it("holds a heavy step while something else asks it to yield, and runs it once that lets go", async () => {
    let busy: string | null = "the render of teaser";
    await build(async (m) => void (await writeModule(m, sumsManifest({ requires: { memoryGB: 4 } }), SUMS)), { yieldTo: () => busy, pollMs: 20 });
    // The light step goes ahead; the heavy one waits.
    const events: PrepEvent[] = [];
    const running = runner.run(REC, recipe(), { onProgress: (e) => events.push(e) });
    await new Promise((r) => setTimeout(r, 300));
    expect(await f.ran()).toEqual(["numbers"]);
    expect(events.filter((e) => e.step === "total").map((e) => [e.state, e.why])).toEqual([["waiting", "waits for the render of teaser"]]);
    busy = null;
    expect(states(await running)).toEqual({ count: "done", total: "done" });
  });
});
