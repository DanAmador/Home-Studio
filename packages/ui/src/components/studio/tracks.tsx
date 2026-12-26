import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { arrowFocus } from "./arrow-focus";
import { useDndMonitor, useDraggable } from "@dnd-kit/core";
import { horizontalListSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Link2, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { inSpan, Row, useAxis, useViewSpan } from "../recipe-editor/timeline";
import { kindLook, packRows } from "./kinds";
import { splitCueKey } from "./selection";
import { ItemMenu, type MenuItem } from "./studio-toolbar";
import { useDraggingId, useSnapPoints, useStudioDnd, type DragData } from "./timeline-dnd";
import { usePoster } from "@/lib/poster";
import type { SceneTransition, SetSceneJoint } from "@homestudio/contract/api";
import { BlendSlope } from "./blend-slope";

/**
 * The studio's timeline rows. Whatever is open, its timeline is the same few kinds of row: text and
 * effects on top (cues, or a take's marks), packed into as few rows as don't overlap; then the
 * pictures (a composition's scenes, or the take's clip); then what the data track says happened.
 */

/** The studio's label column, as wide on every page. */
export const GUTTER = 148;

/** A cue or a mark on the timeline, in frames of the axis. */
export interface TrackCue {
  key: string;
  kind: string;
  label: string;
  from: number;
  to: number;
  /** A small tag after its words: the format it has its own box in. */
  badge?: string;
  /** It can't be moved here (a mark pinned to an event follows the event). */
  locked?: boolean;
  /** Held to a word of the voice (HomeStudio#106): the word, and whether it's off where it says (`off`). */
  anchored?: { words: string; off: boolean };
  /** Seconds it takes to blend from the track's previous value (`data-blend`); unsaid on an old cue, which draws no slope. */
  blend?: number;
}

/** A picture on the timeline: a scene of a composition, or a take's clip. */
export interface TrackClip {
  key: string;
  label: string;
  from: number;
  to: number;
  /** A still to tile along it, or a clip whose first frame shows. */
  picture?: { kind: "image" | "video"; src: string };
  /** Over its bottom edge: where it came from, its footage's state. */
  tags?: ReactNode;
  /** Its footage isn't there. */
  missing?: boolean;
  /** Frames of footage before its start a head drag can let out, and past its end a tail drag can (HomeStudio#102); unsaid, no limit. */
  room?: { before?: number; after?: number };
  /** Frames of the axis where the scenes it holds meet: a cut across it, as between two clips (a split shows there). */
  seams?: number[];
  /** How many other films or cases its scenes could play: a small count on it. */
  choices?: number;
  /** How it joins the clip before it (scenes-blend 396): its host's transition and blend in seconds, when it says one. */
  joint?: { transition?: SceneTransition; blend?: number };
}

/** A clip as made this render: `sig` says everything it's made of but its seams and choices, which are part of its signature too. */
export interface MadeClip {
  key: string;
  sig: string;
  seams?: number[];
  choices?: number;
  make: () => TrackClip;
}

/**
 * The clips as they were drawn last, kept: a clip whose signature is the same is the same object, so the
 * memoized row isn't drawn again for the callers' functions and sets being made anew each render, and the
 * array is the same one when every clip is, in the same places.
 */
export function clipKeeper(): (made: readonly MadeClip[]) => TrackClip[] {
  let last: { sigs: string[]; clips: TrackClip[] } = { sigs: [], clips: [] };
  return (made) => {
    const prev = new Map(last.clips.map((c, i) => [`${c.key}\n${last.sigs[i]}`, c] as const));
    const sigs = made.map((m) => JSON.stringify([m.sig, m.seams ?? null, m.choices ?? 0]));
    const clips = made.map((m, i) => prev.get(`${m.key}\n${sigs[i]}`) ?? m.make());
    if (clips.length === last.clips.length && clips.every((c, i) => c === last.clips[i])) return last.clips;
    last = { sigs, clips };
    return clips;
  };
}

/**
 * `fn` as one function that is the same every render and always calls the latest `fn`: what a memoized
 * row is given for a handler that reads the page's state, so the row isn't drawn again for it.
 */
export function useStable<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  latest.current = fn;
  return useCallback((...args: A) => latest.current(...args), []);
}

/**
 * Runs `release` once the edit `result` stands for has landed: at once when it isn't a promise or answers
 * null (`run`'s word for an edit that failed), else `wait` ms after it settles, by when the composition it
 * answered with has been drawn.
 */
export function whenLanded(result: unknown, release: () => void, wait = 600): void {
  if (!(result instanceof Promise)) return release();
  result.then(
    (r) => (r === null ? release() : void setTimeout(release, wait)),
    () => release(),
  );
}

/**
 * What a dragged edge or clip shows after it is let go, kept until the edit it asked for has landed (the
 * engine's answer takes half a second or more): it stays where it was dropped instead of snapping back
 * and then jumping forward. `hold(result)` is told what the edit handler answered: nothing, and `clear`
 * runs at once; a promise, and it runs when the thing shown has changed (`settledBy`), a moment after the
 * promise settles, or at once when it answers null (the edit failed: the edge goes back where it was).
 * `cancel()` is for a new drag begun meanwhile.
 */
