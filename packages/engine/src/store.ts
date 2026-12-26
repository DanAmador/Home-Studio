import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { appendFile, cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { keepWritten, keptText } from "./kept-files";
import { stampNow } from "./remembered";
import { replaceFile } from "./replace-file";

/** Whether `dir` goes through a file below `root`: Windows answers ENOENT where Mac and Linux say ENOTDIR (764), and that is an error, not an empty folder. */
function throughFile(dir: string, root: string): boolean {
  for (let at = path.dirname(dir); at.startsWith(root) && at !== root; at = path.dirname(at)) {
    const info = statSync(at, { throwIfNoEntry: false });
    if (info) return !info.isDirectory();
  }
  return false;
}

/** The pictures `hyperframes snapshot` takes in a composition's folder (a Claude session looking at a moment): never history. */
export const SNAPSHOTS = "compositions/*/snapshots/";
/**
 * Where a composition's folder holds the scene copies a run makes: a format's or a language's in `formats/`, a range's in
 * `range/`. Never history, never the owner's. No dot in front: HyperFrames refuses a scene file inside a hidden folder.
 */
export const MADE = "homestudio-made";
/** The store's .gitignore, for the owner's own checkpoints (HomeStudio commits nothing): media stays out of git, and so do the queue's working state, agent sessions' raw transcripts, the connected accounts' tokens, what a composition copies in from its shots and HomeStudio (it can be copied again), and its snapshots. */
const IGNORED = `*.mp4\nlibrary/\nqueue/\nagents/*.jsonl\nconversations/\nconnections/\ncompositions/*/shots/\ncompositions/*/.hyper/\ncompositions/*/${MADE}/\n${SNAPSHOTS}\n`;
const LAYOUT = ["compositions", "renders", "producers", "queue"];

/** The file that says which version of the app wrote the store. */
export const STORE_FILE = "store.json";

/** One upgrade: takes the store from `to - 1` to `to`. `touches` lists the store-relative paths it will change; they are copied to `.upgrade-backups/` first. */
export interface StoreUpgrade {
  to: number;
  touches: string[];
  run(store: Store): Promise<void>;
}

/** The upgrade steps, in order, each `to` one more than the one before. None yet: version 1 is the store as kept before versions existed. Add a step here, and raise nothing else: the version is the last step's `to`. */
export const UPGRADES: StoreUpgrade[] = [];

export const storeVersion = (steps: StoreUpgrade[] = UPGRADES): number => steps.at(-1)?.to ?? 1;

export class StoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreError";
  }
}

export interface StoreOptions {
  platform?: NodeJS.Platform;
  rename?: (from: string, to: string) => Promise<void>;
}

/**
 * HomeStudio's store: a folder outside every repo for what HomeStudio makes itself.
 * Nothing creates it but a write, and the first write lays it out. HomeStudio runs no git in it: a composition's edits are its own (`compositions/edits.ts`),
 * and the owner commits the store by hand when they want a checkpoint.
 */
export class Store {
  readonly root: string;
  private ready: Promise<void> | null = null;
  private readonly platform?: NodeJS.Platform;
  private readonly move?: (from: string, to: string) => Promise<void>;
  constructor(root: string, options: StoreOptions = {}) {
    this.root = path.resolve(root);
    this.platform = options.platform;
    this.move = options.rename;
  }

  /** Whether the store has been created. */
  exists(): boolean {
    return existsSync(path.join(this.root, "compositions"));
  }

  /** The absolute path of a store-relative one. Refuses a path that leaves the store. */
  path(rel: string): string {
    const full = path.resolve(this.root, rel);
    if (full !== this.root && !full.startsWith(this.root + path.sep)) throw new StoreError(`"${rel}" is outside the store.`);
    return full;
  }

  /** Creates the store on first use: its folders and .gitignore. Runs once. */
  ensure(): Promise<void> {
    this.ready ??= this.create().catch((error: unknown) => {
      this.ready = null;
      throw error;
    });
    return this.ready;
  }

  async ensureProducer(producer: string): Promise<void> {
    await this.ensure();
    for (const dir of ["experiments", "marks"]) await mkdir(this.path(`producers/${producer}/${dir}`), { recursive: true });
  }

