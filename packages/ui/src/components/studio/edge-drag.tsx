import { useCallback, useEffect, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { cn } from "@/lib/utils";
import { useAxis } from "../recipe-editor/timeline";
import { useStudioDnd } from "./timeline-dnd";

/**
 * An edge of a clip, a sound or a text dragged by hand (editor-by-hand 831): one way for all three. The edge follows the
 * pointer in whole frames, snapped, and stops where it can go no further; Escape puts it back and nothing is sent; a small
 * label says the new length and what that added or took. Where an edge is grabbed (`edgeZones`) is the same for all three too.
 */

/** How wide the part of an edge to grab is, in pixels, however narrow what it ends is drawn. */
export const EDGE_PX = 8;
/** Under this width the two edges keep to the bottom: the rest, its middle too, is free to pick and move it by. */
export const NARROW_PX = 30;
/** Under this width a clip has no room for a letter of its name. */
export const TINY_PX = 14;
/** The edges of a clip that narrow, laid out only while it is pointed at or has the keyboard: a long show seen whole has hundreds of them. */
export const TINY_EDGE = "hidden group-hover/clip:block group-focus-within/clip:block group-hover/audio:block group-focus-within/audio:block";

/** A box in pixels, from the box of the thing it is on. */
export interface EdgeZone {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Where the edges of something drawn `width` by `height` pixels are grabbed, from its own box. */
export function edgeZones(width: number, height: number): { start: EdgeZone; end: EdgeZone } {
  const top = width < NARROW_PX ? Math.round(height * 0.6) : 0;
  const down = { top, width: EDGE_PX, height: height - top };
  // Too narrow for both: they meet in its middle and reach outside it.
  const out = Math.min(0, width / 2 - EDGE_PX);
  return { start: { ...down, left: out }, end: { ...down, left: width - EDGE_PX - out } };
}

/**
 * `edgeZones` as CSS on the thing itself: the same words at every width, but for whether it is `narrow` (under NARROW_PX), so a
 * zoom styles no edge again.
 */
export function edgeStyles(narrow: boolean, height: number): { start: CSSProperties; end: CSSProperties } {
  const { top, width, height: down } = edgeZones(narrow ? 0 : NARROW_PX, height).start;
  const out = `min(0px, calc(50% - ${EDGE_PX}px))`;
  return { start: { top, width, height: down, left: out }, end: { top, width, height: down, right: out } };
}

/** An edge taken hold of, in frames of the axis as it was at the press. */
export interface EdgeHold {
  /** Where the edge is, and how far it can go. */
  at: number;
  min: number;
  max: number;
  /** The frames of the thing itself, which its edge doesn't snap to. */
  own: number[];
  pxPerFrame: number;
  /** Where the snap line is drawn when the edge itself stays in place (a clip's start, its head trimmed). */
  guide?: number;
  /** Asked to a new frame; `past` when the hand is beyond the end it stops at. False: it can't be there, and the edge stays where it was. */
  onMove: (frame: number, past: "min" | "max" | null) => boolean;
  /** Let go at this frame; null when it never left its place. A frame that was refused is told only when no other was taken: the edit says why. */
  onEnd: (frame: number | null) => void;
  /** Escape, or the drag was broken off: everything goes back. */
  onCancel: () => void;
}

/** Takes hold of an edge from its `onPointerDown`. One at a time; the thing going from the page lets go of it. */
export function useEdgeDrag(): (e: ReactPointerEvent<HTMLElement>, hold: EdgeHold) => void {
  const { snapFrame, showGuide, holdPoints } = useStudioDnd();
  const drop = useRef<(() => void) | null>(null);
  useEffect(() => () => drop.current?.(), []);
  return useCallback(
    (e, h) => {
      e.stopPropagation();
      if (e.button !== 0) return;
      drop.current?.();
      e.currentTarget.setPointerCapture(e.pointerId);
      const x0 = e.clientX;
      const id = e.pointerId;
      let begun = false;
      let taken = h.at;
      let refused: number | null = null;
      const px = Math.max(0.0001, h.pxPerFrame);
      // What moves with the edge says new edges as it goes: they aren't to snap to.
      holdPoints(true);
      const stop = () => {
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", up, true);
        window.removeEventListener("pointercancel", cancel, true);
        window.removeEventListener("keydown", key, true);
        holdPoints(false);
        showGuide(null);
        drop.current = null;
      };
      const move = (m: PointerEvent) => {
        if (m.pointerId !== id || (!begun && m.clientX === x0)) return;
        begun = true;
        const raw = h.at + (m.clientX - x0) / px;
        const snapped = snapFrame(raw, px, h.own, m.metaKey, h.guide);
        const frame = Math.max(h.min, Math.min(h.max, snapped));
        if (frame !== snapped) showGuide(null);
        if (h.onMove(frame, raw >= h.max + 1 ? "max" : raw <= h.min - 1 ? "min" : null)) [taken, refused] = [frame, null];
        else {
          refused = frame;
          showGuide(null);
        }
      };
      const up = (u: PointerEvent) => {
        if (u.pointerId !== id) return;
        stop();
        h.onEnd(taken !== h.at ? taken : refused !== h.at ? refused : null);
      };
      const cancel = () => {
        stop();
        h.onCancel();
      };
      const key = (k: KeyboardEvent) => {
        if (k.key !== "Escape") return;
        // The page's own Escape (out of a scene, a pick let go) isn't for this one.
        k.preventDefault();
        k.stopImmediatePropagation();
        cancel();
      };
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", cancel, true);
      window.addEventListener("keydown", key, true);
      drop.current = cancel;
    },
    [snapFrame, showGuide, holdPoints],
  );
}

/** What the label says of an edge as it's dragged. */
export interface EdgeSays {
  /** The length now (or, `starts`, where it starts), and what the drag added to it or took, in frames. */
  frames: number;
  change: number;
  starts?: boolean;
  /** Why it goes no further. */
  stopped?: string | null;
}

const LABEL_ROOM = 190;

/** The label by a dragged edge at `x` of the plot; it goes inside the thing, whose left is `left`. It keeps to the side with room. */
export function EdgeLabel({ says, fps, x, left, plot, className }: { says: EdgeSays; fps: number; x: number; left: number; plot: number; className?: string }) {
  const change = says.change / fps;
  const right = x + LABEL_ROOM > plot && x > LABEL_ROOM;
  return (
    <span
      role="status"
      data-edge-label
      className={cn("type-small pointer-events-none absolute top-1 z-30 flex gap-1.5 whitespace-nowrap rounded bg-background/95 px-1.5 text-foreground shadow", right && "-translate-x-full", className)}
      style={{ left: x - left + (right ? -EDGE_PX - 2 : EDGE_PX + 2) }}
    >
      <span className="tc">
        {says.starts && "at "}
        {(says.frames / fps).toFixed(2)}s
      </span>
      <span className="tc text-muted-foreground">
        {change < 0 ? "−" : "+"}
        {Math.abs(change).toFixed(2)}s
      </span>
      {says.stopped && <span className="text-amber-300">{says.stopped}</span>}
    </span>
  );
}

/** `EdgeLabel` by the edge at frame `at` of a thing that starts at `from`: it alone follows the axis, not the thing it is on. */
export function EdgeLabelAt({ says, at, from }: { says: EdgeSays; at: number; from: number }) {
  const a = useAxis();
  return <EdgeLabel says={says} fps={a.fps} x={a.x(at)} left={a.x(from)} plot={a.plotW} />;
}
