import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { StudioDnd } from "./timeline-dnd";
import { onOpenLibrary } from "./library-events";
import { Fold } from "./inspector-filter";

/**
 * The studio's one page: a library on the left, the monitor in the middle, the inspector on the right,
 * and the timeline across the bottom, as a video editor lays them out. Whatever is open (a
 * composition, a recipe and its take) fills the same four places, so moving between them never moves
 * the furniture. The timeline's height is dragged and remembered; the library folds away. One drag
 * and drop context holds all four, so the inspector's palette drops onto the timeline. Claude's drawer,
 * when open, docks in the inspector's column (T4.1): wider, from under the top bar down beside the timeline,
 * so nothing it covers is lost and the timeline stays in view.
 */

const TIMELINE_KEY = "homestudio:studio:timeline";
const LIBRARY_KEY = "homestudio:studio:library";
const INSPECTOR_KEY = "homestudio:studio:inspector";
const MIN_TIMELINE = 150;
/** One press of ↑ or ↓ on the separator, and with ⇧. */
const STEP = 16;
const BIG_STEP = 64;

/** Until dragged, the timeline takes two fifths of the window, between 220 and 520 px. */
const defaultTimeline = (): number => Math.round(Math.min(520, Math.max(220, window.innerHeight * 0.4)));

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

export function StudioShell({ top, library, monitor, inspector, timeline, drawer, idle }: { top: ReactNode; library: ReactNode; monitor: ReactNode; inspector: ReactNode; timeline: ReactNode; drawer?: ReactNode; /** Nothing is picked: the inspector has nothing to show, and its column folds so the picture widens. */ idle?: boolean }) {
  const [height, setHeight] = useState(() => remembered(TIMELINE_KEY, defaultTimeline()));
  const [libraryOpen, setLibraryOpen] = useState(() => remembered(LIBRARY_KEY, 1) === 1);
  const [inspectorOpen, setInspectorOpen] = useState(() => remembered(INSPECTOR_KEY, 1) === 1);
  const drag = useRef<{ y: number; h: number } | null>(null);
  const shell = useRef<HTMLDivElement>(null);

  // The most the timeline takes: the shell less the top bar and a monitor still worth looking at.
  const tallest = () => (shell.current?.clientHeight || 900) - 260;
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
  const toggleLibrary = () => {
    setLibraryOpen((o) => {
      remember(LIBRARY_KEY, o ? "2" : "1");
      return !o;
    });
  };

  // Add ▾ asking for the library (footage, sound) unfolds it.
  useEffect(
    () =>
      onOpenLibrary(() =>
        setLibraryOpen((o) => {
          if (!o) remember(LIBRARY_KEY, "1");
          return true;
        }),
      ),
    [],
  );
  const toggleInspector = () => {
    setInspectorOpen((o) => {
      remember(INSPECTOR_KEY, o ? "2" : "1");
      return !o;
    });
  };

  return (
    <StudioDnd>
    <div
      ref={shell}
      className="grid grid-cols-1 gap-px bg-border/60 lg:h-[calc(100dvh-var(--header-h,3.5rem))] lg:grid-cols-[var(--lib)_minmax(0,1fr)_var(--insp)] lg:grid-rows-[auto_minmax(0,1fr)_6px_var(--tl)]"
      style={{ "--tl": `${height}px`, "--lib": libraryOpen ? "272px" : "44px", "--insp": drawer ? "420px" : idle ? "0px" : inspectorOpen ? "348px" : "44px" } as CSSProperties}
    >
      <div className="order-0 bg-background lg:col-span-3">{top}</div>
      <aside aria-label="Library" className="relative order-4 h-[55vh] min-h-0 overflow-hidden bg-background lg:order-none lg:h-auto">
        {libraryOpen ? (
          <div className="flex h-full min-h-0 flex-col">
            {library}
            <button
              type="button"
              onClick={toggleLibrary}
              className="absolute right-1.5 top-1.5 z-10 hidden size-7 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground lg:grid"
              aria-label="Fold the library away"
              title="Fold the library away"
            >
              <PanelLeftClose className="size-4" />
            </button>
          </div>
        ) : (
          <button type="button" onClick={toggleLibrary} className="flex h-full w-full flex-col items-center gap-3 pt-3 text-muted-foreground hover:text-foreground" aria-label="Open the library" title="Open the library">
            <PanelLeftOpen className="size-4" />
            <span className="legend [writing-mode:vertical-rl]">Library</span>
          </button>
        )}
      </aside>
      <section aria-label="Monitor" className="relative order-1 min-h-[320px] min-w-0 overflow-hidden lg:order-none bg-[radial-gradient(ellipse_at_50%_40%,var(--card),var(--well)_70%)]">
        {monitor}
      </section>
      {/* The drawer in the inspector's place, down the whole column; the inspector stays mounted, hidden, so its sheets (Project, Export) still open. */}
      {drawer && <div className="order-3 h-[80vh] min-h-0 overflow-hidden bg-card lg:order-none lg:col-start-3 lg:row-span-3 lg:row-start-2 lg:h-auto">{drawer}</div>}
      {/* Folded, the inspector stays mounted, hidden, so its sheets (Project, Export) still open. */}
      <aside aria-label="Inspector" hidden={!!drawer || idle} className="relative order-3 min-h-0 bg-background lg:order-none">
        <div hidden={!inspectorOpen} className="h-full overflow-y-auto [scrollbar-width:thin] lg:pt-8">
          {inspector}
        </div>
        {inspectorOpen ? (
          <button
            type="button"
            onClick={toggleInspector}
            className="absolute right-1.5 top-1.5 z-10 hidden size-7 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground lg:grid"
            aria-label="Fold the inspector away"
            title="Fold the inspector away"
          >
            <PanelRightClose className="size-4" />
          </button>
        ) : (
          <button type="button" onClick={toggleInspector} className="flex h-full w-full flex-col items-center gap-3 pt-3 text-muted-foreground hover:text-foreground" aria-label="Open the inspector" title="Open the inspector">
            <PanelRightOpen className="size-4" />
            <span className="legend [writing-mode:vertical-rl]">Inspector</span>
          </button>
        )}
      </aside>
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
        className={cn("group hidden cursor-row-resize touch-none items-center justify-center bg-background outline-none focus-visible:bg-primary/40 lg:flex", drawer ? "lg:col-span-2" : "lg:col-span-3")}
      >
        <span className="h-[3px] w-12 rounded-full bg-border transition-colors group-hover:bg-primary/70 group-focus-visible:bg-primary" />
      </div>
      <section aria-label="Timeline" className={cn("relative order-2 flex min-h-[260px] min-w-0 flex-col overflow-hidden bg-background lg:order-none lg:min-h-0", drawer ? "lg:col-span-2" : "lg:col-span-3")}>
        {timeline}
      </section>
    </div>
    </StudioDnd>
  );
}

/** A titled part of a side panel: a small-caps legend, an optional action, then its body. */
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
        <h2 className="legend flex items-center gap-1.5">{title}</h2>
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
      <span title={title} className={cn("font-display truncate text-[22px] leading-none", className)}>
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

/** A two-or-more-way switch in the studio's chip style. */
export function Segmented<T extends string>({ value, options, onChange, label, className }: { value: T; options: { value: T; label: ReactNode; title?: string }[]; onChange: (v: T) => void; label: string; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("inline-flex rounded-md border bg-card/60 p-0.5", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cn("tc rounded px-2 py-0.5 text-[12px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring", o.value === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
