import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
// The film queue only ever holds films.
import type { FilmJob as Job } from "@homestudio/contract/api";
import type { CheckResponse, FilmOutcome, FilmRequest } from "@homestudio/contract";
import { ProducerUnavailable } from "../src/errors";
import { FilmRequestError, type FilmQueue, type QueueRecord } from "../src/films";
import { QueueFiles } from "../src/queue-files";
import { Store } from "../src/store";
import { filmJob, gate, queueHarness, refusal, request, settled, shotOutcome, stateOf, until } from "./fake-producer";
import { makeStore, manifest } from "./fixtures";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const { state, setup } = queueHarness();

describe("FilmQueue.filming", () => {
  it("is true for a producer only while one of its jobs films, not while it checks or waits", async () => {
    const { queue, fakes, shotsDir } = await setup({}, ["a", "b"]);
    const checking = gate<CheckResponse>();
    const filming = gate<FilmOutcome>();
    fakes.a!.checkAnswer = () => checking.opened;
    fakes.a!.filmAnswer = () => filming.opened;
    const job = queue.enqueue(request({ shot: "one" }));
    const behind = queue.enqueue(request({ producer: "b", shot: "two" }));

    await until(() => expect(stateOf(queue, job.id)).toBe("checking"));
    expect([queue.filming("a"), queue.filming("b")]).toEqual([false, false]);

    checking.release({ ok: true, problems: [] });
    await until(() => expect(stateOf(queue, job.id)).toBe("filming"));
    expect([queue.filming("a"), queue.filming("b"), queue.filming("nope")]).toEqual([true, false, false]);

    filming.release(shotOutcome(path.join(shotsDir("a"), "one")));
    await settled(queue, job.id, behind.id);
    expect([queue.filming("a"), queue.filming("b")]).toEqual([false, false]);
  });
});

describe("FilmQueue.enqueue", () => {
  it("returns the job as it was queued, before any work on it", async () => {
    const { queue } = await setup();
    const job = queue.enqueue(request({ shot: "cover-1" }));
    expect(job).toMatchObject({
      producer: "a",
      recipe: "cover",
      parameters: { seconds: 2 },
      shot: "cover-1",
      state: "queued",
      attempts: 0,
      progress: null,
      outcome: null,
      problems: [],
      startedAt: null,
      endedAt: null,
    });
    expect(job.id).toEqual(expect.any(String));
    expect(Date.parse(job.enqueuedAt)).not.toBeNaN();
    await settled(queue, job.id);
  });

  it("records who asked, the worker and the commits", async () => {
    const { queue, fake } = await setup();
    const checking = gate<CheckResponse>();
    const filming = gate<FilmOutcome>();
    fake.checkAnswer = () => checking.opened;
    fake.filmAnswer = () => filming.opened;
    const asked = queue.enqueue(request({ shot: "one", requestedBy: "ui" }), "homestudio-commit");
    const plain = queue.enqueue(request({ shot: "two" }));

    expect(asked).toMatchObject({
      kind: "film",
      lane: "films",
      requestedBy: "ui",
      worker: "a/live-editor",
      parent: null,
      refusals: [],
      filmStarted: false,
      commits: { producer: null, homestudio: "homestudio-commit" },
    });
    expect(plain).toMatchObject({ requestedBy: "agent", worker: "a/live-editor", commits: { producer: null, homestudio: null } });

    // Once its try begins, the producer's commit is the one checked out then.
    await until(() => expect(queue.list().find((j) => j.id === asked.id)).toMatchObject({ state: "checking", commits: { producer: "producer-commit", homestudio: "homestudio-commit" } }));
    checking.release({ ok: true, problems: [] });
    await until(() => expect(stateOf(queue, asked.id)).toBe("filming"));

    // Once it's done, it's the shot's own: the commit its manifest says it was filmed from.
    fake.checkAnswer = () => ({ ok: true, problems: [] });
    fake.filmAnswer = (r) => shotOutcome(r.folder);
    filming.release(shotOutcome(path.join(state.shots, "a", "one")));
    await settled(queue, asked.id, plain.id);
    expect(queue.list().map((j) => j.commits)).toEqual([
      { producer: manifest().commit, homestudio: null },
      { producer: manifest().commit, homestudio: "homestudio-commit" },
    ]);
  });

  it("names the shot after the recipe and the local time when it isn't named", async () => {
    const { queue, fake, shotsDir } = await setup({ now: () => new Date(2026, 9, 2, 3, 15, 0) });
    const job = queue.enqueue(request());
    expect(job.shot).toBe("cover-20261002-031500");
    await settled(queue, job.id);
    expect(fake.films[0]?.folder).toBe(path.join(shotsDir(), "cover-20261002-031500"));
  });

  it("adds -2, -3 to a default name when its folder exists or a live job will make it, so films in one second don't collide", async () => {
    const { queue, fake, shotsDir } = await setup({ now: () => new Date(2026, 9, 2, 3, 15, 0) });
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = () => hold.opened;
    const first = queue.enqueue(request());
    const second = queue.enqueue(request());
    // A folder the stamp names already: someone filmed it by hand in that second.
    await mkdir(path.join(shotsDir(), "cover-20261002-031500-3"));
    const fourth = queue.enqueue(request());
    expect([first.shot, second.shot, fourth.shot]).toEqual(["cover-20261002-031500", "cover-20261002-031500-2", "cover-20261002-031500-4"]);

    // Another recipe has its own names.
    expect(queue.enqueue(request({ recipe: "turn" })).shot).toBe("turn-20261002-031500");
    fake.filmAnswer = (r) => shotOutcome(r.folder);
    hold.release(shotOutcome(path.join(shotsDir(), first.shot)));
    await settled(queue, first.id, second.id, fourth.id);
  });

  it("still throws 409 for a name the caller gave, rather than renaming it", async () => {
    const { queue, shotsDir } = await setup({ now: () => new Date(2026, 9, 2, 3, 15, 0) });
    await mkdir(path.join(shotsDir(), "cover-20261002-031500"));
    expect(() => queue.enqueue(request({ shot: "cover-20261002-031500" }))).toThrow(expect.objectContaining({ status: 409 }));
  });

  it("films an experiment's shot in its folder, two segments deep", async () => {
    const { queue, fake, shotsDir } = await setup();
    const job = queue.enqueue(request({ shot: "cover-untried/a-floated" }));
    await settled(queue, job.id);
    expect(fake.films[0]?.folder).toBe(path.join(shotsDir(), "cover-untried", "a-floated"));
  });

  it("stamps the job with the clock it was given", async () => {
    let tick = 0;
    const { queue } = await setup({ now: () => new Date(Date.UTC(2026, 9, 2, 1, 0, tick++)) });
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);
    const [ended] = queue.list();
    expect(ended?.enqueuedAt).toBe(job.enqueuedAt);
    expect(Date.parse(ended!.startedAt!)).toBeGreaterThan(Date.parse(job.enqueuedAt));
    expect(Date.parse(ended!.endedAt!)).toBeGreaterThan(Date.parse(ended!.startedAt!));
  });

  it("throws 404 for a producer it doesn't have", async () => {
    const { queue } = await setup();
    const enqueue = () => queue.enqueue(request({ producer: "nope" }));
    expect(enqueue).toThrow(FilmRequestError);
    expect(enqueue).toThrow(expect.objectContaining({ status: 404, message: expect.stringContaining("nope") }));
  });

  it("throws 400 for a shot name a game couldn't write", async () => {
    const { queue } = await setup();
    for (const shot of ["Cover", "a b", "a_b", "-a", "a-", "a--b", "a/b/c", "a//b", "/a", "a/", "../x", "a/..", ".", "", "a\\b"]) {
      expect(() => queue.enqueue(request({ shot })), JSON.stringify(shot)).toThrow(expect.objectContaining({ name: "FilmRequestError", status: 400 }));
    }
    expect(queue.list()).toEqual([]);
  });

  it("throws 400 when the recipe's name can't make a default shot name", async () => {
    const { queue } = await setup();
    expect(() => queue.enqueue(request({ recipe: "Shooting Range" }))).toThrow(expect.objectContaining({ status: 400 }));
    // ...though a name the caller gives needs nothing of the recipe.
    expect(queue.enqueue(request({ recipe: "Shooting Range", shot: "range" })).shot).toBe("range");
  });

  it("throws 400 for a recipe whose name would make a default two segments deep, not an experiment's shot", async () => {
    const { queue } = await setup();
    for (const recipe of ["a/b", "exp/case", "a/", "/a", "a/b/c", ".."]) {
      expect(() => queue.enqueue(request({ recipe })), recipe).toThrow(expect.objectContaining({ name: "FilmRequestError", status: 400 }));
    }
    expect(queue.list()).toEqual([]);
    // ...though a name the caller gives is the caller's.
    expect(queue.enqueue(request({ recipe: "a/b", shot: "exp/case" })).shot).toBe("exp/case");
  });

  it("throws 409 for a shot folder that already exists, and doesn't queue it", async () => {
    const { queue, shotsDir } = await setup();
    await mkdir(path.join(shotsDir(), "taken"));
    await mkdir(path.join(shotsDir(), "exp", "case"), { recursive: true });
    for (const shot of ["taken", "exp/case"]) {
      expect(() => queue.enqueue(request({ shot })), shot).toThrow(expect.objectContaining({ name: "FilmRequestError", status: 409 }));
    }
    expect(queue.list()).toEqual([]);
  });

  it("throws 409 for a folder another live job targets, whether it runs or waits, and frees it when that job ends", async () => {
    const { queue, fake } = await setup({ retryMs: 200 });
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = () => hold.opened;
    const running = queue.enqueue(request({ shot: "one" }));
    const waiting = queue.enqueue(request({ shot: "two" }));
    await until(() => expect(stateOf(queue, running.id)).toBe("filming"));

    for (const shot of ["one", "two"]) {
      expect(() => queue.enqueue(request({ shot })), shot).toThrow(expect.objectContaining({ status: 409 }));
    }

    fake.filmAnswer = (r) => shotOutcome(r.folder);
    hold.release(refusal);
    // Refused, "one" waits for its retry: still live.
    await until(() => expect(queue.list().find((j) => j.id === running.id)).toMatchObject({ state: "queued", attempts: 1 }));
    expect(() => queue.enqueue(request({ shot: "one" }))).toThrow(expect.objectContaining({ status: 409 }));

    await settled(queue, running.id, waiting.id);
    // Nothing in the fake wrote the folder, so once the jobs have ended the names are free again.
    expect(() => queue.enqueue(request({ shot: "one" }))).not.toThrow();
  });

  it("treats the same name under another producer as another folder", async () => {
    const { queue, fakes } = await setup({}, ["a", "b"]);
    const hold = gate<FilmOutcome>();
    fakes.a!.filmAnswer = () => hold.opened;
    queue.enqueue(request({ shot: "same" }));
    expect(() => queue.enqueue(request({ producer: "b", shot: "same" }))).not.toThrow();
    expect(() => queue.enqueue(request({ producer: "a", shot: "same" }))).toThrow(expect.objectContaining({ status: 409 }));
    hold.release(shotOutcome("x"));
  });
});

