/// <reference lib="dom.iterable" />
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildVariablesByCompScript, inlineSubCompositions, parseHostVariableValues, parseHTMLContent, prepareFlattenedInnerRoot, readDeclaredDefaults } from "@hyperframes/core/compiler";
import { isHolding } from "@homestudio/contract/scenes";
import { REFS, type RefRoots, resolveRef } from "../refs";
import type { PlayerDocument, PlayerTimes } from "@homestudio/contract/api";
import type { CompositionFolders } from "./record";

/**
 * The document the studio's player plays for a composition that holds another (HomeStudio#115): the player's HyperFrames runtime mounts only the hosts
 * present when it loads, so a scene inside a scene would play black. The engine inlines every level
 * itself, each file read where it's kept (its own folder, or another composition's through
 * `refs/composition/…`), as HyperFrames Studio's bundle does, and leaves every media and script path
 * for the files route to serve. Derived for the player, never written: renders play the files.
 */

const MAX_DEPTH = 20;
const srcsIn = (html: string) => [...html.matchAll(/\bdata-composition-src="([^"]+)"/g)].map((m) => m[1]!);

/** Every sub-composition file the root reaches, any level down, by the path it's named by; `known` are files already read. */
export async function filesReached(io: CompositionFolders, name: string, html: string, known?: ReadonlyMap<string, string>): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const folder = io.folder(name);
  let level = srcsIn(html);
  for (let depth = 0; depth < MAX_DEPTH && level.length; depth++) {
    const next: string[] = [];
    for (const src of level) {
      if (files.has(src)) continue;
      const text = known?.get(src) ?? (await readSub(io, folder, src));
      if (text === null) continue;
      files.set(src, text);
      next.push(...srcsIn(text));
    }
    level = next;
  }
  return files;
}

