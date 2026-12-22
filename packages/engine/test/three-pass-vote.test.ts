import { describe, expect, it } from "vitest";
// @ts-expect-error a plain .mjs module, no types
import { insertDispute, SHIFT, shifted, silences, verdict, vote } from "../../prep-modules/words.parakeet/vote.mjs";

/**
 * The words step's four hearings put to a vote (comedy-pass 516): A the sound as it is, B heard from SHIFT on, C the
 * sound leveled, D the leveled sound from SHIFT on. Hand-made word lists, each word written "text@start" (a word lasts
 * 0.3 s unless it says "text@start-end").
 */
type Word = { text: string; start: number; end: number };
const said = (line: string): Word[] =>
  line
    .split(" ")
    .filter(Boolean)
    .map((w) => {
      const [text, at] = w.split("@");
      const [start, end] = at!.split("-").map(Number);
      return { text: text!, start: start!, end: end ?? Math.round((start! + 0.3) * 1000) / 1000 };
    });
const texts = (words: Word[]) => words.map((w) => w.text).join(" ");
const four = (a: string, b: string, c: string, d: string) => vote({ A: said(a), B: said(b), C: said(c), D: said(d) });

describe("the vote on one place", () => {
  const v = (A: string, B: string, C: string, D: string) => verdict({ A, B, C, D });
  it("settles three or four alike", () => {
    expect(v("x", "x", "x", "x")).toEqual({ settled: ["A", "B", "C", "D"] });
    expect(v("x", "y", "x", "x")).toEqual({ settled: ["A", "C", "D"] });
    expect(v("", "", "", "x")).toEqual({ settled: ["A", "B", "C"] });
  });
  it("settles two alike against two that differ, unless they are the raw pair", () => {
    expect(v("x", "y", "x", "z")).toEqual({ settled: ["A", "C"] });
    expect(v("y", "z", "x", "x")).toEqual({ settled: ["C", "D"] });
    expect(v("x", "x", "y", "z")).toEqual({ chosen: "A" });
    expect(v("x", "x", "y", "")).toEqual({ chosen: "A" });
  });
  it("never settles on nothing when the other two heard different words, and keeps a reading with words", () => {
    // the panel show 1497.8 s: A "mines", C "mints", B and D none there (D ran it into "breathness").
    expect(v("mines", "", "mints", "")).toEqual({ chosen: "C" });
    // the panel show 1962 s: the raw pair heard nothing, the leveled two heard different words.
    expect(v("", "", "worried", "of")).toEqual({ chosen: "C" });
  });
  it("disputes two against two, the leveled pair's reading kept when it is raw against leveled", () => {
    expect(v("x", "x", "y", "y")).toEqual({ chosen: "C" });
    expect(v("x", "x", "", "")).toEqual({ chosen: "C" });
    expect(v("x", "y", "y", "x")).toEqual({ chosen: "C" });
    expect(v("x", "", "", "x")).toEqual({ chosen: "D" });
  });
  it("disputes four readings, a reading kept over nothing, then C, D, A, B", () => {
    expect(v("w", "x", "y", "z")).toEqual({ chosen: "C" });
    expect(v("w", "x", "", "z")).toEqual({ chosen: "D" });
  });
});

