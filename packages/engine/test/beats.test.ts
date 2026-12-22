import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyseBeats, barsOf, beatsOf } from "../src/compositions/beats";
import type { CompositionFolders } from "../src/compositions/record";

/**
 * A music file's beats (the Script's music moments): the bars and sections found from the beats' loudness,
 * and the analysis kept beside the file, once, while the file is as it was.
 */

// 64 beats half a second apart; every fourth, from the second, is the accent; from beat 32 on, twice as loud.
const grid = Array.from({ length: 64 }, (_, i) => ({ time: i * 0.5, strength: ((i % 4 === 1 ? 1 : 0.4) * (i >= 32 ? 2 : 1)) / 2 }));

describe("barsOf", () => {
  it("takes the downbeats from the phase whose beats are loudest, and a section where a bar jumps", () => {
    expect(barsOf(grid).downbeats.slice(0, 3)).toEqual([0.5, 2.5, 4.5]);
    expect(barsOf(grid).sections).toEqual([{ time: 16.5, change: "louder" }]);
  });

  it("finds a section where the music gets quieter, and none in fewer than eight bars", () => {
    const quiet = grid.map((b, i) => ({ ...b, strength: i < 32 ? b.strength * 2 : b.strength / 2 }));
    expect(barsOf(quiet).sections).toEqual([{ time: 16.5, change: "quieter" }]);
    expect(barsOf(grid.slice(0, 33)).sections).toEqual([]);
    expect(barsOf([])).toEqual({ downbeats: [], sections: [] });
  });
});

const ffmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/** An 8 s, 120 bpm click track: a 30 ms burst of a 1 kHz tone at every half second, as 16-bit mono WAV at 44.1 kHz. */
function clickTrack(): Buffer {
  const rate = 44100;
  const samples = new Int16Array(rate * 8);
  for (let beat = 0; beat < 16; beat++) {
    for (let i = 0; i < 660; i++) samples[Math.round(beat * 0.5 * rate) + i] = Math.round(Math.sin((2 * Math.PI * 1000 * i) / rate) * 28000 * (1 - i / 660));
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + samples.length * 2, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(samples.length * 2, 40);
  return Buffer.concat([header, Buffer.from(samples.buffer)]);
}

describe("analyseBeats", () => {
  let root: string;
  let heard: [string, string][];
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "beats-"));
    heard = [];
    await mkdir(path.join(root, "compositions/cut/audio"), { recursive: true });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const io = () => ({ ffmpeg: "ffmpeg", store: { path: (rel: string) => path.join(root, rel) }, rel: (name: string, file: string) => `compositions/${name}/${file}`, beatsChanged: (n: string, f: string) => heard.push([n, f]) }) as unknown as CompositionFolders;
  const cache = () => path.join(root, "compositions/cut/audio/click.wav.beats.json");

  it.skipIf(!ffmpeg)("finds a click track's beats, keeps them beside the file and reads them back without analysing again", async () => {
    await writeFile(path.join(root, "compositions/cut/audio/click.wav"), clickTrack());
    expect(await beatsOf(io(), "cut", "click.wav")).toBeNull();
    const made = await analyseBeats(io(), "cut", "click.wav");
    expect(made!.beats.length).toBeGreaterThanOrEqual(12);
    for (const b of made!.beats) expect(Math.abs(b.time / 0.5 - Math.round(b.time / 0.5)) * 0.5).toBeLessThan(0.06);
    expect(heard).toEqual([["cut", "click.wav"]]);
    const first = (await stat(cache())).mtimeMs;
    expect(await beatsOf(io(), "cut", "click.wav")).toEqual(made);
    await analyseBeats(io(), "cut", "click.wav");
    expect((await stat(cache())).mtimeMs).toBe(first);
    expect(heard).toHaveLength(1);
  });

  it.skipIf(!ffmpeg)("is stale once the file changes", async () => {
    const file = path.join(root, "compositions/cut/audio/click.wav");
    await writeFile(file, clickTrack());
    await analyseBeats(io(), "cut", "click.wav");
    await utimes(file, new Date(), new Date(Date.now() + 60_000));
    expect(await beatsOf(io(), "cut", "click.wav")).toBeNull();
  });

  it("answers null for a file that isn't there or can't be read, and doesn't try an unreadable one again", async () => {
    expect(await analyseBeats(io(), "cut", "nope.wav")).toBeNull();
    await writeFile(path.join(root, "compositions/cut/audio/bad.wav"), "not sound");
    expect(await analyseBeats(io(), "cut", "bad.wav")).toBeNull();
    expect(heard).toHaveLength(1);
    expect(await analyseBeats(io(), "cut", "bad.wav")).toBeNull();
    expect(heard).toHaveLength(1);
    expect(await readFile(path.join(root, "compositions/cut/audio/bad.wav"), "utf8")).toBe("not sound");
  });
});
