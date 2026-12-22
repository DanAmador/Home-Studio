import { open, readFile } from "node:fs/promises";
import type { AddAlternative, ChooseAlternative, CompositionDetail, LinkedChoice, SceneAlternative, SceneChoices } from "@homestudio/contract/api";
import { findScene, isHolding, leavesOf } from "@homestudio/contract/scenes";
import { shotRef } from "../refs";
import { definedIn, groupShots, placeShots } from "../shot-case";
import { shotFile } from "../shots";
import { caseReads, chooseLinked as linkedChoice } from "./linked-footage";
import { dataScript } from "./project";
import { CompositionError, type CompositionFolders, type CompositionRecord, playingOfRecord, type ShotRecord } from "./record";
import { sceneRel } from "./root";

/**
 * Other films and cases as choices on a scene: a leaf of producer footage keeps every film it was given,
 * by reference, the one it was made with first, and records which plays. Choosing only builds on top:
 * nothing is overwritten or deleted, and nothing another composition refers to changes.
 */

/**
 * The films a leaf holds, the one it was made with first: its `alternatives` once it has been given another,
 * else the shot it was made from and, when a film of its case was put in since (`played`), that one beside it.
 */
export function alternativesOf(s: ShotRecord): SceneAlternative[] {
  if (s.alternatives) return s.alternatives;
  const made: SceneAlternative = { producer: s.producer, case: s.case ?? null, shot: s.shot, filmedAt: s.filmedAt ?? null };
  return [made, ...(s.played && s.played !== s.shot ? [{ ...made, shot: s.played, filmedAt: null }] : [])];
}

/** Which of `alternativesOf(s)` plays: its `playing`, else the film put in since when there is one. */
export function playingIndex(s: ShotRecord): number {
  if (s.alternatives) return s.playing ?? 0;
  return s.played && s.played !== s.shot ? 1 : 0;
}

/** The leaf scene `slot` names, refused (409) when it plays no producer footage a film of a case can replace. */
function leafIn(record: CompositionRecord, name: string, slot: string): ShotRecord {
  const found = findScene(record.shots, slot);
  if (!found) throw new CompositionError(404, `"${name}" has no scene "${slot}".`);
  const s = found.scene;
  if (isHolding(s)) throw new CompositionError(409, `"${slot}" holds scenes: choose on one of its scenes.`);
  if (record.source) throw new CompositionError(409, `"${slot}" is a brought-in project's scene: it plays no producer footage HomeStudio chooses.`);
  if (s.authored) throw new CompositionError(409, `"${slot}" is an authored scene, so it plays no producer footage of its own: choose its linked footage element by element.`);
  if (s.recording || s.composition || s.scene) throw new CompositionError(409, `"${slot}" plays no producer footage: ${s.recording ? "a recording from the library" : s.composition ? "a composition" : "a scene recipe's scene"} has no other films to choose.`);
  if (!s.shot) throw new CompositionError(409, `"${slot}" hasn't been filmed yet: it has no film to choose beside.`);
  return s;
}

/**
 * What a leaf scene can play: the films it holds, the one playing, and on offer the other films of the
 * playing case and the newest film of each other case of the same experiment, less those it holds.
 */
export async function sceneChoices(io: CompositionFolders, name: string, slot: string): Promise<SceneChoices> {
  const s = leafIn(await io.record(name), name, slot);
  const alternatives = alternativesOf(s);
  const playing = playingIndex(s);
  const now = alternatives[playing] ?? alternatives[0]!;
  return { slot, alternatives, playing, offered: now.case ? await offeredFor(io, now, alternatives) : [] };
}

/** The films of `now`'s experiment it could play and doesn't hold: its own case's other films, newest first, then each other case's newest, in the experiment's order. */
async function offeredFor(io: CompositionFolders, now: SceneAlternative, held: readonly SceneAlternative[]): Promise<SceneAlternative[]> {
  const { experiment } = now.case!;
  const reads = caseReads(io);
  const [films, experiments] = await Promise.all([reads.films(now.producer, experiment), reads.experiments(now.producer)]);
  const holds = new Set(held.map((a) => `${a.producer}/${a.shot}`));
  const newestFirst = [...films].sort((a, b) => b.at.localeCompare(a.at));
  const film = (f: { folder: string; case: string; at: string }): SceneAlternative => ({ producer: now.producer, case: { experiment, case: f.case }, shot: `${experiment}/${f.folder}`, filmedAt: f.at });
  const own = newestFirst.filter((f) => f.case === now.case!.case).map(film);
  const saved = experiments.get(experiment);
  const order = saved && "cases" in saved ? (saved.cases ?? []).map((c) => c.name) : [];
  const others = [...new Set(newestFirst.map((f) => f.case))].filter((c) => c !== now.case!.case).sort((a, b) => rank(order, a) - rank(order, b) || a.localeCompare(b));
  const newestOf = others.map((c) => film(newestFirst.find((f) => f.case === c)!));
  return [...own, ...newestOf].filter((a) => !holds.has(`${a.producer}/${a.shot}`));
}

