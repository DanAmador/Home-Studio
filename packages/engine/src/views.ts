import type { Experiment, Parameters } from "@homestudio/contract";

/**
 * Taking the view out of the cases (HomeStudio#53, ADR 0003). A case keeps the values that change the
 * game; the picture's size and the camera are a view, kept by name in the experiment, which a case names.
 * This plans that for experiments saved before views: each distinct set of view values its cases hold
 * becomes a view (`wide`, `wide-2`… or `tall` for a picture taller than wide), each case names its own,
 * and the view values leave the cases and the fixed parameters. It also lists experiments that hold the
 * same cases twice. Pure: nothing is written until the owner has seen the plan.
 */

export interface ViewPlan {
  experiment: string;
  recipe: string;
  /** The views made, by name, each with the view values it holds. */
  views: Record<string, Parameters>;
  /** Each case as it would be saved: its game values, and the view it names. */
  cases: { name: string; view?: string; set: Parameters }[];
  /** The fixed parameters as they would be saved, the view values out. */
  fixed: Parameters;
  /** What the plan leaves as it is, and why: an axis over a view parameter, say. */
  notes: string[];
}

export interface Duplicate {
  /** Two experiments of one recipe, by name. */
  a: string;
  b: string;
  /** The cases both hold with the same values (game and view alike). */
  shared: string[];
  /** Every case of each is in the other: one experiment saved twice. */
  same: boolean;
}

/** Keys sorted all the way down, so two equal values print alike. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

const pick = (values: Parameters, names: ReadonlySet<string>): Parameters => Object.fromEntries(Object.entries(values).filter(([k]) => names.has(k)));
const drop = (values: Parameters, names: ReadonlySet<string>): Parameters => Object.fromEntries(Object.entries(values).filter(([k]) => !names.has(k)));

/** `wide` for a picture as wide as it's tall or wider, `tall` for one taller; `wide` when its size isn't said. */
function shapeOf(view: Parameters): "wide" | "tall" {
  const m = /^(\d+)x(\d+)$/.exec(String(view.size ?? ""));
  return m && Number(m[2]) > Number(m[1]) ? "tall" : "wide";
}

/**
 * The plan for one experiment, given the recipe's view parameters by name. Null when there's nothing to
 * do: it has views already, no case holds a view value, or it has no cases.
 */
export function planViews(name: string, experiment: Experiment, viewParameters: ReadonlySet<string>): ViewPlan | null {
  if (experiment.views && Object.keys(experiment.views).length > 0) return null;
  const cases = experiment.cases ?? [];
  if (cases.length === 0 || viewParameters.size === 0) return null;
  const fixed = experiment.fixed ?? {};
  const notes: string[] = [];
  for (const parameter of Object.keys(experiment.axes ?? {})) {
    if (viewParameters.has(parameter)) notes.push(`The axis over "${parameter}" varies a view parameter: it stays an axis.`);
  }

  // Each case's view: the fixed view values, then its own.
  const viewOf = (set: Parameters) => ({ ...pick(fixed, viewParameters), ...pick(set, viewParameters) });
  if (cases.every((c) => Object.keys(viewOf(c.set)).length === 0)) return null;

  const views: Record<string, Parameters> = {};
  const named = new Map<string, string>();
  const counts: Record<string, number> = {};
  const out = cases.map((c) => {
    const view = viewOf(c.set);
    const set = drop(c.set, viewParameters);
    if (Object.keys(view).length === 0) return { name: c.name, set };
    const key = stable(view);
    let viewName = named.get(key);
    if (!viewName) {
      const shape = shapeOf(view);
      counts[shape] = (counts[shape] ?? 0) + 1;
      viewName = counts[shape] === 1 ? shape : `${shape}-${counts[shape]}`;
      named.set(key, viewName);
      views[viewName] = view;
    }
    return { name: c.name, view: viewName, set };
  });
  return { experiment: name, recipe: experiment.recipe, views, cases: out, fixed: drop(fixed, viewParameters), notes };
}

/** The experiment as the plan would save it. */
export function applyPlan(experiment: Experiment, plan: ViewPlan): Experiment {
  const { fixed: _fixed, ...rest } = experiment;
  return {
    ...rest,
    ...(Object.keys(plan.fixed).length ? { fixed: plan.fixed } : {}),
    views: plan.views,
    cases: plan.cases.map((c) => ({ name: c.name, set: c.set, ...(c.view ? { view: c.view } : {}) })),
  } as Experiment;
}

/** Experiments of one recipe that hold the same cases with the same values: concept's and concept-tiktok's popit, say. */
export function duplicates(experiments: ReadonlyMap<string, Experiment>): Duplicate[] {
  const valuesOf = (e: Experiment) => new Map((e.cases ?? []).map((c) => [c.name, stable({ ...(e.fixed ?? {}), ...c.set })]));
  const names = [...experiments.keys()].sort();
  const out: Duplicate[] = [];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const a = experiments.get(names[i]!)!;
      const b = experiments.get(names[j]!)!;
      if (a.recipe !== b.recipe) continue;
      const va = valuesOf(a);
      const vb = valuesOf(b);
      const shared = [...va.keys()].filter((k) => vb.has(k) && vb.get(k) === va.get(k)).sort();
      if (shared.length === 0) continue;
      out.push({ a: names[i]!, b: names[j]!, shared, same: shared.length === va.size && shared.length === vb.size });
    }
  }
  return out;
}
