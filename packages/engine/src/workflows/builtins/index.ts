import { type Workflow, withPreset } from "@homestudio/contract/api";
import { activeConfiguration, offeredWorkflow } from "../../configuration";
import type { Store } from "../../store";
import checkAClip from "../../../configurations/parts/workflows/check-a-clip.json";
import findMoments from "../../../configurations/parts/workflows/find-moments.json";
import findMomentsInAGig from "../../../configurations/parts/workflows/find-moments-in-a-gig.json";
import finishShorts from "../../../configurations/parts/workflows/finish-shorts.json";
import publishApprovedCuts from "../../../configurations/parts/workflows/publish-approved-cuts.json";
import syncTakes from "../../../configurations/parts/workflows/sync-takes.json";
import translateAndExport from "../../../configurations/parts/workflows/translate-and-export.json";

/**
 * The workflows that ship with the engine (ticket 257), listed beside the store's; a workflow saved under the same id is the
 * owner's own copy and wins. Small ones held by reference (ticket 310): Find moments in a gig holds Sync takes and Find moments
 * with the chosen preset (`talk`, `stand-up`, `every-moment`), which holds Finish shorts; each also runs alone. Publish approved
 * cuts sends a cut the owner approved to YouTube, private (354). Translate and export drafts a language and renders each (385).
 * Check a clip shows each step of making one cut on its own, ending on a draft render (inspects-runs 460).
 * Find moments (steps-and-workflows 495) is the one workflow that finds a recording's moments, with four presets picked at Run:
 * Stand-up, Talk (its own steps), Every moment, and Comedy show (512). Find moments in a gig (496) lines a gig's cameras up
 * with Sync takes, then runs Find moments per take, with Stand-up, Talk and Every moment; its Every moment preps each camera
 * first. The five workflows they replaced stay under their old ids, hidden, each a preset: a folder may be bound to one, the
 * Library's Cut into parts runs one by recipe, and past runs name them (a parked run goes on with the steps it was started with).
 */
const FIND_MOMENTS = findMoments as unknown as Workflow;
const FIND_MOMENTS_IN_A_GIG = findMomentsInAGig as unknown as Workflow;

/** An old id that runs as `base`'s preset `preset` (495, 496): its steps, under its old id and name, left off the lists. */
function oldId(id: string, name: string, preset: string, base = FIND_MOMENTS): Workflow {
  const p = base.presets!.find((x) => x.id === preset)!;
  return { ...withPreset(base, preset)!, id, name, summary: `${base.name} with its ${p.name} preset, under its old id.`, about: `${p.summary} The ${p.name} preset of ${base.name}, kept under this id for the runs and workflows that name it.`, hidden: true };
}

/** Every workflow the engine can ship: the parts library the configurations turn on (643). What a run offers is `shippedWorkflows()`. */
export const BUILTIN_WORKFLOWS = ([
  FIND_MOMENTS,
  syncTakes,
  FIND_MOMENTS_IN_A_GIG,
  finishShorts,
  publishApprovedCuts,
  translateAndExport,
  checkAClip,
  oldId("comedian-set", "Comedian set", "stand-up"),
  oldId("recording-to-cuts", "Recording → cuts", "talk"),
  oldId("every-moment", "Every moment", "every-moment"),
  oldId("gig-to-shorts", "Gig → shorts", "stand-up", FIND_MOMENTS_IN_A_GIG),
  oldId("clips-to-every-moment", "Clips → every moment", "every-moment", FIND_MOMENTS_IN_A_GIG),
] as unknown as Workflow[]).map((w): Workflow => ({ ...w, builtin: true }));

/** The shipped workflows the running configuration offers: the parts it turns on, with the presets it turns on, and its own. */
export function shippedWorkflows(): Workflow[] {
  const c = activeConfiguration();
  const own = c.ownWorkflows.map((w) => offeredWorkflow({ ...c, parts: { ...c.parts, workflows: "all" } }, w)!);
  const parts = BUILTIN_WORKFLOWS.flatMap((w) => offeredWorkflow(c, w) ?? []).filter((w) => !own.some((o) => o.id === w.id));
  return [...parts, ...own];
}

/** The workflow by id: the store's, else the one shipped, else (when the engine hands its Prep workflows, 500) the one a prep recipe is drawn as. */
export async function workflowOf(store: Store, id: string, prep?: { get(id: string): Promise<Workflow | null> }): Promise<Workflow | null> {
  return (await store.readJson<Workflow>(`workflows/${id}.json`)) ?? shippedWorkflows().find((w) => w.id === id) ?? (await prep?.get(id)) ?? null;
}
