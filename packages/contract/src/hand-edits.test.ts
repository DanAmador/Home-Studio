import { describe, expect, it } from "vitest";
import { applyEdit, clipsInOrder, commentsAfter, joined, movedTexts, orderAfterMove, playedIn, textLength, wholeText, type HandEdit, type LibraryFacts, type Timeline, type TimelineClip, type TimelineSound, type TimelineText } from "./hand-edits";

/**
 * The edges of the editing rules, by themselves. That they agree with the engine is `engine/test/hand-edits-agree.test.ts`'s.
 * Three clips of 3, 4 and 2 s, each a stretch of a recording of 10 s from second 1, each with its own sound.
 */
const FRAME = 1 / 30;
const clip = (slot: string, start: number, seconds: number, more: Partial<TimelineClip> = {}): TimelineClip => ({ slot, start, seconds, head: 1, rate: 1, footageSeconds: 10, recording: `clips/${slot}.mp4`, plays: `clips/${slot}.mp4`, texts: [], ...more });
const sound = (of: TimelineClip): TimelineSound => ({ id: `${of.slot}-voice`, track: 1, start: of.start, duration: of.seconds, from: of.head, rate: of.rate, clip: of.slot, recording: of.recording!, file: `${of.slot}.m4a`, wordsOf: `${of.slot}-voice`, holds: { from: 0, to: 10 }, footageSeconds: 10 });
function timeline(clips: TimelineClip[] = [clip("a", 0, 3), clip("b", 3, 4), clip("c", 7, 2)]): Timeline {
  return { clips, sounds: clips.map(sound), tracks: [{ n: 1, voice: true }] };
}
const clipsOf = (t: Timeline) => t.clips.map((c) => [c.slot, c.start, c.seconds]);
/** Every clip has its sound with it: the same start, length and second of the recording. */
function expectInStep(t: Timeline): void {
  for (const c of t.clips) expect(t.sounds.filter((s) => s.clip === c.slot).map((s) => [s.start, s.duration, s.from])).toEqual([[c.start, c.seconds, c.head]]);
}
/** The edit made, and the timeline it was given left as it was. */
function made(t: Timeline, edit: HandEdit): Timeline {
  const was = structuredClone(t);
  const next = applyEdit(t, edit);
  expect(t).toEqual(was);
  return next;
}

describe("a clip of one frame", () => {
  const short = () => timeline([clip("a", 0, 3), clip("b", 3, 0.033), clip("c", 3.033, 2)]);

  it("moves and goes like any other", () => {
    expect(clipsOf(made(short(), { do: "move", order: ["b", "a", "c"] }))).toEqual([["b", 0, 0.033], ["a", 0.033, 3], ["c", 3.033, 2]]);
    expect(clipsOf(made(short(), { do: "delete", slots: ["b"] }))).toEqual([["a", 0, 3], ["c", 3, 2]]);
  });

  it("can't be split, and gets no shorter from either end", () => {
    const t = short();
    expect(applyEdit(t, { do: "split", slot: "b", at: 0.016 })).toBe(t);
    expect(made(t, { do: "trimEnd", slot: "b", seconds: 0.001 }).clips[1]!.seconds).toBeCloseTo(FRAME, 3);
    expect(made(t, { do: "trimStart", slot: "b", head: 5 }).clips[1]!.seconds).toBeCloseTo(FRAME, 2);
  });

  it("is what a trim of a longer one leaves at least", () => {
    const t = made(timeline(), { do: "trimEnd", slot: "b", seconds: 0.0001 });
    expect(clipsOf(t)).toEqual([["a", 0, 3], ["b", 3, 0.033], ["c", 3.033, 2]]);
    expectInStep(t);
  });
});

