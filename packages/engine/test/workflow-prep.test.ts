import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Workflow, WorkflowPlan } from "@homestudio/contract/api";
import { variationOfPrep } from "../src/workflows/prep-workflows";
import { type BitsEngine, startBits } from "./bits-fixtures";

/**
 * A prep recipe is a workflow (steps-and-workflows 500): each recipe is listed as `prep-<id>`, tagged prep, built on read from the
 * recipe and prep's planner with each take wired to the step that makes it; a Plan or Run swaps the drawing for the one `prep` step;
 * a save under a `prep-` id is refused. Nothing runs and no Claude is called. Needs ffmpeg on PATH.
 */

let b: BitsEngine;
beforeAll(async () => {
  b = await startBits();
});
afterAll(() => b.close());

const listed = async () => (await b.call("GET", "/api/workflows")).json() as Workflow[];

describe("Prep workflows", () => {
  it("lists one per recipe, tagged prep, never stored", async () => {
    const preps = (await listed()).filter((w) => w.id.startsWith("prep-") && w.id !== "prep-a-recording");
    // The engine's own, the store's copies, and the shipped presets with no copy of the same id.
    const own = ((await b.call("GET", "/api/preps")).json() as { preps: { id: string }[] }).preps.map((r) => r.id);
    const shipped = ((await b.call("GET", "/api/prep/presets")).json() as { presets: { id: string; recipe: unknown }[] }).presets.filter((p) => p.recipe).map((p) => p.id);
    expect(preps.map((w) => w.id).sort()).toEqual([...new Set([...own, ...shipped])].map((id) => `prep-${id}`).sort());
    expect(preps.length).toBeGreaterThan(1);
    // Every one of them is left off the lists (537): the one Prep stands for them.
    for (const w of preps) expect(w, w.id).toMatchObject({ hidden: true });
    for (const w of preps) expect(w, w.id).toMatchObject({ tag: "prep", inputs: { recording: "recording" }, prep: { recipe: w.id.slice("prep-".length), errors: [] } });
  });

  it("wires each step by which track it reads, from the recipe", async () => {
    const w = (await b.call("GET", "/api/workflows/prep-default")).json() as Workflow;
    expect(w).toMatchObject({ id: "prep-default", builtin: true });
    const ids = w.nodes.map((n) => n.id);
    expect(ids).toEqual(expect.arrayContaining(["probe", "audio", "words"]));
    expect(w.nodes.find((n) => n.id === "audio")!.from).toEqual({ recording: "recording" });
    expect(w.nodes.find((n) => n.id === "words")!.from).toMatchObject({ audio: expect.stringMatching(/^audio\./) });
    // A step is read above the one that reads it.
    for (const [i, n] of w.nodes.entries()) for (const src of Object.values(n.from ?? {}).flat()) if (src !== "recording") expect(ids.indexOf(src.split(".")[0]!), `${n.id} ← ${src}`).toBeLessThan(i);
  });

  it("opens by id, and an unknown prep- id is not found", async () => {
    expect((await b.call("GET", "/api/workflows/prep-default")).statusCode).toBe(200);
    expect((await b.call("GET", "/api/workflows/prep-nothing-here")).statusCode).toBe(404);
  });

  it("plans as the one prep step that runs its recipe", async () => {
    const input = { recording: { kind: "recording", id: "devlog/set.mp4" } };
    const as = async (id: string) => ((await b.call("POST", `/api/workflows/${id}/plan`, { input })).json() as WorkflowPlan);
    const plan = await as("prep-default");
    expect(plan.items.map((i) => i.node)).toEqual(["prep"]);
    // The same plan as a saved workflow whose only step is the prep node.
    const saved = await b.call("PUT", "/api/workflows/plain-prep", { name: "plain", inputs: { recording: "recording" }, nodes: [{ id: "prep", node: "prep", params: { recipe: "default" } }] });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await as("plain-prep")).toEqual(plan);
  });

  it("refuses a save under a prep- id with a plain message", async () => {
    const res = await b.call("PUT", "/api/workflows/prep-default", { name: "x", nodes: [] });
    expect(res.statusCode).toBe(409);
    expect((res.json() as { message: string }).message).toMatch(/save the recipe/);
  });

  it("shows one Prep card with six variations, each running its old recipe's steps (537)", async () => {
    const shown = (await listed()).filter((w) => w.tag === "prep" && !w.hidden);
    expect(shown.map((w) => w.id)).toEqual(["prep-a-recording"]);
    const one = shown[0]!;
    expect(one.presets!.map((p) => p.id)).toEqual(["just-the-words", "who-talks", "standup-set", "improv-scenes", "advice-panel", "podcast-topics"]);
    expect(one.prep!.variations!.map((v) => v.recipe)).toEqual(["default", "speakers-and-people", "standup-set", "improv-scenes", "advice-panel", "podcast"]);
    // The drawing holds every step once; a variation switches some on.
    const ids = one.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const v of one.prep!.variations!) {
      expect(v.steps.every((id) => ids.includes(id)), v.id).toBe(true);
      const old = (await b.call("GET", `/api/workflows/prep-${v.recipe}`)).json() as Workflow;
      expect(v.steps, v.id).toEqual(old.nodes.map((n) => n.id));
    }
    expect(one.prep!.variations!.find((v) => v.id === "advice-panel")!.steps).toEqual(expect.arrayContaining(["peaks", "laughter", "speakers", "people", "bits"]));
    expect(one.prep!.variations!.find((v) => v.id === "just-the-words")!.steps).not.toContain("bits");
  });

  it("plans a variation as the one prep step of its recipe, and the old id still opens (537)", async () => {
    const input = { recording: { kind: "recording", id: "devlog/set.mp4" } };
    const plan = (await b.call("POST", "/api/workflows/prep-a-recording/plan", { input, preset: "advice-panel" })).json() as WorkflowPlan;
    expect(plan.items.map((i) => i.node)).toEqual(["prep"]);
    const old = (await b.call("POST", "/api/workflows/prep-advice-panel/plan", { input })).json() as WorkflowPlan;
    expect(plan).toEqual(old);
    expect((await b.call("POST", "/api/workflows/prep-a-recording/plan", { input, preset: "nothing" })).statusCode).toBe(400);
    expect((await b.call("GET", "/api/workflows/prep-speakers-and-people")).statusCode).toBe(200);
  });

  it("shows a recipe of the owner's as a variation of its own, its file untouched (537)", async () => {
    const steps = [{ id: "probe", capability: "probe" }, { id: "audio", capability: "audio" }, { id: "words", capability: "words" }, { id: "speakers", capability: "speakers" }];
    const saved = await b.call("PUT", "/api/preps/my-prep", { id: "my-prep", name: "My prep", steps });
    expect(saved.statusCode, saved.body).toBe(200);
    const one = (await b.call("GET", "/api/workflows/prep-a-recording")).json() as Workflow;
    expect(one.prep!.variations!.at(-1)).toMatchObject({ id: "my-prep", recipe: "my-prep", own: true });
    expect(one.presets!.map((p) => p.id)).toHaveLength(7);
    expect((await b.call("GET", "/api/workflows/prep-my-prep")).statusCode).toBe(200);
    expect(((await b.call("GET", "/api/preps/my-prep")).json() as { steps: unknown[] }).steps).toHaveLength(4);
    await b.call("DELETE", "/api/preps/my-prep");
  });

  it("takes a saved camera-follow as Who talks: no seventh card, and its old id still plans (537)", async () => {
    const steps = [{ id: "probe", capability: "probe" }, { id: "audio", capability: "audio" }, { id: "words", capability: "words" }, { id: "speakers", capability: "speakers" }, { id: "people", capability: "people" }];
    const saved = await b.call("PUT", "/api/preps/camera-follow", { id: "camera-follow", name: "Camera follow", steps });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(variationOfPrep("camera-follow")).toBe("who-talks");
    expect(variationOfPrep("advice-panel")).toBe("advice-panel");
    const one = (await b.call("GET", "/api/workflows/prep-a-recording")).json() as Workflow;
    expect(one.presets!.map((p) => p.id)).toHaveLength(6);
    const input = { recording: { kind: "recording", id: "devlog/set.mp4" } };
    const plan = await b.call("POST", "/api/workflows/prep-camera-follow/plan", { input });
    expect(plan.statusCode, plan.body).toBe(200);
    expect((plan.json() as WorkflowPlan).items.map((i) => i.node)).toEqual(["prep"]);
    expect((await b.call("GET", "/api/preps/camera-follow")).statusCode).toBe(200);
    // A folder set to camera-follow keeps it, and its recordings plan that recipe's steps.
    const bound = await b.call("PUT", "/api/library/folders/devlog/prep-binding", { prep: "camera-follow" });
    expect(bound.statusCode, bound.body).toBe(200);
    expect(bound.json()).toMatchObject({ folder: "devlog", prep: "camera-follow", bound: true });
    const would = await b.call("GET", "/api/library/recordings/devlog/set.mp4/prep");
    expect(would.statusCode, would.body).toBe(200);
    expect(JSON.stringify(would.json())).toContain("speakers");
    await b.call("PUT", "/api/library/folders/devlog/prep-binding", { prep: null });
    await b.call("DELETE", "/api/preps/camera-follow");
  });
});
