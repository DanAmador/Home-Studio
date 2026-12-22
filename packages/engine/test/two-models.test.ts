import { describe, expect, it } from "vitest";
import { alike, heardAgain, tokensOf, twoModels, vote } from "../src/compositions/two-models";

/** Two models' words lined up (comedy-pass 516): Whisper's kept with its times, the differences as disputes, Parakeet's words put in where Whisper heard none. */

/** Words said one after another from `at`, `step` seconds each. */
const said = (text: string, at = 0, step = 0.3) => text.split(" ").map((t, i) => ({ text: t, start: Math.round((at + i * step) * 1000) / 1000, end: Math.round((at + (i + 1) * step) * 1000) / 1000 }));
const texts = (ws: { text: string }[]) => ws.map((w) => w.text).join(" ");

describe("two models lined up", () => {
  it("keeps Whisper's words and times where both heard the same, with no dispute", () => {
    const whisper = said("So what advice would you give her?", 10);
    const out = twoModels(whisper, said("so what advice would you give her", 10.05));
    expect(out.words).toEqual(whisper);
    expect(out.disputes).toEqual([]);
  });

  it("makes a word heard two ways a split: Whisper's kept, both readings beside it", () => {
    const out = twoModels(said("I have a cocaine solution. Then", 0), said("I have a cocaine smoothie. Then", 0.02));
    expect(texts(out.words)).toBe("I have a cocaine solution. Then");
    expect(out.disputes).toEqual([{ kind: "split", from: 1.2, to: 1.52, kept: ["w4"], readings: { whisper: "solution.", parakeet: "smoothie." } }]);
  });

  it("puts Parakeet's words in where Whisper heard nothing for 0.6 s or more, as a gap, and none twice", () => {
    const whisper = [...said("comedians", 0), ...said("we'll carry our load", 3)];
    const parakeet = [...said("comedians", 0), ...said("on stage right now", 1), ...said("we'll carry our load", 3)];
    const out = twoModels(whisper, parakeet);
    expect(texts(out.words)).toBe("comedians on stage right now we'll carry our load");
    expect(out.words.map((w) => w.start)).toEqual([...out.words.map((w) => w.start)].sort((a, b) => a - b));
    // Whisper's word before the gap no longer runs over it.
    expect(out.words[0]!.end).toBeLessThanOrEqual(out.words[1]!.start);
    expect(out.disputes).toEqual([{ kind: "gap", from: 1, to: 2.2, kept: ["w1", "w2", "w3", "w4"], readings: { whisper: "", parakeet: "on stage right now" } }]);
    // One word of Parakeet's alone is no gap: it rings on over the pause after it.
    const lone = twoModels(said("comedians", 0), [...said("comedians", 0), { text: "So", start: 1, end: 2.7 }]);
    expect(texts(lone.words)).toBe("comedians");
    expect(lone.disputes).toEqual([]);
  });

  it("keeps Parakeet's words where Whisper dropped a phrase (3 words more or over), Whisper's reading beside them", () => {
    const out = twoModels([...said("I live", 0), ...said("yeah", 1), ...said("then", 4)], [...said("I live", 0), ...said("there only for the weekends", 1), ...said("then", 4)]);
    expect(texts(out.words)).toBe("I live there only for the weekends then");
    expect(out.disputes).toMatchObject([{ kind: "split", kept: ["w2", "w3", "w4", "w5", "w6"], readings: { whisper: "yeah", parakeet: "there only for the weekends" } }]);
    // Two words more is a mishearing, not a dropped phrase: Whisper's stay.
    const two = twoModels([...said("a", 0), ...said("cocaine solution", 1)], [...said("a", 0), ...said("cocaine is a solution", 1)]);
    expect(texts(two.words)).toBe("a cocaine solution");
  });

  it("never puts Parakeet's words in among Whisper's: where Whisper heard other words there, it is a split", () => {
    const out = twoModels(said("We'll very well, carry", 0, 0.5), said("We'll bury your carry", 0, 0.5));
    expect(texts(out.words)).toBe("We'll very well, carry");
    expect(out.disputes).toMatchObject([{ kind: "split", kept: ["w1", "w2"], readings: { whisper: "very well,", parakeet: "bury your" } }]);
  });

  it("is no dispute for filler, a word said twice, gonna for going to, a contraction, a number or a hyphen", () => {
    const pairs: [string, string][] = [
      ["So uh I think, like, it's good", "So I I think it's good"],
      ["I'm going to go", "I'm gonna go"],
      ["it is what it is", "it's what it's"],
      ["I do not know", "I don't know"],
      ["twenty five dollars", "25 dollars"],
      ["my co-workers", "my coworkers"],
      ["All right, then", "Alright, then"],
    ];
    for (const [w, p] of pairs) expect(twoModels(said(w), said(p)).disputes, `${w} / ${p}`).toEqual([]);
    expect(tokensOf("Don't")).toEqual(["do", "not"]);
    expect(tokensOf("1,200")).toEqual(["one", "thousand", "two", "hundred"]);
  });

  it("makes words only Whisper heard a split with nothing from Parakeet", () => {
    const out = twoModels(said("What advice would you give her? Do coke.", 0), said("What advice would you give her?", 0));
    expect(out.disputes).toEqual([{ kind: "split", from: 1.8, to: 2.4, kept: ["w6", "w7"], readings: { whisper: "Do coke.", parakeet: "" } }]);
  });

  it("matches the same word only near in time: the same text a sentence later is another word", () => {
    // Parakeet heard "Then" once, late; Whisper heard it early only.
    const out = twoModels([...said("Then", 0), ...said("we go", 5)], [...said("we go", 5), ...said("Then", 8)]);
    expect(out.disputes).toMatchObject([{ kind: "split", kept: ["w0"], readings: { whisper: "Then", parakeet: "" } }]);
    expect(texts(out.words)).toBe("Then we go");
  });
});

