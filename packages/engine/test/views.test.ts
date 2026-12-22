import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Experiment } from "@homestudio/contract";
import { expandExperiment, parseExperiment } from "../src/experiments";
import { applyPlan, duplicates, planViews } from "../src/views";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { Store } from "../src/store";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

const VIEW = new Set(["size", "side", "behind", "camBack", "lens"]);

/** concept's popit as it was saved: the forge's camera close, the body page's further back, each case holding its view. */
const popit: Experiment = {
  recipe: "popit",
  cases: [
    { name: "body-page", set: { seconds: 9, on: "body", side: 5, behind: 5, size: "3840x2160" } },
    { name: "forge-circuit", set: { seconds: 7.5, on: "item", side: 2.4, behind: 0.9, size: "3840x2160" } },
    { name: "forge-install", set: { seconds: 8, on: "item", side: 2.4, behind: 0.9, size: "3840x2160" } },
  ],
};

describe("an experiment's views", () => {
  it("film a case through the view it names: fixed, then the view, then the case's own values", () => {
    const e = parseExperiment({ recipe: "range", fixed: { seconds: 7, size: "1920x1080" }, views: { wide: { size: "3840x2160", camBack: 7.5 }, tall: { size: "1080x1920", camBack: 9 } }, cases: [{ name: "bare", set: { round: "Hook" }, view: "tall" }, { name: "plain", set: {} }] });
    expect(expandExperiment(e)).toEqual([
      { name: "bare", values: { round: "Hook" }, parameters: { seconds: 7, size: "1080x1920", camBack: 9, round: "Hook" }, view: "tall" },
      { name: "plain", values: {}, parameters: { seconds: 7, size: "1920x1080" } },
    ]);
  });

  it("refuse a view the experiment doesn't have, a case setting what its view sets, and a view name that can't name one", () => {
    const bad = (e: unknown) => () => expandExperiment(parseExperiment(e));
    expect(bad({ recipe: "r", views: { wide: { size: "3840x2160" } }, cases: [{ name: "a", set: {}, view: "tall" }] })).toThrow(/can't be expanded/);
    expect(bad({ recipe: "r", views: { wide: { size: "3840x2160" } }, cases: [{ name: "a", set: { size: "1x1" }, view: "wide" }] })).toThrow(
      expect.objectContaining({ problems: ['The case "a" sets "size", which its view "wide" sets: a view\'s values are the view\'s.'] }),
    );
    expect(() => parseExperiment({ recipe: "r", views: { Wide: {} }, cases: [] })).toThrow();
  });
});

describe("taking the view out of the cases", () => {
  it("makes a view of each distinct set of view values, each case naming its own, the values out of the cases", () => {
    const plan = planViews("concept-popit", popit, VIEW)!;
    expect(plan.views).toEqual({ wide: { side: 5, behind: 5, size: "3840x2160" }, "wide-2": { side: 2.4, behind: 0.9, size: "3840x2160" } });
    expect(plan.cases).toEqual([
      { name: "body-page", view: "wide", set: { seconds: 9, on: "body" } },
      { name: "forge-circuit", view: "wide-2", set: { seconds: 7.5, on: "item" } },
      { name: "forge-install", view: "wide-2", set: { seconds: 8, on: "item" } },
    ]);
    // Saved as planned, it films exactly what it filmed before.
    const before = expandExperiment(popit).map((c) => c.parameters);
    expect(expandExperiment(parseExperiment(applyPlan(popit, plan))).map((c) => c.parameters)).toEqual(before);
  });

  it("names a picture taller than wide tall, takes fixed view values too, and leaves what has nothing to take", () => {
    const shorts: Experiment = { recipe: "range", fixed: { size: "1080x1920", lens: 50 }, cases: [{ name: "bullet-plain", set: { camBack: 8 } }] };
    const plan = planViews("short-bullets-range", shorts, VIEW)!;
    expect(plan).toMatchObject({ views: { tall: { size: "1080x1920", lens: 50, camBack: 8 } }, fixed: {}, cases: [{ name: "bullet-plain", view: "tall", set: {} }] });
    expect(planViews("x", { recipe: "r", cases: [{ name: "a", set: { round: "Hook" } }] }, VIEW)).toBeNull();
    expect(planViews("x", { ...popit, views: { wide: {} } }, VIEW)).toBeNull();
    expect(planViews("x", popit, new Set())).toBeNull();
  });

  it("lists experiments of one recipe that hold the same cases with the same values", () => {
    const tiktok: Experiment = { ...popit, cases: popit.cases!.slice(1) };
    const other: Experiment = { recipe: "popit", cases: [{ name: "forge-circuit", set: { seconds: 99 } }] };
    expect(duplicates(new Map([["concept-popit", popit], ["concept-tiktok-popit", tiktok], ["elsewhere", other]]))).toEqual([{ a: "concept-popit", b: "concept-tiktok-popit", shared: ["forge-circuit", "forge-install"], same: false }]);
  });
});

describe("POST /api/experiments/views", () => {
  let engine: Engine | undefined;
  afterEach(async () => engine?.close());

  it("plans by the parameters asked for, writes nothing unless applied, and saves the plan when it is", async () => {
    const made = await makeProducer();
    const store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project);
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
    await new Store(store).writeJson("producers/t/experiments/concept-popit.json", popit);
    const file = path.join(store, "producers", "t", "experiments", "concept-popit.json");
    const call = (payload: unknown) => engine!.app.inject({ method: "POST", url: "/api/experiments/views", payload: payload as never });

    const planned = (await call({ producer: "t", parameters: [...VIEW] })).json();
    expect(planned).toMatchObject({ source: "asked", applied: false, plans: [{ experiment: "concept-popit", views: { wide: { side: 5 }, "wide-2": { side: 2.4 } } }] });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(popit);

    expect((await call({ producer: "t", parameters: [...VIEW], apply: true })).json()).toMatchObject({ applied: true });
    const saved = JSON.parse(await readFile(file, "utf8")) as Experiment;
    expect(saved.views).toEqual({ wide: { side: 5, behind: 5, size: "3840x2160" }, "wide-2": { side: 2.4, behind: 0.9, size: "3840x2160" } });
    expect(saved.cases![1]).toEqual({ name: "forge-circuit", set: { seconds: 7.5, on: "item" }, view: "wide-2" });
    // Planned again, there's nothing left to take out.
    expect((await call({ producer: "t", parameters: [...VIEW] })).json()).toMatchObject({ plans: [] });
    expect((await call({ producer: "nope" })).statusCode).toBe(404);
  });
});
