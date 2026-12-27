import { createContext, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useElementWidth } from "@/hooks/useElementWidth";
import { tickStep } from "@/lib/track";
import { liveValue, useLiveSelect, type LiveValue, type SettableValue } from "@/lib/live-value";
import { cn } from "@/lib/utils";
import { clamp, fmtSec } from "./model";

/**
 * The time axis every row of the editor shares: a sticky label column, a plot as wide as the zoom
 * says, and the playhead and guides drawn through all of it.
 */

/** How far the axis zooms in: far enough that a short scene of a long composition fills it. */
export const MAX_ZOOM = 64;

/** Space at either end of the plot, so the first and last frames' diamonds aren't cut off. */
export const PAD = 12;

export interface Guide {
  frame: number;
  label: string;
  color: string;
}

export interface Axis {
  /** The axis runs from `origin` to here: `seconds` × fps, or the shot's length if that is longer. */
  frames: number;
  fps: number;
  plotW: number;
  gutter: number;
  /** The visible width of the scroller: what a row that spans the page (a drawer) is as wide as. */
  viewW: number;
  seek: (frame: number) => void;
  guides: Guide[];
  x: (frame: number) => number;
  /** The frame under a pointer, given the plot's left edge. */
  frameAt: (clientX: number, left: number) => number;
  pxPerFrame: number;
  /** The frame the plot starts at: 0, or the start of a cropped span (a cut opened on its own), whose end is `frames`. */
  origin: number;
}

/**
 * What of the axis a zoom leaves as it is: how long it is, and where its frames are as CSS. Said as a share of the plot's width,
 * a block's place stays the same words at every zoom: the plot alone gets wider, and nothing on it is drawn or styled again.
 */
export interface Scale {
  frames: number;
  fps: number;
  origin: number;
  /** A CSS `left` for a frame, on a row's plot. */
  at: (frame: number) => string;
  /** A CSS `width` for a span of frames, `less` pixels short and `least` pixels at the fewest. */
  wide: (from: number, to: number, less?: number, least?: number) => string;
}

const AxisContext = createContext<Axis | null>(null);
const ScaleContext = createContext<Scale | null>(null);
const AxisSourceContext = createContext<LiveValue<Axis> | null>(null);
// The playhead is apart from the axis so that it moving, every frame of a playing clip, doesn't redraw what only the axis shapes;
// and a live value, not a number, so that it moving renders only what shows it, not every row of the timeline.
const PlayheadContext = createContext<LiveValue<number>>(liveValue(0));
/** The playhead's frame, the component rendered again whenever it moves. */
export const usePlayheadFrame = (): number => useLiveSelect(useContext(PlayheadContext), (f) => f);
/** What `select` makes of the playhead's frame, the component rendered again only when that changes. */
export const usePlayheadFrameSelect = <S,>(select: (frame: number) => S): S => useLiveSelect(useContext(PlayheadContext), select);
/** The playhead itself, for what reads its frame only when acting (`get()`), never as it moves. */
export const usePlayheadSource = (): LiveValue<number> => useContext(PlayheadContext);

/**
 * What of the plot is on screen, with a screen's width either side of it, in pixels of the plot: the span items outside need
 * not be drawn. It is held outside React and changes only when the scroller has gone half a screen, so scrolling draws what
 * shows it a few times a second and not at every scroll event; `to` is Infinity while the scroller's width is unknown.
 */
export interface ViewSpan {
  from: number;
  to: number;
}
/** A span as it was read, with how wide the plot was then: a zoom makes the plot wider or narrower under it. */
export interface ReadSpan extends ViewSpan {
  plotW: number;
}
const WHOLE: ReadSpan = { from: 0, to: Infinity, plotW: 0 };
const ViewContext = createContext<LiveValue<ReadSpan>>(liveValue(WHOLE));
/** The span of the plot on screen, the component rendered again as the scroller moves into new ground. */
export function useViewSpan(): ViewSpan {
  const { plotW } = useAxis();
  const read = useLiveSelect(useContext(ViewContext), (v) => v);
  return useMemo(() => spanOn(read, plotW), [read, plotW]);
}

