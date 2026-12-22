import { describe, expect, it } from "vitest";
import type { Worker } from "@homestudio/contract/api";
import { ApiError } from "./api";
import { describeWorker, noRecipes, workerWords, workersFor } from "./workers";

const worker = (patch: Partial<Worker>): Worker => ({ id: "arcade/live-editor", kind: "live-editor", producer: "arcade", state: "free", detail: null, job: null, hold: null, ...patch });

describe("describeWorker", () => {
  it("says each state in a word or two, with its light", () => {
    expect(describeWorker(worker({}))).toEqual({ label: "Free", tone: "ok" });
    expect(describeWorker(worker({ state: "filming" }))).toEqual({ label: "Filming", tone: "run" });
    expect(describeWorker(worker({ id: "renderer", kind: "renderer", producer: null, state: "rendering" }))).toEqual({ label: "Rendering", tone: "run" });
    expect(describeWorker(worker({ state: "held" }))).toEqual({ label: "On hold", tone: "wait" });
    expect(describeWorker(worker({ state: "halted" }))).toEqual({ label: "Halted", tone: "bad" });
    expect(describeWorker(worker({ state: "unreachable" }))).toEqual({ label: "Unreachable", tone: "off" });
  });

  it("names a busy worker by what it's doing when that's short, else says busy", () => {
    expect(describeWorker(worker({ state: "busy", detail: "Compiling." }))).toEqual({ label: "Compiling", tone: "wait" });
    expect(describeWorker(worker({ state: "busy", detail: "The Editor is running a command for someone else." }))).toEqual({ label: "Busy", tone: "wait" });
  });
});

describe("workerWords", () => {
  it("speaks of a Unity producer's live Editor as the studio always has", () => {
    expect(workerWords({ worker: "live Editor", adapter: "unity" })).toEqual({
      name: "live Editor",
      noun: "Editor",
      Noun: "Editor",
      holdHint: "Nothing new films while it's on, and waiting films spend no attempts. Switch it on while you work in Unity.",
    });
  });

  it("speaks of a web producer's browser as a browser, not an Editor", () => {
    const words = workerWords({ worker: "browser", adapter: "browser" });
    expect(words).toMatchObject({ name: "browser", noun: "browser", Noun: "Browser" });
    expect(words.holdHint).toBe("Nothing new films while it's on, and waiting films spend no attempts. Switch it on while you work on the project yourself.");
  });

  it("says plainly worker for a producer it doesn't know", () => {
    expect(workerWords(undefined)).toMatchObject({ name: "worker", noun: "worker", Noun: "Worker" });
  });
});

describe("noRecipes", () => {
  const arcade = { worker: "live Editor", adapter: "unity" };

  it("says a busy Editor is busy, and that the recipes come back when it's free", () => {
    expect(noRecipes(new ApiError(503, "The Editor is compiling.", "busy"), arcade)).toBe("The Editor is busy, so it can't describe its recipes; they come back when it's free.");
    expect(noRecipes(new ApiError(503, "busy", "filming"), arcade)).toBe("The Editor is filming, so it can't describe its recipes; they come back when the film ends.");
  });

  it("says a browser producer's worker by its own name", () => {
    expect(noRecipes(new ApiError(503, "busy", "busy"), { worker: "browser", adapter: "browser" })).toMatch(/^The browser is busy/);
  });

  it("asks whether the worker is open when it isn't ready or nothing answered for it", () => {
    expect(noRecipes(new ApiError(503, "Unity isn't running.", "not_ready"), arcade)).toBe("The producer didn't describe its recipes: Unity isn't running. Is its Editor open?");
    expect(noRecipes(new ApiError(504, "No answer from the Editor.", "unreachable"), arcade)).toBe("The producer didn't describe its recipes: No answer from the Editor. Is its Editor open?");
  });

  it("says the engine isn't answering when it's the engine that's gone", () => {
    expect(noRecipes(new TypeError("Failed to fetch"), arcade)).toMatch(/^The engine isn't answering/);
  });
});

describe("workersFor", () => {
  const all = [worker({}), worker({ id: "acme/live-editor", producer: "acme" }), worker({ id: "renderer", kind: "renderer", producer: null })];

  it("keeps an open producer's own worker and the renderer", () => {
    expect(workersFor(all, "acme").map((w) => w.id)).toEqual(["acme/live-editor", "renderer"]);
  });

  it("keeps every worker on the producers home", () => {
    expect(workersFor(all, null).map((w) => w.id)).toEqual(["arcade/live-editor", "acme/live-editor", "renderer"]);
  });
});
