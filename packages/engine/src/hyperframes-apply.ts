/**
 * Applying one of HyperFrames' components to a scene (HomeStudio#122): what a component's file is, where it goes in
 * a scene's file, and how to tell it is there already without writing anything into the scene to say so.
 *
 * The registry's components are not one shape, which the ticket and HyperFrames' own wiring guide both assume. Read
 * out of the 238 of them (HyperFrames 0.8.106), by what the file is:
 *
 * - **A snippet** (72): no doctype, no `<html>`. A header comment, then markup, `<style>` and often a `<script>`, and
 *   sometimes a trailing comment holding the timeline calls the host is to add ("Timeline integration"). It is merged
 *   into the scene: the markup as the last children of the scene's root, so it is inside the root's box and over what
 *   is there, the styles after the scene's last `<style>`, the scripts ahead of the script that registers the scene's
 *   timeline. Fourteen have no markup at all (a style and a script, or only a recipe, or a style alone as in
 *   `texture-mask-text`: counted in HomeStudio#142 over all 238 components of HyperFrames 0.8.106, of the 73 snippets);
 *   what a snippet that is no more than a comment looks like is empty after the merge, which the route refuses. An
 *   empty file is not that: it is a file that was not where it was looked for (`shapeOf`).
 * - **A sub-composition** (136): a whole page whose `<template>` holds a root with its own `data-composition-id`, its
 *   own paused timeline and, by its own header, "no data-width or data-height: #root fills the host box". It is not
 *   pasted, since a second `#root` and a second timeline in a scene collide; it is mounted, as HyperFrames mounts any
 *   sub-composition, by a host element in the scene's root with `data-composition-src` and the id the file declares: over
 *   what is there, or, when the registry tags it `background`, first in the root and under it.
 * - **A page** (28: caption-*, hw-*, yt-*, camera-shake, morph-text and the rest): a whole page with no template. Read in
 *   full (HomeStudio#134, 2026-10-23) they are not one thing but two, and the file says which:
 *   - **A composition of its own** (16: the fifteen caption-* that are pages, and morph-text): the page of a block. A root
 *     with `data-composition-id` and a size of its own (1920x1080) in the body, its styles, fonts and GSAP in the head, a
 *     paused timeline registered under the root's id, and sample content written into the script (a `WORDS` list, a
 *     `<ol>` of phrases) for the page to play. HyperFrames mounts such a file as it stands: its loader and its renderer
 *     both take a plain full document, read the head's styles, links and scripts as the template's and scope the
 *     page's `html, body` rules to the composition, so nothing is converted or rewritten and it is mounted exactly as
 *     a sub-composition is. What it plays is its sample, so it is applied to be edited, as a block's page is.
 *   - **A toolkit** (12: camera-shake, hw-*, mk-*, yt-*): the registry types them snippets and they are meant to be
 *     copied by hand. The file's own comment says `WIRING: copy the CSS, the markup pattern and the helpers into your
 *     host`, the script defines functions on `window` (`ytCameraMove`, `hwBoxOn`, `mkArcIn`...) that the host calls on
 *     its own timeline with its own targets, and the root, the stand-in picture and the timeline around them are a
 *     demonstration of itself. Mounted it would play the demonstration over the scene; merged it would be applied
 *     and do nothing until someone writes the calls (one, camera-shake, also wraps what it films in a frame and a rig
 *     of its own). These are refused, and `shapeOf` says so in the file's own words: what it defines, the call its note
 *     gives, what else it asks for. It throws, since the route's own refusal of a page is one sentence for every page.
 *   A page with neither a root nor helpers is refused for having nothing to mount.
 *
 * **Wiring** (HomeStudio#133). A snippet cannot always animate itself: its trailing comment holds the calls that put it
 * on the scene's timeline ("Timeline integration"). Read out of the registry on 2026-10-23, 70 of its 73 snippets carry
 * such a note (69 hold `tl.` or `gsap.` calls, one more passes the timeline to a helper), so applied without it a
 * component is, in the usual case, applied and inert. The notes are not all one shape. In 51 the code is a run of plain
 * `tl.fromTo(...)`, `tl.to(...)` and `tl.set(...)` statements around a `startTime` the host is to define, on elements
 * the snippet brings or names itself; those are written, by `wiringCall`, into a script of their own right after the one
 * that registers the scene's timeline, which looks the timeline up under the scene's root id and gives `startTime` the
 * value 0, the scene's start. The other 19 are programs (a helper to attach, a loop, a `window` lookup, a `?:`), an
 * example composition, prose around a call this engine cannot run for them, or calls on a layer the host is to name (a
 * transition's outgoing scene); those are applied as before and their comment is handed back in `wiring`, which
 * therefore now means "this still needs the one who animates it", never "this was done".
 *
 * **What a snippet with no markup needs the owner to put on an element** (HomeStudio#142) is `places`: the classes and ids
 * its written calls tween and its script looks up, less what the script makes itself, and only when every one of them
 * is a single class or id (`placesFor`). Of the 14 snippets with no markup it names them for the 6 whose notes were
 * written (`soft-blur-in` -> `.hf-soft-blur-in`; `bottom-up-letters` -> `.hf-bottom-up-letters`, not the `-char` spans
 * its script wraps; `parallax-zoom` -> its grid and its card) and for none of the other 8, whose notes are programs and
 * whose targets are named by a helper's arguments, or which have no note at all.
 *
 * Nothing is written into the scene to say where a component came from (HomeStudio#123 is held), so "already there"
 * is read from what the component itself puts in the file; see `appliedAlready`. Of the 72 snippets, 3 are named by an id
 * and 56 by a class of their own (`hf-catalog-…`, `hf-transition-…`, `hf-ui-…`, `hf-advanced-…`), none shared by two of
 * them; a sub-composition is named by its `data-composition-id`, which a scene may hold only once anyway; 13 snippets
 * have no markup, and are known only by their style and script as written.
 */

