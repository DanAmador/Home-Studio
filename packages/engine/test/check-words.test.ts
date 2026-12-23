import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentSessions } from "../src/agent/session";
import { EventHub } from "../src/events";
import { Store } from "../src/store";
import { Conductor } from "../src/workflows/conductor";
import type { Ask, CallTool } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { run, WORDS_PROMPT } from "../src/workflows/nodes/check-words";

/** The check-words node (comedy-pass 506) on a voice written out here and a stub Claude: sure fixes are word edits, unsure ones are listed, a slur is never left. */

const TEXT = "What Denver said about the help buffer was Tamsin, I think. Then it was the loose end of the story.".split(" ");
const voice = (words: string[], disputes?: unknown[]) => ({ composition: "show", voices: [{ clip: "c1", file: "show.m4a", words: words.map((text, i) => ({ id: `c1:w${i}`, text, start: i, end: i + 0.5 })), ...(disputes ? { disputes } : {}) }] });
const stack = { kind: "composition" as const, id: "show" };

function rig(answer: (prompt: string) => unknown, words = TEXT, disputes?: unknown[]) {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const prompts: string[] = [];
  const call: CallTool = async (tool, args) => {
    calls.push({ tool, args });
    if (tool === "narration_brief") return voice(words, disputes);
    if (tool === "edit_word" && args.id === "w999") throw new Error("no such word");
    return {};
  };
  const ask: Ask = async (prompt) => {
    prompts.push(prompt);
    const output = answer(prompt) as { names?: unknown };
    return { ok: true, output: namesAsked(prompt) ? { names: [], ...output } : output } as never;
  };
  return { calls, prompts, ctx: { call, ask, file: async () => "" } };
}
const namesAsked = (p: string) => p.startsWith("Below is an automatic transcript of a whole recording.");
const sure = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, text, hide: [], slur: false, why: "r", ...extra });

