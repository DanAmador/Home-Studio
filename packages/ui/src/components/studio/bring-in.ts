import type { RecordingSpan } from "@homestudio/contract/api";
import { addRefusal, applyEdit, freeSlot, type HandEdit, type LibraryFacts, type Timeline, voiceTrack } from "@homestudio/contract/hand-edits";
import { slotsOf, trackWithRoom } from "@homestudio/contract/scenes";
import { slug } from "@/lib/library";
import { r3 } from "./composition-helpers";
import type { Pick as Picked } from "./selection";

/** Where recordings from Media, or files from the computer, go on the timeline (editor-by-hand 837). Pure: use-put-in.ts does it. */

/** A place asked for: a moment, and the row of clips (0 the main one, 1 to 3 above it) or the sound row it is on. */
export type Where = { at: number; before?: string; after?: string } & ({ row: number } | { track: number });

/** One of them as the rules have it land. */
export interface Lands {
  /** The clip's slot, or the sound's id. */
  key: string;
  name: string;
  start: number;
  seconds: number;
  row?: number;
  track?: number;
}

export interface Plan {
  edit: HandEdit;
  lands: Lands[];
  /** The timeline with all of them in, but themselves left out: the gap they make. */
  around: Timeline;
  picks: Picked[];
  /** What stays in Media, and why; null when all of it goes in. */
  left: string | null;
}

/** A brought-in video's row of clips is its own: the page says it its own way. */
export const BROUGHT_IN = "brought in";
export const INSIDE = "Go out of this scene first: recordings go in the whole video's rows, or in a sound row.";
const TAKEN = "Another sound is there: let go where the row is free.";
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The place in the main row nearest a moment: before the first clip whose middle is past it, as a carried clip lands. */
export function inMainRow(t: Pick<Timeline, "clips">, at: number): Where {
  const next = t.clips.find((c) => at <= c.start + c.seconds / 2);
  const last = t.clips.at(-1);
  return { row: 0, at, ...(next ? { before: next.slot } : last && { after: last.slot }) };
}

/** The place still there: when the clip it was beside is gone meanwhile, the one nearest its moment. */
const placeNow = (t: Timeline, w: Where): Where => {
  if ("track" in w || w.row > 0) return "row" in w && !t.clips.length ? inMainRow(t, w.at) : w;
  const beside = w.before ?? w.after;
  return beside !== undefined && t.clips.some((c) => c.slot === beside) ? w : inMainRow(t, w.at);
};

/** Whether they go in a sound row wherever they are let go: nothing in them to see. */
export const soundsOnly = (recs: readonly LibraryFacts[]): boolean => recs.length > 0 && recs.every((r) => r.kind === "audio");

/** A recording to put in: all of it, or its `span`. */
export type Part = LibraryFacts & { span?: RecordingSpan };
/** How long it lasts on the timeline, in seconds. */
export const lasts = (r: { seconds: number | null; span?: RecordingSpan }): number => (r.span ? r3(r.span.to - r.span.from) : (r.seconds ?? 0));

/** Recordings put in at a place, in their order, one change for all of them; a sentence when none can go there. */
export function planAdd(t: Timeline, recordings: readonly Part[], asked: Where): Plan | string {
  let where = placeNow(t, asked);
  const inSoundRow = "track" in where || soundsOnly(recordings);
  if (!inSoundRow && t.broughtIn) return BROUGHT_IN;
  const why = new Map(recordings.map((r) => [r, r.kind === "image" ? `${nameOf(r.path)} is a picture: only videos and sounds go on the timeline yet.` : !inSoundRow && r.kind === "audio" ? `${nameOf(r.path)} is sound alone, so it stayed in Media: put it in a sound row.` : addRefusal(r, r.span, inSoundRow)]));
  const going = recordings.filter((r) => !why.get(r));
  const left = [...why.values()].filter((w): w is string => !!w).join(" ") || null;
  if (!going.length) return left ?? "There is nothing to put in.";
  if (inSoundRow && !("track" in where)) {
    const n = voiceTrack(t.tracks);
    const duration = going.reduce((sum, r) => sum + lasts(r), 0);
    where = { at: where.at, track: trackWithRoom({ id: "", track: n, start: where.at, duration }, t.sounds, t.tracks.some((x) => x.n === n) ? t.tracks : [...t.tracks, { n, voice: true }]) };
  }

  const taken = [...slotsOf(t.clips), ...(t.above ?? []).map((c) => c.slot), ...t.sounds.flatMap((s) => [s.id, s.wordsOf])];
  const free = (base: string) => {
    const id = freeSlot(base, taken);
    taken.push(id);
    return id;
  };
  const named = going.map((r) => {
    const base = slug(nameOf(r.path).replace(/\.[^.]+$/, "")).slice(0, 40).replace(/-+$/, "");
    return { recording: r.path, ...(r.span && { span: r.span }), as: inSoundRow ? base || "sound" : free(base), sound: r.voice ? free(base || "sound") : "" };
  });
  const at = r3(Math.max(0, where.at));
  const place = "track" in where ? { start: at, track: where.track } : where.row > 0 ? { start: at, row: where.row } : where.before !== undefined ? { before: where.before } : where.after !== undefined ? { after: where.after } : {};
  const edit: HandEdit = { do: "add", recordings: named, library: going, ...place };
  const to = applyEdit(t, edit);
  if (to === t) return inSoundRow ? TAKEN : "There's no room for it there.";

  const keys = named.map((n) => (inSoundRow ? n.sound : n.as));
  const lands = keys.map((key, i): Lands => {
    const name = nameOf(going[i]!.path);
    const sound = inSoundRow ? to.sounds.find((s) => s.id === key)! : null;
    if (sound) return { key, name, start: sound.start, seconds: sound.duration, track: sound.track };
    const above = to.above?.find((c) => c.slot === key);
    const clip = above ?? to.clips.find((c) => c.slot === key)!;
    return { key, name, start: clip.start, seconds: clip.seconds, row: above?.row ?? 0 };
  });
  const own = new Set(named.flatMap((n) => (inSoundRow ? [n.sound] : [n.as, n.sound])));
  return {
    edit,
    lands,
    around: { ...to, clips: to.clips.filter((c) => !own.has(c.slot)), ...(to.above && { above: to.above.filter((c) => !own.has(c.slot)) }), sounds: to.sounds.filter((s) => !own.has(s.id)), tracks: t.tracks },
    picks: keys.map((key): Picked => (inSoundRow ? { kind: "audio", id: key } : { kind: "scene", slot: key })),
    left,
  };
}
