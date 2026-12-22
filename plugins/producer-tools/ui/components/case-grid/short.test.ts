// Make short's input, read from and judged by a real engine loaded with the Game configuration, on a throwaway store and
// producer folder: the workflow is the one its list answers, the takes the ones its shot list answers, and its plan route
// takes the run request Make short sends.
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Experiment } from "@homestudio/contract";
import type { ExperimentCheck, ShotList, Workflow, WorkflowPlan, WorkflowRun } from "@homestudio/contract/api";
import { tickKey } from "./film";
import { caseGrid, type CaseGridModel } from "./model";
import { shortInput, shortWorkflowOf, textInputsOf, tickedInOrder } from "./short";

const engineFile = (file: string) => path.resolve(import.meta.dirname, "../../../../../packages/engine", file);

interface Engine {
  app: { inject(o: { method: string; url: string; payload?: unknown }): Promise<{ statusCode: number; json(): unknown; body: string }> };
  close(): Promise<void>;
}
let engine: Engine;
let store: string;
let project: string;
let workflows: Workflow[];
let model: CaseGridModel;

const grid: Experiment = { recipe: "cover", fixed: { seconds: 4 }, axes: { speed: [1, 2, 3], size: ["s", "m"] } };
const FILMED = ["speed-3-size-s", "speed-1-size-m", "speed-2-size-s"];

beforeAll(async () => {
  const fixtures = (await import(/* @vite-ignore */ engineFile("test/fixtures.ts"))) as { makeProducer(): Promise<{ project: string; shots: string }>; makeStore(): Promise<string>; manifest(o?: Record<string, unknown>): unknown };
  const { resolveConfig } = (await import(/* @vite-ignore */ engineFile("src/config.ts"))) as { resolveConfig: (...a: unknown[]) => unknown };
  const { createEngine } = (await import(/* @vite-ignore */ engineFile("src/server.ts"))) as { createEngine(o: unknown): Promise<Engine> };
  const { FakeProducer } = (await import(/* @vite-ignore */ engineFile("test/fake-producer.ts"))) as { FakeProducer: new (...a: unknown[]) => unknown };
  let shots: string;
  ({ project, shots } = await fixtures.makeProducer());
  store = await fixtures.makeStore();
  const config = resolveConfig({ port: 80, store, configuration: "game", producers: [{ id: "game", adapter: "unity", path: project, shotsDir: shots }] }, project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg", HOMESTUDIO_PLUGINS: engineFile("test/plugins") });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "game");
  engine = await createEngine({ config, adapters: { unity: { create: () => fake } }, commitOf: async () => "c0ffee" });

  expect((await engine.app.inject({ method: "POST", url: "/api/experiments", payload: { producer: "game", name: "grid", experiment: grid } })).statusCode).toBe(200);
  for (const name of FILMED) {
    const folder = path.join(shots, "grid", name);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "manifest.json"), JSON.stringify(fixtures.manifest({ recipe: "cover" })));
    await writeFile(path.join(folder, "clip.mp4"), "0123456789");
  }
  workflows = (await engine.app.inject({ method: "GET", url: "/api/workflows" })).json() as Workflow[];
  const cases = (await engine.app.inject({ method: "GET", url: "/api/experiments/cases?producer=game&name=grid" })).json() as ExperimentCheck;
  const list = (await engine.app.inject({ method: "GET", url: "/api/shots?producer=game" })).json() as ShotList;
  model = caseGrid("grid", cases.cases, list.shots);
}, 60_000);

afterAll(async () => {
  await engine?.close();
  for (const dir of [store, project]) if (dir) await rm(dir, { recursive: true, force: true });
});

describe("Make short against the Game configuration", () => {
  it("finds Short of takes in the engine's workflow list, with its shots input and its title and description", () => {
    const short = shortWorkflowOf(workflows);
    expect(short).toMatchObject({ workflow: { id: "short-of-takes" }, shots: "shots" });
    expect(textInputsOf(short!.workflow).map((t) => [t.key, t.label])).toEqual([
      ["title", "Title"],
      ["description", "Description"],
    ]);
  });

  it("sends the ticked takes in tick order as the engine's own shot ids, and the engine's plan takes the request", async () => {
    const short = shortWorkflowOf(workflows)!;
    const ticked = tickedInOrder(model, FILMED.map((n) => tickKey("grid", n)));
    const made = shortInput(short.shots, ticked, "game", { title: "Three builds, one range" });
    if (!("input" in made)) throw new Error(`Refused: ${made.unfilmed.join(", ")}`);
    expect((made.input.shots as { id: string }[]).map((s) => s.id)).toEqual(FILMED.map((n) => `grid/${n}`));
    const planned = await engine.app.inject({ method: "POST", url: `/api/workflows/${short.workflow.id}/plan`, payload: { input: made.input } });
    expect(planned.statusCode, planned.body).toBe(200);
    expect((planned.json() as WorkflowPlan).items.find((i) => i.node === "row")?.state).toBe("planned");
    // The run itself, as Make short starts it: the row step takes the three takes in the order ticked. (Its template isn't in this
    // throwaway store, so the step may stop there: the workflow's own test runs it through.)
    const res = await engine.app.inject({ method: "POST", url: `/api/workflows/${short.workflow.id}/run`, payload: { input: made.input } });
    expect(res.statusCode, res.body).toBeLessThan(300);
    const id = (res.json() as WorkflowRun).id;
    let row: WorkflowRun["items"][number] | undefined;
    for (let i = 0; i < 500 && !row?.inputs?.shots; i++) {
      row = ((await engine.app.inject({ method: "GET", url: `/api/workflow-runs/${id}` })).json() as WorkflowRun).items.find((x) => x.node === "row");
      await new Promise((r) => setTimeout(r, 10));
    }
    expect((row!.inputs!.shots as { id: string }[]).map((s) => s.id)).toEqual(FILMED.map((n) => `grid/${n}`));
    expect(row!.inputs!.title).toEqual({ kind: "text", id: "Three builds, one range" });
  });

  it("refuses a ticked case the engine has no take of, by name", () => {
    const made = shortInput("shots", tickedInOrder(model, [tickKey("grid", "speed-1-size-s"), tickKey("grid", "speed-3-size-s")]), "game", {});
    expect(made).toEqual({ unfilmed: ["speed-1-size-s"] });
  });
});
