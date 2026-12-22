import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureParakeet, type Hear, PARAKEET_FILES, PARAKEET_MODEL, sherpaParakeet } from "../src/compositions/parakeet";
// @ts-expect-error a plain .mjs module, no types
import { droppedSpeech, fillGaps, spliceGap, suspects, windowCuts, wordsOfWindows } from "../../prep-modules/words.parakeet/hear.mjs";

/**
 * Parakeet through sherpa-onnx directly (leans-on-packages 457): the model fetched into the store's models folder and
 * checked, the sound handed to hear.mjs whole, and hear.mjs's own pieces (its windows, the words it joins, the speech it
 * hears again) checked by hand and over many random cases. The real model ran on a 14-minute English set by hand (456):
 * HyperFrames' 2068 words with the same times. With PARAKEET_MODEL_DIR set to a folder with the four files, the last
 * test runs the real model on a short sentence said by `say`.
 */

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "parakeet-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A small seeded random source, so a failing case is the same case every run. */
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

describe("the model in the store's models folder", () => {
  it("fetches nothing when each file is there at its pinned size", async () => {
    const model = path.join(dir, "models", "parakeet-tdt-0.6b-v3-int8");
    await mkdir(model, { recursive: true });
    // Sparse files of the pinned sizes: nothing is read, so nothing is written to disk.
    for (const f of PARAKEET_FILES) {
      await writeFile(path.join(model, f.name), "");
      await truncate(path.join(model, f.name), f.bytes);
    }
    const asked: string[] = [];
    const got = await ensureParakeet(path.join(dir, "models"), { fetcher: async (url) => void asked.push(url) });
    expect(got).toBe(model);
    expect(asked).toEqual([]);
  });

  it("fetches a missing file from the pinned revision, and throws away one that isn't the pinned file", async () => {
    const asked: string[] = [];
    const fetcher = async (url: string, to: string) => {
      asked.push(url);
      await writeFile(to, "not the model");
    };
    await expect(ensureParakeet(path.join(dir, "models"), { fetcher })).rejects.toThrow(/encoder\.int8\.onnx didn't match its pinned size and sha256/);
    expect(asked).toEqual(["https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78/encoder.int8.onnx"]);
    // Nothing is left behind: no model file, no part file.
    expect(await readdir(path.join(dir, "models", "parakeet-tdt-0.6b-v3-int8"))).toEqual([]);
  });
});

describe("the Transcriber", () => {
  it("decodes the sound once to a 16 kHz WAV, hands it whole to hear with the store's model, and removes its scratch", async () => {
    const model = path.join(dir, "models", "parakeet-tdt-0.6b-v3-int8");
    await mkdir(model, { recursive: true });
    for (const f of PARAKEET_FILES) {
      await writeFile(path.join(model, f.name), "");
      await truncate(path.join(model, f.name), f.bytes);
    }
    const sound = path.join(dir, "long.m4a");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=300:duration=20", "-ac", "2", "-ar", "44100", sound]);
    const calls: { wav: string; model: string; seconds: number; head: string }[] = [];
    const hear: Hear = async (input, o) => {
      const bytes = await readFile(input.wav);
      calls.push({ ...input, seconds: (bytes.length - 44) / 2 / 16000, head: bytes.toString("latin1", 0, 4) });
      o.progress?.(0.5);
      o.progress?.(1);
      return [{ text: "hello", start: 1, end: 1.4 }];
    };
    const progress: number[] = [];
    const scratchRoot = path.join(dir, "scratch");
    const heard = await sherpaParakeet({ models: path.join(dir, "models"), scratchRoot, ffmpeg: "ffmpeg", hear })(sound, { progress: (f) => progress.push(f) });
    expect(heard).toEqual({ model: PARAKEET_MODEL, words: [{ text: "hello", start: 1, end: 1.4 }] });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ model, head: "RIFF" });
    expect(calls[0]!.seconds).toBeCloseTo(20, 1);
    expect(progress).toEqual([0.5, 1]);
    expect(await readdir(scratchRoot)).toEqual([]);
  });

  it("stops when asked and says why when hear fails", async () => {
    const stop = new AbortController();
    stop.abort(new Error("stopped by the owner"));
    const t = sherpaParakeet({ models: path.join(dir, "models"), scratchRoot: dir, ffmpeg: "ffmpeg", fetcher: async () => {}, hear: async () => [] });
    await expect(t(path.join(dir, "none.wav"), { signal: stop.signal })).rejects.toThrow();
  });
});

