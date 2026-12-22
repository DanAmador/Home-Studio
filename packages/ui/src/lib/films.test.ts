import { QueryClient } from "@tanstack/react-query";
import type { FilmOutcome, Problem } from "@homestudio/contract";
import type { FilmJob } from "@homestudio/contract/api";
import { describe, expect, it, vi } from "vitest";
import { activeJobs, describeJob, landedShots, lastRunOf, lastRunOfRecipe, problemsOf, recordJob, runningOf, runningOfRecipe, statusOf, upsertJob } from "./films";

const job = (id: string, patch: Partial<FilmJob> = {}): FilmJob => ({
  kind: "film",
  lane: "films",
  id,
  producer: "arcade",
  recipe: "cover",
  parameters: {},
  shot: `cover-${id}`,
  state: "queued",
  attempts: 0,
  refusals: [],
  progress: null,
  outcome: null,
  problems: [],
  parent: null,
  requestedBy: "ui",
  worker: "arcade/live-editor",
  commits: { producer: null, homestudio: null },
  filmStarted: false,
  cancelling: false,
  handle: null,
  enqueuedAt: "2026-10-02T03:00:00.000Z",
  startedAt: null,
  endedAt: null,
  ...patch,
});

describe("upsertJob", () => {
  it("puts a new job first, since the list is newest first", () => {
    expect(upsertJob([job("a")], job("b")).map((j) => j.id)).toEqual(["b", "a"]);
  });

  it("replaces a job it already has, where it is", () => {
    const next = upsertJob([job("c"), job("b"), job("a")], job("b", { state: "filming" }));
    expect(next.map((j) => j.id)).toEqual(["c", "b", "a"]);
    expect(next[1]?.state).toBe("filming");
  });

  it("does not change the list it was given", () => {
    const jobs = [job("a")];
    upsertJob(jobs, job("a", { state: "done" }));
    expect(jobs[0]?.state).toBe("queued");
  });
});

describe("activeJobs", () => {
  it("is the jobs still to run or running, including one waiting to retry", () => {
    const jobs = [
      job("a", { state: "queued", attempts: 2 }),
      job("b", { state: "checking" }),
      job("c", { state: "filming" }),
      job("d", { state: "done" }),
      job("e", { state: "failed" }),
      job("f", { state: "refused" }),
    ];
    expect(activeJobs(jobs).map((j) => j.id)).toEqual(["a", "b", "c"]);
  });
});

describe("describeJob", () => {
  it("says a job that hasn't run is waiting for its turn", () => {
    expect(describeJob(job("a"))).toEqual({ label: "Waiting for its turn", tone: "wait" });
  });

  it("says a queued job that has been refused is waiting to retry, and how often it was refused", () => {
    expect(describeJob(job("a", { attempts: 1 }))).toEqual({ label: "Waiting to retry", tone: "wait", detail: "Refused once" });
    expect(describeJob(job("a", { attempts: 3 }))).toEqual({ label: "Waiting to retry", tone: "wait", detail: "Refused 3 times" });
  });

  it("says a job is checking, or filming in the phase the Editor reports", () => {
    expect(describeJob(job("a", { state: "checking" }))).toEqual({ label: "Checking", tone: "run" });
    expect(describeJob(job("a", { state: "filming" }))).toEqual({ label: "Filming", tone: "run" });
    const progress = { phase: "settling", frames: null };
    expect(describeJob(job("a", { state: "filming", progress }))).toEqual({ label: "Settling", tone: "run" });
  });

  it("says a job asked to stop is cancelling, and how it stops, until it ends cancelled", () => {
    expect(describeJob(job("a", { state: "checking", cancelling: true }))).toEqual({ label: "Cancelling", tone: "run", detail: "Stops after its check" });
    expect(describeJob(job("a", { state: "filming", cancelling: true }))).toEqual({ label: "Cancelling", tone: "run", detail: "Asked the producer to stop" });
    expect(describeJob(job("a", { state: "cancelled" }))).toEqual({ label: "Cancelled", tone: "wait" });
  });

  it("says how a job ended: done, failed, or refused until it gave up", () => {
    expect(describeJob(job("a", { state: "done" }))).toEqual({ label: "Done", tone: "ok" });
    expect(describeJob(job("a", { state: "failed" }))).toEqual({ label: "Failed", tone: "bad" });
    expect(describeJob(job("a", { state: "refused", attempts: 20 }))).toEqual({ label: "Gave up", tone: "bad", detail: "Refused 20 times" });
  });
});