export function useLanded(clear: () => void, settledBy: readonly unknown[]) {
  const token = useRef(0);
  const waiting = useRef(false);
  const latest = useRef(clear);
  latest.current = clear;
  const done = (id: number) => {
    if (token.current !== id) return;
    waiting.current = false;
    latest.current();
  };
  const hold = (result: unknown) => {
    const id = ++token.current;
    waiting.current = result instanceof Promise;
    whenLanded(result, () => done(id));
  };
  // The edit's answer came in and the thing shown is now what it was dropped as.
  useEffect(() => {
    if (waiting.current) done(token.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, settledBy);
  return { hold, cancel: () => void ++token.current };
}

/**
 * What a drag shows, how to set it, and what it was last set to: let go within a frame of its last move, the page hasn't drawn
 * that move yet, and what was drawn isn't where the hand let go.
 */
export function useDragged<T>(): readonly [T | null, (to: T | null) => void, { readonly current: T | null }] {
  const [shown, setShown] = useState<T | null>(null);
  const last = useRef<T | null>(null);
  const set = useStable((to: T | null) => {
    last.current = to;
    setShown(to);
  });
  return [shown, set, last];
}

export function TrackLabel({ icon: Icon, children, hint }: { icon: LucideIcon; children: ReactNode; hint?: string }) {
  return (
    <div className="flex h-full items-center gap-2 px-3 text-[12px] text-muted-foreground" title={hint}>
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </div>
  );
}

const ROW_H = 30;

/**
 * Cues in as few rows as don't overlap. A pick seeks to the cue's start; ⇧ or ⌘ click picks more.
 * Dragging one moves it, the picked ones with it (`onMove`), and with ⌥ held `onCopy` puts a copy
 * there instead; dragging either end changes its length, by whole frames. Drags snap (HomeStudio#102)
 * and say the row's edges as snap points. `onRetime` is told once, on letting go.
 */
export const CueRows = memo(function CueRows({
  cues,
  selected,
  picked,
  onPick,
  onRetime,
  onMove,
  onCopy,
  onBlend,
  menu,
  icon,
  title,
  empty,
}: {
  cues: TrackCue[];
  /** Its blend slope's edge let go at this many seconds. */
  onBlend?: (cue: TrackCue, seconds: number) => void | Promise<unknown>;
  selected: string | null;
  /** More picked besides `selected`: they move together. */
  picked?: ReadonlySet<string>;
  /** `more`: picked with ⇧ or ⌘, adding to the picked ones. */
  onPick: (cue: TrackCue, more?: boolean) => void;
  onRetime?: (cue: TrackCue, from: number, to: number) => void;
  /** Several picked cues moved together by this many frames. */
  onMove?: (cues: TrackCue[], by: number) => void;
  /** A copy of the cue starting on this frame. */
  onCopy?: (cue: TrackCue, from: number) => void;
  /** What a right-click on a cue offers. */
  menu?: (cue: TrackCue) => MenuItem[] | null;
  icon: LucideIcon;
  title: string;
  /** What the row says with nothing on it; unsaid, the row isn't drawn. */
  empty?: ReactNode;
}) {
  const a = useAxis();
  const { dragDx } = useStudioDnd();
  const edges = useMemo(() => cues.flatMap((c) => [c.from, c.to]), [cues]);
  useSnapPoints(`cues:${title}`, edges);
  const isPicked = (key: string) => selected === key || !!picked?.has(key);
  // What moves together when a picked cue is dragged: every picked one that can; the same array for each of them, so one that isn't picked isn't told of it.
  const moveGroup = useMemo(() => (onMove ? cues.filter((x) => (selected === x.key || !!picked?.has(x.key)) && !x.locked) : null), [cues, selected, picked, onMove]);
  const moveKeys = useMemo(() => new Set(moveGroup?.map((c) => c.key)), [moveGroup]);
  const here = useMemo(() => new Set(cues.map((c) => c.key)), [cues]);
  // While a picked cue is dragged, the others picked go with it.
  const [live, setLive] = useState<{ dx: number; keys: Set<string> } | null>(null);
  useDndMonitor({
    onDragMove(e) {
      const d = e.active.data.current as (DragData & { cue?: TrackCue }) | undefined;
      if (d?.type !== "cue" || !d.cue || !here.has(d.cue.key)) return;
      const together = isPicked(d.cue.key) && !!moveGroup && moveGroup.length > 1;
      setLive(together ? { dx: dragDx(d, e.delta.x), keys: moveKeys } : null);
    },
    onDragEnd: () => setLive(null),
    onDragCancel: () => setLive(null),
  });
  const rows = useMemo(() => packRows(cues, (c) => ({ from: c.from, to: c.to })), [cues]);
  // Only the cues in view are drawn (a screen either side), and the ones picked or dragged wherever they are.
  const span = useViewSpan();
  const dragged = useDraggingId("cue");
  const shownRows = rows.map((row) => (span.to === Infinity ? row : row.filter((c) => inSpan(a, span, c.from, c.to) || selected === c.key || !!picked?.has(c.key) || dragged === `cue:${c.key}`)));
  // Nothing on it and nothing to say: the page folds it away instead (the composition studio's "+ Add" row).
  if (rows.length === 0 && empty === undefined) return null;
  if (rows.length === 0)
    return (
      <Row h={ROW_H} label={<TrackLabel icon={icon}>{title}</TrackLabel>}>
        <div className="flex h-full items-center px-3 text-[12px] text-muted-foreground">{empty}</div>
      </Row>
    );
  return (
    <>
      {shownRows.map((row, i) => (
        <Row key={i} h={ROW_H} label={i === 0 ? <TrackLabel icon={icon}>{title}</TrackLabel> : <span />} className={i < rows.length - 1 ? "border-b-0" : undefined}>
          {row.map((c) => (
            <CueBlock
              key={c.key}
              cue={c}
              on={isPicked(c.key)}
              group={isPicked(c.key) && moveGroup ? moveGroup : undefined}
              follow={live && live.keys.has(c.key) ? live.dx : 0}
              onPick={onPick}
              onRetime={onRetime}
              onMove={onMove}
              onCopy={onCopy}
              onBlend={onBlend}
              menu={menu}
              axisFrames={a.frames}
            />
          ))}
        </Row>
      ))}
    </>
  );
});

const CueBlock = memo(function CueBlock({
  cue,
  on,
  group: picked,
  follow,
  onPick,
  onRetime,
  onMove,
  onCopy,
  onBlend,
  menu,
  axisFrames,
}: {
  cue: TrackCue;
  onBlend?: (cue: TrackCue, seconds: number) => void | Promise<unknown>;
  on: boolean;
  /** What moves when it's dragged, if it's picked with others: every picked one. Unsaid, it alone. */
  group?: TrackCue[];
  /** How far another picked cue being dragged has taken it, in pixels. */
  follow: number;
  onPick: (c: TrackCue, more?: boolean) => void;
  /** Told once its edge or its place is let go; an answer that's a promise keeps it there until it settles. */
  onRetime?: (cue: TrackCue, from: number, to: number) => void | Promise<unknown>;
  /** The picked cues (`group`) moved by this many frames. */
  onMove?: (cues: TrackCue[], by: number) => void;
  onCopy?: (cue: TrackCue, from: number) => void;
  /** Made when it's right-clicked, not before. */
  menu?: (cue: TrackCue) => MenuItem[] | null;
  axisFrames: number;
}) {
  const a = useAxis();
  const { copying, justDragged, snapFrame, showGuide } = useStudioDnd();
  const alone = useMemo(() => [cue], [cue]);
  const group = picked ?? alone;
  const look = kindLook(cue.kind);
  const Icon = look.icon;
  const edge = useRef<{ x: number; mode: "start" | "end" } | null>(null);
  const [live, setLive, dragged] = useDragged<{ from: number; to: number }>();
  const landed = useLanded(() => setLive(null), [cue.from, cue.to]);
  const movable = !!onRetime && !cue.locked;
  const len = cue.to - cue.from;
  // Moving the whole cue is a drag (dnd-kit): along the axis, by whole frames.
  const { setNodeRef, listeners, attributes, transform, isDragging } = useDraggable({
    id: `cue:${cue.key}`,
    disabled: !movable,
    data: {
      type: "cue",
      axis: "x",
      snapPx: a.pxPerFrame,
      edges: group.flatMap((c) => [c.from, c.to]),
      cue,
      mention: { kind: "cue", ...splitCueKey(cue.key) },
      onEnd: ({ dx, copy }) => {
        const by = Math.round(dx / Math.max(0.0001, a.pxPerFrame));
        const f = Math.max(0, Math.min(axisFrames - len, cue.from + by));
        if (f === cue.from) return;
        if (copy && onCopy) onCopy(cue, f);
        else if (group.length > 1 && onMove) onMove(group, Math.max(by, -Math.min(...group.map((c) => c.from))));
        else void onRetime?.(cue, f, f + len);
      },
    } satisfies DragData & { cue: TrackCue },
  });
  // Its ends change its length: a plain pointer drag on each edge.
  const down = (mode: "start" | "end") => (e: React.PointerEvent<HTMLElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    landed.cancel();
    edge.current = { x: e.clientX, mode };
  };
  const move = (e: React.PointerEvent<HTMLElement>) => {
    const d = edge.current;
    if (!d) return;
    const by = (e.clientX - d.x) / Math.max(0.0001, a.pxPerFrame);
    // The edge lands on a snap point within reach (⌘ held: free).
    if (d.mode === "start") setLive({ from: Math.max(0, Math.min(cue.to - 1, snapFrame(cue.from + by, a.pxPerFrame, [cue.from, cue.to], e.metaKey))), to: cue.to });
    else setLive({ from: cue.from, to: Math.max(cue.from + 1, Math.min(a.frames, snapFrame(cue.to + by, a.pxPerFrame, [cue.from, cue.to], e.metaKey))) });
  };
  const up = (e: React.PointerEvent<HTMLElement>) => {
    e.stopPropagation();
    edge.current = null;
    showGuide(null);
    // Where it was let go stays until the edit has come back.
    const to = dragged.current;
    landed.hold(to && (to.from !== cue.from || to.to !== cue.to) ? onRetime?.(cue, to.from, to.to) : undefined);
  };

  const from = live?.from ?? cue.from;
  const to = live?.to ?? cue.to;
  const left = a.x(from);
  const width = Math.max(10, a.x(to) - left);
  const dx = transform?.x ?? follow;
  const seconds = (frame: number) => +(frame / a.fps).toFixed(2);
  // Each end beside the chip, not inside it (a control may hold no other): dragged, or moved by ← → a frame, ⇧ ten.
  const end = (mode: "start" | "end") => {
    const [now, min, max] = mode === "start" ? [from, 0, cue.to - 1] : [to, cue.from + 1, a.frames];
    return (
      <span
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={`Move where ${cue.label || look.label} ${mode === "start" ? "starts" : "ends"} (drag, or ← → a frame, ⇧ ten)`}
        aria-valuemin={seconds(min)}
        aria-valuemax={seconds(max)}
        aria-valuenow={seconds(now)}
        aria-valuetext={`${seconds(now)} seconds`}
        data-cue-edge={mode}
        onPointerDown={down(mode)}
        onPointerMove={move}
        onPointerUp={up}
        onKeyDown={(e) => {
          if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.metaKey || e.ctrlKey || e.altKey) return;
          e.stopPropagation();
          e.preventDefault();
          const next = Math.max(min, Math.min(max, now + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1)));
          if (next !== now) void onRetime?.(cue, mode === "start" ? next : cue.from, mode === "end" ? next : cue.to);
        }}
        className="absolute top-[3px] z-[11] h-6 w-1.5 cursor-ew-resize touch-none opacity-0 outline-none transition-opacity hover:bg-black/30 hover:opacity-100 focus-visible:bg-foreground focus-visible:opacity-100 peer-hover/cue:bg-black/20 peer-hover/cue:opacity-100"
        style={{ left: (mode === "start" ? left : left + width - 6) + dx }}
      />
    );
  };
  const at = cue.from + Math.round(dx / Math.max(0.0001, a.pxPerFrame));
  const asCopy = isDragging && copying && !!onCopy;
  return (
    <>
      {asCopy && <div className="pointer-events-none absolute top-[3px] h-6 rounded-[5px] border border-dashed border-foreground/50 opacity-60" style={{ left, width, background: look.color }} />}
      <ItemMenu items={menu && (() => menu(cue))}>
      <div
        ref={setNodeRef}
        {...attributes}
        {...listeners}
        role="button"
        tabIndex={0}
        aria-pressed={on}
        data-cue={cue.key}
        title={`${look.label}${cue.label ? `: ${cue.label}` : ""}${cue.anchored ? ` · held to ${cue.anchored.words}` : ""}${cue.locked ? " · follows its event" : ""}`}
        onPointerDown={(e) => {
          e.stopPropagation();
          listeners?.onPointerDown?.(e);
        }}
        onClick={(e) => !justDragged() && onPick(cue, e.shiftKey || e.metaKey || e.ctrlKey)}
        onKeyDown={(e) => {
          if (e.key === "Enter") return e.preventDefault(), onPick(cue);
          listeners?.onKeyDown?.(e);
        }}
        className={cn(
          "peer/cue absolute top-[3px] flex h-6 touch-none select-none items-center gap-1 overflow-hidden rounded-[5px] px-1.5 text-[12px] font-medium text-black/85 shadow-[inset_0_-1px_0_rgb(0_0_0/0.25)] outline-none transition-[filter,box-shadow]",
          movable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
          on ? "z-10 ring-2 ring-foreground ring-offset-1 ring-offset-background" : "hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring",
          isDragging && "z-20 shadow-[0_8px_20px_-6px_rgb(0_0_0/0.9)]",
        )}
        style={{ left, width, background: look.color, transform: dx ? `translateX(${dx}px)` : undefined }}
      >
        {cue.blend !== undefined && (
          <BlendSlope seconds={cue.blend} max={Math.max(0.1, len / a.fps)} pxPerSecond={a.pxPerFrame * a.fps} height={24} color="rgb(0 0 0 / 0.75)" title={`Blends in over ${cue.blend}s from the last one${onBlend ? "; drag its edge to change it" : ""}`} onCommit={onBlend && movable ? (v) => onBlend(cue, v) : undefined} />
        )}
        <Icon className="size-3 shrink-0 opacity-75" />
        {cue.anchored && <Link2 className={cn("size-3 shrink-0", cue.anchored.off ? "text-red-900" : "opacity-80")} aria-label={`held to ${cue.anchored.words}`} />}
        <span className="truncate">{cue.label || look.label}</span>
        {cue.badge && <span className="tc shrink-0 rounded border border-black/40 px-0.5 text-[12px]">{cue.badge}</span>}
        {asCopy && <span className="tc shrink-0 rounded-full bg-black/70 px-1 text-[12px] text-white">+ copy</span>}
      </div>
      </ItemMenu>
      {movable && !isDragging && end("start")}
      {movable && !isDragging && end("end")}
      {isDragging && (
        <span className="tc pointer-events-none absolute -top-0.5 z-30 -translate-x-1/2 rounded bg-background/90 px-1 text-[12px] shadow" style={{ left: left + dx }}>
          {(at / a.fps).toFixed(2)}s
        </span>
      )}
    </>
  );
});

