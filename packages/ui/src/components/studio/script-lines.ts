import { placedLeaves, sceneOf } from "@homestudio/contract/scenes";
import type { CompositionShot, Mention, ScriptMoment, TimeRange } from "@homestudio/contract/api";
import { trimmedOut } from "./composition-helpers";

/**
 * The Script tab's logic (T3.2), pure: the composition's moments grouped by scene, the line under the
 * playhead, the range a pick of lines makes (D-6: a moment with no length runs to the next one), the
 * moment before or after the playhead, and a moment as a mention. `script-tab.tsx` draws it.
 */

/** A scene as the Script reads it: its slot, its title, where it starts and how long it plays (seconds of the composition), and the scenes it holds. */
export interface SceneSpan {
  slot: string;
  title: string;
  start: number;
  seconds: number;
  scenes?: SceneSpan[];
}

/** One scene of the Script: its header, and its lines or its scenes' groups, in the order they play. */
export interface ScriptGroup extends SceneSpan {
  /** The lines of a scene that plays something (a holding scene has none of its own: they are under its groups). */
  lines: ScriptMoment[];
  /** The scene slots from the top level down to this one, as a moment's `path` reads. */
  path: string[];
  /** How many levels below the one the Script shows: 0 for its own scenes. */
  depth: number;
  groups: ScriptGroup[];
  /** The lines under it, its scenes' too, after the filter. */
  count: number;
}

/** What the Script is scoped to: the level the studio is inside (`path`, scene slots outermost first) and its span, seconds of the composition. */
export interface ScriptScope {
  path: string[];
  from: number;
  to: number;
}

const EPS = 1e-6;
const CAPTION_TOL = 1e-4;

const KIND_ORDER: Record<ScriptMoment["kind"], number> = { sentence: 0, step: 1, action: 2, beat: 3, mark: 4, comment: 5 };
const TITLE_KIND: Partial<Record<ScriptMoment["kind"], number>> = { step: 0, beat: 1, action: 2 };
const CAPTION_SKIP = new Set<ScriptMoment["kind"]>(["comment", "mark"]);

/** A caption cue placed on the composition's timeline, ready to match against Script lines. */
export interface PlacedCaption {
  slot: string;
  id: string;
  start: number;
  text: string;
  part: string | null;
}

/**
 * A scene's display title in the Script: its own `copy.title`, else the scene's first step, beat or
 * action text, else its first caption's words, else `"Scene n"`. Never its raw slot id.
 */
export function sceneTitle(scene: CompositionShot, moments: readonly ScriptMoment[], n = 1): string {
  const titled = scene.copy?.title?.trim();
  if (titled) return titled;
  const firstLine = moments
    .filter((m) => (m.slot === scene.slot || m.path?.includes(scene.slot)) && m.kind in TITLE_KIND && m.text.trim() !== "")
    .sort((a, b) => a.at - b.at || TITLE_KIND[a.kind]! - TITLE_KIND[b.kind]!)[0];
  if (firstLine) return firstLine.text.trim();
  const captionEl = [...(scene.elements ?? [])]
    .filter((e) => e.kind === "caption" && e.props?.hidden === undefined)
    .sort((a, b) => a.start - b.start)
    .map((e) => e.words?.map((w) => w.text.trim()).filter(Boolean).join(" ") || e.props?.label?.trim() || "")
    .find(Boolean);
  if (captionEl) return captionEl;
  const captionCue = [...(scene.cues ?? [])]
    .filter((c) => c.kind === "caption")
    .sort((a, b) => a.start - b.start)
    .map((c) => c.text.trim())
    .find(Boolean);
  if (captionCue) return captionCue;
  return `Scene ${n}`;
}

/** The scenes as the Script reads them, every level, starts absolute (a holding scene's scenes carry starts from its own). */
export function spansOf(top: readonly CompositionShot[], moments: readonly ScriptMoment[] = []): SceneSpan[] {
  const walk = (level: readonly CompositionShot[], from: number): SceneSpan[] =>
    level.map((s, i) => {
      const start = from + s.start;
      return {
        slot: s.slot,
        title: sceneTitle(s, moments, i + 1),
        start,
        seconds: s.seconds,
        ...(s.scenes ? { scenes: walk(s.scenes, start) } : {}),
      };
    });
  return walk(top, 0);
}