describe("FilmQueue running jobs", () => {
  it("runs one job at a time across producers, in the order they came, each checked before it films", async () => {
    const { queue, fakes } = await setup({}, ["a", "b"]);
    const slow = async (request: FilmRequest): Promise<FilmOutcome> => {
      await sleep(10);
      return shotOutcome(request.folder);
    };
    for (const fake of Object.values(fakes)) {
      fake.filmAnswer = slow;
      fake.checkAnswer = async () => {
        await sleep(5);
        return { ok: true, problems: [] };
      };
    }
    const jobs = [
      queue.enqueue(request({ producer: "a", shot: "a1" })),
      queue.enqueue(request({ producer: "b", shot: "b1" })),
      queue.enqueue(request({ producer: "a", shot: "a2" })),
      queue.enqueue(request({ producer: "b", shot: "b2" })),
    ];
    await settled(queue, ...jobs.map((j) => j.id));

    expect(state.overlap.peak).toBe(1);
    expect(state.overlap.log).toEqual([
      "check a:cover", "film a:a1",
      "check b:cover", "film b:b1",
      "check a:cover", "film a:a2",
      "check b:cover", "film b:b2",
    ]);
    expect(queue.list().map((j) => j.state)).toEqual(["done", "done", "done", "done"]);
  });

  it("emits every state a job passes through, as the job was at that moment", async () => {
    const { queue, fake } = await setup();
    fake.filmAnswer = (r, onProgress) => {
      onProgress?.({ phase: "staging", frames: null });
      onProgress?.({ phase: "filming", frames: { done: 30, total: 60 } });
      return shotOutcome(r.folder);
    };
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);

    expect(state.events.map((e) => [e.state, e.progress])).toEqual([
      ["queued", null],
      ["checking", null],
      ["filming", null],
      // The producer has it: its handle.
      ["filming", null],
      ["filming", { phase: "staging", frames: null }],
      ["filming", { phase: "filming", frames: { done: 30, total: 60 } }],
      ["done", { phase: "filming", frames: { done: 30, total: 60 } }],
    ]);
    expect(state.events[3]!.handle).toBe("h-1");
    expect(new Set(state.events.map((e) => e.id))).toEqual(new Set([job.id]));
    const last = state.events.at(-1)!;
    expect(last).toMatchObject({ outcome: shotOutcome(path.join(state.shots, "a", "one")), startedAt: expect.any(String), endedAt: expect.any(String) });
    expect(queue.list()).toEqual([last]);
  });

  it("fails a job whose check says no, with check's problems, and never films it", async () => {
    const { queue, fake } = await setup();
    const problems = [{ code: "invalid_parameter" as const, parameter: "seconds", message: "seconds must be at least 1.", allowed: [] }];
    fake.checkAnswer = () => ({ ok: false, problems });
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);

    expect(fake.films).toEqual([]);
    expect(queue.list()[0]).toMatchObject({ state: "failed", outcome: null, problems, endedAt: expect.any(String) });
    expect(state.events.map((e) => e.state)).toEqual(["queued", "checking", "failed"]);
  });

  it("films an old case without the item check no longer knows, and says what it skipped", async () => {
    const { queue, fake } = await setup();
    const gone = { code: "invalid_parameter" as const, parameter: "fatHolds", message: "fatHolds: no item tagged holdable has the id 'Revolver'." };
    fake.checkAnswer = () => (JSON.stringify(fake.checks.at(-1)!.parameters).includes("Revolver") ? { ok: false, problems: [gone] } : { ok: true, problems: [] });
    const job = queue.enqueue(request({ parameters: { seconds: 3, fatHolds: [{ item: "Revolver" }, { item: "Bat" }] }, shot: "one" }));
    await settled(queue, job.id);

    expect(fake.checks.map((c) => c.parameters)).toEqual([
      { seconds: 3, fatHolds: [{ item: "Revolver" }, { item: "Bat" }] },
      { seconds: 3, fatHolds: [{ item: "Bat" }] },
    ]);
    expect(fake.films.map((f) => f.parameters)).toEqual([{ seconds: 3, fatHolds: [{ item: "Bat" }] }]);
    expect(queue.list()[0]).toMatchObject({ state: "done", skipped: [gone], parameters: { seconds: 3, fatHolds: [{ item: "Bat" }] } });
  });

  it("still refuses to verify what check says no to, and fails a film whose recipe is gone", async () => {
    const { queue, fake } = await setup();
    const gone = { code: "invalid_parameter" as const, parameter: "fatHolds", message: "fatHolds: no item tagged holdable has the id 'Revolver'." };
    fake.checkAnswer = () => ({ ok: false, problems: [gone] });
    const verify = queue.enqueue(request({ parameters: { fatHolds: [{ item: "Revolver" }] }, shot: "v", dry: true }));
    await settled(queue, verify.id);
    expect(queue.list().find((j) => j.id === verify.id)).toMatchObject({ state: "failed", problems: [gone] });

    const recipe = { code: "unknown_recipe" as const, parameter: null, message: "arcade has no recipe called 'rooftop'." };
    fake.checkAnswer = () => ({ ok: false, problems: [recipe] });
    const film = queue.enqueue(request({ shot: "two" }));
    await settled(queue, film.id);
    expect(queue.list().find((j) => j.id === film.id)).toMatchObject({ state: "failed", problems: [recipe] });
    expect(fake.films).toEqual([]);
  });

  it("passes the recipe and parameters to check and film", async () => {
    const { queue, fake, shotsDir } = await setup();
    const job = queue.enqueue(request({ recipe: "cover", parameters: { seconds: 3, weapon: { item: "Bat" } }, shot: "one" }));
    await settled(queue, job.id);
    expect(fake.checks).toEqual([{ recipe: "cover", parameters: { seconds: 3, weapon: { item: "Bat" } } }]);
    expect(fake.films).toEqual([{ recipe: "cover", parameters: { seconds: 3, weapon: { item: "Bat" } }, folder: path.join(shotsDir(), "one") }]);
  });

  it("ends a film that failed as failed, keeping the producer's answer", async () => {
    const { queue, fake } = await setup();
    const outcome: FilmOutcome = { state: "failed", code: "stage_failed", problems: [], message: "The scene would not load." };
    fake.filmAnswer = () => outcome;
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "failed", outcome, attempts: 0 });
  });

  it("fails a job whose producer threw, with the error as a problem, and goes on to the next", async () => {
    const { queue, fake } = await setup();
    fake.filmAnswer = (r) => {
      if (path.basename(r.folder) === "one") throw new Error("The Editor said something odd.");
      return shotOutcome(r.folder);
    };
    const one = queue.enqueue(request({ shot: "one" }));
    const two = queue.enqueue(request({ shot: "two" }));
    await settled(queue, one.id, two.id);

    expect(queue.list().find((j) => j.id === one.id)).toMatchObject({
      state: "failed",
      outcome: null,
      problems: [{ code: "stage_failed", parameter: null, message: "The Editor said something odd." }],
    });
    expect(stateOf(queue, two.id)).toBe("done");
  });

  it("fails a job whose check threw, without filming it", async () => {
    const { queue, fake } = await setup();
    fake.checkAnswer = () => Promise.reject(new Error("check blew up"));
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);
    expect(fake.films).toEqual([]);
    expect(queue.list()[0]).toMatchObject({ state: "failed", outcome: null, problems: [{ code: "stage_failed", parameter: null, message: "check blew up" }] });
  });

  it("fails a job whose throw wasn't an Error, saying what it was", async () => {
    const { queue, fake } = await setup();
    fake.filmAnswer = () => Promise.reject("just a string");
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);
    expect(queue.list()[0]?.problems).toEqual([{ code: "stage_failed", parameter: null, message: "just a string" }]);
  });
});

