import type { CatalogEntry, ParameterSpec, Problem } from "@homestudio/contract";
import type { ShotSummary } from "@homestudio/contract/api";
import { leaveOutDefaults, sameValue } from "@/lib/params";
import { normalise, sortKeys, type ReadText } from "@homestudio/runtime/values";
import type { Values } from "./hints";

export type { Values };

/** Until a shot says otherwise. Every clip HomeStudio has filmed so far is 30 fps. */
export const FPS = 30;

// ---------------------------------------------------------------------------------------------------------------------
// Time: a time parameter is in seconds of the clip and lands on whole frames.
// ---------------------------------------------------------------------------------------------------------------------

export const toFrame = (sec: number, fps = FPS): number => Math.round(sec * fps);
export const toSec = (frame: number, fps = FPS): number => Math.round((frame / fps) * 1000) / 1000;
export const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
export const fmtSec = (sec: number): string => `${+sec.toFixed(2)}s`;

export { sortKeys };

// ---------------------------------------------------------------------------------------------------------------------
// Values. The editor works on JSON. A manifest's parameters, or a recipe's defaults, may be in an older text form,
// which the producer's hints read back (`readText`).
// ---------------------------------------------------------------------------------------------------------------------

export type { ReadText };
export { normalise };

/** What a kind holds when nothing is declared: what its editor shows empty. */
export function emptyOf(spec: ParameterSpec): unknown {
  switch (spec.type.kind) {
    case "boolean":
      return false;
    case "text":
    case "colour":
    case "size":
    case "entry":
    case "choice":
      return "";
    case "choices":
    case "entries":
    case "times":
    case "numbers":
    case "steps":
    case "values":
      return [];
    case "tuning":
      return {};
    default:
      return undefined;
  }
}

export function defaultsOf(specs: ParameterSpec[], readText?: ReadText): Values {
  return Object.fromEntries(specs.map((s) => [s.name, normalise(s, s.default, readText) ?? emptyOf(s)]));
}

/** A shot's parameters over the recipe's defaults, as the editor reads them. */
export function fromManifest(specs: ParameterSpec[], defaults: Values, params: Record<string, unknown>, readText?: ReadText): Values {
  const out: Values = { ...defaults };
  for (const s of specs) if (s.name in params) out[s.name] = normalise(s, params[s.name], readText) ?? defaults[s.name];
  return out;
}

/** Only the values that differ from the defaults: what check is asked about and what a film is sent. */
export const changedFrom = (specs: ParameterSpec[], values: Values, defaults: Values): Values => leaveOutDefaults(specs, values, defaults);

/** The names of the parameters two sets of values disagree on. */
export const differing = (specs: ParameterSpec[], a: Values, b: Values): string[] => specs.filter((s) => !sameValue(s, a[s.name], b[s.name])).map((s) => s.name);

// ---------------------------------------------------------------------------------------------------------------------
// Check's answer, on the timeline. A problem names a parameter, never a key within it, so a key is found by its value.
// ---------------------------------------------------------------------------------------------------------------------

export interface Flag {
  /** `check`: the producer's check said so. `clip`: the editor sees it is outside the clip, which check doesn't look at. */
  source: "check" | "clip";
  message: string;
}

/**
 * Which keys of a `times` row each problem is about: the keys whose value its message quotes. A problem
 * that quotes none flags the whole row (index -1). Keys outside the clip are flagged too.
 */
export function keyFlags(keys: number[], problems: Problem[], seconds: number | null): Map<number, Flag[]> {
  const out = new Map<number, Flag[]>();
  const add = (i: number, f: Flag) => out.set(i, [...(out.get(i) ?? []), f]);
  for (const p of problems) {
    const hits = keys.map((k, i) => (new RegExp(`(^|[^0-9.])${String(k).replace(".", "\\.")}([^0-9]|$)`).test(p.message) ? i : -1)).filter((i) => i >= 0);
    if (hits.length) hits.forEach((i) => add(i, { source: "check", message: p.message }));
    else add(-1, { source: "check", message: p.message });
  }
  keys.forEach((k, i) => {
    if (k < 0) add(i, { source: "clip", message: `${fmtSec(k)} is before the clip starts` });
    if (seconds !== null && k > seconds) add(i, { source: "clip", message: `${fmtSec(k)} is after the clip ends (${fmtSec(seconds)})` });
  });
  return out;
}

