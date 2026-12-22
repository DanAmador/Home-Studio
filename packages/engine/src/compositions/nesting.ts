/// <reference lib="dom.iterable" />
import { stat } from "node:fs/promises";
import type { CompositionDetail } from "@homestudio/contract/api";
import { leavesOf, sceneOf } from "@homestudio/contract/scenes";
import { parseHTMLContent } from "@hyperframes/core/compiler";
import { slug } from "../experiments";
import { REFS } from "../refs";
import { dataRef } from "./project";
import { answering, CompositionError, type CompositionFolders, hashOf, r3 } from "./record";
import { sceneFile, sceneRel, syncHosts } from "./root";
import { copyHyper, freeSlot } from "./scenes";
import { levelIn, resum, takenSlots } from "./tree";

/**
 * A composition inside another (HomeStudio#115, ADR 0005): B put
 * into A is a scene of A whose file is a generated wrapper, a real `<template>` file in A that hosts B's
 * own scene files and re-emits B's sound, all through `refs/composition/<B>/…`, so nothing of B is copied.
 *
 * - **Its length is B's.** The scene's record keeps B's name (`composition`) and B's length when last
 *   followed (`footage`), so its end trims like a shot's, held within B (`setSceneLength`).
 * - **It follows B.** Each change committed in B is followed by every composition holding it: its
 *   wrapper written again and its length kept to B's, a change of its own that Undo passes over
 *   (`, <slot> follows <B>`), and so on up.
 * - **Every level plays once.** HyperFrames keys a scene's timeline and HomeStudio's cue runtime keys its
 *   data by the scene's id, so the ids of every scene down a composition's whole tree stay unique: a
 *   composition can't hold itself anywhere down, and one whose scenes are named like the tree's is refused.
 *   A caption track is no scene: every composition's is `captions`, and an inner one's plays renamed for
 *   its scene (`captionsOf`), so any number of captioned compositions go in side by side.
 */

/** The `refs/` path to a file of another composition's folder. */
const inComposition = (composition: string, rel: string) => `${REFS}/composition/${composition}/${rel}`;

/** A path an inner composition's root names that is its own folder's (not a reference, a script of `.hyper/`, or a URL). */
const isOwnPath = (v: string) => v !== "" && !/^(?:[a-z][a-z\d+.-]*:|\/|#|refs\/|\.hyper\/)/i.test(v);

/**
 * The id an inner composition's caption track plays under in the outer one, and its file there. Every
 * composition's own is `captions` (`captions.ts`), and HyperFrames finds a sub-composition's root, scopes
 * its style and script and keys its timeline by that id, so two of them on one page would be one: the
 * outer one plays a copy renamed for the scene (`renamedCaptions`), written with the wrapper.
 */
const captionsOf = (slot: string) => `${slot}--captions`;

/**
 * A caption track's file, as `captionsHtml` writes it, under another id: its template, root, groups and timeline, never a word.
 * ponytail: it knows the shapes `captionsHtml` writes the id in (`id="captions"`, `captions-root`, `captions-cg-<n>`,
 * `__timelines["captions"]`); a hand-edited caption file naming it otherwise keeps that name in the copy.
 */
const renamedCaptions = (html: string, id: string) => html.replace(/(?<=(?:\bid=|data-composition-id=|__timelines\[)")captions(?=")|\bcaptions(?=-root\b|-cg-\d)/g, id);

/**
 * Writes scene `slot` of `name` playing `inner`: its wrapper, and `inner`'s caption track renamed for it
 * when it has one. Answers whether either file changed.
 */
async function writeWrapper(io: CompositionFolders, name: string, slot: string, inner: string, index: string, seconds: number): Promise<boolean> {
  let changed = false;
  const write = async (rel: string, text: string) => {
    if ((await io.store.readText(rel)) === text) return;
    await io.store.writeText(rel, text);
    changed = true;
  };
  const src = /\bdata-composition-src="([^"]*)"/.exec(/<[a-zA-Z][^<>]*\bdata-track-kind="captions"[^<>]*>/.exec(index)?.[0] ?? "")?.[1];
  const captions = src ? await io.store.readText(io.rel(inner, src)) : null;
  if (captions !== null) await write(io.rel(name, `compositions/${captionsOf(slot)}.html`), renamedCaptions(captions, captionsOf(slot)));
  await write(io.rel(name, sceneFile(slot, undefined)), wrapperHtml(slot, inner, name, index, await io.ownSize(name), seconds));
  return changed;
}

