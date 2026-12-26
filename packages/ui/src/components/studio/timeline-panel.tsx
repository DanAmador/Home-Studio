import { useEffect, useRef, useState, type ReactNode } from "react";
import { Ellipsis, Magnet, Maximize2, Minus, Plus, RulerDimensionLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { timecode } from "@/lib/format";
import { useLiveSelect, type LiveValue } from "@/lib/live-value";
import { cn } from "@/lib/utils";
import { MAX_ZOOM, Ruler, Timeline, useAxis, usePlayheadSource, type Guide } from "../recipe-editor/timeline";
import { Keys } from "./command-palette";
import { useSimpleShow } from "./studio-context";
import { Tip } from "./tip";
import { SnapGuide, useStudioDnd } from "./timeline-dnd";
import { GUTTER } from "./tracks";
import { keysOf } from "./keys";

/**
 * The studio's timeline: a tool row (what can be added, the playhead's time, the zoom), the ruler, and
 * the page's rows under it, all on one axis with one playhead. A range marked on it (a drag on the
 * ruler, or I and O) is a band through every row, a handle at each edge on the ruler. A drag on the
 * ruler marks a range only while ranging is on (the button beside the magnet); holding ⇧ turns it
 * the other way for as long as it's held. Otherwise the drag scrubs.
 */

/** The range on the axis, in frames, and in words for the tool row. */
export interface RangeBand {
  from: number;
  to: number;
  words: string;
}
/** A drag on the ruler marked a range (frames, either order; `done` once let go); a handle moved an edge. */
export interface RangeMarking {
  mark: (a: number, b: number, done: boolean) => void;
  edge: (edge: "start" | "end", frame: number, done: boolean) => void;
}
export function TimelinePanel({
  frames,
  fps,
  playhead,
  seek,
  zoom,
  setZoom,
  tools,
  view,
  guides,
  end,
  follow,
  focus,
  crop,
  pinned,
  range,
  onRange,
  onBackground,
  children,
}: {
  frames: number;
  fps: number;
  /** The playhead's frame: a number, or a live value moved without rendering the panel (the studio's). */
  playhead: number | LiveValue<number>;
  seek: (frame: number) => void;
  zoom: number;
  setZoom: (z: number) => void;
  /** What the page can add or do at the playhead, at the row's left. */
  tools?: ReactNode;
  /** The page's own switches in the ⋯ View menu (Moments, Animation), above the timeline's (Snapping, Mark ranges, Fit): checkbox items. */
  view?: ReactNode;
  guides?: Guide[];
  end?: number;
  follow?: boolean;
  /** A span to zoom to with the rest dimmed: the scene gone into. */
  focus?: { from: number; to: number } | null;
  /** The only span held, in the composition's frames (a cut opened on its own): the clock reads from its start. */
  crop?: { from: number; to: number } | null;
  /** Rows that stay under the ruler while the rest scroll: the pictures. */
  pinned?: ReactNode;
  range?: RangeBand | null;
  onRange?: RangeMarking;
  /** A press on the rows that lands on nothing: what the page lets go of. Not called after a drag. */
  onBackground?: () => void;
  children: ReactNode;
}) {
  const set = (z: number) => setZoom(Math.min(MAX_ZOOM, Math.max(1, +z.toFixed(2))));
  const { snapping, setSnapping } = useStudioDnd();
  const [ranging, setRanging] = useState(false);
  // A comedian's show has the slider alone; ⌘ scroll and Fit are there too.
  const simpleShow = useSimpleShow();
    const background = useBackgroundPress(onBackground);
  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-2.5">
        {/* Tools, timecode, view: the tools give way (scrolling sideways) before the timecode does. */}
        <div className="flex min-w-0 flex-1 basis-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]">{tools}</div>
        <div className="tc flex shrink-0 items-baseline gap-1.5 whitespace-nowrap text-[12px] leading-none">
          {typeof playhead === "number" ? <span className="text-primary">{timecode(playhead - (crop?.from ?? 0), fps)}</span> : <PlayheadTimecode playhead={playhead} fps={fps} origin={crop?.from ?? 0} />}
          <span className="text-muted-foreground">/</span>
          <span className="text-muted-foreground">{timecode(crop ? crop.to - crop.from : frames, fps)}</span>
          {range && (
            <span className="ml-1.5 text-primary/80" title={`The range marked: ${timecode(range.from, fps)} to ${timecode(range.to, fps)}, ${range.to - range.from} frames. ⌫ cuts it, Esc lets it go, ⇧I and ⇧O go to its edges`}>
              range {range.words}
            </span>
          )}
        </div>
        <div className="flex min-w-max flex-1 basis-0 items-center justify-end gap-1">
          {/* The view switches fold into one menu: the page's own (Moments, Animation) above, then the timeline's. */}
          <DropdownMenu>
            <Tip label="View: what the timeline shows and how it behaves">
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs text-muted-foreground" aria-label="View">
                  <Ellipsis className="size-3.5" /> View
                </Button>
              </DropdownMenuTrigger>
            </Tip>
            <DropdownMenuContent align="end" className="min-w-56">
              {view}
              <DropdownMenuCheckboxItem className="text-xs" checked={snapping} onCheckedChange={setSnapping} title="Drags land on the playhead, edges, beats, actions and camera keys (hold ⌘ while dragging to go free)">
                <Magnet className="size-3.5" /> Snapping
                <DropdownMenuShortcut>
                  <Keys keys={keysOf("snapping")} />
                </DropdownMenuShortcut>
              </DropdownMenuCheckboxItem>
              {onRange && (
                <DropdownMenuCheckboxItem className="text-xs" checked={ranging} onCheckedChange={setRanging} title="A drag on the ruler marks a range instead of scrubbing (hold ⇧ to do the other)">
                  <RulerDimensionLine className="size-3.5" /> Mark ranges
                </DropdownMenuCheckboxItem>
              )}
              <DropdownMenuItem className="text-xs" disabled={zoom === 1} onSelect={() => set(1)}>
                <Maximize2 className="size-3.5" /> Fit the whole timeline
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {!simpleShow && (
            <Button size="icon-sm" variant="ghost" onClick={() => set(zoom / 1.4)} disabled={zoom <= 1} aria-label="Zoom out" title="Zoom out (⌘ scroll)">
              <Minus />
            </Button>
          )}
          <input type="range" min={1} max={MAX_ZOOM} step={0.1} value={zoom} onChange={(e) => set(Number(e.target.value))} aria-label="Zoom" className="h-1 w-24 cursor-pointer accent-[var(--primary)]" />
          {!simpleShow && (
            <Button size="icon-sm" variant="ghost" onClick={() => set(zoom * 1.4)} disabled={zoom >= MAX_ZOOM} aria-label="Zoom in" title="Zoom in (⌘ scroll)">
              <Plus />
            </Button>
          )}
        </div>
      </div>
      <Timeline frames={frames} fps={fps} zoom={zoom} gutter={GUTTER} playhead={playhead} seek={seek} onZoom={set} guides={guides} end={end} follow={follow} focus={focus} crop={crop} className="min-h-0 flex-1 overflow-y-auto bg-well/60" {...background}>
        <div className="sticky top-0 z-30 border-b bg-background">
          <RangeRuler fps={fps} onRange={onRange} ranging={ranging} />
          {pinned}
          {range && <RangeHead range={range} fps={fps} onRange={onRange} />}
        </div>
        {children}
        {range && <RangeBody range={range} />}
        <PlayheadSnap />
        <SnapGuide />
      </Timeline>
    </>
  );
}