export function momentFlags(value: number, problems: Problem[], seconds: number | null): Flag[] {
  const out: Flag[] = problems.map((p) => ({ source: "check" as const, message: p.message }));
  if (value < 0 || (seconds !== null && value > seconds)) out.push({ source: "clip", message: `${fmtSec(value)} is outside the clip${seconds !== null ? ` (0 to ${fmtSec(seconds)})` : ""}` });
  return out;
}

export const problemsFor = (problems: Problem[], name: string): Problem[] => problems.filter((p) => p.parameter === name);

export const titleOf = (catalog: CatalogEntry[] | null, kind: string, id: string): string => catalog?.find((e) => e.kind === kind && e.id === id)?.title ?? id;

// ---------------------------------------------------------------------------------------------------------------------
// The recipe's shots. A manifest names its recipe, or (older ones) the script it runs.
// ---------------------------------------------------------------------------------------------------------------------

/** `Assets/…/ShootingRange.cs` → `shooting-range`, then whatever the producer's aliases make of that. */
export function recipeNameOfShot(recipe: string | null, aliases: Record<string, string> = {}): string | null {
  if (!recipe) return null;
  const base = recipe.split("/").pop()!.replace(/\.(cs|mjs|js|ts)$/i, "");
  const kebab = base.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  return aliases[kebab] ?? kebab;
}

/** What a recipe's shots are: clips, stills for a recipe that renders a picture (a game's `ui`, the popit), or scenes for a scene recipe. */
export type RecipeMedia = "clip" | "still" | "scene";

/**
 * Whether a recipe makes stills: every shot whose manifest names it is one (HomeStudio#50). A clip recipe
 * can leave a still in the pool too, so one clip among its shots keeps it a clip recipe; none at all, a clip one.
 */
export function recipeMedia(shots: ShotSummary[], recipe: string, aliases: Record<string, string> = {}): RecipeMedia {
  const own = shots.filter((s) => recipeNameOfShot(s.recipe, aliases) === recipe);
  // A scene recipe's shots are scenes (scene.html), every one.
  if (own.length > 0 && own.every((s) => s.media === "scene")) return "scene";
  return own.length > 0 && own.every((s) => s.media === "still") ? "still" : "clip";
}

/**
 * Whether a shot of the recipe's media (a clip, unless the recipe makes stills) was filmed by a recipe: by its
 * manifest's recipe, by the experiment it sits in, and only when neither says, by its name, which HomeStudio
 * starts with the recipe's (`cover-20261002-031500`).
 */
export function matchesRecipe(shot: ShotSummary, recipe: string, experiments: { id: string; recipe: string | null }[] = [], aliases: Record<string, string> = {}, media: RecipeMedia = "clip"): boolean {
  if (shot.media !== media) return false;
  const named = recipeNameOfShot(shot.recipe, aliases);
  if (named === recipe) return true;
  const experiment = shot.group ? experiments.find((e) => e.id === shot.group) : undefined;
  if (experiment?.recipe) return experiment.recipe === recipe;
  if (named !== null) return false;
  const byName = (id: string | null) => id !== null && (id === recipe || id.startsWith(`${recipe}-`));
  return byName(shot.id) || byName(shot.group);
}

/** The recipe's newest filmed clip, which opening the recipe goes to (issue #38); null when it has none, so it opens as a draft. */
export function newestShotOf(shots: ShotSummary[], recipe: string, experiments: { id: string; recipe: string | null }[] = [], aliases: Record<string, string> = {}): ShotSummary | null {
  let newest: ShotSummary | null = null;
  const media = recipeMedia(shots, recipe, aliases);
  for (const shot of shots) {
    if (!matchesRecipe(shot, recipe, experiments, aliases, media)) continue;
    if (!newest || (shot.filmedAt ?? "") > (newest.filmedAt ?? "")) newest = shot;
  }
  return newest;
}

/**
 * What to do when a film this page asked for lands: open its shot, which loads its values, only if
 * nothing was edited since Film was pressed; otherwise offer it, so later edits aren't replaced.
 */
export const onFilmLanded = (specs: ParameterSpec[], now: Values, sent: Values): "open" | "offer" => (differing(specs, now, sent).length === 0 ? "open" : "offer");