  async readText(rel: string): Promise<string | null> {
    try {
      return await keptText(this.path(rel));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /** The parsed JSON at `rel`, or null when there is no such file. A file that isn't JSON throws: it is never overwritten unread. */
  async readJson<T>(rel: string): Promise<T | null> {
    const text = await this.readText(rel);
    if (text === null) return null;
    try {
      return JSON.parse(text) as T;
    } catch (error) {
      throw new StoreError(`${this.path(rel)} isn't JSON: ${(error as Error).message}`);
    }
  }

  /** The names of the files in a store folder; none when it isn't there. A temp file, in flight or left by a crash, is no store file. */
  async list(relDir: string): Promise<string[]> {
    const dir = this.path(relDir);
    try {
      return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile() && !e.name.endsWith(".tmp")).map((e) => e.name).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && !throughFile(dir, this.root)) return [];
      throw error;
    }
  }

  /** Writes JSON atomically: a reader sees the old file or the new one, never half of one. */
  async writeJson(rel: string, value: unknown): Promise<void> {
    await this.ensure();
    const file = this.path(rel);
    await mkdir(path.dirname(file), { recursive: true });
    const staged = `${file}.${randomUUID()}.tmp`;
    await writeFile(staged, `${JSON.stringify(value, null, 2)}\n`);
    await replaceFile(staged, file, this.platform, this.move);
  }

  /** Writes text atomically, as `writeJson` does. */
  async writeText(rel: string, text: string): Promise<void> {
    await this.ensure();
    const file = this.path(rel);
    await mkdir(path.dirname(file), { recursive: true });
    const staged = `${file}.${randomUUID()}.tmp`;
    await writeFile(staged, text);
    const stamp = stampNow(staged);
    await replaceFile(staged, file, this.platform, this.move);
    keepWritten(file, text, stamp);
  }

  async appendLine(rel: string, line: string): Promise<void> {
    await this.ensure();
    const file = this.path(rel);
    await mkdir(path.dirname(file), { recursive: true });
    await appendFile(file, line.endsWith("\n") ? line : `${line}\n`);
  }

  async remove(rel: string): Promise<void> {
    await rm(this.path(rel), { force: true });
  }

  /** Adds a pattern to the .gitignore of a store made before it was ignored (for the owner's checkpoints). */
  async ignore(pattern: string): Promise<void> {
    await this.ensure();
    const text = (await this.readText(".gitignore")) ?? "";
    if (text.split("\n").includes(pattern)) return;
    await writeFile(this.path(".gitignore"), `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${pattern}\n`);
  }

  private async create(): Promise<void> {
    const fresh = !this.exists();
    for (const dir of LAYOUT) await mkdir(path.join(this.root, dir), { recursive: true });
    const ignore = path.join(this.root, ".gitignore");
    if (!existsSync(ignore)) await writeFile(ignore, IGNORED);
    await this.upgrade(fresh);
  }

  /**
   * Brings the store to this app's version. A store with no version file was made before versions: it is version 1.
   * A store newer than the app is refused, untouched. Each step runs once, after a copy of what it touches; the file
   * is rewritten after every step, so a step that failed runs again next start, from its copy.
   */
  async upgrade(fresh = false, steps: StoreUpgrade[] = UPGRADES): Promise<void> {
    const target = storeVersion(steps);
    const stored = await this.readJson<{ version?: unknown }>(STORE_FILE);
    const found = stored?.version;
    if (stored !== null && (typeof found !== "number" || !Number.isInteger(found) || found < 1)) {
      throw new StoreError(`${this.path(STORE_FILE)} has no valid version, so HomeStudio will not change this store. Fix or remove that file.`);
    }
    let version = typeof found === "number" ? found : 1;
    if (version > target) {
      throw new StoreError(`This store was made by a newer HomeStudio (store version ${version}; this app knows up to ${target}). Update HomeStudio to open it. Nothing was changed.`);
    }
    if (stored === null || fresh) await this.writeVersion(fresh ? target : version);
    if (fresh) return;
    for (const step of steps) {
      if (step.to <= version) continue;
      const backup = `.upgrade-backups/v${version}-to-v${step.to}`;
      for (const rel of step.touches) {
        if (existsSync(this.path(rel))) await cp(this.path(rel), this.path(`${backup}/${rel}`), { recursive: true });
      }
      await step.run(this);
      version = step.to;
      await this.writeVersion(version);
    }
  }

  private async writeVersion(version: number): Promise<void> {
    const file = this.path(STORE_FILE);
    const staged = `${file}.${randomUUID()}.tmp`;
    await writeFile(staged, `${JSON.stringify({ version }, null, 2)}\n`);
    await replaceFile(staged, file, this.platform, this.move);
  }
}