/** The playhead's time on the tool row: the one part of it drawn again as the playhead moves. */
function PlayheadTimecode({ playhead, fps, origin }: { playhead: LiveValue<number>; fps: number; origin: number }) {
  return <span className="text-primary">{timecode(Math.max(0, useLiveSelect(playhead, (f) => f) - origin), fps)}</span>;
}

/** The playhead is a snap point: read as a press begins (a drag starts with one), not as it moves. */
function PlayheadSnap() {
  const { setPoints } = useStudioDnd();
  const playhead = usePlayheadSource();
  useEffect(() => {
    const put = () => setPoints("playhead", [playhead.get()]);
    put();
    document.addEventListener("pointerdown", put, true);
    return () => {
      document.removeEventListener("pointerdown", put, true);
      setPoints("playhead", null);
    };
  }, [playhead, setPoints]);
  return null;
}

/**
 * A press on the timeline that lands on nothing of its own: the page lets go of what it had picked, so there is
 * a way back to the composition itself from anywhere in the cut. Anything that can be clicked is left alone, and
 * so is a drag — scrubbing, marking a range or moving a clip keeps the pick — and the ruler, which moves the playhead
 * to where what's picked is then split or trimmed.
 */
const CLICKABLE = 'button,a,input,select,textarea,summary,label,[role="button"],[role="radio"],[role="menuitem"],[role="slider"],[draggable="true"],[data-ruler]';
const SLOP = 4;

