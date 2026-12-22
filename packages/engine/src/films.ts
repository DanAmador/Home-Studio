import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { scratchRoot } from "./scratch";
import path from "node:path";
import type { FilmJob, FilmJobRequest, Job, ScheduleStatus } from "@homestudio/contract/api";
import type { FilmDone, FilmOutcome, Problem, Producer } from "@homestudio/contract";
import type { ResolvedProducer } from "./config";
import { ProducerUnavailable } from "./errors";
import { SHOT_SEGMENT } from "./experiments";
import { headCommit } from "./git";
import { landedFilm } from "./shots";
import { skipRefusedSettings } from "./skip-settings";

/** How many times a film leaves out what check refused and asks again before it gives up. */
const SKIP_ROUNDS = 4;

/** Where the queue writes down what it holds. The engine's is QueueFiles; a queue without one keeps it in memory. */
export interface QueueRecord {
  /** Every live job, in the order the queue runs them, after every change. */
  saveJobs(jobs: Job[]): void;
  /** A job that ended, once. */
  ended(job: Job): void;
  /** Resolves once everything handed over so far is written down. Without it, nothing is waited for. */
  flush?(): Promise<void>;
}

/** What a previous engine left: its live jobs in run order, and the last jobs that ended, oldest first. */
export interface SavedQueue {
  jobs: Job[];
  ended: Job[];
}

const IN_MEMORY: QueueRecord = { saveJobs: () => undefined, ended: () => undefined };

export interface FilmQueueOptions {
  /** How long a refused job waits before its next try. */
  retryMs?: number;
  /** How many refusals end a job as `refused`; 1 means a refusal isn't retried. `halted` and `filming` cost none. */
  maxAttempts?: number;
  now?: () => Date;
  /** The commit checked out in a producer's folder; tests give a fake. */
  commitOf?: (dir: string) => Promise<string | null>;
  record?: QueueRecord;
  /** Whether a producer is on hold: its waiting jobs aren't taken. Without it, nothing is ever held. */
  held?: (producer: string) => boolean;
  /** Puts a producer on hold because its Editor answered `halted`, with what it said. */
  halt?: (producer: string, detail: string | null) => void;
  /** Where a dry film (verify) runs, never a shots folder: its failure.png lands there. A folder in the system's temp by default. */
  verifyFolder?: (job: FilmJob) => string;
  /** Each schedule action's status from a run that ended, for the job to keep; null when it can't be told. Without it, jobs keep none. */
  statusesOf?: (job: FilmJob, outcome: FilmOutcome) => Promise<ScheduleStatus[] | null>;
  /**
   * A shot's own check as it lands, before the film is done: why it fails, or null. A scene is linted so
   * (`sceneLanded`), and an error fails the film with the lint's words. Without it, every shot that lands passes.
   */
  landed?: (folders: string[]) => Promise<string | null>;
}

/** The request can't be queued: `400` a bad shot name, `404` no such producer or job, `409` the shot's folder is taken, or the job can't be cancelled or moved as it is. */
export class FilmRequestError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "FilmRequestError";
  }
}

/** How many ended jobs the queue keeps, and a restart reads back from history. */
export const KEPT_ENDED = 50;
const ENDED: ReadonlySet<string> = new Set(["done", "refused", "failed", "cancelled"]);
const isEnded = (job: FilmJob): boolean => ENDED.has(job.state);

/** What `change`, `retry` and `end` may set on a job; a later kind of job widens it. */
type JobPatch = Partial<FilmJob>;

/** Deep, so a caller's copy shares nothing with the queue's job. */
const copy = <T>(job: T): T => structuredClone(job);

/** The worker that films a producer's jobs: its live Editor. */
export const workerOf = (producer: string) => `${producer}/live-editor`;

const pad = (n: number) => String(n).padStart(2, "0");
/** `20261002-031500`, in local time. */
const stamp = (d: Date) =>
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

const stageFailed = (message: string): Problem => ({ code: "stage_failed", parameter: null, message });

