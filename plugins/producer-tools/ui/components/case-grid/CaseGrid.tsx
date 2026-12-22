import { useState } from "react";
import { FilmDot } from "../FilmJobs";
import { mediaUrl } from "@/lib/api";
import type { Tone } from "@/lib/films";
import { hrefTo } from "@/lib/route";
import { cn } from "@/lib/utils";
import { tickKey, type CellPhase, type CellState } from "./film";
import { tickedInOrder } from "./short";
import { countOutcomes, defaultLayout, keeps, tableOf, valueKey, valueLabel, type CaseGridModel, type CellFilter, type CellOutcome, type GridCase, type GridLayout } from "./model";

/** Ticking cells, when the grid offers it: the ticks by `<experiment>/<case>`, and each case's film as it goes. */
export interface GridTicking {
  ticks: ReadonlySet<string>;
  onTicks: (next: Set<string>) => void;
  /** By case name. */
  states: ReadonlyMap<string, CellState>;
}

const TONE: Record<CellPhase, Tone> = { waiting: "wait", filming: "run", done: "ok", failed: "bad" };

/** A cell's film state: a dot and its word; a failed one says why on hover. */
function CellBadge({ state }: { state: CellState }) {
  return (
    <span data-phase={state.phase} title={state.why} className={cn("flex items-center gap-1 text-[11px]", state.phase === "failed" ? "text-destructive" : "text-muted-foreground")}>
      <FilmDot tone={TONE[state.phase]} /> {state.label}
    </span>
  );
}

const tickClass = "size-3.5 accent-primary";

const selectClass = "rounded-md border bg-background px-2 py-1 text-xs";

const MARK: Record<"worked" | "nothing" | "broke", { glyph: string; word: string; cls: string }> = {
  worked: { glyph: "✓", word: "Worked", cls: "text-emerald-600 dark:text-emerald-400" },
  nothing: { glyph: "–", word: "Did nothing", cls: "text-amber-600 dark:text-amber-400" },
  broke: { glyph: "✕", word: "Broke", cls: "text-destructive" },
};

const COUNTED: [CellOutcome, string][] = [["worked", "worked"], ["nothing", "did nothing"], ["broke", "broke"], ["unmarked", "no result"], ["unfilmed", "not filmed"]];

const FILTERS: { value: CellFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "unfilmed", label: "Not filmed" },
  { value: "failing", label: "Did nothing or broke" },
];

/** The take's date, as the day it was filmed (`2026-12-01`). */
const filmedDay = (at: string | null) => (at ? at.slice(0, 10) : null);

/** Under a still: the take's result as a mark and a word (the note on hover), then the day it was filmed. A take with no result shows its date only. */
function TakeNote({ shot }: { shot: NonNullable<GridCase["shot"]> }) {
  const mark = shot.result ? MARK[shot.result.status] : null;
  const day = filmedDay(shot.filmedAt);
  if (!mark && !day) return null;
  return (
    <span className="flex flex-wrap items-center justify-between gap-x-1 px-0.5 text-[11px] text-muted-foreground">
      {mark && shot.result ? (
        <span data-result={shot.result.status} title={shot.result.note} className={cn("flex items-center gap-1 whitespace-nowrap font-medium", mark.cls)}>
          <span aria-hidden>{mark.glyph}</span>
          {mark.word}
        </span>
      ) : <span />}
      {day && <time dateTime={shot.filmedAt ?? undefined}>{day}</time>}
    </span>
  );
}

/** One cell: its case's latest take as a still that opens the shot, with how it went and when, or Not filmed. */
export function CaseCell({ producer, item }: { producer: string; item: GridCase }) {
  const shot = item.shot;
  if (!shot) return <span className="flex aspect-video items-center justify-center text-[11px] text-muted-foreground">Not filmed</span>;
  return (
    <div className="space-y-0.5">
      <a href={hrefTo(producer, shot.id)} title={shot.id} className="block overflow-hidden rounded-md border bg-well hover:border-primary">
        {shot.media === "none" ? (
          <span className="tc flex aspect-video items-center justify-center px-2 text-[11px]">{shot.name}</span>
        ) : (
          <img src={mediaUrl("thumb", producer, shot.id, shot.filmedAt)} alt={`Take ${shot.id}`} loading="lazy" className="aspect-video w-full object-cover" />
        )}
      </a>
      <TakeNote shot={shot} />
    </div>
  );
}

