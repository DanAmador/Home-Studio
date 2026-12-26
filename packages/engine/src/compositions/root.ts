import { rm } from "node:fs/promises";
import { findScene, isHolding } from "@homestudio/contract/scenes";
import { clipRow, readRows } from "@homestudio/contract/rows";
import { openComposition } from "@hyperframes/sdk";
import { fitOf, fitTransform, formatId, type SlotPlan } from "./project";
import { DEFAULT_BLEND, TRANSITIONS } from "./cues";
import { type AboveRecord, CompositionError, type CompositionFolders, type CompositionRecord, r3, type ShotRecord } from "./record";
import { type Look, lookAt } from "./look";
import { sceneRootOf } from "./scene-shots";
import { keptText } from "../kept-files";
import { resolveRef } from "../refs";

type Doc = Awaited<ReturnType<typeof openComposition>>;

/**
 * A composition's root, `index.html`: the element that says its size and length, the hosts that play
 * its scenes (`data-composition-src`), and when each starts.
 *
 * Root elements: anything else the root holds directly (a title, music, and next a voiceover's
 * `<audio>` or a caption track spanning the cut) is the root's own, not a scene's. HomeStudio keeps
 * such elements as they are when it rewrites the hosts (`syncHosts`) and doesn't read them into the
 * detail yet; reading and writing them belongs here, beside the hosts, not in a scene's file.
 */

/**
 * Each clip's start in seconds, by id. HyperFrames lets `data-start` name another clip, meaning "when
 * it ends", with `+ N` or `- N` after it; a number is a number.
 */
export function startsOf(clips: Record<string, string | undefined>[]): (id: string) => number {
  const byId = new Map(clips.filter((c) => c.id).map((c) => [c.id!, c]));
  const known = new Map<string, number>();
  const startOf = (id: string, seen: Set<string> = new Set()): number => {
    if (known.has(id)) return known.get(id)!;
    const clip = byId.get(id);
    const raw = (clip?.["data-start"] ?? "0").trim();
    let start = Number(raw);
    if (Number.isNaN(start)) {
      const m = /^([A-Za-z][\w-]*)\s*(?:([+-])\s*([\d.]+))?$/.exec(raw);
      const after = m?.[1];
      // A clip timed after itself, or round a loop, starts at 0.
      seen.add(id);
      if (!after || seen.has(after) || !byId.has(after)) start = 0;
      else {
        const offset = m[3] ? Number(m[3]) * (m[2] === "-" ? -1 : 1) : 0;
        start = startOf(after, seen) + Number(byId.get(after)!["data-duration"] ?? 0) + offset;
      }
    }
    known.set(id, r3(start));
    return known.get(id)!;
  };
  return (id) => startOf(id);
}

/**
 * The kinds of host a composition's own file holds, said by `data-track-kind`: the scenes of the cut, the
 * caption track (HomeStudio#106) and an overlay mounted over a scene (HomeStudio#144). A scene's host was
 * written with no kind at all by every version before `graphics` was added to `hostTag` — 182 of the store's
 * 184 hosts on 2026-10-23 — so **absent reads as a scene** and always will.
 */
const SCENE_KINDS = new Set(["", "graphics"]);

/** An overlay's kind: a host that plays a block over the scene it names, and is not a scene of the cut (HomeStudio#144). */
export const OVERLAY_KIND = "overlay";

/**
 * The scene an overlay is mounted over, by slot; how far into that scene it begins; and the block's own
 * length. All three are the markup's and none is derived, so none may join `OWN`: `data-start` and
 * `data-duration` are worked out from them every time the hosts are written (`syncOverlays`), which is what
 * makes an overlay move with the scene it belongs to instead of sitting at a second of the cut.
 */
export const OVER = "data-over";
export const OVER_AT = "data-over-at";
export const OVER_SECONDS = "data-over-seconds";

/**
 * The row a clip above the main one lies in, 1 to 3: what tells its host from a block's (`isAboveHost`). All it says of
 * where it is (`data-over`, `data-over-at`, its length, its row) is written from the record on every sync.
 */
export const ROW = "data-row";

/** A scene shorter than this holds no overlay: it has been trimmed away, and the overlay goes with it. */
const OVER_MIN = 0.05;

/**
 * An overlay's lane: above the scenes, below the captions. A scene's host is written on 0 and laid out from
 * there, the caption track sits on 5 (`anchors.ts`) and a sound clip on 9 plus its track number
 * (`audio.ts`), so 4 is the one place an overlay is over every scene and under the words.
 */
const OVERLAY_TRACK = 4;

/**
 * A host in the root that plays a scene: a sub-composition, and neither the caption track nor an overlay.
 *
 * **An allowlist, not `!== "captions"`.** Every kind this file gains has to be excluded from every test that
 * asks "is this a scene", and until HomeStudio#144 that question was asked in five places with five copies of
 * `!== "captions"`, so a second kind would have read as a scene in four of them. Named here instead: a kind
 * no one has heard of reads as not-a-scene, which is the way round that leaves the cut alone.
 */
