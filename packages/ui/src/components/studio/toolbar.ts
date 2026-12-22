import type { CompositionDetail, CueElement } from "@homestudio/contract/api";
import { isHolding, placedLeaves, sceneOf } from "@homestudio/contract/scenes";
import { cueWords } from "./composition-helpers";
import { kindLook } from "./kinds";
import { groupable, type SceneLevel } from "./scene-level";
import type { Pick } from "./selection";

/**
 * What the studio's toolbar and its right-click menus act on, pure: what Delete would delete given what's
 * picked, and the cue kinds a composition already uses, which the Add menu and the Text tab copy.
 */

/** What Delete takes away, and how its tooltip says so. */
export type DeleteTarget =
  | { kind: "cue"; slot: string; id: string; words: string }
  | { kind: "audio"; id: string; words: string }
  | { kind: "scene"; slot: string; words: string };

/**
 * What Delete would delete: the picked cue, audio clip or scene, or nothing (a comment or a track picked,
 * or nothing at all). A brought-in composition keeps its scenes and its sound, as its ⌫ always has.
 */
export function deleteTarget(pick: Pick, detail: CompositionDetail): DeleteTarget | null {
  if (!pick) return null;
  if (pick.kind === "cue") {
    const e = sceneOf(detail.shotsInOrder, pick.slot)?.elements.find((x) => x.id === pick.id);
    if (!e) return null;
    const words = cueWords(e);
    return { kind: "cue", slot: pick.slot, id: pick.id, words: `Delete the ${kindLook(e.kind).label.toLowerCase()}${words ? ` "${words}"` : ""}` };
  }
  if (detail.source) return null;
  if (pick.kind === "audio") {
    const clip = detail.audio.clips.find((c) => c.id === pick.id);
    if (!clip) return null;
    const track = detail.audio.tracks.find((t) => t.n === clip.track);
    return { kind: "audio", id: pick.id, words: `Delete the audio clip${track ? ` on ${track.label}` : ""}` };
  }
  if (pick.kind === "scene") {
    const s = sceneOf(detail.shotsInOrder, pick.slot);
    if (!s) return null;
    const inside = s.scenes ? ` and the ${s.scenes.length} ${s.scenes.length === 1 ? "scene" : "scenes"} inside it` : "";
    return { kind: "scene", slot: s.slot, words: `Delete the scene ${s.copy?.title || s.slot}${inside}: the scenes after it close up` };
  }
  return null;
}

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
  for (const s of placedLeaves(detail.shotsInOrder))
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
