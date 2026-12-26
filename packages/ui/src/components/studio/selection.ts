/**
 * What's picked in the studio, as the address keeps it (`?sel=`): a scene, one of its cues, an audio
 * clip, an audio track (HomeStudio#103) or a comment (HomeStudio#113) or an item of any lane (`item:<lane>:<id>`: a cut, a camera key). More scenes or cues picked with ⇧
 * or ⌘ go with the lead pick, by key. Pure.
 */
import type { CompositionDetail } from "@homestudio/contract/api";
import { clipRow } from "@homestudio/contract/rows";
import { sceneOf } from "@homestudio/contract/scenes";
import { everyClip } from "./scene-level";

export type Pick = { kind: "cue"; slot: string; id: string } | { kind: "scene"; slot: string } | { kind: "audio"; id: string } | { kind: "track"; n: number } | { kind: "comment"; id: string } | { kind: "item"; lane: string; id: string } | null;

export const writePick = (p: Pick): string | null => {
  if (!p) return null;
  if (p.kind === "cue") return `cue:${p.slot}:${p.id}`;
  if (p.kind === "scene") return `scene:${p.slot}`;
  if (p.kind === "audio") return `audio:${p.id}`;
  if (p.kind === "comment") return `comment:${p.id}`;
  if (p.kind === "item") return `item:${p.lane}:${p.id}`;
  return `track:${p.n}`;
};

export function readPick(s: string | null): Pick {
  if (!s) return null;
  const [kind, slot, ...id] = s.split(":");
  if (kind === "cue" && slot && id.length) return { kind, slot, id: id.join(":") };
  if (kind === "scene" && slot) return { kind, slot };
  if (kind === "audio" && slot) return { kind, id: slot };
  if (kind === "comment" && slot) return { kind, id: slot };
  if (kind === "item" && slot && id.length) return { kind, lane: slot, id: id.join(":") };
  if (kind === "track" && Number(slot) >= 1) return { kind, n: Number(slot) };
  return null;
}

/** The scene a pick is in: a scene's or a cue's. */
export const slotOf = (p: Pick): string | null => (p && (p.kind === "scene" || p.kind === "cue") ? p.slot : null);

/** Whether what `p` picks is on a locked row (`rows.ts`): nothing picks it. A camera key is on no such row. */
export function isLocked(detail: CompositionDetail | undefined, p: Pick): boolean {
  const locked = detail?.rows?.locked;
  if (!detail || !locked || !p) return false;
  if (p.kind === "scene") return locked.includes(clipRow(detail.above?.find((s) => s.slot === p.slot)?.row));
  if (p.kind === "cue") return locked.includes("text") && sceneOf(everyClip(detail), p.slot)?.elements.find((e) => e.id === p.id)?.props.camera === undefined;
  if (p.kind !== "audio") return false;
  const sound = detail.audio.clips.find((c) => c.id === p.id);
  return !!sound && locked.includes(`a${sound.track}`);
}

/** The id picked on `lane`, when the pick is an item of that lane; else null. One pick shape for every lane's items. */
export const itemOf = (p: Pick, lane: string): string | null => (p && p.kind === "item" && p.lane === lane ? p.id : null);

/** A cue's key among the picks, `<slot>:<id>`. */
export const cueKey = (slot: string, id: string) => `${slot}:${id}`;

/** A cue's key back to its scene and id; an id may hold colons. */
export function splitCueKey(key: string): { slot: string; id: string } {
  const [slot, ...id] = key.split(":");
  return { slot: slot!, id: id.join(":") };
}

/**
 * A ⇧ or ⌘ click on `key`: it joins the picks, or leaves them if it's there and isn't the only one. The
 * lead pick (`lead`, the one the address holds) counts as picked. Answers the picks and the lead after:
 * the key clicked if it's still picked, else the first left.
 */
export function toggleMore(picks: ReadonlySet<string>, lead: string | null, key: string): { picks: Set<string>; lead: string } {
  const next = new Set(picks);
  if (lead !== null) next.add(lead);
  if (next.has(key) && next.size > 1) next.delete(key);
  else next.add(key);
  return { picks: next, lead: next.has(key) ? key : [...next][0]! };
}

/** Everything picked with ⇧ or ⌘ besides the lead, each kind its own: scenes by slot, cues by `cueKey`, sounds by id. */
export interface MorePicks {
  scenes: ReadonlySet<string>;
  cues: ReadonlySet<string>;
  sounds: ReadonlySet<string>;
}
export const NO_MORE: MorePicks = { scenes: new Set(), cues: new Set(), sounds: new Set() };

/** All that's picked, the lead first: what a key or a menu acts on. */
export function allPicks(lead: Pick, more: MorePicks): Pick[] {
  const keys = [lead, ...[...more.scenes].map((slot) => ({ kind: "scene", slot }) as const), ...[...more.cues].map((key) => ({ kind: "cue", ...splitCueKey(key) }) as const), ...[...more.sounds].map((id) => ({ kind: "audio", id }) as const)].map(writePick);
  return [...new Set(keys)].flatMap((key) => readPick(key) ?? []);
}

/** These picked together, each kind its own. */
export const moreOf = (picks: readonly Pick[]): MorePicks => ({
  scenes: new Set(picks.flatMap((p) => (p?.kind === "scene" ? [p.slot] : []))),
  cues: new Set(picks.flatMap((p) => (p?.kind === "cue" ? [cueKey(p.slot, p.id)] : []))),
  sounds: new Set(picks.flatMap((p) => (p?.kind === "audio" ? [p.id] : []))),
});

/** A ⇧ or ⌘ click on a clip, a text or a sound: it joins what's picked, whatever its kind, or leaves it (`toggleMore`). */
export function pickAlso(lead: Pick, more: MorePicks, clicked: Pick): { more: MorePicks; lead: Pick } {
  const joins = lead?.kind === "scene" || lead?.kind === "cue" || lead?.kind === "audio";
  const { picks, lead: now } = toggleMore(new Set(allPicks(joins ? lead : null, more).map((p) => writePick(p)!)), null, writePick(clicked)!);
  return { more: moreOf([...picks].map(readPick)), lead: readPick(now) };
}