describe("problemsOf", () => {
  const problem = (parameter: string, code: Problem["code"] = "invalid_parameter"): Problem => ({ code, parameter, message: `${parameter} is wrong` });

  it("is the problems check found when nothing was filmed", () => {
    const failed = job("a", { state: "failed", problems: [problem("seconds")] });
    expect(problemsOf(failed)).toEqual([problem("seconds")]);
  });

  it("is the problems the producer's failed film carries", () => {
    const outcome: FilmOutcome = { state: "failed", code: "frames_mismatch", problems: [problem("size", "frames_mismatch")] };
    expect(problemsOf(job("a", { state: "failed", outcome }))).toEqual([problem("size", "frames_mismatch")]);
  });

  it("shows both when a job has both, the producer's first", () => {
    const outcome: FilmOutcome = { state: "failed", code: "stage_failed", problems: [problem("size", "stage_failed")] };
    const both = job("a", { state: "failed", outcome, problems: [problem("seconds"), problem("title")] });
    expect(problemsOf(both).map((p) => p.parameter)).toEqual(["size", "seconds", "title"]);
  });

  it("is nothing for a job that didn't fail, whatever its outcome says", () => {
    expect(problemsOf(job("a"))).toEqual([]);
    const refused: FilmOutcome = { state: "refused", code: "busy" };
    expect(problemsOf(job("a", { state: "queued", attempts: 1, outcome: refused }))).toEqual([]);
    const manifest = { recipe: "cover", parameters: {}, commit: "c7e61e3", fps: 30, width: 1920, height: 1080, frames: 60, filmedAt: "2026-10-02T03:00:00.000Z" };
    expect(problemsOf(job("a", { state: "done", outcome: { state: "done", folder: "/x", manifest } }))).toEqual([]);
  });
});

describe("recordJob", () => {
  it("updates the films the query holds", () => {
    const client = new QueryClient();
    client.setQueryData(["films"], [job("a")]);
    recordJob(client, job("b"));
    recordJob(client, job("a", { state: "filming" }));
    expect(client.getQueryData<FilmJob[]>(["films"])?.map((j) => `${j.id}:${j.state}`)).toEqual(["b:queued", "a:filming"]);
  });

  it("asks for the list instead when it hasn't loaded", () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    recordJob(client, job("a"));
    expect(client.getQueryData(["films"])).toBeUndefined();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["films"] });
  });
});

describe("landedShots", () => {
  const manifest = { recipe: "steps", parameters: {}, commit: "c", fps: 30, width: 1920, height: 1080, frames: 60, filmedAt: "2026-10-07T10:00:00.000Z" };
  it("is the job's shot, or each shot of a take it filmed, under the same experiment as the job's", () => {
    expect(landedShots(job("a", { state: "done", outcome: { state: "done", folder: "/p/shots/cover-a", manifest } }))).toEqual(["cover-a"]);
    const take: FilmOutcome = { state: "done", folder: "/p/shots/exp/demo-pick", manifest, shots: [{ folder: "/p/shots/exp/demo-pick", manifest }, { folder: "/p/shots/exp/demo-again", manifest }] };
    expect(landedShots(job("b", { shot: "exp/demo", state: "done", outcome: take }))).toEqual(["exp/demo-pick", "exp/demo-again"]);
    expect(landedShots(job("c", { state: "failed" }))).toEqual([]);
  });
});

