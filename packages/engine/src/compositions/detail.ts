import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { madeByOfEdit } from "../made-by";
import type { AboveShot, ClipCopy, CompositionAudio, CompositionDetail, CompositionShot, CompositionSummary, CompositionVariable, Cue, CueElement, LinkedFootage, Mark, ProjectTake } from "@homestudio/contract/api";
import { isHolding, leavesOf } from "@homestudio/contract/scenes";
import { readRows } from "@homestudio/contract/rows";
import { cameraTrackOf } from "@homestudio/runtime/camera-track";
import { clipCopyOf } from "../brief";
import { mapLimit } from "../map-limit";
import { clipRefOf, footageTag, REFS, resolveRef } from "../refs";
import type { Notes, Remembered } from "../remembered";
import { shotFile } from "../shots";
import { aboutOf, cutOf } from "./about";
import { cutsIn, RANGES } from "./ranges";
import { roleOf } from "./role";
import { audioOf, filesOf } from "./audio";
import { isStillShot, manifestOf, playedIn, projectScenes } from "./brought-in";
import { cueElementOf, cueOfElement, jointOf } from "./cues";
import { footageOf } from "./footage";
import { caseReads, linksIn, namedRefs, withCases } from "./linked-footage";
import { type Look, lookAt } from "./look";
import { playerDocumentOf } from "./player";
import { type CompositionFolders, type CompositionRecord, formatsOf, hashOf, playingOfRecord, r3, type ShotRecord, undoable } from "./record";
import { playOfHtml } from "./retime";
import { footageEnd, sceneData } from "./scene-length";
import { sceneRefOf } from "./scene-shots";
import { sceneElementsOf } from "./scene-elements";
import { isClipHost, isSceneHost, madeOf, overlaysIn, sceneFile, sceneSecondsOf, startsOf } from "./root";
import { withAnchors } from "./anchors";
import { valuesOf } from "./variables";

type Doc = Look;

/** Compositions as the page shows them: the list, and one composition's detail read from its files. */

/** A filmed take a composition plays, as its files say it: where its clip is looked for, since that is no file of the composition's. */
interface Take {
  slot: string;
  /** `<producer>/<shot>`. */
  shot: string;
  /** The reference its scene plays, else the composition's own copy (`file`, in the composition's folder); neither for one its scenes don't play. */
  ref: string | null;
  file: string | null;
}

/** What the lists need of a composition, read from its own files alone: what `Remembered` keeps of it. */
export interface Listed {
  /** Its project is its own (`meta:project`) here: the footage's and the producer's depend on more than its files. */
  summary: CompositionSummary;
  footage: Footage;
  /** The ranges its `cuts.json` holds: each one's id and name. */
  cuts: { id: string; name: string }[];
  takes: Take[];
  /** Its authored scenes, each with its file: what a render's lineage asks the footage of. */
  authored: { slot: string; file: string }[];
}

/** The compositions' own files as read, by name, until they change (`remembered.ts`). */
export type ListedKept = Remembered<Listed | null>;

/** Every composition by name, from memory where its files are unchanged. `folderProject` is the project a library folder is set in, or null when it names none (its own name is its project then). */
export async function listed(io: CompositionFolders, kept: ListedKept, folderProject: (folder: string) => Promise<string | null> = async () => null): Promise<Listed[]> {
  const names = await io.folders();
  const all = (await mapLimit(names, 16, (name) => kept.get(name, (notes) => readListed(io, name, notes)))).filter((c) => c !== null);
  kept.only(new Set(names));
  const footage = new Map(all.map((c) => [c.summary.name, c.footage]));
  const projects = new Map<string, string>();
  const projectOf = async (folder: string) => projects.get(folder) ?? projects.set(folder, (await folderProject(folder).catch(() => null)) ?? folder).get(folder)!;
  for (const { summary: c } of all) {
    const folder = folderOf(footage, c.name);
    const producer = c.producers[0];
    const [project, from] = c.project ? [c.project, "meta" as const] : folder ? [await projectOf(folder), "folder" as const] : producer ? [io.producerOf(producer)?.name ?? producer, "producer" as const] : [null, undefined];
    c.project = project;
    if (from) c.projectFrom = from;
  }
  return all.sort((a, b) => a.summary.name.localeCompare(b.summary.name));
}

