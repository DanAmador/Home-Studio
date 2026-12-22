import { memo, useMemo, useRef, useState } from "react";
import { Check, Plus, X } from "lucide-react";
import type { DataColumn } from "@homestudio/contract/api";
import type { DataRow } from "@homestudio/contract";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useElementWidth } from "@/hooks/useElementWidth";
import { decimate, defaultLanes, groupByPrefix, plottable, rowAt, runsOfTrue, tickStep, type Point } from "@/lib/track";
import { cn } from "@/lib/utils";

const GUTTER = 196;
const LANE_H = 52;
const RULER_H = 30;
const PAD_L = 8;
const PAD_R = 16;
const LANE_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--lane-6)", "var(--lane-7)", "var(--lane-8)"];

function formatNumber(v: number): string {
  const a = Math.abs(v);
  return a >= 1000 ? v.toFixed(0) : a >= 100 ? v.toFixed(1) : a >= 1 ? v.toFixed(2) : v.toFixed(3);
}

const pointsFor = (rows: DataRow[], name: string): Point[] =>
  rows.flatMap((r) => {
    const v = r[name];
    if (typeof v === "number" && Number.isFinite(v)) return [{ frame: r.frame, value: v }];
    if (typeof v === "boolean") return [{ frame: r.frame, value: v ? 1 : 0 }];
    return [];
  });

interface LaneGraphProps {
  points: Point[];
  column: DataColumn;
  color: string;
  width: number;
  maxFrame: number;
  top: number;
  odd: boolean;
}

/** One column drawn over the shot's whole length. Memoised: only the playhead moves while the clip plays. */
const LaneGraph = memo(function LaneGraph({ points, column, color, width, maxFrame, top, odd }: LaneGraphProps) {
  const inner = Math.max(1, width - PAD_L - PAD_R);
  const x = (f: number) => PAD_L + (f / maxFrame) * inner;
  const padY = 8;
  const h = LANE_H - padY * 2;
  const bottom = top + padY + h;

  let body: React.ReactNode;
  if (column.type === "boolean") {
    body = runsOfTrue(points).map(([a, b], i) => (
      <rect key={i} x={x(a)} y={top + padY + 4} width={Math.max(2, x(b + 1) - x(a))} height={h - 8} rx={2} fill={color} opacity={0.6} />
    ));
  } else {
    const min = column.min ?? 0;
    const max = column.max ?? 1;
    const y = (v: number) => top + padY + (1 - (v - min) / (max - min || 1)) * h;
    const drawn = decimate(points, Math.max(1, Math.floor(inner / 2)));
    const line = drawn.map((p, i) => `${i ? "L" : "M"}${x(p.frame).toFixed(1)} ${y(p.value).toFixed(1)}`).join("");
    const last = drawn[drawn.length - 1];
    const first = drawn[0];
    body = (
      <>
        {min < 0 && max > 0 && <line x1={PAD_L} x2={PAD_L + inner} y1={y(0)} y2={y(0)} stroke="var(--muted-foreground)" strokeOpacity={0.35} strokeDasharray="2 4" />}
        {first && last && <path d={`${line}L${x(last.frame).toFixed(1)} ${bottom}L${x(first.frame).toFixed(1)} ${bottom}Z`} fill={color} opacity={0.1} />}
        <path d={line} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
      </>
    );
  }
  return (
    <g>
      {odd && <rect x={0} y={top} width={width} height={LANE_H} fill="white" opacity={0.022} />}
      {body}
      <line x1={0} x2={width} y1={top + LANE_H} y2={top + LANE_H} stroke="var(--border)" />
    </g>
  );
});

interface Props {
  rows: DataRow[];
  columns: DataColumn[];
  fps: number;
  frames: number;
  frame: number;
  onSeek: (frame: number) => void;
}

/**
 * The shot's data track, one lane per column against the clip's own timeline, in the manner of an
 * NLE's automation lanes. Each lane has its own scale (a position and a damage count don't share
 * one), the playhead follows the video, and dragging across the lanes scrubs it.
 */
