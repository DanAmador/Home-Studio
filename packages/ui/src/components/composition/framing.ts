/**
 * A format's framing of a shot (ADR 0003), as the page edits it: a target is `rect:x,y,w,h` in film
 * pixels or region names joined by `+`. Moving and zooming work on a box; a region target turns into
 * the box of the film it would show first, so the owner can nudge from there.
 */

import type { FramingElement, FramingScene, LostSpan } from "@homestudio/contract/api";

export type Rect = [number, number, number, number];

export function parseRect(target: string | null | undefined): Rect | null {
  const m = /^rect:([\d.]+),([\d.]+),([\d.]+),([\d.]+)$/.exec(target ?? "");
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] : null;
}

export const rectTarget = ([x, y, w, h]: Rect): string => `rect:${[x, y, w, h].map((n) => Math.round(n)).join(",")}`;

/** The whole film. */
export const wholeFilm = (film: { width: number; height: number }): string => rectTarget([0, 0, film.width, film.height]);

/** Kept inside the film, and never smaller than a tenth of it. */
function clampRect([x, y, w, h]: Rect, film: { width: number; height: number }): Rect {
  const cw = Math.min(film.width, Math.max(film.width / 10, w));
  const ch = Math.min(film.height, Math.max(film.height / 10, h));
  return [Math.min(Math.max(0, x), film.width - cw), Math.min(Math.max(0, y), film.height - ch), cw, ch];
}

/** The box `by` (0.1 = 10%) closer in (positive) or further out (negative), round its centre. */
export function zoomRect(rect: Rect, by: number, film: { width: number; height: number }): Rect {
  const [x, y, w, h] = rect;
  const k = 1 - by;
  const nw = w * k;
  const nh = h * k;
  return clampRect([x + (w - nw) / 2, y + (h - nh) / 2, nw, nh], film);
}

/** The box moved by a share of its own size (`dx` 0.1 = a tenth of its width to the right). */
export function panRect([x, y, w, h]: Rect, dx: number, dy: number, film: { width: number; height: number }): Rect {
  return clampRect([x + dx * w, y + dy * h, w, h], film);
}

/** What a footage element can be framed on in a format: Auto (no target of its own), everyone, one region, or a box set by hand. */
export function frameOnOptions(el: Pick<FramingElement, "regions" | "film">): { value: string | null; label: string }[] {
  return [{ value: null, label: "Auto" }, { value: "all", label: "Everyone" }, ...el.regions.map((r) => ({ value: r, label: r })), ...(el.film ? [{ value: "rect", label: "A box I set" }] : [])];
}

/**
 * What a clip's Frame on shows for its format's target: the options, with one more saying the target as it is when it is
 * none of them (two regions joined, a box without a film to nudge it in), and the one picked. Picking Auto then resets it.
 */
export function frameOnChoice(el: Pick<FramingElement, "regions" | "film">, target: string | null): { options: { value: string | null; label: string; disabled?: boolean }[]; picked: string } {
  const options: { value: string | null; label: string; disabled?: boolean }[] = frameOnOptions(el);
  if (target === null) return { options, picked: "" };
  if (parseRect(target) && options.some((o) => o.value === "rect")) return { options, picked: "rect" };
  if (options.some((o) => o.value === target)) return { options, picked: target };
  // A region name has no colon, so this value is never a region's.
  const custom = `custom:${target}`;
  return { options: [...options, { value: custom, label: `Custom: ${target}`, disabled: true }], picked: custom };
}

/** Every span of a scene where a crop of the wide film loses the action in a format, in order. */
export function lostIn(scene: Pick<FramingScene, "elements"> | undefined, format: string): LostSpan[] {
  return (scene?.elements ?? []).flatMap((e) => e.losesAction?.[format] ?? []).sort((a, b) => a.from - b.from);
}

/** The words of each box outside title-safe, the middle 80% of the frame (the studio's Safe zones overlay draws the same box). */
export function outsideTitleSafe(rects: { text: string; x: number; y: number; w: number; h: number }[], frameW: number, frameH: number): string[] {
  const x0 = frameW * 0.1, y0 = frameH * 0.1, x1 = frameW * 0.9, y1 = frameH * 0.9;
  return rects.filter((r) => r.w > 0 && r.h > 0 && (r.x < x0 || r.y < y0 || r.x + r.w > x1 || r.y + r.h > y1)).map((r) => r.text.trim()).filter(Boolean);
}

/**
 * The words showing in a scene of the monitor's player now, with where they sit in the scene's frame: each element's own
 * text (not a faded, hidden or display-none one, nor one inside such an element), as the box its words fill. Null where
 * the player can't be read (not loaded, another origin, the scene not in it).
 */
export function wordsShowing(iframe: HTMLIFrameElement | null | undefined, slot: string): { rects: { text: string; x: number; y: number; w: number; h: number }[]; width: number; height: number } | null {
  try {
    const doc = iframe?.contentDocument;
    const win = iframe?.contentWindow;
    if (!doc || !win) return null;
    const found = doc.querySelectorAll<HTMLElement>(`[data-composition-id="${CSS.escape(slot)}"]`);
    if (found.length !== 1) return null;
    const root = found[0]!;
    const frame = root.getBoundingClientRect();
    const rects: { text: string; x: number; y: number; w: number; h: number }[] = [];
    for (const el of [root, ...root.querySelectorAll<HTMLElement>("*")]) {
      if (["SCRIPT", "STYLE", "NOSCRIPT"].includes(el.tagName)) continue;
      const own = [...el.childNodes].filter((n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== "");
      if (own.length === 0) continue;
      let shown = true;
      for (let at: HTMLElement | null = el; at && shown; at = at === root ? null : at.parentElement) {
        const style = win.getComputedStyle(at);
        shown = style.opacity !== "0" && style.display !== "none" && style.visibility !== "hidden";
      }
      if (!shown) continue;
      // The box the words fill, not the element's (a block spans its parent's width however short its words).
      const range = doc.createRange();
      range.setStartBefore(own[0]!);
      range.setEndAfter(own[own.length - 1]!);
      const box = range.getBoundingClientRect();
      rects.push({ text: own.map((n) => n.textContent ?? "").join(" ").replace(/\s+/g, " ").trim(), x: box.left - frame.left, y: box.top - frame.top, w: box.width, h: box.height });
    }
    return { rects, width: root.clientWidth || frame.width, height: root.clientHeight || frame.height };
  } catch {
    return null;
  }
}
