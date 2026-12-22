import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { CaseRef, CompositionDetail, Footage, SceneVariables } from "@homestudio/contract/api";
import { findScene, leavesOf } from "@homestudio/contract/scenes";
import { openComposition } from "@hyperframes/sdk";
import { still } from "../media";
import { clipRefOf, resolveRef, shotRef } from "../refs";
import { shotFile } from "../shots";
import { projectShots, shotsPlayed } from "./brought-in";
import { cursorHtml, pointerIsOverlay } from "./cues";
import { passFiles } from "./passes";
import { dataScript } from "./project";
import { addOn } from "./alternatives";
import { CompositionError, type CompositionFolders, type CompositionRecord, formatsOf, playingOfRecord, r3 } from "./record";
import { sceneRel, syncHosts } from "./root";
import { sceneRefOf } from "./scene-shots";
import { declaredIn, writeVariables } from "./variables";
import { wrapScene } from "./scenes";

/**
 * A composition's footage: the shots it plays, whether each one's file is there and its passes per
 * format, the case each was filmed from, and a filmed shot or pass put in its place.
 */

/** One composition's copied footage taken for a reference (ADR 0005): the scenes now pointed at their producer's shot, and the copies left as they were, each with why. */
export interface CopiesReferred {
  composition: string;
  /** Scenes whose copy matched a producer's shot byte for byte: `shot` is the one now pointed at. */
  pointed: { slot: string; producer: string; shot: string }[];
  /** Copies kept: no matching source, or no way to tell. */
  kept: { slot: string; why: string }[];
}

/** Whether two files hold the same bytes: the sizes first, then a hash of each read in a stream (clips are large). */
async function sameBytes(a: string, b: string): Promise<boolean> {
  if ((await stat(a)).size !== (await stat(b)).size) return false;
  const hash = (file: string) =>
    new Promise<string>((resolve, reject) => {
      const h = createHash("sha256");
      createReadStream(file).on("data", (c) => h.update(c)).on("error", reject).on("end", () => resolve(h.digest("hex")));
    });
  return (await hash(a)) === (await hash(b));
}

/**
 * Compositions made before references (ADR 0005) play `shots/<slot>/clip.mp4`, a copy of their producer's shot, and nothing
 * moved them since (HomeStudio#192). Each scene whose copy matches, byte for byte, a clip of the shot it plays (the film its
 * record plays, then the one it was made from, then its other films) is pointed at that shot where it is kept and its copy
 * removed; its data track and passes stay. A copy that matches none is left and listed. A brought-in project copies its shots
 * by design, and `apply` false only says what would change. Written as one change in the composition's log; it can't be taken
 * back by Undo, which would bring back a path to a copy that is gone, so this is run with the engine stopped (`scripts/refer-copies.ts`).
 */
export function referCopies(io: CompositionFolders, name: string, apply: boolean): Promise<CopiesReferred> {
  return io.one(name, async () => {
    const record = await io.record(name);
    const report: CopiesReferred = { composition: name, pointed: [], kept: [] };
    if (record.source) return report;
    for (const { scene: s } of leavesOf(record.shots)) {
      if (s.recording || s.composition || s.authored || s.scene) continue;
      const rel = await sceneRel(io, name, s.slot);
      const html = (await io.store.readText(rel)) ?? "";
      const own = `src="shots/${s.slot}/clip.mp4"`;
      if (!html.includes(own)) continue;
      const copy = io.store.path(io.rel(name, `shots/${s.slot}/clip.mp4`));
      if (!existsSync(copy)) {
        report.kept.push({ slot: s.slot, why: "its scene names a copy that isn't there" });
        continue;
      }
      const now = playingOfRecord(s);
      const films = [{ producer: now.producer, shot: now.shot }, { producer: s.producer, shot: s.played ?? s.shot }, { producer: s.producer, shot: s.shot }, ...(s.alternatives ?? []).map((a) => ({ producer: a.producer, shot: a.shot }))];
      const tried: string[] = [];
      let found: { producer: string; shot: string } | null = null;
      for (const f of films) {
        const key = `${f.producer}/${f.shot}`;
        const producer = io.producerOf(f.producer);
        if (!f.shot || !producer || tried.includes(key)) continue;
        tried.push(key);
        const clip = await shotFile(producer, f.shot, "clip");
        if (clip && (await sameBytes(copy, clip))) {
          found = f;
          break;
        }
      }
      if (!found) {
        report.kept.push({ slot: s.slot, why: tried.length ? `its copy matches no clip of ${tried.join(", ")}` : "no producer here has a shot it was made from" });
        continue;
      }
      if (apply) {
        await io.store.writeText(rel, html.replace(own, `src="${shotRef(found.producer, found.shot, "clip.mp4")}"`));
        await rm(copy);
      }
      report.pointed.push({ slot: s.slot, ...found });
    }
    if (apply && report.pointed.length) await io.edit(name, `Composition: ${name}, ${report.pointed.length} ${report.pointed.length === 1 ? "scene" : "scenes"} point at their shots instead of copies (${report.pointed.map((p) => p.slot).join(", ")})`, { by: "engine" });
    return report;
  });
}