/**
 * The same stretch of the clip on a plot `plotW` wide. A zoom draws the rows before the scroller has moved to its new place:
 * read as old pixels, the span would be another stretch, and nearly every block would go and come back at each step of the wheel.
 */
export function spanOn(read: ReadSpan, plotW: number): ViewSpan {
  if (read.to === Infinity || read.plotW === plotW) return read;
  const k = (plotW - PAD * 2) / Math.max(1, read.plotW - PAD * 2);
  return { from: Math.max(0, PAD + (read.from - PAD) * k), to: PAD + (read.to - PAD) * k };
}

/** Whether what is drawn for `span` still does: it reaches a third of a screen past what shows on either side, and isn't twice what `next` asks for. */
export function stillDoes(span: ViewSpan, next: ViewSpan, scrollLeft: number, viewW: number, gutter: number): boolean {
  const width = Math.max(1, viewW - gutter);
  return span.from <= Math.max(0, scrollLeft - width / 3) && span.to >= scrollLeft + (width * 4) / 3 && span.to - span.from <= (next.to - next.from) * 2;
}

/** The scroll position of a scroller as the span `viewSpanOf` makes of it; the same object while it stays the same. */
export function viewSpanOf(scrollLeft: number, viewW: number, gutter: number, step = Math.max(200, Math.round(viewW / 2))): ViewSpan {
  const width = Math.max(1, viewW - gutter);
  const margin = Math.max(width, 400);
  return { from: Math.max(0, Math.floor((scrollLeft - margin) / step) * step), to: Math.ceil((scrollLeft + width + margin) / step) * step };
}

/**
 * Whether an item from frame `from` to `to` is within `span` of the plot: an item narrower than a pixel at the span's
 * edge counts as in it, as a block is at least a few pixels wide.
 */
export const inSpan = (a: Pick<Axis, "x">, span: ViewSpan, from: number, to: number): boolean => a.x(to) + 12 >= span.from && a.x(from) - 12 <= span.to;

/** No guides: one list always, so the axis made of them is kept as it is. */
const NO_GUIDES: Guide[] = [];

/** A playhead given as a number (the recipe page's, in its state) as the live value the timeline's rows read. */
function useLiveFrame(playhead: number | LiveValue<number>): LiveValue<number> {
  const [own] = useState(() => liveValue(typeof playhead === "number" ? playhead : 0));
  const frame = typeof playhead === "number" ? playhead : null;
  useLayoutEffect(() => {
    if (frame !== null) own.set(frame);
  }, [own, frame]);
  return typeof playhead === "number" ? own : playhead;
}
export const useAxis = (): Axis => {
  const a = useContext(AxisContext);
  if (!a) throw new Error("useAxis outside a Timeline");
  return a;
};

/** The axis's scale: the component is not rendered again for a zoom. */
export const useScale = (): Scale => {
  const s = useContext(ScaleContext);
  if (!s) throw new Error("useScale outside a Timeline");
  return s;
};
/** The axis itself, for what reads it only when acting (`get()`), never as it zooms. */
export const useAxisSource = (): LiveValue<Axis> => {
  const s = useContext(AxisSourceContext);
  if (!s) throw new Error("useAxisSource outside a Timeline");
  return s;
};

/** The scale of an axis `span` frames long from `origin`: PAD of its pixels stay at either end, however wide it is. */
export function scaleOf(frames: number, fps: number, origin: number, span: number): Scale {
  const pct = (share: number) => +(share * 100).toFixed(6);
  const calc = (share: number, px: number) => `calc(${pct(share)}% ${px < 0 ? "-" : "+"} ${+Math.abs(px).toFixed(3)}px)`;
  return {
    frames,
    fps,
    origin,
    at: (frame) => calc((frame - origin) / span, PAD - ((frame - origin) / span) * PAD * 2),
    wide: (from, to, less = 0, least = 0) => `max(${least}px, ${calc((to - from) / span, -((to - from) / span) * PAD * 2 - less)})`,
  };
}

