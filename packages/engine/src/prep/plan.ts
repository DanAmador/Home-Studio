import { outputNameProblem, type PrepMake, type PrepModuleManifest, type PrepRecipe, type PrepStep, type PrepTake } from "@homestudio/contract/prep";
import { type NamedTrackQuery, normalizeHandle } from "@homestudio/contract/tracks";
import type { CatalogView } from "./catalog";
import { resolveCapability, type Resolution } from "./resolve";

/**
 * A recipe turned into steps in the order they run (ticket 153, "The DAG"). Each take binds to the single step that
 * makes its kind (for an artifact, its format); `from` settles a tie; when nothing in the recipe makes a needed input
 * and exactly one capability's modules make it, an *implicit* step for that capability is added (`audio` for
 * `pcm-16k-mono`, `probe` for `info`). Zero or two matches, and a cycle, are plan errors that name the take.
 */

/** What feeds one take. */
export type PlanFeed =
  | { recording: true }
  /** A step's output: `make` is the make's own name in its module; the sidecar's name is the feeder's `names[make]`. */
  | { step: string; make: string }
  /** One of the recipe's saved queries, evaluated to a file before the step runs (ticket 160). */
  | { query: string };

export interface PlanStep {
  /** The recipe's step id, or an implicit feeder's capability. */
  id: string;
  capability: string;
  implicit: boolean;
  resolution: Resolution;
  module: PrepModuleManifest | null;
  /** The module's folder, null without a module. */
  dir: string | null;
  params: Record<string, unknown>;
  /** Each make's own name to its sidecar's name: the same, unless the step renames it. */
  names: Record<string, string>;
  /** By take name; null where an optional take has nothing to feed it. Empty for a step with no module. */
  feeds: Record<string, PlanFeed | null>;
  /** The steps it reads, in the order of its takes. */
  needs: string[];
  /** Why it is skipped before anything runs: the recording is the wrong kind of media for it. */
  skip: string | null;
}

export interface PlanError {
  step: string | null;
  take: string | null;
  message: string;
}

export interface Plan {
  steps: PlanStep[];
  errors: PlanError[];
}

const matches = (make: PrepMake, take: PrepTake) => make.kind === take.kind && (take.format === undefined || make.format === take.format);
const describe = (t: PrepTake) => (t.format ? `${t.kind} "${t.format}"` : `the ${t.kind} track`);

/** What planning asks of a recording: its kind, and, where the library knows it, whether it has sound. */
export interface PlannedRecording {
  kind: "video" | "audio" | "image";
  voice?: boolean;
}

