import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckResponse, FilmOutcome } from "@homestudio/contract";
import type { FilmJob, VerifyAllReport, VerifyAllStarted } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer, gate } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/** Fastify's `inject` sends `host: localhost:80`. */
const INJECT_PORT = 80;

let engine: Engine;
let fake: FakeProducer;

const SCHEDULE = [{ t: 0, who: "play", do: "click" }, { t: 1, who: "stop", do: "click" }];
const recipe = (name: string) => ({ name, about: name, needs: { ui: false, stage: null }, parameters: [{ name: "schedule", type: { kind: "values", name: "act" }, default: SCHEDULE }] });
const reachedAll = { frames: 40, actions: [{ frame: 3, do: "click", who: "play", words: "Click play" }, { frame: 33, do: "click", who: "stop", words: "Click stop" }], beats: [{ name: "done", frame: 38 }] };
const brokenAt: FilmOutcome = {
  state: "failed",
  code: "stage_failed",
  problems: [{ code: "stage_failed", parameter: null, message: 'No control named "stop" on the page.' }],
  reached: [{ frames: 12, actions: [reachedAll.actions[0]!], beats: [] }],
};

beforeEach(async () => {
  const made = await makeProducer();
  const config = resolveConfig({ port: INJECT_PORT, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, {
    HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg",
  });
  fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  fake.describe = async () =>
    ({
      contract: 1,
      producer: "t",
      commit: null,
      // "Tour_Two" is no shot segment as it is: it is slugged for the shot's name.
      recipes: ["good", "broken", "bad-params", "Tour_Two"].map(recipe),
      valueTypes: [{ name: "act", fields: [{ name: "t", type: { kind: "number" } }, { name: "who", type: { kind: "text" } }, { name: "do", type: { kind: "text" } }] }],
    }) as never;
  fake.checkAnswer = () => ({ ok: true, problems: [] });
  fake.filmAnswer = (r): FilmOutcome => (r.recipe === "broken" ? brokenAt : { state: "verified", reached: [reachedAll] });
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => "c0ffee" });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const start = () => call("POST", "/api/producers/t/verify-all");
const report = async (run: string) => (await call("GET", `/api/producers/t/verify-all/${run}`)).json() as VerifyAllReport;
const refuseBadParams = () => {
  fake.checkAnswer = () => ({ ok: true, problems: [] });
  const check = fake.check.bind(fake);
  fake.check = async (request) =>
    request.recipe === "bad-params"
      ? (fake.checks.push(request), { ok: false, problems: [{ code: "invalid_parameter", parameter: "schedule", message: "schedule: the action's who is not on the page." }] } satisfies CheckResponse)
      : check(request);
};

describe("verify-all, through the API (HomeStudio#220)", () => {
  it("checks every recipe on its defaults and queues one dry film per recipe that passes, named for the run", async () => {
    refuseBadParams();
    const res = await start();
    expect(res.statusCode).toBe(202);
    const started = res.json() as VerifyAllStarted;
    expect(fake.checks.slice(0, 4).map((c) => [c.recipe, c.parameters])).toEqual([["good", {}], ["broken", {}], ["bad-params", {}], ["Tour_Two", {}]]);
    expect(started.run).toMatch(/^[0-9a-f]{8}$/);
    expect(started.jobs.map((j) => [j.recipe, j.shot])).toEqual([
      ["good", `verify-all-${started.run}/good`],
      ["broken", `verify-all-${started.run}/broken`],
      ["Tour_Two", `verify-all-${started.run}/tour-two`],
    ]);
    expect(started.refused.map((r) => r.recipe)).toEqual(["bad-params"]);

    await vi.waitFor(async () => expect((await report(started.run)).state).toBe("done"), { timeout: 5000 });
    const queued = ((await call("GET", "/api/films")).json() as FilmJob[]).filter((j) => started.jobs.some((s) => s.job === j.id));
    expect(queued).toHaveLength(3);
    expect(queued.every((j) => j.dry && j.parameters && Object.keys(j.parameters).length === 0)).toBe(true);
    // Only the passing recipes were filmed, each dry and into the cache, not the shots folder.
    expect(fake.films.map((f) => [f.recipe, f.dry])).toEqual([["good", true], ["broken", true], ["Tour_Two", true]]);
  });

  it("reports a refused recipe as refused with check's problems, a verified one with its frames and beats, and a failed one at its first failing action and why", async () => {
    refuseBadParams();
    const { run } = (await start()).json() as VerifyAllStarted;
    await vi.waitFor(async () => expect((await report(run)).state).toBe("done"), { timeout: 5000 });
    const done = await report(run);
    expect(done).toMatchObject({ run, producer: "t", state: "done", counts: { verified: 2, failed: 1, refused: 1, running: 0, queued: 0 } });
    const by = new Map(done.recipes.map((r) => [r.recipe, r]));
    expect(by.get("good")).toMatchObject({ state: "verified", frames: 40, beats: 1 });
    expect(by.get("good")!.firstFailure).toBeUndefined();
    expect(by.get("bad-params")).toEqual({ recipe: "bad-params", state: "refused", problems: [{ code: "invalid_parameter", parameter: "schedule", message: "schedule: the action's who is not on the page." }] });
    expect(by.get("broken")).toMatchObject({ state: "failed", firstFailure: { section: "clip", clip: "schedule", index: 1, do: "click", who: "stop", why: 'No control named "stop" on the page.' } });
    expect(by.get("Tour_Two")).toMatchObject({ state: "verified" });
  });

  it("names the action a stage, a setup or a clip failed at, and why it is not version-proof when the provider says so (#222)", async () => {
    const at = (failedAt: object, message: string): FilmOutcome => ({ state: "failed", code: "stage_failed", problems: [{ code: "stage_failed", parameter: null, message }], failedAt } as never);
    fake.filmAnswer = (r): FilmOutcome =>
      r.recipe === "good"
        ? at({ section: "stage", index: 1, do: "pick-step", who: "step:9", residue: "locator" }, "The recipe's stage failed: no step 9.")
        : r.recipe === "broken"
          ? at({ section: "setup", clip: "second", index: 0, do: "click", who: "play" }, "The recipe's film failed: no play.")
          : r.recipe === "bad-params"
            ? at({ section: "clip", clip: "first", index: 1, do: "click", who: "stop", residue: "point" }, "The recipe's film failed: no stop.")
            : { state: "verified", reached: [reachedAll] };
    const { run } = (await start()).json() as VerifyAllStarted;
    await vi.waitFor(async () => expect((await report(run)).state).toBe("done"), { timeout: 5000 });
    const by = new Map((await report(run)).recipes.map((r) => [r.recipe, r]));
    expect(by.get("good")).toMatchObject({ state: "failed", firstFailure: { section: "stage", clip: null, index: 1, do: "pick-step", who: "step:9", residue: "locator", why: "The recipe's stage failed: no step 9." } });
    // No answer from a hook, no residue field.
    expect(by.get("broken")!.firstFailure).toEqual({ section: "setup", clip: "second", index: 0, do: "click", who: "play", why: "The recipe's film failed: no play." });
    expect(by.get("bad-params")).toMatchObject({ state: "failed", firstFailure: { section: "clip", clip: "first", index: 1, residue: "point" } });
    expect(by.get("good")!.message).toBeUndefined();
  });

  it("says queued and running while the dry films wait and play, and the run done only when every one has ended", async () => {
    const playing = gate<FilmOutcome>();
    fake.filmAnswer = () => playing.opened;
    const { run } = (await start()).json() as VerifyAllStarted;
    await vi.waitFor(async () => expect((await report(run)).counts).toMatchObject({ running: 1, queued: 3 }));
    expect((await report(run)).state).toBe("running");
    playing.release({ state: "verified", reached: [reachedAll] });
    await vi.waitFor(async () => expect((await report(run)).state).toBe("done"), { timeout: 5000 });
    expect((await report(run)).counts).toMatchObject({ verified: 4, failed: 0, refused: 0 });
  });

  it("reports a failed verify that stopped at no action by the job's words", async () => {
    fake.filmAnswer = () => ({ state: "failed", code: "timeout", problems: [{ code: "timeout", parameter: null, message: "The page never loaded." }] });
    const { run } = (await start()).json() as VerifyAllStarted;
    await vi.waitFor(async () => expect((await report(run)).state).toBe("done"), { timeout: 5000 });
    const row = (await report(run)).recipes[0]!;
    expect(row).toMatchObject({ state: "failed", message: "The page never loaded." });
    expect(row.firstFailure).toBeUndefined();
  });

  it("answers 404 for a producer that does not exist and for a run that does not", async () => {
    const none = await call("POST", "/api/producers/nope/verify-all");
    expect(none.statusCode).toBe(404);
    expect(none.json()).toEqual({ error: "not_found", message: 'No producer "nope".' });
    expect((await call("GET", "/api/producers/nope/verify-all/abcd1234")).statusCode).toBe(404);
    const missing = await call("GET", "/api/producers/t/verify-all/abcd1234");
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: "not_found" });
    expect(fake.films).toEqual([]);
  });

  it("is the MCP tools `verify_all` and `verify_all_report` (a read), answering what the routes answer", async () => {
    const tools = new Map(engine.operations.tools(true).map((t) => [t.name, t]));
    const run = async (name: string, args: Record<string, unknown>) => tools.get(name)!.call(args, `localhost:${INJECT_PORT}`);
    expect(tools.get("verify_all")!.readOnly).toBe(false);
    expect(tools.get("verify_all_report")!.readOnly).toBe(true);
    expect(engine.operations.tools(false).map((t) => t.name)).toContain("verify_all_report");
    expect(engine.operations.tools(false).map((t) => t.name)).not.toContain("verify_all");
    expect((await run("verify_all", { id: "nope" })).status).toBe(404);
    const started = await run("verify_all", { id: "t" });
    expect(started.status).toBe(202);
    const id = (started.body as VerifyAllStarted).run;
    await vi.waitFor(async () => expect(((await run("verify_all_report", { id: "t", run: id })).body as VerifyAllReport).state).toBe("done"), { timeout: 5000 });
    expect(((await run("verify_all_report", { id: "t", run: id })).body as VerifyAllReport).counts).toMatchObject({ verified: 3, failed: 1 });
    expect((await run("verify_all_report", { id: "t", run: "nothing" })).status).toBe(404);
  });
});
