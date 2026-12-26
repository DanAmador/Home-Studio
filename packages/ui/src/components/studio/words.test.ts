import { describe, expect, it } from "vitest";
import type { CompositionDetail, ScriptMoment, Transcript } from "@homestudio/contract/api";
import type { VoiceWord } from "./words";
import { anchorTrouble, anchorWords, cutRuns, momentNear, pictureFollows, quietEdges, rove, snapTime, voiceWordsOf, wordAtFrame, wordCutOf, wordNear, wordSaidAt, wordsInStretch } from "./words";

/** Voice words on the timeline (HomeStudio#106): where each voice clip plays its file's words, by the names anchors use. */
const transcript: Transcript = {
  file: "voice.wav",
  engine: "parakeet",
  model: "m",
  seconds: 4,
  madeAt: "",
  silences: [],
  quiets: [{ start: 0.3, end: 0.4 }, { start: 0.7, end: 2 }],
  words: [
    { id: "w0", text: "One", start: 0, end: 0.3, confidence: null },
    { id: "w1", text: "two", start: 0.4, end: 0.7, confidence: null },
    { id: "w2", text: "three.", start: 2, end: 2.5, confidence: null },
  ],
};
const clip = (over: Partial<CompositionDetail["audio"]["clips"][number]>) => ({ id: "voice", track: 1, file: "voice.wav", src: "audio/voice.wav", start: 0, duration: 4, mediaStart: 0, volume: 1, fadeIn: 0, fadeOut: 0, ducked: false, wordsOf: "voice", ...over });
const detail = (clips: ReturnType<typeof clip>[], voice = true) =>
  ({ audio: { tracks: [{ n: 1, id: "track-a1", label: "Voice", volume: 1, muted: false, solo: false, hidden: false, voice, duck: false }], clips, files: [] } }) as unknown as CompositionDetail;

describe("a composition's voice words", () => {
  it("are where each voice clip plays them, a cut's pieces naming them by the clip they were cut from", () => {
    // "two" cut: the first piece plays 0–0.4 s from 10 s, the second 0.7 s on from 10.4 s.
    const words = voiceWordsOf(detail([clip({ start: 10, duration: 0.4 }), clip({ id: "voice-2", start: 10.4, mediaStart: 0.7, duration: 3.3 })]), new Map([["voice.wav", transcript]]));
    expect(words.map((w) => [w.word, w.text, Math.round(w.start * 100) / 100])).toEqual([
      ["voice:w0", "One", 10],
      ["voice:w2", "three.", 11.7],
    ]);
    expect(voiceWordsOf(detail([clip({})], false), new Map([["voice.wav", transcript]]))).toEqual([]);
  });

  it("are one voice's: a muted clip or a hidden track adds none, so a stack's words aren't doubled", () => {
    const two = (hidden: boolean, mutedVolume: number) =>
      ({
        audio: {
          tracks: [
            { n: 1, id: "track-a1", label: "Voice", volume: 1, muted: false, solo: false, hidden: false, voice: true, duck: false },
            { n: 2, id: "track-a2", label: "Camera", volume: 1, muted: hidden, solo: false, hidden, voice: true, duck: false },
          ],
          clips: [clip({}), clip({ id: "cam", track: 2, wordsOf: "cam", volume: mutedVolume })],
          files: [],
        },
      }) as unknown as CompositionDetail;
    const read = (d: CompositionDetail) => voiceWordsOf(d, new Map([["voice.wav", transcript]])).length;
    expect(read(two(false, 1))).toBe(6);
    expect(read(two(false, 0))).toBe(3);
    expect(read(two(true, 1))).toBe(3);
  });

  it("say which word edge a frame is on, and the word nearest a moment", () => {
    const words = voiceWordsOf(detail([clip({ start: 1 })]), new Map([["voice.wav", transcript]]));
    // At 30 fps: "two" starts on frame 42 and ends on frame 51.
    expect(wordAtFrame(words, 42, 30)).toEqual({ word: "voice:w1", edge: "start", text: "two" });
    expect(wordAtFrame(words, 51, 30)).toEqual({ word: "voice:w1", edge: "end", text: "two" });
    expect(wordAtFrame(words, 45, 30)).toBeNull();
    expect(wordNear(words, 2.9)).toEqual({ word: "voice:w2", edge: "start", text: "three." });
    expect(wordNear(words, 8)).toBeNull();
    // Where "We" ends as "record" starts, "record"'s start is offered.
    const meeting = [{ word: "v:w0", text: "We", start: 0, end: 1 }, { word: "v:w1", text: "record", start: 1, end: 2 }];
    expect(wordNear(meeting, 1.004)).toEqual({ word: "v:w1", edge: "start", text: "record" });
  });
});

