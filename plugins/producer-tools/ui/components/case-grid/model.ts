import type { Parameters } from "@homestudio/contract";
import type { ExperimentCase, ShotSummary } from "@homestudio/contract/api";

/**
 * A saved experiment read as a grid: each value its cases vary is a dimension, one runs down the side, one
 * across, and any others filter the table. Each cell is one case, with the newest shot filmed of it (its
 * latest take) or none. Generic: it knows cases, values and shots, never what a producer films.
 */

/** One value the cases vary, with its distinct values in the order the cases first take them. */
export interface GridDim {
  key: string;
  values: unknown[];
}

/** One case of the experiment: where it sits on the grid, what its film sends, and its latest shot. */
export interface GridCase {
  /** The case's name, which names its shot: `<experiment>/<name>`. */
  name: string;
  /** Its value on each dimension, by the dimension's key, as `valueKey` writes it. */
  at: Record<string, string>;
  values: Record<string, unknown>;
  parameters: Parameters;
  /** The newest shot filmed of the case, or null when it hasn't been filmed. */
  shot: ShotSummary | null;
}

export interface CaseGridModel {
  experiment: string;
  /** Only the dimensions whose value changes from case to case. */
  dims: GridDim[];
  cases: GridCase[];
}

/** The dimension that names each case, added only when two cases would otherwise sit in one cell. */
export const CASE_DIM = "case";

/** A value as a key two equal values share. */
export const valueKey = (value: unknown): string => JSON.stringify(value ?? null);

/** A value for people: text as it is, `none` for nothing, anything else as JSON. */
export function valueLabel(value: unknown): string {
  if (value === null || value === undefined || value === "") return "none";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

/** The newest shot of a case of an experiment (a later film of it, `<case>-2`, included), or null. */
export function latestShot(experiment: string, name: string, shots: readonly ShotSummary[]): ShotSummary | null {
  let newest: ShotSummary | null = null;
  for (const s of shots) {
    if (s.group !== experiment || s.case !== name) continue;
    if (!newest || (s.filmedAt ?? "") > (newest.filmedAt ?? "")) newest = s;
  }
  return newest;
}

/** The grid of an experiment's cases (as the engine expands them, in order) over the producer's shots. */
export function caseGrid(experiment: string, cases: readonly ExperimentCase[], shots: readonly ShotSummary[]): CaseGridModel {
  const valuesOf = (c: ExperimentCase): Record<string, unknown> => ({ ...c.values, ...((c as { view?: string }).view !== undefined ? { view: (c as { view?: string }).view } : {}) });
  const keys: string[] = [];
  for (const c of cases) for (const k of Object.keys(valuesOf(c))) if (!keys.includes(k)) keys.push(k);
  let dims: GridDim[] = keys
    .map((key) => {
      const seen = new Map<string, unknown>();
      for (const c of cases) {
        const v = valuesOf(c)[key];
        if (!seen.has(valueKey(v))) seen.set(valueKey(v), v ?? null);
      }
      return { key, values: [...seen.values()] };
    })
    .filter((d) => d.values.length >= 2);
  const at = (c: ExperimentCase, ds: GridDim[]) => Object.fromEntries(ds.map((d) => [d.key, d.key === CASE_DIM && !keys.includes(CASE_DIM) ? valueKey(c.name) : valueKey(valuesOf(c)[d.key])]));
  // Two cases the varied values can't tell apart (they differ by nothing a value says): name the case as a dimension too.
  const places = new Set(cases.map((c) => JSON.stringify(at(c, dims))));
  if (places.size < cases.length && !keys.includes(CASE_DIM)) dims = [{ key: CASE_DIM, values: cases.map((c) => c.name) }, ...dims];
  return {
    experiment,
    dims,
    cases: cases.map((c) => ({ name: c.name, at: at(c, dims), values: c.values, parameters: c.parameters, shot: latestShot(experiment, c.name, shots) })),
  };
}

/** Which dimension runs down the side, which across, and the one value picked of each other. */
export interface GridLayout {
  rows: string;
  cols: string;
  /** By dimension key, the `valueKey` of the value shown; a dimension not named shows its first value. */
  filter: Record<string, string>;
}

/** The layout a grid opens with: its first two dimensions, the rest at their first value. */
export function defaultLayout(model: CaseGridModel): GridLayout {
  return { rows: model.dims[0]?.key ?? "", cols: model.dims[1]?.key ?? "", filter: {} };
}

/** A grid can be drawn when its cases vary at least two values. */
export const isGrid = (model: CaseGridModel): boolean => model.dims.length >= 2;

/** The table a layout draws: its row and column values and the case in each cell (null where no case sits). */
export function tableOf(model: CaseGridModel, layout: GridLayout): { rows: GridDim; cols: GridDim; filters: GridDim[]; cell: (row: unknown, col: unknown) => GridCase | null; shown: GridCase[] } {
  const rows = model.dims.find((d) => d.key === layout.rows) ?? model.dims[0]!;
  const cols = model.dims.find((d) => d.key === layout.cols && d.key !== rows.key) ?? model.dims.find((d) => d.key !== rows.key)!;
  const filters = model.dims.filter((d) => d.key !== rows.key && d.key !== cols.key);
  const picked = Object.fromEntries(filters.map((d) => [d.key, layout.filter[d.key] !== undefined && d.values.some((v) => valueKey(v) === layout.filter[d.key]) ? layout.filter[d.key]! : valueKey(d.values[0])]));
  const shown = model.cases.filter((c) => filters.every((d) => c.at[d.key] === picked[d.key]));
  const byPlace = new Map(shown.map((c) => [`${c.at[rows.key]}\u0000${c.at[cols.key]}`, c]));
  return { rows, cols, filters, shown, cell: (row, col) => byPlace.get(`${valueKey(row)}\u0000${valueKey(col)}`) ?? null };
}

/** What the grid's filter keeps: every cell, the ones with no take, or the takes that did nothing or broke. */
export type CellFilter = "all" | "unfilmed" | "failing";

/** How a cell stands: not filmed, or its take's result (`unmarked` when the take names none). */
export type CellOutcome = "unfilmed" | "unmarked" | "worked" | "nothing" | "broke";

/** A case's outcome, read off its latest take and nothing else. */
export const outcomeOf = (c: GridCase): CellOutcome => (!c.shot ? "unfilmed" : (c.shot.result?.status ?? "unmarked"));

/** Whether the filter keeps a case. */
export const keeps = (filter: CellFilter, c: GridCase): boolean => {
  const o = outcomeOf(c);
  return filter === "all" || (filter === "unfilmed" ? o === "unfilmed" : o === "nothing" || o === "broke");
};

/** How many of the cases stand each way. */
export function countOutcomes(cases: readonly GridCase[]): Record<CellOutcome, number> {
  const n: Record<CellOutcome, number> = { unfilmed: 0, unmarked: 0, worked: 0, nothing: 0, broke: 0 };
  for (const c of cases) n[outcomeOf(c)]++;
  return n;
}
