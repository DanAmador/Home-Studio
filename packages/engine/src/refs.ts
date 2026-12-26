import { linkOrCopy, sameFileOrLink } from "./links";
import { appendFile, copyFile, lstat, stat, mkdir, readdir, readFile, realpath, rm, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import { MADE } from "./store";

/**
 * References (ADR 0005): a composition's files name what they use where it's kept, by a path under `refs/`
 * that means the same from any composition's folder:
 * - `refs/shots/<producer>/<shot>/…`: a file of a producer's shot, in its shots folder;
 * - `refs/library/…`: a file in the store's `library/`;
 * - `refs/composition/<name>/…`: a file in another composition's folder.
 * The engine resolves them for the player (the files route) and links them into the folder only for the
 * length of a render or a check (`linkRefs`), because HyperFrames reads files from the project folder.
 */

/** The places a reference may point. Each reference is held inside its own root. */
export interface RefRoots {
  /** A producer's shots folder, or null for a producer there isn't. */
  shots(producer: string): string | null;
  /** The store's library folder (it may not exist yet). */
  library(): string;
  /** A composition's folder, or null for a name that isn't one composition's. */
  composition(name: string): string | null;
  /** The original of a library recording pointed at where it is (`<folder>/<file>`), or null for one held in the library or gone. */
  linked?(recording: string): Promise<string | null>;
}

export const REFS = "refs";

/** A path to one shot's file: `refs/shots/<producer>/<shot>/clip.mp4`. Each segment is made safe for a URL. */
export const shotRef = (producer: string, shot: string, file: string): string => [REFS, "shots", producer, ...shot.split("/"), file].map(encodeURIComponent).join("/");

/**
 * The real file a reference names (`refs/…`, segments already decoded), or null if it names none: a
 * kind or producer that isn't known, a file that isn't there, or a path that leaves its root, by `..`
 * or by a link.
 */
export async function resolveRef(roots: RefRoots, ref: string): Promise<string | null> {
  const parts = ref.split("/");
  if (parts[0] !== REFS || parts.some((p) => p === "")) return null;
  const [, kind, ...rest] = parts;
  let root: string | null = null;
  let within: string[] = [];
  if (kind === "shots") {
    root = rest[0] ? roots.shots(rest[0]) : null;
    within = rest.slice(1);
  } else if (kind === "library") {
    root = roots.library();
    within = rest;
  } else if (kind === "composition") {
    root = rest[0] ? roots.composition(rest[0]) : null;
    within = rest.slice(1);
  }
  if (!root || within.length === 0) return null;
  try {
    const [real, held] = await Promise.all([realpath(path.resolve(root, ...within)), realpath(root)]);
    if (real.startsWith(held + path.sep)) return real;
  } catch {
    /* not held there: a linked recording may be */
  }
  // A recording linked where it is: its library entry says where, and only it does.
  return kind === "library" && roots.linked && within.every((p) => p !== "..") ? roots.linked(within.join("/")) : null;
}

/** Every `refs/…` path a file's text names, decoded, once each and in order. */
export function refsIn(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/(?<![\w./-])refs\/[^"'`()\s<>\\]+/g)) {
    try {
      found.add(m[0].split("/").map(decodeURIComponent).join("/"));
    } catch {
      /* not a path */
    }
  }
  return [...found];
}

/** The HTML files of a folder a run reads references from: the root files and the scenes. */
async function htmlFiles(folder: string, dir = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(path.join(folder, dir), { withFileTypes: true }).catch(() => [])) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory() && !["refs", "shots", "audio", "snapshots", "node_modules", ".hyper", MADE].includes(entry.name)) files.push(...(await htmlFiles(folder, rel)));
    else if (entry.isFile() && /\.html?$/i.test(entry.name)) files.push(path.join(folder, rel));
  }
  return files;
}

/**
 * The text of every HTML file a run plays: `htmlFiles`, `also` (a root kept elsewhere), and the scene copies (`MADE`) these name, not
 * the ones an earlier run left there: those name footage that may be gone since.
 */
async function htmlTexts(folder: string, also: string[] = []): Promise<string[]> {
  const read = (file: string) => readFile(file, "utf8").catch(() => "");
  const texts = [...also, ...(await Promise.all((await htmlFiles(folder)).map(read)))];
  const seen = new Set<string>();
  for (let i = 0; i < texts.length; i++) {
    for (const [copy] of texts[i]!.matchAll(new RegExp(`${MADE}/[^"'\\s<>]+\\.html`, "g"))) {
      if (seen.has(copy) || copy.includes("..")) continue;
      seen.add(copy);
      texts.push(await read(path.join(folder, copy)));
    }
  }
  return texts;
}

