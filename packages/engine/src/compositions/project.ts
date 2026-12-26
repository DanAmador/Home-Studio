/**
 * A composition's HyperFrames project as files (issue #30): a standalone `index.html` that plays one
 * sub-composition per shot in order, and each shot's `compositions/<slot>.html` with its clip, its
 * data track and its cues. Shaped as the hyperframes-core contract asks: the root sized by its
 * `data-width`/`data-height`, one paused GSAP timeline per composition under its id, sub-compositions
 * wrapped in `<template>` with their style and scripts inside. Pure: strings in, strings out.
 */

export interface SlotPlan {
  slot: string;
  /** Where it starts in the composition and how long it runs, in seconds. */
  start: number;
  seconds: number;
}

/** The project's own scripts and styles, copied into `.hyper/` when it's made. */
export const HYPER = {
  gsap: ".hyper/gsap.min.js",
  cues: ".hyper/homestudio-cues.js",
  css: ".hyper/homestudio.css",
  /** three.js, there only when a scene loads it (`copyThree`). */
  three: ".hyper/three-gpu.js",
} as const;

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function indexHtml(name: string, width: number, height: number, slots: SlotPlan[]): string {
  const total = r3(slots.reduce((end, s) => Math.max(end, s.start + s.seconds), 0));
  const hosts = slots
    .map(
      (s) => `      <div
        id="${s.slot}"
        data-composition-id="${s.slot}"
        data-composition-src="compositions/${s.slot}.html"
        data-start="${r3(s.start)}"
        data-duration="${r3(s.seconds)}"
        data-track-kind="graphics"
        data-track-index="0"
      ></div>`,
    )
    .join("\n");
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=${width}, height=${height}" />
    <title>${name}</title>
    <script src="${HYPER.gsap}"></script>
    <link rel="stylesheet" href="${HYPER.css}" />
    <style>
      html, body { margin: 0; background: #000; }
      #root { position: relative; width: 100%; height: 100%; overflow: hidden; background: #000; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="${name}" data-start="0" data-duration="${total}" data-width="${width}" data-height="${height}">
${hosts}
    </div>
    <script>
      // HyperFrames' runtime makes the registry before this runs when it renders; the page's player
      // loads its runtime later, so the root makes it if it isn't there yet.
      window.__timelines = window.__timelines || {};
      window.__timelines["${name}"] = gsap.timeline({ paused: true });
    </script>
  </body>
</html>
`;
}

/**
 * One shot's sub-composition: the clip filling the picture under a camera frame the cue runtime moves, its data, its cues.
 * `clip` is where the footage is: a reference to the producer's shot (`refs/shots/…`, ADR 0005), or the composition's own copy;
 * `head` is where in it the scene starts, seconds of the footage (a slice of a library recording); `film` is the script of a
 * library recording's whole film, loaded ahead of the data track that points at it (`recording-film.ts`). A `photo` is an
 * `<img>` in the video's place, whole in the frame; what is behind it where their shapes differ, the cue runtime draws (`photoWhole`).
 */
export function slotHtml(slot: string, width: number, height: number, seconds: number, cues: string[], clip = `shots/${slot}/clip.mp4`, data = `shots/${slot}/data.js`, head = 0, film?: string, photo = false): string {
  const at = `id="${slot}-footage" src="${clip}"`;
  return `<template id="${slot}">
  <div id="${slot}-root" data-composition-id="${slot}" data-start="0" data-duration="${r3(seconds)}" data-width="${width}" data-height="${height}">
    <style>
      #${slot}-root { position: relative; width: 100%; height: 100%; overflow: hidden; background: #000; }
      #${slot}-root .hs-camera { position: absolute; inset: 0; transform-origin: 0 0; }
      #${slot}-root .hs-camera ${photo ? `#${slot}-footage` : "video"} { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: ${photo ? "contain" : "cover"}; }
    </style>
    <div class="hs-camera" data-hs-slot="${slot}">
      ${photo ? `<img ${at} alt="">` : `<video ${at} data-start="0" data-media-start="${r3(head)}" muted playsinline></video>`}
    </div>
${cues.map((c) => `    ${c}`).join("\n")}
${film ? `    <script src="${film}"></script>\n` : ""}    <script src="${data}"></script>
    <script src="${HYPER.cues}"></script>
    <script>
      window.__timelines["${slot}"] = window.homestudioCues ? window.homestudioCues.timeline("${slot}") : gsap.timeline({ paused: true });
    </script>
  </div>
</template>
`;
}

/**
 * Where a scene's data track is named from its file: its own composition's `shots/<slot>/data.js` by
 * reference (ADR 0005), a path that means the same from any composition's folder, so the scene plays
 * the same when another composition hosts it (HomeStudio#115).
 */
export const dataRef = (composition: string, slot: string): string => `refs/composition/${composition}/shots/${slot}/data.js`;

/**
 * A shot's data track as a script, so the cue runtime reads it without fetching anything at render time.
 * A track with a row on every frame (a producer's shot) says no `frames`; a sampled one, or none (a library
 * recording's), says how many frames its film has, and the runtime finds each row by its `frame`.
 */
export function dataScript(slot: string, fps: number, width: number, height: number, rows: unknown[], frames?: number): string {
  return `window.__homestudioData = window.__homestudioData || {};\nwindow.__homestudioData[${JSON.stringify(slot)}] = ${JSON.stringify({ fps, width, height, ...(frames === undefined ? {} : { frames }), rows })};\n`;
}

/**
 * The project's own stylesheet: cue words and highlights, styled once for every slot. Its colours and fonts are
 * `--hs-cue-*` properties (and the cursor's `--hs-cursor-*`), each with today's value for a fallback, so a composition
 * that sets none plays as it always did; a look sets them on the composition's root (`cueTheme`, `looks.ts`).
 */
export const STYLESHEET = `/* A cue's own text is its words as data; the cue runtime draws them in .hs-words. */
.cue { position: absolute; inset: 0; pointer-events: none; color: transparent; font-size: 0; }
.cue[data-cue="note"] { display: none; }
.hs-words { position: absolute; max-width: 80%; text-align: center; transform: translate(-50%, 0); }
.hs-words > span { display: inline-block; padding: 0.35em 0.8em; border-radius: 0.4em; background: var(--hs-cue-ground, rgba(0, 0, 0, 0.65)); color: var(--hs-cue-ink, #fff); font: var(--hs-cue-style, italic) var(--hs-cue-weight, 600) 2.4vw/1.2 var(--hs-cue-font, serif); }
.hs-words i { font-style: inherit; }
/* A kicker part leads the words as a tag. */
.hs-kicker { display: inline-block; margin-right: 0.6em; padding: 0.12em 0.5em; border-radius: 0.3em; background: var(--hs-cue-accent, #f5b83d); color: var(--hs-cue-on-accent, #111); font: normal var(--hs-cue-tag-weight, 700) 0.62em/1.2 var(--hs-cue-tag-font, sans-serif); letter-spacing: 0.06em; text-transform: uppercase; vertical-align: 0.15em; }
.hs-box { position: absolute; border: 3px solid var(--hs-cue-accent, #f5b83d); border-radius: 4px; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.5), 0 0 24px var(--hs-cue-glow, rgba(245, 184, 61, 0.45)); }
/* A highlight's label sits on its top edge, at its left. */
.hs-label { position: absolute; left: -3px; bottom: 100%; margin-bottom: 6px; padding: 0.2em 0.6em; border-radius: 4px; background: var(--hs-cue-accent, #f5b83d); color: var(--hs-cue-on-accent, #111); font-weight: var(--hs-cue-tag-weight, 700); font-family: var(--hs-cue-tag-font, sans-serif); line-height: 1.2; white-space: nowrap; }
/* The cursor: the data track's pointer, over every other cue. Restyle its fill and outline, or its ripple's colour. */
.cue[data-cue="cursor"] { z-index: 2; }
.hs-cursor { position: absolute; left: 0; top: 0; }
.hs-cursor path { fill: var(--hs-cursor-fill, #111); stroke: var(--hs-cursor-stroke, #fff); stroke-width: 1.5; stroke-linejoin: round; }
.hs-ripple { position: absolute; left: 0; top: 0; border-radius: 50%; border: 3px solid var(--hs-ripple, rgba(245, 184, 61, 0.9)); box-sizing: border-box; }
`;

/** A format's id: its aspect reduced, `16x9`, `9x16`, `1x1`. */
export function formatId(width: number, height: number): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const g = gcd(width, height) || 1;
  return `${width / g}x${height / g}`;
}

type Size = { width: number; height: number };

/** Every composition tag (`data-composition-id`) laid out at `own`'s size takes `to`'s; `each` may change any tag further. */
function resized(html: string, own: Size, to: Size, each: (tag: string, first: boolean) => string = (t) => t): string {
  let first = true;
  return html.replace(/<[a-zA-Z][^<>]*\bdata-composition-id="[^"]*"[^<>]*>/g, (tag) => {
    const sized = new RegExp(`\\bdata-width="${own.width}"`).test(tag) && new RegExp(`\\bdata-height="${own.height}"`).test(tag);
    const t = sized ? tag.replace(/\bdata-width="\d+"/, `data-width="${to.width}"`).replace(/\bdata-height="\d+"/, `data-height="${to.height}"`) : tag;
    const out = each(t, first);
    first = false;
    return out;
  });
}

/**
 * A scene's sub-composition at a format's size. HyperFrames sizes a host from the scene it loads (the
 * scene root's `data-width`/`data-height` win over the host's), so each format that isn't the
 * composition's own plays copies of its scenes sized for it. The scenes' own files stay as they are.
 * A `data-<name>-<format id>` attribute is that format's own value of `data-<name>` (a shot's
 * `data-target-16x9`, a cue's `data-crop-16x9`): the copy takes it in place of the shared one.
 */
export function formatScene(html: string, own: Size, format: { id: string } & Size): string {
  const suffix = `-${format.id}`;
  return resized(html, own, format).replace(/<[a-zA-Z][^<>]*>/g, (tag) => {
    if (!tag.includes(`${suffix}="`)) return tag;
    const overrides = [...tag.matchAll(new RegExp(`\\s(data-[a-z0-9-]+?)${suffix}="([^"]*)"`, "g"))];
    let t = tag;
    for (const [whole, name, value] of overrides) {
      t = t.replace(whole, "");
      const shared = new RegExp(`(\\s${name}=)"[^"]*"`);
      t = shared.test(t) ? t.replace(shared, `$1"${value}"`) : t.replace(/^<([a-zA-Z]+)/, `<$1 ${name}="${value}"`);
    }
    return t;
  });
}

/**
 * How a scene fits a picture that is not its shape (HomeStudio#131): shown `whole`, entire and centred with
 * the picture black beside it, or scaled to `fill` it and cropped around its centre. It is a choice and never
 * a size: the scene's size is its own file's root, which `sceneRootOf` reads, so nothing of it is copied here
 * and nothing drifts when the scene is written again. The words are the ones b3f004a settled on for a picture
 * a scene crops to its box.
 */
export type Fit = "whole" | "fill";
const FITS = new Set<string>(["whole", "fill"]);
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * The fit a scene's host says for one format: its own `data-fit-<format id>` where it has one, else the
 * `data-fit` every format shares. Null for a host that says neither, and for any other word, so
 * `data-fit-16x9="none"` is how one format plays as it would with no fit at all while the others fit.
 */
export function fitOf(attributes: Readonly<Record<string, string | undefined>>, format: string): Fit | null {
  const said = attributes[`data-fit-${format}`] ?? attributes["data-fit"];
  return said && FITS.has(said) ? (said as Fit) : null;
}

/**
 * The host's `transform` that makes a fit true, as the engine makes its other annotations true. HyperFrames
 * sizes a scene's host from the scene's own root and ignores the host's size, so the host is a box of the
 * scene's size at the top left of the picture: `whole` scales it by the smaller of the two ratios and centres
 * it, `fill` by the larger, which crops it around its centre. Null when there's nothing to do, the scene
 * being the picture's size already. The two declarations apart, since the SDK holds a style by property.
 */
export function fitTransform(scene: Size, frame: Size, fit: Fit | null): { transformOrigin: string; transform: string } | null {
  if (!fit || !(scene.width > 0 && scene.height > 0 && frame.width > 0 && frame.height > 0)) return null;
  if (scene.width === frame.width && scene.height === frame.height) return null;
  const wide = frame.width / scene.width;
  const tall = frame.height / scene.height;
  const scale = r6(fit === "fill" ? Math.max(wide, tall) : Math.min(wide, tall));
  const x = r3((frame.width - scene.width * scale) / 2);
  const y = r3((frame.height - scene.height * scale) / 2);
  return { transformOrigin: "0 0", transform: `translate(${x}px, ${y}px) scale(${scale})` };
}

/** The same as the two declarations of a `style` attribute, for a host written as text (a format's root). */
export function fitStyle(scene: Size, frame: Size, fit: Fit | null): string | null {
  const made = fitTransform(scene, frame, fit);
  return made && `transform-origin: ${made.transformOrigin}; transform: ${made.transform};`;
}

/**
 * A host's `style` with the fit's transform in place of whatever transform it carried, and with none when
 * there's no fit. The style is the engine's to write: a host's `style` is its own (`OWN` in `root.ts`) and
 * isn't carried when a scene's host moves to another file, so the transform is written again from the fit
 * every time the hosts are written, and the fit is what's kept.
 */
export function withFit(style: string | undefined, transform: string | null): string {
  const kept = (style ?? "")
    .split(";")
    .map((d) => d.trim())
    .filter((d) => d && !/^transform(-origin)?\s*:/i.test(d))
    .map((d) => `${d};`);
  return [...kept, ...(transform ? [transform] : [])].join(" ");
}

const attrOf = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** A tag saying that `style`, in place of the one it said; said nothing it says none. */
function styled(tag: string, style: string): string {
  const quoted = style.replaceAll('"', "&quot;");
  if (/\sstyle="/.test(tag)) return tag.replace(/\sstyle="[^"]*"/, style ? ` style="${quoted}"` : "");
  return style ? tag.replace(/^<([a-zA-Z][\w-]*)/, `<$1 style="${quoted}"`) : tag;
}

/**
 * Every scene host's `style` in a file a format plays made to say the transform its fit asks for in that
 * format's picture (`fitStyle`), and to say none where there's no fit, since the file it was made from
 * carries the composition's own format's transform. `sizes` is the size the scene each host plays is laid
 * out at in this format, by the path the host names: a scene the format resized to its own shape is the
 * picture's size there, so it takes no transform, and one whose size the format left alone takes one.
 */
export function fitHosts(html: string, frame: { id: string } & Size, sizes: Record<string, Size>): string {
  return html.replace(/<[a-zA-Z][^<>]*\bdata-composition-src="[^<>]*"[^<>]*>/g, (tag) => {
    const style = attrOf(tag, "style");
    const fit = fitOf({ "data-fit": attrOf(tag, "data-fit"), [`data-fit-${frame.id}`]: attrOf(tag, `data-fit-${frame.id}`) }, frame.id);
    if (!fit && !/transform/i.test(style ?? "")) return tag;
    const scene = sizes[attrOf(tag, "data-composition-src") ?? ""];
    return styled(tag, withFit(style, scene ? fitStyle(scene, frame, fit) : null));
  });
}

/**
 * The root a format plays and renders (ADR 0003): the composition's own root (`index.html`, the cut)
 * at the format's size. Its root and the hosts that carry the composition's own size take the format's,
 * the root says `data-format="<id>"` so scenes can lay themselves out for it, and the page gets the
 * format's size as `--hs-w`/`--hs-h`. `scenes` points hosts at the format's copies of their scenes.
 *
 * `sizes` says how big each of those copies is laid out, by the copy's path, and with it a host saying a fit
 * takes this format's transform (`fitHosts`). The composition's own format plays `index.html` as written,
 * which already carries its transforms, so nothing of the fit runs for it.
 */
export function formatHtml(html: string, own: Size, format: { id: string } & Size, scenes: Record<string, string> = {}, sizes: Record<string, Size> = {}): string {
  let out = resized(html, own, format, (tag, first) => {
    let t = tag.replace(/\bdata-composition-src="([^"]*)"/, (m, from: string) => (scenes[from] ? `data-composition-src="${scenes[from]}"` : m));
    // The first composition in the file is its root: it says which format it is.
    if (first) t = /\bdata-format="/.test(t) ? t.replace(/\bdata-format="[^"]*"/, `data-format="${format.id}"`) : t.replace(/^<([a-zA-Z]+)/, `<$1 data-format="${format.id}"`);
    return t;
  });
  if (format.width !== own.width || format.height !== own.height) out = fitHosts(out, format, sizes);
  out = out.replace(/<meta name="viewport" content="[^"]*"/, `<meta name="viewport" content="width=${format.width}, height=${format.height}"`);
  // Last in the head, so a page sized in pixels for its own shape takes the format's.
  const style = `<style data-homestudio-format="${format.id}">html, body { width: ${format.width}px !important; height: ${format.height}px !important; } :root { --hs-w: ${format.width}px; --hs-h: ${format.height}px; }</style>`;
  return /<\/head>/i.test(out) ? out.replace(/<\/head>/i, `${style}\n</head>`) : `${style}\n${out}`;
}