describe("the vote", () => {
  it("keeps a word three hearings agree on, with their times averaged", () => {
    const got = four("We@1.0 bought@1.4 coke.@1.8", "We@1.1 bought@1.4 cook.@1.9", "we@1.2 bought@1.6 Coke@2.0-2.4", "we@1.1 bought@1.4 coke@1.9");
    expect(texts(got.words)).toBe("we bought Coke");
    expect(got.words[0]).toEqual({ text: "we", start: 1.1, end: 1.4 });
    // "coke." (A), "Coke" (C) and "coke" (D) agree; B's "cook." is outvoted, and the time is A's, C's and D's mean.
    expect(got.words[2]).toEqual({ text: "Coke", start: 1.9, end: 2.233 });
    expect(got.disputes).toEqual([]);
  });

  it("makes the raw pair against the leveled pair a dispute, every reading kept and the leveled one in the words", () => {
    const got = four("hooked@1 on@1.4 breath@1.6 mines@2", "hooked@1 on@1.4 breath@1.6 mines@2", "hooked@1 on@1.4 breath@1.6 mints@2", "hooked@1 on@1.4 breath@1.6 mints@2.1");
    expect(texts(got.words)).toBe("hooked on breath mints");
    expect(got.disputes).toEqual([{ kind: "split", from: 2, to: 2.4, readings: { A: "mines", B: "mines", C: "mints", D: "mints" }, chosen: "C", words: [3] }]);
  });

  it("disputes A and B agreeing when C and D each heard something else", () => {
    const got = four("is@1 lace@1.4 them@1.8", "is@1 lace@1.4 them@1.8", "is@1 nice@1.4 them@1.8", "is@1 base@1.4 them@1.8");
    expect(texts(got.words)).toBe("is lace them");
    expect(got.disputes).toMatchObject([{ readings: { A: "lace", B: "lace", C: "nice", D: "base" }, chosen: "A", words: [1] }]);
  });

  it("settles on two that aren't just the raw pair", () => {
    expect(texts(four("a@1 suit.@2", "a@1 switch.@2", "a@1 solution.@2", "a@1 solution.@2.1").words)).toBe("a solution.");
    expect(texts(four("a@1 tap@2", "a@1 trap@2", "a@1 tap@2", "a@1 cap@2").words)).toBe("a tap");
  });

  it("makes a four-way split a dispute, a lone word within a second of it joining its readings", () => {
    const got = four("give@529 her?@530.7 Tucumber.@531.3 I@533.6", "give@529 her?@530.7 Two@531.2 cover.@531.5 I@533.6", "give@529 her?@530.7 Do@531.2 coca.@531.5 I@533.6", "give@529 her?@530.7 To@531.2 coke.@531.5 I@533.6");
    expect(texts(got.words)).toBe("give her? Do coca. I");
    expect(got.disputes).toEqual([{ kind: "split", from: 531.2, to: 531.8, readings: { A: "Tucumber.", B: "Two cover.", C: "Do coca.", D: "To coke." }, chosen: "C", words: [2, 3] }]);
    // With C and D both on "Do", that word is settled and only the next is disputed.
    const settled = four("her?@530.7 Tucumber.@531.3", "her?@530.7 Two@531.2 cover.@531.5", "her?@530.7 Do@531.2 coca.@531.5", "her?@530.7 Do@531.2 coke.@531.5");
    expect(texts(settled.words)).toBe("her? Do coca.");
    expect(settled.disputes).toMatchObject([{ readings: { A: "", B: "cover.", C: "coca.", D: "coke." }, words: [2] }]);
  });

  it("drops a word only one hearing heard, and a whole stretch only one heard", () => {
    const got = four("hello@1 there@1.5 folks@3", "hello@1 there@1.5 um@2.2 folks@3", "hello@1 there@1.5 folks@3 x@6 y@6.4", "hello@1 there@1.5 folks@3");
    expect(texts(got.words)).toBe("hello there folks");
    expect(got.disputes).toEqual([]);
    expect(got.stats.B).toEqual({ words: 4, kept: 3, alone: 1 });
    expect(got.stats.C.alone).toBe(2);
  });

  it("keeps a word two hearings heard differently where the other two heard none", () => {
    const got = four("on@1 breath@1.3 mines@1.7 is@2.1", "on@1 breath@1.3 is@2.1", "on@1 breath@1.3 mints@1.7 is@2.1", "on@1 breathness@1.3-1.9 is@2.1");
    expect(texts(got.words)).toBe("on breath mints is");
    expect(got.disputes).toMatchObject([{ readings: { A: "mines", B: "", C: "mints", D: "" }, chosen: "C", words: [2] }]);
  });

  it("never lines up words at very different times, even with the same text", () => {
    // A heard "yes" at 5 s, the others at 9 s: one word at 9 s, A's alone at 5 s dropped, not averaged to 8 s.
    expect(four("yes@5", "yes@9", "yes@9.2", "yes@9.1").words).toEqual([{ text: "yes", start: 9.1, end: 9.4 }]);
  });

  it("agrees across a word cut differently: 'breathmints' and 'breath mints'", () => {
    const got = four("got@1 breath@1.5 mints@1.9", "got@1 breathmints@1.5-2.2", "got@1 the@1.4 breath-mince@1.6-2.2", "got@1 breath@1.5 mints@1.9");
    expect(texts(got.words)).toBe("got breath mints");
    expect(got.disputes).toEqual([]);
  });

  it("lines a word up with the column more hearings agree with, so one heard twice by one hearing isn't kept twice", () => {
    // the panel show at 529.5 s: B heard "What what", the rest one "What" each, C's nearer B's first. Kept once, not "What What".
    const got = four("life.@529.22 What@529.78 advice@529.94", "life.@529.22 What@529.54 what@529.78 advice@529.94", "life.@529.3 What@529.62 advice@529.94", "life.@529.3 What@529.7 advice@529.94");
    expect(texts(got.words)).toBe("life. What advice");
  });

  it("pairs a repeated word with its nearer twin", () => {
    const got = four("the@1 the@1.6 cat@2", "the@1.6 cat@2", "the@1.65 cat@2", "the@1.6 cat@2");
    expect(texts(got.words)).toBe("the cat");
    expect(got.words[0]!.start).toBeCloseTo(1.6125, 3);
  });
});