/** Another composition's own HTML (its scene files, played by a composition holding it): copied in for a run, never linked. */
const isNestedScene = (ref: string) => /^refs\/composition\/[^/]+\/.+\.html?$/i.test(ref);

/** A scene recipe's shot (`refs/shots/<producer>/<shot>/scene.html`): copied in for a run like a nested scene, the files beside it linked. */
const isShotScene = (ref: string) => /^refs\/shots\/.+\/scene\.html$/.test(ref);

/** HTML a run takes a copy of: HyperFrames' lint skips a linked sub-composition and its bundler calls it empty. */
const isCopiedScene = (ref: string) => isNestedScene(ref) || isShotScene(ref);

/** The files a scene recipe's shot names beside its scene.html (`refs/shots/…/<file>`, found while linking): copied in too, but for video and sound, as HyperFrames' bundler reads a font through no link. */
const sceneFiles = new Set<string>();
const isSceneFile = (ref: string) => sceneFiles.has(ref) && !/\.(mp4|mov|webm|m4v|mp3|wav|m4a|aac|ogg)$/i.test(ref);

/** What a shot folder holds that its scene doesn't play. */
const NOT_PLAYED = new Set(["scene.html", "manifest.json", "data.json", "thumb.png"]);

/** The files of a folder, any level down, relative to it. */
async function filesUnder(dir: string, rel = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(path.join(dir, rel), { withFileTypes: true }).catch(() => [])) {
    const r = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await filesUnder(dir, r)));
    else if (entry.isFile()) out.push(r);
  }
  return out;
}

/** The links in `refs/` now, by path, and how many runs hold each: a render and a check may overlap on one folder. */
const held = new Map<string, number>();
/** Links `linkOrCopy` could only make as copies (a system that refuses links): taken out with the rest, even a folder. */
const copied = new Set<string>();

/**
 * The files a render put in under a second name, one `<device>:<inode>` a line, written before each goes in: what the next start
 * takes out after a run that never ended, also where the original was replaced or deleted since and its path no longer says so.
 */
const SECOND_NAMES = path.join(".hyper", "second-names");
const idOf = async (file: string, look: typeof stat | typeof lstat = stat) => {
  const s = await look(file, { bigint: true });
  return `${s.dev}:${s.ino}`;
};

const exists = (file: string) => lstat(file).then(() => true, () => false);

/**
 * Links what a folder's HTML refers to into its `refs/`, for the length of one run (HyperFrames reads
 * the project folder and follows links), and answers what
 * takes them out again. Only media and data scripts are linked, never HTML: HyperFrames' lint skips a
 * linked sub-composition and its bundler calls it empty. Another composition's scene files, which a
 * composition holding it plays (HomeStudio#115), go in as copies for the run, and what they refer to is linked too. A real file already in `refs/` is left alone;
 * a reference to nothing is left dangling for HyperFrames to say so.
 *
 * `own` is for a render: HyperFrames' renderer (since 0.10) leaves out a file that a link brings in from outside the folder, and
 * the picture is black there. Each file goes in as a second name of itself instead, where it is on the same drive.
 * `also`: the text of a root the run plays that isn't in the folder.
 */
