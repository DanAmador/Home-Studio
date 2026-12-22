import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { leavesOf } from "@homestudio/contract/scenes";
import { openComposition } from "@hyperframes/sdk";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { AppliedLook, ApplyLook, BrandKit, CaptionStyle, CompositionDetail, CompositionShot } from "@homestudio/contract/api";
import { BrandError, type Brands, fillEndCard, registerBrands } from "./brands";
import { aboutOf, withAbout } from "./compositions/about";
import { CAPTION_STYLE, fontImport } from "./compositions/captions";
import { shiftInFolder } from "./compositions/comments";
import type { Compositions } from "./compositions/compositions";
import { filesOf } from "./compositions/edits";
import { CompositionError } from "./compositions/record";
import { isSceneHost } from "./compositions/root";
import { putBack } from "./formulas";
import type { ToolDeclaration } from "./operations";
import { StoreError } from "./store";

/**
 * A look (prep-recipes#178): a brand kit put on a composition, so a cut reads as the brand's own marketing. Five parts,
 * every one of them made of what a composition already holds, and all of them one change Undo takes back whole:
 *
 * - **a title card**, an authored scene put first (`data-look="title"` on its root), only when a title is given (gig-stress-test
 *   327: a bit's title can name its punchline, so none is taken from the bit or the composition): the brand's tagline, its
 *   name in its display lettering, the title under it. The cut after it starts later by its length, so every sound in
 *   the root (the voice among them) is moved later by as much and stays with its picture; the captions follow the
 *   voice, as they always do, and the comments are moved with it. The scene that was first loses its start's anchor
 *   (a first scene starts at 0 whatever it says; second, it would stretch the card to its word).
 * - **the captions dressed** in the brand (`data-caption-style` on the caption host, `captions.ts`): its display font,
 *   capitals, its text colour with its shadow colour under it, no box, and each word lit in its title colour as it is
 *   said. The rail's place and grouping are the rail's.
 * - **the cue captions dressed** (`cueTheme`): the brand's fonts and colours as `--hs-cue-*` properties on the composition's
 *   root, which the cue stylesheet reads, and its fonts loaded by the root itself (`data-look="fonts"`), so they show with
 *   no card of the look's on the cut; a composition with no look keeps the stylesheet's own.
 * - **a tag**, an overlay over the first footage scene (`root.ts`'s mount, `data-block="look-tag"`): the title given
 *   at the top, and the performer's name with the brand's under it. A name is never guessed: without one it says the
 *   brand's alone. Footage is what a producer filmed or the owner recorded, at any depth: never an authored scene or
 *   a scene recipe's, which are cards (the owner's own title card among them) whose words a tag would cover.
 * - **an end card**, an authored scene put last (`data-look="end"`): the brand's picture, its name, its tagline and a
 *   call to action.
 *
 * Each part is laid out by the shape of its frame (container queries, as the caption rail is), so the format
 * machinery's copy of it for 9:16, 1:1 or 16:9 is laid out for that shape, its words inside the safe zone of that
 * shape: in a tall frame, below the top 13 % and above the bottom 20 % a platform's own buttons and words cover,
 * and clear of the right edge's buttons. The words of the cards are the scene's HyperFrames variables, so the
 * studio's variables change them in place.
 *
 * **Applied again** it finds its parts by what they say they are (`data-look`, the tag's block) and writes them anew
 * from the brand, at the lengths the owner left them; nothing is put on twice and nothing is moved again, except a tag
 * that is not over the first footage scene (one an older look put over a card), which goes there. A second brand is
 * a second set of values: nothing here or in the brand kit names one.
 *
 * **Without cards** (`cards: false`), for a composition that has its own title and end cards, it puts on neither
 * card and moves nothing: the captions, the cue captions and the tag only. Cards a look put on before are left.
 *
 * The brand's picture is copied into the composition's folder (`look/<file>`) for the end card to show. A picture is
 * a few hundred kilobytes and the end card is the only reader; a reference to the store's `brands/` would need a
 * root of its own in `refs.ts` for that one file (ADR 0005 is about footage, which churns; a picture doesn't).
 */

