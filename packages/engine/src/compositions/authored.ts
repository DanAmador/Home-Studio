import { copyFile, cp, mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { writeAtomic } from "./atomic";
import { createRequire } from "node:module";
import { scratchDir } from "../scratch";
import path from "node:path";
import type { CompositionDetail, CompositionVariable } from "@homestudio/contract/api";
import { openComposition } from "@hyperframes/sdk";
import { findScene } from "@homestudio/contract/scenes";
import { SHOT_SEGMENT } from "../experiments";
import { CompositionError, type CompositionFolders, hashOf, r3 } from "./record";
import { levelFrom } from "./level";
import type { Fit } from "./project";
import { freshOldRuntime } from "./continuous";
import { sceneFile, sceneRel, syncHosts } from "./root";
import { levelIn, resum, sceneIn, takenSlots } from "./tree";
import { BROUGHT_IN, linkRefs, REFS } from "../refs";
import { linkOrCopy } from "../links";
import { hyperframesLint, lintWords } from "./check";
import { checkIndex, sceneRootOf } from "./scene-shots";

const require = createRequire(import.meta.url);

/**
 * Authored scenes (CONTEXT.md, "Authored scene"): HyperFrames HTML written for one composition and
 * edited in place, as its scene's own file (`compositions/<slot>.html`), with no producer and no shot.
 * Every write is linted first (an error refuses it and nothing is written) and is one commit, so Undo,
 * Redo, the drawer's change chips and the Script all see it like any other edit. "Make it a recipe"
 * moves one into the store's scenes producer, to be filmed and played by reference.
 */

/** What an agent sends: a templated HyperFrames sub-composition whose root's `data-composition-id` is the scene's slot. */
export interface NewAuthoredScene {
  slot: string;
  html: string;
  seconds: number;
  /** Seconds of the composition: it goes in before the scene playing there (after it, past its middle). The end when left out. */
  at?: number;
  /**
   * How the scene fits a picture that is not its shape (HomeStudio#131): said on its host as `data-fit`, from
   * which the engine writes the transform that makes it true. It is said only where the scene's own size is not
   * the composition's, since where it is there is nothing to fit; a scene that says none plays as it always did,
   * at its own size pinned to the top left.
   */
  fit?: Fit;
}

/** One find-and-replace in a scene's HTML: `find` must be there exactly once. */
export interface SceneEdit {
  find: string;
  replace: string;
}

/** An authored scene's HTML as it's written: in a `<template>`, its root named for its slot; a new one (`seconds`) timed and sized to the composition. */
export async function authoredHtml(slot: string, html: string, seconds: number | null, size: { width: number; height: number }): Promise<string> {
  const text = /<template\b/i.test(html) ? html : `<template id="${slot}">\n${html}\n</template>\n`;
  const root = sceneRootOf(text);
  if (!root) throw new CompositionError(400, `The scene's HTML has no root: put an element with data-composition-id="${slot}" inside its <template>, and register its timeline as window.__timelines["${slot}"].`);
  if (root.id !== slot) throw new CompositionError(400, `The scene's root is "${root.id}", and it plays as "${slot}": its root's data-composition-id, and its window.__timelines key, are the scene's slot.`);
  // An edit is written as it's said: only a new scene is timed and sized (the SDK stamps every element as it writes).
  if (seconds === null) return text;
  const doc = await openComposition(text);
  const el = doc.getRootElements()[0];
  if (!el) return text;
  if (!el.attributes["data-width"]) doc.setAttribute(el.id, "data-width", String(size.width));
  if (!el.attributes["data-height"]) doc.setAttribute(el.id, "data-height", String(size.height));
  doc.setTiming(el.id, { start: 0, duration: r3(seconds) });

  return doc.serialize();
}

/**
 * Lints a scene's HTML as it would play in the composition: a throwaway project holding the
 * composition's own files (linked, its scene files copied: HyperFrames' lint skips a linked one) with
 * this scene in its file, played whole by an `index.html` of its own, so what it names from the
 * project's root (`.hyper/`, `shots/`), by reference (`refs/`) or beside itself is found. Refuses it, with HyperFrames' words,
 * on an error in the scene's own file.
 */
async function linted(io: CompositionFolders, name: string, slot: string, html: string): Promise<void> {
  await freshOldRuntime(io, name);
  const folder = io.folder(name);
  const dir = await realpath(await scratchDir("authored"));
  try {
    for (const entry of await readdir(folder)) {
      if (entry === "index.html" || /^index\..+\.html$/.test(entry) || entry === REFS || entry === ".git") continue;
      if (entry === "compositions") await cp(path.join(folder, entry), path.join(dir, entry), { recursive: true });
      else await linkOrCopy(path.join(folder, entry), path.join(dir, entry));
    }
    await mkdir(path.join(dir, "compositions"), { recursive: true });
    const file = path.join(dir, "compositions", `${slot}.html`);
    await writeFile(file, html);
    const root = sceneRootOf(html)!;
    await copyFile(require.resolve("gsap/dist/gsap.min.js"), path.join(dir, "gsap.min.js"));
    await writeFile(path.join(dir, "index.html"), checkIndex(`compositions/${slot}.html`, root, root.seconds > 0 ? root.seconds : 1));
    // What it names by reference (a producer's shot, the library, ADR 0005) is linked in as a render links it.
    const unlink = await linkRefs(dir, io.refRoots);
    const errors = await hyperframesLint(dir)
      .then((found) => found.filter((f) => f.severity === "error" && !!f.file && path.resolve(dir, f.file) === file))
      .finally(unlink);
    if (errors.length) throw new CompositionError(400, `HyperFrames' lint refused the scene, so nothing was written:\n${lintWords(errors)}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Puts an authored scene into the composition's record and its file, where `at` says (the end when unsaid), and
 * keeps nothing: the caller is in the composition's queue (`io.one`) and records the change (`io.editRead`). It is
 * `addAuthored` without the queue and the commit, so that what else was written in the same queue, a block
 * HyperFrames' `add` installed (HomeStudio#121), is the same change.
 */
export async function placeAuthored(io: CompositionFolders, name: string, scene: NewAuthoredScene, within?: string): Promise<void> {
  const record = await io.writable(name);
  const level = levelIn(record, within, name);
  const { slot } = scene;
  if (!SHOT_SEGMENT.test(slot)) throw new CompositionError(400, `"${slot}" can't name a scene: lowercase letters, digits and single dashes.`);
  if ([...takenSlots(record, await io.around(name)), "captions"].includes(slot)) throw new CompositionError(409, `"${name}" has a scene "${slot}" already, or plays one so named.`);
  if (!(scene.seconds > 0)) throw new CompositionError(400, "An authored scene lasts longer than 0 s.");
  const html = await authoredHtml(slot, scene.html, scene.seconds, await io.ownSize(name));
  await linted(io, name, slot, html);
  const own = await io.ownSize(name);
  // `at` is seconds of the composition: the scenes of this level that play before it, by their middles.
  let from = levelFrom(record, within, name);
  const index = scene.at === undefined ? level.length : level.filter((s) => ((from += s.seconds), from - s.seconds / 2 < scene.at!)).length;
  level.splice(index, 0, { slot, producer: "", shot: "", recipe: null, seconds: r3(scene.seconds), fps: 30, width: own.width, height: own.height, filmedAt: null, marksHash: hashOf([]), authored: true });
  resum(record);
  await io.store.writeText(io.rel(name, sceneFile(slot, undefined)), html);
  await io.writeRecord(name, record);
  // Its fit is the host's to say, and only where the scene's own size, as its file now says it, is not the cut's.
  const root = sceneRootOf(html);
  const fits = !!scene.fit && !!root && (root.width !== own.width || root.height !== own.height);
  await syncHosts(io, name, record, fits ? { [slot]: { "data-fit": scene.fit! } } : {});
}

/** Puts an authored scene into the composition, where `at` says (the end when unsaid). One change. */
export function addAuthored(io: CompositionFolders, name: string, scene: NewAuthoredScene, within?: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    await placeAuthored(io, name, scene, within);
    return io.editRead(name, `Composition: ${name}, authored scene ${scene.slot}`);
  });
}

/** A scene's HTML, as its file holds it, and whether it's an authored scene (the only kind edited by hand). */
export async function readHtml(io: CompositionFolders, name: string, slot: string, p: Pick<typeof path, "relative" | "sep"> = path): Promise<{ slot: string; authored: boolean; file: string; html: string }> {
  const record = await io.record(name);
  const s = findScene(record.shots, slot)?.scene;
  if (!s && !record.source) throw new CompositionError(404, `"${name}" has no scene "${slot}".`);
  const rel = await sceneRel(io, name, slot);
  const html = await io.store.readText(rel);
  if (html === null) throw new CompositionError(404, `"${name}"'s scene "${slot}" has no file.`);
  return { slot, authored: !!s?.authored, file: p.relative(io.dir(name), rel).split(p.sep).join("/"), html };
}

/**
 * An authored scene's file rewritten: what `next` makes of its HTML, linted (an error refuses it and nothing is
 * written), and its length following its root's `data-duration`. It keeps nothing: the caller is in the composition's
 * queue (`io.one`) and records the change (`io.editRead`), as for `placeAuthored`, so that what else is written in the
 * same queue, a component HyperFrames' `add` installed (HomeStudio#122), is the same change.
 */
export async function rewriteHtml(io: CompositionFolders, name: string, slot: string, next: (html: string) => string | Promise<string>): Promise<void> {
  const record = await io.writable(name);
  const s = sceneIn(record, slot, name).scene;
  if (!s.authored) throw new CompositionError(409, `"${slot}" isn't an authored scene: its file is HomeStudio's (its footage and cues), changed through the scene and cue tools.`);
  const rel = await sceneRel(io, name, slot);
  let html = await next((await io.store.readText(rel)) ?? "");
  html = await authoredHtml(slot, html, null, await io.ownSize(name));
  await linted(io, name, slot, html);
  const seconds = sceneRootOf(html)?.seconds ?? 0;
  await io.store.writeText(rel, html);
  if (seconds > 0 && seconds !== s.seconds) {
    s.seconds = r3(seconds);
    resum(record);
    await io.writeRecord(name, record);
    await syncHosts(io, name, record);
  }
}

/**
 * An authored scene's HTML changed: written whole (`html`) or by find-and-replace (`edits`, each found
 * once), linted, and committed as one change. Its length follows its root's `data-duration`.
 */
export function editHtml(io: CompositionFolders, name: string, slot: string, change: { html?: string; edits?: SceneEdit[] }): Promise<CompositionDetail> {
  return io.one(name, async () => {
    await rewriteHtml(io, name, slot, (current) => {
      if ((change.html === undefined) === (change.edits === undefined)) throw new CompositionError(400, "Say the scene's new HTML whole (`html`) or its find-and-replace edits (`edits`), not both.");
      let html = change.html ?? current;
      for (const e of change.edits ?? []) {
        const found = html.split(e.find).length - 1;
        if (found !== 1) throw new CompositionError(400, found === 0 ? `Nothing in ${slot}'s HTML reads ${JSON.stringify(e.find.slice(0, 120))}: read_scene_html for it as it is.` : `${JSON.stringify(e.find.slice(0, 120))} is in ${slot}'s HTML ${found} times: say more of it, so it's found once.`);
        html = html.replace(e.find, () => e.replace);
      }
      return html;
    });
    return io.editRead(name, `Composition: ${name}, ${slot}'s HTML edited`);
  });
}

/** A scene recipe's parameter for one of the scene's variables: kept a variable, its default the scene's. */
function parameterOf(v: CompositionVariable): Record<string, unknown> {
  const type = v.type === "number" ? { kind: "number", ...(v.min !== undefined ? { min: v.min } : {}), ...(v.max !== undefined ? { max: v.max } : {}) } : v.type === "boolean" ? { kind: "boolean" } : v.type === "color" ? { kind: "colour" } : v.type === "enum" ? { kind: "choice", options: (v.options ?? []).map((o) => ({ id: o.value, title: o.label })) } : { kind: "text" };
  return { name: v.id, title: v.label, type, default: v.default, role: "variable" };
}

/**
 * Writes an authored scene as a recipe of the scenes producer (`recipes/<recipe>/`, beside its
 * producer.mjs in the store): its HTML as the recipe's scene.html, the slot's name made `{{id}}` so
 * each film names its scene apart, its variables the recipe's `variable` parameters, its length the
 * recipe's own. Committed in the store. The composition isn't changed: the caller films the recipe
 * and puts it in the scene's place.
 */
export async function writeRecipe(io: CompositionFolders, name: string, slot: string, producerFolder: string, recipe: string): Promise<{ seconds: number }> {
  if (!SHOT_SEGMENT.test(recipe)) throw new CompositionError(400, `"${recipe}" can't name a recipe: lowercase letters, digits and single dashes.`);
  const record = await io.record(name);
  const s = sceneIn(record, slot, name).scene;
  if (!s.authored) throw new CompositionError(409, `"${slot}" isn't an authored scene: only one is made a recipe.`);
  const folder = path.join(producerFolder, "recipes", recipe);
  if ((await readdir(folder).catch(() => null)) !== null) throw new CompositionError(409, `The scenes producer has a recipe "${recipe}" already.`);
  const html = (await io.store.readText(await sceneRel(io, name, slot))) ?? "";
  const doc = await openComposition(html);
  const variables = doc.getVariableDeclarations() as CompositionVariable[];
  // The recipe's producer declares its variables on the scene's <html> as it films; the root's own go.
  const root = doc.getRootElements()[0];
  if (root) {
    doc.setAttribute(root.id, "data-composition-variables", null);
    doc.setAttribute(root.id, "data-duration", "{{seconds}}");
    if (record.source || record.adopted) doc.setAttribute(root.id, BROUGHT_IN, "true");
  }
  const own = new RegExp(`(?<![\\w-])${slot.replace(/-/g, "\\-")}(?![\\w])`, "g");
  const template = doc.serialize().replace(/\sdata-hf-id="[^"]*"/g, "").replace(own, "{{id}}");
  const page = /<html\b/i.test(template) ? template : `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="utf-8" />\n  </head>\n  <body>\n${template}\n  </body>\n</html>\n`;
  const own_size = await io.ownSize(name);
  const spec = {
    about: `Made from ${name}'s authored scene ${slot}.`,
    seconds: s.seconds,
    width: own_size.width,
    height: own_size.height,
    parameters: [...variables.map(parameterOf), { name: "seconds", title: "Length", about: "How long the scene plays.", type: { kind: "number", min: 0.5, max: 120, unit: "s" }, default: s.seconds }],
  };
  await mkdir(folder, { recursive: true });
  await writeAtomic(path.join(folder, "scene.html"), page);
  await writeAtomic(path.join(folder, "recipe.json"), `${JSON.stringify(spec, null, 2)}\n`);
  return { seconds: s.seconds };
}

/**
 * An authored scene made a scene of a recipe's case before it's filmed: its record names the scenes
 * producer, the recipe and the case, and its file plays as it was until the film lands and is put in
 * its place (`putScene`). One change.
 */
export function toCaseScene(io: CompositionFolders, name: string, slot: string, scene: { producer: string; recipe: string; case: { experiment: string; case: string } }): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const s = sceneIn(record, slot, name).scene;
    if (!s.authored) throw new CompositionError(409, `"${slot}" isn't an authored scene.`);
    delete s.authored;
    s.producer = scene.producer;
    s.recipe = scene.recipe;
    s.case = scene.case;
    await io.writeRecord(name, record);
    return io.editRead(name, `Composition: ${name}, ${slot} made recipe ${scene.recipe} of ${scene.producer}, to film`);
  });
}
