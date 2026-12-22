import { describe, expect, it } from "vitest";
import type { Comment, CompositionDetail, Mention } from "@homestudio/contract/api";
import { atQuery, candidates, draggedMention, droppedMention, elementMention, filterCandidates, insertMention, mentionsInText, mentionsOfPicks, rangeMention, sameMention, withRangeChip, type MentionSource } from "./mentions";

/**
 * Mentions in the drawer (HomeStudio#114): what is picked becomes chips named like the engine names them,
 * `@` in the message box offers the composition's things to mention. Pure.
 */

const detail = {
  shotsInOrder: [
    { slot: "intro", start: 0, seconds: 4, elements: [{ id: "cap-1", kind: "caption", props: {} }, { id: "intro-camera-1", kind: "zoom", props: { camera: "zoom" } }] },
    { slot: "twins", start: 40, seconds: 10, elements: [] },
  ],
  audio: {
    tracks: [
      { n: 1, label: "A1", voice: true },
      { n: 2, label: "A2", voice: false },
    ],
    clips: [
      { id: "voice", track: 1 },
      { id: "bed", track: 2 },
      { id: "tail", track: 2 },
    ],
  },
} as unknown as CompositionDetail;
const words = [
  { word: "voice:w0", text: "Then", start: 41, end: 41.3 },
  { word: "voice:w1", text: "we", start: 41.4, end: 41.6 },
  { word: "voice:w2", text: "cut.", start: 41.7, end: 42 },
];
const comments = [{ id: "c3", words: "Too dark", start: 1, end: 2 }] as Comment[];
const source: MentionSource = { detail, words, comments };
const none = { pick: null, scenePicks: new Set<string>(), cuePicks: new Set<string>(), camera: null, words: [] as string[] };

describe("the mentions of what is picked", () => {
  it("is one chip for each pick, named like the engine names it", () => {
    expect(mentionsOfPicks({ ...none, pick: { kind: "scene", slot: "twins" } }, source)).toEqual([{ kind: "scene", slot: "twins", label: "@twins 40–50 s" }]);
    expect(mentionsOfPicks({ ...none, pick: { kind: "audio", id: "tail" } }, source)).toEqual([{ kind: "audioClip", id: "tail", label: "@A2 clip 2" }]);
    expect(mentionsOfPicks({ ...none, pick: { kind: "track", n: 2 } }, source)).toEqual([{ kind: "track", n: 2, label: "@A2" }]);
    expect(mentionsOfPicks({ ...none, pick: { kind: "comment", id: "c3" } }, source)).toEqual([{ kind: "comment", id: "c3", label: "@comment c3" }]);
    expect(mentionsOfPicks({ ...none, pick: { kind: "cue", slot: "intro", id: "cap-1" } }, source)).toEqual([{ kind: "cue", slot: "intro", id: "cap-1", label: "@cap-1 in intro" }]);
    expect(mentionsOfPicks({ ...none, camera: { slot: "intro", id: "intro-camera-1" } }, source)).toEqual([{ kind: "camera", slot: "intro", id: "intro-camera-1", label: "@intro-camera-1 in intro" }]);
  });

  it("makes one chip of a run of words, with their text", () => {
    expect(mentionsOfPicks({ ...none, words: ["voice:w0", "voice:w1"] }, source)).toEqual([{ kind: "words", words: ["voice:w0", "voice:w1"], label: '@words "Then we"' }]);
    expect(mentionsOfPicks({ ...none, words: ["voice:w0", "voice:w1", "voice:w2"] }, source)[0]!.label).toBe('@words "Then we cut."');
  });

  it("shortens a long run in its label, keeping all its words", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ word: `voice:w${i}`, text: `w${i}`, start: i, end: i + 0.5 }));
    const [chip] = mentionsOfPicks({ ...none, words: many.map((w) => w.word) }, { ...source, words: many });
    expect(chip).toMatchObject({ kind: "words", label: '@words "w0 w1 w2 … w8 w9"' });
    expect((chip as { words: string[] }).words).toHaveLength(10);
  });

  it("lists the lead scene first, then those picked with it, and nothing when nothing is picked", () => {
    const got = mentionsOfPicks({ ...none, pick: { kind: "scene", slot: "twins" }, scenePicks: new Set(["intro", "twins"]), cuePicks: new Set(["intro:cap-1"]) }, source);
    expect(got.map((m) => m.label)).toEqual(["@twins 40–50 s", "@intro 0–4 s", "@cap-1 in intro"]);
    expect(mentionsOfPicks(none, source)).toEqual([]);
  });

  it("leaves out a pick that is no longer in the composition", () => {
    expect(mentionsOfPicks({ ...none, pick: { kind: "scene", slot: "gone" }, words: ["voice:w9"] }, source)).toEqual([]);
  });
});

