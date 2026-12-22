import { useSyncExternalStore, type MouseEvent } from "react";
import { emptyLine } from "@/lib/projects";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowRunListing } from "@homestudio/contract/api";
import { MadeBy } from "@/components/MadeBy";
import { newestFirst, runName, runProgress, runSentence, runState } from "@/components/workflows/runs";
import { StateCounts } from "@/components/workflows/states";
import { api, explain, retryReach } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { runCutsHref, runHref } from "@/lib/route";
import { cn } from "@/lib/utils";

const ASIDE_KEY = "homestudio.runs-set-aside";
const asideListeners = new Set<() => void>();
const readAside = (): string => {
  try {
    return localStorage.getItem(ASIDE_KEY) ?? "[]";
  } catch {
    return "[]";
  }
};

/** The runs the owner set aside (kept in this browser; nothing is deleted), live across the header and the list. */
export function useSetAside(): { ids: ReadonlySet<string>; toggle: (id: string) => void } {
  const raw = useSyncExternalStore(
    (cb) => (asideListeners.add(cb), () => void asideListeners.delete(cb)),
    readAside,
  );
  const ids = new Set<string>(JSON.parse(raw) as string[]);
  const toggle = (id: string) => {
    const next = new Set(ids);
    if (!next.delete(id)) next.add(id);
    try {
      localStorage.setItem(ASIDE_KEY, JSON.stringify([...next]));
    } catch {
      /* storage unavailable: the choice lasts until reload only if it can be kept */
    }
    asideListeners.forEach((l) => l());
  };
  return { ids, toggle };
}

/** A run is replaced when a newer run, not failed or cancelled, ran the same workflow and preset on the same footage in the same project. Maps each replaced run to the newest one that replaces it. */
export function replacedBy(runs: readonly WorkflowRunListing[]): Map<string, string> {
  const out = new Map<string, string>();
  const newest = new Map<string, WorkflowRunListing>();
  for (const r of newestFirst(runs)) {
    if (r.state === "failed" || r.state === "cancelled") continue;
    const key = JSON.stringify([r.project, r.workflow, r.preset ?? "", r.inputLabel]);
    const top = newest.get(key);
    if (top) out.set(r.id, top.id);
    else newest.set(key, r);
  }
  return out;
}

/** The runs that still count: not replaced by a newer run and not set aside. The header's dot reads this. */
export const activeRuns = (runs: readonly WorkflowRunListing[], aside: ReadonlySet<string>): WorkflowRunListing[] => {
  const replaced = replacedBy(runs);
  return runs.filter((r) => !replaced.has(r.id) && !aside.has(r.id));
};

/**
 * The runs, newest first and live: each row says its workflow, the footage it ran on and (unless the list is held to one project) its project.
 * `project` held to a name or to null (Loose) lists only that project's runs with no project column; unsaid lists them all. `workflow` narrows to one workflow.
 */