async function readSub(io: CompositionFolders, folder: string, src: string): Promise<string | null> {
  const clean = src.split(/[?#]/)[0]!;
  let file: string | null;
  if (clean.startsWith(`${REFS}/`)) {
    try {
      file = await resolveRef(io.refRoots, clean.split("/").map(decodeURIComponent).join("/"));
    } catch {
      file = null;
    }
  } else {
    const wanted = path.resolve(folder, clean);
    file = wanted.startsWith(folder + path.sep) ? wanted : null;
  }
  return file ? readFile(file, "utf8").catch(() => null) : null;
}

/** Whether a file a scene names is there, from the composition's folder or through `refs/` (no link or `..` followed). */
function assetThere(roots: RefRoots, folder: string, file: string): boolean {
  const parts = file.split(/[?#]/)[0]!.split("/").map((p) => decodeURIComponent(p));
  if (parts.some((p) => p === "" || p === "..")) return false;
  if (parts[0] !== REFS) return existsSync(path.join(folder, ...parts));
  const [, kind, first, ...rest] = parts;
  const root = kind === "shots" ? roots.shots(first ?? "") : kind === "composition" ? roots.composition(first ?? "") : kind === "library" ? roots.library() : null;
  if (!root) return false;
  return existsSync(kind === "library" ? path.join(root, first ?? "", ...rest) : path.join(root, ...rest));
}

/** A composition's root with every sub-composition inlined, for the player; what the root's scenes and theirs need, hoisted in order. */
export async function inlinedDocument(io: CompositionFolders, name: string, html: string): Promise<string> {
  const files = await filesReached(io, name, html);
  const document = parseHTMLContent(html);
  const hosts = [...document.querySelectorAll("[data-composition-src]")];
  const result = inlineSubCompositions(document, hosts, {
    resolveHtml: (src) => files.get(src) ?? null,
    parseHtml: parseHTMLContent,
    flattenInnerRoot: prepareFlattenedInnerRoot,
    rewriteInlineStyles: true,
    // As HyperFrames' own bundler does: a scene's sibling files (a scene recipe's fonts beside its scene.html) are
    // named from its own folder, and each scene's variables are its declarations with its host's values over them.
    assetExists: (file) => assetThere(io.refRoots, io.folder(name), file),
    readVariableDefaults: readDeclaredDefaults,
    parseHostVariables: parseHostVariableValues,
    onMissingComposition: () => undefined,
  });
  for (const link of result.externalLinks) {
    if (document.querySelector(`link[href="${link.href}"]`)) continue;
    const el = document.createElement("link");
    el.setAttribute("rel", link.rel);
    el.setAttribute("href", link.href);
    document.head.appendChild(el);
  }
  for (const style of result.styles) {
    const el = document.createElement("style");
    if (style.media) el.setAttribute("media", style.media);
    el.textContent = style.css;
    document.head.appendChild(el);
  }
  const variables = buildVariablesByCompScript(result.variablesByComp);
  if (variables) {
    const el = document.createElement("script");
    el.textContent = variables;
    document.body.appendChild(el);
  }
  // Each scene's scripts in order: the ones it loads (once each) before its own that use them.
  const loaded = new Set([...document.querySelectorAll("script[src]")].map((s) => s.getAttribute("src")));
  for (const item of result.scriptItems) {
    const el = document.createElement("script");
    if (item.kind === "external") {
      if (loaded.has(item.src)) continue;
      loaded.add(item.src);
      el.setAttribute("src", item.src);
    } else el.textContent = item.content;
    document.body.appendChild(el);
  }
  return document.toString();
}

/**
 * Whether a composition's root plays a scene inside a scene: a holding scene's scenes, another composition (a
 * wrapper, `data-hs-composition`) or a scene recipe's shot (a wrapper holding its scene.html, `data-hs-scene`).
 */
export async function holdsAnother(io: CompositionFolders, name: string): Promise<boolean> {
  const record = await io.record(name).catch(() => null);
  // A holding scene is a scene inside a scene too (scenes made of scenes).
  return !!record && (record.shots.some((s) => isHolding(s)) || record.shots.some((s) => s.composition || s.scene));
}

/**
 * The attributes a timing edit changes (a cue retimed, a scene moved, trimmed or sped up), which HyperFrames' runtime
 * reads again when they change on the live page: the studio patches these into the player it shows instead of loading
 * the document again, when they're all that changed (`PlayerDocument`).
 */
export const TIMING = ["data-start", "data-duration", "data-end", "data-media-start", "data-playback-start", "data-playback-rate"] as const;

const TAG = /<([a-zA-Z][\w:-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;
const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
/** What a script or a style holds isn't markup: its text is all shape. */
const RAW = /(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi;
const sha = (parts: unknown[]) => createHash("sha1").update(JSON.stringify(parts)).digest("hex").slice(0, 16);

/**
 * A file's markup with the timing attributes of its timed elements left blank, and those elements' timing by id: an
 * element with no id keeps its times in the shape, as does a scene's own root (`data-composition-id` its scope's,
 * whose times HyperFrames takes off it when it mounts the scene: its host's are the ones played).
 */
export function timesOf(text: string, scope: string): { shaped: string; times: PlayerTimes[] } {
  const times: PlayerTimes[] = [];
  const markup = (part: string) =>
    part.replace(TAG, (tag: string, _name: string, attrs: string) => {
      const found: Record<string, string> = {};
      for (const m of attrs.matchAll(ATTR)) found[m[1]!] = m[2] ?? m[3] ?? m[4] ?? "";
      if (!TIMING.some((a) => a in found)) return tag;
      const own = scope !== "" && found["data-composition-id"] === scope;
      if (!found.id && !own) return tag;
      if (!own) times.push({ scope, id: found.id!, attrs: Object.fromEntries(TIMING.filter((a) => a in found).map((a) => [a, found[a]!])) });
      return tag.replace(ATTR, (whole: string, attr: string) => ((TIMING as readonly string[]).includes(attr) ? `${attr}=""` : whole));
    });
  let shaped = "";
  let at = 0;
  for (const m of text.matchAll(RAW)) {
    shaped += markup(text.slice(at, m.index)) + m[0];
    at = m.index + m[0].length;
  }
  shaped += markup(text.slice(at));
  return { shaped, times };
}

/**
 * What the studio's player plays, as `CompositionDetail.player`: the root, the scenes it names in its own folder (their
 * times by id) and every file further in or through `refs/` (whole), with `also` (the formats and the passes a
 * format's root plays). `known` are the scene files already read, by the path the root names them by.
 */
export async function playerDocumentOf(io: CompositionFolders, name: string, html: string, known: ReadonlyMap<string, string>, also: unknown): Promise<PlayerDocument> {
  const files = await filesReached(io, name, html, known);
  // Each scene file of its own folder by the slot that plays it: the root's, and those a holding scene's file hosts, any level down.
  const slots = new Map<string, string>();
  for (const text of [html, ...[...files].filter(([src]) => !src.startsWith(`${REFS}/`)).map(([, t]) => t)]) {
    for (const m of text.matchAll(TAG)) {
      const found: Record<string, string> = {};
      for (const a of m[2]!.matchAll(ATTR)) found[a[1]!] = a[2] ?? a[3] ?? a[4] ?? "";
      const src = found["data-composition-src"];
      if (src && found["data-composition-id"] && !src.startsWith(`${REFS}/`) && !/^[a-z]+:|^\/|\.\./.test(src) && !slots.has(src)) slots.set(src, found["data-composition-id"]);
    }
  }
  const root = timesOf(html, "");
  const shaped: unknown[] = [root.shaped];
  const whole: unknown[] = [html];
  const times = [...root.times];
  for (const [src, text] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    whole.push(src, text);
    const slot = slots.get(src);
    if (!slot) {
      shaped.push(src, text);
      continue;
    }
    const scene = timesOf(text, slot);
    shaped.push(src, scene.shaped);
    times.push(...scene.times);
  }
  // Two timed elements of one scene with one id: which one the page would patch isn't known, so their times are shape.
  const seen = new Map<string, number>();
  for (const t of times) seen.set(`${t.scope}#${t.id}`, (seen.get(`${t.scope}#${t.id}`) ?? 0) + 1);
  const twice = times.filter((t) => seen.get(`${t.scope}#${t.id}`)! > 1);
  return { version: sha([whole, also]), shape: sha([shaped, twice, also]), times: times.filter((t) => seen.get(`${t.scope}#${t.id}`) === 1) };
}
