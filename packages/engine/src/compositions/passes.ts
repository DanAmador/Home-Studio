import { producerShotOf } from "./footage-src";

/**
 * A format's own pass of a shot (ADR 0003): the same case filmed once more through the experiment's
 * view for the format's shape (`tall` for 9:16), so the camera frames the action for that picture
 * instead of a crop of the wide film. A pass sits beside the shot's wide film, `shots/<shot>/<format>.mp4`
 * (or `.png`) with its data in `.hyper/shots/<format>/<shot>.js` (a HomeStudio slot's in
 * `shots/<shot>/<format>.data.js`), and the format's copies of the scenes play it in the film's place.
 * The game is the case's, so a pass has the same moments, frame for frame; only the picture differs.
 */

export interface PassFiles {
  clip: string;
  still: string;
  /** A brought-in project's data, as `.hyper/shots/<shot>.js` is for the wide film. */
  data: string;
  /** A HomeStudio slot's data, as `shots/<slot>/data.js` is for the wide film. */
  slotData: string;
}

export function passFiles(shot: string, format: string): PassFiles {
  return {
    clip: `shots/${shot}/${format}.mp4`,
    still: `shots/${shot}/${format}.png`,
    data: `.hyper/shots/${format}/${shot}.js`,
    slotData: `shots/${shot}/${format}.data.js`,
  };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A scene's HTML with each shot that has a pass in `format` playing it: its clip or still, and its data. */
export function withPasses(html: string, shots: readonly string[], format: string): string {
  let out = html;
  for (const shot of shots) {
    const f = passFiles(shot, format);
    // A scene that refers to the producer's clip (ADR 0005) names its shot by its camera's slot.
    if (new RegExp(`data-hs-slot="${esc(shot)}"`).test(out)) out = out.replace(/(["'])refs\/shots\/[^"']+\/clip\.mp4/g, `$1${f.clip}`);
    out = out
      .replace(new RegExp(`(["'])shots/${esc(shot)}/clip\\.mp4`, "g"), `$1${f.clip}`)
      .replace(new RegExp(`(["'])shots/${esc(shot)}/still\\.png`, "g"), `$1${f.still}`)
      .replace(new RegExp(`(["'])\\.hyper/shots/${esc(shot)}\\.js`, "g"), `$1${f.data}`)
      .replace(new RegExp(`(["'])(?:refs/composition/[^/"']+/)?shots/${esc(shot)}/data\\.js`, "g"), `$1${f.slotData}`);
  }
  return out;
}

/** The view a format's pass is filmed through: `tall`, `square` or `wide` by its shape, at 4K on its long side. */
export function viewFor(format: { width: number; height: number }): { name: "tall" | "square" | "wide"; size: string } {
  const long = 3840;
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  if (format.height > format.width) return { name: "tall", size: `${even((long * format.width) / format.height)}x${long}` };
  if (format.height === format.width) return { name: "square", size: `${long / 2}x${long / 2}` };
  return { name: "wide", size: `${long}x${even((long * format.height) / format.width)}` };
}

/** The shot a case's pass through a view lands in, beside the case's own: `concept-cover/cover-intro-in-tall`. */
export const passShot = (experiment: string, kase: string, view: string): string => `${experiment}/${kase}-in-${view}`;

/** The case a pass films when `kase` is one (`<case>-in-tall`, `-in-square`, `-in-wide`, as `passShot` names it) of a case in `cases`; null for a case of its own. */
export function passOf(kase: string, cases: ReadonlySet<string>): string | null {
  const m = /^(.+)-in-(tall|square|wide)$/.exec(kase);
  return m && cases.has(m[1]!) ? m[1]! : null;
}

/**
 * A scene's HTML with each linked element whose case has a pass for this format playing it (spec Goal 10):
 * `passOf` answers the pass's src for an element's own src, producer, shot and case (`data-case`), or null.
 */
export function withLinkedPasses(html: string, passOf: (src: string, producer: string, shot: string, ref: string | null) => string | null): string {
  return html.replace(/<(video|img)\b[^>]*>/gi, (tag) => {
    const src = /\ssrc="([^"]*)"/.exec(tag)?.[1] ?? "";
    const at = producerShotOf(src);
    if (!at) return tag;
    const pass = passOf(src, at.producer, at.shot, /\sdata-case="([^"]*)"/.exec(tag)?.[1] ?? null);
    return pass ? tag.replace(/(\ssrc=")[^"]*"/, `$1${pass}"`) : tag;
  });
}