/** Every visible caption cue of the composition's leaf scenes, with its composition start time and editable text part. */
export function captionsOf(shots: readonly CompositionShot[]): PlacedCaption[] {
  const out: PlacedCaption[] = [];
  for (const s of placedLeaves(shots)) {
    for (const e of s.elements ?? []) {
      if (e.kind !== "caption" || trimmedOut(e, s)) continue;
      const main = e.words.find((w) => w.part === null) ?? e.words.find((w) => w.part === "title") ?? e.words.find((w) => w.text.trim()) ?? e.words[0];
      const text = main?.text ?? e.props?.label ?? "";
      out.push({ slot: s.slot, id: e.id, start: s.start + e.start, text, part: main?.part ?? null });
    }
  }
  return out;
}

/**
 * Maps each line id to the first caption whose composition start falls in that line's stretch
 * (`at` up to the next line's `at` in the same scene, or the end of the scene for the last line).
 */
export function captionsOnLines<T extends { slot: string; id: string; start: number; text: string }>(
  lines: readonly ScriptMoment[],
  captions: readonly T[],
): Map<string, T> {
  const out = new Map<string, T>();
  if (lines.length === 0 || captions.length === 0) return out;
  const bySlot = new Map<string, ScriptMoment[]>();
  for (const l of lines) {
    if (CAPTION_SKIP.has(l.kind)) continue;
    const list = bySlot.get(l.slot) ?? [];
    list.push(l);
    bySlot.set(l.slot, list);
  }
  const capsBySlot = new Map<string, T[]>();
  for (const c of captions) {
    const list = capsBySlot.get(c.slot) ?? [];
    list.push(c);
    capsBySlot.set(c.slot, list);
  }
  for (const [slot, slotLines] of bySlot) {
    const slotCaps = capsBySlot.get(slot);
    if (!slotCaps?.length) continue;
    const orderedLines = [...slotLines].sort((a, b) => a.at - b.at || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
    const orderedCaps = [...slotCaps].sort((a, b) => a.start - b.start);
    for (const cap of orderedCaps) {
      for (let i = 0; i < orderedLines.length; i++) {
        const cur = orderedLines[i]!;
        const next = orderedLines[i + 1];
        if (cap.start >= cur.at - CAPTION_TOL && (!next || cap.start < next.at - CAPTION_TOL)) {
          if (!out.has(cur.id)) out.set(cur.id, cap);
          break;
        }
      }
    }
  }
  return out;
}

/**
 * The scope the studio's `in=` path names, over the composition's scenes: the scenes it follows, outermost
 * first (a step that names nothing ends the walk, and so does one that plays something), and its span: the
 * last scene's own, or the span `inside` gives for an element gone into inside that scene. Null at the top level.
 */
export function scopeOf(top: readonly CompositionShot[], path: readonly string[], inside: { from: number; to: number } | null): ScriptScope | null {
  const steps: string[] = [];
  let level: readonly CompositionShot[] = top;
  let last: CompositionShot | undefined;
  for (const step of path) {
    const s = level.find((x) => x.slot === step);
    if (!s) break;
    steps.push(step);
    last = s;
    if (!s.scenes) break;
    level = s.scenes;
  }
  if (!last) return null;
  const placed = sceneOf(top, last.slot) ?? last;
  // More steps than scenes: an element of the scene's file, whose span the studio's level says.
  const span = steps.length < path.length && inside ? inside : { from: placed.start, to: placed.start + placed.seconds };
  return { path: steps, ...span };
}

/** The scope's level of `spans` and whether its last step is a scene that plays something (so its span narrows the lines). */
function levelFor(spans: readonly SceneSpan[], scope: ScriptScope | null): { level: SceneSpan[]; leaf: boolean; prefix: string[] } {
  let level = spans as SceneSpan[];
  const prefix: string[] = [];
  let leaf = false;
  for (const step of scope?.path ?? []) {
    const next = level.find((s) => s.slot === step);
    if (!next) break;
    prefix.push(step);
    if (next.scenes) level = next.scenes;
    else {
      level = [next];
      leaf = true;
      break;
    }
  }
  return { level, leaf, prefix };
}

/**
 * The moments under their scenes, every scene of the level in the cut's order (one with no lines keeps its
 * header, so it can still be dragged), a scene that holds scenes with its scenes' groups below it. A moment
 * is placed by its `path`, and one whose path isn't a scene's goes to the scene playing at its time. Comments
 * are left out unless `comments` (Comment mode, D-2); `show` is the filter. With a `scope` only that level's
 * scenes are listed, and in a scene that plays something only the lines within the scope's span.
 */
export function groupScript(
  moments: readonly ScriptMoment[],
  scenes: readonly SceneSpan[],
  opts: { comments?: boolean; scope?: ScriptScope | null; show?: (m: ScriptMoment) => boolean } = {},
): ScriptGroup[] {
  const { comments = false, scope = null, show } = opts;
  const { level, leaf, prefix } = levelFor(scenes, scope);
  const build = (spans: readonly SceneSpan[], path: string[], depth: number): ScriptGroup[] =>
    spans.map((s) => {
      const here = [...path, s.slot];
      const groups = s.scenes ? build(s.scenes, here, depth + 1) : [];
      return { ...s, lines: [], path: here, depth, groups, count: 0 };
    });
  const groups = build(level, prefix.slice(0, leaf ? -1 : prefix.length), 0);
  const leaves = leafGroups(groups);
  const byPath = new Map<string, ScriptGroup>();
  const index = (gs: readonly ScriptGroup[]) => {
    for (const g of gs) {
      byPath.set(g.path.join("\n"), g);
      index(g.groups);
    }
  };
  index(groups);
  const known = new Set(scenes.flatMap(function names(s): string[] {
    return [s.slot, ...(s.scenes?.flatMap(names) ?? [])];
  }));
  const [from, to] = leaf && scope ? [scope.from, scope.to] : [-Infinity, Infinity];
  for (const m of moments) {
    if (m.kind === "comment" && !comments) continue;
    if (show && !show(m)) continue;
    // In scope: by path when the moment's scene is one of the cut's, else by where it is in time.
    const inPath = m.path.length > 0 && known.has(m.path[0]!);
    const target = inPath ? byPath.get(m.path.join("\n")) : undefined;
    if (inPath) {
      if (prefix.length > 0 && !prefix.every((p, i) => m.path[i] === p)) continue;
    } else if (scope && scope.path.length > 0 && (m.at < scope.from - EPS || m.at >= scope.to - EPS)) continue;
    if (m.at < from - EPS || m.at >= to - EPS) continue;
    // A path that ends at a holding scene (or one left behind by an edit) goes to the leaf playing then.
    const g = target && target.groups.length === 0 ? target : (leaves.find((x) => m.at >= x.start - EPS && m.at < x.start + x.seconds) ?? leaves[leaves.length - 1]);
    g?.lines.push(m);
  }
  for (const g of leaves) g.lines.sort((a, b) => a.at - b.at || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  const count = (g: ScriptGroup): number => (g.count = g.lines.length + g.groups.reduce((n, x) => n + count(x), 0));
  groups.forEach(count);
  return groups;
}

const leavesKept = new WeakMap<readonly ScriptGroup[], ScriptGroup[]>();

/** The groups that play something, in order: where the lines are. Kept per array, as it is asked at every frame. */
export function leafGroups(groups: readonly ScriptGroup[]): ScriptGroup[] {
  const kept = leavesKept.get(groups);
  if (kept) return kept;
  const out: ScriptGroup[] = [];
  for (const g of groups) {
    if (g.groups.length > 0) out.push(...leafGroups(g.groups));
    else out.push(g);
  }
  leavesKept.set(groups, out);
  return out;
}

/** Every line of the Script, in order. */
export const linesOf = (groups: readonly ScriptGroup[]) => leafGroups(groups).flatMap((g) => g.lines);

/** A line's time as the Script shows it: from the start of the level it is scoped to, m:ss.f. */
export const shownAt = (m: ScriptMoment, scope: ScriptScope | null) => clock(m.at - (scope?.from ?? 0));

/** The scene playing at `time` (a leaf group), a half frame early as the playhead sits on frames. */
export function leafAt(groups: readonly ScriptGroup[], time: number, fps = 30): ScriptGroup | undefined {
  const half = 0.5 / fps;
  const leaves = leafGroups(groups);
  for (let i = leaves.length - 1; i >= 0; i--) if (time >= leaves[i]!.start - half && time < leaves[i]!.start + leaves[i]!.seconds + EPS) return leaves[i];
  return undefined;
}

/**
 * The line under the playhead: in the scene playing at `time`, the last line started by then (a comment
 * only while it lasts). Null between a scene's start and its first line, or with no scene there. A line
 * starting within half a frame after `time` counts as started: the playhead sits on frames, so going to a
 * line at 124.846 s leaves it at 124.833 s.
 */
export function lineAt(groups: readonly ScriptGroup[], time: number, fps = 30): string | null {
  const half = 0.5 / fps;
  // Asked every frame as the playhead plays: nothing copied, the lines searched by halves.
  const g = leafAt(groups, time, fps);
  if (!g) return null;
  // The first line started after `time`: the lit one is the last before it that isn't a comment already over.
  const lines = g.lines;
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]!.at > time + half) hi = mid;
    else lo = mid + 1;
  }
  for (let i = lo - 1; i >= 0; i--) {
    const m = lines[i]!;
    if (m.kind === "comment" && m.end !== undefined && time > m.end + EPS) continue;
    return m.id;
  }
  return null;
}

