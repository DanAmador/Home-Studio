/// <reference lib="dom.iterable" />
import { copyFile, cp, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { scratchDir } from "../scratch";
import path from "node:path";
import type { CompositionVariable } from "@homestudio/contract/api";
import { parseHTMLContent } from "@hyperframes/core/compiler";
import { openComposition } from "@hyperframes/sdk";
import { hyperframesLint, hyperframesSnapshot, type LintFinding, lintWords } from "./check";
import { HYPER } from "./project";

/**
 * A shot that is a scene (CONTEXT.md, "Shot"): `scene.html`, a templated HyperFrames sub-composition a
 * scene recipe filmed, with the files it names beside it (fonts, a logo) and `thumb.png`. Its root's
 * `data-composition-id` is unique to the shot, and its `variable` parameters are its HyperFrames
 * variables, declared on its `<html>`.
 *
 * A composition plays it by reference (ADR 0005): the scene's own file, `compositions/<slot>.html`, is
 * a wrapper holding the scene's host (`data-composition-src="refs/shots/<producer>/<shot>/scene.html"`)
 * inside the camera the cue runtime moves, with the scene's cues over it. HyperFrames' renderer reads
 * variable values only on the root's hosts, so the wrapper
 * declares the scene's variables itself, takes its values on its host in `index.html` as any scene
 * does (`set_scene_variables`), and hands them to the scene it holds as it loads.
 */

const require = createRequire(import.meta.url);

export const SCENE_FILE = "scene.html";
export const THUMB_FILE = "thumb.png";
/** What a shot folder holds that isn't the scene's to play. */
const NOT_SCENE = new Set(["manifest.json", "data.json", THUMB_FILE]);

export interface SceneRoot {
  id: string;
  width: number;
  height: number;
  /** Its `data-duration`, or 0 when it doesn't say. */
  seconds: number;
}

/** A scene file's root: the first element with a `data-composition-id`, its size and length. Null for a file with none. */
export function sceneRootOf(html: string): SceneRoot | null {
  const tag = /<[a-zA-Z][^<>]*\bdata-composition-id="([^"]+)"[^<>]*>/.exec(html);
  if (!tag) return null;
  const n = (attr: string) => Number(new RegExp(`\\s${attr}="([\\d.]+)"`).exec(tag[0])?.[1] ?? 0) || 0;
  return { id: tag[1]!, width: n("data-width") || 1920, height: n("data-height") || 1080, seconds: n("data-duration") };
}

/** The HyperFrames variables a scene file declares. */
export async function sceneVariables(html: string): Promise<CompositionVariable[]> {
  return (await openComposition(html)).getVariableDeclarations() as CompositionVariable[];
}

const exists = (file: string) => stat(file).then(() => true, () => false);

/** A shot folder holds a scene. */
export const isSceneFolder = (folder: string): Promise<boolean> => exists(path.join(folder, SCENE_FILE));

