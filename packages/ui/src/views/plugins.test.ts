import { describe, expect, it } from "vitest";
import type { PrepModulesAnswer, ProducerSummary, WorkflowNode } from "@homestudio/contract/api";
import producers from "./fixtures/engine-producers.json";
import nodes from "./fixtures/engine-nodes.json";
import modules from "./fixtures/engine-modules.json";
import { destinationRows, producerRows, stepRows } from "./plugins";

// The fixtures are what a running engine answered (GET /api/producers, /api/nodes, /api/prep/modules), recorded as they came, the owner's private producers renamed (757).
describe("Plug-ins rows from what the engine really answers", () => {
  it("lists the five producers and says why the one with no shots folder doesn't work", () => {
    const rows = producerRows(producers as unknown as ProducerSummary[], []);
    expect(rows).toHaveLength(5);
    const missing = rows.find((r) => r.id === "docs")!;
    expect(missing.works).toBe(false);
    expect(missing.why).toMatch(/^Its shots folder isn't there: \//);
    expect(rows.filter((r) => r.works).length).toBe(4);
  });

  it("lists the engine's steps with their source", () => {
    const rows = stepRows((nodes as unknown as { nodes: WorkflowNode[] }).nodes, (modules as unknown as PrepModulesAnswer).modules);
    expect(rows.some((r) => r.source === "Built in")).toBe(true);
    expect(rows.some((r) => r.source.startsWith("Get ready module"))).toBe(true);
    expect(rows.every((r) => r.works)).toBe(true);
  });

  it("shows configuration steps under Configuration and surfaces broken ones with their error", () => {
    const custom: WorkflowNode[] = [
      { id: "c:ok", name: "Good step", summary: "ok", stage: "glue", version: "1", about: "", takes: [], makes: [], params: {}, lane: "instant", tool: null, cache: false, family: "shape", kind: "native", from: "configuration", runs: { ok: true } },
      { id: "broken", name: "broken.step.json", summary: "bad", stage: "glue", version: "1", about: "", takes: [], makes: [], params: {}, lane: "none", tool: null, cache: false, family: "shape", kind: "native", from: "configuration", runs: { ok: false, why: "Invalid JSON" } },
    ];
    const rows = stepRows(custom, []);
    expect(rows[0]).toMatchObject({ id: "c:ok", source: "Configuration", works: true });
    expect(rows[1]).toMatchObject({ id: "broken", source: "Configuration", works: false, why: "Invalid JSON" });
  });

  it("lists YouTube as a destination that works only once connected", () => {
    const yt = (state: "connected" | "disconnected") => destinationRows({ youtube: { state } } as never, false).find((r) => r.id === "youtube")!;
    expect(yt("connected").works).toBe(true);
    expect(yt("disconnected")).toMatchObject({ works: false, why: "Not connected yet" });
  });
});
