import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FilmOutcome, Reached, RecipeSpec, ValueTypeSpec } from "@homestudio/contract";
import { outdatedSince } from "../src/outdated";
import { actionStatuses, reachedOf } from "../src/statuses";
import { queueHarness, request, settled } from "./fake-producer";
import { manifest } from "./fixtures";

const { state, setup } = queueHarness();

describe("a dry film (verify) in the queue", () => {
  it("films down the same path into its own folder, never a shot's, and ends done with what the run reached", async () => {
    const verifyDir = path.join(state.shots, "verify");
    const { queue, fake, shotsDir } = await setup({ verifyFolder: (job) => path.join(verifyDir, job.id) });
    // A shot of that name exists: a verify makes none, so it doesn't mind.
    await mkdir(path.join(shotsDir(), "one"), { recursive: true });
    const reached: Reached[] = [{ frames: 40, actions: [{ frame: 12, do: "click", who: "play", words: "Click play" }], beats: [] }];
    fake.filmAnswer = () => ({ state: "verified", reached });
    const job = queue.enqueue(request({ shot: "one", dry: true }));
    expect(job).toMatchObject({ dry: true, shot: "one", state: "queued" });
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "done", dry: true, outcome: { state: "verified", reached }, commits: { producer: "producer-commit" } });
    expect(fake.films[0]).toMatchObject({ recipe: "cover", dry: true, folder: path.join(verifyDir, job.id) });
  });

  it("keeps a failed verify's outcome, screenshot and all, and each schedule action's status from it", async () => {
    const { queue, fake } = await setup({
      verifyFolder: (job) => path.join(state.shots, "verify", job.id),
      statusesOf: async (job, outcome) => [{ parameter: "schedule", clip: null, actions: [{ index: 0, t: 1, do: "click", who: job.recipe, status: outcome.state === "failed" ? "failed" : "reached", frame: null, words: null }] }],
    });
    fake.filmAnswer = (r) => ({ state: "failed", code: "stage_failed", problems: [], message: "No such button.", reached: [{ frames: 3, actions: [], beats: [] }], screenshot: path.join(r.folder, "failure.png") });
    const job = queue.enqueue(request({ dry: true }));
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({
      state: "failed",
      outcome: { state: "failed", screenshot: expect.stringContaining("failure.png") },
      statuses: [{ parameter: "schedule", actions: [{ who: "cover", status: "failed" }] }],
    });
  });

  it("gives a film's statuses too, from the shot it landed", async () => {
    const { queue } = await setup({ statusesOf: async (_job, outcome) => (outcome.state === "done" ? [{ parameter: "s", clip: null, actions: [] }] : null) });
    const job = queue.enqueue(request({ shot: "two" }));
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "done", statuses: [{ parameter: "s" }] });
  });
});

/** A web recipe's schedule: a list of an action type with t, who and do; a take has one per clip. */
const webAction: ValueTypeSpec = {
  name: "webAction",
  fields: [
    { name: "t", type: { kind: "number" } },
    { name: "who", type: { kind: "text" } },
    { name: "do", type: { kind: "text" } },
  ],
} as ValueTypeSpec;
const schedule = [
  { t: 0.5, who: "field:note", do: "click" },
  { t: 1.5, who: "field:note", do: "type", text: "hi" },
  { t: 3, who: "step:3", do: "click" },
  { t: 4, who: "play", do: "click" },
  { t: 6, who: "playing", do: "moment" },
];
const steps: RecipeSpec = {
  name: "steps",
  about: "",
  needs: { ui: false, stage: null },
  parameters: [
    { name: "pick", type: { kind: "values", name: "webAction" }, default: schedule },
    { name: "again", type: { kind: "values", name: "webAction" }, default: [{ t: 0, who: "play", do: "click" }] },
    { name: "seconds", type: { kind: "number" } },
  ],
} as RecipeSpec;
const act = (frame: number, a: { do: string; who: string }) => ({ frame, do: a.do, who: a.who, words: `${a.do} ${a.who}` });

