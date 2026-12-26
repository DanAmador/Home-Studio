import { AsyncLocalStorage } from "node:async_hooks";
import { writeAtomic } from "./atomic";
import { appendFile, mkdir, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { CompositionError } from "./record";
import { keptBytes } from "../kept-files";
import { mapLimit } from "../map-limit";
import { stampNow } from "../remembered";
import { MADE } from "../store";

/**
 * A composition's edits: Undo and Redo as runtime commands, and a log
 * of who changed what. No git: the files are the truth, and the engine remembers what each edit changed.
 *
 * - **A command per edit.** `record` compares the composition's files with the last ones it knew (its baseline,
 *   read when the composition is first touched) and, if any differ, keeps what each changed file was before and is
 *   after as one command on the composition's undo stack. Undo writes a command's before, Redo its after.
 * - **Runtime only.** The stacks are the engine's memory: the newest `limit` commands, gone when it restarts.
 * - **A follow** (the engine following a composition inside this one) is a command Undo passes over and that leaves
 *   Redo as it was: it isn't anyone's change to take back.
 * - **Outside changes** (Claude writing a file, the owner's editor) are a command of their own (`outside`), recorded
 *   before the next edit when the files' sizes or times say they moved (`stale`), so none hides inside another edit.
 * - **The log**, `edits.jsonl` in the composition's folder, only ever appended: each edit, undo and redo, who made
 *   it, the comment it answers, Claude's turn. A comment's "Answered by", the history's head and a render's
 *   provenance are read from it.
 */

export type EditKind = "edit" | "follow" | "outside" | "undo" | "redo";
/**
 * `studio`: the owner's page. `agent`: an MCP tool (`tool`). `claude`: an MCP tool while Claude's drawer runs a turn (`turn`).
 * `run`: a workflow run's item called the tool (`run`, `item`, `node`; 352). The log keeps these words; `madeByOfEdit` (made-by.ts) reads them as a MadeBy.
 */
export type EditBy = "studio" | "agent" | "claude" | "run" | "engine" | "outside";

/** The run's item a run's call was made for (352): what an edit, a track edit or a range keeps of it. */
export interface RunAt {
  run?: string;
  item?: string;
  node?: string;
  workflow?: string;
  promptHash?: string;
}

export interface EditEntry {
  id: string;
  at: string;
  kind: EditKind;
  label: string;
  by: EditBy;
  tool?: string;
  turn?: number;
  /** A run's edit (`by: "run"`): its run, item and node. */
  run?: string;
  item?: string;
  node?: string;
  promptHash?: string;
  answers?: string;
  /** The files it changed, relative to the composition's folder. */
  files: string[];
  /** For an undo or a redo: the edit it takes back or brings back. */
  of?: string;
}

/** Who is editing, for the length of a request: the engine's request hook sets it from the tool and run headers (made-by.ts). Unset is the engine's own work outside a request; the edit log reads that as the owner's page, as before. */
export interface Editing extends RunAt {
  by: EditBy;
  tool?: string;
}
export const editing = new AsyncLocalStorage<Editing>();

/** What an entry keeps of a run's call. */
const runOf = (who: Editing): RunAt =>
  who.by !== "run" ? {} : Object.fromEntries(Object.entries({ run: who.run, item: who.item, node: who.node, promptHash: who.promptHash }).filter(([, v]) => typeof v === "string" && v));

export const LOG = "edits.jsonl";
/**
 * What the composition goes out as and which take ships (`delivery.ts`). Not part of its history: picking the
 * take that ships doesn't change the cut, so it must not be an edit, and must not make a render read
 * "edited since this render" (HomeStudio#118).
 */
export const DELIVERY = "delivery.json";

/** The folders and files of a composition that aren't its history (the store's .gitignore leaves them out too). */
const SKIPPED_DIRS = new Set(["shots", ".hyper", MADE, "audio", "refs", "snapshots", "renders", ".thumbnails", ".transcode-cache", ".waveform-cache", "node_modules", ".git"]);
const KEPT_STUDIO = new Set(["studio-manual-edits.json", "studio-motion.json"]);
const skippedFile = (rel: string) => rel === LOG || rel === DELIVERY || /^index\..+\.html$/.test(rel) || /\.(mp4|tmp)$/.test(rel) || path.basename(rel) === ".DS_Store";

/** A composition's files as its history holds them, by their path in its folder. */
export async function filesOf(folder: string): Promise<Map<string, Buffer>> {
  const paths = await pathsOf(folder);
  const read = await mapLimit(paths, 16, (rel) => keptBytes(path.join(folder, rel)));
  return new Map(paths.map((rel, i) => [rel, read[i]!]));
}

async function pathsOf(folder: string, dir = ""): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(path.join(folder, dir), { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) {
      // HyperFrames Studio's own folders (its backups) aren't the composition's.
      if ((dir === "" && SKIPPED_DIRS.has(e.name)) || dir === ".hyperframes") continue;
      out.push(...(await pathsOf(folder, rel)));
    } else if (e.isFile()) {
      if (dir === ".hyperframes" && !KEPT_STUDIO.has(e.name)) continue;
      if (!skippedFile(rel)) out.push(rel);
    }
  }
  return out;
}