describe("stretches where Parakeet's words were kept, heard again by Whisper (comedy-pass 522)", () => {
  const whisper = [...said("comedians", 0), ...said("we'll carry our load", 3)];
  const parakeet = [...said("comedians", 0), ...said("on stage right now", 1), ...said("we'll carry our load", 3)];

  it("keeps Whisper's words where it heard words in a gap again: still a dispute, none kept twice, in time order", () => {
    const first = twoModels(whisper, parakeet);
    expect(first.parakeet).toEqual([0]);
    // Whisper's window ran from 0 s: "comedians" and "we'll" again in its padding, its own reading of the gap between.
    const again = [...said("comedians", 0.02), ...said("comedians on the stage right now", 0.9, 0.25).slice(1), ...said("we'll", 3.02)];
    const out = heardAgain(first, [again]);
    expect(out.took).toBe(1);
    expect(texts(out.words)).toBe("comedians on the stage right now we'll carry our load");
    expect(out.words.map((w) => w.start)).toEqual([...out.words.map((w) => w.start)].sort((a, b) => a - b));
    expect(out.words.every((w, i) => i === 0 || out.words[i - 1]!.end <= w.start)).toBe(true);
    expect(out.disputes).toEqual([{ kind: "split", from: 1, to: 2.4, kept: ["w1", "w2", "w3", "w4", "w5"], readings: { "whisper again": "on the stage right now", parakeet: "on stage right now" } }]);
    expect(out.parakeet).toEqual([]);
  });

  it("loses no word heard again in the pause between two gaps that follow straight on", () => {
    const first = twoModels([...said("so", 0), ...said("then", 9)], [...said("so", 0), ...said("one two three", 1), ...said("four five six", 5), ...said("then", 9)]);
    expect(first.disputes.map((d) => d.kind)).toEqual(["gap", "gap"]);
    // "yes" at 3.5 s is after the first gap's last word and before the second's first.
    const out = heardAgain(first, [[...said("one two three", 1), ...said("yes", 3.5), ...said("four five six", 5)]]);
    expect(out.took).toBe(2);
    expect(texts(out.words)).toBe("so one two three yes four five six then");
    expect(out.disputes.map((d) => d.readings["whisper again"])).toEqual(["one two three yes", "four five six"]);
  });

  it("leaves Parakeet's words where Whisper heard nothing there again", () => {
    const first = twoModels(whisper, parakeet);
    for (const again of [[], said("comedians", 0.02), said("uh", 1.5)]) {
      const out = heardAgain(first, [again]);
      expect(out.took).toBe(0);
      expect(out.words).toEqual(first.words);
      expect(out.disputes).toEqual(first.disputes);
    }
  });

  it("hears a split Whisper dropped again: its new words kept, Parakeet's and its first reading beside them", () => {
    const first = twoModels([...said("I live", 0), ...said("yeah", 1), ...said("then", 4)], [...said("I live", 0), ...said("there only for the weekends", 1), ...said("then", 4)]);
    expect(first.parakeet).toEqual([0]);
    const out = heardAgain(first, [said("there, only on the weekends", 0.95)]);
    expect(texts(out.words)).toBe("I live there, only on the weekends then");
    expect(out.disputes).toMatchObject([{ kind: "split", kept: ["w2", "w3", "w4", "w5", "w6"], readings: { "whisper again": "there, only on the weekends", parakeet: "there only for the weekends", whisper: "yeah" } }]);
    // Ids after the stretch follow the words: a later dispute keeps pointing at its own word.
    const later = twoModels([...said("I live", 0), ...said("yeah", 1), ...said("cocaine solution", 4)], [...said("I live", 0), ...said("there only for the weekends", 1), ...said("cocaine smoothie", 4)]);
    const moved = heardAgain(later, [said("there, only on weekends", 0.95)]);
    expect(moved.disputes[1]).toMatchObject({ kind: "split", readings: { whisper: "solution", parakeet: "smoothie" } });
    expect(moved.words[Number(moved.disputes[1]!.kept[0]!.slice(1))]!.text).toBe("solution");
  });
});

