import { describe, expect, it } from "vitest";
import { applyEdit, type LibraryFacts, type Timeline, type TimelineClip } from "@homestudio/contract/hand-edits";
import { BROUGHT_IN, inMainRow, planAdd, type Plan, type Where } from "./bring-in";

/** Where recordings and files let go over the timeline land (editor-by-hand 837). The engine keeping the same is `e2e/hand-media.e2e.ts`. */

const clip = (slot: string, start: number): TimelineClip => ({ slot, start, seconds: 4, head: 0, rate: 1, recording: `hand/${slot}.mp4`, copies: "anywhere", texts: [] });
const sound = (id: string, start: number, of: string | null, track = 1) => ({ id, track, start, duration: 4, from: 0, rate: 1, clip: of, recording: null, file: `${id}.m4a`, wordsOf: id, holds: { from: 0, to: 4 } });
/** a and b, 4 s each with their sound; music on track 2 from 5 to 9 s. */
const timeline = (over: Partial<Timeline> = {}): Timeline => ({
  clips: [clip("a", 0), clip("b", 4)],
  sounds: [sound("a-voice", 0, "a"), sound("b-voice", 4, "b"), sound("music", 5, null, 2)],
  tracks: [{ n: 1, voice: true }, { n: 2, voice: false }],
  ...over,
});
const video = (name: string, over: Partial<LibraryFacts> = {}): LibraryFacts => ({ path: `hand/${name}.mp4`, kind: "video", seconds: 3, voice: true, missing: false, ...over }) as LibraryFacts;
const song = (name: string): LibraryFacts => ({ ...video(name), path: `hand/${name}.mp3`, kind: "audio" });
const photo = (name: string): LibraryFacts => ({ ...video(name), path: `hand/${name}.jpg`, kind: "image", seconds: null, voice: false });
const plan = (recs: LibraryFacts[], where: Where, t = timeline()): Plan & { after: Timeline } => {
  const made = planAdd(t, recs, where);
  if (typeof made === "string") throw new Error(made);
  return { ...made, after: applyEdit(t, made.edit) };
};
const lies = (p: Plan) => p.lands.map((l) => [l.key, l.start, l.row ?? `track ${l.track}`]);

describe("the main row", () => {
  it("takes them before the first clip whose middle is past the hand, else after the last", () => {
    expect([0, 2, 2.1, 6, 6.1, 99].map((at) => inMainRow(timeline(), at)).map((w) => w.before ?? `after ${w.after}`)).toEqual(["a", "a", "b", "b", "after b", "after b"]);
    expect(inMainRow(timeline({ clips: [] }), 3)).toEqual({ row: 0, at: 3 });
  });

  it("puts several in together, in their order, with their sound, and picks them", () => {
    const p = plan([video("x"), video("y")], { row: 0, at: 4, before: "b" });
    expect(p.after.clips.map((c) => [c.slot, c.start])).toEqual([["a", 0], ["x", 4], ["y", 7], ["b", 10]]);
    expect(lies(p)).toEqual([["x", 4, 0], ["y", 7, 0]]);
    expect(p.after.sounds.filter((s) => s.clip === "x" || s.clip === "y").map((s) => s.start)).toEqual([4, 7]);
    expect(p.picks).toEqual([{ kind: "scene", slot: "x" }, { kind: "scene", slot: "y" }]);
    // The room they make: the others where they'd be, themselves not there.
    expect(p.around.clips.map((c) => [c.slot, c.start])).toEqual([["a", 0], ["b", 10]]);
    expect(p.around.sounds.map((s) => s.id).sort()).toEqual(["a-voice", "b-voice", "music"]);
  });

  it("goes by the moment when the clip it was beside is gone by then", () => {
    expect(plan([video("x")], { row: 0, at: 1, before: "gone" }).after.clips.map((c) => c.slot)).toEqual(["x", "a", "b"]);
  });

  it("gives a recording there already a name of its own", () => {
    const p = plan([video("a")], { row: 0, at: 0, before: "a" });
    expect(new Set(p.after.clips.map((c) => c.slot)).size).toBe(3);
    expect(p.lands[0]!.key).toBe("a-2");
  });

  it("leaves sound alone among videos in Media and says so", () => {
    const p = plan([video("x"), song("tune")], { row: 0, at: 0, before: "a" });
    expect(p.lands.map((l) => l.key)).toEqual(["x"]);
    expect(p.left).toContain("tune.mp3 is sound alone");
  });

  it("takes a photo for 5 seconds without sound", () => {
    const p = plan([photo("pic")], { row: 0, at: 4, before: "b" });
    expect(p.lands).toEqual([{ key: "pic", name: "pic.jpg", start: 4, seconds: 5, row: 0 }]);
    expect(p.after.clips.map((c) => [c.slot, c.start])).toEqual([["a", 0], ["pic", 4], ["b", 9]]);
    expect(p.after.sounds.map((s) => s.id).sort()).toEqual(["a-voice", "b-voice", "music"]);
  });

  it("takes no clip in a brought-in video, but takes sound", () => {
    const t = timeline({ broughtIn: true });
    expect(planAdd(t, [video("x")], { row: 0, at: 0 })).toBe(BROUGHT_IN);
    expect(lies(plan([video("x")], { track: 2, at: 0 }, t))).toEqual([["x", 0, "track 2"]]);
  });
});

describe("the other rows", () => {
  it("puts them in a row above from the moment asked for", () => {
    const p = plan([video("x")], { row: 1, at: 2.5 });
    expect(lies(p)).toEqual([["x", 2.5, 1]]);
    expect(p.after.clips.map((c) => c.start)).toEqual([0, 4]);
  });

  it("puts sound in the sound row asked for, and says when another is there", () => {
    expect(lies(plan([song("tune"), song("hum")], { track: 2, at: 9 }))).toEqual([["tune", 9, "track 2"], ["hum", 12, "track 2"]]);
    expect(planAdd(timeline(), [song("tune")], { track: 2, at: 6 })).toMatch(/Another sound is there/);
  });

  it("puts a photo in a row above, and not in a sound row", () => {
    expect(lies(plan([photo("pic")], { row: 1, at: 2 }))).toEqual([["pic", 2, 1]]);
    expect(planAdd(timeline(), [photo("pic")], { track: 2, at: 20 })).toMatch(/pic\.jpg is a photo and has no sound/);
  });

  it("puts sound alone let go over the clips in a sound row with room, a new one before the music's", () => {
    const [land] = plan([song("tune")], { row: 0, at: 1, before: "a" }).lands;
    expect(land).toMatchObject({ start: 1, track: 3 });
  });
});
