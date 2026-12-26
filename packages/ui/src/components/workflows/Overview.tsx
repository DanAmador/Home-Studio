import { useQuery } from "@tanstack/react-query";
import type { Workflow } from "@homestudio/contract/api";
import { Button, Notice, Page } from "@/components/parts";
import { api, explain, retryReach } from "@/lib/api";
import { workflowsHref } from "@/lib/route";
import { aboutParts, runnableOf } from "./graph";
import { RunForm } from "./RunForm";
import { RunPanel } from "./RunPanel";
import { landingHref } from "./runs";
import { RunsList } from "./RunsList";
import { useShows } from "./shows";

/**
 * A workflow as it is first seen (865): what it does and Run, then its runs. The graph of its steps is behind Change steps.
 * `?run=<id>` shows that run in place of the form.
 */
export function Overview({ workflow, run: runId, project, onChangeSteps }: { workflow: Workflow; run: string | null; project: string | null; onChangeSteps: () => void }) {
  const shows = useShows();
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  const runs = useQuery({ queryKey: ["workflow-runs", { workflow: workflow.id, project }], queryFn: () => api.workflowRuns({ workflow: workflow.id, ...(project ? { project } : {}) }), retry: retryReach });
  const run = useQuery({
    queryKey: ["workflow-run", runId],
    queryFn: () => api.workflowRun(runId!),
    enabled: !!runId,
    retry: retryReach,
    refetchInterval: (q) => (q.state.data?.state === "running" ? 5000 : false),
  });
  const { first, more } = aboutParts(workflow.about ?? "");
  const says = workflow.summary ?? first;
  const rest = workflow.summary ? (workflow.about ?? "") : more;
  const query = project ? `?project=${encodeURIComponent(project)}` : "";
  return (
    <Page title={workflow.name} action={<Button onClick={onChangeSteps}>Change steps</Button>}>
      <div className="max-w-2xl space-y-8">
        <div>
          {says && <p className="type-lead">{says}</p>}
          {rest && (
            <details className="mt-1 text-muted-foreground">
              <summary className="cursor-pointer hover:text-foreground">More about it</summary>
              <p className="mt-1">{rest}</p>
            </details>
          )}
          {project && <p className="mt-2 text-muted-foreground">In project {project}</p>}
        </div>
        {runId ? (
          <section aria-label="This run" className="space-y-3">
            {run.isError ? (
              <Notice error title={explain(run.error).detail} action={<Button onClick={() => void run.refetch()}>Try again</Button>} />
            ) : run.data ? (
              <RunPanel run={run.data} step={null} compositions={compositions.data ?? []} />
            ) : (
              <p className="text-muted-foreground">Loading the run…</p>
            )}
            <Button asChild>
              <a href={workflowsHref(workflow.id) + query}>Run it again</a>
            </Button>
          </section>
        ) : (
          <section aria-label="Run it" className="space-y-3">
            <h2 className="type-lead font-semibold">Run it</h2>
            <RunForm
              key={workflow.id}
              plain
              workflow={runnableOf(workflow)}
              project={project ?? undefined}
              onRun={(made) => {
                window.location.hash = landingHref(workflow.id, made, shows);
              }}
            />
          </section>
        )}
        {runs.data && runs.data.length > 0 && (
          <section aria-label="Runs" className="space-y-2">
            <h2 className="type-lead font-semibold">Earlier runs</h2>
            <RunsList runs={runs.data} current={runId} href={(r) => workflowsHref(workflow.id, r.id)} />
          </section>
        )}
      </div>
    </Page>
  );
}
