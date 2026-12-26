import { copyFile, cp, lstat, mkdir, readdir, readlink, rm, writeFile } from "node:fs/promises";
import { pruneSnapshots } from "../storage";
import { scratchDir } from "../scratch";
import path from "node:path";
import { CAROUSEL_SIZE } from "@homestudio/contract/carousel";
import type { CompositionDetail, CompositionFormat, FramingEdit, FramingElement, FramingScene, LostSpan } from "@homestudio/contract/api";
import { runtimeScript } from "@homestudio/runtime/bundle";
import { linkRefs, REFS, resolveRef, shotRef } from "../refs";
import { linkOrCopy } from "../links";
import { MADE } from "../store";
import { footageOf } from "./footage";
import { filmReads } from "./film-data";
import { pictureSize as imageSizeOfFile } from "../media";
import { filmRefOf, footageTags, producerShotOf } from "./footage-src";
import { autoFor, cameraSpans, framedCopy, type ImageSizeOf } from "./frame-build";
import { formatValues, framedTags, type FramedTag, setFormatValues } from "./framing";
import { caseReads, namedRefs, parseCaseRef } from "./linked-footage";
import { filmableAtSize, passOutdated } from "./pass-needs";
import { viewFor, withLinkedPasses, withPasses } from "./passes";
import { fitHosts, formatHtml, formatId, formatScene, HYPER } from "./project";
import { CompositionError, type CompositionFolders, formatsOf, r3, sizeOf } from "./record";
import { isClipHost, ROW, startsOf } from "./root";
import { programFile } from "../program-root";
import { languageScene, languagesOf, splitKey, withLanguage } from "./languages";

/**
 * A composition's formats (ADR 0003): its own shape, `index.html`'s, and the others it renders in.
 * Every format plays the same cut; a format other than its own plays copies of the scenes sized for it,
 * with its own framing of each framed element and a shot's pass in the film's place where it has one.
 */

/**
 * Adds a shape it renders in. Only `composition.json` changes: every format plays the same files. `kind: "stills"` adds the
 * carousel instead (1080x1350, rendered to slides): its id is its shape's, 4x5, so every route that names a format takes it.
 */
export function addFormat(io: CompositionFolders, name: string, width: number, height: number, kind?: "stills"): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.record(name);
    const own = await io.ownSize(name);
    if (kind === "stills" && (width !== CAROUSEL_SIZE.width || height !== CAROUSEL_SIZE.height)) throw new CompositionError(400, `A carousel is ${CAROUSEL_SIZE.width}x${CAROUSEL_SIZE.height}, not ${width}x${height}.`);
    const format: CompositionFormat = { id: formatId(width, height), width, height, ...(kind === "stills" ? { kind, stills: { perSlide: 3 } } : {}) };
    if (formatsOf(record, own.width, own.height).some((f) => f.id === format.id)) throw new CompositionError(409, `"${name}" renders in ${format.id} already.`);
    record.formats = [...(record.formats ?? []).filter((f) => f.id !== formatId(own.width, own.height)), format];
    await io.writeRecord(name, record);
    await io.ignoreCopies();
    return io.editRead(name, `Composition: ${name}, ${kind === "stills" ? "a carousel" : `in ${format.id}`} too`);
  });
}

/** Takes a shape away; its own (`index.html`'s) stays. */
export function removeFormat(io: CompositionFolders, name: string, id: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.record(name);
    const own = await io.ownSize(name);
    if (id === formatId(own.width, own.height)) throw new CompositionError(409, `${id} is "${name}"'s own shape, the one its index.html is laid out in.`);
    if (!(record.formats ?? []).some((f) => f.id === id)) throw new CompositionError(404, `"${name}" doesn't render in ${id}.`);
    record.formats = (record.formats ?? []).filter((f) => f.id !== id);
    await io.writeRecord(name, record);
    await rm(io.store.path(io.rel(name, `index.${id}.html`)), { force: true });
    return io.editRead(name, `Composition: ${name}, no longer in ${id}`);
  });
}