/** Where a composition's length is said: its root's `data-duration`. */
export function lengthOf(index: string): number {
  const root = /<[a-zA-Z][^<>]*\bdata-composition-id="[^"]*"[^<>]*>/.exec(index)?.[0] ?? "";
  return Number(/\bdata-duration="([\d.]+)"/.exec(root)?.[1] ?? 0) || 0;
}

/**
 * The wrapper a scene of A plays B through: B's root elements (its scene hosts, its caption track, its
 * sound and anything else it holds) with every path of B's folder named through `refs/composition/<B>/`,
 * every id prefixed `<slot>--` (the player keys a bus by its id), and every host positioned to fill the
 * picture, since the runtime positions only the outer root's own. Times stay as B says them: inside the
 * wrapper they are B's own. It lasts `seconds`, at most B's length. B's caption track plays A's copy of
 * it named for the scene (`captionsOf`), `outer` being A.
 */
export function wrapperHtml(slot: string, inner: string, outer: string, index: string, size: { width: number; height: number }, seconds: number): string {
  const doc = parseHTMLContent(index);
  const root = doc.querySelector("[data-composition-id]");
  const prefix = `${slot}--`;
  const parts: string[] = [];
  for (const child of root ? [...root.children] : []) {
    const tag = child.tagName.toLowerCase();
    if (tag === "script" || tag === "style" || tag === "template" || tag === "link") continue;
    for (const el of [child, ...child.querySelectorAll("*")]) {
      for (const attr of ["src", "href", "data-composition-src", "poster"]) {
        const v = el.getAttribute(attr);
        if (v !== null && isOwnPath(v)) el.setAttribute(attr, inComposition(inner, v));
      }
      const id = el.getAttribute("id");
      if (id) el.setAttribute("id", prefix + id);
      const group = el.getAttribute("data-audio-group");
      if (group) el.setAttribute("data-audio-group", prefix + group);
      // A start said after another element names it by its id.
      const start = el.getAttribute("data-start");
      if (start && /^[A-Za-z]/.test(start.trim())) el.setAttribute("data-start", start.trim().replace(/^[A-Za-z][\w-]*/, (m: string) => prefix + m));
      el.removeAttribute("data-hf-id");
    }
    if (child.hasAttribute("data-composition-src")) {
      if (!child.getAttribute("id")) child.setAttribute("id", prefix + (child.getAttribute("data-composition-id") ?? "host"));
      const style = (child.getAttribute("style") ?? "").trim();
      child.setAttribute("style", `${style}${style && !style.endsWith(";") ? ";" : ""}${style ? " " : ""}position: absolute; inset: 0;`.trim());
      if (child.getAttribute("data-track-kind") === "captions") {
        child.setAttribute("data-composition-id", captionsOf(slot));
        child.setAttribute("data-composition-src", inComposition(outer, `compositions/${captionsOf(slot)}.html`));
      }
    }
    parts.push(`    ${child.outerHTML}`);
  }
  return `<template id="${slot}">
  <div id="${slot}-root" data-composition-id="${slot}" data-start="0" data-duration="${r3(seconds)}" data-width="${size.width}" data-height="${size.height}" data-hs-composition="${inner}">
    <style>
      #${slot}-root { position: relative; width: 100%; height: 100%; overflow: hidden; background: #000; }
    </style>
${parts.join("\n")}
    <script>
      window.__timelines["${slot}"] = gsap.timeline({ paused: true });
    </script>
  </div>
</template>
`;
}

/** What each composition's record said it holds, by the record file's identity (inode, mtime, size): every change commits, and each scans every folder, so the files aren't read again unless one was written. */
const held = new WeakMap<CompositionFolders, Map<string, { sig: string; inner: { slot: string; composition: string }[] }>>();

/** The compositions a composition's scenes play, as its record says. */
async function innerOf(io: CompositionFolders, name: string): Promise<{ slot: string; composition: string }[]> {
  const file = io.store.path(io.rel(name, "composition.json"));
  const seen = await stat(file).catch(() => null);
  const sig = seen ? `${seen.ino}:${seen.mtimeMs}:${seen.size}` : null;
  let kept = held.get(io);
  if (!kept) held.set(io, (kept = new Map()));
  const known = kept.get(name);
  if (sig !== null && known?.sig === sig) return known.inner.map((s) => ({ ...s }));
  const record = await io.record(name).catch(() => null);
  const inner = leavesOf(record?.shots ?? []).filter((l) => l.scene.composition).map((l) => ({ slot: l.scene.slot, composition: l.scene.composition! }));
  // Only an answer read after the stat that named it: a write between the two shows as another signature next time.
  if (sig !== null && record) kept.set(name, { sig, inner });
  return inner.map((s) => ({ ...s }));
}

