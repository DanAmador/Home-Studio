import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useDndMonitor, useDraggable, useDroppable } from "@dnd-kit/core";
import { Diamond, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { isTyping } from "../recipe-editor/controls";
import { fmtSec } from "../recipe-editor/model";
import type { Values } from "../recipe-editor/model";
import { inSpan, Row, useAxis, usePlayheadSource, useViewSpan } from "../recipe-editor/timeline";
import { pressed } from "./keys";
import { copyPhrase, pastePhrase, removeMoments, shiftMoments, type Moment, type NewMoment, type Patch, type Phrase, type Target } from "./moments";
import { useSnapPoints, useStudioDnd, type DragData, type DropData } from "./timeline-dnd";
import { TrackLabel } from "./tracks";

/**
 * A Moments row, on a recipe's page or a composition's: each moment its settings set is a diamond.
 * Click one to pick it and go to it; ⇧ or ⌘ click to pick more, or drag across the row's empty space.
 * Drag a diamond to move it (the picked ones move together), with ⌥ held to copy them there instead.
 * ⌘C copies the picked keys and actions as a phrase, ⌘V puts it in at the playhead, so a run of
 * actions repeats wherever it's wanted (another scene of the same recipe too); ⌘D is both at once,
 * ⌘X cuts, ⌫ takes them out, ⌥← → nudges by a frame (⇧ for ten). A moment from the inspector's
 * palette dropped on the row goes in where it's let go.
 */

// ---- the clipboard: one for the whole page, so a phrase copied in one scene pastes into another

let clip: Phrase | null = null;
const listeners = new Set<() => void>();
const setClip = (p: Phrase | null) => {
  clip = p;
  listeners.forEach((l) => l());
};
/** Something else was copied since: ⌘V is no longer for the moments. */
export const forgetMoments = () => setClip(null);
export const useMomentClipboard = (): Phrase | null =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => clip,
  );

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function MomentLane({
  rowId,
  title,
  hint,
  moments,
  values,
  target,
  write,
  frameOf,
  secOf,
  holds = () => true,
  seek,
  minSec = 0,
  onPicked,
  holdOf,
  extra,
  icon = Diamond,
}: {
  /** Tells this row's drags from another's. */
  rowId: string;
  title: ReactNode;
  hint: string;
  /** The moments the row shows (those the axis holds). */
  moments: Moment[];
  values: Values;
  target: Target;
  write: (patch: Patch) => void;
  /** A clip second's frame on the axis, and back. */
  frameOf: (sec: number) => number;
  secOf: (frame: number) => number;
  /** Whether a second of the clip is on the axis: a paste lands at the playhead only when it's over the clip. */
  holds?: (sec: number) => boolean;
  seek: (sec: number) => void;
  /** The earliest second a moment can be moved to (where the scene starts in its clip). */
  minSec?: number;
  /** Told the ids picked, whenever they change: a page that inspects the one picked. */
  onPicked?: (ids: string[]) => void;
  /** Where a moment's hold ends, in seconds, drawn as a bar from it (a camera action's keyframe, until the next); null for none. */
  holdOf?: (m: Moment, next: Moment | undefined) => number | null;
  /** Drawn over the row's plot, in its own coordinates (the camera's blend slopes). */
  extra?: ReactNode;
  /** The row's icon: a diamond unless said. */
  icon?: LucideIcon;
}) {
  const a = useAxis();
  const span = useViewSpan();
  const { copying, justDragged, dragDx } = useStudioDnd();
  const clipboard = useMomentClipboard();
  // Its moments (actions, keys, camera keyframes) are where a drag snaps to (HomeStudio#102).
  useSnapPoints(`moments:${rowId}`, moments.map((m) => frameOf(m.sec)));
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [live, setLive] = useState<{ dx: number; ids: Set<string> } | null>(null);
  const [band, setBand] = useState<{ x0: number; x1: number } | null>(null);
  // Where a band began, apart from state: a quick click's pointerup comes before the render.
  const bandAt = useRef<{ x0: number; additive: boolean } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const fps = a.fps;
  // Read when a key asks for it, not as it moves: the row isn't drawn again while it plays.
  const playhead = usePlayheadSource();
  const playheadSec = () => {
    const here = secOf(playhead.get());
    return holds(here) ? here : null;
  };

  const picked = moments.filter((m) => sel.has(m.id));
  const told = useRef(onPicked);
  told.current = onPicked;
  useEffect(() => told.current?.([...sel]), [sel]);
  const say = (s: string) => setSaid(s);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(null), 2600);
    return () => clearTimeout(t);
  }, [said]);

  const apply = (r: { patch: Patch; ids: string[] }) => {
    if (Object.keys(r.patch).length === 0) return;
    write(r.patch);
    setSel(new Set(r.ids));
  };
  const groupOf = (m: Moment) => (sel.has(m.id) ? picked : [m]);
  const secsOf = (dx: number) => Math.round(dx / Math.max(0.0001, a.pxPerFrame)) / fps;

  const paste = (phrase: Phrase, at: number, verb: string) => {
    const out = pastePhrase(values, phrase, Math.max(minSec, at), target, fps);
    apply(out);
    say(`${verb} ${plural(out.pasted, "highlight")} at ${fmtSec(Math.max(minSec, at))}${out.left.length ? ` · left ${out.left.join(", ")}` : ""}`);
  };
  const copy = (ms: Moment[]) => {
    const { phrase, left } = copyPhrase(ms);
    if (!phrase) return say(left ? "A lone highlight is a setting: it moves, but doesn't copy" : "Nothing picked");
    setClip(phrase);
    say(`Copied ${plural(phrase.items.length, "highlight")}${left ? ` (${left} lone, left)` : ""}: ⌘V puts them in at the playhead`);
    return phrase;
  };
  const remove = (ms: Moment[]) => {
    const { patch, removed } = removeMoments(values, ms);
    if (removed === 0) return say("A lone highlight is a setting the recipe needs: move it instead");
    write(patch);
    setSel(new Set());
    say(`Took ${plural(removed, "highlight")} out`);
  };

  // ---- keys, ahead of the page's own while this row has something to act on
  const live$ = useRef({ picked, clipboard, playheadSec, copy, paste, remove, apply, values });
  live$.current = { picked, clipboard, playheadSec, copy, paste, remove, apply, values };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      const { picked: ps, clipboard: cb, playheadSec: atNow, copy: cp, paste: pt, remove: rm, apply: ap, values: vs } = live$.current;
      const at = atNow();
      const take = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      if (pressed("moments-paste", e) && cb) {
        take();
        if (at === null) return say("Put the playhead over this clip to paste");
        return pt(cb, at, "Pasted");
      }
      if (ps.length === 0) return;
      if (pressed("moments-copy", e)) return take(), void cp(ps);
      if (pressed("moments-cut", e)) return take(), cp(ps) && rm(ps);
      if (pressed("moments-duplicate", e)) {
        take();
        if (at === null) return say("Put the playhead over this clip to duplicate there");
        const phrase = cp(ps);
        return phrase && pt(phrase, at, "Duplicated");
      }
      if (pressed("moments-remove", e)) return take(), rm(ps);
      if (pressed("moments-let-go", e)) return take(), setSel(new Set());
      if (pressed("moments-move", e)) {
        take();
        return ap(shiftMoments(vs, ps, ((e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1)) / fps, fps));
      }
    };
    // Capture, so a picked moment's ⌫ or ⌘D isn't also the page's (a picked cue's, a mark's).
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [fps]);

  // A pick elsewhere lets these go.
  useEffect(() => {
    if (sel.size === 0) return;
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && !row.current?.contains(t) && !t.closest("[data-keeps-moments]")) setSel(new Set());
    };
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, [sel.size]);

  // While one of this row's diamonds is dragged, the picked ones go with it.
  useDndMonitor({
    onDragMove(e) {
      const d = e.active.data.current as (DragData & { row?: string; moment?: Moment }) | undefined;
      if (d?.row !== rowId || !d.moment) return;
      setLive({ dx: dragDx(d, e.delta.x), ids: new Set(groupOf(d.moment).map((m) => m.id)) });
    },
    onDragEnd: () => setLive(null),
    onDragCancel: () => setLive(null),
  });

  const end = (m: Moment) => ({ dx, copy: asCopy }: { dx: number; copy: boolean }) => {
    const by = secsOf(dx);
    if (by === 0) return;
    const g = groupOf(m);
    if (asCopy) {
      const { phrase, left } = copyPhrase(g);
      if (!phrase) return say("A lone highlight is a setting: it moves, but doesn't copy");
      const first = Math.min(...g.filter((x) => x.kind !== "single").map((x) => x.sec));
      paste(phrase, first + by, "Copied");
      if (left) say(`Copied the keys and actions; ${plural(left, "lone highlight")} stayed`);
      return;
    }
    const lowest = Math.min(...g.map((x) => x.sec));
    apply(shiftMoments(values, g, Math.max(by, minSec - lowest), fps));
  };

  const pick = (m: Moment, e: React.MouseEvent) => {
    if (justDragged()) return;
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      const next = new Set(sel);
      if (next.has(m.id)) next.delete(m.id);
      else next.add(m.id);
      return setSel(next);
    }
    setSel(new Set([m.id]));
    seek(m.sec);
  };

  // A palette's moment dropped on the row, where it's let go.
  const { setNodeRef, node, isOver, active } = useDroppable({
    id: `moments:${rowId}`,
    data: {
      accepts: "new-moment",
      onDropNew: (item: NewMoment, clientX: number) => {
        const left = node.current?.getBoundingClientRect().left ?? 0;
        paste({ items: [{ ...item, rel: 0 }], span: 0 }, secOf(a.frameAt(clientX, left)), "Dropped");
      },
    } satisfies DropData,
  });
  const offered = (active?.data.current as DragData | undefined)?.type === "new-moment";

  // A band dragged across the row's empty space picks what it spans.
  const bandDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    bandAt.current = { x0: x, additive: e.shiftKey || e.metaKey };
    setBand({ x0: x, x1: x });
  };
  const bandMove = (e: React.PointerEvent<HTMLDivElement>) => bandAt.current && setBand({ x0: bandAt.current.x0, x1: e.clientX - e.currentTarget.getBoundingClientRect().left });
  const bandUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = bandAt.current;
    bandAt.current = null;
    setBand(null);
    if (!start) return;
    const x1 = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const [lo, hi] = [Math.min(start.x0, x1), Math.max(start.x0, x1)];
    // A click on the row's empty space goes there, and lets the picked ones go.
    if (hi - lo < 3) {
      if (!start.additive) setSel(new Set());
      return a.seek(a.frameAt(e.clientX, e.currentTarget.getBoundingClientRect().left));
    }
    const inside = moments.filter((m) => {
      const x = a.x(frameOf(m.sec));
      return x >= lo && x <= hi;
    });
    setSel(new Set([...(start.additive ? sel : []), ...inside.map((m) => m.id)]));
  };

  // Actions with words sit higher, their words under them.
  const labelled = moments.some((m) => m.label);
  // A label runs from its moment to the next one's, never over it (HomeStudio#73): one with no room keeps it in its title.
  const xs = moments.map((m) => a.x(frameOf(m.sec))).sort((p, q) => p - q);
  const labelRoom = (m: Moment) => {
    const x = a.x(frameOf(m.sec));
    const next = xs.find((v) => v > x + 0.5);
    return Math.min(112, next === undefined ? 112 : next - x - 10);
  };
  return (
    <Row
      h={labelled ? 42 : 30}
      group={typeof title === "string" ? title : "Highlights"}
      label={
        <TrackLabel icon={icon} hint={hint}>
          {title}
          {picked.length > 0 && <span className="tc ml-1 text-primary">· {picked.length}</span>}
        </TrackLabel>
      }
    >
      <div
        ref={(el) => {
          setNodeRef(el);
          row.current = el;
        }}
        onPointerDown={bandDown}
        onPointerMove={bandMove}
        onPointerUp={bandUp}
        className={cn("absolute inset-0 touch-none transition-colors", offered && "bg-primary/[0.04]", offered && isOver && "bg-primary/15 ring-1 ring-inset ring-primary/60")}
      >
        {band && <div className="pointer-events-none absolute inset-y-1 rounded-sm border border-primary/60 bg-primary/10" style={{ left: Math.min(band.x0, band.x1), width: Math.abs(band.x1 - band.x0) }} />}
        {holdOf &&
          [...moments]
            .sort((p, q) => p.sec - q.sec)
            .map((m, i, all) => {
              const until = holdOf(m, all[i + 1]);
              if (until === null) return null;
              const x0 = a.x(frameOf(m.sec)) + (live?.ids.has(m.id) ? live.dx : 0);
              const x1 = a.x(frameOf(until));
              return x1 > x0 ? <span key={`hold:${m.id}`} className={cn("pointer-events-none absolute h-[3px] rounded-full opacity-60", labelled ? "top-[11.5px]" : "top-1/2 -translate-y-1/2")} style={{ left: x0, width: x1 - x0, background: m.color ?? "var(--primary)" }} /> : null;
            })}
        {extra}
        {live && copying &&
          moments.filter((m) => live.ids.has(m.id) && m.kind !== "single").map((m) => <span key={`ghost:${m.id}`} className="pointer-events-none absolute top-1/2 block size-[10px] -translate-x-1/2 -translate-y-1/2 rotate-45 border border-dashed border-foreground/50 opacity-50" style={{ left: a.x(frameOf(m.sec)), background: m.color }} />)}
        {moments.filter((m) => span.to === Infinity || sel.has(m.id) || !!live?.ids.has(m.id) || inSpan(a, span, frameOf(m.sec), frameOf(m.sec))).map((m) => (
          <MomentDiamond
            labelRoom={labelRoom(m)}
            key={m.id}
            rowId={rowId}
            m={m}
            x={a.x(frameOf(m.sec)) + (live?.ids.has(m.id) ? live.dx : 0)}
            on={sel.has(m.id)}
            dragging={!!live?.ids.has(m.id)}
            copying={copying && !!live?.ids.has(m.id) && m.kind !== "single"}
            snapPx={a.pxPerFrame}
            edges={groupOf(m).map((x) => frameOf(x.sec))}
            liveSec={live?.ids.has(m.id) ? m.sec + secsOf(live.dx) : m.sec}
            onEnd={end(m)}
            onPick={(e) => pick(m, e)}
            labelled={labelled}
          />
        ))}
        {(said || (offered && isOver)) && (
          <span className="pointer-events-none absolute right-2 top-1/2 z-20 max-w-[60%] -translate-y-1/2 truncate rounded bg-background/90 px-1.5 py-0.5 text-[12px] text-muted-foreground shadow" title={said ?? undefined}>
            {offered && isOver ? "Let go to put it in here" : said}
          </span>
        )}
        {clipboard && sel.size === 0 && !said && !offered && (
          <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[12px] text-muted-foreground">⌘V pastes {plural(clipboard.items.length, "highlight")} at the playhead</span>
        )}
      </div>
    </Row>
  );
}