/** What an overlay host's `data-block` says of a look's tag, so applying again finds it. Not a block of HyperFrames' registry. */
export const LOOK_TAG = "look-tag";
export const LOOK_TITLE_SECONDS = 1.5;
export const LOOK_END_SECONDS = 2.5;
/** Where a look's picture goes in the composition's folder. */
const LOOK_DIR = "look";

/** What the look reads of the compositions, and the one change it lands in. */
export type LookCompositions = Pick<Compositions, "read" | "writeInFolder" | "freeSlotFor" | "sceneHtml">;

export interface LookDeps {
  brands: Brands;
  compositions: LookCompositions;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The words a look's parts show. */
export interface LookWords {
  show: string;
  tagline?: string;
  title?: string;
  performer?: string;
  call?: string;
}

/** The brand's values as one rule's custom properties, its fonts loaded for the studio's player, and the families to name. */
function brandStyle(brand: BrandKit): { vars: string; fonts: string; display: string; text: string } {
  const c = brand.colours;
  const display = `"${brand.fonts.display}", sans-serif`;
  const text = `"${brand.fonts.text ?? brand.fonts.display}", ${display}`;
  return {
    vars: `--bg: ${c.background}; --bg2: ${c.backgroundTo ?? c.background}; --title: ${c.title}; --shadow: ${c.shadow}; --ink: ${c.text};`,
    fonts: `<style>${fontImport(brand.fonts.display, ...(brand.fonts.text ? [brand.fonts.text] : []))}</style>`,
    display,
    text,
  };
}

/**
 * The brand as the cue stylesheet's properties (`STYLESHEET`, `project.ts`), so the cue captions of a dressed composition read
 * as the brand's too: the words in its text font on its shadow colour (as the tag's name is), the kicker, highlight box and
 * label in its title colour. Set on the composition's root, every scene's cues inherit them; the fonts are the ones the cards load.
 */
export function cueTheme(brand: BrandKit): string {
  const c = brand.colours;
  const display = `"${brand.fonts.display}", sans-serif`;
  const text = `"${brand.fonts.text ?? brand.fonts.display}", ${display}`;
  return `--hs-cue-font: ${text}; --hs-cue-style: normal; --hs-cue-weight: 400; --hs-cue-ink: ${c.text}; --hs-cue-ground: ${c.shadow}; --hs-cue-tag-font: ${display}; --hs-cue-tag-weight: 400; --hs-cue-accent: ${c.title}; --hs-cue-on-accent: ${c.shadow}; --hs-cue-glow: color-mix(in srgb, ${c.title} 45%, transparent); --hs-ripple: ${c.title};`;
}

/** What the root says of the look's fonts: a stylesheet that loads them, for the cue captions, found again by this. */
const LOOK_FONTS = 'data-look="fonts"';

/** The brand's fonts loaded by the composition's root, the one in it replaced: written into the text, since the SDK keeps no element of a style. */
export function withRootFonts(html: string, brand: BrandKit): string {
  const bare = html.replace(new RegExp(`<style ${LOOK_FONTS}>[^<]*</style>`, "g"), "");
  const style = `<style ${LOOK_FONTS}>${fontImport(brand.fonts.display, ...(brand.fonts.text ? [brand.fonts.text] : []))}</style>`;
  // Inside the root, first: the root is the element that says the composition's id and plays no file.
  return bare.replace(/<div\b(?=[^<>]*\bdata-composition-id=)(?![^<>]*\bdata-composition-src=)[^<>]*>/, (open) => open + style);
}

/** The cue theme as the properties it sets, for the SDK's `setStyle`, which merges them into the root's style and keeps its other declarations (the SDK holds a style by property, not as an attribute). */
const themeProperties = (theme: string): Record<string, string> => Object.fromEntries(theme.split(";").map((d) => d.trim()).filter(Boolean).map((d) => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim()]));

/** A card's declared variables: its words, so the studio changes them in place. */
function declared(vars: { id: string; label: string; value: string }[]): string {
  return escapeAttr(JSON.stringify(vars.map((v) => ({ id: v.id, type: "string", label: v.label, default: v.value }))));
}