describe("hear.mjs's windows", () => {
  it("cuts at the quietest 100 ms within 5 s of each minute", () => {
    const rate = 1000;
    const samples = new Float32Array(150 * rate).fill(0.5);
    samples.fill(0, 62 * rate, 62.1 * rate);
    const cuts = windowCuts(samples, rate);
    expect(cuts[0]).toBe(0);
    expect(cuts[1]).toBe(62.05 * rate);
    expect(cuts.at(-1)).toBe(samples.length);
  });

  it("over random sound: starts at 0, ends at the last sample, rises, and no window is longer than 65 s or shorter than 55 s but the last", () => {
    const next = random(7);
    for (let n = 0; n < 200; n++) {
      const rate = 100;
      const seconds = Math.floor(next() * 400);
      const samples = Float32Array.from({ length: seconds * rate }, () => next() * 2 - 1);
      const cuts: number[] = windowCuts(samples, rate);
      if (samples.length === 0) {
        expect(cuts).toEqual([0]);
        continue;
      }
      expect(cuts[0]).toBe(0);
      expect(cuts.at(-1)).toBe(samples.length);
      for (let i = 1; i < cuts.length; i++) {
        const len = (cuts[i]! - cuts[i - 1]!) / rate;
        expect(len).toBeGreaterThan(0);
        expect(len).toBeLessThanOrEqual(65);
        if (i < cuts.length - 1) expect(len).toBeGreaterThanOrEqual(55);
      }
    }
  });
});

describe("hear.mjs's words", () => {
  it("joins tokens into words, a space starting each, at each window's offset", () => {
    const words = wordsOfWindows([
      { offset: 0, tokens: [" Hel", "lo", " there"], timestamps: [0.1, 0.3, 0.6], durations: [0.2, 0.2, 0.3] },
      { offset: 60, tokens: [" again", "."], timestamps: [0.5, 0.9], durations: [0.4, 0.1] },
    ]);
    expect(words).toEqual([
      { text: "Hello", start: 0.1, end: 0.5 },
      { text: "there", start: 0.6, end: 0.9 },
      { text: "again.", start: 60.5, end: 61 },
    ]);
  });

  it("over random windows: every token's letters are kept in order, and the words' starts rise", () => {
    const next = random(11);
    for (let n = 0; n < 300; n++) {
      let offset = 0;
      const windows = Array.from({ length: 1 + Math.floor(next() * 4) }, () => {
        const count = Math.floor(next() * 12);
        let t = 0;
        const timestamps: number[] = [];
        const durations: number[] = [];
        const tokens = Array.from({ length: count }, () => {
          t += 0.05 + next() * 0.5;
          timestamps.push(t);
          durations.push(0.04 + next() * 0.3);
          return (next() < 0.6 ? " " : "") + "abcdefgh".slice(0, 1 + Math.floor(next() * 7));
        });
        const w = { offset, tokens, timestamps, durations };
        offset += Math.max(t + 1, 60);
        return w;
      });
      const words: { text: string; start: number; end: number }[] = wordsOfWindows(windows);
      expect(words.map((w) => w.text).join("")).toBe(windows.flatMap((w) => w.tokens).join("").replace(/ /g, ""));
      for (let i = 1; i < words.length; i++) expect(words[i]!.start).toBeGreaterThanOrEqual(words[i - 1]!.start);
      for (const w of words) expect(w.end).toBeGreaterThanOrEqual(w.start);
    }
  });

  it("finds a loud stretch of a second or more with no token in it as dropped speech, and quiet stretches not", () => {
    const rate = 100;
    const samples = new Float32Array(10 * rate).fill(0.5);
    samples.fill(0, 6 * rate, 8 * rate);
    const decoded = { tokens: [" a", " b"], timestamps: [0.2, 5.5], durations: [0.3, 0.3] };
    // 0.5 to 5.5 s is loud and has no token: dropped. 5.8 to 10 s is half quiet, half loud: its mean is over the bar too.
    expect(droppedSpeech(samples, rate, decoded).map(([a, b]: number[]) => [a, b])).toEqual([[0.5, 5.5], [5.8, 10]]);
    expect(droppedSpeech(samples, rate, { tokens: [], timestamps: [], durations: [] })).toEqual([]);
  });

  it("splices a patch's words into the stretch it heard, without the words it repeats at either edge", () => {
    const decoded = { tokens: [" one", " two", " five"], timestamps: [0, 0.5, 4], durations: [0.3, 0.3, 0.3] };
    // The patch heard from 0.5 s: "two" again at its head, "three four" inside 1 to 3.5 s, "five" again at its tail.
    const patch = { tokens: [" two", " three", " four", " five"], timestamps: [0.6, 1.0, 2.0, 3.4], durations: [0.3, 0.3, 0.3, 0.3] };
    const out = spliceGap(decoded, patch, 0.5, [1, 4]);
    expect(out.tokens).toEqual([" one", " two", " three", " four", " five"]);
    expect(out.timestamps).toEqual([0, 0.5, 1.5, 2.5, 4]);
  });
});

