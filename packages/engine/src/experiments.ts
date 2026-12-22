import type { Axes, Experiment, Parameters } from "@homestudio/contract";
import { whyInvalid } from "./validate";

/**
 * An experiment as data (HomeStudio#8, #27): cases, a grid of axes, or every case crossed with the
 * grid. HomeStudio expands it here, names each shot after its case and values, and the queue checks
 * every combination before anything films. Pure: no files, no Editor.
 */

/**
 * The folder names HomeStudio gives: a stricter subset of what a producer may name
 * its own (a case's folder may also hold `_` and `.`, which HomeStudio reads but never writes).
 */
export const SHOT_SEGMENT = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** More combinations than this is a typo in a grid, not a night of filming. */
export const MAX_COMBINATIONS = 100;

export class ExperimentError extends Error {
  constructor(
    message: string,
    /** One line per thing wrong, for people. */
    readonly problems: string[] = [],
  ) {
    super(problems.length ? `${message} ${problems.join(" ")}` : message);
    this.name = "ExperimentError";
  }
}

export interface ExperimentAxis {
  /** The parameter's name, the knob's for a map-valued parameter such as tuning, or the path as written. */
  name: string;
  parameter: string;
  knob: string | null;
  /** For an axis written as a path (`fatHolds[0].build[0].knobs.1.radius`): the steps below its parameter. */
  path?: PathStep[];
  values: unknown[];
}

/** One step of a path below a parameter: an index into a list, or a key of an object. */
export type PathStep = number | string;

/**
 * An axis's key read as a path: a parameter, then `[n]` into a list and `.key` into an object.
 * After `.knobs.` the rest is one knob id, dots and all (`knobs.1.radius`, `knobs.launchers.speed`),
 * as the data-driven steps spec names knobs. A key with no `.` or `[` is a parameter, not a path.
 */