export function isSceneHost(attributes: Readonly<Record<string, string>>): boolean {
  return !!attributes["data-composition-src"] && SCENE_KINDS.has(attributes["data-track-kind"] ?? "");
}

/** An overlay's host: it plays a block over the scene `data-over` names, from `data-over-at` seconds into it. */
export function isOverlayHost(attributes: Readonly<Record<string, string>>): boolean {
  return !!attributes["data-composition-src"] && attributes["data-track-kind"] === OVERLAY_KIND && !!attributes[OVER] && !attributes[ROW];
}

/** The host of a clip in a row above: an overlay that holds a recording's clip, not a block. It lasts as long as the clip, whatever the scenes under it do. */
export function isAboveHost(attributes: Readonly<Record<string, string>>): boolean {
  return !!attributes["data-composition-src"] && attributes["data-track-kind"] === OVERLAY_KIND && !!attributes[ROW];
}

/** A host that plays a clip, on the main row or above it. */
export const isClipHost = (attributes: Readonly<Record<string, string>>): boolean => isSceneHost(attributes) || isAboveHost(attributes);

/** The file a scene plays from: the one its host loads, when that's a file of the project, or `compositions/<slot>.html`. */
export function sceneFile(slot: string, host: Readonly<Record<string, string>> | undefined): string {
  const src = host?.["data-composition-src"];
  return src && !/^[a-z]+:|^\/|\.\./.test(src) ? src : `compositions/${slot}.html`;
}

/** A holding scene's file: always `compositions/<slot>.html`, written from its record (`syncHosts`). */
export const holderFile = (slot: string) => `compositions/${slot}.html`;

/** The file whose hosts a scene's is among: `index.html`, or its holding scene's. */
async function hostPage(io: CompositionFolders, name: string, slot: string): Promise<string> {
  const record = await io.record(name).catch(() => null);
  const holder = record && !record.source ? findScene(record.shots, slot)?.path.at(-1) : undefined;
  return io.rel(name, holder ? holderFile(holder) : "index.html");
}

/** The host on a page that plays a scene. */
const hostOn = (page: Look, slot: string) => page.getElements().find((e) => e.attributes["data-composition-id"] === slot && isClipHost(e.attributes));

/**
 * The host that plays a scene, by its slot, at any depth: in `index.html` for the top level, else in the
 * file of the holding scene it's inside. The file, opened, and the host's id in it; null when none plays it.
 */
export async function hostIn(io: CompositionFolders, name: string, slot: string): Promise<{ rel: string; doc: Doc; id: string; attributes: Readonly<Record<string, string>> } | null> {
  const rel = await hostPage(io, name, slot);
  const doc = await openComposition((await io.store.readText(rel)) ?? "");
  const host = hostOn(doc, slot);
  return host ? { rel, doc, id: host.id, attributes: host.attributes } : null;
}

/** The host that plays a scene, by its slot, at any depth (`hostIn`): undefined when none does. */
export async function hostOf(io: CompositionFolders, name: string, slot: string): Promise<Readonly<Record<string, string>> | undefined> {
  const at = await hostPage(io, name, slot);
  return hostOn(await lookAt((await io.store.readText(at)) ?? ""), slot)?.attributes;
}

/** A scene's file in the store: the one its host loads (`sceneFile`). Every read and write of a scene goes through it. */
export async function sceneRel(io: CompositionFolders, name: string, slot: string): Promise<string> {
  return io.rel(name, sceneFile(slot, await hostOf(io, name, slot)));
}

/**
 * A holding scene's file: a root as big as the composition that hosts each of its scenes, end to end, the
 * way `index.html` hosts the top level. Each host fills the picture inline (`position: absolute; inset: 0`),
 * since HyperFrames' runtime positions only the outer root's own.
 */
export function holderHtml(slot: string, width: number, height: number, plan: SlotPlan[]): string {
  const total = r3(plan.reduce((end, p) => Math.max(end, p.start + p.seconds), 0));
  return `<template id="${slot}">
  <div id="${slot}-root" data-composition-id="${slot}" data-start="0" data-duration="${total}" data-width="${width}" data-height="${height}">
    <style>
      #${slot}-root { position: relative; width: 100%; height: 100%; overflow: hidden; background: #000; }
    </style>
${plan.map((p) => `    ${hostTag(p.slot, holderFile(p.slot), p.start, p.seconds, {}, false)}`).join("\n")}
    <script>
      window.__timelines["${slot}"] = gsap.timeline({ paused: true });
    </script>
  </div>
</template>
`;
}

/**
 * What a host says of its scene beyond where it is and what it plays, carried along when the scene's host
 * moves to another file. What's listed here is the host's own and written again from what the engine knows,
 * so nothing that only the markup says may be listed (13786b9, where `data-track-index` was): a scene's fit
 * (`data-fit`, `data-fit-<format id>`) is said by the markup and so is carried, while the `style` that makes
 * it true is the engine's and is written again by `syncFits` every time the hosts are. What a scene is made
 * of (`BLOCK`, `COMPONENTS`) is on neither side of this: it is not a host's attribute at all, and the end of
 * this file says why.
 */