describe("the word editor's words (HomeStudio#73)", () => {
  const cut = () => voiceWordsOf(detail([clip({ start: 10, duration: 0.4 }), clip({ id: "voice-2", start: 10.4, mediaStart: 0.7, duration: 3.3 })]), new Map([["voice.wav", transcript]]));

  it("know the clip that plays each, and the word's place in its file", () => {
    expect(cut().map((w) => [w.clip, w.id, w.fileStart])).toEqual([
      ["voice", "w0", 0],
      ["voice-2", "w2", 2],
    ]);
  });

  it("say which is being said, and nothing between words", () => {
    const words = cut();
    expect(wordSaidAt(words, 10.1)).toBe(0);
    expect(wordSaidAt(words, 10.35)).toBe(-1);
    expect(wordSaidAt(words, 11.8)).toBe(1);
  });

  it("are searched for the one said by bisecting them, which agrees with reading each", () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({ word: `v:w${i}`, text: "x", start: i * 0.5, end: i * 0.5 + 0.4 })) as VoiceWord[];
    const slow = (t: number) => many.findIndex((w) => t >= w.start - 1e-6 && t < w.end);
    for (const t of [-1, 0, 0.2, 0.4, 0.45, 0.5, 1234.1, 1234.45, 2499.9, 2499.95, 9999]) expect(wordSaidAt(many, t)).toBe(slow(t));
    // A long word that runs over the next: the first said at that time wins.
    const over = [
      { word: "a", text: "a", start: 0, end: 5 },
      { word: "b", text: "b", start: 1, end: 2 },
    ] as VoiceWord[];
    expect(wordSaidAt(over, 1.5)).toBe(0);
    expect(wordSaidAt([], 1)).toBe(-1);
  });

  it("are cut one run per clip that plays them", () => {
    const words = voiceWordsOf(detail([clip({})]), new Map([["voice.wav", transcript]]));
    expect(cutRuns(words, 2, 1)).toEqual([{ clip: "voice", from: "voice:w1", to: "voice:w2", text: "two three." }]);
    expect(cutRuns(cut(), 0, 1).map((r) => r.clip)).toEqual(["voice", "voice-2"]);
  });

  it("are cut across a join as one request, one run per piece, so one Undo takes it back (prep-recipes#169)", () => {
    const words = cut();
    // One piece: from and to, as before.
    expect(wordCutOf(words, 1, 1)).toEqual({ clip: "voice-2", cut: { from: "voice:w2", to: "voice:w2" }, text: "three." });
    // Across the join a cut made: runs, sent to the first piece; the engine finds the voice from any of its pieces.
    expect(wordCutOf(words, 0, 1)).toEqual({ clip: "voice", cut: { runs: [{ from: "voice:w0", to: "voice:w0" }, { from: "voice:w2", to: "voice:w2" }] }, text: "One three." });
    // Two voices are two cuts.
    const two = [...words, { ...words[1]!, word: "other:w0", clip: "other", file: "other.wav", id: "w0", start: 20, end: 21 }];
    expect(wordCutOf(two, 0, 2)).toEqual({ refused: "Cutting works within one voice: pick words of one voice clip" });
    expect(wordCutOf([], 0, 0)).toBeNull();
  });

  it("take the picture with them when the voice is its recording's and in step with its scene (prep-recipes#168)", () => {
    const scene = (over: object) => ({ slot: "set", start: 5, seconds: 60, head: 0, rate: 1, recording: "sets/club.mp4", ...over });
    const of = (shots: object[], c = clip({ file: "club.m4a", start: 5 })) => ({ audio: { tracks: [], clips: [c], files: [] }, shotsInOrder: shots }) as unknown as CompositionDetail;
    expect(pictureFollows(of([scene({})]), "voice", 30)).toBe("sets/club.mp4");
    // A piece after a cut: its head moved as far as its start, still in step.
    expect(pictureFollows(of([scene({ start: 10, head: 5 })], clip({ file: "club.m4a", start: 10, mediaStart: 5 })), "voice", 30)).toBe("sets/club.mp4");
    // A frame out of step, sped up, or another recording's voice: the sound only.
    // A sliced voice's mediaStart is in its file's seconds: the recording's are fileFrom + that (ticket 325).
    expect(pictureFollows(of([scene({ start: 10, head: 25 })], clip({ file: "club.m4a", start: 10, mediaStart: 5, fileFrom: 20 } as never)), "voice", 30)).toBe("sets/club.mp4");
    expect(pictureFollows(of([scene({ start: 5.04 })]), "voice", 30)).toBeNull();
    expect(pictureFollows(of([scene({ rate: 2 })]), "voice", 30)).toBeNull();
    expect(pictureFollows(of([scene({ recording: "sets/other.mp4" })]), "voice", 30)).toBeNull();
    expect(pictureFollows(of([scene({})]), "nothing", 30)).toBeNull();
  });

  it("have their edges snap to the quiets' edges within reach", () => {
    const edges = quietEdges(transcript.quiets);
    expect(snapTime(0.42, edges, 0.03)).toBe(0.4);
    expect(snapTime(0.5, edges, 0.03)).toBe(0.5);
    expect(snapTime(1.98, edges, 0.03)).toBe(2);
  });
});