describe("FilmQueue refusals", () => {
  it("sends a refused job back behind the others and tries it again after retryMs", async () => {
    const { queue, fake } = await setup({ retryMs: 60 });
    const tried: Record<string, number[]> = {};
    fake.filmAnswer = (r) => {
      const name = path.basename(r.folder);
      (tried[name] ??= []).push(performance.now());
      return name === "one" && tried[name]!.length === 1 ? refusal : shotOutcome(r.folder);
    };
    const one = queue.enqueue(request({ shot: "one" }));
    const two = queue.enqueue(request({ shot: "two" }));
    await settled(queue, one.id, two.id);

    // "two" didn't wait for the refused "one".
    expect(state.overlap.log.filter((l) => l.startsWith("film"))).toEqual(["film a:one", "film a:two", "film a:one"]);
    expect(tried.one![1]! - tried.one![0]!).toBeGreaterThanOrEqual(50);
    expect(queue.list().find((j) => j.id === one.id)).toMatchObject({ state: "done", attempts: 1 });

    const wait = state.events.find((e) => e.id === one.id && e.attempts === 1);
    expect(wait).toMatchObject({ state: "queued", outcome: refusal, progress: null, startedAt: null, endedAt: null });
  });

  it("records each refusal that cost an attempt, with its code and message, oldest first", async () => {
    const { queue, fake } = await setup({ maxAttempts: 5 });
    const answers: FilmOutcome[] = [
      { state: "refused", code: "busy", message: "The Editor is in Play." },
      { state: "refused", code: "busy" },
    ];
    fake.filmAnswer = (r) => answers.shift() ?? shotOutcome(r.folder);
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);

    const [done] = queue.list();
    expect(done?.refusals.map((r) => r.code)).toEqual(["busy", "busy"]);
    expect(done?.refusals.map((r) => r.message)).toEqual(["The Editor is in Play.", null]);
    for (const r of done!.refusals) expect(Date.parse(r.at)).not.toBeNaN();
    expect(Date.parse(done!.refusals[0]!.at)).toBeLessThanOrEqual(Date.parse(done!.refusals[1]!.at));
    expect(done?.attempts).toBe(2);
  });

  it("puts it behind every job already queued, even if its wait is over before they start", async () => {
    const { queue, fake } = await setup({ retryMs: 5 });
    let refused = false;
    fake.filmAnswer = async (r) => {
      const name = path.basename(r.folder);
      if (name === "one" && !refused) return (refused = true), refusal;
      if (name === "two") await sleep(40); // by its end, "one" has waited out retryMs
      return shotOutcome(r.folder);
    };
    const jobs = ["one", "two", "three"].map((shot) => queue.enqueue(request({ shot })));
    await settled(queue, ...jobs.map((j) => j.id));
    expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["one", "two", "three", "one"]);
  });

  it("checks again on each try", async () => {
    const { queue, fake } = await setup();
    let tries = 0;
    fake.filmAnswer = (r) => (++tries < 3 ? refusal : shotOutcome(r.folder));
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);
    expect(fake.checks).toHaveLength(3);
    expect(queue.list()[0]).toMatchObject({ state: "done", attempts: 2, outcome: { state: "done" } });
  });

  it("ends in refused once it has been refused maxAttempts times", async () => {
    const { queue, fake } = await setup({ maxAttempts: 3 });
    fake.filmAnswer = () => refusal;
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);

    expect(fake.films).toHaveLength(3);
    expect(queue.list()[0]).toMatchObject({ state: "refused", attempts: 3, outcome: refusal, endedAt: expect.any(String) });
    expect(state.events.filter((e) => e.state === "queued").map((e) => e.attempts)).toEqual([0, 1, 2]);
  });

  it("tries only once with maxAttempts 1", async () => {
    const { queue, fake } = await setup({ maxAttempts: 1 });
    fake.filmAnswer = () => refusal;
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);
    expect(fake.films).toHaveLength(1);
    expect(queue.list()[0]).toMatchObject({ state: "refused", attempts: 1 });
  });

  it("treats a producer that can't take the check as a refusal: back to the queue, and refused once maxAttempts is up", async () => {
    const { queue, fake } = await setup({ maxAttempts: 3 });
    fake.checkAnswer = () => Promise.reject(new ProducerUnavailable("busy", "The Editor is compiling."));
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);

    expect(fake.checks).toHaveLength(3);
    expect(fake.films).toEqual([]);
    const expected: FilmOutcome = { state: "refused", code: "busy", message: "The Editor is compiling." };
    expect(queue.list()[0]).toMatchObject({ state: "refused", attempts: 3, outcome: expected, problems: [], endedAt: expect.any(String) });
    expect(state.events.filter((e) => e.state === "queued")).toMatchObject([
      { attempts: 0 },
      { attempts: 1, outcome: expected, startedAt: null },
      { attempts: 2, outcome: expected, startedAt: null },
    ]);
  });

  it("treats an adapter's own kind of ProducerUnavailable (the Unity adapter's EditorUnavailable) as a refusal", async () => {
    class EditorUnavailable extends ProducerUnavailable {}
    const { queue, fake } = await setup({ maxAttempts: 1 });
    fake.filmAnswer = () => {
      throw new EditorUnavailable("busy", "The Editor is compiling.");
    };
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "refused", outcome: { state: "refused", code: "busy" } });
  });

  it("treats a producer that can't take the film as a refusal too, and films it once the Editor can", async () => {
    const { queue, fake } = await setup({ maxAttempts: 5 });
    let tries = 0;
    fake.filmAnswer = (r) => {
      if (++tries < 3) throw new ProducerUnavailable("busy", "The Editor is in Play.");
      return shotOutcome(r.folder);
    };
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);

    expect(tries).toBe(3);
    expect(queue.list()[0]).toMatchObject({ state: "done", attempts: 2, problems: [] });

    fake.filmAnswer = () => {
      throw new ProducerUnavailable("busy", "The Editor is in Play.");
    };
    const stuck = queue.enqueue(request({ shot: "two" }));
    await settled(queue, stuck.id);
    expect(queue.list()[0]).toMatchObject({ state: "refused", attempts: 5, outcome: { state: "refused", code: "busy" } });
  });

  it("holds an unavailable producer's job for retryMs and runs the jobs behind it meanwhile", async () => {
    const { queue, fake } = await setup({ retryMs: 60 });
    let checks = 0;
    fake.checkAnswer = () => {
      if (++checks === 1) throw new ProducerUnavailable("not_ready", "No Editor.");
      return { ok: true, problems: [] };
    };
    const filmedAt: Record<string, number> = {};
    fake.filmAnswer = (r) => {
      filmedAt[path.basename(r.folder)] = performance.now();
      return shotOutcome(r.folder);
    };
    const start = performance.now();
    const one = queue.enqueue(request({ shot: "one" }));
    const two = queue.enqueue(request({ shot: "two" }));
    await settled(queue, one.id, two.id);

    expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["two", "one"]);
    expect(filmedAt.one! - start).toBeGreaterThanOrEqual(50);
    expect(queue.list().find((j) => j.id === one.id)).toMatchObject({ state: "done", attempts: 1 });
  });

  it("still fails a job whose producer threw anything else, without a retry", async () => {
    const { queue, fake } = await setup({ maxAttempts: 5 });
    fake.checkAnswer = () => Promise.reject(new TypeError("not an Editor problem"));
    const fromCheck = queue.enqueue(request({ shot: "one" }));
    await settled(queue, fromCheck.id);
    expect(fake.checks).toHaveLength(1);
    expect(queue.list()[0]).toMatchObject({ state: "failed", attempts: 0, outcome: null, problems: [{ code: "stage_failed", message: "not an Editor problem" }] });

    fake.checkAnswer = () => ({ ok: true, problems: [] });
    fake.filmAnswer = () => Promise.reject(new Error("film broke"));
    const fromFilm = queue.enqueue(request({ shot: "two" }));
    await settled(queue, fromFilm.id);
    expect(fake.films).toHaveLength(1);
    expect(queue.list()[0]).toMatchObject({ state: "failed", attempts: 0, outcome: null, problems: [{ code: "stage_failed", message: "film broke" }] });
  });

  it("doesn't hand a film a folder that appeared since the job was queued, but retries into its own", async () => {
    const { queue, fake, shotsDir } = await setup();
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = (r) => (path.basename(r.folder) === "first" ? hold.opened : shotOutcome(r.folder));
    const first = queue.enqueue(request({ shot: "first" }));
    const later = queue.enqueue(request({ shot: "later" }));
    await until(() => expect(stateOf(queue, first.id)).toBe("filming"));
    await mkdir(path.join(shotsDir(), "later")); // someone else made it while "later" waited
    hold.release(shotOutcome("x"));
    await settled(queue, first.id, later.id);

    expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["first"]);
    expect(queue.list().find((j) => j.id === later.id)).toMatchObject({
      state: "failed",
      outcome: null,
      problems: [{ code: "stage_failed", parameter: null, message: expect.stringContaining("already exists") }],
    });

    // A retry films into the folder its own refused try left, rather than failing on it.
    let tries = 0;
    fake.filmAnswer = async (r) => {
      if (++tries === 1) {
        await mkdir(r.folder);
        return refusal;
      }
      return shotOutcome(r.folder);
    };
    const again = queue.enqueue(request({ shot: "again" }));
    await settled(queue, again.id);
    expect(tries).toBe(2);
    expect(queue.list()[0]).toMatchObject({ state: "done", attempts: 1, problems: [] });
  });

  it("checks the folder again on a retry whose earlier tries never reached the film", async () => {
    const { queue, fake, shotsDir } = await setup({ retryMs: 100 });
    let checks = 0;
    fake.checkAnswer = () => {
      if (++checks === 1) throw new ProducerUnavailable("busy", "The Editor is compiling.");
      return { ok: true, problems: [] };
    };
    const job = queue.enqueue(request({ shot: "one" }));
    await until(() => expect(queue.list()[0]).toMatchObject({ state: "queued", attempts: 1 }));
    await mkdir(path.join(shotsDir(), "one")); // someone else made it while the job waited to retry
    await settled(queue, job.id);

    expect(fake.films).toEqual([]);
    expect(queue.list()[0]).toMatchObject({
      state: "failed",
      problems: [{ code: "stage_failed", parameter: null, message: expect.stringContaining("already exists") }],
    });
  });
});

