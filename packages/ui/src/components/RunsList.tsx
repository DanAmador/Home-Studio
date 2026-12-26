import { Fragment, useSyncExternalStore, type MouseEvent } from "react";
import { emptyLine } from "@/lib/projects";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowRunListing } from "@homestudio/contract/api";
import { Button, Notice, Row, Rows, Status } from "@/components/parts";
import { newestFirst, replacedBy, runName, runSentence, waitsOnYou } from "@/components/workflows/runs";
import { api, explain, retryReach } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { madeByWho } from "@/lib/made-by";
import { runCutsHref, runHref, workflowsHref } from "@/lib/route";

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

/** Where a run stands for the owner: it needs them (waiting, or failed), it is under way, or it is over. */
const groupOf = (r: WorkflowRunListing): "needs-you" | "running" | "done" =>
  waitsOnYou(r) || r.state === "failed" ? "needs-you" : r.state === "running" ? "running" : "done";
const GROUPS = [
  { id: "needs-you", title: "Needs you" },
  { id: "running", title: "Running" },
  { id: "done", title: "Done" },
] as const;

/**
 * The runs, newest first and live: each row says its workflow, the footage it ran on, where it stands and its one next step.
 * `project` held to a name or to null (Loose) lists only that project's runs without naming it; unsaid lists them all. `workflow` narrows to one workflow.
 * `grouped` splits them into what needs you, what is running and what is done (the Runs page).
 */
export function RunsList({ project, workflow, runs: given, current, href, onClick, grouped }: { project?: string | null; workflow?: string; runs?: readonly WorkflowRunListing[]; current?: string | null; href?: (run: WorkflowRunListing) => string; onClick?: (e: MouseEvent) => void; grouped?: boolean }) {
  // Given its runs (a workflow's own lists) it lists those, with each row opening where `href` says; the words and cells are the same.
  const side = given !== undefined;
  const held = project !== undefined || side;
  const params = { ...(project !== undefined ? { project: project ?? "" } : {}), ...(workflow ? { workflow } : {}) };
  const fetched = useQuery({ queryKey: ["workflow-runs", params], queryFn: () => api.workflowRuns(params), retry: retryReach, enabled: !side });
  const runs = side ? { data: given, isError: false, error: null } : fetched;
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach });
  const { ids, toggle } = useSetAside();

  if (runs.isError) return <Notice error title={explain(runs.error).detail} action={<Button onClick={() => void fetched.refetch()}>Try again</Button>} />;
  if (!runs.data) return null;
  if (runs.data.length === 0)
    return (
      <Notice
        title={typeof project === "string" && project ? emptyLine("runs", project) : "No runs yet."}
        action={
          <Button asChild>
            <a href={workflowsHref()}>See the workflows</a>
          </Button>
        }
      />
    );
  const replaced = replacedBy(runs.data);
  const newest = newestFirst(runs.data);
  const row = (r: WorkflowRunListing, tag?: "replaced" | "aside") => <RunRow key={r.id} run={r} name={runName(workflows.data, r)} showProject={!held} current={current} href={href} onClick={onClick} tag={tag} onToggleAside={() => toggle(r.id)} />;
  const main = newest.filter((r) => !replaced.has(r.id) && !ids.has(r.id));
  const folded = (id: string) => newest.filter((r) => replaced.get(r.id) === id && !ids.has(r.id));
  const aside = newest.filter((r) => ids.has(r.id));
  const list = (label: string, shown: readonly WorkflowRunListing[]) => (
    <Rows aria-label={label} flush>
      {shown.map((r) => {
        const older = folded(r.id);
        return (
          <Fragment key={r.id}>
            {row(r)}
            {older.length > 0 && (
              <li className="pl-2.5">
                <details className="text-muted-foreground">
                  <summary className="cursor-pointer type-small select-none hover:text-foreground">{older.length} older {older.length === 1 ? "run" : "runs"} replaced by this one</summary>
                  <Rows aria-label="Replaced runs">{older.map((o) => row(o, "replaced"))}</Rows>
                </details>
              </li>
            )}
          </Fragment>
        );
      })}
    </Rows>
  );
  return (
    <div className="space-y-6">
      {grouped
        ? GROUPS.map(({ id, title }) => {
            const shown = main.filter((r) => groupOf(r) === id);
            return shown.length === 0 ? null : (
              <section key={id} aria-label={title} className="space-y-1">
                <h2 className="type-lead font-semibold">{title}</h2>
                {list(title, shown)}
              </section>
            );
          })
        : list("Runs", main)}
      {aside.length > 0 && (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer type-small select-none hover:text-foreground">{aside.length} set aside</summary>
          <Rows aria-label="Set aside runs">{aside.map((o) => row(o, "aside"))}</Rows>
        </details>
      )}
    </div>
  );
}

function RunRow({ run, name, showProject, current, href, onClick, tag, onToggleAside }: { run: WorkflowRunListing; name: string; showProject: boolean; current?: string | null; href?: (run: WorkflowRunListing) => string; onClick?: (e: MouseEvent) => void; tag?: "replaced" | "aside"; onToggleAside: () => void }) {
  const waiting = waitsOnYou(run) && !tag;
  const open = href ? href(run) : runHref(run.id);
  const clips = waiting && !href && run.waiting.some((w) => w.cut);
  const next = waiting ? (clips ? "Review clips" : run.waiting.length > 0 ? "Review" : "See what waits") : run.state === "failed" ? "See what failed" : run.state === "running" ? "Watch" : run.state === "done" ? "See results" : "Open";
  const status = tag ? (
    <Status is="quiet">{tag === "replaced" ? "Replaced" : "Set aside"}</Status>
  ) : waiting ? (
    <Status is="needs-you" />
  ) : run.state === "failed" ? (
    <Status is="failed" />
  ) : run.state === "done" ? (
    <Status is="ready">Done</Status>
  ) : (
    <Status is="quiet">{run.state === "running" ? "Running" : "Cancelled"}</Status>
  );
  const sub = [
    showProject ? (run.project ?? "Loose") : null,
    run.inputLabel || null,
    run.state === "done" || run.state === "cancelled" ? (waiting ? runSentence(run) : null) : runSentence(run, "Working"),
    run.madeBy ? `Started by ${madeByWho(run.madeBy)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Row
      testid="run"
      title={name}
      sub={sub || undefined}
      wrap
      href={open}
      onSelect={onClick as ((e?: MouseEvent) => void) | undefined}
      selected={run.id === current}
      status={status}
      time={formatDateTime(run.startedAt)}
      actions={
        <>
          <Button asChild>
            <a href={clips ? runCutsHref(run.id) : open} onClick={onClick}>{next}</a>
          </Button>
          <Button look="bare" onClick={onToggleAside}>{tag === "aside" ? "Bring back" : "Set aside"}</Button>
        </>
      }
    />
  );
}
