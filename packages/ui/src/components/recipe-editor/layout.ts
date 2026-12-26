import type { CatalogEntry, ParameterSpec, Problem, RecipeSpec } from "@homestudio/contract";
import type { DataColumn } from "@homestudio/contract/api";
import type { LaneHint, RecipeHints, ResultView, Runs, ShotData, Values } from "./hints";

/**
 * How a recipe's parameters lie on the timeline: which lane each sits on and what it is there. The
 * contract is read first, then the producer's hints, then names; nothing here knows a producer.
 */

/** Fields the contract is to grow (issue #13): a parameter's lane, a number that is a clip time, the data column that shows its effect. */
interface ContractExtras {
  track?: string;
  time?: boolean;
  column?: string;
}
const extra = (spec: ParameterSpec): ContractExtras => spec as ParameterSpec & ContractExtras;

/** Lanes the hints give no colour take these, in order. */
const PALETTE = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--lane-6)", "var(--lane-7)", "var(--lane-8)"];
const SECONDS = new Set(["s", "sec", "second", "seconds"]);
/** Columns every data track has, which are the clock rather than something that happened. */
const CLOCK = new Set(["frame", "t"]);

/**
 * keys: a `times` list, a row of keyframes.
 * moment: one number that is a second of the clip, a single keyframe.
 * length: the clip's own length, a keyframe at its end.
 * switch: a set of choices that names lanes, shown as a switch on each lane it can name.
 * prop: anything else, a property of its lane.
 */
export type ParamKind = "keys" | "moment" | "length" | "switch" | "prop";

export interface Lane {
  id: string;
  title: string;
  short: string;
  blurb: string;
  color: string;
  keys: ParameterSpec[];
  moments: ParameterSpec[];
  props: ParameterSpec[];
  /** Switches that can name this lane. */
  switches: ParameterSpec[];
  /** The clip's length, on the lane that holds it. */
  length: ParameterSpec | null;
}

export interface ParamWords {
  label: string;
  /** For a guide on the ruler. */
  short: string;
  /** The tooltip: what it does, then the parameter's own name. */
  hint: string;
}

