import { readFile } from "node:fs/promises";
import type { CaseRef, CompositionDetail, LinkedChoice, LinkedFootage } from "@homestudio/contract/api";
import { findScene } from "@homestudio/contract/scenes";
import type { Experiment } from "@homestudio/contract";
import { REFS, shotRef } from "../refs";
import { definedIn, groupShots, placeShots, type Placed } from "../shot-case";
import { shotFile } from "../shots";
import { manifestOf } from "./brought-in";
import { footageTags, producerShotOf } from "./footage-src";
import { CompositionError, type CompositionFolders } from "./record";
import { passOf } from "./passes";
import { defaultSync, shotMoments } from "./shot-moments";
import { sceneRel } from "./root";
import type { FootageMoment } from "./script";

/**
 * Footage inside an authored scene that names its case (CONTEXT.md, "Authored scene"): a `<video>` or
 * still `<img>` of the scene's own file carrying `data-case="<producer>:<experiment>/<case>"`. The case
 * is the record (ADR 0002): its parameters are edited in the producer's store and filmed again, and the
 * new film lands as the `src` of every element naming that case, in every scene of the composition, as one change.
 */

/** `game:playtest/open-title` read as its producer and case; null for anything else. */
export function parseCaseRef(text: string): { producer: string; case: CaseRef } | null {
  const m = /^([a-z0-9][a-z0-9-]*):([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)$/.exec(text.trim());
  return m ? { producer: m[1]!, case: { experiment: m[2]!, case: m[3]! } } : null;
}

const TAG = /<(video|img)\b[^>]*>/gi;
const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, "i").exec(tag);
  return m ? m[1]! : null;
};
const num = (v: string | null, fallback: number) => (v !== null && Number.isFinite(Number(v)) ? Number(v) : fallback);

/** An element's attribute set to `value` (escaped), in place when it has one, else added at the tag's end. */
export function withAttr(tag: string, name: string, value: string): string {
  const escaped = value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  const at = new RegExp(`(\\s${name}\\s*=\\s*")[^"]*"`, "i");
  return at.test(tag) ? tag.replace(at, (_, head: string) => `${head}${escaped}"`) : tag.replace(/\s*\/?>$/, (end) => ` ${name}="${escaped}"${end}`);
}

/** Where an element keeps the cases it has played, as JSON: `{ ref, src }` each, the one it was made with first. */
export const ALTERNATIVES = "data-hs-alternatives";

/** The cases an element has played (`data-hs-alternatives`); undefined until another was chosen for it. */
export function alternativesIn(tag: string): { ref: string; src: string }[] | undefined {
  const raw = attr(tag, ALTERNATIVES);
  if (raw === null) return undefined;
  try {
    const parsed = JSON.parse(raw.replaceAll("&quot;", '"').replaceAll("&amp;", "&")) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    return parsed.flatMap((a: unknown) => {
      const { ref, src } = (a ?? {}) as { ref?: unknown; src?: unknown };
      return typeof ref === "string" && typeof src === "string" ? [{ ref, src }] : [];
    });
  } catch {
    return undefined;
  }
}

/** The producer's shot a reference names (`refs/shots/game/playtest/open-title/clip.mp4` → `playtest/open-title`), when it names one of `producer`'s. */
function shotOfSrc(src: string, producer: string): string | null {
  const at = producerShotOf(src);
  return at && at.producer === producer ? at.shot : null;
}

/** Each case an authored scene's file names, with the elements playing it, in the file's order. Its case's recipe and values are read after (`withCases`). */
export function linksIn(html: string, named: ReadonlyMap<string, string> = new Map()): LinkedFootage[] {
  const out = new Map<string, LinkedFootage>();
  for (const m of html.matchAll(TAG)) {
    const tag = m[0];
    const src = attr(tag, "src") ?? "";
    const ref = attr(tag, "data-case") ?? named.get(src) ?? null;
    const parsed = ref ? parseCaseRef(ref) : null;
    if (!ref || !parsed) continue;
    const kind = m[1]!.toLowerCase() as "video" | "img";
    let link = out.get(ref);
    if (!link) {
      link = { ref, producer: parsed.producer, case: parsed.case, recipe: null, values: null, saved: false, media: kind === "video" ? "clip" : "still", playing: shotOfSrc(src, parsed.producer), newest: null, outdated: null, elements: [] };
      out.set(ref, link);
    }
    const alternatives = alternativesIn(tag);
    const sync = attr(tag, "data-sync");
    link.elements.push({ id: attr(tag, "id") ?? "", tag: kind, src, start: num(attr(tag, "data-start"), 0), mediaStart: num(attr(tag, "data-media-start"), 0), rate: num(attr(tag, "data-playback-rate"), 1), duration: num(attr(tag, "data-duration"), 0), ...(sync ? { sync } : {}), ...(alternatives ? { alternatives } : {}) });
  }
  return [...out.values()];
}

