import { useMemo } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { DataRow } from "@homestudio/contract";
import type { DataColumn } from "@homestudio/contract/api";
import { rowAt, runsOfTrue } from "@/lib/track";
import { GHOST_COLORS } from "@/components/recipe-editor/doc";
import type { DataEvent, ResultRow, ResultView } from "@/components/recipe-editor/hints";
import { eventIcon } from "./hints/icons";
import type { Lane } from "@/components/recipe-editor/layout";
import { PlainLabel } from "./plan";
import { DataLanePlot, DataPlot, formatNumber, pointsFor, useValueAt } from "./plots";
import type { StageCtx } from "./stage";
import { Row, usePlayheadFrame, useAxis, useScrub } from "@/components/recipe-editor/timeline";
import { setDataOpen } from "./view";

/** The result: what the shot did, under each lane's keys. One line that opens into the data track's rows. */

const STRIP_H = 30;
const dataH = (names: boolean) => (names ? 30 : 26);

export function Result({ ctx, lane, dataOpen, names }: { ctx: StageCtx; lane: Lane; dataOpen: boolean; names: boolean }) {
  const { shot, data, layout } = ctx;
  const view = useMemo(() => (shot && data.rows.length ? layout.result(lane.id, data) : null), [shot, data, layout, lane.id]);
  if (!view || view.rows.length === 0) return null;
  const n = view.rows.length;
  const tip = `${view.heading}: the shot's own numbers for this lane, in one line.\n${dataOpen ? "Click to fold the rows away." : `Click to open ${n} ${n === 1 ? "row" : "rows"}.`}`;
  return (
    <>
      <Row
        h={STRIP_H}
        className="bg-black/15"
        label={
          <button
            type="button"
            aria-expanded={dataOpen}
            title={tip}
            onClick={() => setDataOpen(lane.id, !dataOpen)}
            className="flex h-full w-full items-center gap-1.5 pl-6 pr-2 text-left outline-none hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-ring"
          >
            {dataOpen ? <ChevronDown className="size-3 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-3 shrink-0 text-muted-foreground" />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[11.5px] leading-[14px] text-foreground/90">{view.heading}</span>
              {names && view.sub && <span className="tc block truncate text-[9.5px] leading-[11px] text-muted-foreground">{view.sub}</span>}
            </span>
            {view.now && <Now ctx={ctx} column={view.now} color={lane.color} />}
            <span className="tc text-[9.5px] text-muted-foreground">
              {n} {n === 1 ? "row" : "rows"}
            </span>
          </button>
        }
      >
        <Strip ctx={ctx} view={view} color={lane.color} />
      </Row>
      {dataOpen && view.rows.map((r) => <DataRowOf key={rowKey(r)} ctx={ctx} row={r} lane={lane} names={names} />)}
    </>
  );
}

const rowKey = (r: ResultRow) => (r.kind === "column" ? r.column : r.kind === "events" ? `events:${r.id}` : `${r.column}:${r.key}`);

/** A column's value at the playhead, beside the strip's heading. */
function Now({ ctx, column, color }: { ctx: StageCtx; column: string; color: string }) {
  const frame = usePlayheadFrame();
  const v = rowAt(ctx.data.rows, frame)?.[column];
  return (
    <span className="tc text-[11px]" style={{ color }} title={`${ctx.layout.columnWords(column)} at the playhead`}>
      {typeof v === "number" ? formatNumber(v) : "—"}
    </span>
  );
}

/** The shot compared, when there is one and comparing is shown: its data is drawn dashed over the page's. */
const comparedRows = (ctx: StageCtx): DataRow[] | undefined => (ctx.compare.shot && ctx.compare.rows.length && ctx.doc.ghosts.length ? ctx.compare.rows : undefined);

/** A lane's whole shot in one line: its main column as a line, runs of another along the bottom, its events as icons. */
function Strip({ ctx, view, color }: { ctx: StageCtx; view: ResultView; color: string }) {
  const a = useAxis();
  const scrub = useScrub();
  const { rows, columns, events } = ctx.data;
  const column = view.line ? columns.find((c) => c.name === view.line) : undefined;
  const other = comparedRows(ctx);
  const points = useMemo(() => (column ? pointsFor(rows, column.name) : []), [rows, column]);
  const points2 = useMemo(() => (column && other ? pointsFor(other, column.name) : null), [other, column]);
  const runs = useMemo(() => (view.runs ? runsOfTrue(pointsFor(rows, view.runs.column, !view.runs.when)) : []), [rows, view.runs]);
  const ticks = view.events ? events.filter(view.events) : [];
  const presence = !column && !view.runs && !view.events ? view.rows.filter((r) => r.kind === "presence") : [];
  return (
    <div className="absolute inset-0 cursor-col-resize touch-none select-none" {...scrub}>
      {column && <DataPlot points={points} column={column} color={color} h={STRIP_H - 6} width={a.plotW} x={a.x} />}
      {column && points2 && <DataPlot points={points2} column={column} color={GHOST_COLORS[1]} h={STRIP_H - 6} width={a.plotW} x={a.x} dashed />}
      {runs.map(([s, t], i) => (
        <span key={i} title={`${view.runs!.label} · frames ${s}–${t}`} className="pointer-events-none absolute bottom-[3px] h-[4px] rounded-[1px]" style={{ left: a.x(s), width: Math.max(2, a.x(t + 1) - a.x(s)), background: color, opacity: 0.55 }} />
      ))}
      {ticks.map((e) => (
        <EventIcon key={e.id} ctx={ctx} event={e} />
      ))}
      {presence.length > 0 && <Presence ctx={ctx} rows={presence} h={STRIP_H} color={color} />}
    </div>
  );
}

const subjectColor = (ctx: StageCtx, e: DataEvent) => ctx.layout.lane(e.subject)?.color ?? "var(--muted-foreground)";
const eventTitle = (ctx: StageCtx, e: DataEvent) => `${ctx.layout.lane(e.subject)?.title ?? e.subject}: ${ctx.eventKinds[e.kind]?.label ?? e.kind} · frame ${e.frame} · ${e.detail}`;

function EventIcon({ ctx, event }: { ctx: StageCtx; event: DataEvent }) {
  const a = useAxis();
  const Icon = eventIcon(ctx.eventKinds[event.kind]?.icon);
  return (
    <span title={eventTitle(ctx, event)} className="pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ left: a.x(event.frame) }}>
      <Icon className="size-3.5" style={{ color: subjectColor(ctx, event) }} />
    </span>
  );
}

/** The frames where `key` of an object column is set, as runs. */
function presenceRuns(rows: DataRow[], column: string, key: string): [number, number][] {
  const runs: [number, number][] = [];
  let start: number | null = null;
  let prev = 0;
  for (const r of rows) {
    const o = r[column] as Record<string, unknown> | null | undefined;
    if (!!o && typeof o === "object" && o[key] != null) {
      if (start === null) start = r.frame;
      prev = r.frame;
    } else if (start !== null) {
      runs.push([start, prev]);
      start = null;
    }
  }
  if (start !== null) runs.push([start, prev]);
  return runs;
}

/** Who is in the picture when: each a bar along the row, stacked. */
function Presence({ ctx, rows: wanted, h, color }: { ctx: StageCtx; rows: Extract<ResultRow, { kind: "presence" }>[]; h: number; color: string }) {
  const a = useAxis();
  const { rows } = ctx.data;
  const runs = useMemo(() => wanted.map((r) => ({ r, runs: presenceRuns(rows, r.column, r.key) })), [wanted, rows]);
  const bar = Math.max(4, Math.floor((h - 8) / Math.max(1, runs.length)) - 2);
  return (
    <>
      {runs.map(({ r, runs: rs }, i) => (
        <div key={rowKey(r)} className="pointer-events-none absolute inset-x-0" style={{ top: 4 + i * (bar + 2), height: bar }}>
          {rs.map(([s, t], j) => (
            <span key={j} title={`${r.label} · frames ${s}–${t}`} className="absolute inset-y-0 rounded-[2px]" style={{ left: a.x(s), width: Math.max(2, a.x(t + 1) - a.x(s)), background: color, opacity: Math.max(0.35, 0.85 - i * 0.2) }} />
          ))}
        </div>
      ))}
    </>
  );
}

/** One row of the opened result: a column, a kind of event, or who is in the picture. */
function DataRowOf({ ctx, row, lane, names }: { ctx: StageCtx; row: ResultRow; lane: Lane; names: boolean }) {
  const h = dataH(names);
  if (row.kind === "column") {
    const column = ctx.data.columns.find((c) => c.name === row.column);
    return column ? <ColumnRow ctx={ctx} column={column} color={lane.color} h={h} names={names} /> : null;
  }
  return (
    <Row h={h} className="bg-black/10" label={<PlainLabel color={lane.color} label={row.label} sub={names ? row.sub : undefined} tip={row.kind === "presence" ? `When ${row.key} of the data track's ${row.column} column is set.` : undefined} />}>
      {row.kind === "events" ? <EventTicks ctx={ctx} filter={row.events} /> : <ScrubPresence ctx={ctx} row={row} h={h} color={lane.color} />}
    </Row>
  );
}

function ScrubPresence({ ctx, row, h, color }: { ctx: StageCtx; row: Extract<ResultRow, { kind: "presence" }>; h: number; color: string }) {
  const scrub = useScrub();
  const one = useMemo(() => [row], [row]);
  return (
    <div className="absolute inset-0 cursor-col-resize touch-none select-none" {...scrub}>
      <Presence ctx={ctx} rows={one} h={h} color={color} />
    </div>
  );
}

function ColumnRow({ ctx, column, color, h, names }: { ctx: StageCtx; column: DataColumn; color: string; h: number; names: boolean }) {
  const frame = usePlayheadFrame();
  const v = useValueAt(ctx.data.rows, column.name, frame);
  const other = comparedRows(ctx);
  const words = ctx.layout.columnWords(column.name);
  return (
    <Row
      h={h}
      className="bg-black/10"
      label={
        <PlainLabel
          color={color}
          label={words}
          sub={names ? `${column.name} · ${column.type === "boolean" ? "on / off" : `${formatNumber(column.min ?? 0)} … ${formatNumber(column.max ?? 0)}`}` : undefined}
          tip={`${words}\n\nData column: ${column.name}`}
          right={
            <span className="tc w-12 text-right text-[11.5px]" style={{ color }}>
              {v}
            </span>
          }
        />
      }
    >
      <DataLanePlot rows={ctx.data.rows} column={column} color={color} h={h} extra={other ? { rows: other, color: GHOST_COLORS[1] } : undefined} />
    </Row>
  );
}

/** One kind of event as ticks along a row, each in its subject's lane colour. */
function EventTicks({ ctx, filter }: { ctx: StageCtx; filter: (e: DataEvent) => boolean }) {
  const a = useAxis();
  const scrub = useScrub();
  return (
    <div className="absolute inset-0 cursor-col-resize touch-none select-none" {...scrub}>
      {ctx.data.events.filter(filter).map((e) => (
        <span key={e.id} title={eventTitle(ctx, e)} className="pointer-events-none absolute inset-y-1.5 w-[3px] -translate-x-1/2 rounded-full" style={{ left: a.x(e.frame), background: subjectColor(ctx, e) }} />
      ))}
    </div>
  );
}
