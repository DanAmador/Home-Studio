import { randomUUID } from "node:crypto";
import type { Producer } from "@homestudio/contract";
import type { AgentJob, AgentJobState, CheckedCase, ComposeJob, ComposeRequest, ComposeResult, ProposedCase, Script, VariationsJob, VariationsRequest, VariationsResult } from "@homestudio/contract/api";
import type { ResolvedProducer } from "../config";
import { ProducerUnavailable } from "../errors";
import type { Store } from "../store";
import { CASES_SCHEMA, checkFixPrompt, parseCases, schemaFixPrompt, variationsPrompt } from "./prompt";
import { type ToolSet, withToolSets } from "../tool-sets";
import { COMPOSE_SCHEMA, COMPOSE_SETS, COMPOSE_TOOLS, composeCheckFix, composePrompt, composeSchemaFix, parseCompose } from "./compose";
import type { AgentSessions, AgentTurn } from "./session";

/** How many jobs `list` answers, newest first. */
export const LISTED = 50;
const DIR = "agents";
const ENDED: readonly AgentJobState[] = ["done", "failed", "cancelled"];
/** A variations job reads the producers: their recipes, catalogs, shots and `check` (tool-sets.ts). */
const VARIATIONS_SETS: readonly ToolSet[] = ["shots"];

/** Why a job's run was stopped: the owner cancelled it, its turn ran out of time, or the engine is closing. */
type StopReason = "cancel" | "timeout" | "stopped";

/** A request the lane can't take: an unknown producer or job, or a job that has ended already. */
export class AgentRequestError extends Error {
  constructor(
    readonly status: 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "AgentRequestError";
  }
}

export interface AgentLaneOptions {
  store: Store;
  sessions: AgentSessions;
  producerOf(id: string): ResolvedProducer | null;
  adapterOf(id: string): Producer | null;
  /** HomeStudio's own MCP server, which each session is given: read-only for variations. */
  mcpUrl: string;
  /** The same server with the composition write tools, for compose sessions. */
  composeMcpUrl?: string;
  /** A composition's folder, where its compose session runs; null for one there isn't. */
  compositionFolder?(name: string): string | null;
  /** A composition's Script (T3.1), which a compose job is given as it starts (T3.4). */
  script?(name: string): Promise<Script>;
  /** HyperFrames' check of a composition's folder: passed, or its findings in words. */
  checkComposition?(folder: string): Promise<{ passed: boolean; findings: string }>;
  /** Keeps what a compose job wrote into a composition's files as one edit. */
  captureComposition?(name: string, label: string): Promise<unknown>;
  /** How long one turn may run before it is stopped and the job fails. */
  timeoutMs: number;
  /** Called with a copy of the job on every change. */
  emit(job: AgentJob): void;
  log?(message: string): void;
}

/** Marks a job's run as over, so its remaining steps stop at once. */
class Ended extends Error {}

/**
 * The agent lane (HomeStudio#37): agent jobs, one at a time in the order asked, apart from the film
 * queue. A variations job runs a local session that proposes cases for a recipe, checks each with the
 * producer, and sends the failures back to the same session once. It never films: the owner queues
 * the cases. Each job is kept in the store as `agents/<id>.json` (committed when it ends) beside the
 * session's raw lines in `agents/<id>.jsonl` (git-ignored).
 */
