import type { CatalogEntry, ParameterSpec, ValueTypeSpec } from "@homestudio/contract";
import type { ActionStatus } from "@homestudio/contract/api";
import type { Layout } from "../recipe-editor/layout";
import type { Values } from "../recipe-editor/model";
import { actionsOf, clipSchedules, scheduleSpecs, subjectsFor, type Action, type ScheduleSpec } from "./schedule";

/**
 * The moments a recipe's settings set, as the timeline edits them: a lone moment (the face-off at
 * 5 s), a key of a time row (a hop at 3.8 s), or an action of a schedule (jump · swole at 2 s). They
 * move by the same seconds when several are picked; keys and actions copy and paste, so a phrase of
 * them repeats wherever the playhead is; a lone moment is one setting, so it moves but doesn't copy.
 * Every edit is a patch of the values, by parameter, which the page writes as it writes any edit.
 */

export type MomentKind = "single" | "key" | "action";

export interface Moment {
  /** `param` for a lone moment, `param#index` for a key or an action. */
  id: string;
  param: string;
  kind: MomentKind;
  /** Its place in its parameter's list; -1 for a lone moment. */
  index: number;
  /** Seconds of the clip. */
  sec: number;
  action?: Action;
  color?: string;
  title: string;
  edited: boolean;
  /** An action's status in the case's last verify or film, while it's still the action that run had. */
  status?: ActionStatus;
  /** Words shown under it on its row: an action's, as its last run said them ("Click Play"). */
  label?: string;
}

/** Something a palette drops in: a key of a time row, or an action. */
export type NewMoment = { kind: "key"; param: string } | { kind: "action"; param: string; action: Omit<Action, "t"> };

/** What was copied: each moment's kind and what it does, and how far after the first it comes. */
export interface Phrase {
  items: (NewMoment & { rel: number })[];
  /** From the first to the last, in seconds. */
  span: number;
}

export type Patch = Record<string, unknown>;

/** What a page's settings take: its time rows, and its schedules with their verbs and subjects. */
export interface Target {
  keys: Set<string>;
  schedules: ScheduleSpec[];
}

/**
 * `values` names the clip a take's shot plays, so only its schedule is a target (`clipSchedules`).
 * `entries`, the producer's catalog, names what a provider's verbs act on (`scheduleSpecs`).
 */
export const targetOf = (specs: readonly ParameterSpec[], valueTypes: readonly ValueTypeSpec[], values?: Values, entries?: readonly CatalogEntry[] | null): Target => ({
  keys: new Set(specs.filter((s) => s.type.kind === "times").map((s) => s.name)),
  schedules: clipSchedules(scheduleSpecs(specs, valueTypes, entries), values),
});

/** Seconds onto the clip's frames, at least 0, to a millisecond. */
export const onFrame = (sec: number, fps: number): number => Math.round(Math.max(0, Math.round(sec * fps) / fps) * 1000) / 1000;

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Every moment of a page's settings: each lane's moments and keys in its colour, then each schedule's actions. */
export function momentsOf(
  layout: Pick<Layout, "lanes" | "lane" | "laneOf">,
  specs: readonly ParameterSpec[],
  valueTypes: readonly ValueTypeSpec[],
  values: Values,
  changed: readonly string[],
  words: (spec: ParameterSpec) => string,
): Moment[] {
  const settings = layout.lanes.flatMap((lane) => [
    ...lane.keys.flatMap((s) =>
      ((values[s.name] as number[] | undefined) ?? []).map((sec, index): Moment => ({ id: `${s.name}#${index}`, param: s.name, kind: "key", index, sec, color: lane.color, title: `${lane.title}: ${words(s)}`, edited: changed.includes(s.name) })),
    ),
    ...[...lane.moments, ...(lane.length ? [lane.length] : [])].map((s): Moment => ({ id: s.name, param: s.name, kind: "single", index: -1, sec: Number(values[s.name] ?? 0), color: lane.color, title: `${lane.title}: ${words(s)}`, edited: changed.includes(s.name) })),
  ]);
  const actions = clipSchedules(scheduleSpecs(specs, valueTypes), values).flatMap((s) => {
    const color = layout.lane(layout.laneOf(s.spec.name))?.color;
    return actionsOf(values[s.spec.name]).map((action, index): Moment => ({
      id: `${s.spec.name}#${index}`,
      param: s.spec.name,
      kind: "action",
      index,
      sec: action.t,
      action,
      color,
      title: `${action.do} · ${action.who}${action.hold !== undefined ? ` · held ${action.hold}s` : ""}`,
      edited: changed.includes(s.spec.name),
    }));
  });
  return [...settings, ...actions];
}

