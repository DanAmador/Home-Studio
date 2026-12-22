import { useRef, type RefObject } from "react";
import { Pause, Play, Repeat, SkipBack, StepBack, StepForward } from "lucide-react";
import type { ShotSummary } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { RATES, type Player } from "../hooks/usePlayer";
import { mediaUrl } from "@/lib/api";
import { timecode } from "@/lib/format";
import { cn } from "@/lib/utils";

/** The clip's own timeline: a second per tick, the played part in amber. */
function Scrubber({ frame, frames, fps, onSeek }: { frame: number; frames: number; fps: number; onSeek: (f: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const max = Math.max(1, frames - 1);
  const frameFrom = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.min(max, Math.max(0, Math.round(((clientX - r.left) / r.width) * max)));
  };
  const seconds = Math.floor(frames / fps);
  return (
    <div
      ref={ref}
      role="slider"
      tabIndex={0}
      aria-label="Position"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={frame}
      className="group/scrub relative h-7 flex-1 cursor-pointer touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging.current = true;
        onSeek(frameFrom(e.clientX));
      }}
      onPointerMove={(e) => dragging.current && onSeek(frameFrom(e.clientX))}
      onPointerUp={() => (dragging.current = false)}
      onPointerCancel={() => (dragging.current = false)}
    >
      <div className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-muted" />
      <div className="absolute left-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-primary" style={{ width: `${(frame / max) * 100}%` }} />
      {seconds <= 120 &&
        Array.from({ length: seconds + 1 }, (_, s) => (
          <span key={s} className="absolute top-[calc(50%+5px)] h-[4px] w-px bg-muted-foreground/40" style={{ left: `${((s * fps) / max) * 100}%` }} />
        ))}
      <div
        className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] bg-primary shadow-[0_0_0_3px_var(--card)] transition-transform group-hover/scrub:scale-125"
        style={{ left: `${(frame / max) * 100}%` }}
      />
    </div>
  );
}

export function ShotPlayer({ shot, videoRef, player }: { shot: ShotSummary; videoRef: RefObject<HTMLVideoElement | null>; player: Player }) {
  const { frame, playing, loop, setLoop, rate, setRate, seek, step, toggle } = player;
  const fps = shot.fps ?? 30;
  const frames = shot.frames ?? 1;
  const nextRate = RATES[(RATES.indexOf(rate) + 1) % RATES.length]!;
  const tb = "size-8 text-muted-foreground hover:text-foreground";

  return (
    <div className="overflow-hidden rounded-xl border bg-card/50">
      <div className="relative bg-well">
        <video
          ref={videoRef}
          src={mediaUrl("clip", shot.producer, shot.id, shot.filmedAt)}
          poster={mediaUrl("thumb", shot.producer, shot.id, shot.filmedAt)}
          className="mx-auto block max-h-[58vh] w-full cursor-pointer object-contain"
          style={shot.width && shot.height ? { aspectRatio: `${shot.width} / ${shot.height}` } : undefined}
          preload="auto"
          playsInline
          loop
          onClick={toggle}
          aria-label={`${shot.name} clip`}
        />
      </div>
      <div className="flex items-center gap-1.5 border-t px-2.5 py-1.5">
        <Button variant="ghost" size="icon" className={tb} onClick={() => seek(0)} aria-label="Back to start" title="Start (Home)">
          <SkipBack className="size-4" />
        </Button>
        <Button variant="ghost" size="icon" className={tb} onClick={() => step(-1)} aria-label="Back one frame" title="Back a frame (←)">
          <StepBack className="size-4" />
        </Button>
        <Button size="icon" className="size-9 rounded-full" onClick={toggle} aria-label={playing ? "Pause" : "Play"} title="Play / pause (Space)">
          {playing ? <Pause className="size-4 fill-current" /> : <Play className="size-4 translate-x-px fill-current" />}
        </Button>
        <Button variant="ghost" size="icon" className={tb} onClick={() => step(1)} aria-label="Forward one frame" title="Forward a frame (→)">
          <StepForward className="size-4" />
        </Button>

        <Scrubber frame={frame} frames={frames} fps={fps} onSeek={seek} />

        <div className="tc flex flex-col items-end leading-none">
          <span className="text-[15px] text-primary">{timecode(frame, fps)}</span>
          <span className="mt-1 text-[9.5px] text-muted-foreground">
            F {frame} / {frames - 1}
          </span>
        </div>
        <Button variant="ghost" size="sm" className="tc h-8 w-12 text-[11px] text-muted-foreground hover:text-foreground" onClick={() => setRate(nextRate)} title="Playback speed">
          {rate}×
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className={cn(tb, loop && "text-primary hover:text-primary")}
          onClick={() => setLoop(!loop)}
          aria-pressed={loop}
          aria-label="Loop"
          title="Loop (L)"
        >
          <Repeat className="size-4" />
        </Button>
      </div>
    </div>
  );
}
