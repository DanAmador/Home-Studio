import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readlink, rm, symlink } from "node:fs/promises";
import path from "node:path";
import type { StorageRow, StorageRowId } from "@homestudio/contract/api";
import { modelsDir } from "./config";
import { moveFile } from "./replace-file";

/** Snapshots kept per composition: the newest five, the rest go as a new one is taken (696). */
export const KEPT_SNAPSHOTS = 5;

/** Where a composition's snapshots are, in its folder. */
export const SNAPSHOTS = path.join(".hyper", "snapshots");

/**
 * The bytes a file or folder takes, its links counted as links: what removing it frees, never what a link points at (a model
 * linked from a folder of the owner's is the owner's, and stays when the link goes).
 */
export async function bytesOf(at: string): Promise<number> {
  const s = await lstat(at).catch(() => null);
  if (!s) return 0;
  if (!s.isDirectory()) return s.size;
  let n = 0;
  for (const e of await readdir(at).catch(() => [] as string[])) n += await bytesOf(path.join(at, e));
  return n;
}

/** A composition's snapshots beyond the newest `keep` removed, oldest first by when each was taken; answers the bytes freed. */
export async function pruneSnapshots(folder: string, keep = KEPT_SNAPSHOTS): Promise<number> {
  const dir = path.join(folder, SNAPSHOTS);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const taken = await Promise.all(entries.filter((e) => e.isDirectory()).map(async (e) => ({ at: path.join(dir, e.name), when: (await lstat(path.join(dir, e.name))).mtimeMs })));
  taken.sort((a, b) => b.when - a.when);
  let freed = 0;
  for (const old of taken.slice(keep)) {
    freed += await bytesOf(old.at);
    await rm(old.at, { recursive: true, force: true });
  }
  return freed;
}

export interface StorageOptions {
  store: string;
  cacheDir: string;
  /** The caches from before 696 still on the disk (`oldCacheDirs`). */
  oldCaches: string[];
  /** What runs now that a clear of the engine's caches would pull from under it, in words; null when nothing does. */
  busy: () => string | null;
}

const rows: Record<StorageRowId, { label: string; about: string }> = {
  trash: { label: "Trash", about: "What you deleted, kept until you empty it. Clear empties it: nothing in it can be put back after." },
  caches: { label: "Caches", about: "Thumbnails, checks and temp files. Clear removes them; they are made again when needed." },
  snapshots: { label: "Snapshots", about: "Pictures taken of compositions to look at a moment. The newest five of each are kept; Clear removes them all." },
  proxies: { label: "Prep files", about: "Sound and proxies prep made from your recordings. Clear removes them; a later prep makes them again." },
  models: { label: "Models", about: "Speech and vision models, shared by every HomeStudio on this computer. Clear removes them; the next prep that needs one downloads it again." },
  old: { label: "Old caches", about: "Caches from before they moved to the system's cache folder, left in the program's folder or the store. Clear removes them." },
};

/**
 * The Storage panel (696): what takes room, by kind, with its size and a Clear that frees what it says. The trash is the store's
 * own (`.trash`, emptied as Empty trash empties it); the rest is what can be made again.
 */
export class Storage {
  constructor(private readonly o: StorageOptions) {}

  /** The compositions' snapshot folders. */
  private async snapshotDirs(): Promise<string[]> {
    const root = path.join(this.o.store, "compositions");
    const names = await readdir(root, { withFileTypes: true }).catch(() => []);
    return names.filter((e) => e.isDirectory()).map((e) => path.join(root, e.name, SNAPSHOTS)).filter((dir) => existsSync(dir));
  }

  /** The cache's own folders and files but prep's and the models'. */
  private async cacheEntries(): Promise<string[]> {
    const names = await readdir(this.o.cacheDir).catch(() => [] as string[]);
    return names.filter((n) => n !== "prep" && n !== "models").map((n) => path.join(this.o.cacheDir, n));
  }

  /** What the old caches hold but models that could not be moved out (the engine's models may still link to them). */
  private async oldEntries(): Promise<string[]> {
    const out: string[] = [];
    for (const dir of this.o.oldCaches) for (const n of await readdir(dir).catch(() => [] as string[])) if (n !== "models") out.push(path.join(dir, n));
    return out;
  }