import type { CompositionShot } from "@homestudio/contract/api";
import type { CatalogItem } from "@homestudio/contract/catalog";
import { CompositionError, r3 } from "./compositions/record";

export type Shape =
  | {
      kind: "snippet";
      markup: string;
      styles: string[];
      scripts: string[];
      /** The comments that say how to wire it and could not be written (not plain timeline calls): returned to the caller, still to be done by hand. */
      wiring: string[];
      /** The timeline calls of the comments that could be written, one block of statements per comment, ready for `mergeSnippet` to put in the scene. */
      calls: string[];
      /** What the markup's first top-level element is called: its id, else its classes. Empty for a snippet with no markup. */
      identity: { id?: string; classes?: string[] };
      /**
       * What a snippet with no markup of its own needs the owner to put on elements of his own, as selectors (`.hf-soft-blur-in`,
       * `#headline`), in the order it names them (HomeStudio#142). Empty for a snippet with markup, and for any whose
       * selectors cannot be told with certainty; see `placesFor`.
       */
      places: string[];
    }
  | {
      kind: "sub-composition";
      id: string;
      /** Said for a whole page that is a composition of its own, with no template: mounted as it stands, at its own size. */
      page?: true;
    }
  /** No longer returned: a page is mounted or refused by `shapeOf` itself (see `pageShape`). Kept because the route tests for it. */
  | { kind: "page" };

/** A comment, a `<style>` or `<script>` whole, or a tag. The first two are matched whole so what is inside them is never read as markup. */
const TOKEN = /<!--[\s\S]*?-->|<(script|style)\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/\1\s*>|<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;

const attr = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1).find((v) => v !== undefined);

/** The opening tag of a scene's root (the first element with a `data-composition-id`, as `sceneRootOf` reads it) and where its closing tag begins. */
export function rootBounds(html: string): { open: number; openEnd: number; close: number; tag: string } | null {
  const first = /<[a-zA-Z][^<>]*\bdata-composition-id="[^"]+"[^<>]*>/.exec(html);
  if (!first) return null;
  const name = /^<([a-zA-Z][\w:-]*)/.exec(first[0])![1]!.toLowerCase();
  const open = first.index;
  const openEnd = open + first[0].length;
  const scan = new RegExp(TOKEN.source, "g");
  scan.lastIndex = openEnd;
  let depth = 1;
  for (let m = scan.exec(html); m; m = scan.exec(html)) {
    if (!m[3] || m[3].toLowerCase() !== name) continue;
    if (m[2]) depth -= 1;
    else if (!/\/\s*$/.test(m[4] ?? "")) depth += 1;
    if (depth === 0) return { open, openEnd, close: m.index, tag: first[0] };
  }
  return null;
}

