import { describe, expect, it } from "vitest";
import type { Comment, Mention } from "@homestudio/contract/api";
import { resolveMentions, type MentionTimeline } from "../src/compositions/mentions";

/**
 * Mentions (HomeStudio#114): a picked thing put into what's said to Claude, resolved against the
 * composition to what it names. Tested where it is resolved: a timeline and the comments in, the
 * mentions resolved out.
 */

const timeline: MentionTimeline = {
  composition: "cut",
  width: 1920,
  height: 1080,
  scenes: [
    {
      slot: "intro",
      producer: "t",
      shot: "alpha",
      title: "Intro",
      start: 0,
      end: 4,
      seconds: 4,
      head: 0,
      rate: 1,
      cues: [{ id: "cap-1", kind: "caption", start: 1, end: 2, text: "Hello" }],
      camera: [{ id: "intro-camera-1", at: 0.5, t: 0.5, do: "zoom", who: "button" }],
    },
    { slot: "twins", producer: "t", shot: "beta", title: null, start: 4, end: 14, seconds: 10, head: 1, rate: 2, cues: [], camera: [] },
  ],
  audio: {
    tracks: [
      { n: 1, label: "A1", volume: 1, muted: false, solo: false, hidden: false, voice: true, duck: false, clips: [{ id: "voice", file: "voice.wav", start: 4, end: 8, duration: 4, mediaStart: 0, volume: 1, fadeIn: 0, fadeOut: 0, ducked: false, wordsOf: "voice" }] },
      {
        n: 2,
        label: "A2",
        volume: 1,
        muted: false,
        solo: false,
        hidden: false,
        voice: false,
        duck: true,
        clips: [
          { id: "bed", file: "music.wav", start: 0, end: 6, duration: 6, mediaStart: 0, volume: 0.8, fadeIn: 0, fadeOut: 0, ducked: true, wordsOf: "bed" },
          { id: "tail", file: "music.wav", start: 6, end: 14, duration: 8, mediaStart: 6, volume: 1, fadeIn: 0, fadeOut: 0, ducked: false, wordsOf: "tail" },
        ],
      },
    ],
  },
  voices: [
    {
      clip: "voice",
      start: 4,
      end: 8,
      words: [
        { id: "voice:w0", text: "Then", start: 4.1, end: 4.4 },
        { id: "voice:w1", text: "we", start: 4.5, end: 4.7 },
        { id: "voice:w2", text: "cut.", start: 4.8, end: 5.2 },
      ],
    },
  ],
};

const comment = (over: Partial<Comment> = {}): Comment => ({ id: "c3", start: 5, end: 6, words: "Too dark", who: "owner", state: "open", at: "2026-10-09T00:00:00Z", thread: [], answeredBy: [], ...over });

const one = (mention: Mention, comments: Comment[] = []) => resolveMentions(timeline, comments, [mention])[0]!;

describe("a mention of a scene", () => {
  it("is resolved to its slot, times, shot, speed and cues, labelled with its times", () => {
    expect(one({ kind: "scene", slot: "twins" })).toMatchObject({ label: "@twins 4–14 s", kind: "scene", found: true, slot: "twins", producer: "t", shot: "beta", start: 4, end: 14, head: 1, rate: 2 });
    expect(one({ kind: "scene", slot: "intro" })).toMatchObject({ cues: [{ id: "cap-1", kind: "caption", start: 1, end: 2, text: "Hello" }] });
  });

  it("keeps the label the chip was sent with", () => {
    expect(one({ kind: "scene", slot: "twins", label: "@the twins" }).label).toBe("@the twins");
  });

  it("says it names nothing when the scene is gone", () => {
    expect(one({ kind: "scene", slot: "gone" })).toMatchObject({ found: false, note: expect.stringContaining("gone") });
  });
});

describe("a mention of a cue or a camera key", () => {
  it("is resolved to its element and its scene's start", () => {
    expect(one({ kind: "cue", slot: "intro", id: "cap-1" })).toMatchObject({ label: "@cap-1 in intro", found: true, slot: "intro", cue: { id: "cap-1", text: "Hello", start: 1, end: 2 } });
    expect(one({ kind: "camera", slot: "intro", id: "intro-camera-1" })).toMatchObject({ found: true, slot: "intro", key: { id: "intro-camera-1", at: 0.5, do: "zoom" } });
    expect(one({ kind: "cue", slot: "intro", id: "nope" }).found).toBe(false);
  });
});

describe("a mention of words", () => {
  it("is resolved to their text and times, the clip they are in and the scene they play over", () => {
    expect(one({ kind: "words", words: ["voice:w0", "voice:w1"] })).toMatchObject({
      label: '@words "Then we"',
      found: true,
      clip: "voice",
      text: "Then we",
      start: 4.1,
      end: 4.7,
      scene: "twins",
      words: [
        { id: "voice:w0", text: "Then", start: 4.1, end: 4.4 },
        { id: "voice:w1", text: "we", start: 4.5, end: 4.7 },
      ],
    });
  });

  it("says which of the words aren't in the voice any more", () => {
    expect(one({ kind: "words", words: ["voice:w1", "voice:w9"] })).toMatchObject({ found: true, text: "we", note: expect.stringContaining("voice:w9") });
    expect(one({ kind: "words", words: ["voice:w9"] }).found).toBe(false);
  });
});

describe("a mention of sound", () => {
  it("names a clip by its track and place on it, with its times, gain and fades", () => {
    expect(one({ kind: "audioClip", id: "tail" })).toMatchObject({ label: "@A2 clip 2", found: true, id: "tail", track: 2, file: "music.wav", start: 6, end: 14, volume: 1, fadeIn: 0, fadeOut: 0 });
    expect(one({ kind: "audioClip", id: "bed" }).label).toBe("@A2 clip 1");
    expect(one({ kind: "audioClip", id: "nope" }).found).toBe(false);
  });

  it("names a track by its label with its flags and clips", () => {
    expect(one({ kind: "track", n: 2 })).toMatchObject({ label: "@A2", found: true, n: 2, duck: true, voice: false, clips: ["bed", "tail"] });
  });
});

describe("a mention of a comment", () => {
  it("is resolved to its span, words, who wrote it and whether it is open", () => {
    expect(one({ kind: "comment", id: "c3" }, [comment()])).toMatchObject({ label: "@comment c3", found: true, id: "c3", start: 5, end: 6, words: "Too dark", who: "owner", state: "open" });
    expect(one({ kind: "comment", id: "c9" }, [comment()]).found).toBe(false);
  });
});

describe("a mention of a box on the picture", () => {
  it("is resolved to the box in shares and pixels, with the scene and cues showing at that moment", () => {
    expect(one({ kind: "box", x: 0.25, y: 0.5, w: 0.5, h: 0.25, time: 1.5 })).toMatchObject({
      label: "@box at 1.5 s",
      found: true,
      box: { x: 0.25, y: 0.5, w: 0.5, h: 0.25 },
      px: { x: 480, y: 540, w: 960, h: 270 },
      time: 1.5,
      scene: "intro",
      cues: ["cap-1"],
    });
    expect(one({ kind: "box", x: 0, y: 0, w: 1, h: 1, time: 3 })).toMatchObject({ scene: "intro", cues: [] });
  });
});

describe("mentions", () => {
  it("are resolved in the order they were made", () => {
    const got = resolveMentions(timeline, [], [{ kind: "track", n: 1 }, { kind: "scene", slot: "intro" }]);
    expect(got.map((m) => m.kind)).toEqual(["track", "scene"]);
  });
});
