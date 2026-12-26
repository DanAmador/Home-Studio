import { type Stats, statSync } from "node:fs";
import { stat } from "node:fs/promises";

/**
 * What the lists read, kept in memory until the files it was made from change (one-look-fast 781). Nothing has to say a file
 * was written: an entry notes the stamp of each file it is made from (`stampOf`) before reading it, and every ask compares
 * them again, which opens no file. So a write by HomeStudio, by hand, by Claude or by another program shows at the next ask.
 */

/** A file or folder as it is now, without opening it: its inode, size and times; `none` when it isn't there. */
export const stampOf = (file: string): Promise<string> => stat(file).then(stampIn, () => "none");

const stampIn = (s: Stats) => `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;

/** `stampOf` answered at once: one look takes microseconds, and an edit takes hundreds, which queue behind each other when each is waited for. */
export function stampNow(file: string): string {
  try {
    return stampIn(statSync(file));
  } catch {
    return "none";
  }
}

/** What an entry notes while it is made. */
export interface Notes {
  /** It is made from `file`, there or not. Called before the file is read: a write during the read then shows at the next ask. */
  file(file: string): Promise<void>;
  /** It is made from something that is no file: `now` answers what it is, asked again at every ask. */
  value(key: string, now: () => string): void;
  /** It isn't to be kept: it says something no file does (a job running now). */
  passing(): void;
}

interface Entry<T> {
  files: Map<string, string>;
  values: Map<string, { was: string; now: () => string }>;
  value: T;
}

export class Remembered<T> {
  private readonly kept = new Map<string, Entry<T>>();
  private readonly making = new Map<string, Promise<unknown>>();

  /**
   * `key`'s entry, made with `make` unless what it was made from is unchanged. Equal asks under way share one making; each
   * still compares the stamps itself, so an ask that follows a write is never answered from before it. Every caller gets a copy of
   * its own. Null, and a making that throws, aren't kept.
   */
  async get(key: string, make: (notes: Notes) => Promise<T>): Promise<T> {
    for (;;) {
      await this.making.get(key)?.catch(() => undefined);
      const kept = this.kept.get(key);
      if (kept && (await current(kept))) return structuredClone(kept.value);
      // Another ask began it while this one looked.
      if (this.making.has(key)) continue;
      const made = this.make(key, make);
      this.making.set(key, made);
      try {
        return structuredClone(await made);
      } finally {
        this.making.delete(key);
      }
    }
  }

  /** Forgets every entry whose key `there` doesn't have: a composition, render or recording that is gone. */
  only(there: ReadonlySet<string>): void {
    for (const key of this.kept.keys()) if (!there.has(key)) this.kept.delete(key);
  }

  private async make(key: string, make: (notes: Notes) => Promise<T>): Promise<T> {
    const files = new Map<string, string>();
    const values: Entry<T>["values"] = new Map();
    let keep = true;
    this.kept.delete(key);
    const value = await make({
      // The first stamp stands: a file noted twice was read after the first.
      file: async (file) => {
        if (files.has(file)) return;
        const stamp = await stampOf(file);
        if (!files.has(file)) files.set(file, stamp);
      },
      value: (name, now) => void values.set(name, { was: now(), now }),
      passing: () => void (keep = false),
    });
    if (keep && value !== null) this.kept.set(key, { files, values, value });
    return value;
  }
}

async function current<T>(entry: Entry<T>): Promise<boolean> {
  for (const { was, now } of entry.values.values()) if (now() !== was) return false;
  return (await Promise.all([...entry.files].map(async ([file, was]) => (await stampOf(file)) === was))).every(Boolean);
}
