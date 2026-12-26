import { describe, expect, it } from "vitest";
import { applyEdit, type Timeline, type TimelineClip } from "@homestudio/contract/hand-edits";
import { type Copied, copyOf, goesWith, pasteRefusal, planPaste } from "./clipboard";

/** Where a paste lands and what it calls things (editor-by-hand 834). Pure; the engine agreeing with the same plan is `e2e/hand-copy.e2e.ts`. */

const clip = (slot: string, start: number, over: Partial<TimelineClip> = {}): TimelineClip => ({ slot, start, seconds: 4, head: 0, rate: 1, recording: `${slot}.mp4`, copies: "anywhere", texts: [], ...over });
const sound = (id: string, start: number, of: string | null, track = 1) => ({ id, track, start, duration: 4, from: 0, rate: 1, clip: of, recording: null, file: `${id}.m4a`, wordsOf: id, holds: { from: 0, to: 4 } });
/** a, b and c, 4 s each with their sound; a text on b at 5 s; music on track 2 from 5 to 9 s. */
const timeline = (): Timeline => ({
  clips: [clip("a", 0), clip("b", 4, { texts: [{ id: "b-hi", start: 1, duration: 1 }] }), clip("c", 8)],
  sounds: [sound("a-voice", 0, "a"), sound("b-voice", 4, "b"), sound("c-voice", 8, "c"), sound("music", 5, null, 2)],
  tracks: [{ n: 1, voice: true }, { n: 2, voice: false }],
});
const took = (what: { slots?: string[]; sounds?: string[]; texts?: { slot: string; id: string }[] }, t = timeline(), from = "one") => copyOf(from, t, { slots: [], sounds: [], texts: [], ...what }) as Copied;
const plan = (copied: Copied, at: number, t = timeline(), name = "one") => {
  const made = planPaste(copied, { name, timeline: t }, at);
  if (typeof made === "string") throw new Error(made);
  return { ...made, after: applyEdit(t, made.edit) };
};
const order = (t: Timeline) => t.clips.map((c) => c.slot);

describe("a paste of clips", () => {
  it("goes before the clip under the playhead up to its middle, after it past that, and at the end when none plays", () => {
    const c = took({ slots: ["a"] });
    expect(order(plan(c, 5).after)).toEqual(["a", "a-2", "b", "c"]);
    expect(order(plan(c, 6).after)).toEqual(["a", "a-2", "b", "c"]);
    expect(order(plan(c, 6.1).after)).toEqual(["a", "b", "a-2", "c"]);
    expect(order(plan(c, 12).after)).toEqual(["a", "b", "c", "a-2"]);
  });

  it("keeps their order whatever the order they were picked in, their sound with them, and picks the copies", () => {
    const c = took({ slots: ["b", "a"], sounds: ["b-voice"] });
    expect(c.slots).toEqual(["a", "b"]);
    expect(c.sounds).toEqual([]);
    const { after, picks } = plan(c, 0);
    expect(order(after)).toEqual(["a-2", "b-2", "a", "b", "c"]);
    expect(after.sounds.filter((s) => s.clip === "a-2" || s.clip === "b-2").map((s) => [s.start, s.clip])).toEqual([[0, "a-2"], [4, "b-2"]]);
    expect(picks).toEqual([{ kind: "scene", slot: "a-2" }, { kind: "scene", slot: "b-2" }]);
  });

  it("puts a clip above in a row above again: the first at the playhead, or as far from the main clip copied with it", () => {
    const with_ = (): Timeline => ({ ...timeline(), above: [{ ...clip("x", 5, { seconds: 1 }), row: 2, over: "b", at: 1 }] });
    const alone = plan(took({ slots: ["x"] }, with_()), 9, with_());
    expect(order(alone.after)).toEqual(["a", "b", "c"]);
    expect(alone.after.above).toMatchObject([{ slot: "x", start: 5, row: 2 }, { slot: "x-2", start: 9, row: 2, over: "c" }]);
    expect(alone.picks).toEqual([{ kind: "scene", slot: "x-2" }]);
    const both = plan(took({ slots: ["b", "x"] }, with_()), 12, with_()).after;
    expect(both.clips.at(-1)).toMatchObject({ slot: "b-2", start: 12 });
    expect(both.above!.at(-1)).toMatchObject({ slot: "x-2", start: 13, row: 2, over: "b-2" });
  });

  it("carries music and texts picked with them at their place against them", () => {
    const { after, picks } = plan(took({ slots: ["b"], sounds: ["music"] }), 12);
    expect(after.clips.at(-1)).toMatchObject({ slot: "b-2", start: 12 });
    expect(after.sounds.find((s) => s.id === "music-2")).toMatchObject({ start: 13, track: 2 });
    expect(picks).toContainEqual({ kind: "audio", id: "music-2" });
  });
});

