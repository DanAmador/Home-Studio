import { REFS } from "../refs";

/**
 * Footage a scene plays by reference (ADR 0005): a `<video>` or `<img>` whose src is a producer's shot,
 * `refs/shots/<producer>/<experiment>/<folder>/<file>`. Linked footage whether or not it says its case
 * (`data-case`): the shot's folder says which case it films. Pure: strings in, strings out.
 */

export interface FootageTag {
  /** Its place among the scene's footage tags. */
  index: number;
  tag: "video" | "img";
  /** The tag as written. */
  text: string;
  attrs: Record<string, string>;
  producer: string;
  shot: string;
}

const TAG = /<(video|img)\b[^>]*>/gi;
const ATTR = /\s([a-zA-Z][\w:-]*)(?:\s*=\s*"([^"]*)")?/g;

export function attrsOf(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, name, value] of tag.replace(/^<\w+/, "").matchAll(ATTR)) out[name!] = value ?? "";
  return out;
}

/** The producer's shot a src names, and the file of it; null for anything else. */
export function producerShotOf(src: string): { producer: string; shot: string; file: string } | null {
  let parts: string[];
  try {
    parts = src.split("/").map(decodeURIComponent);
  } catch {
    return null;
  }
  if (parts[0] !== REFS || parts[1] !== "shots" || parts.length < 5 || !parts[2]) return null;
  return { producer: parts[2], shot: parts.slice(3, -1).join("/"), file: parts.at(-1)! };
}

/** The scene's footage tags, in the order they're written. */
export function footageTags(html: string): FootageTag[] {
  const out: FootageTag[] = [];
  for (const m of html.matchAll(TAG)) {
    const attrs = attrsOf(m[0]);
    const at = producerShotOf(attrs.src ?? "");
    if (!at) continue;
    out.push({ index: out.length, tag: m[1]!.toLowerCase() as "video" | "img", text: m[0], attrs, producer: at.producer, shot: at.shot });
  }
  return out;
}

/**
 * The film a footage element has data for (ticket 171): a producer's shot, whose manifest and data track its producer keeps, or a
 * library recording (`<folder>/<file>`), whose regions track the people module made beside it.
 */
export type FilmRef = { kind: "shot"; producer: string; shot: string } | { kind: "recording"; recording: string };

/** The film a src names: `refs/shots/<producer>/…` or `refs/library/<folder>/<file>`; null for anything else. */
export function filmRefOf(src: string): FilmRef | null {
  const shot = producerShotOf(src);
  if (shot) return { kind: "shot", producer: shot.producer, shot: shot.shot };
  let parts: string[];
  try {
    parts = src.split("/").map(decodeURIComponent);
  } catch {
    return null;
  }
  if (parts[0] !== REFS || parts[1] !== "library" || parts.length !== 4 || !parts[2] || !parts[3] || parts[2].startsWith(".") || parts[3].startsWith(".")) return null;
  return { kind: "recording", recording: `${parts[2]}/${parts[3]}` };
}

/** A footage element Auto can frame: its tag and the film it plays. */
export interface FramedFootage extends Omit<FootageTag, "producer" | "shot"> {
  film: FilmRef;
}

/** The scene's footage with a film behind it, shots and library recordings both, in the order they are written. `footageTags` stays the producers' shots only, for what is about their cases and passes. */
export function framedFootage(html: string): FramedFootage[] {
  const out: FramedFootage[] = [];
  for (const m of html.matchAll(TAG)) {
    const attrs = attrsOf(m[0]);
    const film = filmRefOf(attrs.src ?? "");
    if (!film) continue;
    out.push({ index: out.length, tag: m[1]!.toLowerCase() as "video" | "img", text: m[0], attrs, film });
  }
  return out;
}
