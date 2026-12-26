import { applyEdit, freeSlot, type HandEdit, pastedText, pasteNames, pasteTrack, playingAt, type Timeline, type TimelineClip } from "@homestudio/contract/hand-edits";
import { findScene, leavesOf, slotsOf, trackWithRoom } from "@homestudio/contract/scenes";
import { liveValue } from "@/lib/live-value";
import { r3 } from "./composition-helpers";
import type { Pick } from "./selection";
import type { DeleteTarget } from "./toolbar";

/**
 * What's copied or cut, and where a paste puts it (editor-by-hand 834). One clipboard for every composition, so what is
 * copied in one is pasted into another. Everything but `clipboard` itself is pure.
 */

export interface Copied {
  /** The composition it was copied from. */
  from: string;
  /** In the order they play. */
  slots: string[];
  /** Sounds picked by themselves: those of the clips come with them. */
  sounds: string[];
  texts: { slot: string; id: string }[];
  /** The composition as it was then: once cut, the only place it still is. */
  timeline: Timeline;
  cut?: true;
}

export const clipboard = liveValue<Copied | null>(null);

const ONE_PLACE = "That clip plays a composition of its own, so it can't be copied: make a copy of that composition instead.";
const ELSEWHERE = "Only clips that play a recording can be pasted into another composition.";
const GONE = "What was copied isn't there any more: undo, then copy it again.";

const clipsOf = (t: Timeline): TimelineClip[] => [...t.clips, ...(t.above ?? [])];
const clipIn = (t: Timeline, slot: string) => findScene(clipsOf(t), slot)?.scene;

/** What's picked, ready to paste; or why it can't be. */
export function copyOf(from: string, timeline: Timeline, { slots, sounds, texts }: Omit<DeleteTarget, "words">): Copied | string {
  const clips = slots.flatMap((slot) => clipIn(timeline, slot) ?? []).sort((a, b) => a.start - b.start);
  const leaves = leavesOf(clips).map((l) => l.scene);
  if (leaves.some((c) => c.copies === "nowhere")) return ONE_PLACE;
  const own = new Set(slotsOf(clips));
  return { from, slots: clips.map((c) => c.slot), sounds: sounds.filter((id) => !own.has(timeline.sounds.find((s) => s.id === id)?.clip ?? "")), texts, timeline };
}

/** Whether deleting this takes away all that was copied here, so that it's kept as a cut keeps it. */
export function goesWith(copied: Copied | null, name: string, timeline: Timeline, target: Omit<DeleteTarget, "words">): boolean {
  if (!copied || copied.cut || copied.from !== name) return false;
  // The engine keeps what is deleted only when all of it can be copied.
  if (typeof copyOf(name, timeline, target) === "string") return false;
  const all = (some: string[], of: string[]) => some.every((x) => of.includes(x));
  const key = (t: { slot: string; id: string }) => `${t.slot}:${t.id}`;
  return all(copied.slots, target.slots) && all(copied.sounds, target.sounds) && all(copied.texts.map(key), target.texts.map(key));
}

/** Why it can't be pasted into `name`; null when it can. */
export function pasteRefusal(copied: Copied, name: string): string | null {
  if (copied.from === name) return null;
  const clips = copied.slots.flatMap((slot) => clipIn(copied.timeline, slot) ?? []);
  return leavesOf(clips).some((l) => l.scene.copies !== "anywhere") ? ELSEWHERE : null;
}

type Paste = Extract<HandEdit, { do: "paste" }>;

/**
 * The paste at `at` seconds: clips go after the clip of the main row playing there when it is past its middle, else before
 * it, at the end when none plays. Clips of the rows above go in theirs again, as far from the clips copied with them, or the
 * first at the playhead. Sounds and texts keep their place against the clips copied with them; with none, the
 * first begins at the playhead. Everything new is named here, so it can be picked (`picks`). Or why it can't be done.
 */
