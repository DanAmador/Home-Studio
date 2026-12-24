import { availableParallelism } from "node:os";
import type { FilmData } from "@homestudio/contract/tracks";
import { describe, expect, it } from "vitest";
import type { Ask, CallTool, Ref } from "../src/workflows/nodes";
import whoSaidNode from "../src/workflows/nodes/who-said";
import { DRAWS, givenTo, linesOf, LOOKS, OFF, ON_SCREEN_PROMPT, relabel, run, type Seeing, stageAt, timesOf, type Word } from "../src/workflows/nodes/check-on-screen";

/**
 * The check-on-screen node (comedy-pass 508) on a who-said track written out here, a people track of three on stage and a stub Claude:
 * a line starts where the label changes and at each sentence; frames stay inside the line; each look's picture is drawn with the people left to right; a look Claude is
 * sure of that names someone else on stage relabels the line (one track edit a line), an unsure one or one naming who-said's own label
 * doesn't; the shots are planned again over a cut whose recording has a plan; at most 10 cuts a Claude call; no prompt, no change.
 */

const REC = "show/night.mp4";
const SECONDS = 600;
const w = (n: number, text: string, start: number, end: number, label: string): Word => ({ id: `who-said-w${n}`, text, start, end, label });
// The host's line, a jab said into the host's mic (who-said gives it to the host), then the host again; the host's question given to P3.
const WORDS: Word[] = [
  w(1, "I", 10, 10.2, "P2"),
  w(2, "was", 10.2, 10.5, "P2"),
  w(3, "scared.", 10.5, 11, "P2"),
  w(4, "Not", 11.4, 11.6, "P2"),
  w(5, "here.", 11.6, 12, "P2"),
  w(6, "Alright,", 12.5, 12.9, "P2"),
  w(7, "so", 12.9, 13, "P2"),
  w(8, "what", 13, 13.3, "P2"),
  w(9, "advice?", 13.3, 14, "P3"),
  w(10, "Leave", 14.2, 14.6, "P3"),
  w(11, "him.", 14.6, 15, "P3"),
];
/** Three people standing still, left to right P1, P2, P3, sampled 5 times a second. */
const FILM: FilmData = {
  fps: 30,
  width: 1920,
  height: 1080,
  parameters: {},
  rows: Array.from({ length: SECONDS * 5 }, (_, i) => ({ frame: i * 6, regions: { P3: [1500, 300, 300, 700], P1: [200, 300, 300, 700], P2: [850, 300, 300, 700] } })),
};

function engine(o: { shots?: boolean; words?: Word[] } = {}) {
  const calls: { name: string; args: Record<string, any> }[] = [];
  const call: CallTool = async (name, args) => {
    calls.push({ name, args: args as Record<string, any> });
    if (name === "recording_tracks") return { recording: REC, seconds: SECONDS, tracks: [{ id: "transcript", kind: "words", labels: [] }, { id: "who-said", kind: "segments", labels: [] }, ...(o.shots ? [{ id: "shots", kind: "segments", labels: [] }] : [])] };
    if (name === "timeline") return { width: 1920, height: 1080, scenes: [], audio: { tracks: [{ n: 1, label: "A1", clips: [{ id: "a", recording: REC, start: 0, duration: SECONDS, mediaStart: 0, volume: 1 }] }] } };
    if (name === "track_query") {
      const q = (args as { query: { in: { before: number; after: number } } }).query;
      const [a, b] = [-q.in.before, SECONDS + q.in.after];
      return { spans: (o.words ?? WORDS).filter((x) => x.start >= a && x.end <= b).map((x) => ({ start: x.start, end: x.end, label: x.label, ids: [x.id], words: x.text })) };
    }
    if (name === "edit_tracks" || name === "plan_shots") return {};
    throw new Error(`unexpected tool ${name}`);
  };
  const drawn: { video: string; times: number[]; out: string }[] = [];
  const seeing: Seeing = { people: async () => FILM, draw: async (video, look, out) => void drawn.push({ video, times: look.times, out }) };
  return { call, calls, drawn, seeing };
}