describe("the check-words node", () => {
  it("edits each sure word, hides the rest of a phrase, lists the unsure and says what it did", async () => {
    const r = rig(() => ({ sure: [sure("w1", "Nathan"), sure("w5", "Hauptbahnhof", { hide: ["w6"] }), sure("w1", "Again"), sure("w77", "Nope")], unsure: [{ id: "w10", heard: "think.", maybe: null, why: "odd" }] }));
    const out = await run({ composition: stack }, { prompt: WORDS_PROMPT, cast: "Kira, Nathan", city: "Berlin", show: "a panel" }, r.ctx);
    expect(r.calls.filter((c) => c.tool === "edit_word").map((c) => c.args)).toEqual([
      { name: "show", file: "show.m4a", id: "w1", text: "Nathan" },
      { name: "show", file: "show.m4a", id: "w5", text: "Hauptbahnhof" },
    ]);
    expect(r.calls.find((c) => c.tool === "edit_captions")!.args).toEqual({ name: "show", hide: { "c1:w6": true } });
    expect((out.fixed as { id: string }[]).map((f) => f.id)).toEqual(["show.m4a:w1", "show.m4a:w5"]);
    expect((out.unsure as { data: Record<string, unknown> }[]).map((u) => u.data)).toEqual([expect.objectContaining({ word: "c1:w10", heard: "think.", maybe: null })]);
    expect(r.prompts[0]).toContain("Cast (the people in the room, spelled as they should be): Kira, Nathan");
    expect(r.prompts[0]).toContain("City: Berlin");
    expect(r.prompts[0]).toContain("w1:Denver");
  });

  it("never leaves a slur: one Claude names is flagged, one it leaves is hidden and listed", async () => {
    const SLURRED = TEXT.map((t) => (t === "Tamsin," ? "Nigga," : t));
    const named = rig(() => ({ sure: [sure("w8", "Tamsin", { slur: true })], unsure: [] }), SLURRED);
    const a = await run({ composition: stack }, { prompt: WORDS_PROMPT }, named.ctx);
    expect(named.calls.find((c) => c.tool === "edit_word")!.args.text).toBe("Tamsin");
    expect((a.fixed as { data: Record<string, unknown> }[])[0]!.data).toMatchObject({ slur: true });
    const left = rig(() => ({ sure: [], unsure: [] }), SLURRED);
    const b = await run({ composition: stack }, { prompt: WORDS_PROMPT }, left.ctx);
    expect(left.calls.filter((c) => c.tool === "edit_captions").map((c) => c.args)).toEqual([{ name: "show", hide: { "c1:w8": true } }]);
    expect((b.fixed as { data: Record<string, unknown> }[])[0]!.data).toMatchObject({ slur: true, hidden: ["c1:w8"] });
  });

  it("reads a long voice in pieces of piece_words, each with the words either side as context", async () => {
    const many = Array.from({ length: 130 }, (_, i) => `word${i}`);
    const r = rig(() => ({ sure: [], unsure: [] }), many);
    await run({ composition: stack }, { prompt: WORDS_PROMPT, piece_words: 50 }, r.ctx);
    const pieces = r.prompts.filter((p) => !namesAsked(p));
    expect(pieces).toHaveLength(3);
    expect(pieces[1]).toContain("Before: w25:word25");
    expect(pieces[1]).toContain("Words: w50:word50");
    expect(pieces[1]).toContain("After: w100:word100");
  });

  it("asks for the names first, over the whole transcript, and tells every piece the same list", async () => {
    const many = Array.from({ length: 130 }, (_, i) => `word${i}`);
    // The names answer is one Claude really gave to NAMES_PROMPT (claude-sonnet-5-6, 2026-12-23), on a made-up transcript with "Tamzin", "Keira" and "Nathen" in it.
    const REAL = { names: ["Tamsin", "Kira", "Nathan", "Hauptbahnhof"] };
    // A piece answering with a name of its own changes nothing for the others.
    const r = rig((p) => (namesAsked(p) ? REAL : { sure: [], unsure: [], names: ["Nobody"] }), many);
    await run({ composition: stack }, { prompt: WORDS_PROMPT, piece_words: 50 }, r.ctx);
    expect(r.prompts.filter(namesAsked)).toHaveLength(1);
    expect(r.prompts[0]).toContain(`Transcript: ${many.join(" ")}\n`);
    expect(r.prompts).toHaveLength(4);
    for (const p of r.prompts.slice(1)) expect(p).toContain("\nNames found so far (one spelling each): Tamsin, Kira, Nathan, Hauptbahnhof\n");
    // A voice of one piece needs no list: it is asked once, as before.
    const one = rig(() => ({ sure: [], unsure: [] }));
    await run({ composition: stack }, { prompt: WORDS_PROMPT }, one.ctx);
    expect(one.prompts).toHaveLength(1);
    expect(one.prompts[0]).not.toContain("Names found so far (one");
  });

  it("has three questions under way at once through the conductor, and never four", async () => {
    let [open, peak, turns] = [0, 0, 0];
    const sessions: AgentSessions = {
      model: "stub",
      resumeCommand: () => "",
      run: async (turn) => {
        turns++;
        peak = Math.max(peak, ++open);
        await new Promise((go) => setTimeout(go, 20));
        open--;
        return { ok: true, output: namesAsked(turn.prompt) ? { names: [] } : { sure: [], unsure: [], names: [] } };
      },
    };
    const many = Array.from({ length: 400 }, (_, i) => `word${i}`);
    const c = new Conductor({ store: new Store(mkdtempSync(path.join(tmpdir(), "check-words-"))), nodes: () => BUILTINS, call: async (tool) => (tool === "narration_brief" ? voice(many) : {}), hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => true, compositionHead: async () => null, agent: { sessions, mcpUrl: "http://x/mcp" } });
    const { id } = await c.run({ id: "w", name: "W", inputs: { composition: "composition" }, nodes: [{ id: "check", node: "check-words", params: { piece_words: 50 } }] }, { input: { composition: stack } });
    await expect.poll(async () => (await c.get(id))!.state, { timeout: 10_000 }).toBe("done");
    expect(turns).toBe(9); // the names, then eight pieces
    expect(peak).toBe(3);
    await c.stop();
  });

  it("fixes the words the same whatever order the answers come in", async () => {
    const many = Array.from({ length: 150 }, (_, i) => `word${i}`);
    const answer = (p: string) => {
      if (namesAsked(p)) return { names: [] };
      const at = Number(/\nWords: w(\d+):/.exec(p)![1]);
      return { sure: [sure(`w${at}`, `Fixed${at}`)], unsure: [{ id: `w${at + 1}`, heard: "x", maybe: null, why: "odd" }] };
    };
    const go = async (wait: (nth: number) => number) => {
      const r = rig(answer, many);
      const answered: number[] = [];
      let n = 0;
      const ask: Ask = async (p) => {
        const nth = n++;
        await new Promise((done) => setTimeout(done, wait(nth)));
        answered.push(nth);
        return { ok: true, output: answer(p) } as never;
      };
      const out = await run({ composition: stack }, { prompt: WORDS_PROMPT, piece_words: 50 }, { ...r.ctx, ask });
      return { out, edits: r.calls, answered };
    };
    const inOrder = await go((nth) => nth * 10);
    const reversed = await go((nth) => (4 - nth) * 10);
    expect(reversed.answered).toEqual([0, 3, 2, 1]);
    expect(reversed.out).toEqual(inOrder.out);
    expect(reversed.edits).toEqual(inOrder.edits);
    expect(reversed.edits.filter((c) => c.tool === "edit_word").map((c) => c.args.id)).toEqual(["w0", "w50", "w100"]);
  });

  it("waits for every piece when one fails, then fails with the first in transcript order", async () => {
    const many = Array.from({ length: 150 }, (_, i) => `word${i}`);
    const r = rig(() => ({}), many);
    let finished = 0;
    const ask: Ask = async (p) => {
      if (namesAsked(p)) return { ok: true, output: { names: [] } } as never;
      const at = Number(/\nWords: w(\d+):/.exec(p)![1]);
      await new Promise((done) => setTimeout(done, 150 - at));
      finished++;
      return at === 100 ? ({ ok: true, output: { sure: [], unsure: [] } } as never) : ({ ok: false, error: `boom ${at}` } as never);
    };
    await expect(run({ composition: stack }, { prompt: WORDS_PROMPT, piece_words: 50 }, { ...r.ctx, ask })).rejects.toThrow("from w0 failed: boom 0");
    expect(finished).toBe(3);
  });

  it("lists a fix whose edit fails instead of failing the run, and passes through with no prompt", async () => {
    const r = rig(() => ({ sure: [sure("w1", "Nathan")], unsure: [] }));
    r.ctx.call = async (tool, args) => (tool === "edit_word" ? Promise.reject(new Error("refused")) : tool === "narration_brief" ? voice(TEXT) : {});
    const out = await run({ composition: stack }, { prompt: WORDS_PROMPT }, r.ctx);
    expect(out.fixed).toEqual([]);
    expect((out.unsure as { data: Record<string, unknown> }[])[0]!.data.why).toContain("refused");
    const none = rig(() => ({}));
    expect(await run({ composition: stack }, { prompt: "" }, { ...none.ctx, ask: null })).toEqual({ composition: stack, fixed: [], unsure: [] });
    expect(none.calls).toEqual([]);
  });

  it("tells Claude to fix a word by sense when its sound-alike fits the line, and to keep what was really said", () => {
    expect(WORDS_PROMPT).toMatch(/Sense over sound/);
    expect(WORDS_PROMPT).toContain('"a parking problem, so I found a parking pollution" → "solution"');
    expect(WORDS_PROMPT).toContain('"a cocaine problem, and I have a cocaine smoothie" → "solution"');
    expect(WORDS_PROMPT).toContain('"conversations about pottying and cocaine" → "partying"');
    expect(WORDS_PROMPT).toMatch(/both halves when both were/);
    expect(WORDS_PROMPT).toMatch(/never make a line more sensible than it was said/);
    expect(BUILTINS.find((b) => b.id === "check-words")!.version).toBe("1.6.0");
  });

  it("lists where two transcribers disagree in the piece their words are in, and settles them with the same fixes (516)", async () => {
    const many = Array.from({ length: 80 }, (_, i) => `word${i}`);
    const disputes = [
      { kind: "split", from: 3, to: 5, kept: ["c1:w3", "c1:w4"], readings: { whisper: "word3 word4", parakeet: "cell phone" } },
      { kind: "gap", from: 60, to: 61, kept: ["c1:w60"], readings: { whisper: "", parakeet: "word60" } },
    ];
    const r = rig(() => ({ sure: [sure("w3", "cell phone", { hide: ["w4"] })], unsure: [] }), many, disputes);
    await run({ composition: stack }, { prompt: WORDS_PROMPT, piece_words: 50 }, r.ctx);
    const [first, second] = r.prompts.filter((p) => !namesAsked(p));
    expect(first).toContain('Disagreements:\nTwo transcribers disagree here: kept "word3 word4" (w3–w4), the other heard "cell phone"\n');
    expect(first).not.toContain("w60)");
    expect(second).toContain('Two transcribers disagree here: kept "word60" (w60), the other heard nothing');
    expect(second).not.toContain("(w3–w4)");
    expect(r.calls.filter((c) => c.tool !== "narration_brief").map((c) => c.args)).toEqual([
      { name: "show", file: "show.m4a", id: "w3", text: "cell phone" },
      { name: "show", hide: { "c1:w4": true } },
    ]);
    // A fix that takes the other reading hides the rest of the kept words, though Claude hid none; one that keeps them hides nothing.
    const spliced = [{ kind: "split", from: 3, to: 7, kept: ["c1:w3", "c1:w4", "c1:w5", "c1:w6"], readings: { whisper: "to try out for,", parakeet: "the trams are like" } }];
    const took = rig(() => ({ sure: [sure("w3", "the trams, like,")], unsure: [] }), many, spliced);
    await run({ composition: stack }, { prompt: WORDS_PROMPT, piece_words: 50 }, took.ctx);
    expect(took.calls.find((c) => c.tool === "edit_captions")!.args).toEqual({ name: "show", hide: { "c1:w4": true, "c1:w5": true, "c1:w6": true } });
    const kept = rig(() => ({ sure: [sure("w3", "to try")] , unsure: [] }), many, spliced);
    await run({ composition: stack }, { prompt: WORDS_PROMPT, piece_words: 50 }, kept.ctx);
    expect(kept.calls.filter((c) => c.tool === "edit_captions")).toEqual([]);
    // A voice with no disputes has no list.
    const none = rig(() => ({ sure: [], unsure: [] }));
    await run({ composition: stack }, { prompt: WORDS_PROMPT }, none.ctx);
    expect(none.prompts[0]).not.toContain("Disagreements:");
  });

  it("hears each line with an unsure word again by a vote of windows, and makes what most hear the fix (530)", async () => {
    // Three lines, the clip from 90 s of its file at 10 s of the composition: file seconds are 80 more.
    const LINES = ["Okay.", "I raised my kids.", "Got the biscuit count right through the tea.", "Denver is here.", "Then what."];
    const words = LINES.flatMap((l) => l.split(" "));
    let at = 0;
    const sentences = LINES.map((l) => {
      const n = l.split(" ").length;
      const s = { text: l, start: 10 + at, end: 10 + at + n - 0.5, words: [`c1:w${at}`, `c1:w${at + n - 1}`] };
      at += n;
      return s;
    });
    const heard: Record<number, unknown> = {
      91: { words: [{ text: "I", start: 91, end: 91.2 }, { text: "respect", start: 91.3, end: 91.6 }, { text: "it.", start: 91.6, end: 91.9 }, { text: "Nice!", start: 92, end: 92.4 }], agree: 2, of: 3, readings: ["I respect it. Nice!", "I raised my kids.", "i respect it nice"] },
      95: { words: "Got the biscuit counteracted through the tea.".split(" ").map((t, i) => ({ text: t, start: 95 + i, end: 95.5 + i })), agree: 3, of: 3, readings: [] },
      103: { words: "Denver is here.".split(" ").map((t, i) => ({ text: t, start: 103 + i, end: 103.5 + i })), agree: 2, of: 3, readings: [] },
      106: { words: null, agree: 0, of: 3, readings: ["Then what.", "Den what.", "Ten watt."] },
    };
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    const call: CallTool = async (tool, args) => {
      calls.push({ tool, args });
      if (tool === "narration_brief") return { composition: "show", voices: [{ clip: "c1", file: "show.m4a", start: 10, end: 30, mediaStart: 90, words: words.map((text, i) => ({ id: `c1:w${i}`, text, start: 10 + i, end: 10.5 + i })), sentences }] };
      if (tool === "hear_again") return heard[Number(args.from)];
      return {};
    };
    const unsureOf = (id: string) => ({ id, heard: "x", maybe: null, why: "odd" });
    // Claude: unsure of "raised" and "kids." (one line, heard once), "count", "is" (whose line holds "Denver", which Claude fixed) and "what.".
    const answer = { sure: [sure("w13", "Nathan")], unsure: [unsureOf("w2"), unsureOf("w4"), unsureOf("w8"), unsureOf("w14"), unsureOf("w16")] };
    const out = await run({ composition: stack }, { prompt: WORDS_PROMPT }, { call, ask: async () => ({ ok: true, output: answer }) as never, file: async () => "" });
    expect(calls.filter((c) => c.tool === "hear_again").map((c) => c.args)).toEqual([
      { name: "show", file: "show.m4a", from: 91, to: 94.5 },
      { name: "show", file: "show.m4a", from: 95, to: 102.5 },
      { name: "show", file: "show.m4a", from: 103, to: 105.5 },
      { name: "show", file: "show.m4a", from: 106, to: 107.5 },
    ]);
    // Word for word where as many were heard as shown; else on the run's first word, the rest hidden. Claude's own fix stays.
    expect(calls.filter((c) => c.tool === "edit_word").map((c) => [c.args.id, c.args.text])).toEqual([["w13", "Nathan"], ["w2", "respect"], ["w3", "it."], ["w4", "Nice!"], ["w8", "counteracted"]]);
    expect(calls.filter((c) => c.tool === "edit_captions").map((c) => c.args)).toEqual([{ name: "show", hide: { "c1:w9": true } }]);
    const fixed = (out.fixed as { id: string; data: Record<string, unknown> }[]).slice(1);
    expect(fixed.map((f) => [f.id, f.data.text, f.data.why])).toEqual([
      ["show.m4a:w2", "respect", "heard again: 2 of 3 windows"],
      ["show.m4a:w3", "it.", "heard again: 2 of 3 windows"],
      ["show.m4a:w4", "Nice!", "heard again: 2 of 3 windows"],
      ["show.m4a:w8", "counteracted", "heard again: 3 of 3 windows"],
    ]);
    expect(fixed[3]!.data).toMatchObject({ hidden: ["c1:w9"], heardAgain: true });
    // The unsure words the vote fixed come off; the rest say what was heard.
    const left = out.unsure as { id: string; data: Record<string, unknown> }[];
    expect(left.map((u) => u.id)).toEqual(["show.m4a:w14", "show.m4a:w16"]);
    expect(left[0]!.data.heardAgain).toEqual({ agree: 2, of: 3, text: "Denver is here.", same: true });
    expect(left[1]!.data.heardAgain).toEqual({ agree: 0, of: 3, readings: ["Then what.", "Den what.", "Ten watt."] });
  });

  it("counts Claude's guess as the second vote where no two windows agree, and only for the words it stands for (539)", async () => {
    const LINES = ["Okay.", "was thinking.", "Then what.", "So it goes.", "We ate the cake fast."];
    const words = LINES.flatMap((l) => l.split(" "));
    let at = 0;
    const sentences = LINES.map((l) => {
      const n = l.split(" ").length;
      const s = { text: l, start: 10 + at, end: 10 + at + n - 0.5, words: [`c1:w${at}`, `c1:w${at + n - 1}`] };
      at += n;
      return s;
    });
    const none = (readings: string[]) => ({ words: null, agree: 0, of: 3, readings });
    const heard: Record<number, unknown> = {
      // Run 7's 1504 s: no two windows agree, one hears what Claude guessed.
      91: none(["", "I respect that.", "I respect it."]),
      93: none(["Then what.", "Den what.", "Ten watt."]),
      95: none(["Go it goes.", "No it goes.", ""]),
      // Claude's guess is for "We" alone: "cake" heard "cape" by the same window stays.
      98: none(["They ate the cape fast.", "Thee ate a cake fast.", ""]),
    };
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    const call: CallTool = async (tool, args) => {
      calls.push({ tool, args });
      if (tool === "narration_brief") return { composition: "show", voices: [{ clip: "c1", file: "show.m4a", start: 10, end: 30, mediaStart: 90, words: words.map((text, i) => ({ id: `c1:w${i}`, text, start: 10 + i, end: 10.5 + i })), sentences }] };
      if (tool === "hear_again") return heard[Number(args.from)];
      return {};
    };
    const unsureOf = (id: string, maybe: string | null) => ({ id, heard: "x", maybe, why: "odd" });
    // "was" guessed "I respect it."; "what." with no guess; "So" guessed "Sew", which no window heard; "We" guessed "They".
    const answer = { sure: [], unsure: [unsureOf("w1", "I respect it."), unsureOf("w4", null), unsureOf("w5", "Sew"), unsureOf("w8", "They")] };
    const out = await run({ composition: stack }, { prompt: WORDS_PROMPT }, { call, ask: async () => ({ ok: true, output: answer }) as never, file: async () => "" });
    expect(calls.filter((c) => c.tool === "hear_again").map((c) => c.args.from)).toEqual([91, 93, 95, 98]);
    expect(calls.filter((c) => c.tool === "edit_word").map((c) => [c.args.id, c.args.text])).toEqual([["w1", "I respect it."], ["w8", "They"]]);
    expect(calls.filter((c) => c.tool === "edit_captions").map((c) => c.args)).toEqual([{ name: "show", hide: { "c1:w2": true } }]);
    expect((out.fixed as { id: string; data: Record<string, unknown> }[]).map((f) => [f.id, f.data.why])).toEqual([
      ["show.m4a:w1", "heard again: 1 of 3 windows and Claude's reading"],
      ["show.m4a:w8", "heard again: 1 of 3 windows and Claude's reading"],
    ]);
    // No guess, or no window hearing it: as before, every reading listed and nothing changed.
    const left = out.unsure as { id: string; data: Record<string, unknown> }[];
    expect(left.map((u) => u.id)).toEqual(["show.m4a:w4", "show.m4a:w5"]);
    expect(left[0]!.data.heardAgain).toEqual({ agree: 0, of: 3, readings: ["Then what.", "Den what.", "Ten watt."] });
    expect(left[1]!.data.heardAgain).toEqual({ agree: 0, of: 3, readings: ["Go it goes.", "No it goes.", ""] });
  });

  it("lists every window's reading of a disagreement no two windows agreed on (530)", async () => {
    const disputes = [{ kind: "gap", from: 1, to: 3, kept: ["c1:w1", "c1:w2"], readings: { whisper: "", parakeet: "Denver said", "whisper again 1": "Nathan said", "whisper again 2": "", "whisper again 3": "Matt is sad" } }];
    const r = rig(() => ({ sure: [sure("w1", "Nathan said")], unsure: [] }), TEXT, disputes);
    await run({ composition: stack }, { prompt: WORDS_PROMPT }, r.ctx);
    expect(r.prompts[0]).toContain('kept "Denver said" (w1–w2), the other heard nothing; heard again, no two windows agreed: "Nathan said" / "Matt is sad"');
    // Writing a window's reading on the first kept word is the other reading taken: the rest of the kept words go.
    expect(r.calls.find((c) => c.tool === "edit_captions")!.args).toEqual({ name: "show", hide: { "c1:w2": true } });
  });

  it("is registered, and its default prompt says nothing of stand-up", () => {
    const n = BUILTINS.find((b) => b.id === "check-words")!;
    expect(n.lane).toBe("agent");
    expect(JSON.stringify([n.about, n.params])).not.toMatch(/laugh|performer|\bhost\b|joke|punchline|premise|comedian|stand-up/i);
  });
});
