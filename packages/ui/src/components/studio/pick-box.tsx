import { type PointerEvent as ReactPointerEvent, type RefObject, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useAxis } from "../recipe-editor/timeline";
import { cueKey, type Pick, splitCueKey } from "./selection";

/**
 * A press on the timeline that lands on nothing of its own (editor-by-hand 834). Let go in place, it moves the playhead
 * there and the page lets go of what it had picked. Dragged, it draws a box, and what the box touches is picked; ⇧ adds
 * to what was. Escape drops the box. Anything that can be clicked is left alone, and so are the rows' names and the
 * ruler, which moves the playhead with the pick kept, to where it is then split or trimmed. What an empty row offers
 * (empty-row.tsx) keeps its press, and a box may start on it.
 */
const CLICKABLE = 'button,a,input,select,textarea,summary,label,[role="button"],[role="radio"],[role="menuitem"],[role="slider"],[draggable="true"],[data-ruler]';
const SLOP = 4;
const ITEMS = "button[data-clip],[data-sound],[data-cue],[data-overlay-block]";

const pickOf = ({ dataset: d }: HTMLElement): Pick => {
  if (d.clip) return { kind: "scene", slot: d.clip };
  if (d.sound) return { kind: "audio", id: d.sound };
  const { slot, id } = splitCueKey(d.cue ?? d.overlayBlock ?? "");
  // A camera key in the shut Overlays row has no text of its own.
  return id ? { kind: "cue", slot, id } : null;
};

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** What's drawn on the timeline that `box` touches, both on the screen; what lies hidden under the ruler or the rows held under it isn't touched. */
function touched(scroller: HTMLElement, box: Box): Pick[] {
  const held = scroller.querySelector<HTMLElement>("[data-held-rows]");
  const under = held?.getBoundingClientRect().bottom ?? -Infinity;
  const ruler = scroller.querySelector("[data-held-ruler]")?.getBoundingClientRect().bottom ?? -Infinity;
  /** A row before the held ones (the text) scrolls away under the ruler. */
  const before = (el: Element) => !!held && !!(held.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING);
  const picks = [...scroller.querySelectorAll<HTMLElement>(ITEMS)].flatMap((el) => {
    const r = el.getBoundingClientRect();
    const top = held?.contains(el) ? r.top : Math.max(r.top, before(el) ? ruler : under);
    return r.width > 0 && top < r.bottom && r.left <= box.right && r.right >= box.left && top <= box.bottom && r.bottom >= box.top ? (pickOf(el) ?? []) : [];
  });
  const key = (p: Pick) => (p?.kind === "cue" ? cueKey(p.slot, p.id) : JSON.stringify(p));
  return [...new Map(picks.map((p) => [key(p), p])).values()];
}

/** A box drawn from `offer` and let go on it still is no press: its click, which comes right after, is dropped. */
function notPressed(offer: HTMLElement) {
  const drop = (c: Event) => c.stopImmediatePropagation();
  const over = () => {
    window.removeEventListener("click", drop, true);
    window.removeEventListener("pointerdown", over, true);
  };
  offer.blur();
  window.addEventListener("click", drop, true);
  // A quick next press can come before the timer: its click counts.
  window.addEventListener("pointerdown", over, true);
  setTimeout(over);
}

export type BoxPress = (e: ReactPointerEvent<HTMLElement>) => void;

export function PickBox({ press, onPlace, onBox }: { press: RefObject<BoxPress | null>; onPlace?: () => void; onBox?: (picks: Pick[], add: boolean) => void }) {
  const a = useAxis();
  const live = useRef({ a, onPlace, onBox });
  live.current = { a, onPlace, onBox };
  const [box, setBox] = useState<Box | null>(null);
  const drop = useRef<(() => void) | null>(null);
  useEffect(() => () => drop.current?.(), []);
  useImperativeHandle(press, () => (e) => {
    const { onPlace, onBox } = live.current;
    const on = e.target instanceof Element ? e.target.closest<HTMLElement>(CLICKABLE) : null;
    const offer = on?.matches("[data-empty-row]") ? on : null;
    if (!onPlace || e.button !== 0 || (on && !offer)) return;
    const scroller = e.currentTarget;
    const plot = () => scroller.getBoundingClientRect().left + live.current.a.gutter;
    const named = e.clientX < plot();
    const id = e.pointerId;
    // From where it was pressed on the timeline, which may scroll under the box.
    const from = { x: e.clientX + scroller.scrollLeft, y: e.clientY + scroller.scrollTop };
    const [x0, y0] = [e.clientX, e.clientY];
    let now: Box | null = null;
    drop.current?.();
    const stop = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("selectstart", hold, true);
      drop.current = null;
      setBox(null);
    };
    const move = (m: PointerEvent) => {
      if (m.pointerId !== id || named || !onBox) return;
      if (!now && Math.abs(m.clientX - x0) <= SLOP && Math.abs(m.clientY - y0) <= SLOP) return;
      const view = scroller.getBoundingClientRect();
      const x = Math.min(view.right, Math.max(plot(), m.clientX));
      const y = Math.min(view.bottom, Math.max(view.top, m.clientY));
      const [sx, sy] = [from.x - scroller.scrollLeft, from.y - scroller.scrollTop];
      now = { left: Math.min(x, sx), right: Math.max(x, sx), top: Math.min(y, sy), bottom: Math.max(y, sy) };
      const [dx, dy] = [scroller.scrollLeft - view.left, scroller.scrollTop - view.top];
      setBox({ left: now.left + dx, right: now.right + dx, top: now.top + dy, bottom: now.bottom + dy });
    };
    const up = (u: PointerEvent) => {
      if (u.pointerId !== id) return;
      stop();
      if (now) {
        if (offer) notPressed(offer);
        return onBox?.(touched(scroller, now), u.shiftKey);
      }
      if (offer) return;
      if (Math.abs(u.clientX - x0) > SLOP || Math.abs(u.clientY - y0) > SLOP) return;
      const { a } = live.current;
      if (!named) a.seek(a.frameAt(x0, plot() - scroller.scrollLeft));
      onPlace();
    };
    const cancel = () => stop();
    const key = (k: KeyboardEvent) => {
      if (k.key !== "Escape" || !now) return;
      // The page's own Escape (a pick let go, out of a scene) isn't for this one.
      k.preventDefault();
      k.stopImmediatePropagation();
      if (offer) window.addEventListener("pointerup", () => notPressed(offer), { capture: true, once: true });
      stop();
    };
    const hold = (s: Event) => s.preventDefault();
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("selectstart", hold, true);
    drop.current = stop;
  });
  if (!box) return null;
  return <div aria-hidden data-pick-box className="pointer-events-none absolute z-[31] rounded-[3px] border border-foreground/70 bg-foreground/10" style={{ left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top }} />;
}
