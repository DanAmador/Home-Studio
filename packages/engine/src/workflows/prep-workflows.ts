import type { Workflow, WorkflowStep } from "@homestudio/contract/api";
import type { PrepRecipe } from "@homestudio/contract/prep";
import { activeConfiguration, offersStep } from "../configuration";
import type { CatalogView } from "../prep/catalog";
import { type PlanStep, planPrep, queryReads } from "../prep/plan";
import { shippedPreps } from "../prep/routes";
import type { PrepRecipes } from "../prep/recipes";
import { DEFAULT_PREP } from "../prep/builtins";
import type { Store } from "../store";

/**
 * A prep recipe drawn as a workflow (steps-and-workflows 500, research/prep-as-workflow.md part A). Each recipe is listed as
 * `prep-<recipe id>`, tagged `prep`, built on every read from the recipe and prep's own planner: its steps are the prep parts,
 * each wired to the step that makes the kind of track it takes. Nothing is stored, so the drawing can't drift from the recipe
 * the runner runs. A Run or Plan swaps the drawing for the one `prep` step that already runs that recipe (`runnable`), so
 * prep's runner, cache and results stay as they are. A recipe is saved through the prep routes, never as a workflow file.
 */

/** The id prefix of a Prep workflow, reserved: a workflow saved under one would shadow the recipe. */
export const PREP_WORKFLOW = "prep-";

/** What the engine hands the workflow routes: the Prep workflows now, and one by id. */
export interface PrepWorkflows {
  list(): Promise<Workflow[]>;
  get(id: string): Promise<Workflow | null>;
}

/** The drawing assumes a video with sound, so steps that skip audio-only files still draw; a run plans against the real recording. */
const DRAWN = { kind: "video", voice: true } as const;

/** The node a plan step draws as: the module that runs here, else the capability's best candidate, else the capability's name. */
function nodeOf(step: PlanStep, view: CatalogView): string {
  if (step.module) return step.module.id;
  const [first] = [...view.candidates(step.capability)].sort((a, b) => b.manifest.priority - a.manifest.priority || a.manifest.id.localeCompare(b.manifest.id));
  return first?.manifest.id ?? step.capability;
}