describe("a paste of sounds and texts alone", () => {
  it("starts the first of them at the playhead, a sound on another track when its own is taken", () => {
    expect(plan(took({ sounds: ["music"] }), 0).after.sounds.find((s) => s.id === "music-2")).toMatchObject({ start: 0, track: 2 });
    const beside = plan(took({ sounds: ["music"] }), 6).after;
    expect(beside.sounds.find((s) => s.id === "music-2")).toMatchObject({ start: 6, track: 3 });
    expect(beside.tracks).toContainEqual({ n: 3, voice: false });
  });

  it("puts a text on the clip that plays there", () => {
    const { after, picks } = plan(took({ texts: [{ slot: "b", id: "b-hi" }] }), 9);
    expect(after.clips[2]!.texts).toEqual([{ id: "c-hi", start: 1, duration: 1 }]);
    expect(picks).toEqual([{ kind: "cue", slot: "c", id: "c-hi" }]);
  });
});

describe("what was cut", () => {
  it("is pasted once it's gone, under names it never had", () => {
    const cut: Copied = { ...took({ slots: ["b"] }), cut: true };
    const left = applyEdit(timeline(), { do: "delete", slots: ["b"] });
    const { edit, after } = plan(cut, 0, left);
    expect(edit).toMatchObject({ cut: true, before: "a" });
    expect(edit.from).toBeUndefined();
    expect(order(after)).toEqual(["b-2", "a", "c"]);
  });

  it("without a cut, what was deleted since can't be", () => {
    const left = applyEdit(timeline(), { do: "delete", slots: ["b"] });
    expect(planPaste(took({ slots: ["b"] }), { name: "one", timeline: left }, 0)).toMatch(/isn't there any more/);
  });

  it("is what a delete of all that was copied makes of it", () => {
    const c = took({ slots: ["b"] });
    const gone = { slots: ["a", "b"], sounds: [], texts: [] };
    expect(goesWith(c, "one", timeline(), gone)).toBe(true);
    expect(goesWith(c, "one", timeline(), { ...gone, slots: ["a"] })).toBe(false);
    expect(goesWith(c, "two", timeline(), gone)).toBe(false);
  });
});

describe("another composition", () => {
  it("takes clips that play a recording, and says which it came from", () => {
    const { edit, after } = plan(took({ slots: ["a"] }), 0, timeline(), "two");
    expect(edit.from).toBe("one");
    expect(order(after)).toEqual(["a-2", "a", "b", "c"]);
  });

  it("refuses the others in words; one that plays a composition can't be copied at all", () => {
    const t = timeline();
    delete t.clips[0]!.copies;
    expect(pasteRefusal(took({ slots: ["a"] }, t), "two")).toMatch(/recording/);
    expect(pasteRefusal(took({ slots: ["a"] }, t), "one")).toBeNull();
    t.clips[0]!.copies = "nowhere";
    expect(took({ slots: ["a"] }, t)).toMatch(/can't be copied/);
  });
});
