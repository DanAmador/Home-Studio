/**
 * Which of HomeStudio's cues a click on the picture lands on. A cue's element covers the whole picture with
 * `pointer-events: none` (the engine's STYLESHEET), so HyperFrames' picking passes through it to the footage behind;
 * what a cue draws is its words (`.hs-words`) and its box (`.hs-box`), and a click on those picks the cue instead.
 */

export interface CueOnPicture {
  slot: string;
  id: string;
}

/** What a cue draws, where, in the picture's own pixels. */
export interface Drawn extends CueOnPicture {
  part: "words" | "box";
  left: number;
  top: number;
  width: number;
  height: number;
}

/** How far into a box from its edge a click is on the box; deeper in is on what the box frames. */
const BOX_EDGE = 24;

/** The cue drawn at (x, y) of the picture: the last drawn first (it's on top), its words anywhere inside, its box along its edge. */
export function cueAt(drawn: Drawn[], x: number, y: number): CueOnPicture | null {
  for (let i = drawn.length - 1; i >= 0; i--) {
    const d = drawn[i]!;
    const inside = x >= d.left && x <= d.left + d.width && y >= d.top && y <= d.top + d.height;
    if (!inside) continue;
    if (d.part === "box") {
      const edge = Math.min(x - d.left, d.left + d.width - x, y - d.top, d.top + d.height - y);
      if (edge > BOX_EDGE) continue;
    }
    return { slot: d.slot, id: d.id };
  }
  return null;
}

/** Every cue's words and box showing on the player's picture now, in its document's order. */
function drawnIn(doc: Document): Drawn[] {
  const out: Drawn[] = [];
  for (const cue of Array.from(doc.querySelectorAll<HTMLElement>(".cue[data-cue]"))) {
    const slot = cue.closest<HTMLElement>("[data-composition-id]")?.getAttribute("data-composition-id");
    if (!slot || !cue.id) continue;
    for (const el of Array.from(cue.querySelectorAll<HTMLElement>(".hs-words, .hs-box"))) {
      const style = doc.defaultView?.getComputedStyle(el);
      if (!style || style.display === "none" || style.visibility !== "visible" || Number(style.opacity) <= 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      out.push({ slot, id: cue.id, part: el.classList.contains("hs-box") ? "box" : "words", left: r.left, top: r.top, width: r.width, height: r.height });
    }
  }
  return out;
}

/** The cue drawn under the page's point (clientX, clientY) on the player's picture; null when none is, or the document isn't one we may read. */
export function cueAtPoint(iframe: HTMLIFrameElement | null, clientX: number, clientY: number): CueOnPicture | null {
  if (!iframe) return null;
  let doc: Document | null;
  try {
    doc = iframe.contentDocument;
  } catch {
    return null;
  }
  if (!doc || !iframe.offsetWidth || !iframe.offsetHeight) return null;
  // The player scales its iframe to fit: the page's pixels to the picture's.
  const r = iframe.getBoundingClientRect();
  const x = ((clientX - r.left) * iframe.offsetWidth) / r.width;
  const y = ((clientY - r.top) * iframe.offsetHeight) / r.height;
  return cueAt(drawnIn(doc), x, y);
}
