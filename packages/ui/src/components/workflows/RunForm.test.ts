import { describe, expect, it } from "vitest";
import type { FormQuestion, NodePort, Workflow, WorkflowNode } from "@homestudio/contract/api";
import { portMap, registryOf } from "./graph";
import { missingSteps, questionForStep, stepFeedLabels, stepsForQuestion } from "./RunForm";

const port = (name: string, kind: NodePort["kind"], list?: true): NodePort => ({ name, kind, description: "", ...(list ? { list } : {}) });
const node = (id: string, name: string, takes: NodePort[], makes: NodePort[]): WorkflowNode => ({
  id,
  name,
  summary: name,
  stage: "find",
  version: "1",
  about: name,
  takes,
  makes,
  params: {},
  lane: "instant",
  tool: null,
  cache: false,
  family: null,
  kind: null,
});

const registry = registryOf([
  node("prep", "Prep", [port("recording", "recording")], [port("tracks", "tracks"), port("bits", "bit", true)]),
  node("name-speakers", "Name speakers", [port("tracks", "tracks")], [port("tracks", "tracks")]),
  node("cut-bits", "Mark cuts", [port("bit", "bit"), { ...port("composition", "composition"), optional: true }], [port("cut", "cut", true)]),
  node("render", "Render", [port("approved", "approved")], [port("render", "render", true)]),
]);

const workflow: Workflow = {
  id: "test-wf",
  name: "Test",
  inputs: { recording: "recording", composition: "composition", cast: "text" },
  nodes: [
    { id: "prep", node: "prep", from: { cast: "cast" } },
    { id: "name", node: "name-speakers", from: { tracks: "prep.tracks", cast: "cast" } },
    { id: "cut", node: "cut-bits", from: { bit: "prep.bits", composition: "composition" } },
  ],
};

const ports = portMap(workflow, registry);

const q = (id: string, step: string, kind: FormQuestion["kind"], required = true): FormQuestion => ({ id, step, label: id, kind, required });

describe("RunForm step helpers (580)", () => {
  it("resolves every step a question feeds from edges and open params", () => {
    expect(stepsForQuestion(workflow, ports, q("recording", "prep", "recording"))).toEqual(["prep"]);
    expect(stepsForQuestion(workflow, ports, q("cast", "prep", "text"))).toEqual(["prep", "name"]);
    expect(stepsForQuestion(workflow, ports, q("composition", "cut", "composition", false))).toEqual(["cut"]);
  });

  it("reports missing steps for required unanswered questions only", () => {
    const questions = [q("recording", "prep", "recording"), q("cast", "prep", "text"), q("composition", "cut", "composition", false)];
    const optional = new Set(["composition"]);
    const missing = missingSteps(questions, optional, (id) => id === "recording", workflow, ports);
    expect([...missing].sort()).toEqual(["name", "prep"]);
    expect([...missingSteps(questions, optional, () => true, workflow, ports)]).toEqual([]);
  });

  it("prefers missing or required questions when clicking a step on the graph", () => {
    const questions = [q("recording", "prep", "recording"), q("cast", "prep", "text"), q("composition", "cut", "composition", false)];
    expect(questionForStep("prep", questions, workflow, ports, (id) => id === "cast")?.id).toBe("cast");
    expect(questionForStep("name", questions, workflow, ports, () => false)?.id).toBe("cast");
    expect(questionForStep("cut", questions, workflow, ports, () => false)?.id).toBe("composition");
  });

  it("labels fed steps by display name and disambiguates duplicate node names", () => {
    expect(stepFeedLabels(workflow, registry, ["prep", "cut"])).toEqual(["Prep", "Mark cuts"]);
    const dup: Workflow = {
      id: "dup",
      name: "Dup",
      nodes: [
        { id: "render-cuts", node: "render" },
        { id: "render-whole", node: "render" },
      ],
    };
    expect(stepFeedLabels(dup, registry, ["render-cuts", "render-whole"])).toEqual(["Render (render-cuts)", "Render (render-whole)"]);
  });
});
