import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExperimentAnswer, ExperimentCheck, SavedExperiment } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { ProducerUnavailable } from "../src/errors";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/** Fastify's `inject` sends `host: localhost:80`. */
const INJECT_PORT = 80;

let engine: Engine;
let fake: FakeProducer;
let store: string;
let shots: string;

beforeEach(async () => {
  const made = await makeProducer();
  shots = made.shots;
  store = await makeStore();
  fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  const config = resolveConfig({ port: INJECT_PORT, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, {
    HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg",
  });
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => "c0ffee" });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });

/** Two cases crossed with a grid of two: four shots. */
const grid = { recipe: "cover", fixed: { seconds: 4 }, cases: [{ name: "bat", set: { holds: "Bat" } }, { name: "gun", set: { holds: "Revolver" } }], axes: { drop: [10, 30] } };

describe("saved values", () => {
  it("keeps values by type and name, replaces one of the same name, and takes one out", async () => {
    expect((await call("GET", "/api/values?producer=t")).json()).toEqual({});
    await call("PUT", "/api/values", { producer: "t", type: "weapon", name: "home run", value: { item: "Bat", cards: ["Yank"] } });
    await call("PUT", "/api/values", { producer: "t", type: "weapon", name: "boomstick", value: { item: "Revolver" } });
    const saved = await call("PUT", "/api/values", { producer: "t", type: "weapon", name: "home run", value: { item: "Bat" } });
    expect(saved.json()).toEqual({ weapon: { boomstick: { item: "Revolver" }, "home run": { item: "Bat" } } });
    expect(JSON.parse(await readFile(path.join(store, "producers", "t", "values.json"), "utf8"))).toEqual(saved.json());

    const removed = await call("DELETE", "/api/values?producer=t&type=weapon&name=boomstick");
    expect(removed.json()).toEqual({ weapon: { "home run": { item: "Bat" } } });
  });

  it("knows no producer it wasn't given", async () => {
    expect((await call("GET", "/api/values?producer=nope")).statusCode).toBe(404);
  });
});

describe("checking an experiment", () => {
  it("expands every case and asks the producer about each, without saving or queuing", async () => {
    fake.checkAnswer = () => ({ ok: true, problems: [] });
    const answer = (await call("POST", "/api/experiments/check", { producer: "t", experiment: grid })).json() as ExperimentCheck;
    expect(answer.ok).toBe(true);
    expect(answer.cases.map((c) => c.name)).toEqual(["bat-drop-10", "bat-drop-30", "gun-drop-10", "gun-drop-30"]);
    expect(answer.cases[1]).toMatchObject({ values: { holds: "Bat", drop: 30 }, parameters: { seconds: 4, holds: "Bat", drop: 30 }, check: { ok: true } });
    expect(fake.checks).toHaveLength(4);
    expect(existsSync(path.join(store, "producers", "t", "experiments"))).toBe(false);
  });

  it("is not ok when a case fails its check, and still ok when the producer couldn't be asked", async () => {
    fake.checkAnswer = () => (fake.checks.length === 2 ? { ok: false, problems: [{ code: "invalid_parameter", parameter: "drop", message: "Too high." }] } : { ok: true, problems: [] });
    const failing = (await call("POST", "/api/experiments/check", { producer: "t", experiment: grid })).json() as ExperimentCheck;
    expect(failing.ok).toBe(false);
    expect(failing.cases[1]!.check?.problems[0]?.parameter).toBe("drop");

    fake.checkAnswer = () => Promise.reject(new ProducerUnavailable("filming", "HomeStudio is filming."));
    const busy = (await call("POST", "/api/experiments/check", { producer: "t", experiment: grid })).json() as ExperimentCheck;
    expect(busy.ok).toBe(true);
    expect(busy.cases[0]).toMatchObject({ check: null, unchecked: { code: "filming", message: "HomeStudio is filming." } });
  });

  it("says why an experiment can't be expanded, in words", async () => {
    const clash = { ...grid, cases: [{ name: "bat", set: { drop: 5 } }] };
    const answer = (await call("POST", "/api/experiments/check", { producer: "t", experiment: clash })).json() as ExperimentCheck;
    expect(answer).toMatchObject({ ok: false, cases: [] });
    expect(answer.problems.join(" ")).toMatch(/sets "drop"/);
  });

  it("varies a knob inside a step, and says which part of a path that doesn't reach one fails", async () => {
    const weapon = { item: "Bat", build: [{ step: "Vortex", at: "lands", knobs: { "1.radius": 6, "1.seconds": 2 } }] };
    const inside = { recipe: "cover", fixed: { fatHolds: [weapon] }, axes: { "fatHolds[0].build[0].knobs.1.radius": [4, 8] } };
    const answer = (await call("POST", "/api/experiments/check", { producer: "t", experiment: inside })).json() as ExperimentCheck;
    expect(answer.ok).toBe(true);
    expect(answer.cases.map((c) => c.name)).toEqual(["fat-holds-0-build-0-knobs-1-radius-4", "fat-holds-0-build-0-knobs-1-radius-8"]);
    expect(answer.cases[1]!.parameters).toEqual({ fatHolds: [{ item: "Bat", build: [{ step: "Vortex", at: "lands", knobs: { "1.radius": 8, "1.seconds": 2 } }] }] });
    expect(fake.checks.map((c) => c.parameters)).toEqual(answer.cases.map((c) => c.parameters));

    const typo = { ...inside, axes: { "fatHolds[0].build[1].knobs.1.radius": [4] } };
    const refused = (await call("POST", "/api/experiments/check", { producer: "t", experiment: typo })).json() as ExperimentCheck;
    expect(refused).toMatchObject({ ok: false, cases: [] });
    expect(refused.problems).toEqual(['The axis "fatHolds[0].build[1].knobs.1.radius" can\'t be reached: fatHolds[0].build has 1 entry, none at [1].']);
  });
});