/** The first top-level element of some markup: its id, its classes. */
function identityOf(markup: string): { id?: string; classes?: string[] } {
  const scan = new RegExp(TOKEN.source, "g");
  for (let m = scan.exec(markup); m; m = scan.exec(markup)) {
    if (!m[3] || m[2]) continue;
    const id = attr(m[0], "id");
    if (id) return { id };
    const classes = (attr(m[0], "class") ?? "").split(/\s+/).filter(Boolean);
    return classes.length ? { classes } : {};
  }
  return {};
}

/** The helper names a page defines on `window`, once each, in the order it defines them. */
const helpersOf = (html: string) => [...new Set([...html.matchAll(/\bwindow\.([A-Za-z_]\w*)\s*=\s*function\b/g)].map((m) => m[1]!))];

/** `a, b, c and 4 more` */
const listed = (names: string[], shown = 5) => (names.length <= shown ? names.join(", ") : `${names.slice(0, shown).join(", ")} and ${names.length - shown} more`);

/**
 * What a whole page with no template is (HomeStudio#134): a composition of its own, which is mounted as it stands, or a
 * toolkit of helpers with a demonstration of itself, which is refused saying what it defines and asks for, or a page
 * with nothing to mount. Throws the refusal, a 400 with the file's own words, rather than returning a shape the route
 * would refuse in one sentence for all of them.
 */
function pageShape(html: string): Shape {
  const comments = [...html.matchAll(/<!--([\s\S]*?)-->/g)].map((m) => m[1]!);
  const note = comments.find((c) => /\bWIRING\b/.test(c));
  const helpers = helpersOf(html);
  // The root is read from the markup, not from a comment or a script that quotes one.
  const markup = html.replace(/<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>/gi, "");
  const id = /<[a-zA-Z][^<>]*\bdata-composition-id="([^"]+)"/.exec(markup)?.[1];
  const subject = id ? `The component "${id}"` : "This component";
  if (note || helpers.length) {
    const example = helpers.length ? new RegExp(`\\b(?:${helpers.join("|")})\\(\\s*tl\\b[^;\\n]*`).exec(note ?? "")?.[0]?.trim() : undefined;
    // What else it asks for, in its own words: "Requires the hw-boil helpers", "Requires the hw family helpers", a font file its CSS names.
    const needs = [...new Set([...html.matchAll(/\bRequires? the (hw[\w-]*)(\s+family)? helpers\b/g)].map((m) => `the ${m[1]}${m[2] ? " family" : ""} helpers`))];
    const font = /url\(\s*["']?([^"')]+\.woff2?)["']?\s*\)/i.exec(html)?.[1];
    if (font) needs.push(`its font file ${font}`);
    // camera-shake alone: its note has the host wrap the shot in a frame and a rig. Not `#video-wrap`, a target in an example.
    const wraps = /(?<![-\w])wrap(?![-\w])/i.test(note ?? "");
    throw new CompositionError(
      400,
      `${subject} is a toolkit to copy by hand, not a layer to apply: its page defines ${helpers.length ? `${helpers.length} helper${helpers.length === 1 ? "" : "s"} on window (${listed(helpers)})` : "no function that a scene could call"} and the CSS and markup they act on, and the root, stand-in picture and timeline around them only demonstrate it. Its own note says to copy those into the host and call them on the host's timeline${example ? `, as in ${example}` : ""}${wraps ? ", with what it films wrapped in a frame and a rig of its own" : ""}${needs.length ? `; it also asks for ${needs.join(" and ")}` : ""}. Applied it would do nothing until those calls are written, and mounted it would play its demonstration over the scene, so nothing was applied and nothing was installed: it needs whoever animates the scene to write them.`,
    );
  }
  if (!id) {
    throw new CompositionError(400, `${subject} is a whole page with no template and no element with data-composition-id, so there is no root to mount and nothing to merge, and nothing was applied.`);
  }
  return { kind: "sub-composition", id, page: true };
}