/** What a film that landed leaves: a manifest and a clip (or a still). */
async function leaveShot(folder: string, over: Record<string, unknown> = {}, media = "clip.mp4") {
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "manifest.json"), JSON.stringify(manifest(over)));
  await writeFile(path.join(folder, media), "media");
}

describe("FilmQueue retries after a refusal that came while the film ran on", () => {
  const fresh = () => new Date(Date.now() + 60_000).toISOString();

  it("ends done with the shot its own earlier try left, without checking or filming again", async () => {
    const { queue, fake, shotsDir } = await setup({ maxAttempts: 5 });
    fake.filmAnswer = async (r) => {
      // The Editor refused (a lost answer, a torn descriptor) but the film it had begun went on to land.
      await leaveShot(r.folder, { filmedAt: fresh() });
      return refusal;
    };
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);

    const folder = path.join(shotsDir(), "one");
    expect(fake.films).toHaveLength(1);
    expect(fake.checks).toHaveLength(1);
    expect(queue.list()[0]).toMatchObject({
      state: "done",
      attempts: 1,
      outcome: { state: "done", folder, manifest: manifest({ filmedAt: expect.any(String) }) },
      endedAt: expect.any(String),
    });
  });

  it("ends done when its last allowed try is refused but the shot landed", async () => {
    const { queue, fake, shotsDir } = await setup({ maxAttempts: 1 });
    fake.filmAnswer = async (r) => {
      await leaveShot(r.folder, { filmedAt: fresh() });
      return refusal;
    };
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);

    expect(fake.films).toHaveLength(1);
    expect(queue.list()[0]).toMatchObject({
      state: "done",
      attempts: 1,
      outcome: { state: "done", folder: path.join(shotsDir(), "one") },
      refusals: [{ code: "busy", message: "The Editor is in Play." }],
      commits: { producer: manifest().commit },
      endedAt: expect.any(String),
    });
  });

  it("waits without spending attempts while the Editor answers filming for the film an earlier try began, and ends done when it lands", async () => {
    const { queue, fake, shotsDir } = await setup({ maxAttempts: 3 });
    const stillFilming: FilmOutcome = { state: "refused", code: "filming", message: "The Editor is filming for HomeStudio." };
    let tries = 0;
    fake.filmAnswer = async (r) => {
      tries += 1;
      // The first try's answer is lost while its film goes on; each try after it hears the Editor still filming it,
      // more times than maxAttempts, until the film lands with the last.
      if (tries === 1) return refusal;
      if (tries === 6) await leaveShot(r.folder, { filmedAt: fresh() });
      return stillFilming;
    };
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);

    expect(fake.films).toHaveLength(6);
    expect(queue.list()[0]).toMatchObject({
      state: "done",
      attempts: 1,
      refusals: [{ code: "busy", message: "The Editor is in Play." }],
      outcome: { state: "done", folder: path.join(shotsDir(), "one") },
    });
  });

  it("takes a still as well as a clip", async () => {
    const { queue, fake } = await setup({ maxAttempts: 5 });
    fake.filmAnswer = async (r) => {
      await leaveShot(r.folder, { filmedAt: fresh(), frames: 1 }, "still.png");
      return refusal;
    };
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);
    expect(fake.films).toHaveLength(1);
    expect(queue.list()[0]).toMatchObject({ state: "done", outcome: { state: "done" } });
  });

  it("doesn't take a shot filmed before the job was queued", async () => {
    const { queue, fake } = await setup({ maxAttempts: 5 });
    let tries = 0;
    fake.filmAnswer = async (r) => {
      if (++tries === 1) {
        await leaveShot(r.folder, { filmedAt: "2020-01-01T00:00:00.000Z" });
        return refusal;
      }
      return shotOutcome(r.folder);
    };
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);

    expect(tries).toBe(2);
    expect(fake.checks).toHaveLength(2);
    expect(queue.list()[0]).toMatchObject({ state: "done", attempts: 1 });
  });

  it("doesn't take a folder that holds no complete shot, or a manifest the contract rejects", async () => {
    const { queue, fake } = await setup({ maxAttempts: 5 });
    const leave: Record<string, (folder: string) => Promise<void>> = {
      "no media": (f) => leaveShot(f, { filmedAt: fresh() }, "data.json"),
      "no manifest": async (f) => {
        await mkdir(f, { recursive: true });
        await writeFile(path.join(f, "clip.mp4"), "media");
      },
      "bad manifest": async (f) => {
        await leaveShot(f);
        await writeFile(path.join(f, "manifest.json"), JSON.stringify({ recipe: "x", filmedAt: fresh() }));
      },
    };
    for (const [name, make] of Object.entries(leave)) {
      let tries = 0;
      fake.filmAnswer = async (r) => {
        if (++tries === 1) {
          await make(r.folder);
          return refusal;
        }
        return shotOutcome(r.folder);
      };
      const job = queue.enqueue(request({ shot: name.replace(" ", "-") }));
      await settled(queue, job.id);
      expect(tries, name).toBe(2);
    }
  });
});

describe("FilmQueue.list", () => {
  it("lists newest first", async () => {
    const { queue } = await setup();
    const jobs = ["one", "two", "three"].map((shot) => queue.enqueue(request({ shot })));
    await settled(queue, ...jobs.map((j) => j.id));
    expect(queue.list().map((j) => j.shot)).toEqual(["three", "two", "one"]);
  });

  it("returns copies, so a caller can't change a job", async () => {
    const { queue } = await setup();
    const job = queue.enqueue(request({ shot: "one" }));
    queue.list()[0]!.state = "failed";
    job.attempts = 9;
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "done", attempts: 0 });
  });

  it("keeps the 50 jobs that ended last, and every job that hasn't ended", async () => {
    const { queue, fake } = await setup();
    const ids = Array.from({ length: 55 }, (_, i) => queue.enqueue(request({ shot: `s-${i}` })).id);
    await settled(queue, ...ids);
    const kept = queue.list().map((j) => j.shot);
    expect(kept).toHaveLength(50);
    expect(kept[0]).toBe("s-54");
    expect(kept.at(-1)).toBe("s-5");

    const hold = gate<FilmOutcome>();
    fake.filmAnswer = () => hold.opened;
    const live = queue.enqueue(request({ shot: "live" }));
    queue.enqueue(request({ shot: "waiting" }));
    await until(() => expect(stateOf(queue, live.id)).toBe("filming"));
    expect(queue.list().map((j) => j.shot).slice(0, 2)).toEqual(["waiting", "live"]);
    expect(queue.list()).toHaveLength(52);
    hold.release(shotOutcome("x"));
    await until(() => expect(queue.list()).toHaveLength(50));
  });
});

describe("FilmQueue.view", () => {
  it("lists both lanes, the running job first, and ended jobs newest first", async () => {
    const { queue, fake } = await setup();
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = (r) => (path.basename(r.folder) === "first" ? hold.opened : shotOutcome(r.folder));
    const [first, second, third] = ["first", "second", "third"].map((shot) => queue.enqueue(request({ shot })));
    await until(() => expect(stateOf(queue, first!.id)).toBe("filming"));

    const view = queue.view();
    expect(view.lanes.films.map((j) => j.shot)).toEqual(["first", "second", "third"]);
    expect(view.lanes.films[0]?.state).toBe("filming");
    expect(view.lanes.renders).toEqual([]);
    expect(view.ended).toEqual([]);

    hold.release(shotOutcome("x"));
    await settled(queue, first!.id, second!.id, third!.id);
    expect(queue.view().lanes.films).toEqual([]);
    expect(queue.view().ended.map((j) => j.shot)).toEqual(["third", "second", "first"]);
  });

  it("lists the job that ended last first, even when it was asked for first", async () => {
    const { queue, fake } = await setup({ retryMs: 5 });
    let refused = false;
    fake.filmAnswer = (r) => (path.basename(r.folder) === "one" && !refused ? ((refused = true), refusal) : shotOutcome(r.folder));
    const jobs = ["one", "two"].map((shot) => queue.enqueue(request({ shot })));
    await settled(queue, ...jobs.map((j) => j.id));
    // "one" was asked for first, but after its refusal and retry it ended after "two".
    expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["one", "two", "one"]);
    expect(queue.view().ended.map((j) => j.shot)).toEqual(["one", "two"]);
  });

  /** What the films lane held each time the queue announced a job. */
  const hearLane = (queue: FilmQueue) => {
    const heard: string[][] = [];
    const push = state.events.push.bind(state.events);
    state.events.push = (...jobs: Job[]) => (heard.push(queue.view().lanes.films.map((j) => `${j.shot}:${j.state}`)), push(...jobs));
    return heard;
  };

  it("lists a refused job once while it waits to retry", async () => {
    const { queue, fake } = await setup({ retryMs: 60_000 });
    const heard = hearLane(queue);
    fake.filmAnswer = () => refusal;
    queue.enqueue(request({ shot: "one" }));
    await until(() => expect(queue.list()[0]).toMatchObject({ state: "queued", attempts: 1 }));

    expect(queue.view().lanes.films).toMatchObject([{ shot: "one", state: "queued", attempts: 1 }]);
    // The announcement of its return already found it in the queue only, not running as well.
    expect(heard.at(-1)).toEqual(["one:queued"]);
  });

  it("has let go of a job by the time its ending is announced, so the last ending finds the lane empty", async () => {
    const { queue } = await setup();
    const heard = hearLane(queue);
    const push = state.events.push.bind(state.events);
    const endedHeard: string[][] = [];
    state.events.push = (...jobs: Job[]) => (endedHeard.push(queue.view().ended.map((j) => j.shot)), push(...jobs));
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);
    expect(state.events.at(-1)).toMatchObject({ shot: "one", state: "done" });
    expect(heard.at(-1)).toEqual([]);
    // ...and it was already listed as ended.
    expect(endedHeard.at(-1)).toEqual(["one"]);
  });

  it("hands out copies that share nothing with the queue", async () => {
    const { queue, fake } = await setup();
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = () => hold.opened;
    const job = queue.enqueue(request({ shot: "one" }));
    await until(() => expect(stateOf(queue, job.id)).toBe("filming"));
    const before = structuredClone(queue.list());

    queue.list()[0]!.parameters.seconds = 99;
    state.events.at(-1)!.problems.push({ code: "stage_failed", parameter: null, message: "an emitted job's problem" });
    job.commits.homestudio = "changed";
    job.refusals.push({ at: "x", code: "busy", message: null });
    queue.view().lanes.films[0]!.commits.producer = "changed";
    queue.view().ended.length = 0;

    expect(queue.list()).toEqual(before);
    expect(queue.view().lanes.films).toEqual(before);
    hold.release(shotOutcome("x"));
  });
});