export class AgentLane {
  private readonly jobs = new Map<string, AgentJob>();
  private readonly waiting: string[] = [];
  private running: { id: string; abort: AbortController } | null = null;
  private stopped = false;
  /** Every write, in order, so a job's file and its transcript are never written out of turn. */
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: AgentLaneOptions) {}

  /** Reads the jobs the store kept. One that was running when the engine stopped has failed; queued ones run again. */
  async load(): Promise<void> {
    const { store } = this.options;
    await store.ignore(`${DIR}/*.jsonl`);
    const files = (await store.list(DIR)).filter((name) => name.endsWith(".json"));
    for (const name of files) {
      let job: AgentJob | null;
      try {
        job = await store.readJson<AgentJob>(`${DIR}/${name}`);
      } catch (error) {
        this.log(`Skipped ${DIR}/${name}: ${(error as Error).message}`);
        continue;
      }
      if ((job?.kind !== "variations" && job?.kind !== "compose") || `${job.id}.json` !== name) continue;
      this.jobs.set(job.id, job);
      if (job.state === "running" || job.state === "checking") this.end(job, "failed", "The engine restarted while this job ran.");
    }
    const queued = [...this.jobs.values()].filter((j) => j.state === "queued");
    this.waiting.push(...queued.sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt)).map((j) => j.id));
    await this.flush();
  }

  /** Starts running what waits. Called last, once the engine is up. */
  start(): void {
    this.pump();
  }

  /** Stops the running session without recording an ending: the next start finds it running and marks it failed. */
  stop(): void {
    this.stopped = true;
    this.running?.abort.abort("stopped" satisfies StopReason);
  }

  /** Resolves once everything written so far is on disk. */
  flush(): Promise<void> {
    return this.writes.then(() => undefined);
  }

  enqueue(input: VariationsRequest): AgentJob {
    const producer = this.options.producerOf(input.producer);
    if (!producer) throw new AgentRequestError(404, `No producer "${input.producer}".`);
    return this.add({
      kind: "variations",
      input: { producer: input.producer, recipe: input.recipe, prompt: input.prompt, values: input.values, ...(input.fromShot ? { fromShot: input.fromShot } : {}) },
      cwd: producer.path,
      mcpUrl: withToolSets(this.options.mcpUrl, VARIATIONS_SETS),
    });
  }

  /** A compose job: Sonnet edits a composition from a brief, in the composition's folder (issue #30). */
  enqueueCompose(input: ComposeRequest): AgentJob {
    const folder = this.options.compositionFolder?.(input.composition) ?? null;
    if (!folder || !this.options.composeMcpUrl) throw new AgentRequestError(404, `No composition "${input.composition}".`);
    return this.add({ kind: "compose", input: { composition: input.composition, brief: input.brief }, cwd: folder, mcpUrl: withToolSets(this.options.composeMcpUrl, COMPOSE_SETS) });
  }

  private add(what: ({ kind: "variations"; input: VariationsRequest } | { kind: "compose"; input: ComposeRequest }) & { cwd: string; mcpUrl: string }): AgentJob {
    const sessionId = randomUUID();
    const job = {
      kind: what.kind,
      id: randomUUID(),
      input: what.input,
      state: "queued",
      sessionId,
      cwd: what.cwd,
      resume: this.options.sessions.resumeCommand(what.cwd, sessionId, what.mcpUrl),
      model: this.options.sessions.model,
      turns: 0,
      enqueuedAt: new Date().toISOString(),
      startedAt: null,
      endedAt: null,
      error: null,
      result: null,
    } as AgentJob;
    this.jobs.set(job.id, job);
    this.waiting.push(job.id);
    this.changed(job);
    const answer = structuredClone(job);
    this.pump();
    return answer;
  }

  /** The newest jobs first, the last {@link LISTED}. */
  list(): AgentJob[] {
    return [...this.jobs.values()]
      .sort((a, b) => b.enqueuedAt.localeCompare(a.enqueuedAt))
      .slice(0, LISTED)
      .map((job) => structuredClone(job));
  }

  get(id: string): AgentJob | null {
    const job = this.jobs.get(id);
    return job ? structuredClone(job) : null;
  }

  /** A queued job ends cancelled now; a running one once its session has been sent SIGTERM and stopped. */
  cancel(id: string): AgentJob {
    const job = this.jobs.get(id);
    if (!job) throw new AgentRequestError(404, `No agent job "${id}".`);
    if (ENDED.includes(job.state)) throw new AgentRequestError(409, `Agent job "${id}" has ended (${job.state}).`);
    if (job.state === "queued") {
      this.waiting.splice(this.waiting.indexOf(id), 1);
      this.end(job, "cancelled", "Cancelled before it ran.");
    } else if (this.running?.id === id) {
      this.running.abort.abort("cancel" satisfies StopReason);
    }
    return structuredClone(job);
  }

  private pump(): void {
    if (this.stopped || this.running) return;
    const id = this.waiting.shift();
    const job = id === undefined ? undefined : this.jobs.get(id);
    if (!job) return;
    if (job.state !== "queued") return this.pump();
    const abort = new AbortController();
    this.running = { id: job.id, abort };
    void this.run(job, abort.signal).finally(() => {
      this.running = null;
      this.pump();
    });
  }

  private async run(job: AgentJob, signal: AbortSignal): Promise<void> {
    try {
      if (job.kind === "compose") await this.compose(job, signal);
      else await this.variations(job, signal);
    } catch (error) {
      if (error instanceof Ended) return;
      if (!this.stopped) this.end(job, "failed", error instanceof Error ? error.message : String(error));
    }
  }

  /** Ask, check, and send the problems back once: by the schema, or by the producer's check. */
  private async variations(job: VariationsJob, signal: AbortSignal): Promise<void> {
    const adapter = this.options.adapterOf(job.input.producer);
    if (!this.options.producerOf(job.input.producer) || !adapter) {
      return this.end(job, "failed", `No producer "${job.input.producer}" any more.`);
    }
    let prompt = variationsPrompt(job.input);
    for (;;) {
      const output = await this.turn(job, prompt, signal, { schema: CASES_SCHEMA, mcpUrl: withToolSets(this.options.mcpUrl, VARIATIONS_SETS) });
      const fixed = job.turns > 1;
      const proposed = parseCases(output);
      if (typeof proposed === "string") {
        if (fixed) return this.end(job, "failed", `The answer still didn't fit the schema after a fix-up: ${proposed}.`);
        prompt = schemaFixPrompt(proposed);
        continue;
      }
      const cases = await this.check(job, adapter, proposed, signal);
      const failing = cases.filter((c) => c.check !== null && !c.check.ok);
      if (failing.length && !fixed) {
        prompt = checkFixPrompt(failing);
        continue;
      }
      const result: VariationsResult = { cases };
      return this.end(job, "done", null, result);
    }
  }

  /**
   * Brief, edit, and HyperFrames' check: the session works in the composition's folder; its answer is
   * checked against the schema and the composition against `hyperframes check`, and either's problems
   * go back to the same session once. What it left is committed with its summary.
   */
  private async compose(job: ComposeJob, signal: AbortSignal): Promise<void> {
    const name = job.input.composition;
    if (!this.options.compositionFolder?.(name)) return this.end(job, "failed", `No composition "${name}" any more.`);
    const options = { schema: COMPOSE_SCHEMA, mcpUrl: withToolSets(this.options.composeMcpUrl!, COMPOSE_SETS), tools: COMPOSE_TOOLS };
    let prompt = composePrompt(job.input, (await this.options.script?.(name).catch(() => null)) ?? null);
    for (;;) {
      const output = await this.turn(job, prompt, signal, options);
      const fixed = job.turns > 1;
      const answer = parseCompose(output);
      if (typeof answer === "string") {
        if (fixed) return this.end(job, "failed", `The answer still didn't fit the schema after a fix-up: ${answer}.`);
        prompt = composeSchemaFix(answer);
        continue;
      }
      this.update(job, { state: "checking" });
      const check = this.options.checkComposition ? await this.options.checkComposition(job.cwd) : { passed: true, findings: "" };
      this.stopIfAborted(job, signal);
      if (!check.passed && !fixed) {
        prompt = composeCheckFix(check.findings);
        continue;
      }
      await this.options.captureComposition?.(name, `by the agent: ${answer.summary.slice(0, 120)}`);
      const result: ComposeResult = { ...answer, check };
      return this.end(job, "done", null, result);
    }
  }

  /** One turn of the job's session, under the timeout. Its raw lines go to the transcript as they arrive. */
  private async turn(job: AgentJob, prompt: string, signal: AbortSignal, options: Pick<AgentTurn, "schema" | "mcpUrl" | "tools">): Promise<unknown> {
    this.update(job, { state: "running", turns: job.turns + 1, startedAt: job.startedAt ?? new Date().toISOString() });
    const timer = setTimeout(() => this.abortRunning(job, "timeout"), this.options.timeoutMs);
    try {
      const answer = await this.options.sessions.run({
        sessionId: job.sessionId,
        first: job.turns === 1,
        prompt,
        cwd: job.cwd,
        ...options,
        onLine: (line) => this.write(() => this.options.store.appendLine(`${DIR}/${job.id}.jsonl`, line)),
        signal,
      });
      this.stopIfAborted(job, signal);
      if (!answer.ok) {
        this.end(job, "failed", answer.error);
        throw new Ended();
      }
      return answer.output;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Asks the producer's check about each case's values merged over the request's, one at a time (the Editor takes one command at a time). */
  private async check(job: VariationsJob, adapter: Producer, proposed: ProposedCase[], signal: AbortSignal): Promise<CheckedCase[]> {
    this.update(job, { state: "checking" });
    const cases: CheckedCase[] = [];
    for (const c of proposed) {
      this.stopIfAborted(job, signal);
      try {
        const check = await adapter.check({ recipe: job.input.recipe, parameters: { ...job.input.values, ...c.set } });
        cases.push({ ...c, check });
      } catch (error) {
        if (!(error instanceof ProducerUnavailable)) throw error;
        cases.push({ ...c, check: null, unchecked: { code: error.refusal, message: error.message } });
      }
    }
    this.stopIfAborted(job, signal);
    return cases;
  }

  private abortRunning(job: AgentJob, reason: StopReason): void {
    if (this.running?.id === job.id) this.running.abort.abort(reason);
  }

  /** Ends the job as its stop asked (cancelled, or failed on a timeout), and stops its run. A closing engine records nothing. */
  private stopIfAborted(job: AgentJob, signal: AbortSignal): void {
    if (!signal.aborted) return;
    const reason = signal.reason as StopReason;
    if (reason === "cancel") this.end(job, "cancelled", "Cancelled while it ran.");
    if (reason === "timeout") this.end(job, "failed", `The session took longer than ${describeMs(this.options.timeoutMs)} and was stopped.`);
    throw new Ended();
  }

  private update(job: AgentJob, patch: Partial<AgentJob>): void {
    Object.assign(job, patch);
    this.changed(job);
  }

  private end(job: AgentJob, state: AgentJobState, error: string | null, result: VariationsResult | ComposeResult | null = null): void {
    Object.assign(job, { state, error, result, endedAt: new Date().toISOString() });
    this.changed(job, true);
  }

  /** Announces the job and writes it down; an ended job is committed, so the store keeps what each session proposed. */
  private changed(job: AgentJob, ended = false): void {
    const copy = structuredClone(job);
    this.options.emit(copy);
    this.write(() => this.options.store.writeJson(`${DIR}/${job.id}.json`, copy));
  }

  private write(step: () => Promise<unknown>): void {
    this.writes = this.writes.then(step).catch((error: unknown) => this.log(`Agent lane write failed: ${(error as Error).message}`));
  }

  private log(message: string): void {
    (this.options.log ?? console.error)(message);
  }
}

function describeMs(ms: number): string {
  return ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000} minute${ms === 60_000 ? "" : "s"}` : `${ms} ms`;
}
