import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * A blend drawn as a slope (scenes-blend 396): from the track's previous value up to the cue's own over `seconds`, at the start
 * of its chip or across a scene joint. With `onCommit` its right edge is a handle; dragging it sets the blend, once, on letting
 * go, in seconds rounded to three places. Put it inside a positioned parent; `left` and `top` place it there.
 */
export function BlendSlope({
  seconds,
  max,
  pxPerSecond,
  height,
  left = 0,
  top = 0,
  color = "currentColor",
  title,
  minWidth = 4,
  grip = false,
  onCommit,
}: {
  seconds: number;
  /** The longest the blend can be dragged to. */
  max: number;
  pxPerSecond: number;
  height: number;
  left?: number;
  top?: number;
  color?: string;
  title: string;
  /** The narrowest it is drawn, however short the blend. */
  minWidth?: number;
  /** The handle shows without being pointed at, and the length shows while it's dragged. */
  grip?: boolean;
  /** Told the blend let go at; an answer that is a promise keeps the slope there until it settles. */
  onCommit?: (seconds: number) => void | Promise<unknown>;
}) {
  const start = useRef<{ x: number; at: number } | null>(null);
  const [live, setLive] = useState<number | null>(null);
  const shown = live ?? seconds;
  const width = Math.max(minWidth, shown * pxPerSecond);
  const clamp = (v: number) => Math.round(Math.max(0, Math.min(max, v)) * 1000) / 1000;
  return (
    <div data-blend-slope title={title} className="pointer-events-none absolute z-[2]" style={{ left, top, width, height, color }}>
      <svg width="100%" height="100%" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden className="block overflow-visible">
        <polygon points="0,1 1,0 1,1" fill="currentColor" fillOpacity={0.4} />
        <line x1="0" y1="1" x2="1" y2="0" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      {grip && live !== null && (
        <span data-blend-length className="absolute left-full top-0 z-[4] ml-2 whitespace-nowrap rounded-sm bg-background px-1 font-mono type-small text-foreground shadow-sm">
          {live.toFixed(1)} s
        </span>
      )}
      {onCommit && (
        <span
          role="separator"
          aria-orientation="vertical"
          aria-label="Blend length (drag)"
          data-blend-handle
          onPointerDown={(e) => {
            e.stopPropagation();
            e.currentTarget.setPointerCapture(e.pointerId);
            start.current = { x: e.clientX, at: seconds };
          }}
          onPointerMove={(e) => {
            const d = start.current;
            if (d) setLive(clamp(d.at + (e.clientX - d.x) / Math.max(0.0001, pxPerSecond)));
          }}
          onPointerUp={(e) => {
            e.stopPropagation();
            const v = live;
            start.current = null;
            if (v === null || v === seconds) return setLive(null);
            // Stays where it was let go until the edit's answer has been drawn.
            const done = () => setTimeout(() => setLive(null), 600);
            Promise.resolve(onCommit(v)).then(
              (r) => (r === null ? setLive(null) : done()),
              () => setLive(null),
            );
          }}
          className={cn("pointer-events-auto absolute inset-y-0 -right-1 w-2 cursor-ew-resize rounded-sm transition-colors hover:bg-foreground/60", grip ? "bg-foreground/35" : "bg-foreground/0")}
        />
      )}
    </div>
  );
}