describe("FilmQueue.stop", () => {
  it("starts nothing more: not the jobs still queued, nor a refused job's retry", async () => {
    const { queue, fake } = await setup({ retryMs: 30 });
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = () => hold.opened;
    const running = queue.enqueue(request({ shot: "one" }));
    queue.enqueue(request({ shot: "two" }));
    await until(() => expect(stateOf(queue, running.id)).toBe("filming"));

    queue.stop();
    hold.release(refusal); // the film in flight ends; "one" would go back to wait for a retry
    await sleep(120);
    expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["one"]);
    expect(fake.checks).toHaveLength(1);
  });

  it("stops a retry that was already waiting", async () => {
    const { queue, fake } = await setup({ retryMs: 200 });
    fake.filmAnswer = () => refusal;
    const job = queue.enqueue(request({ shot: "one" }));
    await until(() => expect(queue.list()[0]).toMatchObject({ state: "queued", attempts: 1 }));
    queue.stop();
    await sleep(400);
    expect(fake.films).toHaveLength(1);
    expect(stateOf(queue, job.id)).toBe("queued");
  });
});

/** A QueueRecord that keeps what the queue wrote down, as it was handed over. */
function recorder() {
  const saves: Job[][] = [];
  const history: Job[] = [];
  const record: QueueRecord = { saveJobs: (jobs) => void saves.push(jobs as Job[]), ended: (job) => void history.push(job as Job) };
  return { saves, history, record };
}
const lane = (jobs: Job[]) => jobs.map((j) => `${j.shot}:${j.state}`);

describe("FilmQueue on file", () => {
  it("writes down the live jobs in run order on every change, and an ended job once, in its history, never as live", async () => {
    const { saves, history, record } = recorder();
    const { queue, fake, shotsDir } = await setup({ record });
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = (r) => (path.basename(r.folder) === "run" ? hold.opened : shotOutcome(r.folder));
    const running = queue.enqueue(request({ shot: "run" }));
    await until(() => expect(stateOf(queue, running.id)).toBe("filming"));
    const w1 = queue.enqueue(request({ shot: "w1" }));
    const w2 = queue.enqueue(request({ shot: "w2" }));
    expect(lane(saves.at(-1)!)).toEqual(["run:filming", "w1:queued", "w2:queued"]);

    hold.release(shotOutcome(path.join(shotsDir(), "run")));
    await settled(queue, running.id, w1.id, w2.id);

    // One save for every job the queue announced, each the lane as it was then.
    expect(saves).toHaveLength(state.events.length);
    expect(lane(saves[state.events.findIndex((e) => e.shot === "w2")]!)).toEqual(["run:filming", "w1:queued", "w2:queued"]);
    state.events.forEach((job, i) => {
      if (job.endedAt) expect(saves[i]!.map((j) => j.id), `${job.shot}:${job.state}`).not.toContain(job.id);
    });
    expect(history.map((j) => `${j.shot}:${j.state}`)).toEqual(["run:done", "w1:done", "w2:done"]);
    expect(history[0]).toEqual(queue.list().find((j) => j.id === running.id));
    expect(saves.at(-1)).toEqual([]);
  });

  it("takes up what a previous engine left: the queued jobs in their order, and the ended ones as history", async () => {
    const { queue, fake, shotsDir } = await setup();
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = (r) => (path.basename(r.folder) === "qa" ? hold.opened : shotOutcome(r.folder));
    const old = filmJob({ shot: "old", state: "done", endedAt: "2026-10-02T00:00:00.000Z" });
    const [a, b] = [filmJob({ shot: "qa" }), filmJob({ shot: "qb" })];
    queue.start({ jobs: [a, b], ended: [old] });

    expect(queue.view().lanes.films.map((j) => j.shot)).toEqual(["qa", "qb"]);
    expect(queue.view().ended).toEqual([old]);
    await until(() => expect(stateOf(queue, a.id)).toBe("filming"));
    expect(queue.view().ended).toEqual([old]);

    hold.release(shotOutcome(path.join(shotsDir(), "qa")));
    await settled(queue, a.id, b.id);
    expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["qa", "qb"]);
    expect(queue.view().ended.map((j) => j.shot)).toEqual(["qb", "qa", "old"]);
    expect(queue.list().map((j) => j.id)).toEqual([b.id, a.id, old.id]);
  });

  it("checks a job that was checking again first, before the queued ones, with its attempts and refusals as saved", async () => {
    const { queue, fake } = await setup();
    const refusals = [{ at: "2026-10-02T01:01:00.000Z", code: "busy" as const, message: "The Editor is in Play." }];
    const waiting = filmJob({ shot: "waiting" });
    const inFlight = filmJob({ shot: "again", state: "checking", attempts: 1, refusals, startedAt: "2026-10-02T01:02:00.000Z" });
    queue.start({ jobs: [waiting, inFlight], ended: [] });

    // Back at the front, as a job waiting for its next try.
    expect(queue.view().lanes.films[0]).toMatchObject({ shot: "again", state: "queued", progress: null, startedAt: null, attempts: 1, refusals });
    await settled(queue, waiting.id, inFlight.id);
    expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["again", "waiting"]);
    expect(queue.list().find((j) => j.id === inFlight.id)).toMatchObject({ state: "done", attempts: 1, refusals });
  });

  it("leaves out a saved job whose state has ended: it isn't run again, nor listed", async () => {
    const { queue, fake } = await setup();
    const ended = (["done", "failed", "refused"] as const).map((s) => filmJob({ shot: `was-${s}`, state: s, endedAt: "2026-10-02T01:00:00.000Z" }));
    const live = filmJob({ shot: "live" });
    queue.start({ jobs: [...ended, live], ended: [] });

    expect(queue.view().lanes.films.map((j) => j.shot)).toEqual(["live"]);
    await settled(queue, live.id);
    expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["live"]);
    expect(queue.list().map((j) => j.shot)).toEqual(["live"]);
  });

  it("doesn't run again a job saved live whose history line says it ended: the engine stopped between the two writes", async () => {
    const { queue, fake } = await setup();
    const job = filmJob({ shot: "one", state: "filming", filmStarted: true });
    const done = { ...job, state: "done" as const, endedAt: "2026-10-02T01:10:00.000Z" };
    queue.start({ jobs: [job, filmJob({ id: job.id, shot: "one" })], ended: [done] });

    expect(queue.view()).toEqual({ lanes: { films: [], renders: [] }, ended: [done] });
    await sleep(30);
    expect(fake.checks).toEqual([]);
    expect(fake.films).toEqual([]);
  });

  it("runs the job the lane had taken once, first, when the engine stopped while its commit was read", async () => {
    const { saves, record } = recorder();
    const reading = gate<string | null>();
    const { queue: before, fake: first } = await setup({ record, commitOf: () => reading.opened });
    const one = before.enqueue(request({ shot: "one" }));
    const two = before.enqueue(request({ shot: "two" }));
    // The lane has taken "one", though it reads queued until its commit is read.
    expect(lane(before.view().lanes.films)).toEqual(["one:queued", "two:queued"]);
    const left = saves.at(-1)!;
    expect(lane(left)).toEqual(["one:queued", "two:queued"]);
    before.stop();

    const { queue: after, fake: second } = await setup();
    after.start({ jobs: left, ended: [] });
    reading.release("late");
    await settled(after, one.id, two.id);
    expect(second.films.map((f) => path.basename(f.folder))).toEqual(["one", "two"]);
    expect(second.checks).toHaveLength(2);
    expect([first.checks, first.films]).toEqual([[], []]);
  });

  it("ends a restored film done without filming when its folder holds the shot its earlier try made", async () => {
    const { queue, fake, shotsDir } = await setup();
    const folder = path.join(shotsDir(), "landed");
    const job = filmJob({ shot: "landed", state: "filming", filmStarted: true, enqueuedAt: "2026-10-02T01:00:00.000Z" });
    await leaveShot(folder, { filmedAt: "2026-10-02T01:05:00.000Z" });
    queue.start({ jobs: [job], ended: [] });
    await settled(queue, job.id);

    expect(fake.films).toEqual([]);
    expect(fake.checks).toEqual([]);
    expect(queue.list()[0]).toMatchObject({ state: "done", outcome: { state: "done", folder }, commits: { producer: manifest().commit } });
  });

  it("fails a saved job whose producer HomeStudio no longer has, saying so, and runs the rest", async () => {
    const { history, record } = recorder();
    const { queue, fake } = await setup({ record });
    const gone = filmJob({ producer: "gone", shot: "lost" });
    const live = filmJob({ shot: "kept" });
    queue.start({ jobs: [gone, live], ended: [] });

    expect(queue.list().find((j) => j.id === gone.id)).toMatchObject({
      state: "failed",
      problems: [{ code: "stage_failed", parameter: null, message: expect.stringContaining('"gone"') }],
      endedAt: expect.any(String),
    });
    expect(history.map((j) => j.id)).toEqual([gone.id]);
    // A film asked for now isn't tripped up by it.
    const next = queue.enqueue(request({ shot: "next" }));
    await settled(queue, live.id, next.id);
    expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["kept", "next"]);
  });
});

