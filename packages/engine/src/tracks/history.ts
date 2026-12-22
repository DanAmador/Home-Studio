import { randomUUID } from "node:crypto";
import type { TrackEdits } from "@homestudio/contract/tracks";
import { editing, type EditBy } from "../compositions/edits";
import type { Store } from "../store";
import { readEdits, TrackError, writeEdits } from "./edits";

/**
 * Undo and a log for the owner's edits on a recording's tracks (HomeStudio map prep-recipes, ticket 180), the way a
 * composition's edits have them (`compositions/edits.ts`) and as simply:
 *
 * - **A command per change.** What `recording-edits/<folder>/<file>.json` was before and is after, one command on the
 *   recording's undo stack. Undo writes its before, Redo its after. The stacks (the newest `limit` commands, Undo's and
 *   Redo's together) are kept in `recording-edits/<folder>/<file>.undo.json` beside the edits, written whole and atomically
 *   after each change and read the first time a recording's stacks are asked for, so they outlast a restart (ticket 190).
 *   A missing or unreadable file is empty stacks.
 * - **Never over what moved.** Undo and Redo only write when the file still holds what the command left. A prep run's
 *   re-lay, a recording moved or any other writer makes it 409, and `forget` lets the stacks go (a re-lay does).
 * - **The log**, `recording-edits/<folder>/<file>.log.jsonl` beside the edits, only ever appended: each edit, undo and
 *   redo with who made it. It goes where the edits go when the recording moves or is removed.
 */

export interface TrackEditEntry {
  id: string;
  at: string;
  kind: "edit" | "undo" | "redo";
  label: string;
  by: EditBy;
  tool?: string;
  /** A run's edit (352): its run and item. */
  run?: string;
  item?: string;
  /** For an undo or a redo: the edit it takes back or brings back. */
  of?: string;
}

export const logFile = (rec: string): string => `recording-edits/${rec}.log.jsonl`;

interface Command {
  id: string;
  label: string;
  before: TrackEdits;
  after: TrackEdits;
}

interface Stacks {
  undo: Command[];
  redo: Command[];
}

const same = (a: TrackEdits, b: TrackEdits): boolean => JSON.stringify(a) === JSON.stringify(b);

export const stacksFile = (rec: string): string => `recording-edits/${rec}.undo.json`;

const isCommand = (c: unknown): c is Command => {
  const x = c as Command | null;
  return typeof x === "object" && x !== null && typeof x.id === "string" && typeof x.label === "string" && typeof x.before === "object" && x.before !== null && typeof x.after === "object" && x.after !== null;
};

