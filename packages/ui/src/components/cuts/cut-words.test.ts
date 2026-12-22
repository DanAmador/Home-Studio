import { describe, expect, it } from "vitest";
import {
  bringBack,
  CONTEXT_WORDS,
  cutText,
  joinGap,
  linesBySpeaker,
  marksOnCutText,
  moveEdge,
  nearerEdge,
  outIndexAt,
  playedAtTime,
  playedDuration,
  playedSeconds,
  skipOutTime,
  sourceTimeAtPlayed,
  splitAt,
  takeOut,
  type CutWord,
} from "./cut-words";

const makeWords = (count: number, whoFn?: (i: number) => string | undefined): CutWord[] =>
  Array.from({ length: count }, (_, i) => ({
    pin: `w${i}`,
    file: "audio/voice.m4a",
    text: `word${i}`,
    start: i * 1,
    end: i * 1 + 0.8,
    ...(whoFn?.(i) !== undefined ? { who: whoFn(i) } : {}),
  }));

describe("cutText", () => {
  const words = makeWords(30);

  it("extracts the cut words with up to 8 greyed context words on each side", () => {
    const text = cutText(words, { from: 12, to: 15.8 });
    expect(text.words).toHaveLength(CONTEXT_WORDS + 4 + CONTEXT_WORDS);
    expect(text.words[0]!.pin).toBe("w4");
    expect(text.words.at(-1)!.pin).toBe("w23");
    expect(text.from).toBe(8);
    expect(text.to).toBe(11);
    expect(text.words.slice(text.from, text.to + 1).map((w) => w.pin)).toEqual(["w12", "w13", "w14", "w15"]);
    expect(text.out).toEqual([]);
  });

  it("clips context at the start and end of the show's words", () => {
    const startCut = cutText(words, { from: 2, to: 3.8 });
    expect(startCut.from).toBe(2);
    expect(startCut.to).toBe(3);
    expect(startCut.words[0]!.pin).toBe("w0");

    const endCut = cutText(words, { from: 27, to: 29.8 });
    expect(endCut.words.at(-1)!.pin).toBe("w29");
    expect(endCut.to).toBe(endCut.words.length - 1);
  });

  it("maps range.out show seconds to inclusive word index pairs inside the cut", () => {
    const text = cutText(words, {
      from: 10,
      to: 17.8,
      fromPin: "w10",
      toPin: "w17",
      out: [
        { from: 12, to: 13.8 },
        { from: 15, to: 15.8 },
      ],
    });
    expect(text.from).toBe(8);
    expect(text.to).toBe(15);
    expect(text.out).toEqual([
      [10, 11],
      [13, 13],
    ]);
    expect(text.words[10]!.pin).toBe("w12");
    expect(text.words[11]!.pin).toBe("w13");
    expect(text.words[13]!.pin).toBe("w15");
  });

  it("handles empty word lists and cuts containing no words", () => {
    expect(cutText([], { from: 0, to: 5 })).toEqual({ words: [], from: 0, to: -1, out: [] });
    const silent = cutText(words, { from: 10.85, to: 10.95 });
    expect(silent.to).toBeLessThan(silent.from);
    expect(playedSeconds(silent)).toBe(0);
  });
});