describe("the first clip", () => {
  it("trimmed at its start stays at 0, and the rest close up with their sounds", () => {
    const t = made(timeline(), { do: "trimStart", slot: "a", head: 2 });
    expect(clipsOf(t)).toEqual([["a", 0, 2], ["b", 2, 4], ["c", 6, 2]]);
    expectInStep(t);
  });

  it("deleted, the next one starts at 0", () => {
    const t = made(timeline(), { do: "delete", slots: ["a"] });
    expect(clipsOf(t)).toEqual([["b", 0, 4], ["c", 4, 2]]);
    expectInStep(t);
  });

  it("split takes the names it was given", () => {
    const t = made(timeline(), { do: "split", slot: "a", at: 1, next: "later", nextSounds: { "a-voice": "later-voice" } });
    expect(clipsOf(t).slice(0, 2)).toEqual([["a", 0, 1], ["later", 1, 2]]);
    expect(t.sounds.find((s) => s.clip === "later")?.id).toBe("later-voice");
    expectInStep(t);
  });
});

describe("the last clip", () => {
  it("moved to the front brings its sound, and moves the others up", () => {
    const t = made(timeline(), { do: "move", order: ["c", "a", "b"] });
    expect(clipsOf(t)).toEqual([["c", 0, 2], ["a", 2, 3], ["b", 5, 4]]);
    expectInStep(t);
  });

  it("deleted, leaves the others alone; the only one left can't go", () => {
    const t = timeline();
    expect(made(t, { do: "delete", slots: ["c"] })).toEqual({ ...t, clips: t.clips.slice(0, 2), sounds: t.sounds.slice(0, 2) });
    expect(applyEdit(t, { do: "delete", slots: ["a", "b", "c"] })).toBe(t);
  });

  it("is cut short by a range that runs past the end", () => {
    const t = made(timeline(), { do: "cutRange", start: 8, end: 20 });
    expect(clipsOf(t)).toEqual([["a", 0, 3], ["b", 3, 4], ["c", 7, 1]]);
    expectInStep(t);
  });
});

describe("a trim past the end of the file", () => {
  it("lets the end out as far as the recording goes", () => {
    const t = made(timeline(), { do: "trimEnd", slot: "b", seconds: 60 });
    expect(clipsOf(t)).toEqual([["a", 0, 3], ["b", 3, 9], ["c", 12, 2]]);
    expectInStep(t);
  });

  it("at 2x plays the file out in half the time", () => {
    const t = made(timeline([clip("a", 0, 3, { rate: 2 })]), { do: "trimEnd", slot: "a", seconds: 60 });
    expect(clipsOf(t)).toEqual([["a", 0, 4.5]]);
    expectInStep(t);
  });

  it("keeps a frame when the start is trimmed past it, and never starts before the file does", () => {
    expect(made(timeline(), { do: "trimStart", slot: "b", head: 60 }).clips[1]!.seconds).toBeCloseTo(FRAME, 3);
    const t = timeline();
    expect(applyEdit(t, { do: "trimStart", slot: "b", head: -1 })).toBe(t);
    expect(clipsOf(made(t, { do: "trimStart", slot: "b", head: 0 }))[1]).toEqual(["b", 3, 5]);
  });

  it("holds a sound to its file", () => {
    const t = made(timeline(), { do: "trimSound", id: "c-voice", duration: 60 });
    expect(t.sounds.at(-1)).toMatchObject({ id: "c-voice", start: 7, duration: 9 });
  });
});

describe("what is held to a moment of the footage", () => {
  const pin = { ref: "r", moment: "a/event:hit#1", edge: "start" as const, frames: 0, heard: { start: 3, end: 3 } };

  it("stays on it when its clip is trimmed and sped up", () => {
    const text = { id: "hit", start: 2, duration: 1, pin };
    const t = made(timeline([clip("a", 0, 3, { texts: [text] }), clip("b", 3, 4)]), { do: "trimStart", slot: "a", head: 2 });
    expect(t.clips[0]!.texts[0]).toMatchObject({ start: 1, duration: 1 });
    expect(made(t, { do: "speed", slot: "a", rate: 2 }).clips[0]!.texts[0]!.start).toBe(0.5);
  });

  it("is a clip's start, the clip before it as long as that takes", () => {
    const t = timeline([clip("a", 0, 2), clip("b", 2, 4, { pin })]);
    expect(clipsOf(made(t, { do: "trimStart", slot: "a", head: 0 }))).toEqual([["a", 0, 3], ["b", 3, 4]]);
  });
});

