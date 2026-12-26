import { describe, expect, it } from "vitest";
import type { WorkflowRunListing } from "@homestudio/contract/api";
import { activeRuns, replacedBy } from "./workflows/runs";

const run = (id: string, startedAt: string, over: Partial<WorkflowRunListing> = {}): WorkflowRunListing =>
  ({ id, workflow: "find-moments", state: "parked", counts: {}, claude: { cap: 0, used: 0 }, startedAt, project: "Panel", inputLabel: "show.mp4", ranOn: "show", parked: 70, waiting: [], ...over }) as WorkflowRunListing;

describe("replaced and set-aside runs", () => {
  const runs = [...Array.from({ length: 8 }, (_, i) => run(`old${i}`, `2026-11-0${i + 1}`)), run("new", "2026-11-12"), run("other", "2026-11-05", { inputLabel: "other.mp4", ranOn: "other" })];
  it("folds the older runs of the same workflow and footage under the newest", () => {
    const r = replacedBy(runs);
    expect([...r.values()].every((v) => v === "new")).toBe(true);
    expect(r.size).toBe(8);
  });
  it("counts one waiting run for the show", () => {
    expect(activeRuns(runs, new Set()).map((r) => r.id).sort()).toEqual(["new", "other"]);
  });
  it("a set-aside run leaves the count and returns when brought back", () => {
    expect(activeRuns(runs, new Set(["other"])).map((r) => r.id)).toEqual(["new"]);
    expect(activeRuns(runs, new Set()).some((r) => r.id === "other")).toBe(true);
  });
  it("a failed newer run replaces nothing", () => {
    expect(replacedBy([run("a", "2026-11-01"), run("b", "2026-11-02", { state: "failed", parked: 0 })]).size).toBe(0);
  });
});

describe("one Runs list", () => {
  it("the workflow editor's list is the same component as the project's and Activity's", async () => {
    const a = await import("./RunsList");
    const b = await import("./workflows/RunsList");
    expect(b.RunsList).toBe(a.RunsList);
  });
});