/** The scroller every row sits in: a sticky label column, a plot as wide as the zoom says, the playhead and guides through all. */
export function Timeline({
  frames,
  fps,
  zoom,
  gutter,
  playhead,
  seek,
  guides = NO_GUIDES,
  end,
  onZoom,
  follow,
  focus,
  crop,
  children,
  className,
  onPointerDown,
  onPointerUp,
  line = "w-[1.5px] bg-primary",
}: {
  frames: number;
  fps: number;
  zoom: number;
  gutter: number;
  /** The playhead's frame: a number, or a live value the page moves without rendering (the studio's). */
  playhead: number | LiveValue<number>;
  seek: (f: number) => void;
  guides?: Guide[];
  /** The clip's end, when the axis runs past it. */
  end?: number;
  /** ⌘/Ctrl + scroll (or a trackpad pinch) zooms the axis around the pointer, and asks for the new zoom here. */
  onZoom?: (zoom: number) => void;
  /**
   * Keep the playhead in view while it moves, on a zoomed axis: always, or (a live value, whether it plays) only while it plays,
   * until the person scrolls the axis themselves, and again from the next play.
   */
  follow?: boolean | LiveValue<boolean>;
  /** A span the axis zooms to and scrolls to its start whenever it changes, the rest dimmed: a scene gone into. */
  focus?: { from: number; to: number } | null;
  /** The only span the axis holds, its frames kept as the composition's: a cut opened on its own. Rows draw clipped to it. */
  crop?: { from: number; to: number } | null;
  children: ReactNode;
  className?: string;
  /** On the scroller itself: what a page does with a press that lands on none of its rows. */
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerUp?: (e: React.PointerEvent<HTMLDivElement>) => void;
  /** How the playhead's line looks. */
  line?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const live$ = useLiveFrame(playhead);
  const viewW = useElementWidth(scroller);
  const origin = crop?.from ?? 0;
  const span = crop ? Math.max(1, crop.to - crop.from) : Math.max(1, frames);
  const plotW = Math.max(320, Math.floor((viewW - gutter) * zoom));
  // The frame under the pointer when a zoom began, so it is still under the pointer when the zoom has landed.
  const anchor = useRef<{ frac: number; off: number } | null>(null);
  const live = useRef({ zoom, plotW, gutter, onZoom });
  useLayoutEffect(() => {
    live.current = { zoom, plotW, gutter, onZoom };
  });
  const zoomable = !!onZoom;
  // The zoom the wheel has asked for and not yet got (state lags a frame behind it), and the one write per frame it makes.
  const asked = useRef<number | null>(null);
  const pending = useRef<{ frame: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el || !zoomable) return;
    const drop = () => {
      const p = pending.current;
      pending.current = null;
      if (p) {
        cancelAnimationFrame(p.frame);
        clearTimeout(p.timer);
      }
    };
    const flush = () => {
      drop();
      const z = asked.current;
      asked.current = null;
      if (z !== null) live.current.onZoom?.(z);
    };
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const { zoom: z, plotW: w, gutter: g } = live.current;
      // From the zoom asked for, if the last wheel event's isn't drawn yet: a fast wheel zooms as far as its events add up to.
      const from = asked.current ?? z;
      const next = clamp(+(from * Math.exp(-e.deltaY * 0.004)).toFixed(3), 1, MAX_ZOOM);
      if (next === from) return;
      const off = e.clientX - el.getBoundingClientRect().left;
      anchor.current = { frac: (el.scrollLeft + off - g - PAD) / Math.max(1, w - PAD * 2), off };
      asked.current = next;
      // One write per frame; a timer too, as a hidden page gets no frames.
      pending.current ??= { frame: requestAnimationFrame(flush), timer: setTimeout(flush, 50) };
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", wheel);
      drop();
      asked.current = null;
    };
  }, [zoomable]);
  // Where the axis was last scrolled to, by the person or by the timeline itself: what a zoom starts from
  // (a narrower plot has the browser move the scroller before an effect can read it), and what tells the two apart.
  const scrolled = useRef(0);
  /** The person scrolled while it played: the view is theirs until the next play. */
  const letGo = useRef(false);
  const scrollTo = useCallback((left: number) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, left);
    scrolled.current = el.scrollLeft;
  }, []);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const moved = () => {
      if (Math.abs(el.scrollLeft - scrolled.current) <= 1) return;
      scrolled.current = el.scrollLeft;
      // A clip carried along it scrolls it too (studio/timeline-dnd.tsx).
      if (el.dataset.carrying === undefined) letGo.current = true;
    };
    el.addEventListener("scroll", moved, { passive: true });
    return () => el.removeEventListener("scroll", moved);
  }, []);
  const drawn = useRef({ zoom, plotW });
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const was = drawn.current;
    drawn.current = { zoom, plotW };
    let a = anchor.current;
    anchor.current = null;
    // A zoom by the slider, a button or a key keeps the playhead where it is when it's on screen, else the middle.
    if (!a && was.zoom !== zoom && was.plotW !== plotW) {
      const inner = was.plotW - PAD * 2;
      let off = gutter + PAD + ((live$.get() - origin) / span) * inner - scrolled.current;
      if (off < gutter || off > viewW) off = gutter + (viewW - gutter) / 2;
      a = { frac: (scrolled.current + off - gutter - PAD) / Math.max(1, inner), off };
    }
    // Else the width changed and the browser may have moved the scroller to fit: that is not the person.
    if (a) scrollTo(a.frac * (plotW - PAD * 2) + gutter + PAD - a.off);
    else scrolled.current = el.scrollLeft;
  }, [zoom, plotW, gutter, viewW, live$, origin, span, scrollTo]);
  // A playing playhead that leaves the view takes the view with it.
  const playing = typeof follow === "object" ? follow : null;
  useEffect(
    () =>
      playing?.subscribe(() => {
        if (playing.get()) letGo.current = false;
      }),
    [playing],
  );
  useEffect(() => {
    const el = scroller.current;
    if (!el || !follow || plotW <= viewW - gutter + 1) return;
    const keep = () => {
      // A clip carried along it scrolls it by hand (studio/timeline-dnd.tsx).
      if (el.dataset.carrying !== undefined) return;
      if (playing && (!playing.get() || letGo.current)) return;
      const x = gutter + PAD + ((live$.get() - origin) / span) * (plotW - PAD * 2);
      if (x < el.scrollLeft + gutter + 8 || x > el.scrollLeft + viewW - 24) scrollTo(x - gutter - (viewW - gutter) * 0.25);
    };
    keep();
    const unsubscribe = [live$.subscribe(keep), playing?.subscribe(keep)];
    return () => unsubscribe.forEach((u) => u?.());
  }, [follow, playing, live$, plotW, viewW, gutter, origin, span, scrollTo]);
  // A focus that changes zooms the axis to fit it, then scrolls its start to the left once that zoom has landed.
  const focusKey = focus ? `${focus.from}:${focus.to}` : "";
  const wantFocus = useRef<{ from: number; zoom: number } | null>(null);
  useEffect(() => {
    if (!focus) return;
    const want = clamp(+((Math.max(1, frames) / Math.max(1, focus.to - focus.from)) * 0.92).toFixed(2), 1, MAX_ZOOM);
    wantFocus.current = { from: focus.from, zoom: want };
    live.current.onZoom?.(want);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey]);
  useLayoutEffect(() => {
    const el = scroller.current;
    const w = wantFocus.current;
    if (!el || !w || Math.abs(zoom - w.zoom) > 0.006) return;
    wantFocus.current = null;
    scrollTo(PAD + (w.from / Math.max(1, frames)) * (plotW - PAD * 2) - 24);
  }, [zoom, plotW, frames, focusKey, scrollTo]);
  // What of the plot is on screen, kept up as the scroller scrolls, zooms or resizes (see ViewSpan). After the zooms above have scrolled it.
  const [view$] = useState<SettableValue<ReadSpan>>(() => liveValue(WHOLE));
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || viewW === 0) return;
    const read = () => {
      const next = viewSpanOf(el.scrollLeft, viewW, gutter);
      if (!stillDoes(spanOn(view$.get(), plotW), next, el.scrollLeft, viewW, gutter)) view$.set({ ...next, plotW });
    };
    read();
    el.addEventListener("scroll", read, { passive: true });
    return () => el.removeEventListener("scroll", read);
  }, [view$, viewW, gutter, plotW]);
  const axis = useMemo<Axis>(() => {
    const inner = plotW - PAD * 2;
    const n = span;
    return {
      frames,
      fps,
      plotW,
      gutter,
      viewW,
      seek,
      guides,
      pxPerFrame: inner / n,
      origin,
      x: (f) => PAD + ((f - origin) / n) * inner,
      frameAt: (clientX, left) => clamp(Math.round(((clientX - left - PAD) / inner) * n) + origin, origin, frames),
    };
  }, [frames, fps, plotW, gutter, viewW, seek, guides, origin, span]);
  const scale = useMemo(() => scaleOf(frames, fps, origin, span), [frames, fps, origin, span]);
  const [axis$] = useState<SettableValue<Axis>>(() => liveValue(axis));
  useLayoutEffect(() => axis$.set(axis), [axis$, axis]);
  const px = (f: number) => gutter + axis.x(f);
  return (
    <AxisContext.Provider value={axis}>
      <ScaleContext.Provider value={scale}>
      <AxisSourceContext.Provider value={axis$}>
      <PlayheadContext.Provider value={live$}>
      <ViewContext.Provider value={view$}>
      <div ref={scroller} data-timeline-scroller onPointerDown={onPointerDown} onPointerUp={onPointerUp} className={cn("relative overflow-x-auto overflow-y-hidden [scrollbar-gutter:stable] [scrollbar-width:thin]", className)}>
        <div className="relative" style={{ width: gutter + plotW }}>
          {children}
          {end !== undefined && end < frames && (
            <div
              className="pointer-events-none absolute inset-y-0 right-0 z-10 border-l border-dashed border-foreground/40"
              style={{ left: px(end), background: "repeating-linear-gradient(-45deg, rgb(0 0 0 / 0.34) 0 4px, rgb(0 0 0 / 0.18) 4px 8px)" }}
              title={`Past the clip's end (${fmtSec(end / fps)})`}
            />
          )}
          {guides.map((g) => (
            <div key={g.label} className="pointer-events-none absolute inset-y-0 z-[11] w-px" style={{ left: px(g.frame), background: `repeating-linear-gradient(to bottom, ${g.color} 0 4px, transparent 4px 8px)`, opacity: 0.55 }} />
          ))}
          {focus && (
            <>
              <div className="pointer-events-none absolute inset-y-0 z-[12] bg-background/60" style={{ left: gutter, width: Math.max(0, px(focus.from) - gutter) }} />
              <div className="pointer-events-none absolute inset-y-0 right-0 z-[12] bg-background/60" style={{ left: px(focus.to) }} />
            </>
          )}
          <PlayheadLine playhead={live$} className={line} />
        </div>
      </div>
      </ViewContext.Provider>
      </PlayheadContext.Provider>
      </AxisSourceContext.Provider>
      </ScaleContext.Provider>
    </AxisContext.Provider>
  );
}

