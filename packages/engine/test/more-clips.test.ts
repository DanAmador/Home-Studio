import { describe, expect, it } from "vitest";
import type { Ask, CallTool, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { endOf, MORE_PROMPT, run, snapStart } from "../src/workflows/nodes/more-clips";

/**
 * The more-clips node (comedy-pass 505) on a recording written out here and a stub Claude: the strong laughs no short unit holds become
 * candidates run through Check the joke; the proposals follow the given units, marked as made by the step; repeats of a short unit are dropped.
 */

const REC = "show/night.mp4";
const SECONDS = 200;
const w = (id: number, text: string, start: number, end: number, label?: string) => ({ start, end, ids: [`w${id}`], words: text, ...(label ? { label } : {}) });
const WORDS = [
  w(0, "Intro.", 10, 10.5),
  w(1, "Short", 18, 18.5), // a short unit's own joke (laugh at 20)
  w(2, "joke.", 18.5, 19),
  w(3, "My", 50, 50.3), // a joke inside a long round
  w(4, "cat", 50.3, 50.6),
  w(5, "talks.", 50.6, 51),
  w(6, "French.", 58, 58.6),
  w(7, "Next", 70, 70.3),
  w(8, "one.", 70.3, 70.6),
  w(9, "Crowd", 140, 140.4), // crowd work with no unit
  w(10, "work.", 140.4, 141),
  w(11, "Mon", 148, 148.5),
  w(12, "dieu.", 148.5, 149),
  // Crowd work: the host asks a name, the room answers, the host's comeback gets the laugh at 167.
  w(13, "What's", 160, 160.3, "H"),
  w(14, "your", 160.3, 160.5, "H"),
  w(15, "name?", 160.5, 161, "H"),
  w(16, "Dave.", 162, 162.5, "room"),
  w(17, "Dave,", 163, 163.4, "H"),
  w(18, "nice", 163.4, 163.7, "H"),
  w(19, "shirt,", 163.7, 164.1, "H"),
  w(20, "did", 164.1, 164.3, "H"),
  w(21, "it", 164.3, 164.4, "H"),
  w(22, "lose", 164.4, 164.7, "H"),
  w(23, "a", 164.7, 164.8, "H"),
  w(24, "fight?", 164.8, 165.3, "H"),
];
const LAUGHS = [
  { start: 20, end: 22, peak: 0.9 },
  { start: 60, end: 62, peak: 0.9 },
  { start: 64, end: 65, peak: 0.65 }, // a strong tag: the joke runs through it
  { start: 150, end: 152, peak: 0.8 },
  { start: 166, end: 168, peak: 0.9 }, // the comeback's laugh
  { start: 170, end: 171, peak: 0.4 }, // soft: no candidate
];
const queries: Record<string, any>[] = [];
const call: CallTool = async (name, args) => {
  const q = (args as { query?: Record<string, any> }).query;
  if (name === "recording_tracks")
    return { recording: REC, seconds: SECONDS, tracks: [{ id: "transcript", kind: "words", labels: [] }, { id: "audio-events", kind: "curve", labels: ["laughter", "giggling", "snicker", "belly_laugh", "chuckle_chortle"].map((id) => ({ id })) }] };
  if (name === "track_query") {
    queries.push(q!);
    const win = q!.in ?? q!.of?.in;
    const [from, to] = [-win.before, SECONDS + win.after];
    const inside = (s: { start: number; end: number }) => s.start >= from && s.end <= to;
    return { count: 0, spans: (q!.of.op === "words" ? WORDS : LAUGHS).filter(inside) };
  }
  if (name === "narration_brief") return { composition: "stack", voices: [{ file: "a.wav", words: [{ id: "c1:w4", text: "dog", heard: "cat" }] }] };
  throw new Error(`unexpected ${name}`);
};
const unit = (id: string, from: number, to: number): Ref => ({ kind: "bit", id, data: { recording: REC, from, to, reason: "Picked." } });
const prompts: string[] = [];
/** Claude's answer: the premise and punchline words, by the laugh's start, for each candidate that shows that laugh. */
const asking: Ask = (async (prompt: string) => {
  prompts.push(prompt);
  const clips = prompt
    .split(/\n(?=Clip )/)
    .filter((b) => b.startsWith("Clip "))
    .flatMap((b) => {
      const id = /^Clip (\S+) /.exec(b)![1]!;
      const laughs = [...b.matchAll(/\(laugh (L\d+) ([\d.]+)-/g)].map((m) => ({ id: m[1]!, start: Number(m[2]) }));
      const at = (t: number) => laughs.find((l) => l.start === t)?.id ?? null;
      if (at(60)) return [{ clip: id, premise: "w3", punchline: "w6", laugh: at(60), last_laugh: at(64), score: 4, reason: "The cat talks French." }];
      if (at(150)) return [{ clip: id, premise: "w9", punchline: "w11", laugh: at(150), last_laugh: at(150), score: 2, reason: "A weak aside." }];
      return [];
    });
  return { ok: true, output: { clips } };
}) as Ask;
const ctx = (ask: Ask | null) => ({ call, ask, file: async () => "" });
const tracks: Ref = { kind: "tracks", id: REC };

describe("the more-clips node", () => {
  it("proposes the strong laughs no short unit holds, after the given units, each marked as made by the step", async () => {
    const given = [unit("a", 10, 40), unit("round", 45, 190)];
    const out = (await run({ units: given, tracks }, { prompt: MORE_PROMPT }, ctx(asking))).units as Ref[];
    // The short unit's laugh (20) and the soft one (170) make no candidate; the round (145 s) holds none as a short.
    expect(out.slice(0, 2)).toEqual(given);
    const mine = out.slice(2);
    expect(mine.map((u) => u.id)).toEqual(["more-1", "more-2"]);
    // The cat joke: from the premise's sentence (0.25 s before "My") to a breath past the tag's laugh (65 + 0.75 lands in a pause).
    expect(mine[0]!.data).toMatchObject({ madeBy: "more-clips", from: 49.75, to: 65.75, score: 4, joke: "The cat talks French." });
    expect(String(mine[0]!.data!.reason)).toBe("More clips: The cat talks French.");
    expect((mine[0]!.data!.marks as { name: string }[]).map((m) => m.name)).toEqual(["premise", "punchline", "laugh", "laugh end"]);
    // The aside scored 2: kept, marked weak.
    expect(mine[1]!.data).toMatchObject({ madeBy: "more-clips", weak: true, score: 2 });
    expect(String(mine[1]!.data!.reason)).toMatch(/^More clips \(weak 2\/5\): A weak aside\./);
    expect(prompts[0]).toContain("LAST laugh");
  });

  it("reads the given composition's corrected words in the candidates it shows Claude (525)", async () => {
    const given = [unit("a", 10, 40), unit("round", 45, 190)];
    await run({ units: given, tracks, composition: { kind: "composition", id: "stack" } }, { prompt: MORE_PROMPT }, ctx(asking));
    const shown = prompts.slice(-3).join("\n");
    expect(shown).toContain("dog");
  });

  it("keeps crowd work whole: from the first line to the room (not the snapped turn) through the comeback's laugh, marked, weak only at 1", async () => {
    const crowd = (score: number): Ask =>
      (async (prompt: string) => {
        const clips = prompt
          .split(/\n(?=Clip )/)
          .filter((b) => b.startsWith("Clip "))
          .flatMap((b) => {
            const id = /^Clip (\S+) /.exec(b)![1]!;
            const l = [...b.matchAll(/\(laugh (L\d+) ([\d.]+)-/g)].find((m) => m[2] === "166");
            return l ? [{ clip: id, kind: "crowd", premise: "w14", punchline: "w17", laugh: l[1], last_laugh: l[1], score, reason: "The host turns Dave's name into a shirt joke." }] : [];
          });
        return { ok: true, output: { clips } };
      }) as Ask;
    // Every other laugh is held by a short unit.
    const given = [unit("a", 10, 70), unit("b", 140, 153)];
    const [c] = ((await run({ units: given, tracks }, { prompt: MORE_PROMPT }, ctx(crowd(2)))).units as Ref[]).slice(2);
    // The turn snap would skip the name asked as filler and start on "Dave, nice shirt"; crowd work starts 0.25 s before the line to the room (clamped to the 0 s before).
    expect(c!.data).toMatchObject({ madeBy: "more-clips", crowdWork: true, from: 159.75, score: 2 });
    expect(c!.data).not.toHaveProperty("weak");
    // Ends a breath after the comeback's laugh, not run on by an answer's turn.
    expect(c!.data!.to).toBe(168.75);
    expect(String(c!.data!.reason)).toBe("More clips: Crowd work: The host turns Dave's name into a shirt joke.");
    expect(prompts.at(-1)).toContain("crowd");
    const [weak] = ((await run({ units: given, tracks }, { prompt: MORE_PROMPT }, ctx(crowd(1)))).units as Ref[]).slice(2);
    expect(weak!.data).toMatchObject({ crowdWork: true, weak: true, score: 1 });
  });

  it("drops a proposal a short unit already holds, and one Claude couldn't place", async () => {
    const out = (await run({ units: [unit("cat", 49.75, 66)], tracks }, { prompt: MORE_PROMPT }, ctx(asking))).units as Ref[];
    expect(out.map((u) => u.id)).toEqual(["cat", "more-1"]);
    expect(out[1]!.data!.from).toBeGreaterThan(130);
  });

  it("holds the laughs of a unit dropped as held by the unit around it, and of no other dropped unit (comedy-pass 521)", async () => {
    const given = [unit("a", 10, 40), unit("round", 45, 190)];
    // The cat answer, dropped because the round holds what it misses: the round stays its clip, so no proposal there.
    const held = { ...unit("cat", 49.75, 66), data: { ...unit("cat", 49.75, 66).data, reason: "Said only before another person's answer.", heldBy: "round" } };
    const out = (await run({ units: given, tracks, dropped: [held] }, { prompt: MORE_PROMPT }, ctx(asking))).units as Ref[];
    expect(out.map((u) => u.id)).toEqual(["a", "round", "more-1"]);
    expect(out[2]!.data!.from).toBeGreaterThan(130);
    // Dropped for another reason, it holds nothing: its laugh is proposed again, with Check the joke's edges.
    const other = (await run({ units: given, tracks, dropped: [unit("cat", 49.75, 66)] }, { prompt: MORE_PROMPT }, ctx(asking))).units as Ref[];
    expect(other.map((u) => u.id)).toEqual(["a", "round", "more-1", "more-2"]);
    expect(other[2]!.data).toMatchObject({ from: 49.75, to: 65.75 });
  });

  it("asks Claude once per 10 candidates, and with no prompt passes the units through", async () => {
    prompts.length = 0;
    await run({ units: [unit("a", 10, 40)], tracks }, { prompt: MORE_PROMPT }, ctx(asking));
    expect(prompts).toHaveLength(1);
    const given = [unit("a", 10, 40)];
    expect((await run({ units: given, tracks }, { prompt: "" }, ctx(null))).units).toEqual(given);
  });

  it("snaps the start to the speakers' turns: the answer's first line, or the line that puts the problem to them", () => {
    // Sentences of one word each second, said by `who`; a sentence ends on "." or "?".
    const said = (lines: [string, string][]) =>
      lines.flatMap(([who, text], n) => text.split(" ").map((t, j) => ({ id: `${n}.${j}`, text: t, start: n * 5 + j * 0.3, end: n * 5 + j * 0.3 + 0.25, label: who })));
    const at = (words: { id: string }[], id: string) => words.findIndex((w) => w.id === id);
    const answer = said([
      ["S3", "That was my answer to her."],
      ["S1", "Alright so."],
      ["S1", "She always attracts the wrong guys."],
      ["S1", "What do you think?"],
      ["S2", "Okay."],
      ["S2", "Find out what they like."],
      ["S2", "Then sell your socks."],
    ]);
    // Claude's premise on the answer's last line: the host's restating, before the hand-off, is where it starts.
    expect(answer[snapStart(answer, at(answer, "6.0"), at(answer, "6.0"))]!.id).toBe("2.0");
    // No restating (the hand-off alone): the answer's first line, its filler skipped.
    const bare = answer.filter((w) => !w.id.startsWith("2."));
    expect(bare[snapStart(bare, at(bare, "6.0"), at(bare, "6.0"))]!.id).toBe("5.0");
    // Words with no speakers, or a turn from the first word read (a set), keep Claude's line.
    const unlabeled = answer.map(({ label: _label, ...w }) => w);
    expect(snapStart(unlabeled, at(answer, "6.0"), at(answer, "6.0"))).toBe(at(answer, "6.0"));
    const set = said([["S1", "First joke here."], ["S1", "Second joke here."], ["S1", "Its punchline."]]);
    expect(snapStart(set, at(set, "1.0"), at(set, "2.0"))).toBe(at(set, "1.0"));
  });

  it("ends a proposal on its last strong laugh, and an answer with its speaker's turn", () => {
    const word = (id: string, text: string, start: number, label: string) => ({ id, text, start, end: start + 0.3, label });
    // The host (most words) puts the question, the panelist answers, a strong laugh, a soft one, then the answer runs on to a soft laugh and the host.
    const words = [
      word("h1", "So", 0, "S1"), word("h2", "what", 1, "S1"), word("h3", "now.", 2, "S1"), word("h4", "Okay.", 3, "S1"), word("h5", "Right.", 4, "S1"),
      word("a1", "Well.", 10, "S2"), word("a2", "Punch.", 12, "S2"), word("a3", "More.", 20, "S2"), word("a4", "Last.", 26, "S2"),
      word("h6", "Next.", 30, "S1"), word("h7", "One.", 31, "S1"),
    ];
    const laughs = [{ start: 13, end: 15, peak: 0.9 }, { start: 16, end: 17, peak: 0.45 }, { start: 26.5, end: 28, peak: 0.4 }];
    const marks = (punch: number, lastEnd: number) => [{ name: "punchline", at: punch }, { name: "laugh", at: 13 }, { name: "laugh end", at: lastEnd }];
    // The answer goes on to "Last." and its laugh: the end follows its turn, a breath past that laugh.
    expect(endOf(words, laughs, 9.75, 17.75, marks(12, 17), 0.6, 0.75)).toEqual({ to: 28.75, laughEnd: 28 });
    // The host's own talk: no turn to follow, and the soft tag gives way to the strong laugh.
    const host = words.map((w) => ({ ...w, label: "S1" }));
    expect(endOf(host, laughs, 9.75, 17.75, marks(12, 17), 0.6, 0.75)).toEqual({ to: 15.75, laughEnd: 15 });
  });

  it("keeps, of two proposals on one punchline, the one that ends on its own laughs", async () => {
    // Two candidates (grouped at 12 s and at 4 s) both read as the cat joke: one through the tag, one past it to a later laugh.
    const later = [...LAUGHS, { start: 74, end: 76, peak: 0.9 }].sort((x, y) => x.start - y.start);
    const callLater: CallTool = async (name, args) => {
      const q = (args as { query?: Record<string, any> }).query;
      if (name === "track_query" && q!.of.op !== "words") {
        const win = q!.in ?? q!.of?.in;
        return { count: 0, spans: later.filter((s) => s.start >= -win.before && s.end <= SECONDS + win.after) };
      }
      return call(name, args);
    };
    const same: Ask = (async (prompt: string) => {
      const clips = prompt.split(/\n(?=Clip )/).filter((b) => b.startsWith("Clip ")).flatMap((b) => {
        const id = /^Clip (\S+) /.exec(b)![1]!;
        const laughs = [...b.matchAll(/\(laugh (L\d+) ([\d.]+)-/g)].map((m) => ({ id: m[1]!, start: Number(m[2]) }));
        const at = (t: number) => laughs.find((l) => l.start === t)?.id ?? null;
        if (!at(60)) return [];
        // The longer one runs on to the laugh at 74.
        const long = at(74) && /^Clip \S+ \([\d.]+ to 7\d/.test(b);
        return [{ clip: id, premise: "w3", punchline: "w6", laugh: at(60), last_laugh: long ? at(74) : at(64), score: 4, reason: "The cat talks French." }];
      });
      return { ok: true, output: { clips } };
    }) as Ask;
    const out = (await run({ units: [unit("a", 10, 40)], tracks }, { prompt: MORE_PROMPT }, { call: callLater, ask: same, file: async () => "" })).units as Ref[];
    const cats = out.filter((u) => u.data?.madeBy === "more-clips" && Number(u.data.from) < 60);
    expect(cats).toHaveLength(1);
    expect(cats[0]!.data).toMatchObject({ from: 49.75, to: 65.75 });
  });

  it("is registered as an agent node that takes units, the tracks and, optionally, the dropped units", () => {
    const node = BUILTINS.find((n) => n.id === "more-clips")!;
    expect(node.lane).toBe("agent");
    expect(node.takes.map((p) => p.name)).toEqual(["units", "tracks", "composition", "dropped"]);
    expect(node.takes.find((p) => p.name === "dropped")!.optional).toBe(true);
  });
});