/**
 * One worker, one job at a time across every producer: the live Editor can film one shot at a
 * time. Its record writes down the live jobs on every change and each job that ended, so a restart
 * takes the queue up again (`start`). It names each shot's folder under the producer's shots
 * folder, so the shot browser finds it in place.
 *
 * A producer's `film` may not be atomic between its status check and its start (the Unity adapter's isn't), and its folder
 * rescue takes a complete shot it finds for the one it filmed, so the queue is what keeps them
 * safe: it never runs two films at once, and never hands a film's first try a folder that already
 * exists. A retry whose earlier try reached the film reuses its own folder, and ends `done` at once
 * if that folder holds a shot filmed since the job was queued: the film it was refused for went on
 * and landed. One whose tries were all refused before the film checks the folder again. A take
 * never makes the folder: its shots land beside it, so those are what it looks for (`landedFilm`).
 *
 * A film keeps the producer's handle for it while it runs, so a restart reattaches to it (`start`).
 */
export class FilmQueue {
  private readonly retryMs: number;
  private readonly maxAttempts: number;
  private readonly now: () => Date;
  private readonly commitOf: (dir: string) => Promise<string | null>;
  private readonly record: QueueRecord;
  private readonly held: (producer: string) => boolean;
  private readonly halt: (producer: string, detail: string | null) => void;
  private readonly verifyFolder: (job: FilmJob) => string;
  private readonly statusesOf: ((job: FilmJob, outcome: FilmOutcome) => Promise<ScheduleStatus[] | null>) | null;
  private readonly landed: ((folders: string[]) => Promise<string | null>) | null;
  /** Every job kept, in the order they were enqueued. */
  private readonly jobs: FilmJob[] = [];
  /** The jobs waiting for the worker, next first. A refused job goes to the back. */
  private readonly waiting: FilmJob[] = [];
  /** A refused job's retry timer: it stays in `waiting` but isn't taken until it fires. */
  private readonly retries = new Map<string, NodeJS.Timeout>();
  /** The ids of the jobs that ended, oldest first. */
  private readonly ended: string[] = [];
  /** The job the lane is running. */
  private current: FilmJob | null = null;
  /**
   * The turn the lane is on: each take of a job gets a new one. A job's run lets go of the lane in
   * its `finally` only if its turn is still the lane's, because a listener that pumps when it hears
   * the job go back to the queue may already have taken it again.
   */
  private turn: symbol | null = null;
  private stopped = false;

  constructor(
    private readonly producers: Map<string, { producer: ResolvedProducer; adapter: Producer }>,
    private readonly emit: (job: FilmJob) => void,
    options: FilmQueueOptions = {},
  ) {
    this.retryMs = options.retryMs ?? 30_000;
    this.maxAttempts = options.maxAttempts ?? 20;
    this.now = options.now ?? (() => new Date());
    this.commitOf = options.commitOf ?? headCommit;
    this.record = options.record ?? IN_MEMORY;
    this.held = options.held ?? (() => false);
    this.halt = options.halt ?? (() => undefined);
    this.verifyFolder = options.verifyFolder ?? ((job) => path.join(scratchRoot(), "verify", job.id));
    this.statusesOf = options.statusesOf ?? null;
    this.landed = options.landed ?? null;
  }