const OWN = new Set(["id", "data-hf-id", "data-composition-id", "data-composition-src", "data-start", "data-duration", "data-end", "style", "data-track-kind", "data-track-index", "data-tail", ROW, OVER, OVER_AT, OVER_SECONDS]);

/** What a scene's host says of it beyond where it is that a half of it, or a copy, says too, in whatever row: its title, its variables, how it fits each format. Its anchor and its joint with the scene before are its start's, so the first half's alone. */
export const SAID = /^data-(clip-title|clip-about|variable-values|fit(-.+)?)$/;

/**
 * How long a scene plays on past its own end, under the next scene blending in (ADR 0009, scenes-blend 395):
 * the engine's, written on every sync and never carried. A transition extends the scene before it by its blend,
 * so no scene moves and the cut is as long as it was; the tail is that scene's own footage after its end, or
 * its last frame held where the footage has no more (HyperFrames does both by itself). Two hosts overlap on
 * one track: HyperFrames paints both, the later on top.
 */
export const TAIL = "data-tail";

/** A scene's own seconds, read from its host: its window less the tail it plays under the next scene. */
export function sceneSecondsOf(a: Readonly<Record<string, string>> | undefined, fallback: number): number {
  const window = Number(a?.["data-duration"] ?? fallback);
  const tail = Number(a?.[TAIL]) || 0;
  return tail > 0 ? r3(window - tail) : window;
}

/**
 * The tail the scene before `next` plays, by what `next`'s host says: its blend (0.4 s when unsaid) when it
 * says a transition other than a cut, no longer than `next` itself, else none. Only between two scenes of one
 * level that are both leaves: a holder plays an empty timeline the cue runtime never draws in, and the scene
 * before a level's first is in another file.
 * ponytail: a transition into or out of a group plays as a cut; reach into the holder's last host to lift it.
 */
function tailBefore(next: Readonly<Record<string, string>> | undefined, seconds: number): number {
  const kind = next?.["data-transition"];
  if (!kind || kind === "cut" || !TRANSITIONS.includes(kind as never)) return 0;
  const said = Number(next!["data-blend"]);
  const blend = next!["data-blend"] !== undefined && next!["data-blend"].trim() !== "" && Number.isFinite(said) && said >= 0 ? said : DEFAULT_BLEND;
  return r3(Math.max(0, Math.min(blend, seconds)));
}
const quoted = (v: string) => v.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

/** A scene's host: in `index.html` as the root hosts (`top`), or in a holder's file, filling the picture. An anchor holds only a top-level scene's start. */
function hostTag(slot: string, src: string, start: number, seconds: number, carried: Readonly<Record<string, string>>, top: boolean): string {
  const said = Object.entries(carried)
    .filter(([k]) => !OWN.has(k) && (top || (k !== "data-anchor" && k !== "data-anchor-end")))
    .map(([k, v]) => ` ${k}="${quoted(v)}"`)
    .join("");
  return `<div id="${slot}" data-composition-id="${slot}" data-composition-src="${src}" data-track-kind="graphics" data-track-index="0" data-start="${r3(start)}" data-duration="${r3(seconds)}"${said}${top ? "" : ' style="position: absolute; inset: 0;"'}></div>`;
}

/** The slots end to end, in the record's order. */
export function plan(shots: Pick<ShotRecord, "slot" | "seconds">[]): SlotPlan[] {
  let start = 0;
  return shots.map((s) => {
    const p = { slot: s.slot, start: r3(start), seconds: s.seconds };
    start += s.seconds;
    return p;
  });
}

/** A host in a HomeStudio file that plays one of the composition's own scenes (not a reference, nor the caption track). */
const ownHost = (a: Readonly<Record<string, string>>) => !!a["data-composition-src"]?.startsWith("compositions/") && isSceneHost(a);

/**
 * Every host of the composition's own scenes as the files say now, by slot: `index.html`'s, then those in
 * the file of every scene the record doesn't call a leaf (a holder now, or one that's going), so a scene
 * whose host moves to another file (grouped, ungrouped) keeps what its host said.
 */
async function hostsNow(io: CompositionFolders, name: string, record: CompositionRecord): Promise<Map<string, Readonly<Record<string, string>>>> {
  const leaves = new Set<string>();
  const walk = (level: ShotRecord[]) => level.forEach((s) => (isHolding(s) ? walk(s.scenes) : leaves.add(s.slot)));
  walk(record.shots);
  for (const a of record.above ?? []) leaves.add(a.slot);
  const out = new Map<string, Readonly<Record<string, string>>>();
  const read = new Set<string>();
  const readFrom = async (file: string): Promise<void> => {
    if (read.has(file)) return;
    read.add(file);
    const text = await io.store.readText(io.rel(name, file));
    if (!text?.includes("data-composition-src")) return;
    for (const e of (await lookAt(text)).getElements()) {
      const slot = e.attributes["data-composition-id"];
      if (!slot || !(ownHost(e.attributes) || isAboveHost(e.attributes)) || out.has(slot)) continue;
      out.set(slot, e.attributes);
      if (!leaves.has(slot)) await readFrom(e.attributes["data-composition-src"]!);
    }
  };
  await readFrom("index.html");
  return out;
}