describe("saving and queuing an experiment", () => {
  it("saves it to film again later, listed with its recipe's", async () => {
    const saved = await call("POST", "/api/experiments", { producer: "t", name: "weapons", experiment: grid });
    expect(saved.statusCode).toBe(200);
    expect((saved.json() as ExperimentAnswer).jobs).toEqual([]);
    const listed = (await call("GET", "/api/experiments?producer=t&recipe=cover")).json() as SavedExperiment[];
    expect(listed).toEqual([{ name: "weapons", experiment: grid }]);
    expect((await call("GET", "/api/experiments?producer=t&recipe=range")).json()).toEqual([]);
  });

  it("answers a saved experiment's cases in order without asking the producer anything", async () => {
    await call("POST", "/api/experiments", { producer: "t", name: "weapons", experiment: grid });
    const checksBefore = fake.checks.length;
    const answer = (await call("GET", "/api/experiments/cases?producer=t&name=weapons")).json() as ExperimentCheck;
    expect(answer.ok).toBe(true);
    expect(answer.cases.map((c) => c.name)).toEqual(["bat-drop-10", "bat-drop-30", "gun-drop-10", "gun-drop-30"]);
    expect(answer.cases[3]).toMatchObject({ values: { holds: "Revolver", drop: 30 }, parameters: { seconds: 4, holds: "Revolver", drop: 30 }, check: null });
    expect(fake.checks.length).toBe(checksBefore);
    expect((await call("GET", "/api/experiments/cases?producer=t&name=nothing")).statusCode).toBe(404);
  });

  it("queues one film per case into the experiment's folder, and a case filmed before beside it", async () => {
    await mkdir(path.join(shots, "weapons", "bat-drop-10"), { recursive: true });
    const queued = await call("POST", "/api/experiments", { producer: "t", name: "weapons", experiment: grid, queue: true, requestedBy: "agent" });
    expect(queued.statusCode).toBe(202);
    const answer = queued.json() as ExperimentAnswer;
    expect(answer.jobs.map((j) => j.shot)).toEqual(["weapons/bat-drop-10-2", "weapons/bat-drop-30", "weapons/gun-drop-10", "weapons/gun-drop-30"]);
    expect(answer.jobs[3]).toMatchObject({ recipe: "cover", parameters: { seconds: 4, holds: "Revolver", drop: 30 }, requestedBy: "agent" });
  });

  it("queues nothing when a case fails its check, but keeps the experiment to fix", async () => {
    fake.checkAnswer = () => ({ ok: false, problems: [{ code: "invalid_parameter", parameter: "holds", message: "No such item." }] });
    const refused = await call("POST", "/api/experiments", { producer: "t", name: "weapons", experiment: grid, queue: true });
    expect(refused.statusCode).toBe(422);
    expect((refused.json() as ExperimentAnswer).jobs).toEqual([]);
    expect((await call("GET", "/api/films")).json()).toEqual([]);
    expect((await call("GET", "/api/experiments?producer=t")).json()).toHaveLength(1);
  });

  it("refuses a name a folder can't have, and an experiment that doesn't expand, saving neither", async () => {
    expect((await call("POST", "/api/experiments", { producer: "t", name: "Weapons Two", experiment: grid })).statusCode).toBe(400);
    expect((await call("POST", "/api/experiments", { producer: "t", name: "empty", experiment: { recipe: "cover", axes: { drop: [] } } })).statusCode).toBe(422);
    expect((await call("GET", "/api/experiments?producer=t")).json()).toEqual([]);
  });
});