const rank = (order: readonly string[], name: string) => (order.includes(name) ? order.indexOf(name) : order.length);

/** A producer's shot as a film a scene could hold: its case as its experiment's folder places it, and when it was filmed. Null when it has no clip. */
async function filmIn(io: CompositionFolders, producerId: string, shot: string): Promise<SceneAlternative | null> {
  const producer = io.producerOf(producerId);
  if (!producer) throw new CompositionError(404, `No producer "${producerId}".`);
  const [clip, manifestFile] = await Promise.all([shotFile(producer, shot, "clip"), shotFile(producer, shot, "manifest")]);
  if (!clip || !manifestFile) return null;
  const manifest = JSON.parse(await readFile(manifestFile, "utf8")) as Record<string, unknown>;
  const [experiment, folder, ...rest] = shot.split("/");
  let kase: SceneAlternative["case"] = null;
  if (experiment && folder && rest.length === 0) {
    const placed = placeShots(await groupShots(producer.shotsDir, experiment), definedIn((await io.files.experiments(producerId)).get(experiment)));
    const c = placed.get(folder)?.case;
    if (c) kase = { experiment, case: c };
  }
  return { producer: producerId, case: kase, shot, filmedAt: typeof manifest.filmedAt === "string" ? manifest.filmedAt : null };
}

/**
 * A film put beside the ones leaf `s` holds, by reference, and played when `play`: the work of `addAlternative` and of
 * a filmed scene's "use newer" (`putFootage`), in the caller's queue and change. Only a clip of the producer the scene
 * plays, of the experiment its playing case is in. Answers what to record, or null when nothing changed (a film it
 * holds asked for again, or the one playing, whose data is put back).
 */
export async function addOn(io: CompositionFolders, name: string, s: ShotRecord, producerId: string, shot: string, play: boolean): Promise<string | null> {
  if (producerId !== s.producer) throw new CompositionError(409, `"${s.slot}" plays ${s.producer}'s footage: a film of ${producerId} can't go in beside it.`);
  const held = alternativesOf(s);
  const was = playingIndex(s);
  const now = held[was] ?? held[0]!;
  if (!now.case) throw new CompositionError(409, `"${s.slot}" has no case, so no other film of it can go in.`);
  const film = await filmIn(io, producerId, shot);
  if (!film) throw new CompositionError(404, `${producerId} has no filmed clip "${shot}".`);
  if (film.case?.experiment !== now.case.experiment) throw new CompositionError(409, `"${shot}" isn't a film of experiment ${now.case.experiment}, which ${s.slot}'s case ${now.case.case} is in.`);
  let index = held.findIndex((a) => a.producer === producerId && a.shot === shot);
  if (index >= 0 && (!play || index === was)) {
    // Held already: nothing to add. The one playing asked for again gets its data back (a film put back after its files went).
    if (play) await writeData(io, name, s.slot, held[index]!);
    return null;
  }
  if (index < 0) {
    s.alternatives = [...held, film];
    s.playing = was;
    index = s.alternatives.length - 1;
  }
  if (!play) return `Composition: ${name}, ${s.slot} holds the film ${shot} of ${producerId} as a choice`;
  await playOn(io, name, s, index);
  return `Composition: ${name}, ${s.slot} plays the film ${shot} of ${producerId}, beside the ones it holds`;
}

/** A film added beside the ones a scene holds, by reference, and chosen when `play`. One change. */
export function addAlternative(io: CompositionFolders, name: string, slot: string, add: AddAlternative): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const s = leafIn(record, name, slot);
    const message = await addOn(io, name, s, add.producer ?? s.producer, add.shot, add.play ?? false);
    if (!message) return io.read(name);
    await io.writeRecord(name, record);
    return io.editRead(name, message);
  });
}

