import { describe, expect, it } from "vitest";
import type { Export, WorkflowRunListing } from "@homestudio/contract/api";
import { activityRows, failedRows, unseenCount } from "./activity";

const run = (over: Partial<WorkflowRunListing>): WorkflowRunListing => ({ id: "r1", workflow: "every-moment", state: "parked", counts: { done: 2, parked: 39 }, claude: { cap: 1, used: 0 }, startedAt: "2026-11-08T10:00:00Z", project: "panel", inputLabel: "", ranOn: "show", parked: 39, waiting: [], ...over });
const render = (over: Partial<Export>): Export => ({ id: "clip/9x16/j1", composition: "clip", title: "Clip 12", format: "9x16", state: "rendering", width: 1080, height: 1920, progress: { percent: 40, phase: "x" }, ...over }) as Export;

describe("activityRows", () => {
  it("lists parked runs first, then running ones, then renders, each opening its project's tab", () => {
    const rows = activityRows([run({ id: "a", state: "running", parked: 0, counts: { done: 46, running: 133 } }), run({})], [render({})], () => "panel");
    expect(rows.map((r) => [r.project, r.state, r.name])).toEqual([["panel", "39 waiting", "every-moment"], ["panel", "Running 46/179", "every-moment"], ["panel", "Rendering 40%", expect.stringMatching(/^Clip 12 · 9:16/)]]);
    expect(rows.map((r) => r.href)).toEqual(["#/:compositions?project=panel&tab=runs", "#/:compositions?project=panel&tab=runs", "#/:compositions?project=panel&tab=exports"]);
    expect(rows.map((r) => r.waiting)).toEqual([true, false, false]);
  });
  it("says nothing for finished work, and names Loose for no project", () => {
    expect(activityRows([run({ state: "done", parked: 0 })], [render({ state: "done" })], () => null)).toEqual([]);
    expect(activityRows([run({ project: null })], [], () => null)[0]!.project).toBe("Loose");
  });
});

describe("failedRows", () => {
  const now = Date.parse("2026-11-13T12:00:00Z");
  const failedRender = (over: Partial<Export> = {}) => render({ id: "clip/9x16/j2", state: "failed", endedAt: "2026-11-13T11:00:00Z", ...over });
  it("lists a failed run and a failed export from the last day, each linking to where it is tried again", () => {
    const rows = failedRows([run({ id: "r9", state: "failed", parked: 0, endedAt: "2026-11-13T10:00:00Z" })], [failedRender()], () => "panel", undefined, now);
    expect(rows.map((r) => [r.project, r.state, r.failed])).toEqual([["panel", "Failed", true], ["panel", "Failed", true]]);
    expect(rows.map((r) => r.href)).toEqual(["#/:exports/clip/9x16/j2", "#/:runs/r9"]);
  });
  it("leaves out failures older than a day and work that did not fail", () => {
    expect(failedRows([], [failedRender({ endedAt: "2026-11-12T11:00:00Z" })], () => null, undefined, now)).toEqual([]);
    expect(failedRows([run({ state: "done", endedAt: "2026-11-13T11:00:00Z" })], [render({ state: "done" })], () => null, undefined, now)).toEqual([]);
  });
  it("counts as unseen only what failed after the menu was last opened", () => {
    const rows = failedRows([], [failedRender(), failedRender({ id: "clip/9x16/j3", endedAt: "2026-11-13T11:40:00Z" })], () => null, undefined, now);
    expect(unseenCount(rows, null)).toBe(2);
    expect(unseenCount(rows, "2026-11-13T11:30:00Z")).toBe(1);
    expect(unseenCount(rows, "2026-11-13T11:50:00Z")).toBe(0);
  });
});