describe("a verify (a dry film)", () => {
  const verified: FilmOutcome = { state: "verified", reached: [] };
  const schedule = { parameter: "schedule", clip: null, actions: [{ index: 0, t: 1, do: "click", who: "play", status: "reached" as const, frame: 30, words: "Click play" }] };

  it("lands no shot, and says it verified or where it stopped", () => {
    expect(landedShots(job("v", { dry: true, state: "done", outcome: verified }))).toEqual([]);
    expect(describeJob(job("v", { dry: true, state: "done", outcome: verified }))).toEqual({ label: "Verified", tone: "ok" });
    expect(describeJob(job("v", { dry: true, state: "failed" }))).toEqual({ label: "Failed to verify", tone: "bad" });
    expect(describeJob(job("v", { dry: true, state: "filming" }))).toEqual({ label: "Verifying", tone: "run" });
  });

  it("is a case's last run, with a film's: the newest that ended with statuses, its shot the case's or a film of it again", () => {
    const runs = [
      job("new", { shot: "first-range/range", dry: true, state: "filming" }),
      job("b", { shot: "first-range/range-2", state: "done", endedAt: "2026-10-07T12:02:00.000Z", statuses: [schedule] }),
      job("a", { shot: "first-range/range", dry: true, state: "failed", endedAt: "2026-10-07T12:01:00.000Z", statuses: [schedule] }),
      job("other", { shot: "first-range/range-two", state: "done", endedAt: "2026-10-07T12:03:00.000Z", statuses: [schedule] }),
      job("elsewhere", { producer: "x", shot: "first-range/range", state: "done", endedAt: "2026-10-07T12:04:00.000Z", statuses: [schedule] }),
    ];
    const ref = { experiment: "first-range", case: "range" };
    expect(lastRunOf(runs, "arcade", ref)?.id).toBe("b");
    expect(runningOf(runs, "arcade", ref)?.id).toBe("new");
    expect(lastRunOf(runs, "arcade", { experiment: "first-range", case: "nope" })).toBeUndefined();
  });

  it("includes a failed film or check failure even when the producer reports no schedule statuses", () => {
    const checkProblem: Problem = { code: "invalid_parameter", parameter: "fatHolds", message: "fatHolds: no item tagged holdable has the id 'Revolver'." };
    const runs = [
      job("check-fail", { shot: "arcade-showcase-cover/cover-5", state: "failed", endedAt: "2026-10-07T12:05:00.000Z", problems: [checkProblem] }),
      job("old-done", { shot: "arcade-showcase-cover/cover-5", state: "done", endedAt: "2026-10-07T12:00:00.000Z" }),
    ];
    const ref = { experiment: "arcade-showcase-cover", case: "cover-5" };
    expect(lastRunOf(runs, "arcade", ref)?.id).toBe("check-fail");
    expect(lastRunOfRecipe(runs, "arcade", "cover")?.id).toBe("check-fail");
  });

  it("gives each action of the schedule its status while it is still the action the run had", () => {
    const run = job("a", { statuses: [schedule] });
    expect(statusOf(run, "schedule", 0, { t: 1, do: "click", who: "play" })?.status).toBe("reached");
    expect(statusOf(run, "schedule", 0, { t: 2, do: "click", who: "play" })).toBeUndefined();
    expect(statusOf(run, "other", 0, { t: 1, do: "click", who: "play" })).toBeUndefined();
    expect(statusOf(undefined, "schedule", 0, { t: 1, do: "click", who: "play" })).toBeUndefined();
  });
});

describe("a recipe's draft runs (HomeStudio#95)", () => {
  const statuses = [{ parameter: "clip-1", clip: "clip-1", actions: [] }];
  it("is the newest run of that recipe that said how its actions went, verify or film, of any shot", () => {
    const runs = [
      job("a", { recipe: "say-hello", dry: true, state: "done", statuses, endedAt: "2026-10-07T10:00:00.000Z", shot: "say-hello-20261007-100000" }),
      job("b", { recipe: "say-hello", state: "done", statuses, endedAt: "2026-10-07T11:00:00.000Z", shot: "say-hello-20261007-110000" }),
      job("c", { recipe: "say-hello", state: "done", endedAt: "2026-10-07T12:00:00.000Z" }),
      job("d", { recipe: "other", dry: true, state: "done", statuses, endedAt: "2026-10-07T13:00:00.000Z" }),
      job("e", { recipe: "say-hello", producer: "acme", dry: true, state: "done", statuses, endedAt: "2026-10-07T14:00:00.000Z" }),
    ];
    expect(lastRunOfRecipe(runs, "arcade", "say-hello")?.id).toBe("b");
    expect(lastRunOfRecipe(runs, "arcade", "nope")).toBeUndefined();
  });

  it("is running while a verify or film of that recipe hasn't ended", () => {
    const runs = [job("a", { recipe: "say-hello", dry: true, state: "filming" }), job("b", { recipe: "other", state: "queued" })];
    expect(runningOfRecipe(runs, "arcade", "say-hello")?.id).toBe("a");
    expect(runningOfRecipe(runs, "arcade", "other")?.id).toBe("b");
    expect(runningOfRecipe(runs, "acme", "say-hello")).toBeUndefined();
  });
});