/** Every shot the composition plays: a HomeStudio slot's, or a brought-in project's every `shots/<shot>/`, whether or not its file is there now. */
export async function footageOf(io: CompositionFolders, name: string, record: CompositionRecord): Promise<Footage[]> {
  const present = (shot: string, media: string) => existsSync(io.store.path(io.rel(name, `shots/${shot}/${media === "still" ? "still.png" : "clip.mp4"}`)));
  // Every format but its own may have a pass of the shot, filmed for its shape.
  const own = await io.ownSize(name);
  const others = formatsOf(record, own.width, own.height).slice(1);
  const passes = (shot: string, media: string) =>
    others.map((f) => ({ format: f.id, present: existsSync(io.store.path(io.rel(name, media === "still" ? passFiles(shot, f.id).still : passFiles(shot, f.id).clip))) }));
  if (!record.source) {
    // A scene plays the producer's clip where it is kept (a reference), or the composition's own copy made before references.
    const playing = async (slot: string) => {
      const html = (await io.store.readText(await sceneRel(io, name, slot))) ?? "";
      // A scene recipe's shot is its scene.html, where the shot keeps it.
      const ref = clipRefOf(html) ?? sceneRefOf(html);
      return ref ? (await resolveRef(io.refRoots, ref)) !== null : present(slot, "clip");
    };
    // A recording a scene plays is the library's, not filmed, and an authored scene is the composition's own: neither is footage to film again.
    // A holding scene plays none of its own: its leaves are the footage.
    return Promise.all(leavesOf(record.shots).map((l) => l.scene).filter((s) => !s.recording && !s.composition && !s.authored).map(async (s) => ({ shot: s.slot, producer: s.producer, media: s.scene ? ("scene" as const) : ("clip" as const), present: await playing(s.slot), case: playingOfRecord(s).case, passes: passes(s.slot, "clip") })));
  }
  const known = new Map((record.footage ?? []).map((f) => [f.shot, f]));
  for (const shot of await projectShots(io, name)) {
    if (!known.has(shot.shot)) known.set(shot.shot, { ...shot, case: null });
  }
  // Only the shots its scenes load now: a scene taken out leaves its files, not its footage.
  const used = await shotsPlayed(io, name);
  return [...known.values()]
    .filter((f) => used.has(f.shot))
    .sort((a, b) => a.shot.localeCompare(b.shot))
    .map((f) => ({ ...f, producer: record.source!.producer, present: present(f.shot, f.media), passes: passes(f.shot, f.media) }));
}

/** The producer's shot each scene's footage is now, by slot: the film it plays among its choices (the one it was made from, or one put in since). A brought-in project's are unknown. */
export async function playingOf(io: CompositionFolders, name: string): Promise<Map<string, string>> {
  const record = await io.record(name);
  if (record.source) return new Map();
  return new Map(leavesOf(record.shots).flatMap(({ scene: s }) => {
    const shot = playingOfRecord(s).shot;
    return shot ? [[s.slot, shot] as const] : [];
  }));
}

