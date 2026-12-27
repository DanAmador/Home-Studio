import { Captions, Circle, Gauge, Highlighter, type LucideIcon, MessageSquare, MousePointer2, Sparkles, ZoomIn } from "lucide-react";

/**
 * What a cue looks like on the studio's timeline, by its kind. HomeStudio's own kinds have their own
 * colour and glyph; a project's own kinds (a game's `ring`, `stat`) get theirs, and any other kind one
 * of the spare hues, the same one every time.
 */

export interface KindLook {
  label: string;
  color: string;
  icon: LucideIcon;
}

const KNOWN: Record<string, KindLook> = {
  caption: { label: "Caption", color: "var(--chart-4)", icon: Captions },
  zoom: { label: "Zoom", color: "var(--chart-2)", icon: ZoomIn },
  highlight: { label: "Highlight", color: "var(--lane-6)", icon: Highlighter },
  note: { label: "Note", color: "var(--lane-8)", icon: MessageSquare },
  cursor: { label: "Cursor", color: "var(--lane-7)", icon: MousePointer2 },
  ring: { label: "Ring", color: "var(--chart-3)", icon: Circle },
  stat: { label: "Stat", color: "var(--chart-5)", icon: Gauge },
};

const SPARE = ["var(--lane-7)", "var(--chart-5)", "var(--chart-3)", "var(--lane-8)"];

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/-/g, " ");

export function kindLook(kind: string): KindLook {
  const known = KNOWN[kind];
  if (known) return known;
  let h = 0;
  for (const c of kind) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return { label: cap(kind), color: SPARE[h % SPARE.length]!, icon: Sparkles };
}

/** What a person calls a cue: a caption is text on the picture, everything else an effect. */
export const cueNoun = (kind: string): "text" | "effect" => (kind === "caption" ? "text" : "effect");

const WORDS: readonly (readonly [RegExp, string])[] = [
  [/^cuts: /, "clips: "],
  [/(\d+) cut(s?) made ranges/, "$1 clip$2 added"],
  // `cut "opener" added` is a clip; "cut again from 1 to 3 s" is the act.
  [/^cut (?!again )/, "clip "],
  [/\bits cut taken off/, "its clip taken off"],
  [/\bafter the cut again$/, "after cutting again"],
  [/(?<![\w-])cues(?![\w-])/g, "texts or effects"],
  [/(?<![\w-])cue(?![\w-])/g, "text or effect"],
  [/\btracks made continuous\b/, "tracking data made continuous"],
  [/^track (A\d+)$/, "sound row $1"],
  [/^track edit$/, "an edit of what HomeStudio found"],
  [/\bon a voice track\b/, "on a voice row"],
  [/\blet go of its moment$/, "let go of its line"],
];

/** A change as the engine names it for Undo and Redo, in the editor's words; what is in quotes is the owner's own and stays. */
export const changeWords = (label: string): string =>
  label
    .split(/("[^"]*")/)
    .map((part, i) => (i % 2 ? part : WORDS.reduce((s, [was, now]) => s.replace(was, now), part)))
    .join("");

/** GSAP eases a zoom offers by name (any other GSAP name works too, typed). */
export const EASES = ["none", "power1.inOut", "power2.inOut", "power3.inOut", "power2.out", "power2.in", "sine.inOut", "expo.inOut", "circ.inOut", "back.out"];

/** What HomeStudio's own kinds take beyond a cue's usual properties, each with the value it starts at when added. */
const PROPS: Record<string, Record<string, string>> = {
  zoom: { hold: "true", ease: "power2.inOut" },
  highlight: { label: "" },
  cursor: { size: "32", ripple: "16" },
};

export const kindProps = (kind: string): Record<string, string> => PROPS[kind] ?? {};

/** Packs spans into as few rows as don't overlap, first fit, in start order: the timeline's text rows. */
export function packRows<T>(items: T[], span: (t: T) => { from: number; to: number }): T[][] {
  const rows: { end: number; items: T[] }[] = [];
  const sorted = [...items].sort((a, b) => span(a).from - span(b).from);
  for (const item of sorted) {
    const { from, to } = span(item);
    const row = rows.find((r) => r.end <= from);
    if (row) {
      row.items.push(item);
      row.end = to;
    } else rows.push({ end: to, items: [item] });
  }
  return rows.map((r) => r.items);
}