/** One composition as the lists have it; null for a folder with no `composition.json` that reads. */
async function readListed(io: CompositionFolders, name: string, notes: Notes): Promise<Listed | null> {
  const texts = new Map<string, Promise<string | null>>();
  const text: ReadText = (file) =>
    texts.get(file) ??
    texts.set(
      file,
      (async () => {
        await notes.file(io.store.path(io.rel(name, file)));
        return io.store.readText(io.rel(name, file));
      })(),
    ).get(file)!;
  // A file that wouldn't read now is asked for again at the next list, not taken for what it says.
  const failed = <T>(instead: T) => () => {
    notes.passing();
    return instead;
  };
  await notes.file(io.store.path(io.rel(name, "composition.json")));
  const record = await io.record(name).catch(() => null);
  if (!record) return null;
  const index = await text("index.html");
  const root = index ? /data-width="(\d+)"[^>]*data-height="(\d+)"/.exec(index) : null;
  // The root's own length when it says one: scenes may overlap, so adding them up overshoots.
  const length = index ? /id="root"[^>]*data-duration="([\d.]+)"/.exec(index) : null;
  const { title, about, meta } = aboutOf(index ?? "", name);
  const ranges = await text(RANGES).catch(failed(null));
  const leaves = await leavesIn(name, record, index ?? "", io, text).catch(failed([]));
  return {
    summary: {
      name,
      title,
      about,
      producers: producersOf(record, meta),
      project: meta.project?.trim() || null,
      width: Number(root?.[1] ?? record.shots[0]?.width ?? 1920),
      height: Number(root?.[2] ?? record.shots[0]?.height ?? 1080),
      seconds: length ? Number(length[1]) : r3(record.shots.reduce((n, s) => n + s.seconds, 0)),
      shots: record.shots.length,
      updatedAt: record.createdAt,
      role: roleOf(record, meta, ranges !== null),
      ...withCut(meta),
    },
    footage: await footageIn(record, text),
    cuts: cutsIn(ranges),
    takes: await takesIn(io, name, record, leaves, text, notes).catch(failed([])),
    authored: leaves.filter((l) => l.scene.authored).map((l) => ({ slot: l.scene.slot, file: l.file })),
  };
}

/** A composition's file as text, read once for its entry and noted as one its entry is made from. */
type ReadText = (file: string) => Promise<string | null>;

/** Its leaf scenes as the page orders them (`read`), each with its file; none when none is filmed or authored, which is all the lists ask of them. */
async function leavesIn(name: string, record: CompositionRecord, html: string, io: CompositionFolders, text: ReadText): Promise<{ scene: ShotRecord; file: string }[]> {
  if (!record.source && !leavesOf(record.shots).some(({ scene }) => scene.authored || isTake(scene))) return [];
  const out: { scene: ShotRecord; file: string }[] = [];
  const level = async (doc: Doc, scenesOf: (hosts: Map<string | undefined, { attributes: Readonly<Record<string, string>> }>) => Promise<ShotRecord[]>) => {
    const elements = doc.getElements();
    const hosts = new Map(elements.filter((e) => isSceneHost(e.attributes)).map((e) => [e.attributes["data-composition-id"], e]));
    const startOf = startsOf(elements.map((e) => e.attributes));
    const placed = (await scenesOf(hosts)).map((scene) => {
      const host = hosts.get(scene.slot)?.attributes;
      return { scene, start: host ? startOf(host.id ?? scene.slot) : 0, file: sceneFile(scene.slot, host) };
    });
    for (const { scene, file } of placed.sort((a, b) => a.start - b.start)) {
      if (isHolding(scene)) await level(await lookAt((await text(file)) ?? ""), async () => scene.scenes);
      else out.push({ scene, file });
    }
  };
  await level(await lookAt(html), async (hosts) => {
    if (!record.source) return record.shots;
    // A scene hosted since it was brought in names its shot in its own file.
    await playedIn(html, text);
    return projectScenes(io, name, record, hosts);
  });
  return out;
}

/** A scene that plays a shot a producer filmed. */
const isTake = (s: ShotRecord): boolean => !!s.producer && !!s.shot && !s.recording && !s.composition && !s.authored;

