import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { planShots, whoSaidLines } from "../src/compositions/plan-shots";

/**
 * The owner's truth for who said what (two-new-shows 443): the stand-up test clip's who-said list, accepted on 2026-11-07 with no
 * corrections. Plan-shots reads a who-said list like it into the shots the owner saw: the partner's comments (Nathan) each get
 * their own shot, starting just before their first word, and the camera is back on the talker (Kira) after.
 */

interface Truth {
  people: Record<string, string>;
  seconds: number;
  lines: { at: number; who: string; words: string }[];
  shots: { from: number; to: number; who: string }[];
}
const truth = JSON.parse(readFileSync(path.join(import.meta.dirname, "who-said-truth", "standup-test-clip.json"), "utf8")) as Truth;

/** The list's lines as words: each line's words spread from its time to 0.3 s before the next line (the list keeps no word ends). */
function wordsOf(t: Truth) {
  return t.lines.flatMap((l, i) => {
    const end = (t.lines[i + 1]?.at ?? t.seconds) - 0.3;
    const texts = l.words.split(/\s+/);
    const step = (end - l.at) / texts.length;
    return texts.map((_, k) => ({ start: l.at + k * step, end: l.at + (k + 1) * step - 0.05, who: l.who }));
  });
}

const boxes = new Map([
  ["P1", { x: 0.15, y: 0.3, w: 0.1, h: 0.3 }],
  ["P2", { x: 0.75, y: 0.3, w: 0.1, h: 0.3 }],
]);

describe("the stand-up test clip's who-said list, the owner's truth (443)", () => {
  it("names only the two people on stage, Nathan on the left and Kira on the right, with Nathan's four lines", () => {
    expect(truth.people).toEqual({ P1: "Nathan", P2: "Kira" });
    expect(truth.lines.filter((l) => l.who === "P1").map((l) => l.at)).toEqual([5.3, 23.2, 39.8, 43.4]);
    expect(truth.lines.map((l) => l.at)).toEqual([...truth.lines.map((l) => l.at)].sort((a, b) => a - b));
  });

  it("plans the shots the owner accepted: one on Nathan for each of his comments, back on Kira after", () => {
    const shots = planShots(whoSaidLines(wordsOf(truth)), boxes, { from: 0, to: truth.seconds });
    expect(shots.map((s) => s.people.join("+"))).toEqual(truth.shots.map((s) => s.who));
    // Each of Nathan's shots starts within 0.1 s of the accepted one, 0.2 s before his first word.
    for (const [i, s] of shots.entries()) if (s.people[0] === "P1") expect(Math.abs(s.start - truth.shots[i]!.from)).toBeLessThan(0.1);
    // Every line is on screen on its speaker when its first word is said.
    for (const l of truth.lines) {
      const on = shots.find((s) => s.start <= l.at + 1e-9 && s.end > l.at);
      expect(on?.people, `${l.at} s "${l.words}"`).toContain(l.who);
    }
  });
});