/** One level's hosts in its file made the record's: one per scene, in its order, end to end, its root as long as they are. */
/**
 * The overlays of one level put where the scenes they belong to now are (HomeStudio#144): an overlay's host
 * sits in the same file as the host of the scene it covers, so every question about it is answered from that
 * level's own plan and never from a second's reading of the whole cut.
 *
 * - **It moves with its scene.** `data-start` is the scene's start plus `data-over-at`, written again on
 *   every sync, so a scene dragged, retimed, grouped or split carries its overlays without anything here
 *   knowing which of those happened.
 * - **It goes with its scene.** A `data-over` naming a scene this level no longer has is an overlay pinned to
 *   something gone, which #144 calls worse than one that was refused, so the host is removed.
 * - **A trim squeezes it, and does not delete it.** Its start is held inside the scene and its length cut to
 *   what is left, because a trim is one edit the owner may undo and an overlay removed would not come back
 *   with it; only a scene trimmed to nothing takes its overlays away.
 * - **The removed host's file stays.** `compositions/<id>.html` is left where it is, which is not litter but
 *   the thing Undo needs: the edit that took the scene away is one change, and putting the host back has to
 *   find the template it plays still there. Nothing reads a file no host names.
 *
 * A refilm, a re-record and a cue change rewrite the scene's own file and never this one, which is the whole
 * reason the host lives here: `syncHosts` writes `index.html` and a holding scene's file, never a leaf's.
 */
function syncOverlays(doc: Doc, placed: SlotPlan[], timing: Record<string, { start: number; duration: number }>): void {
  const bySlot = new Map(placed.map((p) => [p.slot, p]));
  for (const h of doc.getElements().filter((e) => isOverlayHost(e.attributes))) {
    const over = bySlot.get(h.attributes[OVER]!);
    if (!over || over.seconds < OVER_MIN) {
      doc.removeElement(h.id);
      continue;
    }
    const own = Number(h.attributes[OVER_SECONDS]) || over.seconds;
    const at = Math.min(Math.max(0, Number(h.attributes[OVER_AT]) || 0), r3(Math.max(0, over.seconds - OVER_MIN)));
    if (at !== Number(h.attributes[OVER_AT])) doc.setAttribute(h.id, OVER_AT, String(r3(at)));
    timing[h.id] = { start: r3(over.start + at), duration: r3(Math.min(own, over.seconds - at)) };
  }
}

/**
 * The clips above made the record's, in `index.html` whatever holds the scenes under them: each starts `at` seconds into
 * the clip it is over and plays its own length out, up to the end of the main row, which is the video's.
 */
function syncAbove(doc: Doc, above: readonly AboveRecord[], placed: SlotPlan[], before: Map<string, Readonly<Record<string, string>>>, timing: Record<string, { start: number; duration: number }>, says: HostSays): void {
  const total = r3(placed.reduce((end, p) => Math.max(end, p.start + p.seconds), 0));
  const have = new Map(doc.getElements().filter((e) => isAboveHost(e.attributes)).map((e) => [e.attributes["data-composition-id"], e]));
  const hidden = readRows(doc.getRootElements()[0]?.attributes).hidden ?? [];
  for (const a of above) {
    const start = r3((placed.find((p) => p.slot === a.over)?.start ?? 0) + a.at);
    const where = { [ROW]: String(a.row), [OVER]: a.over, [OVER_AT]: String(a.at), [OVER_SECONDS]: String(a.seconds) };
    const was = before.get(a.slot);
    const said = { ...Object.fromEntries(Object.entries(was ?? {}).filter(([k]) => SAID.test(k))), ...says[a.slot] };
    const tag = { id: a.slot, "data-composition-id": a.slot, "data-composition-src": sceneFile(a.slot, was), "data-track-kind": OVERLAY_KIND, "data-start": String(start), "data-duration": String(a.seconds), "data-track-index": String(a.row), ...said, ...where };
    const host = have.get(a.slot);
    // HyperFrames takes a host's track only as it is made: one that changes rows is written anew, as it was.
    const stays = host && host.attributes["data-track-index"] === String(a.row);
    if (host && !stays) doc.removeElement(host.id);
    const id = stays ? host.id : doc.addElement(doc.getRootElements()[0]?.id ?? null, 999, divOf(host ? { ...host.attributes, "data-track-index": String(a.row), ...where } : tag));
    if (stays) for (const [k, v] of Object.entries(where)) doc.setAttribute(id, k, v);
    // A hidden row (`rows.ts`) is out of the picture and the export; its sound is on a track of its own.
    const off = hidden.includes(clipRow(a.row));
    if (off || host?.inlineStyles.display) doc.setStyle(id, { display: off ? "none" : null });
    timing[id] = { start, duration: r3(Math.min(a.seconds, total - start)) };
  }
}

