import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import type { ShotManifest } from "@homestudio/contract";
import type { ResolvedProducer } from "./config";
import { git } from "./git";

/**
 * Outdated shots (HomeStudio#82): a shot is outdated once its recipe's file, or an app path its
 * producer declares (`appPaths` in its config entry), changed after the commit its manifest names,
 * committed or not. Nothing refilms by itself: health and a composition's footage only say so.
 */

/**
 * The files under `paths` (relative to `dir`) that differ between `commit` and the work tree now,
 * relative to `dir`; null when there is none, or it can't be told (no paths, no git, a commit git
 * doesn't know).
 */
export async function outdatedSince(dir: string, commit: string, paths: readonly string[]): Promise<string[] | null> {
  return (await diffSince(dir, commit, paths)).changed;
}

/** `outdatedSince`'s answer, and whether git told it (`told`), rather than it being null for want of an answer. */
async function diffSince(dir: string, commit: string, paths: readonly string[]): Promise<{ changed: string[] | null; told: boolean }> {
  if (paths.length === 0 || !/^[0-9a-f]{7,64}$/i.test(commit) || !existsSync(dir)) return { changed: null, told: false };
  try {
    const out = await git(dir, ["diff", "--name-only", "--relative", commit, "--", ...paths]);
    const changed = out.split("\n").map((l) => l.trim()).filter(Boolean);
    return { changed: changed.length ? changed : null, told: true };
  } catch {
    return { changed: null, told: false };
  }
}

/** The app paths a producer's config entry declares, as written: `"appPaths": ["apps/web", "libs/ui"]`. */
export const appPathsOf = (producer: ResolvedProducer): string[] => {
  const paths = producer.settings.appPaths;
  return Array.isArray(paths) ? paths.filter((p): p is string => typeof p === "string" && p.trim() !== "" && !path.isAbsolute(p)) : [];
};

/** A short commit for people. */
const short = (commit: string) => commit.slice(0, 7);

/** What changed, in words: the files, a few by name. */
function said(changed: string[], commit: string): string {
  const named = changed.slice(0, 3).join(", ");
  const more = changed.length > 3 ? ` and ${changed.length - 3} more` : "";
  return `Changed since it was filmed at ${short(commit)}: ${named}${more}.`;
}

const TTL_MS = 1_000;

/**
 * What a diff against the work tree depends on, when it can be told without git: each path's identity (inode, mtime,
 * size; `-` for none) and the repo's index's, which says what git tracks. Null when a path is a folder (a change deep
 * inside doesn't show on it) or the repo's index can't be found: such an answer is kept only for the TTL.
 */
async function identityOf(dir: string, paths: readonly string[]): Promise<string | null> {
  const of = async (file: string) => {
    try {
      const s = await stat(file);
      return s.isDirectory() ? null : `${s.ino}:${s.mtimeMs}:${s.size}`;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? "-" : null;
    }
  };
  const each = await Promise.all([path.join(dir, ".git", "index"), ...paths.map((p) => path.join(dir, p))].map(of));
  return each.includes(null) || each[0] === "-" ? null : each.join("|");
}

/**
 * Tells a producer's shots outdated, each by its manifest. `recipeFile` names a recipe's file the
 * way the producer describes it (`RecipeSpec.file`), or null when it isn't known; a manifest that
 * names its recipe by a file of the producer's folder (older Unity shots) is read as that file.
 * Answers are kept by commit and paths while the paths and the repo's index stay as they were (a second, for a
 * folder's paths), so a scan of many shots asks git once a commit, and a composition read again asks it nothing.
 */
export class Outdated {
  private readonly kept = new Map<string, { at: number; identity: string | null; value: Promise<{ changed: string[] | null; told: boolean }> }>();

  constructor(private readonly ttlMs = TTL_MS) {}

  /** Why the shot is outdated, in words, or null. */
  async why(producer: ResolvedProducer, manifest: Pick<ShotManifest, "recipe" | "commit">, recipeFile: string | null): Promise<string | null> {
    const own = recipeFile ?? (/\.[a-z]+$/i.test(manifest.recipe) && manifest.recipe.includes("/") && existsSync(path.join(producer.path, manifest.recipe)) ? manifest.recipe : null);
    const paths = [...(own ? [own] : []), ...appPathsOf(producer)];
    if (paths.length === 0) return null;
    const key = `${producer.path}\n${manifest.commit}\n${paths.join("\n")}`;
    const hit = this.kept.get(key);
    const fresh = hit !== undefined && Date.now() - hit.at < this.ttlMs;
    const identity = fresh ? hit.identity : await identityOf(producer.path, paths);
    let value: Promise<{ changed: string[] | null; told: boolean }>;
    // Past the TTL, an answer is kept by the files' identity only when git gave it.
    if (hit && (fresh || (identity !== null && hit.identity === identity && (await hit.value).told))) value = hit.value;
    else {
      value = diffSince(producer.path, manifest.commit, paths);
      this.kept.set(key, { at: Date.now(), identity, value });
      if (this.kept.size > 500) this.kept.delete(this.kept.keys().next().value!);
    }
    const { changed } = await value;
    return changed ? said(changed, manifest.commit) : null;
  }
}
