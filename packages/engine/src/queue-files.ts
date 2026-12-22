import type { Job } from "@homestudio/contract/api";
import type { QueueRecord, SavedQueue } from "./films";
import { Store, StoreError } from "./store";
import { pidAlive } from "./process";

const JOBS = "queue/jobs.json";
const HISTORY = "queue/history.jsonl";
const LOCK = "queue/engine.json";

/** Another engine runs this store's queue. Two would film the same jobs. */
export class StoreBusy extends Error {
  constructor(
    readonly pid: number,
    readonly port: number | null,
    root: string,
  ) {
    super(`Another HomeStudio engine (pid ${pid}${port ? ` on :${port}` : ""}) runs the queue in ${root}. Stop it, or give this engine its own store with HOMESTUDIO_STORE.`);
    this.name = "StoreBusy";
  }
}

export interface QueueFilesOptions {
  port: number;
  pid?: number;
  alive?: (pid: number) => boolean;
  /** How long to wait for a live holder to let go: tsx watch starts the new engine while the old one closes. */
  waitMs?: number;
  log?: (message: string) => void;
}

/**
 * The queue's files in the store (HomeStudio#11): the live jobs, rewritten on every change, and one
 * line of history per job that ended. Writes are coalesced and in order: the newest list wins.
 * The engine claims `engine.json` at start; every write claims too, which is then a no-op.
 */
export class QueueFiles implements QueueRecord {
  private readonly pid: number;
  private readonly alive: (pid: number) => boolean;
  private readonly waitMs: number;
  private readonly log: (message: string) => void;
  private claimed: Promise<void> | null = null;
  private pending: Job[] | null = null;
  private writing: Promise<void> | null = null;
  private appends: Promise<void> = Promise.resolve();
  /** The history's last line was cut short by a crash, so the next one must start on a line of its own. */
  private torn = false;
  /** Let go of: a write now would claim the store again, under the next engine. */
  private closed = false;

  constructor(
    private readonly store: Store,
    private readonly options: QueueFilesOptions,
  ) {
    this.pid = options.pid ?? process.pid;
    this.alive = options.alive ?? pidAlive;
    this.waitMs = options.waitMs ?? 5_000;
    this.log = options.log ?? ((m) => console.error(m));
  }

  /**
   * Reads what a previous engine left: its live jobs, and the last `keep` that ended; with `keepFailedRenders`, the
   * newest failed renders before those too, oldest first, so a failed request outlives the window and can be tried
   * again. Never creates or claims anything: the engine claims first.
   */
  async load(keep: number, keepFailedRenders = 0): Promise<SavedQueue> {
    if (!this.store.exists()) return { jobs: [], ended: [] };
    const file = await this.store.readJson<{ version?: unknown; jobs?: unknown }>(JOBS);
    if (file !== null && (file.version !== 1 || !Array.isArray(file.jobs))) {
      throw new StoreError(`${this.store.path(JOBS)} isn't a version 1 jobs file. Move it aside to start with an empty queue.`);
    }
    const history = (await this.store.readText(HISTORY)) ?? "";
    this.torn = history !== "" && !history.endsWith("\n");
    const ended: Job[] = [];
    const lines = history.split("\n");
    const parse = (line: string): Job | null => {
      if (!line.trim()) return null;
      try {
        return JSON.parse(line) as Job;
      } catch {
        return null; // a line a crash cut short
      }
    };
    for (const line of lines.slice(-(keep + 1))) {
      const job = parse(line);
      if (job) ended.push(job);
    }
    const window = ended.slice(-keep);
    // Before the window, newest first until enough: a cheap look at the line before parsing it.
    const older: Job[] = [];
    if (keepFailedRenders > 0) {
      for (let i = lines.length - keep - 2; i >= 0 && older.length < keepFailedRenders; i--) {
        const line = lines[i]!;
        if (!line.startsWith('{"kind":"render"') || !line.includes('"state":"failed"')) continue;
        const job = parse(line);
        if (job?.kind === "render" && job.state === "failed") older.push(job);
      }
    }
    return { jobs: (file?.jobs ?? []) as Job[], ended: [...older.reverse(), ...window] };
  }

  /** Makes this engine the store's, or rejects with StoreBusy. Once: later calls share the first. */
  claim(): Promise<void> {
    this.claimed ??= this.take().catch((error: unknown) => {
      this.claimed = null;
      throw error;
    });
    return this.claimed;
  }

  /** Lets go of the store, if `engine.json` still names this engine: what it was handed lands first, and nothing after. */
  async release(): Promise<void> {
    this.closed = true;
    await this.flush();
    if (!this.claimed) return;
    await this.claimed.catch(() => undefined);
    const lock = await this.store.readJson<{ pid?: unknown }>(LOCK).catch(() => null);
    if (lock?.pid === this.pid) await this.store.remove(LOCK);
    this.claimed = null;
  }

  saveJobs(jobs: Job[]): void {
    if (this.closed) return;
    this.pending = structuredClone(jobs);
    this.writing ??= this.drain();
  }

  ended(job: Job): void {
    if (this.closed) return;
    const line = JSON.stringify(job);
    this.appends = this.appends
      .then(() => this.claim())
      .then(async () => {
        await this.store.appendLine(HISTORY, this.torn ? `\n${line}` : line);
        this.torn = false;
      })
      .catch((error: unknown) => this.log(`HomeStudio couldn't write a job's history line: ${String(error)}`));
  }

  /** Waits until everything saved so far is on disk. */
  async flush(): Promise<void> {
    while (this.writing) await this.writing;
    await this.appends;
  }

  private async drain(): Promise<void> {
    try {
      while (this.pending) {
        const jobs = this.pending;
        this.pending = null;
        await this.claim();
        // The history lines handed over before this list land first: a job that ended is then in
        // history before it leaves jobs.json, so a crash between the two writes never loses it.
        await this.appends;
        await this.store.writeJson(JOBS, { version: 1, jobs });
      }
    } catch (error) {
      this.log(`HomeStudio couldn't write ${this.store.path(JOBS)}: ${String(error)}`);
    } finally {
      this.writing = null;
    }
  }

  private async take(): Promise<void> {
    const deadline = Date.now() + this.waitMs;
    const holder = async () => {
      const lock = await this.store.readJson<{ pid?: unknown; port?: unknown }>(LOCK).catch(() => null);
      return { pid: typeof lock?.pid === "number" ? lock.pid : null, port: typeof lock?.port === "number" ? lock.port : null };
    };
    for (let h = await holder(); h.pid !== null && h.pid !== this.pid && this.alive(h.pid); h = await holder()) {
      if (Date.now() >= deadline) throw new StoreBusy(h.pid, h.port, this.store.root);
      await new Promise((r) => setTimeout(r, 100));
    }
    await this.store.writeJson(LOCK, { pid: this.pid, port: this.options.port, startedAt: new Date().toISOString() });
    // Two engines starting at once both wrote; the one whose pid stayed has the store.
    const after = await holder();
    if (after.pid !== this.pid && after.pid !== null) throw new StoreBusy(after.pid, after.port, this.store.root);
  }
}