/**
 * Pictures end to end: each block shows its still or its clip's first frame, its name, and its tags.
 * With `onReorder` they're sortable (dnd-kit): drag one sideways and the others make room; it drops
 * into the place it's over, the picked ones with it (⇧ or ⌘ click picks more). Its right edge trims
 * its end and, with `onRetrimHead`, its left edge its head (HomeStudio#102), each snapping to the
 * page's snap points; the row says its edges as snap points too.
 */
export const ClipRow = memo(function ClipRow({
  clips,
  selected,
  picked,
  onPick,
  onReorder,
  onRetrim,
  onRetrimHead,
  onMoveStart,
  onEnter,
  onJoint,
  menu,
  icon,
  title,
  h = 64,
}: {
  clips: TrackClip[];
  /** Its joint with the clip before it changed: right-click the seam for the transition, drag the slope's edge for its blend. Unsaid, the joints are only shown. */
  onJoint?: (clip: TrackClip, change: SetSceneJoint) => void | Promise<unknown>;
  selected: string | null;
  /** More picked besides `selected`, which move with it. */
  picked?: ReadonlySet<string>;
  /** `more`: picked with ⇧ or ⌘, adding to the picked ones. */
  onPick: (clip: TrackClip, more?: boolean) => void;
  onReorder?: (clip: TrackClip, to: number) => void;
  /**
   * Its end dragged: the frame it should end on now. These three may answer with a promise (the edit's):
   * the edge stays where it was let go until it settles, instead of snapping back for the engine's answer.
   */
  onRetrim?: (clip: TrackClip, to: number) => void | Promise<unknown>;
  /** Its start dragged: the frame of the axis its head should be at now (its footage trimmed or let out there). */
  onRetrimHead?: (clip: TrackClip, from: number) => void | Promise<unknown>;
  /** Its start dragged with ⌥ held: the frame it should start on, the one before it ending there (HomeStudio#73). */
  onMoveStart?: (clip: TrackClip, from: number) => void | Promise<unknown>;
  /** Double-clicked: go inside it, its timeline in view, the composition still the one open. */
  onEnter?: (clip: TrackClip) => void;
  /** What a right-click on a clip offers, `frame` being where it was right-clicked. */
  menu?: (clip: TrackClip, frame: number) => MenuItem[] | null;
  icon: LucideIcon;
  title: string;
  h?: number;
}) {
  // Kept between renders: the sortable context makes every clip draw again when its list is a new one.
  const ids = useMemo(() => clips.map((c) => `clip:${c.key}`), [clips]);
  const edges = useMemo(() => clips.flatMap((c) => [c.from, c.to]), [clips]);
  useSnapPoints(`clips:${title}`, edges);
  // Only the clips in view are drawn (a screen either side), and the ones picked or dragged wherever they are. The sortable
  // context keeps every id, so a clip's place among them is its place in the whole row.
  const a = useAxis();
  const span = useViewSpan();
  const dragged = useDraggingId("clip");
  const shown = clips.flatMap((c, i) => (span.to === Infinity || inSpan(a, span, c.from, c.to) || selected === c.key || !!picked?.has(c.key) || dragged === `clip:${c.key}` ? [{ c, i }] : []));
  return (
    <Row h={h} label={<TrackLabel icon={icon}>{title}</TrackLabel>}>
      <SortableContext id={`clips:${title}`} items={ids} strategy={horizontalListSortingStrategy} disabled={!onReorder}>
        {shown.map(({ c, i }) => (
          <SortableClip
            key={c.key}
            clip={c}
            index={i}
            h={h}
            on={selected === c.key || !!picked?.has(c.key)}
            also={!!picked && picked.size > 1 && picked.has(c.key)}
            onPick={onPick}
            onReorder={onReorder}
            onRetrim={onRetrim}
            onRetrimHead={onRetrimHead}
            onMoveStart={i > 0 ? onMoveStart : undefined}
            onEnter={onEnter}
            menu={menu}
          />
        ))}
      </SortableContext>
      <div className="pointer-events-none absolute inset-0 z-20">
        {shown.map(({ c, i }) => (i > 0 ? <JointMark key={c.key} clip={c} onJoint={onJoint} /> : null))}
      </div>
    </Row>
  );
});