export function planPaste(copied: Copied, onto: { name: string; timeline: Timeline }, at: number): { edit: Paste; picks: Pick[] } | string {
  const { timeline: t } = onto;
  const refusal = pasteRefusal(copied, onto.name);
  if (refusal) return refusal;
  const away = copied.from !== onto.name;
  const kept = away || !!copied.cut;
  const from = kept ? copied.timeline : t;
  const clips = copied.slots.flatMap((slot) => clipIn(from, slot) ?? []);
  const sounds = copied.sounds.flatMap((id) => from.sounds.find((s) => s.id === id) ?? []);
  const texts = copied.texts.flatMap(({ slot, id }) => {
    const clip = clipIn(from, slot);
    const text = clip?.texts.find((x) => x.id === id);
    return text ? [{ slot, id, start: clip!.start + text.start }] : [];
  });
  if (clips.length < copied.slots.length || sounds.length < copied.sounds.length || texts.length < copied.texts.length) return GONE;

  const taken = [t, ...(copied.cut ? [from] : [])].flatMap((x) => [...slotsOf(clipsOf(x)), ...x.sounds.flatMap((s) => [s.id, s.wordsOf])]);
  const names = pasteNames({ clips, sounds: sounds.map(({ id }) => ({ id, start: 0 })) }, { clips: clipsOf(from), sounds: from.sounds }, taken)!;
  const under = playingAt(t.clips, at);
  const main = clips.filter((c) => !from.above?.some((a) => a.slot === c.slot));
  const place = !main.length || !under ? {} : at - under.start > under.seconds / 2 ? { after: under.slot } : { before: under.slot };
  const lands = !main.length ? at : !under ? Math.max(0, ...t.clips.map((c) => c.start + c.seconds)) : "after" in place ? under.start + under.seconds : under.start;
  const earliest = Math.min(...(main.length ? main : clips).map((c) => c.start));
  const upper = (slot: string) => {
    const c = from.above?.find((a) => a.slot === slot);
    return c && { start: r3(Math.max(0, lands + c.start - earliest)), row: c.row };
  };
  const base: Paste = {
    do: "paste",
    ...(away ? { from: copied.from } : {}),
    ...(copied.cut ? { cut: true } : {}),
    ...(kept ? { source: from } : {}),
    ...place,
    ...(clips.length
      ? {
          clips: clips.map(({ slot }, i) => {
            const own = new Map([...names.clips[i]!, ...names.linked[i]!]);
            const as = own.get(slot)!;
            own.delete(slot);
            return { slot, as, ...upper(slot), ...(own.size ? { names: Object.fromEntries(own) } : {}) };
          }),
        }
      : {}),
  };

  // The rest goes where it falls once the clips are in.
  const after = clips.length ? applyEdit(t, base) : t;
  const first = Math.min(...sounds.map((s) => s.start), ...texts.map((x) => x.start));
  const placed = (start: number) => {
    const i = Math.max(0, clips.findLastIndex((c) => c.start <= start + 1e-6));
    const beside = clips[i];
    const now = beside && clipIn(after, names.clips[i]!.get(beside.slot)!);
    return r3(Math.max(0, now ? now.start + start - beside.start : at + start - first));
  };
  const laid = [...after.sounds];
  const tracks = [...after.tracks];
  const newSounds = sounds.map((s, i) => {
    const voice = from.tracks.some((x) => x.n === s.track && x.voice);
    const lies = { id: names.sounds[i]!, start: placed(s.start), duration: s.duration };
    const track = trackWithRoom({ ...lies, track: away ? pasteTrack(tracks, { n: s.track, voice }) : s.track }, laid, tracks);
    if (!tracks.some((x) => x.n === track)) tracks.push({ n: track, voice });
    laid.push({ ...s, ...lies, track });
    return { id: s.id, as: lies.id, start: lies.start, track };
  });
  const leaves = leavesOf(after.clips).map((l) => l.scene);
  const given = new Map(leaves.map((c) => [c.slot, c.texts.map((x) => x.id)]));
  const newTexts = texts.map((x) => {
    const start = placed(x.start);
    const clip = playingAt(leaves, start);
    // None plays there: the engine says so.
    if (!clip) return { on: null, sent: { slot: x.slot, id: x.id, start } };
    const ids = given.get(clip.slot)!;
    const as = freeSlot(pastedText(x, clip.slot), ids);
    ids.push(as);
    return { on: clip.slot, sent: { slot: x.slot, id: x.id, as, start } };
  });
  return {
    edit: { ...base, ...(newSounds.length ? { sounds: newSounds } : {}), ...(newTexts.length ? { texts: newTexts.map((x) => x.sent) } : {}) },
    picks: [
      ...names.clips.map((own, i): Pick => ({ kind: "scene", slot: own.get(clips[i]!.slot)! })),
      ...names.sounds.map((id): Pick => ({ kind: "audio", id })),
      ...newTexts.flatMap((x): Pick[] => (x.on && x.sent.as ? [{ kind: "cue", slot: x.on, id: x.sent.as }] : [])),
    ],
  };
}
