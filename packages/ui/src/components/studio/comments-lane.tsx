import { useRef, useState } from "react";
import { useDraggable } from "@dnd-kit/core";
import { Bot, Check, CircleAlert, MessageSquare } from "lucide-react";
import type { Comment } from "@homestudio/contract/api";
import { Switch } from "@/components/ui/switch";
import { assistantWord, saidOf, useAgents } from "@/lib/assistant";
import { cn } from "@/lib/utils";
import { inSpan, Row, useAxis, useViewSpan } from "../recipe-editor/timeline";
import { CommentWords } from "./comment-words";
import { barsOf, TONE, statusWords, type CommentBar, type CommentStatus } from "./comments";
import { ItemMenu, type MenuItem } from "./studio-toolbar";
import { useStudioDnd, type DragData } from "./timeline-dnd";
import { TrackLabel } from "./tracks";

/**
 * The Comments lane (HomeStudio#113): each comment a bar over the span it is pinned to, open ones
 * filled as a message box tells it (yellow sent, green Claude working on it, red Claude answered and
 * it needs the owner: `statusOf`) and resolved ones hollow, overlapping ones in rows of their own. Picking one seeks to its
 * start and opens it in the inspector. Like any clip, a bar is dragged to move the comment and its
 * edges to trim it, snapped as clips are, each one change Undo takes back.
 */

const ROW_H = 26;

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function CommentsLane({
  comments,
  fps,
  seconds,
  picked,
  onPick,
  status,
  onSpan,
  showResolved,
  onShowResolved,
  menu,
}: {
  comments: Comment[];
  fps: number;
  /** The composition's length: no comment reaches past it. */
  seconds: number;
  picked: string | null;
  onPick: (comment: Comment) => void;
  status: (comment: Comment) => CommentStatus;
  /** A comment moved or trimmed on the lane; none when they can't be. */
  onSpan?: (comment: Comment, span: { start: number; end: number }) => void;
  showResolved: boolean;
  onShowResolved: (on: boolean) => void;
  /** What a right-click on a comment offers. */
  menu?: (comment: Comment) => MenuItem[] | null;
}) {
  const a = useAxis();
  const span = useViewSpan();
  const who = assistantWord(useAgents().data?.agents);
  const rows = barsOf(comments, fps);
  const label = (i: number) =>
    i === 0 ? (
      <div className="flex h-full items-center pr-2">
        <div className="min-w-0 flex-1">
          <TrackLabel icon={MessageSquare} hint={saidOf("What needs changing, pinned to a span of the video by you or Claude. Open until resolved", who)}>
            Comments
          </TrackLabel>
        </div>
        <label className="flex shrink-0 items-center gap-1 text-[12px] text-muted-foreground" title="Show resolved comments too">
          <Switch size="sm" checked={showResolved} onCheckedChange={onShowResolved} aria-label="Show resolved" />
          Resolved
        </label>
      </div>
    ) : (
      <span />
    );
  if (rows.length === 0)
    return (
      <Row h={ROW_H} label={label(0)} group="Comments">
        <div className="flex h-full items-center px-3 text-[12px] text-muted-foreground">{showResolved ? "No comments" : "No open comments"}: mark a range on the ruler and press Comment (C)</div>
      </Row>
    );
  return (
    <>
      {rows.map((row, i) => (
        <Row key={i} h={ROW_H} label={label(i)} group={i === 0 ? "Comments" : `Comments, row ${i + 1}`} className={i < rows.length - 1 ? "border-b-0" : undefined}>
          {row.filter((b) => span.to === Infinity || b.comment.id === picked || inSpan(a, span, b.from, b.to)).map((b) => (
            <CommentBarView key={b.comment.id} bar={b} fps={fps} last={Math.round(seconds * fps)} picked={picked === b.comment.id} status={status(b.comment)} who={who} onPick={onPick} onSpan={onSpan} menu={menu?.(b.comment)} />
          ))}
        </Row>
      ))}
    </>
  );
}