/** Records the case each of a composition's shots was filmed from, by its shot name there, and writes `links` (scenes' case values as their variables, spec Goal 16) in the same change. */
export function setCases(io: CompositionFolders, name: string, cases: Map<string, CaseRef>, links: SceneVariables[] = []): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.record(name);
    if (record.source) {
      const footage = await footageOf(io, name, record);
      record.footage = footage.map((f) => ({ shot: f.shot, media: f.media, case: cases.get(f.shot) ?? f.case }));
    } else {
      for (const { scene: s } of leavesOf(record.shots)) s.case = cases.get(s.slot) ?? s.case ?? null;
    }
    // `links` were worked out before this change was queued: one whose scene has gone since, or been given variables, is dropped.
    const fresh: SceneVariables[] = [];
    for (const link of links) if (findScene(record.shots, link.slot) && (await declaredIn(io, name, link.slot)).length === 0) fresh.push(link);
    await io.writeRecord(name, record);
    for (const link of fresh) await writeVariables(io, name, link);
    return io.editRead(name, fresh.length ? `Composition: ${name}, the cases its shots were filmed from, and their settings as variables` : `Composition: ${name}, the cases its shots were filmed from`);
  });
}

/**
 * Puts a filmed pass of a shot in as the shot's own in one format (ADR 0003): its clip or still beside
 * the film's, and its data where that format's copies of the scenes read it. The film, the record and
 * the cues stay as they are; a format with a pass plays it, the rest crop the film.
 */
export function putPass(io: CompositionFolders, name: string, shot: string, producerId: string, filmed: string, format: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.record(name);
    const own = await io.ownSize(name);
    if (!formatsOf(record, own.width, own.height).slice(1).some((f) => f.id === format)) throw new CompositionError(404, `"${name}" has no format ${format} besides its own.`);
    const producer = io.producerOf(producerId);
    if (!producer) throw new CompositionError(404, `No producer "${producerId}".`);
    const [clip, still, scene, data, manifestFile] = await Promise.all([shotFile(producer, filmed, "clip"), shotFile(producer, filmed, "still"), shotFile(producer, filmed, "scene"), shotFile(producer, filmed, "data"), shotFile(producer, filmed, "manifest")]);
    if ((!clip && !still && !scene) || !manifestFile) throw new CompositionError(404, `${producerId} has no filmed shot "${filmed}".`);
    const manifest = JSON.parse(await readFile(manifestFile, "utf8")) as Record<string, unknown>;
    if (!clip && !still && scene) {
      if (record.source) throw new CompositionError(409, `"${name}" is a brought-in project: its shots are clips and stills, not scenes.`);
      await putScene(io, name, record, shot, producerId, filmed, manifest);
      return io.read(name);
    }
    const rows = data ? (JSON.parse(await readFile(data, "utf8")) as unknown[]) : [];
    const files = passFiles(shot, format);
    await mkdir(io.store.path(io.rel(name, `shots/${shot}`)), { recursive: true });
    if (clip) await copyFile(clip, io.store.path(io.rel(name, files.clip)));
    else await copyFile(still!, io.store.path(io.rel(name, files.still)));
    await rm(io.store.path(io.rel(name, clip ? files.still : files.clip)), { force: true });
    if (record.source) await io.store.writeText(io.rel(name, files.data), `(window.__hyperShots ??= {})[${JSON.stringify(shot)}] = ${JSON.stringify({ manifest, rows })};\n`);
    else {
      const fps = Number(manifest.fps) || 30;
      await io.store.writeText(io.rel(name, files.slotData), dataScript(shot, fps, Number(manifest.width) || 1080, Number(manifest.height) || 1920, rows));
    }
    return io.read(name);
  });
}

/**
 * Puts a filmed shot of a producer back in as one of the composition's shots: its clip or still, and
 * its data the way the composition reads it. A brought-in project gets `.hyper/shots/<shot>.js` and
 * its `data-still` frames cut again; a HomeStudio slot gets its `data.js`. Its cues are left as they are.
 * A HomeStudio scene already filmed only builds on top: the film goes in beside the ones it holds and plays
 * (`addOn`), one change, so the one it played stays a choice to go back to.
 */