/** The root's hosts in the order they paint, which is the order they stand in (HyperFrames gives them no z-index): the main row, the rows above from the lowest, the blocks. The captions are put last as the change settles. */
function paintInOrder(doc: Doc): void {
  const kids = () => doc.getRootElements()[0]?.children ?? [];
  const above = kids().filter((e) => isAboveHost(e.attributes));
  if (above.length === 0) return;
  const place = (e: (typeof above)[number]) => [Number(e.attributes[ROW]), Number(e.attributes["data-start"])] as const;
  const wanted = [...above.sort((a, b) => place(a)[0] - place(b)[0] || place(a)[1] - place(b)[1]), ...kids().filter((e) => isOverlayHost(e.attributes))];
  const at = new Map(kids().map((e, i) => [e.id, i]));
  const lastScene = () => kids().findLastIndex((e) => isSceneHost(e.attributes));
  if (wanted.every((e, i) => at.get(e.id)! > (i ? at.get(wanted[i - 1]!.id)! : lastScene()))) return;
  for (const e of wanted) doc.removeElement(e.id);
  const root = doc.getRootElements()[0]!.id;
  const from = lastScene() + 1;
  wanted.forEach((e, i) => doc.addElement(root, from + i, divOf(e.attributes)));
}

/** A host's tag from what it says. */
export const divOf = (attributes: Readonly<Record<string, string>>): string =>
  `<div ${Object.entries(attributes)
    .filter(([k]) => k !== "data-hf-id")
    .map(([k, v]) => `${k}="${quoted(v)}"`)
    .join(" ")}></div>`;

function syncLevel(doc: Doc, scenes: ShotRecord[], before: Map<string, Readonly<Record<string, string>>>, says: HostSays, top: boolean, above: readonly AboveRecord[] = []): void {
  // First, so one that comes down to the main row is not there twice.
  for (const h of doc.getElements()) if (isAboveHost(h.attributes) && !above.some((a) => a.slot === h.attributes["data-composition-id"])) doc.removeElement(h.id);
  const root = doc.getRootElements()[0];
  const hosts = doc.getElements().filter((e) => ownHost(e.attributes));
  const wanted = new Set(scenes.map((s) => s.slot));
  for (const h of hosts) if (!wanted.has(h.attributes["data-composition-id"] ?? "")) doc.removeElement(h.id);
  const have = new Map(hosts.map((h) => [h.attributes["data-composition-id"], h]));
  const timing: Record<string, { start: number; duration: number }> = {};
  const placed = plan(scenes);
  const tails = placed.map((p, i) => {
    const next = placed[i + 1];
    return next && !isHolding(scenes[i]!) && !isHolding(scenes[i + 1]!) ? tailBefore(have.get(next.slot)?.attributes ?? before.get(next.slot), next.seconds) : 0;
  });
  for (const [i, p] of placed.entries()) {
    const holds = isHolding(scenes[i]!);
    const host = have.get(p.slot);
    const said = { ...(before.get(p.slot) ?? {}), ...(says[p.slot] ?? {}) };
    const id = host?.id ?? doc.addElement(root?.id ?? null, 999, hostTag(p.slot, holds ? holderFile(p.slot) : sceneFile(p.slot, before.get(p.slot)), 0, p.seconds, said, top));
    // What the caller has the host say of its scene (a fit) goes on the host it has already, as it goes in the tag of one written now.
    if (host) for (const [k, v] of Object.entries(says[p.slot] ?? {})) if (!OWN.has(k)) doc.setAttribute(host.id, k, v);
    // A scene that holds scenes plays its own file, whatever it played before (a split leaf's footage went to its first scene).
    if (host && holds && host.attributes["data-composition-src"] !== holderFile(p.slot)) doc.setAttribute(host.id, "data-composition-src", holderFile(p.slot));
    // A scene the next blends into plays on under it for the tail; a host that has none says none, so a cut's markup is as it always was.
    const tail = tails[i]!;
    if (tail > 0) doc.setAttribute(id, TAIL, String(tail));
    else if (host?.attributes[TAIL] !== undefined) doc.setAttribute(id, TAIL, null);
    timing[id] = { start: p.start, duration: tail > 0 ? r3(p.seconds + tail) : p.seconds };
  }
  // The overlays after the scenes, so each reads the start and length its scene has just been given.
  syncOverlays(doc, placed, timing);
  if (above.length) syncAbove(doc, above, placed, before, timing, says);
  doc.setElementTiming(timing);
  paintInOrder(doc);
  const total = placed.reduce((end, p) => Math.max(end, p.start + p.seconds), 0);
  if (root) doc.setAttribute(root.id, "data-duration", String(r3(total)));
}

/**
 * What an overlay is: the block it plays, where in the scene it begins, its own length, and the file to
 * write for it, named once the id is known. The file is the caller's because the page becomes a template the
 * way a scene's does (`asTemplate`, `rootNamed` in `hyperframes-items.ts`), and `compositions/` does not
 * reach up into the registry's half to do it.
 */
