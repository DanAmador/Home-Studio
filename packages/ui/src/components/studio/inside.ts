/**
 * Going inside a scene (a sub-composition) without leaving the composition: what a scene's file
 * plays, read off its timed elements, and the path of scenes gone into, kept in the address as
 * `in=<scene>/<element>/…`. A scene is a HyperFrames sub-composition, and one may host more of them,
 * so the path goes as deep as the files do.
 */

/** One timed element of a sub-composition, its times from the start of the sub-composition that holds it. */
export interface Inner {
  id: string;
  /** Its id with the sub-composition's prefix taken off, else its tag. */
  label: string;
  tag: string;
  start: number;
  /** How long it plays: its `data-duration`, else to the end of what holds it. */
  seconds: number;
  /** The sub-composition it hosts (`data-composition-src`): another level to go inside. */
  src: string | null;
}

/** A level gone into: a scene, or an element of one that hosts a sub-composition, its span on the composition's axis in seconds. */
export interface Level {
  id: string;
  label: string;
  from: number;
  to: number;
  src: string;
  inner: Inner[];
  /** A holding scene: its scenes are the Scenes row's blocks there, and it has no inside rows of its own. */
  holding?: boolean;
}

const TAG = /<([a-zA-Z][\w-]*)\b([^<>]*)>/g;
const ATTR = /([\w:-]+)(?:\s*=\s*"([^"]*)")?/g;

function attrsOf(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text.matchAll(ATTR)) out[m[1]!] = m[2] ?? "";
  return out;
}

/**
 * A sub-composition file's timed elements, in start order: every tag with a `data-start` but its own
 * root, the cues left out (the timeline draws those on its cue rows). `seconds` is how long the
 * sub-composition plays, for an element that says no duration of its own.
 */
export function parseInner(html: string, seconds: number): Inner[] {
  let root: string | null = null;
  const out: Inner[] = [];
  for (const m of html.matchAll(TAG)) {
    const tag = m[1]!.toLowerCase();
    if (tag === "template" || tag === "script" || tag === "style") continue;
    const a = attrsOf(m[2]!);
    if (a["data-start"] === undefined) continue;
    if (root === null && a["data-composition-id"] !== undefined && a["data-composition-src"] === undefined) {
      root = a["data-composition-id"]!;
      continue;
    }
    if (/(^|\s)cue(\s|$)/.test(a.class ?? "") || a["data-cue"] !== undefined) continue;
    const start = Number(a["data-start"]) || 0;
    const own = Number(a["data-duration"]);
    const id = a.id ?? a["data-composition-id"] ?? `${tag}-${out.length + 1}`;
    const bare = root && id.startsWith(`${root}-`) ? id.slice(root.length + 1) : id;
    out.push({
      id,
      label: bare || tag,
      tag,
      start,
      seconds: Number.isFinite(own) && own > 0 ? own : Math.max(0, seconds - start),
      src: a["data-composition-src"] ?? null,
    });
  }
  return out.sort((p, q) => p.start - q.start);
}

/** The `data-composition-src` of the host in a composition file whose composition id (or id) is `id`. */
export function hostSrc(html: string, id: string): string | null {
  for (const m of html.matchAll(TAG)) {
    const a = attrsOf(m[2]!);
    if (a["data-composition-src"] !== undefined && (a["data-composition-id"] === id || a.id === id)) return a["data-composition-src"]!;
  }
  return null;
}

/** `in=` as the path of ids gone into, outermost first. */
export const readPath = (v: string | null): string[] => (v ? v.split("/").filter(Boolean) : []);
export const writePath = (path: string[]): string | null => (path.length ? path.join("/") : null);

/** The scene a timeline of HyperFrames' own would edit: the innermost level gone into that has a file. */
export interface InnerScene {
  id: string;
  src: string;
  from: number;
  to: number;
}

/**
 * The innermost level gone into with a file of its own, or null at the top level. A holding scene is
 * skipped: its scenes are the Scenes row's blocks, and it has nothing of its own to retime.
 */
export function innerScene(levels: readonly Level[]): InnerScene | null {
  for (let i = levels.length - 1; i >= 0; i--) {
    const l = levels[i]!;
    if (!l.holding && l.src) return { id: l.id, src: l.src, from: l.from, to: l.to };
  }
  return null;
}

/** A file of the composition's, by its path inside the folder: the scene's own file, say, beside `index.html`. */
export const fileUrl = (detail: { src: string }, src: string): string => detail.src.replace(/index\.html$/, "") + src.replace(/^\.?\//, "");
