/**
 * What a scene moves, and when, read from its live HyperFrames timeline in the player: every GSAP
 * tween its script built and every timed clip inside it, whatever way its HTML was written. The
 * file can't say this when its tweens are made in loops from data; the running timeline always can.
 * Read-only: a tween in memory has no address back into the code that made it.
 */

/** One thing that moves: a tween (or a `set`, with no duration), or a timed clip such as a video. Seconds are the scene's own. */
export interface MotionEntry {
  /** The ids from just below the scene's root down to what moves (its own id last, when it has one). */
  path: string[];
  /** What it moves, as the player can find it: `#id`, or its tag under the nearest id. */
  target: string;
  /** How many elements it moves; a tween may take many. */
  count: number;
  start: number;
  duration: number;
  /** The properties it animates (opacity, x, scale…), or `clip` for a timed clip. */
  props: string[];
  kind: "tween" | "clip";
}

/** A moment the scene's timeline names: a GSAP label. */
export interface MotionLabel {
  name: string;
  at: number;
}

export interface SceneMotion {
  entries: MotionEntry[];
  labels: MotionLabel[];
}

/** A row on the timeline: everything that moves under one element of the scene. */
export interface MotionLane {
  /** The element's id; "" for what the scene's root moves itself. */
  id: string;
  entries: MotionEntry[];
}

/**
 * The scene's motion in lanes, one per part of the scene: the deepest level of its ids that still
 * gives no more than `cap` lanes (at least the first), each lane what moves under one element of
 * that level. Lanes run in the order they first move.
 */
export function lanesOf(entries: MotionEntry[], cap = 8): MotionLane[] {
  const deepest = Math.max(1, ...entries.map((e) => e.path.length));
  const keyAt = (e: MotionEntry, depth: number) => e.path.slice(0, depth).join("/");
  let depth = 1;
  while (depth < deepest && new Set(entries.map((e) => keyAt(e, depth + 1))).size <= cap) depth++;
  const lanes = new Map<string, MotionLane>();
  for (const e of [...entries].sort((a, b) => a.start - b.start)) {
    const key = keyAt(e, depth);
    const lane = lanes.get(key) ?? { id: e.path.slice(0, depth).at(-1) ?? "", entries: [] };
    lane.entries.push(e);
    lanes.set(key, lane);
  }
  return [...lanes.values()];
}

/** When a lane's entries start and end, on the scene's clock. */
export function spanOf(lane: MotionLane): { from: number; to: number } {
  return { from: Math.min(...lane.entries.map((e) => e.start)), to: Math.max(...lane.entries.map((e) => e.start + e.duration)) };
}

/**
 * Lanes sharing rows: one whose span collides with no other in a row joins it, so parts that play one
 * after another take one row. Spans that only overlap at their edges, by up to `edge` seconds (a
 * cross-fade from one part to the next), don't collide.
 */
export function stacked(lanes: MotionLane[], edge = 0.5): MotionLane[][] {
  const rows: { lanes: MotionLane[]; spans: { from: number; to: number }[] }[] = [];
  for (const lane of [...lanes].sort((a, b) => spanOf(a).from - spanOf(b).from)) {
    const span = spanOf(lane);
    const row = rows.find((r) => r.spans.every((o) => Math.min(span.to, o.to) - Math.max(span.from, o.from) <= edge));
    if (row) {
      row.lanes.push(lane);
      row.spans.push(span);
    } else rows.push({ lanes: [lane], spans: [span] });
  }
  return rows.map((r) => r.lanes);
}

/** A lane's entries in as few rows as fit them without overlapping, at most `max` (the rest share the last). */
export function packed(entries: MotionEntry[], max = 4, gap = 0.04): MotionEntry[][] {
  const rows: MotionEntry[][] = [];
  const ends: number[] = [];
  for (const e of [...entries].sort((a, b) => a.start - b.start)) {
    let i = ends.findIndex((end) => e.start >= end + gap);
    if (i === -1) i = rows.length < max ? rows.length : max - 1;
    (rows[i] ??= []).push(e);
    ends[i] = Math.max(ends[i] ?? 0, e.start + e.duration);
  }
  return rows;
}

/** GSAP's own keys on a tween's vars: how it runs, not what it moves. */
const RUNNING = new Set(["duration", "delay", "ease", "parent", "immediateRender", "startAt", "overwrite", "stagger", "repeat", "repeatDelay", "yoyo", "yoyoEase", "paused", "reversed", "runBackwards", "lazy", "id", "data", "inherit", "callbackScope", "keyframes", "onStart", "onUpdate", "onComplete", "onRepeat", "onReverseComplete", "onInterrupt", "onStartParams", "onUpdateParams", "onCompleteParams", "onRepeatParams", "onReverseCompleteParams", "autoRound", "css"]);

/** The properties a tween's vars animate. */
export function propsOf(vars: Record<string, unknown>): string[] {
  return Object.keys(vars).filter((k) => !RUNNING.has(k));
}

