/**
 * Framing per format (ADR 0003), as it sits in a scene's HTML: the elements that frame a picture (a
 * shot's window onto its film, `.sk-shot[data-shot]` or anything with `data-target`; a zoom cue; footage the
 * scene plays by reference), with their shared target and room, and each format's own values as
 * `data-target-<format>` and `data-pad-<format>` beside them. A format's copy of the scene takes those (see
 * `formatScene`). Pure: strings in, strings out.
 */

import { attrsOf as footageAttrs, filmRefOf, producerShotOf } from "./footage-src";

export interface FramedTag {
  index: number;
  kind: "shot" | "zoom" | "footage";
  /** Where the tag starts in the scene's HTML. */
  at: number;
  /** The tag's name, lower-case (`video`, `img`). */
  tag: string;
  /** The tag's attributes, by name. */
  attrs: Record<string, string>;
}

const TAG = /<[a-zA-Z][^<>]*>/g;
const ATTR = /\s([a-zA-Z][\w:-]*)(?:="([^"]*)")?/g;

function attrsOf(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, name, value] of tag.matchAll(ATTR)) out[name!] = value ?? "";
  return out;
}

/** A tag that frames a picture, and what kind. */
function framed(tag: string): "shot" | "zoom" | "footage" | null {
  if (/\bdata-cue="zoom"/.test(tag)) return "zoom";
  // A producer's footage, a clip or a still; and a library recording's clip, whose film is the regions its people were found as (a library picture has none).
  if (/^<(video|img)\b/i.test(tag) && producerShotOf(footageAttrs(tag).src ?? "")) return "footage";
  if (/^<video\b/i.test(tag) && filmRefOf(footageAttrs(tag).src ?? "")?.kind === "recording") return "footage";
  if (/\bdata-target="/.test(tag) || (/\bclass="[^"]*\bsk-shot\b/.test(tag) && /\bdata-shot="/.test(tag))) return "shot";
  return null;
}

/** The scene's framed elements, in the order they're written. */
export function framedTags(html: string): FramedTag[] {
  const out: FramedTag[] = [];
  for (const m of html.matchAll(TAG)) {
    const kind = framed(m[0]);
    if (kind) out.push({ index: out.length, kind, at: m.index!, tag: /^<([a-zA-Z][\w-]*)/.exec(m[0])![1]!.toLowerCase(), attrs: kind === "footage" ? footageAttrs(m[0]) : attrsOf(m[0]) });
  }
  return out;
}

/** One format's own values of a tag's attributes (`data-target-16x9`), by attribute name (`target`). */
export function formatValues(attrs: Record<string, string>, names = ["target", "pad"]): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [attr, value] of Object.entries(attrs)) {
    const m = /^data-([a-z]+)-(\d+x\d+)$/.exec(attr);
    if (!m || !names.includes(m[1]!)) continue;
    (out[m[2]!] ??= {})[m[1]!] = value;
  }
  return out;
}

/**
 * The scene with one framed element's values for one format set: `values[name]` a string sets
 * `data-<name>-<format>`, null takes it away; a name left out stays as it is.
 */
export function setFormatValues(html: string, index: number, format: string, values: Record<string, string | null | undefined>): string {
  let seen = -1;
  let found = false;
  const out = html.replace(TAG, (tag) => {
    if (!framed(tag) || ++seen !== index) return tag;
    found = true;
    let t = tag;
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) continue;
      const attr = `data-${name}-${format}`;
      const existing = new RegExp(`\\s${attr}="[^"]*"`);
      t = t.replace(existing, "");
      if (value !== null) t = t.replace(/\s*(\/?)>$/, (_m, slash: string) => ` ${attr}="${value.replaceAll('"', "&quot;")}"${slash ? " /" : ""}>`);
    }
    return t;
  });
  if (!found) throw new RangeError(`No framed element ${index} in the scene.`);
  return out;
}