function useBackgroundPress(onBackground: (() => void) | undefined) {
  const from = useRef<{ x: number; y: number } | null>(null);
  if (!onBackground) return {};
  return {
    onPointerDown: (e: React.PointerEvent) => {
      from.current = e.target instanceof Element && e.target.closest(CLICKABLE) ? null : { x: e.clientX, y: e.clientY };
    },
    onPointerUp: (e: React.PointerEvent) => {
      const start = from.current;
      from.current = null;
      if (!start || Math.abs(e.clientX - start.x) > SLOP || Math.abs(e.clientY - start.y) > SLOP) return;
      if (e.target instanceof Element && e.target.closest(CLICKABLE)) return;
      onBackground();
    },
  };
}

/**
 * The ruler: a drag on it marks a range while ranging is on, or with ⇧ held while it's off (⇧ held
 * while it's on scrubs), its edges snapping as a dragged edge does (⌘ held goes free).
 */
function RangeRuler({ fps, onRange, ranging }: { fps: number; onRange?: RangeMarking; ranging: boolean }) {
  const a = useAxis();
  const { snapFrame, showGuide } = useStudioDnd();
  const last = useRef<[number, number] | null>(null);
  // The frames the monitor was sent to as the drag went, following its moving end: not points that end snaps to.
  const shown = useRef<number[]>([]);
  return (
    <Ruler
      label={
        <div className="legend flex h-full items-center px-3" title={onRange ? `${ranging ? "Drag" : "⇧ drag"} on the ruler to mark a range, or mark it with I and O at the playhead` : undefined}>
          {fps} fps
        </div>
      }
      canMark={(e) => ranging !== e.shiftKey}
      onMark={
        onRange &&
        ((from, to, e) => {
          const free = e.metaKey || e.ctrlKey;
          // The press seeked the playhead to where it started: it isn't a point that start snaps to.
          const a0 = snapFrame(from, a.pxPerFrame, [from], free);
          const b0 = snapFrame(to, a.pxPerFrame, shown.current, free);
          shown.current.push(b0);
          last.current = [a0, b0];
          onRange.mark(a0, b0, false);
        })
      }
      onMarkEnd={() => {
        showGuide(null);
        if (last.current) onRange?.mark(...last.current, true);
        last.current = null;
        shown.current = [];
      }}
    />
  );
}

const BAND = "border-x border-primary/70 bg-primary/10";