describe("each schedule action's status", () => {
  it("is reached for each action that landed, failed for the first that didn't in a run that failed, and not reached after it", () => {
    const reached: Reached[] = [{ clip: { name: "pick" }, frames: 90, actions: [act(15, schedule[0]!), act(45, schedule[1]!)], beats: [] }];
    const [pick, again] = actionStatuses(steps, [webAction], { pick: schedule }, reached, true);
    expect(pick).toMatchObject({ parameter: "pick", clip: "pick" });
    expect(pick!.actions.map((a) => [a.index, a.who, a.status, a.frame])).toEqual([
      [0, "field:note", "reached", 15],
      [1, "field:note", "reached", 45],
      [2, "step:3", "failed", null],
      [3, "play", "not_reached", null],
      [4, "playing", "not_reached", null],
    ]);
    expect(pick!.actions[0]!.words).toBe("click field:note");
    // A clip the run never began: nothing of it was reached.
    expect(again!.actions.map((a) => a.status)).toEqual(["not_reached"]);
  });

  it("matches each clip's shot to the schedule named after it, a moment to its beat, and reads a schedule left at its default", () => {
    const reached: Reached[] = [
      { clip: { name: "pick" }, frames: 200, actions: schedule.slice(0, 4).map((a, i) => act(10 + i * 30, a)), beats: [{ name: "playing", frame: 180 }] },
      { clip: { name: "again" }, frames: 30, actions: [act(18, { do: "click", who: "play" })], beats: [] },
    ];
    const statuses = actionStatuses(steps, [webAction], {}, reached, false);
    expect(statuses.map((s) => [s.parameter, s.actions.map((a) => a.status)])).toEqual([
      ["pick", ["reached", "reached", "reached", "reached", "reached"]],
      ["again", ["reached"]],
    ]);
    expect(statuses[0]!.actions[4]).toMatchObject({ do: "moment", frame: 180 });
  });

  it("says nothing of a schedule when the producer records no actions, or of a clip a run that ended well didn't film", () => {
    expect(actionStatuses(steps, [webAction], {}, null, false)).toEqual([]);
    const one = actionStatuses(steps, [webAction], {}, [{ clip: { name: "pick" }, frames: 9, actions: [act(3, schedule[0]!)], beats: [] }], false);
    expect(one.map((s) => s.parameter)).toEqual(["pick"]);
    expect(one[0]!.actions.map((a) => a.status)).toEqual(["reached", "not_reached", "not_reached", "not_reached", "not_reached"]);
    // A run that ended well with no action event at all: its recipe doesn't say its actions (beats only), so nothing can be told.
    expect(actionStatuses(steps, [webAction], {}, [{ clip: { name: "pick" }, frames: 9, actions: [], beats: [{ name: "point play", frame: 3 }] }], false)).toEqual([]);
  });

  it("reads a provider's verb as any action: a hyphenated do on a kind:id who, reached by its own words, failed where it didn't land", () => {
    const verbs = [
      { t: 0.5, who: "part:Battery", do: "select-part" },
      { t: 1.5, who: "page", do: "request-review", email: "lea@example.com" },
      { t: 2.5, who: "part:Lid", do: "select-part" },
    ];
    const single = { ...steps, parameters: [{ name: "pick", type: { kind: "values", name: "webAction" }, default: verbs }] } as RecipeSpec;
    const reached: Reached[] = [{ frames: 90, actions: [{ frame: 15, do: "select-part", who: "part:Battery", words: "Select Battery" }, act(45, verbs[1]!)], beats: [] }];
    const [pick] = actionStatuses(single, [webAction], {}, reached, true);
    expect(pick!.actions.map((a) => [a.do, a.who, a.status, a.words])).toEqual([
      ["select-part", "part:Battery", "reached", "Select Battery"],
      ["request-review", "page", "reached", "request-review page"],
      ["select-part", "part:Lid", "failed", null],
    ]);
  });

  it("reads a recipe of one schedule against a shot with no clip", () => {
    const single = { ...steps, parameters: [steps.parameters[0]!] } as RecipeSpec;
    const statuses = actionStatuses(single, [webAction], {}, [{ frames: 9, actions: [act(3, schedule[0]!)], beats: [] }], true);
    expect(statuses[0]!.actions.map((a) => a.status)).toEqual(["reached", "failed", "not_reached", "not_reached", "not_reached"]);
  });

  it("reads what a landed film reached off its manifests, or nothing when they record no actions", () => {
    const done: FilmOutcome = { state: "done", folder: "/x", manifest: manifest({ clip: { name: "pick" }, frames: 20, actions: [act(4, schedule[0]!)], beats: [] }) };
    expect(reachedOf(done)).toEqual([{ clip: { name: "pick" }, frames: 20, actions: [act(4, schedule[0]!)], beats: [] }]);
    expect(reachedOf({ state: "done", folder: "/x", manifest: manifest() })).toBeNull();
    expect(reachedOf({ state: "verified", reached: [] })).toEqual([]);
    expect(reachedOf({ state: "failed", code: "timeout", problems: [] })).toBeNull();
  });
});

describe("an outdated shot", () => {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd }).toString().trim();
  async function repo() {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-outdated-")));
    git(dir, "init", "-q");
    await mkdir(path.join(dir, "recipes"), { recursive: true });
    await mkdir(path.join(dir, "app"), { recursive: true });
    await writeFile(path.join(dir, "recipes", "a.recipe.ts"), "one");
    await writeFile(path.join(dir, "app", "page.ts"), "one");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    return { dir, commit: git(dir, "rev-parse", "HEAD") };
  }

  it("is not while its recipe file is as it was at the shot's commit", async () => {
    const { dir, commit } = await repo();
    expect(await outdatedSince(dir, commit, ["recipes/a.recipe.ts"])).toBeNull();
  });

  it("is once its recipe file changes after the shot's commit, committed or not", async () => {
    const { dir, commit } = await repo();
    await writeFile(path.join(dir, "recipes", "a.recipe.ts"), "two");
    expect(await outdatedSince(dir, commit, ["recipes/a.recipe.ts"])).toEqual(["recipes/a.recipe.ts"]);
    git(dir, "commit", "-q", "-am", "second");
    expect(await outdatedSince(dir, commit, ["recipes/a.recipe.ts"])).toEqual(["recipes/a.recipe.ts"]);
    expect(await outdatedSince(dir, git(dir, "rev-parse", "HEAD"), ["recipes/a.recipe.ts"])).toBeNull();
  });

  it("is when an app path the producer declares changes, and can't be told from a commit git doesn't know", async () => {
    const { dir, commit } = await repo();
    await writeFile(path.join(dir, "app", "page.ts"), "two");
    expect(await outdatedSince(dir, commit, ["recipes/a.recipe.ts", "app"])).toEqual(["app/page.ts"]);
    expect(await outdatedSince(dir, "unknown", ["app"])).toBeNull();
    expect(await outdatedSince(dir, commit, [])).toBeNull();
    expect(await outdatedSince(path.join(dir, "nope"), commit, ["app"])).toBeNull();
  });
});
