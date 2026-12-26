import type { Comment, CommentBox, CompositionShot } from "@homestudio/contract/api";
import { saidOf } from "@/lib/assistant";
import { packRows } from "./kinds";

/** Comments on the studio's page (HomeStudio#113): how they lie on the timeline and over the picture. Pure. */

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** A comment on the Comments lane, in frames of the axis. */
export interface CommentBar {
  from: number;
  to: number;
  comment: Comment;
}

/** The lane's rows: comments whose spans overlap sit in rows of their own; a moment is at least a frame wide. */
export function barsOf(comments: Comment[], fps: number): CommentBar[][] {
  const bars = comments.map((comment) => {
    const from = Math.round(comment.start * fps);
    return { from, to: Math.max(from + 1, Math.round(comment.end * fps)), comment };
  });
  return packRows(bars, (b) => ({ from: b.from, to: b.to }));
}

/** The box a drag over the picture draws, as shares of it, from whichever corner it began; null for a click. `a` and `b` are in pixels of the picture. */
export function boxOfDrag(a: { x: number; y: number }, b: { x: number; y: number }, picture: { width: number; height: number }): CommentBox | null {
  const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));
  const x0 = clamp(Math.min(a.x, b.x), picture.width) / picture.width;
  const x1 = clamp(Math.max(a.x, b.x), picture.width) / picture.width;
  const y0 = clamp(Math.min(a.y, b.y), picture.height) / picture.height;
  const y1 = clamp(Math.max(a.y, b.y), picture.height) / picture.height;
  if (x1 - x0 < 0.01 || y1 - y0 < 0.01) return null;
  return { x: r3(x0), y: r3(y0), w: r3(x1 - x0), h: r3(y1 - y0) };
}

/** How many comments are open: what Comment mode's button counts, on or off. */
export function openCount(comments: Comment[]): number {
  return comments.filter((c) => c.state === "open").length;
}

/**
 * Where a comment stands, as a message box tells it: `sent` (yellow), the owner's word last and waiting on
 * Claude; `working` (green), taken by the comment pass running now, which works the open comments the owner
 * spoke last on when it started; `attention` (red), Claude answered last and the owner hasn't since (not
 * resolved, nothing added to its thread, nothing of it changed: the engine's `waitingOnOwner`); `resolved`.
 */
export type CommentStatus = "sent" | "working" | "attention" | "resolved";

export function statusOf(c: Comment, pass: { startedAt: string } | null): CommentStatus {
  if (c.state === "resolved") return "resolved";
  const last = c.thread[c.thread.length - 1];
  if (last?.who === "claude" && !(c.editedAt && c.editedAt > last.at)) return "attention";
  const touched = [c.at, last?.at, c.editedAt].filter((t): t is string => !!t).sort().at(-1)!;
  return pass && touched < pass.startedAt ? "working" : "sent";
}

/** Each status's colours: a filled bar or badge, a box over the picture (picked, else not). */
export const TONE: Record<CommentStatus, { fill: string; box: string; picked: string; words: string }> = {
  sent: { fill: "border-amber-300/90 bg-amber-300/85 text-black hover:bg-amber-300", box: "border-amber-300/60 border-dashed", picked: "border-amber-300 bg-amber-300/15", words: "Open: waiting for an edit" },
  working: { fill: "border-emerald-400/90 bg-emerald-400/85 text-black hover:bg-emerald-400", box: "border-emerald-400/70 border-dashed", picked: "border-emerald-400 bg-emerald-400/15", words: "Claude is working on it" },
  attention: { fill: "border-red-500/90 bg-red-500/85 text-white hover:bg-red-500", box: "border-red-500/70 border-dashed", picked: "border-red-500 bg-red-500/15", words: "Claude answered: needs your attention" },
  resolved: { fill: "border-white/25 bg-transparent text-muted-foreground hover:bg-white/10", box: "border-white/30 border-dashed", picked: "border-white/50 bg-white/10", words: "Resolved" },
};

/** The status tooltip uses the assistant selected in Settings. */
export const statusWords = (status: CommentStatus, who: string): string => saidOf(TONE[status].words, who);