const TRANSITIONS: [SceneTransition, string][] = [
  ["cut", "Cut"],
  ["crossfade", "Crossfade"],
  ["slide-left", "Slide left"],
  ["slide-right", "Slide right"],
  ["push", "Push"],
];

/** Where a scene meets the one before it: a slope as wide as its blend when it has a transition, and a seam to right-click for the five choices. */
function JointMark({ clip, onJoint }: { clip: TrackClip; onJoint?: (clip: TrackClip, change: SetSceneJoint) => void | Promise<unknown> }) {
  const a = useAxis();
  const t = clip.joint?.transition ?? "cut";
  const blend = clip.joint?.blend ?? 0.4;
  const x = a.x(clip.from);
  const items: MenuItem[] = TRANSITIONS.map(([id, label]) => ({
    id,
    label: id === t ? `${label} (now)` : label,
    // A non-cut with no blend said gets 0.4.
    run: () => void onJoint?.(clip, id !== "cut" && clip.joint?.blend === undefined ? { transition: id, blend: 0.4 } : { transition: id }),
  }));
  return (
    <>
      {t !== "cut" && (
        <BlendSlope
          seconds={blend}
          max={Math.max(0.1, (clip.to - clip.from) / a.fps)}
          pxPerSecond={a.pxPerFrame * a.fps}
          left={x}
          top={4}
          height={16}
          color="var(--primary)"
          title={`${TRANSITIONS.find(([id]) => id === t)?.[1]} over ${blend}s${onJoint ? "; drag its edge to change it" : ""}`}
          onCommit={onJoint && ((v) => onJoint(clip, { blend: v }))}
        />
      )}
      {onJoint && (
        <ItemMenu items={items}>
          <span
            data-joint={clip.key}
            title={`How it joins the scene before: ${TRANSITIONS.find(([id]) => id === t)?.[1]}. Right-click to change it`}
            className="pointer-events-auto absolute top-1 h-4 w-3 -translate-x-1/2 cursor-context-menu rounded-sm bg-foreground/0 hover:bg-foreground/40"
            style={{ left: x }}
          />
        </ItemMenu>
      )}
    </>
  );
}