export async function linkRefs(folder: string, roots: RefRoots, own = false, also: string[] = []): Promise<() => Promise<void>> {
  const wanted = new Set<string>();
  const found: string[] = [];
  for (const text of await htmlTexts(folder, also)) found.push(...refsIn(text));
  // Another composition's scene files (a composition inside this one, HomeStudio#115) are read for what they refer to in turn.
  for (let i = 0; i < found.length; i++) {
    const ref = path.posix.normalize(found[i]!);
    if (wanted.has(ref)) continue;
    wanted.add(ref);
    if (!isCopiedScene(ref)) continue;
    const target = await resolveRef(roots, ref);
    if (target) found.push(...refsIn(await readFile(target, "utf8").catch(() => "")));
    // A scene names the files beside it relatively (its fonts, its logo): each is linked beside its copy.
    if (target && isShotScene(ref)) {
      const dir = ref.slice(0, ref.lastIndexOf("/"));
      for (const file of await filesUnder(path.dirname(target))) {
        if (NOT_PLAYED.has(file)) continue;
        found.push(`${dir}/${file}`);
        sceneFiles.add(`${dir}/${file}`);
      }
    }
  }
  const mine: string[] = [];
  const inside = path.join(folder, REFS) + path.sep;
  const secondName = async (target: string, link: string) => {
    await mkdir(path.join(folder, ".hyper"), { recursive: true });
    await appendFile(path.join(folder, SECOND_NAMES), `${await idOf(target)}\n`);
    return sameFileOrLink(target, link);
  };
  for (const ref of wanted) {
    const link = path.join(folder, ref);
    if ((/\.html?$/i.test(ref) && !isCopiedScene(ref)) || !link.startsWith(inside)) continue;
    const target = await resolveRef(roots, ref);
    if (!target) continue;
    if (held.has(link)) {
      held.set(link, held.get(link)! + 1);
      mine.push(link);
      // A check's link, and now a render needs it too.
      if (own && (await lstat(link).catch(() => null))?.isSymbolicLink()) await secondName(target, link);
      continue;
    }
    if (await exists(link)) continue;
    await mkdir(path.dirname(link), { recursive: true });
    // A sub-composition's HTML goes in as a real file: HyperFrames' lint skips a linked one and its bundler calls it empty.
    if (isCopiedScene(ref) || isSceneFile(ref)) await copyFile(target, link);
    else if ((await (own ? secondName(target, link) : linkOrCopy(target, link))) === "copy") copied.add(link);
    held.set(link, 1);
    mine.push(link);
  }
  let ended = false;
  return async () => {
    if (ended) return;
    ended = true;
    for (const link of mine) {
      // Taken out already where the composition was deleted meanwhile (`dropRefs`).
      const left = (held.get(link) ?? 1) - 1;
      if (left > 0) {
        held.set(link, left);
        continue;
      }
      held.delete(link);
      if (copied.delete(link)) await rm(link, { recursive: true, force: true });
      else await unlink(link).catch(() => undefined);
      // The folders it made go with it, as far as they're empty.
      for (let dir = path.dirname(link); dir.startsWith(inside) || dir === path.join(folder, REFS); dir = path.dirname(dir)) {
        if (await rmdir(dir).then(() => false, () => true)) break;
      }
    }
    if (![...held.keys()].some((link) => link.startsWith(inside))) await rm(path.join(folder, SECOND_NAMES), { force: true });
  };
}

/** Takes out what runs under way have linked into a composition that is being deleted, so its footage doesn't go to the trash with it. */
export async function dropRefs(folder: string): Promise<void> {
  for (const link of [...held.keys()].filter((link) => link.startsWith(path.join(folder, REFS) + path.sep))) {
    held.delete(link);
    await rm(link, { recursive: copied.delete(link), force: true });
  }
}

/**
 * The recordings and shots a folder's HTML plays that are not there once `linkRefs` has run (an unplugged drive, a deleted
 * file), named as the owner knows them: `<folder>/<file>` for a library recording, `<producer>/<shot>` for a shot. Empty when
 * all of them resolve. Read from the folder after linking, so it needs no roots and sees a link whose target went too.
 */
export async function missingRefs(folder: string): Promise<string[]> {
  const gone = new Set<string>();
  for (const text of await htmlTexts(folder)) {
    for (const ref of refsIn(text)) {
      if (/\.html?$/i.test(ref) && !isCopiedScene(path.posix.normalize(ref))) continue;
      if (!(await stat(path.join(folder, ref)).then(() => true, () => false))) {
        const parts = ref.split("/");
        gone.add(parts[1] === "library" ? parts.slice(2).join("/") : parts[1] === "shots" ? parts.slice(2, -1).join("/") || ref : ref);
      }
    }
  }
  return [...gone];
}

/** The files in a folder's `refs/` that are still symbolic links once a render's `linkRefs` has run (`refs/…`): on another drive, where they can't have a second name here. */
export async function linksOut(folder: string, dir: string = REFS): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(path.join(folder, dir), { withFileTypes: true }).catch(() => [])) {
    if (entry.isSymbolicLink()) out.push(`${dir}/${entry.name}`);
    else if (entry.isDirectory()) out.push(...(await linksOut(folder, `${dir}/${entry.name}`)));
  }
  return out;
}

/**
 * Said on a scene's HTML that came with a composition brought in from elsewhere, once it is made a recipe: it stays on every film of the
 * recipe and every copy, so a composition made here that plays one is known by it.
 */
export const BROUGHT_IN = "data-brought-in";

/** Whether a folder, with a run's scenes in its `refs/`, plays a scene that was brought in from elsewhere (`BROUGHT_IN`). */
export async function playsBroughtIn(folder: string): Promise<boolean> {
  const held = (await filesUnder(path.join(folder, REFS))).filter((f) => /\.html?$/i.test(f)).map((f) => path.join(folder, REFS, f));
  for (const file of [...(await htmlFiles(folder)), ...held]) if ((await readFile(file, "utf8").catch(() => "")).includes(BROUGHT_IN)) return true;
  return false;
}