/** A list with some of its items changed, back in order of their time, and where those items are now. */
function reorder<T>(list: readonly T[], changed: Map<number, T>, time: (x: T) => number, param: string): { list: T[]; ids: string[] } {
  const tagged = list.map((x, i) => ({ x: changed.get(i) ?? x, mine: changed.has(i) }));
  tagged.sort((a, b) => time(a.x) - time(b.x));
  return { list: tagged.map((t) => t.x), ids: tagged.flatMap((t, i) => (t.mine ? [`${param}#${i}`] : [])) };
}

/** The picked moments all moved by `by` seconds, snapped to frames; and their ids after. */
export function shiftMoments(values: Values, picked: readonly Moment[], by: number, fps: number): { patch: Patch; ids: string[] } {
  const patch: Patch = {};
  const ids: string[] = [];
  for (const [param, ms] of groupBy(picked)) {
    const kind = ms[0]!.kind;
    if (kind === "single") {
      patch[param] = onFrame(Number(values[param] ?? 0) + by, fps);
      ids.push(param);
    } else if (kind === "key") {
      const keys = (values[param] as number[] | undefined) ?? [];
      const out = reorder(keys, new Map(ms.map((m) => [m.index, onFrame(keys[m.index]! + by, fps)])), (k) => k, param);
      patch[param] = out.list;
      ids.push(...out.ids);
    } else {
      const acts = actionsOf(values[param]);
      const out = reorder(acts, new Map(ms.map((m) => [m.index, { ...acts[m.index]!, t: onFrame(acts[m.index]!.t + by, fps) }])), (a) => a.t, param);
      patch[param] = out.list;
      ids.push(...out.ids);
    }
  }
  return { patch, ids };
}

/** The picked keys and actions as a phrase to paste; a lone moment is left, and counted. */
export function copyPhrase(picked: readonly Moment[]): { phrase: Phrase | null; left: number } {
  const copyable = picked.filter((m) => m.kind !== "single");
  if (copyable.length === 0) return { phrase: null, left: picked.length };
  const first = Math.min(...copyable.map((m) => m.sec));
  const items = [...copyable]
    .sort((a, b) => a.sec - b.sec)
    .map((m): NewMoment & { rel: number } => {
      const rel = r3(m.sec - first);
      if (m.kind === "key") return { kind: "key", param: m.param, rel };
      const { t: _t, ...rest } = m.action!;
      return { kind: "action", param: m.param, action: rest, rel };
    });
  return { phrase: { items, span: r3(Math.max(...items.map((i) => i.rel))) }, left: picked.length - copyable.length };
}

/** Why a schedule won't take an action, or null when it will. */
function refuses(s: ScheduleSpec, a: Omit<Action, "t">): string | null {
  if (s.verbs.length > 0 && !s.verbs.includes(a.do)) return `${a.do} isn't one of ${s.verbs.join(", ")}`;
  const subjects = subjectsFor(s, a.do);
  if (subjects && !subjects.includes(a.who)) return `${a.who} isn't one of ${subjects.join(", ")}`;
  return null;
}

/**
 * A phrase put in with its first moment at `at` (seconds of the clip), the rest as far after it as they
 * were. A key goes into the time row of the same name; an action into the schedule of the same name,
 * or the page's only schedule when that name isn't one (a phrase copied from another recipe). What
 * can't go anywhere is left, with why. The ids are the moments put in, where they are after.
 */