const SortableClip = memo(function SortableClip({
  clip: c,
  index,
  h,
  on,
  also,
  onPick,
  onReorder,
  onRetrim,
  onRetrimHead,
  onMoveStart,
  onEnter,
  menu,
}: {
  clip: TrackClip;
  index: number;
  h: number;
  on: boolean;
  /** One of several picked. */
  also: boolean;
  onPick: (clip: TrackClip, more?: boolean) => void;
  onReorder?: (clip: TrackClip, to: number) => void;
  onRetrim?: (clip: TrackClip, to: number) => void | Promise<unknown>;
  onRetrimHead?: (clip: TrackClip, from: number) => void | Promise<unknown>;
  onMoveStart?: (clip: TrackClip, from: number) => void | Promise<unknown>;
  onEnter?: (clip: TrackClip) => void;
  menu?: (clip: TrackClip, frame: number) => MenuItem[] | null;
}) {
  const a = useAxis();
  const { justDragged, snapFrame, showGuide } = useStudioDnd();
  // Where it was last right-clicked, for the menu's "Split here".
  const [menuAt, setMenuAt] = useState(c.from);
  const trim = useRef<{ x0: number; mode: "head" | "tail"; move: boolean } | null>(null);
  const [edge, setEdge, dragged] = useDragged<{ from: number; to: number; move?: boolean }>();
  // Where an edge was let go stays until the edit has come back (its clip's ends, then, are the edge's).
  const landed = useLanded(() => setEdge(null), [c.from, c.to]);
  const { setNodeRef, listeners, attributes, transform, transition, isDragging } = useSortable({
    id: `clip:${c.key}`,
    disabled: !onReorder,
    data: { type: "clip", accepts: "clip", axis: "x", mention: { kind: "scene", slot: c.key }, onSort: (to: number) => to !== index && onReorder?.(c, to) } satisfies DragData & { accepts: string },
  });
  const from = edge?.from ?? c.from;
  const left = a.x(from);
  const width = Math.max(18, a.x(edge?.to ?? c.to) - left - 2);
  const before = c.room?.before ?? Infinity;
  const after = c.room?.after ?? Infinity;
  // An edge dragged by hand: the frame it's at, snapped (⌘ held: free), within the footage there is.
  const handle = (mode: "head" | "tail", done: ((clip: TrackClip, frame: number) => void | Promise<unknown>) | undefined) =>
    done && {
      onPointerDown: (e: React.PointerEvent<HTMLSpanElement>) => {
        e.stopPropagation();
        // ⌥ on its left edge moves where it starts instead of trimming its head: the scene before it ends there.
        const move = mode === "head" && e.altKey && !!onMoveStart;
        if (mode === "head" && !move && !onRetrimHead) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        landed.cancel();
        trim.current = { x0: e.clientX, mode, move };
      },
      onPointerMove: (e: React.PointerEvent<HTMLSpanElement>) => {
        const t = trim.current;
        if (!t) return;
        const by = (e.clientX - t.x0) / Math.max(0.0001, a.pxPerFrame);
        if (mode === "head" && t.move) setEdge({ from: Math.max(1, Math.min(c.to - 1, snapFrame(c.from + by, a.pxPerFrame, [c.from], e.metaKey))), to: c.to, move: true });
        else if (mode === "head") setEdge({ from: Math.max(c.from - before, Math.min(c.to - 1, snapFrame(c.from + by, a.pxPerFrame, [c.from, c.to], e.metaKey))), to: c.to });
        else setEdge({ from: c.from, to: Math.max(c.from + 1, Math.min(c.to + after, snapFrame(c.to + by, a.pxPerFrame, [c.from, c.to], e.metaKey))) });
      },
      onPointerUp: (e: React.PointerEvent<HTMLSpanElement>) => {
        e.stopPropagation();
        const done$ = dragged.current;
        trim.current = null;
        showGuide(null);
        if (!done$) return setEdge(null);
        let result: unknown;
        if (mode === "head" && done$.move && done$.from !== c.from) result = onMoveStart?.(c, done$.from);
        else if (mode === "head" && done$.from !== c.from) result = done(c, done$.from);
        if (mode === "tail" && done$.to !== c.to) result = done(c, done$.to);
        landed.hold(result);
      },
      onClick: (e: React.MouseEvent) => e.stopPropagation(),
      // From the keyboard: ← → a frame, ⇧ ten, within the same footage as the drag. The key is the separator's own: the clip button's keys and the page's ← → don't also see it.
      onKeyDown: (e: React.KeyboardEvent<HTMLSpanElement>) => {
        if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.metaKey || e.ctrlKey || e.altKey) return;
        e.stopPropagation();
        e.preventDefault();
        const by = (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1);
        if (mode === "head" && onRetrimHead) {
          const next = Math.max(headMin, Math.min(c.to - 1, c.from + by));
          if (next !== c.from) onRetrimHead(c, next);
        } else if (mode === "tail" && onRetrim) {
          const next = Math.max(c.from + 1, Math.min(tailMax, c.to + by));
          if (next !== c.to) onRetrim(c, next);
        }
      },
    };
  const head = handle("head", onRetrimHead ?? (onMoveStart ? () => undefined : undefined));
  const tail = handle("tail", onRetrim);
  // The separators as sliders in seconds: the head runs back as far as there is footage before it, the end out as far as there is after it.
  const headMin = Math.max(0, c.from - before);
  const tailMax = Math.max(c.to, Math.min(a.frames, c.to + after));
  const at = (frame: number) => +(frame / a.fps).toFixed(3);
  const headValues = { tabIndex: 0, "aria-valuemin": at(headMin), "aria-valuemax": at(c.to - 1), "aria-valuenow": at(c.from), "aria-valuetext": `${+(c.from / a.fps).toFixed(2)} seconds` };
  const tailValues = { tabIndex: 0, "aria-valuemin": at(c.from + 1), "aria-valuemax": at(tailMax), "aria-valuenow": at(c.to), "aria-valuetext": `${+(c.to / a.fps).toFixed(2)} seconds` };
  const lasts = edge ? ((edge.to - edge.from) / a.fps).toFixed(2) : null;
  return (
    <ItemMenu items={menu && (() => menu(c, menuAt))}>
    <button
      ref={setNodeRef}
      type="button"
      {...attributes}
      {...listeners}
      onContextMenu={(e) => setMenuAt(Math.max(c.from, Math.min(c.to, c.from + Math.round((e.clientX - e.currentTarget.getBoundingClientRect().left) / Math.max(0.0001, a.pxPerFrame)))))}
      onPointerDown={(e) => {
        e.stopPropagation();
        listeners?.onPointerDown?.(e);
      }}
      onClick={(e) => !justDragged() && onPick(c, e.shiftKey || e.metaKey || e.ctrlKey)}
      onDoubleClick={onEnter && (() => !justDragged() && onEnter(c))}
      onKeyDown={(e) => {
        // Enter picks the scene; on one already picked it goes inside (what a double-click does). ← → move to the next scene.
        if (e.key === "Enter") return e.preventDefault(), on && onEnter ? onEnter(c) : onPick(c);
        if (arrowFocus(e, Array.from(e.currentTarget.parentElement?.querySelectorAll<HTMLElement>(":scope > [data-clip]") ?? []))) return;
        listeners?.onKeyDown?.(e);
      }}
      aria-pressed={on}
      data-clip={c.key}
      title={onEnter ? `${c.label} · double-click, or Enter again, to go inside` : c.label}
      className={cn(
        "group/clip absolute top-1 touch-none overflow-hidden rounded-md border bg-card text-left outline-none transition-shadow",
        on ? "z-10 border-primary shadow-[0_0_0_1px_var(--primary),0_0_18px_-4px_var(--primary)]" : "border-white/10 hover:border-white/25 focus-visible:ring-2 focus-visible:ring-ring",
        also && "ring-2 ring-primary/50 ring-offset-1 ring-offset-background",
        c.missing && "border-dashed",
        onReorder && "cursor-grab active:cursor-grabbing",
        isDragging && "z-20 opacity-90 shadow-[0_12px_30px_-8px_rgb(0_0_0/0.9)]",
      )}
      style={{ left, width, height: h - 8, transform: CSS.Translate.toString(transform), transition }}
    >
      <Filmstrip picture={c.picture} missing={c.missing} />
      {/* Where the scenes it holds meet. */}
      {c.seams?.map((f) => <span key={f} data-seam aria-hidden className="pointer-events-none absolute inset-y-0 z-[1] w-[3px] -translate-x-1/2 bg-background shadow-[0_0_0_1px_rgb(255_255_255/0.45)]" style={{ left: a.x(f) - left }} />)}
      <span className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/85 to-transparent px-1.5 pb-1 pt-3">
        <span className="tc truncate text-[12px] text-white/95">{c.label}</span>
        {!!c.choices && (
          // One text node, no icon: on a long cut most blocks have one, and an icon is a dozen nodes each.
          <span data-choices className="tc shrink-0 rounded bg-white/20 px-1 text-[12px] text-white" title={`${c.choices} other ${c.choices === 1 ? "film or case" : "films or cases"} to choose from: pick ${c.seams?.length ? "one of its scenes" : "it"} and choose in its inspector`}>
            +{c.choices}
          </span>
        )}
        {c.tags}
      </span>
      {lasts && <span className="tc pointer-events-none absolute left-1/2 top-1 z-20 -translate-x-1/2 rounded bg-background/90 px-1 text-[12px] text-foreground shadow">{lasts}s</span>}
      {head && (
        <span
          role="separator"
          aria-orientation="vertical"
          aria-label={`Trim ${c.label}'s head (drag, or ← → a frame, ⇧ ten)`}
          {...(onRetrimHead ? headValues : {})}
          title={`${onRetrimHead ? "Drag to trim its head: picture and sound start later (or earlier) in its footage" : ""}${onMoveStart ? `${onRetrimHead ? ". " : ""}⌥ drag to move where it starts: the scene before it ends there, and let go on a word's edge it holds to that word` : ""}`}
          {...head}
          className="absolute inset-y-0 left-0 z-10 w-2 cursor-ew-resize bg-primary/0 outline-none transition-colors hover:bg-primary/60 focus-visible:bg-primary/60"
        />
      )}
      {tail && (
        <span
          role="separator"
          aria-orientation="vertical"
          aria-label={`Trim ${c.label}'s end (drag, or ← → a frame, ⇧ ten)`}
          {...tailValues}
          title="Drag to trim its end (← → a frame, ⇧ ten, when focused)"
          {...tail}
          className="absolute inset-y-0 right-0 z-10 w-2 cursor-ew-resize bg-primary/0 outline-none transition-colors hover:bg-primary/60 focus-visible:bg-primary/60"
        />
      )}
    </button>
    </ItemMenu>
  );
});