  /**
   * Takes up what a previous engine left, once, before the first enqueue: its ended jobs as history,
   * and its live jobs in the order they ran. The film it was running is reattached (`reattach`) and
   * holds the lane until it settles; a job it was checking, or still reading its commit for as
   * `queued`, goes first again.
   */
  start(saved: SavedQueue): void {
    const isFilm = (job: Job): job is FilmJob => job.kind === "film";
    for (const job of saved.ended.filter(isFilm)) this.remember(copy(job));
    const resumed: FilmJob[] = [];
    const orphans: FilmJob[] = [];
    let running: FilmJob | null = null;
    const cancelled: FilmJob[] = [];
    for (const job of saved.jobs.filter(isFilm).map(copy)) {
      // Only live jobs come back, each once. A job saved in an ended state already has its history
      // line; so does one saved live whose ending was written down before its jobs.json was.
      if (isEnded(job) || this.find(job.id) || resumed.some((j) => j.id === job.id) || running?.id === job.id) continue;
      if (!this.producers.has(job.producer)) {
        orphans.push(job);
        continue;
      }
      // Cancel was asked before the engine stopped. A film is followed to its ending (`reattach`
      // asks the producer again); anything else never reached the film, so it ends here.
      if (job.cancelling && job.state !== "filming") {
        cancelled.push(job);
        continue;
      }
      // The lane runs one job at a time, so at most one was filming.
      if (job.state === "filming" && !running) {
        running = job;
        continue;
      }
      // A check that was running died with the engine. Nothing is lost by running it again: check
      // has no side effects, and a retry looks in its folder first (filmStarted).
      if (job.state === "checking" || job.state === "filming") {
        Object.assign(job, { state: "queued", progress: null, startedAt: null, handle: null });
        resumed.unshift(job);
      } else resumed.push(job);
    }
    if (running) {
      this.jobs.push(running);
      this.current = running;
      this.turn = Symbol(running.id);
    }
    for (const job of resumed) {
      this.jobs.push(job);
      this.waiting.push(job);
    }
    this.persist();
    // After the live jobs are back, so every save lists them all.
    for (const job of orphans) {
      this.jobs.push(job);
      this.end(job, "failed", { problems: [stageFailed(`HomeStudio has no producer "${job.producer}" any more, so this film can't run.`)] });
    }
    for (const job of cancelled) {
      this.jobs.push(job);
      this.end(job, "cancelled", {});
    }
    if (running) void this.reattach(running, this.turn!);
    this.pump(); // waits while the lane has the reattached film
  }

  /**
   * Queues a film and returns the job as it is now. Throws FilmRequestError for an unknown producer, a bad shot name, or a named shot whose folder exists or that another live job will make; a default name that is taken gets a number instead.
   * `homestudioCommit` is HomeStudio's commit as the caller read it when the job was asked for, so the job names the code that asked even if the engine restarted on a newer one since.
   */
  enqueue(request: FilmJobRequest, homestudioCommit: string | null = null): FilmJob {
    const entry = this.producers.get(request.producer);
    if (!entry) throw new FilmRequestError(404, `No producer "${request.producer}".`);

    const defaulted = request.shot === undefined;
    const named = request.shot ?? `${request.recipe}-${stamp(this.now())}`;
    const segments = named.split("/");
    // A default is one segment: a recipe's "/" must not make it an experiment's shot.
    if (segments.length > (defaulted ? 1 : 2) || !segments.every((s) => SHOT_SEGMENT.test(s))) {
      throw new FilmRequestError(
        400,
        defaulted
          ? `The recipe "${request.recipe}" can't make a default shot name ("${named}"): one lowercase name with single dashes and no "/". Name the shot.`
          : `"${named}" can't be a shot's folder: use one or two names joined by "/", each lowercase letters and digits with single dashes.`,
      );
    }

    /** Why the shot can't be made in this producer, or null: its folder exists, or a live job will make it. */
    const whyTaken = (name: string): string | null => {
      const folder = path.join(entry.producer.shotsDir, ...name.split("/"));
      if (existsSync(folder)) return `The shot "${name}" already exists in ${request.producer}.`;
      if (this.jobs.some((j) => j.kind === "film" && !j.dry && !isEnded(j) && this.folderOf(j) === folder)) {
        return `A film in the queue is already making the shot "${name}" in ${request.producer}.`;
      }
      return null;
    };
    let shot = named;
    if (request.dry) {
      // A verify keeps nothing, so its name is only a label: a shot of that name may exist.
    } else if (defaulted) {
      // Two films in one second would share a stamp, so a default that is taken gets the next free number.
      for (let n = 2; whyTaken(shot); n++) shot = `${named}-${n}`;
    } else {
      const why = whyTaken(shot);
      if (why) throw new FilmRequestError(409, why);
    }

    const job = this.newFilm(request, shot, null, homestudioCommit);
    this.jobs.push(job);
    this.waiting.push(job);
    this.emit(copy(job));
    this.persist();
    const queued = copy(job);
    this.pump();
    return queued;
  }

  /** Whether a job of this producer is filming now, as opposed to checking, waiting or ended. */
  filming(producer: string): boolean {
    return this.jobs.some((j) => j.kind === "film" && j.producer === producer && j.state === "filming");
  }