/** The compositions that hold `name` as a scene, one level up, with the scene's slot in each. */
export async function heldBy(io: CompositionFolders, name: string): Promise<{ composition: string; slot: string }[]> {
  const out: { composition: string; slot: string }[] = [];
  for (const folder of await io.folders()) for (const s of await innerOf(io, folder)) if (s.composition === name) out.push({ composition: folder, slot: s.slot });
  return out.sort((a, b) => a.composition.localeCompare(b.composition));
}

/** Every composition `name` holds, any level down. */
export async function holdsDown(io: CompositionFolders, name: string, seen: Set<string> = new Set()): Promise<string[]> {
  for (const s of await innerOf(io, name)) {
    if (seen.has(s.composition)) continue;
    seen.add(s.composition);
    await holdsDown(io, s.composition, seen);
  }
  return [...seen];
}

/** Every composition holding `name`, any level up. */
async function holdersUp(io: CompositionFolders, name: string, seen: Set<string> = new Set()): Promise<string[]> {
  for (const h of await heldBy(io, name)) {
    if (seen.has(h.composition)) continue;
    seen.add(h.composition);
    await holdersUp(io, h.composition, seen);
  }
  return [...seen];
}

/** The ids of the scenes a composition plays, its own and those of the compositions inside it, any level down. */
async function idsDown(io: CompositionFolders, name: string, seen: Set<string> = new Set()): Promise<string[]> {
  if (seen.has(name)) return [];
  seen.add(name);
  const index = (await io.store.readText(io.rel(name, "index.html"))) ?? "";
  const ids = [...index.matchAll(/<[a-zA-Z][^<>]*\bdata-composition-src="[^"]*"[^<>]*>/g)]
    // Not its caption track: every composition's is `captions`, and an inner one's is renamed on the way in (`captionsOf`).
    .filter((m) => !m[0].includes('data-track-kind="captions"'))
    .map((m) => /\bdata-composition-id="([^"]*)"/.exec(m[0])?.[1])
    .filter((id): id is string => !!id);
  for (const s of await innerOf(io, name)) ids.push(...(await idsDown(io, s.composition, seen)));
  return ids;
}

/** The scene ids taken in every tree `name` plays in: its own, those below it, and those of every composition holding it, up to the top. */
export async function idsAround(io: CompositionFolders, name: string): Promise<string[]> {
  const ids = new Set<string>();
  for (const top of [name, ...(await holdersUp(io, name))]) for (const id of await idsDown(io, top)) ids.add(id);
  return [...ids];
}

/**
 * Makes B's scene files play the same from any composition's folder before B goes inside another: a
 * scene that names its data by its own folder's path (made before HomeStudio#115) names it by
 * reference instead, one change in B. A scene playing its own copy of its footage (made before
 * references) can't be hosted from elsewhere, so B is refused.
 */
async function hostable(io: CompositionFolders, inner: string): Promise<void> {
  await io.one(inner, async () => {
    const record = await io.writable(inner);
    let changed = 0;
    for (const { scene: s } of leavesOf(record.shots)) {
      if (s.composition) continue;
      const rel = await sceneRel(io, inner, s.slot);
      const html = (await io.store.readText(rel)) ?? "";
      if (html.includes(`"shots/${s.slot}/clip.mp4"`)) {
        throw new CompositionError(409, `"${inner}"'s scene ${s.slot} plays its own copy of its shot (made before references), so it can't play from inside another composition yet.`);
      }
      const own = `"shots/${s.slot}/data.js"`;
      if (!html.includes(own)) continue;
      await io.store.writeText(rel, html.replaceAll(own, `"${dataRef(inner, s.slot)}"`));
      changed++;
    }
    if (changed) await io.edit(inner, `Composition: ${inner}, its scenes' data by reference`);
  });
}

/**
 * Puts composition `inner` into `name` as a scene at its end, as long as `inner` is (HomeStudio#115).
 * Refused when `inner` is `name` or holds it anywhere down, when either is a brought-in project, and
 * when `inner`'s scenes are named like scenes of a tree `name` plays in (`idsAround`).
 */
