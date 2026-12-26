import { describe, expect, it } from "vitest";
import type { WorkflowNode, WorkflowRunListing, WorkflowStep } from "@homestudio/contract/api";
import { askingRuns, landingHref, makesCuts, newestFirst, runName, runProgress, runSentence, runState, runWords, waitingOn, waitsOnYou } from "./runs";
import { showsFrom } from "./shows";
import recorded from "@/views/fixtures/engine-waiting-runs.json";

const engineRuns = recorded as WorkflowRunListing[];

const run = (id: string, over: Partial<WorkflowRunListing> = {}): WorkflowRunListing => ({ id, workflow: "gig", state: "done", counts: {}, claude: { cap: 10, used: 0 }, startedAt: "2026-10-31T22:55:14", project: null, inputLabel: "", ranOn: id, parked: 0, waiting: [], ...over });

describe("runWords", () => {
  it("says what waits on the owner, else the state", () => {
    expect(runWords(run("a", { state: "parked", parked: 15 }))).toBe("2026-10-31 22:55 · 15 waiting on you");
    expect(runWords(run("a", { state: "running", parked: 2, finding: true }))).toBe("2026-10-31 22:55 · 2 waiting on you, still finding more");
    expect(runWords(run("b", { state: "failed" }))).toBe("2026-10-31 22:55 · failed");
  });
});

describe("waitingOn", () => {
  const runs = [run("a", { parked: 1, waiting: [{ item: "review@x", composition: "short-x" }] }), run("b", { parked: 2, waiting: [{ item: "review@x", composition: "short-x" }, { item: "review@y", composition: "short-y" }] })];
  it("finds the first run with a Review waiting on the composition, and its item", () => {
    expect(waitingOn(runs, "short-y")).toMatchObject({ run: { id: "b" }, item: "review@y" });
    expect(waitingOn(runs, "short-x")).toMatchObject({ run: { id: "a" }, item: "review@x" });
  });
  it("finds nothing for a composition no Review waits on, nor for a source whose cuts' Reviews wait (349: they're answered on its Cuts lane)", () => {
    expect(waitingOn(runs, "other")).toBeNull();
    expect(waitingOn([run("c", { parked: 2, waiting: [{ item: "review@1", composition: "stack", cut: "r1" }, { item: "review@2", composition: "stack", cut: "r2" }] })], "stack")).toBeNull();
    expect(waitingOn([], "short-x")).toBeNull();
  });
});

describe("where Run lands (340)", () => {
  // The registry as the engine lists it: cut-bits is the old name of mark-cuts (`was`), a plug-in step says it makes cuts under a name of its own.
  const node = (id: string, over: Partial<WorkflowNode> = {}) => ({ id, ...over }) as WorkflowNode;
  const shows = showsFrom([node("mark-cuts", { shows: "cuts", was: ["cut-bits"] }), node("sync"), node("review-sync", { shows: "sync-review" }), node("prep"), node("acme.slice", { shows: "cuts" })]);
  const steps = (...nodes: string[]): { id: string; nodes: WorkflowStep[] } => ({ id: "r1", nodes: nodes.map((node, i) => ({ id: `s${i}`, node })) });
  it("lands a run that cuts on its Cuts board, a held workflow's cut-bits too, and any other on its steps", () => {
    expect(makesCuts(steps("prep", "cut-bits", "review"), shows)).toBe(true);
    expect(landingHref("recording-to-cuts", steps("prep", "pick-units", "cut-bits"), shows)).toBe("#/:compositions/cuts?run=r1");
    // gig-to-shorts holds comedian-set: its steps are in the run as `set/<step>`.
    expect(landingHref("gig-to-shorts", { id: "r1", nodes: [{ id: "sync/sync", node: "sync" }, { id: "set/cut", node: "cut-bits" }] }, shows)).toBe("#/:compositions/cuts?run=r1");
    expect(makesCuts(steps("stack", "sync", "review-sync"), shows)).toBe(false);
    expect(landingHref("sync-takes", steps("stack", "sync"), shows)).toBe("#/:workflows/sync-takes?run=r1");
    // A try (581) keeps its cuts on the run: it lands on its steps.
    expect(landingHref("recording-to-cuts", { ...steps("prep", "cut-bits"), input: { recording: { kind: "recording", id: "a/b.mp4", data: { from: 5, to: 50 } } } }, shows)).toBe("#/:workflows/recording-to-cuts?run=r1");
    // A plug-in step that says it makes cuts lands the run on the Cuts board, whatever it is called.
    expect(landingHref("acme-set", steps("acme.slice"), shows)).toBe("#/:compositions/cuts?run=r1");
  });
});

