import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  DndContext,
  DragOverlay,
  useDndMonitor,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  type Modifier,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import type { Mention } from "@homestudio/contract/api";
import type { LiveValue } from "@/lib/live-value";
import { isTyping } from "../recipe-editor/controls";
import { type Axis, useAxis, useAxisSource } from "../recipe-editor/timeline";
import { pressed } from "./keys";
import type { NewMoment } from "./moments";
import { snapShift, type Snapped } from "./snap";
import type { Taken } from "./use-put-in";

/**
 * Drag and drop across the studio's page (dnd-kit): whatever is dragged says what it is and what to do
 * when it's let go, and whatever takes a drop says what it accepts. A drag on the timeline keeps to
 * the time axis and, when it says how wide a frame is, to whole frames; holding ⌥ while letting go
 * makes it a copy. One context holds the whole page, so a moment from the inspector's palette lands
 * on the timeline. A click that ends a drag isn't a pick.
 *
 * Snapping (HomeStudio#102): every row says where its edges are (`useSnapPoints`: the playhead, the
 * scenes' and cues' edges, beats and actions, camera keyframes, audio clips), and a drag that says
 * which frames it moves (`edges`) lands one of them on the nearest point within a few pixels, a line
 * showing where. `N` turns snapping off and on; ⌘ held while dragging lets go of it for that drag.
 * A drag of an edge by hand (a trim, edge-drag.tsx) asks `snapFrame` the same.
 *
 * A clip and a sound are carried (`useCarry`, editor-by-hand 832): the row says where they'd land, and everything held is
 * moved with the hand by its style (`useCarried`), so a move of the hand draws nothing else again.
 */

/** What a draggable carries (dnd-kit's `data`). */
export interface DragData {
  /** What it is, so only what accepts it is a target: "moment", "new-moment", "clip", "cue", "audio", "recording". */
  type: string;
  /** Keep to the time axis, in whole frames of this many pixels when given. */
  axis?: "x";
  snapPx?: number;
  /** The frames of the axis it moves (its edges), so a drag lands one of them on a snap point. */
  edges?: number[];
  /** Let go: how far it went, in pixels (snapped), and whether ⌥ was held. */
  onEnd?: (end: { dx: number; copy: boolean }) => void;
  /** What Claude's drawer makes of it when it's let go there (HomeStudio#188): the thing dragged, named as a mention is. */
  mention?: Mention;
  /** Something a palette drops in, and how it looks while it's carried. */
  newMoment?: NewMoment;
  overlay?: ReactNode;
  /** Recordings from Media, in the order they go in, and what has to be done first: false when it couldn't be. */
  recordings?: readonly Taken[];
  ready?: () => Promise<boolean>;
}

/** What a drop target carries. */
export interface DropData {
  accepts: string;
  /** A palette's moment let go over it, at this pointer x. */
  onDropNew?: (item: NewMoment, clientX: number) => void;
  /** Anything else of the kind it accepts let go over it, at this pointer x, having moved `dx` pixels (snapped): an audio clip onto a track, a library's file. */
  onDrop?: (data: DragData, clientX: number, dx: number) => void;
}

const toFrames = (dx: number, px: number | undefined) => (px && px > 0 ? Math.round(dx / px) * px : dx);

/** What Claude's drawer accepts (`DropData.accepts`): anything dragged that carries a `mention`, wherever its own kind is let go. */
export const MENTION_DROP = "mention";

// Only what accepts the dragged kind is a target, by the pointer. A clip has none: its row says where it lands (`useCarry`).
// A drag that carries a mention is Claude's drawer's too, when the pointer is over it, which beats moving it.
export const collide: CollisionDetection = (args) => {
  const data = args.active.data.current as DragData | undefined;
  if (data?.mention) {
    const drawer = pointerWithin({ ...args, droppableContainers: args.droppableContainers.filter((c) => (c.data.current as DropData | undefined)?.accepts === MENTION_DROP) });
    if (drawer.length) return drawer;
  }
  const type = data?.type;
  const droppableContainers = args.droppableContainers.filter((c) => (c.data.current as DropData | undefined)?.accepts === type);
  return pointerWithin({ ...args, droppableContainers });
};