/** Each file's stamp: what tells cheaply that the files moved since. */
async function signatureOf(folder: string): Promise<string> {
  return (await pathsOf(folder)).sort().map((rel) => `${rel}:${stampNow(path.join(folder, rel))}`).join("\n");
}

interface Command {
  id: string;
  label: string;
  follow: boolean;
  /** Each changed file as it was before and is after; null where there was or is none. */
  before: Map<string, Buffer | null>;
  after: Map<string, Buffer | null>;
}

interface State {
  baseline: Map<string, Buffer>;
  signature: string;
  undo: Command[];
  redo: Command[];
  head: string | null;
  /** The head the undo stack starts from: the log's last entry when the composition was first touched, or the last command let go. */
  start: string | null;
  /** Bundles running (`bundle`): nothing is let go past the limit until they are merged, so none loses its first state. */
  bundling: number;
}

export interface EditsOptions {
  now?: () => Date;
  /** The number of Claude's turn running on the composition, if one is. */
  turnOf?: (name: string) => number | null;
  /** The commands kept per composition. */
  limit?: number;
}

let counter = 0;

export class Edits {
  private states = new Map<string, State>();
  private readonly now: () => Date;
  private readonly limit: number;

  constructor(
    private readonly folderOf: (name: string) => string,
    private readonly options: EditsOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.limit = options.limit ?? 200;
  }

  /** Whether the files moved since the engine last knew them: a change made outside it. */
  async stale(name: string): Promise<boolean> {
    const state = await this.state(name);
    return (await signatureOf(this.folderOf(name))) !== state.signature;
  }

  /** A file as it was before the change being made; null where there was none. */
  async before(name: string, file: string): Promise<string | null> {
    return (await this.state(name)).baseline.get(file)?.toString("utf8") ?? null;
  }

  /** Records an edit: what changed since the baseline, one command and one line of the log. Null when nothing changed. */
  async record(name: string, label: string, options: { follow?: boolean; by?: EditBy; answers?: string } = {}): Promise<EditEntry | null> {
    return this.capture(name, label, options.follow ? "follow" : "edit", options);
  }

  /**
   * A composition made (a copy of another): its files as they are now are where its history starts. Logged as
   * its first edit; there's nothing before it for Undo to go back to.
   */
  async created(name: string, label: string): Promise<EditEntry> {
    this.states.delete(name);
    const state = await this.state(name);
    const who = this.by();
    const entry = await this.log_(name, state, { kind: "edit", label, by: who.by, ...(who.tool ? { tool: who.tool } : {}), ...runOf(who), files: [...state.baseline.keys()].sort() });
    state.start = entry.id;
    return entry;
  }

  /** Takes back what was written since the last change: an edit refused once its files were written. */
  async takeBack(name: string): Promise<void> {
    const state = await this.state(name);
    const files = new Map<string, Buffer | null>([...state.baseline]);
    for (const [file, content] of await filesOf(this.folderOf(name))) {
      const was = state.baseline.get(file);
      if (!was) files.set(file, null);
      else if (was.equals(content)) files.delete(file);
    }
    await this.apply(name, state, files);
  }

  /** Records what changed behind the engine's back as a command of its own. */
  async outside(name: string, label: string | ((files: string[]) => string) = "changed outside HomeStudio", by: EditBy = "outside"): Promise<EditEntry | null> {
    return this.capture(name, label, "outside", { by });
  }

  /** The change Undo would take back: the newest command that isn't a follow. */
  undoable(name: string): { id: string; label: string } | null {
    const top = this.states.get(name)?.undo.findLast((c) => !c.follow);
    return top ? { id: top.id, label: top.label } : null;
  }

  /** The changes Redo would bring back, the next one first. */
  redos(name: string): { id: string; label: string }[] {
    return (this.states.get(name)?.redo ?? []).map((c) => ({ id: c.id, label: c.label })).reverse();
  }

  /** The change Redo would bring back. */
  redoable(name: string): { id: string; label: string } | null {
    return this.redos(name)[0] ?? null;
  }

