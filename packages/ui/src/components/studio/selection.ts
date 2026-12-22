/**
 * What's picked in the studio, as the address keeps it (`?sel=`): a scene, one of its cues, an audio
 * clip, an audio track (HomeStudio#103) or a comment (HomeStudio#113) or an item of any lane (`item:<lane>:<id>`: a cut, a camera key). More scenes or cues picked with ⇧
 * or ⌘ go with the lead pick, by key. Pure.
 */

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
