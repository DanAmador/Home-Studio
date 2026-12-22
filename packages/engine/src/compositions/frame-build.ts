import { autoPath, type AutoPath, type FilmData } from "./auto-frame";
import type { FilmLookup } from "./film-data";
import { attrsOf as footageAttrs, framedFootage } from "./footage-src";
import { formatValues } from "./framing";
import { lengthOf } from "./nesting";
import { HYPER } from "./project";

export { talkingKeys } from "./talking";

/**
 * A format's copy of a scene framed by Auto (spec Goal 4): each footage element gets `data-hs-frame`,
 * and its camera path, worked out from its film's data track for the format's shape (or from the
 * format's own target, `data-target-<format>`), goes into the copy as data, played by the cue runtime
 * from inside the scene's own timeline. Footage whose film has no data track keeps the scene's own
 * framing. Run on the copy, after `formatScene` and the passes, so it frames what that format plays.
 */

const r4 = (n: number) => Math.round(n * 10000) / 10000;

/** Auto's paths worked out already, by film (a read or a build reads each film once) and by shape, target and room. */
const worked = new WeakMap<FilmData, Map<string, AutoPath>>();

/**
 * Auto's path for one footage element in a format, what both the framing list and a format's build use: the format's
 * own target and room (`data-target-<format>`, `data-pad-<format>`), else the shared ones, for the format's shape
 * against the film's. Worked out once per film, shape, target and room.
 */
export function autoFor(attrs: Record<string, string>, format: { id: string; width: number; height: number }, film: FilmData): AutoPath {
  const own = formatValues(attrs)[format.id] ?? {};
  const target = (own.target ?? attrs["data-target"]) || null;
  const room = own.pad ?? attrs["data-pad"];
  const pad = room !== undefined && room !== "" ? Number(room) : undefined;
  const ratio = format.width / format.height / (film.width / film.height);
  const key = `${ratio}|${target ?? ""}|${pad ?? ""}`;
  let paths = worked.get(film);
  if (!paths) worked.set(film, (paths = new Map()));
  let path = paths.get(key);
  if (!path) paths.set(key, (path = autoPath(film, ratio, { target, ...(pad !== undefined ? { pad } : {}) })));
  return path;
}

/** The spans of the slot cameras (`class="hs-camera"`, a recipe slot's footage frame): the slot's own cues move them per format, so Auto leaves their footage alone. */
export function cameraSpans(html: string): [number, number][] {
  const spans: [number, number][] = [];
  for (const open of html.matchAll(/<([a-zA-Z][\w-]*)\b[^<>]*\sclass="[^"]*\bhs-camera\b[^"]*"[^<>]*>/g)) {
    const name = open[1]!;
    const same = new RegExp(`<(/?)${name}\\b[^<>]*>`, "gi");
    same.lastIndex = open.index! + open[0].length;
    let depth = 1;
    let end = html.length;
    for (let m = same.exec(html); m; m = same.exec(html)) {
      depth += m[1] ? -1 : m[0].endsWith("/>") ? 0 : 1;
      if (depth === 0) {
        end = m.index + m[0].length;
        break;
      }
    }
    spans.push([open.index!, end]);
  }
  return spans;
}

const num = (raw: string | undefined, fallback: number) => (raw !== undefined && raw.trim() !== "" && Number.isFinite(Number(raw)) ? Number(raw) : fallback);

/**
 * The media frames a footage element can show in its scene, as the cue runtime picks them (`mediaFrame`): from its
 * in-point to where the scene's end takes it at its rate (the runtime's clamp, 0.1–10), a frame of margin each side.
 * The whole film when the scene's length is unknown. Its path holds only these, so a long film cut short stays small.
 */
export function framesShown(attrs: Record<string, string>, fps: number, frames: number, seconds: number | null): { from: number; to: number } {
  const last = Math.max(0, frames - 1);
  const start = num(attrs["data-start"], 0);
  const mediaStart = num(attrs["data-media-start"], 0);
  const rate = Math.min(10, Math.max(0.1, num(attrs["data-playback-rate"], 1)));
  const clamp = (n: number) => Math.min(last, Math.max(0, n));
  const from = clamp(Math.round(mediaStart * fps) - 1);
  const to = seconds ? clamp(Math.round((mediaStart + Math.max(0, seconds - start) * rate) * fps) + 1) : last;
  return { from, to: Math.max(from, to) };
}

/** The pixel size of the picture an `<img>`'s src names, for a format's build; null where it isn't one that can be read. */
export type ImageSizeOf = (src: string) => Promise<{ width: number; height: number } | null>;

/**
 * Each `<img>` of the scene a format may show whole (`image-fit.ts` in the runtime): marked `data-hs-fit`, and listed
 * with its size. Not one its film's path frames already (`data-hs-frame`), one the scene keeps filled (`data-fit="fill"`),
 * one in a slot's camera, or one whose size isn't known.
 */