/** Which of a scene's films plays. One change. */
export function chooseAlternative(io: CompositionFolders, name: string, slot: string, choose: ChooseAlternative): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const s = leafIn(record, name, slot);
    const held = alternativesOf(s);
    const index = choose.playing;
    if (!Number.isInteger(index) || index < 0 || index >= held.length) throw new CompositionError(400, `"${slot}" holds ${held.length === 1 ? "one film" : `${held.length} films`} (0 to ${held.length - 1}): ${index} isn't one of them.`);
    if (index === playingIndex(s)) return io.read(name);
    s.alternatives = held;
    await playOn(io, name, s, index);
    await io.writeRecord(name, record);
    const alt = held[index]!;
    return io.editRead(name, `Composition: ${name}, ${slot} plays the film ${alt.shot} of ${alt.producer}${index === 0 ? ", the one it was made with" : ""}`);
  });
}

/** The footage `<video>` of a scene's file, playing a producer's clip by reference or the composition's own copy. */
const FOOTAGE_SRC = /(<video\b[^>]*\bsrc=")(?:shots\/[^"]+|refs\/shots\/[^"]+)\/clip\.mp4"/;

/**
 * Leaf `s` (its alternatives set) plays `index`: its record's case and `played` follow it, its file's footage points at
 * that film and its data is that film's. Its length, head, speed and cues stay as they are; the caller writes the record and commits.
 */
async function playOn(io: CompositionFolders, name: string, s: ShotRecord, index: number): Promise<void> {
  const alt = s.alternatives![index]!;
  s.playing = index;
  s.case = alt.case;
  if (alt.shot === s.shot) delete s.played;
  else s.played = alt.shot;
  const rel = await sceneRel(io, name, s.slot);
  const html = (await io.store.readText(rel)) ?? "";
  const next = html.replace(FOOTAGE_SRC, `$1${shotRef(alt.producer, alt.shot, "clip.mp4")}"`);
  if (next !== html) await io.store.writeText(rel, next);
  await writeData(io, name, s.slot, alt);
}

/** The first line of a scene's data that says which film it was written from. */
const filmLine = (film: { producer: string; shot: string }) => `/* film ${film.producer}/${film.shot} */`;

/** A scene's `shots/<slot>/data.js` (git-ignored) written from a film's data track, its first line naming the film. Left as it is when the film's producer is gone. */
async function writeData(io: CompositionFolders, name: string, slot: string, film: { producer: string; shot: string }): Promise<void> {
  const producer = io.producerOf(film.producer);
  if (!producer) return;
  const [data, manifestFile] = await Promise.all([shotFile(producer, film.shot, "data"), shotFile(producer, film.shot, "manifest")]);
  const manifest = manifestFile ? (JSON.parse(await readFile(manifestFile, "utf8")) as Record<string, unknown>) : {};
  const rows = data ? (JSON.parse(await readFile(data, "utf8")) as unknown[]) : [];
  const fps = Number(manifest.fps) || 30;
  await io.store.writeText(io.rel(name, `shots/${slot}/data.js`), `${filmLine(film)}\n${dataScript(slot, fps, Number(manifest.width) || 1920, Number(manifest.height) || 1080, rows)}`);
}

/** The first line of a file, or null when it isn't there; only its head is read. */
async function firstLine(file: string): Promise<string | null> {
  const handle = await open(file, "r").catch(() => null);
  if (!handle) return null;
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(512), 0, 512, 0);
    return buffer.subarray(0, bytesRead).toString("utf8").split("\n")[0] ?? "";
  } finally {
    await handle.close();
  }
}

/** One linked element of an authored scene made to play another case, keeping what it played before (`linked-footage.ts`). One change. */
export function chooseLinked(io: CompositionFolders, name: string, slot: string, choice: LinkedChoice): Promise<CompositionDetail> {
  return linkedChoice(io, name, slot, choice);
}

/**
 * Run after an Undo or a Redo, in the composition's queue: each leaf's git-ignored data follows the film its restored
 * record plays. Only a leaf that holds choices, or whose data was written for one, is looked at; the rest are as they were made.
 */
export async function afterRestore(io: CompositionFolders, name: string): Promise<void> {
  const record = await io.record(name).catch(() => null);
  if (!record || record.source) return;
  for (const { scene: s } of leavesOf(record.shots)) {
    if (s.recording || s.composition || s.authored || s.scene || !s.shot) continue;
    const first = await firstLine(io.store.path(io.rel(name, `shots/${s.slot}/data.js`)));
    const now = playingOfRecord(s);
    if (first === filmLine(now) || (!s.alternatives && !first?.startsWith("/* film "))) continue;
    await writeData(io, name, s.slot, now);
  }
}