describe("a stretch heard again on three windows takes what most of them hear (comedy-pass 530)", () => {
  const whisper = [...said("comedians", 0), ...said("we'll carry our load", 3)];
  const parakeet = [...said("comedians", 0), ...said("I raised my kids", 1), ...said("we'll carry our load", 3)];

  it("agrees on the words, lowercase and without punctuation", () => {
    expect(vote([said("I respect it. Nice!", 1), said("I raised my kids.", 1), said("i respect it, nice", 1.1)])).toEqual({ at: 0, agree: 2 });
    expect(vote([said("one", 1), said("two", 1), said("three", 1)])).toBeNull();
    expect(vote([[], said("uh", 1), said("yes", 1)])).toEqual({ at: 0, agree: 2 });
  });

  it("agrees by closeness: a long stretch heard a word or a phrase apart agrees, a short line a word apart does not", () => {
    // the panel show 1779.6–1797.2 s, its three windows (530 follow-up): 0 of 3 by equal words, though all three heard the same speech.
    const RUN = [
      "I'm an American. I speak English and bad English. It's great. So, our lovely Gavina here has a problem. She's been here for six years and doesn't speak German. Yes. I'm going to give you advice. It's not going to be the advice you're looking for. I'm going to twist it a little bit. I think she learned Spanish.",
      "an American I speak English and bad English it's great so our lovely Gavina here has a problem she's been here for six years and doesn't speak German yes I'm gonna give you advice it's not gonna be the advice you're looking for I'm interested a little bit I think you should learn Spanish",
      "I'm an American. I speak English and bad English. It's great. So, our lovely Gavina here has a problem. She's been here for six years and doesn't speak German. Yes. I'm going to give you advice. It's not going to be the advice you're looking for. I'm going to twist it a little bit. I think you should learn Spanish.",
    ].map((t) => said(t, 1779.6, 0.25));
    const won = vote(RUN);
    expect(won).toEqual({ at: 2, agree: 3 });
    // "gonna" is "going to": only the words really heard differently count.
    expect(vote([said("I'm gonna go home", 1), said("we went", 1), said("I'm going to go home", 1)])).toEqual({ at: 0, agree: 2 });
    const words = (t: string) => t.split(" ").flatMap(tokensOf);
    const pair = (i: number, j: number) => alike(words(RUN[i]!.map((w) => w.text).join(" ")), words(RUN[j]!.map((w) => w.text).join(" ")));
    // 0.87, 0.96, 0.91: "I'm interested" for "I'm going to twist it" and "she learned" for "you should learn" are a few words in 68.
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]] as const) expect(pair(i, j)).toBeGreaterThan(0.85);
    expect(vote([said("I respect that. Nice.", 1), said("I raised my kids. Nice!", 1), said("i respect that nice", 1)])).toEqual({ at: 0, agree: 2 });
    expect(vote([said("I respect it.", 1), said("I raised my kids.", 1), said("I was thinking.", 1)])).toBeNull();
    // A short line one word apart is another reading.
    expect(vote([said("I respect it nice", 1), said("I respect it", 1), said("I raised it", 1)])).toBeNull();
    expect(vote([said("I have a cocaine solution", 1), said("I have a cocaine smoothie", 1), said("I have no solution", 1)])).toBeNull();
    expect(vote([said("so I have a cocaine solution here", 1), said("so I have a cocaine smoothie here", 1), said("no", 1)])).toEqual({ at: 0, agree: 2 });
  });

  it("takes a reading two of three windows agree on: the first agreeing window's words", () => {
    const first = twoModels(whisper, parakeet);
    const out = heardAgain(first, [said("I raised my kids.", 1), said("I respect it. Nice!", 1.05), said("i respect it, nice", 1.1)]);
    expect(out).toMatchObject({ took: 1, undecided: 0 });
    expect(texts(out.words)).toBe("comedians I respect it. Nice! we'll carry our load");
    expect(out.words[1]!.start).toBe(1.05);
    expect(out.disputes).toMatchObject([{ kind: "split", readings: { "whisper again": "I respect it. Nice!", parakeet: "I raised my kids" } }]);
  });

  it("keeps Parakeet's words and the dispute, with every window's reading, where all three differ", () => {
    const first = twoModels(whisper, parakeet);
    const out = heardAgain(first, [said("I raised my kids.", 1), said("I respect it.", 1), said("I was thinking.", 1)]);
    expect(out).toMatchObject({ took: 0, undecided: 1 });
    expect(out.words).toEqual(first.words);
    expect(out.parakeet).toEqual([0]);
    expect(out.disputes).toEqual([{ ...first.disputes[0]!, readings: { ...first.disputes[0]!.readings, "whisper again 1": "I raised my kids.", "whisper again 2": "I respect it.", "whisper again 3": "I was thinking." } }]);
  });

  it("keeps Parakeet's words, no dispute added to, where most windows heard nothing", () => {
    const first = twoModels(whisper, parakeet);
    const out = heardAgain(first, [[], said("I respect it", 1), said("uh", 1.2)]);
    expect(out).toMatchObject({ took: 0, undecided: 0 });
    expect(out.disputes).toEqual(first.disputes);
  });
});