describe("anchors held to moments of the Script (T3.3)", () => {
  const moments: ScriptMoment[] = [
    { id: "voice:w0", at: 1, end: 2, kind: "sentence", slot: "a", path: ["a"], source: { kind: "audio", track: "track-a1", clip: "voice" }, text: "One two.", ref: { words: ["voice:w0", "voice:w1"] } },
    { id: "a/beat:graph appears#1", at: 4, kind: "beat", slot: "a", path: ["a"], source: { kind: "footage" }, text: "graph appears", ref: { shot: "tour", clipSecond: 4 } },
    { id: "a/mark:m1", at: 5, end: 6, kind: "mark", slot: "a", path: ["a"], source: { kind: "mark" }, text: "Punch in", ref: { shot: "tour", clipSecond: 5 } },
    { id: "c1", at: 4.1, end: 5, kind: "comment", slot: "a", path: ["a"], source: { kind: "comment" }, text: "Tighter", ref: { comment: "c1" } },
  ];

  it("offers the nearest action, beat or mark edge, never a sentence or a comment", () => {
    expect(momentNear(moments, 4.2)).toEqual({ id: "a/beat:graph appears#1", edge: "start", text: "graph appears" });
    expect(momentNear(moments, 6.1)).toEqual({ id: "a/mark:m1", edge: "end", text: "Punch in" });
    expect(momentNear(moments, 1.1)).toBeNull();
  });

  it("says a moment anchor as the moment", () => {
    const held = { text: "graph appears", word: "moment:a/beat:graph appears#1", moment: "a/beat:graph appears#1", edge: "start" as const, frames: 0 };
    expect(anchorWords(held)).toBe("◆ graph appears");
    expect(anchorWords({ ...held, moment: undefined, text: "Four", word: "voice:w3", frames: 3 })).toBe("“Four” +3f");
    expect(anchorTrouble({ flag: "cut", moment: held.moment })).toBe("its line was cut: it sits where the gap closed up");
  });

  it("says an anchor on a word that is gone as that, not as the placeholder id the word was given", () => {
    const gone = { text: null, word: "voice:w999999", edge: "start" as const, frames: 0 };
    expect(anchorWords(gone)).toBe("a word that is gone");
    expect(anchorWords({ ...gone, edge: "end", frames: -2 })).toBe("a word that is gone end −2f");
  });
});

describe("rove", () => {
  it("walks ←/→ one item and stops at the ends, Home and End jump, other keys are not its", () => {
    expect(rove("ArrowRight", 1, 4)).toBe(2);
    expect(rove("ArrowRight", 3, 4)).toBe(3);
    expect(rove("ArrowLeft", 0, 4)).toBe(0);
    expect(rove("ArrowLeft", 2, 4)).toBe(1);
    expect(rove("Home", 2, 4)).toBe(0);
    expect(rove("End", 1, 4)).toBe(3);
    expect(rove("a", 1, 4)).toBeNull();
  });
});

describe("wordsInStretch (#534)", () => {
  const w = [0, 1, 2, 3].map((i) => ({ start: i, end: i + 0.9 }));
  it("keeps the words that overlap the stretch, edge words included", () => {
    expect(wordsInStretch(w, 1.5, 3.2)).toEqual([w[1], w[2], w[3]]);
    expect(wordsInStretch(w, 1, 2)).toEqual([w[1]]);
  });
});