export interface NewOverlay {
  block: string;
  at: number;
  seconds: number;
  file: (id: string) => string;
}

/**
 * A block mounted over a scene (HomeStudio#144), as a host in **the same file as that scene's own host**:
 * `index.html` for a top-level scene, the holding scene's file for one inside a holder. Answers where it
 * landed.
 *
 * **Not in the scene's own file**, which is where #140 put it and why it could only ever reach an authored
 * scene: a footage scene's file is written again whole from the record on every refilm, re-record and cue
 * change (`scenes.ts`, `recordings.ts`), so a host written into one is wiped by the next edit. One level up,
 * the host sits beside the scene it covers in a file the engine only ever syncs the hosts of, which is what
 * `syncOverlays` does with it — so the mount survives a refilm, and footage, the case the whole thing is
 * for, works the same as authored.
 *
 * **It gets a file of its own**, `compositions/<id>.html`, as a scene does and for the scene's reason: a
 * host and the template it plays are matched by the root's id, so a block mounted over two scenes cannot be
 * two hosts on one page under one name. The installed page is left exactly as `add` wrote it.
 *
 * It says no `data-fit`: an overlay covers the picture and is not fitted into it (#140), and no `style`,
 * because the runtime lays a sub-composition host over the frame as it does the caption track's (#106).
 */
export async function mountOverlay(io: CompositionFolders, name: string, slot: string, overlay: NewOverlay): Promise<{ slot: string; over: string; start: number; seconds: number }> {
  const record = await io.writable(name);
  const host = await hostIn(io, name, slot);
  if (!host) throw new CompositionError(404, `"${name}" has no scene "${slot}", so "${overlay.block}" was not mounted over it.`);
  const { rel, doc } = host;
  const twice = doc.getElements().find((e) => isOverlayHost(e.attributes) && e.attributes[OVER] === slot && e.attributes[BLOCK] === overlay.block);
  if (twice) throw new CompositionError(409, `"${slot}" has the block "${overlay.block}" over it already, as "${twice.attributes.id}", so it was not mounted a second time.`);
  const taken = new Set(doc.getElements().map((e) => e.attributes.id));
  let id = `${slot}-over`;
  for (let n = 2; taken.has(id); n++) id = `${slot}-over-${n}`;
  await io.store.writeText(io.rel(name, `compositions/${id}.html`), overlay.file(id));
  const root = doc.getRootElements()[0];
  doc.addElement(
    root?.id ?? null,
    999,
    `<div id="${id}" data-composition-id="${id}" data-composition-src="compositions/${id}.html" data-track-kind="${OVERLAY_KIND}" data-track-index="${OVERLAY_TRACK}" ${BLOCK}="${overlay.block}" ${OVER}="${slot}" ${OVER_AT}="${r3(overlay.at)}" ${OVER_SECONDS}="${r3(overlay.seconds)}" data-start="0" data-duration="${r3(overlay.seconds)}"></div>`,
  );
  await io.store.writeText(rel, doc.serialize());
  // The hosts written again, so `syncOverlays` gives it the start and the length its scene allows, by the one path that does.
  await syncHosts(io, name, record);
  const after = (await openComposition((await io.store.readText(rel)) ?? "")).getElements().find((e) => e.attributes.id === id);
  // The offset into the scene and not the second of the cut: it is what the studio says ("5 s in") and what survives the scene moving.
  return { slot: id, over: slot, start: Number(after?.attributes[OVER_AT] ?? overlay.at), seconds: Number(after?.attributes["data-duration"] ?? overlay.seconds) };
}

/** Every block mounted over a scene, by the scene's slot: what a formula reads and what the timeline shows (HomeStudio#144). */
export function overlaysIn(doc: Look): { id: string; block: string; over: string; at: number; seconds: number }[] {
  return doc
    .getElements()
    .filter((e) => isOverlayHost(e.attributes))
    .map((e) => ({ id: e.attributes.id!, block: e.attributes[BLOCK] ?? "", over: e.attributes[OVER]!, at: Number(e.attributes[OVER_AT]) || 0, seconds: Number(e.attributes["data-duration"]) || 0 }));
}

/** The overlays over `slot` that begin at `cut` seconds of it or later put over `next`, the scene a split makes of the rest of it; whether any was. One the cut runs through stays with the first. */
export function overlaysAfter(doc: Doc, slot: string, cut: number, next: string): boolean {
  const after = overlaysIn(doc).filter((o) => o.over === slot && o.at >= cut - 1e-6);
  for (const o of after) {
    const host = doc.getElements().find((e) => e.attributes.id === o.id && isOverlayHost(e.attributes))!;
    doc.setAttribute(host.id, OVER, next);
    doc.setAttribute(host.id, OVER_AT, String(r3(Math.max(0, o.at - cut))));
  }
  return after.length > 0;
}