/** The name in display lettering, a word a line, sized so its longest word fits the frame's width. */
function nameLines(show: string, widthShare: number): { html: string; size: string } {
  const words = show.trim().split(/\s+/).filter(Boolean);
  const longest = Math.max(4, ...words.map((w) => w.length));
  // A heavy display face's capitals run about 0.6 em wide, its offset shadow with them.
  const cqw = r3(widthShare / (longest * 0.62));
  return { html: words.map((w) => `<span>${escapeText(w)}</span>`).join(""), size: `min(${cqw}cqw, ${r3(Math.min(cqw, 19))}cqh)` };
}

/** The ground every card is laid on: the brand's gradient with two brush strokes of its second colour across it. */
const ground = (at: string) => `
      ${at} .brush { position: absolute; left: -25%; width: 150%; top: 56%; height: 30%; background: var(--bg2); border-radius: 46% 54% 42% 58% / 62% 38% 62% 38%; transform: rotate(-13deg); opacity: 0.9; }
      ${at} .brush.two { left: 40%; width: 90%; top: 18%; height: 13%; transform: rotate(-7deg); opacity: 0.55; }`;

/** The opening title card: the tagline, the name in the brand's lettering, the bit's title. Its root says `data-look="title"`. */
export function titleCardHtml(slot: string, size: { width: number; height: number }, seconds: number, brand: BrandKit, words: LookWords): string {
  const s = brandStyle(brand);
  const at = `#${slot}-root`;
  const name = nameLines(words.show, 76);
  const vars = [
    ...(words.tagline ? [{ id: "tagline", label: "Tagline", value: words.tagline }] : []),
    ...(words.title ? [{ id: "title", label: "Title", value: words.title }] : []),
  ];
  return `<template id="${slot}">
  <div id="${slot}-root" data-composition-id="${slot}" data-look="title" data-start="0" data-duration="${r3(seconds)}" data-width="${size.width}" data-height="${size.height}"${vars.length ? ` data-composition-variables="${declared(vars)}"` : ""}>
    ${s.fonts}
    <style>
      ${at} { ${s.vars} position: absolute; inset: 0; overflow: hidden; container-type: size; background: linear-gradient(168deg, var(--bg) 0%, var(--bg) 42%, var(--bg2) 100%); color: var(--ink); font-family: ${s.text}; font-weight: 400; }${ground(at)}
      ${at} .safe { position: absolute; inset: 8%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3.2cqmin; text-align: center; }
      ${at} .kicker { font-family: ${s.text}; font-size: min(4.6cqw, 5cqh); letter-spacing: 0.07em; text-transform: uppercase; color: var(--ink); text-shadow: 0 0.05em 0.2em rgba(0, 0, 0, 0.18); }
      ${at} .show { font-family: ${s.display}; font-size: ${name.size}; line-height: 0.9; text-transform: uppercase; color: var(--title); text-shadow: 0.06em 0.06em 0 var(--shadow); }
      ${at} .show span { display: block; }
      ${at} .bit { max-width: 92%; margin-top: 1.5cqmin; padding: 0.14em 0.5em 0.2em; border-radius: 0.22em; background: var(--shadow); color: var(--ink); font-family: ${s.display}; font-size: min(6.4cqw, 6cqh); line-height: 1.08; text-transform: uppercase; text-wrap: balance; transform: rotate(-2.5deg); box-shadow: 0.08em 0.08em 0 rgba(0, 0, 0, 0.18); }
      /* A tall frame (9:16): clear of a platform's top bar, its words at the bottom and its buttons on the right. */
      @container (max-aspect-ratio: 3/4) { ${at} .safe { inset: 14% 12% 22% 10%; gap: 3cqh; } ${at} .bit { font-size: min(7.4cqw, 4.6cqh); } }
    </style>
    <div class="brush"></div>
    <div class="brush two"></div>
    <div class="safe">
      ${words.tagline ? `<div class="kicker" id="${slot}-kicker" data-var-text="tagline">${escapeText(words.tagline)}</div>` : ""}
      <div class="show" id="${slot}-show">${name.html}</div>
      ${words.title ? `<div class="bit" id="${slot}-bit" data-var-text="title">${escapeText(words.title)}</div>` : ""}
    </div>
    <script>
      (function () {
        // Everything is on screen from the first frame (a short's thumbnail is often it); it settles in, then breathes.
        const tl = gsap.timeline({ paused: true });
        tl.fromTo("#${slot}-show", { scale: 1.14 }, { scale: 1, duration: 0.32, ease: "back.out(2.2)" }, 0);
        tl.to("#${slot}-show", { scale: 1.04, duration: Math.max(0.1, ${r3(seconds)} - 0.32), ease: "none" }, 0.32);
        if (document.getElementById("${slot}-bit")) tl.fromTo("#${slot}-bit", { yPercent: 35, rotation: -7 }, { yPercent: 0, rotation: -2.5, duration: 0.38, ease: "back.out(2)" }, 0.06);
        window.__timelines["${slot}"] = tl;
      })();
    </script>
  </div>
</template>
`;
}

