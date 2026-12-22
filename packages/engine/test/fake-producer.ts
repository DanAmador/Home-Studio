import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { FilmJob, FilmJobRequest } from "@homestudio/contract/api";
import type { CheckRequest, CheckResponse, FilmHooks, FilmOutcome, FilmProgress, FilmRequest, Producer } from "@homestudio/contract";
import type { ResolvedProducer } from "../src/config";
import { FilmQueue, workerOf, type FilmQueueOptions } from "../src/films";
import { manifest } from "./fixtures";

/** A promise a test settles by hand, to hold a check or a film where the queue can't move on. */
export function gate<T = void>() {
  let release!: (value: T) => void;
  const opened = new Promise<T>((resolve) => (release = resolve));
  return { opened, release };
}

export const shotOutcome = (folder: string): FilmOutcome => ({ state: "done", folder, manifest: manifest() });
export const refusal: FilmOutcome = { state: "refused", code: "busy", message: "The Editor is in Play." };

/** A Producer that answers what a test scripts and records what it was asked, and how many calls overlapped. */
export class FakeProducer implements Producer {
  checks: CheckRequest[] = [];
  films: FilmRequest[] = [];
  checkAnswer: () => Promise<CheckResponse> | CheckResponse = () => ({ ok: true, problems: [] });
  filmAnswer: (request: FilmRequest, onProgress?: (p: FilmProgress) => void) => Promise<FilmOutcome> | FilmOutcome = (r) => shotOutcome(r.folder);

  constructor(private readonly overlap: { active: number; peak: number; log: string[] }, private readonly name: string) {}

  describe = () => Promise.reject(new Error("not used"));
  catalog = () => Promise.reject(new Error("not used"));
  status = () => Promise.resolve({ ready: true, refusal: null, detail: null });

  async check(request: CheckRequest): Promise<CheckResponse> {
    this.checks.push(request);
    return this.within(`check ${this.name}:${request.recipe}`, () => this.checkAnswer());
  }

  /** The id `film` hands `onStarted`, before it answers. */
  handle = "h-1";
  resumes: { handle: string; request: FilmRequest; notBefore: string | undefined }[] = [];
  resumeAnswer: (request: FilmRequest, onProgress?: (p: FilmProgress) => void) => Promise<FilmOutcome> | FilmOutcome = (r) => shotOutcome(r.folder);
  cancels: string[] = [];

  async film(request: FilmRequest, onProgress?: (p: FilmProgress) => void, hooks?: FilmHooks): Promise<FilmOutcome> {
    this.films.push(request);
    return this.within(`film ${this.name}:${path.basename(request.folder)}`, () => {
      hooks?.onStarted?.(this.handle);
      return this.filmAnswer(request, onProgress);
    });
  }

  async resume(handle: string, request: FilmRequest, onProgress?: (p: FilmProgress) => void, notBefore?: string): Promise<FilmOutcome> {
    this.resumes.push({ handle, request, notBefore });
    return this.within(`resume ${this.name}:${path.basename(request.folder)}`, () => this.resumeAnswer(request, onProgress));
  }

  async cancel(handle: string): Promise<string> {
    this.cancels.push(handle);
    return `Asked to cancel ${handle}.`;
  }

  private async within<T>(what: string, run: () => Promise<T> | T): Promise<T> {
    this.overlap.log.push(what);
    this.overlap.peak = Math.max(this.overlap.peak, ++this.overlap.active);
    try {
      return await run();
    } finally {
      this.overlap.active--;
    }
  }
}

/** A whole FilmJob as the queue would hold it; tests override what they need. Later tasks add their fields here, once. */
export function filmJob(over: Partial<FilmJob> = {}): FilmJob {
  const producer = over.producer ?? "a";
  return {
    kind: "film",
    lane: "films",
    id: randomUUID(),
    producer,
    recipe: "cover",
    parameters: { seconds: 2 },
    shot: "one",
    state: "queued",
    attempts: 0,
    refusals: [],
    progress: null,
    outcome: null,
    problems: [],
    parent: null,
    requestedBy: "agent",
    worker: workerOf(producer),
    commits: { producer: null, homestudio: null },
    filmStarted: false,
    cancelling: false,
    handle: null,
    enqueuedAt: "2026-10-02T01:00:00.000Z",
    startedAt: null,
    endedAt: null,
    ...over,
  };
}

export const request = (over: Partial<FilmJobRequest> = {}): FilmJobRequest => ({ producer: "a", recipe: "cover", parameters: { seconds: 2 }, ...over });
export const stateOf = (queue: FilmQueue, id: string) => queue.list().find((j) => j.id === id)?.state;
export const until = (check: () => void) => vi.waitFor(check, { interval: 5 });
export const settled = (queue: FilmQueue, ...ids: string[]) =>
  until(() => expect(ids.map((id) => stateOf(queue, id))).not.toContainEqual(expect.stringMatching(/^(queued|checking|filming)$/)));

/** The films tests' shared state and their `setup`. Registers its own beforeEach and afterEach, so call it at a test file's top level. */
export function queueHarness() {
  const state = { shots: "", overlap: { active: 0, peak: 0, log: [] as string[] }, queues: [] as FilmQueue[], events: [] as FilmJob[] };
  beforeEach(async () => {
    state.shots = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-films-")));
    state.overlap = { active: 0, peak: 0, log: [] };
    state.queues = [];
    state.events = [];
  });
  afterEach(() => state.queues.forEach((q) => q.stop()));

  /** A producer "a" with its own shots folder, and optionally a second "b" with another. */
  async function setup(options: FilmQueueOptions = {}, ids: string[] = ["a"]) {
    const registry = new Map<string, { producer: ResolvedProducer; adapter: Producer }>();
    const fakes: Record<string, FakeProducer> = {};
    for (const id of ids) {
      const shotsDir = path.join(state.shots, id);
      await mkdir(shotsDir, { recursive: true });
      fakes[id] = new FakeProducer(state.overlap, id);
      registry.set(id, { producer: { id, name: id, path: path.join(state.shots, `${id}-project`), adapter: "unity", shotsDir, module: null, settings: {} }, adapter: fakes[id]! });
    }
    const queue = new FilmQueue(registry, (job) => state.events.push(job), { retryMs: 5, commitOf: async () => "producer-commit", ...options });
    state.queues.push(queue);
    return { queue, fakes, fake: fakes.a!, shotsDir: (id = "a") => path.join(state.shots, id) };
  }
  return { state, setup };
}
