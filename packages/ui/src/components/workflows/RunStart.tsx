import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Workflow, WorkflowRun, WorkflowValues } from "@homestudio/contract/api";
import { Button } from "@/components/parts";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, retryReach } from "@/lib/api";
import { useOwnerTools } from "@/lib/owner-tools";
import { workflowsHref } from "@/lib/route";
import { aboutParts, postsToYouTube, workflowGroups, yoursFirst } from "./graph";
import { RunSheet } from "./RunDialog";
import { useShows } from "./shows";
import { landingHref } from "./runs";

/**
 * The one way a run is started away from the Workflows page (499): the workflows that fit what is picked, grouped by tag as on that page,
 * then the Run sheet of the one picked with what is picked already in. The Library, a composition, its Export panel and All runs open this.
 * `fits` keeps only the workflows that can take what is picked (all when unsaid); `inputOf` fills their inputs with it.
 * `onRun` gets the run; unsaid, Run lands where the run is looked at (its Cuts board, or its steps on the Workflows page).
 */
export function RunStart({
  title,
  about = "Pick one. Its Run sheet opens with what you picked already in.",
  fits = () => true,
  inputOf,
  project,
  empty = "No workflow fits this yet.",
  open,
  onOpenChange,
  onRun,
}: {
  title: string;
  about?: string;
  fits?: (w: Workflow) => boolean;
  inputOf?: (w: Workflow) => WorkflowValues | undefined;
  project?: string | null;
  empty?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRun?: (workflow: Workflow, run: WorkflowRun) => void;
}) {
  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const { simple } = useOwnerTools();
  const queryClient = useQueryClient();
  const shows = useShows();
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach, enabled: open });
  const groups = yoursFirst(workflowGroups((workflows.data ?? []).filter((w) => fits(w) && !(simple && postsToYouTube(w)))));
  const close = (o: boolean) => {
    if (!o) setWorkflow(null);
    onOpenChange(o);
  };
  if (workflow)
    return (
      <RunSheet
        key={workflow.id}
        workflow={workflow}
        input={inputOf?.(workflow)}
        project={project}
        open={open}
        onOpenChange={close}
        onRun={(run) => {
          void queryClient.invalidateQueries({ queryKey: ["workflow-runs"] });
          close(false);
          if (onRun) onRun(workflow, run);
          else window.location.hash = landingHref(workflow.id, run, shows);
        }}
      />
    );
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{about}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] space-y-3 overflow-y-auto">
          {groups.map((g) => (
            <section key={g.key} aria-label={g.title} className="space-y-1">
              <p className="type-small font-semibold text-muted-foreground">{g.title}</p>
              {g.list.map((w) => (
                <Button key={w.id} className="h-auto w-full flex-col items-start gap-0.5 py-2 text-left whitespace-normal" onClick={() => setWorkflow(w)}>
                  <span className="type-body">{w.name}</span>
                  {(w.summary || w.about) && <span className="line-clamp-2 type-small font-normal text-muted-foreground">{w.summary ?? aboutParts(w.about ?? "").first}</span>}
                </Button>
              ))}
            </section>
          ))}
          {workflows.data && groups.length === 0 && <p className="type-small text-muted-foreground">{empty}</p>}
          {workflows.isPending && <p className="type-small text-muted-foreground">Loading…</p>}
        </div>
        <a href={workflowsHref()} onClick={() => close(false)} className="type-small text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
          See every workflow, its steps and its runs →
        </a>
      </DialogContent>
    </Dialog>
  );
}