export function axisPath(key: string): { parameter: string; path: PathStep[] } | { fault: string } | null {
  if (!/[.[]/.test(key)) return null;
  const head = /^[A-Za-z_$][\w$]*/.exec(key);
  if (!head) return { fault: "it doesn't start with a parameter's name" };
  const path: PathStep[] = [];
  let rest = key.slice(head[0].length);
  while (rest !== "") {
    const index = /^\[(\d+)\]/.exec(rest);
    if (index) {
      path.push(Number(index[1]));
      rest = rest.slice(index[0].length);
    } else if (rest.startsWith(".") && path.at(-1) === "knobs") {
      if (rest.length === 1) return { fault: `it ends at "knobs" with no knob id` };
      path.push(rest.slice(1));
      rest = "";
    } else {
      const field = /^\.([\w$]+)/.exec(rest);
      if (!field) return { fault: `"${rest}" is neither an [index] nor a .key` };
      path.push(field[1]!);
      rest = rest.slice(field[0].length);
    }
  }
  return { parameter: head[0], path };
}

export interface Combination {
  /** The case's name, which names its shot: `<experiment>/<name>`. */
  name: string;
  /** What it changes, for people: the case's own parameters and its point on the grid. */
  values: Record<string, unknown>;
  /** What its film sends: the fixed parameters, then its view's, then the case's, then the grid's. */
  parameters: Parameters;
  /** The experiment's view it is filmed through (ADR 0003), when its case names one. */
  view?: string;
}

/** `characterHeight` → `character-height`; `1.6` → `1-6`; `""`, null and `[]` → `none`; `{"item":"Bat"}` → `item-bat`. */
export function slug(value: unknown): string {
  const text = typeof value === "string" ? value : value === null || value === undefined ? "" : JSON.stringify(value);
  const s = text
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s === "" ? "none" : s;
}

export function axesOf(axes: Axes): ExperimentAxis[] {
  const out: ExperimentAxis[] = [];
  for (const [parameter, spec] of Object.entries(axes)) {
    const read = axisPath(parameter);
    if (read && "path" in read && Array.isArray(spec)) out.push({ name: parameter, parameter: read.parameter, knob: null, path: read.path, values: spec });
    else if (Array.isArray(spec)) out.push({ name: parameter, parameter, knob: null, values: spec });
    else for (const [knob, values] of Object.entries(spec)) out.push({ name: knob, parameter, knob, values });
  }
  return out;
}

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `root` with the value at `path` replaced, copying each list and object on the way and nothing else. */
function setIn(root: unknown, path: PathStep[], value: unknown): unknown {
  const [step, ...rest] = path;
  if (step === undefined) return value;
  if (typeof step === "number") {
    const copy = [...(root as unknown[])];
    copy[step] = setIn(copy[step], rest, value);
    return copy;
  }
  const map = root as Record<string, unknown>;
  return { ...map, [step]: setIn(map[step], rest, value) };
}

/** Every point of the grid, one value per axis in the order the axes are written. */
function grid(axes: ExperimentAxis[]): unknown[][] {
  return axes.reduce<unknown[][]>((points, axis) => points.flatMap((p) => axis.values.map((v) => [...p, v])), [[]]);
}

function onGrid(parameters: Parameters, axes: ExperimentAxis[], point: unknown[]): Parameters {
  const out: Parameters = { ...parameters };
  axes.forEach((axis, i) => {
    const value = point[i];
    if (axis.path) out[axis.parameter] = setIn(out[axis.parameter], axis.path, value);
    else out[axis.parameter] = axis.knob === null ? value : { ...(isMap(out[axis.parameter]) ? (out[axis.parameter] as Record<string, unknown>) : {}), [axis.knob]: value };
  });
  return out;
}

const kindOf = (v: unknown) => (Array.isArray(v) ? "a list" : v === null ? "null" : isMap(v) ? "an object" : `a ${typeof v}`);

/** Why the axis's path can't be reached in these parameters, naming the part that fails; null when it can. */
function unreachable(parameters: Parameters, axis: ExperimentAxis & { path: PathStep[] }): string | null {
  if (!Object.hasOwn(parameters, axis.parameter)) return `the experiment doesn't set "${axis.parameter}"`;
  let at: unknown = parameters[axis.parameter];
  let where = axis.parameter;
  for (const step of axis.path) {
    if (typeof step === "number") {
      if (!Array.isArray(at)) return `${where} is ${kindOf(at)}, not a list, so it has no [${step}]`;
      if (step >= at.length) return `${where} has ${at.length} ${at.length === 1 ? "entry" : "entries"}, none at [${step}]`;
      at = at[step];
      where += `[${step}]`;
    } else {
      if (!isMap(at)) return `${where} is ${kindOf(at)}, not an object, so it has no "${step}"`;
      if (!Object.hasOwn(at, step)) {
        const has = Object.keys(at).map((k) => `"${k}"`).join(", ") || "nothing";
        return `${where} has no ${where.endsWith(".knobs") ? "knob " : ""}"${step}"; it has ${has}`;
      }
      at = at[step];
      where += `.${step}`;
    }
  }
  return null;
}

/** Whether a case sets what the axis varies: the whole parameter, the knob it varies, or the value at its path, which the grid would overwrite. */
function sets(set: Parameters, axis: ExperimentAxis): boolean {
  if (axis.path) return unreachable(set, { ...axis, path: axis.path }) === null;
  if (!Object.hasOwn(set, axis.parameter)) return false;
  const value = set[axis.parameter];
  return axis.knob === null || !isMap(value) || Object.hasOwn(value, axis.knob);
}

/** The experiment, if the schema accepts it; otherwise what's wrong, in words. */
export function parseExperiment(value: unknown): Experiment {
  if (!isMap(value)) throw new ExperimentError("An experiment is a JSON object.");
  if (!("cases" in value) && !("axes" in value)) throw new ExperimentError("An experiment needs cases, axes, or both.");
  // The branch the shape picks: the schema's `anyOf` would only report on its first.
  const why = whyInvalid("cases" in value ? "ExperimentOfCases" : "ExperimentOfAxes", value);
  if (why) throw new ExperimentError(`The experiment ${why}.`);
  return value as unknown as Experiment;
}

export function expandExperiment(experiment: Experiment): Combination[] {
  const fixed = experiment.fixed ?? {};
  const axes = axesOf(experiment.axes ?? {});
  const problems: string[] = [];
  for (const [key, spec] of Object.entries(experiment.axes ?? {})) {
    const read = axisPath(key);
    if (read && "fault" in read) problems.push(`The axis "${key}" isn't a path HomeStudio reads: ${read.fault}.`);
    else if (read && !Array.isArray(spec)) problems.push(`The axis "${key}" is a path, so its values are a list.`);
  }
  for (const axis of axes) if (axis.values.length === 0) problems.push(`The axis "${axis.name}" has no values.`);
  // An axis's name goes into the shot's name, so two of one name (two parameters' knobs) can't both be told apart there.
  const owners = new Map<string, string[]>();
  for (const axis of axes) owners.set(axis.name, [...(owners.get(axis.name) ?? []), axis.parameter]);
  for (const [name, parameters] of owners) if (parameters.length > 1) problems.push(`The axis "${name}" is in ${parameters.length > 2 ? "all of" : "both"} ${parameters.join(" and ")}.`);
  const views = experiment.views ?? {};
  (experiment.cases ?? []).forEach((c, i) => {
    if (c.name === "") problems.push(`Case ${i + 1} has no name.`);
    // A case is filmed through a view by name; the view's values are the view's, never the case's (ADR 0003).
    if (c.view !== undefined) {
      const view = views[c.view];
      if (!view) problems.push(`The case "${c.name}" names the view "${c.view}", which the experiment doesn't have. It has: ${Object.keys(views).map((v) => `"${v}"`).join(", ") || "none"}.`);
      else {
        for (const p of Object.keys(view)) if (p in c.set) problems.push(`The case "${c.name}" sets "${p}", which its view "${c.view}" sets: a view's values are the view's.`);
        for (const axis of axes) if (axis.parameter in view) problems.push(`The axis "${axis.name}" varies "${axis.parameter}", which the view "${c.view}" of the case "${c.name}" sets.`);
      }
    }
    // A case and a grid that both set a parameter would film the grid's value under the case's name.
    for (const axis of axes) if (sets(c.set, axis)) problems.push(`The case "${c.name}" sets "${axis.path ? axis.name : axis.parameter}", which the axis "${axis.name}" varies.`);
  });
  // A path must reach a value in what each case films: a step's knob is changed, never conjured.
  for (const c of experiment.cases ?? [null]) {
    const base: Parameters = { ...fixed, ...(c?.view !== undefined ? (views[c.view] ?? {}) : {}), ...(c?.set ?? {}) };
    for (const axis of axes) {
      const why = axis.path ? unreachable(base, { ...axis, path: axis.path }) : null;
      if (why) problems.push(`The axis "${axis.name}" can't be reached${c ? ` in the case "${c.name}"` : ""}: ${why}.`);
    }
  }
  if (problems.length) throw new ExperimentError("The experiment can't be expanded.", problems);

  // Count before building anything: a typo'd grid must be refused, not built.
  const count = (experiment.cases?.length ?? 1) * axes.reduce((n, a) => n * a.values.length, 1);
  if (count === 0) throw new ExperimentError("The experiment has nothing to film: no cases and no axes.");
  if (count > MAX_COMBINATIONS) throw new ExperimentError(`The experiment makes ${count} shots; HomeStudio films at most ${MAX_COMBINATIONS} from one experiment.`);

  const points = axes.length ? grid(axes) : [null];
  const pointName = (point: unknown[]) => axes.map((a, i) => `${slug(a.name)}-${slug(point[i])}`).join("-");
  const cases = experiment.cases ?? [null];
  const combos: Combination[] = [];
  for (const c of cases) {
    for (const point of points) {
      const view = c?.view !== undefined ? (views[c.view] ?? {}) : {};
      const base: Parameters = c ? { ...fixed, ...view, ...c.set } : { ...fixed };
      const name = [c?.name, point ? pointName(point) : null].filter((s): s is string => s !== undefined && s !== null).join("-");
      const at = point ? Object.fromEntries(axes.map((a, i) => [a.name, point[i]])) : {};
      combos.push({ name, values: { ...(c?.set ?? {}), ...at }, parameters: point ? onGrid(base, axes, point) : base, ...(c?.view !== undefined ? { view: c.view } : {}) });
    }
  }

  const seen = new Set<string>();
  for (const { name } of combos) {
    if (!SHOT_SEGMENT.test(name)) problems.push(`"${name}" can't name a shot: use lowercase letters, digits and single dashes.`);
    else if (seen.has(name)) problems.push(`Two combinations make the shot "${name}".`);
    seen.add(name);
  }
  if (problems.length) throw new ExperimentError("The experiment can't be expanded.", problems);
  return combos;
}

/**
 * The case a shot of an experiment belongs to. `a-home-run-2` is the case `a-home-run` filmed
 * again, when that case is defined, or is a sibling folder; a defined case keeps its own name.
 */
export function caseOf(shotName: string, defined: ReadonlySet<string>, siblings: ReadonlySet<string>): string {
  if (defined.has(shotName)) return shotName;
  const again = /^(.+)-(\d+)$/.exec(shotName);
  if (again && Number(again[2]) >= 2 && (defined.has(again[1]!) || siblings.has(again[1]!))) return again[1]!;
  return shotName;
}