describe("an edit that can't be made", () => {
  it("gives back the very timeline it was given", () => {
    const t = timeline();
    const refused: HandEdit[] = [
      { do: "move", order: ["a", "b"] },
      { do: "trimEnd", slot: "gone", seconds: 1 },
      { do: "split", slot: "a", at: 1, next: "b" },
      { do: "speed", slot: "a", rate: 20 },
      { do: "moveSound", id: "a-voice", start: 4 },
      { do: "cutRange", start: 0, end: 9 },
    ];
    for (const edit of refused) expect(applyEdit(t, edit), edit.do).toBe(t);
  });
});

describe("a clip above the main row", () => {
  const four = () => timeline([clip("a", 0, 3), clip("b", 3, 4), clip("c", 7, 2), clip("d", 9, 6)].map((c) => ({ ...c, copies: "anywhere" as const })));
  const aboveOf = (t: Timeline) => t.above?.map((c) => [c.slot, c.row, c.start, c.seconds, c.over]);
  /** Every clip above has its sound with it, on a track with room. */
  function expectSounds(t: Timeline): void {
    for (const c of t.above ?? []) expect(t.sounds.filter((s) => s.clip === c.slot).map((s) => [s.start, s.duration])).toEqual([[c.start, c.seconds]]);
    for (const s of t.sounds) expect(t.sounds.filter((o) => o !== s && o.track === s.track && o.start < s.start + s.duration && s.start < o.start + o.duration)).toEqual([]);
  }

  it("is lifted with others as far apart as they were, and brought down where asked", () => {
    const up = made(four(), { do: "lift", slots: ["c", "a"], at: 1 });
    expect(clipsOf(up)).toEqual([["b", 0, 4], ["d", 4, 6]]);
    expect(aboveOf(up)).toEqual([["a", 1, 1, 3, "b"], ["c", 1, 8, 2, "d"]]);
    expectSounds(up);
    const down = made(up, { do: "lower", slots: ["c", "a"], before: "d" });
    expect(clipsOf(down)).toEqual([["b", 0, 4], ["a", 4, 3], ["c", 7, 2], ["d", 9, 6]]);
    expect(down.above).toBeUndefined();
    expectInStep(down);
  });

  it("goes a row up when the lowest is taken, whether that one is asked for or not", () => {
    const one = made(four(), { do: "lift", slots: ["a"], at: 1 });
    expect(aboveOf(made(one, { do: "lift", slots: ["c"], at: 2 }))).toEqual([["a", 1, 1, 3, "b"], ["c", 2, 2, 2, "b"]]);
    expect(aboveOf(made(one, { do: "lift", slots: ["c"], at: 2, row: 1 }))).toEqual([["a", 1, 1, 3, "b"], ["c", 2, 2, 2, "b"]]);
    for (const edit of [{ do: "lift", slots: ["b", "c", "d"] }, { do: "lift", slots: ["a"] }, { do: "lower", slots: ["b"] }] satisfies HandEdit[]) expect(applyEdit(one, edit), JSON.stringify(edit)).toBe(one);
  });

  it("is moved with others, as far apart in time and in rows, and a row up from another it is put on", () => {
    const up = made(made(four(), { do: "lift", slots: ["a", "c"], at: 1 }), { do: "moveAbove", slots: ["c"], row: 2 });
    expect(aboveOf(up)).toEqual([["a", 1, 1, 3, "b"], ["c", 2, 8, 2, "d"]]);
    const on = made(up, { do: "moveAbove", slots: ["a", "c"], at: 0, row: 2 });
    expect(aboveOf(on)).toEqual([["a", 2, 0, 3, "b"], ["c", 3, 7, 2, "d"]]);
    expectSounds(on);
    for (const edit of [{ slots: ["a", "c"], row: 3 }, { slots: ["b"], at: 1 }, { slots: [] }, { slots: ["a"], row: 0 }]) expect(applyEdit(up, { do: "moveAbove", ...edit })).toBe(up);
    const both = made(up, { do: "moveAbove", slots: ["c"], row: 1 });
    const onto = made(both, { do: "moveAbove", slots: ["c"], at: 3 });
    expect(aboveOf(onto)).toEqual([["a", 1, 1, 3, "b"], ["c", 2, 3, 2, "b"]]);
    expectSounds(onto);
    // The one put down goes up, though the other starts later.
    expect(aboveOf(made(both, { do: "moveAbove", slots: ["c"], at: 0 }))).toEqual([["a", 1, 1, 3, "b"], ["c", 2, 0, 2, "b"]]);
  });

  it("keeps its end when its start is trimmed, plays on in two halves, and changes speed from its start", () => {
    const up = made(four(), { do: "lift", slots: ["a", "c"], at: 1 });
    const trimmed = made(up, { do: "trimStart", slot: "a", head: 2 });
    expect(aboveOf(trimmed)).toEqual([["a", 1, 2, 2, "b"], ["c", 1, 8, 2, "d"]]);
    expectSounds(trimmed);
    expect(aboveOf(made(trimmed, { do: "trimStart", slot: "a", head: 1 }))).toEqual(aboveOf(up));
    const halves = made(trimmed, { do: "split", slot: "a", at: 0.5, next: "a-later" });
    expect(aboveOf(halves)).toEqual([["a", 1, 2, 0.5, "b"], ["a-later", 1, 2.5, 1.5, "b"], ["c", 1, 8, 2, "d"]]);
    expectSounds(halves);
    const fast = made(halves, { do: "speed", slot: "a-later", rate: 3 });
    expect(aboveOf(fast)?.[1]).toEqual(["a-later", 1, 2.5, 0.5, "b"]);
    expectSounds(fast);
    // The first let out or slower, its second half goes up; that one let out over all of the first, the first is the later one.
    for (const edit of [{ do: "trimEnd", slot: "a", seconds: 1 }, { do: "speed", slot: "a", rate: 0.5 }, { do: "trimStart", slot: "a-later", head: 1 }] satisfies HandEdit[]) {
      const t = made(halves, edit);
      expect(t.above!.map((c) => [c.slot, c.row]), JSON.stringify(edit)).toEqual(edit.do === "trimStart" ? [["a-later", 1], ["c", 1], ["a", 2]] : [["a", 1], ["c", 1], ["a-later", 2]]);
      expectSounds(t);
    }
  });

  it("is pasted where asked, in the lowest row with room, or in the main row", () => {
    const up = made(four(), { do: "lift", slots: ["c"], at: 1 });
    const t = made(up, { do: "paste", after: "a", clips: [{ slot: "c", as: "x", start: 2 }, { slot: "a", as: "y", start: 7 }, { slot: "c", as: "z" }] });
    expect(clipsOf(t)).toEqual([["a", 0, 3], ["z", 3, 2], ["b", 5, 4], ["d", 9, 6]]);
    expect(aboveOf(t)).toEqual([["c", 1, 1, 2, "a"], ["y", 1, 7, 3, "b"], ["x", 2, 2, 2, "a"]]);
    expectSounds(t);
    expect(aboveOf(made(up, { do: "paste", clips: [{ slot: "a", as: "y", start: 2, row: 1 }] }))).toEqual([["c", 1, 1, 2, "a"], ["y", 2, 2, 3, "a"]]);
    for (const clip of [{ slot: "a", row: 1 }, { slot: "a", start: -1 }, { slot: "a", start: 0, row: 4 }]) expect(applyEdit(up, { do: "paste", clips: [clip] })).toBe(up);
  });

  it("stays when the clip under it goes, and goes alone when deleted", () => {
    const up = made(four(), { do: "lift", slots: ["c"], at: 1 });
    const left = made(up, { do: "delete", slots: ["a"] });
    expect(aboveOf(left)).toEqual([["c", 1, 1, 2, "b"]]);
    expectSounds(left);
    const gone = made(up, { do: "delete", slots: ["c"] });
    expect(clipsOf(gone)).toEqual(clipsOf(up));
    expect(gone.above).toBeUndefined();
    expect(gone.sounds.map((s) => s.clip)).toEqual(["a", "b", "d"]);
  });

  it("goes with the clip it starts over, and is over the same moment when that one is split, cut or deleted", () => {
    // Over b, from 1 s into it to 1 s into d.
    const up = made(made(four(), { do: "lift", slots: ["c"] }), { do: "moveAbove", slots: ["c"], at: 4 });
    expect([clipsOf(up), aboveOf(up)]).toEqual([[["a", 0, 3], ["b", 3, 4], ["d", 7, 6]], [["c", 1, 4, 2, "b"]]]);
    const after = (edit: HandEdit) => {
      const t = made(up, edit);
      expectSounds(t);
      return aboveOf(t);
    };
    expect(after({ do: "move", order: ["b", "d", "a"] })).toEqual([["c", 1, 1, 2, "b"]]);
    expect(after({ do: "split", slot: "b", at: 0.5, next: "b-later" })).toEqual([["c", 1, 4, 2, "b-later"]]);
    expect(after({ do: "split", slot: "b", at: 2, next: "b-later" })).toEqual([["c", 1, 4, 2, "b"]]);
    expect(after({ do: "delete", slots: ["b"] })).toEqual([["c", 1, 4, 2, "d"]]);
    // Nothing plays there any more: over the last clip, to its end.
    expect(after({ do: "delete", slots: ["b", "d"] })).toEqual([["c", 1, 1, 2, "a"]]);
    // A range before it, one it starts in, one right after its start.
    expect(after({ do: "cutRange", start: 1, end: 3.5 })).toEqual([["c", 1, 1.5, 2, "b"]]);
    expect(after({ do: "cutRange", start: 2, end: 5 })).toEqual([["c", 1, 2, 2, "b"]]);
    expect(after({ do: "cutRange", start: 4.5, end: 8 })).toEqual([["c", 1, 4, 2, "b"]]);
  });

  it("goes a row up when the main row brings two together, the later one, and an edit that leaves no room is refused", () => {
    // c over a and d's first second, both in row 1: with a last they meet.
    const base = timeline([clip("a", 0, 3), clip("b", 3, 4), clip("c", 7, 2), clip("d", 9, 6), clip("e", 15, 2), clip("f", 17, 2), clip("g", 19, 2)].map((c) => ({ ...c, copies: "anywhere" as const })));
    let t = made(base, { do: "lift", slots: ["c"], at: 0.5 });
    t = made(t, { do: "lift", slots: ["e"], at: 4 });
    expect(aboveOf(t)).toEqual([["c", 1, 0.5, 2, "a"], ["e", 1, 4, 2, "b"]]);
    const met = made(t, { do: "delete", slots: ["a"] });
    expect(aboveOf(met)).toEqual([["c", 1, 0.5, 2, "b"], ["e", 2, 1, 2, "b"]]);
    expectSounds(met);
    // Two more over c: the three rows are full there, and e has none to go to.
    t = made(t, { do: "lift", slots: ["f"], at: 0.5 });
    t = made(t, { do: "lift", slots: ["g"], at: 0.5 });
    expect(t.above!.map((c) => [c.slot, c.row])).toEqual([["c", 1], ["e", 1], ["f", 2], ["g", 3]]);
    for (const edit of [{ do: "moveAbove", slots: ["e"], at: 1 }, { do: "delete", slots: ["a"] }, { do: "cutRange", start: 1, end: 4 }, { do: "paste", clips: [{ slot: "e", start: 1 }] }, { do: "lift", slots: ["b"], at: 0 }] satisfies HandEdit[]) expect(applyEdit(t, edit), JSON.stringify(edit)).toBe(t);
  });
});

