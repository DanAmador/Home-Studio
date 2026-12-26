import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { StudioDnd } from "./timeline-dnd";
import { LibraryFold, type LibraryFolding, onOpenLibrary } from "./library-events";
import { Fold } from "./inspector-filter";

/**
 * The studio's one page: the library on the left, the picture in the middle with what plays it in a row under it,
 * the settings on the right, and the timeline across the bottom. Whatever is open (a composition, a recipe and
 * its take) fills the same places, and picking something never moves them. The timeline's height is dragged and
 * remembered; the library's panel folds away by pressing its open tab, its tabs staying. One drag and drop context
 * holds it all, so the inspector's palette drops onto the timeline. Claude's drawer, when open, takes the settings'
 * place (T4.1): wider, from under the top bar down beside the timeline, which stays in view.
 */

const TIMELINE_KEY = "homestudio:studio:timeline";
const LIBRARY_KEY = "homestudio:studio:library";
const MIN_TIMELINE = 220;
/** One press of ↑ or ↓ on the separator, and with ⇧. */
const STEP = 16;
const BIG_STEP = 64;

/** Until dragged: 252 px on a window 720 high, 344 on one of 900, never past 520. */
const defaultTimeline = (): number => Math.round(Math.min(520, Math.max(MIN_TIMELINE, 252 + (window.innerHeight - 720) * 0.511)));

/** The side columns: narrower on a small laptop, never so narrow that their text has to shrink. */
const COLUMNS = { rail: "76px", library: "calc(76px + clamp(240px, 20vw - 16px, 272px))", settings: "clamp(264px, 22.5vw - 24px, 300px)", drawer: "clamp(340px, 25vw + 20px, 380px)" };

function remembered(key: string, fallback: number): number {
  try {
    const n = Number(localStorage.getItem(key));
    return Number.isFinite(n) && n > 0 ? n : fallback;
  } catch {
    return fallback;
  }
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* a private window: it's only a convenience */
  }
}

export function StudioShell({ top, library, monitor, transport, inspector, timeline, drawer }: { top: ReactNode; library: ReactNode; monitor: ReactNode; /** The row under the picture: the clock and what plays it. */ transport?: ReactNode; inspector: ReactNode; timeline: ReactNode; drawer?: ReactNode }) {
  const [asked, setHeight] = useState(() => remembered(TIMELINE_KEY, defaultTimeline()));
  const height = Math.max(MIN_TIMELINE, asked);
  const [libraryOpen, setLibraryOpen] = useState(() => remembered(LIBRARY_KEY, 1) === 1);
  const drag = useRef<{ y: number; h: number } | null>(null);
  const shell = useRef<HTMLDivElement>(null);

  // The most the timeline takes: the shell less the top bar, the row under the picture, and a picture still worth looking at.
  const tallest = () => (shell.current?.clientHeight || 900) - 330;
  const clamp = (h: number) => Math.round(Math.max(MIN_TIMELINE, Math.min(tallest(), h)));
  // From the keyboard: ↑ makes the timeline taller, ↓ shorter, Home and End its least and most.
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const step = e.shiftKey ? BIG_STEP : STEP;
    const to = e.key === "ArrowUp" ? height + step : e.key === "ArrowDown" ? height - step : e.key === "Home" ? MIN_TIMELINE : e.key === "End" ? tallest() : null;
    if (to === null) return;
    e.preventDefault();
    e.stopPropagation();
    const next = clamp(to);
    setHeight(next);
    remember(TIMELINE_KEY, String(next));
  };
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, h: height };
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    setHeight(clamp(drag.current.h - (e.clientY - drag.current.y)));
  };
  const onUp = () => {
    if (drag.current) remember(TIMELINE_KEY, String(height));
    drag.current = null;
  };
  const fold = useMemo<LibraryFolding>(
    () => ({
      open: libraryOpen,
      setOpen: (open) => {
        remember(LIBRARY_KEY, open ? "1" : "2");
        setLibraryOpen(open);
      },
    }),
    [libraryOpen],
  );

  // Add ▾ asking for the library (footage, sound) unfolds it.
  useEffect(() => onOpenLibrary(() => fold.setOpen(true)), [fold]);

  return (
    <StudioDnd>
      <div
        ref={shell}
        className="grid grid-cols-1 gap-px bg-border/60 lg:h-[calc(100dvh-var(--header-h,3.5rem))] lg:grid-cols-[var(--lib)_minmax(0,1fr)_var(--insp)] lg:grid-rows-[auto_minmax(0,1fr)_auto_var(--tl)]"
        style={{ "--tl": `${height}px`, "--lib": libraryOpen ? COLUMNS.library : COLUMNS.rail, "--insp": drawer ? COLUMNS.drawer : COLUMNS.settings } as CSSProperties}
      >
        <div className="order-0 min-w-0 bg-background lg:col-span-3">{top}</div>
        <aside aria-label="Library" className="order-5 h-[55vh] min-h-0 overflow-hidden bg-background lg:order-none lg:col-start-1 lg:row-span-2 lg:row-start-2 lg:h-auto">
          <LibraryFold value={fold}>{library}</LibraryFold>
        </aside>
        <section aria-label="Monitor" className={cn("relative order-1 min-h-[320px] min-w-0 overflow-hidden bg-well lg:order-none lg:col-start-2 lg:row-start-2 lg:min-h-0", !transport && "lg:row-span-2")}>
          {monitor}
        </section>
        {transport && <div className="order-2 min-w-0 bg-background lg:order-none lg:col-start-2 lg:row-start-3">{transport}</div>}
        {/* The drawer in the settings' place, down the whole column; they stay mounted, hidden, so their sheets (Project, Export) still open. */}
        {drawer && <div className="order-4 h-[80vh] min-h-0 overflow-hidden bg-card lg:order-none lg:col-start-3 lg:row-span-3 lg:row-start-2 lg:h-auto">{drawer}</div>}
        <aside aria-label="Inspector" hidden={!!drawer} className="order-4 min-h-0 overflow-y-auto bg-background [scrollbar-width:thin] lg:order-none lg:col-start-3 lg:row-span-2 lg:row-start-2">
          {inspector}
        </aside>
        <section aria-label="Timeline" className={cn("relative order-3 flex min-h-[260px] min-w-0 flex-col overflow-hidden bg-background lg:order-none lg:col-start-1 lg:row-start-4 lg:min-h-0", drawer ? "lg:col-span-2" : "lg:col-span-3")}>
          {timeline}
        </section>
        {/* Over the line between the picture and the timeline: it takes no room of its own. */}
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize the timeline (drag, or ↑ ↓)"
          title="Drag to resize the timeline (↑ ↓ when focused)"
          tabIndex={0}
          aria-valuemin={MIN_TIMELINE}
          aria-valuemax={Math.max(MIN_TIMELINE, tallest(), height)}
          aria-valuenow={height}
          aria-valuetext={`${height} pixels tall`}
          onKeyDown={onKey}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          className={cn("group z-30 -mt-1.5 hidden h-2.5 cursor-row-resize touch-none place-items-center self-start outline-none lg:col-start-1 lg:row-start-4 lg:grid", drawer ? "lg:col-span-2" : "lg:col-span-3")}
        >
          <span className="h-[3px] w-12 rounded-full transition-colors group-hover:bg-muted-foreground group-focus-visible:bg-foreground" />
        </div>
      </div>
    </StudioDnd>
  );
}