const Filmstrip = memo(function Filmstrip({ picture, missing }: { picture?: TrackClip["picture"]; missing?: boolean }) {
  if (missing || !picture)
    return <div className="absolute inset-0" style={{ background: "repeating-linear-gradient(-45deg, rgb(255 255 255 / 0.04) 0 6px, transparent 6px 12px)" }} />;
  if (picture.kind === "image")
    return <div className="absolute inset-0 bg-[length:auto_100%] bg-repeat-x opacity-90" style={{ backgroundImage: `url("${picture.src}")` }} />;
  return <ClipPoster src={picture.src} />;
});

/**
 * A clip's picture: the frame taken from it once (`usePoster`), not a video element for each clip, which would open the file
 * of every scene of a brought-in project as the page does. It's a video only where no frame could be taken from it.
 */
function ClipPoster({ src }: { src: string }) {
  const poster = usePoster(src);
  return (
    <div className="absolute inset-0 flex">
      {poster === null ? (
        <video src={`${src}#t=0.4`} preload="metadata" muted playsInline className="h-full w-auto shrink-0 object-cover opacity-90" />
      ) : poster ? (
        <img src={poster} alt="" draggable={false} className="h-full w-auto shrink-0 object-cover opacity-90" />
      ) : (
        <div className="h-full w-16 shrink-0 bg-white/[0.04]" />
      )}
      <div className="flex-1" style={{ background: "repeating-linear-gradient(90deg, rgb(255 255 255 / 0.05) 0 1px, transparent 1px 22px)" }} />
    </div>
  );
}

