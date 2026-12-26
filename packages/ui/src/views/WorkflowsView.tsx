import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { insideOf, landingWorkflow, trailOf } from "@/components/workflows/graph";
import { Button, Notice, Page } from "@/components/parts";
import { mayLeave, leaving, WorkflowsShell } from "@/components/workflows/WorkflowsShell";
import { Overview } from "@/components/workflows/Overview";
import { dropDraft, hasDraft, WorkflowEditor } from "@/components/workflows/WorkflowEditor";
import { api, explain, retryReach } from "@/lib/api";
import { Skeleton } from "@/components/ui/skeleton";
import { keepSeen, lastSeen } from "@/views/last-seen";
import { claudeHref, useRoute, workflowsHref } from "@/lib/route";
import { projectWorkflowOf } from "@/views/ProjectView";

const LAST = "homestudio:last-workflow";
const remembered = (): string | null => {
  try {
    return localStorage.getItem(LAST);
  } catch {
    return null;
  }
};

/**
 * The one Workflows page (499): the list by tag on the left (WorkflowsShell), the picked workflow beside it: what it does and Run (Overview), its graph behind
 * Change steps (`?steps=1`, or a link naming a step; an unsaved draft opens it too).
 * `#/:workflows` opens straight into a workflow: the workflow last opened here (kept per browser), else the first built-in template. `#/:workflows/<id>` is one
 * as an editable graph, full screen, with each step lit by the run on show (`?run=<id>`); the side panel's Workflows tab opens the others and starts a new one.
 * `?project=<name>` (from a project) puts that project's footage first in the Library tab. Run sends it (482): the run is that project's.
 */
export function WorkflowsView() {
  const route = useRoute();
  const id = route.page === "workflows" ? route.workflowId : null;
  const asked = route.params.get("project");
  // Kept across the hash changes that drop it (a run on show, a step opened), set again by each arrival without an id or with one.
  const [project, setProject] = useState(asked);
  const list = useQuery({
    queryKey: ["workflows"],
    queryFn: () => api.workflows().then((a) => (keepSeen("workflows", a), a)),
    retry: retryReach,
    // The last list seen is on screen at once while the fresh one is fetched.
    placeholderData: (previous) => previous ?? lastSeen<Awaited<ReturnType<typeof api.workflows>>>("workflows"),
  });
  const outer = id ? list.data?.find((w) => w.id === id) : undefined;
  // `?inside=<step>,<step>` opens the workflows held by those Workflow steps, in place: the last is the one on show, the breadcrumb runs back out.
  const { trail, broken } = outer ? trailOf(outer, insideOf(route.params.get("inside")), list.data ?? []) : { trail: [], broken: null };
  const workflow = trail.length > 0 ? trail[trail.length - 1]!.workflow : outer;

  // The steps stay open while this workflow is on show, though the graph's own links drop the `steps` they came with.
  const asksSteps = ["steps", "step", "field", "inside"].some((p) => route.params.has(p));
  const [stepsOf, setStepsOf] = useState<string | null>(null);
  useEffect(() => {
    if (id) setStepsOf((was) => (asksSteps ? id : was === id ? was : null));
  }, [id, asksSteps]);
  const editing = !!outer && (asksSteps || stepsOf === outer.id || outer.nodes.length === 0 || (!outer.builtin && hasDraft(outer.id)));
  // The draft let go is the one on show: inside a held workflow that is the inner one's, and changes waiting on the outer one stay (877).
  const toOverview = () =>
    void mayLeave(leaving.dirty).then((yes) => {
      if (!yes) return;
      dropDraft(workflow!.id);
      setStepsOf(null);
      window.location.hash = workflowsHref(outer!.id) + (project ? `?project=${encodeURIComponent(project)}` : "");
    });

  useEffect(() => {
    if (!id || asked) setProject(asked);
  }, [id, asked]);
  useEffect(() => {
    if (!outer) return;
    try {
      localStorage.setItem(LAST, outer.id);
    } catch {
      // no storage: the first template is the landing next time
    }
  }, [outer]);
  // No id: replace the hash (not push, so Back doesn't land here again) with the landing workflow's.
  // From a project (612) it is that project's chosen workflow (or its default), not the one last opened; it waits for the project to be known.
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.projects(), retry: retryReach, staleTime: 15_000, enabled: !!asked });
  const ofProject = asked && list.data && projects.data ? projectWorkflowOf(list.data, projects.data.projects.find((p) => p.name === asked)?.workflow).workflow : undefined;
  const waitingOnProject = !!asked && !projects.data && !projects.isError;
  const landing = !id && list.data && !waitingOnProject ? (ofProject ?? landingWorkflow(list.data, remembered())) : undefined;
  useEffect(() => {
    if (landing) location.replace(workflowsHref(landing.id) + (asked ? `?project=${encodeURIComponent(asked)}` : ""));
  }, [landing, asked]);

  if (workflow && outer)
    return (
      <WorkflowsShell current={outer.id} project={project}>
        {!editing ? (
          <Overview key={outer.id} workflow={outer} run={route.params.get("run")} project={project} onChangeSteps={() => setStepsOf(outer.id)} />
        ) : (<>
        {broken && <p role="alert" className="border-b bg-destructive/5 px-4 py-1.5 type-small text-destructive">{broken}</p>}
        <WorkflowEditor onDone={toOverview} key={`${outer.id}/${trail.map((c) => c.step).join("/")}`} saved={workflow} all={list.data ?? []} run={route.params.get("run")} root={outer} inside={trail} project={project} pick={{ step: route.params.get("step"), field: route.params.get("field") }} />
        </>)}
      </WorkflowsShell>
    );

  return (
    <WorkflowsShell current={id} project={project}>
      <Page title="Workflows">
        {!list.data && !list.isError && (
          <div aria-hidden className="space-y-3">
            <Skeleton className="h-9 w-64" />
            <div className="grid gap-3 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)}</div>
          </div>
        )}
        {list.isError && <Notice error title={explain(list.error).detail} action={<Button onClick={() => void list.refetch()}>Try again</Button>} />}
        {list.data && id && (
          <Notice title={`There is no workflow "${id}".`} action={<Button asChild><a href={workflowsHref()}>Open another</a></Button>} />
        )}
        {list.data && !id && !landing && (
          <Notice title="No workflows yet. Claude can write one for you." action={<Button asChild><a href={claudeHref()}>Work with Claude</a></Button>} />
        )}
      </Page>
    </WorkflowsShell>
  );
}
