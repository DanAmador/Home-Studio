import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { MADE } from "../store";
import type { SceneElement } from "@homestudio/contract/api";
import { parseGsapScript } from "@hyperframes/core/gsap-parser";
import type { ElementSnapshot } from "@hyperframes/sdk";

/**
 * A scene's elements named by an id (`#round1-t7`), read from its own file: what a comment pins to and
 * the `element` mention names when the scene's timing lives in its markup and its GSAP timeline rather
 * than in HomeStudio's cues (a brought-in or adopted project's, written by its producer's generator).
 */

const r3 = (n: number) => Math.round(n * 1000) / 1000;
/** Words longer than this are cut, with an ellipsis. */
const TEXT_MAX = 60;

/** When the GSAP tweens of a scene's inline scripts touch each `#id`: their first start and last end, seconds of the scene. */
export function tweenSpans(html: string): Map<string, [number, number]> {
  const kept = spanCache.get(html);
  if (kept) return kept;
  const spans = spansOf(html);
  if (spanCache.size >= 128) spanCache.delete(spanCache.keys().next().value!);
  spanCache.set(html, spans);
  return spans;
}

/** Read as they are (callers only look spans up), and kept by the scene's text, so an edit elsewhere doesn't parse its scripts again. */
const spanCache = new Map<string, Map<string, [number, number]>>();

function spansOf(html: string): Map<string, [number, number]> {
  const spans = new Map<string, [number, number]>();
  for (const [, script] of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
    let animations;
    try {
      animations = parseGsapScript(script!).animations;
    } catch {
      continue;
    }
    for (const a of animations) {
      if (a.hasUnresolvedSelector) continue;
      const start = typeof a.resolvedStart === "number" ? a.resolvedStart : typeof a.position === "number" ? a.position : null;
      if (start === null || !Number.isFinite(start)) continue;
      const end = start + (a.durationUnresolved ? 0 : (a.duration ?? 0));
      for (const part of a.targetSelector.split(",")) {
        const id = /^\s*#([\w-]+)\s*$/.exec(part)?.[1];
        if (!id) continue;
        const was = spans.get(id);
        spans.set(id, was ? [Math.min(was[0], start), Math.max(was[1], end)] : [start, end]);
      }
    }
  }
  return spans;
}

const textOf = (e: ElementSnapshot): string => {
  const own = (e.text ?? "").replace(/\s+/g, " ").trim();
  if (own) return own;
  return e.children
    .map(textOf)
    .filter(Boolean)
    .join(" ");
};

/**
 * Every element of a scene's file that carries an id and is timed: by its own `data-start` (and
 * `data-duration`, else to the scene's end), by the tweens naming it (a single moment's `set` holds to
 * the scene's end), else as the nearest timed element holding it is. Clamped to the scene's `seconds`;
 * the scene's root and the ids in `skip` (its cue elements) are left out.
 */
export function sceneElementsOf(roots: readonly ElementSnapshot[], html: string, seconds: number, skip: ReadonlySet<string> = new Set()): SceneElement[] {
  const tweens = tweenSpans(html);
  const out: SceneElement[] = [];
  const walk = (e: ElementSnapshot, held: [number, number] | null) => {
    const id = e.attributes.id;
    const span = spanOf(e, tweens, seconds) ?? held;
    if (id && span && e.attributes["data-composition-id"] === undefined && !skip.has(id)) {
      const got = timed(e, span, seconds);
      if (got) out.push({ id, ...got });
    }
    for (const child of e.children) walk(child, span);
  };
  for (const root of roots) walk(root, null);
  return out;
}

/** When an element is timed by itself: its own `data-start` (and `data-duration`, else to the scene's end) and the tweens naming its id; null when neither. */
function spanOf(e: ElementSnapshot, tweens: Map<string, [number, number]>, seconds: number): [number, number] | null {
  let own: [number, number] | null = null;
  const at = Number(e.attributes["data-start"]);
  if (e.attributes["data-start"] !== undefined && Number.isFinite(at)) {
    const d = Number(e.attributes["data-duration"]);
    own = [at, Number.isFinite(d) && d > 0 ? at + d : seconds];
  }
  const tweened = e.attributes.id ? tweens.get(e.attributes.id) : undefined;
  if (tweened) {
    const span: [number, number] = tweened[1] > tweened[0] ? tweened : [tweened[0], seconds];
    own = own ? [Math.min(own[0], span[0]), Math.max(own[1], span[1])] : span;
  }
  return own;
}

