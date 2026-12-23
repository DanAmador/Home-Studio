import { existsSync, readFileSync } from "node:fs";
import { cp, readdir } from "node:fs/promises";
import path from "node:path";
import type { CompositionDetail, CompositionSource } from "@homestudio/contract/api";
import { openComposition } from "@hyperframes/sdk";
import { SHOT_SEGMENT } from "../experiments";
import { headCommit } from "../git";
import { CompositionError, type CompositionFolders, type CompositionRecord, hashOf, r3, type ShotRecord } from "./record";
import { isSceneHost, startsOf, syncHosts } from "./root";
import { copyHyperMissing } from "./scenes";

/**
 * A HyperFrames project brought in from a producer's folder as it was: copied in, its scenes read
 * from its root's hosts as they are now, and its shots from `.hyper/shots/` and `shots/`.
 */

/**
 * A brought-in project's scenes as its index.html plays them now: every host of a sub-composition,
 * in order, so a scene added or taken out in its files (by Claude, in HyperFrames Studio) shows as it
 * is. What was noted of a scene when it was brought in is kept; a new one's shot is the first its
 * file loads from `.hyper/shots/`.
 */
export async function projectScenes(io: CompositionFolders, name: string, record: CompositionRecord, hosts: Map<string | undefined, { attributes: Readonly<Record<string, string>> }>): Promise<ShotRecord[]> {
  const noted = new Map(record.shots.map((s) => [s.slot, s]));
  const scenes: ShotRecord[] = [];
  for (const [slot, host] of hosts) {
    const src = host.attributes["data-composition-src"];
    if (!isSceneHost(host.attributes)) continue;
    if (!slot || !src || /^[a-z]+:|^\/|\.\./.test(src)) continue;
    const known = noted.get(slot);
    if (known) {
      scenes.push(known);
      continue;
    }
    const html = (await io.store.readText(io.rel(name, src))) ?? "";
    const shot = /\.hyper\/shots\/([a-z0-9-]+)\.js/.exec(html)?.[1] ?? slot;
    const width = Number(host.attributes["data-width"]) || record.shots[0]?.width || 1920;
    const height = Number(host.attributes["data-height"]) || record.shots[0]?.height || 1080;
    scenes.push({ slot, producer: record.source!.producer, shot, recipe: null, seconds: Number(host.attributes["data-duration"] ?? 0), fps: 30, width, height, filmedAt: null, marksHash: hashOf([]) });
  }
  return scenes;
}

/** The shots a brought-in project's index.html and the scenes it hosts load, by their `.hyper/shots/<shot>.js` (or `shots/<shot>/`). */
export async function shotsPlayed(io: CompositionFolders, name: string): Promise<Set<string>> {
  return playedIn((await io.store.readText(io.rel(name, "index.html"))) ?? "", (file) => io.store.readText(io.rel(name, file)));
}

/** The same, from its index.html's text, the files it hosts read with `text`. */
export async function playedIn(index: string, text: (file: string) => Promise<string | null>): Promise<Set<string>> {
  const files = [...index.matchAll(/data-composition-src="([^"]+)"/g)].map((m) => m[1]!).filter((src) => !/^[a-z]+:|^\/|\.\./.test(src));
  const html = [index, ...(await Promise.all(files.map((f) => text(f))))].join("\n");
  return new Set([...html.matchAll(/(?:\.hyper\/shots\/([a-z0-9-]+)\.js|shots\/([a-z0-9-]+)\/(?:clip\.mp4|still\.png))/g)].map((m) => (m[1] ?? m[2])!));
}

/** A brought-in project's shots, by its `.hyper/shots/<shot>.js` (each one's manifest and rows) and its `shots/` folder. */
export async function projectShots(io: CompositionFolders, name: string): Promise<{ shot: string; media: "clip" | "still" }[]> {
  const listed = async (rel: string) => readdir(io.store.path(io.rel(name, rel))).catch(() => [] as string[]);
  const names = new Set([...(await listed(".hyper/shots")).filter((f) => f.endsWith(".js")).map((f) => f.slice(0, -3)), ...(await listed("shots"))]);
  const isStill = (shot: string) =>
    existsSync(io.store.path(io.rel(name, `shots/${shot}/still.png`))) || isStillShot(manifestOf(io, name, shot));
  return [...names].map((shot) => ({ shot, media: isStill(shot) ? "still" : "clip" }));
}

/** Whether a shot's manifest says it is a picture, not a clip. */
export const isStillShot = (manifest: Record<string, unknown> | null): boolean => String(manifest?.recipe ?? "").endsWith("UiShotCommand.cs");

/** A brought-in project's shot's manifest, from its `.hyper/shots/<shot>.js`. */
export function manifestOf(io: CompositionFolders, name: string, shot: string): Record<string, unknown> | null {
  const file = io.store.path(io.rel(name, `.hyper/shots/${shot}.js`));
  if (!existsSync(file)) return null;
  try {
    const text = readFileSync(file, "utf8");
    const json = text.slice(text.indexOf("=", text.indexOf("]")) + 1).trim().replace(/;$/, "");
    return (JSON.parse(json) as { manifest?: Record<string, unknown> }).manifest ?? null;
  } catch {
    return null;
  }
}