  async undo(name: string): Promise<EditEntry> {
    const state = await this.state(name);
    const at = state.undo.findLastIndex((c) => !c.follow);
    if (at < 0) throw new CompositionError(409, `"${name}" has nothing to undo.`);
    const [command] = state.undo.splice(at, 1);
    await this.apply(name, state, command!.before);
    state.redo.push(command!);
    return this.log_(name, state, { kind: "undo", label: command!.label, ...this.byOf(), files: [...command!.before.keys()], of: command!.id });
  }

  async redo(name: string): Promise<EditEntry> {
    const state = await this.state(name);
    const command = state.redo.pop();
    if (!command) throw new CompositionError(409, `"${name}" has nothing to redo.`);
    await this.apply(name, state, command.after);
    state.undo.push(command);
    return this.log_(name, state, { kind: "redo", label: command.label, ...this.byOf(), files: [...command.after.keys()], of: command.id });
  }

  /**
   * Undoes Claude's turn as one change: the commands after `from` up to `to` merged into one, so Redo brings the
   * turn back whole. Refused when anything but a follow came after `to`, or when the commands are gone (a restart).
   */
  async undoTurn(name: string, from: string | null, to: string, label: string): Promise<EditEntry> {
    const state = await this.state(name);
    const end = state.undo.findIndex((c) => c.id === to);
    const start = from === null ? -1 : state.undo.findIndex((c) => c.id === from);
    if (end < 0 || (start < 0 && from !== state.start))
      throw new CompositionError(409, `"${name}" no longer holds that turn's changes: the engine restarted since, and Undo keeps only what it did since then.`);
    const since = state.undo.slice(end + 1).filter((c) => !c.follow);
    if (since.length > 0) throw new CompositionError(409, `"${name}" changed after that turn (${since[0]!.label}): undo that first, or ask Claude to put it back.`);
    const turn = state.undo.slice(start + 1, end + 1).filter((c) => !c.follow);
    if (turn.length === 0) throw new CompositionError(409, `That turn changed nothing to undo.`);
    const merged: Command = { id: this.newId(), label, follow: false, before: new Map(), after: new Map() };
    for (const c of turn) {
      for (const [file, was] of c.before) if (!merged.before.has(file)) merged.before.set(file, was);
      for (const [file, is] of c.after) merged.after.set(file, is);
    }
    state.undo = state.undo.filter((c) => !turn.includes(c));
    await this.apply(name, state, merged.before);
    state.redo.push(merged);
    return this.log_(name, state, { kind: "undo", label, by: this.by().by, files: [...merged.before.keys()], of: merged.id });
  }

  /**
   * Runs `run`, whose edits of this composition (each one its own command and line of the log) are then one command
   * Undo takes back whole and Redo brings back whole, called `label`. Nothing outside the composition's own queue
   * is waited for: run it where no one else is editing the composition, as a composition just made is. Nothing is let
   * go past the limit while it runs (the first command's before would go with it), only once they are one; a follow
   * among them stays a follow of its own, which Undo passes over as ever.
   */
  async bundle<T>(name: string, label: string, run: () => Promise<T>): Promise<T> {
    const state = await this.state(name);
    const before = state.undo.at(-1)?.id ?? null;
    state.bundling++;
    try {
      const result = await run();
      const at = before === null ? -1 : state.undo.findIndex((c) => c.id === before);
      const made = state.undo.slice(at + 1).filter((c) => !c.follow);
      if (made.length > 1) {
        const merged: Command = { id: made.at(-1)!.id, label, follow: false, before: new Map(), after: new Map() };
        for (const c of made) {
          for (const [file, was] of c.before) if (!merged.before.has(file)) merged.before.set(file, was);
          for (const [file, is] of c.after) merged.after.set(file, is);
        }
        // Where its last command was, the follows left where they were.
        state.undo = state.undo.flatMap((c) => (c === made.at(-1) ? [merged] : made.includes(c) ? [] : [c]));
      }
      return result;
    } finally {
      state.bundling--;
      if (state.bundling === 0) this.trim(state);
    }
  }

  /** The oldest commands let go past the limit; Undo starts after the last of them. */
  private trim(state: State): void {
    if (state.undo.length > this.limit) state.start = state.undo.splice(0, state.undo.length - this.limit).at(-1)!.id;
  }

  /** The id of the composition's last entry: from memory, else the log's last line. */
  async head(name: string): Promise<string | null> {
    const kept = this.states.get(name);
    if (kept) return kept.head;
    const entries = await this.log(name);
    return entries.at(-1)?.id ?? null;
  }

