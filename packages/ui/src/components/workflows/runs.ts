import type { Shows } from "./shows";
import { stretchOf, type Workflow, type WorkflowRun, type WorkflowRunListing } from "@homestudio/contract/api";
import { formatDateTime } from "@/lib/format";
import { runCutsHref, workflowsHref } from "@/lib/route";

/** What a run says beside its waiting clips while a step before a Review still works (785). */
export const FINDING = "still finding more";

/** A run in a line for a list: when it started, then what it is doing or waits on (`2026-10-31 22:55 · 15 waiting on you`). */
export function runWords(run: Pick<WorkflowRunListing, "startedAt" | "state" | "parked" | "finding">): string {
  return `${formatDateTime(run.startedAt)} · ${run.parked > 0 ? `${run.parked} waiting on you${run.finding ? `, ${FINDING}` : ""}` : run.state}`;
}

/** The run (and its item) that has a Review waiting on the composition, for the studio's bar: the first one listed, which is the newest of those waiting. */
export function waitingOn(runs: readonly WorkflowRunListing[], composition: string): { run: WorkflowRunListing; item: string } | null {
  for (const run of runs) {
    // A cut's Review waits on its source too (349), one per cut: it is answered on the source's Cuts lane, not by one Continue here.
    const found = run.waiting.find((w) => w.composition === composition && !w.cut);
    if (found) return { run, item: found.item };
  }
  return null;
}

/** Whether a run makes cuts: one of its steps (a held workflow's too, flattened into the run) says it makes cuts, which writes a cut's source. */
export const makesCuts = (run: Pick<WorkflowRun, "nodes">, shows: Shows): boolean => run.nodes.some((n) => shows(n) === "cuts");

/** Where Run lands (gig-stress-test 340): a run that makes cuts on its Cuts board, any other on its steps in the workflow's page; a try (581) on its steps too, its cuts being on no board. */
export const landingHref = (workflow: string, run: Pick<WorkflowRun, "id" | "nodes"> & Partial<Pick<WorkflowRun, "input">>, shows: Shows): string => (makesCuts(run, shows) && !stretchOf(run.input) ? runCutsHref(run.id) : workflowsHref(workflow, run.id));

/** Whether a run waits on the owner: something in it is parked. The one rule for every count, group, state and next action. */
export const waitsOnYou = (run: Pick<WorkflowRunListing, "state" | "parked">): boolean => run.parked > 0 || run.state === "parked";

/** A run's state in plain words: one waiting on a Review says so. */
export function runState(run: Pick<WorkflowRunListing, "state" | "parked">): string {
  return waitsOnYou(run) ? "waiting on you" : run.state;
}

/** How far a run is: the items finished (done or cached) of all it has, skipped ones left out. */
export function runProgress(counts: WorkflowRunListing["counts"]): { done: number; total: number } {
  const n = (s: keyof typeof counts) => counts[s] ?? 0;
  const done = n("done") + n("cached");
  return { done, total: done + n("planned") + n("queued") + n("running") + n("parked") + n("failed") };
}

/** Runs newest first (the engine lists those waiting on the owner first; the Runs page keeps time order and marks them). */
export const newestFirst = (runs: readonly WorkflowRunListing[]): WorkflowRunListing[] => [...runs].sort((a, b) => b.startedAt.localeCompare(a.startedAt));

/**
 * A run is replaced when a newer run, not failed or cancelled, ran the same workflow on the same recording in the same project, whatever
 * its preset (857). Maps each replaced run to the newest one that replaces it.
 */
export function replacedBy(runs: readonly WorkflowRunListing[]): Map<string, string> {
  const out = new Map<string, string>();
  const newest = new Map<string, WorkflowRunListing>();
  for (const r of newestFirst(runs)) {
    if (r.state === "failed" || r.state === "cancelled") continue;
    const key = JSON.stringify([r.project, r.workflow, r.ranOn]);
    const top = newest.get(key);
    if (top) out.set(r.id, top.id);
    else newest.set(key, r);
  }
  return out;
}

/** The runs that still count: not replaced by a newer run and not set aside. */
export const activeRuns = (runs: readonly WorkflowRunListing[], aside: ReadonlySet<string>): WorkflowRunListing[] => {
  const replaced = replacedBy(runs);
  return runs.filter((r) => !replaced.has(r.id) && !aside.has(r.id));
};

/** The runs that ask for a review: every count of what waits on the owner reads this, so an older run of the same recording never adds to one. */
export const askingRuns = (runs: readonly WorkflowRunListing[], aside: ReadonlySet<string>): WorkflowRunListing[] => activeRuns(runs, aside).filter(waitsOnYou);

/** A run's workflow by name, and the preset it ran as (495): "Find moments · Stand-up". Its id where the workflow isn't listed. */
export function runName(workflows: readonly Pick<Workflow, "id" | "name" | "presets">[] | undefined, run: Pick<WorkflowRunListing, "workflow" | "preset">): string {
  const w = workflows?.find((x) => x.id === run.workflow);
  const preset = run.preset ? (w?.presets?.find((p) => p.id === run.preset)?.name ?? run.preset) : null;
  return `${w?.name ?? run.workflow}${preset ? ` · ${preset}` : ""}`;
}

/**
 * What a run waits on the owner for. `parked` counts every parked item, but `waiting` names only the Reviews of cuts and edits: a sound sync to
 * check, or a step held at the AI limit or for a producer, is in the count alone and is called a step, never a cut (877). An item can be in
 * `waiting` more than once.
 */
function waitsFor(run: Pick<WorkflowRunListing, "parked" | "waiting">): string {
  const cuts = new Set(run.waiting.filter((w) => w.cut).map((w) => w.item)).size;
  const reviews = new Set(run.waiting.map((w) => w.item)).size;
  const edits = reviews - cuts;
  const steps = Math.max(run.parked, 1) - reviews;
  const say = (n: number, what: string, after: string) => (n > 0 ? [`${n} ${what}${n === 1 ? " waits" : "s wait"} for ${after}`] : []);
  return [...say(cuts, "cut", "your review"), ...say(edits, "edit", "your review"), ...say(steps, "step", "you")].join(", ");
}

/** One sentence for a run row: what waits on the owner, how far along it is, or how it ended. */
export function runSentence(run: Pick<WorkflowRunListing, "state" | "parked" | "waiting" | "counts" | "finding">, workflowName?: string): string {
  if (waitsOnYou(run)) return `${waitsFor(run)}${run.finding ? `, ${FINDING}` : ""}`;
  if (run.state === "failed") {
    const n = run.counts.failed ?? 0;
    return `Failed: ${n} ${n === 1 ? "item" : "items"}`;
  }
  if (run.state === "done") return "Done";
  if (run.state === "cancelled") return "Cancelled";
  const { done, total } = runProgress(run.counts);
  return `${workflowName || "Finding clips"}: ${done} of ${total} done`;
}
