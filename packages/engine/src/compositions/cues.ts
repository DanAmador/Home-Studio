import type { Box, Cue, CueElement, CueFormat, CueWords, Mark, SceneJoint, SceneTransition, TextAt } from "@homestudio/contract/api";
import { unplaced } from "./anchor-ref";

/**
 * A shot's marks as a composition's cues (issues #30, #39): one `class="clip cue"` element each, in the
 * HyperFrames cue language its videos already use, and back. Pure.
 */

/** Rounded so the HTML stays readable and diffs stay small: a millisecond, a thousandth of the picture. */
const r3 = (n: number) => Math.round(n * 1000) / 1000;

const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;");

const boxText = (b: Box) => [b.x, b.y, b.w, b.h].map(r3).join(",");
const textAtText = (t: TextAt) => (typeof t === "object" ? `${r3(t.x)},${r3(t.y)}` : t);

/** Seconds of the composition a new zoom or wide key blends over when it says none (scenes-blend 393). */
export const DEFAULT_BLEND = 0.4;

/** What a scene host's `data-transition` may say. */
export const TRANSITIONS: readonly SceneTransition[] = ["cut", "crossfade", "slide-left", "slide-right", "push"];

/** A blend as a number of seconds, or undefined when the attribute is absent or isn't one. */
const blendOf = (v: string | undefined): number | undefined => (v !== undefined && v.trim() !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 ? r3(Number(v)) : undefined);

/** A scene host's joint fields, read from its attributes; undefined when it says none. */
export function jointOf(a: Readonly<Record<string, string>> | undefined): SceneJoint | undefined {
  if (!a) return undefined;
  const joint: SceneJoint = {};
  const blend = blendOf(a["data-blend"]);
  if (blend !== undefined) joint.blend = blend;
  if (a["data-ease"]) joint.ease = a["data-ease"];
  if (a["data-carry"] === "false") joint.carry = false;
  if (TRANSITIONS.includes(a["data-transition"] as SceneTransition)) joint.transition = a["data-transition"] as SceneTransition;
  return Object.keys(joint).length > 0 ? joint : undefined;
}

/** Why a joint can't be written, or null: a blend of 0 to 30 seconds, an ease's name, a transition the runtime plays. */
export function jointProblem(j: { blend?: unknown; ease?: unknown; carry?: unknown; transition?: unknown }): string | null {
  if (j.blend !== undefined && j.blend !== null && !(typeof j.blend === "number" && Number.isFinite(j.blend) && j.blend >= 0 && j.blend <= 30)) return "blend is seconds of the composition, 0 to 30.";
  if (j.ease !== undefined && j.ease !== null && !(typeof j.ease === "string" && /^[\w.(),-]+$/.test(j.ease))) return "ease is a GSAP ease's name (power2.inOut).";
  if (j.carry !== undefined && j.carry !== null && typeof j.carry !== "boolean") return "carry is true or false.";
  if (j.transition !== undefined && j.transition !== null && !TRANSITIONS.includes(j.transition as SceneTransition)) return `transition is one of ${TRANSITIONS.join(", ")}.`;
  return null;
}

/** The cue a mark becomes in a slot: its span in frames turned into seconds of the slot. */
export function cueOfMark(mark: Mark, slot: string, span: { from: number; to: number }, fps: number): Cue {
  const to = span.to > span.from ? span.to : span.from + 10;
  return {
    id: `${slot}-${mark.id}`,
    kind: mark.kind,
    start: r3(span.from / fps),
    duration: r3(Math.max(1, to - span.from) / fps),
    text: mark.text,
    target: mark.target,
    crop: mark.crop,
    pad: mark.pad,
    textAt: mark.textAt,
    mark: mark.id,
  };
}

/** A mark's span in frames, when its pin says it without the shot's events: a frame or a range. Null for an event pin. */
export function spanOfPin(mark: Mark): { from: number; to: number } | null {
  const p = mark.pin;
  if (p.type === "frame") return { from: p.frame, to: p.frame };
  if (p.type === "range") return { from: Math.min(p.from, p.to), to: Math.max(p.from, p.to) };
  return null;
}