/** What a case films with: its experiment's fixed values, its view's, then its own. */
export function caseValuesOf(experiment: Readonly<Experiment>, name: string): Record<string, unknown> | null {
  const c = experiment.cases?.find((x) => x.name === name);
  if (!c) return null;
  const view = c.view ? experiment.views?.[c.view] : undefined;
  return { ...(experiment.fixed ?? {}), ...(view ?? {}), ...c.set };
}

/** A film in an experiment's shot folder: the folder, the case it films, when it was filmed, and whether it is a format's pass of a case (`<case>-in-tall`). */
export interface FolderFilm {
  folder: string;
  case: string;
  at: string;
  pass: boolean;
}

/**
 * What a read of a composition reads of the producers, each once, shared by all its scenes and links: their
 * experiments; each experiment's shot folder (which case each folder films, and when); each shot's manifest and
 * moments; and each case's newest pass through a view. Hits and misses are both kept for the read.
 */
export interface CaseReads {
  experiments(producer: string): Promise<ReadonlyMap<string, Readonly<Experiment>>>;
  films(producer: string, experiment: string): Promise<FolderFilm[]>;
  /** Where each folder of an experiment's shots sits among its cases; null when the producer has no shots folder or it can't be read. */
  placed(producer: string, experiment: string): Promise<ReadonlyMap<string, Placed> | null>;
  manifest(producer: string, shot: string): Promise<Record<string, unknown> | null>;
  /** A shot's moments (`shotMoments`), its recipe found with a short wait (`io.recipeOfNow`). */
  moments(producer: string, shot: string): Promise<FootageMoment[]>;
  /** The newest film of a case's pass through a view (`<experiment>/<case>-in-<view>`, or a refilm of it) as `<experiment>/<folder>`; null when none is filmed. */
  pass(producer: string, ref: CaseRef, view: string): Promise<string | null>;
}

/** When a film was made as a time, whatever shape its `filmedAt` is written in; 0 for one that isn't a date. */
export const timeOf = (at: string): number => {
  const t = Date.parse(at);
  return Number.isNaN(t) ? 0 : t;
};

/** Films newest first by when they were filmed. */
export const newestFirst = (a: { at: string }, b: { at: string }) => timeOf(b.at) - timeOf(a.at) || b.at.localeCompare(a.at);