/**
 * An overlay taken off its scene (HomeStudio#144), by its host's id (`composition`'s `overlays`): the host from
 * the file it sits in, `index.html` or a holding scene's, and the overlay's own file with it, since nothing
 * else plays that. Inside a change already queued (`io.one`) and left for it to commit; a 404 for an id no
 * overlay has, a scene's id among them.
 */
export async function removeOverlay(io: CompositionFolders, name: string, id: string): Promise<void> {
  const record = await io.writable(name);
  const holders = (list: ShotRecord[]): string[] => list.flatMap((s) => (isHolding(s) ? [s.slot, ...holders(s.scenes)] : []));
  for (const rel of [io.rel(name, "index.html"), ...holders(record.shots).map((h) => io.rel(name, holderFile(h)))]) {
    const doc = await openComposition((await io.store.readText(rel)) ?? "");
    const host = doc.getElements().find((e) => e.attributes.id === id && isOverlayHost(e.attributes));
    if (!host) continue;
    const src = host.attributes["data-composition-src"] ?? "";
    doc.removeElement(host.id);
    await io.store.writeText(rel, doc.serialize());
    if (/^compositions\/[^/]+\.html$/.test(src)) await rm(io.store.path(io.rel(name, src)), { force: true });
    return;
  }
  throw new CompositionError(404, `"${name}" has no overlay "${id}".`);
}

/** The size of the scene a host plays, read from the scene's own root: a file of the composition, or one it names by reference (a shot's scene). Null for a file there is none of. */
async function sceneSize(io: CompositionFolders, name: string, src: string): Promise<{ width: number; height: number } | null> {
  if (/^[a-z][a-z0-9+.-]*:|^\/|\.\./i.test(src)) return null;
  const file = src.startsWith("refs/") ? await resolveRef(io.refRoots, src) : null;
  const html = file ? await keptText(file).catch(() => null) : await io.store.readText(io.rel(name, src));
  const root = html === null ? null : sceneRootOf(html);
  return root && { width: root.width, height: root.height };
}

/**
 * Every host's transform made to say what its fit asks for, in the picture of the file it is in
 * (HomeStudio#131): the fit is the annotation, the transform is the engine making it true, and it is written
 * again here every time the hosts are, since a host's `style` is its own (`OWN`) and is dropped when the
 * host moves to another file. The scene's size is read from the scene's own root, never from the host, which
 * HyperFrames ignores. Only the two declarations of the fit are written, so the rest of a host's style, the
 * `position: absolute; inset: 0` a held host is given among it, is left as it is; a host that no longer says
 * a fit has them taken away again.
 */
async function syncFits(io: CompositionFolders, name: string, doc: Doc, format: string): Promise<void> {
  const root = doc.getRootElements()[0];
  const frame = { width: Number(root?.attributes["data-width"] ?? 0) || 0, height: Number(root?.attributes["data-height"] ?? 0) || 0 };
  for (const host of doc.getElements().filter((e) => isClipHost(e.attributes))) {
    const fit = fitOf(host.attributes, format);
    const said = host.inlineStyles;
    if (!fit && !said.transform && !said.transformOrigin) continue;
    const scene = fit ? await sceneSize(io, name, host.attributes["data-composition-src"]!) : null;
    const next = scene ? fitTransform(scene, frame, fit) : null;
    if (!next) doc.setStyle(host.id, { transform: null, transformOrigin: null });
    else if (next.transform !== said.transform || next.transformOrigin !== said.transformOrigin) doc.setStyle(host.id, { ...next });
  }
}

/** What a caller has a scene's host say of it, by slot: a new scene's fit, which only the markup holds. */
export type HostSays = Readonly<Record<string, Readonly<Record<string, string>>>>;

/**
 * Makes the hosts match the record: `index.html`'s, one per top-level scene in its order, end to end, and
 * every holding scene's file the same for its scenes (written new where there's none). Through the SDK, so
 * anything else in a file (a title, music) stays; a host that moves to another file keeps what it said.
 * `says` is what the caller has a host say of its scene beyond that (a fit), and every host's transform is
 * made to say what its fit asks for, here and in no other place (`syncFits`).
 */
export async function syncHosts(io: CompositionFolders, name: string, record: CompositionRecord, says: HostSays = {}): Promise<void> {
  const before = await hostsNow(io, name, record);
  const own = await io.ownSize(name);
  const format = formatId(own.width, own.height);
  const level = async (rel: string, scenes: ShotRecord[], fresh: () => string, top: boolean) => {
    const text = (await io.store.readText(rel)) ?? fresh();
    const doc = await openComposition(text);
    syncLevel(doc, scenes, before, says, top, top ? record.above : []);
    await syncFits(io, name, doc, format);
    const next = doc.serialize();
    if (next !== text) await io.store.writeText(rel, next);
  };
  await level(io.rel(name, "index.html"), record.shots, () => "", true);
  const holders = (list: ShotRecord[]): (ShotRecord & { scenes: ShotRecord[] })[] => list.flatMap((s) => (isHolding(s) ? [s, ...holders(s.scenes)] : []));
  for (const h of holders(record.shots)) await level(io.rel(name, holderFile(h.slot)), h.scenes, () => holderHtml(h.slot, h.width, h.height, []), false);
}

