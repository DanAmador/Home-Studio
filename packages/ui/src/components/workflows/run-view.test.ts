import { describe, expect, it } from "vitest";
import type { WorkflowItem } from "@homestudio/contract/api";
import { countsByNode, durationWords, itemName, itemWord, keyWords, madeWords, rangeUrl, recordingUrl, runAsWorkflow, stepState, tookWords, valueLabel, wordsIn } from "./run-view";

const item = (over: Partial<WorkflowItem>): WorkflowItem => ({ id: "x@run", node: "x", parent: null, key: "run", state: "done", inputs: {}, ...over });
const unit = { kind: "bit" as const, id: "bits-13", data: { title: "The long wait", from: 864.9, to: 951.8 } };

describe("durationWords", () => {
  it("says seconds, minutes and hours plainly", () => {
    expect(durationWords(430)).toBe("0.4 s");
    expect(durationWords(12_400)).toBe("12 s");
    expect(durationWords(125_000)).toBe("2 min 5 s");
    expect(durationWords(120_000)).toBe("2 min");
    expect(durationWords(3_780_000)).toBe("1 h 3 min");
  });

  it("measures from start to end, or to now while it goes", () => {
    expect(tookWords("2026-11-07T17:44:22.869Z", "2026-11-07T17:44:23.302Z")).toBe("0.4 s");
    expect(tookWords("2026-11-07T17:44:00Z", undefined, Date.parse("2026-11-07T17:45:00Z"))).toBe("1 min");
    expect(tookWords(undefined, undefined)).toBeNull();
  });
});

describe("stepState", () => {
  it("lights a step by the state that needs a look first", () => {
    expect(stepState({ done: 3, failed: 1, parked: 2 })).toBe("failed");
    expect(stepState({ done: 3, parked: 2, running: 1 })).toBe("waiting");
    expect(stepState({ done: 3, running: 1, queued: 2 })).toBe("running");
    expect(stepState({ done: 3, queued: 2 })).toBe("queued");
    expect(stepState({ planned: 3 })).toBe("planned");
    expect(stepState({ cached: 1 })).toBe("done");
    expect(stepState({ done: 1, skipped: 4 })).toBe("done");
    expect(stepState({ skipped: 4 })).toBe("skipped");
    expect(stepState(undefined)).toBeNull();
  });

  it("counts a held workflow's steps one by one, as the run keeps them", () => {
    expect(countsByNode([{ node: "cut", state: "done" }, { node: "finish/look", state: "done" }, { node: "finish/review", state: "parked" }, { node: "finish/review", state: "parked" }])).toEqual({
      cut: { done: 1 },
      "finish/look": { done: 1 },
      "finish/review": { parked: 2 },
    });
  });
});

describe("runAsWorkflow", () => {
  it("draws the steps as run with the inputs it was started on", () => {
    const w = runAsWorkflow({ workflow: "set", nodes: [{ id: "prep", node: "prep" }], input: { recording: { kind: "recording", id: "sets/a.mp4" }, cast: { kind: "text", id: "Kira" }, many: [] } }, "A set");
    expect(w).toEqual({ id: "set", name: "A set", nodes: [{ id: "prep", node: "prep" }], inputs: { recording: "recording", cast: "text" } });
  });
});

describe("names", () => {
  it("labels a value by its title or name, else its file", () => {
    expect(valueLabel(unit)).toBe("The long wait");
    expect(valueLabel({ kind: "cut", id: "rmw6", data: { name: "A cut" } })).toBe("A cut");
    expect(valueLabel({ kind: "recording", id: "sets/a.mp4" })).toBe("a.mp4");
  });

  it("says an item's key in words", () => {
    expect(keyWords("run")).toBe("The whole run");
    expect(keyWords("bit:bits-13")).toBe("bits-13");
    expect(keyWords("recording:sets/a.mp4/bit:bits-3")).toBe("bits-3 of a.mp4");
  });

  it("names an item by what it is about, else its key", () => {
    expect(itemName(item({ key: "bit:bits-13", inputs: { bit: unit } }))).toBe("The long wait");
    expect(itemName(item({ key: "bit:bits-13" }))).toBe("bits-13");
    expect(itemName(item({ key: "run", outputs: { units: [unit] } }))).toBe("The whole run");
  });

  it("says an item's state plainly", () => {
    expect(itemWord({ state: "parked", parked: "review" })).toBe("waiting on you");
    expect(itemWord({ state: "parked", parked: "capped" })).toBe("held at the Claude limit");
    expect(itemWord({ state: "cached" })).toBe("done (kept from before)");
    expect(itemWord({ state: "planned" })).toBe("not started");
    expect(itemWord({ state: "failed" })).toBe("failed");
  });

  it("says what an item made", () => {
    expect(madeWords(item({ outputs: { tracks: { kind: "tracks", id: "sets/a.mp4" }, units: [unit, unit], dropped: [] } }))).toBe("a.mp4 · 2 units · no dropped");
  });
});

describe("media", () => {
  it("serves a recording through a composition's files and plays a range of it", () => {
    expect(recordingUrl("a b", "sets/x y.mp4")).toBe("/api/compositions/a%20b/files/refs/library/sets/x%20y.mp4");
    expect(rangeUrl("/f.mp4", 886.42, 951.78)).toBe("/f.mp4#t=886.42,951.78");
  });

  it("reads the words said in a range", () => {
    const words = [
      { text: "before", start: 1, end: 1.9 },
      { text: "one", start: 2, end: 2.4 },
      { text: " two", start: 2.5, end: 2.9 },
      { text: "after", start: 2.9, end: 3.4 },
    ];
    expect(wordsIn(words, 2, 3)).toBe("one two");
  });
});