/** The end card: the brand's picture, its name, its tagline and a call to action. Its root says `data-look="end"`. */
export function endCardHtml(slot: string, size: { width: number; height: number }, seconds: number, brand: BrandKit, words: LookWords, picture: string | null, own: string | null = null): string {
  if (own) return fillEndCard(own, { slot, seconds: r3(seconds), width: size.width, height: size.height, picture: picture ?? "" });
  const s = brandStyle(brand);
  const at = `#${slot}-root`;
  const name = nameLines(words.show, 60);
  const vars = [
    ...(words.tagline ? [{ id: "tagline", label: "Tagline", value: words.tagline }] : []),
    ...(words.call ? [{ id: "call", label: "Call to action", value: words.call }] : []),
  ];
  return `<template id="${slot}">
  <div id="${slot}-root" data-composition-id="${slot}" data-look="end" data-start="0" data-duration="${r3(seconds)}" data-width="${size.width}" data-height="${size.height}"${vars.length ? ` data-composition-variables="${declared(vars)}"` : ""}>
    ${s.fonts}
    <style>
      ${at} { ${s.vars} position: absolute; inset: 0; overflow: hidden; container-type: size; background: linear-gradient(195deg, var(--bg) 0%, var(--bg) 38%, var(--bg2) 100%); color: var(--ink); font-family: ${s.text}; font-weight: 400; }${ground(at)}
      ${at} .safe { position: absolute; inset: 8%; display: flex; flex-direction: row; align-items: center; justify-content: center; gap: 5cqmin; text-align: center; }
      ${at} .pic { flex: 0 1 auto; max-width: 46%; max-height: 70cqh; border: 1cqmin solid #fff; border-radius: 0.6cqmin; box-shadow: 1.6cqmin 1.6cqmin 0 var(--shadow); transform: rotate(-3deg); }
      ${at} .words { display: flex; flex-direction: column; align-items: center; gap: 2.6cqmin; min-width: 0; }
      ${at} .show { font-family: ${s.display}; font-size: ${name.size}; line-height: 0.9; text-transform: uppercase; color: var(--title); text-shadow: 0.06em 0.06em 0 var(--shadow); }
      ${at} .show span { display: block; }
      ${at} .kicker { font-family: ${s.text}; font-size: min(4.2cqw, 4.6cqh); letter-spacing: 0.07em; text-transform: uppercase; color: var(--ink); }
      ${at} .call { margin-top: 1.4cqmin; padding: 0.22em 0.8em 0.26em; border-radius: 999px; background: var(--ink); color: var(--shadow); font-family: ${s.display}; font-size: min(5.2cqw, 5.4cqh); line-height: 1.05; text-transform: uppercase; text-wrap: balance; box-shadow: 0.1em 0.1em 0 var(--shadow); }
      /* A square or tall frame: the picture over the words. */
      @container (max-aspect-ratio: 5/4) { ${at} .safe { flex-direction: column; gap: 4cqmin; } ${at} .pic { max-width: 80%; max-height: 34cqh; } }
      /* A tall frame (9:16): inside a platform's safe zone. */
      @container (max-aspect-ratio: 3/4) { ${at} .safe { inset: 14% 12% 22% 10%; gap: 3.4cqh; } ${at} .pic { max-width: 100%; max-height: 24cqh; } ${at} .call { font-size: min(6.4cqw, 3.8cqh); } ${at} .kicker { font-size: min(4.6cqw, 2.8cqh); } }
    </style>
    <div class="brush"></div>
    <div class="brush two"></div>
    <div class="safe">
      ${picture ? `<img class="pic" id="${slot}-pic" src="${escapeAttr(picture)}" alt="">` : ""}
      <div class="words">
        <div class="show" id="${slot}-show">${name.html}</div>
        ${words.tagline ? `<div class="kicker" id="${slot}-kicker" data-var-text="tagline">${escapeText(words.tagline)}</div>` : ""}
        ${words.call ? `<div class="call" id="${slot}-call" data-var-text="call">${escapeText(words.call)}</div>` : ""}
      </div>
    </div>
    <script>
      (function () {
        const tl = gsap.timeline({ paused: true });
        if (document.getElementById("${slot}-pic")) tl.fromTo("#${slot}-pic", { scale: 0.86, rotation: -9, opacity: 0 }, { scale: 1, rotation: -3, opacity: 1, duration: 0.42, ease: "back.out(1.8)" }, 0);
        tl.fromTo("#${slot}-show", { scale: 0.8, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.36, ease: "back.out(2.2)" }, 0.12);
        if (document.getElementById("${slot}-call")) {
          tl.fromTo("#${slot}-call", { yPercent: 60, opacity: 0 }, { yPercent: 0, opacity: 1, duration: 0.34, ease: "back.out(2)" }, 0.4);
          tl.to("#${slot}-call", { scale: 1.06, duration: 0.22, yoyo: true, repeat: 1, ease: "power1.inOut" }, 0.95);
        }
        window.__timelines["${slot}"] = tl;
      })();
    </script>
  </div>
</template>
`;
}