/** Brings in the HyperFrames project at `rel` in a producer's folder, named after its folder unless named. */
export async function importFrom(io: CompositionFolders, producer: string, rel: string, name?: string, p: Pick<typeof path, "relative" | "sep"> = path): Promise<CompositionDetail> {
  const owner = io.producerOf(producer);
  if (!owner) throw new CompositionError(404, `No producer "${producer}".`);
  const folder = path.resolve(owner.path, rel);
  if (!folder.startsWith(owner.path + path.sep)) throw new CompositionError(400, `"${rel}" isn't inside ${producer}'s folder.`);
  return importProject(io, name ?? path.basename(folder), folder, { producer, path: p.relative(owner.path, folder).split(p.sep).join("/"), commit: await headCommit(owner.path) });
}

/**
 * Brings in a HyperFrames project from a producer's folder, as it is: its files are copied (not its
 * node_modules), and `composition.json` notes where it came from and its scenes, read from its
 * root's hosts. A scene's shot is the first shot its file loads from `.hyper/shots/`.
 */
export async function importProject(io: CompositionFolders, name: string, folder: string, source: CompositionSource): Promise<CompositionDetail> {
  if (!SHOT_SEGMENT.test(name)) throw new CompositionError(400, `"${name}" can't name a composition: use lowercase letters, digits and single dashes.`);
  if (!existsSync(path.join(folder, "index.html"))) throw new CompositionError(400, `${source.path} has no index.html, so it isn't a HyperFrames project.`);
  return io.claim(name, () => io.one(name, async () => {
    await cp(folder, io.store.path(io.dir(name)), { recursive: true, filter: (from) => path.basename(from) !== "node_modules" });
    const index = await openComposition((await io.store.readText(io.rel(name, "index.html"))) ?? "");
    const root = index.getRootElements()[0];
    const width = Number(root?.attributes["data-width"] ?? 1920);
    const height = Number(root?.attributes["data-height"] ?? 1080);
    const shots: ShotRecord[] = [];
    for (const host of index.getElements().filter((e) => e.attributes["data-composition-src"])) {
      const slot = host.attributes["data-composition-id"] ?? host.attributes.id ?? "";
      const html = (await io.store.readText(io.rel(name, host.attributes["data-composition-src"]!))) ?? "";
      const shot = /\.hyper\/shots\/([a-z0-9-]+)\.js/.exec(html)?.[1] ?? slot;
      shots.push({ slot, producer: source.producer, shot, recipe: null, seconds: Number(host.attributes["data-duration"] ?? 0), fps: 30, width, height, filmedAt: null, marksHash: hashOf([]) });
    }
    await io.writeRecord(name, { version: 1, name, createdAt: new Date().toISOString(), shots, source });
    return io.editRead(name, `Composition: ${name}, brought in from ${source.producer}'s ${source.path}`);
 }));
}

/**
 * A brought-in project made HomeStudio's own, in place (CONTEXT.md, "Authored scene"): every scene its
 * root plays becomes an authored scene, its file edited from now on through `edit_scene_html` (linted,
 * one change each) instead of written by the producer's generator, and the cut is retimed, cut and
 * cued like any other. Nothing in the producer's folder changes; where it came from is kept
 * (`adopted`), and it still lists under that producer while it has no footage of another's, and one change Undo takes back. Refused when its
 * scenes don't play `compositions/<slot>.html` one after another, as HomeStudio's do.
 */
export function adopt(io: CompositionFolders, name: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.record(name);
    const source = record.source;
    if (!source) throw new CompositionError(409, `"${name}" is HomeStudio's already.`);
    const index = await io.openIndex(name);
    const elements = index.getElements();
    const hosts = new Map(elements.filter((e) => isSceneHost(e.attributes)).map((e) => [e.attributes["data-composition-id"], e]));
    const scenes = await projectScenes(io, name, record, hosts);
    if (scenes.length === 0) throw new CompositionError(409, `"${name}" plays no scene to adopt.`);
    const startOf = startsOf(elements.map((e) => e.attributes));
    // Each scene as its host plays it now (its length may have changed since it was brought in), in the order they start.
    const played = scenes
      .map((s) => ({ ...s, start: startOf(hosts.get(s.slot)!.attributes.id ?? s.slot), seconds: r3(Number(hosts.get(s.slot)!.attributes["data-duration"] ?? s.seconds)) }))
      .sort((a, b) => a.start - b.start);
    let end = 0;
    for (const s of played) {
      const src = hosts.get(s.slot)!.attributes["data-composition-src"];
      if (src !== `compositions/${s.slot}.html`) throw new CompositionError(409, `"${s.slot}" plays ${src}; HomeStudio's scenes play compositions/<slot>.html, so "${name}" stays as it was brought in.`);
      if (Math.abs(s.start - end) > 0.002) {
        throw new CompositionError(409, `"${s.slot}" starts at ${s.start} s, not where the scene before it ends (${r3(end)} s): HomeStudio's scenes play one after another, so "${name}" stays as it was brought in until that's so.`);
      }
      end = r3(end + s.seconds);
    }
    // Each keeps the shot its file plays, the project's own copy of it (`shots/<shot>/`, `.hyper/shots/<shot>.js`): the Script reads its moments there.
    record.shots = played.map((s) => ({ slot: s.slot, producer: source.producer, shot: s.shot, recipe: null, seconds: s.seconds, fps: s.fps, width: s.width, height: s.height, filmedAt: null, marksHash: hashOf([]), authored: true }));
    record.adopted = source;
    delete record.source;
    delete record.footage;
    await io.writeRecord(name, record);
    // HomeStudio's cue runtime and stylesheet beside its own scripts, for the cues added from now on; what it has stays.
    await copyHyperMissing(io, name);
    await syncHosts(io, name, record);
    return io.editRead(name, `Composition: ${name}, adopted from ${source.producer}'s ${source.path}: its scenes are authored scenes`);
  });
}
