import { Highlighter, StickyNote, Type, ZoomIn, type LucideIcon } from "lucide-react";
import type { Mark, MarkKind, MarkPin } from "@homestudio/contract/api";
import type { DataEvent, EventKind } from "@/components/recipe-editor/hints";

export type { Mark, MarkKind, MarkPin };

/** What a mark is and how a pin turns into the frames it covers in a shot. */

export const KINDS: MarkKind[] = ["zoom", "highlight", "caption", "note"];

export const KIND_META: Record<MarkKind, { label: string; color: string; icon: LucideIcon; blurb: string }> = {
  zoom: { label: "Zoom", color: "var(--chart-2)", icon: ZoomIn, blurb: "The camera on a region, following it" },
  highlight: { label: "Highlight", color: "var(--lane-6)", icon: Highlighter, blurb: "Outline a region of the picture" },
  caption: { label: "Caption", color: "var(--chart-4)", icon: Type, blurb: "Words on the picture" },
  note: { label: "Note", color: "var(--chart-5)", icon: StickyNote, blurb: "A plain note on the moment" },
};

/** The frames a mark pinned to an event covers around it, by kind: a zoom eases in before the blow, a caption stays to be read. */
export const EVENT_WINDOW: Record<MarkKind, { before: number; after: number }> = {
  zoom: { before: 6, after: 18 },
  highlight: { before: 2, after: 14 },
  caption: { before: 0, after: 45 },
  note: { before: 0, after: 0 },
};

/** A mark pinned to one frame still shows for this many frames while the clip plays, or you'd never catch it. */
export const LINGER = 10;

const newId = (): string => `m-${crypto.randomUUID().slice(0, 8)}`;

export function newMark(kind: MarkKind, pin: MarkPin, patch: Partial<Mark> = {}): Mark {
  return {
    id: newId(),
    kind,
    pin,
    text: "",
    target: null,
    crop: { x: 0.35, y: 0.3, w: 0.3, h: 0.4 },
    pad: 0.25,
    textAt: kind === "caption" ? "bottom" : "above",
    ...patch,
  };
}

export interface Span {
  from: number;
  to: number;
  /** The event it is pinned to, when it is. */
  event: DataEvent | null;
  /** Pinned to an event this shot doesn't have: a newer shot lost it. */
  orphan: boolean;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function spanOf(mark: Mark, events: DataEvent[], frames: number): Span {
  const last = Math.max(0, frames - 1);
  const p = mark.pin;
  if (p.type === "frame") return { from: clamp(p.frame, 0, last), to: clamp(p.frame, 0, last), event: null, orphan: false };
  if (p.type === "range") return { from: clamp(Math.min(p.from, p.to), 0, last), to: clamp(Math.max(p.from, p.to), 0, last), event: null, orphan: false };
  const event = events.find((e) => e.id === p.event) ?? null;
  if (!event) return { from: 0, to: 0, event: null, orphan: true };
  return { from: clamp(event.frame - p.before, 0, last), to: clamp(event.frame + p.after, 0, last), event, orphan: false };
}

export const spansOf = (marks: Mark[], events: DataEvent[], frames: number): Map<string, Span> => new Map(marks.map((m) => [m.id, spanOf(m, events, frames)]));

/** Whether the mark applies at `frame`. A one-frame mark lingers so it can be seen while playing. */
export function isActive(span: Span | undefined, frame: number): boolean {
  if (!span || span.orphan) return false;
  return frame >= span.from && frame <= (span.to === span.from ? span.to + LINGER : span.to);
}

export function nearestEvent(events: DataEvent[], frame: number, within = Infinity): DataEvent | null {
  let best: DataEvent | null = null;
  for (const e of events) if (Math.abs(e.frame - frame) <= within && (!best || Math.abs(e.frame - frame) < Math.abs(best.frame - frame))) best = e;
  return best;
}

/** The same mark pinned another way, from where it sits now. */
export function repin(mark: Mark, to: MarkPin["type"], span: Span, playhead: number, events: DataEvent[], frames: number): MarkPin {
  const last = Math.max(0, frames - 1);
  if (to === "frame") return { type: "frame", frame: span.from };
  if (to === "range") return { type: "range", from: span.from, to: span.to > span.from ? span.to : clamp(span.from + 30, 0, last) };
  const near = span.event ?? nearestEvent(events, span.from) ?? nearestEvent(events, playhead);
  if (!near) return mark.pin;
  return { type: "event", event: near.id, ...EVENT_WINDOW[mark.kind] };
}

/** `hit · fat`, with `#2` only where there is more than one. */
export const eventName = (e: DataEvent, kinds: Record<string, EventKind> = {}): string => `${kinds[e.kind]?.label ?? e.kind} · ${e.subject}${e.of > 1 ? ` #${e.nth}` : ""}`;

export function pinSummary(pin: MarkPin, events: DataEvent[], kinds?: Record<string, EventKind>): string {
  if (pin.type === "frame") return `frame ${pin.frame}`;
  if (pin.type === "range") return `frames ${Math.min(pin.from, pin.to)}–${Math.max(pin.from, pin.to)}`;
  const e = events.find((x) => x.id === pin.event);
  return e ? `${eventName(e, kinds)} · f${e.frame}` : `${pin.event} (not in this shot)`;
}

export const markTitle = (m: Mark): string => m.text.trim() || `${KIND_META[m.kind].label}${m.target ? ` on ${m.target}` : ""}`;

/**
 * A mark moved by `by` frames, as `,` and `.` move it: a frame or a whole range shifts, kept inside
 * the shot. A mark pinned to an event stays with its event (its window is set in the panel).
 */
export function shiftPin(pin: MarkPin, by: number, frames: number): MarkPin {
  const last = Math.max(0, frames - 1);
  if (pin.type === "frame") return { type: "frame", frame: clamp(pin.frame + by, 0, last) };
  if (pin.type === "range") {
    const from = Math.min(pin.from, pin.to);
    const len = Math.abs(pin.to - pin.from);
    const start = clamp(from + by, 0, Math.max(0, last - len));
    return { type: "range", from: start, to: start + len };
  }
  return pin;
}