describe("a paste", () => {
  const text = (id: string, start: number) => ({ id, start, duration: 0.5 }) as Timeline["clips"][number]["texts"][number];

  it("puts copies in in the order asked, their sounds with them, and the later clips after them", () => {
    const t = made(timeline(), { do: "paste", after: "a", clips: [{ slot: "c", as: "c-copy", names: { "c-voice": "c-copy-voice" } }, { slot: "a" }] });
    expect(clipsOf(t)).toEqual([["a", 0, 3], ["c-copy", 3, 2], ["a-2", 5, 3], ["b", 8, 4], ["c", 12, 2]]);
    expectInStep(t);
    expect(t.sounds.map((s) => s.id).sort()).toEqual(["a-voice", "a-voice-2", "b-voice", "c-copy-voice", "c-voice"]);
  });

  it("goes at the end when no place is said, and before the clip it names", () => {
    expect(clipsOf(made(timeline(), { do: "paste", clips: [{ slot: "a" }] })).at(-1)).toEqual(["a-2", 9, 3]);
    expect(clipsOf(made(timeline(), { do: "paste", before: "a", clips: [{ slot: "b" }] }))[0]).toEqual(["b-2", 0, 4]);
  });

  it("puts a text on the clip that plays then, a new one too", () => {
    const t = made(timeline([clip("a", 0, 3, { texts: [text("hi", 1)] }), clip("b", 3, 4)]), { do: "paste", after: "a", clips: [{ slot: "b", as: "new" }], texts: [{ slot: "a", id: "hi", start: 4 }, { slot: "a", id: "hi", as: "again", start: 0 }] });
    expect(t.clips.map((c) => c.texts.map((x) => [x.id, x.start]))).toEqual([[["hi", 1], ["again", 0]], [["new-hi", 1]], []]);
  });

  it("from another composition takes only what plays a recording", () => {
    const source = timeline([clip("x", 0, 3, { copies: "anywhere" }), clip("y", 3, 2)]);
    expect(clipsOf(made(timeline(), { do: "paste", source, clips: [{ slot: "x" }] })).at(-1)).toEqual(["x", 9, 3]);
    const t = timeline();
    expect(applyEdit(t, { do: "paste", source, clips: [{ slot: "x" }, { slot: "y" }] })).toBe(t);
  });

  it("is refused under a name that is taken, over another sound, or past the end", () => {
    const t = timeline([clip("a", 0, 3, { texts: [text("hi", 1)] }), clip("b", 3, 4)]);
    const refused: HandEdit[] = [
      { do: "paste" },
      { do: "paste", clips: [{ slot: "a", as: "b" }] },
      { do: "paste", clips: [{ slot: "a", as: "b-voice" }] },
      { do: "paste", clips: [{ slot: "a", names: { "b-voice": "mine" } }] },
      { do: "paste", sounds: [{ id: "a-voice", start: 2 }] },
      { do: "paste", texts: [{ slot: "a", id: "hi", start: 7 }] },
    ];
    for (const edit of refused) expect(applyEdit(t, edit), JSON.stringify(edit)).toBe(t);
  });
});