// Made once, so DndContext is told the same configuration each render. Sensors made anew each render make the context
// every draggable, droppable and sortable of the page reads a new value, and all of them draw again with the page.
const POINTER_OPTIONS = { activationConstraint: { distance: 4 } };
// The droppables are measured as a drag begins and while it goes: nothing is dropped on them otherwise.
const MEASURING = { droppable: { strategy: MeasuringStrategy.WhileDragging } };
const AUTO_SCROLL = { threshold: { x: 0.12, y: 0 } };

/** How near a side of the timeline, in pixels, the hand makes it scroll, and how fast at the side itself, in pixels a second. */
const EDGE_ZONE = 90;
const EDGE_SPEED = 2600;

/**
 * How fast the timeline scrolls, in pixels a second (below 0 to the left), with the hand at `x` of a view `width` wide: faster
 * the nearer a side, and only toward one the hand has gone to since it `pressed`, so taking hold of a clip there scrolls nothing.
 */
export function edgeSpeed(x: number, width: number, pressed: number): number {
  const zone = Math.min(EDGE_ZONE, width / 4);
  const near = (off: number) => EDGE_SPEED * Math.min(1, Math.max(0, (zone - off) / zone)) ** 2;
  if (x === pressed || zone <= 0) return 0;
  return x > pressed ? near(width - x) : 0 - near(x);
}

/**
 * Which clip of the row the ones held land beyond, as `orderAfterMove` takes it: the last one the hand has gone past the middle
 * of, on its way from the clip it took (`grabbed`, a place in `clips`). `clips` are where they were when it took hold, so what
 * makes room meanwhile doesn't move the goal. Null: nothing passed, they stay. `slack` is a pixel, in frames.
 */
export function landingPlace(clips: readonly { key: string; from: number; to: number }[], held: ReadonlySet<string>, grabbed: number, at: number, slack = 0): number | null {
  const middle = (i: number) => (clips[i]!.from + clips[i]!.to) / 2;
  let to: number | null = null;
  for (let i = grabbed + 1; i < clips.length && at + slack >= middle(i); i++) if (!held.has(clips[i]!.key)) to = i;
  for (let i = grabbed - 1; i >= 0 && at - slack <= middle(i); i--) if (!held.has(clips[i]!.key)) to = i;
  return to;
}

/** How near, in pixels, a dragged edge has to come to a point to snap to it. */
export const SNAP_PX = 8;

interface DndState {
  /** ⌥ is held: a drag let go now copies. */
  copying: boolean;
  /** A drag just ended: the click that follows it isn't a pick. */
  justDragged: () => boolean;
  /** Snapping is on (N toggles it). */
  snapping: boolean;
  setSnapping: (on: boolean) => void;
  /** A row's snap points, by its key, in frames of the axis; null takes them away. */
  setPoints: (key: string, frames: number[] | null) => void;
  /**
   * A frame dragged by hand (an edge, a trim) snapped to the nearest point within reach, unless
   * snapping is off or ⌘ is held (`free`); `own` are the frames the thing dragged has now, which it
   * doesn't snap to. Shows the line while it's snapped (at `guide`, when what is dragged isn't drawn
   * at that frame); `showGuide(null)` takes it away.
   */
  snapFrame: (frame: number, pxPerFrame: number, own?: number[], free?: boolean, guide?: number) => number;
  /** An edge is dragged (`useEdgeDrag`): the snap points stay as they are now, whatever moves with it, until it's let go. */
  holdPoints: (on: boolean) => void;
  showGuide: (frame: number | null) => void;
  /** A drag's distance as it lands: in whole frames, snapped when its data says its edges. */
  dragDx: (data: DragData | undefined, dx: number) => number;
  /** Edges carried by `by` frames, snapped as a drag's are, the line shown: how far they go, in whole frames. */
  snapMove: (edges: number[], by: number, pxPerFrame: number, free: boolean) => number;
  /** What is carried now, for the rows to draw; null once it's let go. */
  setCarry: (carry: Carry | null) => void;
  /** Whether something is carried: its row scrolls the timeline, and from the keyboard `step` moves it a place on (1) or back (-1). */
  carrying: (step: ((by: 1 | -1) => void) | null) => void;
}