/** A titled part of a side panel: its name, an optional action, then its body. */
export function Panel({ title, action, children, className, flush, fold }: { title: ReactNode; action?: ReactNode; children: ReactNode; className?: string; flush?: boolean; fold?: { summary?: ReactNode; defaultOpen?: boolean } }) {
  // Folded (the inspector's parts): its title and summary until opened (inspector-filter.tsx).
  if (fold)
    return (
      <Fold title={title} summary={fold.summary} defaultOpen={fold.defaultOpen} className={className}>
        {action && <div className="flex items-center justify-end gap-1">{action}</div>}
        {children}
      </Fold>
    );
  return (
    <section className={cn("border-b px-3.5 py-3", className)}>
      <header className="mb-2 flex min-h-5 items-center gap-2">
        <h2 className="type-body flex items-center gap-1.5">{title}</h2>
        {action && <div className="ml-auto flex items-center gap-1">{action}</div>}
      </header>
      <div className={cn(!flush && "space-y-2 text-xs")}>{children}</div>
    </section>
  );
}

/** The biggest box of `aspect` that fits the element, less `chrome` pixels of height kept for controls. */
export function useFit(aspect: number, chrome = 0, pad = 24) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const W = el.clientWidth - pad * 2;
    const H = el.clientHeight - pad * 2 - chrome;
    if (W <= 0 || H <= 0) return;
    const w = Math.min(W, H * aspect);
    setSize({ w: Math.floor(w), h: Math.floor(w / aspect) });
  }, [aspect, chrome, pad]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, [measure]);
  return { ref, size };
}

/** A breadcrumb step: a link up the hierarchy, or the page's own name in the display face. */
export function Crumb({ href, children, current, title, className }: { href?: string; children: ReactNode; current?: boolean; title?: string; className?: string }) {
  if (current)
    return (
      <span title={title} className={cn("truncate type-lead font-semibold", className)}>
        {children}
      </span>
    );
  return (
    <a href={href} title={title} className={cn("truncate text-xs text-muted-foreground transition-colors hover:text-foreground", className)}>
      {children}
    </a>
  );
}

export const CrumbSep = () => <span className="text-xs text-muted-foreground">/</span>;