export function caseReads(io: CompositionFolders): CaseReads {
  const once = <T>(cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> => {
    if (!cache.has(key)) cache.set(key, read());
    return cache.get(key)!;
  };
  const experiments = new Map<string, Promise<ReadonlyMap<string, Readonly<Experiment>>>>();
  const of = (producer: string) => once(experiments, producer, () => io.files.experimentsSeen(producer).catch(() => new Map<string, Experiment>()));
  // Each experiment's shot folder read once: which case each folder films, and when.
  const groups = new Map<string, Promise<{ placed: ReadonlyMap<string, Placed>; films: FolderFilm[] } | null>>();
  const groupOf = (producer: string, experiment: string) =>
    once(groups, `${producer}/${experiment}`, async () => {
      const shotsDir = io.producerOf(producer)?.shotsDir;
      if (!shotsDir) return null;
      const folders = await groupShots(shotsDir, experiment).catch(() => null);
      if (!folders) return null;
      const defined = definedIn((await of(producer)).get(experiment));
      const placed = placeShots(folders, defined);
      const cases = new Set([...defined, ...[...placed.values()].map((p) => p.case)]);
      const films = folders.flatMap(({ folder, manifest }) => {
        const at = manifest && typeof manifest === "object" && typeof (manifest as { filmedAt?: unknown }).filmedAt === "string" ? (manifest as { filmedAt: string }).filmedAt : null;
        const p = placed.get(folder);
        return p && at ? [{ folder, case: p.case, at, pass: passOf(p.case, cases) !== null }] : [];
      });
      return { placed, films };
    });
  const manifests = new Map<string, Promise<Record<string, unknown> | null>>();
  const manifest = (producer: string, shot: string) =>
    once(manifests, `${producer}/${shot}`, async () => {
      const p = io.producerOf(producer);
      const file = p ? await shotFile(p, shot, "manifest") : null;
      const m = file ? await readFile(file, "utf8").then((t) => JSON.parse(t) as unknown, () => null) : null;
      return m && typeof m === "object" ? (m as Record<string, unknown>) : null;
    });
  const moments = new Map<string, Promise<FootageMoment[]>>();
  const passes = new Map<string, Promise<string | null>>();
  return {
    experiments: of,
    films: async (producer, experiment) => (await groupOf(producer, experiment))?.films ?? [],
    placed: async (producer, experiment) => (await groupOf(producer, experiment))?.placed ?? null,
    manifest,
    moments: (producer, shot) => once(moments, `${producer}/${shot}`, () => shotMoments(io, producer, shot, io.recipeOfNow).catch(() => [])),
    pass: (producer, ref, view) =>
      once(passes, `${producer}/${ref.experiment}/${ref.case}/${view}`, async () => {
        const kase = `${ref.case}-in-${view}`;
        const newest = ((await groupOf(producer, ref.experiment))?.films ?? []).filter((f) => f.case === kase).sort(newestFirst)[0];
        return newest ? `${ref.experiment}/${newest.folder}` : null;
      }),
  };
}

/** The links with their case's recipe and values, as the producer's store holds them now, its newest film, and whether the film playing is outdated. */
export async function withCases(io: CompositionFolders, name: string, links: LinkedFootage[], reads: CaseReads = caseReads(io)): Promise<LinkedFootage[]> {
  return Promise.all(
    links.map(async (l) => {
      const experiment = (await reads.experiments(l.producer)).get(l.case.experiment);
      const values = experiment ? caseValuesOf(experiment, l.case.case) : null;
      const films = (await reads.films(l.producer, l.case.experiment)).filter((f) => f.case === l.case.case).sort(newestFirst);
      const played = await playingManifest(io, name, l, reads);
      const at = typeof played?.filmedAt === "string" ? played.filmedAt : null;
      // On offer only when filmed after what plays: a copy of a take, or the take itself, isn't newer.
      const newest = films[0] && at !== null && timeOf(films[0].at) > timeOf(at) ? `${l.case.experiment}/${films[0].folder}` : null;
      const outdated = typeof played?.recipe === "string" && typeof played.commit === "string" ? await io.outdated(l.producer, { recipe: played.recipe, commit: played.commit }).catch(() => null) : null;
      const saved = values !== null;
      // Asked briefly: a producer not described yet leaves an unsaved case's recipe unknown, its values still the film's.
      const recipeOfFilm = !saved && typeof played?.recipe === "string" ? await io.recipeOfNow(l.producer, played.recipe).catch(() => null) : null;
      const filmValues = !saved && played?.parameters && typeof played.parameters === "object" ? (played.parameters as Record<string, unknown>) : null;
      // Each clip is cut on a moment: its own (`data-sync`), else the first event in the stretch of the film it plays itself
      // (elements naming one case can play different films of it). A still has no in-point, so no moment to cut on.
      const elements = await Promise.all(
        l.elements.map(async (e) => {
          const own = e.sync ?? null;
          const shot = own || e.tag === "img" ? null : shotOfSrc(e.src, l.producer);
          const sync = own ?? (shot ? defaultSync(await reads.moments(l.producer, shot), e) : null);
          return sync ? { ...e, sync } : e;
        }),
      );
      return { ...l, elements, saved, recipe: saved ? experiment!.recipe : (recipeOfFilm?.name ?? null), values: saved ? values : filmValues, newest, outdated };
    }),
  );
}

/** The manifest of what a link's first element plays: a producer's shot's, or a copy's in the composition (`.hyper/shots/<x>.js`); null when unknown. */
async function playingManifest(io: CompositionFolders, name: string, link: LinkedFootage, reads: CaseReads): Promise<Record<string, unknown> | null> {
  const read = (m: unknown) => (m && typeof m === "object" ? (m as Record<string, unknown>) : null);
  if (link.playing && io.producerOf(link.producer)) return reads.manifest(link.producer, link.playing);
  const copy = /^shots\/([^/]+)\//.exec(link.elements[0]?.src ?? "")?.[1];
  return copy ? read(manifestOf(io, name, copy)) : null;
}

/** Whether `shot` is a film of a linked footage's case, as its producer's shots folder places it. */
export async function isFilmOf(io: CompositionFolders, link: Pick<LinkedFootage, "producer" | "case">, shot: string): Promise<boolean> {
  const [group, folder, ...rest] = shot.split("/");
  const shotsDir = io.producerOf(link.producer)?.shotsDir;
  if (group !== link.case.experiment || !folder || rest.length || !shotsDir) return false;
  const placed = placeShots(await groupShots(shotsDir, group), definedIn((await io.files.experiments(link.producer)).get(group)));
  return placed.get(folder)?.case === link.case.case;
}

/**
 * The case a producer's shot films, as its experiment's shot folder places it (`placeShots`): a take's shot films its
 * take's case, a `<case>-<n>` folder beside its case (or of a case the experiment defines) films that case again, and
 * any other folder (a refilm `-re` among them) films a case of its own name. Null when the producer has no shots folder.
 */
export async function caseOfShot(io: CompositionFolders, producer: string, shot: string, reads: CaseReads = caseReads(io)): Promise<CaseRef | null> {
  const [experiment, folder, ...rest] = shot.split("/");
  if (!experiment || !folder || rest.length) return null;
  const placed = await reads.placed(producer, experiment);
  if (!placed) return null;
  return { experiment, case: placed.get(folder)?.case ?? folder };
}

/** The case each footage tag of a scene that names none plays, by its src: `t:exp/case`. A tag that names its case isn't in it. */
export async function namedRefs(io: CompositionFolders, html: string, reads: CaseReads = caseReads(io)): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const t of footageTags(html)) {
    if (t.attrs["data-case"] || out.has(t.attrs.src!)) continue;
    const c = await caseOfShot(io, t.producer, t.shot, reads);
    if (c) out.set(t.attrs.src!, `${t.producer}:${c.experiment}/${c.case}`);
  }
  return out;
}

