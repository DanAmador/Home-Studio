import { randomUUID } from "node:crypto";
import { madeByNow } from "../made-by";
import type { Job, PrepJob, PrepJobStep, PrepStepState, Requester } from "@homestudio/contract/api";
import type { PrepRecipe } from "@homestudio/contract/prep";
import type { QueueRecord } from "../films";
import { ANALYSER } from "../workers";
import { writeFailure } from "../disk";
import { PrepError } from "./errors";
import { DETACH } from "./flight";
import type { Resolution } from "./resolve";
import type { PrepEvent, PrepRunner, PrepRunResult } from "./runner";

/** What the lane needs of the runner and the store's preps. */
export interface PrepLaneOptions {
  runner: Pick<PrepRunner, "run" | "preview"> & Partial<Pick<PrepRunner, "resolve">>;
  recipes: { get(id: string): Promise<PrepRecipe | null> };
  emit: (job: PrepJob) => void;
  record?: QueueRecord;
  now?: () => Date;
  /** Null when the disk has room for a prep of the recording, else the refusal in words (696); no check when unsaid. */
  room?: (recording: string) => Promise<string | null>;
}

/** One prep to queue. `recipe` is a prep id. */
export interface PrepEnqueue {
  recording: string;
  recipe: string;
  only?: string[] | null;
  force?: string[];
  params?: PrepJob["params"];
  trigger: PrepJob["trigger"];
  /** Goes to the front of the waiting list, behind the running job. */
  next?: boolean;
  requestedBy?: Requester;
  retryOf?: string | null;
  /** Queued even when every step would be a hit. */
  always?: boolean;
}

const LIVE: ReadonlySet<string> = new Set(["queued", "running"]);
const KEPT_ENDED = 50;
/** Progress is announced twice a second at most, and written down every five seconds: a state change is both at once. */
const ANNOUNCE_MS = 500;
const WRITE_MS = 5000;
const copy = <T>(job: T): T => structuredClone(job);
const union = (a: string[] | null, b: string[] | null) => (a === null || b === null ? null : [...new Set([...a, ...b])]);

/**
 * The preps lane (HomeStudio map prep-recipes, tickets 155 and 157): one prep job at a time on the analyser, beside
 * the films and renders and never blocking them. A job is one recording and one recipe, and wraps
 * `PrepRunner.run`; arrival, a move, the page and Claude all enqueue through `enqueue`.
 *
 * Before a job is queued the plan is made: when every step would be a hit, or skipped, or has no module that runs
 * here, no job is queued. One live job per recording: a request for a recording that has a waiting job is merged into
 * it (`only` the union, or all if either said all; `force` the union; the newer recipe), and one whose recording is
 * running gets at most one follow-up behind it. Cancelling a waiting job removes it; a running one aborts the
 * runner's signal, which sends SIGTERM to the module's process group. There is no automatic retry. A job that was
 * running when the engine stopped is queued again, first, and runs its steps again (a finished step is a hit); the
 * module it was running is not stopped with the engine but left running, and the step takes it up (`flight.ts`).
 */
export class PrepLane {
  private readonly jobs: PrepJob[] = [];
  private readonly waiting: PrepJob[] = [];
  private readonly ended: string[] = [];
  private current: { job: PrepJob; abort: AbortController } | null = null;
  private stopped = false;
  private readonly now: () => Date;
  private readonly record: QueueRecord;
  private readonly announced = new Map<string, { emit: number; write: number }>();
  private waiters: (() => void)[] = [];

  constructor(private readonly options: PrepLaneOptions) {
    this.now = options.now ?? (() => new Date());
    this.record = options.record ?? { saveJobs: () => undefined, ended: () => undefined };
  }

