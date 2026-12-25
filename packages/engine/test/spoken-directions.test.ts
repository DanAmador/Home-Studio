import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { onsetWords, voiceFrames } from "../src/compositions/onsets";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import spokenDirections, { findSpokenDirections, type TimedWord } from "../src/workflows/nodes/spoken-directions";
import { type CallTool, type Inputs, type Ref } from "../src/workflows/nodes";
import { check, type Workflow } from "../src/workflows/run";
import { type BitsEngine, startBits } from "./bits-fixtures";
import { heads, REC, TRANSCRIPT } from "./tracks-fixtures";

/**
 * Ticket 807: Spoken directions workflow step.
 * Finds each "Direction" spoken after a pause, captures everything up to the next long pause
 * with its time and following story sentence, and hands on the stretches to cut.
 */

const RATE = 8000;

/** Quiet room hiss with pitched 150 Hz voice buzzes during each [from, to] interval (same model as onsets.test.ts). */
function synthVoice(seconds: number, voice: [number, number][]): Float32Array {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const x = new Float32Array(seconds * RATE);
  for (let i = 0; i < x.length; i++) x[i] = 0.001 * rand();
  for (const [a, b] of voice) {
    for (let i = Math.round(a * RATE); i < Math.round(b * RATE); i++) {
      for (let h = 1; h <= 8; h++) x[i]! += (0.2 / h) * Math.sin((2 * Math.PI * 150 * h * i) / RATE);
    }
  }
  return x;
}

