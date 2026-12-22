import type { CompositionDetail, FootageCandidate, FootageCandidates, SwapAnswer, SwapFootage } from "@homestudio/contract/api";
import { findScene } from "@homestudio/contract/scenes";
import { shotRef } from "../refs";
import { definedIn } from "../shot-case";
import { shotFile } from "../shots";
import { attrsOf, producerShotOf } from "./footage-src";
import { ALTERNATIVES, alternativesIn, caseOfShot, caseReads, footageIn, linksIn, namedRefs, timeOf, withAttr, withCases } from "./linked-footage";
import { passOf } from "./passes";
import { CompositionError, type CompositionFolders } from "./record";
import { sceneRel } from "./root";
import { syncedMediaStart } from "./shot-moments";

/**
 * Swapping a clip for another shot of its recipe (spec Goals 12–14): the shots on offer for one footage
 * element, ranked (other films of its case, other cases of its experiment, other experiments of the
 * recipe; kept first, then newest), and the swap, which keeps the element's sync moment on its second
 * by moving its in-point. Builds on top: what it played stays a choice (`data-hs-alternatives`).
 */

const GROUPS: FootageCandidate["group"][] = ["case", "experiment", "recipe"];
/** Candidates on offer per group, so the experiment's and the recipe's always show. */
const LIMIT = 20;

/** The producer's shot an element plays itself (elements naming one case can play different films of it); null when it plays no shot of `producer`. */
const ownShot = (src: string, producer: string): string | null => {
  const at = producerShotOf(src);
  return at && at.producer === producer ? at.shot : null;
};

/** `fn` over `items`, at most `limit` at once, in order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

/** The shots one footage element can swap to, ranked, each saying if it has the element's sync moment. */
export async function footageCandidates(io: CompositionFolders, name: string, slot: string, element: string): Promise<FootageCandidates> {
  // One read of the producers for the scene's footage and the candidates: their shot folders, manifests and moments.
  const reads = caseReads(io);
  const links = await footageIn(io, name, slot, reads);
  const link = links.find((l) => l.elements.some((e) => e.id === element));
  const el = link?.elements.find((e) => e.id === element);
  if (!link || !el) throw new CompositionError(404, `"${slot}" has no footage element "${element}".`);
  const playing = ownShot(el.src, link.producer);
  const experiments = await reads.experiments(link.producer);
  const review = await io.files.review(link.producer).catch(() => ({}) as Record<string, "kept" | "dropped">);
  const recipe = link.recipe;
  const found: { shot: string; ref: string; group: FootageCandidate["group"]; at: string }[] = [];
  // A format's pass of a case (`<case>-in-tall`) is that case filmed for another shape, played by the format's build: not a shot to cut with.
  for (const f of await reads.films(link.producer, link.case.experiment)) {
    if (f.pass) continue;
    found.push({ shot: `${link.case.experiment}/${f.folder}`, ref: `${link.producer}:${link.case.experiment}/${f.case}`, group: f.case === link.case.case ? "case" : "experiment", at: f.at });
  }
  if (recipe) {
    for (const [exp, e] of experiments) {
      if (exp === link.case.experiment || e.recipe !== recipe) continue;
      for (const f of await reads.films(link.producer, exp)) if (!f.pass) found.push({ shot: `${exp}/${f.folder}`, ref: `${link.producer}:${exp}/${f.case}`, group: "recipe", at: f.at });
    }
  }
  // The film it plays is always on offer first, as a film of its case, wherever its folder places it (a refilm `-re` stands as a case of its own).
  if (playing) {
    const at = found.find((f) => f.shot === playing);
    if (at) {
      at.group = "case";
      at.ref = link.ref;
    } else if (playing.split("/").length === 2) {
      const m = await reads.manifest(link.producer, playing);
      if (m) found.push({ shot: playing, ref: link.ref, group: "case", at: typeof m.filmedAt === "string" ? m.filmedAt : "" });
    }
  }
  // A still has no in-point to keep in sync.
  const sync = el.tag === "img" ? null : (el.sync ?? null);
  // What plays first, then each group in turn: kept first, dropped last, newest first among equals.
  const rank = (shot: string) => (review[shot] === "kept" ? 0 : review[shot] === "dropped" ? 2 : 1);
  found.sort((a, b) => Number(b.shot === playing) - Number(a.shot === playing) || GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || rank(a.shot) - rank(b.shot) || timeOf(b.at) - timeOf(a.at) || a.shot.localeCompare(b.shot));
  const taken = { case: 0, experiment: 0, recipe: 0 };
  const ranked = found.filter((f) => taken[f.group]++ < LIMIT);
  const candidates = await mapLimit(ranked, 6, async (c): Promise<FootageCandidate> => {
    const [moments, m] = await Promise.all([sync ? reads.moments(link.producer, c.shot) : Promise.resolve([]), reads.manifest(link.producer, c.shot)]);
    const outdated = typeof m?.recipe === "string" && typeof m.commit === "string" ? await io.outdated(link.producer, { recipe: m.recipe, commit: m.commit }).catch(() => null) : null;
    return { shot: c.shot, producer: link.producer, ref: c.ref, group: c.group, filmedAt: c.at, review: review[c.shot] ?? "new", outdated, hasSync: !!sync && moments.some((x) => x.id === sync), playing: c.shot === playing };
  });
  return { element, sync, candidates };
}