describe("what @ offers", () => {
  it("is the composition's scenes, cues, tracks, clips and comments", () => {
    expect(candidates(source).map((m) => m.label)).toEqual(["@intro 0–4 s", "@twins 40–50 s", "@cap-1 in intro", "@intro-camera-1 in intro", "@A1", "@A2", "@A1 clip 1", "@A2 clip 1", "@A2 clip 2", "@comment c3"]);
  });

  it("narrows by what is typed after the @, in any case, anywhere in the label", () => {
    expect(filterCandidates(candidates(source), "twi").map((m) => m.label)).toEqual(["@twins 40–50 s"]);
    expect(filterCandidates(candidates(source), "CLIP 2").map((m) => m.label)).toEqual(["@A2 clip 2"]);
    expect(filterCandidates(candidates(source), "").length).toBe(10);
    expect(filterCandidates(candidates(source), "zzz")).toEqual([]);
  });
});

describe("the @ being typed", () => {
  it("is found at the caret, from the @ that starts a word", () => {
    expect(atQuery("fade @tw", 8)).toEqual({ from: 5, query: "tw" });
    expect(atQuery("@", 1)).toEqual({ from: 0, query: "" });
    expect(atQuery("make @A2 clip", 13)).toEqual({ from: 5, query: "A2 clip" });
  });

  it("is none in an address, past a line break, or with no @ before the caret", () => {
    expect(atQuery("mail me@x", 9)).toBeNull();
    expect(atQuery("fade @tw\nnext", 13)).toBeNull();
    expect(atQuery("no mention", 10)).toBeNull();
  });

  it("is replaced by the chosen mention's label", () => {
    expect(insertMention("fade @tw out", { from: 5, query: "tw" }, 8, "@twins 40–50 s")).toEqual({ text: "fade @twins 40–50 s out", caret: 20 });
    expect(insertMention("@", { from: 0, query: "" }, 1, "@A2")).toEqual({ text: "@A2 ", caret: 4 });
  });
});

describe("the same mention", () => {
  it("is told by what it names, not its label", () => {
    expect(sameMention({ kind: "scene", slot: "a", label: "@a 0–1 s" }, { kind: "scene", slot: "a" })).toBe(true);
    expect(sameMention({ kind: "scene", slot: "a" }, { kind: "scene", slot: "b" })).toBe(false);
    expect(sameMention({ kind: "words", words: ["x:w1"] }, { kind: "words", words: ["x:w1"] })).toBe(true);
    expect(sameMention({ kind: "scene", slot: "a" }, { kind: "comment", id: "a" })).toBe(false);
  });
});

describe("the mentions written into the message", () => {
  const all = candidates(source);
  it("are found by their labels, so a label typed whole counts as picked", () => {
    expect(mentionsInText("fade @A2 clip 2 out over @twins 40–50 s", all).map((m) => m.label)).toEqual(["@A2 clip 2", "@twins 40–50 s"]);
  });

  it("don't count a shorter label inside a longer one, or a label cut short", () => {
    expect(mentionsInText("fade @A2 clip 2 out", all).map((m) => m.label)).toEqual(["@A2 clip 2"]);
    expect(mentionsInText("the @A2 track", all).map((m) => m.label)).toEqual(["@A2"]);
    expect(mentionsInText("@A2 clip 20", all).map((m) => m.label)).toEqual(["@A2"]);
    expect(mentionsInText("nothing here", all)).toEqual([]);
  });
});

describe("a camera key among the cues", () => {
  it("is offered as a camera key, which is what the engine looks for", () => {
    expect(candidates(source).find((m) => m.label === "@intro-camera-1 in intro")).toMatchObject({ kind: "camera" });
  });
});

describe("the range marked on the timeline", () => {
  it("is a chip of its own, first among the picks", () => {
    expect(rangeMention({ start: 9.2, end: 10.467 })).toEqual({ kind: "range", start: 9.2, end: 10.467, label: "@range 9.2–10.5 s" });
    expect(mentionsOfPicks({ ...none, pick: { kind: "scene", slot: "twins" }, range: { start: 41, end: 42 } }, source).map((m) => m.label)).toEqual(["@range 41–42 s", "@twins 40–50 s"]);
  });

  it("puts its chip in place of the one before it, and takes it away when the range goes", () => {
    const scene = { kind: "scene" as const, slot: "twins", label: "@twins 40–50 s" };
    const once = withRangeChip([scene], { start: 1, end: 2 });
    expect(once).toEqual([scene, rangeMention({ start: 1, end: 2 })]);
    expect(withRangeChip(once, { start: 1, end: 3 })).toEqual([scene, rangeMention({ start: 1, end: 3 })]);
    expect(withRangeChip(once, null)).toEqual([scene]);
  });
});

