import { runHyperframes } from "./hyperframes-cli";
import { existsSync } from "node:fs";
import { readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { CompositionShot } from "@homestudio/contract/api";
import type { CatalogItem } from "@homestudio/contract/catalog";
import { Catalog, CatalogUnavailable, searchCatalog } from "./catalog";
import { CompositionError, type Compositions } from "./compositions/compositions";
import { sceneRootOf } from "./compositions/scene-shots";
import { componentApplied, madeFromBlock } from "./compositions/root";
import { appliedAlready, isOverlay, mergeSnippet, mountSubcomposition, playingAt, shapeOf, type Playing } from "./hyperframes-apply";
import { r3 } from "./compositions/record";
import * as z from "zod/v4";
import type { ToolDeclaration } from "./operations";

/**
 * Installing one of HyperFrames' registry items into a composition (HomeStudio#120): `hyperframes add <name>`
 * run in the composition's folder, as an operation of the engine, so the owner can do what only Claude could.
 * A block lands in `compositions/<name>.html`, a component in `compositions/components/<name>.html` (where the
 * folder's `hyperframes.json` says, once `add` has written one), and everything it wrote is kept as one change of
 * the composition: the same change path `editSceneHtml` and the other writes go through, so Undo takes the files
 * back and Redo brings them again. Nothing is put on the timeline unless a second is asked for (see below).
 *
 * - **The catalog says first.** A name HyperFrames' catalog (HomeStudio#119) does not have is refused before the CLI
 *   runs. It matters: `add` also takes a tag, and a tag installs every block that carries it.
 * - **Never over a file that is there.** A scene of the composition is `compositions/<slot>.html`, so a block named
 *   as a scene would land on it. `add` itself keeps a file it did not write, and says it succeeded; the engine refuses
 *   instead, so the owner is told rather than left with an install that did nothing.
 * - **The CLI is the pinned one** (`HYPERFRAMES_CLI`), and never touches the clipboard.
 * - **A block on the cut is one more step of the same call** (HomeStudio#121). A block is a sub-composition with its
 *   own size, length and timeline, and so is a scene, so with `at` (seconds of the composition) the file the install
 *   wrote becomes a scene at that second, through the step `POST /authored` is made of (`placeAuthored`), inside the
 *   same queue and the same change: Undo takes the files and the scene back together, never the files alone and a
 *   scene without a file. The engine has no word for an intro, an outro or a transition, only the second: 0 is before
 *   the first scene, a second past the end is after the last, and between two scenes is where a transition goes.
 *   Without `at`, the block is installed and nothing is put on the cut, as before.
 * - **The scene's slot is the block's name.** The install already refuses a file at `compositions/<name>.html`, which
 *   is a scene's file, so a slot taken by a scene of this level is a 409 before the CLI runs; a slot taken inside a
 *   scene that holds scenes, or reserved, is found by the placement, which takes the install back. A block that
 *   fails to be placed (the lint refuses it, its name cannot name a scene) leaves the folder as it was.
 * - **A block's page becomes a scene's template.** The registry ships a block as a whole page, and a scene is a
 *   `<template>` (`asTemplate`), the scene's file replacing the one the CLI wrote.
 * - **A block that does not say it is its own name is renamed to it.** HyperFrames' registry has blocks whose root is
 *   `main` (every transition showcase) or another name than the block's; a scene plays as its slot, so the quoted
 *   id, which is where a root names itself, in its attribute, its selectors and its timeline's key, becomes the slot.
 * - **A component is applied to a scene** (HomeStudio#122), by `POST /api/compositions/:name/scenes/:slot/hyperframes/items`
 *   (`applyComponent`), in the same queue and the same change as the install it may need: see `hyperframes-apply.ts`
 *   for what the registry's components are, where each goes in the scene and how it is known to be there already.
 * - **A block of another size is fitted to the cut.** The registry's blocks are 1920x1080 almost to a one and six of
 *   the owner's cuts are 1080x1920, where a block would play at its own size pinned to the top left and everything
 *   past the top of the picture would be lost. So a block whose size is not the composition's own is placed saying
 *   `data-fit="whole"` on its host (HomeStudio#131): shown entire, centred, the picture black above and below it,
 *   which loses nothing of it, where `fill` would crop a title card's words away. A block of the composition's own
 *   size says nothing, and plays as it did.
 * - **A block the registry tags `overlay` or `lower-third` goes over the scene playing, not beside it** (HomeStudio#140).
 *   32 of the 210 blocks are layers (a follow badge, a lower third, a snowfall) and putting one on the cut as a scene
 *   gave a nine-second scene of a follow badge on black. Dropped at a second (`at`), such a block is mounted in the scene
 *   playing at that second, as a host that begins at the offset into the scene where it was dropped, plays the block's own
 *   length, or what is left of the scene if less, and says no `data-fit`: an overlay covers, it is not fitted. The same
 *   drop takes `alone: true`, "put it on its own", which is the scene of the paragraph above, unchanged; nothing asks
 *   first. The tag is the author's word and may change (see `isOverlay`). An untagged block, a tagged one with no `at`,
 *   and a component are exactly as before. Where no scene plays at the second (an empty cut, a second at or past the end)
 *   there is nothing to go over and the block is put on its own, as the drop of any block there always was.
 * - **The mount is a host beside the scene's own, and not inside it** (HomeStudio#144). #140 wrote it into the scene's
 *   own file, which reached an authored scene and refused footage with a 409 — and footage is what "put a follow badge on
 *   my video" means, so the thing the work was for was the thing it could not do. A footage scene's file is written again
 *   whole from the record on every refilm, re-record and cue change, so a host in one does not last; one level up, in the
 *   file that holds that scene's own host, it does. `compositions/root.ts` (`mountOverlay`, `syncOverlays`) owns it and
 *   says how an overlay moves with its scene, is squeezed by a trim and goes when the scene goes. Footage and authored are
 *   now the same path and the 409 is gone. The mount does not touch the scene's `data-block`, which says the scene was
 *   made from a block: this one was not.
 * - **A scene says what it is made of** (HomeStudio#123): the block it was made from goes on its own root as
 *   `data-block="<name>"` as it is placed, and each component applied to it is added to `data-components` on the
 *   same root, in the order they were applied. Both are read back on the composition's detail; a scene no block
 *   made and no component touched says neither and is unchanged. `compositions/root.ts` says why the scene's root
 *   and not its host, and why no version.
 */

const ADD_TIMEOUT_MS = 2 * 60_000;

/** HyperFrames' `add` could not be run or did not install what was asked. The engine answers 502. */
export class InstallFailed extends Error {}

/** What `add` wrote, as paths in the composition's folder. */
export interface Installed {
  written: string[];
  /** Files it left alone because they were there already and not its own. */
  preserved: string[];
}

/** Runs `add` for one item in a composition's folder. Tests hand `registerHyperframesItems` another, so none of them reaches the network. */
export type AddItem = (folder: string, name: string) => Promise<Installed>;

/** The CLI's `--json` answer as what it wrote. It prints other lines before it, and on a refusal `ok: false` with the registry's whole list, which is cut off. */
export function parseAdd(stdout: string, folder: string): Installed {
  const from = stdout.indexOf("{");
  const to = stdout.lastIndexOf("}");
  let raw: { ok?: unknown; error?: unknown; written?: unknown; preserved?: unknown };
  try {
    raw = JSON.parse(stdout.slice(from, to + 1));
  } catch {
    throw new InstallFailed("HyperFrames' add did not answer with JSON.");
  }
  if (raw.ok !== true) {
    const said = typeof raw.error === "string" ? raw.error.split(/\s+Available:/)[0]! : "it did not say why";
    throw new InstallFailed(`HyperFrames' add did not install it: ${said}`);
  }
  const inFolder = (list: unknown) => (Array.isArray(list) ? list.filter((p): p is string => typeof p === "string").map((p) => (path.isAbsolute(p) ? path.relative(folder, p) : p).split(path.sep).join("/")) : []);
  return { written: inFolder(raw.written), preserved: inFolder(raw.preserved) };
}

/** The real install: the pinned CLI, in the composition's folder. */
export const addWithCli: AddItem = async (folder, name) => {
  // The CLI reports the folder it ran in by its real path; the folder may be given by a link to it.
  const real = await realpath(folder).catch(() => folder);
  return new Promise((resolve, reject) => {
    runHyperframes(["add", name, "--no-clipboard", "--json"], { cwd: folder, timeout: ADD_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      // A refusal exits 1 with its reason on stdout as JSON, so read the answer before the exit.
      try {
        return resolve(parseAdd(stdout, real));
      } catch (parsed) {
        if (error) return reject(new InstallFailed(`HyperFrames' add could not be run: ${stderr.trim().split("\n").pop() || error.message}`));
        reject(parsed);
      }
    });
  });
};

/**
 * Where the item's file goes in the folder: the paths `hyperframes.json` names when the folder has one (the first
 * `add` writes it), the CLI's own defaults until then.
 */
export async function targetOf(folder: string, item: Pick<CatalogItem, "name" | "type">): Promise<string> {
  let paths: { blocks?: unknown; components?: unknown } = {};
  try {
    paths = (JSON.parse(await readFile(path.join(folder, "hyperframes.json"), "utf8")) as { paths?: typeof paths }).paths ?? {};
  } catch {
    // none, or not readable as JSON: the defaults stand
  }
  const dir = item.type === "block" ? paths.blocks : paths.components;
  const fallback = item.type === "block" ? "compositions" : "compositions/components";
  return path.posix.join(typeof dir === "string" && dir ? dir : fallback, `${item.name}.html`);
}

/**
 * Where the item's file actually is, which is not always where `targetOf` would put it: `add` writes most items
 * flat, as `<dir>/<name>.html`, and some in a folder of their own, as `<dir>/<name>/<name>.html` — eight blocks
 * among them (`orbit-card`, `glass-shard-title` and the rest) and a few components. Reading the flat path for one
 * of those answered the empty string, which `shapeOf` then took for a file holding only a comment (HomeStudio#142).
 * Null when neither is there, which is what the install's "already there" check asks.
 */
export async function placedAt(folder: string, item: Pick<CatalogItem, "name" | "type">): Promise<string | null> {
  const flat = await targetOf(folder, item);
  if (existsSync(path.join(folder, flat))) return flat;
  const nested = path.posix.join(path.posix.dirname(flat), item.name, `${item.name}.html`);
  return existsSync(path.join(folder, nested)) ? nested : null;
}

/**
 * Runs `add` for one item in the folder and says how to take it back: the change is only kept when the caller goes on
 * to the end, so a caller that cannot (the item cannot be placed, or applied) puts what `add` wrote away again, the
 * files it made and its own record as it was.
 */
async function installItem(add: AddItem, folder: string, item: Pick<CatalogItem, "name" | "type">): Promise<{ installed: Installed; takeBack: () => Promise<void> }> {
  const before = new Map<string, string | null>();
  for (const file of PROJECT_FILES) before.set(file, await readFile(path.join(folder, file), "utf8").catch(() => null));
  const installed = await add(folder, item.name);
  const takeBack = async () => {
    for (const rel of installed.written) if (!before.has(rel)) await rm(path.join(folder, rel), { force: true });
    for (const [file, text] of before) text === null ? await rm(path.join(folder, file), { force: true }) : await writeFile(path.join(folder, file), text);
  };
  if (!installed.written.length) throw new InstallFailed(`HyperFrames' add wrote nothing for the ${item.type} "${item.name}".`);
  return { installed, takeBack };
}

/** What an install answers: the item, the files it wrote (in the composition's folder), the scene it became when a second was asked for, and the composition as it reads after. */
export interface InstallResponse<C = unknown> {
  item: { name: string; type: CatalogItem["type"] };
  files: string[];
  scene?: { slot: string; at: number; seconds: number };
  /**
   * An overlay mounted over a scene instead (HomeStudio#140): the host it was mounted as (`slot`, a clip of
   * the cut in its own right since #144 gave it a file and a host of its own), the scene it is **over**, the
   * second of that scene the block begins at, and how long it plays. Both names are answered because the
   * studio says this in the owner's words — "the follow badge over gp-intro, 5 s in, for 9 s" — and neither
   * name alone is that sentence.
   */
  mounted?: { slot: string; over: string; start: number; seconds: number };
  composition: C;
}

/** The files `add` keeps its own record in: it changes them when it installs, so a placement that fails puts them back as they were. */
const PROJECT_FILES = ["hyperframes.json", "hyperframes.lock.json"];

/** One start tag, attributes read the way HTML does: a quoted value may hold `>` (a declaration's JSON does). */
const START_TAG = /<[a-zA-Z][\w-]*(?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*\s*\/?>/g;
const VARIABLES = "data-composition-variables";

/** An attribute of a start tag as the page wrote it: its value undecoded and the quote it was in. */
function attributeOf(tag: string, name: string): { raw: string; quote: string } | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  if (!m) return null;
  return m[1] !== undefined ? { raw: m[1], quote: '"' } : m[2] !== undefined ? { raw: m[2], quote: "'" } : { raw: m[3]!, quote: '"' };
}

const decoded = (raw: string) => raw.replace(/&quot;/g, '"').replace(/&#0*39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const encoded = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** The variables a page's declarations carry, as the entries of `data-composition-variables` on `<html>` and on the scene's root, the root's entry winning where both give an id (the SDK's reading of a page). */
function mergedVariables(onRoot: string, onPage: string): string | null {
  try {
    const own = JSON.parse(decoded(onRoot)) as { id?: unknown }[];
    const page = JSON.parse(decoded(onPage)) as { id?: unknown }[];
    if (!Array.isArray(own) || !Array.isArray(page)) return null;
    const ids = new Set(own.map((v) => v?.id));
    return JSON.stringify([...own, ...page.filter((v) => !ids.has(v?.id))]);
  } catch {
    return null;
  }
}

/**
 * A block's file as a scene's: HyperFrames' registry ships a block as a whole page, and a scene is a `<template>` (the
 * form the SDK reads a root from: a page wrapped as it stands has no root in its eyes). The head's styles, links and
 * scripts go in the template ahead of the body's own content, as an authored scene holds its own, and what only a
 * page has (doctype, meta, title) is dropped. A file that is a template already, or a fragment, is left as it is.
 *
 * The one thing of the page that is kept is what it declares: HyperFrames puts a composition's variables
 * (`data-composition-variables`) on `<html>` (47 of the registry's 63 blocks that declare any), and the SDK reads a
 * template's declarations from its root alone, so they are carried onto the root (HomeStudio#143). A root that
 * declares already keeps its own entries, and takes from the page only the ids it does not give.
 */
export function asTemplate(html: string, slot: string): string {
  if (/<template\b/i.test(html)) return html;
  const body = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(html);
  if (!body) return html;
  const head = /<head\b[^>]*>([\s\S]*?)<\/head\s*>/i.exec(html)?.[1] ?? "";
  const kept = head.match(/<style\b[\s\S]*?<\/style\s*>|<script\b[\s\S]*?<\/script\s*>|<link\b[^>]*>/gi) ?? [];
  const content = carryDeclaration(html, body[1]!.trim());
  return `<template id="${slot}">\n${[...kept, content].join("\n")}\n</template>\n`;
}

/** The page's declaration of variables, put on the root of the content: where the root declares too, merged with its own winning. */
function carryDeclaration(page: string, content: string): string {
  const pageTag = [...page.replace(/<!--[\s\S]*?-->/g, "").matchAll(START_TAG)].find((m) => /^<html\b/i.test(m[0]))?.[0];
  const declared = pageTag && attributeOf(pageTag, VARIABLES);
  if (!declared) return content;
  const root = [...content.matchAll(START_TAG)].find((m) => attributeOf(m[0], "data-composition-id"));
  if (!root) return content;
  const own = attributeOf(root[0], VARIABLES);
  let tag: string;
  if (!own) tag = root[0].replace(/\s*(\/?>)$/, ` ${VARIABLES}=${declared.quote}${declared.raw}${declared.quote}$1`);
  else {
    const merged = mergedVariables(own.raw, declared.raw);
    if (!merged) return content;
    tag = root[0].replace(new RegExp(`(\\s${VARIABLES}\\s*=\\s*)(?:"[^"]*"|'[^']*'|[^\\s>]+)`, "i"), (_, lead: string) => `${lead}"${encoded(merged)}"`);
  }
  return content.slice(0, root.index) + tag + content.slice(root.index! + root[0].length);
}

/** A block's HTML with its root renamed to the slot it plays as, wherever the root's id is quoted: its attribute, its selectors, its timeline's key. */
export function rootNamed(html: string, from: string, slot: string): string {
  if (from === slot) return html;
  return html.replace(new RegExp(`(["'])${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\1`, "g"), (_, quote: string) => `${quote}${slot}${quote}`);
}

/**
 * `POST /api/compositions/:name/hyperframes/items` with `{ name, at?, alone? }`: installs that block or component, as one change;
 * with `at` a block is also put on the cut as a scene at that second (HomeStudio#121), in the same change; one the registry
 * tags `overlay` or `lower-third` is instead mounted over the scene playing at that second (HomeStudio#140) and answers
 * `mounted` in place of `scene`, unless `alone` puts it on its own.
 * Under `/hyperframes/` as the catalog read is (`GET /api/hyperframes/catalog`), since `catalog` is a producer's
 * and `module` is a producer module's. 201 with the install; 404 for a composition or an item that is not there, 409
 * for a file or a scene in the way or a composition HomeStudio does not edit, 502 when HyperFrames can't be asked or fails.
 */
export function registerHyperframesItems(app: FastifyInstance, compositions: Compositions, catalog: Catalog, add: AddItem = addWithCli): void {
  const body = {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    // Lowercase words and dashes, never a leading dash: what the registry names things, and never an option for the CLI.
    properties: {
      name: { type: "string", pattern: "^[a-z0-9][a-z0-9-]*$", maxLength: 100 },
      // Seconds of the composition: with it a block is put on the cut there, before the scene playing at that second.
      at: { type: "number", minimum: 0 },
      // A block tagged as an overlay is mounted over the scene playing at `at`; `alone` puts it on its own, as a scene (HomeStudio#140).
      alone: { type: "boolean" },
    },
  } as const;
  const refuse = (reply: FastifyReply, error: unknown) => {
    if (error instanceof CatalogUnavailable) return reply.code(502).send({ error: "catalog_unavailable", message: error.message });
    if (error instanceof InstallFailed) return reply.code(502).send({ error: "install_failed", message: error.message });
    if (error instanceof CompositionError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message });
    throw error;
  };

  /** The registry's own item of that name, as the engine's catalog has it: a name it does not have is a 404 with its closest names, before anything runs. */
  const itemOf = async (name: string, composition: string): Promise<CatalogItem> => {
    const items = await catalog.all();
    const item = items.find((i) => i.name === name);
    if (item) return item;
    const near = searchCatalog(items, { q: name.replace(/-/g, " ") })
      .slice(0, 3)
      .map((i) => i.name);
    throw new CompositionError(404, `HyperFrames' registry has no block or component "${name}", so nothing was installed into "${composition}".${near.length ? ` Close names: ${near.join(", ")}.` : ""}`);
  };

  /**
   * A tagged block mounted over the scene playing (HomeStudio#140), inside the install's one change: the block is
   * installed where it is not in the folder (a block mounted over a second scene is not installed again, as a
   * component is not), its page made the template the SDK reads, and a host for it written into the scene's root that
   * begins at the second of the scene the drop was at and plays the block's own length, less if the scene ends first.
   * The scene is looked at before anything is installed, so a refusal leaves the folder as it was.
   */
  const mountOver = async (composition: string, item: CatalogItem, at: number, over: Playing, shots: readonly CompositionShot[], folder: string, mount: Parameters<Parameters<Compositions["writeInFolder"]>[2]>[3]) => {
    // A scene of the composition is `compositions/<slot>.html`, so a file of the block's name that is a scene's is not the block's page.
    const taken = (level: readonly CompositionShot[]): boolean => level.some((s) => s.slot === item.name || (!!s.scenes && taken(s.scenes)));
    const there = await placedAt(folder, item);
    if (there && taken(shots)) {
      throw new CompositionError(409, `"${composition}" has a scene "${item.name}" already, which is that file: the block was not mounted over "${over.slot}" and nothing was installed.`);
    }
    const { installed, takeBack: takeInstallBack } = there ? { installed: null, takeBack: async () => {} } : await installItem(add, folder, item);
    const target = (await placedAt(folder, item)) ?? (await targetOf(folder, item));
    const html = await readFile(path.join(folder, target), "utf8").catch(() => "");
    // A page installed earlier and left as the CLI wrote it is put back as it was if the mount fails.
    const takeBack = async () => {
      await takeInstallBack();
      if (there) await writeFile(path.join(folder, target), html);
    };
    try {
      const root = sceneRootOf(html);
      if (!root) throw new CompositionError(400, `The block "${item.name}" has no root (an element with data-composition-id), so it was not mounted and nothing was installed.`);
      const length = root.seconds > 0 ? root.seconds : (item.duration ?? 0);
      if (!(length > 0)) throw new CompositionError(400, `The block "${item.name}" does not say how long it lasts, so it was not mounted and nothing was installed.`);
      // The host begins where the drop was, inside the scene; `syncOverlays` cuts its length to what the scene allows.
      const start = Math.min(Math.max(0, r3(at - over.start)), r3(over.seconds));
      if (!(r3(over.seconds - start) > 0)) throw new CompositionError(400, `Nothing of "${over.slot}" is left at ${at} s for the block to play in, so it was not mounted and nothing was installed.`);
      // The overlay's own file, the page made the template the SDK reads and its root named as the host is, the way a scene's is.
      const mounted = await mount(over.slot, { block: item.name, at: start, seconds: length, file: (id) => asTemplate(rootNamed(html, root.id, id), id) });
      return { installed: installed ?? { written: [], preserved: [] }, scene: undefined, mounted };
    } catch (error) {
      await takeBack();
      throw error;
    }
  };

  app.post<{ Params: { name: string }; Body: { name: string; at?: number; alone?: boolean } }>("/api/compositions/:name/hyperframes/items", { schema: { body }, config: { tool: ITEM_TOOLS.add } }, async (req, reply) => {
    const { name: composition } = req.params;
    try {
      const item = await itemOf(req.body.name, composition);
      const kind = item.type;
      const { at } = req.body;
      if (at !== undefined && kind !== "block") {
        throw new CompositionError(400, `"${item.name}" is a ${kind}, which is applied to a scene and not put on the cut at a second, so nothing was installed into "${composition}".`);
      }
      // A tagged block dropped at a second goes over the scene playing there, unless the owner said "on its own" (HomeStudio#140).
      const shots = at !== undefined && !req.body.alone && isOverlay(item) ? (await compositions.read(composition)).shotsInOrder : [];
      const over = at !== undefined && shots.length ? playingAt(shots, at) : null;
      const label = at === undefined ? `added ${kind} ${item.name}` : over ? `mounted block ${item.name} over ${over.slot} at ${at} s` : `added block ${item.name} at ${at} s`;
      const { result, composition: detail } = await compositions.writeInFolder(composition, label, async (folder, place, _edit, mount) => {
        if (over) return mountOver(composition, item, at!, over, shots, folder, mount);
        const already = await placedAt(folder, item);
        if (already) {
          throw new CompositionError(409, `"${composition}" has ${already} already, a scene of that name or the ${kind} installed before: nothing was installed over it.`);
        }
        const { installed, takeBack } = await installItem(add, folder, item);
        if (at === undefined) return { installed, scene: undefined, mounted: undefined };
        try {
          // Where it landed, which is not always where it would have gone: eight blocks are written in a folder
          // of their own, and reading the flat path for one of those answered nothing and lost it (HomeStudio#142).
          const target = (await placedAt(folder, item)) ?? (await targetOf(folder, item));
          const html = await readFile(path.join(folder, target), "utf8").catch(() => "");
          const root = sceneRootOf(html);
          if (!root) throw new CompositionError(400, `The block "${item.name}" has no root (an element with data-composition-id), so it was not put on the cut and nothing was installed.`);
          const seconds = root.seconds > 0 ? root.seconds : (item.duration ?? 0);
          if (!(seconds > 0)) throw new CompositionError(400, `The block "${item.name}" does not say how long it lasts, so it was not put on the cut and nothing was installed.`);
          // A block is shown whole where its size is not the cut's, which loses nothing of it; the placement says
          // the fit on its host only in that case, and the engine makes it true from the block's own root.
          await place({ slot: item.name, html: madeFromBlock(asTemplate(rootNamed(html, root.id, item.name), item.name), item.name), seconds, at, fit: "whole" });
          return { installed, scene: { slot: item.name, at, seconds }, mounted: undefined };
        } catch (error) {
          // The change is not kept, so what `add` wrote goes: the files it made, and its own record as it was.
          await takeBack();
          throw error;
        }
      });
      const response: InstallResponse = { item: { name: item.name, type: kind }, files: result.installed.written, ...(result.scene ? { scene: result.scene } : {}), ...(result.mounted ? { mounted: result.mounted } : {}), composition: detail };
      return reply.code(201).send(response);
    } catch (error) {
      return refuse(reply, error);
    }
  });

  /**
   * `POST /api/compositions/:name/scenes/:slot/hyperframes/items` with `{ name }`: applies that component to the scene,
   * installing it first when it is not in the composition's folder (HomeStudio#122). One change, the install and the
   * scene's rewrite together, so Undo takes both back and Redo brings both again; a component already installed
   * for another scene is applied without a second install, and Undo then takes only the application.
   * It is the route of the install with the scene named, since a component is applied to a scene as a block is put on
   * the cut, and under `/hyperframes/` for the reason the install is. 201 with the item, whether it was installed,
   * how it was put in the scene, the wiring its own comments leave for the one who animates it, how many of its notes were written (`wired`) and whether it brought no markup (`bare`); 400 for a block
   * (which is put on the cut with `at`) or a component that is a page; 404 for a scene or item that is not there; 409
   * for a scene HomeStudio writes (a shot's) or a component that is in the scene already.
   */
  app.post<{ Params: { name: string; slot: string }; Body: { name: string } }>("/api/compositions/:name/scenes/:slot/hyperframes/items", { schema: { body: { ...body, properties: { name: body.properties.name } } }, config: { tool: ITEM_TOOLS.apply } }, async (req, reply) => {
    const { name: composition, slot } = req.params;
    try {
      const item = await itemOf(req.body.name, composition);
      if (item.type !== "component") {
        throw new CompositionError(400, `"${item.name}" is a block, which is put on the cut as a scene (with \`at\`) and not applied to one, so nothing was installed into "${composition}".`);
      }
      const label = `applied component ${item.name} to ${slot}`;
      const { result, composition: detail } = await compositions.writeInFolder(composition, label, async (folder, _place, edit) => {
        // The scene first: one that is not there, or that HomeStudio writes, is refused before anything is installed.
        const scene = await compositions.sceneHtml(composition, slot);
        if (!scene.authored) throw new CompositionError(409, `"${slot}" isn't an authored scene: its file is HomeStudio's (its footage and cues), so nothing was applied to it or installed.`);
        const before = await placedAt(folder, item);
        const { installed, takeBack } = before ? { installed: null, takeBack: async () => {} } : await installItem(add, folder, item);
        try {
          // After the install, where it landed: `add` writes some items in a folder of their own.
          const target = (await placedAt(folder, item)) ?? (await targetOf(folder, item));
          const file = await readFile(path.join(folder, target), "utf8").catch(() => "");
          const shape = shapeOf(file);
          if (shape.kind === "page") {
            throw new CompositionError(400, `The component "${item.name}" is a whole page with its own helpers and no template, which is read and rebuilt, not merged into a scene, so nothing was applied.`);
          }
          if (shape.kind === "snippet" && !shape.markup && !shape.styles.length && !shape.scripts.length) {
            throw new CompositionError(400, `The component "${item.name}" has nothing to merge: it is only a comment on how to build it, so nothing was applied.`);
          }
          const found = appliedAlready(scene.html, { name: item.name, shape });
          if (found) throw new CompositionError(409, `"${slot}" has the component "${item.name}" already: it holds ${found}, so it was not applied a second time and nothing was changed.`);
          const seconds = sceneRootOf(scene.html)?.seconds ?? 0;
          let how: "merged" | "mounted" = "merged";
          await edit(slot, (html) => {
            const next = shape.kind === "snippet" ? mergeSnippet(html, shape) : shape.kind === "sub-composition" ? ((how = "mounted"), mountSubcomposition(html, shape.id, target, seconds > 0 ? seconds : 1, !!item.tags?.includes("background"))) : null;
            if (!next) throw new CompositionError(400, `"${slot}" has no root (an element with data-composition-id) to put the component in, so nothing was applied.`);
            // The scene says the component is applied to it, beside the markup the application merged (HomeStudio#123).
            return componentApplied(next, item.name);
          });
          // What the snippet's notes came to: how many were written into the scene (`wired`), which are handed back (`wiring`),
          // and whether it brought no element of its own (`bare`), which the studio reads as three states (HomeStudio#139).
          return { installed, how, wiring: shape.kind === "snippet" ? shape.wiring : [], wired: shape.kind === "snippet" ? shape.calls.length : 0, bare: shape.kind === "snippet" && !shape.markup, places: shape.kind === "snippet" ? shape.places : [] };
        } catch (error) {
          await takeBack();
          throw error;
        }
      });
      return reply.code(201).send({ item: { name: item.name, type: item.type }, installed: !!result.installed, files: result.installed?.written ?? [], scene: { slot, how: result.how }, wiring: result.wiring, wired: result.wired, bare: result.bare, places: result.places, composition: detail });
    } catch (error) {
      return refuse(reply, error);
    }
  });

}

/** 352: the studio's registry picker, as tools. The item's name and the composition's both go by `name` on the route, so the tool calls the item `item`. */
const ITEM_TOOLS = {
  add: {
    name: "add_block", set: "scenes",
    title: "Put a registry block on the cut",
    description: "Installs a HyperFrames registry block (`item`, a name from the studio's registry list) into the composition and puts it on the cut as a scene at `at` seconds (its end when left out); `alone` puts it on a track of its own. Answers the item, what was installed and how it was put in. One change Undo takes back.",
    openWorld: true,
    input: {
      name: z.string().describe("A composition's name."),
      item: z.string().describe("The registry block's name."),
      at: z.number().min(0).optional().describe("Where it starts on the cut, in seconds."),
      alone: z.boolean().optional().describe("On a track of its own."),
    },
    request: (args) => ({ params: { name: args.name }, body: { name: args.item, ...(args.at !== undefined ? { at: args.at } : {}), ...(args.alone !== undefined ? { alone: args.alone } : {}) } }),
  },
  apply: {
    name: "apply_component", set: "scenes",
    title: "Apply a registry component to a scene",
    description: "Installs a HyperFrames registry component (`item`) into the composition and applies it to the scene `slot` (an authored scene HomeStudio doesn't write), leaving its wiring notes for whoever animates it. Answers the item and how it was put in. One change Undo takes back.",
    openWorld: true,
    input: { name: z.string().describe("A composition's name."), slot: z.string().describe("The scene's slot."), item: z.string().describe("The registry component's name.") },
    request: (args) => ({ params: { name: args.name, slot: args.slot }, body: { name: args.item } }),
  },
} satisfies Record<string, ToolDeclaration>;
