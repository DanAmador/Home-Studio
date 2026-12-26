import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, RotateCw, X } from "lucide-react";
import type { Recording } from "@homestudio/contract/api";
import { api, explain, retryReach } from "@/lib/api";
import { canRerun, labelOf, type ShownStep, shownSteps } from "@/lib/prep";
import { madeByLine } from "@/lib/made-by";
import { MadeBy } from "@/components/MadeBy";
import { cn } from "@/lib/utils";

/**
 * A recording's prep under its row in the library (prep-recipes#155, #163): each step with the module that runs it
 * and why, how far it is, whether it is stale (done, but its params, module or inputs changed since), and a button
 * that runs that step again (`steps` and `force`); the steps after it run only if its output changed.
 */

const STATE_LOOK: Record<ShownStep["state"], string> = {
  done: "text-muted-foreground",
  stale: "text-amber-300/90",
  queued: "text-sky-300/90",
  running: "text-sky-300/90",
  failed: "text-red-300",
  skipped: "text-muted-foreground",
  unavailable: "text-muted-foreground",
  "not run": "text-amber-300/90",
};

/** A step at rest is one mark: done ✓, anything that wants a look ⚠; the rest say their state. */
const STATE_MARK: Partial<Record<ShownStep["state"], string>> = { done: "✓", stale: "⚠", failed: "⚠", unavailable: "⚠", "not run": "⚠" };

export function RecordingPrepSteps({ recording: r }: { recording: Recording }) {
  const queryClient = useQueryClient();
  // Read again whenever what the recording says of its prep changes (the library event), so stale follows a finished step.
  const plan = useQuery({ queryKey: ["prep", "plan", r.path, JSON.stringify(r.prep?.steps.map((s) => [s.id, s.state]) ?? null)], queryFn: () => api.recordingPrepPlan(r.path), retry: retryReach, staleTime: 10_000 });
  const [said, setSaid] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const steps = shownSteps(r.prep, plan.data);
  const rerun = async (step: string) => {
    setAsking(step);
    setSaid(null);
    try {
      const answer = await api.prepRecording(r.path, [step], true);
      if ("queued" in answer && answer.queued === false) setSaid("Nothing to run.");
      void queryClient.invalidateQueries({ queryKey: ["library"] });
    } catch (error) {
      setSaid(explain(error).detail);
    } finally {
      setAsking(null);
    }
  };
  // A prep that waits or runs can be stopped here (352), as Claude's `cancel_prep` does: its job is the preps lane's for this recording.
  const live = steps.some((s) => s.state === "queued" || s.state === "running");
  const cancel = async () => {
    setAsking("cancel");
    setSaid(null);
    try {
      const job = (await api.jobs()).lanes.preps.find((j) => j.recording === r.path);
      if (!job) setSaid("It has finished getting ready already.");
      else await api.cancelPrep(job.id);
      void queryClient.invalidateQueries({ queryKey: ["library"] });
    } catch (error) {
      setSaid(explain(error).detail);
    } finally {
      setAsking(null);
    }
  };
  return (
    <div className="space-y-1 rounded-md bg-well/60 px-2 py-1.5" aria-label={`Getting ${r.file} ready`} title={`Get ready: ${plan.data?.recipe ?? r.prep?.recipe ?? "…"}`}>
      <div className="flex items-center gap-1.5">
        <p className="min-w-0 flex-1 text-[12px] text-amber-300/90">{plan.data?.errors.join(" ")}</p>
        {live && (
          <button type="button" disabled={asking !== null} onClick={() => void cancel()} className="flex shrink-0 items-center gap-0.5 rounded px-1 text-[12px] text-muted-foreground hover:text-foreground disabled:opacity-40" aria-label={`Stop getting ${r.file} ready`} title="Stop getting ready">
            {asking === "cancel" ? <Loader2 className="size-3 animate-spin motion-reduce:animate-none" /> : <X className="size-3" />} Cancel
          </button>
        )}
      </div>
      {plan.isError && <p className="text-[12px] text-destructive">{explain(plan.error).detail}</p>}
      {steps.length === 0 && plan.data && <p className="text-[12px] text-muted-foreground">No steps.</p>}
      <ul className="space-y-0.5">
        {steps.map((s) => (
          <li key={s.id} className="group/step flex items-center gap-1.5 text-[12px]" title={[`${s.id} · ${s.module ?? "no module"}`, s.why, ...s.passedOver.map((p) => `${p.module} passed over: ${p.why}`), s.madeBy && madeByLine(s.madeBy, "Asked")].filter(Boolean).join("\n") || undefined}>
            <span className="min-w-0 flex-1 truncate">{labelOf(s.capability)}</span>
            <span className={cn("shrink-0", STATE_LOOK[s.state])}>
              {s.state === "running" && s.fraction !== null ? `${Math.round(s.fraction * 100)}%` : (STATE_MARK[s.state] ?? s.state)}
            </span>
            {canRerun(s) ? (
              <button
                type="button"
                disabled={asking !== null}
                onClick={() => void rerun(s.id)}
                className={cn("grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground disabled:opacity-40", s.state === "done" && "opacity-0 focus-visible:opacity-100 group-hover/step:opacity-100")}
                aria-label={`Run ${s.id} again`}
                title="Run this step again"
              >
                {asking === s.id ? <Loader2 className="size-3 animate-spin motion-reduce:animate-none" /> : <RotateCw className="size-3" />}
              </button>
            ) : (
              <span className="size-5 shrink-0" />
            )}
          </li>
        ))}
      </ul>
      {steps.some((s) => s.state === "failed" || s.state === "stale" || s.state === "unavailable") && (
        <ul className="space-y-0.5 text-[12px] text-muted-foreground">
          {steps
            .filter((s) => s.state === "stale" || ((s.state === "failed" || s.state === "unavailable") && s.why))
            .map((s) => (
              <li key={s.id}>
                {labelOf(s.capability)}: {s.state === "stale" ? "what it read or was asked changed since it ran." : s.why}
              </li>
            ))}
        </ul>
      )}
      {/* What asked for its newest step (352): each step's own in its tooltip. */}
      <MadeBy madeBy={steps.flatMap((s) => (s.madeBy ? [s.madeBy] : [])).sort((a, b) => b.at.localeCompare(a.at))[0]} verb="Last asked" className="text-[12px]" />
      {said && <p className="text-[12px] text-muted-foreground">{said}</p>}
    </div>
  );
}