export function DataTrack({ rows, columns, fps, frames, frame, onSeek }: Props) {
  const available = useMemo(() => plottable(columns), [columns]);
  const [lanes, setLanes] = useState<string[]>(() => defaultLanes(columns));
  const [hover, setHover] = useState<number | null>(null);
  const dragging = useRef(false);
  const plotRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(plotRef);

  const maxFrame = Math.max(1, frames - 1);
  const inner = Math.max(1, width - PAD_L - PAD_R);
  const colorOf = (name: string) => LANE_COLORS[Math.max(0, available.findIndex((c) => c.name === name)) % LANE_COLORS.length]!;
  const byName = useMemo(() => new Map(columns.map((c) => [c.name, c])), [columns]);
  const series = useMemo(() => new Map(lanes.map((n) => [n, pointsFor(rows, n)])), [rows, lanes]);

  const x = (f: number) => PAD_L + (f / maxFrame) * inner;
  const frameFrom = (clientX: number) => {
    const rect = plotRef.current!.getBoundingClientRect();
    return Math.min(maxFrame, Math.max(0, Math.round(((clientX - rect.left - PAD_L) / inner) * maxFrame)));
  };

  const shown = hover ?? frame;
  const row = rowAt(rows, shown);
  const height = RULER_H + Math.max(1, lanes.length) * LANE_H;
  const duration = frames / fps;
  const step = tickStep(duration);
  const ticks: number[] = [];
  for (let t = 0; t <= duration + 1e-6; t += step) ticks.push(+t.toFixed(3));

  const toggle = (name: string) => setLanes((l) => (l.includes(name) ? l.filter((n) => n !== name) : [...l, name]));
  const groups = useMemo(() => groupByPrefix(available), [available]);
  const hidden = columns.filter((c) => c.constant && c.type !== "object").length;

  return (
    <section aria-label="Data track" className="rounded-xl border bg-card/50">
      <div className="flex items-center justify-between gap-3 border-b px-4 py-2.5">
        <div className="flex items-baseline gap-3">
          <h2 className="legend">Data track</h2>
          <span className="tc text-[10px] text-muted-foreground">
            {rows.length} rows · {available.length} columns move
          </span>
        </div>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" size="sm" className="h-7 gap-1.5 text-xs">
              <Plus className="size-3" />
              Lanes
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 p-0">
            <Command>
              <CommandInput placeholder="Find a column…" />
              <CommandList className="max-h-80">
                <CommandEmpty>No column by that name.</CommandEmpty>
                {groups.map((g) => (
                  <CommandGroup key={g.prefix} heading={g.prefix}>
                    {g.columns.map((c) => (
                      <CommandItem key={c.name} value={c.name} onSelect={() => toggle(c.name)} className="gap-2">
                        <span className="size-2 shrink-0 rounded-full" style={{ background: colorOf(c.name) }} />
                        <span className="tc truncate text-[11px]">{c.name}</span>
                        <span className="tc ml-auto text-[10px] text-muted-foreground">
                          {c.type === "boolean" ? "on/off" : `${formatNumber(c.min ?? 0)}…${formatNumber(c.max ?? 0)}`}
                        </span>
                        {lanes.includes(c.name) && <Check className="size-3.5 text-primary" />}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ))}
              </CommandList>
              {hidden > 0 && <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">{hidden} columns never change, so they aren't listed.</p>}
            </Command>
          </PopoverContent>
        </Popover>
      </div>

      {lanes.length === 0 ? (
        <p className="px-4 py-10 text-center text-sm text-muted-foreground">No lanes open. Add a column to plot it against the clip.</p>
      ) : (
        <div className="grid" style={{ gridTemplateColumns: `${GUTTER}px minmax(0, 1fr)` }}>
          <div className="border-r">
            <div style={{ height: RULER_H }} className="border-b" />
            {lanes.map((name) => {
              const col = byName.get(name);
              const v = row?.[name];
              return (
                <div key={name} className="group/lane relative flex items-center gap-2.5 border-b px-3" style={{ height: LANE_H }}>
                  <span className="h-6 w-[3px] shrink-0 rounded-full" style={{ background: colorOf(name) }} />
                  <div className="min-w-0 flex-1">
                    <p className="tc truncate text-[11px] text-foreground/90" title={name}>{name}</p>
                    <p className="tc mt-0.5 text-[9.5px] text-muted-foreground">
                      {col?.type === "boolean" ? "on / off" : `${formatNumber(col?.min ?? 0)} … ${formatNumber(col?.max ?? 0)}`}
                    </p>
                  </div>
                  <span className="tc w-14 text-right text-[12px]" style={{ color: colorOf(name) }}>
                    {typeof v === "number" ? formatNumber(v) : typeof v === "boolean" ? (v ? "ON" : "off") : "—"}
                  </span>
                  <button
                    type="button"
                    onClick={() => toggle(name)}
                    className="absolute right-1 top-1 hidden rounded p-0.5 text-muted-foreground hover:text-foreground group-hover/lane:block focus-visible:block"
                    aria-label={`Remove lane ${name}`}
                  >
                    <X className="size-3" />
                  </button>
                </div>
              );
            })}
          </div>

          <div
            ref={plotRef}
            className="relative touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
            style={{ cursor: "col-resize" }}
            role="slider"
            tabIndex={0}
            aria-label="Playhead"
            aria-valuemin={0}
            aria-valuemax={maxFrame}
            aria-valuenow={frame}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              dragging.current = true;
              onSeek(frameFrom(e.clientX));
            }}
            onPointerMove={(e) => {
              const f = frameFrom(e.clientX);
              setHover(f);
              if (dragging.current) onSeek(f);
            }}
            onPointerUp={() => (dragging.current = false)}
            onPointerCancel={() => (dragging.current = false)}
            onPointerLeave={() => !dragging.current && setHover(null)}
          >
            {width > 0 && (
              <svg width={width} height={height} className="block">
                {/* ruler */}
                <rect x={0} y={0} width={width} height={RULER_H} fill="white" opacity={0.025} />
                <line x1={0} x2={width} y1={RULER_H} y2={RULER_H} stroke="var(--border)" />
                {ticks.map((t) => (
                  <g key={t}>
                    <line x1={x(t * fps)} x2={x(t * fps)} y1={RULER_H - 6} y2={RULER_H} stroke="var(--muted-foreground)" strokeOpacity={0.6} />
                    <line x1={x(t * fps)} x2={x(t * fps)} y1={RULER_H} y2={height} stroke="var(--border)" strokeOpacity={0.55} />
                    {/* a label that would run off the right edge hangs left of its tick instead */}
                    <text
                      x={x(t * fps) + (x(t * fps) > width - 34 ? -4 : 4)}
                      textAnchor={x(t * fps) > width - 34 ? "end" : "start"}
                      y={RULER_H - 10}
                      fontSize={9.5}
                      fill="var(--muted-foreground)"
                      fontFamily="var(--font-mono)"
                    >
                      {+t.toFixed(2)}s
                    </text>
                  </g>
                ))}
                {lanes.map((name, i) => (
                  <LaneGraph
                    key={name}
                    points={series.get(name) ?? []}
                    column={byName.get(name)!}
                    color={colorOf(name)}
                    width={width}
                    maxFrame={maxFrame}
                    top={RULER_H + i * LANE_H}
                    odd={i % 2 === 1}
                  />
                ))}
                {/* hover */}
                {hover !== null && hover !== frame && (
                  <line x1={x(hover)} x2={x(hover)} y1={RULER_H} y2={height} stroke="var(--foreground)" strokeOpacity={0.35} strokeDasharray="3 3" />
                )}
                {/* playhead */}
                <line x1={x(frame)} x2={x(frame)} y1={0} y2={height} stroke="var(--primary)" strokeWidth={1.5} />
                <g transform={`translate(${Math.min(Math.max(x(frame) - 20, 2), width - 42)} 3)`}>
                  <rect width={40} height={16} rx={3} fill="var(--primary)" />
                  <text x={20} y={11.5} textAnchor="middle" fontSize={10} fontWeight={600} fill="var(--primary-foreground)" fontFamily="var(--font-mono)">
                    {frame}
                  </text>
                </g>
              </svg>
            )}
          </div>
        </div>
      )}
      <div className={cn("flex items-center justify-between border-t px-4 py-2", lanes.length === 0 && "hidden")}>
        <p className="tc text-[10px] text-muted-foreground">Drag across the lanes to scrub. Each lane has its own scale.</p>
        {hover !== null && hover !== frame && <p className="tc text-[10px] text-muted-foreground">reading frame {hover}</p>}
      </div>
    </section>
  );
}