export function putFootage(io: CompositionFolders, name: string, shot: string, producerId: string, filmed: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.record(name);
    const producer = io.producerOf(producerId);
    if (!producer) throw new CompositionError(404, `No producer "${producerId}".`);
    const [clip, still, scene, data, manifestFile] = await Promise.all([shotFile(producer, filmed, "clip"), shotFile(producer, filmed, "still"), shotFile(producer, filmed, "scene"), shotFile(producer, filmed, "data"), shotFile(producer, filmed, "manifest")]);
    if ((!clip && !still && !scene) || !manifestFile) throw new CompositionError(404, `${producerId} has no filmed shot "${filmed}".`);
    const manifest = JSON.parse(await readFile(manifestFile, "utf8")) as Record<string, unknown>;
    if (!clip && !still && scene) {
      if (record.source) throw new CompositionError(409, `"${name}" is a brought-in project: its shots are clips and stills, not scenes.`);
      await putScene(io, name, record, shot, producerId, filmed, manifest);
      return io.read(name);
    }
    const rows = data ? (JSON.parse(await readFile(data, "utf8")) as unknown[]) : [];
    const dir = io.store.path(io.rel(name, `shots/${shot}`));
    // A HomeStudio scene plays a film where it is kept (ADR 0005): its file is pointed at it, below. A brought-in
    // project's shots, and a still, are copied in.
    const refers = !record.source && !!clip;
    const filmedLeaf = refers ? findScene(record.shots, shot)?.scene : undefined;
    if (filmedLeaf && filmedLeaf.shot !== "" && !filmedLeaf.scenes) {
      const message = await addOn(io, name, filmedLeaf, producerId, filmed, true);
      if (pointerIsOverlay(manifest)) await addCursor(io, name, shot, filmedLeaf.seconds);
      if (!message) return io.read(name);
      await io.writeRecord(name, record);
      return io.editRead(name, message);
    }
    if (!refers) {
      await mkdir(dir, { recursive: true });
      // A shot may come back as the other kind (a case rewritten as a still, ui recipe): the old file goes.
      if (clip) await copyFile(clip, path.join(dir, "clip.mp4"));
      else await copyFile(still!, path.join(dir, "still.png"));
      await rm(path.join(dir, clip ? "still.png" : "clip.mp4"), { force: true });
    }
    if (record.source) {
      const media = clip ? ("clip" as const) : ("still" as const);
      const known = record.footage?.find((f) => f.shot === shot);
      if (known && known.media !== media) {
        known.media = media;
        await io.writeRecord(name, record);
      }
      await io.store.writeText(io.rel(name, `.hyper/shots/${shot}.js`), `(window.__hyperShots ??= {})[${JSON.stringify(shot)}] = ${JSON.stringify({ manifest, rows })};\n`);
      if (clip) await cutStills(io, name, shot, path.join(dir, "clip.mp4"), Number(manifest.fps) || 30);
    } else {
      const fps = Number(manifest.fps) || 30;
      await io.store.writeText(io.rel(name, `shots/${shot}/data.js`), dataScript(shot, fps, Number(manifest.width) || 1920, Number(manifest.height) || 1080, rows));
      if (refers) {
        const rel = await sceneRel(io, name, shot);
        const html = (await io.store.readText(rel)) ?? "";
        await io.store.writeText(rel, html.replace(/(<video\b[^>]*\bsrc=")(?:shots\/[^"]+|refs\/shots\/[^"]+)\/clip\.mp4"/, `$1${shotRef(producerId, filmed, "clip.mp4")}"`));
      }
      // A scene made before it was filmed (no shot yet) now plays this film: it notes the shot and takes its length.
      // A scene filmed again keeps the shot it was made from, whose marks its cues came from.
      const s = findScene(record.shots, shot)?.scene;
      if (s && s.shot === "") {
        s.shot = filmed;
        s.filmedAt = typeof manifest.filmedAt === "string" ? manifest.filmedAt : null;
        const frames = Number(manifest.frames) || 0;
        if (frames > 0) {
          s.seconds = r3(frames / fps);
          s.fps = fps;
          const rel = await sceneRel(io, name, shot);
          const doc = await openComposition((await io.store.readText(rel)) ?? "");
          const root = doc.getRootElements()[0];
          if (root) doc.setAttribute(root.id, "data-duration", String(s.seconds));
          await io.store.writeText(rel, doc.serialize());
        }
        await io.writeRecord(name, record);
        await syncHosts(io, name, record);
      } else if (s && (s.played ?? s.shot) !== filmed) {
        // It keeps the shot it was made from (its marks' and cues'), and notes the film it plays now.
        s.played = filmed;
        await io.writeRecord(name, record);
      }
      if (s && pointerIsOverlay(manifest)) await addCursor(io, name, shot, s.seconds);
    }
    return io.read(name);
  });
}

