import { describe, expect, it } from "vitest";
import { blocksOf } from "./transcript-panel";

const word = (i: number, gap = 0.1) => ({ word: `c:w${i}`, start: i * 0.5 + gap, end: i * 0.5 + gap + 0.3 });

describe("blocksOf", () => {
  it("is one block for a few words", () => {
    const words = Array.from({ length: 10 }, (_, i) => word(i));
    expect(blocksOf(words)).toEqual([{ key: "c:w0", from: 0, to: 10 }]);
  });

  it("ends a block at a paragraph gap once it has a dozen words", () => {
    const words = [...Array.from({ length: 20 }, (_, i) => word(i)), ...Array.from({ length: 5 }, (_, i) => ({ word: `c:w${20 + i}`, start: 100 + i, end: 100.3 + i }))];
    const blocks = blocksOf(words);
    expect(blocks.map((b) => [b.from, b.to])).toEqual([
      [0, 20],
      [20, 25],
    ]);
  });

  it("cuts a long run with no gap at 60 words, and covers every word once", () => {
    const words = Array.from({ length: 150 }, (_, i) => word(i));
    const blocks = blocksOf(words);
    expect(blocks.map((b) => b.to - b.from)).toEqual([60, 60, 30]);
    expect(blocks[0]!.from).toBe(0);
    expect(blocks.at(-1)!.to).toBe(150);
  });

  it("is none for no words", () => {
    expect(blocksOf([])).toEqual([]);
  });
});
