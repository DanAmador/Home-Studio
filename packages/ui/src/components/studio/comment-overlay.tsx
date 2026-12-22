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

/** The box the keyboard starts from, and how far a press moves or grows it, as shares of the picture. */
const KEY_BOX: CommentBox = { x: 0.35, y: 0.35, w: 0.3, h: 0.3 };
const KEY_STEP = 0.05;
const share = (v: number, min: number, max: number) => Math.round(Math.max(min, Math.min(max, v)) * 1000) / 1000;

/** The keyboard's box after an arrow: moved, or with ⇧ grown (→ ↓) and shrunk (← ↑), always inside the picture. */
function keyedBox(box: CommentBox, key: string, grow: boolean): CommentBox {
  const dx = key === "ArrowLeft" ? -KEY_STEP : key === "ArrowRight" ? KEY_STEP : 0;
  const dy = key === "ArrowUp" ? -KEY_STEP : key === "ArrowDown" ? KEY_STEP : 0;
  if (grow) return { ...box, w: share(box.w + dx, KEY_STEP, 1 - box.x), h: share(box.h + dy, KEY_STEP, 1 - box.y) };
  return { ...box, x: share(box.x + dx, 0, 1 - box.w), y: share(box.y + dy, 0, 1 - box.h) };
}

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
  const [keyed, setKeyed] = useState(KEY_BOX);
  const toggle = useRef<HTMLButtonElement>(null);
  // Drawing over, or given up: the keyboard goes back to the button that started it.
  const stop = () => {
    setKeyed(KEY_BOX);
    setDrawing(false);
    toggle.current?.focus();
  };
  const liveBox = live ? boxOfDrag(live.from, live.to, { width: size.w, height: size.h }) : null;
  const show = (box: CommentBox, key: string, className: string, chip?: { id: string; comment: Comment }) => (
    <div key={key} className={cn("absolute border-2", className)} style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }}>
      {chip && (
        <button type="button" data-comment-box={chip.id} onClick={() => onPick(chip.comment)} title={chip.comment.words} className={cn("tc pointer-events-auto absolute -top-px left-0 max-w-full -translate-y-full truncate rounded-t px-1 text-[12px] leading-4 text-black", TONE[status(chip.comment)].fill)}>
          {chip.id}
        </button>
      )}
    </div>
  );
  return (
    <div className="group/overlay absolute left-0 top-0 z-10" style={{ width: size.w, height: size.h }}>
      <div className="pointer-events-none absolute inset-0">
        {shown.map((c) => {
          const tone = TONE[status(c)];
          return show(c.box!, c.id, c.id === picked ? tone.picked : tone.box, { id: c.id, comment: c });
        })}
        {draft && show(draft, "draft", "border-primary bg-primary/10")}
        {liveBox && show(liveBox, "live", "border-primary border-dashed bg-primary/10")}
        {drawing && !liveBox && show(keyed, "keyed", "border-primary border-dashed bg-primary/10 opacity-0 group-has-focus-visible/overlay:opacity-100")}
      </div>
      {drawing && (
        <div
          data-drawing
          role="application"
          aria-label="Draw the box: arrows move it, ⇧ arrows size it, Enter pins it, Escape stops"
          aria-description={`At ${Math.round(keyed.x * 100)}% across, ${Math.round(keyed.y * 100)}% down, ${Math.round(keyed.w * 100)}% wide, ${Math.round(keyed.h * 100)}% high`}
          tabIndex={0}
          autoFocus
          className="absolute inset-0 cursor-crosshair bg-black/10 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onKeyDown={(e) => {
            if (e.metaKey || e.ctrlKey || e.altKey || !(e.key.startsWith("Arrow") || e.key === "Enter" || e.key === "Escape")) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key.startsWith("Arrow")) return setKeyed((box) => keyedBox(box, e.key, e.shiftKey));
            if (e.key === "Enter") onDrawn(keyed);
            stop();
          }}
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
          ref={toggle}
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