describe("runs page helpers", () => {
  it("says a run's state in plain words", () => {
    expect(runState(run("a", { state: "parked", parked: 2 }))).toBe("waiting on you");
    expect(runState(run("b", { state: "running" }))).toBe("running");
  });
  it("counts done and cached of all items, skipped aside", () => {
    expect(runProgress({ done: 2, cached: 1, running: 1, queued: 3, skipped: 4 })).toEqual({ done: 3, total: 7 });
    expect(runProgress({})).toEqual({ done: 0, total: 0 });
  });
  it("sorts newest first", () => {
    expect(newestFirst([run("a", { startedAt: "2026-11-01T10:00:00" }), run("b", { startedAt: "2026-11-02T10:00:00" })]).map((r) => r.id)).toEqual(["b", "a"]);
  });
});

describe("what asks for a review (857)", () => {
  const parked = (id: string, day: number, over: Partial<WorkflowRunListing> = {}) => run(id, { workflow: "find-moments", state: "parked", parked: 70, startedAt: `2026-11-0${day}T10:00:00`, inputLabel: "show.mp4", ranOn: "show", ...over });
  const asking = (...runs: WorkflowRunListing[]) => askingRuns(runs, new Set()).map((r) => r.id);
  it("counts one of three runs of one recording, the newest, whatever preset each ran", () => {
    expect(asking(parked("a", 1), parked("c", 3), parked("b", 2, { preset: "talk" }))).toEqual(["c"]);
  });
  it("asks for nothing when the newest run is done, and still asks when it failed or was cancelled", () => {
    expect(asking(parked("a", 1), parked("b", 2, { state: "done", parked: 0 }))).toEqual([]);
    expect(asking(parked("a", 1), parked("b", 2, { state: "failed", parked: 0 }), parked("c", 3, { state: "cancelled", parked: 0 }))).toEqual(["a"]);
  });
  it("counts another workflow, another project and another recording of the same file name each on its own", () => {
    expect(asking(parked("a", 1), parked("b", 2, { workflow: "gig" }), parked("c", 3, { project: "Panel" }), parked("d", 4, { ranOn: "other-show" }))).toEqual(["a", "b", "c", "d"]);
  });
});

describe("runs parked for something else than a cut (877), as the engine lists them", () => {
  const listed = (workflow: string) => engineRuns.find((r) => r.workflow === workflow)!;
  it("each waits on you, and only a cut's review is called one", () => {
    expect(engineRuns.every(waitsOnYou)).toBe(true);
    expect(runSentence(listed("cuts-and-sync"))).toBe("1 cut waits for your review, 1 step waits for you");
    expect(runSentence(listed("edits"))).toBe("2 edits wait for your review");
    expect(runSentence(listed("sync-only"))).toBe("1 step waits for you");
    expect(runSentence(listed("producer-held"))).toBe("1 step waits for you");
  });
});

describe("runName (495)", () => {
  const workflows = [{ id: "find-moments", name: "Find moments", presets: [{ id: "stand-up", name: "Stand-up" }] }, { id: "comedian-set", name: "Comedian set" }];
  it("names the workflow and the preset it ran as; an old id by its own name; an unlisted one by its id", () => {
    expect(runName(workflows, { workflow: "find-moments", preset: "stand-up" })).toBe("Find moments · Stand-up");
    expect(runName(workflows, { workflow: "find-moments" })).toBe("Find moments");
    expect(runName(workflows, { workflow: "comedian-set" })).toBe("Comedian set");
    expect(runName(undefined, { workflow: "gone", preset: "x" })).toBe("gone · x");
  });
});

describe("runSentence (570)", () => {
  it("says what waits on the owner, how far along a running run is, or how it ended", () => {
    expect(runSentence(run("a", { state: "parked", parked: 2, waiting: [{ item: "review@1", composition: "panel", cut: "r1" }, { item: "review@2", composition: "panel", cut: "r2" }] }))).toBe("2 cuts wait for your review");
    expect(runSentence(run("b", { state: "parked", parked: 64, waiting: [] }))).toBe("64 steps wait for you");
    expect(runSentence(run("c", { state: "parked", parked: 1, waiting: [{ item: "review@1", composition: "panel", cut: "r1" }] }))).toBe("1 cut waits for your review");
    expect(runSentence(run("c", { state: "running", parked: 1, finding: true, waiting: [{ item: "review@1", composition: "panel", cut: "r1" }] }))).toBe("1 cut waits for your review, still finding more");
    expect(runSentence(run("d", { state: "running", counts: { done: 3, cached: 2, running: 1, planned: 3 } }))).toBe("Finding clips: 5 of 9 done");
    expect(runSentence(run("e", { state: "running", counts: { done: 2, running: 1 } }), "Find moments · Stand-up")).toBe("Find moments · Stand-up: 2 of 3 done");
    expect(runSentence(run("f", { state: "failed", counts: { done: 4, failed: 2 } }))).toBe("Failed: 2 items");
    expect(runSentence(run("g", { state: "failed", counts: { failed: 1 } }))).toBe("Failed: 1 item");
    expect(runSentence(run("h", { state: "done", counts: { done: 9 } }))).toBe("Done");
    expect(runSentence(run("i", { state: "cancelled" }))).toBe("Cancelled");
  });
});
