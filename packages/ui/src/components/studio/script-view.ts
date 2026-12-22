import type { CompositionAudio, ScriptMoment } from "@homestudio/contract/api";

/**
 * How the Script tab is looked at, pure: where a line comes from (each audio track, the scene's own
 * footage, the marks, the comments), which sources and kinds are shown (a solo narrows to one source in one
 * click), and which scene headers are folded. `script-tab.tsx` draws it and keeps it per composition.
 */

/** A line's source: an audio track by its id (`audio:track-a2`), else the footage, the marks or the comments. */
export type SourceKey = `audio:${string}` | "footage" | "mark" | "comment";

/** One source the filter bar offers: its key, its label (a track's own) and the colour its lines carry on their edge. */
export interface ScriptSource {
  key: SourceKey;
  label: string;
  color: string;
}

type Kind = ScriptMoment["kind"];

/** The kinds a line can be, in the order the filter bar lists them. */
export const KINDS: readonly Kind[] = ["sentence", "step", "action", "beat", "mark", "comment"];

/** What the tab shows and how: sources and kinds hidden, whether the scene playing is followed, and the headers opened or closed by hand. */
export interface ScriptView {
  hiddenSources: SourceKey[];
  hiddenKinds: Kind[];
  follow: boolean;
  /** Headers opened by hand, and closed by hand: either wins over follow mode. */
  open: string[];
  closed: string[];
}

export const DEFAULT_VIEW: ScriptView = { hiddenSources: [], hiddenKinds: [], follow: true, open: [], closed: [] };

/** Where `m` comes from. */
export function sourceOf(m: ScriptMoment): SourceKey {
  return m.source.kind === "audio" ? `audio:${m.source.track}` : m.source.kind;
}

const TRACK_COLORS = ["var(--chart-4)", "var(--chart-5)", "var(--chart-2)", "var(--chart-3)", "var(--chart-1)"];
const FIXED_COLORS = { footage: "var(--chart-1)", mark: "var(--chart-3)", comment: "rgb(252 211 77)" } as const;

/**
 * The sources of a cut, in the order the bar lists them: every audio track by its label, then Footage and
 * Marks, and Comments only in Comment mode (`comments`).
 */
export function sourcesOf(audio: CompositionAudio, comments: boolean): ScriptSource[] {
  const tracks = [...audio.tracks].sort((a, b) => a.n - b.n);
  return [
    ...tracks.map((t, i) => ({ key: `audio:${t.id}` as const, label: t.label, color: TRACK_COLORS[i % TRACK_COLORS.length]! })),
    { key: "footage", label: "Footage", color: FIXED_COLORS.footage },
    { key: "mark", label: "Marks", color: FIXED_COLORS.mark },
    ...(comments ? [{ key: "comment" as const, label: "Comments", color: FIXED_COLORS.comment }] : []),
  ];
}

const without = <T>(list: readonly T[], x: T) => list.filter((y) => y !== x);
const toggled = <T>(list: readonly T[], x: T) => (list.includes(x) ? without(list, x) : [...list, x]);

/** One source shown or hidden. */
export const toggleSource = (v: ScriptView, key: SourceKey): ScriptView => ({ ...v, hiddenSources: toggled(v.hiddenSources, key) });

/** Only `key` shown, of `all`; soloing the one already alone shows every source again. */
export function soloSource(v: ScriptView, key: SourceKey, all: readonly SourceKey[]): ScriptView {
  const alone = all.length > 0 && all.every((k) => (k === key) === !v.hiddenSources.includes(k));
  return { ...v, hiddenSources: alone ? [] : all.filter((k) => k !== key) };
}

/** One kind of line shown or hidden. */
export const toggleKind = (v: ScriptView, kind: Kind): ScriptView => ({ ...v, hiddenKinds: toggled(v.hiddenKinds, kind) });

/** Every source and kind shown again; folds and follow are left as they are. */
export const resetFilters = (v: ScriptView): ScriptView => ({ ...v, hiddenSources: [], hiddenKinds: [] });

/** Whether any filter narrows the Script. */
export const filtered = (v: ScriptView) => v.hiddenSources.length > 0 || v.hiddenKinds.length > 0;

/** Which lines the view shows. A new function only when the filters change, so the lines drawn from it are kept. */
export function shows(v: Pick<ScriptView, "hiddenSources" | "hiddenKinds">): (m: ScriptMoment) => boolean {
  const sources = new Set<SourceKey>(v.hiddenSources);
  const kinds = new Set<Kind>(v.hiddenKinds);
  return (m) => !sources.has(sourceOf(m)) && !kinds.has(m.kind);
}

/** "Showing 1 of 5 sources": how many of the offered sources the view shows. */
export function shownCount(v: ScriptView, sources: readonly ScriptSource[]): { shown: number; of: number } {
  return { shown: sources.filter((s) => !v.hiddenSources.includes(s.key)).length, of: sources.length };
}

const KEY = (name: string) => `homestudio.script.${name}`;

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);

/** The view kept for a composition, the default when nothing (or nothing readable) was kept. */
export function readView(storage: Pick<Storage, "getItem">, name: string): ScriptView {
  try {
    const raw = storage.getItem(KEY(name));
    if (!raw) return DEFAULT_VIEW;
    const v = JSON.parse(raw) as Partial<Record<keyof ScriptView, unknown>>;
    return {
      hiddenSources: strings(v.hiddenSources) as SourceKey[],
      hiddenKinds: strings(v.hiddenKinds).filter((k): k is Kind => (KINDS as readonly string[]).includes(k)),
      follow: v.follow !== false,
      open: strings(v.open),
      closed: strings(v.closed),
    };
  } catch {
    return DEFAULT_VIEW;
  }
}

/** Keeps the view for a composition; a store that refuses (full, or blocked) is let be. */
export function writeView(storage: Pick<Storage, "setItem">, name: string, v: ScriptView): void {
  try {
    storage.setItem(KEY(name), JSON.stringify(v));
  } catch {
    /* kept for the page's life only */
  }
}

/**
 * Whether a scene's header is open. A header opened or closed by hand stays so; otherwise, with follow on,
 * it is open exactly when it is on the path of the scene playing (`playing`, outermost first), and with
 * follow off every header is open.
 */
export function isOpen(v: ScriptView, slot: string, playing: readonly string[]): boolean {
  if (v.open.includes(slot)) return true;
  if (v.closed.includes(slot)) return false;
  return !v.follow || playing.includes(slot);
}

/** Every header folded, by hand: follow stops opening them. */
export const collapseAll = (v: ScriptView, all: readonly string[]): ScriptView => ({ ...v, closed: [...all], open: [], follow: false });

/** Every header opened, by hand. */
export const expandAll = (v: ScriptView, all: readonly string[]): ScriptView => ({ ...v, open: [...all], closed: [], follow: false });

/** Follow mode on or off. Turning it on lets go of what was opened or closed by hand, so the scene playing is the one open. */
export const setFollow = (v: ScriptView, on: boolean): ScriptView => (on ? { ...v, follow: true, open: [], closed: [] } : { ...v, follow: false });

/** One header opened or closed by hand. */
export const setOpen = (v: ScriptView, slot: string, open: boolean): ScriptView => ({
  ...v,
  open: open ? [...without(v.open, slot), slot] : without(v.open, slot),
  closed: open ? without(v.closed, slot) : [...without(v.closed, slot), slot],
});
