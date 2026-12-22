import { describe, expect, it } from "vitest";
import { placeStackSpan, planStackSpan, stackReference, type SpanPlacer, type StackTimeline, type SyncedClip } from "../src/cut-bits";
import type { NodeEntry, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { gainUnder, piecesOf } from "../src/workflows/nodes/stack";

/** The Stack node (workflows map, ticket 292) against a scripted engine: what it asks of the composition tools. */

const stack = BUILTINS.find((n) => n.id === "stack") as NodeEntry;
const lib = [
  { path: "g/rec.m4a", kind: "audio", seconds: 100, voice: true, width: null, height: null },
  { path: "g/a.mp4", kind: "video", seconds: 40, voice: true, width: 1280, height: 720 },
  { path: "g/b.mp4", kind: "video", seconds: 50, voice: true, width: 1280, height: 720 },
  { path: "g/long.m4a", kind: "audio", seconds: 600, voice: true, width: null, height: null },
  { path: "g/wide.mp4", kind: "video", seconds: 600, voice: true, width: 1920, height: 1080 },
  { path: "g/p1.mp4", kind: "video", seconds: 60, voice: true, width: 1080, height: 1920 },
  { path: "g/p2.mp4", kind: "video", seconds: 60, voice: true, width: 1080, height: 1920 },
  { path: "g/c.wav", kind: "audio", seconds: 50, voice: true, width: null, height: null },
  { path: "g/lapel.wav", kind: "audio", seconds: 40, voice: true, width: null, height: null },
  { path: "g/far.wav", kind: "audio", seconds: 20, voice: true, width: null, height: null },
  { path: "g/hush.wav", kind: "audio", seconds: 20, voice: false, width: null, height: null },
  { path: "g/phone.mp4", kind: "video", seconds: 60, voice: true, width: 1080, height: 1920 },
  { path: "g/room.wav", kind: "audio", seconds: 500, voice: true, width: null, height: null },
];
const offsets = (clips: ([string, number] | [string, number, number])[], ref = "g/rec.m4a"): Ref => ({ kind: "offsets", id: ref, data: { reference: ref, clips: clips.map(([recording, offset_s, level_db]) => ({ recording, offset_s, confidence: 1, ...(level_db === undefined ? {} : { level_db }) })) } });

async function run(o: Ref, taken: string[] = []) {
  const calls: [string, Record<string, unknown>][] = [];
  const clips: { id: string; recording: string; volume: number }[] = [];
  const call = async (tool: string, args: Record<string, unknown>) => {
    calls.push([tool, args]);
    if (tool === "library") return { folders: [{ recordings: lib }] };
    if (tool === "create_composition" && taken.includes(args.name as string)) throw new Error("answered 409 conflict");
    if (tool === "add_recording") clips.push({ id: `c${clips.length}`, recording: args.recording as string, volume: 1 });
    if (tool === "edit_audio_clip" && args.volume !== undefined) clips.find((k) => k.id === args.id)!.volume = args.volume as number;
    return { audio: { clips: clips.map((k) => ({ ...k })) } };
  };
  const inputs = { offsets: o };
  stack.args(inputs, {});
  await stack.before!(inputs, {}, call);
  // The offsets it names for a cut (ticket 319) are checked on their own.
  const made = (await stack.outputs(null, inputs, call)).composition as Ref;
  const { clips: placed, ...data } = made.data!;
  return { calls, clips, placed, out: { composition: { ...made, data } } };
}

describe("the Stack node", () => {
  it("lays the cameras on the reference, each until the next starts, with only the reference audible", async () => {
    const { calls, clips, out } = await run(offsets([["g/rec.m4a", 0], ["g/b.mp4", 30], ["g/a.mp4", -5], ["g/c.wav", 10]]), ["rec"]);
    const adds = calls.filter(([t]) => t === "add_recording").map(([, a]) => [a.recording, a.span]);
    // The first camera starts at 0 s (it began 5 s before the recorder): its head 5 s in, to where b starts at 30.
    expect(adds).toEqual([["g/rec.m4a", { from: 0, to: 80 }], ["g/a.mp4", { from: 5, to: 35 }], ["g/b.mp4", { from: 0, to: 50 }], ["g/c.wav", { from: 0, to: 50 }]]);
    expect(calls.filter(([t]) => t === "create_composition").pop()![1]).toMatchObject({ name: "rec-2", shots: [], width: 1280, height: 720 });
    expect(clips.map((k) => [k.recording, k.volume])).toEqual([["g/rec.m4a", 1], ["g/a.mp4", 0], ["g/b.mp4", 0], ["g/c.wav", 1]]);
    // a began 5 s before the recorder and the composition's 0 s is the reference's 0 s: c's 10 s is the composition's 10 s, and its whole 50 s lie inside.
    expect(out).toEqual({ composition: { kind: "composition", id: "rec-2", data: { recording: "g/rec.m4a", trimmed: [{ recording: "g/a.mp4", why: "its first 5 s come before the reference starts" }] } } });
  });

  it("names a camera that starts before the reference and trims it to the reference", async () => {
    const { calls, out } = await run(offsets([["g/rec.m4a", 0], ["g/a.mp4", -30]]));
    expect(calls.filter(([t]) => t === "add_recording").map(([, a]) => a.span)).toEqual([{ from: 0, to: 10 }, { from: 30, to: 40 }]);
    expect((out.composition as Ref).data).toEqual({ recording: "g/rec.m4a", trimmed: [{ recording: "g/a.mp4", why: "its first 30 s come before the reference starts" }] });
  });

  it("names a camera that lies outside the reference, with why, and still stacks the others", async () => {
    const { calls, out } = await run(offsets([["g/rec.m4a", 0], ["g/a.mp4", 10], ["g/b.mp4", -80], ["g/p1.mp4", 120]]));
    expect(calls.filter(([t]) => t === "add_recording").map(([, a]) => a.recording)).toEqual(["g/rec.m4a", "g/a.mp4"]);
    expect((out.composition as Ref).data).toEqual({
      recording: "g/rec.m4a",
      skipped: [
        { recording: "g/b.mp4", why: "it plays -80 to -30 s of the reference, which is 100 s long" },
        { recording: "g/p1.mp4", why: "it plays 120 to 180 s of the reference, which is 100 s long" },
      ],
    });
  });

  it("places a drifting camera by the offset at the middle of what it plays, and names each clip's offset and drift for a cut (ticket 319)", async () => {
    // wide starts 10 s before the long recorder and its clock runs 40 ppm fast: it plays the reference's 0 to 590 s, in sync at 295 s.
    const o = offsets([["g/long.m4a", 0], ["g/wide.mp4", -10]], "g/long.m4a");
    (o.data as { clips: { drift_ppm?: number }[] }).clips[1]!.drift_ppm = 40;
    const { calls, placed } = await run(o);
    const head = (295 + 10) / 1.00004 - 295;
    expect(calls.find(([t, a]) => t === "add_recording" && a.recording === "g/wide.mp4")![1].span).toEqual({ from: Math.round(head * 1000) / 1000, to: Math.round((head + 590) * 1000) / 1000 });
    expect(placed).toEqual([{ recording: "g/long.m4a", offset_s: 0, drift_ppm: 0 }, { recording: "g/wide.mp4", offset_s: -10, drift_ppm: 40 }]);
  });

  it("refuses a take whose cameras are all outside the reference", async () => {
    await expect(run(offsets([["g/rec.m4a", 0], ["g/b.mp4", -80]]))).rejects.toThrow(/No camera clip/);
  });

  it("puts a lapel at its offset on a track of its own, full gain, over the reference's sound", async () => {
    const { calls, clips, out } = await run(offsets([["g/rec.m4a", 0], ["g/b.mp4", 10], ["g/lapel.wav", 30]]));
    // The composition's 0 s is the reference's 10 s, where b starts: the lapel from 30 s of the reference is at 20 s of the composition.
    expect(calls.filter(([t]) => t === "add_recording").map(([, a]) => [a.recording, a.span])).toEqual([["g/rec.m4a", { from: 10, to: 60 }], ["g/b.mp4", { from: 0, to: 50 }], ["g/lapel.wav", { from: 0, to: 30 }]]);
    expect(calls.filter(([t]) => t === "edit_audio_clip").map(([, a]) => a)).toContainEqual({ name: "rec", id: "c2", start: 20, track: 2 });
    expect(calls.find(([t]) => t === "edit_audio_track")![1]).toEqual({ name: "rec", n: 2, label: "lapel" });
    expect(clips.find((k) => k.recording === "g/lapel.wav")!.volume).toBe(1);
    expect((out.composition as Ref).data).toEqual({ recording: "g/rec.m4a", trimmed: [{ recording: "g/lapel.wav", why: "its last 10 s run past the composition's end" }] });
  });

  it("lays a sound quieter than the reference 8 dB under it, and one as loud or louder at full gain (two-new-shows 437)", async () => {
    // A room recorder 3 dB under the stage mic goes 5 dB down; a lapel 20 dB over the recorder, or a recorder already 12 dB under, stays at full.
    expect([gainUnder(-3), gainUnder(-8), gainUnder(-12), gainUnder(0), gainUnder(20), gainUnder(undefined)]).toEqual([0.56, 1, 1, 1, 1, 1]);
    const { calls, clips } = await run(offsets([["g/rec.m4a", 0], ["g/b.mp4", 10], ["g/lapel.wav", 30, -3]]));
    expect(calls.filter(([t]) => t === "edit_audio_clip").map(([, a]) => a)).toContainEqual({ name: "rec", id: "c2", start: 20, track: 2, volume: 0.56 });
    expect(clips.find((k) => k.recording === "g/lapel.wav")!.volume).toBe(0.56);
  });

  it("lays a room recorder as a clip per 300 s of the reference at that stretch's gain, neighbours at one gain one clip (two-new-shows 437)", async () => {
    expect(piecesOf({ level_db: -3 }, 10, 700)).toEqual([{ from: 10, to: 700, volume: 0.56 }]);
    expect(piecesOf({ level_db: -9, levels_db: [-12, -3, null] }, 10, 700)).toEqual([
      { from: 10, to: 300, volume: 1 },
      { from: 300, to: 600, volume: 0.56 },
      { from: 600, to: 700, volume: 1 },
    ]);
    expect(piecesOf({ level_db: 20, levels_db: [18, 22] }, 0, 600)).toEqual([{ from: 0, to: 600, volume: 1 }]);
    const o: Ref = { kind: "offsets", id: "g/long.m4a", data: { reference: "g/long.m4a", clips: [{ recording: "g/long.m4a", offset_s: 0, confidence: 1 }, { recording: "g/wide.mp4", offset_s: 0, confidence: 1 }, { recording: "g/room.wav", offset_s: 100, confidence: 1, level_db: -6, levels_db: [-14, -3] }] } };
    const { calls, clips } = await run(o);
    // The room from the reference's 100 s: 100 to 300 s at full gain, 300 to 600 s 5 dB down, each on track 2 at its place.
    expect(calls.filter(([t, a]) => t === "add_recording" && a.recording === "g/room.wav").map(([, a]) => a.span)).toEqual([{ from: 0, to: 200 }, { from: 200, to: 500 }]);
    expect(calls.filter(([t, a]) => t === "edit_audio_clip" && a.track !== undefined).map(([, a]) => a)).toEqual([
      { name: "long", id: "c2", start: 100, track: 2 },
      { name: "long", id: "c3", start: 300, track: 2, volume: 0.56 },
    ]);
    expect(clips.filter((k) => k.recording === "g/room.wav").map((k) => k.volume)).toEqual([1, 0.56]);
  });

  it("clips a lapel that starts before the composition, and skips one outside it or with no sound", async () => {
    const { calls, out } = await run(offsets([["g/rec.m4a", 0], ["g/a.mp4", 20], ["g/lapel.wav", 0], ["g/far.wav", 70], ["g/hush.wav", 25]]));
    // The composition is the reference's 20 to 60 s (a plays 40 s): the lapel's 0 to 40 s is cut to 20 to 40 s of it, at 0 s of the composition.
    const lapel = calls.find(([t, a]) => t === "add_recording" && a.recording === "g/lapel.wav")!;
    expect(lapel[1].span).toEqual({ from: 20, to: 40 });
    expect(calls.find(([t, a]) => t === "edit_audio_clip" && a.start !== undefined)![1]).toMatchObject({ start: 0, track: 2 });
    expect((out.composition as Ref).data).toEqual({
      recording: "g/rec.m4a",
      skipped: [
        { recording: "g/far.wav", why: "it plays 70 to 90 s of the reference, outside the composition's 20 to 60 s" },
        { recording: "g/hush.wav", why: "it has no sound to play" },
      ],
      trimmed: [{ recording: "g/lapel.wav", why: "its first 20 s come before the composition starts" }],
    });
  });

  it("takes the composition's size from a portrait camera", async () => {
    const { calls } = await run(offsets([["g/rec.m4a", 0], ["g/phone.mp4", 5]]));
    expect(calls.find(([t]) => t === "create_composition")![1]).toMatchObject({ width: 1080, height: 1920 });
  });

  it("starts the composition where the first camera starts on the reference", async () => {
    const { calls } = await run(offsets([["g/rec.m4a", 0], ["g/a.mp4", 30]]));
    expect(calls.filter(([t]) => t === "add_recording").map(([, a]) => a.span)).toEqual([{ from: 30, to: 70 }, { from: 0, to: 40 }]);
  });

  it("returns to an earlier camera when a later one stops, and spans the whole reference", async () => {
    const { calls } = await run(offsets([["g/long.m4a", 0], ["g/wide.mp4", 0], ["g/p1.mp4", 100]], "g/long.m4a"));
    const adds = calls.filter(([t]) => t === "add_recording").map(([, a]) => [a.recording, a.span]);
    expect(adds).toEqual([
      ["g/long.m4a", { from: 0, to: 600 }],
      ["g/wide.mp4", { from: 0, to: 100 }],
      ["g/p1.mp4", { from: 0, to: 60 }],
      ["g/wide.mp4", { from: 160, to: 600 }],
    ]);
  });

  it("reports no gap when a second phone starts after the first stops but the wide camera covers", async () => {
    const { calls } = await run(offsets([["g/long.m4a", 0], ["g/wide.mp4", 0], ["g/p1.mp4", 100], ["g/p2.mp4", 300]], "g/long.m4a"));
    const adds = calls.filter(([t]) => t === "add_recording").map(([, a]) => [a.recording, a.span]);
    expect(adds.slice(1)).toEqual([
      ["g/wide.mp4", { from: 0, to: 100 }],
      ["g/p1.mp4", { from: 0, to: 60 }],
      ["g/wide.mp4", { from: 160, to: 300 }],
      ["g/p2.mp4", { from: 0, to: 60 }],
      ["g/wide.mp4", { from: 360, to: 600 }],
    ]);
  });

  it("refuses a gap between the cameras, and a reference with a picture", async () => {
    await expect(run(offsets([["g/rec.m4a", 0], ["g/a.mp4", 0], ["g/b.mp4", 60]]))).rejects.toThrow(/gap/);
    await expect(run({ kind: "offsets", id: "g/a.mp4", data: { reference: "g/a.mp4", clips: [{ recording: "g/b.mp4", offset_s: 1, confidence: 1 }] } })).rejects.toThrow(/picture/);
  });
});

describe("Mark cuts on a stack (349)", () => {
  const cut = BUILTINS.find((n) => n.id === "cut-bits") as NodeEntry;
  // A stack whose 0 s is the reference's 30 s: cam a plays 0 to 10 s (head 0), cam b 10 to 30 s (head 2).
  const timeline = {
    width: 1280,
    height: 720,
    scenes: [
      { recording: "g/a.mp4", start: 0, end: 10, head: 0, rate: 1 },
      { recording: "g/b.mp4", start: 10, end: 30, head: 2, rate: 1 },
    ],
    audio: { tracks: [{ n: 1, label: "A1", clips: [{ id: "v", recording: "g/rec.m4a", start: 0, duration: 30, mediaStart: 30, volume: 1 }, { id: "m", recording: "g/a.mp4", start: 0, duration: 10, mediaStart: 0, volume: 0 }] }] },
  };
  const stacked: Ref = { kind: "composition", id: "rec", data: { recording: "g/rec.m4a" } };
  const bit = (from: number, to: number, recording = "g/rec.m4a"): Ref => ({ kind: "bit", id: "bits-1", data: { recording, from, to } });

  /** Marks a bit, the tools scripted: `add_cut` answers the range it was asked for. */
  async function go(inputs: Record<string, Ref>, at?: { run: string; item: string; workflow?: string }, answer: Record<string, unknown> = {}) {
    const calls: [string, Record<string, unknown>][] = [];
    const call = async (tool: string, args: Record<string, unknown>) => {
      calls.push([tool, args]);
      if (tool === "timeline") return timeline;
      if (tool === "add_cut") return { range: { id: "r1", name: args.title, from: args.from, to: args.to }, ranges: [], ...answer };
      throw new Error(`no ${tool}`);
    };
    expect(cut.args(inputs, {}, at)).toBeNull();
    await cut.before!(inputs, {}, call);
    return { calls, asked: calls.find(([t]) => t === "add_cut")?.[1], out: await cut.outputs(null, inputs, call) };
  }

  it("marks the unit as a range of the stack in its own seconds, nothing placed, and makes the cut", async () => {
    // Reference 35 to 45 s is the stack's 5 to 15 s.
    const { calls, asked, out } = await go({ bit: bit(35, 45), composition: stacked });
    expect(calls.map(([t]) => t)).toEqual(["timeline", "add_cut"]);
    expect(asked).toEqual({ name: "rec", title: "rec-bits-1", from: 5, to: 15 });
    // The cut keeps its source and id: its edges are read from the stack's cuts (b5a9498), not carried.
    expect(out).toEqual({ cut: { kind: "cut", id: "r1", data: { source: "rec", name: "rec-bits-1", recording: "g/rec.m4a" } } });
  });

  it("derives the reference from the timeline when a composition comes without data", async () => {
    const { asked } = await go({ bit: bit(35, 45), composition: { kind: "composition", id: "rec" } });
    expect(asked).toMatchObject({ from: 5, to: 15 });
  });

  it("clips a bit to what the stack plays, and refuses one outside it or of another recording", async () => {
    expect((await go({ bit: bit(20, 50), composition: stacked })).asked).toMatchObject({ from: 0, to: 20 });
    await expect(go({ bit: bit(0, 10), composition: stacked })).rejects.toThrow(/outside/);
    expect(() => cut.args({ bit: bit(35, 45, "g/other.m4a"), composition: stacked }, {})).toThrow(/reference/);
    expect(() => cut.args({ bit: { kind: "bit", id: "x", data: {} } }, {})).toThrow(/no range/);
  });

  it("carries the pick's start for Start at the hook, in the stack's seconds, and ignores one outside the bit", async () => {
    const hooked = { ...bit(35, 45), data: { ...bit(35, 45).data, start: 38 } };
    expect((await go({ bit: hooked, composition: stacked })).out.cut).toMatchObject({ data: { source: "rec", start: 8 } });
    const outside = { ...bit(35, 45), data: { ...bit(35, 45).data, start: 50 } };
    expect((await go({ bit: outside, composition: stacked })).out.cut).not.toHaveProperty("data.start");
    // The hook is then the range's start, set as the run's, and nothing is cut again.
    const hook = BUILTINS.find((n) => n.id === "hook-trim") as NodeEntry;
    const c: Ref = { kind: "cut", id: "r1", data: { source: "rec", from: 5, to: 15, start: 8 } };
    expect(hook.toolFor!({ cut: c })).toBe("edit_cut_edges");
    expect(hook.args({ cut: c }, {}, { run: "r", item: "hook@x" })).toEqual({ name: "rec", id: "r1", start: 8, run: "r", item: "hook@x", node: "hook-trim@2.1.0" });
    expect(hook.args({ cut: { ...c, data: { source: "rec", from: 5, to: 15 } } }, {})).toBeNull();
    expect(await hook.outputs({ range: { start: 8 } }, { cut: c }, async () => null)).toEqual({ cut: c });
  });

  it("names the cut for who is on and its segment's title, and leaves out an unknown group (gig-stress-test 333)", async () => {
    const named = (group: string, title?: string) => ({ ...bit(35, 45), id: "bits-19", data: { ...bit(35, 45).data, performer: group, group, ...(title ? { title } : {}) } });
    expect((await go({ bit: named("Junie", "The dentist"), composition: stacked })).asked!.title).toBe("Junie · The dentist");
    expect((await go({ bit: named("unknown", "The dentist"), composition: stacked })).asked!.title).toBe("The dentist");
    expect((await go({ bit: named("comedian 2"), composition: stacked })).asked!.title).toBe("rec-comedian-2-bits-19");
  });

  it("marks what it holds and what marked it, in the stack's own seconds, and says what it replaced or kept (330 R2, 349)", async () => {
    // The stack's 0 s is the reference's 30 s: a mark at 36 s is its 6 s.
    const picked: Ref = { ...bit(35, 45), data: { ...bit(35, 45).data, reason: "Lands on its own.", marks: [{ name: "premise", at: 36, word: "w1" }, { name: "x" }], score: 2.5, group: "ann" } };
    const at = { run: "r1", item: "set/cut@bit:bits-1", workflow: "gig-to-shorts" };
    const { asked, out } = await go({ bit: picked, composition: stacked }, at, { replaced: ["old"] });
    // A mark with no time is not one.
    expect(asked).toMatchObject({ unit: { reason: "Lands on its own.", marks: [{ name: "premise", at: 6, word: "w1" }], score: 2.5, group: "ann" }, run: "r1", item: "set/cut@bit:bits-1", node: "mark-cuts@2.3.0", workflow: "gig-to-shorts" });
    expect(out.cut).toMatchObject({ data: { replaced: ["old"] } });
    // A unit an earlier run marked that the owner touched since comes out as `kept`, so nothing below runs for it.
    const kept = await go({ bit: picked, composition: stacked }, at, { kept: "r1" });
    expect(Object.keys(kept.out)).toEqual(["kept"]);
    expect((await go({ bit: bit(35, 45), composition: stacked })).asked).not.toHaveProperty("unit");
  });
});

describe("a span of a stack placed, as Make it a composition places a cut (349: cut-bits' old placement)", () => {
  // A stack whose 0 s is the reference's 30 s: cam a plays 0 to 10 s (head 0), cam b 10 to 30 s (head 2).
  const timeline = {
    width: 1280,
    height: 720,
    scenes: [
      { recording: "g/a.mp4", start: 0, end: 10, head: 0, rate: 1 },
      { recording: "g/b.mp4", start: 10, end: 30, head: 2, rate: 1 },
    ],
    audio: { tracks: [{ n: 1, label: "A1", clips: [{ id: "v", recording: "g/rec.m4a", start: 0, duration: 30, mediaStart: 30, volume: 1 }, { id: "m", recording: "g/a.mp4", start: 0, duration: 10, mediaStart: 0, volume: 0 }] }] },
  };
  /** The calls a placement makes of reference `from` to `to` s of `tl`, by Sync's `clips` when given. */
  async function placed(tl: StackTimeline, from: number, to: number, clips: SyncedClip[] = []) {
    const calls: [string, Record<string, unknown>][] = [];
    const place: SpanPlacer = {
      addRecording: async (recording, span) => {
        calls.push(["add_recording", { recording, span }]);
        return { audio: { clips: [{ id: `n${calls.length}`, recording, volume: 1 }] } };
      },
      editClip: async (id, change) => void calls.push(["edit_audio_clip", { id, ...change }]),
      editTrack: async (n, change) => void calls.push(["edit_audio_track", { n, ...change }]),
    };
    await placeStackSpan(place, planStackSpan(tl, "rec", stackReference(tl, "rec"), clips, { from, to }));
    return calls;
  }
  const spans = (calls: [string, Record<string, unknown>][]) => calls.filter(([t]) => t === "add_recording").map(([, a]) => [a.recording, a.span]);

  it("keeps every scene in the range, on the reference's seconds, and the reference's sound, which fades out", async () => {
    const calls = await placed(timeline, 35, 45);
    expect(spans(calls)).toEqual([
      ["g/rec.m4a", { from: 35, to: 45 }],
      ["g/a.mp4", { from: 5, to: 10 }],
      ["g/b.mp4", { from: 2, to: 7 }],
    ]);
    expect(calls.filter(([t, a]) => t === "edit_audio_clip" && a.fadeOut === undefined).map(([, a]) => a.volume)).toEqual([0, 0]);
    // The reference's sound fades out over the cut's last 0.4 s (ticket 328); the cameras' muted sound is left.
    expect(calls.filter(([t, a]) => t === "edit_audio_clip" && a.fadeOut !== undefined).map(([, a]) => a)).toEqual([{ id: "n1", fadeOut: 0.4 }]);
  });

  it("clips a span to what the stack plays, and refuses one outside it", async () => {
    expect(spans(await placed(timeline, 20, 50))[0]).toEqual(["g/rec.m4a", { from: 30, to: 50 }]);
    await expect(placed(timeline, 0, 10)).rejects.toThrow(/outside/);
  });

  it("places a recording wrapped whole once: its sound brings its picture (349)", async () => {
    const whole = { width: 160, height: 90, scenes: [{ recording: "g/v.mp4", start: 0, end: 40, head: 0, rate: 1 }], audio: { tracks: [{ n: 1, label: "A1", clips: [{ id: "v", recording: "g/v.mp4", start: 0, duration: 40, mediaStart: 0, volume: 1 }] }] } };
    expect(spans(await placed(whole, 3, 9))).toEqual([["g/v.mp4", { from: 3, to: 9 }]]);
  });

  it("places each clip in sync at the cut's middle by the stack's offsets and drift (ticket 319)", async () => {
    // The stack plays a from the reference's 30 s at its head 0 and juni from 30 s at its 5 s, as if neither drifted; a runs 40 ppm fast, juni 20 ppm slow.
    const drifting = {
      ...timeline,
      scenes: [{ recording: "g/a.mp4", start: 0, end: 300, head: 0, rate: 1 }],
      audio: {
        tracks: [
          { n: 1, label: "A1", clips: [{ id: "v", recording: "g/rec.m4a", start: 0, duration: 300, mediaStart: 30, volume: 1 }] },
          { n: 2, label: "juni", clips: [{ id: "e", recording: "g/juni.wav", start: 0, duration: 300, mediaStart: 5, volume: 1 }] },
        ],
      },
    };
    const clips = [{ recording: "g/rec.m4a", offset_s: 0, drift_ppm: 0 }, { recording: "g/a.mp4", offset_s: 30, drift_ppm: 40 }, { recording: "g/juni.wav", offset_s: 25, drift_ppm: -20 }];
    let calls = await placed(drifting, 256, 306, clips);
    const span = (r: string) => calls.find(([t, a]) => t === "add_recording" && a.recording === r)![1].span as { from: number; to: number };
    // Late in the clip, each is within 2 ms of its own clock's second at the cut's start and end.
    for (const [r, offset, ppm] of [["g/a.mp4", 30, 40], ["g/juni.wav", 25, -20]] as const) {
      expect(Math.abs(span(r).from - (256 - offset) / (1 + ppm * 1e-6)), r).toBeLessThan(0.002);
      expect(Math.abs(span(r).to - (306 - offset) / (1 + ppm * 1e-6)), r).toBeLessThan(0.002);
    }
    expect(span("g/a.mp4").from).toBeLessThan(225.995);
    // What a render of the range moves each by: at the range's middle, 251 s into the stack, the 40 ppm camera is 10 ms behind it and juni 5 ms ahead (two-new-shows 437).
    const plan = planStackSpan(drifting, "rec", "g/rec.m4a", clips, { from: 256, to: 306 });
    expect(plan.shifts["g/a.mp4"]).toBeCloseTo(-0.01, 3);
    expect(plan.shifts["g/juni.wav"]).toBeCloseTo(0.0051, 3);
    expect(planStackSpan(drifting, "rec", "g/rec.m4a", [], { from: 256, to: 306 }).shifts).toEqual({ "g/a.mp4": 0, "g/juni.wav": 0 });
    // A stack that names no offsets keeps its own alignment.
    calls = await placed(drifting, 256, 306);
    expect(span("g/a.mp4")).toEqual({ from: 226, to: 276 });
    expect(span("g/juni.wav")).toEqual({ from: 231, to: 281 });
  });

  it("reads a sliced voice's seconds as the recording's, with and without Sync's offsets (ticket 325)", async () => {
    // The reference and juni are slices (ticket 318): their files start at 25 s and 20 s of the recording, so mediaStart 5 and 1 are the recording's 30 and 21 s.
    const sliced = {
      ...timeline,
      audio: {
        tracks: [
          { n: 1, label: "A1", clips: [{ id: "v", recording: "g/rec.m4a", start: 0, duration: 30, mediaStart: 5, fileFrom: 25, volume: 1 }] },
          { n: 2, label: "juni", clips: [{ id: "e", recording: "g/juni.wav", start: 4, duration: 20, mediaStart: 1, fileFrom: 0, volume: 1 }] },
        ],
      },
    };
    const whole = { ...sliced, audio: { tracks: [{ n: 1, label: "A1", clips: [{ id: "v", recording: "g/rec.m4a", start: 0, duration: 30, mediaStart: 30, volume: 1 }] }, sliced.audio.tracks[1]!] } };
    const expected = [["g/rec.m4a", { from: 35, to: 45 }], ["g/a.mp4", { from: 5, to: 10 }], ["g/b.mp4", { from: 2, to: 7 }], ["g/juni.wav", { from: 2, to: 12 }]];
    expect(spans(await placed(sliced, 35, 45))).toEqual(expected);
    expect(spans(await placed(whole, 35, 45))).toEqual(expected);
    const offsets = [{ recording: "g/rec.m4a", offset_s: 0, drift_ppm: 0 }, { recording: "g/a.mp4", offset_s: 30, drift_ppm: 0 }, { recording: "g/b.mp4", offset_s: 38, drift_ppm: 0 }, { recording: "g/juni.wav", offset_s: 33, drift_ppm: 0 }];
    expect(spans(await placed(sliced, 35, 45, offsets))).toEqual(spans(await placed(whole, 35, 45, offsets)));
    expect(spans(await placed(sliced, 35, 45, offsets))).toEqual(expected);
  });

  it("carries each lapel the stack plays in the range, clipped to it, on a voice track of its own at its gain (tickets 310, 323)", async () => {
    const withLapels = {
      ...timeline,
      audio: {
        tracks: [
          { n: 1, label: "A1", clips: timeline.audio.tracks[0]!.clips },
          { n: 2, label: "juni", clips: [{ id: "e", recording: "g/juni.wav", start: 4, duration: 20, mediaStart: 1, volume: 1 }] },
          { n: 3, label: "kira", clips: [{ id: "m2", recording: "g/kira.wav", start: 20, duration: 5, mediaStart: 0, volume: 0.8 }] },
        ],
      },
    };
    // The reference is the one on A1 no scene shows, though the lapels are heard too.
    expect(stackReference(withLapels, "rec")).toBe("g/rec.m4a");
    let calls = await placed(withLapels, 35, 45);
    const juni = calls.findIndex(([t, a]) => t === "add_recording" && a.recording === "g/juni.wav");
    expect(calls[juni]![1].span).toEqual({ from: 2, to: 12 });
    // A voice track, made before the lapel moves onto it (323).
    expect(calls[juni + 1]).toEqual(["edit_audio_track", { n: 2, label: "juni", voice: true }]);
    expect(calls[juni + 2]).toEqual(["edit_audio_clip", { id: `n${juni + 1}`, start: 0, track: 2, volume: 1 }]);
    expect(calls.some(([, a]) => a.recording === "g/kira.wav")).toBe(false);
    // The reference and the lapel both fade out at the cut (ticket 328).
    expect(calls.filter(([t, a]) => t === "edit_audio_clip" && a.fadeOut !== undefined).map(([, a]) => [a.id, a.fadeOut])).toEqual([["n1", 0.4], [`n${juni + 1}`, 0.4]]);
    calls = await placed(withLapels, 50, 60);
    const kira = calls.findIndex(([t, a]) => t === "add_recording" && a.recording === "g/kira.wav");
    expect(calls[kira]![1].span).toEqual({ from: 0, to: 5 });
    expect(calls.filter(([t, a]) => t === "edit_audio_clip" && a.start !== undefined).at(-1)![1]).toMatchObject({ start: 0, track: 3, volume: 0.8 });
  });
});