/** The tag over the first footage scene: the bit's title at the top, the performer's name with the brand's under it. */
export function tagHtml(slot: string, size: { width: number; height: number }, seconds: number, brand: BrandKit, words: LookWords): string {
  const s = brandStyle(brand);
  const at = `#${slot}-root`;
  const out = r3(Math.max(0.6, seconds - 0.3));
  return `<template id="${slot}">
  <div id="${slot}-root" data-composition-id="${slot}" data-start="0" data-duration="${r3(seconds)}" data-width="${size.width}" data-height="${size.height}">
    ${s.fonts}
    <style>
      ${at} { ${s.vars} position: absolute; inset: 0; overflow: hidden; pointer-events: none; container-type: size; font-weight: 400; }
      ${at} .head { position: absolute; left: 8%; right: 8%; top: 6%; text-align: center; font-family: ${s.display}; font-size: min(6.4cqh, 5cqw); line-height: 1; text-transform: uppercase; text-wrap: balance; color: var(--title); text-shadow: 0.06em 0.07em 0 var(--shadow), 0 0 0.4em rgba(0, 0, 0, 0.35); }
      ${at} .tag { position: absolute; left: 5%; bottom: 25%; display: flex; flex-direction: column; align-items: flex-start; gap: 0.6cqmin; }
      ${at} .who { padding: 0.1em 0.42em 0.16em; background: var(--shadow); color: var(--ink); font-family: ${s.display}; font-size: min(5.4cqh, 4.6cqw); line-height: 1.05; text-transform: uppercase; transform: rotate(-2deg); box-shadow: 0.08em 0.08em 0 rgba(0, 0, 0, 0.25); }
      ${at} .brand { padding: 0.16em 0.6em 0.2em; background: var(--title); color: var(--shadow); font-family: ${s.text}; font-size: min(2.9cqh, 2.6cqw); letter-spacing: 0.08em; text-transform: uppercase; transform: rotate(-2deg); }
      /* A square frame: the title a little lower, the tag above the captions. */
      @container (max-aspect-ratio: 5/4) { ${at} .head { top: 7%; font-size: min(6.4cqh, 7.4cqw); } ${at} .tag { bottom: 31%; } }
      /* A tall frame (9:16): the title below a platform's top bar, the tag between the captions and its words at the bottom, centred clear of its buttons. */
      @container (max-aspect-ratio: 3/4) {
        ${at} .head { top: 13%; left: 10%; right: 12%; font-size: min(8.6cqw, 5cqh); }
        ${at} .tag { left: 10%; right: 12%; bottom: 22%; align-items: center; }
        ${at} .who { font-size: min(6.6cqw, 3.7cqh); }
        ${at} .brand { font-size: min(3.6cqw, 2cqh); }
      }
    </style>
    ${words.title ? `<div class="head" id="${slot}-head">${escapeText(words.title)}</div>` : ""}
    <div class="tag" id="${slot}-tag">
      ${words.performer ? `<div class="who">${escapeText(words.performer)}</div>` : ""}
      <div class="brand">${escapeText(words.show)}</div>
    </div>
    <script>
      (function () {
        const tl = gsap.timeline({ paused: true });
        if (document.getElementById("${slot}-head")) tl.fromTo("#${slot}-head", { opacity: 0, yPercent: -30 }, { opacity: 1, yPercent: 0, duration: 0.3, ease: "back.out(2)" }, 0);
        tl.fromTo("#${slot}-tag", { opacity: 0, xPercent: -18 }, { opacity: 1, xPercent: 0, duration: 0.35, ease: "back.out(2)" }, 0.45);
        tl.to(["#${slot}-tag", "#${slot}-head"].filter((s) => document.querySelector(s)), { opacity: 0, duration: 0.3, ease: "power1.in" }, ${out});
        window.__timelines["${slot}"] = tl;
      })();
    </script>
  </div>
</template>
`;
}