  /** Takes up what a previous engine left: its ended preps as history, and its live ones. A running one goes first again, queued; one whose cancel was asked ends cancelled. */
  start(saved: { jobs: Job[]; ended: Job[] }): void {
    for (const job of saved.ended) if (job.kind === "prep") this.remember(copy(job));
    const again: PrepJob[] = [];
    for (const job of saved.jobs) {
      if (job.kind !== "prep" || !LIVE.has(job.state) || this.find(job.id)) continue;
      const taken = copy(job);
      if (taken.cancelling) {
        this.jobs.push(taken);
        this.end(taken, "cancelled", {});
        continue;
      }
      if (taken.state === "running") {
        Object.assign(taken, { state: "queued", startedAt: null, handle: null, steps: taken.steps.map((s) => ({ ...s, state: s.hit && s.state === "done" ? s.state : ("queued" as const), progress: null })) });
        again.unshift(taken);
      } else again.push(taken);
    }
    for (const job of again) {
      this.jobs.push(job);
      this.waiting.push(job);
    }
    this.persist();
    this.pump();
  }

  /**
   * Queues a prep of one recording, or answers null when nothing would run. Throws PrepError `404` for a prep that
   * isn't there, `400` for one that can't be planned, and whatever the recording's own lookup throws for one that isn't.
   */
  async enqueue(request: PrepEnqueue, homestudioCommit: string | null = null): Promise<PrepJob | null> {
    const recipe = await this.options.recipes.get(request.recipe);
    if (!recipe) throw new PrepError(404, `No prep "${request.recipe}".`);
    const only = request.only ?? null;
    const force = request.force ?? [];
    const queued = this.waiting.find((j) => j.recording === request.recording);
    if (queued) {
      // One live job per recording: this request joins it.
      const merged = { only: union(queued.only, only), force: [...new Set([...queued.force, ...force])], recipe: request.recipe, ...((request.params ?? queued.params) ? { params: request.params ?? queued.params } : {}) };
      const preview = await this.options.runner.preview(request.recording, recipe, { only: merged.only, force: merged.force, params: merged.params });
      this.change(queued, { ...merged, steps: stepsOf(preview) });
      if (request.next) this.toFront(queued);
      return copy(queued);
    }
    const preview = await this.options.runner.preview(request.recording, recipe, { only, force, params: request.params });
    if (!request.always && preview.steps.every((s) => s.state !== "queued" && s.state !== "failed")) {
      // Every output is current but the record names another recipe (359): the run adopts them, so it only rewrites the record.
      if (preview.recorded && preview.recorded !== recipe.id) await this.options.runner.run(request.recording, recipe, { params: request.params });
      return null;
    }
    // A request that waited on the preview may have found a job made meanwhile for the same recording.
    const raced = this.waiting.find((j) => j.recording === request.recording);
    if (raced) return this.enqueue(request, homestudioCommit);
    // Room for what it writes (sound, proxies, models), said now and not by a step failing on a full disk (696).
    const refused = await this.options.room?.(request.recording);
    if (refused) throw new PrepError(507, refused);
    const job: PrepJob = {
      kind: "prep",
      lane: "preps",
      id: randomUUID(),
      recording: request.recording,
      recipe: request.recipe,
      only,
      force: [...force],
      ...(request.params ? { params: request.params } : {}),
      trigger: request.trigger,
      state: "queued",
      steps: stepsOf(preview),
      error: null,
      handle: null,
      cancelling: false,
      retryOf: request.retryOf ?? null,
      requestedBy: request.requestedBy ?? "agent",
      // An arrival's prep is the engine's own; any other, the request's (352).
      madeBy: request.trigger === "arrival" ? { by: "engine", at: this.now().toISOString() } : madeByNow(this.now()),
      worker: ANALYSER,
      commits: { homestudio: homestudioCommit },
      enqueuedAt: this.now().toISOString(),
      startedAt: null,
      endedAt: null,
    };
    this.jobs.push(job);
    // Arrivals are first in first out; a request for steps, or `next`, goes before them.
    if (request.next) this.waiting.unshift(job);
    else this.waiting.push(job);
    this.options.emit(copy(job));
    this.persist();
    const queuedCopy = copy(job);
    this.pump();
    return queuedCopy;
  }

