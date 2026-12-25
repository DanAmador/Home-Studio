import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import spokenDirections, { findSpokenDirections, type TimedWord } from "../src/workflows/nodes/spoken-directions";
import { type CallTool, type Inputs, type Ref } from "../src/workflows/nodes";
import { check, type Workflow } from "../src/workflows/run";
import { type BitsEngine, startBits } from "./bits-fixtures";
import { REC, TRANSCRIPT } from "./tracks-fixtures";

/**
 * Ticket 807: Spoken directions workflow step.
 * Finds each "Direction" spoken after a pause, captures everything up to the next long pause
 * with its time and following story sentence, and hands on the stretches to cut.
 */

/** Helper to lay out fluent words with natural 0.08s inter-word gaps starting at `at`. */
function phrase(startId: number, at: number, text: string, wordDur = 0.16, gap = 0.05): { words: TimedWord[]; nextId: number; end: number } {
  const parts = text.split(/\s+/).filter(Boolean);
  const words: TimedWord[] = [];
  let t = at;
  let id = startId;
  for (const p of parts) {
    const start = Math.round(t * 1000) / 1000;
    const end = Math.round((t + wordDur) * 1000) / 1000;
    words.push({ id: `w${id++}`, text: p, start, end });
    t = end + gap;
  }
  return { words, nextId: id, end: words.length > 0 ? words[words.length - 1]!.end : at };
}

/** Builds a made-up rant transcript with 3 real spoken directions and one mid-sentence "the direction of the game". */
function makeRantTranscript(): { words: TimedWord[]; storyWordIds: Set<string>; directionWordIds: Set<string> } {
  const words: TimedWord[] = [];
  const storyWordIds = new Set<string>();
  const directionWordIds = new Set<string>();

  const add = (at: number, text: string, kind: "story" | "direction"): number => {
    const p = phrase(words.length, at, text);
    for (const w of p.words) {
      words.push(w);
      (kind === "story" ? storyWordIds : directionWordIds).add(w.id);
    }
    return p.end;
  };

  // Opening story sentence containing "the direction of the game" mid-sentence (fluent speech, no pause before "direction").
  let t = add(0.5, "Today we changed the direction of the game completely.", "story");

  // Direction 1 (0.7s pause before, 1.1s long pause after).
  t = add(t + 0.7, "Direction, push into the boss arena.", "direction");

  // Story sentence following Direction 1.
  t = add(t + 1.1, "The old arena felt way too cramped.", "story");
  t = add(t + 0.25, "Players kept getting stuck on the pillars.", "story");

  // Direction 2 (0.6s pause before, 0.9s long pause after).
  t = add(t + 0.6, "Direction cut to full screen gameplay", "direction");

  // Story sentence following Direction 2.
  t = add(t + 0.9, "Look how much cleaner the dodge roll feels now!", "story");

  // Direction 3 (0.8s pause before, 1.2s long pause after).
  t = add(t + 0.8, "direction: pull back to the dark world", "direction");

  // Story sentence following Direction 3.
  add(t + 1.2, "Next week we are tackling the sound effects.", "story");

  return { words, storyWordIds, directionWordIds };
}

