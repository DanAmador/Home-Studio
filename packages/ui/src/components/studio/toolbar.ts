import type { AudioClip, CompositionDetail, CompositionShot, CueElement } from "@homestudio/contract/api";
import { findScene, isHolding, placedLeaves, sceneOf } from "@homestudio/contract/scenes";
import { cueWords } from "./composition-helpers";
import { kindLook } from "./kinds";
import { everyClip, groupable, type SceneLevel } from "./scene-level";
import type { Pick } from "./selection";

/**
 * What the studio's toolbar and its right-click menus act on, pure: what Delete would delete given what's
 * picked, and the cue kinds a composition already uses, which the Add menu and the Text tab copy.
 */

/** The most lines a clip's right-click menu has. */
export const MENU_LINES = 10;
/** A clip's actions, the most wanted first: past ten lines the last ones are left to the ⋯ menu. */
const WANTED = ["split", "split-at", "delete", "copy", "cut", "paste", "duplicate", "trim-start", "trim-end", "in", "unlink", "hold", "hold-end", "group", "ungroup", "ask", "brief", "recipe"];

/**
 * A clip's right-click menu out of everything that can be done to it, in the same order: one Split line (at the playhead
 * when it is over the clip, else where the click was), no trim that can't act, and never more than ten lines.
 */
export function clipMenu<T extends { id: string }>(actions: readonly T[], overClip: boolean): T[] {
  const can = actions.filter((a) => (overClip ? a.id !== "split-at" : !["split", "trim-start", "trim-end"].includes(a.id)));
  const rank = (a: T) => (WANTED.indexOf(a.id) + 1 || WANTED.length + 1);
  const kept = new Set([...can].sort((a, b) => rank(a) - rank(b)).slice(0, MENU_LINES));
  return can.filter((a) => kept.has(a));
}

/** What Delete takes away in one change, and how its tooltip says so. */
export interface DeleteTarget {
  slots: string[];
  sounds: string[];
  texts: { slot: string; id: string }[];
  words: string;
}

/**
 * What Delete would delete: every clip, sound and cue picked, or nothing (a comment or a track picked, or nothing at
 * all). What is inside a clip that goes, goes with it. A brought-in composition keeps its scenes and its sound.
 */
export function deleteTarget(picks: readonly Pick[], detail: CompositionDetail): DeleteTarget | null {
  const shots = everyClip(detail);
  const placeOf = (slot: string) => findScene(shots, slot);
  const picked = new Set(detail.source ? [] : picks.flatMap((p) => (p?.kind === "scene" && placeOf(p.slot) ? [p.slot] : [])));
  const goes = (slot: string) => picked.has(slot) || !!placeOf(slot)?.path.some((s) => picked.has(s));
  const slots = [...picked].filter((slot) => !placeOf(slot)!.path.some((s) => picked.has(s)));
  const clips = detail.source ? [] : detail.audio.clips.filter((c) => picks.some((p) => p?.kind === "audio" && p.id === c.id));
  const texts = picks.flatMap((p) => {
    const e = p?.kind === "cue" && !goes(p.slot) ? sceneOf(shots, p.slot)?.elements.find((x) => x.id === p.id) : undefined;
    return e && p?.kind === "cue" ? [{ slot: p.slot, id: p.id, e }] : [];
  });
  const count = slots.length + clips.length + texts.length;
  if (count === 0) return null;
  const of = (n: number, one: string) => (n === 0 ? [] : [`${n} ${one}${n === 1 ? "" : "s"}`]);
  const several = () => `Delete ${new Intl.ListFormat("en").format([...of(slots.length, "clip"), ...of(clips.length, "sound"), ...of(texts.length, "text")])}`;
  const words = count > 1 ? several() : slots[0] ? sceneWords(sceneOf(shots, slots[0])!, detail) : clips[0] ? soundWords(clips[0], detail) : cueDelete(texts[0]!.e);
  return { slots, sounds: clips.map((c) => c.id), texts: texts.map(({ slot, id }) => ({ slot, id })), words };
}

const sceneWords = (s: CompositionShot, { above }: CompositionDetail) => {
  if (above?.some((a) => a.slot === s.slot)) return `Delete the clip ${s.copy?.title || s.slot}`;
  const inside = s.scenes ? ` and the ${s.scenes.length} ${s.scenes.length === 1 ? "scene" : "scenes"} inside it` : "";
  return `Delete the scene ${s.copy?.title || s.slot}${inside}: the scenes after it close up`;
};
const soundWords = (clip: AudioClip, detail: CompositionDetail) => {
  const track = detail.audio.tracks.find((t) => t.n === clip.track);
  return `Delete the audio clip${track ? ` on ${track.label}` : ""}`;
};
const cueDelete = (e: CueElement) => {
  const words = cueWords(e);
  return `Delete the ${kindLook(e.kind).label.toLowerCase()}${words ? ` "${words}"` : ""}`;
};

/** HomeStudio's own cue kinds, which the Add menu and the Text tab add new. */
export const NATIVE_KINDS = ["caption", "zoom", "highlight"] as const;

/** What a kind is called where it's added: a caption is how text goes on the picture. */
export const addLabel = (kind: string): string => (kind === "caption" ? "Text and caption" : kindLook(kind).label);

/** A kind the composition already uses: how many it has, and the first in the scene at the playhead, which is what gets copied. */
export interface OwnKind {
  kind: string;
  count: number;
  here: CueElement | undefined;
}

/** The kinds of cue the composition uses, in the order they first appear, each with one in `slot` to copy. */
export function ownKinds(detail: CompositionDetail, slot: string | undefined): OwnKind[] {
  const kinds = new Map<string, OwnKind>();
  // Cues live in the scenes that play footage, at any depth.
  for (const s of placedLeaves(everyClip(detail)))
    for (const e of s.elements) {
      const k = kinds.get(e.kind) ?? { kind: e.kind, count: 0, here: undefined };
      k.count += 1;
      if (s.slot === slot && !k.here) k.here = e;
      kinds.set(e.kind, k);
    }
  return [...kinds.values()];
}

/** Group (picked neighbours of the level into one scene that holds them) or Ungroup (a holding scene's scenes lifted into its place), and how each is offered. */
export type GroupAction = { kind: "group"; slots: string[]; label: string } | { kind: "ungroup"; slot: string; label: string };

/**
 * What Group and Ungroup would do given what's picked at the level the studio is at: Group the scenes picked
 * when they're two or more neighbours there, Ungroup the scene picked when it holds scenes. A brought-in
 * composition keeps its scenes as they are.
 */
export function groupActions(detail: CompositionDetail, level: SceneLevel, pick: Pick, picks: ReadonlySet<string>): GroupAction[] {
  if (detail.source || pick?.kind !== "scene") return [];
  const out: GroupAction[] = [];
  const slots = groupable(level, new Set([...picks, pick.slot]));
  if (slots) out.push({ kind: "group", slots, label: `Group ${slots.length} scenes` });
  const s = sceneOf(detail.shotsInOrder, pick.slot);
  if (s && isHolding(s) && picks.size <= 1) out.push({ kind: "ungroup", slot: s.slot, label: `Ungroup ${s.copy?.title?.trim() || s.slot}` });
  return out;
}
