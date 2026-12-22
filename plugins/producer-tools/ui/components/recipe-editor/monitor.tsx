import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { Pause, Play, Repeat, SkipBack, StepBack, StepForward } from "lucide-react";
import type { ShotSummary } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { RATES, usePlayer, type Player } from "../../hooks/usePlayer";
import { mediaUrl } from "@/lib/api";
import { timecode } from "@/lib/format";
import { cn } from "@/lib/utils";
import { clamp } from "@/components/recipe-editor/model";

/** What the transport and the timeline need of a player: a clip's, or one that only moves the playhead when there is no clip. */
export type PlayerLike = Pick<Player, "frame" | "playing" | "loop" | "setLoop" | "rate" | "setRate" | "seek" | "step" | "toggle">;

/**
 * The playhead. With a shot it is the clip's own (frame-locked, as the shot page's). Without one the timeline still
 * has a playhead to scrub and play, which only moves.
 */
export function usePlayhead(videoRef: RefObject<HTMLVideoElement | null>, hasClip: boolean, fps: number, clipFrames: number, axisFrames: number): PlayerLike {
  const real = usePlayer(videoRef, fps, clipFrames);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [rate, setRate] = useState<(typeof RATES)[number]>(1);
  const last = Math.max(1, axisFrames - 1);
  const state = useRef({ frame: 0, rate: 1, loop: true });
  state.current = { frame, rate, loop };

  useEffect(() => {
    if (hasClip || !playing) return;
    let raf = 0;
    let prev = performance.now();
    let at = state.current.frame;
    const tick = (now: number) => {
      at += ((now - prev) / 1000) * fps * state.current.rate;
      prev = now;
      if (at > last) {
        if (!state.current.loop) {
          setPlaying(false);
          setFrame(last);
          return;
        }
        at = 0;
      }
      setFrame(Math.floor(at));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [hasClip, playing, fps, last]);

  const seek = useCallback((f: number) => setFrame(clamp(Math.round(f), 0, last)), [last]);
  const step = useCallback(
    (by: number) => {
      setPlaying(false);
      setFrame((f) => clamp(f + by, 0, last));
    },
    [last],
  );
  const toggle = useCallback(() => setPlaying((p) => !p), []);
  if (hasClip) return real;
  return { frame, playing, loop, setLoop, rate, setRate, seek, step, toggle };
}

/** Keeps a second video on the same frame as the player that drives the page: the other shot of a comparison. */
export function useFollower(videoRef: RefObject<HTMLVideoElement | null>, player: PlayerLike, fps: number) {
  const { frame, playing, rate } = player;
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.loop = true;
    v.playbackRate = rate;
    const target = (frame + 0.25) / fps;
    if (!playing) {
      v.pause();
      if (Math.abs(v.currentTime - target) > 0.5 / fps) v.currentTime = target;
    } else {
      if (Math.abs(v.currentTime - target) > 3 / fps) v.currentTime = target;
      if (v.paused) void v.play().catch(() => undefined);
    }
  }, [videoRef, frame, playing, rate, fps]);
}

/**
 * `still`: the shot is a picture (a still recipe's, a game's `ui`), one frame with nothing to play, step or loop, so
 * the transport only says so instead of counting "f0/0".
 */