/** How a brand dresses the caption rail: its display font in capitals, its text colour over its shadow colour, no box, the word being said lit in its title colour. */
export function captionStyleFor(brand: BrandKit): CaptionStyle {
  return { font: brand.fonts.display, colour: brand.colours.text, lit: brand.colours.title, shadow: brand.colours.shadow, box: false, upper: true, scale: 1.45, now: true };
}

/** The look's parts a composition holds already, found by what they say they are. */
interface Parts {
  title?: { slot: string; seconds: number };
  end?: { slot: string; seconds: number };
  tag?: { slot: string; over: string; seconds: number };
}

/** Every scene of the cut, a holder before the scenes it holds. */
const everyScene = (scenes: CompositionShot[]): CompositionShot[] => scenes.flatMap((s) => [s, ...everyScene(s.scenes ?? [])]);

/** The scene the tag goes over: the first that plays footage, at any depth; never a card, the owner's or the look's. */
export function footageOf(scenes: CompositionShot[]): CompositionShot | undefined {
  return leavesOf(scenes).find(({ scene }) => !scene.authored && !scene.scene)?.scene;
}

async function partsOf(compositions: LookCompositions, name: string, detail: CompositionDetail): Promise<Parts> {
  const parts: Parts = {};
  for (const s of everyScene(detail.shotsInOrder)) {
    if (s.authored && !s.path) {
      const { html } = await compositions.sceneHtml(name, s.slot);
      const said = /^[^]*?<[a-zA-Z][^<>]*\bdata-composition-id="[^"]*"[^<>]*\bdata-look="(title|end)"/.exec(html)?.[1] as "title" | "end" | undefined;
      if (said && !parts[said]) parts[said] = { slot: s.slot, seconds: s.seconds };
    }
    const tag = s.overlays?.find((o) => o.block === LOOK_TAG);
    if (tag && !parts.tag) parts.tag = { slot: tag.slot, over: s.slot, seconds: tag.seconds };
  }
  return parts;
}

/** The words of a look, from the brand and the request: a title and a name only when given (a short's own title is its bit's, which can name the punchline, 327). */
export function wordsOf(brand: BrandKit, request: ApplyLook): LookWords {
  const title = request.title?.trim();
  const performer = request.performer?.trim();
  const call = request.call?.trim() || brand.call;
  return { show: brand.name, ...(brand.tagline ? { tagline: brand.tagline } : {}), ...(title ? { title } : {}), ...(performer ? { performer } : {}), ...(call ? { call } : {}) };
}

/** A look's brand and lengths, checked before anything is made: a brand there isn't is a 404, a length outside 0.5–10 s a 400. */
export async function checkLook(brands: Brands, request: ApplyLook): Promise<{ brand: BrandKit; titleSeconds: number; endSeconds: number }> {
  const brand = await brands.read(request.brand);
  const titleSeconds = request.titleSeconds ?? LOOK_TITLE_SECONDS;
  const endSeconds = request.endSeconds ?? LOOK_END_SECONDS;
  for (const [what, n] of [["titleSeconds", titleSeconds], ["endSeconds", endSeconds]] as const) {
    if (!(n >= 0.5 && n <= 10)) throw new CompositionError(400, `${what} is 0.5 to 10 seconds.`);
  }
  return { brand, titleSeconds, endSeconds };
}

