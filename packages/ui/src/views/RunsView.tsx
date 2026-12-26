import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RunsList } from "@/components/RunsList";
import { Button, Field, Notice, Page } from "@/components/parts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RunStart } from "@/components/workflows/RunStart";
import { WorkflowsShell } from "@/components/workflows/WorkflowsShell";
import { api, explain, retryReach } from "@/lib/api";
import { runsHref, useRoute } from "@/lib/route";
import { pickable } from "@/components/workflows/graph";

const ALL = "__all";
const LOOSE = "__loose";

/**
 * `#/:runs`: All runs on the one Workflows page (499), the workflow list beside it. Every workflow run by what needs you, what is running and what is done, live (the engine's `workflow` events refetch the `["workflow-runs"]` queries). Start a run is the Run
 * picker: a workflow, then RunSheet picks the recordings or a whole folder.
 */
export function RunsView() {
  const { params } = useRoute();
  // `?project=<name>` filters to a project, `?project=` to Loose, no `project` to all; `?workflow=<id>` narrows to one workflow.
  const project = params.get("project");
  const workflow = params.get("workflow") ?? "";
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects, retry: retryReach });
  const filter = (next: { project?: string | null; workflow?: string }) => {
    const q = new URLSearchParams();
    const p = "project" in next ? next.project : project;
    const w = "workflow" in next ? next.workflow : workflow;
    if (p !== null && p !== undefined) q.set("project", p);
    if (w) q.set("workflow", w);
    window.location.hash = `${runsHref()}${q.size ? `?${q}` : ""}`;
  };
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach });
  const [choosing, setChoosing] = useState(false);
  const list = pickable(workflows.data ?? []);

  return (
    <WorkflowsShell current="runs">
      <Page title="Runs" action={<Button look="main" onClick={() => setChoosing(true)}>Start a run</Button>}>
        {workflows.isError && <Notice error title={explain(workflows.error).detail} action={<Button onClick={() => void workflows.refetch()}>Try again</Button>} />}
        <div className="mb-6 flex flex-wrap gap-3">
          <Field label="Project" className="w-56">
            {(control) => (
              <Select value={project === null ? ALL : project === "" ? LOOSE : project} onValueChange={(v) => filter({ project: v === ALL ? null : v === LOOSE ? "" : v })}>
                <SelectTrigger {...control} className="w-full type-body" aria-label="Project">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All projects</SelectItem>
                  {projects.data?.projects.filter((p) => p.name !== null).map((p) => (
                    <SelectItem key={p.name} value={p.name!}>{p.name}</SelectItem>
                  ))}
                  <SelectItem value={LOOSE}>Loose</SelectItem>
                </SelectContent>
              </Select>
            )}
          </Field>
          <Field label="Workflow" className="w-56">
            {(control) => (
              <Select value={workflow || ALL} onValueChange={(v) => filter({ workflow: v === ALL ? "" : v })}>
                <SelectTrigger {...control} className="w-full type-body" aria-label="Workflow filter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All workflows</SelectItem>
                  {list.map((w) => (
                    <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
        </div>
        <RunsList grouped project={project === null ? undefined : project === "" ? null : project} workflow={workflow || undefined} />
        {/* Start a run is the one Run picker (499): every workflow by tag, then its Run sheet. */}
        <RunStart title="Start a run" about="Pick the workflow to run. Next you pick the recordings or the folder it runs on." open={choosing} onOpenChange={setChoosing} project={project === null ? undefined : project === "" ? null : project} />
      </Page>
    </WorkflowsShell>
  );
}