/** What the hand carries along the timeline, and where it would land. */
export interface Carry {
  /** The slots of the clips held, and of every clip inside them: their texts go along. */
  clips: ReadonlySet<string>;
  /** The ids of the sounds held, or linked to a clip held. */
  sounds: ReadonlySet<string>;
  /** The frame the one taken hold of is laid out at now: what's held is drawn as far from its own place as the hand is from this. */
  from: number;
  /** The frame it lands on, for the line; null while it would land nowhere, or snaps there instead. */
  line: number | null;
  /** It can't be let go here. */
  refused?: boolean;
  /** The frame the hand has taken it to, and how many pixels up or down; `row` is how many more the clips go, over another row, what is theirs in the rows below staying there. */
  at: LiveValue<HeldAt>;
  /** The clips held go down to the main row, each by what its own row says it is from there (`--to-main`). */
  toMain?: boolean;
  /** Nothing on the timeline is held: its clips make room for what comes in from outside it. */
  room?: boolean;
}

const Ctx = createContext<DndState>({
  copying: false,
  justDragged: () => false,
  snapping: true,
  setSnapping: () => {},
  setPoints: () => {},
  snapFrame: (f) => f,
  holdPoints: () => {},
  showGuide: () => {},
  dragDx: (_d, dx) => dx,
  snapMove: (_e, by) => Math.round(by),
  setCarry: () => {},
  carrying: () => {},
});
export const useStudioDnd = (): DndState => useContext(Ctx);

/** Where the snap line is, apart from the rest so only the line redraws as it moves. */
const GuideCtx = createContext<number | null>(null);

/** What is carried, apart from the rest: the rows holding clips, sounds and texts draw again as where it lands changes. */
const CarryCtx = createContext<Carry | null>(null);
export const useCarryNow = (): Carry | null => useContext(CarryCtx);

/** How far up what is held in the main row is drawn, in pixels. */
export const LIFT = -3;

/** Where what is held is drawn: its frame, how far up or down from its own row, that row's shift, and how high a clip is there when that isn't as in its own. */
export interface HeldAt {
  frame: number;
  y: number;
  row?: number;
  h?: number;
}

/** How others make room while something is carried: they glide there. */
export const GLIDE = "transition-[left] duration-100 motion-reduce:transition-none";

/** Keeps `node` with the hand while it's among what is held (`carry`, null when it isn't), by its style alone. Its own style may say no transform. A clip (`rows`) goes to other rows too. */
export function useCarried(carry: Carry | null, node: RefObject<HTMLElement | null>, rows = false): void {
  // Read as it goes, not drawn from: a block that isn't held has nothing to do with a zoom.
  const axis$ = useAxisSource();
  useLayoutEffect(() => {
    const el = node.current;
    if (!carry || !el) return;
    const place = () => {
      const { frame, y, row = 0, h } = carry.at.get();
      if (rows && h) el.style.setProperty("--carried-h", `${h}px`);
      else el.style.removeProperty("--carried-h");
      el.style.transform = `translate(${(frame - carry.from) * axis$.get().pxPerFrame}px, ${rows && carry.toMain ? `calc(${y}px + var(--to-main, 0px))` : `${rows ? y + row : y}px`})`;
    };
    place();
    const off = [carry.at.subscribe(place), axis$.subscribe(place)];
    return () => {
      off.forEach((stop) => stop());
      el.style.transform = "";
      el.style.removeProperty("--carried-h");
    };
  }, [carry, node, axis$, rows]);
}

/** The hand that carries something, as it is now. */
export interface CarryHand {
  /** The frame under it (between two, too), and how far that is from where it took hold. */
  frame: number;
  by: number;
  /** Where it is on screen, up and down, and how far from where it took hold. */
  y: number;
  dy: number;
  /** ⌘ is held: nothing snaps. */
  free: boolean;
  /** It's over Claude's drawer: let go there, what it holds is mentioned and stays where it was. */
  away: boolean;
  /** It's over the timeline: a drag from outside it may not be. */
  inside: boolean;
  pxPerFrame: number;
  /** The timeline it's on. */
  scroller: HTMLElement;
}