/** One recipe as a workflow: its planned steps in run order, each take wired as `from`. `builtin` marks a shipped preset or the engine's own. */
/** A recipe's first sentence without bracketed ticket numbers, "(ADR 0008)" notes, backticks or "ticket 416" asides: a card is for a person, not the tracker. */
export function plainLine(text: string | undefined): string | undefined {
  const line = text?.replace(/\s*\([^()]*(?:\b\d{3,4}\b|ticket|ADR)[^()]*\)/gi, "").replace(/,?\s*(?:ticket|comedy-pass)\s+\d+/gi, "").replace(/`/g, "").replace(/\s+([,.;:])/g, "$1").trim();
  return line || undefined;
}

export function prepWorkflow(recipe: PrepRecipe, view: CatalogView, builtin: boolean, prefer?: Record<string, string[]>): Workflow {
  const plan = planPrep(recipe, DRAWN, view, prefer);
  const byId = new Map(plan.steps.map((s) => [s.id, s]));
  const nodes = plan.steps.map((step): WorkflowStep => {
    const from: Record<string, string | string[]> = {};
    for (const [take, feed] of Object.entries(step.feeds)) {
      if (!feed) continue;
      if ("recording" in feed) from[take] = "recording";
      else if ("step" in feed) from[take] = `${feed.step}.${feed.make}`;
      else {
        // A saved query reads tracks: each step it needs that makes one of them feeds the take.
        const reads = queryReads(recipe.queries ?? [], feed.query).tracks;
        const sources = step.needs.flatMap((id) => Object.entries(byId.get(id)?.names ?? {}).filter(([, name]) => reads.includes(name)).map(([make]) => `${id}.${make}`));
        if (sources.length > 0) from[take] = sources.length === 1 ? sources[0]! : sources;
      }
    }
    return { id: step.id, node: nodeOf(step, view), ...(Object.keys(from).length > 0 ? { from } : {}), ...(Object.keys(step.params).length > 0 ? { params: step.params } : {}) };
  });
  return {
    id: `${PREP_WORKFLOW}${recipe.id}`,
    name: recipe.name,
    summary: plainLine(recipe.about?.split(/(?<=[.!?])\s/)[0]) ?? `What prep learns of a recording with ${recipe.name}.`,
    ...(recipe.about ? { about: recipe.about } : {}),
    tag: "prep",
    nodes,
    inputs: { recording: "recording" },
    ...(builtin ? { builtin: true as const } : {}),
    prep: { recipe: recipe.id, implicit: plan.steps.filter((s) => s.implicit).map((s) => s.id), errors: plan.errors.map((e) => e.message) },
  };
}

/** The workflow a Run or Plan hands the conductor: the same, with its drawing swapped for the one `prep` step that runs its recipe. Any other workflow is itself. */
export function runnable(w: Workflow): Workflow {
  // A variation of the one Prep (537) is already that one step, naming its recipe.
  if (w.prep && w.nodes.length === 1 && w.nodes[0]!.node === "prep") return w;
  return w.prep ? { ...w, nodes: [{ id: "prep", node: "prep", params: { recipe: w.prep.recipe } }] } : w;
}

/** The one Prep a recording gets (537), its id as `prep-<id>` is the workflow's. */
export const PREP_A_RECORDING = "a-recording";

/** Its shipped variations, in the order the picker lists them: each is a prep recipe (the old id, which keeps working) with its own name. */
export const PREP_VARIATIONS: readonly { id: string; name: string; recipe: string; summary: string }[] = [
  { id: "just-the-words", name: "Just the words", recipe: DEFAULT_PREP.id, summary: "What every recording gets: what it is, its sound, its waveform and its words." },
  { id: "who-talks", name: "Who talks", recipe: "speakers-and-people", summary: "The words, who speaks when and who stands where, so a camera can follow whoever talks." },
  { id: "standup-set", name: "Stand-up set", recipe: "standup-set", summary: "The words and where the laughs are, split into bits." },
  { id: "improv-scenes", name: "Improv scenes", recipe: "improv-scenes", summary: "The words, the laughs and who talks, split into scenes." },
  { id: "advice-panel", name: "Advice panel", recipe: "advice-panel", summary: "The words, the laughs and who talks, split into the questions and their answers." },
  { id: "podcast-topics", name: "Podcast topics", recipe: "podcast", summary: "The words, split into the topics talked about." },
];

/** The variation an old prep id is now (537): `camera-follow` and `speakers-and-people` are Who talks. A recording or folder naming the old id keeps its recipe; this says where it shows. */
export const variationOfPrep = (id: string): string | null => (id === "camera-follow" ? "who-talks" : (PREP_VARIATIONS.find((v) => v.recipe === id)?.id ?? null));

/**
 * The one Prep (537): every recipe's steps drawn once, and one preset per variation that runs that variation's recipe (the old per-recipe
 * drawings stay under their `prep-<recipe id>` ids, hidden). `drawn` is each recipe as `prepWorkflow` draws it. The recipes of the owner's
 * own that are no shipped variation's (camera-follow is Who talks) are variations too, after the six.
 */
/** Prep variations only used by comedy workflows (638): left out unless comedy steps are offered. */
const COMEDY_PREP_RECIPES = new Set(["standup-set", "improv-scenes", "advice-panel"]);

export function onePrep(drawn: Workflow[]): Workflow | null {
  const comedy = offersStep(activeConfiguration(), "check-joke");
  const visible = PREP_VARIATIONS.filter((v) => comedy || !COMEDY_PREP_RECIPES.has(v.recipe));
  const byRecipe = new Map(drawn.flatMap((w) => (w.prep ? [[w.prep.recipe, w] as const] : [])));
  const shipped = new Set(PREP_VARIATIONS.map((v) => v.recipe));
  const variations = [
    ...visible.flatMap((v) => (byRecipe.has(v.recipe) ? [{ ...v, own: false }] : [])),
    ...[...byRecipe.values()].filter((w) => !shipped.has(w.prep!.recipe) && !variationOfPrep(w.prep!.recipe)).map((w) => ({ id: w.prep!.recipe, name: w.name, recipe: w.prep!.recipe, summary: w.summary ?? `What prep learns of a recording with ${w.name}.`, own: true })),
  ];
  if (variations.length === 0) return null;
  // The widest variation's drawing, then each step another has that it has not.
  const widest = [...variations].map((v) => byRecipe.get(v.recipe)!).sort((a, b) => b.nodes.length - a.nodes.length)[0]!;
  const nodes = [...widest.nodes];
  for (const v of variations) for (const n of byRecipe.get(v.recipe)!.nodes) if (!nodes.some((x) => x.id === n.id)) nodes.push(n);
  return {
    id: `${PREP_WORKFLOW}${PREP_A_RECORDING}`,
    name: "Prep a recording",
    summary: comedy
      ? "Reads a recording's file, its sound and its words, then what you pick: who talks, where the laughs are, what to split it into."
      : "Reads a recording's file, its sound and its words, then what you pick: who talks and what to split it into.",
    about: comedy
      ? "One prep with variations. Every recording is read for what it is, its sound and its words; a variation switches on the steps it needs (who talks, the laughs, the bits or topics) and names what to split the recording into. The steps a variation does not use are greyed."
      : "One prep with variations. Every recording is read for what it is, its sound and its words; a variation switches on the steps it needs (who talks, topics) and names what to split the recording into. The steps a variation does not use are greyed.",
    tag: "prep",
    nodes,
    inputs: { recording: "recording" },
    builtin: true,
    defaultPreset: variations[0]!.id,
    presets: variations.map((v) => ({ id: v.id, name: v.name, summary: v.summary, nodes: [{ id: "prep", node: "prep", params: { recipe: v.recipe } }] })),
    prep: {
      recipe: variations[0]!.recipe,
      implicit: [],
      errors: [...new Set(variations.flatMap((v) => byRecipe.get(v.recipe)!.prep!.errors))],
      variations: variations.map((v) => ({ id: v.id, name: v.name, recipe: v.recipe, steps: byRecipe.get(v.recipe)!.nodes.map((n) => n.id), ...(v.own ? { own: true as const } : {}) })),
    },
  };
}

/**
 * The Prep workflows, read each time: the one Prep (537), and each recipe (the engine's `default`, the store's copies, the shipped presets
 * that have no copy of the same id) as its own `prep-<recipe id>` drawing, hidden from the lists but opened by id (a step's link, an old
 * run). One that can't be read is left out.
 */
export function prepWorkflows(store: Store, recipes: PrepRecipes, view: CatalogView, prefer?: Record<string, string[]>): PrepWorkflows {
  const list = async (): Promise<Workflow[]> => {
    const comedy = offersStep(activeConfiguration(), "check-joke");
    const own = await recipes.list().catch(() => [DEFAULT_PREP]);
    const copies = new Set((await store.list("preps").catch(() => [] as string[])).map((f) => f.replace(/\.json$/, "")));
    const out = own.map((r) => prepWorkflow(r, view, !copies.has(r.id), prefer));
    const shipped = await shippedPreps().catch(() => new Map<string, { key: string; recipe: PrepRecipe }>());
    for (const [id, { recipe }] of shipped) {
      if (!comedy && COMEDY_PREP_RECIPES.has(id)) continue;
      if (!own.some((r) => r.id === id)) out.push(prepWorkflow(recipe, view, true, prefer));
    }
    const one = onePrep(out);
    return [...(one ? [one] : []), ...out.map((w) => ({ ...w, hidden: true as const }))];
  };
  return { list, get: async (id) => (id.startsWith(PREP_WORKFLOW) ? ((await list()).find((w) => w.id === id) ?? null) : null) };
}