/** The filmed takes among its leaves, each with where its clip is looked for, as `footageOf` finds it. */
async function takesIn(io: CompositionFolders, name: string, record: CompositionRecord, leaves: { scene: ShotRecord; file: string }[], text: ReadText, notes: Notes): Promise<Take[]> {
  const takes = leaves.filter((l) => isTake(l.scene));
  if (takes.length === 0) return [];
  const own = (slot: string, media: string) => `shots/${slot}/${media === "still" ? "still.png" : "clip.mp4"}`;
  const used = record.source ? await playedIn((await text("index.html")) ?? "", text) : null;
  return Promise.all(
    takes.map(async ({ scene: s, file }): Promise<Take> => {
      const take = { slot: s.slot, shot: `${s.producer}/${s.shot}`, ref: null, file: null };
      if (!used) {
        const html = (await text(file)) ?? "";
        const ref = clipRefOf(html) ?? sceneRefOf(html);
        return ref ? { ...take, ref } : { ...take, file: own(s.slot, "clip") };
      }
      if (!used.has(s.slot)) return take;
      const noted = (record.footage ?? []).find((f) => f.shot === s.slot);
      if (noted) return { ...take, file: own(s.slot, noted.media) };
      for (const f of [`.hyper/shots/${s.slot}.js`, own(s.slot, "still")]) await notes.file(io.store.path(io.rel(name, f)));
      const still = existsSync(io.store.path(io.rel(name, own(s.slot, "still")))) || isStillShot(manifestOf(io, name, s.slot));
      return { ...take, file: own(s.slot, still ? "still" : "clip") };
    }),
  );
}

/** Its filmed takes, each with whether its clip is there now (ticket 566). */
export function takesNow(io: CompositionFolders, { summary: { name }, takes }: Listed): Promise<ProjectTake[]> {
  return Promise.all(
    takes.map(async ({ slot, shot, ref, file }) => ({
      composition: name,
      slot,
      shot,
      present: ref ? (await resolveRef(io.refRoots, ref)) !== null : file !== null && existsSync(io.store.path(io.rel(name, file))),
    })),
  );
}

/** The cases each authored scene's elements name now, by slot (the other scenes name none), without the whole detail. */
export async function sceneFootage(io: CompositionFolders, { summary: { name }, authored }: Listed): Promise<Map<string, LinkedFootage[]>> {
  const reads = caseReads(io);
  return new Map(
    await Promise.all(
      authored.map(async ({ slot, file }) => {
        const html = (await io.store.readText(io.rel(name, file))) ?? "";
        return [slot, await withCases(io, name, linksIn(html, await namedRefs(io, html, reads)), reads)] as const;
      }),
    ),
  );
}

/** The library folders a composition's scenes play recordings of, and the compositions it holds. */
interface Footage {
  folders: string[];
  holds: string[];
}

/**
 * Where a composition's footage comes from (gig-stress-test 347): the library folders of the recordings its scenes play, at
 * any depth, those an authored scene of no producer names (`refs/library/<folder>/…` in its own file), and the compositions put inside it.
 */