/** The playhead's line through every row, moved by its transform as the playhead moves: no render of anything, no layout. */
export function PlayheadLine({ playhead, className, again = false }: { playhead: LiveValue<number>; className: string; /** Drawn once more over rows that cover the timeline's own. */ again?: boolean }) {
  const a = useAxis();
  const line = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const place = () => {
      if (line.current) line.current.style.transform = `translateX(${a.gutter + a.x(playhead.get())}px) translateX(-50%)`;
    };
    place();
    return playhead.subscribe(place);
  }, [playhead, a]);
  return <div ref={line} data-playhead={again ? undefined : ""} className={cn("pointer-events-none absolute inset-y-0 left-0 z-[15]", className)} />;
}

/**
 * Where an element on the timeline's plot starts on screen, read once as a press begins: a drag after it
 * reads no layout. The scroller scrolling under the drag (it follows the playhead) is made up for.
 */
function plotLeft(el: HTMLElement): () => number {
  const scroller = el.closest<HTMLElement>("[data-timeline-scroller]");
  const left = el.getBoundingClientRect().left;
  const scrolled = scroller?.scrollLeft ?? 0;
  return () => left - ((scroller?.scrollLeft ?? 0) - scrolled);
}

/** A row: the label cell sticks to the left while the plot scrolls under the playhead. */
/** `group`: what the row is, so a screen reader meets it as a named group of its blocks. */
export function Row({ label, h, children, className, plotClassName, onPlotPointerDown, group }: { label: ReactNode; h: number; children?: ReactNode; className?: string; plotClassName?: string; onPlotPointerDown?: (e: React.PointerEvent<HTMLDivElement>) => void; group?: string }) {
  const a = useAxis();
  return (
    <div className={cn("flex border-b", className)} style={{ height: h }} {...(group ? { role: "group", "aria-label": group } : {})}>
      <div className="sticky left-0 z-20 shrink-0 overflow-hidden border-r bg-card" style={{ width: a.gutter }}>
        {label}
      </div>
      <div className={cn("relative shrink-0", a.origin > 0 && "overflow-hidden", plotClassName)} style={{ width: a.plotW }} onPointerDown={onPlotPointerDown}>
        {children}
      </div>
    </div>
  );
}