describe("FilmQueue and a film's handle", () => {
  it("saves the job with the handle the producer gave it once started, and clears it when the job ends", async () => {
    const { saves, history, record } = recorder();
    const { queue, fake, shotsDir } = await setup({ record });
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = () => hold.opened;
    const job = queue.enqueue(request({ shot: "one" }));
    await until(() => expect(saves.at(-1)?.[0]).toMatchObject({ state: "filming", handle: "h-1" }));
    // No try starts out with one.
    expect(saves.filter((l) => l[0]?.state === "checking").every((l) => l[0]!.handle === null)).toBe(true);

    hold.release(shotOutcome(path.join(shotsDir(), "one")));
    await settled(queue, job.id);
    expect(history[0]).toMatchObject({ state: "done", handle: null });
    expect(queue.list()[0]!.handle).toBeNull();
  });

  it("writes down that the job is filming before it calls film, so a hard kill after the film starts finds it filming", async () => {
    const flushed = gate();
    const { saves, record } = recorder();
    const { queue, fake } = await setup({ record: { ...record, flush: () => flushed.opened } });
    const job = queue.enqueue(request({ shot: "one" }));
    await until(() => expect(saves.at(-1)?.[0]).toMatchObject({ state: "filming", filmStarted: true }));
    await sleep(20);
    expect(fake.films).toEqual([]);
    flushed.release();
    await settled(queue, job.id);
    expect(fake.films).toHaveLength(1);
  });

  it("has jobs.json on disk saying filming when the film starts, and a restart from it reattaches instead of failing on the folder", async () => {
    const store = new Store(await makeStore());
    const files = new QueueFiles(store, { port: 4710, log: () => undefined });
    const { queue: before, fake: first, shotsDir } = await setup({ record: files });
    let onDisk: Job[] = [];
    const hold = gate<FilmOutcome>();
    first.filmAnswer = async (r) => {
      // What a hard kill now would leave: the film made its folder, and jobs.json is as it is.
      onDisk = (JSON.parse(readFileSync(store.path("queue/jobs.json"), "utf8")) as { jobs: Job[] }).jobs;
      await mkdir(r.folder, { recursive: true });
      return hold.opened;
    };
    const job = before.enqueue(request({ shot: "one" }));
    await until(() => expect(first.films).toHaveLength(1));
    before.stop();
    await files.release();
    expect(onDisk).toMatchObject([{ id: job.id, state: "filming", filmStarted: true }]);

    const { queue: after, fake: second } = await setup();
    after.start({ jobs: onDisk, ended: [] });
    await settled(after, job.id);
    expect(after.list()[0]).toMatchObject({ state: "done", attempts: 0 });
    expect(second.films.map((f) => f.folder)).toEqual([path.join(shotsDir(), "one")]);
    hold.release(refusal);
  });
});

describe("FilmQueue reattaching a film after a restart", () => {
  const startedAt = "2026-10-02T01:02:00.000Z";
  const filming = (over: Partial<Job> = {}) =>
    filmJob({ shot: "running", state: "filming", filmStarted: true, attempts: 1, refusals: [{ at: "2026-10-02T01:01:00.000Z", code: "busy", message: null }], startedAt, ...over });

  it("follows a film saved as filming by its handle, keeping it filming, and runs the jobs behind it only once it ends", async () => {
    const { queue, fake, shotsDir } = await setup();
    const hold = gate<FilmOutcome>();
    fake.resumeAnswer = (_, onProgress) => {
      onProgress?.({ phase: "filming", frames: { done: 4, total: 9 } });
      return hold.opened;
    };
    const job = filming({ handle: "h-7" });
    const behind = filmJob({ shot: "behind" });
    queue.start({ jobs: [job, behind], ended: [] });

    const folder = path.join(shotsDir(), "running");
    await until(() => expect(fake.resumes).toHaveLength(1));
    expect(fake.resumes[0]).toEqual({ handle: "h-7", request: { recipe: job.recipe, parameters: job.parameters, folder }, notBefore: startedAt });
    expect(queue.view().lanes.films.map((j) => `${j.shot}:${j.state}`)).toEqual(["running:filming", "behind:queued"]);
    expect(queue.view().lanes.films[0]).toMatchObject({ id: job.id, attempts: 1, progress: { phase: "filming", frames: { done: 4, total: 9 } } });
    await sleep(20);
    expect([fake.checks, fake.films]).toEqual([[], []]);

    const landed = shotOutcome(folder);
    hold.release(landed);
    await settled(queue, job.id, behind.id);
    expect(queue.list().find((j) => j.id === job.id)).toMatchObject({ state: "done", outcome: landed, attempts: 1, handle: null });
    expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["behind"]);
    expect(state.overlap.peak).toBe(1);
  });

  it("ends a film saved as filming without a handle done when its folder holds a shot filmed since it started", async () => {
    const { queue, fake, shotsDir } = await setup();
    const folder = path.join(shotsDir(), "running");
    await leaveShot(folder, { filmedAt: "2026-10-02T01:05:00.000Z" });
    const job = filming();
    queue.start({ jobs: [job], ended: [] });
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "done", outcome: { state: "done", folder }, attempts: 1 });
    expect([fake.checks, fake.films, fake.resumes]).toEqual([[], [], []]);
  });

  it("queues a film saved as filming without a handle again first, at no cost, when its folder holds no shot from it", async () => {
    const { queue, fake, shotsDir } = await setup();
    // A shot from before it started isn't its.
    await leaveShot(path.join(shotsDir(), "running"), { filmedAt: "2026-10-02T00:30:00.000Z" });
    const check = gate<CheckResponse>();
    fake.checkAnswer = () => check.opened;
    const job = filming();
    const behind = filmJob({ shot: "behind" });
    queue.start({ jobs: [job, behind], ended: [] });

    await until(() => expect(fake.checks).toHaveLength(1));
    expect(queue.view().lanes.films.map((j) => `${j.shot}:${j.state}`)).toEqual(["running:checking", "behind:queued"]);
    expect(fake.resumes).toEqual([]);
    check.release({ ok: true, problems: [] });
    await settled(queue, job.id, behind.id);
    expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["running", "behind"]);
    expect(queue.list().find((j) => j.id === job.id)).toMatchObject({ state: "done", attempts: 1, refusals: job.refusals });
  });

  it("queues it again first, without spending an attempt or a refusal, when the resume is refused: the Editor dropped it and no shot landed", async () => {
    const { saves, record } = recorder();
    const { queue, fake } = await setup({ record, maxAttempts: 2 });
    fake.resumeAnswer = () => ({ state: "refused", code: "busy", message: "The Editor no longer has job h-7." });
    const check = gate<CheckResponse>();
    fake.checkAnswer = () => check.opened;
    const job = filming({ handle: "h-7" });
    const behind = filmJob({ shot: "behind" });
    queue.start({ jobs: [job, behind], ended: [] });

    await until(() => expect(fake.checks).toHaveLength(1));
    const queuedAgain = saves.find((l) => l[0]?.id === job.id && l[0].state === "queued")!;
    expect(queuedAgain.map((j) => j.shot)).toEqual(["running", "behind"]);
    expect(queuedAgain[0]).toMatchObject({ attempts: 1, refusals: job.refusals, progress: null, startedAt: null, handle: null });
    expect(queue.view().lanes.films.map((j) => j.id)).toEqual([job.id, behind.id]);

    check.release({ ok: true, problems: [] });
    await settled(queue, job.id, behind.id);
    // With maxAttempts 2 a spent attempt would have left no room for this try.
    expect(queue.list().find((j) => j.id === job.id)).toMatchObject({ state: "done", attempts: 1, refusals: job.refusals });
    expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["running", "behind"]);
  });

  it("falls back to the folder, then to the queue, for a producer that can't resume", async () => {
    for (const landed of [true, false]) {
      const { queue, fake, shotsDir } = await setup();
      (fake as { resume?: unknown }).resume = undefined;
      const shot = landed ? "landed" : "lost";
      const folder = path.join(shotsDir(), shot);
      if (landed) await leaveShot(folder, { filmedAt: "2026-10-02T01:05:00.000Z" });
      const job = filming({ shot, handle: "h-7" });
      queue.start({ jobs: [job], ended: [] });
      await settled(queue, job.id);
      expect(queue.list()[0], String(landed)).toMatchObject({ state: "done", attempts: 1, outcome: { state: "done", folder } });
      expect(fake.films, String(landed)).toHaveLength(landed ? 0 : 1);
    }
  });

  it("stops the old copy by its handle before queueing a film again, for a producer that can't resume", async () => {
    const { queue, fake } = await setup();
    (fake as { resume?: unknown }).resume = undefined;
    const job = filming({ shot: "twice", handle: "h-7" });
    queue.start({ jobs: [job], ended: [] });
    await settled(queue, job.id);
    expect(fake.cancels[0]).toBe("h-7");
  });

  it("fails a reattached film whose resume threw something other than an unavailable producer", async () => {
    const { queue, fake } = await setup();
    fake.resumeAnswer = () => {
      throw new Error("the adapter broke");
    };
    const job = filming({ handle: "h-7" });
    queue.start({ jobs: [job], ended: [] });
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "failed", problems: [{ code: "stage_failed", message: "the adapter broke" }] });
  });

  it("ends a take that landed before the engine stopped done with its shots, found beside its folder, rather than filming it again", async () => {
    for (const shot of ["demo", "exp/a"]) {
      const { queue, fake, shotsDir } = await setup();
      (fake as { resume?: unknown }).resume = undefined;
      const folder = path.join(shotsDir(), ...shot.split("/"));
      const name = path.basename(folder);
      const take = { take: name, filmedAt: "2026-10-02T01:05:00.000Z" };
      // The take never makes its own folder: each clip's shot lands beside it, as <folder>-<clip>.
      await leaveShot(`${folder}-pick-and-play`, { ...take, clip: { name: "pick-and-play", title: "Pick and play" } });
      await leaveShot(`${folder}-again`, { ...take, clip: { name: "again", title: "Again" } });
      // Not its: another take's shot, and one of an earlier run of the same take's name.
      await leaveShot(`${folder}-other`, { take: `${name}-x`, filmedAt: "2026-10-02T01:05:00.000Z" });
      await leaveShot(`${folder}-old`, { take: name, filmedAt: "2026-10-01T00:00:00.000Z" });

      const job = filming({ shot });
      queue.start({ jobs: [job], ended: [] });
      await settled(queue, job.id);

      expect(fake.films, shot).toEqual([]);
      const done = queue.list()[0]!;
      expect(done.state, shot).toBe("done");
      const outcome = done.outcome as FilmOutcome & { state: "done" };
      expect(outcome.shots?.map((s) => path.basename(s.folder)).sort(), shot).toEqual([`${name}-again`, `${name}-pick-and-play`]);
      expect([outcome.folder, outcome.manifest], shot).toEqual([outcome.shots![0]!.folder, outcome.shots![0]!.manifest]);
    }
  });
});