/**
 * A brand's look put on a composition (`POST /api/compositions/:name/look`), one change. Exported for a caller that
 * makes a composition and dresses it in the same breath (cut_bits' `look`).
 */
export async function applyLook(deps: LookDeps, name: string, request: ApplyLook, options?: { fromProducer?: string }): Promise<AppliedLook> {
  const { brand, titleSeconds, endSeconds } = await checkLook(deps.brands, request);
  const picture = brand.picture ? await deps.brands.picturePath(brand.id) : null;
  const { compositions } = deps;
  const cards = request.cards ?? true;
  const { result, composition } = await compositions.writeInFolder(name, `the look of ${brand.name}`, async (folder, place, edit, mount, unmount) => {
    const before = await filesOf(folder);
    try {
      const detail = await compositions.read(name);
      const size = { width: detail.width, height: detail.height };
      const words = wordsOf(brand, request);
      const parts = await partsOf(compositions, name, detail);
      const own = brand.endCard && cards ? await deps.brands.endCardHtml(brand.id) : null;
      const footage = footageOf(detail.shotsInOrder);

      // The picture beside the end card, written only when it differs.
      let shown: string | null = null;
      if (picture && cards) {
        shown = `${LOOK_DIR}/${path.basename(picture)}`;
        const into = path.join(folder, shown);
        const [had, has] = await Promise.all([readFile(into).catch(() => null), readFile(picture)]);
        if (!had?.equals(has)) {
          await mkdir(path.dirname(into), { recursive: true });
          await copyFile(picture, into);
        }
      }

      let shifted = 0;
      let title = parts.title?.slot ?? null;
      if (title) await edit(title, () => titleCardHtml(title!, size, parts.title!.seconds, brand, words));
      else if (cards && words.title) {
        title = await compositions.freeSlotFor(name, "look-title");
        await place({ slot: title, html: titleCardHtml(title, size, titleSeconds, brand, words), seconds: titleSeconds, at: 0 });
        shifted = titleSeconds;
      }
      let end = parts.end?.slot ?? null;
      if (end) await edit(end, () => endCardHtml(end!, size, parts.end!.seconds, brand, words, shown, own));
      else if (cards) {
        end = await compositions.freeSlotFor(name, "look-end");
        await place({ slot: end, html: endCardHtml(end, size, endSeconds, brand, words, shown, own), seconds: endSeconds });
      }
      // A tag an older look put over a card goes over the footage instead; one over the footage is written anew where it is.
      if (parts.tag && parts.tag.over !== footage?.slot) {
        await unmount(parts.tag.slot);
        delete parts.tag;
      }
      let tag: string | null = parts.tag?.slot ?? null;
      if (parts.tag) await writeFile(path.join(folder, "compositions", `${parts.tag.slot}.html`), tagHtml(parts.tag.slot, size, parts.tag.seconds, brand, words));
      else if (footage) {
        const mounted = await mount(footage.slot, { block: LOOK_TAG, at: 0, seconds: footage.seconds, file: (id) => tagHtml(id, size, footage.seconds, brand, words) });
        tag = mounted.slot;
      }

      // The root last, after every placement has written its hosts: the sound moved with the picture, the captions dressed.
      const rel = path.join(folder, "index.html");
      const text = await readFile(rel, "utf8");
      const doc = await openComposition(text);
      if (shifted > 0) {
        for (const e of doc.getElements()) {
          if (e.tag !== "audio" || e.attributes["data-start"] === undefined) continue;
          const start = Number(e.attributes["data-start"]);
          if (Number.isFinite(start)) doc.setTiming(e.id, { start: r3(start + shifted) });
        }
        // The scene that was first started at 0 whatever its anchor said; second now, its anchor would set where the title card ends (the voice's word, moved later by the card), so it goes, and Undo brings it back.
        const first = detail.shotsInOrder[0]?.slot;
        const host = doc.getElements().find((e) => isSceneHost(e.attributes) && e.attributes["data-composition-id"] === first && e.attributes["data-anchor"] !== undefined);
        if (host) doc.setAttribute(host.id, "data-anchor", null);
        // The comments are pinned to seconds of the cut: they move with it.
        await shiftInFolder(folder, shifted);
      }
      const host = doc.getElements().find((e) => e.attributes["data-track-kind"] === "captions" && e.attributes["data-composition-src"]);
      if (host) doc.setAttribute(host.id, CAPTION_STYLE, JSON.stringify(captionStyleFor(brand)));
      const root = doc.getElements().find((e) => e.attributes["data-composition-id"] && !e.attributes["data-composition-src"]);
      if (root) doc.setStyle(root.id, themeProperties(cueTheme(brand)));
      const withFonts = withRootFonts(doc.serialize(), brand);
      const about = aboutOf(withFonts, name);
      const meta: Record<string, string> = { ...about.meta, brand: brand.id };
      if (options?.fromProducer) meta.brandFrom = options.fromProducer;
      else delete meta.brandFrom;
      const next = withAbout(withFonts, { ...about, meta }, false);
      if (next !== text) await writeFile(rel, next);
      return { title, end, tag, captions: !!host, shifted };
    } catch (error) {
      // A part that cannot be put on leaves the composition as it stood: nothing kept, nothing recorded.
      await putBack(folder, before);
      throw error;
    }
  });
  return { brand: { id: brand.id, name: brand.name }, ...result, composition };
}