/** An authored scene's linked footage, read from its file. */
export async function footageIn(io: CompositionFolders, name: string, slot: string, reads: CaseReads = caseReads(io)): Promise<LinkedFootage[]> {
  const record = await io.record(name);
  const s = record.shots.find((x) => x.slot === slot);
  if (!s) throw new CompositionError(404, `"${name}" has no scene "${slot}".`);
  if (!s.authored) return [];
  const html = (await io.store.readText(await sceneRel(io, name, slot))) ?? "";
  return withCases(io, name, linksIn(html, await namedRefs(io, html, reads)), reads);
}

/** The one link of a scene naming `ref`, or a 404 saying which it names. */
export async function linkOf(io: CompositionFolders, name: string, slot: string, ref: string): Promise<LinkedFootage> {
  const links = await footageIn(io, name, slot);
  const link = links.find((l) => l.ref === ref);
  if (!link) throw new CompositionError(404, `"${slot}" plays no footage of case ${ref}${links.length ? `: it names ${links.map((l) => l.ref).join(", ")}` : ": none of its elements names a case (data-case)"}.`);
  return link;
}

/**
 * A film of a linked case put in: every element of the scene naming `ref` plays it by reference (its
 * clip, or its still for an `<img>`), its other attributes as they were. With `everywhere`, every other
 * authored scene of the composition naming `ref` plays it too, as a refilm lands. One change Undo takes back.
 */