/** Stretched real-style transcript: "Direction," stretched over the pause before it, and the direction's last word stretched over the pause after it. */
function makeStretchedTranscript(): { words: TimedWord[]; voice: [number, number][]; seconds: number } {
  const words: TimedWord[] = [
    { id: "s0", text: "Today", start: 0.2, end: 0.45 },
    { id: "s1", text: "ended", start: 0.45, end: 0.7 },
    { id: "s2", text: "completely.", start: 0.7, end: 1.0 },
    // Transcriber stretched "Direction," across the 1.6s pause (1.0 -> 2.6) before the voice starts at 2.6.
    { id: "s3", text: "Direction,", start: 1.0, end: 3.2 },
    { id: "s4", text: "push", start: 3.2, end: 3.5 },
    { id: "s5", text: "into", start: 3.5, end: 3.8 },
    // Transcriber stretched "arena." across the 1.7s pause (4.2 -> 5.9) after the voice stops at 4.2.
    { id: "s6", text: "arena.", start: 3.8, end: 5.9 },
    // Following story sentence starts right where stretched "arena." ended.
    { id: "s7", text: "The", start: 5.9, end: 6.1 },
    { id: "s8", text: "old", start: 6.1, end: 6.3 },
    { id: "s9", text: "arena", start: 6.3, end: 6.6 },
    { id: "s10", text: "felt", start: 6.6, end: 6.8 },
    { id: "s11", text: "cramped.", start: 6.8, end: 7.2 },
  ];
  const voice: [number, number][] = [
    [0.2, 0.95],
    [2.6, 4.2],
    [5.9, 7.2],
  ];
  return { words, voice, seconds: 8 };
}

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

    // Direction at index 0 (very start of recording, after a 0.6s pause from 0).
    let t = push(0.6, "Direction, wide establishing shot.");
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

  it("bounds scene-start cuts to sc.from and rejects a scene opening mid-sentence on 'direction of the game'", () => {
    // Scene 2 of a recording (100..110s) opening on a direction after a pause from 100.0 to 100.8.
    const scene2Words: TimedWord[] = [];
    let t = phrase(0, 100.8, "Direction, push into the arena.").end;
    scene2Words.push(...phrase(0, 100.8, "Direction, push into the arena.").words);
    scene2Words.push(...phrase(scene2Words.length, t + 1.0, "Here is the boss fight.").words);

    const { directions, cuts } = findSpokenDirections(scene2Words, { from: 100, duration: 110 });
    expect(directions).toHaveLength(1);
    expect(cuts).toHaveLength(1);
    // Cut must start at the scene's start (100), never at second 0 of the recording.
    expect(cuts[0]!.from).toBe(100);
    expect(cuts[0]!.to).toBe(scene2Words.find((w) => w.text === "Here")!.start);

    // A scene opening immediately on "direction of the game changed." (no pause before it) is not a direction.
    const midSentenceOpen = phrase(0, 100.0, "direction of the game changed.").words;
    const openAt100 = findSpokenDirections(midSentenceOpen, { from: 100, duration: 110 });
    expect(openAt100.directions).toEqual([]);
    expect(openAt100.cuts).toEqual([]);

    const openAt0 = findSpokenDirections(phrase(0, 0.0, "direction of the game changed.").words, { from: 0, duration: 10 });
    expect(openAt0.directions).toEqual([]);
    expect(openAt0.cuts).toEqual([]);
  });

  it("finds a stretched 'Direction,' and stops at a stretched last word once heard onsets are applied", () => {
    const { words, voice, seconds } = makeStretchedTranscript();

    // Raw transcriber timings hide both pauses, so raw words miss the stretched direction.
    expect(findSpokenDirections(words).directions).toEqual([]);

    // Real onsetWords undoes both stretches from the audio, exposing the real pauses.
    const moved = onsetWords(words, voiceFrames(synthVoice(seconds, voice)));
    const heardWords = words.map((w) => {
      const m = moved.get(w.id);
      return m ? { ...w, start: m.start, end: m.end } : w;
    });

    const { directions, cuts } = findSpokenDirections(heardWords);
    expect(directions).toHaveLength(1);
    expect(directions[0]!.words).toBe("push into arena.");
    expect(directions[0]!.followingSentence).toBe("The old arena felt cramped.");
    expect(cuts).toHaveLength(1);
    // Cut covers cue + direction + pauses, and touches neither "completely." nor "The".
    const prevStory = heardWords.find((w) => w.text === "completely.")!;
    const nextStory = heardWords.find((w) => w.text === "The")!;
    expect(cuts[0]!.from).toBe(prevStory.end);
    expect(cuts[0]!.to).toBe(nextStory.start);
    expect(cuts[0]!.wordIds).toEqual(["s3", "s4", "s5", "s6"]);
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

    // 1. Run the real Words node with heard: true to produce real `words` Refs, then feed them into spoken-directions.
    const wordsNode = BUILTINS.find((n) => n.id === "words")!;
    const wordsInputs: Inputs = { composition: compRef };
    await wordsNode.before!(wordsInputs, { heard: true }, call);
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

    // 2. Run spoken-directions directly on the composition (calling voice_words with heard: true by default).
    const fromComp = await spokenDirections.run!({ composition: compRef }, {}, ctx);
    expect((fromComp.directions as Ref[]).map((r) => ({ at: r.data!.at, words: r.data!.words, followingSentence: r.data!.followingSentence }))).toEqual(
      dirsFromWords.map((r) => ({ at: r.data!.at, words: r.data!.words, followingSentence: r.data!.followingSentence })),
    );
    expect((fromComp.cuts as Ref[]).map((r) => ({ from: r.data!.from, to: r.data!.to }))).toEqual(
      cutsFromWords.map((r) => ({ from: r.data!.from, to: r.data!.to })),
    );

    // 3. Words wired in with heard: false are refused by default, allowed when heard: false is set, or re-read when composition is also wired.
    const rawInputs: Inputs = { composition: compRef };
    await wordsNode.before!(rawInputs, { heard: false }, call);
    const rawWordsOut = await wordsNode.outputs(null, rawInputs, call);

    await expect(spokenDirections.run!({ words: rawWordsOut.words! }, {}, ctx)).rejects.toThrow(/heard/i);
    const optedOut = await spokenDirections.run!({ words: rawWordsOut.words! }, { heard: false }, ctx);
    expect(optedOut.directions as Ref[]).toHaveLength(3);
    const reread = await spokenDirections.run!({ words: rawWordsOut.words!, composition: compRef }, {}, ctx);
    expect(reread.directions as Ref[]).toHaveLength(3);
  });

  it("reads heard times by default on a real recording with stretched 'Direction,' and stretched last word", async () => {
    const { words, voice, seconds } = makeStretchedTranscript();
    const samples = synthVoice(seconds, voice);
    const dir = await mkdtemp(path.join(tmpdir(), "homestudio-stretched-"));
    const pcmPath = path.join(dir, "voice.f32");
    const mp4Path = path.join(dir, "stretched.mp4");
    await writeFile(pcmPath, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", `testsrc=size=160x90:rate=30:duration=${seconds}`,
      "-f", "f32le", "-ar", String(RATE), "-ac", "1", "-i", pcmPath,
      "-pix_fmt", "yuv420p", "-shortest", mp4Path,
    ]);

    const dropped = await b.call("POST", "/api/library/recordings?folder=devlog&name=stretched.mp4", await readFile(mp4Path));
    expect(dropped.statusCode).toBe(201);
    for (let i = 0; ; i++) {
      const r = (await b.call("GET", "/api/library/recordings/devlog/stretched.mp4")).json() as { transcript: { state: string } };
      const jobs = (await b.call("GET", "/api/jobs")).json() as { lanes: { preps: unknown[] } };
      if (r.transcript.state === "done" && jobs.lanes.preps.length === 0) break;
      if (i > 400) throw new Error("stretched.mp4 never finished arrival prep");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    const metaDir = path.join(b.store, "library", "devlog", ".meta");
    const rec = "devlog/stretched.mp4";
    await writeFile(
      path.join(metaDir, "stretched.mp4.transcript.json"),
      JSON.stringify({ ...TRANSCRIPT, words: words.map((w) => ({ ...w, confidence: 0.99 })) }),
    );
    const wordsHead = heads().find((h) => h.kind === "words")!;
    await writeFile(
      path.join(metaDir, "stretched.mp4.tracks.json"),
      JSON.stringify({
        recording: rec,
        seconds,
        tracks: [{ ...wordsHead, recording: rec, file: "stretched.mp4.transcript.json" }],
      }),
    );

    await call("create_composition", { name: "stretched-comp", shots: [], width: 160, height: 90 });
    await call("add_recording", { name: "stretched-comp", recording: rec });

    const compRef: Ref = { kind: "composition", id: "stretched-comp" };
    const ctx = { call, ask: null, file: async () => "" };

    // Default (heard: true) decodes the real MP4 audio, undoes both stretches, finds the direction, and spares all story words.
    const out = await spokenDirections.run!({ composition: compRef }, {}, ctx);
    const dirs = out.directions as Ref[];
    const cuts = out.cuts as Ref[];
    expect(dirs).toHaveLength(1);
    expect(dirs[0]!.data!.words).toBe("push into arena.");
    expect(dirs[0]!.data!.followingSentence).toBe("The old arena felt cramped.");
    expect(cuts).toHaveLength(1);
    expect(cuts[0]!.data!.wordIds).toEqual(["s3", "s4", "s5", "s6"]);
    expect(cuts[0]!.data!.from).toBeLessThan(dirs[0]!.data!.start as number);
    expect(cuts[0]!.data!.to).toBeGreaterThan(dirs[0]!.data!.end as number);
    expect(cuts[0]!.data!.to).toBeLessThanOrEqual(5.9);

    // Turning heard off reproduces the raw-transcript miss.
    const rawOut = await spokenDirections.run!({ composition: compRef }, { heard: false }, ctx);
    expect(rawOut.directions as Ref[]).toEqual([]);
  });

  it("keeps scene-start cuts inside the second scene when two scenes share one recording", async () => {
    // Two scenes of one recording: scene 1 [50, 60] is story, scene 2 [100, 110] opens on a direction at 100.8.
    const scene1: Ref = {
      kind: "words",
      id: "devlog/rant.mp4@50-60",
      data: {
        slot: "scene-1",
        recording: "devlog/rant.mp4",
        from: 50,
        to: 60,
        shift: -50,
        heard: true,
        words: phrase(0, 50.5, "Here is the first part of the story.").words,
      },
    };
    const dirPhrase = phrase(10, 100.8, "Direction, pull back to the wide shot.");
    const storyPhrase = phrase(20, dirPhrase.end + 1.0, "Now look at the whole map.");
    const scene2: Ref = {
      kind: "words",
      id: "devlog/rant.mp4@100-110",
      data: {
        slot: "scene-2",
        recording: "devlog/rant.mp4",
        from: 100,
        to: 110,
        shift: -90,
        heard: true,
        words: [...dirPhrase.words, ...storyPhrase.words],
      },
    };

    const ctx = { call, ask: null, file: async () => "" };
    const out = await spokenDirections.run!({ words: [scene1, scene2] }, {}, ctx);
    const dirs = out.directions as Ref[];
    const cuts = out.cuts as Ref[];

    expect(dirs).toHaveLength(1);
    expect(dirs[0]!.data!.words).toBe("pull back to the wide shot.");
    expect(cuts).toHaveLength(1);
    expect(cuts[0]!.data!.from).toBe(100);
    expect(cuts[0]!.data!.to).toBe(storyPhrase.words[0]!.start);
  });
});