const cut = (id: string, from: number, to: number): Ref => ({ kind: "cut", id, data: { source: "night", name: id, from, to, recording: REC } });
const looksIn = (prompt: string) => [...prompt.matchAll(/Look (L\d+) at ([\d.]+) s: picture \S+; columns left to right ([^;]+); who-said (\S+): "(.*)"/g)].map((m) => ({ id: m[1]!, at: Number(m[2]), columns: m[3]!, label: m[4]!, words: m[5]! }));

describe("check-on-screen", () => {
  it("looks at a whole composition once, with no clip picked, relabels its lines and passes the composition (and its tracks) on (524)", async () => {
    const e = engine({ shots: true });
    const prompts: string[] = [];
    const ask: Ask = async (prompt) => {
      prompts.push(prompt);
      const at = (words: string) => looksIn(prompt).find((l) => l.words === words)!.id;
      return { ok: true, output: { looks: [{ look: at("Not here."), who: "P1", sure: true, why: "P1 holds the mic at his mouth" }] } };
    };
    const night: Ref = { kind: "composition", id: "night" };
    const tracks: Ref = { kind: "tracks", id: REC };
    const out = await run({ composition: night, tracks }, { prompt: ON_SCREEN_PROMPT }, { call: e.call, ask, file: async () => "/v/night.mp4" }, e.seeing);
    expect(out).toEqual({ composition: night, tracks });
    expect(prompts).toHaveLength(1);
    expect(e.calls.filter((c) => c.name === "edit_tracks")).not.toHaveLength(0);
    // The whole recording's shots are planned later, by Finish shorts, per cut.
    expect(e.calls.some((c) => c.name === "plan_shots")).toBe(false);
  });

  it("Who said each line takes a recording's tracks: the composition that plays it whole, found once and passed on with the tracks (524)", async () => {
    const e = engine();
    const tracks: Ref = { kind: "tracks", id: REC };
    const inputs = { tracks };
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    await whoSaidNode.before!(inputs, {}, async (name, args) => {
      if (name === "who_said") return void calls.push({ name, args: args as Record<string, unknown> });
      return name === "library" ? { folders: [] } : e.call(name, args);
    });
    expect(calls.map((c) => c.args)).toEqual([{ name: "night" }]);
    expect(whoSaidNode.outputs(null, inputs, e.call)).toEqual({ composition: { kind: "composition", id: "night", data: { recording: REC } }, tracks });
  });

  it("starts a line where the label changes and at each sentence", () => {
    expect(linesOf(WORDS).map((l) => [l.label, l.words.map((x) => x.text).join(" ")])).toEqual([
      ["P2", "I was scared."],
      ["P2", "Not here."],
      ["P2", "Alright, so what"],
      ["P3", "advice?"],
      ["P3", "Leave him."],
    ]);
  });

  it("ends a line where check-joke ends a sentence: a 0.5 s pause inside one label's run", () => {
    const ws = [["you", 0, 0.3], ["know,", 0.3, 0.6], ["you", 0.7, 0.9], ["can", 0.9, 1.1], ["spend", 1.1, 1.5], ["with", 1.5, 1.8], ["That's", 2.4, 2.7], ["not", 2.7, 2.9], ["bad", 2.9, 3.1], ["advice,", 3.1, 3.5], ["right?", 3.5, 3.9]] as const;
    const lines = linesOf(ws.map(([text, a, b], i) => w(i, text, a, b, "P1")));
    expect(lines.map((l) => l.words.map((x) => x.text).join(" "))).toEqual(["you know, you can spend with", "That's not bad advice, right?"]);
  });

  it("looks 0.3 s into a line, three frames over 0.4 s, from the middle of a shorter line and never past its end", () => {
    const [scared] = linesOf(WORDS);
    expect(timesOf(scared!, 0.3, 3, 0.4)).toEqual([10.3, 10.5, 10.7]);
    expect(timesOf({ label: "P1", words: [w(20, "Yes.", 30, 30.4, "P1")] }, 0.3, 3, 0.4)).toEqual([30.2, 30.3, 30.4]);
  });

  it("puts the people left to right, each one's head and shoulders inside the picture", () => {
    const { people, tiles } = stageAt(FILM, [10, 10.2]);
    expect(people).toEqual(["P1", "P2", "P3"]);
    expect(tiles[0]).toEqual([
      [193, 284, 315, 315],
      [843, 284, 315, 315],
      [1493, 284, 315, 315],
    ]);
  });

  it("relabels a line Claude is sure is someone else's, one track edit a line, and leaves the rest", async () => {
    const e = engine();
    const prompts: string[] = [];
    const ask: Ask = async (prompt) => {
      prompts.push(prompt);
      const looks = looksIn(prompt);
      const at = (words: string) => looks.find((l) => l.words === words)!.id;
      return {
        ok: true,
        output: {
          looks: [
            { look: at("Not here."), who: "P1", sure: true, why: "P1 holds the mic at his mouth" },
            { look: at("advice?"), who: "P2", sure: true, why: "the host asks" },
            { look: at("Leave him."), who: "P1", sure: false, why: "can't tell" },
            { look: at("I was scared."), who: "P2", sure: true, why: "as who-said" },
            { look: at("Alright, so what"), who: "P9", sure: true, why: "nobody on stage" },
          ],
        },
      };
    };
    const out = await run({ cut: [cut("c1", 5, 20)] }, { prompt: ON_SCREEN_PROMPT }, { call: e.call, ask, file: async () => "/v/night.mp4" }, e.seeing);
    expect(prompts).toHaveLength(1);
    expect(looksIn(prompts[0]!).map((l) => [l.at, l.columns, l.label])).toEqual([
      [10.3, "P1, P2, P3", "P2"],
      [11.7, "P1, P2, P3", "P2"],
      [12.8, "P1, P2, P3", "P2"],
      [13.6, "P1, P2, P3", "P3"],
      [14.5, "P1, P2, P3", "P3"],
    ]);
    expect(e.drawn.map((d) => d.video)).toEqual(Array(5).fill("/v/night.mp4"));
    expect(prompts[0]).toContain(e.drawn[0]!.out);
    const edits = e.calls.filter((c) => c.name === "edit_tracks").map((c) => c.args);
    expect(edits).toEqual([
      {
        folder: "show",
        file: "night.mp4",
        segments: { "who-said": { "who-said-w4": { removed: true }, "who-said-w5": { removed: true } } },
        added: { "who-said": [ { label: "P1", start: 11.4, end: 11.6, title: "Not", tags: ["on-screen"] }, { label: "P1", start: 11.6, end: 12, title: "here.", tags: ["on-screen"] } ] },
      },
      {
        folder: "show",
        file: "night.mp4",
        segments: { "who-said": { "who-said-w9": { removed: true } } },
        added: { "who-said": [{ label: "P2", start: 13.3, end: 14, title: "advice?", tags: ["on-screen"] }] },
      },
    ]);
    // No shots plan on the recording: the next step's Follow speakers plans from the fixed lines.
    expect(e.calls.some((c) => c.name === "plan_shots")).toBe(false);
    const data = (out.cut as Ref[])[0]!.data!;
    expect(data.onScreen).toEqual({
      looked: 5,
      moved: [
        { at: 11.4, words: "Not here.", was: "P2", now: "P1", why: "P1 holds the mic at his mouth" },
        { at: 13.3, words: "advice?", was: "P3", now: "P2", why: "the host asks" },
      ],
    });
  });

  it("gives a line nobody on stage says to off when Claude is sure of it, and only then (comedy-pass 538)", async () => {
    expect(OFF).toBe("off");
    expect(ON_SCREEN_PROMPT).toContain('"off" when nobody in the picture is saying it');
    const e = engine();
    // Run 7's 1504 s: an off-camera "I respect it. Nice!" after Kira's line, Kira's mic down and mouth shut.
    const ask: Ask = async (prompt) => {
      const looks = looksIn(prompt);
      const at = (words: string) => looks.find((l) => l.words === words)!.id;
      return {
        ok: true,
        output: {
          looks: [
            { look: at("Leave him."), who: "off", sure: true, why: "every mouth closed, P3's mic down" },
            { look: at("advice?"), who: "off", sure: false, why: "P2's face turned away" },
          ],
        },
      };
    };
    const out = await run({ cut: [cut("c1", 5, 20)] }, { prompt: ON_SCREEN_PROMPT }, { call: e.call, ask, file: async () => "/v/night.mp4" }, e.seeing);
    expect(e.calls.filter((c) => c.name === "edit_tracks").map((c) => c.args)).toEqual([
      {
        folder: "show",
        file: "night.mp4",
        segments: { "who-said": { "who-said-w10": { removed: true }, "who-said-w11": { removed: true } } },
        added: { "who-said": [ { label: "off", start: 14.2, end: 14.6, title: "Leave", tags: ["on-screen"] }, { label: "off", start: 14.6, end: 15, title: "him.", tags: ["on-screen"] } ] },
      },
    ]);
    expect((out.cut as Ref[])[0]!.data!.onScreen).toEqual({ looked: 5, moved: [{ at: 14.2, words: "Leave him.", was: "P3", now: "off", why: "every mouth closed, P3's mic down" }] });
  });

  it("takes off though it isn't a column, but not for a line who-said already gives to off, nor another name not on stage", () => {
    const look = (id: string, label: string) => ({ id, line: { label, words: [w(1, "Nice!", 1, 1.4, label)] }, people: ["P1", "P2"] });
    const looks = [look("L1", "P1"), look("L2", "off"), look("L3", "P1"), look("L4", "off")];
    const given = givenTo(looks, [
      { look: "L1", who: "off", sure: true, why: "mouths shut" },
      { look: "L2", who: "off", sure: true, why: "as who-said" },
      { look: "L3", who: "room", sure: true, why: "not a label" },
      { look: "L4", who: "P2", sure: true, why: "P2 at the mic" },
    ]);
    expect([...given].map(([l, v]) => [l.id, v.who])).toEqual([
      ["L1", "off"],
      ["L4", "P2"],
    ]);
  });

  it("leaves shot planning to Plan shots: a relabelled cut is not planned here even with a plan", async () => {
    const e = engine({ shots: true });
    const ask: Ask = async (prompt) => ({ ok: true, output: { looks: looksIn(prompt).filter((l) => l.words === "advice?").map((l) => ({ look: l.id, who: "P2", sure: true, why: "asks" })) } });
    await run({ cut: [cut("c1", 5, 20), cut("c2", 300, 310)] }, { prompt: ON_SCREEN_PROMPT }, { call: e.call, ask, file: async () => "/v/night.mp4" }, e.seeing);
    expect(e.calls.filter((c) => c.name === "edit_tracks")).not.toHaveLength(0);
    expect(e.calls.some((c) => c.name === "plan_shots")).toBe(false);
  });

  it("asks once for up to 10 cuts", async () => {
    const e = engine();
    let asked = 0;
    const ask: Ask = async () => (asked++, { ok: true, output: { looks: [] } });
    const cuts = Array.from({ length: 12 }, (_, i) => cut(`c${i}`, 5, 20));
    const out = await run({ cut: cuts }, { prompt: ON_SCREEN_PROMPT }, { call: e.call, ask, file: async () => "/v/night.mp4" }, e.seeing);
    expect(asked).toBe(2);
    expect((out.cut as Ref[]).map((c) => (c.data!.onScreen as { looked: number }).looked)).toEqual(Array(12).fill(5));
  });

  it("asks a whole recording in groups of LOOKS side by side, and relabels what each group saw (785)", async () => {
    // Two and a half groups of one-word sentences, all the host's; the first of each group is really P1's.
    const n = Math.floor(LOOKS * 2.5);
    const e = engine({ words: Array.from({ length: n }, (_, i) => w(i, `Line${i}.`, 5 + i * 1.5, 5.8 + i * 1.5, "P2")) });
    const asked: string[][] = [];
    let open = 0;
    let all!: () => void;
    const together = new Promise<void>((go) => (all = go));
    const ask: Ask = async (prompt) => {
      const looks = looksIn(prompt);
      asked.push(looks.map((l) => l.words));
      // No group is answered until all three are asked: one after the other would hang here.
      if (++open === 3) all();
      await together;
      return { ok: true, output: { looks: [{ look: looks[0]!.id, who: "P1", sure: true, why: "mic" }] } };
    };
    await run({ composition: { kind: "composition", id: "night" } }, { prompt: ON_SCREEN_PROMPT }, { call: e.call, ask, file: async () => "/v/night.mp4" }, e.seeing);
    expect(asked.map((a) => a.length).sort((x, y) => y - x)).toEqual([LOOKS, LOOKS, n - 2 * LOOKS]);
    expect(new Set(asked.flat()).size).toBe(n);
    expect(e.calls.filter((c) => c.name === "edit_tracks")).toHaveLength(3);
  });

  it("draws several pictures at a time, never more than DRAWS, over all the groups together", async () => {
    const e = engine();
    let [now, peak, drawn] = [0, 0, 0];
    const seeing: Seeing = {
      people: e.seeing.people,
      draw: async () => {
        peak = Math.max(peak, ++now);
        await new Promise((go) => setTimeout(go, 2));
        now--;
        drawn++;
      },
    };
    let drawnAtAsk = 0;
    const ask: Ask = async () => ((drawnAtAsk ||= drawn), { ok: true, output: { looks: [] } });
    const cuts = Array.from({ length: 12 }, (_, i) => cut(`c${i}`, 5, 20));
    await run({ cut: cuts }, { prompt: ON_SCREEN_PROMPT }, { call: e.call, ask, file: async () => "/v/night.mp4" }, seeing);
    expect(drawn).toBe(60);
    expect(DRAWS).toBeLessThanOrEqual(Math.max(1, Math.floor(availableParallelism() / 2)));
    expect(peak).toBe(DRAWS);
    // The first group is asked once its own pictures are drawn, not after every group's.
    expect(drawnAtAsk).toBeGreaterThanOrEqual(50);
    expect(drawnAtAsk).toBeLessThan(60);
  });

  it("asks two groups of cuts at the same time, reads the timeline once, and gives a line both saw away once", async () => {
    const e = engine();
    const waiting: (() => void)[] = [];
    // Neither question is answered until both are asked: one group after the other would hang here.
    const ask: Ask = async (prompt) => {
      await new Promise<void>((go) => {
        waiting.push(go);
        if (waiting.length === 2) waiting.forEach((w) => w());
      });
      return { ok: true, output: { looks: looksIn(prompt).filter((l) => l.words === "advice?").map((l) => ({ look: l.id, who: "P2", sure: true, why: "asks" })) } };
    };
    const cuts = Array.from({ length: 12 }, (_, i) => cut(`c${i}`, 5, 20));
    const out = await run({ cut: cuts }, { prompt: ON_SCREEN_PROMPT }, { call: e.call, ask, file: async () => "/v/night.mp4" }, e.seeing);
    expect(e.calls.filter((c) => c.name === "timeline")).toHaveLength(1);
    expect(e.calls.filter((c) => c.name === "edit_tracks")).toHaveLength(1);
    expect((out.cut as Ref[]).flatMap((c) => (c.data!.onScreen as { moved: unknown[] }).moved)).toHaveLength(1);
  });

  it("passes the cuts through with an empty prompt, and fails without an agent", async () => {
    const e = engine();
    const cuts = [cut("c1", 5, 20)];
    expect(await run({ cut: cuts }, { prompt: "" }, { call: e.call, ask: null, file: async () => "" }, e.seeing)).toEqual({ cut: cuts });
    expect(e.calls).toEqual([]);
    await expect(run({ cut: cuts }, { prompt: ON_SCREEN_PROMPT }, { call: e.call, ask: null, file: async () => "" }, e.seeing)).rejects.toThrow(/no agent/);
  });

  it("gives a relabelled segment a title of at most 300 characters, and none when it has no words (comedy-pass 512)", async () => {
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const call = (async (name: string, args: Record<string, unknown>) => (calls.push({ name, args }), {})) as unknown as CallTool;
    const long = "word ".repeat(100).trim();
    await relabel(call, REC, { label: "P2", words: [w(1, long, 10, 40, "P2"), w(2, " ", 40, 41, "P2")] } as never, "P1");
    const added = (calls[0]!.args.added as Record<string, { title?: string }[]>)["who-said"]!;
    expect(added[0]!.title!.length).toBeLessThanOrEqual(300);
    expect(added[0]!.title!.endsWith("…")).toBe(true);
    expect(added[1]).not.toHaveProperty("title");
  });
});