describe("a photo", () => {
  const library = [{ path: "mine/pic.jpg", kind: "image", seconds: null, voice: false, missing: false }] as LibraryFacts[];
  const recordings = [{ recording: "mine/pic.jpg", as: "pic", sound: "" }];

  it("goes in for 5 seconds without sound, and has no end to its file", () => {
    const put = made(timeline(), { do: "add", recordings, library, before: "b" });
    expect(clipsOf(put)).toEqual([["a", 0, 3], ["pic", 3, 5], ["b", 8, 4], ["c", 12, 2]]);
    expect(put.sounds).toHaveLength(3);
    const long = made(put, { do: "trimEnd", slot: "pic", seconds: 600 });
    expect(long.clips[1]!.seconds).toBe(600);
  });

  it("is refused in a sound row and as a part of itself", () => {
    const t = timeline();
    expect(applyEdit(t, { do: "add", recordings, library, start: 20, track: 1 })).toBe(t);
    expect(applyEdit(t, { do: "add", recordings: [{ ...recordings[0]!, span: { from: 0, to: 2 } }], library, before: "b" })).toBe(t);
  });
});

describe("orderAfterMove", () => {
  const order = ["a", "b", "c", "d"];
  const none = new Set<string>();

  it("puts one scene where it was dropped", () => {
    expect(orderAfterMove(order, "a", 2, none)).toEqual(["b", "c", "a", "d"]);
    expect(orderAfterMove(order, "d", 0, none)).toEqual(["d", "a", "b", "c"]);
    expect(orderAfterMove(order, "b", 1, none)).toBeNull();
  });

  it("moves the picked scenes together", () => {
    expect(orderAfterMove(order, "a", 3, new Set(["a", "b"]))).toEqual(["c", "d", "a", "b"]);
    expect(orderAfterMove(order, "d", 0, new Set(["c", "d"]))).toEqual(["c", "d", "a", "b"]);
    expect(orderAfterMove(order, "a", 1, new Set(["a", "b"]))).toBeNull();
    expect(orderAfterMove(order, "a", 1, new Set(["a"]))).toEqual(["b", "a", "c", "d"]);
  });
});