/** Scrubs the playhead from a pointer drag on whatever it is spread on. */
export function useScrub() {
  const a = useAxis();
  // While a drag goes: where what it's spread on starts, read as it was pressed.
  const dragging = useRef<(() => number) | null>(null);
  return {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      const left = plotLeft(e.currentTarget);
      dragging.current = left;
      a.seek(a.frameAt(e.clientX, left()));
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const left = dragging.current;
      if (left) a.seek(a.frameAt(e.clientX, left()));
    },
    onPointerUp: () => {
      dragging.current = null;
    },
    onPointerCancel: () => {
      dragging.current = null;
    },
  };
}

/** How far a press on the ruler may be from the playhead and still grab it; how far a press must move to mark a range. */
const GRAB_PX = 6;
const MARK_PX = 3;

/**
 * The time ruler. A click seeks; a drag scrubs. Given `onMark` (the studio), a drag that
 * starts off the playhead marks a range instead, from where it was pressed to the pointer (frames, either
 * order, said as it moves, `onMarkEnd` once let go), while a drag from the playhead still scrubs.
 * `canMark` says, as it's pressed, whether this press may mark (else it scrubs).
 */
export function Ruler({
  label,
  h = 26,
  onMark,
  onMarkEnd,
  canMark,
  calm = false,
}: {
  /** Clock times on it, and a plain handle for the playhead instead of its frame's number. */
  calm?: boolean;
  label?: ReactNode;
  h?: number;
  onMark?: (from: number, to: number, e: React.PointerEvent) => void;
  onMarkEnd?: () => void;
  canMark?: (e: React.PointerEvent) => boolean;
}) {
  const a = useAxis();
  const scale = useScale();
  const playhead = usePlayheadSource();
  const scrub = useScrub();
  // A press that may become a range: where it was, and whether it has moved far enough to be one.
  const mark = useRef<{ from: number; x: number; on: boolean } | null>(null);
  const span = useViewSpan();
  const base = a.origin / a.fps;
  const duration = a.frames / a.fps - base;
  const step = tickStep(duration, Math.max(5, Math.floor(a.plotW / 84)));
  // Only the ticks on screen (a screen either side): at high zoom they'd otherwise be thousands.
  const ticks: number[] = [];
  const first = Math.max(0, Math.floor((visibleSeconds(a, span.from) - base - 1) / step) * step);
  for (let t = first; t <= duration + 1e-6 && a.x((t + base) * a.fps) <= span.to + 60; t += step) ticks.push(+t.toFixed(3));
  const minor = step / 5;
  const minors: number[] = [];
  if (a.pxPerFrame * a.fps * minor > 7) {
    const firstMinor = Math.max(0, Math.floor((visibleSeconds(a, span.from) - base) / minor) * minor);
    for (let t = firstMinor; t <= duration + 1e-6 && a.x((t + base) * a.fps) <= span.to + 60; t += minor) minors.push(+t.toFixed(3));
  }
  const hover = useRef<RulerHoverHandle>(null);
  // Where the ruler starts on screen: read as the pointer comes onto it or presses, not as it moves.
  const left = useRef<(() => number) | null>(null);
  const leftOf = (el: HTMLElement) => (left.current ??= plotLeft(el))();
  return (
    <Row label={label ?? <div className="tc flex h-full items-center px-3 text-[10px] text-muted-foreground">{a.fps} fps · frames snap</div>} h={h} className="bg-white/[0.025]">
      <div
        data-ruler
        className="absolute inset-0 cursor-col-resize touch-none select-none"
        {...scrub}
        onPointerEnter={(e) => {
          left.current = plotLeft(e.currentTarget);
        }}
        onPointerDown={(e) => {
          left.current = plotLeft(e.currentTarget);
          const x = left.current();
          const at = a.frameAt(e.clientX, x);
          mark.current = onMark && (canMark?.(e) ?? true) && Math.abs(e.clientX - x - a.x(playhead.get())) > GRAB_PX ? { from: at, x: e.clientX, on: false } : null;
          scrub.onPointerDown(e);
        }}
        onPointerMove={(e) => {
          const at = a.frameAt(e.clientX, leftOf(e.currentTarget));
          hover.current?.show(at);
          const m = mark.current;
          if (!m) return scrub.onPointerMove(e);
          if (!m.on && Math.abs(e.clientX - m.x) < MARK_PX) return;
          m.on = true;
          onMark?.(m.from, at, e);
        }}
        onPointerUp={() => {
          if (mark.current?.on) onMarkEnd?.();
          mark.current = null;
          scrub.onPointerUp();
        }}
        onPointerCancel={() => {
          if (mark.current?.on) onMarkEnd?.();
          mark.current = null;
          scrub.onPointerCancel();
        }}
        onPointerLeave={() => {
          left.current = null;
          hover.current?.show(null);
        }}
      >
        {/* The last label ends here too: past the plot, it would let the whole edit be scrolled sideways. */}
        <div className="pointer-events-none absolute inset-0 overflow-x-clip">
          {minors.map((t) => (
            <span key={`m${t}`} className="absolute bottom-0 h-1 w-px bg-muted-foreground/30" style={{ left: scale.at((t + base) * a.fps) }} />
          ))}
          {ticks.map((t) => (
            <div key={t} className="absolute inset-y-0" style={{ left: scale.at((t + base) * a.fps) }}>
              <span className="absolute bottom-0 h-2 w-px bg-muted-foreground/60" />
              {calm ? <span className="tc absolute bottom-1 left-1.5 text-xs leading-none text-muted-foreground">{clockOf(t)}</span> : <span className="tc absolute bottom-2.5 left-1 text-[9.5px] text-muted-foreground">{+t.toFixed(2)}s</span>}
            </div>
          ))}
        </div>
        {a.guides.map((g) => (
          <span key={g.label} className="tc absolute top-0.5 -translate-x-1/2 whitespace-nowrap rounded-sm px-1 text-[8.5px] leading-[11px] text-black" style={{ left: a.x(g.frame), background: g.color }}>
            {g.label}
          </span>
        ))}
        <RulerHover ref={hover} />
        <RulerFlag calm={calm} />
      </div>
    </Row>
  );
}