  /** Every entry of the composition's log, oldest first. */
  async log(name: string): Promise<EditEntry[]> {
    const text = await readFile(path.join(this.folderOf(name), LOG), "utf8").catch(() => "");
    const entries: EditEntry[] = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        entries.push(JSON.parse(line) as EditEntry);
      } catch {
        /* a line cut short by a crash */
      }
    }
    return entries;
  }

  /** The log's first entry, read without the rest (352 R5: what made the composition); null for none, or a first line cut short. */
  async first(name: string): Promise<EditEntry | null> {
    const file = await open(path.join(this.folderOf(name), LOG), "r").catch(() => null);
    if (!file) return null;
    try {
      const buffer = Buffer.alloc(16384);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      const line = buffer.subarray(0, bytesRead).toString("utf8").split("\n")[0] ?? "";
      return JSON.parse(line) as EditEntry;
    } catch {
      return null;
    } finally {
      await file.close();
    }
  }

  /** Forgets a composition: removed, or renamed. */
  forget(name: string): void {
    this.states.delete(name);
  }

  private by(): Editing {
    return editing.getStore() ?? { by: "studio" };
  }

  /** Who an undo or redo is by, with a run's item when a run asked for it. */
  private byOf(): Pick<EditEntry, "by" | "tool" | "run" | "item" | "node" | "promptHash"> {
    const who = this.by();
    return { by: who.by, ...(who.by === "run" && who.tool ? { tool: who.tool } : {}), ...runOf(who) };
  }

  private async state(name: string): Promise<State> {
    let state = this.states.get(name);
    if (!state) {
      const folder = this.folderOf(name);
      const head = (await this.log(name)).at(-1)?.id ?? null;
      state = { baseline: await filesOf(folder), signature: await signatureOf(folder), undo: [], redo: [], head, start: head, bundling: 0 };
      this.states.set(name, state);
    }
    return state;
  }

  private async capture(name: string, label: string | ((files: string[]) => string), kind: "edit" | "follow" | "outside", options: { by?: EditBy; answers?: string }): Promise<EditEntry | null> {
    const state = await this.state(name);
    const folder = this.folderOf(name);
    const now = await filesOf(folder);
    const command: Command = { id: this.newId(), label: "", follow: kind === "follow", before: new Map(), after: new Map() };
    for (const [file, is] of now) {
      const was = state.baseline.get(file);
      if (!was || !was.equals(is)) {
        command.before.set(file, was ?? null);
        command.after.set(file, is);
      }
    }
    for (const [file, was] of state.baseline) if (!now.has(file)) (command.before.set(file, was), command.after.set(file, null));
    state.signature = await signatureOf(folder);
    if (command.before.size === 0) return null;
    const files = [...command.before.keys()].sort();
    command.label = typeof label === "string" ? label : label(files);
    // An edit to a folder that held nothing made the composition: nothing before it to go back to.
    const made = state.baseline.size === 0;
    state.baseline = now;
    // Undo starts after it: a turn that began on it goes back to it.
    if (made) state.start = command.id;
    else state.undo.push(command);
    if (state.bundling === 0) this.trim(state);
    if (kind !== "follow") state.redo = [];
    const who = this.by();
    const turn = who.by === "agent" ? (this.options.turnOf?.(name) ?? null) : null;
    return this.log_(
      name,
      state,
      {
        kind,
        label: command.label,
        by: options.by ?? (turn !== null ? "claude" : kind === "follow" ? "engine" : who.by),
        ...(who.tool && kind !== "follow" ? { tool: who.tool } : {}),
        ...(turn !== null && kind !== "follow" ? { turn } : {}),
        ...(kind !== "follow" && !options.by ? runOf(who) : {}),
        ...(options.answers ? { answers: options.answers } : {}),
        files,
      },
      command.id,
    );
  }

  /** Writes files as a command says they were or are, and moves the baseline with them. */
  private async apply(name: string, state: State, files: Map<string, Buffer | null>): Promise<void> {
    const folder = this.folderOf(name);
    for (const [file, content] of files) {
      const full = path.join(folder, file);
      if (content === null) {
        await rm(full, { force: true });
        state.baseline.delete(file);
      } else {
        await mkdir(path.dirname(full), { recursive: true });
        await writeAtomic(full, content);
        state.baseline.set(file, content);
      }
    }
    state.signature = await signatureOf(folder);
  }

  private newId(): string {
    return `e-${this.now().getTime().toString(36)}-${(counter++).toString(36)}`;
  }

  private async log_(name: string, state: State, entry: Omit<EditEntry, "id" | "at">, id = this.newId()): Promise<EditEntry> {
    const full: EditEntry = { id, at: this.now().toISOString(), ...entry };
    await appendFile(path.join(this.folderOf(name), LOG), `${JSON.stringify(full)}\n`);
    state.head = id;
    return full;
  }
}