describe("findSpokenDirections", () => {
  it("extracts three directions from a made-up transcript with their times and the sentence after each", () => {
    const { words } = makeRantTranscript();
    const { directions } = findSpokenDirections(words);

    expect(directions).toHaveLength(3);

    expect(directions[0]).toMatchObject({
      index: 1,
      words: "push into the boss arena.",
      followingSentence: "The old arena felt way too cramped.",
    });
    expect(directions[0]!.at).toBe(words.find((w) => w.text === "Direction,")!.start);
    expect(directions[0]!.start).toBe(directions[0]!.at);
    expect(directions[0]!.end).toBe(words.find((w) => w.text === "arena.")!.end);
    expect(directions[0]!.followingSpan).toEqual({
      from: words.find((w) => w.text === "The")!.start,
      to: words.find((w) => w.text === "cramped.")!.end,
    });

    expect(directions[1]).toMatchObject({
      index: 2,
      words: "cut to full screen gameplay",
      followingSentence: "Look how much cleaner the dodge roll feels now!",
    });
    expect(directions[1]!.at).toBe(words.find((w) => w.text === "Direction")!.start);

    expect(directions[2]).toMatchObject({
      index: 3,
      words: "pull back to the dark world",
      followingSentence: "Next week we are tackling the sound effects.",
    });
    expect(directions[2]!.at).toBe(words.find((w) => w.text === "direction:")!.start);
  });

  it('does not treat "the direction of the game" in the middle of a sentence as a spoken direction', () => {
    const { words } = makeRantTranscript();
    const { directions, cuts } = findSpokenDirections(words);

    // None of the directions or cuts may include the mid-sentence "direction" word.
    const midSentenceDirection = words.find((w) => w.text === "direction")!;
    expect(midSentenceDirection).toBeDefined();

    for (const d of directions) {
      expect(d.wordIds).not.toContain(midSentenceDirection.id);
      expect(d.words).not.toContain("of the game");
    }
    for (const c of cuts) {
      expect(c.wordIds).not.toContain(midSentenceDirection.id);
      expect(midSentenceDirection.end <= c.from || midSentenceDirection.start >= c.to).toBe(true);
    }

    // Also test a transcript whose only occurrence of "direction" is mid-sentence.
    const onlyStory = phrase(0, 1.0, "I really love the direction of the game right now.").words;
    const result = findSpokenDirections(onlyStory);
    expect(result.directions).toEqual([]);
    expect(result.cuts).toEqual([]);
  });

  it("produces cut stretches that hold the cue word, the direction and its pauses, and no word of the story", () => {
    const { words, storyWordIds, directionWordIds } = makeRantTranscript();
    const { directions, cuts } = findSpokenDirections(words);

    expect(cuts).toHaveLength(3);

    // Every direction word (including "Direction" itself) must lie strictly inside its cut stretch.
    for (const dirWord of words.filter((w) => directionWordIds.has(w.id))) {
      const covering = cuts.find((c) => c.from <= dirWord.start && dirWord.end <= c.to);
      expect(covering, `direction word "${dirWord.text}" (${dirWord.id}) must be covered by a cut`).toBeDefined();
    }

    // Each cut must include both the pause before "Direction" and the pause after the direction.
    for (let i = 0; i < directions.length; i++) {
      const d = directions[i]!;
      const c = cuts[i]!;
      const firstIdx = words.findIndex((w) => w.id === d.wordIds[0]);
      const lastIdx = words.findIndex((w) => w.id === d.wordIds[d.wordIds.length - 1]);
      const prevStory = words[firstIdx - 1]!;
      const nextStory = words[lastIdx + 1]!;

      // Pause before: from prevStory.end to cue.start
      expect(c.from).toBe(prevStory.end);
      expect(c.from).toBeLessThan(d.start);
      // Pause after: from direction.end to nextStory.start
      expect(c.to).toBe(nextStory.start);
      expect(c.to).toBeGreaterThan(d.end);
    }

    // No story word may overlap any cut stretch.
    for (const storyWord of words.filter((w) => storyWordIds.has(w.id))) {
      for (const c of cuts) {
        const overlaps = storyWord.start < c.to && storyWord.end > c.from;
        expect(overlaps, `story word "${storyWord.text}" (${storyWord.start}-${storyWord.end}) must not overlap cut (${c.from}-${c.to})`).toBe(false);
      }
    }
  });

  it("handles a direction at the start, at the end, back-to-back directions, and an aborted cue", () => {
    const words: TimedWord[] = [];
    const push = (at: number, text: string) => {
      const p = phrase(words.length, at, text);
      words.push(...p.words);
      return p.end;
    };

    // Direction at index 0 (very start of recording).
    let t = push(0.4, "Direction, wide establishing shot.");
    // Back-to-back second direction after a 1.0s pause.
    t = push(t + 1.0, "Direction, pan in the other direction slowly.");
    // Story sentence after both back-to-back directions.
    t = push(t + 1.1, "Welcome back to the devlog.");
    // Aborted bare "Direction" followed immediately by a long pause (no instruction words).
    t = push(t + 0.7, "Direction");
    t = push(t + 1.2, "Anyway here is the level editor.");
    // Direction at the very end of the recording.
    t = push(t + 0.8, "Direction, fade to black.");

    const { directions, cuts } = findSpokenDirections(words, { duration: t + 1.5 });

    expect(directions).toHaveLength(3);
    expect(directions[0]!.words).toBe("wide establishing shot.");
    expect(directions[0]!.followingSentence).toBe("Welcome back to the devlog.");
    expect(directions[1]!.words).toBe("pan in the other direction slowly.");
    expect(directions[1]!.followingSentence).toBe("Welcome back to the devlog.");
    expect(directions[2]!.words).toBe("fade to black.");
    expect(directions[2]!.followingSentence).toBe("");

    // First two back-to-back directions merge into one cut stretch starting at 0; last extends to duration.
    expect(cuts).toHaveLength(2);
    expect(cuts[0]!.from).toBe(0);
    expect(cuts[0]!.directionIndices).toEqual([1, 2]);
    expect(cuts[1]!.to).toBe(Math.round((t + 1.5) * 1000) / 1000);
    expect(cuts[1]!.directionIndices).toEqual([3]);
  });
});

