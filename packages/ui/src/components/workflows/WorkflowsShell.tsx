import { type MouseEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Workflow } from "@homestudio/contract/api";
import { ask } from "@/lib/dialogs";
import { api, explain, retryReach } from "@/lib/api";
import { runsHref, workflowsHref } from "@/lib/route";
import { useOwnerTools } from "@/lib/owner-tools";
import { Button, Row, Rows, Status } from "@/components/parts";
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
  const link = (w: Workflow, full: boolean) => {
    const on = w.id === current;
    const n = per.get(w.id) ?? 0;
    return (
      <Row
        key={w.id}
        title={w.name}
        sub={full ? (w.summary ?? (w.about ? aboutParts(w.about).first : `${w.nodes.length} steps`)) : undefined}
        href={workflowsHref(w.id) + suffix}
        onSelect={(e) => (on ? e?.preventDefault() : e && askLeave(e))}
        selected={on}
        status={n > 0 ? <Status is="needs-you">{`${n} waiting`}</Status> : undefined}
      />
    );
  };
  const nav = (
    <nav aria-label="Workflows" className="space-y-4 p-3">
      <Rows aria-label="All runs">
        <Row
          title="All runs"
          href={runsHref()}
          onSelect={(e) => e && askLeave(e)}
          selected={current === "runs"}
          status={waiting > 0 ? <Status is="needs-you">{`${waiting} waiting`}</Status> : running > 0 ? <Status is="quiet">{`${running} running`}</Status> : undefined}
        />
      </Rows>
      <div className="grid gap-1.5">
        <Button disabled={create.isPending} onClick={() => void mayLeave(leaving.dirty).then((yes) => yes && create.mutate())} className="w-full border-dashed">
          + New workflow
        </Button>
        <StartFromCopyMenu
          workflows={list.data ?? []}
          project={project}
          confirmLeave={() => mayLeave(leaving.dirty)}
        />
      </div>
      {create.isError && <p role="alert" className="type-small text-destructive">{explain(create.error).detail}</p>}
      {list.isError && <p role="alert" className="type-small text-destructive">{explain(list.error).detail}</p>}
      {ordered.map((g) => (
        <section key={g.key} aria-label={g.title} className="space-y-1">
          <h2 className="px-2.5 type-small font-semibold text-muted-foreground">{g.title}</h2>
          <Rows aria-label={g.title}>{g.list.map((w) => link(w, true))}</Rows>
        </section>
      ))}
      {tests.length > 0 && (
        <details open={tests.some((w) => w.id === current)} className="text-muted-foreground">
          <summary className="cursor-pointer px-2.5 type-small font-semibold select-none hover:text-foreground">Tests ({tests.length})</summary>
          <div className="mt-1">
            <Rows aria-label="Tests">{tests.map((w) => link(w, false))}</Rows>
          </div>
        </details>
      )}
    </nav>
  );
  const shown = list.data?.find((w) => w.id === current);
  return (
    <div className="flex flex-col md:h-[calc(100dvh-3.5rem)] md:flex-row">
      {/* Below md the list folds above the page; from md it is a column of its own. */}
      <details className="border-b md:hidden">
        <summary className="cursor-pointer px-4 py-2 type-body text-muted-foreground">Workflows · {current === "runs" ? "All runs" : (shown?.name ?? "pick one")}</summary>
        {nav}
      </details>
      <aside aria-label="Workflow list" className="hidden w-64 shrink-0 overflow-y-auto border-r bg-card/30 md:block">
        {nav}
      </aside>
      <div className="min-w-0 flex-1 md:h-full md:overflow-y-auto">{children}</div>
    </div>
  );
}