/**
 * A film of a scene recipe put in as a scene's footage: its file becomes the wrapper playing the shot's
 * scene by reference, cues kept. A scene made before it was filmed takes the scene's length; one filmed
 * again keeps its own and notes the film it plays now. Committed as one change.
 */
async function putScene(io: CompositionFolders, name: string, record: CompositionRecord, slot: string, producerId: string, filmed: string, manifest: Record<string, unknown>): Promise<void> {
  const s = findScene(record.shots, slot)?.scene;
  if (!s) throw new CompositionError(404, `"${name}" has no scene "${slot}".`);
  const fps = Number(manifest.fps) || 30;
  const filmedSeconds = r3((Number(manifest.frames) || 0) / fps);
  const first = s.shot === "";
  const seconds = first && filmedSeconds > 0 ? filmedSeconds : s.seconds;
  const root = await wrapScene(io, name, slot, producerId, filmed, seconds, await io.ownSize(name));
  s.scene = root.id;
  if (first) {
    s.shot = filmed;
    s.filmedAt = typeof manifest.filmedAt === "string" ? manifest.filmedAt : null;
    s.seconds = seconds;
    s.fps = fps;
  } else if ((s.played ?? s.shot) !== filmed) s.played = filmed;
  await io.writeRecord(name, record);
  await syncHosts(io, name, record);
  // Its own change: the scene's file is written anew, which Undo takes back alone.
  await io.edit(name, `Composition: ${name}, ${slot} plays the film ${filmed} of ${producerId}`);
}

/** A scene whose film has no pointer in its picture gets a cursor cue across it, once; one it has already is left as it is. */
async function addCursor(io: CompositionFolders, name: string, slot: string, seconds: number): Promise<void> {
  const rel = await sceneRel(io, name, slot);
  const doc = await openComposition((await io.store.readText(rel)) ?? "");
  if (doc.getElements().some((e) => e.attributes["data-cue"] === "cursor")) return;
  doc.addElement(doc.getRootElements()[0]?.id ?? null, 999, cursorHtml(slot, seconds));
  await io.store.writeText(rel, doc.serialize());
}

/** The frames of a shot a brought-in project shows as pictures (`data-still="<shot>@<frame>"`), cut again from its clip. */
export async function cutStills(io: CompositionFolders, name: string, shot: string, clip: string, fps: number): Promise<void> {
  const files = (await readdir(io.store.path(io.rel(name, "compositions"))).catch(() => [] as string[])).filter((f) => f.endsWith(".html"));
  const html = [await io.store.readText(io.rel(name, "index.html")), ...(await Promise.all(files.map((f) => io.store.readText(io.rel(name, `compositions/${f}`)))))].join("\n");
  const frames = new Set([...html.matchAll(/data-still="([^"@]+)@(\d+)"/g)].filter((m) => m[1] === shot).map((m) => Number(m[2])));
  for (const frame of frames) {
    const out = io.store.path(io.rel(name, `.hyper/stills/${shot}@${frame}.jpg`));
    try {
      // By time, half a frame before frame N: ffmpeg keeps the first frame at or after the seek, which is N (select=eq(n,N) decoded every frame before it).
      await still(io.ffmpeg, clip, Math.max(0, frame - 0.5) / fps, out, { quality: 2 });
    } catch (error) {
      throw new CompositionError(400, `ffmpeg couldn't cut ${shot}@${frame}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