/** An element's tag, times clamped to the scene and words, cut short; null when it isn't on in the scene. */
function timed(e: ElementSnapshot, span: [number, number], seconds: number): Omit<SceneElement, "id"> | null {
  const start = Math.max(0, span[0]);
  const end = Math.min(seconds, span[1]);
  if (end <= start) return null;
  const words = textOf(e);
  return { tag: e.tag, start: r3(start), duration: r3(end - start), text: words ? (words.length > TEXT_MAX ? `${words.slice(0, TEXT_MAX - 1)}…` : words) : null };
}

/**
 * The element of scene `slot`'s file at `path` from its root (the element whose `data-composition-id` is the slot):
 * each step its tag and place among its parent's children of that tag, from 1 (`div[1]/div[3]`), as the studio names
 * an element without an id it picked on the picture (`ElementPick.path`). Timed as `sceneElementsOf` times one, an
 * element without times of its own as the nearest timed element holding it is; null when the path finds nothing.
 */
export function elementAtPath(roots: readonly ElementSnapshot[], html: string, seconds: number, slot: string, path: string): (Omit<SceneElement, "id"> & { id?: string; path: string }) | null {
  const find = (es: readonly ElementSnapshot[]): ElementSnapshot | null => {
    for (const e of es) {
      if (e.attributes["data-composition-id"] === slot) return e;
      const inside = find(e.children);
      if (inside) return inside;
    }
    return null;
  };
  const root = find(roots);
  if (!root) return null;
  let at: ElementSnapshot = root;
  const tweens = tweenSpans(html);
  let span = spanOf(at, tweens, seconds) ?? [0, seconds];
  for (const step of path.split("/")) {
    const m = /^([a-z][\w-]*)\[(\d+)\]$/i.exec(step);
    const next: ElementSnapshot | undefined = m ? at.children.filter((c) => c.tag.toLowerCase() === m[1]!.toLowerCase())[Number(m[2]) - 1] : undefined;
    if (!next) return null;
    at = next;
    span = spanOf(at, tweens, seconds) ?? span;
  }
  // One its holder's times leave outside the scene still says what it is, for no time.
  const got = timed(at, span, seconds) ?? { ...timed(at, [0, seconds], seconds)!, start: r3(Math.min(seconds, Math.max(0, span[0]))), duration: 0 };
  return { ...(at.attributes.id ? { id: at.attributes.id } : {}), path, ...got };
}

/** Where a scene's source is written, when its project's own generator writes it: the file, the line and the function. */
export interface SceneSource {
  file: string;
  line: number;
  function: string;
}

const SOURCE_EXT = /\.(py|m?js|cjs|ts)$/;
const NOT_SOURCE = new Set(["compositions", "shots", "refs", "audio", "assets", "renders", "node_modules", ".hyper", MADE, ".git"]);

/**
 * The function in a composition's own generator scripts (`score/build.py`, beside its files, two levels
 * down at most) that writes scene `slot`: the one named after it (`round1`, `open_`), else the one that
 * names it in quotes (`scene("round1", …)`). Null when none does.
 */
export async function sceneSourceOf(folder: string, slot: string): Promise<SceneSource | null> {
  const files: string[] = [];
  const list = async (rel: string, depth: number) => {
    const entries = await readdir(path.join(folder, rel), { withFileTypes: true }).catch(() => []);
    for (const d of entries) {
      const at = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory() && depth < 2 && !NOT_SOURCE.has(d.name)) await list(at, depth + 1);
      else if (d.isFile() && SOURCE_EXT.test(d.name)) files.push(at);
    }
  };
  await list("", 0);
  const fn = slot.replace(/-/g, "_");
  const named = new RegExp(`^\\s*(?:def|(?:async\\s+)?function)\\s+(${fn}_?)\\s*\\(`);
  const quoted = new RegExp(`["'\`]${slot.replace(/[-]/g, "\\-")}["'\`]`);
  const enclosing = /^\s*(?:def|(?:async\s+)?function)\s+([\w$]+)\s*\(/;
  let byQuote: SceneSource | null = null;
  for (const file of files.sort()) {
    const lines = (await readFile(path.join(folder, file), "utf8").catch(() => "")).split("\n");
    for (let i = 0; i < lines.length; i++) {
      const m = named.exec(lines[i]!);
      if (m) return { file, line: i + 1, function: m[1]! };
      if (!byQuote && quoted.test(lines[i]!)) {
        for (let j = i; j >= 0; j--) {
          const e = enclosing.exec(lines[j]!);
          if (e) {
            byQuote = { file, line: j + 1, function: e[1]! };
            break;
          }
        }
      }
    }
  }
  return byQuote;
}