  /**
   * Stops a job and returns it as it is now. A waiting job ends `cancelled` at once. A running one is
   * marked `cancelling`: a check is let finish and nothing is filmed after it, and a film is asked to
   * stop through the producer's handle, as soon as it has one. A film that lands its shot anyway ends
   * `done`, since the shot is kept. Throws FilmRequestError: `404` for an unknown job, `409` for one
   * that ended, or that films for a producer that can't cancel.
   */
  cancel(id: string): FilmJob {
    const job = this.liveFilm(id, "cancelled");
    if (this.current !== job) {
      this.waiting.splice(this.waiting.indexOf(job), 1);
      this.end(job, "cancelled", {});
      return copy(job);
    }
    const { adapter } = this.producers.get(job.producer)!;
    if (job.state === "filming" && !adapter.cancel) {
      throw new FilmRequestError(409, `${job.producer} can't stop a film once it has started, so "${job.shot}" films to its end.`);
    }
    if (!job.cancelling) {
      this.change(job, { cancelling: true });
      if (job.state === "filming" && job.handle) this.askToCancel(job);
    }
    return copy(job);
  }

  /** Makes a waiting job the next to run, at once even if it waits for a retry. Throws FilmRequestError: `404` for an unknown job, `409` for one running or ended. */
  runNext(id: string): FilmJob {
    const job = this.liveFilm(id, "moved to the front");
    if (this.current === job) throw new FilmRequestError(409, `"${job.shot}" is running already.`);
    this.clearRetry(job.id);
    this.waiting.splice(this.waiting.indexOf(job), 1);
    this.waiting.unshift(job);
    this.change(job, {});
    const answer = copy(job);
    this.pump();
    return answer;
  }

  /** Takes the next job if the lane is free: after a producer comes off hold, its jobs may run again. */
  wake(): void {
    this.pump();
  }

  /** The job the lane runs now for this producer, if any. */
  running(producer: string): FilmJob | null {
    return this.current?.producer === producer ? copy(this.current) : null;
  }

  /** The films, newest first: the jobs running or waiting, and the last 50 that ended. */
  list(): FilmJob[] {
    return this.jobs.filter((j): j is FilmJob => j.kind === "film").map(copy).reverse();
  }

  /** The films lane and the films that ended, as copies: running then waiting, and newest ended first. The engine adds the renders lane. */
  view(): { lanes: { films: FilmJob[]; renders: [] }; ended: FilmJob[] } {
    // By when they ended, not when they were asked for: a retried job can end after jobs queued behind it.
    const ended = [...this.ended].reverse().map((id) => this.find(id)!);
    return { lanes: { films: this.live().map(copy), renders: [] }, ended: ended.map(copy) };
  }