/**
 * Takes out what runs that never ended left in `refs/` (the engine stopped mid-render, a check or a snapshot: the
 * clean-up `linkRefs` answers is held in memory). Called once as the engine starts, before any run: nothing is
 * held then, so every link in a composition's `refs/` is a leftover. Only links go (a symbolic one, or a second name
 * a render wrote down, `SECOND_NAMES`), and a real file only when it is a copy of another composition's scene file (`linkRefs`
 * puts those in as copies), identical to the file it names; any other real file is the owner's and stays. The folders left empty go too. One `readdir` of the
 * compositions folder and a walk of each `refs/`, which is nearly always absent.
 */
export async function clearLeftoverRefs(compositions: string, roots: RefRoots): Promise<void> {
  for (const entry of await readdir(compositions, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const folder = path.join(compositions, entry.name);
    const names = path.join(folder, SECOND_NAMES);
    const ours = new Set((await readFile(names, "utf8").catch(() => "")).split("\n").filter(Boolean));
    await clearDir(path.join(folder, REFS), folder, roots, ours);
    if (ours.size) await rm(names, { force: true });
  }
}

/** Clears one directory of a `refs/` tree, answering whether it is left empty (and so removed). */
async function clearDir(dir: string, folder: string, roots: RefRoots, ours: ReadonlySet<string>): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) await unlink(file).catch(() => undefined);
    else if (entry.isDirectory()) await clearDir(file, folder, roots, ours);
    else if (entry.isFile() && ((ours.size > 0 && ours.has(await idOf(file, lstat).catch(() => ""))) || (await isSceneCopy(file, folder, roots)))) await unlink(file).catch(() => undefined);
  }
  // Not empty: something real is in it, so it stays.
  await rmdir(dir).catch(() => undefined);
}

/** Whether a real file in `refs/` is the copy of another composition's scene file a run put in: its path names that file and holds its bytes. */
async function isSceneCopy(file: string, folder: string, roots: RefRoots): Promise<boolean> {
  const ref = path.relative(folder, file).split(path.sep).join("/");
  if (!isCopiedScene(ref) && !(await isBesideScene(ref, roots))) return false;
  const source = await resolveRef(roots, ref);
  if (!source) return false;
  const [copy, original] = await Promise.all([readFile(file), readFile(source)]).catch(() => []);
  return copy !== undefined && original !== undefined && copy.equals(original);
}

/** Whether a file a reference names is one a scene recipe's shot keeps beside its scene.html, any level down in the shot's folder. */
async function isBesideScene(ref: string, roots: RefRoots): Promise<boolean> {
  if (!/^refs\/shots\/[^/]+\/.+\/.+$/.test(ref)) return false;
  const source = await resolveRef(roots, ref);
  const held = roots.shots(ref.split("/")[2]!);
  if (!source || !held) return false;
  const top = await realpath(held).catch(() => held);
  for (let dir = path.dirname(source); dir.startsWith(top + path.sep); dir = path.dirname(dir)) if (await exists(path.join(dir, "scene.html"))) return true;
  return false;
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a `<video>`'s `src` is a scene's footage: the composition's own copy of `shot`'s clip (made before references), or a reference to a producer's shot. */
export const isFootageSrc = (shot: string, src: string | undefined): boolean => src === `shots/${shot}/clip.mp4` || /^refs\/shots\/.+\/clip\.mp4$/.test(src ?? "") || /^refs\/library\/[^/]+\/[^/]+$/.test(src ?? "");

/** The id of a scene's footage element: what tells its photo from the other pictures in it. */
export const footageId = (shot: string): string => `${shot}-footage`;

/** The opening tag of a scene's footage in its HTML, whichever way it names its clip: its `<video>`, or a photo's `<img>`. */
export function footageTag(html: string, shot: string): string | undefined {
  const photo = new RegExp(`<img\\b(?=[^>]*\\sid="${escaped(footageId(shot))}")[^>]*\\bsrc="refs/library/[^"/]+/[^"/]+"[^>]*>`).exec(html)?.[0];
  if (photo) return photo;
  return new RegExp(`<video\\b[^>]*\\bsrc="(?:shots/${escaped(shot)}/clip\\.mp4|refs/shots/[^"]+/clip\\.mp4|refs/library/[^"/]+/[^"/]+)"[^>]*>`).exec(html)?.[0];
}

/** The reference to a producer's clip a scene's HTML plays, as written, or null for a scene with its own copy. */
export function clipRefOf(html: string): string | null {
  return /\bsrc="(refs\/shots\/[^"]+\/clip\.mp4|refs\/library\/[^"/]+\/[^"/]+)"/.exec(html)?.[1] ?? null;
}
