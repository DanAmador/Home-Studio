import { useEffect, useMemo, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import type { CompositionSummary, WorkflowValue } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { barsPath, binPeaks, ticks } from "./run-media";
import { recordingUrl } from "./run-view";
import { playerComposition } from "./RunMedia";

type Comps = readonly CompositionSummary[];
interface Clip {
  recording: string;
  offset_s: number;
  confidence?: number;
  drift_ppm?: number;
}
const LANE = 40;
const LENGTHS = [10, 30, 120, 600] as const;
const clock = (s: number) => {
  const m = Math.floor(Math.max(0, s) / 60);
  return `${m}:${(Math.max(0, s) - m * 60).toFixed(1).padStart(4, "0")}`;
};
const name = (rec: string) => rec.slice(rec.lastIndexOf("/") + 1);

/**
 * Sync by sound, seen and heard (inspects-runs 476): the reference's waveform and under it each recording's, laid at the offset sync found
 * (a clip's second is the reference's minus its offset), over a window of the reference you pick and move; Play plays the reference with
 * one clip's sound at that offset, so a wrong offset is heard as an echo or a gap.
 */
export function SyncView({ value, compositions }: { value: WorkflowValue; compositions: Comps }) {
  const reference = typeof value.data?.reference === "string" ? value.data.reference : value.id;
  const clips = useMemo(() => (Array.isArray(value.data?.clips) ? (value.data.clips as Clip[]) : []).filter((c) => typeof c.offset_s === "number"), [value.data]);
  const others = clips.filter((c) => c.recording !== reference);
  const rows = [{ recording: reference, offset_s: 0, confidence: 1 } as Clip, ...others];
  const peaks = useQueries({ queries: rows.map((r) => ({ queryKey: ["peaks", r.recording], queryFn: () => api.recordingPeaks(r.recording), retry: false, staleTime: Infinity })) });
  const refSeconds = peaks[0]?.data?.seconds ?? 0;
  const [length, setLength] = useState<number>(30);
  const [start, setStart] = useState(60);
  const from = Math.max(0, Math.min(start, Math.max(0, refSeconds - length)));
  const to = from + length;
  const [partner, setPartner] = useState(others[0]?.recording ?? null);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const pps = width / length;

  // Two players on one clock: the reference leads, the clip follows at its offset.
  const ref = useRef<HTMLAudioElement>(null);
  const other = useRef<HTMLAudioElement>(null);
  const [t, setT] = useState(from);
  const [playing, setPlaying] = useState(false);
  const off = others.find((c) => c.recording === partner)?.offset_s ?? 0;
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const a = ref.current;
      if (!a) return;
      setT(a.currentTime);
      const b = other.current;
      if (b && Math.abs(b.currentTime - (a.currentTime - off)) > 0.08) b.currentTime = Math.max(0, a.currentTime - off);
      if (a.currentTime >= to) {
        a.pause();
        b?.pause();
      } else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, off, to]);
  const play = () => {
    const a = ref.current;
    const b = other.current;
    if (!a) return;
    if (!a.paused) {
      a.pause();
      b?.pause();
      return;
    }
    const at = t >= from && t < to - 0.1 ? t : from;
    a.currentTime = at;
    if (b) b.currentTime = Math.max(0, at - off);
    void a.play();
    void b?.play();
  };
  const seek = (s: number) => {
    setT(s);
    if (ref.current) ref.current.currentTime = s;
    if (other.current) other.current.currentTime = Math.max(0, s - off);
  };
  const refComp = playerComposition(reference, compositions);
  const otherComp = partner ? playerComposition(partner, compositions) : null;

  return (
    <section className="space-y-2" aria-label="The sync, seen and heard">
      <p className="legend">Each recording against {name(reference)}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="xs" variant="outline" onClick={play} disabled={!refComp}>
          {playing ? "Pause" : "Play"}
        </Button>
        <label className="tc flex items-center gap-1 text-[12px] text-muted-foreground">
          with
          <select value={partner ?? ""} onChange={(e) => setPartner(e.target.value || null)} className="rounded border bg-background px-1 py-0.5 text-[12px] text-foreground">
            <option value="">only the reference</option>
            {others.map((c) => (
              <option key={c.recording} value={c.recording}>
                {name(c.recording)}
              </option>
            ))}
          </select>
        </label>
        <span className="tc text-[12px] text-muted-foreground">{clock(t)} of the reference</span>
        <span className="ml-auto flex items-center gap-1">
          {LENGTHS.map((l) => (
            <Button key={l} size="xs" variant={length === l ? "secondary" : "ghost"} onClick={() => setLength(l)}>
              {l < 60 ? `${l} s` : `${l / 60} min`}
            </Button>
          ))}
        </span>
      </div>
      <input type="range" min={0} max={Math.max(0, refSeconds - length)} step={0.5} value={from} onChange={(e) => setStart(Number(e.target.value))} className="w-full" aria-label="Where in the reference to look" />
      <div className="flex">
        <div className="w-40 shrink-0 space-y-1 pr-2">
          <div className="h-4" />
          {rows.map((r, i) => (
            <div key={r.recording} className="tc flex flex-col justify-center text-[12px] leading-tight" style={{ height: LANE }}>
              <span className={cn("truncate", r.recording === partner && "text-primary")} title={r.recording}>
                {name(r.recording)}
              </span>
              <span className="text-muted-foreground">
                {i === 0 ? "the reference" : `${r.offset_s > 0 ? "+" : ""}${r.offset_s.toFixed(3)} s`}
                {i > 0 && typeof r.confidence === "number" && <span className={cn(r.confidence < 0.5 && "text-destructive")}> · {Math.round(r.confidence * 100)} % sure</span>}
              </span>
            </div>
          ))}
        </div>
        <div ref={box} className="relative min-w-0 flex-1 cursor-crosshair space-y-1 overflow-hidden rounded-md border bg-background/60" onClick={(e) => seek(from + (e.clientX - e.currentTarget.getBoundingClientRect().left) / pps)} role="presentation">
          <div className="relative h-4">
            {ticks(from, to, pps, 56).map((tc) => (
              <span key={tc} className="tc absolute top-0 border-l border-border/50 pl-0.5 text-[12px] text-muted-foreground" style={{ left: (tc - from) * pps }}>
                {clock(tc)}
              </span>
            ))}
          </div>
          {rows.map((r, i) => {
            const p = peaks[i]?.data;
            // The clip's own seconds under this window of the reference.
            const bins = p ? binPeaks(p.peaks, p.perSecond, from - r.offset_s, to - r.offset_s, Math.max(10, Math.round(width / 2))) : null;
            return (
              <div key={r.recording} className={cn("relative", r.recording === partner && "bg-primary/10")} style={{ height: LANE }}>
                {bins ? (
                  <svg className={cn("absolute inset-0", i === 0 ? "text-sky-400/80" : "text-primary/70")} width={width} height={LANE} viewBox={`0 0 ${bins.length} ${LANE}`} preserveAspectRatio="none" aria-hidden>
                    <path d={barsPath(bins, LANE)} stroke="currentColor" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
                  </svg>
                ) : (
                  <span className="tc absolute top-3 left-2 text-[12px] text-muted-foreground">{peaks[i]?.isPending ? "Reading its sound…" : "No waveform."}</span>
                )}
              </div>
            );
          })}
          <div className="pointer-events-none absolute top-0 h-full w-px bg-destructive" style={{ left: (t - from) * pps }} aria-hidden />
        </div>
      </div>
      <p className="text-[12px] text-muted-foreground">Each waveform is laid where sync put it: the peaks line up when the offset is right. Play plays the reference with the clip you pick at its offset; a wrong offset sounds like an echo.</p>
      {refComp && <audio ref={ref} src={recordingUrl(refComp, reference)} preload="metadata" className="hidden" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />}
      {partner && otherComp && <audio ref={other} key={partner} src={recordingUrl(otherComp, partner)} preload="metadata" className="hidden" />}
    </section>
  );
}