/** As much of a GSAP timeline as the probe reads. */
interface Animation {
  startTime(): number;
  duration(): number;
  parent: Animation | null;
  vars: Record<string, unknown>;
  targets?(): unknown[];
  getChildren?(nested: boolean, tweens: boolean, timelines: boolean): Animation[];
  labels?: Record<string, number>;
}

/** The ids from just below `root` down to `el`, `el`'s own last when it has one. */
function idPath(el: Element, root: Element): string[] {
  const ids: string[] = [];
  for (let n: Element | null = el; n && n !== root; n = n.parentElement) if (n.id) ids.push(n.id);
  return ids.reverse();
}

/** How the player finds an element: its id, or its tag under the nearest id. */
function selectorOf(el: Element, root: Element): string {
  if (el.id) return `#${el.id}`;
  const near = idPath(el, root).at(-1);
  return near ? `#${near} ${el.tagName.toLowerCase()}` : el.tagName.toLowerCase();
}

/** The scene's root in the player's document and its timeline, or null while it isn't there yet. */
function sceneOf(win: Window, slot: string): { root: Element; tl: Animation } | null {
  const tl = (win as unknown as { __timelines?: Record<string, Animation> }).__timelines?.[slot];
  const root = win.document.querySelector(`[data-composition-id="${CSS.escape(slot)}"]`);
  return tl?.getChildren && root ? { root, tl } : null;
}

/** Reads a scene's motion from the composition playing in `win`, or null while its timeline isn't registered yet. */
export function probeScene(win: Window, slot: string): SceneMotion | null {
  const scene = sceneOf(win, slot);
  if (!scene) return null;
  const { root, tl } = scene;
  const isElement = (t: unknown): t is Element => typeof t === "object" && t !== null && (t as Node).nodeType === 1;
  const entries: MotionEntry[] = [];
  for (const tween of tl.getChildren!(true, true, false)) {
    const targets = (tween.targets?.() ?? []).filter(isElement).filter((t) => root.contains(t));
    const first = targets[0];
    if (!first) continue;
    // Its start on the scene's own clock: nested timelines add their own starts.
    let start = tween.startTime();
    for (let p = tween.parent; p && p !== tl; p = p.parent) start += p.startTime();
    entries.push({ path: idPath(first, root), target: selectorOf(first, root), count: targets.length, start, duration: tween.duration(), props: propsOf(tween.vars), kind: "tween" });
  }
  for (const el of root.querySelectorAll(".clip[data-start]:not([data-cue])")) {
    const start = Number(el.getAttribute("data-start"));
    const duration = Number(el.getAttribute("data-duration"));
    if (!Number.isFinite(start) || !Number.isFinite(duration)) continue;
    entries.push({ path: idPath(el, root), target: selectorOf(el, root), count: 1, start, duration, props: ["clip"], kind: "clip" });
  }
  const labels = Object.entries(tl.labels ?? {}).map(([name, at]) => ({ name, at }));
  return { entries, labels };
}

/** Outlines what an entry moves in the player's picture for a moment, so a bar on the timeline says what it is. */
export function flash(win: Window, slot: string, target: string, ms = 1200): void {
  const scene = sceneOf(win, slot);
  const el = scene?.root.querySelector<HTMLElement>(target);
  if (!el) return;
  const was = { outline: el.style.outline, outlineOffset: el.style.outlineOffset };
  el.style.outline = "3px solid #f5a524";
  el.style.outlineOffset = "2px";
  setTimeout(() => Object.assign(el.style, was), ms);
}

/** As much of a HyperFrames variable's declaration as a moment needs. */
interface Declared {
  id: string;
  type: string;
  label: string;
  default: unknown;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
}

/** A label the scene lets HomeStudio move: one named like a number variable in seconds, which sets where it is. */
export interface Moment {
  id: string;
  title: string;
  value: number;
  base: number;
  min: number;
  max: number;
  /** What a drag snaps it to: its declared step, or else a millisecond. */
  step: number;
}

/**
 * The moment a label is, when the scene declares a number variable of its name in seconds (`unit: "s"`):
 * the convention a composition keeps to let its beats be dragged. Null for a label that's only a name.
 */
export function momentOf(label: string, declared: readonly Declared[], values: Readonly<Record<string, unknown>>): Moment | null {
  const v = declared.find((d) => d.id === label && d.type === "number" && d.unit === "s");
  if (!v || typeof v.default !== "number") return null;
  const value = typeof values[label] === "number" ? (values[label] as number) : v.default;
  return { id: v.id, title: v.label, value, base: v.default, min: v.min ?? -Infinity, max: v.max ?? Infinity, step: v.step && v.step > 0 ? v.step : 0.001 };
}

/** A moment's value once its label is dragged by `delta` seconds: on its step, kept in its range, to a millisecond. */
export function movedValue(m: Moment, delta: number): number {
  const snapped = Math.round((m.value + delta) / m.step) * m.step;
  return Math.round(Math.min(m.max, Math.max(m.min, snapped)) * 1000) / 1000;
}
