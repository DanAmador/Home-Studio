import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { copyFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";

/**
 * What the studio needs to play and render with no internet (699): the animation library and the fonts come from
 * this install, not from a CDN or Google Fonts. A page is written with them beside it or inside it.
 */
const require = createRequire(import.meta.url);

/** The animation library's file in this install. */
export const gsapFile = (): string => require.resolve("gsap/dist/gsap.min.js");

/** The library copied into a page's folder as `gsap.min.js`, which the page names by that relative address. */
export const copyGsapTo = (folder: string): Promise<void> => copyFile(gsapFile(), path.join(folder, "gsap.min.js"));

/** The `@fontsource` package's name for a family: lowercase, spaces as dashes (`Bebas Neue` → `bebas-neue`). */
export const fontSlug = (family: string): string => family.trim().toLowerCase().replace(/\s+/g, "-");

const faces = new Map<string, string | null>();

/**
 * The `@font-face` of a family the app ships (its Latin 400 file from the `@fontsource` package of its name), the file
 * inside the rule as a data address so the page needs no file beside it and the player, the renderer and a snapshot all
 * read it the same way; null for a family that isn't shipped.
 */
export function shippedFace(family: string, resolve?: (id: string) => string): string | null {
  const name = family.trim();
  if (!/^[A-Za-z0-9 ]+$/.test(name)) return null;
  const hit = faces.get(name);
  if (hit !== undefined && !resolve) return hit;
  let face: string | null = null;
  try {
    const slug = fontSlug(name);
    const file = (resolve ?? ((id: string) => require.resolve(id)))(`@fontsource/${slug}/files/${slug}-latin-400-normal.woff2`);
    face = `@font-face { font-family: "${name}"; font-style: normal; font-weight: 400; font-display: block; src: url(data:font/woff2;base64,${readFileSync(file).toString("base64")}) format("woff2"); }`;
  } catch {
    face = null;
  }
  if (!resolve) faces.set(name, face);
  return face;
}

/**
 * The CSS that loads some families: a shipped one as its own face, any other still asked of Google Fonts by its name
 * (it shows only while there is a connection, and the page falls back to its stack without one).
 */
export function fontCss(families: readonly string[], resolve?: (id: string) => string): string {
  const names = [...new Set(families.map((f) => f.trim()).filter(Boolean))];
  const own = names.map((n) => ({ n, face: shippedFace(n, resolve) }));
  const rest = own.filter((f) => !f.face).map((f) => f.n);
  const remote = rest.length ? [`@import url("https://fonts.googleapis.com/css2?${rest.map((f) => `family=${f.replace(/ /g, "+")}`).join("&")}&display=swap");`] : [];
  // An `@import` comes before every rule.
  return [...remote, ...own.flatMap((f) => (f.face ? [f.face] : []))].join("\n");
}

/** `GET /api/fonts.css?family=…`: the studio's pages ask for a brand's fonts here rather than of Google. */
export function registerFonts(app: FastifyInstance): void {
  app.get<{ Querystring: { family?: string | string[] } }>("/api/fonts.css", async (req, reply) => {
    const asked = ([] as string[]).concat(req.query.family ?? []).filter((f) => /^[A-Za-z0-9 ]{1,60}$/.test(f)).slice(0, 12);
    return reply.header("content-type", "text/css; charset=utf-8").header("cache-control", "max-age=3600").send(fontCss(asked));
  });
}
