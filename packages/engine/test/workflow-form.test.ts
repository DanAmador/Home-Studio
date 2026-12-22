import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type WorkflowForm, type Workflow, type WorkflowPlan, type RunPreset } from "@homestudio/contract/api";
import { type BitsEngine, startBits } from "./bits-fixtures";

/**
 * The run form is made from the workflow (ticket 579): one question per open input a step reads and per setting left open, in graph
 * order, each with its step, in plain words; a preset of the user's is saved answers; Find moments' form is what its inputs always were.
 * A throwaway store; nothing runs and no Claude is called.
 */
let b: BitsEngine;
beforeAll(async () => {
  b = await startBits();
});
afterAll(() => b.close());

const MINE: Workflow = {
  id: "three-steps",
  name: "Three steps",
  inputs: { composition: "composition", "look-brand": "brand" },
  form: { "look-brand": { label: "Which brand kit", example: "my-brand" } },
  nodes: [
    { id: "look", node: "look", from: { composition: "composition", brand: "look-brand" } },
    { id: "format", node: "format", from: { composition: "look.composition" } },
    { id: "review", node: "review", from: { composition: "format.composition" } },
  ],
};

describe("the run form", () => {
  it("is the open input and the setting marked Ask, in order, with the author's words over the step's own", async () => {
    const saved = await b.call("PUT", "/api/workflows/three-steps", MINE);
    expect(saved.statusCode, saved.body).toBe(200);
    const form = (await b.call("GET", "/api/workflows/three-steps/form")).json() as WorkflowForm;
    expect(form.questions.map((q) => [q.id, q.step, q.kind])).toEqual([["composition", "look", "composition"], ["look-brand", "look", "brand"]]);
    expect(form.questions[1]).toMatchObject({ label: "Which brand kit", example: "my-brand", required: true });
    expect(form.questions[0]!.label).toBe("composition");
    expect(form.preset).toBeNull();
  });

  it("refuses a form key that names no input and a default preset that names none", async () => {
    const res = await b.call("POST", "/api/workflows/check", { ...MINE, form: { nothing: { label: "x" } }, defaultPreset: "nope" });
    expect((res.json() as { problems: string[] }).problems).toEqual([expect.stringContaining("form.nothing"), expect.stringContaining("defaultPreset")]);
  });

  it("a saved preset is the user's answers, listed first, and runs from its id", async () => {
    const answers = { composition: { kind: "composition", id: "x" }, "look-brand": { kind: "brand", id: "my-brand" } };
    const made = await b.call("POST", "/api/workflows/three-steps/presets", { name: "My usual", answers });
    expect(made.statusCode, made.body).toBe(201);
    expect((made.json() as RunPreset).id).toBe("my-usual");
    expect((await b.call("POST", "/api/workflows/three-steps/presets", { name: "My usual", answers })).statusCode).toBe(409);
    const form = (await b.call("GET", "/api/workflows/three-steps/form")).json() as WorkflowForm;
    expect(form.presets.map((p) => [p.id, p.by])).toEqual([["my-usual", "you"]]);
    const plan = await b.call("POST", "/api/workflows/three-steps/plan", { preset: "my-usual" });
    expect(plan.statusCode, plan.body).toBe(200);
    expect((plan.json() as WorkflowPlan).items.map((i) => i.node)).toEqual(["look", "format", "review"]);
  });

  it("Find moments' form is its inputs, opened on its default preset, and a preset of yours sits on a built-in's", async () => {
    const w = (await b.call("GET", "/api/workflows/find-moments")).json() as Workflow;
    const form = (await b.call("GET", "/api/workflows/find-moments/form")).json() as WorkflowForm;
    const own = w.presets!.find((p) => p.id === (w.defaultPreset ?? w.presets!.find((x) => !x.nodes)?.id))!;
    expect(form.preset).toBe(own.id);
    for (const q of form.questions) expect(Object.keys({ ...w.inputs, ...own.inputs })).toContain(q.id);
    expect(form.questions.length).toBeGreaterThan(0);
    const stand = (await b.call("GET", "/api/workflows/find-moments/form?preset=stand-up")).json() as WorkflowForm;
    expect(stand.preset).toBe("stand-up");
    const saved = await b.call("POST", "/api/workflows/find-moments/presets", { name: "Stand-up mine", answers: {}, steps: "stand-up" });
    expect(saved.statusCode, saved.body).toBe(201);
    const mine = (await b.call("GET", "/api/workflows/find-moments/form?preset=stand-up-mine")).json() as WorkflowForm;
    expect(mine.questions).toEqual(stand.questions);
    expect(mine.presets[0]).toMatchObject({ id: "stand-up-mine", by: "you" });
  });
});