describe("takeOut and bringBack", () => {
  const words = makeWords(20);

  it("takes out interior selections (either anchor/head direction) and merges overlaps", () => {
    const t0 = cutText(words, { from: 5, to: 14.8 }); // from=5 (w5), to=14 (w14)
    const t1 = takeOut(t0, { anchor: 8, head: 7 });
    expect(t1.out).toEqual([[7, 8]]);

    const t2 = takeOut(t1, { anchor: 8, head: 10 });
    expect(t2.out).toEqual([[7, 10]]);

    const t3 = takeOut(t2, { anchor: 12, head: 12 });
    expect(t3.out).toEqual([
      [7, 10],
      [12, 12],
    ]);
  });

  it("refuses selections touching the cut's first or last word", () => {
    const t0 = cutText(words, { from: 5, to: 14.8 });
    expect(takeOut(t0, { anchor: t0.from, head: t0.from + 1 })).toEqual(t0);
    expect(takeOut(t0, { anchor: t0.to - 1, head: t0.to })).toEqual(t0);
  });

  it("brings back the stretch containing a word index", () => {
    const t0 = cutText(words, { from: 5, to: 14.8 });
    const t1 = takeOut(takeOut(t0, { anchor: 7, head: 8 }), { anchor: 11, head: 12 });
    const b1 = bringBack(t1, 7);
    expect(b1.out).toEqual([[11, 12]]);
    expect(bringBack(b1, 9)).toEqual(b1); // word not taken out -> unchanged
    expect(bringBack(b1, 12).out).toEqual([]);
  });
});

describe("moveEdge and nearerEdge", () => {
  const words = makeWords(25);

  it("moves start or end to a word index, clamping bounds and pruning out stretches no longer strictly inside", () => {
    const t0 = takeOut(cutText(words, { from: 10, to: 15.8 }), { anchor: 9, head: 12 });
    // Expand start earlier into context
    const expanded = moveEdge(t0, "start", 5);
    expect(expanded.from).toBe(5);
    expect(expanded.to).toBe(13);
    expect(expanded.out).toEqual([[9, 12]]);

    // Trim start past the start of `out` -> prunes `out`
    const trimmed = moveEdge(t0, "start", 10);
    expect(trimmed.from).toBe(10);
    expect(trimmed.out).toEqual([]);

    // Clamps start <= to and end >= from
    expect(moveEdge(t0, "start", 99).from).toBe(t0.to);
    expect(moveEdge(t0, "end", 0).to).toBe(t0.from);
  });

  it("identifies the nearer edge for context words", () => {
    const t0 = cutText(words, { from: 10, to: 15.8 });
    expect(nearerEdge(t0, 2)).toBe("start");
    expect(nearerEdge(t0, t0.to + 3)).toBe("end");
  });
});

describe("splitAt and joinGap", () => {
  const words = makeWords(25);

  it("splits at an interior word and round-trips through joinGap", () => {
    const t0 = takeOut(takeOut(cutText(words, { from: 8, to: 16.8 }), { anchor: 9, head: 10 }), { anchor: 14, head: 14 });
    const res = splitAt(t0, 12);
    expect(res).not.toBeNull();
    const [left, right] = res!;
    expect(left.words.slice(left.from, left.to + 1).map((w) => w.pin)).toEqual(["w8", "w9", "w10", "w11"]);
    expect(left.out).toEqual([[9, 10]]);
    expect(right.words.slice(right.from, right.to + 1).map((w) => w.pin)).toEqual(["w12", "w13", "w14", "w15", "w16"]);
    expect(right.out).toEqual([[14, 14]]);

    const joined = joinGap(left, right);
    expect(joined.from).toBe(t0.from);
    expect(joined.to).toBe(t0.to);
    expect(joined.out).toEqual(t0.out);
  });

  it("splits around a taken-out stretch and puts the gap back into out on joinGap", () => {
    const t0 = takeOut(cutText(words, { from: 8, to: 14.8 }), { anchor: 10, head: 11 });
    const [left, right] = splitAt(t0, 10)!;
    expect(left.to).toBe(9);
    expect(right.from).toBe(12);
    expect(left.out).toEqual([]);
    expect(right.out).toEqual([]);

    const joined = joinGap(left, right);
    expect(joined.out).toEqual([[10, 11]]);
  });

  it("returns null when splitting at or outside cut boundaries", () => {
    const t0 = cutText(words, { from: 8, to: 10.8 });
    expect(splitAt(t0, t0.from)).toBeNull();
    expect(splitAt(t0, t0.to + 1)).toBeNull();
  });

  it("joins two separate CutTexts with a gap between them into out", () => {
    const left = cutText(words, { from: 2, to: 4.8 }); // w2..w4
    const right = cutText(words, { from: 8, to: 10.8 }); // w8..w10
    const joined = joinGap(left, right);
    expect(joined.words.slice(joined.from, joined.to + 1).map((w) => w.pin)).toEqual(["w2", "w3", "w4", "w5", "w6", "w7", "w8", "w9", "w10"]);
    expect(joined.out).toEqual([[joined.from + 3, joined.from + 5]]); // w5..w7
  });
});