export function planPrep(recipe: PrepRecipe, recording: PlannedRecording, view: CatalogView, prefer: Record<string, string[]> = {}): Plan {
  const errors: PlanError[] = [];
  const fail = (step: string | null, take: string | null, message: string) => void errors.push({ step, take, message });
  const byId = new Map<string, PlanStep>();
  const order: string[] = [];

  const build = (id: string, capability: string, step: PrepStep | null): PlanStep => {
    const resolution = resolveCapability(view.candidates(capability), capability, { use: step?.use, prefer: prefer[capability], where: view.where });
    const names = Object.fromEntries((resolution.module ?? fallback(view, capability))?.makes.map((m) => [m.name, step?.outputs?.[m.name] ?? m.name]) ?? []);
    const made: PlanStep = { id, capability, implicit: step === null, resolution, module: resolution.module, dir: resolution.dir, params: step?.params ?? {}, names, feeds: {}, needs: [], skip: null };
    for (const renamed of Object.keys(step?.outputs ?? {})) if (!(renamed in names)) fail(id, null, `Step "${id}" renames "${renamed}", which no ${capability} module makes.`);
    // A prep file edited by hand is not checked as it is saved: a name that isn't a sidecar's is refused here too.
    for (const [make, name] of Object.entries(step?.outputs ?? {})) {
      const problem = outputNameProblem(name, capability);
      if (problem) fail(id, null, `Step "${id}" renames "${make}": ${problem}`);
    }
    byId.set(id, made);
    order.push(id);
    return made;
  };

  for (const step of recipe.steps) {
    if (byId.has(step.id)) fail(step.id, null, `The recipe has two steps called "${step.id}".`);
    else build(step.id, step.capability, step);
  }

  /** What a step makes, a module or not: a step with none that can run still stands for what its modules would make, so what reads it plans. */
  const makesOf = (s: PlanStep): PrepMake[] => (s.module ?? fallback(view, s.capability))?.makes ?? [];

  // `order` grows while it is walked: an implicit feeder is bound after the step that asked for it.
  for (let i = 0; i < order.length; i++) {
    const s = byId.get(order[i]!)!;
    if (!s.module) continue;
    for (const take of s.module.takes) {
      if (take.kind === "recording") {
        s.feeds[take.name] = { recording: true };
        if (take.media && !take.media.includes(recording.kind)) s.skip ??= `${s.id} reads ${take.media.join(" or ")}, and this recording is ${recording.kind === "image" ? "a picture" : recording.kind}`;
        if (take.sound && recording.voice === false) s.skip ??= `${s.id} reads the sound, and this ${recording.kind === "image" ? "picture" : recording.kind} has none`;
        continue;
      }
      const from = recipeStep(recipe, s.id)?.from?.[take.name];
      if (from?.startsWith("query:")) {
        s.feeds[take.name] = { query: from.slice("query:".length) };
        // The steps that make the tracks the query reads go first, so it reads what they made this run.
        const reads = queryReads(recipe.queries ?? [], from.slice("query:".length)).tracks;
        for (const other of byId.values()) if (other !== s && !s.needs.includes(other.id) && Object.values(other.names).some((n) => reads.includes(n))) s.needs.push(other.id);
        continue;
      }
      // An optional take is never bound to another step of the same capability (a recipe may split by two criteria): `from` says so when it is meant.
      const makers = [...byId.values()].filter((o) => o !== s && !(take.optional && o.capability === s.capability) && makesOf(o).some((m) => matches(m, take)));
      let feeder: PlanStep | null = null;
      if (from !== undefined) {
        feeder = byId.get(from) ?? null;
        if (!feeder) fail(s.id, take.name, `Step "${s.id}" says its "${take.name}" comes from "${from}", which isn't a step of the recipe.`);
        else if (feeder === s || !makesOf(feeder).some((m) => matches(m, take))) {
          fail(s.id, take.name, `Step "${s.id}" says its "${take.name}" comes from "${from}", which makes nothing of ${describe(take)}.`);
          feeder = null;
        }
      } else if (makers.length === 1) feeder = makers[0]!;
      else if (makers.length > 1) fail(s.id, take.name, `"${take.name}" of step "${s.id}" could come from ${makers.map((m) => `"${m.id}"`).join(" or ")}, which both make ${describe(take)}: say which with \`from\`.`);
      else if (!take.optional) {
        // An input nothing in the recipe makes is added as a step of its own only when it can't be done without.
        const capabilities = view.capabilities().filter((c) => c !== s.capability && view.candidates(c).some((cand) => cand.manifest.makes.some((m) => matches(m, take))));
        if (capabilities.length === 1) {
          const capability = capabilities[0]!;
          if (byId.has(capability)) fail(s.id, take.name, `Step "${s.id}" needs ${describe(take)}, which the ${capability} capability makes, but a step is already called "${capability}".`);
          else feeder = build(capability, capability, null);
        } else if (capabilities.length > 1) fail(s.id, take.name, `"${take.name}" of step "${s.id}" needs ${describe(take)}, which ${capabilities.join(" and ")} could each make: add the step you mean to the recipe, and say \`from\`.`);
        else fail(s.id, take.name, `Nothing makes ${describe(take)}, which "${take.name}" of step "${s.id}" needs.`);
      }
      if (!feeder) {
        if (take.optional) s.feeds[take.name] = null;
        continue;
      }
      const make = makesOf(feeder).find((m) => matches(m, take))!;
      s.feeds[take.name] = { step: feeder.id, make: make.name };
      if (!s.needs.includes(feeder.id)) s.needs.push(feeder.id);
    }
  }

  // One name is one sidecar: two steps may not make the same one (a step's `outputs` renames).
  const owners = new Map<string, string>();
  for (const s of byId.values()) {
    for (const name of Object.values(s.names)) {
      const other = owners.get(name);
      if (other && other !== s.id) fail(s.id, null, `Steps "${other}" and "${s.id}" both make "${name}": rename one with \`outputs\`.`);
      owners.set(name, s.id);
    }
  }

  // Topological, in the recipe's order, a feeder before what reads it.
  const out: PlanStep[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (id: string, path: string[]) => {
    if (state.get(id) === "done") return;
    if (state.get(id) === "visiting") return fail(id, null, `The steps read each other in a circle: ${[...path.slice(path.indexOf(id)), id].join(" → ")}.`);
    state.set(id, "visiting");
    const s = byId.get(id)!;
    for (const need of s.needs) visit(need, [...path, id]);
    state.set(id, "done");
    out.push(s);
  };
  for (const id of order) visit(id, []);
  return { steps: out, errors };
}

/**
 * What a saved query reads: the handles of it and every query it refs (the ones `queries` has), and the ids of the
 * tracks any of them names. Read off the query's own shape, so an operator added later that names a `track` is found.
 */
export function queryReads(queries: NamedTrackQuery[], handle: string): { handles: string[]; tracks: string[] } {
  const handles: string[] = [];
  const tracks = new Set<string>();
  const visit = (name: string) => {
    const h = normalizeHandle(name);
    const q = queries.find((n) => n.handle === h);
    if (!q || handles.includes(h)) return;
    handles.push(h);
    walk(q.query);
    for (const p of Object.values(q.params ?? {})) if (p.bar) walk(p.bar);
  };
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (typeof v !== "object" || v === null) return;
    const o = v as Record<string, unknown>;
    if (typeof o.track === "string") tracks.add(o.track);
    if (o.op === "link" && typeof o.to === "string") tracks.add(o.to);
    if (o.op === "ref" && typeof o.handle === "string") visit(o.handle);
    for (const x of Object.values(o)) walk(x);
  };
  visit(handle);
  return { handles, tracks: [...tracks] };
}

const recipeStep = (recipe: PrepRecipe, id: string): PrepStep | undefined => recipe.steps.find((s) => s.id === id);

/** A step's capability's first module, best first: what an unavailable step would have made. */
function fallback(view: CatalogView, capability: string): PrepModuleManifest | null {
  const [first] = [...view.candidates(capability)].sort((a, b) => b.manifest.priority - a.manifest.priority || a.manifest.id.localeCompare(b.manifest.id));
  return first?.manifest ?? null;
}
