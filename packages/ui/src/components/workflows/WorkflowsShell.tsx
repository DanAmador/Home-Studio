import { type MouseEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Workflow } from "@homestudio/contract/api";
import { ask } from "@/lib/dialogs";
import { api, explain, retryReach } from "@/lib/api";
import { runsHref, workflowsHref } from "@/lib/route";
import { useOwnerTools } from "@/lib/owner-tools";
import { cn } from "@/lib/utils";
import { useSetAside } from "@/components/RunsList";
import { askingRuns } from "./runs";
import { aboutParts, isTest, newId, postsToYouTube, workflowGroups, yoursFirst } from "./graph";
import { StartFromCopyMenu } from "./Palette";

/**
 * Unsaved changes in the graph on show: the list's links ask before they leave them. The editor keeps it current; a hash change has no
 * beforeunload of its own, so the list asks itself.
 */
export const leaving = { dirty: false };
/** Whether the draft on show may be left: at once when nothing is unsaved, otherwise the owner is asked. */
export const mayLeave = async (dirty: boolean): Promise<boolean> => !dirty || ask("This workflow has unsaved changes. Leave without saving?", "Leave");
/** A link that asks first: held, then followed if the answer is to leave. */
export function askBeforeLink(e: MouseEvent<Element>, dirty: boolean): void {
  if (!dirty) return;
  e.preventDefault();
  const href = e.currentTarget.getAttribute("href")!;
  void mayLeave(true).then((yes) => {
    if (yes) window.location.hash = href;
  });
}
const askLeave = (e: MouseEvent<Element>) => askBeforeLink(e, leaving.dirty);

/** What waits on the owner per workflow: the runs of it waiting on a Review, and of all runs. */
function useWaiting() {
  const runs = useQuery({ queryKey: ["workflow-runs", {}], queryFn: () => api.workflowRuns({}), retry: retryReach });
  const { ids } = useSetAside();
  const waiting = askingRuns(runs.data ?? [], ids);
  const per = new Map<string, number>();
  for (const r of waiting) per.set(r.workflow, (per.get(r.workflow) ?? 0) + 1);
  const running = (runs.data ?? []).filter((r) => r.state === "running").length;
  return { per, waiting: waiting.length, running };
}

/**
 * The one Workflows page (499): the workflows by tag on the left (Prep recipes included), All runs at their head, and on the right of it the
 * page's own part: the picked workflow's graph with its runs (`#/:workflows/<id>`), every run (`#/:runs`) or one run's steps (`#/:runs/<run>`).
 * `current` is the workflow on show, or `"runs"` for All runs. `project` rides along on the workflows' links (`?project=`).
 */