const base = (job: { shot: string }) => job.shot;
const films = (fake: { films: FilmRequest[] }) => fake.films.map((f) => path.basename(f.folder));
const failedStage: FilmOutcome = { state: "failed", code: "stage_failed", problems: [], message: "The film was cancelled." };
const catchError = (call: () => unknown): unknown => {
  try {
    call();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe("FilmQueue.cancel a job that waits", () => {
  it("ends it cancelled without checking or filming it, writes its history line, and runs the job behind it; a restart never runs it again", async () => {
    const { saves, history, record } = recorder();
    const { queue, fake, shotsDir } = await setup({ record });
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = (r) => (path.basename(r.folder) === "run" ? hold.opened : shotOutcome(r.folder));
    const running = queue.enqueue(request({ shot: "run" }));
    await until(() => expect(stateOf(queue, running.id)).toBe("filming"));
    const middle = queue.enqueue(request({ shot: "middle" }));
    const last = queue.enqueue(request({ shot: "last" }));

    const answered = queue.cancel(middle.id);
    expect(answered).toMatchObject({ id: middle.id, state: "cancelled", cancelling: false, handle: null, endedAt: expect.any(String) });
    expect(history.map((j) => `${j.shot}:${j.state}`)).toEqual(["middle:cancelled"]);
    expect(lane(saves.at(-1)!)).toEqual(["run:filming", "last:queued"]);
    expect(queue.view().ended.map(base)).toEqual(["middle"]);
    expect(state.events.at(-1)).toMatchObject({ id: middle.id, state: "cancelled" });

    hold.release(shotOutcome(path.join(shotsDir(), "run")));
    await settled(queue, running.id, last.id);
    expect(films(fake)).toEqual(["run", "last"]);
    expect(fake.checks.map((c) => c.recipe)).toHaveLength(2);
    expect(stateOf(queue, middle.id)).toBe("cancelled");
  });

  it("clears the timer of a job waiting for a retry, so it never runs again", async () => {
    const { queue, fake } = await setup({ retryMs: 20 });
    fake.filmAnswer = () => refusal;
    const job = queue.enqueue(request({ shot: "one" }));
    await until(() => expect(queue.list()[0]).toMatchObject({ state: "queued", attempts: 1 }));
    expect(queue.cancel(job.id)).toMatchObject({ state: "cancelled" });
    await sleep(80);
    expect(films(fake)).toEqual(["one"]);
    expect(queue.view().lanes.films).toEqual([]);
  });
});

describe("FilmQueue.cancel a job that runs", () => {
  it("while it checks: sets cancelling, and when check answers ends it cancelled without filming it", async () => {
    const { queue, fake } = await setup();
    const check = gate<CheckResponse>();
    fake.checkAnswer = () => check.opened;
    const job = queue.enqueue(request({ shot: "one" }));
    await until(() => expect(stateOf(queue, job.id)).toBe("checking"));

    expect(queue.cancel(job.id)).toMatchObject({ state: "checking", cancelling: true });
    expect(state.events.at(-1)).toMatchObject({ id: job.id, cancelling: true });
    expect(queue.cancel(job.id)).toMatchObject({ cancelling: true });
    check.release({ ok: true, problems: [] });
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "cancelled", cancelling: false });
    expect(fake.films).toEqual([]);
  });

  it("while it films: asks the producer to cancel by its handle, once, and ends cancelled with the outcome the film answered", async () => {
    const { queue, fake } = await setup();
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = () => hold.opened;
    const job = queue.enqueue(request({ shot: "one" }));
    await until(() => expect(queue.list()[0]).toMatchObject({ state: "filming", handle: "h-1" }));

    expect(queue.cancel(job.id)).toMatchObject({ state: "filming", cancelling: true });
    queue.cancel(job.id);
    expect(fake.cancels).toEqual(["h-1"]);
    hold.release(failedStage);
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "cancelled", cancelling: false, outcome: failedStage, handle: null });
  });

  it("keeps the shot that landed before the cancel took effect: the job ends done", async () => {
    const { queue, fake, shotsDir } = await setup();
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = () => hold.opened;
    const job = queue.enqueue(request({ shot: "one" }));
    await until(() => expect(stateOf(queue, job.id)).toBe("filming"));
    queue.cancel(job.id);
    const landed = shotOutcome(path.join(shotsDir(), "one"));
    hold.release(landed);
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "done", cancelling: false, outcome: landed });
  });

  it("ends cancelled when the producer is unavailable while cancelling, instead of waiting to retry", async () => {
    const { queue, fake } = await setup();
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = () => hold.opened;
    const job = queue.enqueue(request({ shot: "one" }));
    await until(() => expect(stateOf(queue, job.id)).toBe("filming"));
    queue.cancel(job.id);
    hold.release(refusal);
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "cancelled", attempts: 0 });
  });

  it("before the producer gave a handle: asks it to cancel as soon as onStarted fires", async () => {
    const { queue, fake } = await setup();
    const started = gate();
    const hold = gate<FilmOutcome>();
    fake.film = async (r, _progress, hooks) => {
      fake.films.push(r);
      await started.opened;
      hooks?.onStarted?.("h-9");
      return hold.opened;
    };
    const job = queue.enqueue(request({ shot: "one" }));
    await until(() => expect(fake.films).toHaveLength(1));
    expect(queue.list()[0]).toMatchObject({ state: "filming", handle: null });

    queue.cancel(job.id);
    expect(fake.cancels).toEqual([]);
    started.release();
    await until(() => expect(fake.cancels).toEqual(["h-9"]));
    hold.release(failedStage);
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "cancelled" });
  });

  it("answers 409 and changes nothing for a filming job of a producer that can't cancel", async () => {
    const { queue, fake } = await setup();
    (fake as { cancel?: unknown }).cancel = undefined;
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = () => hold.opened;
    const job = queue.enqueue(request({ shot: "one" }));
    await until(() => expect(stateOf(queue, job.id)).toBe("filming"));
    const before = state.events.length;

    expect(catchError(() => queue.cancel(job.id))).toMatchObject({ name: "FilmRequestError", status: 409 });
    expect(state.events).toHaveLength(before);
    expect(queue.list()[0]).toMatchObject({ state: "filming", cancelling: false });
    hold.release(shotOutcome(path.join(state.shots, "a", "one")));
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "done" });
  });

  it("answers 409 for an ended job and 404 for an unknown id", async () => {
    const { queue } = await setup();
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);
    expect(catchError(() => queue.cancel(job.id))).toMatchObject({ status: 409 });
    expect(catchError(() => queue.cancel("nope"))).toBeInstanceOf(FilmRequestError);
    expect(catchError(() => queue.cancel("nope"))).toMatchObject({ status: 404 });
  });
});

