import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RunsList } from "@/components/RunsList";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RunStart } from "@/components/workflows/RunStart";
import { WorkflowsShell } from "@/components/workflows/WorkflowsShell";
import { api, explain, retryReach } from "@/lib/api";
import { runsHref, useRoute } from "@/lib/route";
import { pickable } from "@/components/workflows/graph";

const ALL = "__all";
const LOOSE = "__loose";

/**
 * `#/:runs`: All runs on the one Workflows page (499), the workflow list beside it. Every workflow run, newest first, live (the engine's `workflow` events refetch the `["workflow-runs"]` queries). Start a run is the Run
 * picker: a workflow, then RunSheet picks the recordings or a whole folder. A run waiting on you is marked, not moved: the list stays in time order.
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
    <div className="mx-auto max-w-[1100px] space-y-6 px-5 pb-24 pt-6">
      <header className="flex flex-wrap items-end gap-4">
        <h1 className="font-display text-4xl leading-none">All runs</h1>
        <Button size="sm" className="ml-auto" onClick={() => setChoosing(true)}>
          Start a run
        </Button>
      </header>
      {workflows.isError && (
        <p role="alert" className="text-sm text-destructive">
          {explain(workflows.error).detail}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Select value={project === null ? ALL : project === "" ? LOOSE : project} onValueChange={(v) => filter({ project: v === ALL ? null : v === LOOSE ? "" : v })}>
          <SelectTrigger size="sm" className="tc w-48 text-xs" aria-label="Project">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL} className="tc text-xs">All projects</SelectItem>
            {projects.data?.projects.filter((p) => p.name !== null).map((p) => (
              <SelectItem key={p.name} value={p.name!} className="tc text-xs">{p.name}</SelectItem>
            ))}
            <SelectItem value={LOOSE} className="tc text-xs">Loose</SelectItem>
          </SelectContent>
        </Select>
        <Select value={workflow || ALL} onValueChange={(v) => filter({ workflow: v === ALL ? "" : v })}>
          <SelectTrigger size="sm" className="tc w-48 text-xs text-muted-foreground" aria-label="Workflow filter">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL} className="tc text-xs">All workflows</SelectItem>
            {list.map((w) => (
              <SelectItem key={w.id} value={w.id} className="tc text-xs">{w.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <RunsList project={project === null ? undefined : project === "" ? null : project} workflow={workflow || undefined} />
      {/* Start a run is the one Run picker (499): every workflow by tag, then its Run sheet. */}
      <RunStart title="Start a run" about="Pick the workflow to run. Next you pick the recordings or the folder it runs on." open={choosing} onOpenChange={setChoosing} project={project === null ? undefined : project === "" ? null : project} />
    </div>
    </WorkflowsShell>
  );
}