export function putLinked(io: CompositionFolders, name: string, slot: string, ref: string, filmed: string, everywhere = false): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const s = record.shots.find((x) => x.slot === slot);
    if (!s?.authored) throw new CompositionError(409, `"${slot}" isn't an authored scene.`);
    const parsed = parseCaseRef(ref);
    const producer = parsed ? io.producerOf(parsed.producer) : null;
    if (!parsed || !producer) throw new CompositionError(404, `No producer for case ${ref}.`);
    const [clip, still] = await Promise.all([shotFile(producer, filmed, "clip"), shotFile(producer, filmed, "still")]);
    if (!clip && !still) throw new CompositionError(404, `${parsed.producer} has no filmed shot "${filmed}".`);
    const slots = everywhere ? [slot, ...record.shots.filter((x) => x.authored && x.slot !== slot).map((x) => x.slot)] : [slot];
    const put: string[] = [];
    for (const at of slots) {
      const rel = await sceneRel(io, name, at);
      const html = (await io.store.readText(rel)) ?? "";
      const named = await namedRefs(io, html);
      let changed = 0;
      const next = html.replace(TAG, (tag, kind: string) => {
        if ((attr(tag, "data-case") ?? named.get(attr(tag, "src") ?? "")) !== ref) return tag;
        const file = kind.toLowerCase() === "img" ? (still ? "still.png" : null) : clip ? "clip.mp4" : null;
        if (!file) return tag;
        const src = shotRef(parsed.producer, filmed, file);
        changed += 1;
        return withAttr(attr(tag, "src") !== null ? tag.replace(/(\ssrc\s*=\s*")[^"]*"/i, (_, head: string) => `${head}${src}"`) : tag.replace(/^<(video|img)\b/i, (open) => `${open} src="${src}"`), "data-case", ref);
      });
      if (changed === 0 && at === slot) throw new CompositionError(409, `No element of "${slot}" naming ${ref} can play ${filmed}: it filmed ${clip ? "a clip" : "a still"}.`);
      if (next === html) continue;
      await io.store.writeText(rel, next);
      put.push(at);
    }
    if (put.length === 0) return io.read(name);
    return io.editRead(name, `Composition: ${name}, ${put.length === 1 ? `${put[0]}'s footage` : `the footage in ${put.join(", ")}`} of ${ref} plays the film ${filmed}`);
  });
}

/** The newest film of a case in its producer's shots folder, `<experiment>/<folder>`; null when it has none. */
async function newestOf(io: CompositionFolders, producer: string, ref: CaseRef): Promise<string | null> {
  const films = (await caseReads(io).films(producer, ref.experiment)).filter((f) => f.case === ref.case).sort(newestFirst);
  return films[0] ? `${ref.experiment}/${films[0].folder}` : null;
}

/**
 * One element of an authored scene made to play another case (or another film of its own): its `data-case` becomes
 * `ref` and its `src` the film `shot`, else the film of `ref` it played before, else that case's newest. What it
 * played is kept in its `data-hs-alternatives`, the one it was made with first, so it can always go back; nothing
 * else of the scene changes, and the producer's films are referred to, never copied. One change Undo takes back.
 */
export function chooseLinked(io: CompositionFolders, name: string, slot: string, choice: LinkedChoice): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const s = findScene(record.shots, slot)?.scene;
    if (!s) throw new CompositionError(404, `"${name}" has no scene "${slot}".`);
    if (!s.authored) throw new CompositionError(409, `"${slot}" isn't an authored scene: its footage is chosen with choose_scene_alternative.`);
    const parsed = parseCaseRef(choice.ref);
    const producer = parsed ? io.producerOf(parsed.producer) : null;
    if (!parsed || !producer) throw new CompositionError(404, `No producer for case ${choice.ref}.`);
    const rel = await sceneRel(io, name, slot);
    const html = (await io.store.readText(rel)) ?? "";
    const named = await namedRefs(io, html);
    const found = [...html.matchAll(TAG)].find((m) => attr(m[0], "id") === choice.element);
    if (!found) throw new CompositionError(404, `"${slot}" has no element "${choice.element}" playing footage.`);
    const tag = found[0];
    const now = attr(tag, "data-case") ?? named.get(attr(tag, "src") ?? "") ?? null;
    if (!now || !parseCaseRef(now)) throw new CompositionError(409, `#${choice.element} names no case (data-case), so it has no other case to play.`);
    const file = found[1]!.toLowerCase() === "img" ? ("still.png" as const) : ("clip.mp4" as const);
    const played = attr(tag, "src") ?? "";
    const held = alternativesIn(tag) ?? [];
    const kept = held.some((a) => a.ref === now && a.src === played) ? held : [...held, { ref: now, src: played }];
    let src: string;
    if (choice.shot) {
      if (!(await isFilmOf(io, parsed, choice.shot))) throw new CompositionError(409, `"${choice.shot}" isn't a film of case ${choice.ref}.`);
      src = shotRef(parsed.producer, choice.shot, file);
    } else {
      const before = kept.findLast((a) => a.ref === choice.ref)?.src;
      const newest = before ? null : await newestOf(io, parsed.producer, parsed.case);
      if (!before && !newest) throw new CompositionError(404, `Case ${choice.ref} has no film yet.`);
      src = before ?? shotRef(parsed.producer, newest!, file);
    }
    const shot = choice.shot ?? (src.startsWith(`${REFS}/shots/`) ? src.split("/").slice(3, -1).map(decodeURIComponent).join("/") : null);
    if (shot && !(await shotFile(producer, shot, file === "still.png" ? "still" : "clip"))) throw new CompositionError(404, `${parsed.producer} has no ${file === "still.png" ? "still" : "clip"} of "${shot}" for #${choice.element}.`);
    if (choice.ref === now && src === played) return io.read(name);
    const alternatives = kept.some((a) => a.ref === choice.ref && a.src === src) ? kept : [...kept, { ref: choice.ref, src }];
    const next = withAttr(withAttr(withAttr(tag, "data-case", choice.ref), "src", src), ALTERNATIVES, JSON.stringify(alternatives));
    await io.store.writeText(rel, html.replace(tag, () => next));
    return io.editRead(name, `Composition: ${name}, ${slot}'s #${choice.element} plays case ${choice.ref}${shot ? `, its film ${shot}` : ""}`);
  });
}