  /** Stops a waiting prep at once, or a running one by aborting its signal. Throws PrepError `404` or `409` (ended). */
  cancel(id: string): PrepJob {
    const job = this.find(id);
    if (!job) throw new PrepError(404, `No prep job "${id}".`);
    if (!LIVE.has(job.state)) throw new PrepError(409, `The prep of "${job.recording}" has ended ${job.state}, so it can't be cancelled.`);
    if (this.current?.job === job) {
      this.change(job, { cancelling: true });
      this.current.abort.abort();
    } else {
      this.waiting.splice(this.waiting.indexOf(job), 1);
      this.end(job, "cancelled", {});
    }
    return copy(job);
  }

  /** Cancels every live prep of a recording (it is removed or moved): how many there were. */
  cancelFor(recording: string): number {
    const live = this.live().filter((j) => j.recording === recording);
    for (const job of live) this.cancel(job.id);
    return live.length;
  }

  /** Makes a waiting prep the next to run, behind the one running. Throws PrepError `404`, or `409` for one running or ended. */
  runNext(id: string): PrepJob {
    const job = this.find(id);
    if (!job) throw new PrepError(404, `No prep job "${id}".`);
    if (this.current?.job === job) throw new PrepError(409, `The prep of "${job.recording}" is running, so it can't be put next.`);
    if (!LIVE.has(job.state)) throw new PrepError(409, `The prep of "${job.recording}" has ended ${job.state}, so it can't be put next.`);
    this.toFront(job);
    return copy(job);
  }

  /**
   * Preps again a failed or cancelled job: a new job of the same request, `trigger` "retry", queued behind the others.
   * Throws PrepError `404`, or `409` for one that is waiting, running or done, or already tried again.
   */
  async retry(id: string, requestedBy: Requester = "agent", homestudioCommit: string | null = null): Promise<PrepJob> {
    const job = this.find(id);
    if (!job) throw new PrepError(404, `No prep job "${id}".`);
    if (LIVE.has(job.state)) throw new PrepError(409, `The prep of "${job.recording}" is ${job.state === "queued" ? "waiting" : "running"}, so there is nothing to retry.`);
    if (job.state === "done") throw new PrepError(409, `The prep of "${job.recording}" finished, so there is nothing to retry: prep it again.`);
    if (this.live().some((j) => j.retryOf === id)) throw new PrepError(409, `The prep of "${job.recording}" is already being tried again.`);
    return (await this.enqueue({ recording: job.recording, recipe: job.recipe, only: job.only, force: job.force, params: job.params, trigger: "retry", retryOf: id, requestedBy, always: true }, homestudioCommit))!;
  }

  /** What the recipe would do to a recording now, nothing run: each step's plan, and `queued` for one that would run. */
  async preview(recording: string, recipe: PrepRecipe): Promise<PrepRunResult> {
    return this.options.runner.preview(recording, recipe);
  }

  /** How a capability resolves on this machine with no pin, or `use` pinned; null for a runner that can't say (a test's). */
  resolve(capability: string, use?: string): Resolution | null {
    return this.options.runner.resolve?.(capability, use) ?? null;
  }

  /** The id of every step the recipe plans for a recording: what `force` without `steps` means. */
  async stepIds(recording: string, recipe: PrepRecipe): Promise<string[]> {
    return (await this.options.runner.preview(recording, recipe)).plan.steps.map((s) => s.id);
  }

  /** The prep running now, if any. */
  running(): PrepJob | null {
    return this.current ? copy(this.current.job) : null;
  }

  /** What the running prep waits for (a heavy step held back while a render or film runs), in words; null when it waits for nothing. */
  waitingOn(): string | null {
    const step = this.current?.job.steps.find((s) => s.state === "waiting");
    return step?.why ?? null;
  }

  /** The lane's live jobs, running first, and the preps that ended, newest first. */
  view(): { live: PrepJob[]; ended: PrepJob[] } {
    return { live: this.live().map(copy), ended: [...this.ended].reverse().map((id) => copy(this.find(id)!)) };
  }

