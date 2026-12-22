import type { CompositionLine } from "@homestudio/contract/api";
import { slotOfSrc } from "./languages-panel";

/** A line showing on the picture: its words' box in the player's own pixels. */
export interface LineOnPicture {
  line: CompositionLine;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The element a text line is on in its scene's root: by `data-hf-id`, or `#id` for one with only an id attribute. */
function elementOfLine(root: Element, line: CompositionLine): HTMLElement | null {
  try {
    return line.id.startsWith("#") ? root.querySelector<HTMLElement>(`#${CSS.escape(line.id.slice(1))}`) : root.querySelector<HTMLElement>(`[data-hf-id="${CSS.escape(line.id)}"]`);
  } catch {
    return null;
  }
}

/** The line whose words hold the point (x, y) of the picture; the smallest box wins where two overlap. Pure over the boxes. */
export function lineAtBoxes(boxes: LineOnPicture[], x: number, y: number): CompositionLine | null {
  let best: LineOnPicture | null = null;
  for (const b of boxes) {
    if (x < b.left || x > b.left + b.width || y < b.top || y > b.top + b.height) continue;
    if (!best || b.width * b.height <= best.width * best.height) best = b;
  }
  return best?.line ?? null;
}

const shown = (doc: Document, el: Element) => {
  const style = doc.defaultView?.getComputedStyle(el);
  return !!style && style.display !== "none" && style.visibility === "visible" && Number(style.opacity) > 0;
};

/** The element showing a line's words: a cue caption's words are drawn in its `.hs-words` (the cue's own element spans the picture), a voice group is the caption track's group coming on at the line's `at`. */
function elementShowing(doc: Document, line: CompositionLine): HTMLElement | null {
  if (line.kind === "voice") {
    const group = Array.from(doc.querySelectorAll<HTMLElement>(".caption-group[data-in]")).find((g) => Math.abs(Number(g.getAttribute("data-in")) - (line.at ?? -1)) < 0.005);
    return group && shown(doc, group) ? (group.querySelector<HTMLElement>(".caption-line") ?? group) : null;
  }
  const slot = slotOfSrc(line.src);
  const root = slot ? doc.querySelector(`[data-composition-id="${CSS.escape(slot)}"]`) : null;
  const el = root && elementOfLine(root, line);
  return line.kind === "caption" ? (el?.querySelector<HTMLElement>(".hs-words") ?? null) : el;
}

/** Every line showing on the player's picture now, with its box. */
export function linesShowing(doc: Document, lines: CompositionLine[]): LineOnPicture[] {
  const out: LineOnPicture[] = [];
  for (const line of lines) {
    const el = elementShowing(doc, line);
    if (!el) continue;
    if (!shown(doc, el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    out.push({ line, left: r.left, top: r.top, width: r.width, height: r.height });
  }
  return out;
}

/** The text line under the page's point on the player's picture, with its box in the page's pixels; null when none, or the document isn't one we may read. */
export function lineAtPoint(iframe: HTMLIFrameElement | null, lines: CompositionLine[], clientX: number, clientY: number): { line: CompositionLine; box: { left: number; top: number; width: number; height: number } } | null {
  if (!iframe) return null;
  let doc: Document | null;
  try {
    doc = iframe.contentDocument;
  } catch {
    return null;
  }
  if (!doc || !iframe.offsetWidth || !iframe.offsetHeight) return null;
  // The player scales its iframe to fit: the page's pixels to the picture's, and back.
  const r = iframe.getBoundingClientRect();
  const kx = r.width / iframe.offsetWidth;
  const ky = r.height / iframe.offsetHeight;
  const boxes = linesShowing(doc, lines);
  const line = lineAtBoxes(boxes, (clientX - r.left) / kx, (clientY - r.top) / ky);
  const b = boxes.find((x) => x.line === line);
  if (!line || !b) return null;
  return { line, box: { left: r.left + b.left * kx, top: r.top + b.top * ky, width: b.width * kx, height: b.height * ky } };
}