/** One comment's bar: a click picks it, a drag moves it, its edges trim it. */
function CommentBarView({ bar, fps, last, picked, status, who, onPick, onSpan, menu }: { bar: CommentBar; fps: number; last: number; picked: boolean; status: CommentStatus; who: string; onPick: (comment: Comment) => void; onSpan?: (comment: Comment, span: { start: number; end: number }) => void; menu?: MenuItem[] | null }) {
  const a = useAxis();
  const { justDragged, snapFrame, showGuide } = useStudioDnd();
  const c = bar.comment;
  const { from, to } = bar;
  const [live, setLive] = useState<{ from: number; to: number } | null>(null);
  const grab = useRef<number | null>(null);
  const { setNodeRef, listeners, attributes, transform, isDragging } = useDraggable({
    id: `comment:${c.id}`,
    disabled: !onSpan,
    data: {
      type: "comment",
      axis: "x",
      snapPx: a.pxPerFrame,
      edges: [from, to],
      onEnd: ({ dx }) => {
        const by = Math.max(-from, Math.min(last - to, Math.round(dx / Math.max(0.0001, a.pxPerFrame))));
        if (by !== 0) onSpan?.(c, { start: r3((from + by) / fps), end: r3((to + by) / fps) });
      },
    } satisfies DragData,
  });
  // An edge dragged by hand: a trim, snapped as a clip's is, a frame at least left between them.
  const edge = (side: "start" | "end") =>
    onSpan && {
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        grab.current = e.clientX;
      },
      onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
        if (grab.current === null) return;
        const by = (e.clientX - grab.current) / Math.max(0.0001, a.pxPerFrame);
        if (side === "start") setLive({ from: Math.max(0, Math.min(to - 1, snapFrame(from + by, a.pxPerFrame, [from, to], e.metaKey))), to });
        else setLive({ from, to: Math.min(last, Math.max(from + 1, snapFrame(to + by, a.pxPerFrame, [from, to], e.metaKey))) });
      },
      onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
        e.stopPropagation();
        grab.current = null;
        showGuide(null);
        const l = live;
        setLive(null);
        if (l && (l.from !== from || l.to !== to)) onSpan(c, { start: r3(l.from / fps), end: r3(l.to / fps) });
      },
      onClick: (e: React.MouseEvent) => e.stopPropagation(),
    };
  const f0 = live?.from ?? from;
  const f1 = live?.to ?? to;
  const left = a.x(f0);
  const width = Math.max(10, a.x(f1) - left);
  const open = c.state === "open";
  return (
    <ItemMenu items={menu}>
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      role="button"
      tabIndex={0}
      aria-pressed={picked}
      data-comment={c.id}
      data-state={c.state}
      data-status={status}
      onPointerDown={(e) => {
        e.stopPropagation();
        listeners?.onPointerDown?.(e);
      }}
      onClick={() => !justDragged() && onPick(c)}
      onKeyDown={(e) => {
        if (e.key === "Enter") return e.preventDefault(), onPick(c);
        listeners?.onKeyDown?.(e);
      }}
      title={`${c.id} · ${c.who === "claude" ? saidOf("Claude", who) : "You"} · ${statusWords(status, who)} · ${(f0 / fps).toFixed(2)}–${(f1 / fps).toFixed(2)}s\n${c.words}`}
      className={cn(
        "tc group/comment absolute top-[3px] flex h-5 touch-none select-none items-center gap-1 truncate rounded-[4px] border px-1.5 text-left text-[12px] leading-[18px] outline-none focus-visible:ring-2 focus-visible:ring-ring",
        TONE[status].fill,
        picked && "ring-2 ring-primary ring-offset-1 ring-offset-background",
        onSpan && "cursor-grab active:cursor-grabbing",
        isDragging && "z-20 shadow-[0_10px_24px_-8px_rgb(0_0_0/0.9)]",
      )}
      style={{ left, width, transform: transform ? `translateX(${transform.x}px)` : undefined }}
    >
      {!open && <Check className="size-3 shrink-0" />}
      {status === "working" && <Bot className="size-3 shrink-0 animate-pulse motion-reduce:animate-none" />}
      {status === "attention" && <CircleAlert className="size-3 shrink-0" />}
      <CommentWords words={c.words} pinned={c.element?.id} className="pointer-events-none truncate" />
      {onSpan && (
        <>
          <span {...edge("start")} className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-ew-resize rounded-l-[4px] hover:bg-black/25" title="Drag to trim its start" />
          <span {...edge("end")} className="absolute inset-y-0 right-0 z-10 w-1.5 cursor-ew-resize rounded-r-[4px] hover:bg-black/25" title="Drag to trim its end" />
        </>
      )}
    </div>
    </ItemMenu>
  );
}