  /** The recording's live prep, the running one before one waiting: `isHearing`'s question. */
  liveFor(recording: string): PrepJob | null {
    const job = this.live().find((j) => j.recording === recording);
    return job ? copy(job) : null;
  }

  /**
   * Waits until the recording has no live prep, then answers how the step ended in the newest prep that had it, or
   * null when no prep this engine knows of did.
   */
  async settled(recording: string, step: string): Promise<PrepStepState | null> {
    while (this.live().some((j) => j.recording === recording)) await new Promise<void>((resolve) => this.waiters.push(resolve));
    for (const id of [...this.ended].reverse()) {
      const job = this.find(id)!;
      const found = job.recording === recording ? job.steps.find((s) => s.id === step) : undefined;
      if (found) return found.state;
    }
    return null;
  }

  /**
   * Waits until no live prep of the recording has a step `which` picks still to come (queued, waiting or running), then
   * answers how that step stands in the newest prep that had it: the words step of a stand-up's prep is waited for
   * alone, not the Vision and Claude steps after it. Null when no prep this engine knows of had one.
   */
  async stepSettled(recording: string, which: (step: PrepJobStep) => boolean): Promise<PrepStepState | null> {
    const pending = () => this.live().some((j) => j.recording === recording && j.steps.some((s) => which(s) && (s.state === "queued" || s.state === "waiting" || s.state === "running")));
    while (pending()) await new Promise<void>((resolve) => this.waiters.push(resolve));
    const newest = [...this.live(), ...[...this.ended].reverse().map((id) => this.find(id)!)].filter((j) => j.recording === recording);
    for (const job of newest) {
      const found = job.steps.find(which);
      if (found) return found.state;
    }
    return null;
  }

  /** Starts nothing more; a running prep is let go, and stays recorded as running, so the next engine queues it again. Its module keeps running for that engine to take up. */
  stop(): void {
    this.stopped = true;
    this.current?.abort.abort(DETACH);
  }

  private live(): PrepJob[] {
    return [...(this.current ? [this.current.job] : []), ...this.waiting];
  }

  private find(id: string): PrepJob | undefined {
    return this.jobs.find((j) => j.id === id);
  }

  private toFront(job: PrepJob): void {
    const at = this.waiting.indexOf(job);
    if (at > 0) {
      this.waiting.splice(at, 1);
      this.waiting.unshift(job);
      this.change(job, {});
    }
  }

  private persist(): void {
    this.record.saveJobs(this.live().map(copy));
  }

  private change(job: PrepJob, patch: Partial<PrepJob>): void {
    Object.assign(job, patch);
    this.options.emit(copy(job));
    this.persist();
  }

  private pump(): void {
    if (this.stopped || this.current) return;
    const job = this.waiting.shift();
    if (!job) return;
    const abort = new AbortController();
    this.current = { job, abort };
    void this.run(job, abort.signal);
  }

  /** What the runner says of a step, laid on the job. Progress is throttled; a change of state is announced and written at once. */
  private onEvent(job: PrepJob, event: PrepEvent): void {
    let step = job.steps.find((s) => s.id === event.step);
    if (!step) {
      step = { id: event.step, capability: event.step, module: null, state: "queued", hit: false, progress: null, why: null, startedAt: null, seconds: null };
      job.steps.push(step);
    }
    if (event.pid !== undefined) {
      job.handle = { step: event.step, pid: event.pid, lines: "", stderr: "" };
      return;
    }
    const before = step.state;
    step.state = event.state;
    if (event.hit !== undefined) step.hit = event.hit;
    if (event.why !== undefined) step.why = event.why;
    if (event.startedAt !== undefined) step.startedAt = event.startedAt;
    if (event.seconds !== undefined) step.seconds = event.seconds;
    if (event.progress !== undefined) step.progress = event.progress;
    if (event.state !== "running" && job.handle?.step === event.step) job.handle = null;
    const at = Date.now();
    const last = this.announced.get(job.id) ?? { emit: 0, write: 0 };
    if (event.progress && before === event.state) {
      if (at - last.emit >= ANNOUNCE_MS) {
        this.options.emit(copy(job));
        last.emit = at;
      }
      if (at - last.write >= WRITE_MS) {
        this.persist();
        last.write = at;
      }
    } else {
      this.options.emit(copy(job));
      this.persist();
      last.emit = last.write = at;
      // A step that changed state may be what someone waits for (`stepSettled`).
      if (before !== event.state) this.wake();
    }
    this.announced.set(job.id, last);
  }