/** The comments the Comments lane shows (D-2): none with Comment mode off; with it on, the open ones, and the resolved ones too when asked. The picked one stays, so resolving it doesn't take it from under the inspector. */
export function inLane(comments: Comment[], { mode, showResolved, picked }: { mode: boolean; showResolved: boolean; picked: string | null }): Comment[] {
  if (!mode) return [];
  return comments.filter((c) => showResolved || c.state === "open" || c.id === picked);
}

/** The comments whose boxes are drawn over the picture now: with Comment mode on, the open ones with a box whose span holds the playhead; the picked one wherever it is, mode or not. */
export function onPicture(comments: Comment[], time: number, picked: string | null, mode: boolean): Comment[] {
  const EPS = 1e-6;
  return comments.filter((c) => c.box && (c.id === picked || (mode && c.state === "open" && time >= c.start - EPS && time <= c.end + EPS)));
}

/** The span a new comment gets: the picked cue's, else the picked scene's, else two seconds from the playhead. Seconds of the composition. */
export function spanFor({ time, total, scene, cue }: { time: number; total: number; scene?: { start: number; seconds: number }; cue?: { start: number; duration: number } }): { start: number; end: number } {
  if (scene && cue) return { start: r3(scene.start + cue.start), end: r3(Math.min(scene.start + scene.seconds, scene.start + cue.start + cue.duration)) };
  if (scene) return { start: r3(scene.start), end: r3(scene.start + scene.seconds) };
  return { start: r3(time), end: r3(Math.min(total, time + 2)) };
}

/** An element a comment's `#id` can name: a scene's element by id or one of its cues, in seconds of the composition. */
export interface HashElement {
  slot: string;
  id: string;
  /** The element's tag, or `cue`. */
  tag: string;
  start: number;
  end: number;
  text: string | null;
}

/** The elements on at some moment of `span` (seconds of the composition), the scene's elements by id first, each scene's in order. */
export function elementsIn(scenes: readonly CompositionShot[], span: { start: number; end: number }): HashElement[] {
  const over = (a: number, b: number) => a < Math.max(span.end, span.start + 1e-3) && b > span.start;
  return scenes.flatMap((s) => [
    ...(s.sceneElements ?? []).map((e) => ({ slot: s.slot, id: e.id, tag: e.tag, start: r3(s.start + e.start), end: r3(s.start + e.start + e.duration), text: e.text })),
    ...s.elements
      .filter((e) => e.props.camera === undefined)
      .map((e) => ({ slot: s.slot, id: e.id, tag: "cue", start: r3(s.start + e.start), end: r3(s.start + e.start + e.duration), text: e.words.map((w) => w.text).filter(Boolean).join(" / ") || null })),
  ].filter((e) => over(e.start, e.end)));
}

/** The `#…` being typed at the caret: where its `#` is and what follows it. The `#` must start a word, and what follows is an id's letters. */
export function hashQuery(text: string, caret: number): { from: number; query: string } | null {
  const before = text.slice(0, caret);
  const from = before.lastIndexOf("#");
  if (from < 0 || (from > 0 && !/\s/.test(before[from - 1]!))) return null;
  const query = before.slice(from + 1);
  return /^[\w-]{0,60}$/.test(query) ? { from, query } : null;
}

/** The elements whose id holds what was typed after the `#` (in any case), those whose id begins with it first. */
export function filterElements(list: readonly HashElement[], query: string): HashElement[] {
  const q = query.toLowerCase();
  const held = list.filter((e) => e.id.toLowerCase().includes(q));
  return [...held.filter((e) => e.id.toLowerCase().startsWith(q)), ...held.filter((e) => !e.id.toLowerCase().startsWith(q))];
}

/** A comment's words in runs of text and `#id`s, so the ids show as chips. */
export function hashParts(words: string): { text: string; id?: string }[] {
  const parts: { text: string; id?: string }[] = [];
  let last = 0;
  for (const m of words.matchAll(/(^|\s)#([\w-]+)/g)) {
    const at = m.index! + m[1]!.length;
    if (at > last) parts.push({ text: words.slice(last, at) });
    parts.push({ text: `#${m[2]}`, id: m[2] });
    last = at + 1 + m[2]!.length;
  }
  if (last < words.length) parts.push({ text: words.slice(last) });
  return parts;
}
