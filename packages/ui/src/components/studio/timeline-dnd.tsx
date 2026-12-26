import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  closestCenter,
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
  type Modifier,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import type { Mention } from "@homestudio/contract/api";
import { isTyping } from "../recipe-editor/controls";
import { useAxis } from "../recipe-editor/timeline";
import type { NewMoment } from "./moments";
import { snapShift, type Snapped } from "./snap";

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
 */

/** What a draggable carries (dnd-kit's `data`). */
export interface DragData {
  /** What it is, so only what accepts it is a target: "moment", "new-moment", "clip", "cue", "audio". */
  type: string;
  /** Keep to the time axis, in whole frames of this many pixels when given. */
  axis?: "x";
  snapPx?: number;
  /** The frames of the axis it moves (its edges), so a drag lands one of them on a snap point. */
  edges?: number[];
  /** Let go: how far it went, in pixels (snapped), and whether ⌥ was held. */
  onEnd?: (end: { dx: number; copy: boolean }) => void;
  /** A sortable item let go over its place `to` among its siblings. */
  onSort?: (to: number) => void;
  /** What Claude's drawer makes of it when it's let go there (HomeStudio#188): the thing dragged, named as a mention is. */
  mention?: Mention;
  /** Something a palette drops in, and how it looks while it's carried. */
  newMoment?: NewMoment;
  overlay?: ReactNode;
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

// Only what accepts the dragged kind is a target: sortable clips by nearest centre, everything else by the pointer.
// A drag that carries a mention is Claude's drawer's too, when the pointer is over it, which beats moving it.
export const collide: CollisionDetection = (args) => {
  const data = args.active.data.current as DragData | undefined;
  if (data?.mention) {
    const drawer = pointerWithin({ ...args, droppableContainers: args.droppableContainers.filter((c) => (c.data.current as DropData | undefined)?.accepts === MENTION_DROP) });
    if (drawer.length) return drawer;
  }
  const type = data?.type;
  const droppableContainers = args.droppableContainers.filter((c) => (c.data.current as DropData | undefined)?.accepts === type);
  return type === "clip" ? closestCenter({ ...args, droppableContainers }) : pointerWithin({ ...args, droppableContainers });
};

// Made once, so DndContext is told the same configuration each render. Sensors made anew each render make the context
// every draggable, droppable and sortable of the page reads a new value, and all of them draw again with the page.
const POINTER_OPTIONS = { activationConstraint: { distance: 4 } };
const KEYBOARD_OPTIONS = { coordinateGetter: sortableKeyboardCoordinates };
// The droppables are measured as a drag begins and while it goes: nothing is dropped on them otherwise.
const MEASURING = { droppable: { strategy: MeasuringStrategy.WhileDragging } };
const AUTO_SCROLL = { threshold: { x: 0.12, y: 0 } };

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
});
export const useStudioDnd = (): DndState => useContext(Ctx);

/** Where the snap line is, apart from the rest so only the line redraws as it moves. */
const GuideCtx = createContext<number | null>(null);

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
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      alt.current = e.altKey;
      meta.current = e.metaKey || e.ctrlKey;
      setCopying(e.altKey);
      if (e.type === "keydown" && !e.repeat && (e.key === "n" || e.key === "N") && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e)) {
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
  const sensors = useSensors(useSensor(PointerSensor, POINTER_OPTIONS), useSensor(KeyboardSensor, KEYBOARD_OPTIONS));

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
  const setPoints = useCallback((key: string, frames: number[] | null) => {
    if (frames) points.current.set(key, frames);
    else points.current.delete(key);
  }, []);

  const start = (e: DragStartEvent) => {
    // ⌥ held as the drag began, by the pointer's word or the keyboard's.
    alt.current = alt.current || !!(e.activatorEvent as PointerEvent | undefined)?.altKey;
    setOverlay((e.active.data.current as DragData | undefined)?.overlay ?? null);
  };
  const move = (e: DragMoveEvent) => {
    const d = e.active.data.current as DragData | undefined;
    if (d?.edges) setGuide(snapped(d, e.delta.x).at);
  };
  const end = (e: DragEndEvent) => {
    setOverlay(null);
    setGuide(null);
    ended.current = performance.now();
    const d = e.active.data.current as DragData | undefined;
    if (!d) return;
    const over = e.over?.data.current as (DropData & { sortable?: { index: number; containerId: string } }) | undefined;
    const from = (e.activatorEvent as PointerEvent | undefined)?.clientX;
    const r = e.active.rect.current.translated;
    const at = from !== undefined ? from + e.delta.x : r ? r.left + r.width / 2 : 0;
    if (d.newMoment && over?.onDropNew) return over.onDropNew(d.newMoment, at);
    if (over?.onDrop) return over.onDrop(d, at, snapped(d, e.delta.x).dx);
    if (d.onSort && over?.sortable && e.over?.id !== e.active.id) {
      d.onSort(over.sortable.index);
      return;
    }
    d.onEnd?.({ dx: snapped(d, e.delta.x).dx, copy: alt.current });
  };

  const value = useMemo<DndState>(
    () => ({ copying, justDragged: () => performance.now() - ended.current < 250, snapping, setSnapping, setPoints, snapFrame, holdPoints, showGuide: setGuide, dragDx: (d, dx) => snapped(d, dx).dx }),
    [copying, snapping, setSnapping, setPoints, snapFrame, holdPoints, snapped],
  );
  return (
    <Ctx.Provider value={value}>
      <GuideCtx.Provider value={guide}>
        <DndContext
          sensors={sensors}
          collisionDetection={collide}
          modifiers={modifiers}
          measuring={MEASURING}
          onDragStart={start}
          onDragMove={move}
          onDragEnd={end}
          onDragCancel={() => {
            setOverlay(null);
            setGuide(null);
          }}
          autoScroll={AUTO_SCROLL}
        >
          {children}
          {/* Only for what's carried as a picture (a palette's moment, a library's audio file): with one mounted, sortable clips stop following the pointer. */}
          {overlay && <DragOverlay dropAnimation={null}>{overlay}</DragOverlay>}
        </DndContext>
      </GuideCtx.Provider>
    </Ctx.Provider>
  );
}