describe("hearings B and D, heard from SHIFT on", () => {
  it("starts half a window and half an 80 ms encoder frame in", () => {
    expect(SHIFT).toBe(30.04);
  });

  const A = said("before@28.5 seam@29.8-30.3 after@30.5 later@40");

  it("takes the unshifted hearing's words for the first SHIFT seconds and moves the shifted one's by SHIFT", () => {
    const B = said("after@0.5 later@10");
    expect(shifted(A, B)).toEqual([...said("before@28.5 seam@29.8-30.3"), { text: "after", start: 30.54, end: 30.84 }, { text: "later", start: 40.04, end: 40.34 }]);
  });

  it("counts a word cut at the seam once: the shifted hearing's piece of the last word there is left out", () => {
    const B = said("am@0.01-0.26 after@0.5");
    const got = shifted(A, B);
    expect(texts(got)).toBe("before seam after");
    const C = said("before@28.5 seam@29.85-30.3 after@30.55 later@40");
    const voted = vote({ A, B: got, C, D: shifted(C, said("eam@0.0-0.2 after@0.5 later@10")) });
    expect(texts(voted.words)).toBe("before seam after later");
  });

  it("the first SHIFT seconds are A's and C's alone, so there A+B against C+D is a raw-against-leveled dispute", () => {
    const A = said("Two@10 cover.@10.4");
    const C = said("Do@10 come.@10.4");
    const got = vote({ A, B: shifted(A, []), C, D: shifted(C, []) });
    expect(texts(got.words)).toBe("Do come.");
    expect(got.disputes).toMatchObject([{ readings: { A: "Two cover.", B: "Two cover.", C: "Do come.", D: "Do come." }, chosen: "C" }]);
  });
});

describe("what no hearing heard", () => {
  it("finds the stretches of a second or more with no word in any hearing", () => {
    expect(silences([said("a@0.5 b@5"), said("c@2.5-3.4"), said(""), said("")], 8)).toEqual([
      [0.8, 2.5],
      [3.4, 5],
      [5.3, 8],
    ]);
  });

  it("puts words heard again over a gap in as a dispute, the indices of the rest moved along", () => {
    const got = four("a@1 W@2 b@6", "a@1 X@2 b@6", "a@1 Y@2 b@6", "a@1 Z@2 b@6");
    expect(got.disputes[0].words).toEqual([1]);
    const gap = { kind: "gap", from: 3, to: 5, readings: { gap: "do coke" }, chosen: "gap" };
    const more = insertDispute(got, said("do@1.2 coke@1.6").map((w) => ({ ...w, start: w.start + 2.5, end: w.end + 2.5 })), gap);
    expect(texts(more.words)).toBe("a Y do coke b");
    expect(more.disputes.map((d: { words: number[] }) => d.words)).toEqual([[1], [2, 3]]);
  });
});
