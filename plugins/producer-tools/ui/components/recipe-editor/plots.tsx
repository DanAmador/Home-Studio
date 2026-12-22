import { memo, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import type { DataColumn } from "@homestudio/contract/api";
import type { DataRow } from "@homestudio/contract";
import { decimate, rowAt, runsOfTrue, type Point } from "@/lib/track";
import { cn } from "@/lib/utils";
import { clamp, fmtSec, sortKeys, toFrame, toSec, type Flag } from "@/components/recipe-editor/model";
import { useAxis, useScrub, type Axis } from "@/components/recipe-editor/timeline";

/** What a row of the timeline draws: keyframes you drag, and the data track's numbers. */

/** How close, in pixels, a dragged key must come to a snap target to land on it. */
const SNAP_PX = 6;

// ---------------------------------------------------------------------------------------------------------------------
// Keyframes
// ---------------------------------------------------------------------------------------------------------------------

export interface GhostKeys {
  id: string;
  color: string;
  label: string;
  keys: number[];
}

/** The nearest of `targets` within a few pixels of `frame`, or the frame itself. */
function snapFrame(frame: number, targets: number[] | undefined, a: Axis, off: boolean): { f: number; hit: number | null } {
  if (off || !targets || targets.length === 0) return { f: frame, hit: null };
  const tol = SNAP_PX / a.pxPerFrame;
  let best: number | null = null;
  for (const t of targets) if (Math.abs(t - frame) <= tol && (best === null || Math.abs(t - frame) < Math.abs(best - frame))) best = t;
  return best === null ? { f: frame, hit: null } : { f: best, hit: best };
}

const flagTitle = (fs: Flag[] | undefined) => (fs ?? []).map((f) => `${f.source === "check" ? "Check" : "Outside the clip"}: ${f.message}`).join("\n");

/**
 * A `times` parameter as a row of keyframes. Click an empty spot to add one (and drag to place it), drag a key to retime it,
 * double-click or right-click a key to remove it. Frames always snap; the playhead and the data track's events pull too (Shift: off).
 */
export function KeyPlot({
  name,
  keys,
  onChange,
  color,
  h = 26,
  selected,
  onSelect,
  flags,
  ghosts,
  echo,
  snapTo,
  readOnly,
}: {
  name: string;
  keys: number[];
  onChange: (keys: number[]) => void;
  color: string;
  h?: number;
  selected: number | null;
  onSelect: (i: number | null) => void;
  flags?: Map<number, Flag[]>;
  ghosts?: GhostKeys[];
  /** What the data track says the keys did: runs of frames, drawn under the keys. */
  echo?: { runs: [number, number][]; label: string } | null;
  snapTo?: number[];
  readOnly?: boolean;
}) {
  const a = useAxis();
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ index: number; grab: number } | null>(null);
  const [snapped, setSnapped] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const left = () => ref.current!.getBoundingClientRect().left;
  const rowFlags = flags?.get(-1);
  const frames = keys.map((k) => toFrame(k, a.fps));

  const remove = (i: number) => {
    onChange(keys.filter((_, j) => j !== i));
    onSelect(null);
  };

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (readOnly || e.button !== 0) return;
    ref.current!.setPointerCapture(e.pointerId);
    const { f } = snapFrame(a.frameAt(e.clientX, left()), snapTo, a, e.shiftKey);
    const at = frames.indexOf(f);
    if (at >= 0) {
      onSelect(at);
      drag.current = { index: at, grab: 0 };
    } else {
      const next = [...keys, toSec(f, a.fps)].sort((p, q) => p - q);
      const index = next.indexOf(toSec(f, a.fps));
      onChange(next);
      onSelect(index);
      drag.current = { index, grab: 0 };
    }
    setDragging(true);
  };

  const onKeyPointerDown = (e: React.PointerEvent<HTMLButtonElement>, i: number) => {
    e.stopPropagation();
    if (readOnly || e.button !== 0) return;
    if (e.altKey) return remove(i);
    ref.current!.setPointerCapture(e.pointerId);
    onSelect(i);
    drag.current = { index: i, grab: a.frameAt(e.clientX, left()) - frames[i]! };
    setDragging(true);
  };

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const here = a.frameAt(e.clientX, left());
    if (!d) return setHover(snapFrame(here, snapTo, a, e.shiftKey).f);
    const { f, hit } = snapFrame(clamp(here - d.grab, 0, a.frames), snapTo, a, e.shiftKey);
    setSnapped(hit);
    if (frames[d.index] === f) return;
    const arr = keys.map((k, j) => ({ k: j === d.index ? toSec(f, a.fps) : k, me: j === d.index }));
    arr.sort((p, q) => p.k - q.k || (p.me ? 1 : -1));
    d.index = arr.findIndex((p) => p.me);
    onChange(arr.map((p) => p.k));
    onSelect(d.index);
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    setSnapped(null);
    if (!d) return;
    // Two keys let go on one frame are one key.
    const merged = sortKeys(keys, a.fps);
    if (merged.length !== keys.length) {
      const at = merged.indexOf(keys[d.index]!);
      onChange(merged);
      onSelect(at >= 0 ? at : null);
    }
  };

  const shownGhosts = (ghosts ?? []).flatMap((g) => g.keys.filter((k) => !keys.some((c) => toFrame(c, a.fps) === toFrame(k, a.fps))).map((k) => ({ ...g, k })));

  return (
    <div
      ref={ref}
      className={cn("absolute inset-0 touch-none select-none", readOnly ? "cursor-default" : "cursor-copy", rowFlags && "bg-destructive/[0.08] outline outline-1 -outline-offset-1 outline-destructive/40")}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onPointerLeave={() => setHover(null)}
      title={rowFlags ? flagTitle(rowFlags) : undefined}
      data-row={name}
    >
      <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-foreground/[0.07]" />
      {echo?.runs.map(([s, t], i) => (
        <span key={i} title={echo.label} className="pointer-events-none absolute rounded-[1px]" style={{ left: a.x(s), width: Math.max(2, a.x(t + 1) - a.x(s)), bottom: 2, height: 3, background: color, opacity: 0.8 }} />
      ))}
      {snapped !== null && <span className="pointer-events-none absolute inset-y-0 w-px bg-foreground/70" style={{ left: a.x(snapped) }} />}
      {!dragging && !readOnly && hover !== null && !frames.includes(hover) && (
        <span className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 opacity-40" style={{ left: a.x(hover), top: h / 2 }}>
          <span className="block size-[9px] rotate-45 border border-dashed" style={{ borderColor: color }} />
        </span>
      )}
      {shownGhosts.map((g, i) => (
        <span key={`${g.id}-${i}`} title={`${g.label}: ${fmtSec(g.k)}`} className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2" style={{ left: a.x(toFrame(g.k, a.fps)), top: h / 2 }}>
          <span className="block size-[9px] rotate-45 border-[1.5px] border-dashed bg-transparent" style={{ borderColor: g.color }} />
        </span>
      ))}
      {keys.map((k, i) => {
        const f = frames[i]!;
        const fl = flags?.get(i);
        const bad = fl?.some((x) => x.source === "check");
        const local = !bad && !!fl?.length;
        const on = selected === i;
        return (
          <button
            key={i}
            type="button"
            aria-label={`${name}, key ${i + 1}`}
            aria-pressed={on}
            onPointerDown={(e) => onKeyPointerDown(e, i)}
            // Tabbing to a key picks it, so , and . move it and Delete removes it; Enter takes the playhead there.
            onFocus={() => selected !== i && onSelect(i)}
            onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), a.seek(f))}
            onDoubleClick={(e) => (e.stopPropagation(), !readOnly && remove(i))}
            onContextMenu={(e) => (e.preventDefault(), !readOnly && remove(i))}
            title={`${name} · ${fmtSec(k)} · frame ${f}${fl ? `\n${flagTitle(fl)}` : ""}`}
            className={cn("absolute z-[3] grid size-4 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", readOnly ? "cursor-default" : "cursor-ew-resize")}
            style={{ left: a.x(f), top: h / 2 }}
          >
            <span
              className={cn("block size-[10px] rotate-45 border transition-[box-shadow,transform]", on && "scale-125")}
              style={{
                background: bad ? "var(--destructive)" : `color-mix(in oklch, ${color} ${on ? 100 : 78}%, transparent)`,
                borderColor: local ? "var(--destructive)" : on ? "var(--foreground)" : "rgb(0 0 0 / 0.55)",
                borderStyle: local ? "dashed" : "solid",
                boxShadow: on ? `0 0 0 2px var(--primary), 0 0 10px ${color}` : undefined,
              }}
            />
          </button>
        );
      })}
      {(selected !== null || dragging) &&
        selected !== null &&
        keys[selected] !== undefined &&
        (() => {
          const f = frames[selected]!;
          return (
            <span className="tc pointer-events-none absolute z-[4] -translate-y-1/2 rounded bg-background/85 px-1 text-[9.5px] text-foreground" style={{ left: a.x(f) + 9, top: h / 2 }}>
              {fmtSec(keys[selected]!)} · f{f}
            </span>
          );
        })()}
      {rowFlags && <AlertTriangle className="pointer-events-none absolute right-1 top-1 size-3 text-destructive" />}
    </div>
  );
}

