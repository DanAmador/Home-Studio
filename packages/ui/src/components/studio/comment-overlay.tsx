import { useRef, useState } from "react";
import { SquareDashed } from "lucide-react";
import type { Comment, CommentBox } from "@homestudio/contract/api";
import { cn } from "@/lib/utils";
import { boxOfDrag, TONE, type CommentStatus } from "./comments";

/**
 * Over the monitor's picture (HomeStudio#113): the boxes of the comments in view, the picked one
 * brighter, each in its status's colour (`statusOf`), and, while drawing, a drag that draws a box as shares of the picture. Never part of the
 * composition. `size` is the picture's size on screen, without the player's controls under it.
 */

const toPx = (e: React.PointerEvent<HTMLElement>) => {
  const r = e.currentTarget.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};

export function CommentOverlay({
  size,
  shown,
  picked,
  draft,
  drawing,
  setDrawing,
  onDrawn,
  onPick,
  status,
  tool,
}: {
  size: { w: number; h: number };
  /** The comments whose boxes are in view now. */
  shown: Comment[];
  picked: string | null;
  /** The box of a comment being written, not pinned yet. */
  draft: CommentBox | null;
  drawing: boolean;
  setDrawing: (on: boolean) => void;
  onDrawn: (box: CommentBox) => void;
  onPick: (comment: Comment) => void;
  status: (comment: Comment) => CommentStatus;
  /** Whether the button that starts a box for a comment shows: with Comment mode on, or while a box is being drawn. */
  tool: boolean;
}) {
  const [live, setLive] = useState<{ from: { x: number; y: number }; to: { x: number; y: number } } | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const liveBox = live ? boxOfDrag(live.from, live.to, { width: size.w, height: size.h }) : null;
  const show = (box: CommentBox, key: string, className: string, chip?: { id: string; comment: Comment }) => (
    <div key={key} className={cn("absolute border-2", className)} style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }}>
      {chip && (
        <button type="button" data-comment-box={chip.id} onClick={() => onPick(chip.comment)} title={chip.comment.words} className={cn("tc pointer-events-auto absolute -top-px left-0 max-w-full -translate-y-full truncate rounded-t px-1 text-[9px] leading-4 text-black", TONE[status(chip.comment)].fill)}>
          {chip.id}
        </button>
      )}
    </div>
  );
  return (
    <div className="absolute left-0 top-0 z-10" style={{ width: size.w, height: size.h }}>
      <div className="pointer-events-none absolute inset-0">
        {shown.map((c) => {
          const tone = TONE[status(c)];
          return show(c.box!, c.id, c.id === picked ? tone.picked : tone.box, { id: c.id, comment: c });
        })}
        {draft && show(draft, "draft", "border-primary bg-primary/10")}
        {liveBox && show(liveBox, "live", "border-primary border-dashed bg-primary/10")}
      </div>
      {drawing && (
        <div
          data-drawing
          className="absolute inset-0 cursor-crosshair bg-black/10"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            start.current = toPx(e);
            setLive({ from: start.current, to: start.current });
          }}
          onPointerMove={(e) => start.current && setLive({ from: start.current, to: toPx(e) })}
          onPointerUp={(e) => {
            const box = start.current ? boxOfDrag(start.current, toPx(e), { width: size.w, height: size.h }) : null;
            start.current = null;
            setLive(null);
            if (box) onDrawn(box);
            setDrawing(false);
          }}
          onPointerCancel={() => {
            start.current = null;
            setLive(null);
          }}
        />
      )}
      {tool && (
        <button
          type="button"
          aria-pressed={drawing}
          aria-label="Draw a box for a comment"
          onClick={() => setDrawing(!drawing)}
          title={drawing ? "Drag over the picture to draw (click to stop)" : "Draw a box for a comment"}
          className={cn("tc absolute right-1.5 top-1.5 grid size-7 place-items-center rounded-md border bg-black/55 backdrop-blur", drawing ? "border-primary text-primary" : "border-white/20 text-white/70 hover:text-white")}
        >
          <SquareDashed className="size-3.5" />
        </button>
      )}
    </div>
  );
}
