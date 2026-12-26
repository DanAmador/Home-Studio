import type { CompositionShot, MountedOverlay } from "@homestudio/contract/api";
import type { CatalogItem } from "@homestudio/contract/catalog";
import type { ComponentApplied } from "./api";

/**
 * The words the Media rail says about HyperFrames' registry (HomeStudio#127). The registry's own two words
 * are block and component, and there is no umbrella over them: *module* is the producer module and
 * *catalog* is a producer's catalog (CONTEXT.md), so neither is spoken here.
 *
 * A block is put on the cut as a scene at the second it is dropped; a component is applied to a scene.
 * Nothing here knows about an intro, an outro or a transition: those are only where a block is dropped,
 * and the second says it.
 */

/** What a block dragged out of the Media rail carries: its registry name, so the Scenes row can put it on the cut at the second it lands. */
export const HYPERFRAMES_BLOCK_DRAG = "application/x-homestudio-hyperframes-block";

/** A block's own shape and length, and a component's nothing: what a tile has to show besides its words. */
export interface Shape {
  width: number;
  height: number;
}

/**
 * What to say about a block's shape against the composition's, and nothing for a shape that matches or a
 * component, which declares none: `words` for the tile, `why` for the tooltip under it. A block whose shape
 * differs plays at its own size, pinned to the top left, until HomeStudio#131 fits it, so the rail says so
 * rather than letting the owner find out in the player.
 */
export function shapeAgainst(item: Pick<CatalogItem, "type" | "dimensions">, format: Shape): { words: string; why: string } | null {
  const d = item.dimensions;
  if (!d || !(d.width > 0) || !(d.height > 0) || !(format.width > 0) || !(format.height > 0)) return null;
  if (d.width === format.width && d.height === format.height) return null;
  const mine = d.width / d.height;
  const theirs = format.width / format.height;
  const how = Math.abs(mine - theirs) < 0.01 ? "the same shape at another size" : mine < theirs ? "taller than this one" : "wider than this one";
  return {
    words: `${d.width}×${d.height}, ${how}`,
    why: `${d.width}×${d.height} against the composition's ${format.width}×${format.height}: it plays at its own size, pinned top left, until a block's shape can be fitted.`,
  };
}

/** What of an item's preview there is: both fields are optional, and 233 of the registry's 448 items have no preview at all. */
export function previewOf(item: Pick<CatalogItem, "preview">): { video: string | null; poster: string | null } {
  return { video: item.preview?.video ?? null, poster: item.preview?.poster ?? null };
}

/**
 * Whether HomeStudio takes a picture of an item itself (HomeStudio#135): a block the registry has no poster of, which is
 * 80 blocks with no preview at all and 36 with a video that has no poster. A component is never given one: most are a
 * snippet pasted over a host of the owner's, which has nothing to take a picture of on its own.
 */
export const wantsStill = (item: Pick<CatalogItem, "type" | "preview">): boolean => item.type === "block" && !item.preview?.poster;

/** What the engine says of a block's own picture: there, being made, or one it could not make. */
export type StillState = "ready" | "making" | "none";

/** Where the picture the engine took of a block is served; only worth asking for once the engine says it is `ready`. */
export const stillUrl = (name: string): string => `/api/hyperframes/stills/${encodeURIComponent(name)}/picture`;

/** What a tile says of a picture that is HomeStudio's and not the registry's, so it is not read as the registry's own preview. */
export function stillSaid(state: StillState | undefined): string {
  if (state === "ready") return "A picture HomeStudio took of it, one frame of it: the registry has none";
  if (state === "none") return "HyperFrames' registry has no preview of this one, and HomeStudio could not take a picture of it";
  return "HyperFrames' registry has no preview of this one: HomeStudio is taking a picture of it";
}

/** Whether a tile can play anything: a poster alone is a picture, not a preview that plays. */
export const previewPlays = (item: Pick<CatalogItem, "preview">): boolean => !!item.preview?.video;

/** An item's length in the rail's words; a component declares none, and nor do 15 of the blocks. */
export const lengthSaid = (item: Pick<CatalogItem, "duration">): string | null => (item.duration && item.duration > 0 ? `${Math.round(item.duration)} s` : null);

/**
 * The tags the items carry, the most carried first and then alphabetically, cut to `n`: what the rail
 * offers to narrow by, so the owner need not know the registry's words to find what it holds.
 */
export function topTags(items: Pick<CatalogItem, "tags">[], n: number): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const item of items) for (const tag of item.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .slice(0, Math.max(0, n));
}

/**
 * The second of the composition a drop on the Scenes row means: the frame under the pointer, in seconds to
 * the millisecond, never before 0 and never past the end. 0 is before the first scene, the end is after the
 * last and in between is where a transition goes — the engine has no word for any of them and nor has this.
 */