/** What kind of component a file is, and for a snippet its parts. */
export function shapeOf(html: string): Shape {
  // Nothing at all is not "only a comment": a file read as empty was empty or was not where it was looked for, which is its own refusal (HomeStudio#142).
  if (!html.trim()) throw new CompositionError(400, "The component's file is empty, or is not where HyperFrames' add put it, so there is nothing to read and nothing was applied.");
  if (/<!doctype|<html\b/i.test(html)) {
    if (!/<template\b/i.test(html)) return pageShape(html);
    const root = /<template\b[\s\S]*?<[a-zA-Z][^<>]*\bdata-composition-id="([^"]+)"/i.exec(html);
    if (root) return { kind: "sub-composition", id: root[1]! };
    throw new CompositionError(400, "This component is a whole page whose template holds no element with data-composition-id, so there is no root to mount, and nothing was applied.");
  }
  const styles: string[] = [];
  const scripts: string[] = [];
  const wiring: string[] = [];
  const calls: string[] = [];
  const notes: string[] = [];
  const markup = html
    .replace(/<!--[\s\S]*?-->|<style\b[\s\S]*?<\/style\s*>|<script\b[\s\S]*?<\/script\s*>/gi, (piece) => {
      if (piece.startsWith("<!--")) {
        const text = piece.slice(4, -3).trim();
        if (WIRES.test(text)) notes.push(text);
      } else if (/^<style/i.test(piece)) styles.push(piece.trim());
      else scripts.push(piece.trim());
      return "";
    })
    .trim();
  // A note is written only if its calls move what the snippet itself names (in its markup, its styles or its script): one
  // that targets a layer the host is to name (a transition's outgoing scene) would be written and then tween nothing.
  const own = `${markup}\n${styles.join("\n")}\n${scripts.join("\n")}`;
  for (const note of notes) {
    const code = wiringCall(note);
    if (code && targetsIn(code, own)) calls.push(code);
    else wiring.push(note);
  }
  return { kind: "snippet", markup, styles, scripts, wiring, calls, identity: identityOf(markup), places: placesFor(markup, scripts, calls) };
}