async function footageIn(record: CompositionRecord, text: ReadText): Promise<Footage> {
  const folders: string[] = [];
  const holds: string[] = [];
  const authored: string[] = [];
  const walk = (shots: readonly ShotRecord[]) => {
    for (const s of shots) {
      if (s.recording) folders.push(s.recording.split("/")[0]!);
      if (s.composition) holds.push(s.composition);
      if (s.authored && !s.producer) authored.push(s.slot);
      if (s.scenes) walk(s.scenes);
    }
  };
  walk(record.shots);
  walk(record.above ?? []);
  if (folders.length === 0)
    for (const slot of authored) {
      const html = (await text(`compositions/${slot}.html`).catch(() => null)) ?? "";
      for (const m of html.matchAll(/refs\/library\/([a-z0-9][a-z0-9-]*)\//g)) folders.push(m[1]!);
    }
  return { folders: [...new Set(folders)], holds: [...new Set(holds)] };
}

/** The library folder a composition's footage comes from: its own first, else that of the first composition it holds that has one. */
function folderOf(footage: ReadonlyMap<string, Footage>, name: string, seen = new Set<string>()): string | null {
  const f = footage.get(name);
  if (!f || seen.has(name)) return null;
  seen.add(name);
  if (f.folders[0]) return f.folders[0];
  for (const held of f.holds) {
    const found = folderOf(footage, held, seen);
    if (found) return found;
  }
  return null;
}

/** `cut` on a composition that is one. */
const withCut = (meta: Record<string, string>) => {
  const cut = cutOf(meta);
  return cut ? { cut } : {};
};

/**
 * The producers a composition is made from, read off its footage (HomeStudio#93): its scenes' shots'
 * producers in order, a brought-in project's own; with no footage, the one it was made under
 * (`meta:producer`), else none.
 */
export function producersOf(record: CompositionRecord, meta: Record<string, string>): string[] {
  const footage = [...new Set(record.source ? [record.source.producer] : record.shots.map((s) => s.producer).filter(Boolean))];
  if (footage.length) return footage;
  // One adopted from a producer's folder lists under that producer (`adopt`).
  return meta.producer ? [meta.producer] : record.adopted ? [record.adopted.producer] : [];
}

/** The composition as the page shows it: its shots in order with their starts, and each one's cues read from its file. */
export async function read(io: CompositionFolders, name: string): Promise<CompositionDetail> {
  const record = await io.record(name);
  const html = (await io.store.readText(io.rel(name, "index.html"))) ?? "";
  const index = await lookAt(html);
  const root = index.getRootElements()[0];
  const settings = readRows(root?.attributes);
  const width = Number(root?.attributes["data-width"] ?? 1920);
  const height = Number(root?.attributes["data-height"] ?? 1080);
  const hostsOf = (doc: Doc) => new Map(doc.getElements().filter((e) => isClipHost(e.attributes)).map((e) => [e.attributes["data-composition-id"], e]));
  const hosts = hostsOf(index);
  /**
   * The overlays of one level by the scene each covers (HomeStudio#144): read from the same file as that
   * level's hosts, since an overlay's host stands beside the host of the scene it is over, at whatever depth.
   */
  const overlaysOf = (doc: Doc): Map<string, { slot: string; block: string; at: number; seconds: number }[]> => {
    const out = new Map<string, { slot: string; block: string; at: number; seconds: number }[]>();
    for (const o of overlaysIn(doc)) out.set(o.over, [...(out.get(o.over) ?? []), { slot: o.id, block: o.block, at: o.at, seconds: o.seconds }]);
    return out;
  };
  // Each scene is read in its own task (its file, its marks, its shot's manifest): they don't depend on one another.
  const listed = record.source ? await projectScenes(io, name, record, hosts) : record.shots;
  /** Each scene's file as read, by the path its host names it by: what the player document is made of too. */
  const sceneTexts = new Map<string, string>();
  // The producers' experiments and film folders its scenes' linked footage reads, read once for all of them.
  const reads = caseReads(io);
  /** A level's scenes as its file hosts them (`index.html`'s, or a holding scene's), each start from the level's; `path` the holders it's inside. */
  const readLevel = (level: ShotRecord[], hosts: ReturnType<typeof hostsOf>, overlays: ReturnType<typeof overlaysOf>, startOf: (id: string) => number, path: string[]): Promise<CompositionShot[]> =>
    Promise.all(
      level.map(async (s): Promise<CompositionShot> => {
        const host = hosts.get(s.slot);
        const over = overlays.get(s.slot);
        const file = sceneFile(s.slot, host?.attributes);
        const sceneHtml = (await io.store.readText(io.rel(name, file))) ?? "";
        if (host?.attributes["data-composition-src"] === file) sceneTexts.set(file, sceneHtml);
        const slot = await lookAt(sceneHtml);
        const start = host ? startOf(host.attributes.id ?? s.slot) : 0;
        const seconds = sceneSecondsOf(host?.attributes, s.seconds);
        const sceneCopy = sceneCopyOf(host?.attributes);
        const at = path.length ? { path } : {};
        if (isHolding(s)) {
          // A holding scene plays nothing of its own: its scenes, hosted in its file the same way.
          const scenes = await readLevel(s.scenes, hostsOf(slot), overlaysOf(slot), startsOf(slot.getElements().map((e) => e.attributes)), [...path, s.slot]);
          return {
            slot: s.slot,
            producer: "",
            shot: "",
            recipe: null,
            start,
            seconds,
            head: 0,
            rate: 1,
            width: s.width,
            height: s.height,
            filmedAt: null,
            cues: [],
            elements: [],
            variables: [],
            values: valuesOf(host?.attributes["data-variable-values"]),
            marksChanged: false,
            camera: [],
            ...(jointOf(host?.attributes) ? { joint: jointOf(host?.attributes) } : {}),
            copy: sceneCopy,
            copyOf: { shot: clipCopyOf(null), scene: sceneCopy },
            ...madeOf(slot.getRootElements()[0]?.attributes),
            ...(over?.length ? { overlays: over } : {}),
            ...at,
            scenes: scenes.sort((a, b) => a.start - b.start),
          };
        }
        const cues = slot
          .getElements()
          .map((e) => cueOfElement({ ...e.attributes, id: e.attributes.id ?? "" }, e.text ?? ""))
          .filter((c): c is Cue => c !== null);
        const elements = slot
          .getElements()
          .map((e) => cueElementOf(e))
          .filter((c): c is CueElement => c !== null);
        // A brought-in, authored or scene recipe's scene's own elements by id, timed by its markup and its timeline: what a comment's `#id` names.
        const sceneElements = record.source || s.authored || s.scene ? sceneElementsOf(slot.getRootElements(), sceneHtml, seconds, new Set(elements.map((e) => e.id))) : undefined;
        // An authored scene's footage that names its case: edited and filmed again in place.
        const linked = s.authored ? await withCases(io, name, linksIn(sceneHtml, await namedRefs(io, sceneHtml, reads)), reads) : [];
        // The marks of the film it plays now: its chosen alternative's, else its shot's.
        const plays = playingOfRecord(s);
        const marks = plays.shot ? await io.files.marks(plays.producer, plays.shot).catch(() => [] as Mark[]) : [];
        const shotCopy = await shotCopyOf(io, name, record.source ? null : s.producer, s.shot);
        // A brought-in project's scene, or one adopted from it, names its footage by its shot.
        const footageSlot = record.source || (s.authored && s.shot) ? s.shot : s.slot;
        // A brought-in project's scenes are found by reading it whole: how long theirs is, the edit that needs it finds.
        const footageSeconds = record.source ? Infinity : (s.footage ?? footageEnd(await sceneData(io, name, s.slot)));
        return {
          slot: s.slot,
          producer: s.producer,
          shot: s.shot,
          ...(s.recording ? { recording: s.recording } : {}),
          ...(s.composition ? { composition: s.composition } : {}),
          ...(s.scene ? { scene: s.scene } : {}),
          ...(s.authored ? { authored: true } : {}),
          recipe: s.recipe,
          start,
          seconds,
          ...playOfHtml(sceneHtml, footageSlot),
          ...(Number.isFinite(footageSeconds) ? { footageSeconds } : {}),
          ...(footageTag(sceneHtml, footageSlot) ? {} : { noFootage: true }),
          ...(s.fps && s.fps !== 30 ? { fps: s.fps } : {}),
          width: s.width,
          height: s.height,
          filmedAt: s.filmedAt,
          cues,
          elements,
          variables: slot.getVariableDeclarations() as CompositionVariable[],
          values: valuesOf(host?.attributes["data-variable-values"]),
          marksChanged: hashOf(marks) !== s.marksHash,
          camera: cameraTrackOf(elements),
          ...(jointOf(host?.attributes) ? { joint: jointOf(host?.attributes) } : {}),
          copy: { title: sceneCopy.title ?? shotCopy.title, about: sceneCopy.about ?? shotCopy.about },
          copyOf: { shot: shotCopy, scene: sceneCopy },
          // What the scene's own root says it is made of (HomeStudio#123): the block it came from, the components applied to it.
          ...madeOf(slot.getRootElements()[0]?.attributes),
          ...(over?.length ? { overlays: over } : {}),
          ...(sceneElements ? { sceneElements } : {}),
          ...(linked.length ? { footage: linked } : {}),
          ...(s.alternatives ? { alternatives: s.alternatives, playing: s.playing ?? 0 } : {}),
          ...at,
        };
      }),
    );
  const shots = await readLevel(listed, hosts, overlaysOf(index), startsOf(index.getElements().map((e) => e.attributes)), []);
  shots.sort((a, b) => a.start - b.start);
  // The clips above, each as long as it is: its host stops with the main row, which it may run past.
  const rows = await readLevel(record.above ?? [], hosts, new Map(), startsOf(index.getElements().map((e) => e.attributes)), []);
  const above: AboveShot[] = (record.above ?? []).map(({ row, over, at, seconds }, i) => ({ ...rows[i]!, seconds, row, over, at })).sort((a, b) => a.row - b.row || a.start - b.start);
  const about = aboutOf(html, name);
  const formats = formatsOf(record, width, height);
  const footage = await footageOf(io, name, record);
  const [player, history, first] = await Promise.all([
    // A format's root plays its shots' passes in their films' places: what's filmed for which format is part of what it plays.
    playerDocumentOf(io, name, html, sceneTexts, { formats, passes: footage.map((f) => [f.shot, f.passes.filter((p) => p.present).map((p) => p.format)]) }),
    historyOf(io, name),
    io.edits.first(name),
  ]);
  const detail: CompositionDetail = {
    name,
    ...about,
    producers: producersOf(record, about.meta),
    project: about.meta.project?.trim() || null,
    width,
    height,
    seconds: r3(shots.reduce((end, s) => Math.max(end, s.start + s.seconds), 0)),
    shots: shots.length,
    updatedAt: record.createdAt,
    role: roleOf(record, about.meta, (await io.store.readText(io.rel(name, RANGES)).catch(() => null)) !== null),
    ...withCut(about.meta),
    shotsInOrder: shots,
    ...(above.length ? { above } : {}),
    ...(settings.locked || settings.hidden ? { rows: settings } : {}),
    src: `/api/compositions/${name}/files/index.html`,
    folder: io.folder(name),
    source: record.source ?? null,
    footage,
    formats,
    ...(record.languages && record.languages.length > 1 ? { languages: record.languages } : {}),
    audio: await withLengths(io, audioOf(index.getElements(), await filesOf(io, name))),
    captions: null,
    player,
    history,
    // What made it: its log's first entry (352 R5).
    ...(first ? { madeBy: madeByOfEdit(first) } : {}),
  };
  // Where each anchor lands, each scene's hold, and the captions (HomeStudio#106).
  return withAnchors(io, name, detail, record, index);
}

/**
 * Each sound with the stretch of what it plays that its file holds, and how long what it plays is: its whole recording,
 * which a trim can bring back past the file (`reachSoundIn`), or the file's own end for any other sound, or once the
 * recording is gone from the library.
 */
async function withLengths(io: CompositionFolders, audio: CompositionAudio): Promise<CompositionAudio> {
  const recordings = new Map<string, number | null | undefined>();
  for (const recording of new Set(audio.clips.flatMap((c) => c.recording ?? []))) {
    const here = await resolveRef(io.refRoots, `${REFS}/library/${recording}`);
    const [folder, file] = recording.split("/");
    const info = here && (await io.store.readText(`library/${folder}/.meta/${file}.info.json`).catch(() => null));
    recordings.set(recording, here ? secondsSaid(info) : null);
  }
  const files = new Map(audio.files.map((f) => [f.file, f.seconds]));
  const clips = audio.clips.map((c) => {
    const held = files.get(c.file);
    const from = c.fileFrom ?? 0;
    const holds = typeof held === "number" ? { from, to: r3(from + held) } : undefined;
    const recording = c.recording ? recordings.get(c.recording) : undefined;
    const footageSeconds = recording ?? holds?.to;
    return { ...c, ...(holds ? { holds } : {}), ...(footageSeconds !== undefined ? { footageSeconds } : {}), ...(recording === null ? { recordingGone: true } : {}) };
  });
  return { ...audio, clips };
}

/** How long a recording's info file says it is; undefined when it says none, or doesn't read. */
function secondsSaid(info: string | null): number | undefined {
  try {
    const { seconds } = JSON.parse(info ?? "{}") as { seconds?: unknown };
    return typeof seconds === "number" ? seconds : undefined;
  } catch {
    return undefined;
  }
}

/** Where its edits stand, as Undo and Redo read them: the page asks for nothing more after an edit. */
async function historyOf(io: CompositionFolders, name: string): Promise<NonNullable<CompositionDetail["history"]>> {
  const [head, undo] = await Promise.all([io.edits.head(name), undoable(io, name)]);
  const redos = io.edits.redos(name);
  return { head, undo: undo?.subject ?? null, redo: redos[0]?.label ?? null, ...(undo ? { undoId: undo.id } : {}), redos };
}

/** What a scene says of its clip over its shot's: `data-clip-title` and `data-clip-about` on its host. */
export function sceneCopyOf(host: Readonly<Record<string, string>> | undefined): ClipCopy {
  const said = (v: string | undefined) => (v !== undefined && v.trim() !== "" ? v : null);
  return { title: said(host?.["data-clip-title"]), about: said(host?.["data-clip-about"]) };
}

/** What a scene's shot says of its clip, from its manifest: the producer's, or a brought-in project's copy of it (`producer` null). */
async function shotCopyOf(io: CompositionFolders, name: string, producerId: string | null, shot: string): Promise<ClipCopy> {
  if (!shot) return clipCopyOf(null);
  if (producerId === null) return clipCopyOf(manifestOf(io, name, shot));
  const producer = io.producerOf(producerId);
  const file = producer ? await shotFile(producer, shot, "manifest").catch(() => null) : null;
  if (!file) return clipCopyOf(null);
  return clipCopyOf(await readFile(file, "utf8").then((t) => JSON.parse(t) as unknown, () => null));
}