describe("linesBySpeaker and playedSeconds", () => {
  it("splits words into lines on speaker changes", () => {
    const words = makeWords(5, (i) => (i < 2 ? "Alice" : i < 4 ? "Bob" : "Alice"));
    const t = cutText(words, { from: 0, to: 4.8 });
    const lines = linesBySpeaker(t);
    expect(lines.map((l) => [l.who, l.from, l.words.map((w) => w.pin)])).toEqual([
      ["Alice", 0, ["w0", "w1"]],
      ["Bob", 2, ["w2", "w3"]],
      ["Alice", 4, ["w4"]],
    ]);
  });

  it("computes playedSeconds subtracting out stretches", () => {
    const words = makeWords(15); // each word starts at i, ends at i+0.8
    const t0 = cutText(words, { from: 5, to: 9.8 }); // 5.0 .. 9.8 => 4.8s
    expect(playedSeconds(t0)).toBe(4.8);
    const t1 = takeOut(t0, { anchor: t0.from + 1, head: t0.from + 2 }); // w6..w7: 6.0 .. 7.8 => 1.8s
    expect(playedSeconds(t1)).toBe(3);
  });
});

describe("skipOutTime and player duration helpers", () => {
  const out = [
    { from: 12, to: 14 },
    { from: 14, to: 15 },
    { from: 17, to: 18 },
  ];

  it("skips t when inside [a, b) and leaves times outside untouched", () => {
    expect(skipOutTime(11.9, out)).toBe(11.9);
    expect(skipOutTime(12, out)).toBe(15);
    expect(skipOutTime(13.5, out)).toBe(15);
    expect(skipOutTime(15, out)).toBe(15);
    expect(skipOutTime(17.2, out)).toBe(18);
    expect(skipOutTime(18, out)).toBe(18);
  });

  it("computes playedDuration, playedAtTime and sourceTimeAtPlayed across out stretches", () => {
    expect(playedDuration(10, 20, out)).toBe(6);
    expect(playedAtTime(11, 10, 20, out)).toBe(1);
    expect(playedAtTime(16, 10, 20, out)).toBe(3);
    expect(playedAtTime(19, 10, 20, out)).toBe(5);
    expect(sourceTimeAtPlayed(0, 10, 20, out)).toBe(10);
    expect(sourceTimeAtPlayed(3, 10, 20, out)).toBe(16);
    expect(sourceTimeAtPlayed(5, 10, 20, out)).toBe(19);
  });
});

describe("marksOnCutText and outIndexAt", () => {
  it("attaches word marks and moment marks inside the cut", () => {
    const words = makeWords(12);
    const t = takeOut(cutText(words, { from: 4, to: 8.8 }), { anchor: 6, head: 6 }); // w4..w8, w6 out
    expect(outIndexAt(t, t.from)).toBe(-1);
    expect(outIndexAt(t, t.from + 2)).toBe(0);
    const res = marksOnCutText(t, [
      { name: "setup", at: 4, word: "w4" },
      { name: "laugh", at: 6.9 },
      { name: "tag", at: 9.5 },
    ]);
    expect(res.wordMarks.get(t.from)?.map((m) => m.name)).toEqual(["setup"]);
    expect(res.beforeWordMoments.get(t.from + 3)?.map((m) => m.name)).toEqual(["laugh"]);
    expect(res.tailMoments.map((m) => m.name)).toEqual(["tag"]);
  });
});