/** The `index.html` of a project that plays one scene, whole: what the lint and the thumbnail read it through. */
export function checkIndex(src: string, root: Pick<SceneRoot, "id" | "width" | "height">, seconds: number): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=${root.width}, height=${root.height}" />
    <script src="gsap.min.js"></script>
    <style>
      html, body { margin: 0; background: #000; }
      #root { position: relative; width: 100%; height: 100%; overflow: hidden; background: #000; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="scene-check" data-start="0" data-duration="${seconds}" data-width="${root.width}" data-height="${root.height}">
      <div id="${root.id}" data-composition-id="${root.id}" data-composition-src="${src}" data-start="0" data-duration="${seconds}" data-track-index="0" data-width="${root.width}" data-height="${root.height}"></div>
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["scene-check"] = gsap.timeline({ paused: true });
    </script>
  </body>
</html>
`;
}

/**
 * A throwaway project in the system's temp that plays one scene: its folder's files copied in under
 * `compositions/` (the scene names them beside itself), and an `index.html` playing it. `fill` writes
 * the scene's files; the project's folder and the scene's root come back, the folder for `rm`.
 */
async function checkProject(fill: (compositions: string) => Promise<string>): Promise<{ dir: string; root: SceneRoot }> {
  // Its real path: the lint names files by it.
  const dir = await realpath(await scratchDir("scene"));
  const compositions = path.join(dir, "compositions");
  await mkdir(compositions, { recursive: true });
  const html = await fill(compositions);
  const root = sceneRootOf(html);
  if (!root) {
    await rm(dir, { recursive: true, force: true });
    throw new SceneError("The scene has no root: an element with data-composition-id, inside its <template>.");
  }
  await copyFile(require.resolve("gsap/dist/gsap.min.js"), path.join(dir, "gsap.min.js"));
  await writeFile(path.join(dir, "index.html"), checkIndex(`compositions/${SCENE_FILE}`, root, root.seconds > 0 ? root.seconds : 1));
  return { dir, root };
}

/** Why a scene can't be played as it is. */
export class SceneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SceneError";
  }
}

/** The lint's errors in the scene's own file (`compositions/scene.html` of the check project): the project made around it is HomeStudio's, and the files beside it are others'. */
const sceneErrors = (findings: LintFinding[], dir: string): LintFinding[] =>
  findings.filter((f) => f.severity === "error" && !!f.file && path.resolve(dir, f.file) === path.join(dir, "compositions", SCENE_FILE));

/**
 * `hyperframes lint` of a scene as HTML and the files it names (relative paths, from `folder`, or none):
 * its errors in words, or null when it has none. Warnings never refuse it.
 */
export async function lintScene(html: string, folder: string | null): Promise<string | null> {
  const { dir } = await checkProject(async (compositions) => {
    if (folder) await cp(folder, compositions, { recursive: true, filter: (from) => from === folder || !NOT_SCENE.has(path.relative(folder, from)) });
    await writeFile(path.join(compositions, SCENE_FILE), html);
    return html;
  });
  try {
    const errors = sceneErrors(await hyperframesLint(dir), dir);
    return errors.length ? lintWords(errors) : null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The scene's picture `at` its share of its length, written as its folder's `thumb.png`. */
export async function snapshotScene(folder: string, at = 0.6): Promise<void> {
  const html = await readFile(path.join(folder, SCENE_FILE), "utf8");
  const { dir, root } = await checkProject(async (compositions) => {
    await cp(folder, compositions, { recursive: true, filter: (from) => from === folder || !NOT_SCENE.has(path.relative(folder, from)) });
    return html;
  });
  try {
    const out = path.join(dir, "snapshots");
    const [first] = await hyperframesSnapshot(dir, [Math.round((root.seconds > 0 ? root.seconds : 1) * at * 100) / 100], out);
    if (!first) throw new SceneError("hyperframes snapshot wrote no picture.");
    await copyFile(path.isAbsolute(first) ? first : path.join(dir, first), path.join(folder, THUMB_FILE));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * What the film queue asks of a shot as it lands (`FilmQueueOptions.landed`): a scene is linted, and an
 * error fails the film with the lint's words; one that passes gets its thumbnail. A clip or a still
 * passes as it is.
 */
export async function sceneLanded(folders: string[]): Promise<string | null> {
  for (const folder of folders) {
    if (!(await isSceneFolder(folder))) continue;
    const html = await readFile(path.join(folder, SCENE_FILE), "utf8");
    const why = await lintScene(html, folder);
    if (why) return `The scene in ${path.basename(folder)} doesn't pass HyperFrames' lint:\n${why}`;
    // A thumbnail is for the library: a scene without one still plays.
    await snapshotScene(folder).catch(() => undefined);
  }
  return null;
}

/**
 * The wrapper a composition's scene plays a scene-shot through: the scene's host at `ref` inside the
 * camera, its cues, the scene's variables declared (see the module's note) and handed on as it loads.
 * `data-hs-scene` names the scene's file, which marks the wrapper as one.
 */
export function sceneSlotHtml(slot: string, width: number, height: number, seconds: number, scene: { ref: string; root: SceneRoot }, cues: string[], data: string): string {
  const { ref, root } = scene;
  const s = Math.round(seconds * 1000) / 1000;
  return `<template id="${slot}">
  <div id="${slot}-root" data-composition-id="${slot}" data-start="0" data-duration="${s}" data-width="${width}" data-height="${height}" data-hs-scene="${ref}">
    <style>
      #${slot}-root { position: relative; width: 100%; height: 100%; overflow: hidden; background: #000; }
      #${slot}-root .hs-camera { position: absolute; inset: 0; transform-origin: 0 0; }
    </style>
    <div class="hs-camera" data-hs-slot="${slot}">
      <div id="${slot}-scene" data-composition-id="${root.id}" data-composition-src="${ref}" data-start="0" data-duration="${s}" data-width="${root.width}" data-height="${root.height}" style="position: absolute; inset: 0;"></div>
    </div>
${cues.map((c) => `    ${c}`).join("\n")}
    <script src="${data}"></script>
    <script src="${HYPER.cues}"></script>
    <script>
      (function () {
        // The scene's values are this scene's (its host in index.html): HyperFrames gives them only to the root's hosts.
        var by = window.__hfVariablesByComp || (window.__hfVariablesByComp = {});
        var own = by[${JSON.stringify(slot)}];
        if (!own) return;
        by[${JSON.stringify(root.id)}] = Object.assign({}, by[${JSON.stringify(root.id)}], own);
        var host = document.getElementById(${JSON.stringify(`${slot}-scene`)});
        if (host) host.setAttribute("data-variable-values", JSON.stringify(own));
      })();
      window.__timelines["${slot}"] = window.homestudioCues ? window.homestudioCues.timeline("${slot}") : gsap.timeline({ paused: true });
    </script>
  </div>
</template>
`;
}

/** The scene's file a wrapper plays (`data-hs-scene`), or null for any other scene. */
export const sceneRefOf = (html: string): string | null => /\bdata-hs-scene="([^"]+)"/.exec(html)?.[1] ?? null;

/** A scene's cue elements as written, to keep when its wrapper is written again: every element with `data-cue`, whole. */
export function cueHtmlOf(html: string): string[] {
  if (!html) return [];
  const doc = parseHTMLContent(html);
  const template = doc.querySelector("template") as unknown as { content?: typeof doc } | null;
  const scope = template?.content ?? doc;
  return [...scope.querySelectorAll("[data-cue]")].filter((el) => !el.parentElement?.closest("[data-cue]")).map((el) => el.outerHTML);
}

/** Declares `variables` on a wrapper's root, as HyperFrames keeps them (`data-composition-variables`), replacing what it declared. */
export async function declareOn(html: string, variables: CompositionVariable[]): Promise<string> {
  const doc = await openComposition(html);
  for (const v of doc.getVariableDeclarations()) doc.removeVariableDeclaration(v.id);
  for (const v of variables) doc.declareVariable(v as never);
  return doc.serialize();
}