/** A cue's element. `hidden` keeps it in the file but off the picture (a mark whose event this shot couldn't place). */
export function cueHtml(cue: Cue, hidden = false): string {
  // A wide key is a camera key with no target: the form `cameraCues` writes and the runtime's camera track reads.
  const attrs: [string, string][] = cue.kind === "wide"
    ? [["id", cue.id], ["class", "clip cue"], ["data-cue", "zoom"], ["data-camera", "wide"], ["data-start", String(r3(cue.start))], ["data-duration", String(r3(cue.duration))]]
    : [
        ["id", cue.id],
        ["class", "clip cue"],
        ["data-cue", cue.kind],
        ["data-start", String(r3(cue.start))],
        ["data-duration", String(r3(cue.duration))],
        ["data-crop", boxText(cue.crop)],
        ["data-pad", String(r3(cue.pad))],
        ["data-text-at", textAtText(cue.textAt)],
      ];
  if (cue.blend !== undefined) attrs.push(["data-blend", String(r3(cue.blend))]);
  if (cue.ease) attrs.push(["data-ease", cue.ease]);
  if (cue.kind !== "wide") for (const [k, v] of Object.entries(formatAttributes(cue))) if (v !== null) attrs.push([k, v]);
  if (cue.target) attrs.push(["data-target", cue.target]);
  if (cue.mark) attrs.push(["data-mark", cue.mark]);
  if (hidden) attrs.push(["data-hidden", ""]);
  const open = attrs.map(([k, v]) => (v === "" && k === "data-hidden" ? k : `${k}="${escapeAttr(v)}"`)).join(" ");
  return `<div ${open}>${escapeText(cue.text)}</div>`;
}

const KINDS = new Set(["zoom", "highlight", "caption", "note"]);
/** Every kind HomeStudio's cue runtime draws itself: a mark's, and the cursor. */
const NATIVE = new Set([...KINDS, "cursor"]);

/** Whether a shot's picture has no pointer, so its data track's is drawn over it: a web shot filmed clean says so in its manifest. */
export const pointerIsOverlay = (manifest: Record<string, unknown>): boolean => manifest.pointer === "overlay";

/** A scene's cursor cue: the data track's pointer drawn over its whole clip (issue #81). Restyled by CSS, hidden by `data-hidden`. */
export function cursorHtml(slot: string, seconds: number): string {
  return `<div id="${escapeAttr(slot)}-cursor" class="clip cue" data-cue="cursor" data-start="0" data-duration="${r3(seconds)}"></div>`;
}

function boxOf(text: string | null | undefined): Box | null {
  const n = (text ?? "").split(",").map(Number);
  return n.length === 4 && n.every(Number.isFinite) ? { x: n[0]!, y: n[1]!, w: n[2]!, h: n[3]! } : null;
}

function textAtOf(text: string | null | undefined): TextAt {
  if (text === "above" || text === "below" || text === "top" || text === "middle" || text === "bottom") return text;
  const n = (text ?? "").split(",").map(Number);
  return n.length === 2 && n.every(Number.isFinite) ? { x: n[0]!, y: n[1]! } : "bottom";
}

/** A format's own values, from `data-crop-<format>` and `data-text-at-<format>`. A value that doesn't read is left out, so the shared one plays. */
function formatsOf(attributes: Record<string, string>): Record<string, CueFormat> {
  const out: Record<string, CueFormat> = {};
  for (const [attr, value] of Object.entries(attributes)) {
    const m = /^data-(crop|text-at)-(\d+x\d+)$/.exec(attr);
    if (!m) continue;
    if (m[1] === "crop") {
      const box = boxOf(value);
      if (box) (out[m[2]!] ??= {}).crop = box;
    } else if (value) (out[m[2]!] ??= {}).textAt = textAtOf(value);
  }
  return out;
}