describe("clipsInOrder", () => {
  const strip = (key: string, from: number, to: number) => ({ key, label: key, from, to });
  const clips = [strip("a", 0, 30), strip("b", 30, 90), strip("c", 90, 100)];

  it("packs the clips in their new order", () => {
    expect(clipsInOrder(clips, ["b", "c", "a"])).toEqual([strip("b", 0, 60), strip("c", 60, 70), strip("a", 70, 100)]);
  });

  it("leaves them alone when the order isn't theirs", () => {
    expect(clipsInOrder(clips, ["b", "a"])).toBe(clips);
    expect(clipsInOrder(clips, ["a", "b", "x"])).toBe(clips);
  });
});

describe("commentsAfter", () => {
  const t = timeline();
  const after = (edit: HandEdit, ...comments: { start: number; end: number }[]) => commentsAfter(comments, playedIn(t), playedIn(made(t, edit)));

  it("takes a comment along with its clip, keeping its length", () => {
    expect(after({ do: "trimEnd", slot: "a", seconds: 2 }, { start: 4, end: 5 })).toEqual([{ start: 3, end: 4 }]);
    expect(after({ do: "move", order: ["b", "a", "c"] }, { start: 1, end: 2 }, { start: 4, end: 5 })).toEqual([{ start: 5, end: 6 }, { start: 1, end: 2 }]);
  });
  it("puts one whose clip is gone where the next one starts", () => {
    expect(after({ do: "delete", slots: ["b"] }, { start: 4, end: 5 })).toEqual([{ start: 3, end: 4 }]);
  });
  it("leaves one that stays as the same object", () => {
    const stays = { start: 1, end: 2 };
    expect(after({ do: "trimEnd", slot: "c", seconds: 1 }, stays)[0]).toBe(stays);
  });
  it("leaves a brought-in project's where they are", () => {
    expect(playedIn({ ...t, broughtIn: true })).toEqual([]);
  });
});

