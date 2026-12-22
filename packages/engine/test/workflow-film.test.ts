import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Job, Workflow, WorkflowRun } from "@homestudio/contract/api";
import { ProducerUnavailable } from "../src/errors";
import { resolveConfig } from "../src/config";
import { EventHub } from "../src/events";
import { createEngine, type Engine } from "../src/server";
import { Store } from "../src/store";
import { Conductor } from "../src/workflows/conductor";
import type { CallTool, NodeEntry } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * The film node (workflows map, ticket 269), on a real engine over a throwaway store with the fixture producer only: a
 * two-node workflow films a recipe and the next node gets the shot; a refused check fails the item with the producer's
 * problems and queues nothing; a producer on hold, or one that can't answer, parks it, and Continue tries again.
 */

let engine: Engine;
let fake: FakeProducer;
let store: Store;
let conductor: Conductor;
let held = false;
let pump: NodeJS.Timeout;

const film = BUILTINS.find((n) => n.id === "film")!;
/** Takes the shots a film landed and makes a bit of each: a stand-in for the prep or cut that follows. */
const use: NodeEntry = {
  id: "use",
  version: "1",
  family: "make",
  about: "use",
  takes: [{ name: "shots", kind: "shots", description: "" }],
  makes: [{ name: "bit", kind: "bit", description: "" }],
  params: { type: "object", properties: {} },
  lane: "instant",
  tool: "fake_use",
  cache: false,
  args: () => ({}),
  outputs: (_answer, inputs) => ({ bit: { kind: "bit", id: (inputs.shots as { id: string }).id } }),
};
const workflow: Workflow = {
  id: "filming",
  name: "Filming",
  nodes: [
    { id: "film", node: "film", params: { producer: "t", recipe: "cover", values: { seconds: 2 } } },
    { id: "use", node: "use", from: { shots: "film.shots" } },
  ],
};

beforeEach(async () => {
  const made = await makeProducer();
  const root = await makeStore();
  const config = resolveConfig({ port: 80, store: root, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => "c0ffee" });
  store = new Store(root);
  held = false;
  const call: CallTool = async (name, args) => {
    if (name === "fake_use") return {};
    const tool = engine.operations.tools(true).find((t) => t.name === name)!;
    const { status, body } = await tool.call(args, "localhost:80");
    if (status >= 300) throw new Error(`${name} answered ${status}: ${(body as { message?: string } | null)?.message ?? JSON.stringify(body)}`);
    return body;
  };
  const hub = new EventHub();
  conductor = new Conductor({ store, nodes: () => [film, use], call, hub, held: () => held, job: async (id) => ((await films()).find((j) => j.id === id) as Job | undefined) ?? null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => null });
  // The engine's own hub isn't reachable from here: the film lane's jobs are told to the conductor's as they change.
  const told = new Map<string, string>();
  pump = setInterval(() => {
    void films().then((jobs) => {
      for (const job of jobs) if (told.get(job.id) !== job.state) hub.emit({ type: "job", job: (told.set(job.id, job.state), job) as Job });
    });
  }, 10);
});

afterEach(async () => {
  clearInterval(pump);
  await conductor.stop();
  await engine.close();
});