export function RunsList({ project, workflow, runs: given, current, href, onClick }: { project?: string | null; workflow?: string; runs?: readonly WorkflowRunListing[]; current?: string | null; href?: (run: WorkflowRunListing) => string; onClick?: (e: MouseEvent) => void }) {
  // Given its runs (the workflow editor's side list) it lists those, one column wide, with each row opening where `href` says; the words and cells are the same.
  const side = given !== undefined;
  const held = project !== undefined || side;
  const params = { ...(project !== undefined ? { project: project ?? "" } : {}), ...(workflow ? { workflow } : {}) };
  const fetched = useQuery({ queryKey: ["workflow-runs", params], queryFn: () => api.workflowRuns(params), retry: retryReach, enabled: !side });
  const runs = side ? { data: given, isError: false, error: null } : fetched;
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach });
  const { ids, toggle } = useSetAside();

  if (runs.isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {explain(runs.error).detail}
      </p>
    );
  }
  if (!runs.data) return null;
  if (runs.data.length === 0) return <p className="text-sm text-muted-foreground">{typeof project === "string" && project ? emptyLine("runs", project) : "No runs yet."}</p>;
  const replaced = replacedBy(runs.data);
  const newest = newestFirst(runs.data);
  const row = (r: WorkflowRunListing, tag?: "replaced" | "aside") => <RunRow key={r.id} run={r} name={runName(workflows.data, r)} showProject={!held} side={side} current={current} href={href} onClick={onClick} tag={tag} onToggleAside={() => toggle(r.id)} />;
  const main = newest.filter((r) => !replaced.has(r.id) && !ids.has(r.id));
  const folded = (id: string) => newest.filter((r) => replaced.get(r.id) === id && !ids.has(r.id));
  const aside = newest.filter((r) => ids.has(r.id));
  return (
    <div className="space-y-3">
      <ul className="divide-y rounded-xl border bg-card/50">
        {main.map((r) => {
          const older = folded(r.id);
          return (
            <li key={r.id} className="list-none">
              <ul>{row(r)}</ul>
              {older.length > 0 && (
                <details className="border-t px-4 py-2 text-xs text-muted-foreground">
                  <summary className="cursor-pointer select-none hover:text-foreground">{older.length} older {older.length === 1 ? "run" : "runs"} replaced by this one</summary>
                  <ul className="mt-2 divide-y rounded-xl border bg-card/50">{older.map((o) => row(o, "replaced"))}</ul>
                </details>
              )}
            </li>
          );
        })}
      </ul>
      {aside.length > 0 && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none hover:text-foreground">{aside.length} set aside</summary>
          <ul className="mt-2 divide-y rounded-xl border bg-card/50">{aside.map((o) => row(o, "aside"))}</ul>
        </details>
      )}
    </div>
  );
}

function RunRow({ run, name, showProject, side, current, href, onClick, tag, onToggleAside }: { run: WorkflowRunListing; name: string; showProject: boolean; side: boolean; current?: string | null; href?: (run: WorkflowRunListing) => string; onClick?: (e: MouseEvent) => void; tag?: "replaced" | "aside"; onToggleAside: () => void }) {
  const { done, total } = runProgress(run.counts);
  const state = tag === "replaced" ? "replaced" : tag === "aside" ? "set aside" : runState(run);
  const waiting = (run.parked > 0 || run.state === "parked") && !tag;
  const open = href ? href(run) : runHref(run.id);
  return (
    <li aria-current={run.id === current ? "true" : undefined} className={cn("grid items-center gap-x-4 gap-y-1 px-4 py-3", run.id === current && "bg-accent", side ? "" : showProject ? "sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1.2fr)_8rem_minmax(0,1fr)_minmax(0,1fr)]" : "sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1.2fr)_8rem_minmax(0,1fr)_minmax(0,1fr)]")}>
      {showProject && <span className={cn("tc truncate text-sm", run.project === null && "text-muted-foreground")}>{run.project ?? "Loose"}</span>}
      <a href={open} onClick={onClick} className="tc truncate text-sm underline-offset-4 hover:underline">
        {name}
      </a>
      <span className="tc truncate text-xs text-muted-foreground" title={run.inputLabel}>
        {run.inputLabel || "–"}
      </span>
      <span className={cn("tc text-xs", state === "waiting on you" && "text-primary", state === "failed" && "text-destructive", state === "running" && "text-foreground")}>{state}</span>
      <div className="space-y-1">
        <a href={waiting && !href ? runCutsHref(run.id) : open} onClick={onClick} className={cn("tc block text-xs underline-offset-4 hover:underline", waiting && "font-medium text-primary", state === "failed" && "text-destructive")}>
          {runSentence(run, name)}
        </a>
        <details className="space-y-1 text-[11px] text-muted-foreground">
          <summary className="cursor-pointer select-none hover:text-foreground">{total === 0 ? "no items yet" : `${done} of ${total} done`}</summary>
          <div className="h-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
            <div className="h-full bg-ok" style={{ width: total ? `${(done / total) * 100}%` : 0 }} />
          </div>
          <StateCounts counts={run.counts} />
        </details>
      </div>
      <div className="space-y-0.5">
        {run.madeBy ? <MadeBy madeBy={run.madeBy} verb="Started" /> : <p className="tc text-[11px] text-muted-foreground">Started {formatDateTime(run.startedAt)}</p>}
        <button type="button" onClick={onToggleAside} className="text-[11px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
          {tag === "aside" ? "Bring back" : "Set aside"}
        </button>
      </div>
    </li>
  );
}