interface RulerHoverHandle {
  /** The frame under the pointer, or null once it's off the ruler. */
  show: (frame: number | null) => void;
}

/**
 * The frame under the pointer: a line on the ruler (unless the playhead is there) and its number, moved
 * by their style as the pointer moves, so hovering renders nothing.
 */
function RulerHover({ ref }: { ref: React.Ref<RulerHoverHandle> }) {
  const a = useAxis();
  const playhead = usePlayheadSource();
  const line = useRef<HTMLSpanElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const frame = useRef<number | null>(null);
  const place = useRef(() => {});
  useLayoutEffect(() => {
    place.current = () => {
      const f = frame.current;
      const l = line.current;
      const t = label.current;
      if (!l || !t) return;
      l.style.display = f === null || f === playhead.get() ? "none" : "";
      t.style.display = f === null ? "none" : "";
      if (f === null) return;
      l.style.transform = `translateX(${a.x(f)}px)`;
      t.style.transform = `translateX(${clampLeft(a.x(f), a.plotW)}px) translateX(-50%)`;
      t.textContent = `f${f - a.origin}`;
    };
    place.current();
    return playhead.subscribe(() => frame.current !== null && place.current());
  }, [a, playhead]);
  useImperativeHandle(ref, () => ({
    show: (f) => {
      frame.current = f;
      place.current();
    },
  }));
  return (
    <>
      <span ref={line} className="pointer-events-none absolute inset-y-0 left-0 w-px bg-foreground/30" style={{ display: "none" }} />
      <span ref={label} className="tc pointer-events-none absolute bottom-0.5 left-0 rounded bg-background/80 px-1 text-[9px] text-muted-foreground" style={{ display: "none" }} />
    </>
  );
}

