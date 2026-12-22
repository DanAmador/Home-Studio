import { describe, expect, it } from "vitest";
// The module's logic is plain code with no dependencies, so it is imported as it is.
// @ts-expect-error a .mjs file with no types
import { applyAnswer, breaksOf, groupsOf, linesOf, smooth, sureStretches, voicesOf, vote } from "../../prep-modules/who-said/who-said.mjs";

/**
 * Who said each word (two-new-shows 443): the votes of the face, the voice and the diarization joined over the words with a cost
 * for changing speaker, voices learned over a whole recording and clustered, and the agent's answer laid over the unsure lines.
 */

type Word = { id: string; text: string; start: number; end: number };
const words = (texts: string[], gap = 0.05): Word[] => {
  let t = 0;
  return texts.map((text, i) => {
    const w = { id: `w${i}`, text, start: t, end: t + 0.3 };
    t = w.end + gap;
    return w;
  });
};

describe("who said each word", () => {
  it("keeps a sentence with one speaker and changes speaker at its end, however a word's vote wobbles", () => {
    const ws = words(["Was", "machst", "du", "da?", "Nichts", "eigentlich."]);
    // The middle word leans the other way, a little; the second sentence is plainly P2's.
    const scores = [{ P1: 2, P2: 0 }, { P1: 0, P2: 1 }, { P1: 2, P2: 0 }, { P1: 2, P2: 0 }, { P1: 0, P2: 3 }, { P1: 0, P2: 3 }];
    const out = smooth(ws, scores);
    expect(out.map((d: { who: string }) => d.who)).toEqual(["P1", "P1", "P1", "P1", "P2", "P2"]);
    // Nobody on stage: no one, and the sentence starts afresh after.
    expect(smooth(words(["a", "b"]), [{}, { P1: 1, P2: 0 }]).map((d: { who: string | null }) => d.who)).toEqual([null, "P1"]);
  });

  it("groups words at pauses, sentence ends and changes of diarization label", () => {
    const ws = [...words(["eins", "zwei."]), { id: "w9", text: "drei", start: 2, end: 2.3 }, { id: "w10", text: "vier", start: 2.35, end: 2.6 }];
    expect(groupsOf(ws, ["S1", "S1", "S1", "S2"]).map((g: { from: number; to: number }) => [g.from, g.to])).toEqual([
      [0, 2],
      [2, 3],
      [3, 4],
    ]);
  });

  it("learns voices by clustering sure stretches, a voice wherever its person stands, keeping a held out span out", () => {
    const v = (x: number, y: number) => {
      const n = Math.hypot(x, y, 0.1);
      return [x / n, y / n, 0.1 / n];
    };
    const items = [
      { value: v(1, 0.05), seconds: 10, box: "P1" },
      { value: v(1, -0.05), seconds: 10, box: "P2" },
      { value: v(0.05, 1), seconds: 10, box: "P1" },
      { value: v(-0.05, 1), seconds: 10, box: "P1" },
      { value: v(0.7, 0.7), seconds: 2, box: "P1" },
    ];
    const { voices, assign } = voicesOf(items, { join: 0.9, least: 5 });
    expect(voices.map((x: { id: string; seconds: number; boxes: Record<string, number> }) => [x.id, x.seconds, x.boxes])).toEqual([
      ["V1", 20, { P1: 10, P2: 10 }],
      ["V2", 20, { P1: 20 }],
    ]);
    expect(assign).toEqual(["V1", "V1", "V2", "V2", null]);
    expect(voices[0].within).toBeGreaterThan(voices[0].against);

    const speaking = [
      { start: 10, end: 13, label: "P1", attrs: { lead: 0.8, seen: 1 } },
      { start: 20, end: 25, label: "P2", attrs: { lead: 0.8, seen: 1 } },
      { start: 30, end: 33, label: "P2", attrs: { lead: 0.2, seen: 1 } },
    ];
    const said = [{ start: 0, end: 40 }];
    // Picture = voice + 10; the voice's 11..13 is held out, so the second stretch keeps its longer side, 13..15.
    expect(sureStretches(speaking, said, 10, { holdOut: [11, 13] })).toEqual([
      { start: 0, end: 3, box: "P1" },
      { start: 13, end: 15, box: "P2" },
    ]);
  });

  it("votes with the face where the voices say nothing", () => {
    const ws = words(["ja", "genau."]);
    const out = vote(ws, { labels: [null, null], faces: [{ P1: 1.5, P2: -0.5 }, { P1: 1.2, P2: -0.4 }], embeddings: [null, null] });
    expect(out.map((d: { who: string; face: string }) => [d.who, d.face])).toEqual([
      ["P1", "P1"],
      ["P1", "P1"],
    ]);
  });

  it("lays the agent's answer over the unsure lines only, splitting a line by its parts", () => {
    const ws = words(["What", "the", "fuck?", "Ich", "glaube", "nicht."]);
    const decided = [0.6, 0.6, 0.6, 1, 1, 1].map((confidence, i) => ({ who: i < 3 ? "P2" : "P1", confidence, margin: 2 }));
    const lines = linesOf(ws, decided);
    expect(lines.map((l: { unsure: boolean }) => l.unsure)).toEqual([true, false]);
    const { changed, notes } = applyAnswer({ lines: [{ line: 1, parts: [{ words: "What the", who: "P1" }, { words: "fuck?", who: "P2" }], why: "reaction" }, { line: 2, who: "P2" }, { line: 1, who: "P7" }] }, lines, decided, { people: ["P1", "P2"] });
    expect(changed).toEqual([0, 1]);
    expect(decided.map((d: { who: string }) => d.who)).toEqual(["P1", "P1", "P2", "P1", "P1", "P1"]);
    expect(notes).toHaveLength(2);
  });
});