/** The scenes playing at `time`, outermost first, as the slots of the leaf's path: what follow mode keeps open. Empty with none. */
export function playingAt(groups: readonly ScriptGroup[], time: number, fps = 30): string[] {
  return leafAt(groups, time, fps)?.path ?? [];
}

/**
 * Where a line ends when it's cut (D-6): its own end when it has a length, else the next moment's start in
 * its scene, else its scene's end. Comments aren't moments of the cut and are passed over.
 */
export function endOf(line: ScriptMoment, groups: readonly ScriptGroup[]): number {
  if (line.end !== undefined && line.end > line.at + EPS) return line.end;
  return nextStart(line, groups);
}

/** The next moment's start after `line` in its scene, else the scene's end: what "Cut from here to the next moment" takes. */
export function nextStart(line: ScriptMoment, groups: readonly ScriptGroup[]): number {
  const g = leafGroups(groups).find((x) => x.lines.some((m) => m.id === line.id));
  const sceneEnd = g ? g.start + g.seconds : line.at;
  const next = g?.lines.find((m) => m.kind !== "comment" && m.at > line.at + EPS);
  return Math.min(next?.at ?? sceneEnd, sceneEnd);
}

/** From `line` to the next moment (or its scene's end): what the right-click's Cut takes. Null when that's no time at all. */
export function toNext(line: ScriptMoment, groups: readonly ScriptGroup[]): TimeRange | null {
  const end = nextStart(line, groups);
  return end > line.at + EPS ? { start: line.at, end } : null;
}