export function WorkflowsShell({ current, project = null, children }: { current: string | null; project?: string | null; children: ReactNode }) {
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach });
  const { per, waiting, running } = useWaiting();
  const { simple } = useOwnerTools();
  const suffix = project ? `?project=${encodeURIComponent(project)}` : "";
  const create = useMutation({
    mutationFn: (): Promise<Workflow> => api.saveWorkflow({ id: newId((list.data ?? []).map((w) => w.id)), name: "New workflow", nodes: [] }),
    onSuccess: async (made) => {
      await queryClient.invalidateQueries({ queryKey: ["workflows"] });
      window.location.hash = workflowsHref(made.id) + suffix;
    },
  });
  const ordered = yoursFirst(workflowGroups((list.data ?? []).filter((w) => !simple || !postsToYouTube(w))));
  const tests = (list.data ?? []).filter((w) => isTest(w) && !w.hidden);
  const link = (w: Workflow) => (
    <li key={w.id}>
      <a href={workflowsHref(w.id) + suffix} onClick={w.id === current ? (e) => e.preventDefault() : askLeave} aria-current={w.id === current ? "page" : undefined} className={cn("tc block truncate rounded-md border bg-card px-2 py-1.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring", w.id === current && "border-primary/60 bg-accent")}>
        {w.name}
      </a>
    </li>
  );
  const nav = (
    <nav aria-label="Workflows" className="space-y-4 p-3">
      <a
        href={runsHref()}
        onClick={askLeave}
        aria-current={current === "runs" ? "page" : undefined}
        className={cn("tc flex items-baseline gap-2 rounded-md border px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring", current === "runs" && "bg-accent")}
      >
        <span className="whitespace-nowrap font-medium">All runs</span>
        {waiting > 0 && <span className="ml-auto whitespace-nowrap text-[10px] text-primary" title={`${waiting} ${waiting === 1 ? "run waits" : "runs wait"} on you`}>{waiting} waiting</span>}
        {waiting === 0 && running > 0 && <span className="ml-auto whitespace-nowrap text-[10px] text-muted-foreground">{running} running</span>}
      </a>
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          disabled={create.isPending}
          onClick={() => void mayLeave(leaving.dirty).then((yes) => yes && create.mutate())}
          className="tc w-full rounded-md border border-dashed px-2 py-1.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          + New workflow
        </button>
        <StartFromCopyMenu
          workflows={list.data ?? []}
          project={project}
          confirmLeave={() => mayLeave(leaving.dirty)}
        />
      </div>
      {create.isError && <p role="alert" className="text-xs text-destructive">{explain(create.error).detail}</p>}
      {list.isError && <p role="alert" className="text-xs text-destructive">{explain(list.error).detail}</p>}
      {ordered.map((g) => (
        <section key={g.key} aria-label={g.title} className="space-y-1">
          <h2 className="legend">{g.title}</h2>
          <ul className="space-y-1">
            {g.list.map((w) => {
              const on = w.id === current;
              const n = per.get(w.id) ?? 0;
              return (
                <li key={w.id}>
                  <a
                    href={workflowsHref(w.id) + suffix}
                    onClick={on ? (e) => e.preventDefault() : askLeave}
                    aria-current={on ? "page" : undefined}
                    title={w.about ? aboutParts(w.about).first : w.name}
                    className={cn("block rounded-md border bg-card px-2 py-1.5 outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring", on && "border-primary/60 bg-accent")}
                  >
                    <span className="tc flex items-baseline gap-2 text-xs">
                      <span className="min-w-0 flex-1 truncate">{w.name}</span>
                      {n > 0 && <span className="shrink-0 text-[10px] text-primary" title={`${n} ${n === 1 ? "run waits" : "runs wait"} on you`}>{n} waiting</span>}
                    </span>
                    <span className="line-clamp-2 text-[10px] leading-snug text-muted-foreground">{w.summary ?? (w.about ? aboutParts(w.about).first : `${w.nodes.length} steps`)}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {tests.length > 0 && (
        <details open={tests.some((w) => w.id === current)} className="text-xs text-muted-foreground">
          <summary className="legend cursor-pointer select-none hover:text-foreground">Tests ({tests.length})</summary>
          <ul className="mt-1 space-y-1">{tests.map(link)}</ul>
        </details>
      )}
    </nav>
  );
  const shown = list.data?.find((w) => w.id === current);
  return (
    <div className="flex flex-col md:h-[calc(100dvh-3.5rem)] md:flex-row">
      {/* Below md the list folds above the page; from md it is a column of its own. */}
      <details className="border-b md:hidden">
        <summary className="tc cursor-pointer px-4 py-2 text-xs text-muted-foreground">Workflows · {current === "runs" ? "All runs" : (shown?.name ?? "pick one")}</summary>
        {nav}
      </details>
      <aside aria-label="Workflow list" className="hidden w-60 shrink-0 overflow-y-auto border-r bg-card/30 md:block">
        {nav}
      </aside>
      <div className="min-w-0 flex-1 md:h-full md:overflow-y-auto">{children}</div>
    </div>
  );
}
