import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { api, explain, retryReach } from "@/lib/api";
import { cutsHref, workflowsHref } from "@/lib/route";
import { cn } from "@/lib/utils";
import { waitingOn } from "./runs";

/**
 * Under the studio's top bar when a workflow run has a Review waiting on this composition: where, Continue (the run panel's Continue for this one item)
 * and the way back to the run. After Continue it says it went on. On a cut (330 R6) the way back is "All clips of <source>", its Cuts board, which shows
 * whether or not a Review waits.
 */
export function WaitingBar({ composition }: { composition: string }) {
  const queryClient = useQueryClient();
  const runs = useQuery({ queryKey: ["workflow-runs", { composition }], queryFn: () => api.workflowRuns({ composition }), retry: retryReach });
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach });
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  const source = compositions.data?.find((c) => c.name === composition)?.cut?.source.source ?? null;
  const [went, setWent] = useState<{ run: string; workflow: string } | null>(null);
  const waiting = waitingOn(runs.data ?? [], composition);
  const cont = useMutation({
    mutationFn: ({ run, item }: { run: string; item: string }) => api.continueWorkflowRun(run, { item }),
    onSuccess: (made) => {
      setWent({ run: made.id, workflow: made.workflow });
      queryClient.setQueryData(["workflow-run", made.id], made);
      void queryClient.invalidateQueries({ queryKey: ["workflow-runs"] });
    },
  });
  const shown = went ?? (waiting ? { run: waiting.run.id, workflow: waiting.run.workflow } : null);
  if (!shown && !source) return null;
  const name = shown ? (workflows.data?.find((w) => w.id === shown.workflow)?.name ?? shown.workflow) : null;
  const board = source ? `${cutsHref(source)}?cut=${encodeURIComponent(composition)}` : null;
  return (
    <div role="status" className={cn("tc flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-4 py-1.5 text-xs", shown && !went ? "bg-primary/10" : "bg-muted/40")}>
      {shown ? <span>{went ? `Went on in ${name}` : `Waiting on your review in ${name}`}</span> : <span>A clip of {source}</span>}
      {!went && waiting && (
        <Button size="xs" disabled={cont.isPending} onClick={() => cont.mutate({ run: waiting.run.id, item: waiting.item })}>
          Continue
        </Button>
      )}
      {board ? (
        <a href={board} className="text-primary underline-offset-4 hover:underline">
          All clips of {source}
        </a>
      ) : (
        shown && (
          <a href={workflowsHref(shown.workflow, shown.run)} className="text-primary underline-offset-4 hover:underline">
            Back to the run
          </a>
        )
      )}
      {cont.error && <span className="text-destructive">{explain(cont.error).detail}</span>}
    </div>
  );
}