/** One element made to play another shot of its recipe, its sync moment kept on the same second. One change Undo takes back. */
export function swapFootage(io: CompositionFolders, name: string, slot: string, body: SwapFootage): Promise<SwapAnswer> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const s = findScene(record.shots, slot)?.scene;
    if (!s?.authored) throw new CompositionError(409, `"${slot}" isn't an authored scene: its footage is chosen with choose_scene_alternative.`);
    const rel = await sceneRel(io, name, slot);
    const html = (await io.store.readText(rel)) ?? "";
    const reads = caseReads(io);
    const links = await withCases(io, name, linksIn(html, await namedRefs(io, html, reads)), reads);
    const link = links.find((l) => l.elements.some((e) => e.id === body.element));
    const el = link?.elements.find((e) => e.id === body.element);
    const tag = [...html.matchAll(/<(video|img)\b[^>]*>/gi)].find((m) => attrsOf(m[0]).id === body.element);
    if (!link || !el || !tag) throw new CompositionError(404, `"${slot}" has no footage element "${body.element}".`);
    const isVideo = tag[1]!.toLowerCase() === "video";
    const producer = body.producer ?? link.producer;
    const kase = await caseOfShot(io, producer, body.shot, reads);
    const m = kase ? await reads.manifest(producer, body.shot) : null;
    if (!kase || !m) throw new CompositionError(404, `${producer} has no shot "${body.shot}" in an experiment.`);
    // The film it plays already: nothing to change.
    const from = ownShot(el.src, link.producer);
    if (from === body.shot && producer === link.producer) return { detail: await io.read(name), synced: true, note: null };
    // A format's pass of a case plays only in that format's build.
    const placed = [...((await reads.placed(producer, kase.experiment))?.values() ?? [])].map((p) => p.case);
    const passed = passOf(kase.case, new Set([...definedIn((await reads.experiments(producer)).get(kase.experiment)), ...placed]));
    if (passed) throw new CompositionError(409, `${body.shot} is a format's pass of ${passed}, not a shot to cut with.`);
    // Asked briefly, as a read asks: a producer that can't describe the recipe now is said so, not taken for another recipe.
    const theirs = typeof m.recipe === "string" ? await io.recipeOfNow(producer, m.recipe).catch(() => null) : null;
    if (link.recipe && typeof m.recipe === "string" && !theirs) throw new CompositionError(409, `${producer} can't describe ${m.recipe} now, so "${body.shot}" can't be told a shot of ${link.recipe}: try again when the producer is ready.`);
    if (link.recipe && theirs?.name !== link.recipe) throw new CompositionError(409, `"${body.shot}" is a shot of ${theirs?.name ?? "another recipe"}, not ${link.recipe}: swap for a shot of the same recipe.`);
    const file = isVideo ? "clip.mp4" : "still.png";
    const p = io.producerOf(producer)!;
    if (!(await shotFile(p, body.shot, isVideo ? "clip" : "still"))) throw new CompositionError(404, `${producer} has no ${isVideo ? "clip" : "still"} of "${body.shot}".`);
    const ref = `${producer}:${kase.experiment}/${kase.case}`;
    const src = shotRef(producer, body.shot, file);
    // A still has no in-point: nothing to keep in sync, and it is in sync as it is.
    const sync = isVideo ? (body.sync ?? el.sync ?? null) : null;
    const stays = { mediaStart: el.mediaStart, synced: false };
    const kept = !isVideo
      ? { mediaStart: el.mediaStart, synced: true, note: null }
      : !sync
        ? { ...stays, note: "This clip has no moment to keep in sync on, so its in-point stays." }
        : !from
          ? { ...stays, note: `#${body.element} doesn't play a producer's shot, so its in-point stays.` }
          : syncedMediaStart(await reads.moments(link.producer, from), await reads.moments(producer, body.shot), sync, el.mediaStart);
    const now = /\sdata-case="([^"]*)"/.exec(tag[0])?.[1] ?? (await namedRefs(io, html, reads)).get(el.src) ?? link.ref;
    const held = alternativesIn(tag[0]) ?? [];
    const before = held.some((a) => a.ref === now && a.src === el.src) ? held : [...held, { ref: now, src: el.src }];
    const alternatives = before.some((a) => a.ref === ref && a.src === src) ? before : [...before, { ref, src }];
    let next = withAttr(withAttr(withAttr(tag[0], "data-case", ref), "src", src), ALTERNATIVES, JSON.stringify(alternatives));
    if (isVideo && kept.mediaStart !== el.mediaStart) next = withAttr(next, "data-media-start", String(kept.mediaStart));
    if (sync) next = withAttr(next, "data-sync", sync);
    await io.store.writeText(rel, html.slice(0, tag.index) + next + html.slice(tag.index! + tag[0].length));
    const detail: CompositionDetail = await io.editRead(name, `Composition: ${name}, ${slot}'s #${body.element} plays ${body.shot}${kept.synced && sync ? `, kept in sync on ${sync}` : ""}`);
    return { detail, synced: kept.synced, note: kept.note };
  });
}