describe("a text over cuts", () => {
  const text = (id: string, start: number, duration: number, more: Partial<TimelineText> = {}): TimelineText => ({ id, start, duration, ...more });
  const three = (texts: TimelineText[]) => timeline([clip("a", 0, 3, { texts }), clip("b", 3, 2), clip("c", 5, 4)]);
  /** Every text of every clip: its clip, id, start, length and what it is a piece of. */
  const all = (t: Timeline) => [...t.clips, ...(t.above ?? [])].flatMap((c) => c.texts.map((x) => [c.slot, x.id, x.start, x.duration, x.pieceOf]));

  it("goes to the clip under its new start, whole", () => {
    expect(all(made(three([text("hi", 1, 1)]), { do: "textTimes", edits: [{ slot: "a", id: "hi", start: 5.5 }] }))).toEqual([["c", "c-hi", 0.5, 1, undefined]]);
  });

  it("runs on over cuts as a piece on each clip, and comes back as one from any of them", () => {
    const over = made(three([text("hi", 1, 1)]), { do: "textTimes", edits: [{ slot: "a", id: "hi", start: 2.5, duration: 3 }] });
    expect(all(over)).toEqual([["a", "hi", 2.5, 0.5, "hi"], ["b", "b-hi", 0, 2, "hi"], ["c", "c-hi", 0, 0.5, "hi"]]);
    expect(wholeText(over.clips, { slot: "c", id: "c-hi" })!.pieces.map((p) => p.slot)).toEqual(["a", "b", "c"]);
    expect(textLength(over.clips, { slot: "b", id: "b-hi" })).toBe(3);
    // Its end alone, asked of the last piece; then its start, back onto the first clip; then all of it before the cut.
    expect(all(made(over, { do: "textTimes", edits: [{ slot: "c", id: "c-hi", duration: 1.5 }] }))).toEqual([["a", "hi", 2.5, 0.5, "hi"], ["b", "b-hi", 0, 1, "hi"]]);
    expect(all(made(over, { do: "textTimes", edits: [{ slot: "b", id: "b-hi", start: 0.5, duration: 2 }] }))).toEqual([["b", "b-hi", 0.5, 1.5, "hi"], ["c", "c-hi", 0, 0.5, "hi"]]);
    expect(all(made(over, { do: "textTimes", edits: [{ slot: "b", id: "b-hi", start: -3 }] }))).toEqual([["a", "hi", 0, 3, undefined]]);
  });

  it("is deleted whole, and copied whole", () => {
    const over = made(three([text("hi", 2.5, 1), text("yo", 0, 1)]), { do: "textTimes", edits: [{ slot: "a", id: "hi", start: 2.5 }] });
    // As long as it showed: its clip hid the rest of it.
    expect(all(over)).toEqual([["a", "hi", 2.5, 0.5, undefined], ["a", "yo", 0, 1, undefined]]);
    const long = made(over, { do: "textTimes", edits: [{ slot: "a", id: "hi", duration: 1 }] });
    expect(all(made(long, { do: "delete", texts: [{ slot: "b", id: "b-hi" }] }))).toEqual([["a", "yo", 0, 1, undefined]]);
    expect(all(made(long, { do: "delete", slots: ["a"], texts: [{ slot: "a", id: "hi" }] }))).toEqual([]);
    expect(all(made(long, { do: "delete", slots: ["a"] }))).toEqual([["b", "b-hi", 0, 0.5, "hi"]]);
    expect(all(made(long, { do: "paste", texts: [{ slot: "b", id: "b-hi", start: 4.5 }] })).slice(3)).toEqual([["b", "b-hi-2", 1.5, 0.5, "b-hi-2"], ["c", "c-hi", 0, 0.5, "b-hi-2"]]);
  });

  it("is two texts once a move or a cut pulls its pieces apart, and one again for a split between them", () => {
    const over = made(three([text("hi", 2.5, 1)]), { do: "textTimes", edits: [{ slot: "a", id: "hi", duration: 1 }] });
    expect(all(made(over, { do: "move", order: ["a", "c", "b"] }))).toEqual([["a", "hi", 2.5, 0.5, "hi"], ["b", "b-hi", 0, 0.5, undefined]]);
    const split = made(over, { do: "split", slot: "a", at: 2.8, next: "a2" });
    expect(joined(split.clips.flatMap((c) => c.texts.map((x) => ({ from: c.start + x.start, to: c.start + x.start + x.duration, pieceOf: x.pieceOf })))).map((x) => x.length)).toEqual([3]);
    expect(all(made(over, { do: "cutRange", start: 2.8, end: 3.2 })).map((x) => x[4])).toEqual(["hi", "hi"]);
  });

  it("moves together with others, starts within the video, and never before it", () => {
    const t = three([text("hi", 1, 1), text("yo", 2, 0.5)]);
    expect(all(made(t, { do: "textTimes", edits: [{ slot: "a", id: "hi", start: 3 }, { slot: "a", id: "yo", start: 4 }] }))).toEqual([["b", "b-hi", 0, 1, undefined], ["b", "b-yo", 1, 0.5, undefined]]);
    expect(movedTexts(t, [{ slot: "a", id: "hi", start: 3 }, { slot: "a", id: "yo", start: 0 }])).toEqual([{ slot: "b", id: "b-hi" }, { slot: "a", id: "yo" }]);
    expect(all(made(t, { do: "textTimes", edits: [{ slot: "a", id: "yo", start: 90 }] })).at(-1)).toEqual(["c", "c-yo", 3.967, 0.5, undefined]);
    for (const e of [{ start: -0.1 }, { duration: 0 }, { start: Number.NaN }]) expect(applyEdit(t, { do: "textTimes", edits: [{ slot: "a", id: "hi", ...e }] })).toBe(t);
  });

  it("over a clip above goes on over it, then over the main row", () => {
    const t: Timeline = { ...three([]), above: [{ ...clip("up", 3.5, 1, { texts: [text("hi", 0, 0.5)] }), row: 1, over: "b", at: 0.5 }] };
    expect(all(made(t, { do: "textTimes", edits: [{ slot: "up", id: "hi", start: 0.5, duration: 1.5 }] }))).toEqual([["b", "b-hi", 1.5, 0.5, "hi"], ["c", "c-hi", 0, 0.5, "hi"], ["up", "hi", 0.5, 0.5, "hi"]]);
  });
});