/** A cue read back from its element's attributes and text, or null for an element that isn't one of HomeStudio's cue kinds. */
export function cueOfElement(attributes: Record<string, string>, text: string): Cue | null {
  const kind = attributes["data-cue"];
  // A camera track's keyframe is the Camera lane's (HomeStudio#98), not a cue of its own.
  if (!kind || !KINDS.has(kind) || !attributes.id || attributes["data-camera"] !== undefined) return null;
  const formats = formatsOf(attributes);
  const blend = blendOf(attributes["data-blend"]);
  return {
    id: attributes.id,
    kind: kind as Cue["kind"],
    start: Number(attributes["data-start"] ?? 0) || 0,
    duration: Number(attributes["data-duration"] ?? 0) || 0,
    text: text.trim(),
    target: attributes["data-target"] || null,
    crop: boxOf(attributes["data-crop"]) ?? { x: 0, y: 0, w: 1, h: 1 },
    pad: Number(attributes["data-pad"] ?? 0.25) || 0,
    textAt: textAtOf(attributes["data-text-at"]),
    mark: attributes["data-mark"] || null,
    ...(blend !== undefined ? { blend } : {}),
    ...(attributes["data-ease"] ? { ease: attributes["data-ease"] } : {}),
    ...(Object.keys(formats).length > 0 ? { formats } : {}),
  };
}

/** What `cueElementOf` reads of an element: the SDK's snapshot, as far as a cue needs it. */
export interface ElementLike {
  tag: string;
  attributes: Readonly<Record<string, string>>;
  classNames: readonly string[];
  inlineStyles: Readonly<Record<string, string>>;
  text: string | null;
  children: readonly ElementLike[];
}

/** Attributes the timing and kind say, and the link between a split cue's pieces, kept off a cue element's properties. */
const TIMING = new Set(["data-cue", "data-start", "data-duration", "data-anchor", "data-anchor-end", "data-piece-of"]);

/**
 * A cue a split ran through is played as a piece on each side of the cut (a cue ends with its scene). Each piece says
 * which cue it was (`data-piece-of`, its id before the first split), and an edit of one piece's words, kind or look
 * is made to every piece, so the cue still reads as one.
 */
export const PIECE_OF = "data-piece-of";

/** A property's name as `data-<name>` takes it: lowercase words and dashes, never HyperFrames' own `hf-`. */
export const PROP_NAME = /^(?!hf-)[a-z][a-z0-9-]*$/;

/** Its words: each child's that has any, by its first class, or else its own text. */
function wordsOf(el: ElementLike): CueWords[] {
  const parts = el.children.filter((c) => (c.text ?? "").trim() !== "");
  if (parts.length > 0) return parts.map((c) => ({ part: c.classNames[0] ?? c.tag, text: (c.text ?? "").trim() }));
  return [{ part: null, text: (el.text ?? "").trim() }];
}

/** Any cue element as the editor shows it, whatever runtime plays it; null for an element that isn't a cue. */
export function cueElementOf(el: ElementLike): CueElement | null {
  const kind = el.attributes["data-cue"];
  const id = el.attributes.id;
  if (!kind || !id) return null;
  const props: Record<string, string> = {};
  for (const [k, v] of Object.entries(el.attributes)) if (k.startsWith("data-") && !TIMING.has(k) && !k.startsWith("data-hf-")) props[k.slice(5)] = v;
  return {
    id,
    kind,
    start: Number(el.attributes["data-start"] ?? 0) || 0,
    duration: Number(el.attributes["data-duration"] ?? 0) || 0,
    props,
    words: wordsOf(el),
    native: NATIVE.has(kind),
    ...(el.attributes[PIECE_OF] && !(kind === "zoom" && props.camera !== undefined) ? { pieceOf: el.attributes[PIECE_OF] } : {}),
    ...(unplaced(el.attributes["data-anchor"]) ? { anchor: unplaced(el.attributes["data-anchor"]) } : {}),
    ...(unplaced(el.attributes["data-anchor-end"]) ? { anchorEnd: unplaced(el.attributes["data-anchor-end"]) } : {}),
  };
}

const kebab = (camel: string) => camel.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