describe("spoken-directions workflow step", () => {
  let b: BitsEngine;

  beforeAll(async () => {
    b = await startBits();
    // Write a real rant transcript (with 3 directions + mid-sentence "the direction of the game")
    // into the library recording's transcript sidecar so voice_words produces real VoiceWordsAnswer data.
    const { words } = makeRantTranscript();
    const metaDir = path.join(b.store, "library", "devlog", ".meta");
    await writeFile(
      path.join(metaDir, "set.mp4.transcript.json"),
      JSON.stringify({
        ...TRANSCRIPT,
        words: words.map((w) => ({ ...w, confidence: 0.99 })),
      }),
    );
  });

  afterAll(() => b.close());

  const call: CallTool = async (name, args) => {
    const tool = b.engine.operations.tools(true).find((t) => t.name === name)!;
    const { status, body } = await tool.call(args, "localhost:80");
    if (status >= 300) throw new Error(`${name} ${status}: ${JSON.stringify(body)}`);
    return body;
  };

  it("checks cleanly wired after the Words step or directly on a composition", () => {
    const viaWords: Workflow = {
      id: "devlog-directions-via-words",
      name: "Devlog directions via words",
      inputs: { composition: "composition" },
      nodes: [
        { id: "w", node: "words", from: { composition: "composition" } },
        { id: "d", node: "spoken-directions", from: { words: "w.words" } },
      ],
    };
    expect(check(viaWords, BUILTINS).problems).toEqual([]);

    const direct: Workflow = {
      id: "devlog-directions-direct",
      name: "Devlog directions direct",
      inputs: { composition: "composition" },
      nodes: [{ id: "d", node: "spoken-directions", from: { composition: "composition" } }],
    };
    expect(check(direct, BUILTINS).problems).toEqual([]);
  });

  it("reads real output produced by the Words step and by voice_words on a real composition", async () => {
    // Wrap the prepped recording into a real composition so voice_words reads its words.json sidecar.
    await call("create_composition", { name: "rant-comp", shots: [], width: 160, height: 90 });
    await call("add_recording", { name: "rant-comp", recording: REC });

    const compRef: Ref = { kind: "composition", id: "rant-comp" };
    const ctx = { call, ask: null, file: async () => "" };

    // 1. Run the real Words node to produce real `words` Refs, then feed them into spoken-directions.
    const wordsNode = BUILTINS.find((n) => n.id === "words")!;
    const wordsInputs: Inputs = { composition: compRef };
    await wordsNode.before!(wordsInputs, { heard: false }, call);
    const wordsOut = await wordsNode.outputs(null, wordsInputs, call);

    const fromWords = await spokenDirections.run!({ words: wordsOut.words! }, {}, ctx);
    const dirsFromWords = fromWords.directions as Ref[];
    const cutsFromWords = fromWords.cuts as Ref[];

    expect(dirsFromWords).toHaveLength(3);
    expect(dirsFromWords.map((r) => r.data!.words)).toEqual([
      "push into the boss arena.",
      "cut to full screen gameplay",
      "pull back to the dark world",
    ]);
    expect(dirsFromWords.map((r) => r.data!.followingSentence)).toEqual([
      "The old arena felt way too cramped.",
      "Look how much cleaner the dodge roll feels now!",
      "Next week we are tackling the sound effects.",
    ]);
    expect(cutsFromWords).toHaveLength(3);
    expect(cutsFromWords.every((c) => c.kind === "bit" && typeof c.data!.from === "number" && typeof c.data!.to === "number" && (c.data!.to as number) > (c.data!.from as number))).toBe(true);

    // 2. Run spoken-directions directly on the composition (calling voice_words itself).
    const fromComp = await spokenDirections.run!({ composition: compRef }, {}, ctx);
    expect((fromComp.directions as Ref[]).map((r) => ({ at: r.data!.at, words: r.data!.words, followingSentence: r.data!.followingSentence }))).toEqual(
      dirsFromWords.map((r) => ({ at: r.data!.at, words: r.data!.words, followingSentence: r.data!.followingSentence })),
    );
    expect((fromComp.cuts as Ref[]).map((r) => ({ from: r.data!.from, to: r.data!.to }))).toEqual(
      cutsFromWords.map((r) => ({ from: r.data!.from, to: r.data!.to })),
    );
  });
});