/**
 * What a scene is made of (HomeStudio#123): the block of HyperFrames' registry it was made from, and the
 * components applied to it, said on the scene's own root in the scene's own file. HomeStudio's logic is
 * annotations the composition carries, as a cue is, so the markup is the record and Undo already takes it back.
 *
 * **On the scene's root and not on its host.** A host says what the composition says of a scene where it plays
 * it — where it starts, how long it plays, its fit, its clip's copy, its variable values — and every one of
 * those changes with the cut and with the format. What a scene is made of does not: a scene made from
 * `title-card` was made from it in every format's copy of it, inside whatever holder it is grouped into, and
 * after the composition is copied. It is also the side of the `OWN` filter that cannot lose it. A host is
 * written again from what the engine knows on every change, which is what `OWN` is for and what has twice
 * dropped an attribute only the markup said (13786b9 for `data-track-index`, HomeStudio#131 for `data-fit`),
 * while a leaf scene's file is written only when the scene itself is: `syncHosts` writes `index.html` and a
 * holding scene's file and never a leaf's, so an annotation the engine never derives sits outside that
 * machinery and survives a rewrite of the hosts, a grouping, an ungrouping and a removal by not being in it.
 * And a component's markup is merged into the scene's file, so the record and the thing it records are made
 * by one write of one file and cannot drift apart.
 *
 * **No version in either** (HomeStudio#130): the registry is `main` for every CLI version, its catalog index
 * carries no per-item version across all 448 items and no item sets `minCliVersion`, so a version would record
 * the CLI that happened to install the item and go stale the moment the pin moves. If the registry ever
 * versions its items the attribute can grow one then, and an annotation without one still reads correctly.
 */
export const BLOCK = "data-block";

/**
 * The components applied to a scene: one attribute holding the list, in the order they were applied, and not
 * one attribute per component. The order is part of the record — a formula is an ordered set of applications —
 * and the order of attributes on an element is not a record anything keeps; a registry name is lowercase
 * letters, digits and single dashes (what the install route takes), so a space never falls inside one and the
 * list reads back exactly as it was written; and one attribute per component would make an attribute's name out
 * of a registry of 448 names, where `data-fit-<format id>` is made from HomeStudio's own closed set of formats.
 */
export const COMPONENTS = "data-components";

/**
 * One start tag, read the way HTML reads one: a quoted value may hold `>`, as a scene's declaration of its
 * variables does, so the tag is not `<[^>]*>`.
 */
const START_TAG = /<[a-zA-Z][\w-]*(?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*\s*\/?>/g;

/**
 * A scene's HTML with one more thing said on its own root, the element whose `data-composition-id` names it:
 * the tag alone is rewritten, and not the file through the SDK, so what else the scene holds — a block's
 * markup as the registry ships it, a component's snippet merged into it — is left exactly as it is. The value
 * is a registry name or a list of them, which hold nothing HTML would have to escape.
 */
function saidOnRoot(html: string, name: string, value: string): string {
  const tag = [...html.matchAll(START_TAG)].find((m) => /\sdata-composition-id\s*=/i.test(m[0]));
  if (!tag || tag.index === undefined) return html;
  const already = new RegExp(`\\s${name}\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s>]+)`, "i");
  const next = already.test(tag[0]) ? tag[0].replace(already, ` ${name}="${value}"`) : tag[0].replace(/\s*(\/?>)$/, ` ${name}="${value}"$1`);
  return html.slice(0, tag.index) + next + html.slice(tag.index + tag[0].length);
}

/** The components a scene's root says are applied to it, in order; none for a scene that says nothing. */
const componentsSaid = (said: string | undefined): string[] => (said ?? "").trim().split(/\s+/).filter(Boolean);

/** A scene's HTML saying which block it was made from: written once, as the block is put on the cut. */
export const madeFromBlock = (html: string, block: string): string => saidOnRoot(html, BLOCK, block);

/** A scene's HTML saying one more component is applied to it, after those it says already; one said twice is not said twice over. */
export function componentApplied(html: string, component: string): string {
  const root = [...html.matchAll(START_TAG)].find((m) => /\sdata-composition-id\s*=/i.test(m[0]));
  const said = componentsSaid(/\sdata-components\s*=\s*"([^"]*)"/i.exec(root?.[0] ?? "")?.[1]);
  return said.includes(component) ? html : saidOnRoot(html, COMPONENTS, [...said, component].join(" "));
}

/**
 * What a scene's root says it is made of, as the composition's detail reports it: the block it came from and
 * the components applied to it. A hand-made scene says neither, and reports neither — nothing is guessed from
 * a scene's file, a slot's name or a block's shape.
 */
export function madeOf(root: Readonly<Record<string, string>> | undefined): { block?: string; components?: string[] } {
  const block = root?.[BLOCK]?.trim();
  const components = componentsSaid(root?.[COMPONENTS]);
  return { ...(block ? { block } : {}), ...(components.length ? { components } : {}) };
}
