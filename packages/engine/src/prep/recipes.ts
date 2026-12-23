import { createHash } from "node:crypto";
import { outputNameProblem, type PrepBehind, type PrepRecipe } from "@homestudio/contract/prep";
import { activeConfiguration, writeConfigurationPrep } from "../configuration";
import { SHOT_SEGMENT } from "../experiments";
import type { Store } from "../store";
import { PrepError } from "./errors";

/**
 * Preps (HomeStudio map prep-recipes, ticket 157): the recipes the owner saves, as the store keeps formulas. One file
 * each, `<store>/preps/<id>.json`, written whole and atomically (`Store.writeJson`), so two saves of two preps cannot
 * lose each other, and a prep is a file the owner can read, move and commit by hand. A recipe is pure data: the
 * engine knows no label, prompt or preset. The engine's own `default` (probe, audio, peaks, words, in `builtins.ts`) is built in, so arrival
 * works on an empty store (the engine hands it in as `builtins`).
 */
export const PREPS = "preps";
/** The prep a folder runs when it names none. */
export const DEFAULT_PREP_ID = "default";

/** A recipe as the file or a request gave it, or the first thing wrong with it. */
export function validateRecipe(raw: unknown, id?: string): PrepRecipe | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "A prep is an object: { id, name, steps }.";
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !SHOT_SEGMENT.test(r.id)) return "id must be lowercase letters, digits and single dashes: it is the file's name.";
  if (id !== undefined && r.id !== id) return `id "${r.id}" isn't the "${id}" this was saved under.`;
  if (typeof r.name !== "string" || r.name.trim() === "") return "name must say what the prep is called.";
  if (r.about !== undefined && typeof r.about !== "string") return "about must be text.";
  if (!Array.isArray(r.steps) || r.steps.length === 0) return "steps must list at least one step.";
  const seen = new Set<string>();
  for (const [i, step] of r.steps.entries()) {
    const at = `steps[${i}]`;
    if (typeof step !== "object" || step === null || Array.isArray(step)) return `${at} must be an object.`;
    const s = step as Record<string, unknown>;
    if (typeof s.id !== "string" || !SHOT_SEGMENT.test(s.id)) return `${at}.id must be lowercase letters, digits and single dashes.`;
    if (seen.has(s.id)) return `${at}.id "${s.id}" is used twice.`;
    seen.add(s.id);
    if (typeof s.capability !== "string" || s.capability === "") return `${at}.capability must name what it computes: "words", "people".`;
    if (s.use !== undefined && typeof s.use !== "string") return `${at}.use must be a module's id.`;
    const record = (v: unknown, key: string, of?: "string") => v === undefined || (typeof v === "object" && v !== null && !Array.isArray(v) && (of === undefined || Object.values(v).every((x) => typeof x === "string"))) || `${at}.${key} must be an object${of ? " of text" : ""}.`;
    for (const bad of [record(s.params, "params"), record(s.from, "from", "string"), record(s.outputs, "outputs", "string")]) if (bad !== true) return bad;
    // A renamed output is a sidecar's name beside the recording: never a path out of `.meta/`, nor a sidecar the engine or the library keeps.
    for (const [make, name] of Object.entries((s.outputs ?? {}) as Record<string, string>)) {
      const problem = outputNameProblem(name, s.capability);
      if (problem) return `${at}.outputs.${make}: ${problem}`;
    }
  }
  if (r.queries !== undefined && !Array.isArray(r.queries)) return "queries must be a list.";
  return raw as PrepRecipe;
}

