import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronsUp, RefreshCw, RotateCcw, X } from "lucide-react";
import type { Export, RenderJob, RenderQuality } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { api, explain } from "@/lib/api";
import { exportsHref } from "@/lib/route";
import { cn } from "@/lib/utils";

import { QUALITY } from "@/components/studio/project-panels";

const QUALITIES: { id: RenderQuality; word: string; title: string }[] = [
  { id: "draft", word: QUALITY.draft, title: "Quick, to look at" },
  { id: "looks", word: QUALITY.looks, title: "The final, to upload" },
];

/**
 * What can be done with a render, by where it is: a waiting one made next or cancelled, a running one cancelled,
 * a failed or cancelled one tried again, a finished one rendered again (at its quality or another). `isNext`: it is
 * already the next to run. A new job opens beside the list; `compact` is the row's, one line of small buttons.
 */
export function RenderControls({ e, isNext = false, keep, compact = false }: { e: Export; isNext?: boolean; keep: URLSearchParams; compact?: boolean }) {
  const queryClient = useQueryClient();
  const [quality, setQuality] = useState<RenderQuality>(e.quality === "draft" ? "draft" : "looks");
  const [error, setError] = useState<string | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["exports"] });
  const opened = (job: RenderJob) => {
    setError(null);
    refresh();
    // The new job is an export of its own, found by its id.
    window.location.hash = exportsHref(job.id, keep);
  };
  const fail = (err: unknown) => setError(explain(err).detail);

  const cancel = useMutation({ mutationFn: () => api.cancelRender(e.job!), onSuccess: () => (setError(null), refresh()), onError: fail });
  const next = useMutation({ mutationFn: () => api.runRenderNext(e.job!), onSuccess: () => (setError(null), refresh()), onError: fail });
  const retry = useMutation({ mutationFn: () => api.retryRender(e.job!), onSuccess: opened, onError: fail });
  const again = useMutation({ mutationFn: () => api.renderAgain(e.id, quality), onSuccess: opened, onError: fail });
  const busy = cancel.isPending || next.isPending || retry.isPending || again.isPending;
  const size = compact ? "h-7 px-2 text-xs" : "h-8 text-xs";

  const buttons = (() => {
    if (e.state === "queued" && e.job) {
      return (
        <>
          {!isNext && (
            <Button type="button" variant="ghost" size="sm" className={size} disabled={busy} onClick={() => next.mutate()} title="Export this one as soon as the running one ends">
              <ChevronsUp className="size-3.5" /> Run next
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" className={cn(size, "text-muted-foreground hover:text-destructive")} disabled={busy} onClick={() => cancel.mutate()}>
            <X className="size-3.5" /> Cancel
          </Button>
        </>
      );
    }
    if (e.state === "rendering" && e.job) {
      return (
        <Button type="button" variant="ghost" size="sm" className={size} disabled={busy} onClick={() => cancel.mutate()}>
          <X className="size-3.5" /> Cancel
        </Button>
      );
    }
    if ((e.state === "failed" || e.state === "cancelled") && e.job) {
      return (
        <Button type="button" variant="outline" size="sm" className={size} disabled={busy} onClick={() => retry.mutate()} title="Queue the same export again">
          <RotateCcw className="size-3.5" /> Try again
        </Button>
      );
    }
    if (e.state === "done" && !compact) {
      return (
        <>
          <div role="radiogroup" aria-label="Quality" className="inline-flex rounded-md border p-0.5 text-xs">
            {QUALITIES.map((q) => (
              <button key={q.id} type="button" role="radio" aria-checked={q.id === "looks" ? quality === "looks" || quality === "delivery" : quality === q.id} title={q.title} onClick={() => setQuality(q.id)} className={cn("rounded px-2 py-1", (q.id === "looks" ? quality === "looks" || quality === "delivery" : quality === q.id) ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                {q.word}
              </button>
            ))}
          </div>
          <Button type="button" variant="outline" size="sm" className={size} disabled={busy} onClick={() => again.mutate()} title="Export the same composition, format and cut again">
            <RefreshCw className="size-3.5" /> Export again
          </Button>
        </>
      );
    }
    return null;
  })();

  if (!buttons && !error) return null;
  return (
    <div className="space-y-1">
      {buttons && <div className="flex flex-wrap items-center gap-1.5">{buttons}</div>}
      {error && <p role="alert" className="text-xs leading-snug text-destructive">{error}</p>}
    </div>
  );
}
