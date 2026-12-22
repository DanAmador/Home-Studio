import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { CaseRef } from "@homestudio/contract/api";
import type { Experiment } from "@homestudio/contract";
import { caseOf, slug } from "./experiments";
import type { ShotCase } from "./producer-files";

/**
 * What case, and what clip of it, a shot films: the one reading the shot browser, marks (ADR 0004),
 * refills and second films share (HomeStudio#88).
 */

/** A shot's folder in its group, with its manifest (null when there's none to read). */
export interface ShotFolder {
  folder: string;
  manifest: unknown;
}

/** Where a shot sits among its case's films. */
export interface Placed {
  /** The case it films. */
  case: string;
  /** The clip of a take it films, as its manifest's `clip` parameter says; null for a recipe of one clip. */
  clip: string | null;
  /** The take it's a shot of, as its manifest says; null for a shot filmed on its own. */
  take: string | null;
  /** The folder it stands in for: its take's (`a-2` for `a-2-again`), else its own. */
  as: string;
  /** Which film of its case it is: 1 for the first, n for `<case>-n`. */
  film: number;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const named = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** The take a manifest names and the clip it films (its `clip` parameter, else a take's clip's name). */
export function takeAndClip(manifest: unknown): { take: string | null; clip: string | null } {
  if (!isObj(manifest)) return { take: null, clip: null };
  const take = named(manifest.take);
  const clip = named(isObj(manifest.parameters) ? manifest.parameters.clip : undefined) ?? (take !== null && isObj(manifest.clip) ? named(manifest.clip.name) : null);
  return { take, clip };
}

/**
 * The case and clip each shot of a group films. A take's shot (`a-again`, its manifest naming the take
 * `a` and the clip `again`) stands in for its take's folder, so it films that folder's case with its own
 * clip; any other shot films its own folder's case. A folder `<case>-<n>` beside its case's (another
 * shot's, read the same way) or of a case `defined` is that case filmed again: film n.
 */
export function placeShots(shots: readonly ShotFolder[], defined: ReadonlySet<string>): Map<string, Placed> {
  const read = shots.map(({ folder, manifest }) => {
    const { take, clip } = takeAndClip(manifest);
    return { folder, take, clip, as: take !== null && folder.startsWith(`${take}-`) ? take : folder };
  });
  const siblings = new Set(read.map((r) => r.as));
  const placed = new Map<string, Placed>();
  for (const { folder, take, clip, as } of read) {
    const kase = caseOf(as, defined, siblings);
    placed.set(folder, { case: kase, clip, take, as, film: as === kase ? 1 : Number(/-(\d+)$/.exec(as)?.[1] ?? 1) });
  }
  return placed;
}

/** Every shot folder of a group, each with its manifest. */
export async function groupShots(shotsDir: string, group: string): Promise<ShotFolder[]> {
  return Promise.all(
    (await folders(path.join(shotsDir, group))).map(async (folder) => ({
      folder,
      manifest: await readFile(path.join(shotsDir, group, folder, "manifest.json"), "utf8").then((t) => JSON.parse(t) as unknown, () => null),
    })),
  );
}

/** The shots of a case (and of its clip, when it names one), as `group/folder`, newest film first. */
export async function filmsOfCase(shotsDir: string, ref: CaseRef, experiments: ReadonlyMap<string, Experiment>): Promise<string[]> {
  const placed = placeShots(await groupShots(shotsDir, ref.experiment), definedIn(experiments.get(ref.experiment)));
  return [...placed]
    .filter(([, p]) => p.case === ref.case && (ref.clip === undefined || p.clip === ref.clip))
    .sort(([a, x], [b, y]) => y.film - x.film || a.localeCompare(b))
    .map(([folder]) => `${ref.experiment}/${folder}`);
}

/**
 * The case a shot was filmed from, read off where it sits in its producer's shots folder and what its
 * manifest says of its take and clip, and every shot of that case (and clip) there is, newest first
 * (ADR 0002, ADR 0004):
 * - a shot of an experiment (`exp/a`, `exp/a-2`) films its case `a` of `exp`, `a-2` being `a` filmed again;
 * - a take's shot (`exp/a-again`, `exp/a-2-again`) films its take's case `a`, its clip `again`;
 * - a shot filmed alone (`alpha`) films the case it was saved as, `alpha` of `<recipe>-shots`, once
 *   that case is saved; its case's films land in `<recipe>-shots/alpha`. Before that it has none.
 */
export async function shotCaseIn(shotsDir: string, shot: string, experiments: ReadonlyMap<string, Experiment>): Promise<ShotCase | null> {
  const [group, name, ...rest] = shot.split("/");
  if (!group || rest.length) return null;
  if (name === undefined) {
    const kase = slug(group);
    const saved = [...experiments].filter(([n, e]) => n.endsWith("-shots") && definedIn(e).has(kase)).map(([n]) => n).sort();
    if (!saved[0]) return null;
    const own = await readFile(path.join(shotsDir, group, "manifest.json"), "utf8").then((t) => JSON.parse(t) as unknown, () => null);
    const { clip } = takeAndClip(own);
    const ref: CaseRef = { experiment: saved[0], case: kase, ...(clip !== null ? { clip } : {}) };
    return { case: ref, shots: await shotsOfCase(shotsDir, ref, experiments) };
  }
  const placed = placeShots(await groupShots(shotsDir, group), definedIn(experiments.get(group))).get(name);
  if (!placed) return null;
  const ref: CaseRef = { experiment: group, case: placed.case, ...(placed.clip !== null ? { clip: placed.clip } : {}) };
  return { case: ref, shots: await shotsOfCase(shotsDir, ref, experiments) };
}

/** A case's films, then the shot it was saved from when that was filmed alone (`alpha` for `<recipe>-shots/alpha`). */
async function shotsOfCase(shotsDir: string, ref: CaseRef, experiments: ReadonlyMap<string, Experiment>): Promise<string[]> {
  const films = await filmsOfCase(shotsDir, ref, experiments);
  const alone = ref.experiment.endsWith("-shots") && definedIn(experiments.get(ref.experiment)).has(ref.case) && (await folders(shotsDir)).includes(ref.case);
  return alone ? [...films, ref.case] : films;
}

export const definedIn = (experiment: Experiment | undefined): Set<string> => new Set(experiment && "cases" in experiment ? (experiment.cases ?? []).map((c) => c.name) : []);

async function folders(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name);
  } catch {
    return [];
  }
}

/**
 * The newest finished film of a case (of its clip, when it names one), whichever was filmed last: its
 * folder, `-2`, `-3`… beside it, or a take's shot of it, read as the shot browser and marks read them (HomeStudio#88).
 */
export async function newestFilm(shotsDir: string, ref: CaseRef, experiments: ReadonlyMap<string, Experiment>): Promise<string | null> {
  let best: { id: string; at: string } | null = null;
  for (const id of await filmsOfCase(shotsDir, ref, experiments)) {
    const manifest = await readFile(path.join(shotsDir, ...id.split("/"), "manifest.json"), "utf8").then((t) => JSON.parse(t) as { filmedAt?: string }).catch(() => null);
    if (!manifest) continue;
    const at = manifest.filmedAt ?? "";
    if (!best || at > best.at) best = { id, at };
  }
  return best?.id ?? null;
}