/** The files a root or a scene's file hosts, by the path each host names, once each. */
const srcsOf = (html: string) => [...new Set([...html.matchAll(/\bdata-composition-src="([^"]+)"/g)].map((m) => m[1]!))];

/**
 * The size of the picture a scene's `<img src>` names, read from its file once per build: a producer's file by
 * reference, else a file in the composition's folder; null for a URL, a path out of the folder, or what isn't a picture.
 */
function imageSizes(io: CompositionFolders, name: string): ImageSizeOf {
  const known = new Map<string, Promise<{ width: number; height: number } | null>>();
  const read = async (src: string): Promise<{ width: number; height: number } | null> => {
    if (/^[a-z][a-z0-9+.-]*:|^\/|\.\./i.test(src)) return null;
    let clean: string;
    try {
      clean = src.split(/[?#]/)[0]!.split("/").map(decodeURIComponent).join("/");
    } catch {
      return null;
    }
    if (clean.startsWith(`${REFS}/`)) {
      const file = await resolveRef(io.refRoots, clean);
      return file ? imageSizeOfFile(file) : null;
    }
    // A scene names a file from the composition's folder, or from the folder its scenes sit in.
    return (await imageSizeOfFile(io.store.path(io.rel(name, clean)))) ?? imageSizeOfFile(io.store.path(io.rel(name, `compositions/${clean}`)));
  };
  return (src) => known.get(src) ?? known.set(src, read(src)).get(src)!;
}

/** A holding scene's file: one that hosts scenes of the composition's own (`compositions/…`), where a scene's own file hosts only references. */
const holdsScenes = (html: string) => /\bdata-composition-src="compositions\//.test(html);

/**
 * The root a format plays: `index.html` at its size, saying its format. Null for a format it doesn't have.
 * A format other than its own plays copies of its scenes sized for it, made now in `homestudio-made/formats/<id>/`
 * (git-ignored): HyperFrames sizes a scene's host from the scene's own root.
 *
 * `id` may name a language too (ADR 0008), `16x9.es` (`.es` for its own format): the language pass runs before the
 * format's, in copies under `homestudio-made/formats/16x9.es/`, made even in its own shape for each scene the language changes,
 * and the root says the language on `<html lang>`. Null for a language it doesn't speak.
 */
export async function formatRoot(io: CompositionFolders, name: string, id?: string): Promise<{ format: CompositionFormat; language: string | null; html: string } | null> {
  const record = await io.record(name);
  const index = (await io.store.readText(io.rel(name, "index.html"))) ?? "";
  const own = sizeOf(index);
  const asked = splitKey(id ?? "");
  const format = formatsOf(record, own.width, own.height).find((f) => (asked.format ? f.id === asked.format : true));
  if (!format) return null;
  const languages = languagesOf(record, index);
  const language = asked.language?.toLowerCase();
  if (language !== undefined && !languages.includes(language)) return null;
  const spoken = (text: string) => (language ? languageScene(text, language, languages[0]!) : text);
  const html = language ? withLanguage(spoken(index), language) : index;
  const dir = language ? `${format.id}.${language}` : format.id;
  // Where these copies were before HyperFrames refused scene files in a hidden folder: old ones only name footage that may be gone.
  await rm(io.store.path(io.rel(name, ".hyper/formats")), { recursive: true, force: true });
  const scenes: Record<string, string> = {};
  // How big each scene's copy for this format is laid out, by the copy's path: what a host's fit is made true from (HomeStudio#131).
  const sizes: Record<string, { width: number; height: number }> = {};
  if (format.width === own.width && format.height === own.height && language) {
    // Its own shape in a language: a copy of each scene the language changes (or that hosts one it changes); the rest play as written.
    const same = new Set<string>();
    const copyOf = async (src: string, depth: number): Promise<string | null> => {
      if (/^[a-z]+:|^\/|\.\./.test(src) || same.has(src)) return null;
      if (scenes[src]) return scenes[src]!;
      const read = await io.store.readText(io.rel(name, src));
      if (read === null) return null;
      let scene = read;
      for (const inner of depth < 20 ? srcsOf(scene) : []) {
        const copied = await copyOf(inner, depth + 1);
        if (copied) scene = scene.replaceAll(`data-composition-src="${inner}"`, `data-composition-src="${copied}"`);
      }
      scene = spoken(scene);
      if (scene === read) {
        same.add(src);
        return null;
      }
      const copy = `${MADE}/formats/${dir}/${src}`;
      await io.store.writeText(io.rel(name, copy), scene);
      return (scenes[src] = copy);
    };
    for (const src of srcsOf(html)) await copyOf(src, 0);
  } else if (format.width !== own.width || format.height !== own.height) {
    // The shots filmed for this format play their pass in the film's place.
    const passed = (await footageOf(io, name, record)).filter((f) => f.passes.some((p) => p.format === format.id && p.present)).map((f) => f.shot);
    const data = filmReads(io).film;
    const imageSize = imageSizes(io, name);
    const view = viewFor(format);
    // Each linked case's pass through this format's view, filmed in its producer's store (`<experiment>/<case>-in-<view>`), by the src it plays.
    // The producers' shot folders are read once for the whole build: a case's pass is looked up once, found or not.
    const reads = caseReads(io);
    const passes = new Map<string, string>();
    const learnPasses = async (text: string) => {
      const named = await namedRefs(io, text, reads);
      for (const t of footageTags(text)) {
        const ref = t.attrs["data-case"] ?? named.get(t.attrs.src!);
        const c = ref ? parseCaseRef(ref) : null;
        if (!c || !io.producerOf(c.producer) || passes.has(t.attrs.src!)) continue;
        const filmed = await reads.pass(c.producer, c.case, view.name);
        if (filmed) passes.set(t.attrs.src!, shotRef(c.producer, filmed, t.tag === "img" ? "still.png" : "clip.mp4"));
      }
    };
    // The cue runtime plays Auto's paths; an older composition keeps an older script, without `frame`, so today's replaces it whenever it differs.
    const runtime = await runtimeScript(programFile("cues"));
    if ((await io.store.readText(io.rel(name, HYPER.cues))) !== runtime) await io.store.writeText(io.rel(name, HYPER.cues), runtime);
    // Each scene's copy, a holding scene's with its scenes' copies under it, its hosts pointed at them.
    const copyOf = async (src: string, depth: number): Promise<string | null> => {
      if (/^[a-z]+:|^\/|\.\./.test(src)) return null;
      if (scenes[src]) return scenes[src]!;
      let scene = await io.store.readText(io.rel(name, src));
      if (scene === null) return null;
      await learnPasses(scene);
      for (const inner of depth < 20 ? srcsOf(scene) : []) {
        const copied = await copyOf(inner, depth + 1);
        if (copied) scene = scene.replaceAll(`data-composition-src="${inner}"`, `data-composition-src="${copied}"`);
      }
      const copy = `${MADE}/formats/${dir}/${src}`;
      // In order: the language, the format, the composition's own passes, the linked passes, then Auto.
      const formatted = withPasses(formatScene(spoken(scene), own, format), passed, format.id);
      sizes[copy] = sizeOf(formatted);
      const linked = withLinkedPasses(formatted, (src) => passes.get(src) ?? null);
      const framed = await framedCopy(linked, format, data, imageSize);
      // A scene that holds scenes is a picture of the format's size hosting scenes, as the root is, so its hosts' fits are made true in it too.
      await io.store.writeText(io.rel(name, copy), holdsScenes(scene) ? fitHosts(framed.html, format, sizes) : framed.html);
      return (scenes[src] = copy);
    };
    for (const src of srcsOf(html)) await copyOf(src, 0);
  }
  return { format, language: language ?? null, html: formatHtml(html, own, format, scenes, sizes) };
}

/**
 * Writes a format's root beside `index.html` as `index.<id>.html` (git-ignored; `index.16x9.es.html` for a language, ADR 0008),
 * for the renderer to render; the renders lane removes it once the render ends. Answers its file name.
 */
export async function writeFormatRoot(io: CompositionFolders, name: string, id: string): Promise<string> {
  const root = await formatRoot(io, name, id);
  if (!root) throw new CompositionError(404, `"${name}" doesn't render in ${id}.`);
  const file = `index.${root.format.id}${root.language ? `.${root.language}` : ""}.html`;
  await io.store.writeText(io.rel(name, file), root.html);
  return file;
}

/**
 * Pictures of a format at given seconds (HyperFrames' snapshot reads only `index.html`): a scratch
 * folder links every file of the project but its roots, and holds the format's root as its `index.html`.
 * The pictures land in `.hyper/snapshots/<format>-<time>/` (git-ignored), named relative to the folder.
 */
export async function snapshot(io: CompositionFolders, name: string, id: string | undefined, at: number[], take: (folder: string, at: number[], out: string) => Promise<string[]>, p: Pick<typeof path, "relative" | "sep"> = path): Promise<{ format: string; files: string[] }> {
  const root = await formatRoot(io, name, id);
  if (!root) throw new CompositionError(404, `"${name}" doesn't render in ${id}.`);
  const folder = io.folder(name);
  // What it refers to is linked in for the length of the snapshot (ADR 0005), before the scratch folder links the project's entries.
  const unlink = await linkRefs(folder, io.refRoots, false, [root.html]);
  const scratch = await scratchDir(`snapshot-${name}`);
  try {
    for (const entry of await readdir(folder)) {
      if (entry === "index.html" || /^index\..+\.html$/.test(entry)) continue;
      // The scene files, and what a run linked into refs/ (links as links), go in as real files: HyperFrames' bundler skips a
      // sub-composition reached through a link, and a composition holding another reaches the inner one's through both (HomeStudio#115).
      if (entry === REFS) await refsBeside(path.join(folder, REFS), path.join(scratch, REFS));
      else if (entry === MADE || entry === "compositions") await cp(path.join(folder, entry), path.join(scratch, entry), { recursive: true, verbatimSymlinks: true });
      else await linkOrCopy(path.join(folder, entry), path.join(scratch, entry));
    }
    await writeFile(path.join(scratch, "index.html"), root.html);
    const rel = `.hyper/snapshots/${root.format.id}-${Date.now().toString(36)}`;
    await mkdir(path.join(folder, rel), { recursive: true });
    const written = await take(scratch, at, path.join(folder, rel));
    // Only the newest few are kept (696): one composition had piled up 552 MB of them.
    await pruneSnapshots(folder).catch(() => undefined);
    const files = written.length ? written.map((f) => p.relative(folder, f).split(p.sep).join("/")) : (await readdir(path.join(folder, rel))).map((f) => `${rel}/${f}`);
    return { format: root.format.id, files: files.filter((f) => !f.startsWith("..")).sort() };
  } finally {
    await rm(scratch, { recursive: true, force: true });
    await unlink();
  }
}

/** A composition's `refs/` again in a snapshot's folder: links as links, files as copies, but for a second name a render under way put in: a link, as its copy would be all of the footage. */
async function refsBeside(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const [at, beside] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isDirectory()) await refsBeside(at, beside);
    else if (entry.isSymbolicLink()) await linkOrCopy(path.resolve(from, await readlink(at)), beside);
    else if ((await lstat(at)).nlink > 1) await linkOrCopy(at, beside);
    else await copyFile(at, beside);
  }
}

/** An attribute by its whole name: `id` isn't the end of `data-hf-id`, which the SDK writes before it. */
const attrOf = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/**
 * Where a footage element plays, in the composition's seconds: its duration, else to the scene's end; with where in its film it
 * starts (`mediaStart`) and how fast it plays it. What a stretch of its film Auto can't hold is mapped to the cut by it.
 */
function playsOf(attrs: Record<string, string>, tag: string, start: number): { mediaStart: number; rate: number; playsFrom: number; playsTo: number } {
  const start0 = Number(attrs["data-start"] ?? 0) || 0;
  const mediaStart = Number(attrs["data-media-start"] ?? 0) || 0;
  const rate = Number(attrs["data-playback-rate"] ?? 1) || 1;
  const duration = Number(attrs["data-duration"] ?? NaN);
  const seconds = Number(attrOf(tag, "data-duration") ?? 0);
  const playsFrom = start + start0;
  const playsTo = Number.isFinite(duration) ? playsFrom + duration : seconds > 0 ? start + seconds : Infinity;
  return { mediaStart, rate, playsFrom, playsTo };
}

/** A scene a composition plays: its host's tag, its file and text, its slot and where it starts in the composition's seconds. */
interface PlayedScene {
  tag: string;
  src: string;
  html: string;
  slot: string;
  start: number;
}

/** The scenes a composition plays, any level down and in the rows above: a holding scene's own walked into in its place, the caption track (HomeStudio#106) left out. Reads the files only. */
async function playedScenes(io: CompositionFolders, name: string): Promise<PlayedScene[]> {
  const index = (await io.store.readText(io.rel(name, "index.html"))) ?? "";
  const out: PlayedScene[] = [];
  /** A file's scenes from `offset` seconds of the composition: a holding scene's own, any level down, by where they play. */
  const walk = async (text: string, offset: number, depth: number): Promise<void> => {
    const tags = [...text.matchAll(/<[a-zA-Z][^<>]*\bdata-composition-src="[^"]*"[^<>]*>/g)].map((m) => m[0]).filter((t) => isClipHost({ "data-composition-src": attrOf(t, "data-composition-src") ?? "", "data-track-kind": attrOf(t, "data-track-kind") ?? "", [ROW]: attrOf(t, ROW) ?? "" }));
    const startOf = startsOf((text.match(/<[a-zA-Z][^<>]*>/g) ?? []).map((t) => ({ id: attrOf(t, "id"), "data-start": attrOf(t, "data-start"), "data-duration": attrOf(t, "data-duration") })));
    for (const tag of tags) {
      const src = attrOf(tag, "data-composition-src")!;
      if (/^[a-z]+:|^\/|\.\./.test(src)) continue;
      const html = await io.store.readText(io.rel(name, src));
      if (html === null) continue;
      const slot = attrOf(tag, "id") ?? attrOf(tag, "data-composition-id") ?? src;
      const start = r3(offset + startOf(slot));
      if (depth < 20 && holdsScenes(html)) {
        await walk(html, start, depth + 1);
        continue;
      }
      out.push({ tag, src, html, slot, start });
    }
  };
  await walk(index, 0, 0);
  return out;
}

/**
 * Each scene's framed elements (ADR 0003), in the cut's order: what each frames, its shared target and
 * room, every format's own, and the film it frames with the regions to aim at.
 */
export async function framing(io: CompositionFolders, name: string): Promise<FramingScene[]> {
  const record = await io.record(name);
  const recordings = filmReads(io);
  const data = recordings.film;
  const shape = await io.ownSize(name);
  // The formats other than its own, which Auto frames: its own plays the scenes as they are.
  const others = formatsOf(record, shape.width, shape.height).filter((f) => f.id !== formatId(shape.width, shape.height));
  // The producers' experiments and shot folders, each case's passes and Auto's paths are read and worked out once for the whole list.
  const reads = caseReads(io);
  const films = new Map<string, Promise<{ film: FramingElement["film"]; regions: string[] }>>();
  const filmFor = (shot: string) => {
    if (!films.has(shot)) films.set(shot, filmOf(io, name, shot));
    return films.get(shot)!;
  };
  /**
   * A library recording's footage element: the regions its people track says (P1 and on, with the owner's names and links, which are
   * `regionLabels`), the film's size, and where each other format's crop can't hold the action, worked out as it is for a producer's.
   * A recording has no case, so no pass to film again. Auto frames it when it sits in a slot's camera too, as the camera's view at rest.
   */
  const recordingElement = async (f: FramedTag, recording: string, played: ReturnType<typeof playsOf>): Promise<FramingElement> => {
    const film = await data({ kind: "recording", recording });
    const { mediaStart, rate, playsFrom, playsTo } = played;
    const values = formatValues(f.attrs);
    const losesAction: Record<string, LostSpan[]> = {};
    const passes: Record<string, boolean> = {};
    const needsPass: Record<string, boolean> = {};
    const pass: Record<string, { shot: string; outdated: boolean } | null> = {};
    for (const fmt of others) {
      passes[fmt.id] = false;
      needsPass[fmt.id] = false;
      pass[fmt.id] = null;
      losesAction[fmt.id] = (film ? autoFor(f.attrs, fmt, film).lost : [])
        .map((l) => ({ from: Math.max(playsFrom + (l.from - mediaStart) / rate, playsFrom), to: Math.min(playsFrom + (l.to - mediaStart) / rate, playsTo) }))
        .filter((l) => l.to > l.from)
        .map((l) => ({ from: r3(l.from), to: r3(l.to) }));
    }
    const seen = new Set<string>();
    for (const row of film?.rows ?? []) for (const [k, v] of Object.entries((row.regions ?? {}) as Record<string, unknown>)) if (v) seen.add(k);
    return {
      index: f.index,
      kind: "footage",
      label: f.attrs.id ? `#${f.attrs.id}` : recording.split("/")[1]!,
      shot: null,
      element: f.attrs.id ?? "",
      ref: null,
      shared: { target: f.attrs["data-target"] || null, pad: f.attrs["data-pad"] !== undefined && f.attrs["data-pad"] !== "" ? Number(f.attrs["data-pad"]) : null },
      formats: Object.fromEntries(Object.entries(values).map(([fmt, v]) => [fmt, { ...(v.target !== undefined ? { target: v.target } : {}), ...(v.pad !== undefined ? { pad: Number(v.pad) } : {}) }])),
      film: film ? { width: film.width, height: film.height } : null,
      regions: [...seen].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
      regionLabels: await recordings.names(recording),
      losesAction,
      passes,
      media: "clip",
      needsPass,
      pass,
    };
  };
  const scenes: FramingScene[] = [];
  for (const { tag, src, html, slot, start } of await playedScenes(io, name)) {
    const framed = framedTags(html);
    const named = await namedRefs(io, html, reads);
    const cameras = cameraSpans(html);
    // A cue without its own shot frames the scene's first.
    const firstShot = framed.find((f) => f.attrs["data-shot"])?.attrs["data-shot"] ?? slot;
    const elements: FramingElement[] = [];
    for (const f of framed) {
      if (f.kind === "footage") {
        const ref_ = filmRefOf(f.attrs.src ?? "");
        const played = playsOf(f.attrs, tag, start);
        // A library recording's clip: its film is the regions its people were found as, and a slot's camera holds it, so Auto's path is the camera's view at rest.
        if (ref_?.kind === "recording") {
          elements.push(await recordingElement(f, ref_.recording, played));
          continue;
        }
        // A recipe slot's footage sits in its camera: the slot's own cues frame it per format, Auto doesn't (its `index` stays its place among the framed).
        if (cameras.some(([from, to]) => f.at >= from && f.at < to)) continue;
        const at = producerShotOf(f.attrs.src ?? "");
        if (!at) continue;
        const film = await data({ kind: "shot", producer: at.producer, shot: at.shot });
        const ref = f.attrs["data-case"] ?? named.get(f.attrs.src ?? "") ?? null;
        const { mediaStart, rate, playsFrom, playsTo } = played;
        const values = formatValues(f.attrs);
        const c = ref ? parseCaseRef(ref) : null;
        const producer = c ? io.producerOf(c.producer) : null;
        const losesAction: Record<string, LostSpan[]> = {};
        const passes: Record<string, boolean> = {};
        const needsPass: Record<string, boolean> = {};
        const pass: Record<string, { shot: string; outdated: boolean } | null> = {};
        // A clip made at a size can be filmed again at a format's; a still, or a clip with no case, is framed by crop.
        const media = f.tag === "img" ? "still" : "clip";
        const filmable = media === "clip" && !!c && !!producer && filmableAtSize(await reads.manifest(c!.producer, at.shot));
        // What the case films with now (its experiment's fixed values under its own), which a pass is outdated against.
        const experiment = c && producer ? (await reads.experiments(c.producer)).get(c.case.experiment) : undefined;
        const kase = experiment?.cases?.find((x) => x.name === c?.case.case);
        const want = kase ? { ...(experiment!.fixed ?? {}), ...kase.set } : null;
        for (const fmt of others) {
          // The pass of the element's case through the format's view, filmed in its producer's store: the format plays it, framed by its own camera.
          const shot = c && producer ? await reads.pass(c.producer, c.case, viewFor(fmt).name) : null;
          const passed = shot !== null;
          passes[fmt.id] = passed;
          const outdated = shot ? passOutdated(want, await reads.manifest(c!.producer, shot), new Set(["size", "lens", ...Object.keys(experiment?.views?.[viewFor(fmt).name] ?? {})])) : false;
          pass[fmt.id] = shot ? { shot, outdated } : null;
          needsPass[fmt.id] = filmable && (!shot || outdated);
          // What the build does (`autoFor`): the format's own target, else the shared one.
          const path_ = film && !passed ? autoFor(f.attrs, fmt, film) : null;
          losesAction[fmt.id] = (path_?.lost ?? [])
            .map((l) => ({ from: Math.max(playsFrom + (l.from - mediaStart) / rate, playsFrom), to: Math.min(playsFrom + (l.to - mediaStart) / rate, playsTo) }))
            .filter((l) => l.to > l.from)
            .map((l) => ({ from: r3(l.from), to: r3(l.to) }));
        }
        elements.push({
          index: f.index,
          kind: "footage",
          label: f.attrs.id ? `#${f.attrs.id}` : at.shot,
          shot: at.shot,
          element: f.attrs.id ?? "",
          ref,
          shared: { target: f.attrs["data-target"] || null, pad: f.attrs["data-pad"] !== undefined && f.attrs["data-pad"] !== "" ? Number(f.attrs["data-pad"]) : null },
          formats: Object.fromEntries(Object.entries(values).map(([fmt, v]) => [fmt, { ...(v.target !== undefined ? { target: v.target } : {}), ...(v.pad !== undefined ? { pad: Number(v.pad) } : {}) }])),
          film: film ? { width: film.width, height: film.height } : null,
          regions: film ? [...new Set(film.rows.flatMap((r) => Object.entries((r.regions ?? {}) as Record<string, unknown>).filter(([, v]) => v).map(([k]) => k)))].sort() : [],
          losesAction,
          passes,
          media,
          needsPass,
          pass,
        });
        continue;
      }
      const shot = f.attrs["data-shot"] ?? firstShot;
      const own = formatValues(f.attrs);
      elements.push({
        index: f.index,
        kind: f.kind,
        label: f.kind === "zoom" ? (f.attrs.id ?? `zoom ${f.index + 1}`) : shot,
        shot,
        shared: { target: f.attrs["data-target"] || null, pad: f.attrs["data-pad"] !== undefined && f.attrs["data-pad"] !== "" ? Number(f.attrs["data-pad"]) : null },
        formats: Object.fromEntries(Object.entries(own).map(([fmt, v]) => [fmt, { ...(v.target !== undefined ? { target: v.target } : {}), ...(v.pad !== undefined ? { pad: Number(v.pad) } : {}) }])),
        ...(await filmFor(shot)),
      });
    }
    scenes.push({ src, slot, start, seconds: Number(attrOf(tag, "data-duration") ?? 0), elements });
  }
  return scenes.sort((a, b) => a.start - b.start);
}

/**
 * One format's own framing of one element: its target and room, or none (null), so it plays the shared
 * one. Only a format other than the composition's own: its own plays the scenes as they are, so these
 * never change the cut, and a brought-in project may take them too.
 */
export function setFraming(io: CompositionFolders, name: string, edit: FramingEdit): Promise<FramingScene[]> {
  return io.one(name, async () => {
    const record = await io.record(name);
    const own = await io.ownSize(name);
    if (edit.format === formatId(own.width, own.height)) throw new CompositionError(409, `${edit.format} is "${name}"'s own shape: its framing is the scenes' own, edited in them.`);
    if (!formatsOf(record, own.width, own.height).some((f) => f.id === edit.format)) throw new CompositionError(404, `"${name}" doesn't render in ${edit.format}.`);
    // The scene must be one the composition plays: its files are read, nothing worked out.
    if (/^[a-z]+:|^\/|\.\./.test(edit.src) || !(await playedScenes(io, name)).some((s) => s.src === edit.src)) throw new CompositionError(404, `"${name}" plays no scene "${edit.src}".`);
    const html = await io.store.readText(io.rel(name, edit.src));
    if (html === null) throw new CompositionError(404, `${edit.src} isn't in "${name}".`);
    if (edit.target !== undefined && edit.target !== null && !/^(rect:\d+(\.\d+)?(,\d+(\.\d+)?){3}|[a-z][\w-]*(\+[a-z][\w-]*)*)$/i.test(edit.target)) {
      throw new CompositionError(400, `"${edit.target}" isn't a target: rect:x,y,w,h in film pixels, or region names joined by +.`);
    }
    let next: string;
    try {
      next = setFormatValues(html, edit.index, edit.format, { target: edit.target, pad: edit.pad === undefined || edit.pad === null ? edit.pad : String(edit.pad) });
    } catch {
      throw new CompositionError(404, `${edit.src} has no framed element ${edit.index}.`);
    }
    await io.store.writeText(io.rel(name, edit.src), next);
    await io.edit(name, `Composition: ${name}, ${edit.src.split("/").pop()} framed for ${edit.format}`);
    return framing(io, name);
  });
}

/** The film a shot of the composition shows: its size, and the regions its data track records. */
export async function filmOf(io: CompositionFolders, name: string, shot: string): Promise<{ film: FramingElement["film"]; regions: string[] }> {
  const data = (await io.store.readText(io.rel(name, `.hyper/shots/${shot}.js`))) ?? (await io.store.readText(io.rel(name, `shots/${shot}/data.js`)));
  if (!data) return { film: null, regions: [] };
  try {
    const json = data.slice(data.indexOf("=", data.indexOf("]")) + 1).trim().replace(/;$/, "");
    const parsed = JSON.parse(json) as { manifest?: { width?: number; height?: number }; width?: number; height?: number; rows?: { regions?: Record<string, unknown> }[] };
    const width = Number(parsed.manifest?.width ?? parsed.width) || 0;
    const height = Number(parsed.manifest?.height ?? parsed.height) || 0;
    const regions = new Set<string>();
    for (const row of parsed.rows ?? []) for (const [k, v] of Object.entries(row.regions ?? {})) if (v) regions.add(k);
    return { film: width && height ? { width, height } : null, regions: [...regions].sort() };
  } catch {
    return { film: null, regions: [] };
  }
}
