import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronsUp, RefreshCw, RotateCcw, X } from "lucide-react";
import type { Export, RenderJob, RenderQuality } from "@homestudio/contract/api";
import { Button, Switch } from "@/components/parts";
import { api, explain } from "@/lib/api";
import { exportsHref } from "@/lib/route";

import { QUALITY } from "@/components/studio/project-panels";

const QUALITIES: { id: RenderQuality; label: string; title: string }[] = [
  { id: "draft", label: QUALITY.draft, title: "Quick, to look at" },
  { id: "looks", label: QUALITY.looks, title: "The final, to upload" },
];

/**
 * What can be done with a render, by where it is: a waiting one made next or cancelled, a running one cancelled,
 * a failed or cancelled one tried again, a finished one rendered again (at its quality or another). `isNext`: it is
 * already the next to run. A new job opens beside the list; `compact` is the row's: no way to render a finished one again.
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

  const buttons = (() => {
    if (e.state === "queued" && e.job) {
      return (
        <>
          {!isNext && (
            <Button look="bare" disabled={busy} onClick={() => next.mutate()} title="Export this one as soon as the running one ends">
              <ChevronsUp className="size-3.5" /> Run next
            </Button>
          )}
          <Button look="bare" disabled={busy} onClick={() => cancel.mutate()}>
            <X className="size-3.5" /> Cancel
          </Button>
        </>
      );
    }
    if (e.state === "rendering" && e.job) {
      return (
        <Button look="bare" disabled={busy} onClick={() => cancel.mutate()}>
          <X className="size-3.5" /> Cancel
        </Button>
      );
    }
    if ((e.state === "failed" || e.state === "cancelled") && e.job) {
      return (
        <Button disabled={busy} onClick={() => retry.mutate()} title="Queue the same export again">
          <RotateCcw className="size-3.5" /> Try again
        </Button>
      );
    }
    if (e.state === "done" && !compact) {
      return (
        <>
          <Switch aria-label="Quality" items={QUALITIES} value={quality === "delivery" ? "looks" : quality} onChange={setQuality} />
          <Button disabled={busy} onClick={() => again.mutate()} title="Export the same composition, format and cut again">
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
      {error && <p role="alert" className="type-small text-destructive">{error}</p>}
    </div>
  );
}
