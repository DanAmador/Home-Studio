import { describe, expect, it } from "vitest";
import { onsetWords, voiceFrames, withOnsets } from "../src/compositions/onsets";

const RATE = 8000;
type Span = { start: number; end: number };

/** Seconds of quiet room (a faint hiss) with voice (a 150 Hz buzz and its overtones) and laugh bursts (pitched, 30 ms each) laid in. */
function sound(seconds: number, voice: [number, number][], bursts: number[] = []): Float32Array {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const x = new Float32Array(seconds * RATE);
  for (let i = 0; i < x.length; i++) x[i] = 0.001 * rand();
  const buzz = (from: number, to: number, f0: number, amp: number) => {
    for (let i = Math.round(from * RATE); i < Math.round(to * RATE); i++) for (let h = 1; h <= 8; h++) x[i]! += (amp / h) * Math.sin((2 * Math.PI * f0 * h * i) / RATE);
  };
  for (const [a, b] of voice) buzz(a, b, 150, 0.2);
  for (const t of bursts) buzz(t, t + 0.03, 260, 0.2);
  return x;
}

const w = (id: string, text: string, start: number, end: number) => ({ id, text, start, end });

describe("onsetWords (445)", () => {
  it("moves a line's first word, stretched back over the pause, to where the voice starts", () => {
    // "bringen." ends at 1.0; the transcript starts "What" there, but the voice starts at 1.6.
    const words = [w("w0", "bringen.", 0.4, 1.0), w("w1", "What", 1.0, 2.1), w("w2", "now", 2.2, 2.5)];
    const moved = onsetWords(words, voiceFrames(sound(3, [[0.4, 0.95], [1.6, 2.1], [2.2, 2.5]])));
    expect(moved.get("w1")!.start).toBeGreaterThanOrEqual(1.58);
    expect(moved.get("w1")!.start).toBeLessThanOrEqual(1.63);
    expect(moved.get("w1")!.end).toBe(2.1);
    expect(moved.has("w0")).toBe(false);
  });

  it("moves a line's first word heard late back to where the voice starts, never before the word before it (430)", () => {
    // Parakeet's times: "Ich" at 2.0, but the voice starts at 1.7.
    const words = [w("w0", "Okay.", 0.4, 1.0), w("w1", "Ich", 2.0, 2.3), w("w2", "war", 2.3, 2.6)];
    const moved = onsetWords(words, voiceFrames(sound(3, [[0.4, 0.95], [1.7, 2.6]])));
    expect(moved.get("w1")!.start).toBeGreaterThanOrEqual(1.68);
    expect(moved.get("w1")!.start).toBeLessThanOrEqual(1.73);
    // Looked for at most 0.35 s back: a voice 0.6 s before belongs to something else.
    const far = onsetWords([w("w0", "Okay.", 0.4, 0.8), w("w1", "Ich", 2.0, 2.3)], voiceFrames(sound(3, [[0.4, 0.8], [1.4, 2.3]])));
    expect(far.get("w1")?.start ?? 2.0).toBeGreaterThanOrEqual(1.64);
  });

  it("moves a run laid over the tail of the line before and the pause after it to where the voice comes back (430)", () => {
    // "Ausstrahlung." is said until 1.2 s, the transcript ends it at 0.9 and lays "Und ich" over 0.9–2.6; the voice comes back at 2.2.
    const words = [w("w0", "Ausstrahlung.", 0.3, 0.9), w("w1", "Und", 0.9, 1.75), w("w2", "ich", 1.75, 2.6)];
    const moved = onsetWords(words, voiceFrames(sound(3, [[0.3, 1.2], [2.2, 2.8]])));
    expect(moved.get("w1")!.start).toBeGreaterThanOrEqual(2.1);
    expect(moved.get("w1")!.start).toBeLessThanOrEqual(2.25);
  });

  it("leaves a sentence's next word that starts in running voice with no pause inside it", () => {
    const words = [w("w0", "Gut.", 0.3, 0.8), w("w1", "Ja", 0.8, 1.1), w("w2", "klar", 1.1, 1.5)];
    const moved = onsetWords(words, voiceFrames(sound(2, [[0.3, 1.5]])));
    expect(moved.has("w1")).toBe(false);
  });

  it("doesn't take a laugh's short bursts in the pause for the voice", () => {
    const words = [w("w0", "bringen.", 0.4, 1.0), w("w1", "What", 1.0, 2.1)];
    const moved = onsetWords(words, voiceFrames(sound(3, [[0.4, 0.95], [1.7, 2.1]], [1.1, 1.25, 1.4])));
    expect(moved.get("w1")!.start).toBeGreaterThanOrEqual(1.68);
    expect(moved.get("w1")!.start).toBeLessThanOrEqual(1.73);
  });

  it("leaves a word that starts when it's said, and one in running speech", () => {
    const words = [w("w0", "Das", 0.5, 0.8), w("w1", "ist", 0.8, 1.1), w("w2", "gut.", 1.1, 1.5), w("w3", "Ja", 1.8, 2.1)];
    const moved = onsetWords(words, voiceFrames(sound(3, [[0.5, 1.5], [1.8, 2.1]])));
    expect([...moved.keys()]).toEqual([]);
  });

  it("never starts a word later than 0.08 s before its end", () => {
    const words = [w("w0", "Hallo.", 0.2, 0.6), w("w1", "Na", 1.0, 1.3)];
    // The voice under "Na" starts at 1.27, 30 ms before it ends.
    const moved = onsetWords(words, voiceFrames(sound(2, [[0.2, 0.6], [1.27, 1.6]])));
    expect(moved.get("w1")?.start ?? 1.0).toBeLessThanOrEqual(1.22 + 1e-9);
  });

  it("finds the voice of a stretched run in the word it falls in, the words before sharing it by their letters", () => {
    // "What the fuck?" laid evenly over 1.0–3.2 s, said 2.5–3.2 s.
    const words = [w("w0", "bringen.", 0.4, 1.0), w("w1", "What", 1.0, 1.75), w("w2", "the", 1.75, 2.45), w("w3", "fuck?", 2.45, 3.2)];
    const moved = onsetWords(words, voiceFrames(sound(4, [[0.4, 0.95], [2.5, 3.2]])));
    const [a, b, c] = ["w1", "w2", "w3"].map((id) => moved.get(id)!) as [Span, Span, Span];
    expect(a.start).toBeGreaterThanOrEqual(2.48);
    expect(a.start).toBeLessThanOrEqual(2.53);
    expect(a.end).toBe(b.start);
    expect(b.end).toBe(c.start);
    expect(c.end).toBe(3.2);
    expect(b.end - b.start).toBeLessThan(a.end - a.start);
  });

  it("starts a word in no speaker's turn with the turn that begins in the next one", () => {
    const words = [w("w0", "auf.", 0.3, 1.0), w("w1", "Aber", 1.0, 1.5), w("w2", "was", 1.5, 2.2), w("w3", "denn", 2.2, 2.6)];
    const voice = sound(3, [[0.3, 0.95], [1.9, 2.6]], [1.1, 1.2, 1.3]);
    const moved = onsetWords(words, voiceFrames(voice), [{ start: 0.3, end: 0.95 }, { start: 1.88, end: 2.6 }]);
    expect(moved.get("w1")!.start).toBeGreaterThanOrEqual(1.88);
    expect(moved.get("w1")!.start).toBeLessThanOrEqual(1.93);
  });

  it("ends a sentence's last word where its voice stops, not in the quiet after it", () => {
    const words = [w("w0", "Problem.", 0.3, 1.6), w("w1", "Da", 2.0, 2.3)];
    const moved = onsetWords(words, voiceFrames(sound(3, [[0.3, 0.9], [2.0, 2.3]])));
    expect(moved.get("w0")!.start).toBe(0.3);
    expect(moved.get("w0")!.end).toBeGreaterThanOrEqual(0.9);
    expect(moved.get("w0")!.end).toBeLessThanOrEqual(1.0);
  });
});

describe("withOnsets", () => {
  const onsets = { version: 1, from: "x", madeAt: "", seconds: 0, words: { w1: { start: 11.6, end: 12.1, was: [11, 12.1] as [number, number] } } };
  it("lays a recording's onsets on a slice of it, by id, where the word is as it was", () => {
    const words = [w("w0", "a", 0.5, 1), w("w1", "b", 1, 2.1)];
    expect(withOnsets(words, onsets, 10)[1]).toMatchObject({ start: 1.6, end: 2.1 });
  });
  it("leaves a word the owner retimed, and one that changed since", () => {
    expect(withOnsets([{ ...w("w1", "b", 1, 2.1), retimed: true }], onsets, 10)[0]!.start).toBe(1);
    expect(withOnsets([w("w1", "b", 1.3, 2.1)], onsets, 10)[0]!.start).toBe(1.3);
  });
});
