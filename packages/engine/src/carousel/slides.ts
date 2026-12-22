import { CAROUSEL_MAX_SLIDES, CAROUSEL_SIZE, type StillsSettings } from "@homestudio/contract/carousel";

/**
 * What a carousel is made of, before any frame is looked at: a short's caption groups as panels, the panels dealt onto
 * slides (workflows 250), and a slide drawn as a page. Pure.
 */

/** One caption group of the short: a line, and where it plays in the recording. */
export interface Panel {
  /** The group's first word id: what the owner's overrides are keyed on, and a word remap keeps. */
  id: string;
  text: string;
  /** The recording it plays and the stretch of it, in seconds of the recording. */
  recording: string;
  from: number;
  to: number;
}

export interface Slide {
  panels: Panel[];
  /** The last slide, one panel alone: the line before the biggest laugh. */
  punchline: boolean;
}

/** A carousel the platform won't take. */
export class CarouselError extends Error {}

/** The panels the carousel keeps: the owner's `hide` leaves one out of the carousel only. */
export function visiblePanels(panels: Panel[], settings: StillsSettings): Panel[] {
  return panels.filter((p) => !settings.panels?.[p.id]?.hide);
}

/**
 * The slides. The punchline is the panel the owner named, else the last one that starts before the biggest laugh's
 * onset (the last of all when nothing laughed): it is alone on the last slide. The rest fill slides of `perSlide`; a
 * leftover of one joins the slide before it as its 4th when `perSlide` is 3, else the last two slides share their
 * panels evenly, so no slide but the punchline's has one panel. An owner's `slide` moves a panel to that slide. A long
 * short that would make more than Instagram's 20 slides puts more panels on each, as few more as fit it in 20 (339): no line
 * is cut or merged, each keeps its own frame. Only an owner's moves past the 20th slide are an error that says so.
 */
export function slidesOf(panels: Panel[], settings: StillsSettings, laughAt: number | null): Slide[] {
  if (panels.length === 0) throw new CarouselError("The short has no caption groups to make panels of: a carousel needs a voice with words.");
  const asked = Math.max(1, Math.round(settings.perSlide || 3));
  const named = settings.punchline ? panels.findIndex((p) => p.id === settings.punchline) : -1;
  let at = named;
  if (at < 0) {
    at = panels.length - 1;
    if (laughAt !== null) for (let i = 0; i < panels.length; i++) if (panels[i]!.from <= laughAt) at = i;
  }
  const punchline = panels[at]!;
  const rest = panels.filter((_, i) => i !== at);
  // The punchline has the last slide; the rest fit the others.
  const per = Math.max(asked, Math.ceil(rest.length / (CAROUSEL_MAX_SLIDES - 1)));
  const slides: Panel[][] = [];
  for (let i = 0; i < rest.length; i += per) slides.push(rest.slice(i, i + per));
  const last = slides.at(-1);
  if (slides.length > 1 && last!.length === 1) {
    if (per === 3) slides.splice(-2, 2, [...slides.at(-2)!, ...last!]);
    else {
      const both = [...slides.at(-2)!, ...last!];
      const first = Math.ceil(both.length / 2);
      slides.splice(-2, 2, both.slice(0, first), both.slice(first));
    }
  }
  // The owner's "move a line": the panel leaves its slide for the one named, in time order there; an emptied slide goes.
  for (const p of rest) {
    const to = settings.panels?.[p.id]?.slide;
    if (!to || !Number.isInteger(to) || to < 1) continue;
    for (const s of slides) if (s.includes(p)) s.splice(s.indexOf(p), 1);
    while (slides.length < to) slides.push([]);
    slides[to - 1]!.push(p);
    slides[to - 1]!.sort((a, b) => rest.indexOf(a) - rest.indexOf(b));
  }
  const out: Slide[] = [...slides.filter((s) => s.length > 0).map((s) => ({ panels: s, punchline: false })), { panels: [punchline], punchline: true }];
  if (out.length > CAROUSEL_MAX_SLIDES) {
    throw new CarouselError(`The carousel makes ${out.length} slides and Instagram takes ${CAROUSEL_MAX_SLIDES}: a line moved to a slide past the ${CAROUSEL_MAX_SLIDES}th, move it to an earlier one.`);
  }
  return out;
}

/** A slide's panel heights: its panels stacked to fill the slide, the last taking what the rounding leaves. */
export function panelHeights(count: number): number[] {
  const h = Math.floor(CAROUSEL_SIZE.height / count);
  return Array.from({ length: count }, (_, i) => (i === count - 1 ? CAROUSEL_SIZE.height - h * (count - 1) : h));
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The one HyperFrames page every slide is drawn on: slide `n` is a clip that plays from second `n` to `n + 1`, so one
 * snapshot at `n + 0.5` is that slide. `images[n][i]` is panel `i` of slide `n`'s picture, a file beside the page.
 * White bold type on a black box at a panel's bottom edge; the punchline's is larger, on the lap of the picture.
 * ponytail: the brand look's caption style (font, colours) isn't read here, so slides are one plain style; the ceiling is a brand font on slides.
 */
export function slidesPage(slides: Slide[], images: string[][]): string {
  const { width, height } = CAROUSEL_SIZE;
  const clips = slides
    .map((slide, n) => {
      const heights = panelHeights(slide.panels.length);
      const panels = slide.panels
        .map((p, i) => `<div class="panel${slide.punchline ? " punchline" : ""}" style="height:${heights[i]}px"><img src="${esc(images[n]![i]!)}" alt=""><p class="line">${esc(p.text)}</p></div>`)
        .join("");
      return `<div class="slide clip" data-start="${n}" data-duration="1" data-track-index="0">${panels}</div>`;
    })
    .join("\n");
  const css = [
    "html,body{margin:0;background:#000}",
    `.slide{position:absolute;left:0;top:0;width:${width}px;height:${height}px;overflow:hidden;background:#000}`,
    `.panel{position:relative;width:${width}px;overflow:hidden}`,
    ".panel img{display:block;width:100%;height:100%;object-fit:cover}",
    '.line{position:absolute;left:24px;right:24px;bottom:12px;margin:0;padding:8px 16px;border-radius:12px;background:rgba(0,0,0,.86);color:#fff;font:700 38px/1.15 "Helvetica Neue",Helvetica,Arial,sans-serif;text-align:center;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
    ".punchline .line{bottom:70px;font-size:58px}",
  ].join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root" data-composition-id="main" data-start="0" data-width="${width}" data-height="${height}" data-duration="${slides.length}">\n${clips}\n</div><script src="gsap.min.js"></script><script>window.__timelines=window.__timelines||{};window.__timelines["main"]=gsap.timeline({paused:true});</script></body></html>`;
}