type Obj = Record<string, unknown>;
const plain = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
/** JSON with every object's keys sorted: two recipes are the same when this is. */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (plain(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
/** A recipe as the shipped preset and the copy are compared: no id, origin or mark, and steps and queries by their ids. */
const keyed = ({ id: _id, from: _from, behind: _behind, ...rest }: PrepRecipe): Obj => ({
  ...rest,
  steps: Object.fromEntries(rest.steps.map((s) => [s.id, s])),
  ...(rest.queries ? { queries: Object.fromEntries(rest.queries.map((q) => [q.id, q])) } : {}),
});

/** What a copy records of its shipped preset (315): the hash of its canonical content, as the file has it. */
export const presetHash = (shipped: PrepRecipe): string => createHash("sha256").update(canon(keyed(shipped))).digest("hex");

/** Paths (`steps.bits.params.cast`) where `to` differs from `from`. */
function diffPaths(from: unknown, to: unknown, path: string[] = []): string[] {
  if (canon(from) === canon(to)) return [];
  if (plain(from) && plain(to)) return [...new Set([...Object.keys(from), ...Object.keys(to)])].flatMap((k) => diffPaths(from[k], to[k], [...path, k]));
  return [path.join(".")];
}

/**
 * Whether a saved copy is behind the preset it came from, and in which paths. With the hash it recorded equal to the
 * shipped one's it is not. It differs from what it came from (its `from.base`) when it has one; with none, it is what an
 * update would take (`mergeFromPreset`'s `changed`): only what the copy hasn't got (gig-stress-test 325).
 */
export function behindOf(copy: PrepRecipe, shipped: PrepRecipe, preset: string): PrepBehind | null {
  if (copy.from?.hash === presetHash(shipped)) return null;
  const base = copy.from?.base;
  const changed = base ? diffPaths(keyed(base), keyed(shipped)) : mergeFromPreset(copy, shipped).changed;
  return changed.length > 0 ? { preset, changed } : null;
}

/**
 * The copy with the shipped preset's changes: where the owner never changed a field from the preset it came from
 * (`from.base`), the shipped value wins; where they did, theirs stays and is listed in `kept`. A copy with no base
 * (made before copies recorded one, as the owner's standup-set) can't tell the owner's edits from the preset's old values,
 * so every value it has stays, listed in `kept` where the shipped one differs, and it only takes what it hasn't got: a
 * new param, a new step (gig-stress-test 325). Its own steps, name and about stay.
 * ponytail: a new shipped step is appended, not put where the preset has it; an array in a param is one value.
 */
export function mergeFromPreset(copy: PrepRecipe, shipped: PrepRecipe): { recipe: PrepRecipe; changed: string[]; kept: string[] } {
  const base = copy.from?.base;
  const changed: string[] = [];
  const kept: string[] = [];
  const mine = keyed(copy);
  const theirs = keyed(shipped);
  const merge = (b: unknown, c: unknown, s: unknown, path: string[]): unknown => {
    if (canon(c) === canon(s)) return c;
    const here = path.join(".");
    if (!base && path[0] === "steps" && path.length === 2 && plain(c) && plain(s) && c.capability !== s.capability) return (kept.push(here), c);
    if (plain(c) && plain(s)) {
      const out: Obj = {};
      for (const k of new Set([...Object.keys(c), ...Object.keys(s)])) {
        const v = merge(plain(b) ? b[k] : undefined, c[k], s[k], [...path, k]);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    if (!base) return c === undefined ? (changed.push(here), s) : s === undefined ? c : (kept.push(here), c);
    if (canon(b) === canon(c)) return (changed.push(here), s);
    if (canon(b) === canon(s)) return c;
    return (kept.push(here), c);
  };
  if (!base) {
    for (const k of ["name", "about"]) {
      if (canon(mine[k]) === canon(theirs[k])) continue;
      if (mine[k] !== undefined) kept.push(k);
      theirs[k] = mine[k];
    }
  }
  const merged = merge(base ? keyed(base) : undefined, mine, theirs, []) as Obj;
  const queries = merged.queries ? { queries: Object.values(merged.queries as Obj) } : {};
  const recipe = { id: copy.id, ...merged, steps: Object.values(merged.steps as Obj), ...queries } as PrepRecipe;
  return { recipe, changed, kept };
}

/** The preps in the store, by id, and the engine's own. */
export class PrepRecipes {
  constructor(
    private readonly store: Store,
    private readonly builtins: Record<string, PrepRecipe> = {},
  ) {}

  private rel = (id: string) => `${PREPS}/${id}.json`;

  /** Every prep, the engine's own first, then the store's, then the active configuration's by id. */
  async list(): Promise<PrepRecipe[]> {
    const files = (await this.store.list(PREPS)).filter((f) => f.endsWith(".json"));
    const saved = (await Promise.all(files.map((f) => this.store.readJson<PrepRecipe>(`${PREPS}/${f}`)))).filter((r): r is PrepRecipe => r !== null);
    const conf = activeConfiguration().ownPreps ?? [];
    return [
      ...Object.values(this.builtins),
      ...saved.filter((r) => !this.builtins[r.id]),
      ...conf.filter((r) => !this.builtins[r.id] && !saved.some((s) => s.id === r.id)),
    ];
  }

  /** What `get(id)` answers from, for one that keeps what it made of it: the prep's file, and as text what is no file. */
  madeFrom(id: string): { file: string; now: () => string } | null {
    if (!SHOT_SEGMENT.test(id)) return null;
    return { file: this.store.path(this.rel(id)), now: () => JSON.stringify(this.builtins[id] ?? (activeConfiguration().ownPreps ?? []).find((r) => r.id === id) ?? null) };
  }

  /** One prep, or null: a built-in, else the store's, else the active configuration's. */
  async get(id: string): Promise<PrepRecipe | null> {
    if (this.builtins[id]) return this.builtins[id]!;
    if (!SHOT_SEGMENT.test(id)) return null;
    return (await this.store.readJson<PrepRecipe>(this.rel(id))) ?? (activeConfiguration().ownPreps ?? []).find((r) => r.id === id) ?? null;
  }

  /** Saves a prep under its id. Throws PrepError `400` for one that isn't a prep, `409` for a built-in's id. */
  async save(id: string, raw: unknown): Promise<PrepRecipe> {
    const recipe = validateRecipe(raw, id);
    if (typeof recipe === "string") throw new PrepError(400, recipe);
    if (this.builtins[id]) throw new PrepError(409, `"${id}" is the engine's own prep: save yours under another name.`);
    await this.store.writeJson(this.rel(id), recipe);
    return recipe;
  }

  /** Saves a prep into `<activeConfiguration().folder>/preps/<id>.json` so it travels with the configuration (645). */
  async saveToConfiguration(id: string, raw: unknown): Promise<PrepRecipe> {
    const recipe = validateRecipe(raw, id);
    if (typeof recipe === "string") throw new PrepError(400, recipe);
    if (this.builtins[id]) throw new PrepError(409, `"${id}" is the engine's own prep: save yours under another name.`);
    writeConfigurationPrep(recipe);
    return recipe;
  }

  /** Throws PrepError `404` for one that isn't there, `409` for a built-in. */
  async remove(id: string): Promise<void> {
    if (this.builtins[id]) throw new PrepError(409, `"${id}" is the engine's own prep, which can't be removed.`);
    if (!(await this.get(id))) throw new PrepError(404, `No prep "${id}".`);
    await this.store.remove(this.rel(id));
  }
}