/**
 * The range a pick of lines covers: from the earliest one's start to the end of the one that ends last
 * (`endOf`, so a beat runs to the next moment). Comments in the pick don't count. Null for no time at all.
 */
export function spanOf(picked: readonly ScriptMoment[], groups: readonly ScriptGroup[]): TimeRange | null {
  const lines = picked.filter((m) => m.kind !== "comment");
  if (lines.length === 0) return null;
  const start = Math.min(...lines.map((m) => m.at));
  const end = Math.max(...lines.map((m) => endOf(m, groups)));
  return end > start + EPS ? { start, end } : null;
}

/** The lines from `from` to `to` (either order), as ⇧-click picks them, comments left out. */
export function linesBetween(groups: readonly ScriptGroup[], from: string, to: string): ScriptMoment[] {
  const lines = linesOf(groups).filter((m) => m.kind !== "comment");
  const a = lines.findIndex((m) => m.id === from);
  const b = lines.findIndex((m) => m.id === to);
  if (a < 0 || b < 0) return lines.filter((m) => m.id === to);
  return lines.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/**
 * The moment after (`dir` 1) or before (-1) the playhead, half a frame clear of it so that one already on
 * the playhead is passed over: what ] and [ go to. Comments aren't moments of the cut. Null at either end.
 */
export function stepMoment(moments: readonly ScriptMoment[], time: number, dir: 1 | -1, fps: number): number | null {
  const half = 0.5 / fps;
  const times = moments.filter((m) => m.kind !== "comment").map((m) => m.at);
  if (dir > 0) {
    const after = times.filter((t) => t > time + half);
    return after.length ? Math.min(...after) : null;
  }
  const before = times.filter((t) => t < time - half);
  return before.length ? Math.max(...before) : null;
}

/** A time as the Script shows it: m:ss.f. */
export function clock(seconds: number): string {
  const tenths = Math.max(0, Math.round(seconds * 10));
  const m = Math.floor(tenths / 600);
  const s = Math.floor((tenths % 600) / 10);
  return `${m}:${String(s).padStart(2, "0")}.${tenths % 10}`;
}

/** A line of the Script as the drawer's chip names it: `@◆ graph appears 34.7 s`, a sentence in quotes. */
export function momentMention(m: ScriptMoment): Mention {
  const words = m.text.length > 32 ? `${m.text.slice(0, 31).trimEnd()}…` : m.text;
  const said = m.kind === "sentence" ? `“${words}”` : m.kind === "comment" ? `✎ ${words}` : `◆ ${words}`;
  return { kind: "moment", id: m.id, label: `@${said} ${Math.round(m.at * 10) / 10} s` };
}