export function droppedSecond(frame: number, fps: number, seconds: number): number {
  if (!(fps > 0)) return 0;
  const at = Math.min(Math.max(0, frame / fps), Math.max(0, seconds));
  return Math.round(at * 1000) / 1000;
}

/**
 * What the rail says of a component that was applied (HomeStudio#139), as one of three states the owner has to tell
 * apart, which the engine's answer carries and the UI only reads, measured against the live registry (HyperFrames 0.8.106,
 * every one of its 238 components read):
 *
 * - **running**: the engine wrote the timeline calls the component's note held (51 of the 73 snippets), or it
 *   animates itself (the 153 sub-compositions are mounted and carry their own timeline), or it needs no wiring (3 snippets:
 *   `filmed-screen` and `grain-overlay`, which bring their markup, and `texture-mask-text`, whose style is all it has).
 * - **by-hand**: its note could not be written (19: a program, an example, prose around a call, calls on a layer the
 *   component does not bring), so it is in the scene and does nothing until the one who animates it does; the note is
 *   handed back whole, as the component wrote it.
 * - **element**: it brought no markup (14 of the 73 snippets), so its style and its calls name a class that has to be put on
 *   an element of the owner's before there is anything to animate; this is a state of its own and not a flavour of the first.
 *   The engine names the class (`places`, 6 of the 14: the ones whose notes it wrote) and the studio, having read the
 *   scene, says which of them it already has an element for; where the engine could not tell, nothing is named.
 *
 * A component that is both (its note unwritten and no markup: 7 of the 14) reads as an element-less one, with its note
 * under it: with nothing to aim at there is nothing to wire yet, so the element is what the owner has to read first.
 * A bare component whose every named selector is already on an element of the scene is not element-less at all: it is
 * read as any other would be, and says what it animates.
 *
 * The count of what was written is in the engine's answer (`wired`) and not derived here, since only the engine saw
 * the snippet's notes; the UI sees the `wiring` it could not write and cannot tell a component with no note
 * from one whose note was written.
 */
export type AppliedState = "running" | "by-hand" | "element";

export interface AppliedSaid {
  state: AppliedState;
  /** The first line: what happened, in a sentence that does not call a component that does nothing done. A selector is between backticks (`codeParts`). */
  words: string;
  /** The notes still to be done by hand, whole, in the component's own words: what it needs. */
  notes: string[];
  /** What is still missing besides the notes: an element of the owner's to aim at. A selector is between backticks (`codeParts`). */
  needs: string | null;
}

/** The engine counts the notes it wrote, each one a run of timeline calls: so it is notes that are counted, not calls. */
const notes = (n: number) => `${n} wiring ${n === 1 ? "note" : "notes"}`;

const elements = (n: number) => `${n} ${n === 1 ? "element" : "elements"}`;

/** Selectors as code, said as a list: `.a`, `.a` and `.b`, `.a`, `.b` and `.c`. */
const quoted = (selectors: string[]) => {
  const q = selectors.map((s) => `\`${s}\``);
  return q.length < 2 ? q.join("") : `${q.slice(0, -1).join(", ")} and ${q[q.length - 1]}`;
};

/** A text split at its backticks into plain parts and code parts, so a selector can be shown as code without the text carrying markup. */
export function codeParts(text: string): { text: string; code: boolean }[] {
  return text
    .split("`")
    .map((part, i) => ({ text: part, code: i % 2 === 1 }))
    .filter((part) => part.text !== "");
}

/**
 * How many elements of a scene's markup carry a selector, `.class` or `#id`: its comments, styles and scripts set aside,
 * since a rule or a call that names a class is not an element that has it. Only what the markup says is counted. An
 * element a scene's own script builds is not seen, so a count of none is not a claim that there is none, and the rail
 * only ever says what it found.
 */
