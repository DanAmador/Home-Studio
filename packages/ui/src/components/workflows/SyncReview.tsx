import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { WorkflowValue } from "@homestudio/contract/api";
import { Button } from "@/components/parts";
import { api } from "@/lib/api";
import { clipsOf, FPS, framesOf, nudged, signed } from "./sync-review";

/** How many seconds of the reference the strips show. */
const SPAN = 12;
const BARS = 240;

/** One clip's sound as bars on the reference's time, shifted by its offset; none when it has no peaks. */
function Strip({ rec, offset, from }: { rec: string; offset: number; from: number }) {
  const peaks = useQuery({ queryKey: ["peaks", rec], queryFn: () => api.recordingPeaks(rec), retry: false, staleTime: Infinity });
  if (!peaks.data) return <p className="type-small text-muted-foreground">{peaks.isPending ? "reading its sound…" : "no peaks for this clip"}</p>;
  const { peaks: p, perSecond } = peaks.data;
  const bars: string[] = [];
  for (let b = 0; b < BARS; b++) {
    const t = from + (b / BARS) * SPAN - offset; // the clip's own time under this bar
    const i = Math.floor(t * perSecond);
    const v = t < 0 ? 0 : Math.max(0, ...p.slice(i, Math.max(i + 1, Math.floor(((t + SPAN / BARS) * perSecond)))));
    const h = Math.max(0.5, v * 18);
    bars.push(`M${b + 0.5} ${20 - h}V${20 + h}`);
  }
  return (
    <svg viewBox={`0 0 ${BARS} 40`} className="h-8 w-full rounded bg-muted/40" preserveAspectRatio="none" role="img" aria-label={`${rec} lined up on the reference`}>
      <path d={bars.join("")} stroke="currentColor" strokeWidth="0.8" className="text-primary" />
      <line x1={((0 - from) / SPAN) * BARS} x2={((0 - from) / SPAN) * BARS} y1="0" y2="40" stroke="currentColor" strokeWidth="0.5" className="text-muted-foreground" />
    </svg>
  );
}

/** Review sync (293): each clip's sound lined up on the reference, its offset and confidence, nudges of ±1 and ±10 frames; Continue sends the edited offsets on. */
export function SyncReview({ offsets, threshold, pending, onContinue }: { offsets: WorkflowValue; threshold: number; pending: boolean; onContinue: (offsets: WorkflowValue) => void }) {
  const [edited, setEdited] = useState(offsets);
  const clips = clipsOf(edited);
  const from = Math.min(0, ...clips.map((c) => c.offset_s));
  return (
    <div className="space-y-2 rounded border bg-card p-2" aria-label="Review sync">
      <p className="type-small font-semibold text-muted-foreground">Review sync · reference {edited.data?.reference as string}</p>
      <ul className="space-y-2">
        {clips.map((c) => {
          const isRef = c.recording === edited.data?.reference;
          const unsure = c.confidence < threshold;
          return (
            <li key={c.recording} className="space-y-1">
              <p className="flex flex-wrap items-center gap-x-2 type-small">
                <span className="truncate" title={c.recording}>{c.recording}</span>
                <span className="text-muted-foreground">{isRef ? "reference" : "clip"}</span>
                <span className="ml-auto">{signed(c.offset_s)} · {framesOf(c.offset_s)} fr</span>
                <span className={unsure ? "text-destructive" : "text-ok"}>{c.confidence.toFixed(2)}{unsure ? " · check" : ""}</span>
              </p>
              <Strip rec={c.recording} offset={c.offset_s} from={from} />
              {!isRef && (
                <div className="flex gap-1" role="group" aria-label={`Nudge ${c.recording}`}>
                  {[-10, -1, 1, 10].map((n) => (
                    <Button key={n} onClick={() => setEdited(nudged(edited, c.recording, n))}>
                      {n > 0 ? "+" : "−"}{Math.abs(n)} fr
                    </Button>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className="type-small text-muted-foreground">A frame is 1/{FPS} s.</p>
      <Button look="main" disabled={pending} onClick={() => onContinue(edited)}>
        Continue
      </Button>
    </div>
  );
}
