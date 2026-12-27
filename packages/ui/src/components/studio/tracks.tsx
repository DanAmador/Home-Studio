import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Joints, type OnJoint } from "./joints";
import { arrowFocus } from "./arrow-focus";
import { useDndMonitor, useDraggable } from "@dnd-kit/core";
import { Link2, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { inSpan, Row, useAxis, useAxisSource, useScale, useViewSpan } from "../recipe-editor/timeline";
import { kindLook, packRows } from "./kinds";
import { splitCueKey } from "./selection";
import { ItemMenu, type MenuItem } from "./studio-toolbar";
import { EdgeLabel, EdgeLabelAt, edgeStyles, edgeZones, NARROW_PX, TINY_EDGE, TINY_PX, useEdgeDrag, type EdgeSays } from "./edge-drag";
import { type Carry, GLIDE, useCarried, useCarryNow, useDraggingId, useSnapPoints, useStudioDnd, type DragData } from "./timeline-dnd";
import { usePoster } from "@/lib/poster";
import type { SceneTransition } from "@homestudio/contract/api";
import { BlendSlope } from "./blend-slope";
import type { RowName } from "@homestudio/contract/rows";
import { RowSwitches } from "./row-switches";
import { useRowHeight } from "./row-height";

/**
 * The studio's timeline rows. Whatever is open, its timeline is the same few kinds of row: text and
 * effects on top (cues, or a take's marks), packed into as few rows as don't overlap; then the
 * pictures (a composition's scenes, or the take's clip); then what the data track says happened.
 */

/** The studio's label column, as wide on every page. */
export const GUTTER = 136;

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

/** Which edge of a clip is dragged: its head, its end, or (⌥ on the left one) where it starts. */
export type ClipEdge = "head" | "tail" | "start";
/** Draws the clips with `edge` of `clip` (as it was at the press) at `frame`; null puts them back. False: it can't be there. */
export type TryEdge = (clip: TrackClip, edge: ClipEdge, frame: number | null) => boolean;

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

/** A locked row's blocks take no pointer and no key; a hidden one's are dimmed. */
function RowBody({ locked, hidden, children }: { locked?: boolean; hidden?: boolean; children: ReactNode }) {
  return (
    <div inert={locked} className={locked || hidden ? cn("absolute inset-0", hidden ? "opacity-40" : "opacity-70") : "contents"}>
      {children}
    </div>
  );
}

export function TrackLabel({ icon: Icon, children, hint, switches }: { icon?: LucideIcon; children: ReactNode; hint?: string; switches?: ReactNode }) {
  return (
    <div className="flex h-full items-center gap-1 pl-3.5 pr-1.5 text-sm text-muted-foreground" title={hint}>
      {Icon && <Icon className="mr-1 size-3.5 shrink-0" />}
      <span className="truncate">{children}</span>
      {switches}
    </div>
  );
}

/** The lowest a row of cues is, and a cue's place in it. */
export const ROW_H = 30;
/** How high a clip is in a row of clips `h` high. One carried to a row of another height takes that row's (`useCarried`). */
export const clipHeight = (h: number) => h - 8;

/**
 * Cues in as few rows as don't overlap. A pick seeks to the cue's start; ⇧ or ⌘ click picks more.
 * Dragging one moves it, the picked ones with it (`onMove`), and with ⌥ held `onCopy` puts a copy
 * there instead; dragging either end changes its length, by whole frames. Drags snap (HomeStudio#102)
 * and say the row's edges as snap points. `onRetime` is told once, on letting go; `onPeek` which frame
 * a dragged end is at, as it goes, and null once it's over.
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
  onPeek,
  menu,
  icon,
  title,
  empty,
  row: name,
  locked,
  hidden,
}: {
  cues: TrackCue[];
  /** Which row this is, where it has a lock and an eye (`rows.ts`), and how they stand. */
  row?: RowName;
  locked?: boolean;
  hidden?: boolean;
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
  onPeek?: (frame: number | null) => void;
  /** What a right-click on a cue offers. */
  menu?: (cue: TrackCue) => MenuItem[] | null;
  icon?: LucideIcon;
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
  const h = useRowHeight(ROW_H, 1, rows.length || (empty === undefined ? 0 : 1));
  // Only the cues in view are drawn (a screen either side), and the ones picked or dragged wherever they are.
  const span = useViewSpan();
  const dragged = useDraggingId("cue");
  const carry = useCarryNow();
  const shownRows = rows.map((row) => (span.to === Infinity ? row : row.filter((c) => inSpan(a, span, c.from, c.to) || selected === c.key || !!picked?.has(c.key) || dragged === `cue:${c.key}` || !!carry?.clips.has(splitCueKey(c.key).slot))));
  // Nothing on it and nothing to say: the page leaves the row out.
  if (rows.length === 0 && empty === undefined) return null;
  if (rows.length === 0)
    return (
      <Row h={h} label={<TrackLabel icon={icon} switches={name && <RowSwitches row={name} />}>{title}</TrackLabel>}>
        <div className="flex h-full items-center px-3 text-xs text-muted-foreground">{empty}</div>
      </Row>
    );
  return (
    <>
      {shownRows.map((row, i) => (
        <Row key={i} h={h} label={i === 0 ? <TrackLabel icon={icon} switches={name && <RowSwitches row={name} />}>{title}</TrackLabel> : <span />} className={i < rows.length - 1 ? "border-b-0" : undefined}>
          <RowBody locked={locked} hidden={hidden}>
          {row.map((c) => (
            <CueBlock
              key={c.key}
              cue={c}
              on={isPicked(c.key)}
              group={isPicked(c.key) && moveGroup ? moveGroup : undefined}
              carry={carry?.clips.has(splitCueKey(c.key).slot) ? carry : null}
              glide={!!carry && (carry.room || carry.clips.size > 0)}
              follow={live && live.keys.has(c.key) ? live.dx : 0}
              onPick={onPick}
              onRetime={onRetime}
              onMove={onMove}
              onCopy={onCopy}
              onBlend={onBlend}
              onPeek={onPeek}
              menu={menu}
              axisFrames={a.frames}
              h={h - 6}
            />
          ))}
          </RowBody>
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
  carry,
  glide,
  onPick,
  onRetime,
  onMove,
  onCopy,
  onBlend,
  onPeek,
  menu,
  axisFrames,
  h,
}: {
  cue: TrackCue;
  onBlend?: (cue: TrackCue, seconds: number) => void | Promise<unknown>;
  on: boolean;
  /** What moves when it's dragged, if it's picked with others: every picked one. Unsaid, it alone. */
  group?: TrackCue[];
  /** How far another picked cue being dragged has taken it, in pixels. */
  follow: number;
  /** Its clip is held: it goes along. */
  carry: Carry | null;
  /** A clip is held: this one glides to make room. */
  glide: boolean;
  onPick: (c: TrackCue, more?: boolean) => void;
  /** Told once its edge or its place is let go; an answer that's a promise keeps it there until it settles. */
  onRetime?: (cue: TrackCue, from: number, to: number) => void | Promise<unknown>;
  /** The picked cues (`group`) moved by this many frames. */
  onMove?: (cues: TrackCue[], by: number) => void;
  onCopy?: (cue: TrackCue, from: number) => void;
  onPeek?: (frame: number | null) => void;
  /** Made when it's right-clicked, not before. */
  menu?: (cue: TrackCue) => MenuItem[] | null;
  axisFrames: number;
  /** Its own height. */
  h: number;
}) {
  const scale = useScale();
  const a = useAxis();
  const { copying, justDragged } = useStudioDnd();
  const takeEdge = useEdgeDrag();
  const alone = useMemo(() => [cue], [cue]);
  const group = picked ?? alone;
  const look = kindLook(cue.kind);
  const Icon = look.icon;
  const [live, setLive] = useState<{ from: number; to: number; says: EdgeSays | null } | null>(null);
  const landed = useLanded(() => setLive(null), [cue.from, cue.to]);
  const movable = !!onRetime && !cue.locked;
  const len = cue.to - cue.from;
  // Moving the whole cue is a drag (dnd-kit): along the axis, by whole frames.
  const { setNodeRef, node, listeners, attributes, transform, isDragging } = useDraggable({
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
  useCarried(carry, node);
  // Its ends change its length: each dragged by hand (`edge-drag.tsx`), the picture at its first frame or its last.
  const down = (mode: "start" | "end") => (e: React.PointerEvent<HTMLElement>) => {
    landed.cancel();
    const to = (f: number) => (mode === "start" ? { from: f, to: cue.to } : { from: cue.from, to: f });
    const back = () => {
      setLive(null);
      onPeek?.(null);
    };
    takeEdge(e, {
      at: mode === "start" ? cue.from : cue.to,
      min: mode === "start" ? 0 : cue.from + 1,
      max: mode === "start" ? cue.to - 1 : a.frames,
      own: [cue.from, cue.to],
      pxPerFrame: a.pxPerFrame,
      onMove: (f) => {
        const now = to(f);
        setLive({ ...now, says: { frames: now.to - now.from, change: now.to - now.from - len } });
        onPeek?.(mode === "start" ? f : f - 1);
        return true;
      },
      onEnd: (f) => {
        if (f === null) return back();
        // Where it was let go stays until the edit has come back.
        setLive({ ...to(f), says: null });
        landed.hold(onRetime?.(cue, to(f).from, to(f).to));
        onPeek?.(null);
      },
      onCancel: back,
    });
  };

  const from = live?.from ?? cue.from;
  const to = live?.to ?? cue.to;
  const left = a.x(from);
  const width = Math.max(10, a.x(to) - left);
  const dx = transform?.x ?? follow;
  const seconds = (frame: number) => +(frame / a.fps).toFixed(2);
  const zones = edgeZones(width, h);
  const place = { left: scale.at(from), width: scale.wide(from, to, 0, 10) };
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
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.metaKey || e.ctrlKey || e.altKey) return;
          e.stopPropagation();
          e.preventDefault();
          const next = Math.max(min, Math.min(max, now + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1)));
          if (next !== now) void onRetime?.(cue, mode === "start" ? next : cue.from, mode === "end" ? next : cue.to);
        }}
        // Seen while its chip is pointed at. Not `peer-hover`, which has the browser style every later sibling of anything pointed at: each clip of a long row.
        className="absolute z-[11] cursor-ew-resize touch-none opacity-0 outline-none transition-opacity hover:bg-black/30 hover:opacity-100 focus-visible:bg-foreground focus-visible:opacity-100 [[data-cue]:hover~&]:bg-black/20 [[data-cue]:hover~&]:opacity-100"
        style={{ ...zones[mode], left: mode === "start" ? `calc(${place.left} + ${dx + zones.start.left}px)` : `calc(${place.left} + ${place.width} + ${dx + zones.end.left - width}px)`, top: 3 + zones[mode].top }}
      />
    );
  };
  const at = cue.from + Math.round(dx / Math.max(0.0001, a.pxPerFrame));
  const asCopy = isDragging && copying && !!onCopy;
  return (
    <>
      {asCopy && <div className="pointer-events-none absolute top-[3px] rounded-[5px] border border-dashed border-foreground/50 opacity-60" style={{ ...place, height: h, background: look.color }} />}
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
          "absolute top-[3px] flex touch-none select-none items-center gap-1 overflow-hidden rounded-[5px] px-1.5 text-[12px] font-medium text-black/85 shadow-[inset_0_-1px_0_rgb(0_0_0/0.25)] outline-none transition-[filter,box-shadow]",
          movable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
          on ? "z-10 ring-2 ring-primary ring-offset-1 ring-offset-background" : "hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring",
          isDragging && "z-20 shadow-[0_8px_20px_-6px_rgb(0_0_0/0.9)]",
          glide && !carry && GLIDE,
          carry && "z-[18] opacity-85",
        )}
        style={{ ...place, height: h, background: look.color, transform: dx ? `translateX(${dx}px)` : undefined }}
      >
        {cue.blend !== undefined && (
          <BlendSlope seconds={cue.blend} max={Math.max(0.1, len / a.fps)} pxPerSecond={a.pxPerFrame * a.fps} height={h} color="rgb(0 0 0 / 0.75)" title={`Blends in over ${cue.blend}s from the last one${onBlend ? "; drag its edge to change it" : ""}`} onCommit={onBlend && movable ? (v) => onBlend(cue, v) : undefined} />
        )}
        <Icon className="size-3 shrink-0 opacity-75" />
        {cue.anchored && <Link2 className={cn("size-3 shrink-0", cue.anchored.off ? "text-red-900" : "opacity-80")} aria-label={`held to ${cue.anchored.words}`} />}
        <span className="truncate">{cue.label || look.label}</span>
        {cue.badge && <span className="tc shrink-0 rounded border border-black/40 px-0.5 text-[12px]">{cue.badge}</span>}
        {asCopy && <span className="tc shrink-0 rounded-full bg-black/70 px-1 text-[12px] text-white">+ copy</span>}
      </div>
      </ItemMenu>
      {movable && !isDragging && !carry && end("start")}
      {movable && !isDragging && !carry && end("end")}
      {live?.says && (
        <span className="pointer-events-none absolute" style={{ left }}>
          <EdgeLabel says={live.says} fps={a.fps} x={a.x(from === cue.from ? to : from)} left={left} plot={a.plotW} />
        </span>
      )}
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
 * With `movable` one is dragged sideways, the picked ones with it (⇧ or ⌘ click picks more), and dropped at the
 * line, the others making room: the page carries it (`useCarry`), the row draws it so. Its right edge trims
 * its end and, with `onRetrimHead`, its left edge its head (HomeStudio#102), each snapping to the
 * page's snap points; the row says its edges as snap points too. Clips `above` the main row lie anywhere along
 * theirs: none joins the one before it, each lands where it's seen, and a head trimmed moves its start.
 */
export const ClipRow = memo(function ClipRow({
  clips,
  selected,
  picked,
  onPick,
  movable,
  onRetrim,
  onRetrimHead,
  onMoveStart,
  onTry,
  onEnter,
  onJoint,
  menu,
  icon,
  title,
  above = false,
  h: least = 56,
  row,
  locked,
  hidden,
}: {
  /** Which row this is, where it has a lock and an eye (`rows.ts`), and how they stand. */
  row?: RowName;
  locked?: boolean;
  hidden?: boolean;
  clips: TrackClip[];
  /** The joints of clips with the ones before them changed (joints.tsx). Unsaid, the joints are only shown. */
  onJoint?: OnJoint;
  selected: string | null;
  /** More picked besides `selected`, which move with it. */
  picked?: ReadonlySet<string>;
  /** `more`: picked with ⇧ or ⌘, adding to the picked ones. */
  onPick: (clip: TrackClip, more?: boolean) => void;
  movable?: boolean;
  /**
   * Its end dragged: the frame it should end on now. These three may answer with a promise (the edit's):
   * the edge stays where it was let go until it settles, instead of snapping back for the engine's answer.
   */
  onRetrim?: (clip: TrackClip, to: number) => void | Promise<unknown>;
  /** Its start dragged: the frame of the axis its head should be at now (its footage trimmed or let out there). */
  onRetrimHead?: (clip: TrackClip, from: number) => void | Promise<unknown>;
  /** Its start dragged with ⌥ held: the frame it should start on, the one before it ending there (HomeStudio#73). */
  onMoveStart?: (clip: TrackClip, from: number) => void | Promise<unknown>;
  /** The row as it would be with a dragged edge there, drawn by the page as it goes. Unsaid, only the clip itself is drawn longer or shorter. */
  onTry?: TryEdge;
  /** Double-clicked: go inside it, its timeline in view, the composition still the one open. */
  onEnter?: (clip: TrackClip) => void;
  /** What a right-click on a clip offers, `frame` being where it was right-clicked. */
  menu?: (clip: TrackClip, frame: number) => MenuItem[] | null;
  icon?: LucideIcon;
  title: string;
  /** A row above the main one. */
  above?: boolean;
  /** The lowest it is, where the rows share the height over (row-height.tsx). */
  h?: number;
}) {
  const edges = useMemo(() => clips.flatMap((c) => [c.from, c.to]), [clips]);
  useSnapPoints(`clips:${title}`, edges);
  // Only the clips in view are drawn (a screen either side), and the ones picked or held wherever they are.
  const a = useAxis();
  const span = useViewSpan();
  const h = useRowHeight(least, above ? 1.5 : 2.5);
  const carry = useCarryNow();
  const moving = !!carry && (carry.room || carry.clips.size > 0);
  const shown = clips.flatMap((c, i) => (span.to === Infinity || inSpan(a, span, c.from, c.to) || selected === c.key || !!picked?.has(c.key) || !!carry?.clips.has(c.key) ? [{ c, i }] : []));
  // The same set while the same clips are drawn: a zoom draws no cut again.
  const shownKeys = shown.map(({ c }) => c.key).join("\n");
  const shownNow = useMemo(() => new Set(shownKeys.split("\n")), [shownKeys]);
  return (
    // Pointed at anywhere along its clips, the row shows each cut's mark (joints.tsx); a locked one has none to click.
    <Row h={h} plotClassName={locked ? undefined : "group/cuts"} label={<TrackLabel icon={icon} switches={row && <RowSwitches row={row} />}>{title}</TrackLabel>}>
      <RowBody locked={locked} hidden={hidden}>
        {shown.map(({ c, i }) => (
          <ClipBlock
            key={c.key}
            clip={c}
            carry={carry?.clips.has(c.key) ? carry : null}
            glide={moving}
            h={h}
            narrow={a.x(c.to) - a.x(c.from) - 4 < NARROW_PX}
            tiny={a.x(c.to) - a.x(c.from) - 4 < TINY_PX}
            on={selected === c.key || !!picked?.has(c.key)}
            also={!!picked && picked.size > 1 && picked.has(c.key)}
            onPick={onPick}
            movable={movable}
            onRetrim={onRetrim}
            onRetrimHead={onRetrimHead}
            onMoveStart={i > 0 ? onMoveStart : undefined}
            onTry={onTry}
            above={above}
            startRoom={clips[i - 1]?.room?.after}
            onEnter={onEnter}
            menu={menu}
          />
        ))}
      {carry && carry.line !== null && !above && <div data-landing aria-hidden className="pointer-events-none absolute inset-y-0 z-[19] w-[3px] rounded-full bg-foreground shadow-[0_0_0_1px_var(--background)]" style={{ left: a.x(carry.line) - 2.5 }} />}
      {!moving && !above && <Joints clips={clips} shown={shownNow} selected={selected} picked={picked} onJoint={onJoint} />}
      </RowBody>
    </Row>
  );
});

const ClipBlock = memo(function ClipBlock({
  clip: c,
  carry,
  glide,
  h,
  narrow,
  tiny,
  on,
  also,
  onPick,
  movable,
  onRetrim,
  onRetrimHead,
  onMoveStart,
  onTry,
  above,
  startRoom,
  onEnter,
  menu,
}: {
  clip: TrackClip;
  /** Held: it goes with the hand. */
  carry: Carry | null;
  /** Something is held: this one glides to make room. */
  glide: boolean;
  h: number;
  /** Too narrow for its edges to be grabbed all the way up (`edge-drag.tsx`). */
  narrow: boolean;
  /** Too narrow for its name: neither that nor its edges cost a zoom of a long show anything, and it steps aside without gliding. */
  tiny: boolean;
  on: boolean;
  /** One of several picked. */
  also: boolean;
  onPick: (clip: TrackClip, more?: boolean) => void;
  movable?: boolean;
  onRetrim?: (clip: TrackClip, to: number) => void | Promise<unknown>;
  onRetrimHead?: (clip: TrackClip, from: number) => void | Promise<unknown>;
  onMoveStart?: (clip: TrackClip, from: number) => void | Promise<unknown>;
  onTry?: TryEdge;
  above: boolean;
  /** Frames of footage the clip before it has left: how far its start can move on. */
  startRoom?: number;
  onEnter?: (clip: TrackClip) => void;
  menu?: (clip: TrackClip, frame: number) => MenuItem[] | null;
}) {
  const scale = useScale();
  const axis$ = useAxisSource();
  const { justDragged } = useStudioDnd();
  const takeEdge = useEdgeDrag();
  // Where it was last right-clicked, for the menu's "Split here": a ref, as the menu is made in that same event.
  const menuAt = useRef(c.from);
  // The edge being dragged: what its label says, and its own ends where nobody draws the row as it goes (`onTry`).
  const [edge, setEdge] = useState<{ end: ClipEdge; from: number; to: number; says: EdgeSays | null } | null>(null);
  // Where an edge was let go stays until the edit has come back (its clip's ends, then, are the edge's).
  const landed = useLanded(() => setEdge(null), [c.from, c.to]);
  const { setNodeRef, node, listeners, attributes, isDragging } = useDraggable({
    id: `clip:${c.key}`,
    disabled: !movable,
    data: { type: "clip", axis: "x", mention: { kind: "scene", slot: c.key } } satisfies DragData,
  });
  useCarried(carry, node, true);
  const from = (onTry ? null : edge?.from) ?? c.from;
  const to = (onTry ? null : edge?.to) ?? c.to;
  const zones = edgeStyles(narrow, h - 10);
  const before = c.room?.before ?? Infinity;
  const after = c.room?.after ?? Infinity;
  // An edge taken hold of: the frame it's at, snapped (⌘ held: free), within the footage there is.
  const take = (end: ClipEdge, e: React.PointerEvent<HTMLElement>) => {
    landed.cancel();
    // As it was at the press: what's drawn as it goes is already trimmed.
    const was = c;
    const done = { head: onRetrimHead, tail: onRetrim, start: onMoveStart }[end];
    const ends = (f: number) => (end === "tail" ? { from: was.from, to: f } : { from: f, to: was.to });
    const back = () => {
      setEdge(null);
      onTry?.(was, end, null);
    };
    takeEdge(e, {
      at: end === "tail" ? was.to : was.from,
      min: { head: was.from - before, tail: was.from + 1, start: 1 }[end],
      max: { head: was.to - 1, tail: was.to + after, start: Math.min(was.to - 1, was.from + (startRoom ?? Infinity)) }[end],
      own: end === "start" ? [was.from] : [was.from, was.to],
      pxPerFrame: axis$.get().pxPerFrame,
      // Its head trimmed, a clip of the main row stays where it starts and what follows closes up: that's where the line is.
      guide: end === "head" && onTry && !above ? was.from : undefined,
      onMove: (f, past) => {
        if (onTry && !onTry(was, end, f)) return false;
        const now = ends(f);
        const stopped = (end === "tail" && past === "max") || (end === "start" && past === "max" && f === was.from + startRoom!) ? "end of file" : end === "head" && past === "min" ? "start of file" : null;
        const frames = now.to - now.from;
        setEdge({ end, ...now, says: end === "start" ? { frames: f, change: f - was.from, starts: true, stopped } : { frames, change: frames - (was.to - was.from), stopped } });
        return true;
      },
      onEnd: (f) => {
        if (f === null) return back();
        const result = done?.(was, f);
        // The page has drawn the edit by now, or said why not: nothing here to keep.
        if (onTry) return back();
        setEdge({ end, ...ends(f), says: null });
        landed.hold(result);
      },
      onCancel: back,
    });
  };
  const handle = (mode: "head" | "tail") => ({
    onPointerDown: (e: React.PointerEvent<HTMLSpanElement>) => {
      // ⌥ on its left edge moves where it starts instead of trimming its head: the scene before it ends there.
      const end = mode === "head" && e.altKey && onMoveStart ? "start" : mode;
      if (end === "head" && !onRetrimHead) return e.stopPropagation();
      take(end, e);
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
  });
  const head = (onRetrimHead || onMoveStart) && handle("head");
  const tail = onRetrim && handle("tail");
  // The separators as sliders in seconds: the head runs back as far as there is footage before it, the end out as far as there is after it.
  const headMin = Math.max(0, c.from - before);
  const tailMax = after === Infinity ? Math.max(c.to, scale.frames) : c.to + after;
  const at = (frame: number) => +(frame / scale.fps).toFixed(3);
  const headValues = { tabIndex: 0, "aria-valuemin": at(headMin), "aria-valuemax": at(c.to - 1), "aria-valuenow": at(c.from), "aria-valuetext": `${+(c.from / scale.fps).toFixed(2)} seconds` };
  const tailValues = { tabIndex: 0, "aria-valuemin": at(c.from + 1), "aria-valuemax": at(tailMax), "aria-valuenow": at(c.to), "aria-valuetext": `${+(c.to / scale.fps).toFixed(2)} seconds` };
  return (
    <ItemMenu items={menu && (() => menu(c, menuAt.current))}>
    <button
      ref={setNodeRef}
      type="button"
      {...attributes}
      {...listeners}
      onContextMenu={(e) => {
        menuAt.current = Math.max(c.from, Math.min(c.to, c.from + Math.round((e.clientX - e.currentTarget.getBoundingClientRect().left) / Math.max(0.0001, axis$.get().pxPerFrame))));
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
        listeners?.onPointerDown?.(e);
      }}
      onClick={(e) => !justDragged() && onPick(c, e.shiftKey || e.metaKey || e.ctrlKey)}
      onDoubleClick={onEnter && (() => !justDragged() && onEnter(c))}
      onKeyDown={(e) => {
        // Held with the keyboard, the arrows and Enter are the drag's.
        if (isDragging) return;
        // Enter picks the scene; on one already picked it goes inside (what a double-click does). ← → move to the next scene.
        if (e.key === "Enter") return e.preventDefault(), on && onEnter ? onEnter(c) : onPick(c);
        if (arrowFocus(e, Array.from(e.currentTarget.parentElement?.querySelectorAll<HTMLElement>(":scope > [data-clip]") ?? []))) return;
        listeners?.onKeyDown?.(e);
      }}
      aria-pressed={on}
      aria-label={tiny ? c.label : undefined}
      data-clip={c.key}
      title={onEnter ? `${c.label} · double-click, or Enter again, to open` : c.label}
      className={cn(
        "group/clip absolute top-1 touch-none rounded-md border bg-card text-left outline-none",
        glide && !carry && !tiny ? GLIDE : "transition-shadow",
        on ? "z-10 border-primary shadow-[0_0_0_1px_var(--primary),0_0_18px_-4px_var(--primary)]" : "border-white/10 hover:border-white/25 focus-visible:ring-2 focus-visible:ring-ring",
        also && "ring-2 ring-primary/50 ring-offset-1 ring-offset-background",
        c.missing && "border-dashed",
        movable && "cursor-grab active:cursor-grabbing",
        // Under the label column, which it may be carried past.
        carry && "z-[18] opacity-85 ring-1 ring-foreground/80 shadow-[0_12px_30px_-8px_rgb(0_0_0/0.9)]",
        carry?.refused && "border-destructive ring-2 ring-destructive",
      )}
      style={{ left: scale.at(from), width: scale.wide(from, to, 2, 4), height: `var(--carried-h, ${clipHeight(h)}px)` }}
    >
      {/* Its corners are said again, not inherited: a part that inherits one style is styled anew, with all in it, whenever the clip moves. */}
      <span className="pointer-events-none absolute inset-0 overflow-hidden rounded-md">
      <Filmstrip picture={c.picture} missing={c.missing} />
      {/* Where the scenes it holds meet. */}
      {c.seams?.map((f) => <span key={f} data-seam aria-hidden className="pointer-events-none absolute inset-y-0 z-[1] w-[3px] -translate-x-1/2 bg-background shadow-[0_0_0_1px_rgb(255_255_255/0.45)]" style={{ left: `${+(((f - from) / Math.max(1, to - from)) * 100).toFixed(4)}%` }} />)}
      <span className={cn("absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/85 to-transparent px-1.5 pb-1 pt-3", tiny && "hidden")}>
        <span className="tc truncate text-[12px] text-white/95">{c.label}</span>
        {!!c.choices && (
          // One text node, no icon: on a long cut most blocks have one, and an icon is a dozen nodes each.
          <span data-choices className="tc shrink-0 rounded bg-white/20 px-1 text-[12px] text-white" title={`${c.choices} other ${c.choices === 1 ? "film or case" : "films or cases"} to choose from: pick ${c.seams?.length ? "one of its scenes" : "it"} and choose in its inspector`}>
            +{c.choices}
          </span>
        )}
        {c.tags}
      </span>
      </span>
      {edge?.says && <EdgeLabelAt says={edge.says} at={edge.end === "tail" ? to : from} from={from} />}
      {head && (
        <span
          role="separator"
          aria-orientation="vertical"
          aria-label={`Trim ${c.label}'s head (drag, or ← → a frame, ⇧ ten)`}
          {...(onRetrimHead ? headValues : {})}
          title={`${onRetrimHead ? "Drag to trim its head: picture and sound start later (or earlier) in its footage" : ""}${onMoveStart ? `${onRetrimHead ? ". " : ""}⌥ drag to move where it starts: the scene before it ends there` : ""}`}
          {...head}
          style={zones.start}
          className={cn("absolute z-[11] cursor-ew-resize outline-none transition-colors", tiny && !on && TINY_EDGE, on && !narrow ? "bg-primary hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring" : "bg-primary/0 hover:bg-primary/60 focus-visible:bg-primary/60")}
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
          style={zones.end}
          className={cn("absolute z-[11] cursor-ew-resize outline-none transition-colors", tiny && !on && TINY_EDGE, on && !narrow ? "bg-primary hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring" : "bg-primary/0 hover:bg-primary/60 focus-visible:bg-primary/60")}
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
  const scale = useScale();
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
          style={{ left: scale.at(t.frame) }}
        >
          <span className={cn("absolute left-1/2 top-1.5 bottom-1.5 w-[2px] -translate-x-1/2 rounded-full transition-transform group-hover/tick:scale-y-125", t.minor && "top-3 opacity-60")} style={{ background: t.color ?? "var(--muted-foreground)" }} />
        </button>
      ))}
    </Row>
  );
}