/** What a row does with a drag of its kind (`DragData.type`). */
export interface CarryGesture {
  /** Taken hold of: false when this one (dnd-kit's id) isn't the row's to carry. */
  lift: (id: string, data: DragData) => boolean;
  /** The hand moved, or the timeline scrolled under it. Once a frame at most. */
  move: (hand: CarryHand) => void;
  /** From the keyboard: a place on or back. */
  step?: (by: 1 | -1) => void;
  /** Let go here; null when it was carried with the keyboard. */
  drop: (hand: CarryHand | null) => void;
  /** Escape, or let go over the drawer: everything is as it was. */
  back: () => void;
}

/**
 * Follows the hand along a timeline from where it `pressed`, telling `move` once a frame at most, and scrolls the timeline when
 * the hand comes near one of its sides. `outside`: it took hold of something elsewhere on the page, or brings files, so it
 * scrolls only over the timeline and toward either side. `kinds` are the events that say where it is.
 */
export function followHand({ scroller, pressed: from, outside, axis, kinds, move }: { scroller: HTMLElement; pressed: { clientX: number; clientY: number; metaKey: boolean }; outside: boolean; axis: () => Axis; kinds: readonly ("pointermove" | "pointerup" | "dragover")[]; move: (hand: CarryHand) => void }): { hand: () => CarryHand; over: (away: boolean) => void; stop: () => void } {
  // The playhead of a playing composition doesn't take the view away meanwhile (Timeline).
  scroller.dataset.carrying = "";
  const still = scroller.getBoundingClientRect();
  // From outside, rows may open for what comes, and the timeline be higher for it.
  const boxNow = () => (outside ? scroller.getBoundingClientRect() : still);
  const at = { x: from.clientX, y: from.clientY, free: from.metaKey, away: false };
  const frame = () => {
    const a = axis();
    return a.origin + (at.x - boxNow().left - a.gutter + scroller.scrollLeft - a.x(a.origin)) / Math.max(0.0001, a.pxPerFrame);
  };
  const inside = () => {
    const b = boxNow();
    return at.x >= b.left && at.x < b.right && at.y >= b.top && at.y < b.bottom;
  };
  const pressed = frame();
  const hand = (): CarryHand => ({ frame: frame(), by: frame() - pressed, y: at.y, dy: at.y - from.clientY, free: at.free, away: at.away, inside: inside(), pxPerFrame: Math.max(0.0001, axis().pxPerFrame), scroller });
  const follow = (e: Event) => {
    const p = e as MouseEvent;
    [at.x, at.y, at.free] = [p.clientX, p.clientY, p.metaKey || p.ctrlKey];
  };
  let shown = "";
  let last = performance.now();
  // Kept between frames: near its slow end it goes less than a pixel each.
  let scrolled = scroller.scrollLeft;
  let loop = 0;
  const next = (t: number) => {
    loop = requestAnimationFrame(next);
    const seconds = Math.min(0.05, Math.max(0, t - last) / 1000);
    last = t;
    const box = boxNow();
    const side = box.left + axis().gutter;
    const speed = at.away || (outside && !inside()) ? 0 : edgeSpeed(at.x - side, box.right - side, outside ? (box.right - side) / 2 : from.clientX - side);
    if (Math.abs(scrolled - scroller.scrollLeft) >= 1) scrolled = scroller.scrollLeft;
    if (speed) {
      // To the end of the axis and no further: what is held sticks out past it, and would make it wider for ever.
      const { gutter, plotW } = axis();
      scrolled = Math.max(0, Math.min(gutter + plotW - scroller.clientWidth, scrolled + speed * seconds));
      scroller.scrollLeft = scrolled;
    }
    const is = [at.x, at.y, at.free, at.away, scroller.scrollLeft, axis().pxPerFrame].join();
    if (is === shown) return;
    shown = is;
    move(hand());
  };
  loop = requestAnimationFrame(next);
  for (const kind of kinds) window.addEventListener(kind, follow, true);
  return {
    hand,
    over: (is) => (at.away = is),
    stop: () => {
      cancelAnimationFrame(loop);
      for (const kind of kinds) window.removeEventListener(kind, follow, true);
      delete scroller.dataset.carrying;
    },
  };
}