describe("scenes at depth", () => {
  // round3 (20–40 s) holds round3-a (0–8 from it) and round3-b (8–20 from it).
  const deep = {
    ...detail,
    shotsInOrder: [
      { slot: "intro", start: 0, seconds: 20, elements: [] },
      {
        slot: "round3",
        start: 20,
        seconds: 20,
        elements: [],
        scenes: [
          { slot: "round3-a", start: 0, seconds: 8, elements: [] },
          { slot: "round3-b", start: 8, seconds: 12, elements: [{ id: "cap-9", kind: "caption", props: {} }] },
        ],
      },
    ],
  } as unknown as CompositionDetail;
  const src: MentionSource = { detail: deep, words, comments };

  it("names a scene inside a holder with its span from the start of the composition", () => {
    expect(mentionsOfPicks({ ...none, pick: { kind: "scene", slot: "round3-b" } }, src)).toEqual([{ kind: "scene", slot: "round3-b", label: "@round3-b 28–40 s" }]);
  });

  it("mentions a cue of a scene at depth, and offers the holder, its scenes and their cues", () => {
    expect(mentionsOfPicks({ ...none, pick: { kind: "cue", slot: "round3-b", id: "cap-9" } }, src)).toEqual([{ kind: "cue", slot: "round3-b", id: "cap-9", label: "@cap-9 in round3-b" }]);
    expect(candidates(src).map((m) => m.label).slice(0, 5)).toEqual(["@intro 0–20 s", "@round3 20–40 s", "@round3-a 20–28 s", "@round3-b 28–40 s", "@cap-9 in round3-b"]);
  });
});

describe("an element picked on the picture (loose-ends/226)", () => {
  it("is a chip named as the engine names it, by its id or else its path in its scene", () => {
    expect(elementMention({ slot: "twins", path: "div[1]/div[3]", time: 44.5 })).toEqual({ kind: "element", slot: "twins", path: "div[1]/div[3]", time: 44.5, label: "@twins div[1]/div[3]" });
    expect(elementMention({ slot: "twins", id: "veil", time: 44.5 })).toEqual({ kind: "element", slot: "twins", id: "veil", time: 44.5, label: "#veil" });
  });

  it("is among what's picked while its scene is in the composition", () => {
    expect(mentionsOfPicks({ ...none, elements: [{ slot: "twins", path: "div[1]/img[1]", time: 44.5 }] }, source)).toEqual([{ kind: "element", slot: "twins", path: "div[1]/img[1]", time: 44.5, label: "@twins div[1]/img[1]" }]);
    expect(mentionsOfPicks({ ...none, elements: [{ slot: "gone", path: "div[1]", time: 1 }] }, source)).toEqual([]);
  });

  it("dropped on the drawer is the mention its drag carried, and nothing for what isn't one", () => {
    const m = elementMention({ slot: "twins", path: "div[1]/img[1]", time: 44.5 });
    expect(droppedMention(JSON.stringify(m))).toEqual(m);
    expect(droppedMention("")).toBeNull();
    expect(droppedMention("not json")).toBeNull();
    expect(droppedMention('{"slot":"twins"}')).toBeNull();
  });

  it("a timeline item dragged onto the drawer takes the label `@` offers for it, a cue key of a camera its camera kind, and stays bare when the composition lacks it", () => {
    const offered: Mention[] = [
      { kind: "scene", slot: "twins", label: "@twins 0–3 s" },
      { kind: "camera", slot: "twins", id: "twins-cam", label: "@twins-cam in twins" },
      { kind: "audioClip", id: "a1", label: "@A1 clip 1" },
    ];
    expect(draggedMention({ kind: "scene", slot: "twins" }, offered)).toEqual(offered[0]);
    expect(draggedMention({ kind: "cue", slot: "twins", id: "twins-cam" }, offered)).toEqual(offered[1]);
    expect(draggedMention({ kind: "audioClip", id: "a1" }, offered)).toEqual(offered[2]);
    expect(draggedMention({ kind: "cue", slot: "twins", id: "gone" }, offered)).toEqual({ kind: "cue", slot: "twins", id: "gone" });
  });
});
