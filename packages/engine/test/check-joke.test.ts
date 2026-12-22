import { describe, expect, it } from "vitest";
import type { Ask, CallTool, NodeEntry, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { endAt, JOKE_PROMPT, run, startAt, type Word } from "../src/workflows/nodes/check-joke";

/**
 * The check-joke node (comedy-pass 504) on a recording written out here and a stub Claude: each unit starts just before its premise's
 * sentence and ends a breath after its last laugh, never mid-word; it carries the four marks and the score, which Mark cuts writes on its
 * cut as the Cuts lane draws them; a weak one stays, marked; at most 10 units a Claude call; no prompt, no change.
 */

const REC = "show/night.mp4";
const SECONDS = 100;
const said = (id: number, text: string, start: number, end: number): Word => ({ id: `w${id}`, text, start, end });
const WORDS: Word[] = [
  said(0, "Hello.", 0, 0.5),
  said(1, "Next", 2, 2.3),
  said(2, "card.", 2.3, 2.8),
  // A: premise, punchline, the laugh, then a pause.
  said(3, "My", 3, 3.2),
  said(4, "boyfriend", 3.2, 3.7),
  said(5, "snores.", 3.7, 4.2),
  said(6, "He", 5, 5.2),
  said(7, "sounds", 5.2, 5.6),
  said(8, "like", 5.6, 5.8),
  said(9, "a", 5.8, 5.9),
  said(10, "tractor.", 5.9, 6.5),
  said(11, "Anyway", 10.6, 11),
  said(12, "bye.", 11, 11.3),
  // B: premise, punchline, its laugh, a tag with a soft laugh, then a line the breath lands in.
  said(13, "So", 20, 20.2),
  said(14, "my", 20.2, 20.4),
  said(15, "cat", 20.4, 20.8),
  said(16, "talks.", 20.8, 21.2),
  said(17, "In", 22, 22.2),
  said(18, "French.", 22.2, 22.8),
  said(19, "Oui", 26.5, 26.8),
  said(20, "oui.", 26.8, 27.2),
  said(21, "Right", 27.5, 28.1),
  said(22, "on.", 28.1, 28.4),
  said(23, "Next", 30, 30.3),
  said(24, "one.", 30.3, 30.6),
  // E: a joke, a tag right after its laugh with a laugh of its own, then a soft laugh.
  said(25, "Big", 40, 40.3),
  said(26, "deal.", 40.3, 40.8),
  said(27, "Said", 43.2, 43.5),
  said(28, "nobody.", 43.5, 44),
  said(29, "Next", 48, 48.3),
  said(30, "one.", 48.3, 48.6),
];
// Crowd work: the host asks a name, the room answers, the comeback gets a laugh.
WORDS.push(said(40, "Name?", 60, 60.5), said(41, "Dave.", 62, 62.5), said(42, "Nice", 63, 63.3), said(43, "shirt.", 63.3, 63.8));
const LAUGHS = [
  { start: 65, end: 67, peak: 0.8 },
  { start: 6.5, end: 9, peak: 0.9 },
  { start: 23, end: 25, peak: 0.8 },
  { start: 26, end: 27, peak: 0.35 },
  { start: 41, end: 43, peak: 0.8 },
  { start: 44, end: 45, peak: 0.5 },
  { start: 46.4, end: 47, peak: 0.3 },
];

/** The span query's window, [a, b], as the node writes it (the whole recording padded in). */
const windowOf = (q: { before: number; after: number }): [number, number] => [-q.before, SECONDS + q.after];
const queries: Record<string, unknown>[] = [];
const call: CallTool = async (name, args) => {
  const a = args as { query?: Record<string, any> };
  if (name === "recording_tracks")
    return { recording: REC, seconds: SECONDS, tracks: [{ id: "transcript", kind: "words", labels: [] }, { id: "audio-events", kind: "curve", labels: ["laughter", "giggling", "snicker", "belly_laugh", "chuckle_chortle", "speech"].map((id) => ({ id })) }] };
  if (name === "track_query") {
    queries.push(a.query!);
    const [from, to] = windowOf(a.query!.in);
    const inside = (s: { start: number; end: number }) => s.start >= from && s.end <= to;
    if (a.query!.of.op === "words") return { count: 0, spans: WORDS.filter(inside).map((w) => ({ start: w.start, end: w.end, ids: [w.id], words: w.text })) };
    return { count: 0, spans: LAUGHS.filter(inside) };
  }
  if (name === "narration_brief") return { composition: "stack", voices: [{ file: "a.wav", words: [{ id: "c1:w16", text: "walks.", heard: "talks." }, { id: "c1:w15", text: "cat" }] }] };
  throw new Error(`unexpected ${name}`);
};
const unit = (id: string, from: number, to: number, more: Record<string, unknown> = {}): Ref => ({ kind: "bit", id, data: { recording: REC, from, to, reason: "Picked.", ...more } });
/** Claude's answer for each clip it is shown, by the laugh's place in that clip's block. */
type Says = { premise: string; punchline: string; laugh: number | null; last: number | null; score: number };
const asking = (says: Record<string, Says>, prompts: string[] = []): Ask =>
  (async (prompt: string) => {
    prompts.push(prompt);
    const clips = prompt
      .split(/\n(?=Clip )/)
      .filter((b) => b.startsWith("Clip "))
      .flatMap((b) => {
        const id = /^Clip (\S+) /.exec(b)![1]!;
        const s = says[id];
        if (!s) return [];
        const laughs = [...b.matchAll(/\(laugh (L\d+) ([\d.]+)-/g)].map((m) => ({ id: m[1]!, start: Number(m[2]) }));
        const at = (t: number | null) => (t === null ? null : laughs.find((l) => l.start === t)!.id);
        return [{ clip: id, premise: s.premise, punchline: s.punchline, laugh: at(s.laugh), last_laugh: at(s.last), score: s.score, reason: `How ${id} works.` }];
      });
    return { ok: true, output: { clips } };
  }) as Ask;
const SAYS: Record<string, Says> = {
  a: { premise: "w3", punchline: "w6", laugh: 6.5, last: 6.5, score: 4 },
  b: { premise: "w13", punchline: "w17", laugh: 23, last: 26, score: 5 },
  c: { premise: "w3", punchline: "w6", laugh: null, last: null, score: 2 },
  e: { premise: "w25", punchline: "w25", laugh: 41, last: 41, score: 4 },
};
SAYS.f = { premise: "w40", punchline: "w42", laugh: 65, last: 65, score: 2 };
const ctx = (ask: Ask | null) => ({ call, ask, file: async () => "" });

describe("the check-joke node", () => {
  it("shows Claude the composition's corrected words, not the first hearing, and the first hearing without one (525)", async () => {
    const shown: string[] = [];
    const plain: string[] = [];
    const units = [unit("b", 21, 26)];
    await run({ units, tracks: { kind: "tracks", id: REC }, composition: { kind: "composition", id: "stack" } }, { prompt: JOKE_PROMPT }, ctx(asking(SAYS, shown)));
    await run({ units, tracks: { kind: "tracks", id: REC } }, { prompt: JOKE_PROMPT }, ctx(asking(SAYS, plain)));
    expect(shown[0]!).toContain("walks.");
    expect(shown[0]!).not.toContain("talks.");
    expect(plain[0]!).toContain("talks.");
  });

  it("moves each unit to its premise's sentence and a breath past its last laugh, never mid-word, with its marks and score", async () => {
    const prompts: string[] = [];
    const out = await run({ units: [unit("a", 3.5, 7, { start: 4 }), unit("b", 21, 26)], tracks: { kind: "tracks", id: REC } }, { prompt: JOKE_PROMPT }, ctx(asking(SAYS, prompts)));
    const [a, b] = out.units as Ref[];
    // A: 0.25 s before "My" would cut into "card.", so it starts where that ends; the breath lands in a pause, 0.75 s after the laugh's end. The hook start goes.
    expect(a!.data).toMatchObject({ from: 2.8, to: 9.75, score: 4, joke: "How a works.", reason: "Picked." });
    expect(a!.data).not.toHaveProperty("start");
    expect(a!.data).not.toHaveProperty("weak");
    expect(a!.data!.marks).toEqual([
      { name: "premise", at: 3, word: "w3" },
      { name: "punchline", at: 5, word: "w6" },
      { name: "laugh", at: 6.5 },
      { name: "laugh end", at: 9 },
    ]);
    // B: the breath (27.75 s) lands inside "Right on.", which ends within 1.5 s: the end is that sentence's, and a tenth after it.
    expect(b!.data).toMatchObject({ from: 19.75, to: 28.5, score: 5 });
    expect(b!.data!.marks).toEqual([
      { name: "premise", at: 20, word: "w13" },
      { name: "punchline", at: 22, word: "w17" },
      { name: "laugh", at: 23 },
      { name: "laugh end", at: 27 },
    ]);
    // Claude reads the sentences with the laughs between them, and what comes before and after the unit.
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Clip b (21 to 26 s):\nBefore:\n");
    expect(prompts[0]).toMatch(/w17 22: In French\.\n\(laugh L\d+ 23-25 s, peak 0\.8\)\nAfter:\n\(laugh L\d+ 26-27 s, peak 0\.35\)\nw19 26\.5: Oui oui\./);
  });

  it("reads soft laughs: the most of the laugh channels, on 0.3, off 0.2, gaps of 0.5 s merged, the thresholds its params", async () => {
    queries.length = 0;
    await run({ units: [unit("a", 3.5, 7)], tracks: { kind: "tracks", id: REC } }, { prompt: JOKE_PROMPT }, ctx(asking(SAYS)));
    const laughs = queries.find((q) => q.of && (q.of as { op: string }).op !== "words")!.of as Record<string, any>;
    expect(laughs).toMatchObject({ op: "mergeGaps", seconds: 0.5, of: { op: "above", on: 0.3, off: 0.2 } });
    expect(laughs.of.of.of.map((c: { label: string }) => c.label)).toEqual(["laughter", "giggling", "snicker", "belly_laugh", "chuckle_chortle"]);
    queries.length = 0;
    await run({ units: [unit("a", 3.5, 7)], tracks: { kind: "tracks", id: REC } }, { prompt: JOKE_PROMPT, laugh_on: 0.5, laugh_off: 0.4, laugh_gap_s: 1 }, ctx(asking(SAYS)));
    expect(queries.find((q) => q.of && (q.of as { op: string }).op !== "words")!.of).toMatchObject({ seconds: 1, of: { on: 0.5, off: 0.4 } });
  });

  it("keeps a weak unit, marked with why, and one the answer leaves out as it was", async () => {
    const out = await run({ units: [unit("c", 3.5, 7), unit("d", 40, 50, { start: 42 })], tracks: { kind: "tracks", id: REC } }, { prompt: JOKE_PROMPT }, ctx(asking(SAYS)));
    const [c, d] = out.units as Ref[];
    // No last laugh: the end stays; the start still moves to the premise.
    expect(c!.data).toMatchObject({ from: 2.8, to: 7, score: 2, weak: true, reason: "Weak (2/5): How c works." });
    expect(c!.data!.marks).toEqual([
      { name: "premise", at: 3, word: "w3" },
      { name: "punchline", at: 5, word: "w6" },
    ]);
    expect(d).toEqual(unit("d", 40, 50, { start: 42 }));
  });

  it("tells crowd work from a written joke: marked, its whole exchange kept past a caller's snap, and weak only at 1", async () => {
    const crowd = (score: number): Ask => {
      const base = asking({ f: { ...SAYS.f!, score } });
      return (async (prompt: string, schema: unknown) => {
        const r = (await base(prompt, schema as never)) as { ok: true; output: { clips: Record<string, unknown>[] } };
        r.output.clips.forEach((c) => (c.kind = "crowd"));
        return r;
      }) as Ask;
    };
    // A caller's snap that skips the line to the room (as more-clips' turn snap does a name asked).
    const snap = (words: Word[]) => words.findIndex((w) => w.id === "w42");
    const run1 = async (score: number, kind?: string) => {
      const params = { prompt: JOKE_PROMPT, snap };
      const ask = kind === "joke" ? asking({ f: { ...SAYS.f!, score } }) : crowd(score);
      return ((await run({ units: [unit("f", 60, 64)], tracks: { kind: "tracks", id: REC } }, params, ctx(ask))).units as Ref[])[0]!;
    };
    const f = await run1(2);
    // From the first line to the room, the snap not applied; scored 2 is not weak for crowd work.
    expect(f.data).toMatchObject({ from: 59.75, crowdWork: true, score: 2 });
    expect(f.data).not.toHaveProperty("weak");
    expect(f.data!.marks).toContainEqual({ name: "premise", at: 60, word: "w40" });
    expect((await run1(1)).data).toMatchObject({ crowdWork: true, weak: true });
    // The same answer as a written joke: the snap applies, no mark, weak at 2.
    const j = await run1(2, "joke");
    expect(j.data).toMatchObject({ weak: true });
    expect(j.data).not.toHaveProperty("crowdWork");
    expect(j.data!.from).toBeGreaterThan(61);
    expect(JOKE_PROMPT).toContain("crowd work");
    // A unit Check reads alone marked crowd work: Claude's "joke" unmarks it, no kind keeps it.
    const marked = async (ask: Ask) => ((await run({ units: [unit("f", 60, 64, { crowdWork: true })], tracks: { kind: "tracks", id: REC } }, { prompt: JOKE_PROMPT }, ctx(ask))).units as Ref[])[0]!;
    const asJoke = (async (p: string, s: unknown) => {
      const r = (await asking({ f: SAYS.f! })(p, s as never)) as { output: { clips: Record<string, unknown>[] } };
      r.output.clips.forEach((c) => (c.kind = "joke"));
      return r;
    }) as Ask;
    expect((await marked(asJoke)).data).not.toHaveProperty("crowdWork");
    expect((await marked(asking({ f: SAYS.f! }))).data).toMatchObject({ crowdWork: true });
  });

  it("holds a tag's laugh that starts within 1.5 s of the last laugh Claude named, but not a soft one", async () => {
    const [e] = (await run({ units: [unit("e", 40, 44)], tracks: { kind: "tracks", id: REC } }, { prompt: JOKE_PROMPT }, ctx(asking(SAYS)))).units as Ref[];
    // The tag's laugh (44 to 45 s, 0.5) follows 1 s after; the soft one at 46.4 s doesn't count. 0.75 s after 45 s is a pause.
    expect(e!.data).toMatchObject({ from: 39.75, to: 45.75 });
    expect((e!.data!.marks as { name: string; at: number }[]).find((m) => m.name === "laugh end")!.at).toBe(45);
  });

  it("asks Claude at most once per 10 units", async () => {
    const prompts: string[] = [];
    const many = Array.from({ length: 21 }, (_, i) => unit(`a${i}`, 3.5, 7));
    const out = await run({ units: many, tracks: { kind: "tracks", id: REC } }, { prompt: JOKE_PROMPT }, ctx(asking(Object.fromEntries(many.map((u) => [u.id, SAYS.a!])), prompts)));
    expect(prompts.map((p) => p.match(/^Clip /gm)!.length)).toEqual([10, 10, 1]);
    expect((out.units as Ref[]).every((u) => u.data!.to === 9.75)).toBe(true);
  });

  it("passes the units through with no prompt, and needs Claude with one", async () => {
    const units = [unit("a", 3.5, 7, { start: 4 })];
    expect(await run({ units, tracks: { kind: "tracks", id: REC } }, { prompt: "" }, ctx(null))).toEqual({ units });
    await expect(run({ units, tracks: { kind: "tracks", id: REC } }, { prompt: JOKE_PROMPT }, ctx(null))).rejects.toThrow(/no agent/);
  });

  it("ends out of speech: a sentence too long to finish goes to the widest pause after the laugh, else after the word over it", () => {
    const talk = [said(1, "Okay", 9.4, 9.7), said(2, "um", 10, 10.2), said(3, "I'll", 10.4, 10.6), said(4, "go", 10.7, 11), said(5, "on", 11.1, 12), said(6, "and", 12.1, 13), said(7, "on.", 13.1, 14)];
    // Lands in "I'll" (10.5 s); the sentence ends at 14 s, past 1.5 s: the widest pause after the laugh, 9.7 to 10 s.
    expect(endAt(talk, 9.5, 1)).toBe(9.85);
    // Talked over, no pause: one word runs across the laugh's end and the breath, so the end goes after that word, never before the laugh's end.
    const over = [said(1, "Ha.", 8, 8.5), said(2, "Alright", 9.3, 11), said(3, "so", 11.2, 11.4), said(4, "next", 11.4, 13), said(5, "one", 13, 14), said(6, "then.", 14, 15)];
    expect(endAt(over, 9.5, 1)).toBe(11.1);
    // Said over just the laugh's tail, the sentence ends within WITHIN of the word: it ends after the sentence.
    const tail = [said(1, "Ha.", 8, 8.5), said(2, "Right", 9.3, 9.8), said(3, "then.", 9.8, 10.9), said(4, "Next", 11.5, 12)];
    expect(endAt(tail, 9.5, 0.2)).toBe(11);
    for (const e of [9.5, 9.7, 10.2]) expect(endAt(over, e, 1)).toBeGreaterThanOrEqual(e);
    // The start never cuts into the word before the premise's sentence, and goes back to that sentence's first word.
    expect(startAt(WORDS, 4)).toBe(2.8);
  });

  it("is registered, and what it writes is what Mark cuts puts on the cut, its marks inside the range the Cuts lane draws", async () => {
    const entry = BUILTINS.find((n) => n.id === "check-joke") as NodeEntry;
    expect(entry).toMatchObject({ lane: "agent", tool: null, run });
    expect(entry.takes.map((p) => p.name)).toEqual(["units", "tracks", "composition"]);
    expect(entry.makes.map((p) => p.name)).toEqual(["units"]);
    const [b] = (await run({ units: [unit("b", 21, 26)], tracks: { kind: "tracks", id: REC } }, { prompt: JOKE_PROMPT }, ctx(asking(SAYS)))).units as Ref[];
    // Mark cuts on a stack whose 0 s is the recording's 10 s.
    const cut = BUILTINS.find((n) => n.id === "cut-bits") as NodeEntry;
    const timeline = { width: 1280, height: 720, scenes: [{ recording: REC, start: 0, end: 80, head: 10, rate: 1 }], audio: { tracks: [{ n: 1, label: "A1", clips: [{ id: "v", recording: REC, start: 0, duration: 80, mediaStart: 10, volume: 1 }] }] } };
    const asked: Record<string, any>[] = [];
    const tools: CallTool = async (tool, args) => {
      if (tool === "timeline") return timeline;
      if (tool === "add_cut") return asked.push(args as Record<string, any>), { range: { id: "r1", name: "x", from: (args as any).from, to: (args as any).to }, ranges: [] };
      throw new Error(`no ${tool}`);
    };
    const inputs = { bit: b!, composition: { kind: "composition", id: "stack", data: { recording: REC } } as Ref };
    cut.args(inputs, {});
    await cut.before!(inputs, {}, tools);
    expect(asked[0]).toMatchObject({ from: 9.75, to: 18.5, unit: { reason: "Picked.", score: 5 } });
    // The lane draws each mark of `unit.marks` at its `at` that lies inside the range, by name.
    const marks = asked[0]!.unit.marks as { name: string; at: number }[];
    expect(marks.map((m) => m.name)).toEqual(["premise", "punchline", "laugh", "laugh end"]);
    expect(marks.every((m) => m.at > asked[0]!.from && m.at < asked[0]!.to)).toBe(true);
  });
});