/** Carries what's dragged of `type` along the timeline this is in, which scrolls when the hand comes near one of its sides. */
export function useCarry(type: string, on: CarryGesture): void {
  const a = useAxis();
  const { carrying } = useStudioDnd();
  const now = useRef({ a, on });
  now.current = { a, on };
  const held = useRef<{ hand: (() => CarryHand) | null; over: (away: boolean) => void; stop: () => void } | null>(null);
  useEffect(() => () => held.current?.stop(), []);
  const away = (over: { data: { current?: unknown } } | null) => (over?.data.current as DropData | undefined)?.accepts === MENTION_DROP;
  const take = (e: DragStartEvent) => {
    const data = e.active.data.current as DragData | undefined;
    if (data?.type !== type || !now.current.on.lift(String(e.active.id), data)) return;
    const press = e.activatorEvent as PointerEvent;
    const own = (press.target as Element).closest<HTMLElement>("[data-timeline-scroller]");
    const scroller = own ?? document.querySelector<HTMLElement>("[data-timeline-scroller]");
    carrying((by) => now.current.on.step?.(by));
    const done = () => {
      carrying(null);
      held.current = null;
    };
    if (press.clientX === undefined || !scroller) return void (held.current = { hand: null, over: () => {}, stop: done });
    const following = followHand({ scroller, pressed: press, outside: !own, axis: () => now.current.a, kinds: ["pointermove", "pointerup"], move: (hand) => now.current.on.move(hand) });
    held.current = {
      ...following,
      stop: () => {
        following.stop();
        done();
      },
    };
  };
  useDndMonitor({
    onDragStart: take,
    onDragOver: (e) => held.current?.over(away(e.over)),
    onDragEnd: (e) => {
      const h = held.current;
      if (!h) return;
      const hand = h.hand?.() ?? null;
      h.stop();
      if (away(e.over)) now.current.on.back();
      else now.current.on.drop(hand);
    },
    onDragCancel: () => {
      if (!held.current) return;
      held.current.stop();
      now.current.on.back();
    },
  });
}

const sameFrames = (a: readonly number[], b: readonly number[]) => a === b || (a.length === b.length && a.every((f, i) => f === b[i]));

/**
 * Says this row's snap points while it's on the page. The points are compared one by one with the last
 * ones, so a row that makes its array again each render (or a long one, the voice's words) writes only
 * when a point moved: no string made of them, and `frames` best comes from a `useMemo`.
 */
export function useSnapPoints(key: string, frames: number[]): void {
  const { setPoints } = useStudioDnd();
  const last = useRef(frames);
  if (!sameFrames(last.current, frames)) last.current = frames;
  const points = last.current;
  useEffect(() => {
    setPoints(key, points);
  }, [key, points, setPoints]);
  useEffect(() => () => setPoints(key, null), [key, setPoints]);
}

/** Whether something of this `type` (see `DragData`) is being dragged, drawn again only as one starts and ends. */
export function useDraggingType(type: string): boolean {
  const [on, setOn] = useState(false);
  useDndMonitor({
    onDragStart: (e) => setOn((e.active.data.current as DragData | undefined)?.type === type),
    onDragEnd: () => setOn(false),
    onDragCancel: () => setOn(false),
  });
  return on;
}

/**
 * The id of what of this `type` is being dragged, null when nothing is: the item a culled row must keep drawn wherever the
 * view has gone. Drawn again only as a drag begins and ends.
 */
export function useDraggingId(type: string): string | null {
  const [id, setId] = useState<string | null>(null);
  useDndMonitor({
    onDragStart: (e) => setId((e.active.data.current as DragData | undefined)?.type === type ? String(e.active.id) : null),
    onDragEnd: () => setId(null),
    onDragCancel: () => setId(null),
  });
  return id;
}

/** The line a snapped drag lands on, through every row. Goes inside the timeline. */
export function SnapGuide() {
  const at = useContext(GuideCtx);
  const a = useAxis();
  if (at === null) return null;
  return <div aria-hidden className="pointer-events-none absolute inset-y-0 z-[16] w-px bg-amber-300 shadow-[0_0_6px_rgb(252_211_77/0.9)]" style={{ left: a.gutter + a.x(at) - 0.5 }} />;
}