export function Transport({ player, fps, frames, still, className }: { player: PlayerLike; fps: number; frames: number; still?: boolean; className?: string }) {
  const { frame, playing, loop, setLoop, rate, setRate, seek, step, toggle } = player;
  if (still)
    return (
      <div className={cn("tc flex h-7 items-baseline gap-2 pt-2 leading-none", className)}>
        <span className="text-[14px] text-primary">Still</span>
        <span className="text-[9.5px] text-muted-foreground">one frame</span>
      </div>
    );
  const nextRate = RATES[(RATES.indexOf(rate) + 1) % RATES.length]!;
  const tb = "size-7 text-muted-foreground hover:text-foreground";
  return (
    <div className={cn("flex items-center gap-0.5", className)}>
      <Button variant="ghost" size="icon-sm" className={tb} onClick={() => seek(0)} aria-label="Back to start" title="Start (Home)">
        <SkipBack />
      </Button>
      <Button variant="ghost" size="icon-sm" className={tb} onClick={() => step(-1)} aria-label="Back one frame" title="Back a frame (←)">
        <StepBack />
      </Button>
      <Button size="icon-sm" className="size-7 rounded-full" onClick={toggle} aria-label={playing ? "Pause" : "Play"} title="Play / pause (Space)">
        {playing ? <Pause className="fill-current" /> : <Play className="translate-x-px fill-current" />}
      </Button>
      <Button variant="ghost" size="icon-sm" className={tb} onClick={() => step(1)} aria-label="Forward one frame" title="Forward a frame (→)">
        <StepForward />
      </Button>
      <div className="tc ml-1.5 flex items-baseline gap-2 leading-none">
        <span className="text-[14px] text-primary">{timecode(frame, fps)}</span>
        <span className="text-[9.5px] text-muted-foreground">
          f{frame}/{Math.max(0, frames - 1)}
        </span>
      </div>
      <Button variant="ghost" size="sm" className="tc ml-auto h-7 w-10 px-0 text-[11px] text-muted-foreground hover:text-foreground" onClick={() => setRate(nextRate)} title="Playback speed">
        {rate}×
      </Button>
      <Button variant="ghost" size="icon-sm" className={cn(tb, loop && "text-primary hover:text-primary")} onClick={() => setLoop(!loop)} aria-pressed={loop} aria-label="Loop" title="Loop (L)">
        <Repeat />
      </Button>
    </div>
  );
}

/** The picture of a shot's clip, with the marks drawn over it. Without a shot it says so. */
export function Monitor({
  shot,
  videoRef,
  overlay,
  videoStyle,
  onClick,
  className,
  tag,
  muted,
  empty,
  size,
}: {
  shot: ShotSummary | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  overlay?: ReactNode;
  videoStyle?: CSSProperties;
  onClick?: () => void;
  className?: string;
  /** A small label over a corner of the picture. */
  tag?: ReactNode;
  muted?: boolean;
  empty?: ReactNode;
  /** The picture's size, when the page has worked it out to fit the screen; otherwise it keeps the shot's shape at the width it's given. */
  size?: { w: number; h: number };
}) {
  const aspect = shot?.width && shot.height ? shot.width / shot.height : 16 / 9;
  return (
    <div className={cn("relative shrink-0 overflow-hidden rounded-lg border bg-well", className)} style={size ? { width: size.w, height: size.h } : { aspectRatio: aspect }}>
      {shot?.media === "still" ? (
        // A still recipe's shot (the popit as a picture): the picture, measured as the clip would be for the marks drawn over it.
        <img
          ref={videoRef as unknown as RefObject<HTMLImageElement>}
          src={mediaUrl("still", shot.producer, shot.id, shot.filmedAt)}
          alt={`${shot.name} still`}
          className="absolute inset-0 size-full object-contain"
          style={videoStyle}
          onClick={onClick}
        />
      ) : shot ? (
        <video
          ref={videoRef}
          src={mediaUrl("clip", shot.producer, shot.id, shot.filmedAt)}
          poster={mediaUrl("thumb", shot.producer, shot.id, shot.filmedAt)}
          className="absolute inset-0 size-full cursor-pointer object-contain"
          style={videoStyle}
          preload="auto"
          playsInline
          muted={muted}
          loop
          onClick={onClick}
          aria-label={`${shot.name} clip`}
        />
      ) : (
        <div className="absolute inset-0 grid place-items-center px-6 text-center text-xs text-muted-foreground">{empty ?? "No shot picked. The timeline edits the recipe on its own; pick a shot to see what its parameters did."}</div>
      )}
      {overlay}
      {tag && <div className="pointer-events-none absolute left-2 top-2 z-10 flex items-center gap-1.5">{tag}</div>}
    </div>
  );
}