/** An element written out again from its snapshot, with `attributes` in place of its own: how a cue is copied. */
export function elementHtml(el: ElementLike, attributes: Record<string, string> = { ...el.attributes }): string {
  const all: Record<string, string> = { ...attributes };
  if (el.classNames.length > 0) all.class = el.classNames.join(" ");
  const style = Object.entries(el.inlineStyles).map(([k, v]) => `${kebab(k)}: ${v}`).join("; ");
  if (style) all.style = style;
  const open = Object.entries(all).map(([k, v]) => `${k}="${escapeAttr(v)}"`).join(" ");
  const inner = el.children.length > 0 ? el.children.map((c) => elementHtml(c)).join("") : escapeText(el.text ?? "");
  return `<${el.tag}${open ? ` ${open}` : ""}>${inner}</${el.tag}>`;
}

/**
 * One format's own values as its element's attributes: `data-crop-<format>` and `data-text-at-<format>`,
 * each null (taken away, so the format plays the shared one) when `values` leaves it out.
 */
export function cueFormatAttributes(format: string, values: CueFormat | undefined): Record<string, string | null> {
  return {
    [`data-crop-${format}`]: values?.crop ? boxText(values.crop) : null,
    [`data-text-at-${format}`]: values?.textAt ? textAtText(values.textAt) : null,
  };
}

/** A format's id as attribute names carry it: `16x9`. */
export const FORMAT_ID = /^\d+x\d+$/;

/** Every format's own values the cue carries, as attributes; a format it says nothing of (or no format id at all) isn't in them. */
function formatAttributes(cue: Cue): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [format, values] of Object.entries(cue.formats ?? {})) {
    if (!FORMAT_ID.test(format)) continue;
    if (values?.crop) out[`data-crop-${format}`] = boxText(values.crop);
    if (values?.textAt) out[`data-text-at-${format}`] = textAtText(values.textAt);
  }
  return out;
}

const PLACES = new Set(["above", "below", "top", "middle", "bottom"]);
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/** Why a format's own values can't be written, or null when they can: a box of four shares with a size, and a place the words know. */
export function cueFormatProblem(values: CueFormat | undefined): string | null {
  if (values === undefined || values === null) return null;
  if (typeof values !== "object") return "A format's own values are an object of crop and textAt.";
  const { crop, textAt } = values;
  if (crop !== undefined && crop !== null) {
    if (typeof crop !== "object" || ![crop.x, crop.y, crop.w, crop.h].every(finite) || crop.w <= 0 || crop.h <= 0) return "crop is a box: x, y, w and h as shares, with a width and a height.";
  }
  if (textAt !== undefined && textAt !== null) {
    const ok = typeof textAt === "string" ? PLACES.has(textAt) : typeof textAt === "object" && finite(textAt.x) && finite(textAt.y);
    if (!ok) return 'textAt is "above", "below", "top", "middle", "bottom" or a spot {x, y} of the picture.';
  }
  return null;
}

/** The attributes a cue's element carries, for an edit through the SDK's setAttribute. */
export function cueAttributes(cue: Cue): Record<string, string | null> {
  const joint = { "data-blend": cue.blend !== undefined ? String(r3(cue.blend)) : null, "data-ease": cue.ease || null };
  if (cue.kind === "wide") return { "data-cue": "zoom", "data-camera": "wide", "data-start": String(r3(cue.start)), "data-duration": String(r3(cue.duration)), ...joint };
  return {
    ...joint,
    "data-cue": cue.kind,
    "data-start": String(r3(cue.start)),
    "data-duration": String(r3(cue.duration)),
    "data-crop": boxText(cue.crop),
    "data-pad": String(r3(cue.pad)),
    "data-text-at": textAtText(cue.textAt),
    "data-target": cue.target,
    ...formatAttributes(cue),
  };
}

/** A shot's marks as cue elements. A mark pinned to an event its page didn't place comes in hidden at the start, to be placed by hand. */
export function cuesOf(marks: Mark[], slot: string, fps: number, spans?: Record<string, { from: number; to: number }>): string[] {
  return marks
    .filter((m) => m.kind !== "note")
    .map((m) => {
      const span = spans?.[m.id] ?? spanOfPin(m);
      return cueHtml(cueOfMark(m, slot, span ?? { from: 0, to: 30 }, fps), span === null);
    });
}