const films = async () => (await engine.app.inject({ url: "/api/films" })).json() as (Job & { shot: string; dry?: boolean })[];
const until = async (id: string, ok: (run: WorkflowRun) => boolean): Promise<WorkflowRun> => {
  for (let i = 0; ; i++) {
    const run = (await conductor.get(id))!;
    if (ok(run)) return run;
    if (i > 400) throw new Error(`Run ${id} never got there: ${JSON.stringify(run.items.map((x) => [x.id, x.state, x.parked, x.error]))}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};
const states = (run: WorkflowRun) => Object.fromEntries(run.items.map((i) => [i.id, i.parked ? `${i.state}:${i.parked}` : i.state]));

describe("the film node", () => {
  it("is listed with the film tool on the film lane, and its params name the producer, the recipe and its values", () => {
    expect([film.lane, film.tool, film.cache, film.takes, film.makes.map((m) => [m.name, m.kind, m.list])]).toEqual(["film", "film", false, [], [["shots", "shots", true]]]);
    expect(film.params.required).toEqual(["producer", "recipe"]);
    expect(Object.keys(film.params.properties as object)).toEqual(["producer", "recipe", "values"]);
  });

  it("films the recipe with its values after a check, and the next node gets the shot", async () => {
    const started = await conductor.run(workflow, {});
    const run = await until(started.id, (r) => r.state === "done");
    expect(fake.checks.map((c) => [c.recipe, c.parameters])).toContainEqual(["cover", { seconds: 2 }]);
    expect(fake.films.map((f) => [f.recipe, f.parameters])).toEqual([["cover", { seconds: 2 }]]);
    const job = (await films())[0]!;
    expect(states(run)).toEqual({ "film@run": "done", [`use@shots:${job.shot}`]: "done" });
    expect(run.items.find((i) => i.id === "film@run")!.outputs).toEqual({ shots: [{ kind: "shots", id: job.shot, data: { producer: "t", recipe: "cover" } }] });
    expect(run.items.find((i) => i.node === "use")!.outputs).toEqual({ bit: { kind: "bit", id: job.shot } });
  });

  it("makes a shot of each clip a take landed, named under the shots folder", async () => {
    fake.filmAnswer = (r) => {
      const folder = (name: string) => path.join(path.dirname(r.folder), name);
      const shot = (name: string) => ({ folder: folder(name), manifest: { recipe: "cover", parameters: {}, commit: "c", fps: 30, width: 8, height: 8, frames: 3, filmedAt: "2026-10-28T00:00:00.000Z" } });
      return { state: "done", folder: r.folder, manifest: shot("x").manifest, shots: [{ folder: r.folder, manifest: shot("x").manifest }, shot("again")] };
    };
    const started = await conductor.run(workflow, {});
    const run = await until(started.id, (r) => r.state === "done");
    const job = (await films())[0]!;
    expect((run.items.find((i) => i.id === "film@run")!.outputs!.shots as { id: string }[]).map((s) => s.id)).toEqual([job.shot, "again"]);
    expect(run.items.filter((i) => i.node === "use")).toHaveLength(2);
  });

  it("fails the item with the producer's problems when its check refuses, and queues nothing", async () => {
    fake.checkAnswer = () => ({ ok: false, problems: [{ code: "invalid_parameter", parameter: "seconds", message: "seconds must be above zero." }] });
    const started = await conductor.run(workflow, {});
    const run = await until(started.id, (r) => r.state === "failed");
    const item = run.items.find((i) => i.id === "film@run")!;
    expect(item.state).toBe("failed");
    expect(item.error).toContain("seconds: seconds must be above zero.");
    // The shots were never made, so nothing below it was.
    expect(run.items.map((i) => i.node)).toEqual(["film"]);
    expect(await films()).toEqual([]);
    expect(fake.films).toEqual([]);
  });

  it("parks the item for a producer on hold, never failing it, and Continue films it once the hold is off", async () => {
    held = true;
    expect((await engine.app.inject({ method: "PUT", url: "/api/producers/t/hold", payload: { on: true } })).statusCode).toBe(200);
    const started = await conductor.run(workflow, {});
    let run = await until(started.id, (r) => r.state === "parked");
    expect(states(run)).toEqual({ "film@run": "parked:producer" });
    expect(run.items[0]!.error).toBe("producer held");
    expect(fake.checks).toEqual([]);
    expect(await films()).toEqual([]);
    // Still held: Continue parks it again.
    run = await conductor.continue(run.id, null);
    run = await until(run.id, (r) => r.items[0]!.state === "parked" && r.state === "parked");
    expect(fake.checks).toEqual([]);

    held = false;
    await engine.app.inject({ method: "PUT", url: "/api/producers/t/hold", payload: { on: false } });
    await conductor.continue(run.id, "film@run");
    run = await until(run.id, (r) => r.state === "done");
    expect(run.items.find((i) => i.id === "film@run")!.error).toBeUndefined();
    expect(fake.films).toHaveLength(1);
  });

  it("parks the item for a producer that can't answer the check, and Continue tries again", async () => {
    fake.checkAnswer = () => {
      throw new ProducerUnavailable("not_ready", "The Editor isn't running.");
    };
    const started = await conductor.run(workflow, {});
    let run = await until(started.id, (r) => r.state === "parked");
    expect(states(run)).toEqual({ "film@run": "parked:producer" });
    expect(run.items[0]!.error).toContain("producer offline");
    expect(run.items[0]!.error).toContain("The Editor isn't running.");
    expect(await films()).toEqual([]);

    fake.checkAnswer = () => ({ ok: true, problems: [] });
    await conductor.continue(run.id, null);
    run = await until(run.id, (r) => r.state === "done");
    expect(fake.films).toHaveLength(1);
  });
});
