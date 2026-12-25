import { fit, rest, type Box } from "./camera";

/**
 * A format's framing of a scene's footage, played (spec Goal 4): the engine works out each clip's or
 * still's camera path when it builds the format's copy of the scene (`auto-frame.ts`), one subject box
 * per media frame, and this draws it from inside the scene's own paused timeline, so a seek, a
 * snapshot and a render show the same picture. The element keeps its own box (its container's); its
 * picture is sized and moved inside it, the container clipping it.
 */

export interface FootagePath {
  /** The element's `data-hs-frame` in the format's copy. */
  key: string;
  fps: number;
  /** The film's pixels, for its aspect. */
  width: number;
  height: number;
  /** The media frame `boxes[0]` and `pads[0]` are for: a path holds only the frames its element can show in its scene (0, the film's first, when not given). */
  from?: number;
  /** Per media frame from `from`: x, y, w, h shares of the picture, or null for its widest view. */
  boxes: (readonly [number, number, number, number] | null)[];
  pads: number[];
  /** The path is the scene's camera's view at rest (a slot scene's `.hs-camera`, ticket 171), not an element's picture: `key` names no element. */
  camera?: true;
}

export function mediaFrame(sceneSecond: number, el: { start: number; mediaStart: number; rate: number }, fps: number, last: number): number {
  const second = el.mediaStart + Math.max(0, sceneSecond - el.start) * el.rate;
  return Math.min(last, Math.max(0, Math.round(second * fps)));
}

/** The box and room of a path at a scene second: the media frame its element shows, among the frames the path holds (from `from`). */
export function pathAt(path: Pick<FootagePath, "fps" | "from" | "boxes" | "pads">, sceneSecond: number, el: { start: number; mediaStart: number; rate: number }): { box: FootagePath["boxes"][number]; pad: number } {
  const from = path.from ?? 0;
  const at = Math.max(0, mediaFrame(sceneSecond, el, path.fps, from + path.boxes.length - 1) - from);
  return { box: path.boxes[at] ?? null, pad: path.pads[at] ?? 0.25 };
}

/**
 * The view a camera path gives at `frame` of the scene's footage (counted in `fps`, its data track's rate, which the path's own
 * may differ from when the recording's rate was learned late): the path's box with its room, as `frameFootage` draws it, so
 * Auto's crop is the same however the scene shows it. The widest view of the frame's shape where the path has no box.
 */
export function pathView(path: Pick<FootagePath, "fps" | "from" | "boxes" | "pads" | "width">, frame: number, fps: number, ratio: number, frameWidth: number): Box {
  const from = path.from ?? 0;
  const at = Math.min(path.boxes.length - 1, Math.max(0, Math.round((frame / fps) * path.fps) - from));
  const raw = path.boxes[at] ?? null;
  const view = raw ? fit({ x: raw[0], y: raw[1], w: raw[2], h: raw[3] }, path.pads[at] ?? 0.25, ratio) : rest(ratio);
  return atLeast(view, frameWidth / path.width, ratio);
}

export function placement(view: Box, boxW: number, boxH: number): { width: number; height: number; left: number; top: number } {
  const width = boxW / view.w;
  const height = boxH / view.h;
  // `0 - n`, not `-n`: a view at the picture's edge puts its picture at 0, never at -0.
  return { width, height, left: 0 - view.x * width, top: 0 - view.y * height };
}

/**
 * A view widened, round its centre and inside the picture, so it's never narrower than `minW` of the
 * picture (one film pixel per frame pixel, `boxW / film width`), nor than the format's widest view
 * allows. A 1080p film in 9:16 is panned, never zoomed; a 4K film has room for a closer crop.
 */
export function atLeast(view: Box, minW: number, ratio: number): Box {
  const most = rest(ratio);
  const w = Math.min(most.w, Math.max(view.w, minW));
  if (w <= view.w) return view;
  const h = w / ratio;
  const cx = view.x + view.w / 2;
  const cy = view.y + view.h / 2;
  const clamp = (n: number, hi: number) => Math.min(hi, Math.max(0, n));
  return { x: clamp(cx - w / 2, 1 - w), y: clamp(cy - h / 2, 1 - h), w, h };
}

const num = (raw: string | undefined, fallback: number) => (raw !== undefined && raw.trim() !== "" && Number.isFinite(Number(raw)) ? Number(raw) : fallback);

export function frameFootage(root: HTMLElement, tl: { to(target: object, vars: Record<string, unknown>, at?: number): unknown; duration?(): number }, paths: FootagePath[], seconds: number): void {
  const items = paths.flatMap((path) => {
    if (path.camera) return [];
    // Joined, not a template: HyperFrames' lint refuses a scene whose script asks querySelector for a template literal.
    const el = root.querySelector<HTMLElement>('[data-hs-frame="' + path.key + '"]');
    if (!el) return [];
    const host = el.parentElement ?? root;
    const timing = { start: num(el.dataset.start, 0), mediaStart: num(el.dataset.mediaStart, 0), rate: Math.min(10, Math.max(0.1, num(el.dataset.playbackRate, 1))) };
    return [{ path, el, host, timing, ready: false }];
  });
  const draw = (time: number) => {
    for (const item of items) {
      const { path, el, host, timing } = item;
      // The root's size stands in only for the root itself; a container with no box yet is skipped until it has one.
      const boxW = host.clientWidth || (host === root ? root.offsetWidth : 0);
      const boxH = host.clientHeight || (host === root ? root.offsetHeight : 0);
      if (!boxW || !boxH) continue;
      if (!item.ready) {
        // Taken over on its first draw, so an element that's not laid out yet keeps its own look until it can be placed.
        if (getComputedStyle(host).position === "static") host.style.position = "relative";
        host.style.overflow = "hidden";
        Object.assign(el.style, { objectFit: "fill", right: "auto", bottom: "auto", maxWidth: "none", maxHeight: "none", position: "absolute" });
        el.setAttribute("data-layout-allow-overflow", "");
        item.ready = true;
      }
      const { box: raw, pad } = pathAt(path, time, timing);
      const ratio = boxW / boxH / (path.width / path.height);
      const view = raw ? fit({ x: raw[0], y: raw[1], w: raw[2], h: raw[3] }, pad, ratio) : rest(ratio);
      const p = placement(atLeast(view, boxW / path.width, ratio), boxW, boxH);
      Object.assign(el.style, { width: `${p.width}px`, height: `${p.height}px`, left: `${p.left}px`, top: `${p.top}px` });
    }
  };
  draw(0);
  const length = Number.isFinite(seconds) ? seconds : (tl.duration?.() ?? 0);
  tl.to({ p: 0 }, { p: 1, duration: Math.max(0.001, length), ease: "none", onUpdate(this: { time(): number }) { draw(this.time()); } }, 0);
}
