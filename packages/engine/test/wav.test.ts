import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isPlainWav, wavBytes, wavFormat, wavSamples } from "../../prep-modules/wav.mjs";
import { sound } from "../src/media";

/** The one WAV reader and writer (leans-on-packages 451, step 7), and the media module reading a plain WAV without ffmpeg. */

const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "wav-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("the WAV reader and writer", () => {
  it("over random sound: what is written reads back within two steps of 16-bit (written at 32767 a unit, read at 32768, as before), and a stretch reads as that slice", () => {
    const next = random(3);
    for (let n = 0; n < 200; n++) {
      const rate = [8000, 16000, 44100][n % 3]!;
      const samples = Float32Array.from({ length: Math.floor(next() * 5000) }, () => next() * 2.4 - 1.2);
      const bytes = wavBytes(samples, rate);
      const back = wavSamples(bytes, rate);
      expect(back.length).toBe(samples.length);
      for (let i = 0; i < samples.length; i++) expect(Math.abs(back[i]! - Math.max(-1, Math.min(1, samples[i]!)))).toBeLessThanOrEqual(2 / 32767);
      const from = (next() * samples.length) / rate;
      const length = (next() * samples.length) / rate;
      const part = wavSamples(bytes, rate, from, length);
      const first = Math.min(samples.length, Math.round(from * rate));
      expect(Array.from(part)).toEqual(Array.from(back.subarray(first, Math.min(samples.length, first + Math.round(length * rate)))));
    }
  });

  it("reads a streamed WAV that says 0 for its length to the end, and refuses other kinds", () => {
    const bytes = wavBytes(Float32Array.from([0.5, -0.5, 0.25]), 16000);
    bytes.writeUInt32LE(0, 40);
    expect(wavSamples(bytes, 16000).length).toBe(3);
    expect(wavFormat(Buffer.from("not a wav at all"))).toBeNull();
    expect(() => wavSamples(bytes, 8000)).toThrow(/8 kHz mono 16-bit/);
    const stereo = Buffer.from(bytes);
    stereo.writeUInt16LE(2, 22);
    expect(isPlainWav(wavFormat(stereo), 16000)).toBe(false);
  });
});

describe("sound from a plain WAV", () => {
  it("gives the same samples ffmpeg's decode gives, whole and for a stretch", async () => {
    const wav = path.join(dir, "speech.wav");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=3:a=0.3:seed=7", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);
    // The same file under another extension goes through ffmpeg.
    const other = path.join(dir, "speech.raw-wav");
    await writeFile(other, await import("node:fs/promises").then((f) => f.readFile(wav)));
    for (const [from, length] of [[0, undefined], [0.5, 1.25]] as const) {
      const direct = await sound("ffmpeg", wav, 16000, from, length);
      const viaFfmpeg = await sound("ffmpeg", other, 16000, from, length);
      expect(Math.abs(direct.length - viaFfmpeg.length)).toBeLessThanOrEqual(1);
      let worst = 0;
      for (let i = 0; i < Math.min(direct.length, viaFfmpeg.length); i++) worst = Math.max(worst, Math.abs(direct[i]! - viaFfmpeg[i]!));
      expect(worst).toBeLessThan(1e-4);
    }
  });
});
