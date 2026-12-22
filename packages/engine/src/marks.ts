import type { Box, Mark, MarkKind, MarkPin, TextAt } from "@homestudio/contract/api";

/** Why a list of marks can't be kept, in words for whoever sent it. */
export class MarksError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarksError";
  }
}

const KINDS: readonly MarkKind[] = ["zoom", "highlight", "caption", "note"];
const PLACES = ["above", "below", "top", "middle", "bottom"] as const;
/** More than a shot could ever want; a bound so a runaway client can't grow a store file without end. */
export const MAX_MARKS = 1000;
const MAX_TEXT = 5000;
const MAX_ID = 64;
const MAX_EVENT = 200;
const MAX_SCALE = 10;
const MAX_PAD = 4;
const MAX_TARGET = 120;
/** How much room a zoom leaves round its box unless told, as a share of the box's size. */
export const DEFAULT_PAD = 0.25;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function frame(v: unknown, where: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new MarksError(`${where} must be a whole frame, at least 0.`);
  return v;
}

function share(v: unknown, where: string): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) throw new MarksError(`${where} must be a share of the picture, from 0 to 1.`);
  return v;
}

function pinOf(v: unknown, where: string): MarkPin {
  if (!isObj(v)) throw new MarksError(`${where} must be an object.`);
  switch (v.type) {
    case "frame":
      return { type: "frame", frame: frame(v.frame, `${where}.frame`) };
    case "range":
      return { type: "range", from: frame(v.from, `${where}.from`), to: frame(v.to, `${where}.to`) };
    case "event":
      if (typeof v.event !== "string" || v.event.trim() === "" || v.event.length > MAX_EVENT) {
        throw new MarksError(`${where}.event must name a data-track event, like "hit:fat#2".`);
      }
      return { type: "event", event: v.event, before: frame(v.before, `${where}.before`), after: frame(v.after, `${where}.after`) };
    default:
      throw new MarksError(`${where}.type must be frame, range or event.`);
  }
}

function boxOf(v: unknown, where: string): Box {
  if (!isObj(v)) throw new MarksError(`${where} must be {x, y, w, h}.`);
  return { x: share(v.x, `${where}.x`), y: share(v.y, `${where}.y`), w: share(v.w, `${where}.w`), h: share(v.h, `${where}.h`) };
}

function textAtOf(v: unknown, where: string): TextAt {
  if (PLACES.includes(v as (typeof PLACES)[number])) return v as TextAt;
  if (isObj(v)) return { x: share(v.x, `${where}.x`), y: share(v.y, `${where}.y`) };
  throw new MarksError(`${where} must be above, below, top, middle, bottom, or a spot {x, y}.`);
}

/**
 * A mark from before marks were cues (issue #39), in today's shape: a zoom's scale and spot become the
 * box it filled, with no room round it; a highlight's region becomes its box; a caption's place stays.
 */
function fromOldShape(v: Obj, where: string): Obj {
  const scale = typeof v.scale === "number" && Number.isFinite(v.scale) ? Math.min(MAX_SCALE, Math.max(1, v.scale)) : 1;
  const focus = isObj(v.focus) ? v.focus : { x: 0.5, y: 0.5 };
  const size = 1 / scale;
  const clampTo = (n: unknown) => Math.min(1 - size, Math.max(0, (typeof n === "number" ? n : 0.5) - size / 2));
  const crop = v.kind === "zoom" ? { x: clampTo(focus.x), y: clampTo(focus.y), w: size, h: size } : (v.rect ?? { x: 0, y: 0, w: 1, h: 1 });
  return { ...v, target: null, crop, pad: v.kind === "zoom" ? 0 : DEFAULT_PAD, textAt: v.captionAt ?? "bottom" };
}

function markOf(raw: unknown, where: string): Mark {
  if (!isObj(raw)) throw new MarksError(`${where} must be an object.`);
  const v = !("crop" in raw) && ("rect" in raw || "focus" in raw) ? fromOldShape(raw, where) : raw;
  if (typeof v.id !== "string" || v.id.trim() === "" || v.id.length > MAX_ID) throw new MarksError(`${where}.id must be a short, non-empty string.`);
  if (!KINDS.includes(v.kind as MarkKind)) throw new MarksError(`${where}.kind must be one of ${KINDS.join(", ")}.`);
  if (typeof v.text !== "string" || v.text.length > MAX_TEXT) throw new MarksError(`${where}.text must be a string of at most ${MAX_TEXT} characters.`);
  if (v.target !== null && (typeof v.target !== "string" || v.target.trim() === "" || v.target.length > MAX_TARGET)) {
    throw new MarksError(`${where}.target must name a region of the shot's data track, or be null.`);
  }
  if (typeof v.pad !== "number" || !Number.isFinite(v.pad) || v.pad < 0 || v.pad > MAX_PAD) throw new MarksError(`${where}.pad must be from 0 to ${MAX_PAD}.`);
  const crop = boxOf(v.crop, `${where}.crop`);
  if (crop.w <= 0 || crop.h <= 0) throw new MarksError(`${where}.crop must have some width and height.`);
  // Only the fields a mark has: whatever else came along is not kept.
  return {
    id: v.id,
    kind: v.kind as MarkKind,
    pin: pinOf(v.pin, `${where}.pin`),
    text: v.text,
    target: v.target as string | null,
    crop,
    pad: v.pad,
    textAt: textAtOf(v.textAt, `${where}.textAt`),
  };
}

/** A shot's marks as sent or as stored, checked field by field. Throws MarksError with the first thing wrong. */
export function parseMarks(value: unknown): Mark[] {
  if (!Array.isArray(value)) throw new MarksError("marks must be a list.");
  if (value.length > MAX_MARKS) throw new MarksError(`A shot holds at most ${MAX_MARKS} marks; this has ${value.length}.`);
  const marks = value.map((m, i) => markOf(m, `marks[${i}]`));
  const seen = new Set<string>();
  for (const m of marks) {
    if (seen.has(m.id)) throw new MarksError(`Two marks share the id "${m.id}".`);
    seen.add(m.id);
  }
  return marks;
}