  /** Starts nothing more and drops the retries waiting. A film already running isn't cancelled, but its ending changes nothing. */
  stop(): void {
    this.stopped = true;
    for (const id of [...this.retries.keys()]) this.clearRetry(id);
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  /** The lane's jobs in the order they run: the one it has taken, then the queue. */
  private live(): FilmJob[] {
    return [this.current, ...this.waiting].filter((j): j is FilmJob => j !== null);
  }

  /** Writes down the live jobs as they are now. */
  private persist(): void {
    this.record.saveJobs(this.live().map(copy));
  }

  private find(id: string): FilmJob | undefined {
    return this.jobs.find((j) => j.id === id);
  }

  /** A job `cancel` or `runNext` may act on, or the FilmRequestError that says why not. */
  private liveFilm(id: string, what: string): FilmJob {
    const job = this.find(id);
    if (!job || job.kind !== "film") throw new FilmRequestError(404, `No film job "${id}".`);
    if (isEnded(job)) throw new FilmRequestError(409, `"${job.shot}" has ended ${job.state}, so it can't be ${what}.`);
    return job;
  }

  /** Asks the producer to stop the job's film by its handle. Never rejects: its answer is only words, and the film's own ending says what came of it. */
  private askToCancel(job: FilmJob): void {
    const { adapter } = this.producers.get(job.producer)!;
    if (!job.handle || !adapter.cancel) return;
    void adapter.cancel(job.handle).catch(() => undefined);
  }

  /** Where its film goes: the shot's folder, or for a dry film its verify folder. */
  private folderOf(job: FilmJob): string {
    if (job.dry) return this.verifyFolder(job);
    return path.join(this.producers.get(job.producer)!.producer.shotsDir, ...job.shot.split("/"));
  }

  private newFilm(request: FilmJobRequest, shot: string, parent: string | null, homestudioCommit: string | null): FilmJob {
    return {
      kind: "film",
      lane: "films",
      id: randomUUID(),
      producer: request.producer,
      recipe: request.recipe,
      parameters: request.parameters,
      shot,
      state: "queued",
      attempts: 0,
      refusals: [],
      progress: null,
      outcome: null,
      problems: [],
      parent,
      requestedBy: request.requestedBy ?? "agent",
      worker: workerOf(request.producer),
      commits: { producer: null, homestudio: homestudioCommit },
      filmStarted: false,
      cancelling: false,
      handle: null,
      ...(request.dry ? { dry: true } : {}),
      enqueuedAt: this.stamp(),
      startedAt: null,
      endedAt: null,
    };
  }

  private change(job: FilmJob, patch: JobPatch): void {
    Object.assign(job, patch);
    this.emit(copy(job));
    this.persist();
  }

  /**
   * The lane lets go of a job before its ending, or its return to the queue, is written down or
   * announced: so a job is never listed as running and waiting at once, an ended job is never saved
   * as live, and whoever hears the last ending sees an empty lane.
   */
  private release(job: FilmJob): void {
    if (this.current !== job) return;
    this.current = null;
    this.turn = null;
  }

  /** Lets go of the lane for the run that took it on `turn`, unless the lane has moved on since. */
  private releaseTurn(job: FilmJob, turn: symbol): void {
    if (this.turn === turn) this.release(job);
  }

  private clearRetry(id: string): void {
    clearTimeout(this.retries.get(id));
    this.retries.delete(id);
  }

  private pump(): void {
    if (this.stopped || this.current) return;
    // A held producer's jobs wait in their place; the jobs of others behind them may run.
    const job = this.waiting.find((j) => !this.retries.has(j.id) && !this.held(j.producer));
    if (!job) return;
    this.waiting.splice(this.waiting.indexOf(job), 1);
    this.current = job;
    const turn = Symbol(job.id);
    this.turn = turn;
    void this.run(job, turn);
  }

  /** One try: check, then film. A job cancelled on the way ends before the film. Never rejects. */
  private async run(job: FilmJob, turn: symbol): Promise<void> {
    const entry = this.producers.get(job.producer)!;
    try {
      const producerCommit = await this.commitOf(entry.producer.path);
      if (this.stopped) return;
      if (job.cancelling) return this.end(job, "cancelled", {});
      this.change(job, { state: "checking", startedAt: this.stamp(), progress: null, outcome: null, handle: null, commits: { ...job.commits, producer: producerCommit } });
      const folder = this.folderOf(job);

      // A refusal can come while the film it refused goes on (a lost answer, a torn descriptor) and
      // lands its shot. The producer would refuse this retry for holding a shot already, so look first.
      if (job.filmStarted && !job.dry) {
        const landed = await landedFilm(folder, job.enqueuedAt);
        if (this.stopped) return;
        if (landed) return this.end(job, "done", this.landedPatch(job, landed));
      }

      // A film goes on without what check refuses (an item or card the game dropped since the case was
      // saved), checked again each time, so an old case still films, maybe funnily, and says what it skipped.
      // A verify reports check's problems instead.
      const skipped: Problem[] = [];
      let parameters = job.parameters;
      let check = await entry.adapter.check({ recipe: job.recipe, parameters });
      for (let round = 0; !check.ok && !job.dry && round < SKIP_ROUNDS; round++) {
        if (this.stopped) return;
        const skip = skipRefusedSettings(parameters, check.problems);
        if (!skip) break;
        skipped.push(...skip.skipped);
        parameters = skip.parameters;
        check = await entry.adapter.check({ recipe: job.recipe, parameters });
      }
      if (this.stopped) return;
      if (job.cancelling) return this.end(job, "cancelled", {});
      // Still refused: the job keeps the case's own settings and check's last word.
      if (!check.ok) return this.end(job, "failed", { problems: check.problems });
      // What is filmed is what passed; the job says what it went without.
      if (skipped.length > 0) this.change(job, { parameters, skipped });

      // A verify's folder holds only what its last try left.
      if (job.dry) await rm(folder, { recursive: true, force: true });
      // A folder that appeared before any try reached the film isn't its own. Once a try has, the folder is: it made it.
      else if (!job.filmStarted && existsSync(folder)) {
        return this.end(job, "failed", { problems: [stageFailed(`The shot folder "${job.shot}" already exists, so nothing was filmed into it.`)] });
      }

      this.change(job, { state: "filming", filmStarted: true });
      // On disk before the film can outlive a crash: a restart then reattaches it, rather than
      // reading it as never started and failing it on the folder the film made.
      await this.record.flush?.();
      if (this.stopped) return;
      const outcome = await entry.adapter.film(
        { recipe: job.recipe, parameters: job.parameters, folder, ...(job.dry ? { dry: true } : {}) },
        (progress) => {
          if (job.state === "filming" && !this.stopped) this.change(job, { progress });
        },
        {
          onStarted: (handle) => {
            if (job.state !== "filming") return;
            this.change(job, { handle });
            // Cancel was asked before the producer had a handle to stop.
            if (job.cancelling) this.askToCancel(job);
          },
        },
      );
      if (!this.stopped) await this.finish(job, outcome);
    } catch (error) {
      if (!this.stopped) await this.fail(job, error);
    } finally {
      this.releaseTurn(job, turn);
      this.pump();
    }
  }

  /**
   * The film that was running when the engine stopped: followed by its handle, else found in its
   * folder, else queued again first, without spending an attempt or a step of the compile streak:
   * the engine stopped, the Editor didn't refuse anything (#11, ruling S6).
   */
  private async reattach(job: FilmJob, turn: symbol): Promise<void> {
    const { adapter } = this.producers.get(job.producer)!;
    const folder = this.folderOf(job);
    const since = job.startedAt ?? job.enqueuedAt;
    // The last engine may have saved the cancel without reaching the producer.
    if (job.cancelling) this.askToCancel(job);
    try {
      let outcome: FilmOutcome | null = null;
      if (job.handle && adapter.resume) {
        outcome = await adapter.resume(
          job.handle,
          { recipe: job.recipe, parameters: job.parameters, folder, ...(job.dry ? { dry: true } : {}) },
          (progress) => {
            if (job.state === "filming" && !this.stopped) this.change(job, { progress });
          },
          since,
        );
      }
      if (this.stopped) return;
      if (outcome && outcome.state !== "refused") return await this.finish(job, outcome);
      // A refused resume already looked in the folder (the adapter's rescue); without one, look now.
      const landed = outcome || job.dry ? null : await landedFilm(folder, since);
      if (this.stopped) return;
      if (landed) return this.end(job, "done", this.landedPatch(job, landed));
      // The film is gone and nothing landed: a cancelled one has nothing left to run.
      if (job.cancelling) return this.end(job, "cancelled", { outcome });
      // A producer that can't follow it may still have it running: stop that copy before a second one is filmed.
      if (job.handle && !adapter.resume && adapter.cancel) await adapter.cancel(job.handle).catch(() => undefined);
      this.release(job);
      this.waiting.unshift(job);
      this.change(job, { state: "queued", progress: null, startedAt: null, handle: null });
    } catch (error) {
      if (!this.stopped) await this.fail(job, error);
    } finally {
      this.releaseTurn(job, turn);
      this.pump();
    }
  }

  /** What a throw means for a job: a producer that can't take the call is a refusal (nothing happened, try later), which `finish` retries; anything else fails it. */
  private async fail(job: FilmJob, error: unknown): Promise<void> {
    if (job.cancelling) return this.end(job, "cancelled", { problems: [stageFailed(error instanceof Error ? error.message : String(error))] });
    if (error instanceof ProducerUnavailable) return this.finish(job, { state: "refused", code: error.refusal, message: error.message });
    this.end(job, "failed", { outcome: null, problems: [stageFailed(error instanceof Error ? error.message : String(error))] });
  }

  /** What a job that ended `done` keeps: the shot's own answer, and the commit its manifest says it was filmed from. */
  private landedPatch(job: FilmJob, outcome: FilmDone): JobPatch {
    return { outcome, commits: { ...job.commits, producer: outcome.manifest.commit } };
  }

  private async finish(job: FilmJob, outcome: FilmOutcome): Promise<void> {
    if (outcome.state === "done") {
      const why = this.landed ? await this.landed(outcome.shots?.map((s) => s.folder) ?? [outcome.folder]).catch((error: unknown) => (error instanceof Error ? error.message : String(error))) : null;
      if (why) return this.end(job, "failed", { outcome: { state: "failed", code: "stage_failed", problems: [stageFailed(why)], message: why } });
      return this.end(job, "done", { ...this.landedPatch(job, outcome), ...(await this.statuses(job, outcome)) });
    }
    if (outcome.state === "verified") return this.end(job, "done", { outcome, ...(await this.statuses(job, outcome)) });
    // Whatever stopped it, a cancelled film isn't tried again; a refusal spends no attempt.
    if (job.cancelling) return this.end(job, "cancelled", { outcome });
    if (outcome.state !== "refused") return this.end(job, outcome.state, { outcome, ...(await this.statuses(job, outcome)) });

    // A halted Editor puts its producer on hold until the owner clears it: the job goes back first and
    // waits there at no cost, rather than spending its retries on an Editor that won't film.
    if (outcome.code === "halted") {
      this.halt(job.producer, outcome.message ?? null);
      this.release(job);
      this.waiting.unshift(job);
      this.change(job, { outcome, state: "queued", progress: null, startedAt: null, handle: null });
      return;
    }

    // An Editor that answers `filming` is still filming for HomeStudio. The queue runs one film at a
    // time, so that is a film it began and lost the answer to (most often this job's own earlier try),
    // not the Editor declining this one: the job waits its retryMs at no cost, and a try after that
    // film lands finds its shot in the folder. Otherwise a long film burns the job's attempts.
    if (outcome.code === "filming") return this.retry(job, { outcome });

    const attempts = job.attempts + 1;
    const refusals = [...job.refusals, { at: this.stamp(), code: outcome.code, message: outcome.message ?? null }];
    if (attempts >= this.maxAttempts) {
      // The last try may have been refused while the film it asked for went on and landed.
      const landed = job.filmStarted ? await landedFilm(this.folderOf(job), job.enqueuedAt) : null;
      if (this.stopped) return;
      if (landed) return this.end(job, "done", { ...this.landedPatch(job, landed), attempts, refusals });
      return this.end(job, "refused", { outcome, attempts, refusals });
    }
    this.retry(job, { outcome, attempts, refusals });
  }

  /** Each schedule action's status from the run, if the engine can tell; never throws. */
  private async statuses(job: FilmJob, outcome: FilmOutcome): Promise<JobPatch> {
    if (!this.statusesOf) return {};
    return { statuses: await this.statusesOf(copy(job), outcome).catch(() => null) };
  }

  /** Back behind the others, and not taken again until retryMs has passed. */
  private retry(job: FilmJob, patch: JobPatch): void {
    this.release(job);
    this.waiting.push(job);
    const timer = setTimeout(() => {
      this.retries.delete(job.id);
      this.pump();
    }, this.retryMs);
    timer.unref();
    this.retries.set(job.id, timer);
    this.change(job, { ...patch, state: "queued", progress: null, startedAt: null, handle: null });
  }

  private end(job: FilmJob, state: "done" | "failed" | "refused" | "cancelled", patch: JobPatch): void {
    this.release(job);
    this.clearRetry(job.id);
    // Listed as ended before it is announced, so whoever hears the ending finds it in `view().ended`.
    this.ended.push(job.id);
    this.change(job, { ...patch, state, cancelling: false, handle: null, endedAt: this.stamp() });
    this.record.ended(copy(job));
    this.prune();
  }

  /** A job that ended before this engine started: history, as if it had ended here. */
  private remember(job: FilmJob): void {
    if (this.find(job.id)) return;
    this.jobs.push(job);
    this.ended.push(job.id);
    this.prune();
  }

  /** Keeps the last KEPT_ENDED jobs that ended. */
  private prune(): void {
    while (this.ended.length > KEPT_ENDED) {
      const oldest = this.ended.shift()!;
      this.jobs.splice(this.jobs.findIndex((j) => j.id === oldest), 1);
    }
  }
}