const TOOLS = {
  apply: {
    name: "apply_look", set: "cues",
    title: "Put a brand's look on a composition",
    description:
      "Dresses a composition in a brand kit's look (`brands` lists them), as one change Undo takes back whole: an opening title card when `title` is given (the brand's tagline and name, the title), the caption rail in the brand's font and colours with each word lit as it is said, the cue captions (`set_cue`'s) in its fonts and colours, a tag over the first footage scene (the title at the top when given, the performer's name with the brand's; never over an authored or recipe card), and an end card (the brand's picture, name, tagline and a call to action). Every sound and every comment moves later by a title card's length, so the voice stays with its picture. Laid out for each of its formats, inside a platform's safe zone. Applied again it writes the same parts anew. `cards: false` leaves both cards out and moves nothing, for a composition with its own title and end cards. `captions` in the answer is the rail's alone. Give `performer` only when the name is known: it is never guessed. `remove_overlay` takes the tag off.",
    args: {
      brand: "The brand kit's id, from `brands`.",
      title: "A title for the title card and the tag; left out, there is no title card, and a bit's title is never taken (it can name the punchline).",
      performer: "Who is on screen, as written. Leave it out unless it is known: the tag then says the brand's name alone.",
      call: "The end card's call to action; the brand's own when left out.",
      titleSeconds: "How long the title card plays, 0.5 to 10 s; 1.5 when left out.",
      endSeconds: "How long the end card plays, 0.5 to 10 s; 2.5 when left out.",
      cards: "False for a composition with title and end cards of its own: neither card is put on and nothing moves. True when left out.",
    },
  },
} satisfies Record<string, ToolDeclaration>;

/** `POST /api/compositions/:name/look`, and the brand kits' own routes (`brands.ts`) it is made from. */
export function registerLooks(app: FastifyInstance, deps: LookDeps): void {
  registerBrands(app, deps.brands);
  const run = async <T>(reply: FastifyReply, work: () => Promise<T>) => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof BrandError || error instanceof CompositionError) {
        return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message });
      }
      if (error instanceof StoreError) return reply.code(409).send({ error: "conflict", message: error.message });
      throw error;
    }
  };
  const body = {
    type: "object",
    required: ["brand"],
    additionalProperties: false,
    properties: {
      brand: { type: "string", minLength: 1, maxLength: 100 },
      title: { type: "string", maxLength: 200 },
      performer: { type: "string", maxLength: 100 },
      call: { type: "string", maxLength: 200 },
      titleSeconds: { type: "number", minimum: 0.5, maximum: 10 },
      endSeconds: { type: "number", minimum: 0.5, maximum: 10 },
      cards: { type: "boolean" },
    },
  } as const;
  app.post<{ Params: { name: string }; Body: ApplyLook }>("/api/compositions/:name/look", { schema: { body }, config: { tool: TOOLS.apply } }, async (req, reply) => run(reply, () => applyLook(deps, req.params.name, req.body)));
}