  /** The paths a row stands for. */
  private async paths(id: StorageRowId): Promise<string[]> {
    switch (id) {
      case "trash":
        return [path.join(this.o.store, ".trash")];
      case "caches":
        return this.cacheEntries();
      case "snapshots":
        return this.snapshotDirs();
      case "proxies":
        return [path.join(this.o.cacheDir, "prep")];
      case "models":
        // The shared folder, and what this cache still holds from before models were shared.
        return [...new Set([modelsDir(this.o.cacheDir), path.join(this.o.cacheDir, "models")])].filter((dir, i) => i === 0 || existsSync(dir));
      case "old":
        return this.oldEntries();
    }
  }

  /** Each row with its size; the old caches only while there are some. */
  async rows(): Promise<StorageRow[]> {
    const out: StorageRow[] = [];
    for (const id of Object.keys(rows) as StorageRowId[]) {
      const at = await this.paths(id);
      let bytes = 0;
      for (const p of at) bytes += await bytesOf(p);
      if (id === "old" && at.length === 0) continue;
      const where = id === "snapshots" ? path.join(this.o.store, "compositions") : id === "caches" ? this.o.cacheDir : id === "old" ? this.o.oldCaches.filter((d) => existsSync(d)).join(", ") : at[0]!;
      out.push({ id, ...rows[id], bytes, where });
    }
    return out;
  }

  /** Removes what a row holds and answers the bytes freed. The engine's caches wait while something runs that may be reading them. */
  async clear(id: StorageRowId): Promise<{ freed: number } | { busy: string }> {
    if (id !== "trash" && id !== "snapshots") {
      const busy = this.o.busy();
      if (busy) return { busy };
    }
    let freed = 0;
    for (const p of await this.paths(id)) {
      freed += await bytesOf(p);
      await rm(p, { recursive: true, force: true });
    }
    return { freed };
  }
}

/**
 * Moves the caches from before 696 out of the program's folder and the store into the system's cache folder, on start. The
 * store's `.cache` becomes the cache whole when the cache has no folder yet; then each old cache's models move into the cache's
 * `models` (in place of a link to the same model), so nothing is downloaded again. A move across disks can't be a rename: the model
 * is linked from where it is instead, and stays in the Old caches row's folder. What else the old caches hold, Storage clears.
 */
export async function moveOldCaches(cacheDir: string, oldCaches: string[], log: (message: string) => void = () => undefined): Promise<void> {
  for (const old of oldCaches) {
    if (!existsSync(old)) continue;
    if (!existsSync(cacheDir) && path.basename(old) === ".cache") {
      await mkdir(path.dirname(cacheDir), { recursive: true });
      const moved = await moveFile(old, cacheDir).then(() => true, () => false);
      if (moved) {
        log(`The cache moved from ${old} to ${cacheDir}.`);
        continue;
      }
    }
    const from = path.join(old, "models");
    const into = modelsDir(cacheDir);
    for (const name of await readdir(from).catch(() => [] as string[])) {
      if (name.startsWith(".") || name.endsWith(".part")) continue;
      const src = path.join(from, name);
      const dest = path.join(into, name);
      const there = await lstat(dest).catch(() => null);
      if (there && !(there.isSymbolicLink() && path.resolve(path.dirname(dest), await readlink(dest)) === src)) continue;
      await mkdir(into, { recursive: true });
      if (there) await rm(dest, { force: true });
      const moved = await moveFile(src, dest).then(() => true, () => false);
      if (!moved) await symlink(src, dest).catch(() => undefined);
      else log(`The model ${name} moved from ${from} to ${into}.`);
    }
    // An emptied models folder goes, so the old cache holds only what the Old caches row clears.
    if ((await readdir(from).catch(() => ["?"])).length === 0) await rm(from, { recursive: true, force: true });
  }
}

/**
 * Moves the models a store's own cache holds (from before they were shared) into the folder every store shares, file by file, so
 * none is downloaded again. One the shared folder already has stays where it is, for Storage's Clear.
 */
export async function shareModels(cacheDir: string): Promise<void> {
  const from = path.join(cacheDir, "models");
  const into = modelsDir(cacheDir);
  if (from === into) return;
  const move = async (rel: string): Promise<void> => {
    for (const entry of await readdir(path.join(from, rel), { withFileTypes: true }).catch(() => [])) {
      const at = path.join(rel, entry.name);
      if (entry.isDirectory()) {
        await move(at);
        continue;
      }
      const dest = path.join(into, at);
      if (await lstat(dest).catch(() => null)) continue;
      await mkdir(path.dirname(dest), { recursive: true });
      await moveFile(path.join(from, at), dest).catch(() => undefined);
    }
    if ((await readdir(path.join(from, rel)).catch(() => ["?"])).length === 0) await rm(path.join(from, rel), { recursive: true, force: true });
  };
  await move("");
}
