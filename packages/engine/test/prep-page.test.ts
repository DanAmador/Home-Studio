import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FolderBindingAnswer, FolderBindingsAnswer, FolderPrepAnswer, JobsView, LibraryListing, PrepModulesAnswer, PrepPresetsAnswer, PrepSaveAnswer, RecordingPrepPlan } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";
import { fixtureLibrary, NUMBERS, numbersManifest, SUMS, sumsManifest, until, writeModule } from "./prep-fixtures";

/**
 * What the prep page asks of the engine (prep-recipes#163): which module each capability would run here and why the
 * others were passed over, the presets modules ship as data, a save that answers the recordings it left with a step to
 * run, and a folder bound to a prep without running what is already in it. A store and a library of the test's own,
 * two fake command modules; needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let media: string;
let ran: () => Promise<string[]>;
let modules: string;

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=2", "-pix_fmt", "yuv420p", path.join(media, "capture.mp4")]);
});

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const f = await fixtureLibrary();
  await writeModule(f.modules, numbersManifest(), NUMBERS);
  await writeModule(f.modules, sumsManifest(), SUMS);
  // A second numbers module that can't run here, so the first is chosen and this one is passed over.
  await writeModule(f.modules, numbersManifest({ id: "numbers.nowhere", priority: 90, requires: { binaries: ["no-such-program-anywhere"] } }), NUMBERS);
  ran = f.ran;
  modules = f.modules;
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => "abc123", prep: { moduleFolders: [f.modules] } });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const drop = async (folder: string, name: string) =>
  engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=${folder}&name=${name}`, payload: await readFile(path.join(media, "capture.mp4")), headers: { "content-type": "application/octet-stream" } });
const jobs = async () => (await call("GET", "/api/jobs")).json() as JobsView;
const prep = (scale: number) => ({ id: "fake", name: "Fake", steps: [{ id: "count", capability: "numbers", params: { scale } }, { id: "total", capability: "sums" }] });
const idle = () => until(async () => (await jobs()).lanes.preps.length === 0, 15_000, "the analyser to be idle");

describe("the prep page's reads", () => {
  it("says which module each capability runs here and why the others were passed over", async () => {
    const answer = (await call("GET", "/api/prep/modules")).json() as PrepModulesAnswer;
    expect(answer.modules.map((m) => m.id)).toEqual(expect.arrayContaining(["numbers.fake", "numbers.nowhere", "sums.fake"]));
    const numbers = answer.capabilities.find((c) => c.capability === "numbers");
    expect(numbers).toMatchObject({ module: "numbers.fake", outcome: "chosen", why: expect.stringContaining("numbers.fake") });
    expect(numbers!.passedOver).toEqual([{ module: "numbers.nowhere", why: expect.stringContaining("can't run here") }]);
    expect(answer.capabilities.map((c) => c.capability)).toEqual(expect.arrayContaining(["probe", "words", "sums"]));
  });

  it("lists the presets the modules ship, read-only, and one is used by saving a copy as the owner's", async () => {
    const { presets } = (await call("GET", "/api/prep/presets")).json() as PrepPresetsAnswer;
    const standup = presets.find((p) => p.id === "standup-set");
    expect(standup).toMatchObject({ shippedBy: "sections.claude", error: null, recipe: { id: "standup-set", name: "Stand-up set" } });
    expect(presets.find((p) => p.id === "podcast")).toMatchObject({ shippedBy: "sections.claude", error: null });
    // A preset isn't a prep of the store until it is saved as one.
    expect((await call("GET", "/api/preps/standup-set")).statusCode).toBe(404);
    const saved = await call("PUT", "/api/preps/my-sets", { ...standup!.recipe, id: "my-sets", name: "My sets" });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toEqual({ prep: expect.objectContaining({ id: "my-sets", steps: standup!.recipe!.steps }), stale: [] });
  });
});

describe("a folder bound to a prep", () => {
  it("names it in .meta/folder.json, runs none of what is there, and says what a prep of the folder would run", async () => {
    await drop("devlog", "capture.mp4");
    await idle();
    await call("PUT", "/api/preps/fake", prep(2));
    const ended = (await jobs()).ended.length;
    const bound = await call("PUT", "/api/library/folders/devlog/prep-binding", { prep: "fake" });
    expect(bound.statusCode, bound.body).toBe(200);
    // What bound it is kept beside it (352): the person on the page.
    const person = expect.objectContaining({ by: "person" });
    expect(bound.json()).toEqual({ folder: "devlog", prep: "fake", bound: true, project: null, madeBy: person, waiting: ["devlog/capture.mp4"] } satisfies FolderBindingAnswer);
    expect(JSON.parse(await readFile(path.join(store, "library", "devlog", ".meta", "folder.json"), "utf8"))).toEqual({ prep: "fake", madeBy: person });
    expect((await jobs()).lanes.preps).toEqual([]);
    expect((await jobs()).ended).toHaveLength(ended);
    expect((await call("GET", "/api/library/folders/devlog/prep-binding")).json()).toMatchObject({ prep: "fake", bound: true, waiting: ["devlog/capture.mp4"] });

    // A folder that isn't there yet is made, so a prep is bound before the first drop.
    expect((await call("PUT", "/api/library/folders/sets/prep-binding", { prep: "fake" })).json()).toEqual({ folder: "sets", prep: "fake", bound: true, project: null, madeBy: person, waiting: [] });
    expect(((await call("GET", "/api/library")).json() as LibraryListing).folders.map((f) => f.name)).toContain("sets");
    expect(((await call("GET", "/api/prep/bindings")).json() as FolderBindingsAnswer).bindings).toEqual([
      { folder: "devlog", prep: "fake", bound: true, project: null, madeBy: person },
      { folder: "sets", prep: "fake", bound: true, project: null, madeBy: person },
    ]);

    // Null takes it off: the folder runs the default again.
    expect((await call("PUT", "/api/library/folders/sets/prep-binding", { prep: null })).json()).toMatchObject({ folder: "sets", prep: "default", bound: false });
    expect(existsSync(path.join(store, "library", "sets", ".meta", "folder.json"))).toBe(false);
    expect((await call("PUT", "/api/library/folders/devlog/prep-binding", { prep: "nope" })).json()).toMatchObject({ error: "not_found", message: 'No prep "nope".' });
    expect((await call("PUT", "/api/library/folders/Not%20One/prep-binding", { prep: "fake" })).statusCode).toBe(400);
  });

  it("says a step running as running, as the library does: the plan alone calls it queued", async () => {
    await drop("devlog", "capture.mp4");
    await idle();
    await call("PUT", "/api/preps/fake", prep(2));
    await call("PUT", "/api/library/folders/devlog/prep-binding", { prep: "fake" });
    // numbers holds until the test lets it go, after it says it is counting.
    const gate = path.join(store, "gate");
    await writeFile(path.join(modules, "numbers.fake", "run.mjs"), NUMBERS.replace('say({ progress', 'import { existsSync } from "node:fs";\nsay({ progress').replace("writeFileSync(req.outputs.numbers", `while (!existsSync(${JSON.stringify(gate)})) await new Promise((r) => setTimeout(r, 50));\nwriteFileSync(req.outputs.numbers`));
    await call("POST", "/api/library/folders/devlog/prep", { requestedBy: "ui" });
    const library = async () => {
      const found = ((await call("GET", "/api/library")).json() as LibraryListing).folders.flatMap((f) => f.recordings).find((r) => r.path === "devlog/capture.mp4");
      return Object.fromEntries((found?.prep?.steps ?? []).map((s) => [s.id, s.state]));
    };
    const plan = async () => Object.fromEntries(((await call("GET", "/api/library/recordings/devlog/capture.mp4/prep")).json() as RecordingPrepPlan).steps.map((s) => [s.id, s.state]));
    await until(async () => (await library()).count === "running", 10_000, "numbers to run");
    expect(await plan()).toEqual({ count: "running", total: "queued" });
    expect(await plan()).toEqual(await library());
    await writeFile(gate, "");
    await idle();
    expect(await plan()).toEqual({ count: "done", total: "done" });
  });

  it("is caught up by a prep of the folder; a save after an edit answers the recordings left stale, and a re-run on them clears it", async () => {
    await drop("devlog", "capture.mp4");
    await idle();
    await call("PUT", "/api/preps/fake", prep(2));
    await call("PUT", "/api/library/folders/devlog/prep-binding", { prep: "fake" });
    const caught = (await call("POST", "/api/library/folders/devlog/prep", { requestedBy: "ui" })).json() as FolderPrepAnswer;
    expect(caught.queued.map((j) => [j.recording, j.recipe])).toEqual([["devlog/capture.mp4", "fake"]]);
    await idle();
    expect(await ran()).toEqual(["numbers", "sums"]);

    const stepStates = async () => {
      const found = ((await call("GET", "/api/library")).json() as LibraryListing).folders.flatMap((f) => f.recordings).find((r) => r.path === "devlog/capture.mp4");
      return Object.fromEntries((found?.prep?.steps ?? []).map((s) => [s.id, s.state]));
    };
    expect(await stepStates()).toEqual({ count: "done", total: "done" });
    // Saved unchanged, nothing is stale; the recording's plan says every step is a hit.
    expect(((await call("PUT", "/api/preps/fake", prep(2))).json() as PrepSaveAnswer).stale).toEqual([]);
    const plan = (await call("GET", "/api/library/recordings/devlog/capture.mp4/prep")).json() as RecordingPrepPlan;
    expect(plan).toMatchObject({ recording: "devlog/capture.mp4", recipe: "fake", errors: [] });
    expect(plan.steps.map((s) => [s.id, s.module, s.state])).toEqual([["count", "numbers.fake", "done"], ["total", "sums.fake", "done"]]);
    expect(plan.steps[0]!.passedOver).toEqual([{ module: "numbers.nowhere", why: expect.stringContaining("can't run here") }]);

    // A param changed: the save runs nothing and names the recording, whose plan has the step to run again.
    const edited = (await call("PUT", "/api/preps/fake", prep(3))).json() as PrepSaveAnswer;
    expect(edited).toMatchObject({ prep: { id: "fake" }, stale: [{ folder: "devlog", recordings: ["devlog/capture.mp4"] }] });
    expect((await jobs()).lanes.preps).toEqual([]);
    const after = (await call("GET", "/api/library/recordings/devlog/capture.mp4/prep")).json() as RecordingPrepPlan;
    expect(after.steps.find((s) => s.id === "count")!.state).toBe("queued");
    // The library says it too: the step the record has done that the prep would run again reads stale (and the step after it, which reads it).
    expect(await stepStates()).toEqual({ count: "stale", total: "stale" });

    // "Re-run on 1": the folder's prep queues it, and after it the save finds nothing stale.
    const rerun = (await call("POST", "/api/library/folders/devlog/prep", { requestedBy: "ui" })).json() as FolderPrepAnswer;
    expect(rerun.queued.map((j) => j.recording)).toEqual(["devlog/capture.mp4"]);
    await idle();
    expect(await ran()).toContain("numbers");
    expect(((await call("PUT", "/api/preps/fake", prep(3))).json() as PrepSaveAnswer).stale).toEqual([]);
    expect(await stepStates()).toEqual({ count: "done", total: "done" });
  });

  it("re-runs one step of a recording: steps and force, as the page's re-run button sends them", async () => {
    await drop("devlog", "capture.mp4");
    await idle();
    await call("PUT", "/api/preps/fake", prep(2));
    await call("PUT", "/api/library/folders/devlog/prep-binding", { prep: "fake" });
    await call("POST", "/api/library/folders/devlog/prep", { requestedBy: "ui" });
    await idle();
    await ran();
    const again = await call("POST", "/api/library/recordings/devlog/capture.mp4/prep", { steps: ["count"], force: true, requestedBy: "ui" });
    expect(again.statusCode, again.body).toBe(202);
    expect(again.json()).toMatchObject({ recipe: "fake", only: ["count"], force: ["count"] });
    await idle();
    expect(await ran()).toEqual(["numbers"]);
    // The job and each step it wrote say what asked for it (352): the page's re-run, the person.
    expect(again.json()).toMatchObject({ madeBy: { by: "person" } });
    const record = JSON.parse(await readFile(path.join(store, "library", "devlog", ".meta", "capture.mp4.prep.json"), "utf8")) as { steps: Record<string, { madeBy?: { by: string } }> };
    expect(record.steps.count?.madeBy).toMatchObject({ by: "person" });
  });
});