export function StudioDnd({ children }: { children: ReactNode }) {
  const [copying, setCopying] = useState(false);
  const alt = useRef(false);
  const meta = useRef(false);
  const ended = useRef(0);
  const [overlay, setOverlay] = useState<ReactNode>(null);
  const [snapping, setSnappingState] = useState(true);
  const snapOn = useRef(true);
  const setSnapping = useCallback((on: boolean) => {
    snapOn.current = on;
    setSnappingState(on);
  }, []);
  const points = useRef(new Map<string, number[]>());
  const held = useRef<number[][] | null>(null);
  const holdPoints = useCallback((on: boolean) => void (held.current = on ? [...points.current.values()] : null), []);
  const [guide, setGuide] = useState<number | null>(null);
  const [carry, setCarry] = useState<Carry | null>(null);
  const stepping = useRef<((by: 1 | -1) => void) | null>(null);
  const carrying = useCallback((step: ((by: 1 | -1) => void) | null) => void (stepping.current = step), []);
  const [autoScroll] = useState(() => ({ ...AUTO_SCROLL, canScroll: () => !stepping.current }));
  const [keyboard] = useState(() => ({
    coordinateGetter: ((e, args) => {
      if (!stepping.current) return sortableKeyboardCoordinates(e, args);
      if (e.code !== "ArrowLeft" && e.code !== "ArrowRight") return;
      e.preventDefault();
      // The page's own ← → step the playhead.
      e.stopPropagation();
      stepping.current(e.code === "ArrowRight" ? 1 : -1);
    }) as KeyboardCoordinateGetter,
  }));
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      alt.current = e.altKey;
      meta.current = e.metaKey || e.ctrlKey;
      setCopying(e.altKey);
      if (e.type === "keydown" && !e.repeat && pressed("snapping", e) && !isTyping(e)) {
        snapOn.current = !snapOn.current;
        setSnappingState(snapOn.current);
      }
    };
    const off = () => {
      alt.current = false;
      meta.current = false;
      setCopying(false);
    };
    window.addEventListener("keydown", on);
    window.addEventListener("keyup", on);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("keydown", on);
      window.removeEventListener("keyup", on);
      window.removeEventListener("blur", off);
    };
  }, []);
  // A pointer that moves a few pixels is a drag (POINTER_OPTIONS); less is a click, which picks and seeks as before.
  const sensors = useSensors(useSensor(PointerSensor, POINTER_OPTIONS), useSensor(KeyboardSensor, keyboard));

  const all = useCallback((own: number[] = []) => {
    const mine = new Set(own.map((f) => Math.round(f)));
    const out: number[] = [];
    for (const list of held.current ?? points.current.values()) for (const f of list) if (!mine.has(Math.round(f))) out.push(f);
    return out;
  }, []);

  /** A drag's dx, in whole frames and snapped when it says its edges. */
  const snapped = useCallback(
    (d: DragData | undefined, dx: number): Snapped => {
      const px = d?.snapPx;
      const plain = d?.axis === "x" ? toFrames(dx, px) : dx;
      if (!d?.edges?.length || !px || !snapOn.current || meta.current) return { dx: plain, at: null };
      const s = snapShift(d.edges, dx / px, all(d.edges), SNAP_PX / px);
      return s.at === null ? { dx: plain, at: null } : { dx: s.by * px, at: s.at };
    },
    [all],
  );
  const live = useRef(snapped);
  live.current = snapped;

  // Keeps a timeline drag on its axis, by whole frames, snapped (dnd-kit reads it every move).
  const modifiers = useMemo<Modifier[]>(
    () => [
      ({ transform, active }) => {
        const d = active?.data.current as DragData | undefined;
        if (d?.axis !== "x") return transform;
        return { ...transform, x: live.current(d, transform.x).dx, y: 0 };
      },
    ],
    [],
  );

  const snapFrame = useCallback(
    (frame: number, pxPerFrame: number, own: number[] = [], free = false, guide?: number) => {
      const f = Math.round(frame);
      if (!snapOn.current || free || pxPerFrame <= 0) {
        setGuide(null);
        return f;
      }
      const s = snapShift([frame], 0, all(own), SNAP_PX / pxPerFrame);
      setGuide(s.at === null ? null : (guide ?? s.at));
      return s.at ?? f;
    },
    [all],
  );
  const snapMove = useCallback(
    (edges: number[], by: number, pxPerFrame: number, free: boolean) => {
      const s = snapOn.current && !free ? snapShift(edges, by, all(edges), SNAP_PX / pxPerFrame) : { by: Math.round(by), at: null };
      setGuide(s.at);
      return s.by;
    },
    [all],
  );
  const setPoints = useCallback((key: string, frames: number[] | null) => {
    if (frames) points.current.set(key, frames);
    else points.current.delete(key);
  }, []);

  // Escape lets go of what is dragged and of nothing else: the page's own (a pick let go, out of a scene) doesn't hear it, and
  // the button coming up later is no click.
  const listening = useRef<(() => void) | null>(null);
  useEffect(() => () => listening.current?.(), []);
  const start = (e: DragStartEvent) => {
    const pointer = (e.activatorEvent as PointerEvent).clientX !== undefined;
    const escape = (k: KeyboardEvent) => {
      if (k.key !== "Escape") return;
      // dnd-kit hears it on the document, where this one, added now, comes after it.
      document.addEventListener("keydown", (same) => same.stopPropagation(), { once: true });
      if (pointer) window.addEventListener("pointerup", () => (ended.current = performance.now()), { once: true, capture: true });
    };
    window.addEventListener("keydown", escape, true);
    listening.current = () => window.removeEventListener("keydown", escape, true);
    // ⌥ held as the drag began, by the pointer's word or the keyboard's.
    alt.current = alt.current || !!(e.activatorEvent as PointerEvent | undefined)?.altKey;
    setOverlay((e.active.data.current as DragData | undefined)?.overlay ?? null);
  };
  const move = (e: DragMoveEvent) => {
    const d = e.active.data.current as DragData | undefined;
    if (d?.edges) setGuide(snapped(d, e.delta.x).at);
  };
  const end = (e: DragEndEvent) => {
    listening.current?.();
    setOverlay(null);
    setGuide(null);
    ended.current = performance.now();
    const d = e.active.data.current as DragData | undefined;
    if (!d) return;
    const over = e.over?.data.current as DropData | undefined;
    const from = (e.activatorEvent as PointerEvent | undefined)?.clientX;
    const r = e.active.rect.current.translated;
    const at = from !== undefined ? from + e.delta.x : r ? r.left + r.width / 2 : 0;
    if (d.newMoment && over?.onDropNew) return over.onDropNew(d.newMoment, at);
    if (over?.onDrop) return over.onDrop(d, at, snapped(d, e.delta.x).dx);
    d.onEnd?.({ dx: snapped(d, e.delta.x).dx, copy: alt.current });
  };

  const value = useMemo<DndState>(
    () => ({ copying, justDragged: () => performance.now() - ended.current < 250, snapping, setSnapping, setPoints, snapFrame, holdPoints, showGuide: setGuide, dragDx: (d, dx) => snapped(d, dx).dx, snapMove, setCarry, carrying }),
    [copying, snapping, setSnapping, setPoints, snapFrame, holdPoints, snapped, snapMove, carrying],
  );
  return (
    <Ctx.Provider value={value}>
      <GuideCtx.Provider value={guide}>
      <CarryCtx.Provider value={carry}>
        <DndContext
          sensors={sensors}
          collisionDetection={collide}
          modifiers={modifiers}
          measuring={MEASURING}
          onDragStart={start}
          onDragMove={move}
          onDragEnd={end}
          onDragCancel={() => {
            listening.current?.();
            setOverlay(null);
            setGuide(null);
          }}
          autoScroll={autoScroll}
        >
          {children}
          {/* Only for what's carried as a picture (a palette's moment, a library's audio file): with one mounted, texts stop following the pointer. */}
          {overlay && <DragOverlay dropAnimation={null}>{overlay}</DragOverlay>}
        </DndContext>
      </CarryCtx.Provider>
      </GuideCtx.Provider>
    </Ctx.Provider>
  );
}