/** The range over the ruler and the pinned rows, a handle at each edge on the ruler; only the handles take the pointer. */
function RangeHead({ range, fps, onRange }: { range: RangeBand; fps: number; onRange?: RangeMarking }) {
  const a = useAxis();
  const { snapFrame, showGuide } = useStudioDnd();
  // `shown`: the frames the monitor was sent to as this drag went, the playhead following the edge; none is a point the edge snaps to.
  const drag = useRef<{ edge: "start" | "end"; left: number; at: number; shown: number[] } | null>(null);
  const handle = (edge: "start" | "end") => ({
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if (!onRange) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      // The plot's left edge, from the band's: it starts at its in frame.
      const band = e.currentTarget.parentElement!.getBoundingClientRect().left;
      drag.current = { edge, left: band - a.x(range.from), at: edge === "start" ? range.from : range.to, shown: [] };
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      const d = drag.current;
      if (!d || !onRange) return;
      d.at = snapFrame(a.frameAt(e.clientX, d.left), a.pxPerFrame, [range.from, range.to, ...d.shown], e.metaKey || e.ctrlKey);
      d.shown.push(d.at);
      onRange.edge(d.edge, d.at, false);
    },
    onPointerUp: () => {
      const d = drag.current;
      drag.current = null;
      showGuide(null);
      if (d && onRange) onRange.edge(d.edge, d.at, true);
    },
    // From the keyboard: ← → a frame, ⇧ ten, through the same `edge` the drag ends with. The key is the grip's own, so the page's ← → don't also step the playhead.
    onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (!onRange || (e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      const from = edge === "start" ? range.from : range.to;
      onRange.edge(edge, from + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1), true);
    },
  });
  // The grip as a slider in seconds: the in runs from the start to just before the out, the out from just after the in to the axis's end.
  const slider = (edge: "start" | "end") => ({
    role: "slider" as const,
    tabIndex: 0,
    "aria-orientation": "horizontal" as const,
    "aria-valuemin": +((edge === "start" ? 0 : range.from + 1) / fps).toFixed(3),
    "aria-valuemax": +((edge === "start" ? range.to - 1 : a.frames) / fps).toFixed(3),
    "aria-valuenow": +((edge === "start" ? range.from : range.to) / fps).toFixed(3),
    "aria-valuetext": `${+((edge === "start" ? range.from : range.to) / fps).toFixed(2)} seconds`,
  });
  const w = a.x(range.to) - a.x(range.from);
  // Too narrow for both handles inside it, they sit outside its edges.
  const narrow = w < 24;
  return (
    <div className={cn("pointer-events-none absolute inset-y-0 z-[18]", BAND)} style={{ left: a.gutter + a.x(range.from), width: Math.max(1, w) }}>
      {onRange && (
        <>
          <div {...handle("start")} {...slider("start")} aria-label="The range's in" title={`In: frame ${range.from} (drag to move, ← → a frame, ⇧ ten; I marks it at the playhead)`} className={cn(GRIP, narrow ? "right-full rounded-l-sm" : "left-0 -ml-px rounded-r-sm")}>
            <span className="h-2.5 w-px bg-primary-foreground/70" />
          </div>
          <div {...handle("end")} {...slider("end")} aria-label="The range's out" title={`Out: frame ${range.to} (drag to move, ← → a frame, ⇧ ten; O marks it at the playhead)`} className={cn(GRIP, narrow ? "left-full rounded-r-sm" : "right-0 -mr-px rounded-l-sm")}>
            <span className="h-2.5 w-px bg-primary-foreground/70" />
          </div>
        </>
      )}
    </div>
  );
}
const GRIP = "pointer-events-auto absolute top-0 grid h-[26px] w-2.5 cursor-ew-resize touch-none place-items-center bg-primary shadow-sm transition-[filter] hover:brightness-110 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1";

/** The range through the rows under the ruler: a tint and its edges, never in the way of a click. */
function RangeBody({ range }: { range: RangeBand }) {
  const a = useAxis();
  return <div aria-hidden className={cn("pointer-events-none absolute inset-y-0 z-[13]", BAND)} style={{ left: a.gutter + a.x(range.from), width: Math.max(1, a.x(range.to) - a.x(range.from)) }} />;
}