describe("FilmQueue.runNext", () => {
  it("makes the third of three waiting jobs the next to run", async () => {
    const { queue, fake } = await setup();
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = (r) => (path.basename(r.folder) === "four" ? hold.opened : shotOutcome(r.folder));
    const four = queue.enqueue(request({ shot: "four" }));
    await until(() => expect(stateOf(queue, four.id)).toBe("filming"));
    const ids = ["one", "two", "three"].map((shot) => queue.enqueue(request({ shot })).id);

    expect(queue.runNext(ids[2]!)).toMatchObject({ id: ids[2], state: "queued" });
    expect(queue.view().lanes.films.map(base)).toEqual(["four", "three", "one", "two"]);
    hold.release(shotOutcome(path.join(state.shots, "a", "four")));
    await settled(queue, four.id, ...ids);
    expect(films(fake)).toEqual(["four", "three", "one", "two"]);
  });

  it("runs a job waiting for a retry at once when the lane frees, without waiting out the retry", async () => {
    const { queue, fake } = await setup({ retryMs: 60_000 });
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = (r) => (path.basename(r.folder) === "refused" ? refusal : path.basename(r.folder) === "run" ? hold.opened : shotOutcome(r.folder));
    const refused = queue.enqueue(request({ shot: "refused" }));
    await until(() => expect(queue.list()[0]).toMatchObject({ state: "queued", attempts: 1 }));
    const running = queue.enqueue(request({ shot: "run" }));
    await until(() => expect(stateOf(queue, running.id)).toBe("filming"));

    fake.filmAnswer = (r) => (path.basename(r.folder) === "run" ? hold.opened : shotOutcome(r.folder));
    queue.runNext(refused.id);
    expect(films(fake)).toEqual(["refused", "run"]);
    hold.release(shotOutcome(path.join(state.shots, "a", "run")));
    await settled(queue, refused.id, running.id);
    expect(queue.list().find((j) => j.id === refused.id)).toMatchObject({ state: "done", attempts: 1 });
  });

  it("answers 409 for a running or ended job and 404 for an unknown id", async () => {
    const { queue, fake } = await setup();
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = () => hold.opened;
    const job = queue.enqueue(request({ shot: "one" }));
    await until(() => expect(stateOf(queue, job.id)).toBe("filming"));
    expect(catchError(() => queue.runNext(job.id))).toMatchObject({ status: 409 });
    expect(catchError(() => queue.runNext("nope"))).toMatchObject({ status: 404 });
    hold.release(shotOutcome(path.join(state.shots, "a", "one")));
    await settled(queue, job.id);
    expect(catchError(() => queue.runNext(job.id))).toMatchObject({ status: 409 });
  });
});

describe("FilmQueue when a listener pumps the queue as it hears a job", () => {
  /** A listener that takes the next job the moment the queue announces anything, as a later subscriber might. */
  const pumpsOnEveryEvent = (queue: FilmQueue) => {
    const push = state.events.push.bind(state.events);
    state.events.push = (...jobs: Job[]) => {
      const length = push(...jobs);
      (queue as unknown as { pump(): void }).pump();
      return length;
    };
  };

  it("never runs two jobs at once when a reattached film is queued again", async () => {
    const { queue, fake } = await setup();
    pumpsOnEveryEvent(queue);
    fake.resumeAnswer = () => ({ state: "refused", code: "busy", message: "The Editor no longer has job h-7." });
    const check = gate<CheckResponse>();
    fake.checkAnswer = () => check.opened;
    const job = filmJob({ shot: "running", state: "filming", filmStarted: true, startedAt: "2026-10-02T01:02:00.000Z", handle: "h-7" });
    const behind = filmJob({ shot: "behind" });
    queue.start({ jobs: [job, behind], ended: [] });

    await until(() => expect(fake.checks).toHaveLength(1));
    await sleep(20);
    expect(fake.checks).toHaveLength(1);
    expect(state.overlap.peak).toBe(1);
    expect(queue.view().lanes.films.map((j) => `${j.shot}:${j.state}`)).toEqual(["running:checking", "behind:queued"]);
    check.release({ ok: true, problems: [] });
    await settled(queue, job.id, behind.id);
    expect(films(fake)).toEqual(["running", "behind"]);
    expect(state.overlap.peak).toBe(1);
  });

  it("never runs two jobs at once when run next takes a refused job again from inside its own announcement", async () => {
    const { queue, fake } = await setup({ retryMs: 60_000 });
    const check = gate<CheckResponse>();
    let refusedOnce = false;
    fake.filmAnswer = (r) => {
      if (path.basename(r.folder) !== "again" || refusedOnce) return shotOutcome(r.folder);
      refusedOnce = true;
      fake.checkAnswer = () => check.opened;
      return refusal;
    };
    const job = queue.enqueue(request({ shot: "again" }));
    const behind = queue.enqueue(request({ shot: "behind" }));
    let asked = false;
    const push = state.events.push.bind(state.events);
    state.events.push = (...jobs: Job[]) => {
      const length = push(...jobs);
      if (!asked && jobs[0]?.id === job.id && jobs[0].state === "queued" && jobs[0].attempts === 1) {
        asked = true;
        queue.runNext(job.id);
      }
      return length;
    };

    // Its first check, then its second, which waits at the gate and holds the lane: a third could only start beside it.
    await until(() => expect(fake.checks).toHaveLength(2));
    await sleep(20);
    expect(fake.checks).toHaveLength(2);
    expect(state.overlap.peak).toBe(1);
    expect(queue.view().lanes.films.map((j) => `${j.shot}:${j.state}`)).toEqual(["again:checking", "behind:queued"]);
    check.release({ ok: true, problems: [] });
    await settled(queue, job.id, behind.id);
    expect(state.overlap.peak).toBe(1);
  });
});

describe("FilmQueue.cancel a film that was reattached", () => {
  const startedAt = "2026-10-02T01:02:00.000Z";
  const filming = (over: Partial<Job> = {}) => filmJob({ shot: "running", state: "filming", filmStarted: true, startedAt, handle: "h-7", ...over });

  it("asks the producer to cancel it by its handle, and ends it cancelled when the film answers failed", async () => {
    const { queue, fake } = await setup();
    const hold = gate<FilmOutcome>();
    fake.resumeAnswer = () => hold.opened;
    const job = filming();
    queue.start({ jobs: [job], ended: [] });
    await until(() => expect(fake.resumes).toHaveLength(1));

    queue.cancel(job.id);
    expect(fake.cancels).toEqual(["h-7"]);
    hold.release(failedStage);
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "cancelled", outcome: failedStage });
  });

  it("ends cancelled, and not queued again, when the Editor had dropped it and nothing landed", async () => {
    const { queue, fake } = await setup();
    const hold = gate<FilmOutcome>();
    fake.resumeAnswer = () => hold.opened;
    const job = filming();
    queue.start({ jobs: [job], ended: [] });
    await until(() => expect(fake.resumes).toHaveLength(1));
    queue.cancel(job.id);
    hold.release({ state: "refused", code: "busy", message: "The Editor no longer has job h-7." });
    await settled(queue, job.id);
    expect(queue.list()[0]).toMatchObject({ state: "cancelled", attempts: 0 });
    expect([fake.checks, fake.films]).toEqual([[], []]);
  });

  it("asks again for a cancel the last engine saved but may not have sent", async () => {
    const { queue, fake } = await setup();
    fake.resumeAnswer = () => failedStage;
    const job = filming({ cancelling: true });
    queue.start({ jobs: [job], ended: [] });
    await settled(queue, job.id);
    expect(fake.cancels).toEqual(["h-7"]);
    expect(queue.list()[0]).toMatchObject({ state: "cancelled" });
  });
});

describe("FilmQueue on hold", () => {
  const halted: FilmOutcome = { state: "refused", code: "halted", message: "Filming halted: the scene's camera is missing." };

  it("leaves a held producer's jobs waiting in place while another producer's films run, and runs them on wake once the hold is off", async () => {
    const held = new Set(["a"]);
    const { queue, fakes } = await setup({ held: (p) => held.has(p) }, ["a", "b"]);
    const one = queue.enqueue(request({ shot: "one" }));
    const two = queue.enqueue(request({ producer: "b", shot: "two" }));
    await settled(queue, two.id);
    expect(stateOf(queue, one.id)).toBe("queued");
    expect([fakes.a!.checks, fakes.b!.films.map((f) => path.basename(f.folder))]).toEqual([[], ["two"]]);

    held.delete("a");
    queue.wake();
    await settled(queue, one.id);
    expect(queue.list().find((j) => j.id === one.id)).toMatchObject({ state: "done", attempts: 0 });
  });

  it("puts the producer on hold when its Editor answers halted, and the job waits first in line without spending an attempt", async () => {
    const held = new Set<string>();
    const halts: [string, string | null][] = [];
    const { queue, fake } = await setup({ retryMs: 5, held: (p) => held.has(p), halt: (p, detail) => (held.add(p), halts.push([p, detail])) });
    fake.filmAnswer = (r) => (path.basename(r.folder) === "one" && halts.length === 0 ? halted : shotOutcome(r.folder));
    const one = queue.enqueue(request({ shot: "one" }));
    const two = queue.enqueue(request({ shot: "two" }));

    await until(() => expect(halts).toEqual([["a", halted.message]]));
    await sleep(40); // well past retryMs: a halt isn't retried on a timer
    expect(films(fake)).toEqual(["one"]);
    expect(queue.view().lanes.films.map((j) => `${j.shot}:${j.state}:${j.attempts}`)).toEqual(["one:queued:0", "two:queued:0"]);
    expect(queue.list().find((j) => j.id === one.id)).toMatchObject({ refusals: [], outcome: halted });

    held.clear();
    queue.wake();
    await settled(queue, one.id, two.id);
    expect(films(fake)).toEqual(["one", "one", "two"]);
  });

  it("names the job its producer runs now, for the workers row", async () => {
    const { queue, fake } = await setup({}, ["a", "b"]);
    const hold = gate<FilmOutcome>();
    fake.filmAnswer = () => hold.opened;
    const job = queue.enqueue(request({ shot: "one" }));
    await until(() => expect(stateOf(queue, job.id)).toBe("filming"));
    expect([queue.running("a")?.id, queue.running("b")]).toEqual([job.id, null]);
    hold.release(shotOutcome(path.join(state.shots, "a", "one")));
    await settled(queue, job.id);
    expect(queue.running("a")).toBeNull();
  });
});