function MomentDiamond({
  rowId,
  m,
  x,
  on,
  dragging,
  copying,
  labelled,
  snapPx,
  edges,
  liveSec,
  onEnd,
  onPick,
  labelRoom,
}: {
  /** Pixels its label may run to the right before the next moment's. */
  labelRoom: number;
  rowId: string;
  m: Moment;
  x: number;
  on: boolean;
  dragging: boolean;
  copying: boolean;
  snapPx: number;
  /** The frames it moves with it: snapped as a drag goes. */
  edges: number[];
  labelled: boolean;
  liveSec: number;
  onEnd: DragData["onEnd"];
  onPick: (e: React.MouseEvent) => void;
}) {
  const { setNodeRef, listeners, attributes } = useDraggable({ id: `moment:${rowId}:${m.id}`, data: { type: "moment", axis: "x", snapPx, edges, onEnd, row: rowId, moment: m } satisfies DragData & { row: string; moment: Moment } });
  return (
    <button
      ref={setNodeRef}
      type="button"
      {...attributes}
      {...listeners}
      onPointerDown={(e) => {
        // Not the row's band, nor the page's scrub.
        e.stopPropagation();
        listeners?.onPointerDown?.(e);
      }}
      onClick={onPick}
      aria-pressed={on}
      aria-label={m.title}
      title={`${m.title} · ${fmtSec(liveSec)} ${m.edited ? " (edited)" : ""}${m.status ? ` · ${m.status === "failed" ? "failed here" : m.status === "not_reached" ? "not reached" : "reached"}` : ""}`}
      className={cn("absolute z-10 grid size-5 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none place-items-center outline-none active:cursor-grabbing", dragging && "z-20")}
      style={{ left: x, top: labelled ? 13 : "50%" }}
    >
      <span
        className={cn(
          "block size-[10px] rotate-45 border transition-transform hover:scale-125",
          m.kind === "single" && "rounded-[2px]",
          m.edited ? "border-primary" : "border-black/60",
          m.status === "failed" && "ring-2 ring-destructive ring-offset-1 ring-offset-background",
          m.status === "not_reached" && "opacity-40",
          on && "scale-125 ring-2 ring-foreground ring-offset-1 ring-offset-background",
          dragging && "scale-125",
        )}
        style={{ background: m.color }}
      />
      {/* Starting at it and running to the next moment, cut short there; none where there's no room. */}
      {m.label && labelRoom >= 18 && <span className="pointer-events-none absolute left-[6px] top-[19px] truncate whitespace-nowrap text-left text-[12px] leading-none text-muted-foreground" style={{ maxWidth: labelRoom }}>{m.label}</span>}
      {copying && <span className="tc absolute -right-1.5 -top-1.5 grid size-3 place-items-center rounded-full bg-primary text-[12px] font-bold leading-none text-black">+</span>}
      {dragging && <span className="tc pointer-events-none absolute -top-4 left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-background/90 px-1 text-[12px] text-foreground shadow">{fmtSec(liveSec)}</span>}
    </button>
  );
}