export async function addComposition(io: CompositionFolders, name: string, inner: string, within?: string): Promise<CompositionDetail> {
  if (inner === name) throw new CompositionError(409, `"${name}" can't hold itself.`);
  levelIn(await io.writable(name), within, name);
  try {
    await io.writable(inner);
  } catch (error) {
    if (error instanceof CompositionError && error.status === 404) throw new CompositionError(404, `No composition "${inner}" to put inside "${name}".`);
    throw error;
  }
  if ((await holdsDown(io, inner)).includes(name)) throw new CompositionError(409, `"${inner}" holds "${name}" already, so "${name}" can't hold "${inner}": a composition can't hold itself anywhere down.`);
  // Before it goes in, in its own queue: never inside the outer's, whose changes `inner`'s follow.
  await hostable(io, inner);
  return io.one(name, async () => {
    const record = await io.writable(name);
    const taken = await idsAround(io, name);
    const below = await idsDown(io, inner);
    const clash = below.filter((id) => taken.includes(id));
    if (clash.length) {
      throw new CompositionError(
        409,
        `"${inner}" plays scenes named like scenes "${name}" plays already (${clash.join(", ")}): every scene of a composition, the ones inside it too, keeps a name of its own, so a composition goes in once and its scenes are named apart.`,
      );
    }
    const own = await io.ownSize(name);
    const index = (await io.store.readText(io.rel(inner, "index.html"))) ?? "";
    const seconds = r3(lengthOf(index));
    if (!(seconds > 0)) throw new CompositionError(409, `"${inner}" has nothing to play yet.`);
    const slot = freeSlot(slug(inner), [...takenSlots(record, taken), ...below]);
    await writeWrapper(io, name, slot, inner, index, seconds);
    // The outer's cue runtime is the one that plays the inner's scenes: today's, which finds a scene a render renames.
    await copyHyper(io, name);
    levelIn(record, within, name).push({ slot, producer: "", shot: "", recipe: null, seconds, fps: 30, width: own.width, height: own.height, filmedAt: null, marksHash: hashOf([]), composition: inner, footage: seconds });
    resum(record);
    await io.writeRecord(name, record);
    await syncHosts(io, name, record);
    return io.editRead(name, `Composition: ${name}, ${inner} inside as ${slot}`);
  });
}

/**
 * Brings each scene of `name` that plays another composition up to that composition as it is now: its
 * wrapper written again, and its length kept to the inner's (one that played all of it plays all of it
 * still; a trimmed one is held within it). Committed as one change when anything changed. Runs in
 * `name`'s queue.
 */
export async function follow(io: CompositionFolders, name: string): Promise<boolean> {
  const record = await io.record(name).catch(() => null);
  if (!record || record.source) return false;
  const followed: { slot: string; inner: string }[] = [];
  let lengths = false;
  for (const { scene: s } of leavesOf(record.shots)) {
    if (!s.composition) continue;
    const index = await io.store.readText(io.rel(s.composition, "index.html"));
    // An inner composition that's gone leaves its scene as it was.
    if (index === null) continue;
    const length = r3(lengthOf(index));
    const was = s.footage ?? s.seconds;
    const seconds = r3(s.seconds >= was - 1e-6 ? length : Math.min(s.seconds, length));
    if (seconds !== s.seconds || length !== s.footage) {
      s.seconds = seconds;
      s.footage = length;
      lengths = true;
    }
    const before = await writeWrapper(io, name, s.slot, s.composition, index, seconds);
    if (before || seconds !== was) followed.push({ slot: s.slot, inner: s.composition });
  }
  if (lengths) {
    resum(record);
    await io.writeRecord(name, record);
    await syncHosts(io, name, record);
  }
  if (!followed.length) return false;
  // Outside any comment the inner change answered: that comment is the inner composition's.
  const what = `${followed.map((f) => f.slot).join("+")} follows ${[...new Set(followed.map((f) => f.inner))].join("+")}`;
  await answering.exit(() => io.edit(name, `Composition: ${name}, ${what}`));
  return true;
}

/** After a change to `name`, each composition holding it follows it, in its own queue, and so on up; `told` hears each one that changed. */
export async function propagate(io: CompositionFolders, name: string, told: (name: string) => void = () => undefined): Promise<void> {
  for (const h of await heldBy(io, name)) if (await io.one(h.composition, () => follow(io, h.composition))) told(h.composition);
}

/** Where a composition plays inside others, one level up: each holder's scene, its span there. */
export async function placesOf(io: CompositionFolders, name: string): Promise<{ composition: string; slot: string; start: number; end: number }[]> {
  const out: { composition: string; slot: string; start: number; end: number }[] = [];
  for (const h of await heldBy(io, name)) {
    const detail = await io.read(h.composition).catch(() => null);
    const s = detail ? sceneOf(detail.shotsInOrder, h.slot) : undefined;
    if (s) out.push({ composition: h.composition, slot: h.slot, start: s.start, end: r3(s.start + s.seconds) });
  }
  return out;
}