describe("someone off camera, and a face lost for a while (446)", () => {
  it("keeps a person on stage a choice while their face is lost, the voice clustering carrying them", () => {
    const ws = words(["step", "one", "is", "you", "accept", "his", "invitation"]);
    // P3 talks; his face is found for the first two words only, then he turns away. S2 is his voice, seen on his face before.
    const faces = ws.map((_, i) => (i < 2 ? { P2: -0.4, P3: 1.2 } : { P2: -0.4 }));
    const out = vote(ws, { labels: ws.map(() => "S2"), faces, embeddings: ws.map(() => null), present: ws.map(() => ["P2", "P3"]) });
    expect(out.map((d: { who: string }) => d.who)).toEqual(ws.map(() => "P3"));
  });

  it("gives words no face on stage moves for to someone off camera, and holds a sentence's speaker", () => {
    const ws = words(["What's", "your", "name?", "Clara.", "Finally", "a", "name."]);
    const faces = [{ P1: -1.5, P2: 1 }, { P1: -1.5, P2: 1.1 }, { P1: -1.4, P2: 0.9 }, { P1: -1.2, P2: -1.1 }, { P1: -1.5, P2: 1.2 }, { P1: -1.6, P2: -1.2 }, { P1: -1.5, P2: 1 }];
    const out = vote(ws, { labels: ws.map(() => null), faces, embeddings: ws.map(() => null) });
    // "a" has still lips too, but mid-sentence: the speaker holds.
    expect(out.map((d: { who: string }) => d.who)).toEqual(["P2", "P2", "P2", "off", "P2", "P2", "P2"]);
  });

  it("makes a change of speaker inside one diarized voice dear, even at a sentence's end", () => {
    const ws = words(["Gate", "night.", "Never", "lucky."]);
    const faces = [{ P2: -0.2, P3: 0.6 }, { P2: -0.2, P3: 0.6 }, { P2: 0.4, P3: -0.2 }, { P2: 0.4, P3: -0.2 }];
    const out = vote(ws, { labels: ws.map(() => "S2"), faces, embeddings: ws.map(() => null) });
    expect(out.map((d: { who: string }) => d.who)).toEqual(["P3", "P3", "P3", "P3"]);
  });

  it("lets the agent answer off camera", () => {
    const ws = words(["It's", "party."]);
    const decided = [0.6, 0.6].map((confidence) => ({ who: "P2", confidence, margin: 2 }));
    const lines = linesOf(ws, decided);
    applyAnswer({ lines: [{ line: 1, who: "off", why: "the audience answers" }] }, lines, decided, { people: ["P1", "P2", "off"] });
    expect(decided.map((d: { who: string }) => d.who)).toEqual(["off", "off"]);
  });
});

describe("a quick jab inside one voice stretch (503)", () => {
  // One mic, one voice label S1 for all: the host talks, Kira jabs two words (0.65 s), the host goes on.
  const ws = words(["Wir", "fahren", "zum", "Bahnhof.", "Nein", "doch!", "Dann", "steigen", "wir", "aus."]);
  const labels = ws.map(() => "S1");
  const host = { P1: -1, P2: 1.5 };
  const kira = { P1: 1.2, P2: -0.2 };
  const faces = ws.map((_, i) => (i === 4 || i === 5 ? kira : host));
  const who = (out: { who: string }[]) => out.map((d) => d.who).join("");

  it("keeps the jab with the host when nothing is held (the old behaviour is the floor)", () => {
    expect(who(vote(ws, { labels, faces: faces.map(() => ({ P1: 0.3, P2: 0.6 })), embeddings: ws.map(() => null) }))).toBe("P2".repeat(10));
  });

  it("lets a face's speaking score break the voice for a line of 0.5 s or more, so the jab is P1 and the host P2", () => {
    expect(who(vote(ws, { labels, faces, embeddings: ws.map(() => null) }))).toBe("P2P2P2P2P1P1P2P2P2P2");
    expect(breaksOf(ws, faces)).toEqual([[0, 4], [4, 6], [6, 10]]);
  });

  it("does not break it for a line under 0.5 s", () => {
    expect(breaksOf(ws.slice(4, 5), [kira])).toEqual([]);
  });

  it("lets a mic held at the mouth break it where the face says little", () => {
    const weak = ws.map(() => ({ P1: -0.3, P2: 0.2 }));
    const mics = ws.map((_, i) => (i === 4 || i === 5 ? "P1" : ""));
    expect(who(vote(ws, { labels, faces: weak, embeddings: ws.map(() => null), mics }))).toBe("P2P2P2P2P1P1P2P2P2P2");
  });
});