export class TrackEditHistory {
  private readonly stacks = new Map<string, Stacks>();
  /** The stacks' file writes and removals, one after another so the newest lands last. */
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: Store,
    private readonly options: { now?: () => Date; limit?: number } = {},
  ) {}

  private async stack(rec: string): Promise<Stacks> {
    const had = this.stacks.get(rec);
    if (had) return had;
    let read: Partial<Stacks> | null = null;
    try {
      read = JSON.parse((await this.store.readText(stacksFile(rec))) ?? "null") as Partial<Stacks> | null;
    } catch {
      // Unreadable or not JSON: empty stacks.
    }
    const ok = Array.isArray(read?.undo) && Array.isArray(read?.redo) && read.undo.every(isCommand) && read.redo.every(isCommand);
    // Another call may have read them while this one did.
    const s = this.stacks.get(rec) ?? (ok ? { undo: read!.undo!, redo: read!.redo! } : { undo: [], redo: [] });
    this.stacks.set(rec, s);
    return s;
  }

  /** Writes a recording's stacks as they are now, or removes the file when they are empty. A failed write leaves them in memory only. */
  private save(rec: string): Promise<void> {
    this.saving = this.saving.then(async () => {
      const s = this.stacks.get(rec);
      try {
        if (!s || (s.undo.length === 0 && s.redo.length === 0)) await this.store.remove(stacksFile(rec));
        else await this.store.writeText(stacksFile(rec), `${JSON.stringify(s)}\n`);
      } catch (error) {
        console.warn(`Could not keep the track-edit Undo of ${rec}: ${(error as Error).message}`);
      }
    });
    return this.saving;
  }

  private async log(rec: string, entry: Pick<TrackEditEntry, "kind" | "label" | "of">): Promise<TrackEditEntry> {
    const who = editing.getStore();
    const full: TrackEditEntry = { id: randomUUID(), at: (this.options.now?.() ?? new Date()).toISOString(), by: who?.by ?? "studio", ...(who?.tool ? { tool: who.tool } : {}), ...(who?.by === "run" && who.run ? { run: who.run, ...(who.item ? { item: who.item } : {}) } : {}), ...entry };
    await this.store.appendLine(logFile(rec), JSON.stringify(full));
    return full;
  }

  /** Keeps a change the owner made: `before` as the file was, `after` as it is now (already written). A change that changed nothing is none. Call it where the edits are written, one writer at a time. */
  async record(rec: string, label: string, before: TrackEdits, after: TrackEdits): Promise<TrackEditEntry | null> {
    if (same(before, after)) return null;
    const entry = await this.log(rec, { kind: "edit", label });
    const s = await this.stack(rec);
    s.undo.push({ id: entry.id, label, before, after });
    s.redo = [];
    const limit = this.options.limit ?? 100;
    if (s.undo.length > limit) s.undo.splice(0, s.undo.length - limit);
    await this.save(rec);
    return entry;
  }

  /** What Undo would take back, and what Redo would bring back. */
  async next(rec: string): Promise<{ undo: string | null; redo: string | null }> {
    const s = await this.stack(rec);
    return { undo: s.undo.at(-1)?.label ?? null, redo: s.redo.at(-1)?.label ?? null };
  }

  /** Lets go of a recording's stacks, and their file: what they would write no longer matches the edits. The file is gone once the returned promise settles. */
  forget(rec: string): Promise<void> {
    this.stacks.set(rec, { undo: [], redo: [] });
    return this.save(rec);
  }

  async undo(rec: string): Promise<{ edits: TrackEdits; undid: string }> {
    const s = await this.stack(rec);
    const command = s.undo.at(-1);
    if (!command) throw new TrackError(404, "Nothing to undo on this recording's tracks.");
    const edits = await this.write(rec, command.after, command.before);
    s.undo.pop();
    s.redo.push(command);
    await this.save(rec);
    await this.log(rec, { kind: "undo", label: command.label, of: command.id });
    return { edits, undid: command.label };
  }

  async redo(rec: string): Promise<{ edits: TrackEdits; redid: string }> {
    const s = await this.stack(rec);
    const command = s.redo.at(-1);
    if (!command) throw new TrackError(404, "Nothing to redo on this recording's tracks.");
    const edits = await this.write(rec, command.before, command.after);
    s.redo.pop();
    s.undo.push(command);
    await this.save(rec);
    await this.log(rec, { kind: "redo", label: command.label, of: command.id });
    return { edits, redid: command.label };
  }

  /** Writes `to` over the file when it still holds `from`; otherwise the stacks are let go and it is a 409. */
  private async write(rec: string, from: TrackEdits, to: TrackEdits): Promise<TrackEdits> {
    const now = await readEdits(this.store, rec);
    if (!same(now, from)) {
      await this.forget(rec);
      throw new TrackError(409, "This recording's track edits changed since (a prep run, a move or another change), so there is nothing here to undo or redo.");
    }
    await writeEdits(this.store, to);
    return to;
  }

  /** The log, newest last; the last `limit` entries when given. */
  async entries(rec: string, limit?: number): Promise<TrackEditEntry[]> {
    const text = (await this.store.readText(logFile(rec))) ?? "";
    const all = text
      .split("\n")
      .filter((l) => l.trim() !== "")
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as TrackEditEntry];
        } catch {
          return [];
        }
      });
    return limit === undefined ? all : all.slice(-limit);
  }
}

const histories = new WeakMap<Store, TrackEditHistory>();

/** The one history a store's track edits have: the routes and anything else that writes the owner's edits share it. */
export function historyOf(store: Store): TrackEditHistory {
  let h = histories.get(store);
  if (!h) histories.set(store, (h = new TrackEditHistory(store)));
  return h;
}