/** A plain number that is a clip second, as one keyframe: the state before it, and after. Drag to retime. */
export function MomentPlot({
  name,
  value,
  onChange,
  color,
  h = 26,
  selected,
  onSelect,
  flags,
  ghosts,
  snapTo,
  range,
}: {
  name: string;
  value: number;
  onChange: (sec: number) => void;
  color: string;
  h?: number;
  selected: boolean;
  onSelect: () => void;
  flags?: Flag[];
  ghosts?: { id: string; color: string; label: string; value: number }[];
  snapTo?: number[];
  /** The most it can be: the clip's end. */
  range: number;
}) {
  const a = useAxis();
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef(false);
  const [snapped, setSnapped] = useState<number | null>(null);
  const f = toFrame(value, a.fps);
  const bad = flags?.some((x) => x.source === "check");
  const local = !bad && !!flags?.length;
  const left = () => ref.current!.getBoundingClientRect().left;
  const move = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const { f: nf, hit } = snapFrame(clamp(a.frameAt(e.clientX, left()), 0, toFrame(range, a.fps)), snapTo, a, e.shiftKey);
    setSnapped(hit);
    if (nf !== f) onChange(toSec(nf, a.fps));
  };
  return (
    <div
      ref={ref}
      className="absolute inset-0 touch-none select-none"
      onPointerMove={move}
      onPointerUp={() => ((drag.current = false), setSnapped(null))}
      onPointerCancel={() => ((drag.current = false), setSnapped(null))}
      title={flags?.length ? flagTitle(flags) : undefined}
    >
      <div className="pointer-events-none absolute top-1/2 h-px -translate-y-1/2 border-t border-dashed border-foreground/25" style={{ left: a.x(0), width: a.x(f) - a.x(0) }} />
      <div className="pointer-events-none absolute top-1/2 h-[5px] -translate-y-1/2 rounded-r-[2px]" style={{ left: a.x(f), width: Math.max(0, a.x(toFrame(range, a.fps)) - a.x(f)), background: `color-mix(in oklch, ${color} 26%, transparent)` }} />
      {snapped !== null && <span className="pointer-events-none absolute inset-y-0 w-px bg-foreground/70" style={{ left: a.x(snapped) }} />}
      {(ghosts ?? [])
        .filter((g) => toFrame(g.value, a.fps) !== f)
        .map((g) => (
          <span key={g.id} title={`${g.label}: ${fmtSec(g.value)}`} className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2" style={{ left: a.x(toFrame(g.value, a.fps)), top: h / 2 }}>
            <span className="block size-[10px] rotate-45 border-[1.5px] border-dashed" style={{ borderColor: g.color }} />
          </span>
        ))}
      <button
        type="button"
        aria-label={`${name}, ${fmtSec(value)}`}
        aria-pressed={selected}
        onPointerDown={(e) => {
          e.stopPropagation();
          ref.current!.setPointerCapture(e.pointerId);
          drag.current = true;
          onSelect();
        }}
        onFocus={() => !selected && onSelect()}
        onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), a.seek(f))}
        title={`${name} · ${fmtSec(value)} · frame ${f}`}
        className="absolute z-[3] grid size-4 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize place-items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        style={{ left: a.x(f), top: h / 2 }}
      >
        <span
          className={cn("block size-[11px] rotate-45 border", selected && "scale-125")}
          style={{
            background: bad ? "var(--destructive)" : color,
            borderColor: local ? "var(--destructive)" : selected ? "var(--foreground)" : "rgb(0 0 0 / 0.55)",
            borderStyle: local ? "dashed" : "solid",
            boxShadow: selected ? `0 0 0 2px var(--primary), 0 0 10px ${color}` : undefined,
          }}
        />
      </button>
      <span className="tc pointer-events-none absolute z-[4] -translate-y-1/2 rounded bg-background/85 px-1 text-[9.5px]" style={{ left: a.x(f) + 10, top: h / 2, color: bad ? "var(--destructive)" : undefined }}>
        {fmtSec(value)}
      </span>
      {flags?.length ? <AlertTriangle className="pointer-events-none absolute right-1 top-1 size-3 text-destructive" /> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The data track as lanes
// ---------------------------------------------------------------------------------------------------------------------

export const pointsFor = (rows: DataRow[], name: string, invert = false): Point[] =>
  rows.flatMap((r) => {
    const v = r[name];
    if (typeof v === "number" && Number.isFinite(v)) return [{ frame: r.frame, value: v }];
    if (typeof v === "boolean") return [{ frame: r.frame, value: (invert ? !v : v) ? 1 : 0 }];
    return [];
  });

export function formatNumber(v: number): string {
  const a = Math.abs(v);
  return a >= 1000 ? v.toFixed(0) : a >= 100 ? v.toFixed(1) : a >= 1 ? v.toFixed(2) : v.toFixed(3);
}

/** One column as a lane. Memoised: only the playhead moves while the clip plays. */
export const DataPlot = memo(function DataPlot({ points, column, color, h, width, x, dashed, opacity = 1 }: { points: Point[]; column: DataColumn; color: string; h: number; width: number; x: (f: number) => number; dashed?: boolean; opacity?: number }) {
  const padY = 4;
  const inner = h - padY * 2;
  let body: ReactNode;
  if (column.type === "boolean") {
    body = runsOfTrue(points).map(([s, e], i) => <rect key={i} x={x(s)} y={padY + 3} width={Math.max(2, x(e + 1) - x(s))} height={inner - 6} rx={2} fill={color} opacity={0.6} />);
  } else {
    const min = column.min ?? 0;
    const max = column.max ?? 1;
    const y = (v: number) => padY + (1 - (v - min) / (max - min || 1)) * inner;
    const drawn = decimate(points, Math.max(1, Math.floor(width / 2)));
    const line = drawn.map((p, i) => `${i ? "L" : "M"}${x(p.frame).toFixed(1)} ${y(p.value).toFixed(1)}`).join("");
    const first = drawn[0];
    const last = drawn[drawn.length - 1];
    body = (
      <>
        {min < 0 && max > 0 && <line x1={0} x2={width} y1={y(0)} y2={y(0)} stroke="var(--muted-foreground)" strokeOpacity={0.3} strokeDasharray="2 4" />}
        {first && last && !dashed && <path d={`${line}L${x(last.frame).toFixed(1)} ${h - padY}L${x(first.frame).toFixed(1)} ${h - padY}Z`} fill={color} opacity={0.1} />}
        <path d={line} fill="none" stroke={color} strokeWidth={1.4} strokeLinejoin="round" strokeDasharray={dashed ? "4 3" : undefined} />
      </>
    );
  }
  return (
    <svg width={width} height={h} className="pointer-events-none absolute inset-0" style={{ opacity }}>
      {body}
    </svg>
  );
});

/** A data lane's plot: scrubs the playhead, as every data lane of an NLE does. */
export function DataLanePlot({ rows, column, color, h, extra, children }: { rows: DataRow[]; column: DataColumn; color: string; h: number; extra?: { rows: DataRow[]; color: string }; children?: ReactNode }) {
  const a = useAxis();
  const scrub = useScrub();
  const points = useMemo(() => pointsFor(rows, column.name), [rows, column.name]);
  const points2 = useMemo(() => (extra ? pointsFor(extra.rows, column.name) : null), [extra, column.name]);
  return (
    <div className="absolute inset-0 cursor-col-resize touch-none select-none" {...scrub}>
      <DataPlot points={points} column={column} color={color} h={h} width={a.plotW} x={a.x} />
      {extra && points2 && <DataPlot points={points2} column={column} color={extra.color} h={h} width={a.plotW} x={a.x} dashed />}
      {children}
    </div>
  );
}

/** The value of a column at the playhead, for its label. */
export function useValueAt(rows: DataRow[], column: string, frame: number): string {
  const r = rowAt(rows, frame);
  const v = r?.[column];
  return typeof v === "number" ? formatNumber(v) : typeof v === "boolean" ? (v ? "ON" : "off") : "—";
}
