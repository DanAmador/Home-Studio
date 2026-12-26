import { useMemo, useRef, useState, type PointerEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { TRY_MOST_SECONDS } from "@homestudio/contract/api";
import { Button } from "@/components/parts";
import { api } from "@/lib/api";
import { lengthWords } from "@/lib/library";
import { barsPath, binPeaks } from "./run-media";

const BINS = 160;
const HEIGHT = 32;
const r1 = (x: number) => Math.round(x * 10) / 10;

/**
 * The stretch a press or drag on the waveform marks (581), in the recording's seconds: a drag from `anchor` to `t`, at most a
 * minute from where it began; a press alone (under a second) a minute from there, or up to the recording's end.
 */
export function stretchAt(anchor: number, t: number, seconds: number): { from: number; to: number } {
  const most = Math.min(TRY_MOST_SECONDS, seconds);
  if (Math.abs(t - anchor) < 1) {
    const from = Math.max(0, Math.min(anchor, seconds - most));
    return { from: r1(from), to: r1(from + most) };
  }
  return t > anchor ? { from: r1(anchor), to: r1(Math.min(t, anchor + most)) } : { from: r1(Math.max(t, anchor - most)), to: r1(anchor) };
}

/**
 * Try on one clip (581): the picked recording's waveform, on which a press or drag marks a stretch of at most a minute, and Try,
 * which runs the workflow on that stretch alone. What each step made shows on its card; nothing is dressed, reviewed or exported.
 */
export function TryOnOneClip({ recording, seconds, pending, onTry, onCancel }: { recording: string; seconds?: number | null; pending?: boolean; onTry: (stretch: { from: number; to: number }) => void; onCancel: () => void }) {
  const peaks = useQuery({ queryKey: ["peaks", recording], queryFn: () => api.recordingPeaks(recording), retry: false, staleTime: Infinity });
  const length = seconds || peaks.data?.seconds || 0;
  const [marked, setMarked] = useState<{ from: number; to: number } | null>(null);
  const mark = marked ?? (length > 0 ? stretchAt(0, 0, length) : null);
  const anchor = useRef<number | null>(null);
  const bins = useMemo(() => (peaks.data && length > 0 ? binPeaks(peaks.data.peaks, peaks.data.perSecond, 0, length, BINS) : null), [peaks.data, length]);
  const at = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - box.left) / (box.width || 1))) * length;
  };
  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (length <= 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    anchor.current = at(e);
    setMarked(stretchAt(anchor.current, anchor.current, length));
  };
  const move = (e: PointerEvent<SVGSVGElement>) => {
    if (anchor.current !== null) setMarked(stretchAt(anchor.current, at(e), length));
  };
  const up = () => {
    anchor.current = null;
  };
  const x = (t: number) => (length > 0 ? (t / length) * BINS : 0);
  return (
    <div className="space-y-2 rounded-lg border p-3" aria-label="Try on one clip">
      <p className="type-small font-semibold text-muted-foreground">Try on one clip</p>
      <p className="type-small text-muted-foreground">Press or drag on the sound to mark up to a minute. The steps read only that stretch; its cuts stay on the run, and nothing is dressed, reviewed or exported.</p>
      <svg viewBox={`0 0 ${BINS} ${HEIGHT}`} preserveAspectRatio="none" role="slider" aria-label="Stretch to try" aria-valuemin={0} aria-valuemax={Math.round(length)} aria-valuenow={Math.round(mark?.from ?? 0)} aria-valuetext={mark ? `${lengthWords(mark.from)} to ${lengthWords(mark.to)}` : "no stretch"} tabIndex={0} className="h-10 w-full cursor-crosshair touch-none rounded bg-muted/40" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        {bins && <path d={barsPath(bins, HEIGHT)} className="stroke-muted-foreground/70" strokeWidth={0.6} fill="none" />}
        {mark && <rect x={x(mark.from)} width={Math.max(0.5, x(mark.to) - x(mark.from))} y={0} height={HEIGHT} className="fill-primary/25 stroke-primary" strokeWidth={0.4} vectorEffect="non-scaling-stroke" />}
      </svg>
      <p className="type-small">{mark ? `${lengthWords(mark.from)} to ${lengthWords(mark.to)} · ${Math.round(mark.to - mark.from)} s` : peaks.isPending ? "Reading the sound…" : "This recording's length isn't known yet."}</p>
      <div className="flex items-center justify-end gap-2">
        <Button onClick={onCancel}>
          Not now
        </Button>
        <Button look="main" disabled={!mark || pending} onClick={() => mark && onTry(mark)}>
          Try
        </Button>
      </div>
    </div>
  );
}