export function pastePhrase(values: Values, phrase: Phrase, at: number, target: Target, fps: number): { patch: Patch; ids: string[]; pasted: number; left: string[] } {
  const keys = new Map<string, number[]>();
  const acts = new Map<string, Action[]>();
  const left: string[] = [];
  for (const item of phrase.items) {
    const t = onFrame(at + item.rel, fps);
    if (item.kind === "key") {
      if (!target.keys.has(item.param)) {
        left.push(`a key of ${item.param} (no such row here)`);
        continue;
      }
      keys.set(item.param, [...(keys.get(item.param) ?? []), t]);
      continue;
    }
    const s = target.schedules.find((x) => x.spec.name === item.param) ?? (target.schedules.length === 1 ? target.schedules[0] : undefined);
    if (!s) {
      left.push(`${item.action.do} · ${item.action.who} (no schedule here)`);
      continue;
    }
    const why = refuses(s, item.action);
    if (why) {
      left.push(`${item.action.do} · ${item.action.who} (${why})`);
      continue;
    }
    acts.set(s.spec.name, [...(acts.get(s.spec.name) ?? []), { ...item.action, t }]);
  }
  const patch: Patch = {};
  const ids: string[] = [];
  for (const [param, added] of keys) {
    const before = ((values[param] as number[] | undefined) ?? []).filter((k) => !added.includes(k));
    const out = reorder([...before, ...added], new Map(added.map((k, i) => [before.length + i, k])), (k) => k, param);
    patch[param] = out.list;
    ids.push(...out.ids);
  }
  for (const [param, added] of acts) {
    const before = actionsOf(values[param]);
    const out = reorder([...before, ...added], new Map(added.map((a, i) => [before.length + i, a])), (a) => a.t, param);
    patch[param] = out.list;
    ids.push(...out.ids);
  }
  return { patch, ids, pasted: ids.length, left };
}

/** The picked keys and actions taken out; a lone moment stays, as it's a setting the recipe needs. */
export function removeMoments(values: Values, picked: readonly Moment[]): { patch: Patch; removed: number } {
  const patch: Patch = {};
  let removed = 0;
  for (const [param, ms] of groupBy(picked)) {
    if (ms[0]!.kind === "single") continue;
    const gone = new Set(ms.map((m) => m.index));
    const list = ms[0]!.kind === "key" ? ((values[param] as number[] | undefined) ?? []) : actionsOf(values[param]);
    patch[param] = (list as unknown[]).filter((_, i) => !gone.has(i));
    removed += gone.size;
  }
  return { patch, removed };
}

/** What a palette offers to drop: a key for each time row, and each schedule's verbs with each subject it names. */
export interface PaletteItem {
  key: string;
  label: string;
  group: string;
  color?: string;
  item: NewMoment;
}

/**
 * `entries`, the producer's catalog, gives a provider's verbs their own subjects: a verb whose `who`
 * names a catalog kind offers that kind's entries by title (`select-part`: each part), and one that
 * names none offers `page`.
 */
export function paletteOf(
  layout: Pick<Layout, "lanes" | "lane" | "laneOf">,
  specs: readonly ParameterSpec[],
  valueTypes: readonly ValueTypeSpec[],
  values: Values,
  words: (spec: ParameterSpec) => string,
  entries?: readonly CatalogEntry[] | null,
): PaletteItem[] {
  const keys = layout.lanes.flatMap((lane) => lane.keys.map((s): PaletteItem => ({ key: `key:${s.name}`, label: words(s), group: "Keys", color: lane.color, item: { kind: "key", param: s.name } })));
  const actions = clipSchedules(scheduleSpecs(specs, valueTypes, entries), values).flatMap((s) => {
    const have = actionsOf(values[s.spec.name]);
    const verbs = s.verbs.length > 0 ? s.verbs : [...new Set(have.map((a) => a.do))];
    // An open subject (a web selector) offers the ones the schedule already names.
    const open = s.subjects ?? [...new Set(have.map((a) => a.who))];
    const color = layout.lane(layout.laneOf(s.spec.name))?.color;
    return verbs.flatMap((verb) => {
      const own = s.verbSubjects?.[verb];
      const subjects = own === undefined ? open.map((who) => ({ who, title: who })) : (own ?? [{ who: "page", title: "page" }]);
      return subjects.map(({ who, title }): PaletteItem => ({ key: `act:${s.spec.name}:${verb}:${who}`, label: title, group: verb, color, item: { kind: "action", param: s.spec.name, action: { do: verb, who } } }));
    });
  });
  return [...keys, ...actions];
}

function groupBy(ms: readonly Moment[]): Map<string, Moment[]> {
  const by = new Map<string, Moment[]>();
  for (const m of ms) by.set(m.param, [...(by.get(m.param) ?? []), m]);
  return by;
}