export interface Layout {
  recipe: RecipeSpec;
  hints: RecipeHints;
  /** The lanes with something on them, in order. */
  lanes: Lane[];
  /** The lane for what spans the whole shot. */
  global: string;
  length: ParameterSpec | null;
  /** The global lane's moments, drawn as guides through every lane. */
  guides: ParameterSpec[];
  lane: (id: string) => Lane | undefined;
  /** The lane a parameter sits on, by its name; a name the recipe doesn't have is the global lane's. */
  laneOf: (name: string) => string;
  kindOf: (spec: ParameterSpec) => ParamKind;
  words: (spec: ParameterSpec, values: Values, catalog: CatalogEntry[] | null) => ParamWords;
  columnWords: (name: string) => string;
  echo: (spec: ParameterSpec, columns: DataColumn[]) => Runs | null;
  columnsOf: (lane: string, columns: DataColumn[]) => DataColumn[];
  result: (lane: string, data: ShotData) => ResultView | null;
  /** What check said about a lane: its parameters' problems, and on the global lane the ones that name none. */
  problemsOf: (lane: string, problems: Problem[]) => Problem[];
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** `crownAt` → "Crown at": the words for a name nobody wrote words for. */
export const sentence = (name: string): string => cap(name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").toLowerCase());

/** A number the contract says is in seconds, or the producer's hints say is a clip second. */
function isClipTime(spec: ParameterSpec, hints: RecipeHints): boolean {
  if (spec.type.kind === "times" || extra(spec).time === true) return true;
  if (spec.type.kind !== "number") return false;
  return (spec.type.unit !== undefined && SECONDS.has(spec.type.unit.toLowerCase())) || hints.isClipTime?.(spec) === true;
}

/** A set of choices every one of which names a lane: on each lane it reads as a switch (`explosive: ["fat", "hidden"]`). */
const isLaneSwitch = (spec: ParameterSpec, laneIds: Set<string>): boolean =>
  spec.type.kind === "choices" && spec.type.options.length > 0 && spec.type.options.every((o) => laneIds.has(o.id));

export function buildLayout(recipe: RecipeSpec, hints: RecipeHints): Layout {
  const specs = recipe.parameters;
  const hinted = hints.lanes(recipe);
  const laneIds = new Set(hinted.map((l) => l.id));
  const byName = new Map(specs.map((s) => [s.name, s]));
  const lengthName = hints.lengthParameter;
  const length = lengthName && byName.get(lengthName)?.type.kind === "number" ? byName.get(lengthName)! : null;

  const kindOf = (spec: ParameterSpec): ParamKind => {
    if (spec === length) return "length";
    if (spec.type.kind === "times") return "keys";
    if (isLaneSwitch(spec, laneIds)) return "switch";
    if (isClipTime(spec, hints)) return "moment";
    return "prop";
  };
  const laneOfSpec = (spec: ParameterSpec): string => extra(spec).track ?? hints.laneOf(spec, recipe);

  // A lane the contract or the hints name that the hints don't list still gets drawn, after theirs.
  const order: LaneHint[] = [...hinted];
  for (const spec of specs) {
    const id = laneOfSpec(spec);
    if (!order.some((l) => l.id === id)) order.push({ id, title: sentence(id), short: id.slice(0, 3).toUpperCase() });
  }
  const global = hints.globalLane && order.some((l) => l.id === hints.globalLane) ? hints.globalLane : order[0]!.id;

  const lanes: Lane[] = order
    .map((h, i): Lane => {
      const mine = specs.filter((s) => laneOfSpec(s) === h.id);
      return {
        id: h.id,
        title: h.title,
        short: h.short,
        blurb: h.blurb ?? "",
        color: h.color ?? PALETTE[i % PALETTE.length]!,
        keys: mine.filter((s) => kindOf(s) === "keys"),
        moments: mine.filter((s) => kindOf(s) === "moment"),
        props: mine.filter((s) => kindOf(s) === "prop"),
        switches: specs.filter((s) => kindOf(s) === "switch" && s.type.kind === "choices" && s.type.options.some((o) => o.id === h.id)),
        length: mine.find((s) => s === length) ?? null,
      };
    })
    .filter((l) => l.id === global || l.keys.length + l.moments.length + l.props.length + l.switches.length > 0 || l.length !== null);
  const laneById = new Map(lanes.map((l) => [l.id, l]));

  const laneOf = (name: string): string => {
    const spec = byName.get(name);
    const id = spec ? laneOfSpec(spec) : global;
    return laneById.has(id) ? id : global;
  };

  const columnsOf = (lane: string, columns: DataColumn[]): DataColumn[] =>
    hints.columnsOf ? hints.columnsOf(lane, columns) : lane === lanes[0]?.id ? columns.filter((c) => !CLOCK.has(c.name)) : [];

  return {
    recipe,
    hints,
    lanes,
    global,
    length,
    guides: laneById.get(global)?.moments ?? [],
    lane: (id) => laneById.get(id),
    laneOf,
    kindOf,
    words: (spec, values, catalog) => {
      const w = hints.words?.(spec, values, catalog) ?? null;
      const label = spec.title ?? w?.label ?? sentence(spec.name);
      const what = w?.hint && w.hint !== label ? `\n\n${w.hint}` : "";
      return { label, short: spec.short ?? w?.short ?? label, hint: `${label}${what}\n\nParameter: ${spec.name}${spec.about ? `\n${spec.about}` : ""}` };
    },
    columnWords: (name) => hints.columnWords?.(name) ?? sentence(name),
    echo: (spec, columns) => {
      const column = extra(spec).column;
      if (column && columns.some((c) => c.name === column && c.type === "boolean")) return { column, when: true, label: `${column} in the tracking data` };
      return hints.echo?.(spec, columns) ?? null;
    },
    columnsOf,
    result: (lane, data) => {
      const hinted = hints.result?.(lane, data);
      if (hinted !== undefined && hinted !== null) return hinted;
      // Generic: the lane's columns, the first that changes drawn as the strip's line.
      const own = columnsOf(lane, data.columns).filter((c) => c.type === "number" || c.type === "boolean");
      if (own.length === 0) return null;
      const line = own.find((c) => c.type === "number" && !c.constant);
      return { heading: "Tracking data", sub: `${own.length} ${own.length === 1 ? "column" : "columns"}`, line: line?.name, rows: own.map((c) => ({ kind: "column", column: c.name })) };
    },
    problemsOf: (lane, problems) => problems.filter((p) => (p.parameter === null || !byName.has(p.parameter) ? lane === global : laneOf(p.parameter) === lane)),
  };
}