async function fittedImages(html: string, sizeOf: ImageSizeOf): Promise<{ html: string; fits: { key: string; width: number; height: number; mode?: "whole" }[] }> {
  const cameras = cameraSpans(html);
  const fits: { key: string; width: number; height: number; mode?: "whole" }[] = [];
  const edits: { at: number; text: string; fitted: string }[] = [];
  for (const m of html.matchAll(/<img\b[^<>]*>/gi)) {
    const at = m.index!;
    const attrs = footageAttrs(m[0]);
    if (attrs["data-hs-frame"] !== undefined || attrs["data-fit"] === "fill" || !attrs.src) continue;
    if (cameras.some(([from, to]) => at >= from && at < to)) continue;
    const size = await sizeOf(attrs.src);
    if (!size) continue;
    const key = String(fits.length);
    fits.push({ key, width: size.width, height: size.height, ...(attrs["data-fit"] === "whole" ? { mode: "whole" as const } : {}) });
    edits.push({ at, text: m[0], fitted: m[0].replace(/\s*\/?>$/, (end) => ` data-hs-fit="${key}"${end}`) });
  }
  let out = html;
  for (const e of edits.reverse()) out = out.slice(0, e.at) + e.fitted + out.slice(e.at + e.text.length);
  return { html: out, fits };
}

export async function framedCopy(html: string, format: { id: string; width: number; height: number }, data: FilmLookup, imageSize?: ImageSizeOf): Promise<{ html: string; paths: number; images: number }> {
  const slot = /\bdata-composition-id="([^"]+)"/.exec(html)?.[1];
  // The root's length, whichever order its attributes are in; unknown is null, and the runtime then plays to its timeline's end.
  const seconds = lengthOf(html) || null;
  const tags = framedFootage(html);
  if (!slot || !/<\/template>/.test(html)) return { html, paths: 0, images: 0 };
  const paths: unknown[] = [];
  const cameras = cameraSpans(html);
  const edits: { at: number; text: string; framed: string }[] = [];
  let cursor = 0;
  let camera = false;
  for (const t of tags) {
    const at = html.indexOf(t.text, cursor);
    cursor = at + t.text.length;
    // A slot's footage sits in its camera: a producer's is framed by the slot's own cues, a recording's gets Auto's path as the camera's view at rest.
    const inCamera = cameras.some(([from, to]) => at >= from && at < to);
    if (inCamera && (t.film.kind !== "recording" || t.tag !== "video" || camera)) continue;
    const film = await data(t.film);
    if (!film) continue;
    // The format's own value, else the shared one: `formatScene` has moved the format's into the shared attribute in a built copy.
    const path = autoFor(t.attrs, format, film);
    const key = String(t.index);
    const shown = framesShown(t.attrs, film.fps, path.boxes.length, seconds);
    const boxes = path.boxes.slice(shown.from, shown.to + 1).map((b) => (b ? [r4(b.x), r4(b.y), r4(b.w), r4(b.h)] : null));
    paths.push({ key, ...(inCamera ? { camera: true } : {}), fps: film.fps, width: film.width, height: film.height, from: shown.from, boxes, pads: path.pads.slice(shown.from, shown.to + 1).map(r4) });
    if (inCamera) {
      camera = true;
      continue;
    }
    edits.push({ at, text: t.text, framed: t.text.replace(/\s*\/?>$/, (end) => ` data-hs-frame="${key}"${end}`) });
  }
  let out = html;
  for (const e of edits.reverse()) out = out.slice(0, e.at) + e.framed + out.slice(e.at + e.text.length);
  // Then the images no film's path frames, which the runtime may show whole.
  const images = imageSize ? await fittedImages(out, imageSize) : { html: out, fits: [] };
  out = images.html;
  if (paths.length === 0 && images.fits.length === 0) return { html, paths: 0, images: 0 };
  const calls = [
    ...(paths.length ? [`window.homestudioCues && window.homestudioCues.frame && window.homestudioCues.frame(${JSON.stringify(slot)}, ${JSON.stringify(paths)}, ${JSON.stringify(seconds)});`] : []),
    ...(images.fits.length ? [`window.homestudioCues && window.homestudioCues.fit && window.homestudioCues.fit(${JSON.stringify(slot)}, ${JSON.stringify(images.fits)}, ${JSON.stringify(seconds)});`] : []),
  ];
  const call = `<script src="${HYPER.cues}"></script>\n    <script>\n      ${calls.join("\n      ")}\n    </script>\n  `;
  const end = out.lastIndexOf("</template>");
  return { html: `${out.slice(0, end)}${call}${out.slice(end)}`, paths: paths.length, images: images.fits.length };
}
