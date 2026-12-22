import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { QueryAnswer } from "@homestudio/contract/tracks";
import findMoments from "../configurations/parts/workflows/find-moments.json";
import type { Ask, CallTool, Inputs, Ref, RunContext } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { CHECK_PROMPT, run as check } from "../src/workflows/nodes/check-reads-alone";
import { PICK_PROMPT, run as pickUnits } from "../src/workflows/nodes/pick-units";

/**
 * The pick-units node (pick-shorts made generic, gig-stress-test 333) with Comedian set's stand-up params, then check-reads-alone, as
 * pick-shorts was one node of both: read per performer (ticket 304), on bits and scores written out here and a stub Claude: two comedians
 * and a host, `per_group` 2 by `performer` gives each comedian their own top half and two picks, the host is left out, a bit that names no
 * performer is "unknown" and stays, and with no `per_group` the whole set is read as before. The same picks as pick-shorts made. Then the
 * check alone, a tutorial picked by setup and payoff on a score that isn't laughs, and no stand-up word in the shared nodes.
 * The nodes' runs are called directly with the saved queries answered by hand.
 */

/** Find moments' Stand-up preset's pick and check params (Comedian set's, 495): the stand-up marks, curve, score and prompts, without its per-performer grouping. */
const params = (id: string) => findMoments.presets.find((p) => p.id === "stand-up")!.nodes!.find((n) => n.id === id)!.params as Record<string, unknown>;
const { group_by: _group, per_group: _per, skip: _skip, ...SET } = params("pick");
const CHECK = params("check");
/** pick-units, then check-reads-alone on what it picked (none with no prompt), the dropped of both on one list. */
const both = async (inputs: Inputs, p: Record<string, unknown>, ctx: RunContext): Promise<Inputs> => {
  const picked = await pickUnits({ tracks: inputs.tracks!, segments: inputs.bits! }, p, ctx);
  if (p.prompt === "") return { bit: picked.units!, dropped: picked.dropped! };
  const checked = await check({ units: picked.units!, tracks: inputs.tracks!, dropped: picked.dropped! }, CHECK, ctx);
  return { bit: checked.units!, dropped: checked.dropped! };
};
const run = both;

const REC = "gig/h1.wav";
/** id, performer, seconds long, rank in the whole set (1 is the best). */
const BITS: [string, string | undefined, number, number][] = [
  ["h-1", "host", 30, 1],
  ["h-2", "Host", 30, 2],
  ["e-1", "Juni", 30, 3],
  ["e-2", "Juni", 30, 8],
  ["e-3", "Juni", 30, 4],
  ["e-4", "Juni", 30, 10],
  ["m-1", "Kira", 30, 5],
  ["m-2", "Kira", 30, 6],
  ["m-3", "Kira", 30, 7],
  ["m-4", "Kira", 5, 9],
  ["u-1", undefined, 30, 11],
];
const refs: Ref[] = BITS.map(([id, performer, seconds], i) => ({ kind: "bit", id, data: { recording: REC, track: "bits", title: `Bit ${id}`, from: i * 100, to: i * 100 + seconds, ...(performer ? { performer } : {}) } }));
const inputs = { tracks: { kind: "tracks", id: REC } as Ref, bits: refs };

const call: CallTool = async (name, args) => {
  // The laughs the ends are read on (an ad-hoc query) and the recording's tracks (none with words, so an end stays where the bit has it) answer nothing here.
  if (name === "track_query" && !(args as { handle?: string }).handle) return { count: 0, spans: [] } as unknown as QueryAnswer;
  if (name === "track_query") return { count: BITS.length, spans: BITS.map(([id, , , rank]) => ({ ids: [id], rank, scores: { laughsPerMinute: 12 - rank } })) } as unknown as QueryAnswer;
  if (name === "track_lines") return { lines: ["1 0:00 hello"], truncated: false };
  if (name === "recording_tracks") return { tracks: [] };
  throw new Error(`unexpected ${name}`);
};
const prompts: string[] = [];
const checks: string[] = [];
const schemas: { properties: { picks: { maxItems: number } } }[] = [];
/** Claude takes every bit it is offered, in the order of the rows, and its check (ticket 328) finds nothing missing. */
const everything: Ask = async (text, schema) => {
  if ((schema as { required: string[] }).required[0] === "units") {
    checks.push(text);
    return { ok: true, output: { units: [] } } as never;
  }
  prompts.push(text);
  schemas.push(schema as never);
  const rows = (/Bits \(.*\):\n([\s\S]*?)\nPick up/.exec(text)?.[1] ?? "").split("\n");
  return { ok: true, output: { picks: rows.map((r) => ({ unit: r.split(" | ")[0], reason: "good" })) } } as never;
};
const pick = async (params: Record<string, unknown>, ask: Ask | null = everything) => (await run(inputs, { ...SET, min_s: 15, count: 3, skip: ["host"], ...params }, { call, ask, file: async () => "" })).bit as Ref[];
const per = (n: number) => ({ group_by: "performer", per_group: n });
const shape = (bits: Ref[]) => bits.map((b) => [b.id, b.data!.performer]);

describe("the pick-units node with Comedian set's params, per performer", () => {
  it("picks up to per_performer for each performer from their own top half, the host left out, in one pick call and one check", async () => {
    prompts.length = 0;
    checks.length = 0;
    const bits = await pick(per(2));
    // Juni's four bits rank 1..4 among hers (3, 4, 8, 10 overall): the top half is e-1 and e-3. Kira's long three (5, 6, 7) give m-1 and m-2 (m-4 is too short); the host's two are gone.
    expect(shape(bits)).toEqual([["e-1", "Juni"], ["e-3", "Juni"], ["m-1", "Kira"], ["m-2", "Kira"], ["u-1", "unknown"]]);
    expect(prompts).toHaveLength(1);
    expect(checks).toHaveLength(1);
    // The prompt says per performer, names the column, and offers no host bit.
    expect(prompts[0]).toContain("Pick up to 2 bits for each performer");
    expect(prompts[0]).toContain("stands alone, laugh score z, performer)");
    expect(prompts[0]).toMatch(/e-1 \| Bit e-1 \| .* \| unknown \| Juni \| rank 1 of 4/);
    expect(prompts[0]).not.toMatch(/h-[12] \|/);
    expect(schemas[0]!.properties.picks.maxItems).toBe(5);
  });

  it("cuts a performer's picks to per_performer when Claude gives more, and keeps a bit with no performer", async () => {
    const bits = await pick(per(1));
    expect(shape(bits)).toEqual([["e-1", "Juni"], ["m-1", "Kira"], ["u-1", "unknown"]]);
  });

  it("matches skip in any case, and leaves nobody out when it is empty", async () => {
    expect((await pick({ ...per(1), skip: ["KIRA", "juni"] })).map((b) => b.id)).toEqual(["h-1", "u-1"]);
    expect((await pick({ ...per(1), skip: [] })).map((b) => b.id)).toEqual(["h-1", "e-1", "m-1", "u-1"]);
  });

  it("picks by laugh score, no Claude, per performer when the prompt is empty", async () => {
    expect(shape(await pick({ ...per(2), prompt: "" }, null))).toEqual([["e-1", "Juni"], ["e-3", "Juni"], ["m-1", "Kira"], ["m-2", "Kira"], ["u-1", "unknown"]]);
  });

  it("reads the whole set as before without per_group", async () => {
    prompts.length = 0;
    const bits = await pick({ count: 3 });
    // The top half of 11 is 6 bits (ranks 1 to 6): the host's two, Juni's two, Kira's two; Claude is offered those and the first 3 stand.
    expect(prompts[0]).toContain("Pick up to 3 bits for 9:16 shorts");
    expect(prompts[0]).toContain("top half of the recording.");
    expect(prompts[0]).toContain("stands alone, laugh score z)");
    expect(bits.map((b) => b.id)).toEqual(["h-1", "h-2", "e-1"]);
    // A bit keeps the performer the prep gave it, and none is added.
    expect(bits.map((b) => b.data!.performer)).toEqual(["host", "Host", "Juni"]);
    expect(refs.find((r) => r.id === "u-1")!.data).not.toHaveProperty("performer");
  });
});