  /** One prep, start to end. Never rejects. */
  private async run(job: PrepJob, signal: AbortSignal): Promise<void> {
    const { runner, recipes } = this.options;
    try {
      const recipe = await recipes.get(job.recipe);
      if (!recipe) throw new Error(`The prep "${job.recipe}" is gone.`);
      const only = job.only ?? undefined;
      // The plan is made again now that it starts: what was a hit when it was queued may not be.
      const plan = await runner.preview(job.recording, recipe, { only, force: job.force, params: job.params });
      this.change(job, { state: "running", startedAt: this.now().toISOString(), steps: stepsOf(plan) });
      await this.record.flush?.();
      const result = await runner.run(job.recording, recipe, { only, force: job.force, params: job.params, signal, onProgress: (e) => this.onEvent(job, e), ...(job.madeBy ? { madeBy: job.madeBy } : {}) });
      if (this.stopped) return;
      if (signal.aborted) return this.cancelled(job);
      const failed = result.steps.find((s) => s.state === "failed");
      if (failed) this.end(job, "failed", { error: failed.error ?? failed.why ?? "A step failed." });
      else this.end(job, "done", {});
    } catch (error) {
      if (this.stopped) return;
      if (signal.aborted) this.cancelled(job);
      else this.end(job, "failed", { error: writeFailure(error) ?? (error instanceof Error ? error.message : String(error)) });
    } finally {
      if (this.current?.job === job) this.current = null;
      this.pump();
    }
  }

  /** A cancelled prep: the step it was in, and every step it had not reached, end cancelled. */
  private cancelled(job: PrepJob): void {
    const steps = job.steps.map((s): PrepJobStep => (s.state === "queued" || s.state === "waiting" || s.state === "running" ? { ...s, state: "cancelled", progress: null } : s));
    this.end(job, "cancelled", { steps, handle: null });
  }

  private end(job: PrepJob, state: "done" | "failed" | "cancelled", patch: Partial<PrepJob>): void {
    if (this.current?.job === job) this.current = null;
    this.ended.push(job.id);
    this.announced.delete(job.id);
    this.change(job, { ...patch, state, handle: null, endedAt: this.now().toISOString() });
    this.record.ended(copy(job));
    this.prune();
    this.wake();
  }

  private wake(): void {
    const waiting = this.waiters;
    this.waiters = [];
    for (const wake of waiting) wake();
  }

  private remember(job: PrepJob): void {
    this.jobs.push(job);
    this.ended.push(job.id);
    this.prune();
  }

  private prune(): void {
    while (this.ended.length > KEPT_ENDED) {
      const id = this.ended.shift()!;
      this.jobs.splice(this.jobs.findIndex((j) => j.id === id), 1);
    }
  }
}

/** A plan's steps as the job shows them. A step that would run is `queued`; one a cache hit covers is `done` already. */
function stepsOf(plan: PrepRunResult): PrepJobStep[] {
  return plan.steps.map((s) => {
    const planned = plan.plan.steps.find((p) => p.id === s.id)!;
    return {
      id: s.id,
      capability: planned.capability,
      module: planned.module?.id ?? null,
      state: s.state,
      hit: s.hit,
      progress: null,
      why: s.why ?? s.error,
      startedAt: null,
      seconds: s.hit ? s.seconds : null,
    };
  });
}