/** A saved experiment's cases as a table: one varied value down the side, one across, the others as filters above it. */
export function CaseGrid({ producer, model, ticking }: { producer: string; model: CaseGridModel; ticking?: GridTicking }) {
  const [layout, setLayout] = useState<GridLayout>(() => defaultLayout(model));
  const [show, setShow] = useState<CellFilter>("all");
  const table = tableOf(model, layout);
  const counts = countOutcomes(table.shown);
  const keyOf = (c: GridCase) => tickKey(model.experiment, c.name);
  const ticked = (c: GridCase | null) => !!c && !!ticking?.ticks.has(keyOf(c));
  // Each ticked cell's place in the order it was ticked: the order Make short plays them.
  const order = new Map(ticking ? tickedInOrder(model, ticking.ticks).map((c, i) => [c.name, i + 1] as const) : []);
  /** Ticks every case of a row or column, or unticks them all when every one is ticked already. */
  const tickAll = (cases: GridCase[]) => {
    if (!ticking) return;
    const next = new Set(ticking.ticks);
    const all = cases.every((c) => next.has(keyOf(c)));
    for (const c of cases) if (all) next.delete(keyOf(c));
    else next.add(keyOf(c));
    ticking.onTicks(next);
  };
  const tickOne = (c: GridCase) => tickAll([c]);
  const rowCases = (r: unknown) => table.cols.values.map((c) => table.cell(r, c)).filter((c): c is GridCase => c !== null && keeps(show, c));
  const colCases = (c: unknown) => table.rows.values.map((r) => table.cell(r, c)).filter((x): x is GridCase => x !== null && keeps(show, x));
  const headerTick = (cases: GridCase[], label: string) =>
    ticking && cases.length > 0 ? <input type="checkbox" aria-label={label} className={tickClass} checked={cases.every((c) => ticked(c))} onChange={() => tickAll(cases)} /> : null;
  const pick = (part: "rows" | "cols", key: string) =>
    setLayout((l) => {
      const other = part === "rows" ? l.cols : l.rows;
      // Picking the other side's value swaps the two.
      return key === other ? { ...l, rows: l.cols, cols: l.rows } : { ...l, [part]: key };
    });
  return (
    <div className="space-y-2" data-grid={model.experiment}>
      <p data-counts className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        {COUNTED.map(([o, word]) => (
          <span key={o} data-count={o}>{counts[o]} {word}</span>
        ))}
      </p>
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <label className="flex items-center gap-1.5">
          Down the side
          <select aria-label="Down the side" className={selectClass} value={table.rows.key} onChange={(e) => pick("rows", e.target.value)}>
            {model.dims.map((d) => <option key={d.key} value={d.key}>{d.key}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1.5">
          Across
          <select aria-label="Across" className={selectClass} value={table.cols.key} onChange={(e) => pick("cols", e.target.value)}>
            {model.dims.map((d) => <option key={d.key} value={d.key}>{d.key}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1.5">
          Show
          <select aria-label="Show" className={selectClass} value={show} onChange={(e) => setShow(e.target.value as CellFilter)}>
            {FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
        </label>
        {table.filters.map((d) => (
          <label key={d.key} className="flex items-center gap-1.5">
            {d.key}
            <select aria-label={`Filter ${d.key}`} className={selectClass} value={layout.filter[d.key] ?? valueKey(d.values[0])} onChange={(e) => setLayout((l) => ({ ...l, filter: { ...l.filter, [d.key]: e.target.value } }))}>
              {d.values.map((v) => <option key={valueKey(v)} value={valueKey(v)}>{valueLabel(v)}</option>)}
            </select>
          </label>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="border-separate border-spacing-1 text-xs">
          <thead>
            <tr>
              <th scope="col" className="tc px-2 text-left text-[11px] font-normal text-muted-foreground">
                {table.rows.key} ↓ · {table.cols.key} →
              </th>
              {table.cols.values.map((v) => (
                <th key={valueKey(v)} scope="col" data-col={valueKey(v)} className="tc min-w-28 px-2 text-left font-medium">
                  <span className="flex items-center gap-1.5">
                    {headerTick(colCases(v), `Tick column ${valueLabel(v)}`)}
                    {valueLabel(v)}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.values.map((r) => (
              <tr key={valueKey(r)}>
                <th scope="row" data-row={valueKey(r)} className="tc px-2 text-left font-medium">
                  <span className="flex items-center gap-1.5">
                    {headerTick(rowCases(r), `Tick row ${valueLabel(r)}`)}
                    {valueLabel(r)}
                  </span>
                </th>
                {table.cols.values.map((c) => {
                  const found = table.cell(r, c);
                  const item = found && keeps(show, found) ? found : null;
                  return (
                    <td key={valueKey(c)} data-case={item?.name} data-ticked={ticked(item) || undefined} className={cn("w-32 rounded-md border bg-card/50 p-1 align-top", ticked(item) && "border-primary")}>
                      {item ? (
                        <div className="space-y-1">
                          {ticking && (
                            <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              <input type="checkbox" aria-label={`Tick ${item.name}`} className={tickClass} checked={ticked(item)} onChange={() => tickOne(item)} />
                              {order.has(item.name) && (
                                <span data-order={order.get(item.name)} title="Its place in the short" className="flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">
                                  {order.get(item.name)}
                                </span>
                              )}
                              {ticking.states.get(item.name) ? <CellBadge state={ticking.states.get(item.name)!} /> : null}
                            </label>
                          )}
                          <CaseCell producer={producer} item={item} />
                        </div>
                      ) : (
                        <span className="flex aspect-video items-center justify-center text-[11px] text-muted-foreground">{found ? "" : "—"}</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