/**
 * A short's edges (ticket 317), on words and laughs written out here: a bit of 400 to 460 s, min_s 15, tail_s 3 and a fake of the lines, the phrase
 * query and the laughs query over them. The words come in runs of four (a line each) half a second apart; the laughs are answered above the bar asked.
 */
describe("the pick-units node with Comedian set's params, a short's start and end", () => {
  const run4 = (id: number, at: number): [number, number][] => [0, 1, 2, 3].map((k) => [id + k, at + k * 0.5]);
  /** Runs at 425, 430, 433 and 441 (the punchline), then the next line at `next`, then one at 452 that ends at 453.9. */
  const words = (next: number): [number, number][] => [...run4(0, 425), ...run4(4, 430), ...run4(8, 433), ...run4(12, 441), ...run4(16, next), ...run4(20, 452)].filter(([, t]) => t < 460);
  const fake = (spoken: [number, number, string?, number?][], laughs: [number, number, number][], ids = ["fits"]): CallTool => async (name, args) => {
    const a = args as { handle?: string; from?: number; to?: number; gap?: number; query?: { op: string; on?: number; text?: string } };
    const w = spoken.map(([i, start, text, len]) => ({ id: `w${i}`, text: text ?? `X${i}`, start, end: start + (len ?? 0.4) }));
    if (name === "recording_tracks") return { tracks: [{ id: "words", kind: "words" }] };
    if (name === "track_query" && a.handle) return { count: ids.length * 2, spans: ids.map((id, i) => ({ ids: [id], rank: i + 1, scores: {} })) };
    if (name === "track_query" && a.query!.op === "mergeGaps") return { count: 0, spans: laughs.filter(([, , peak]) => peak >= (a.query as unknown as { of: { on: number } }).of.on).map(([start, end, peak]) => ({ start, end, peak })) };
    if (name === "track_query") {
      const phrase = a.query!.text!.split(" ");
      const at = w.findIndex((_, i) => phrase.every((t, k) => w[i + k]?.text === t));
      const hit = w.slice(at, at + phrase.length);
      return { count: 1, spans: at < 0 ? [] : [{ ids: hit.map((x) => x.id), start: hit[0]!.start, end: hit.at(-1)!.end }] };
    }
    if (name === "track_lines") {
      const lines: typeof w[] = [];
      for (const x of w) { const l = lines.at(-1); if (l && x.start - l.at(-1)!.end < (a.gap ?? 1) && !/[.?!]$/.test(l.at(-1)!.text)) l.push(x); else lines.push([x]); }
      const kept = lines.filter((l) => l[0]!.start >= (a.from ?? 0) && l[0]!.start < (a.to ?? Infinity));
      return { lines: kept.map((l, n) => `${n} 0:00 ${l.map((x) => `${x.id}:${x.text}`).join(" ")}`) };
    }
    throw new Error(`unexpected ${name}`);
  };
  const bit: Ref = { kind: "bit", id: "fits", data: { recording: REC, track: "bits", title: "fits", from: 400, to: 460 } };
  /** Claude picks `picks` and its check (ticket 328) answers `verdicts` in turn (nothing missing when they run out); every ask is kept. */
  const asked: { text: string; check: boolean }[] = [];
  const claude = (picks: Record<string, unknown>[], verdicts: unknown[][] = []): Ask => async (text, schema) => {
    const check = (schema as { required: string[] }).required[0] === "units";
    asked.push({ text, check });
    return { ok: true, output: check ? { units: verdicts.shift() ?? [] } : { picks: picks.map((p) => ({ reason: "r", ...p })) } } as never;
  };
  const go = async (spoken: [number, number, string?, number?][], laughs: [number, number, number][], premise: string | null) =>
    (await run({ tracks: { kind: "tracks", id: REC } as Ref, bits: [bit] }, { ...SET, count: 1 }, { call: fake(spoken, laughs), ask: claude([{ unit: "fits", premise }]), file: async () => "" })).bit as Ref[];

  it("keeps a premise 30 s into a bit that fits, and ends before the next line when that starts right after the last laugh", async () => {
    // The laugh over 443 to 445; the next line's first word is at 445.6.
    const [out] = await go(words(445.6), [[443, 445, 0.6]], "w4");
    expect(out!.data).toMatchObject({ start: 430, to: 445.6 });
  });

  it("ends on the last laugh above the bar plus tail_s, a softer laugh after it left", async () => {
    // The next line is at 450, so the end is 445 + 3; a laugh at 452 under the bar doesn't move it.
    const [out] = await go(words(450), [[436, 437, 0.9], [443, 445, 0.6], [452, 454, 0.1]], "w4");
    expect(out!.data).toMatchObject({ start: 430, to: 448 });
  });

  it("with no laugh in the short, ends at the end of the last word before the bit's end", async () => {
    // The only laugh is before the start.
    const [out] = await go(words(450), [[426, 427, 0.9]], "w4");
    expect(out!.data!.to).toBeCloseTo(453.9, 5);
  });

  it("keeps the bit's own end where moving it would leave a short under min_s, for a cut that ignores data.to (ticket 325)", async () => {
    // A start at 444.9 has no laugh after it (the laugh ends at 444.5), so the end would be the last word's 453.9 and the short 9 s: the bit's 460 stays, 15.1 s.
    const [out] = await go(words(444.9), [[442.5, 444.5, 0.6]], "w16");
    expect(out!.data).toMatchObject({ start: 444.9, to: 460 });
  });

  /** Ticket 324. A bit of 400 to 460 s with no start named (so 400), min_s 15, tail_s 3; a laugh at 437.6 to 441, the punchline "GTA." before it. */
  const punch: [number, number, string?, number?][] = [[0, 436, "I"], [1, 436.5, "bought"], [2, 437, "GTA.", 0.5]];
  const laugh: [number, number, number] = [437.6, 441, 0.8];
  const ends = async (spoken: [number, number, string?, number?][], laughs: [number, number, number][]) => (await go(spoken, laughs, null))[0]!.data!.to as number;

  it("keeps a sentence that starts over the laugh and ends right after it (a tag), the word the laugh stretched cutting nothing, and ends just after its last word", async () => {
    // "You" is stretched over the laugh (438.2 to 441.2) and "school." too (442.1 to 444.6, really 442.5); the next line is at 447.
    const spoken: [number, number, string?, number?][] = [...punch, [3, 438.2, "You", 3], [4, 441.3, "told"], [5, 441.7, "me"], [6, 442.1, "school.", 2.5], [7, 447, "Next"], [8, 447.5, "bit."]];
    expect(await ends(spoken, [laugh])).toBeCloseTo(443.5, 5);
  });

  it("ends on the tag's own laugh, and before the next line, when the tag has one", async () => {
    const spoken: [number, number, string?, number?][] = [...punch, [3, 438.2, "You", 3], [4, 441.3, "told"], [5, 441.7, "me"], [6, 442.1, "school.", 0.4], [7, 447, "Next"], [8, 447.5, "bit."]];
    expect(await ends(spoken, [laugh, [443, 445, 0.7]])).toBeCloseTo(447, 5);
  });

  it("cuts before a sentence that starts over the laugh and does not end soon after it, not inside it", async () => {
    // "And" starts at 439 and the sentence is not over until 449, 8 s after the laugh; the first word at or after 440.5 would have left it half said.
    const spoken: [number, number, string?, number?][] = [...punch, ...[...Array(21).keys()].map((k): [number, number, string?, number?] => [3 + k, 439 + k * 0.5, k === 20 ? "end." : `y${k}`])];
    expect(await ends(spoken, [laugh])).toBeCloseTo(439, 5);
  });

  it("ends on the last real laugh that leaves min_s, not on a murmur after it, and on the murmur when no real laugh leaves min_s", async () => {
    // A laugh at 420.5 to 423 (0.9) and a murmur at 445 to 446 (0.35) after "Tag."; "Next" starts after the laugh's last 0.5 s.
    const spoken: [number, number, string?, number?][] = [[0, 421, "Gag."], [1, 423.8, "Next"], [2, 424.2, "bit."], [3, 444, "Tag."]];
    expect(await ends(spoken, [[420.5, 423, 0.9], [445, 446, 0.35]])).toBeCloseTo(423.8, 5);
    // The real laugh ends at 409 (405 to 406 plus tail), under min_s from 400: the murmur at 445 ends it, at 446 plus tail_s.
    const early: [number, number, string?, number?][] = [[0, 405, "Gag."], [1, 406.8, "Next"], [2, 444, "Tag."], [3, 449, "Then"]];
    expect(await ends(early, [[405.2, 406, 0.9], [445, 446, 0.35]])).toBeCloseTo(449, 5);
  });

  it("reads a pause before a capitalised word as a sentence's end, so a tag with no stop before a stretched word is kept whole (ticket 328)", async () => {
    // "…myself" [laugh 438 to 439.5] "I spent ten months in Spain" [0.8 s] "Ai gods." (stretched): the tag ends on "Spain" (441), so the short ends at "Ai", not on "spent".
    const spoken: [number, number, string?, number?][] = [[0, 436, "I"], [1, 436.5, "became"], [2, 437, "one"], [3, 437.4, "myself"], [4, 438.7, "I"], [5, 439, "spent"], [6, 439.4, "ten"], [7, 439.8, "months"], [8, 440.2, "in"], [9, 440.6, "Spain"], [10, 441.8, "Ai"], [11, 442.2, "gods.", 5]];
    expect(await ends(spoken, [[438, 439.5, 0.8]])).toBeCloseTo(441.8, 5);
  });

  /** Ticket 326. A bit of 400 to 460 s, min_s 15; the start is read on sentences (a . ? ! word, or a pause that the next word, if lowercase, doesn't go on over). A start before the bit is its `from` (ticket 328). */
  const said = (spoken: [number, string][]): [number, number, string?, number?][] => spoken.map(([at, text], i) => [i, at, text]);
  const startOf = async (spoken: [number, string][], start: string | null) => {
    const { data } = (await go(said(spoken), [], start))[0]!;
    return (data!.start ?? (data!.from === 400 ? undefined : data!.from)) as number | undefined;
  };

  it("moves a premise inside a sentence back to the sentence's first word, also before the bit (ticket 328), and never on past it", async () => {
    // "Frankfurt." ends the sentence "I grew up in Frankfurt." (w2 to w6), after the tail sentence; Claude names "up" and "in".
    const inside: [number, string][] = [[410, "Tail"], [410.5, "line."], [420, "I"], [420.4, "grew"], [420.8, "up"], [421.2, "in"], [421.6, "Frankfurt."], [430, "Next"], [430.5, "bit."]];
    expect(await startOf(inside, "w4")).toBe(420);
    expect(await startOf(inside, "w5")).toBe(420);
    // That sentence began at 395, before the bit's 400: a premise on "in" (401) goes back to it, the premise's sentence kept whole (ticket 328).
    const before: [number, string][] = [[395, "I"], [395.4, "grew"], [395.8, "up"], [401, "in"], [401.4, "Frankfurt."], [410, "Next"], [410.5, "bit."]];
    expect(await startOf(before, "w3")).toBe(395);
    // On a sentence's first word it stays.
    expect(await startOf(inside, "w2")).toBe(420);
  });

  it("starts after a pause inside a sentence only when the word after it is not lowercase: \"I [pause] grew up\" is one sentence", async () => {
    const pause: [number, string][] = [[393, "Then"], [393.5, "I"], [401, "grew"], [401.4, "up"], [401.8, "in"], [402.2, "Frankfurt."], [410, "Next"], [410.5, "bit."]];
    // "grew" (401) is after 7.5 s of pause and lowercase, so it goes on "Then I" (before the bit): back to "Then". With a capital it would start a sentence.
    expect(await startOf(pause, "w2")).toBe(393);
    expect(await startOf(pause.map(([t, w]) => (w === "grew" ? [t, "Grew"] : [t, w])) as [number, string][], "w2")).toBe(401);
  });

  it("passes the previous bit's tail at the bit's own start: a lowercase run-on of it, an interjection, a sentence that opens with And or But, but not a start Claude named", async () => {
    // "well did I brand wrong." goes on "Oh" (392), before the bit's 400; the next sentence is the bit's own.
    const tail: [number, string][] = [[392, "Oh"], [400, "well"], [400.4, "did"], [400.8, "I"], [401.2, "brand"], [401.6, "wrong."], [404.2, "I"], [404.6, "really"], [405, "turned"], [405.4, "30."]];
    expect(await startOf(tail, null)).toBe(404.2);
    // "Oh." opens the bit, then "I also have family."
    expect(await startOf([[400, "Oh."], [401, "I"], [401.3, "also"], [401.6, "have"], [401.9, "family."]], null)).toBe(401);
    // "And then…" and "But it…" are passed, "Do we…" is the bit's own; named on "And", the start stays (the bit's own 400, so no start).
    const and: [number, string][] = [[400, "And"], [400.4, "then"], [400.8, "we"], [401.2, "made"], [401.6, "out."], [405, "But"], [405.4, "he"], [405.8, "lied."], [409, "Do"], [409.4, "we"], [409.8, "care?"]];
    expect(await startOf(and, null)).toBe(409);
    expect(await startOf(and, "w0")).toBeUndefined();
    expect(await startOf(and, "w5")).toBe(405);
  });

  /** Ticket 326. The bit ends at 460 with "you." ending there; a laugh starts just before it and the next bit's "No," comes right after. */
  it("keeps a second of a laugh that begins at the cut, past the bit's end and the next word's start, then a breath after it up to the next word (ticket 328)", async () => {
    const spoken: [number, number, string?, number?][] = [[0, 455, "Thank"], [1, 459, "you.", 1], [2, 460.05, "No,", 0.45], [3, 461.5, "I"]];
    // A second of the laugh keeps "No," (460.65); the breath after the laugh's end runs on to "I" at 461.5, sooner than 461.65.
    expect(await ends(spoken, [[459.65, 460.65, 0.6]])).toBeCloseTo(461.5, 5);
    // The laugh starts later: a second of it would be 460.9, past the next word's start by 0.7 (460.75); the breath then also stops at "I".
    expect(await ends(spoken, [[459.9, 461.5, 0.6]])).toBeCloseTo(461.5, 5);
    // A laugh that began earlier keeps what the cut leaves, and its breath stops on "No,".
    expect(await ends(spoken, [[458.9, 460.2, 0.6]])).toBeCloseTo(460.05, 5);
  });

  /**
   * Ticket 328: a short is one whole joke. "My girlfriend is a nerd." is said at 345, 55 s before the bit (400 to 460); "She saw Star Wars."
   * at 420; the punchline "Chewbacca!" at 441, its laugh 441.6 to 444; "Next bit." at 450. Words: My w0 … nerd. w4, She w5 … Wars. w8, Chewbacca! w9.
   */
  const girlfriend: [number, string][] = [[345, "My"], [345.4, "girlfriend"], [345.8, "is"], [346.2, "a"], [346.6, "nerd."], [420, "She"], [420.4, "saw"], [420.8, "Star"], [421.2, "Wars."], [441, "Chewbacca!"], [450, "Next"], [450.5, "bit."]];
  const joke = (picks: Record<string, unknown>[], verdicts: unknown[][] = [], spoken = said(girlfriend), more: { bits?: Ref[]; laughs?: [number, number, number][] } = {}) =>
    run({ tracks: { kind: "tracks", id: REC } as Ref, bits: more.bits ?? [bit] }, { ...SET, count: 3 }, { call: fake(spoken, more.laughs ?? [[441.6, 444, 0.8]], (more.bits ?? [bit]).map((b) => b.id)), ask: claude(picks, verdicts), file: async () => "" }).then((o: Inputs) => Object.assign(o.bit as Ref[], { dropped: o.dropped as Ref[] | undefined }));

  it("names the joke's premise, punchline and tags in its answer, and starts on a premise before the bit, ending a breath after the punchline's laugh", async () => {
    asked.length = 0;
    const [out] = await joke([{ unit: "fits", premise: "w0", punchline: "w9" }], [[{ unit: "fits", missing: [], setUp: true }]]);
    // From the premise's 345 (the bit's from moves there) to the laugh's end plus tail_s, before "Next" at 450.
    expect(out!.data).toMatchObject({ from: 345, to: 447, selfContained: true });
    expect(out!.data!.start).toBeUndefined();
    // Its marks, in this node's own words, for the cut to record (330 R2).
    expect(out!.data!.marks).toEqual([{ name: "premise", at: 345, word: "w0" }, { name: "punchline", at: 441, word: "w9" }, { name: "laugh", at: 441.6 }]);
    expect(asked.map((a) => a.check)).toEqual([false, true]);
    expect(asked[0]!.text).toContain('"premise": wordId, "punchline": wordId, "tag": [wordId]');
    expect(asked[0]!.text).toContain("up to 60 seconds before it");
    expect(asked[0]!.text).toContain("up to 150 seconds");
    // The check reads the short alone: its own words from the premise to the end, and nothing before it within the limit.
    expect(asked[1]!.text).toContain("Unit fits:\nBefore: (nothing)\nWords: My girlfriend is a nerd. She saw Star Wars. Chewbacca!");
  });

  it("moves the start back to the sentence that introduces a reference the short never makes, and reads it once more", async () => {
    asked.length = 0;
    const [out] = await joke([{ unit: "fits", premise: "w5", punchline: "w9" }], [[{ unit: "fits", missing: [{ words: "She", needs: "who she is", introduced: "w1" }], setUp: true }], [{ unit: "fits", missing: [], setUp: true }]]);
    // "She" (420) refers to "girlfriend" (345.4): back to "My", the first word of its sentence.
    expect(out!.data).toMatchObject({ from: 345, to: 447, movedFor: ['"She" (who she is)'], selfContained: true });
    expect(asked.map((a) => a.check)).toEqual([false, true, true]);
    expect(asked[1]!.text).toContain("Before: w0:My w1:girlfriend w2:is w3:a w4:nerd.\nWords: She saw Star Wars. Chewbacca!");
    expect(asked[2]!.text).toContain("Words: My girlfriend is a nerd. She saw Star Wars.");
    // Still missing something once moved, it is dropped, with why.
    await expect(joke([{ unit: "fits", premise: "w5", punchline: "w9" }], [[{ unit: "fits", missing: [{ words: "She", needs: "who she is", introduced: "w1" }], setUp: true }], [{ unit: "fits", missing: [{ words: "Chewbacca", needs: "who he is", introduced: null }], setUp: true }]])).rejects.toThrow(
      /fits: moved back to 345 s, it still needs "Chewbacca" \(who he is\)/,
    );
  });

  it("drops a joke that can't be told whole: a premise over 60 s before the bit, a joke over 150 s, a reference never introduced, a punchline not set up", async () => {
    // A second bit, 150 to 380 s (long), whose joke from its start at 150 to its punchline's laugh at 372 runs over 150 s.
    const long: Ref = { kind: "bit", id: "long", data: { recording: REC, track: "bits", title: "long", from: 150, to: 380 } };
    const spoken = said(([[150, "Long"], [150.4, "story."], [330, "Early"], [330.4, "line."], ...girlfriend.slice(5), [370, "Punch!"]] as [number, string][]).sort((x, y) => x[0] - y[0]));
    // Words: Long w0, story. w1, Early w2, line. w3, Punch! w4, She w5 … Wars. w8, Chewbacca! w9, Next w10, bit. w11.
    const laughs: [number, number, number][] = [[370.6, 372, 0.9], [441.6, 444, 0.8]];
    const kept = await joke([{ unit: "long", premise: "w0", punchline: "w4" }, { unit: "fits", premise: "w5", punchline: "w9" }], [[{ unit: "fits", missing: [], setUp: true }]], spoken, { bits: [bit, long], laughs });
    expect(kept.map((b: Ref) => b.id)).toEqual(["fits"]);
    expect(asked.at(-2)!.text).toMatch(/long \| long \| 150s \| 380s \| unknown \| rank 2 of 4 \| LONG\n/);
    expect(asked.at(-2)!.text).toContain("A segment marked LONG is longer than 90 s: pick one whole unit inside it, its premise as early as that unit needs.");
    // The dropped pick is the item's own, a bit with why (330 R2), not the kept one's.
    expect(kept[0]!.data!.dropped).toBeUndefined();
    expect(kept.dropped!.map((d: Ref) => [d.id, d.data!.reason])).toEqual([["long", expect.stringMatching(/^the unit runs 2\d\d s from its premise to its end, over 150 s$/)]]);
    // "Early line." at 330 is 70 s before the bit: never cut to fit, so the pick is dropped.
    await expect(joke([{ unit: "fits", premise: "w2", punchline: "w9" }], [], spoken, { laughs })).rejects.toThrow(/fits: its premise w2 \(330 s\) is more than 60 s before its segment \(400 s\)/);
    // The check finds a reference with no introduction before the short, or a punchline the short doesn't set up.
    await expect(joke([{ unit: "fits", premise: "w5", punchline: "w9" }], [[{ unit: "fits", missing: [{ words: "She", needs: "who she is", introduced: null }], setUp: true }]])).rejects.toThrow(/fits: "She" \(who she is\) is never introduced/);
    await expect(joke([{ unit: "fits", premise: "w5", punchline: "w9" }], [[{ unit: "fits", missing: [], setUp: false }]])).rejects.toThrow(/fits: its payoff isn't set up by the unit alone/);
  });

  it("keeps a breath of a second after the joke's laugh, past the bit's end, and ends on the next word when that comes sooner", async () => {
    // "Punch!" at 455, its laugh 455.6 to 459.8; the bit ends at 460.
    const tight = (next: number) => said([[430, "Setup"], [430.4, "line."], [455, "Punch!"], [next, "Next"]]);
    const end = async (next: number) => (await joke([{ unit: "fits", premise: "w0", punchline: "w2" }], [], tight(next), { laughs: [[455.6, 459.8, 0.8]] }))[0]!.data!.to;
    expect(await end(462)).toBeCloseTo(460.8, 5);
    expect(await end(460.3)).toBeCloseTo(460.3, 5);
  });

  it("check-reads-alone alone: moves a unit's start back to what it never says, passes on the units dropped before it, and with no prompt passes through", async () => {
    asked.length = 0;
    // A unit as a pick gives it: "She saw Star Wars." (420) to 447, picked in the segment 400 to 460.
    const unit: Ref = { kind: "bit", id: "fits", data: { recording: REC, from: 400, to: 447, start: 420, segment: { from: 400, to: 460 }, marks: [{ name: "payoff", at: 441, word: "w9" }] } };
    const before: Ref = { kind: "bit", id: "other", data: { reason: "picked and dropped" } };
    const ctx = (verdicts: unknown[][]) => ({ call: fake(said(girlfriend), []), ask: claude([], verdicts), file: async () => "" });
    const out = await check({ units: [unit], tracks: { kind: "tracks", id: REC }, dropped: [before] }, {}, ctx([]));
    // No prompt: no Claude, the units and the dropped as they came.
    expect(out).toEqual({ units: [unit], dropped: [before] });
    expect(asked).toHaveLength(0);
    const moved = await check({ units: [unit], tracks: { kind: "tracks", id: REC }, dropped: [before] }, { prompt: "Read these alone.\n{units}" }, ctx([[{ unit: "fits", missing: [{ words: "She", needs: "who she is", introduced: "w1" }], setUp: true }], [{ unit: "fits", missing: [], setUp: true }]]));
    // Back to "My girlfriend is a nerd." at 345, before the segment: `from` moves there and `start` goes.
    expect((moved.units as Ref[])[0]!.data).toEqual({ recording: REC, from: 345, to: 447, segment: { from: 400, to: 460 }, marks: [{ name: "payoff", at: 441, word: "w9" }], movedFor: ['"She" (who she is)'], selfContained: true });
    expect(moved.dropped).toEqual([before]);
    expect(asked.map((a) => a.text.split("\n")[0])).toEqual(["Read these alone.", "Read these alone."]);
    expect(asked[0]!.text).toContain("Unit fits:\nBefore: w0:My w1:girlfriend w2:is w3:a w4:nerd.\nWords: She saw Star Wars. Chewbacca!");
    // One it can't fix is dropped with why, after the ones dropped before it; none left fails the item, naming them all.
    await expect(check({ units: [unit], tracks: { kind: "tracks", id: REC }, dropped: [before] }, { prompt: "{units}" }, ctx([[{ unit: "fits", missing: [], setUp: false }]]))).rejects.toThrow(
      "Every unit was dropped: other: picked and dropped; fits: its payoff isn't set up by the unit alone.",
    );
  });

  it("check-reads-alone is told the run's cast and that a unit's own opening subject is clear: a cast name or an opening note is kept, a dangling pronoun still dropped", async () => {
    asked.length = 0;
    const unit = (id: string): Ref => ({ kind: "bit", id, data: { recording: REC, from: 400, to: 447, start: 420, segment: { from: 400, to: 460 } } });
    const ctx = (verdicts: unknown[][]) => ({ call: fake(said(girlfriend), []), ask: claude([], verdicts), file: async () => "" });
    const tracks = { kind: "tracks" as const, id: REC };
    const params = { prompt: CHECK_PROMPT, cast: "host: Ana; players: Nathen, Felix" };
    // The check gives the cast to Claude and words the rule generically; a unit naming a cast member, or opening on its note, passes (nothing missing).
    const kept = await check({ units: [unit("named"), unit("noted")], tracks }, params, ctx([[{ unit: "named", missing: [], setUp: true }, { unit: "noted", missing: [], setUp: true }]]));
    expect((kept.units as Ref[]).map((u) => u.id)).toEqual(["named", "noted"]);
    expect(asked[0]!.text).toContain("Cast: host: Ana; players: Nathen, Felix");
    expect(asked[0]!.text).toContain("a name from \"Cast\"");
    expect(asked[0]!.text).toContain("opens by stating its own subject");
    // A nod back to something earlier the payoff doesn't need is no reason to drop a unit (417: 14 of 25 advice-panel moments were).
    expect(asked[0]!.text).toContain("list a reference back only when the payoff needs it");
    expect(asked[0]!.text).not.toContain("{cast}");
    // Without a cast it says so; a unit with a pronoun nothing introduces is still dropped.
    asked.length = 0;
    await expect(check({ units: [unit("dangling")], tracks }, { prompt: CHECK_PROMPT }, ctx([[{ unit: "dangling", missing: [{ words: "she", needs: "who she is", introduced: null }], setUp: true }]]))).rejects.toThrow('dangling: "she" (who she is) is never introduced');
    expect(asked[0]!.text).toContain("Cast: (not given)");
  });

  it("check-reads-alone does not drop crowd work for who the audience member is, but still drops a written joke for it (comedy-pass 528)", async () => {
    asked.length = 0;
    const unit = (id: string, more: Record<string, unknown> = {}): Ref => ({ kind: "bit", id, data: { recording: REC, from: 400, to: 447, start: 420, segment: { from: 400, to: 460 }, ...more } });
    const ctx = (verdicts: unknown[][]) => ({ call: fake(said(girlfriend), []), ask: claude([], verdicts), file: async () => "" });
    const tracks = { kind: "tracks" as const, id: REC };
    const person = { words: "you in the front", needs: "who the person in the front row is", introduced: null };
    const kept = await check({ units: [unit("crowd", { crowdWork: true }), unit("other")], tracks }, { prompt: CHECK_PROMPT }, ctx([[{ unit: "crowd", missing: [person], setUp: true }, { unit: "other", missing: [], setUp: true }]]));
    expect((kept.units as Ref[]).map((u) => u.id)).toEqual(["crowd", "other"]);
    expect((kept.units as Ref[])[0]!.data).toMatchObject({ crowdWork: true });
    expect(asked[0]!.text).toContain("Crowd work: an exchange with someone in the room.");
    expect(asked[0]!.text).toContain('a unit marked "Crowd work" is one');
    asked.length = 0;
    await expect(check({ units: [unit("written")], tracks }, { prompt: CHECK_PROMPT }, ctx([[{ unit: "written", missing: [person], setUp: true }]]))).rejects.toThrow("never introduced");
  });

  it("check-reads-alone never moves an answer back over another person's answer: only to the sentence after it, and with nothing between, dropped (ticket 426)", async () => {
    // A round: the host (H) reads the problem at 100 and talks most, A answers at 113, the host hands over at 124, B answers at 126, the host closes at 135.
    const words = (handover: boolean): [number, string][] => [[100, "My"], [100.4, "friend"], [100.8, "gossips."], [113, "Give"], [113.4, "her"], [113.8, "boring"], [114.2, "gossip."], ...(handover ? ([[124, "Next?"]] as [number, string][]) : []), [126, "Fart"], [126.4, "when"], [126.8, "she"], [127.2, "gossips."], [135, "Lovely."]];
    const turns: Record<string, [number, number][]> = { H: [[100, 112], [124, 125], [135, 146]], A: [[113, 123]], B: [[126, 134]] };
    const ctx = (handover: boolean, verdicts: unknown[][]) => {
      const inner = fake(said(words(handover)), []);
      const call: CallTool = async (name, args) => {
        const q = (args as { query?: { op: string; of?: { track?: string; labels?: string[] } } }).query;
        // The who-said track names only H and B (the last stretch it was written over); A is one of the people seen.
        if (name === "recording_tracks") return { tracks: [{ id: "words", kind: "words", labels: [] }, { id: "who-said", kind: "segments", made: "who-said: who-said 1", labels: [{ id: "H" }, { id: "B" }, { id: "off" }] }, { id: "faces", kind: "regions", made: "faces: who-said 1", labels: [{ id: "A" }, { id: "B" }, { id: "H" }] }] };
        if (name === "track_query" && q?.op === "mergeGaps" && q.of?.track === "who-said") return { count: 0, spans: (turns[q.of.labels![0]!] ?? []).map(([start, end]) => ({ start, end })) };
        return inner(name, args);
      };
      return { call, ask: claude([], verdicts), file: async () => "" };
    };
    const unit = (id: string, from: number, to: number): Ref => ({ kind: "bit", id, data: { recording: REC, from, to } });
    const units = [unit("round", 100, 146), unit("a", 113, 123), unit("b", 126, 134)];
    const tracks = { kind: "tracks" as const, id: REC };
    const she = { words: "she", needs: "who she is", introduced: "w1" };
    asked.length = 0;
    const out = await check({ units, tracks }, { prompt: "{units}" }, ctx(true, [[{ unit: "round", missing: [], setUp: true }, { unit: "a", missing: [{ ...she, words: "her" }], setUp: true }, { unit: "b", missing: [she], setUp: true, saysProblem: true }], [{ unit: "a", missing: [], setUp: true }, { unit: "b", missing: [{ ...she, introduced: null }], setUp: true, saysProblem: true }]]));
    // A goes back over the host's reading alone, to "My friend gossips."; B only to the host's handover after A's answer, read once more, still missing her, dropped.
    expect((out.units as Ref[]).map((u) => [u.id, u.data!.from])).toEqual([["round", 100], ["a", 100]]);
    expect(asked[1]!.text).toContain("Unit b:\nBefore: w0:My w1:friend w2:gossips. w3:Give w4:her w5:boring w6:gossip.\nWords: Next? Fart when she gossips.");
    expect((out.dropped as Ref[]).map((d) => [d.id, d.data!.reason])).toEqual([["b", 'moved back to 124 s, it still needs "she" (who she is)']]);
    // Its move was stopped by A's answer: the round holds both, and says so for More clips (comedy-pass 521).
    expect((out.dropped as Ref[])[0]!.data!.heldBy).toBe("round");
    // With no handover, nothing is said between A's answer and B's: B is dropped at once, never read again.
    asked.length = 0;
    const tight = await check({ units, tracks }, { prompt: "{units}" }, ctx(false, [[{ unit: "round", missing: [], setUp: true }, { unit: "a", missing: [], setUp: true }, { unit: "b", missing: [she], setUp: true, saysProblem: true }]]));
    expect((tight.units as Ref[]).map((u) => u.id)).toEqual(["round", "a"]);
    expect((tight.dropped as Ref[]).map((d) => d.data!.reason)).toEqual(['"she" (who she is) is said only before another person\'s answer (to 123 s): the unit around it holds both']);
    expect((tight.dropped as Ref[])[0]!.data!.heldBy).toBe("round");
    expect(asked).toHaveLength(1);
  });

  it("check-reads-alone, given the stack, finds who said each word of the round first: the rough speakers track alone would block a good move (two-new-shows 489)", async () => {
    // The round of the 426 test. Diarization splits the host's reading in two (S1, then S9 for 7 s): read alone, S9 is a third person's answer.
    const words: [number, string][] = [[100, "My"], [100.4, "friend"], [100.8, "gossips."], [113, "Give"], [113.4, "her"], [113.8, "boring"], [114.2, "gossip."], [124, "Next?"], [126, "Fart"], [126.4, "when"], [126.8, "she"], [127.2, "gossips."], [135, "Lovely."]];
    const rough: Record<string, [number, number][]> = { S1: [[100, 105], [124, 125], [135, 146]], S9: [[105, 112]], S2: [[113, 123]], S3: [[126, 134]] };
    const heard: Record<string, [number, number][]> = { H: [[100, 112], [124, 125], [135, 146]], A: [[113, 123]], B: [[126, 134]] };
    const ctx = (verdicts: unknown[][], fails = false) => {
      const inner = fake(said(words), []);
      const spans: unknown[] = [];
      let found = false;
      const call: CallTool = async (name, args) => {
        const q = (args as { query?: { op: string; of?: { track?: string; labels?: string[] } } }).query;
        // The stack plays the recording from its second 50 at its own second 0: its seconds are the recording's less 50.
        if (name === "timeline") return { width: 1920, height: 1080, scenes: [], audio: { tracks: [{ n: 1, label: "A1", clips: [{ id: "a1", recording: REC, start: 0, duration: 900, mediaStart: 50, volume: 1 }] }] } };
        if (name === "narration_brief") return { composition: "stack", voices: [] };
        if (name === "who_said") {
          spans.push(args);
          if (fails) throw new Error('Nobody to hear in "stack" there');
          found = true;
          return { scenes: [] };
        }
        const speakers = { id: "speakers", kind: "segments", made: "speakers: diarize 1", labels: Object.keys(rough).map((id) => ({ id })) };
        if (name === "recording_tracks") return { tracks: [{ id: "words", kind: "words", labels: [] }, speakers, ...(found ? [{ id: "who-said", kind: "segments", made: "who-said: who-said 1", labels: Object.keys(heard).map((id) => ({ id })) }] : [])] };
        if (name === "track_query" && q?.op === "mergeGaps") return { count: 0, spans: ((q.of!.track === "who-said" ? heard : rough)[q.of!.labels![0]!] ?? []).map(([start, end]) => ({ start, end })) };
        return inner(name, args);
      };
      return { ctx: { call, ask: claude([], verdicts), file: async () => "" }, spans };
    };
    const unit = (id: string, from: number, to: number): Ref => ({ kind: "bit", id, data: { recording: REC, from, to } });
    const units = [unit("round", 100, 146), unit("a", 113, 123), unit("b", 126, 134)];
    const tracks = { kind: "tracks" as const, id: REC };
    const she = { words: "she", needs: "who she is", introduced: "w1" };
    // Both say the problem (518): the rough speakers track marks both as said after another's answer, and that is not what this test reads.
    const first = [{ unit: "round", missing: [], setUp: true }, { unit: "a", missing: [{ ...she, words: "her" }], setUp: true, saysProblem: true }, { unit: "b", missing: [she], setUp: true, saysProblem: true }];
    const sure = { missing: [], setUp: true, saysProblem: true };
    // Given the stack: who-said hears the round once (in the stack's seconds), A goes back to the host's reading, B stops at the host's handover.
    const given = ctx([first, [{ unit: "a", ...sure }, { unit: "b", ...sure }]]);
    const out = await check({ units, tracks, composition: { kind: "composition", id: "stack" } }, { prompt: "{units}" }, given.ctx);
    expect(given.spans).toEqual([{ name: "stack", from: 50, to: 96 }]);
    expect((out.units as Ref[]).map((u) => [u.id, u.data!.from])).toEqual([["round", 100], ["a", 100], ["b", 124]]);
    // Without the stack, the speakers track as before: S9 reads as another answer, and A has no word left between, so it is dropped.
    const alone = ctx([first, [{ unit: "b", ...sure }]]);
    const rougher = await check({ units, tracks }, { prompt: "{units}" }, alone.ctx);
    expect(alone.spans).toEqual([]);
    expect((rougher.dropped as Ref[]).map((d) => [d.id, d.data!.reason])).toEqual([["a", '"her" (who she is) is said only before another person\'s answer (to 112 s): the unit around it holds both']]);
    // A stack nobody can be heard on leaves the speakers track the rule, asked once.
    const nobody = ctx([first, [{ unit: "b", ...sure }]], true);
    const same = await check({ units, tracks, composition: { kind: "composition", id: "stack" } }, { prompt: "{units}" }, nobody.ctx);
    expect(nobody.spans).toHaveLength(1);
    expect(same).toEqual(rougher);
  });

  it("check-reads-alone marks a unit said after another person's answer: kept when its own words say the problem, else dropped by the 426 rule (comedy-pass 518)", async () => {
    // The 426 round with no handover: H reads the problem at 100, A answers at 113, B at 126. B either replies to A alone, or restates the problem first.
    const round: [number, string][] = [[100, "My"], [100.4, "friend"], [100.8, "gossips."], [113, "Give"], [113.4, "her"], [113.8, "boring"], [114.2, "gossip."]];
    const reply: [number, string][] = [[126, "Boring"], [126.4, "is"], [126.8, "fine,"], [127.2, "but"], [127.6, "fart."]];
    const restated: [number, string][] = [[126, "Your"], [126.4, "friend"], [126.8, "gossips?"], [127.2, "Fart."]];
    const turns: Record<string, [number, number][]> = { H: [[100, 112], [135, 146]], A: [[113, 123]], B: [[126, 134]] };
    const ctx = (b: [number, string][], verdicts: unknown[][]) => {
      const inner = fake(said([...round, ...b, [135, "Lovely."]]), []);
      const call: CallTool = async (name, args) => {
        const q = (args as { query?: { op: string; of?: { track?: string; labels?: string[] } } }).query;
        if (name === "recording_tracks") return { tracks: [{ id: "words", kind: "words", labels: [] }, { id: "who-said", kind: "segments", made: "who-said: who-said 1", labels: [{ id: "H" }, { id: "A" }, { id: "B" }] }] };
        if (name === "track_query" && q?.op === "mergeGaps" && q.of?.track === "who-said") return { count: 0, spans: (turns[q.of.labels![0]!] ?? []).map(([start, end]) => ({ start, end })) };
        return inner(name, args);
      };
      return { call, ask: claude([], verdicts), file: async () => "" };
    };
    const unit = (id: string, from: number, to: number): Ref => ({ kind: "bit", id, data: { recording: REC, from, to } });
    const units = [unit("round", 100, 146), unit("a", 113, 123), unit("b", 126, 134)];
    const tracks = { kind: "tracks" as const, id: REC };
    // B replies to A and never says the problem: Claude finds nothing missing, but doesn't say it states the problem, so it misses it, put at the round's start.
    asked.length = 0;
    const lone = await check({ units, tracks }, { prompt: CHECK_PROMPT }, ctx(reply, [[{ unit: "round", missing: [], setUp: true, saysProblem: null }, { unit: "a", missing: [], setUp: true, saysProblem: null }, { unit: "b", missing: [], setUp: true, saysProblem: false }]]));
    expect((lone.units as Ref[]).map((u) => u.id)).toEqual(["round", "a"]);
    expect((lone.dropped as Ref[]).map((d) => [d.id, d.data!.reason])).toEqual([["b", '"an answer after another person\'s" (the problem or question it answers) is said only before another person\'s answer (to 123 s): the unit around it holds both']]);
    // Only B is marked, with how the round opens; the first answer and the round are not.
    expect(asked[0]!.text).toContain("Words: Boring is fine, but fart.\nFollows: another person's answer. The stretch opens: My friend gossips. Give her boring gossip.");
    expect(asked[0]!.text.match(/Follows: another/g)).toHaveLength(1);
    expect(asked[0]!.text).toContain('Give "saysProblem" true only when its Words say the problem');
    expect(asked).toHaveLength(1);
    // B restates the problem in its own words: Claude says so, and it is kept as it is.
    asked.length = 0;
    const kept = await check({ units, tracks }, { prompt: CHECK_PROMPT }, ctx(restated, [[{ unit: "round", missing: [], setUp: true, saysProblem: null }, { unit: "a", missing: [], setUp: true, saysProblem: null }, { unit: "b", missing: [], setUp: true, saysProblem: true }]]));
    expect((kept.units as Ref[]).map((u) => [u.id, u.data!.from, u.data!.selfContained])).toEqual([["round", 100, true], ["a", 113, true], ["b", 126, true]]);
    expect(kept.dropped).toEqual([]);
    expect(asked[0]!.text).toContain("Words: Your friend gossips? Fart.\nFollows: another person's answer.");
  });

  it("check-reads-alone shows Claude the composition's corrected words, and never asks who said a word again when the recording's who-said is there (525)", async () => {
    const words: [number, string][] = [[100, "My"], [100.4, "friend"], [100.8, "gossips."], [113, "Give"], [113.4, "her"], [113.8, "boring"], [114.2, "gossip."]];
    const inner = fake(said(words), []);
    const calls: string[] = [];
    const call: CallTool = async (name, args) => {
      calls.push(name);
      if (name === "recording_tracks") return { tracks: [{ id: "words", kind: "words", labels: [] }, { id: "who-said", kind: "segments", made: "who-said: who-said 1", labels: [{ id: "H" }] }] };
      // w1 was corrected by hand (heard "friend"); w5 was never touched.
      if (name === "narration_brief") return { composition: "stack", voices: [{ file: "a.wav", words: [{ id: "c1:w1", text: "wife", heard: "friend" }, { id: "c1:w5", text: "boring" }] }] };
      if (name === "track_query" && (args as { query?: { op: string } }).query?.op === "mergeGaps") return { count: 0, spans: [{ start: 100, end: 120 }] };
      return inner(name, args);
    };
    asked.length = 0;
    const units: Ref[] = [{ kind: "bit", id: "a", data: { recording: REC, from: 113, to: 120 } }, { kind: "bit", id: "round", data: { recording: REC, from: 100, to: 130 } }];
    const out = await check({ units, tracks: { kind: "tracks", id: REC }, composition: { kind: "composition", id: "stack" } }, { prompt: "{units}" }, { call, ask: claude([], [[{ unit: "a", missing: [], setUp: true }, { unit: "round", missing: [], setUp: true }]]), file: async () => "" });
    expect(asked[0]!.text).toContain("w1:wife");
    expect(asked[0]!.text).not.toContain("w1:friend");
    expect(calls).not.toContain("who_said");
    expect((out.units as Ref[]).map((u) => u.id)).toEqual(["a", "round"]);
  });

  it("picks a tutorial's units by setup and payoff on a score that isn't laughs, with no curve: each ends a breath after its payoff's sentence", async () => {
    asked.length = 0;
    // A topic of 100 to 160 s: "Today we fix the build." (setup, w0), a step, "So it works now." (payoff, w9 at 130), then the next topic at 140.
    const spoken = said([[100, "Today"], [100.4, "we"], [100.8, "fix"], [101.2, "the"], [101.6, "build."], [110, "First"], [110.4, "clear"], [110.8, "the"], [111.2, "cache."], [130, "So"], [130.4, "it"], [130.8, "works"], [131.2, "now."], [140, "Next"], [140.5, "topic."]]);
    const topic: Ref = { kind: "bit", id: "topics-1", data: { recording: REC, track: "topics", title: "Fixing the build", from: 100, to: 160 } };
    const handles: string[] = [];
    const base = fake(spoken, [], ["topics-1"]);
    const call: CallTool = async (name, args) => {
      if (name === "track_query" && (args as { handle?: string }).handle) handles.push((args as { handle: string }).handle);
      if (name === "track_lines") expect((args as { markers?: string[] }).markers).toBeUndefined();
      return base(name, args);
    };
    const ctx = { call, ask: claude([{ unit: "topics-1", setup: "w0", payoff: "w9" }]), file: async () => "" };
    const picked = await pickUnits({ tracks: { kind: "tracks", id: REC }, segments: [topic] }, { count: 1, prompt: PICK_PROMPT }, ctx);
    const out = await check({ units: picked.units!, tracks: { kind: "tracks", id: REC }, dropped: picked.dropped! }, { prompt: CHECK_PROMPT }, ctx);
    // The score is the recipe's for its segments' track; the end is "now." (131.6) and a breath, the next topic 8 s later.
    expect(handles).toEqual(["topics-scored"]);
    expect((out.units as Ref[]).map((u) => u.data)).toEqual([expect.objectContaining({ from: 100, to: 132.6, marks: [{ name: "setup", at: 100, word: "w0" }, { name: "payoff", at: 130, word: "w9" }], segment: { from: 100, to: 160 }, reason: "r" })]);
    expect(out.dropped).toEqual([]);
    // The default prompt speaks of units and their marks, and nothing of what the recording is.
    expect(asked[0]!.text).toContain("- setup: the first word of the first line the unit needs");
    expect(asked[0]!.text).toContain('{"picks": [{"unit": id, "reason": "one line", "setup": wordId, "payoff": wordId}]}');
    expect(asked[0]!.text).toContain("topics-1 | Fixing the build | 100s | 160s | unknown | rank 1 of 2");
    expect(asked.map((a) => a.text).join("\n")).not.toMatch(/laugh|joke|punchline|premise|performer|\bhost\b|\bbits?\b/i);
  });
});

describe("the shared nodes say nothing of stand-up (gig-stress-test 333)", () => {
  const COMEDY = /laugh|performer|\bhost\b|joke|punchline|premise|comedian|stand-up/i;
  it("in pick-units' and check-reads-alone's own code and prompts", async () => {
    for (const file of ["pick-units", "check-reads-alone"]) expect(await readFile(new URL(`../src/workflows/nodes/${file}.ts`, import.meta.url), "utf8"), file).not.toMatch(COMEDY);
  });

  it("in what any node but the old pick-shorts and check-joke tells of itself: its about, ports and params' words and defaults", () => {
    // ponytail: the look's `performer` is the apply_look tool's own argument name, its words are not; prep's segments carry the sections pass's `performer` field.
    // check-joke (comedy-pass 504) reads a joke against the room's laughs, and more-clips (505) finds jokes by them: those words are their own domain, their ports' names stay plain.
    for (const n of BUILTINS.filter((x) => !["pick-shorts", "check-joke", "more-clips"].includes(x.id))) {
      const props = Object.values((n.params.properties ?? {}) as Record<string, unknown>);
      expect(JSON.stringify([n.about, n.takes, n.makes, props]), n.id).not.toMatch(COMEDY);
    }
  });
});