/** What the data track says happened, as ticks a pick seeks to. */
export function TickRow({ ticks, icon, title, onSeek }: { ticks: { frame: number; label: string; color?: string; minor?: boolean }[]; icon: LucideIcon; title: string; onSeek: (frame: number) => void }) {
  const a = useAxis();
  const span = useViewSpan();
  // What happened (beats, actions) is where a drag snaps to.
  useSnapPoints(`ticks:${title}`, ticks.map((t) => t.frame));
  // Only the ticks in view: a long take has thousands.
  const shown = span.to === Infinity ? ticks.map((t, i) => ({ t, i })) : ticks.flatMap((t, i) => (inSpan(a, span, t.frame, t.frame) ? [{ t, i }] : []));
  return (
    <Row h={24} label={<TrackLabel icon={icon}>{title}</TrackLabel>}>
      {shown.map(({ t, i }) => (
        <button aria-label={`${t.label}, frame ${t.frame}`}
          key={`${t.frame}-${i}`}
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onSeek(t.frame)}
          title={`${t.label} · f${t.frame}`}
          className="group/tick absolute inset-y-0 w-2.5 -translate-x-1/2 outline-none"
          style={{ left: a.x(t.frame) }}
        >
          <span className={cn("absolute left-1/2 top-1.5 bottom-1.5 w-[2px] -translate-x-1/2 rounded-full transition-transform group-hover/tick:scale-y-125", t.minor && "top-3 opacity-60")} style={{ background: t.color ?? "var(--muted-foreground)" }} />
        </button>
      ))}
    </Row>
  );
}
