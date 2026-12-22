import type { ScheduleActionStatus, ScheduleStatus } from "@homestudio/contract/api";
import type { FilmOutcome, Reached, RecipeSpec, ShotManifest, ValueTypeSpec } from "@homestudio/contract";

/**
 * Each schedule action's status after a run, read off the action events it landed (HomeStudio#82):
 * the schedule is the step list, so the producer's own `act` events say which steps were reached.
 * Generic: any producer whose run records actions (`Reached`) gets statuses for any recipe whose
 * parameter is a schedule, a list of a value type with the fields t, who and do.
 */

interface Action {
  t: number;
  who: string;
  do: string;
}

/**
 * The parameters that are schedules: a list of a value type with the fields t, who and do. A camera
 * track (`cameraAction`, HomeStudio#98) isn't one: what it films lands as `camera` events, not actions.
 */
function schedulesOf(recipe: RecipeSpec, valueTypes: readonly ValueTypeSpec[]) {
  return recipe.parameters.filter((spec) => {
    if (spec.type.kind !== "values" || spec.type.name === "cameraAction") return false;
    const name = spec.type.name;
    const fields = new Set(valueTypes.find((v) => v.name === name)?.fields.map((f) => f.name) ?? []);
    return fields.has("t") && fields.has("who") && fields.has("do");
  });
}

const actionsOf = (value: unknown): Action[] =>
  Array.isArray(value)
    ? value.filter((a): a is Action => typeof a === "object" && a !== null && typeof a.t === "number" && typeof a.who === "string" && typeof a.do === "string")
    : [];

/** What each shot of a run reached: a dry film's own answer, or a landed film's manifests; null when they record no actions or beats. */
export function reachedOf(outcome: FilmOutcome): Reached[] | null {
  if (outcome.state === "verified") return outcome.reached;
  if (outcome.state === "failed") return outcome.reached ?? null;
  if (outcome.state !== "done") return null;
  const manifests: ShotManifest[] = outcome.shots ? outcome.shots.map((s) => s.manifest) : [outcome.manifest];
  if (!manifests.some((m) => Array.isArray(m.actions) || Array.isArray(m.beats))) return null;
  return manifests.map((m) => ({
    ...(m.clip && typeof m.clip === "object" ? { clip: m.clip as Reached["clip"] } : {}),
    frames: m.frames,
    actions: Array.isArray(m.actions) ? (m.actions as Reached["actions"]) : [],
    beats: Array.isArray(m.beats) ? (m.beats as Reached["beats"]) : [],
  }));
}

/**
 * Every schedule of the recipe with each action's status: matched in time order to its shot's
 * action events by what it does and to whom (a moment to its beat). The shot is the clip named
 * after the schedule, or the run's only one for a recipe of one schedule. In a run that `failed`,
 * the first action not reached is where it failed; a clip it never began is all not reached. A
 * schedule whose clip a run that ended well didn't film is left out, as is one whose shot recorded
 * no action event in a run that ended well (a recipe that marks beats only), and everything when
 * the run recorded no actions (`reached` null).
 */
export function actionStatuses(recipe: RecipeSpec | undefined, valueTypes: readonly ValueTypeSpec[], parameters: Record<string, unknown>, reached: Reached[] | null, failed: boolean): ScheduleStatus[] {
  if (!recipe || !reached) return [];
  const schedules = schedulesOf(recipe, valueTypes);
  const out: ScheduleStatus[] = [];
  let failedAt = false;
  for (const spec of schedules) {
    const shot = reached.find((r) => r.clip?.name === spec.name) ?? (schedules.length === 1 && reached.length === 1 ? reached[0] : undefined);
    if (!shot && !failed) continue;
    // A run that ended well without one action event: its recipe doesn't say its actions (beats only, say), so none can be told.
    if (!failed && shot && shot.actions.length === 0) continue;
    const actions = actionsOf(parameters[spec.name] ?? spec.default);
    const order = actions.map((a, index) => ({ a, index })).sort((x, y) => x.a.t - y.a.t || x.index - y.index);
    const events = shot ? [...shot.actions].sort((x, y) => x.frame - y.frame) : [];
    const beats = shot ? [...shot.beats].sort((x, y) => x.frame - y.frame) : [];
    let next = 0;
    const used = new Set<number>();
    const statuses = new Map<number, ScheduleActionStatus>();
    for (const { a, index } of order) {
      const base = { index, t: a.t, do: a.do, who: a.who };
      let landed: { frame: number; words: string | null } | null = null;
      if (a.do === "moment") {
        const i = beats.findIndex((b, j) => !used.has(j) && b.name === a.who);
        if (i >= 0) {
          used.add(i);
          landed = { frame: beats[i]!.frame, words: a.who };
        }
      } else {
        const i = events.findIndex((e, j) => j >= next && e.do === a.do && e.who === a.who);
        if (i >= 0) {
          next = i + 1;
          landed = { frame: events[i]!.frame, words: events[i]!.words };
        }
      }
      if (landed) statuses.set(index, { ...base, status: "reached", ...landed });
      else {
        // The first step a failed run never reached is where it failed; one clip of a take holds it.
        const status = failed && !failedAt && shot && a.do !== "moment" ? "failed" : "not_reached";
        if (status === "failed") failedAt = true;
        statuses.set(index, { ...base, status, frame: null, words: null });
      }
    }
    out.push({ parameter: spec.name, clip: shot?.clip?.name ?? null, actions: actions.map((_, i) => statuses.get(i)!) });
  }
  return out;
}