/** The playhead's frame on its flag atop the ruler, moved and numbered by its style as the playhead moves: no render. */
function RulerFlag({ calm }: { calm: boolean }) {
  const a = useAxis();
  const playhead = usePlayheadSource();
  const flag = useRef<HTMLDivElement>(null);
  const number = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const place = () => {
      const f = playhead.get();
      if (flag.current) flag.current.style.transform = `translateX(${a.x(f)}px) translateX(-50%)`;
      if (number.current) number.current.textContent = String(f - a.origin);
    };
    place();
    return playhead.subscribe(place);
  }, [a, playhead]);
  return (
    <div ref={flag} className="pointer-events-none absolute left-0 top-0">
      {calm ? <div className="mt-2 size-3 rounded-full bg-foreground" /> : <div ref={number} className="tc rounded-b bg-primary px-1.5 pb-px text-[10px] font-semibold leading-[14px] text-primary-foreground" />}
    </div>
  );
}

/** A tick's time as the clock says it: 0:02, and 0:02.5 between whole seconds. */
const clockOf = (t: number): string => {
  const whole = Math.floor(t + 1e-6);
  const rest = +(t - whole).toFixed(2);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}${rest > 0 ? String(rest).slice(1) : ""}`;
};

const clampLeft = (x: number, w: number) => clamp(x, 18, w - 18);

/** The seconds at a pixel of the plot: the inverse of `x`, for where the ruler's ticks start. */
const visibleSeconds = (a: Pick<Axis, "x" | "fps" | "frames">, px: number): number => {
  if (px <= 0) return 0;
  const x0 = a.x(0);
  const perFrame = a.x(1) - x0;
  return Math.max(0, (px - x0) / Math.max(1e-9, perFrame) / a.fps);
};