export function elementsCarrying(html: string, selector: string): number {
  const name = selector.slice(1);
  const markup = html.replace(/<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>/gi, "");
  const read = (attrs: string, attribute: string) => {
    const m = new RegExp(`\\s${attribute}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attrs);
    return m?.[1] ?? m?.[2] ?? "";
  };
  let n = 0;
  for (const m of markup.matchAll(/<[a-zA-Z][\w:-]*((?:"[^"]*"|'[^']*'|[^'">])*)>/g)) {
    if (selector[0] === "#" ? read(m[1]!, "id") === name : read(m[1]!, "class").split(/\s+/).includes(name)) n += 1;
  }
  return n;
}

/** What a scene's markup holds of each of some selectors: how many elements carry it. */
export const heldBy = (html: string, places: string[]): Record<string, number> => Object.fromEntries(places.map((s) => [s, elementsCarrying(html, s)]));

export function appliedAs(applied: Pick<ComponentApplied, "item" | "scene" | "wiring" | "wired" | "bare" | "places">, held?: Record<string, number>): AppliedSaid {
  const { item, scene, wiring, wired, bare } = applied;
  const places = applied.places ?? [];
  const into = `${item.name} is in ${scene.slot}`;
  const were = (n: number) => (n === 1 ? "was" : "were");
  const has = (s: string) => (held?.[s] ?? 0) > 0;
  const missing = places.filter((s) => !has(s));
  const there = places.filter(has);
  // What the scene already has of what it names, said only when it was read and found: not finding one is not saying there is none.
  const have = (some: string[]) => some.map((s) => `${elements(held![s]!)} with \`${s}\``).join(" and ");
  if (bare && (places.length === 0 || missing.length > 0)) {
    // No element of its own is the state that matters most: there is nothing to animate until the owner makes one, so it leads whatever else is left.
    const written = wired > 0 ? ` Its ${notes(wired)} ${were(wired)} written into the scene as timeline calls and play once there is an element for them.` : "";
    const left = wiring.length > 0 ? " What is still to be wired by hand is below." : "";
    const already = there.length > 0 ? ` ${scene.slot} already has ${have(there)}.` : "";
    const ask =
      places.length === 0
        ? `its style and script name classes, and elements of your own in ${scene.slot} have to carry them before there is anything to animate.`
        : `put ${quoted(missing)} on ${missing.length === 1 ? "an element" : "elements"} in ${scene.slot} before there is anything to animate.${already}`;
    return {
      state: "element",
      words: `${into}, and it has nothing to show yet.`,
      needs: `It brought no element of its own: ${ask}${written}${left}`,
      notes: wiring,
    };
  }
  // A bare component whose every named selector the scene already has an element for: it has something to animate, and says what.
  const found = bare ? ` It brought no element of its own: ${scene.slot} already has ${have(places)}, which it animates.` : "";
  if (wiring.length > 0) {
    const written = wired > 0 ? ` ${notes(wired)} ${were(wired)} written into the scene; the rest is below.` : "";
    return { state: "by-hand", words: `${into}, but it will not animate until it is wired by hand.${written}${found}`, notes: wiring, needs: null };
  }
  if (scene.how === "mounted") return { state: "running", words: `${into} and animates itself: nothing more is needed.`, notes: [], needs: null };
  if (wired > 0) return { state: "running", words: `${into}, with ${notes(wired)} written into the scene as timeline calls: it animates from the scene's start.${found}`, notes: [], needs: null };
  return { state: "running", words: `${into} and needs no wiring.`, notes: [], needs: null };
}

/**
 * What the rail says after a block was dropped (HomeStudio#145): one of two things happened, and they are
 * not the same sentence. A block put on the cut became a **scene** of its own; a block the registry tags an
 * overlay was **mounted over** the scene playing there (#140, #144), which is not a new scene at all, so it
 * is not said in the language of one — "over gp-intro, 5 s in, for 9 s" and not "added at 12 s".
 *
 * `instead` is the way out, offered on the same drop and never asked first (#136): for a mount it is "put it
 * on its own", the scene of #121. A block that became a scene has no way out to offer, since that is already
 * the plainest thing it could have done, and a mount cut short by the scene's end says so, because 2 s of a
 * 9 s badge is a thing the owner would otherwise discover in the player.
 */
export interface PutSaid {
  words: string;
  /** Whether "put it on its own" is worth offering: true only for a block that was mounted over a scene. */
  instead: boolean;
}

/** An overlay's own name on the timeline and in a tooltip: the block's title, the registry's name where it has none. */
export const overlayLabel = (overlay: { block: string }, titles?: Titles): string => titled(overlay.block, titles);

/** Seconds as the studio says them: whole where they are whole, one decimal where they are not. */
const secs = (n: number) => `${Math.round(n * 10) % 10 === 0 ? Math.round(n) : Math.round(n * 10) / 10} s`;

export function putSaid(answer: { item: { name: string }; scene?: { slot: string; at: number; seconds: number }; mounted?: { slot: string; over: string; start: number; seconds: number } }, titles?: Titles): PutSaid | null {
  const title = titled(answer.item.name, titles);
  if (answer.mounted) {
    const m = answer.mounted;
    // What it plays against what it would: the scene ending first is the one thing a mount silently does to it.
    const cut = m.seconds > 0 ? `, for ${secs(m.seconds)}` : "";
    return { words: `${title} is over ${m.over}, ${secs(m.start)} in${cut}.`, instead: true };
  }
  if (answer.scene) return { words: `${title} is in the video at ${secs(answer.scene.at)}, ${secs(answer.scene.seconds)} of its own.`, instead: false };
  return null;
}

/** What the length of a mount says when the scene it covers ended first, so the owner is not left to find it in the player. */
export function mountCutShort(mounted: { seconds: number }, item: { duration?: number | null }): string | null {
  const own = item.duration ?? 0;
  return own > 0 && mounted.seconds > 0 && mounted.seconds < own - 0.05 ? `Its own ${secs(own)} did not fit: the scene ends first, so it plays ${secs(mounted.seconds)}.` : null;
}

/** An overlay with the second of the cut it begins at: its scene's start plus how far into that scene it is. */
export interface OverlayAt extends MountedOverlay {
  over: string;
  start: number;
}

/**
 * Every overlay of a composition with the second of the **cut** it plays at, in order, at any depth. A scene
 * inside a holder carries its own overlays, and such a scene's `start` is counted from its holder's start,
 * not the cut's, so the holders it is inside are added up on the way down; an overlay's own `at` is counted
 * from the scene it covers, so it is added last.
 */
export function overlaysOf(scenes: readonly CompositionShot[]): OverlayAt[] {
  const out: OverlayAt[] = [];
  const walk = (level: readonly CompositionShot[], offset: number) => {
    for (const s of level) {
      for (const o of s.overlays ?? []) out.push({ ...o, over: s.slot, start: Math.round((offset + s.start + o.at) * 1000) / 1000 });
      if (s.scenes) walk(s.scenes, offset + s.start);
    }
  };
  walk(scenes, 0);
  return out.sort((a, b) => a.start - b.start || a.slot.localeCompare(b.slot));
}

/**
 * What a scene says of the registry in the Scenes row and the inspector (HomeStudio#124): a scene a block made
 * reads as that block, by the title the registry gives it (the rail already reads it) and by its name where the
 * registry could not be read; the components applied to it are listed by the same rule. A scene no block made and
 * no component was applied to says nothing here, so it reads as it always did. Nothing is guessed: `block` and
 * `components` are what the scene's own root says (HomeStudio#123).
 */
export type Titles = ReadonlyMap<string, string>;

/** The registry's titles by name, for the items it holds. */
export const titlesOf = (items: Pick<CatalogItem, "name" | "title">[]): Titles => new Map(items.map((i) => [i.name, i.title]));

/** An item's title, else its name: the registry may be unreadable, or not hold an item a composition names. */
export const titled = (name: string, titles?: Titles): string => titles?.get(name)?.trim() || name;

/**
 * Whether a scene says anything of the registry at all, so that the registry is only read for a composition
 * that has some: the block it was made from, the components applied to it, or a block laid **over** it
 * (HomeStudio#144), whose title the Blocks row says the same way.
 */
export const fromRegistry = (scene: { block?: string; components?: string[]; overlays?: { block: string }[] }): boolean => !!scene.block || !!scene.components?.length || !!scene.overlays?.length;

/**
 * The words a Scenes row clip carries: the title the owner gave its copy, else the title of the block it was made
 * from, else its slot. A hand-made scene's is its copy's title or its slot, as it was before.
 */
export function sceneLabel(scene: { slot: string; copy?: { title: string | null }; block?: string }, titles?: Titles): string {
  return scene.copy?.title?.trim() || (scene.block ? titled(scene.block, titles) : scene.slot);
}

/** The components applied to a scene, each by its title, in the order they were applied. */
export const componentsSaid = (scene: { components?: string[] }, titles?: Titles): string[] => (scene.components ?? []).map((c) => titled(c, titles));

/**
 * The tooltip of the one mark a block's clip carries (a component is not marked on the clip: it is a matter of the
 * scene's inside and a clip is read at a glance, so the components are only in this line and in the inspector).
 * Null for a scene no block made.
 */
export function blockMark(scene: { block?: string; components?: string[] }, titles?: Titles): string | null {
  if (!scene.block) return null;
  const parts = componentsSaid(scene, titles);
  return `Block ${titled(scene.block, titles)}, from HyperFrames' registry${parts.length ? `, with ${parts.join(", ")}` : ""}`;
}

/**
 * What the inspector heads a scene's settings with: for a block's scene its title, and under it what it came from
 * (the registry's name, so the title can be found again) and the components applied to it; for any other scene
 * with components, only those. Null for a scene that says neither.
 */
export function madeOfSaid(scene: { block?: string; components?: string[] }, titles?: Titles): { title: string | null; from: string | null; components: { name: string; title: string }[] } | null {
  if (!fromRegistry(scene)) return null;
  return {
    title: scene.block ? titled(scene.block, titles) : null,
    from: scene.block ? `the block ${scene.block} of HyperFrames' registry` : null,
    components: (scene.components ?? []).map((name) => ({ name, title: titled(name, titles) })),
  };
}
