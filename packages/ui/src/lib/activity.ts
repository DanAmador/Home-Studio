import type { Export, WorkflowRunListing } from "@homestudio/contract/api";
import { runProgress } from "@/components/workflows/runs";
import { shapeOf, STATE_WORD } from "@/lib/exports";
import { exportsHref, projectHref, runHref } from "@/lib/route";

/** One line of the status panel: what it says, where it opens, and whether it waits on the owner. */
export interface ActivityRow {
  key: string;
  /** The project first, in a column of its own: it never truncates. */
  project: string;
  /** What is happening: "39 waiting", "Running 46/179", "Rendering 40%". */
  state: string;
  /** The workflow or render's name: the part that truncates. */
  name: string;
  href: string;
  waiting: boolean;
  /** A run or export that failed in the last day: red, and opening it is where Try again or Run again from here lives. */
  failed?: true;
  /** When it failed, as an ISO time. */
  at?: string;
}

const MAX_RENDERS = 6;

/**
 * What is running or waits on the owner across all projects: runs parked at a Review first, then runs running,
 * then renders in progress (each opening its project's tab). `projectOf` names a composition's project.
 */
export function activityRows(runs: readonly WorkflowRunListing[], exports: readonly Export[], projectOf: (composition: string) => string | null, nameOf: (workflow: string) => string = (w) => w): ActivityRow[] {
  const where = (project: string | null) => project ?? "Loose";
  const rows: ActivityRow[] = [];
  for (const r of runs) {
    if (r.parked > 0 || r.state === "parked") rows.push({ key: `run-${r.id}`, waiting: true, href: projectHref(r.project, "runs"), project: where(r.project), state: `${r.parked} waiting`, name: nameOf(r.workflow) });
  }
  for (const r of runs) {
    if (r.state !== "running" || r.parked > 0) continue;
    const { done, total } = runProgress(r.counts);
    rows.push({ key: `run-${r.id}`, waiting: false, href: projectHref(r.project, "runs"), project: where(r.project), state: `Running ${done}/${total}`, name: nameOf(r.workflow) });
  }
  const live = exports.filter((e) => e.state === "rendering" || e.state === "queued");
  for (const e of live.slice(0, MAX_RENDERS)) {
    const project = projectOf(e.composition);
    const percent = e.progress ? ` ${Math.round(e.progress.percent)}%` : "";
    rows.push({ key: `render-${e.id}`, waiting: false, href: projectHref(project, "exports"), project: where(project), state: `${STATE_WORD[e.state]}${percent}`, name: [e.title ?? e.composition, shapeOf(e)].join(" · ") });
  }
  return rows;
}

/** How long a failure stays in the menu. */
export const FAILED_FOR_MS = 24 * 60 * 60 * 1000;

/** How many of the failed rows came after `seen` (an ISO time, null when the menu was never opened): the ones the red mark on the dot is for. */
export const unseenCount = (rows: readonly ActivityRow[], seen: string | null): number => rows.filter((r) => r.failed && r.at && (seen === null || Date.parse(r.at) > Date.parse(seen))).length;

/**
 * The runs and exports that failed in the last day, newest first.
 * A run opens its page (Run again from here), an export its detail (Try again).
 */
export function failedRows(runs: readonly WorkflowRunListing[], exports: readonly Export[], projectOf: (composition: string) => string | null, nameOf: (workflow: string) => string = (w) => w, now: number): ActivityRow[] {
  const fresh = (at: string | null | undefined): at is string => {
    const t = at ? Date.parse(at) : NaN;
    return Number.isFinite(t) && now - t <= FAILED_FOR_MS;
  };
  const rows: ActivityRow[] = [];
  for (const r of runs) {
    if (r.state === "failed" && fresh(r.endedAt)) rows.push({ key: `failed-run-${r.id}`, failed: true, at: r.endedAt, waiting: false, href: runHref(r.id), project: r.project ?? "Loose", state: "Failed", name: nameOf(r.workflow) });
  }
  for (const e of exports) {
    const at = e.endedAt ?? e.startedAt ?? e.enqueuedAt;
    if (e.state === "failed" && fresh(at)) rows.push({ key: `failed-render-${e.id}`, failed: true, at, waiting: false, href: exportsHref(e.id), project: projectOf(e.composition) ?? "Loose", state: "Failed", name: [e.title ?? e.composition, shapeOf(e)].join(" · ") });
  }
  return rows.sort((a, b) => Date.parse(b.at!) - Date.parse(a.at!));
}