/** One class or one id and nothing else: the only selector this will say to put on an element. */
const SIMPLE = /^[.#][\w-]+$/;

/** The tokens of a `class` value as selectors. */
const classesIn = (value: string) => value.split(/\s+/).filter(Boolean).map((c) => `.${c}`);

/** The classes and ids a script makes itself, by `className =`, `classList.add`, `setAttribute("class"…)` or a `class="…"` / `id="…"` in a string of markup: elements the snippet supplies and the owner does not. */
function madeBy(script: string): Set<string> {
  const made = new Set<string>();
  for (const m of script.matchAll(/\bclassName\s*\+?=\s*(['"`])([^'"`]*)\1/g)) for (const c of classesIn(m[2]!)) made.add(c);
  for (const m of script.matchAll(/\bclassList\s*\.\s*add\s*\(([^)]*)\)/g)) for (const a of m[1]!.matchAll(/(['"`])([^'"`]*)\1/g)) for (const c of classesIn(a[2]!)) made.add(c);
  for (const m of script.matchAll(/\bsetAttribute\s*\(\s*(['"])class\1\s*,\s*(['"`])([^'"`]*)\2/g)) for (const c of classesIn(m[3]!)) made.add(c);
  for (const m of script.matchAll(/\bclass\s*=\s*\\?(['"])([^'"\\]*)\\?\1/g)) for (const c of classesIn(m[2]!)) made.add(c);
  for (const m of script.matchAll(/\.id\s*=\s*(['"`])([^'"`]+)\1/g)) made.add(`#${m[2]}`);
  for (const m of script.matchAll(/\bid\s*=\s*\\?(['"])([^'"\\]*)\\?\1/g)) made.add(`#${m[2]}`);
  return made;
}

/**
 * The selectors the owner has to put on elements of his own for a snippet with no markup to have anything to show
 * (HomeStudio#142), or none when that cannot be told with certainty, in which case the studio says nothing of them
 * rather than something wrong. They are what the snippet's written timeline calls tween, and what its script looks up
 * (`querySelectorAll(".parallax-zoom-card")`), less whatever the script makes itself: `bottom-up-letters` tweens
 * `.hf-bottom-up-letters-char`, which its script wraps each letter in, and what it asks for is `.hf-bottom-up-letters`;
 * `shimmer-sweep` makes its own `.shimmer-mask`. Only a single class or id is ever returned, and a call whose target is
 * not a string of one (an array, a variable, a descendant selector), or a lookup that is not, gives none at all: a
 * name for part of what a snippet needs is a half-answer. A snippet whose notes were not written has no calls to read
 * and gives none, since a program names its targets in ways this does not follow.
 */
export function placesFor(markup: string, scripts: string[], calls: string[]): string[] {
  if (markup || !calls.length) return [];
  const code = calls.join("\n");
  const tweens = [...code.matchAll(/\.(?:to|from|fromTo|set)\s*\(\s*/g)];
  const named = [...code.matchAll(/\.(?:to|from|fromTo|set)\s*\(\s*(['"])([^'"\\\n]*)\1/g)].map((m) => m[2]!);
  if (!tweens.length || named.length !== tweens.length || !named.every((t) => SIMPLE.test(t))) return [];
  const script = scripts.join("\n");
  const lookups = [...script.matchAll(/\bquerySelector(?:All)?\s*\(\s*(.{0,80})/g)];
  const asked = lookups.map((m) => /^(['"])([^'"\\\n]*)\1\s*\)/.exec(m[1]!)?.[2]);
  if (!asked.every((t) => t !== undefined && SIMPLE.test(t))) return [];
  const made = madeBy(script);
  return [...new Set([...named, ...(asked as string[])])].filter((t) => !made.has(t));
}

/** A comment that holds timeline calls: `tl.x(`, `gsap.x(`, or the timeline passed to a helper (`attach(…, tl, …)`). */
const WIRES = /\btl\.\w+\(|\bgsap\.\w+\(|[(,]\s*tl\s*[,)]/;

/** The names a wiring statement may use that it does not declare: the timeline, GSAP, the start the host defines, and plain values. */
const KNOWN = new Set(["tl", "gsap", "startTime", "Math", "Infinity", "NaN", "true", "false", "null", "undefined"]);

/**
 * The statements of some JavaScript, split at a `;` or at a line's end that nothing continues (a next line that opens
 * with `.` does), with `//` and block comments dropped; null for anything this does not read with certainty: a regular
 * expression or a division, a template with a hole in it, brackets that do not close.
 */
function statementsOf(code: string): string[] | null {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  const end = () => {
    const text = cur.trim();
    if (text) out.push(text);
    cur = "";
  };
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < code.length && code[j] !== c) {
        if (code[j] === "\\") j += 1;
        else if (c === "`" && code[j] === "$" && code[j + 1] === "{") return null;
        j += 1;
      }
      if (j >= code.length) return null;
      cur += code.slice(i, j + 1);
      i = j;
    } else if (c === "/" && code[i + 1] === "/") {
      while (i < code.length && code[i] !== "\n") i += 1;
      i -= 1;
    } else if (c === "/" && code[i + 1] === "*") {
      const j = code.indexOf("*/", i + 2);
      if (j < 0) return null;
      i = j + 1;
    } else if (c === "/") {
      return null;
    } else if (c === "(" || c === "[" || c === "{") {
      depth += 1;
      cur += c;
    } else if (c === ")" || c === "]" || c === "}") {
      depth -= 1;
      if (depth < 0) return null;
      cur += c;
    } else if (c === ";" && depth === 0) {
      end();
    } else if (c === "\n" && depth === 0) {
      if (!/^\s*\./.test(code.slice(i + 1)) && !/[+\-*%&|<>=,.]\s*$/.test(cur)) end();
      else cur += " ";
    } else cur += c;
  }
  if (depth !== 0) return null;
  end();
  return out;
}

/** Whether a statement names only what a wiring statement may: its strings and the keys of its objects set aside, every other name is known. */
function namesKnown(statement: string): boolean {
  const bare = statement.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '""');
  if (/[?]|=>|\bfunction\b|\bnew\b|\bthis\b/.test(bare)) return false;
  for (const m of bare.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?!\s*:)(?![\w$])/g)) if (!KNOWN.has(m[1]!)) return false;
  return true;
}

/** Whether every class and id that the calls of some wiring name as a target is in the text of the snippet's own markup, styles or scripts. */
function targetsIn(code: string, own: string): boolean {
  for (const m of code.matchAll(/\btl\s*\.\s*[A-Za-z]+\s*\(\s*(['"])((?:(?!\1).)*)\1/g)) {
    for (const t of m[2]!.matchAll(/[.#]([\w-]+)/g)) if (!own.includes(t[1]!)) return false;
  }
  return true;
}

/**
 * The calls of a comment that can be written into a scene as they stand, or null when it cannot. A comment is a line or
 * two of prose and then code; the code is wired only if it is nothing but plain statements on the timeline
 * (`tl.fromTo(...)`, possibly chained) and a `startTime` of a number, using no name that is not the timeline's, GSAP's or
 * `startTime`: not a helper the snippet's script defines, not a loop or a condition, not `window`, not an example
 * composition. Anything else is prose with example code, or a program, and is handed back to be done by hand.
 */
export function wiringCall(comment: string): string | null {
  const lines = comment.split("\n");
  const first = lines.findIndex((l) => /^\s*(?:tl\.|(?:const|let|var)\s+startTime\b)/.test(l));
  if (first < 0) return null;
  // What comes before the first call is prose; a line of code there (a plugin to register, say) would be dropped unseen.
  if (lines.slice(0, first).some((l) => /[;{})]\s*$|^\s*(?:if|for|while|const|let|var|function|window|document|gsap)\b/.test(l))) return null;
  const statements = statementsOf(lines.slice(first).join("\n"));
  if (!statements?.length) return null;
  let timeline = false;
  for (const s of statements) {
    if (/^(?:const|let|var)\s+startTime\s*=\s*\d+(?:\.\d+)?$/.test(s)) continue;
    if (!/^tl\s*\.\s*[A-Za-z]+\s*\(/.test(s) || !s.endsWith(")") || !namesKnown(s)) return null;
    timeline = true;
  }
  return timeline ? `${statements.join(";\n")};` : null;
}

/** Text with its whitespace squeezed, so a snippet that was reindented is still the snippet. */
const squeezed = (text: string) => text.replace(/\s+/g, " ").trim();
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What the scene would have to hold for a component to be there already, in words: for the refusal. */
export function appliedAlready(scene: string, component: { name: string; shape: Shape }): string | null {
  const { shape } = component;
  if (shape.kind === "sub-composition") {
    return new RegExp(`\\bdata-composition-id\\s*=\\s*["']${escaped(shape.id)}["']`).test(scene) ? `an element with data-composition-id="${shape.id}"` : null;
  }
  if (shape.kind !== "snippet") return null;
  const { id, classes } = shape.identity;
  if (id) return new RegExp(`\\bid\\s*=\\s*["']${escaped(id)}["']`).test(scene) ? `an element with id="${id}"` : null;
  if (classes) {
    // An element that carries all of the wrapper's classes, whatever else it carries: the owner may have added to them.
    const found = [...scene.matchAll(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].some((m) => {
      const has = new Set((m[1] ?? m[2] ?? "").split(/\s+/));
      return classes.every((c) => has.has(c));
    });
    return found ? `an element with class="${classes.join(" ")}"` : null;
  }
  // No markup to name it by (a snippet of a style and a script): only the pieces themselves, as they were written.
  const pieces = [...shape.styles, ...shape.scripts].map(squeezed);
  const text = squeezed(scene);
  if (!shape.markup && pieces.length && pieces.every((p) => text.includes(p))) return "its own style and script";
  return null;
}

/**
 * The scene with a snippet merged into it: markup last in the root, styles after the last style, scripts ahead of the
 * timeline's, and the timeline calls its notes hold (`calls`) in a script of their own right after the one that registers
 * the timeline, run on that timeline by the scene's root id. Null for a scene with no root. A scene that registers no
 * timeline has nowhere to put those calls, which would leave the component applied and inert, so that is refused.
 */
export function mergeSnippet(scene: string, shape: Extract<Shape, { kind: "snippet" }>): string | null {
  const root = rootBounds(scene);
  if (!root) return null;
  // Insertions are made from the end of the file backwards, so the offsets found in the scene as it was stay true.
  const inserts: { at: number; text: string }[] = [];
  if (shape.markup) inserts.push({ at: root.close, text: `${shape.markup}\n` });
  if (shape.styles.length) {
    const lastStyle = [...scene.matchAll(/<\/style\s*>/gi)].pop();
    inserts.push({ at: lastStyle ? lastStyle.index! + lastStyle[0].length : root.open, text: lastStyle ? `\n${shape.styles.join("\n")}` : `${shape.styles.join("\n")}\n` });
  }
  if (shape.scripts.length) {
    const registers = [...scene.matchAll(/<script\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/script\s*>/gi)].find((m) => /__timelines/.test(m[0]));
    const end = scene.search(/<\/template\s*>/i);
    inserts.push({ at: registers ? registers.index! : end >= 0 ? end : scene.length, text: `${shape.scripts.join("\n")}\n` });
  }
  if (shape.calls.length) {
    const registers = [...scene.matchAll(/<script\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/script\s*>/gi)].find((m) => /__timelines/.test(m[0]));
    const id = attr(root.tag, "data-composition-id");
    if (!registers || !id) throw new CompositionError(400, "The scene registers no timeline (window.__timelines under its root's id), so the component's own timeline calls had nowhere to go and nothing was applied.");
    const body = shape.calls.map((c) => `    {\n${c.replace(/^/gm, "      ")}\n    }`).join("\n");
    inserts.push({ at: registers.index! + registers[0].length, text: `\n<script>\n  (function () {\n    var tl = window.__timelines[${JSON.stringify(id)}];\n    var startTime = 0;\n${body}\n  })();\n</script>` });
  }
  let out = scene;
  for (const { at, text } of inserts.sort((a, b) => b.at - a.at)) out = out.slice(0, at) + text + out.slice(at);
  return out;
}

/**
 * The scene with a sub-composition mounted in it: a host element in the root, on the layer above the highest there, or,
 * for one the registry tags `background`, first in the root and on the layer below the lowest, so it is behind the
 * scene's content (it shows wherever that has no background of its own).
 *
 * `start` is the second of the scene the host begins at (HomeStudio#140): 0 for a component, which plays from the
 * scene's start, and the offset into the scene for a block mounted over it as an overlay, which begins where it was
 * dropped. `seconds` is then how long the host plays, from there. The host never says `data-fit`: it is `inset:0`, and
 * what it holds covers and anchors itself by its own rules.
 */
export function mountSubcomposition(scene: string, id: string, src: string, seconds: number, behind = false, start = 0): string | null {
  const root = rootBounds(scene);
  if (!root) return null;
  const layers = [...scene.matchAll(/\bdata-track-index\s*=\s*"(-?\d+)"/g)].map((m) => Number(m[1]));
  const layer = behind ? Math.min(0, ...layers) - 1 : Math.max(0, ...layers) + 1;
  const host = `<div data-composition-id="${id}" data-composition-src="${src}" data-start="${start}" data-duration="${seconds}" data-track-index="${layer}" style="position:absolute;inset:0"></div>\n`;
  const at = behind ? root.openEnd : root.close;
  return scene.slice(0, at) + host + scene.slice(at);
}

/**
 * **Whether a block is a layer or a scene is the registry author's word, and may change** (HomeStudio#140). The registry
 * has no field for it: `type` says where an item installs, and 210 of 210 blocks say `block`. What there is, is a tag an
 * author wrote in free text, `overlay` or `lower-third`. Measured on HyperFrames 0.8.106,
 * it is right for 31 of the 31 tagged blocks on what their files do (transparent `html` and `body`, no background on the
 * root, a root named for the block, 27 of 31 covering under half the picture) and it misses about 6 of the 37 that are
 * overlays by structure (`lt-neon-border` is a lower third no one tagged; five more have the same structure and no tag),
 * where a transparent root alone is only 66 percent right (31 of 47). A miss costs little, since an untagged block is
 * put on the cut as a scene, as it always was, and a block caught wrongly has "put it on its own". The engine does not
 * guess from a file; if the registry grows a real field, this is the one place that reads the tag.
 */
export const OVERLAY_TAGS: readonly string[] = ["overlay", "lower-third"];

export const isOverlay = (item: Pick<CatalogItem, "tags">): boolean => !!item.tags?.some((t) => OVERLAY_TAGS.includes(t));

/** A scene playing at some second of the cut: its slot, the second of the cut it starts at, and how long it plays. */
export interface Playing {
  slot: string;
  start: number;
  seconds: number;
}

/**
 * The scene playing at a second of the cut (HomeStudio#140): the one that starts at or before it and ends after it, so at a
 * second where one scene ends and the next begins it is the next, and the innermost where a scene holds scenes, since the
 * holding scene plays only what its own scenes play. Null where none is: an empty cut, or a second at or past its end.
 * A scene's `start` is its holder's, so the seconds of the cut are the holders' added.
 */
export function playingAt(shots: readonly CompositionShot[], at: number, base = 0): Playing | null {
  for (const s of shots) {
    const start = r3(base + s.start);
    if (at < start || !(at < start + s.seconds)) continue;
    return (s.scenes?.length ? playingAt(s.scenes, at, start) : null) ?? { slot: s.slot, start, seconds: s.seconds };
  }
  return null;
}
