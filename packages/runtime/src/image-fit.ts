/**
 * An image shown whole in a format that would crop it (spec: images in a tall format). An image an author
 * crops to fill its box (`object-fit: cover`) loses most of itself when the box's shape is not its own: a
 * 16:9 screenshot in 9:16 keeps a third. Where the crop would keep less than `WHOLE_BELOW` of it, the
 * picture is shown whole, over a blurred, dimmed copy of itself that fills the box. The engine only says
 * each image's size (`data-hs-fit`); the box is the page's own, measured here, so the choice is the same on
 * a seek, a snapshot and a render.
 */

/** A crop that keeps less than this share of the picture shows it whole instead. */
export const WHOLE_BELOW = 0.65;

/** One image of a format's copy of a scene, as the engine builds it. */
export interface ImageFit {
  /** The element's `data-hs-fit` in the format's copy. */
  key: string;
  /** The picture's own pixels, for its shape. */
  width: number;
  height: number;
  /** `whole` when its scene says so (`data-fit="whole"`); absent, the page's box decides. */
  mode?: "whole";
}

/** The share of a picture a cover crop keeps in a box: its box's shape against its own. */
export function keptByCover(boxW: number, boxH: number, width: number, height: number): number {
  const r = boxW / boxH / (width / height);
  return Math.min(r, 1 / r);
}

/**
 * Whether an image is shown whole: when asked for; else when it fills its container, its author crops it
 * to that box (cover), and the crop keeps less than `WHOLE_BELOW` of it. An image sized on its own (an
 * icon, a thumbnail in a grid) is the layout's, and stays as it is.
 */
export function showsWhole(i: { fills: boolean; cover: boolean; boxW: number; boxH: number; width: number; height: number; mode?: "whole" }): boolean {
  if (i.mode === "whole") return true;
  return i.fills && i.cover && keptByCover(i.boxW, i.boxH, i.width, i.height) < WHOLE_BELOW;
}

/** The pictures' backdrop: the same picture, filling the box, blurred and dimmed. */
const BACKDROP = { position: "absolute", left: "0", top: "0", width: "100%", height: "100%", objectFit: "cover", filter: "blur(28px) brightness(0.55)", transform: "scale(1.25)", pointerEvents: "none", zIndex: "-1" } as const;

/** The backdrop put under a picture that has its container to itself. */
function backdropUnder(el: HTMLImageElement, host: HTMLElement): HTMLImageElement {
  if (getComputedStyle(host).position === "static") host.style.position = "relative";
  host.style.overflow = "hidden";
  // Its own stacking context, so the backdrop sits at -1 above the box's own background and under the picture, whatever the picture's position.
  host.style.isolation = "isolate";
  const backdrop = host.ownerDocument.createElement("img");
  backdrop.src = el.currentSrc || el.src;
  backdrop.alt = "";
  backdrop.setAttribute("aria-hidden", "true");
  backdrop.setAttribute("data-layout-allow-overflow", "");
  Object.assign(backdrop.style, BACKDROP);
  host.insertBefore(backdrop, host.firstChild);
  return backdrop;
}

/** A photo that is a clip (editor-by-hand 839): whole in its camera, over the backdrop where its shape (its own pixels) isn't the frame's. */
export function photoWhole(el: HTMLImageElement, camera: HTMLElement, frame: { width: number; height: number }, photo: { width: number; height: number } | null): void {
  if (photo && keptByCover(frame.width, frame.height, photo.width, photo.height) > 0.99) return;
  backdropUnder(el, camera);
}

type Item = { fit: ImageFit; el: HTMLImageElement; host: HTMLElement; whole: boolean | null; backdrop: HTMLImageElement | null };

/** Whether the element's box is its container's, to a pixel or two each way. */
const filling = (el: HTMLElement, host: HTMLElement) => Math.abs(el.offsetWidth - host.clientWidth) <= 2 && Math.abs(el.offsetHeight - host.clientHeight) <= 2;

export function fitImages(root: HTMLElement, tl: { to(target: object, vars: Record<string, unknown>, at?: number): unknown; duration?(): number }, fits: ImageFit[], seconds: number): void {
  const items: Item[] = fits.flatMap((fit) => {
    // Joined, not a template: HyperFrames' lint refuses a scene whose script asks querySelector for a template literal.
    const el = root.querySelector<HTMLImageElement>('[data-hs-fit="' + fit.key + '"]');
    return el ? [{ fit, el, host: el.parentElement ?? root, whole: null, backdrop: null }] : [];
  });
  const draw = () => {
    for (const item of items) {
      const { el, host, fit } = item;
      if (item.whole === null) {
        // Decided once, at its first laid-out look, so what it shows doesn't change as the scene animates it.
        const boxW = el.offsetWidth;
        const boxH = el.offsetHeight;
        if (!boxW || !boxH) continue;
        const whole = showsWhole({ fills: filling(el, host), cover: getComputedStyle(el).objectFit === "cover", boxW, boxH, width: fit.width, height: fit.height, ...(fit.mode ? { mode: fit.mode } : {}) });
        item.whole = whole;
        if (!whole) continue;
        el.style.objectFit = "contain";
        el.dataset.hsWhole = "";
        // A backdrop only where the picture has the box to itself: an image sized on its own keeps its own bars.
        if (filling(el, host)) {
          item.backdrop = backdropUnder(el, host);
        }
      }
      // The backdrop shows and fades with its picture.
      if (item.backdrop) {
        const look = getComputedStyle(el);
        item.backdrop.style.opacity = look.opacity;
        item.backdrop.style.visibility = look.visibility;
        item.backdrop.style.display = look.display;
      }
    }
  };
  draw();
  const length = Number.isFinite(seconds) ? seconds : (tl.duration?.() ?? 0);
  tl.to({ p: 0 }, { p: 1, duration: Math.max(0.001, length), ease: "none", onUpdate: draw }, 0);
}