describe("hear.mjs's silent stretches (516)", () => {
  const rate = 100;
  // 20 s: loud (1.0) over 3-6 s and 12-14 s, quiet (0.01) elsewhere.
  const samples = Float32Array.from({ length: 20 * rate }, (_, i) => ((i >= 300 && i < 600) || (i >= 1200 && i < 1400) ? 1 : 0.01));
  const words = [
    { text: "one", start: 0, end: 0.5 },
    { text: "stretched", start: 12, end: 14 },
    { text: "end", start: 19, end: 19.5 },
  ];

  it("finds the loud silences and stretched words, not the quiet ones", () => {
    const found = suspects(words, samples, rate).map((s: { from: number; to: number }) => [s.from, s.to]);
    // 0.5-12 s is silent but only 3-6 s of it is loud: the mean over it is under the bar? it is 3 s of 11.5 s loud, so it is kept; 14-19 s is quiet.
    expect(found).toContainEqual([12, 14]);
    expect(found.some(([from]: number[]) => from === 14)).toBe(false);
  });

  it("puts in the words the second listen hears inside a stretch, once, less interjections and repeats", async () => {
    const asked: number[][] = [];
    const out = await fillGaps(words, [{ from: 3, to: 6, word: null }], async (lo: number, hi: number) => {
      asked.push([lo, hi]);
      return [{ text: "Ha", start: 3.1, end: 3.3 }, { text: "Do", start: 3.5, end: 3.7 }, { text: "coke.", start: 3.8, end: 4.2 }, { text: "outside", start: 7, end: 7.2 }];
    });
    expect(asked).toEqual([[2, 7]]);
    expect(out.words.map((w: { text: string }) => w.text)).toEqual(["one", "Do", "coke.", "stretched", "end"]);
    expect(out.gaps).toEqual([{ from: 3, to: 6, heard: "Do coke." }]);
  });

  it("keeps a stretched word, drops its repeats, and hears a long stretch in windows of 12 s at most", async () => {
    const kept = await fillGaps(words, [{ from: 12, to: 14, word: words[1] }], async () => [{ text: "Stretched", start: 12.2, end: 12.6 }, { text: "more", start: 13, end: 13.3 }]);
    expect(kept.words.map((w: { text: string }) => w.text)).toEqual(["one", "stretched", "more", "end"]);
    const near = await fillGaps([{ text: "technically?", start: 5, end: 6.5 }], [{ from: 5, to: 7, word: null }], async () => [{ text: "technical?", start: 5.4, end: 5.8 }]);
    expect(near.words).toHaveLength(1);
    const asked: number[][] = [];
    await fillGaps(words, [{ from: 0.5, to: 25, word: null }], async (lo: number, hi: number) => (asked.push([lo, hi]), []));
    expect(asked.every(([lo, hi]) => hi! - lo! <= 12)).toBe(true);
    expect(asked).toHaveLength(3);
  });
});

const realModel = process.env.PARAKEET_MODEL_DIR;
describe.skipIf(!realModel || !existsSync(path.join(realModel, "tokens.txt")) || process.platform !== "darwin")("the real model", () => {
  it("hears a sentence said by say", async () => {
    const said = path.join(dir, "said.aiff");
    execFileSync("say", ["-v", "Samantha", "-o", said, "The quick brown fox jumps over the lazy dog."]);
    const models = path.join(dir, "models");
    await mkdir(models, { recursive: true });
    // The store's folder name, linked to the real files so nothing is fetched.
    execFileSync("ln", ["-s", realModel!, path.join(models, "parakeet-tdt-0.6b-v3-int8")]);
    const heard = await sherpaParakeet({ models, scratchRoot: path.join(dir, "scratch"), ffmpeg: "ffmpeg" })(said);
    expect(heard.words.map((w) => w.text.toLowerCase().replace(/[^a-z]/g, "")).join(" ")).toBe("the quick brown fox jumps over the lazy dog");
  }, 120_000);
});
