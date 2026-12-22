import type { QueryAnswer, Span, TrackQuery } from "@homestudio/contract/tracks";
import type { LinesAnswer, TracksBrief } from "../../tracks/tools";
import type { CallTool, Inputs, Ref, RunContext } from "../nodes";
import type { StepDef } from "../nodes";


import { PICKING, port, schema } from "./shared";

/**
 * The pick-units node's own run (workflows map, ticket 253; pick-shorts made generic, gig-stress-test 333): it reads a recording's lines
 * and its segments ranked by the `score` query, offers Claude the eligible segments (`min_s` to `max_s`, the top half by score, at most 12),
 * and checks the ranked answer `{ unit, reason, <marks> }` before it makes a unit per pick. No prompt means the score's order.
 *
 * With `group_by` and `per_group` (ticket 304) the segments are read per group, the value of that field of each segment (`unknown` when
 * it names none): those whose group is in `skip` are left out, and each other group's eligible segments (the top half of its own, at most
 * 12) are offered in the one prompt, from which Claude picks up to `per_group` for each. One prompt, one Claude call, however many groups:
 * the run counts a call per node item, and a prompt that groups them asks no more than one per group would.
 *
 * A unit is named by its `marks` (ticket 328, 330 R3), each a word id Claude gives with the mark's own line of prompt text: the first is
 * where the unit starts, the first word of the first line it needs, up to BACK s before its segment (never later, to fit; one earlier drops
 * the pick); every later one lies inside the segment, and the unit ends on the `curve`'s peak after the last of them (`endOf` on that peak),
 * at least BREATH s after it unless a word comes sooner; with no curve it ends on its last mark's sentence, a breath after it (`sentenceEnd`).
 * A mark that is `many` is a list, maybe empty. A unit longer than CAP from its start
 * is dropped. Whether it reads alone is check-reads-alone's, a node of its own.
 *
 * A segment within `max_s` may start at any word Claude names in [from, to - min_s] (ticket 317); with no peak after its marks, the end is moved
 * onto its segment's last peak (`endOf`, ticket 324): the end of the last peak reaching PEAK_STRONG inside the unit that leaves it `min_s` (else
 * the last one the curve has) plus `tail_s`, never past the first word that starts after that peak, never inside a sentence (an aside that
 * starts over the peak is kept whole) and never past the segment's `to`; with no peak, `to` pulled back to the end of the last word before it.
 * The new end is the ref's `data.to`; a unit that would be under `min_s` after it keeps the segment's own end. A peak that begins within KEEP_LEAD
 * s of that end keeps KEEP_S s of it, past the next word's start and the segment's `to` (ticket 326). A start is moved onto the first word of its
 * sentence (`startOf`, ticket 326): back to it when that is inside the segment's window, else on to the next sentence; the segment's own start
 * also passes a leading interjection or "and/but/so" sentence, the tail of what came before.
 *
 * A segment longer than `max_s` is offered up to LONG_FACTOR times `max_s` (ticket 312), marked long: Claude names one unit inside it.
 *
 * Each dropped segment is on the item's own `dropped` (always a list), with its `reason` (330 R2). A kept unit names its marks (`{ name, at,
 * word? }` in the marks' own words, the closing peak's `curve.mark`), its `group` (with `group_by`, also under that field), its `score` (the
 * score query's first value) and the `segment` it was picked in (`{ from, to }`, which the check's window reads).
 */

const MAX_ELIGIBLE = 12;
/**
 * A peak reaching this on its curve is a strong one (ticket 324): a unit's end goes to the last of these that leaves min_s, a weaker one only
 * when none does. ponytail: one bar in code for every curve; ruled on a 0 to 1 sound-class curve (ticket 324, the recording of 2026-10-30).
 */
const PEAK_STRONG = 0.5;
/** A sentence that starts over the peak and ends within this many s after it is an aside, kept whole; a word longer than STRETCHED s is stretched over the peak, really STRETCH_END s long. */
const ASIDE_S = 4;
/** A sentence that starts within this many s of the peak's start is the one the peak broke into (a word started just before it, stretched over it); one that starts less than this after it is not cut before, as that drops the peak. */
const PEAK_LEAD = 1;
const STRETCHED = 1.5;
const STRETCH_END = 0.4;
/** A pause of this many s starts a sentence (ticket 326) unless the word after it is lowercase, which goes on what was said before it; a leading sentence of at most START_TAIL words, or one that opens with a connective, is the previous segment's tail. */
const START_PAUSE = 0.7;
export const START_LOOK = 30;
const START_TAIL = 2;
const CONNECTIVE = /^(and|but|so|because|or),?$/i;
/** A peak that begins within KEEP_LEAD s of a unit's end keeps KEEP_S s of it, past the next word's start by at most KEEP_WORD s and the segment's `to` by at most KEEP_PAST s (ticket 326). */
const KEEP_LEAD = 0.5;
const KEEP_S = 1;
const KEEP_WORD = 0.7;
const KEEP_PAST = 1;
/** A word that starts in the last PEAK_LAP s of a peak is the speaker talking over its tail, and counts as after it. */
const PEAK_LAP = 0.5;
/** A segment up to this many times `max_s` is offered. ponytail: a ceiling in code, not a param; the real gig's best segments ran up to 200 s against a 90 s unit. */
const LONG_FACTOR = 3;
/** A unit's first mark may lie this many s before its segment's start (ticket 328): the line that says who "she" is can close the segment before. */
export const BACK = 60;
/** A whole unit may run this long, over `max_s`: a complete unit beats a short one, and one longer is dropped, its start never cut to fit. */
export const CAP = 150;
/** The peak that ends a unit starts within this many s of its last later mark's first word. */
const MARK_PEAK = 12;
/** The end keeps this many s after the unit's peak, unless a word starts sooner. */
const BREATH = 1;

/** A mark of a unit: its name in the answer and on the cut, the line of prompt text that says what it is, and whether it is a list. */
export interface Mark {
  name: string;
  says: string;
  many?: boolean;
}
/** The marks a unit is named by when the step names none. */
export const DEFAULT_MARKS: Mark[] = [
  {
    name: "setup",
    says: 'the first word of the first line the unit needs: where its subject is set up AND where every person or thing its later lines refer to is introduced, even when that is before the segment\'s start. A viewer who starts there knows who and what "she", "he", "they", "it" and "that" are.',
  },
  { name: "payoff", says: "the first word of the line the unit builds to: its point, answer or result, inside the segment." },
];

/** The curve whose peaks end a unit: `handle` a saved query marked into the lines (and read for the peaks when there is no `query`), `query` the peaks read as it is, `mark` what the closing peak is called among the unit's marks. */
interface Curve {
  handle?: string;
  query?: TrackQuery;
  mark?: string;
}

/** The default prompt: units, marks and a score, nothing of what the recording is. */
export const PICK_PROMPT = `You pick the best moments of a recording, each one whole unit that plays on its own as a short. Lines (each word is written id:word, and every mark is one of those ids):
{lines}
Segments (id, title, start, end, stands alone, score z{group_column}):
{units}
Pick up to {count} segments{each}, score in the top half of {scope}. Each pick is one whole unit of its segment, its marks named by word ids:
{marks}
The unit runs from its first mark's sentence to the end of its last mark's line and a breath after it. Aim for {min_s} to {max_s} seconds; a whole unit may run up to {cap_s} seconds, and one that can't be told whole within that is not picked. Its first mark may be up to {back_s} seconds before its segment; never start after it to make a unit shorter.{long}
Skip a segment that needs an earlier one the viewer has not seen.
Rank by how complete and strong the unit is on its own; use the score as a floor and tie-break, not the judge.
Answer JSON only: {answer}, best first.
{instructions}`;

/** The answer's schema: a pick is a segment, why, and each mark's word id (a list for one that is `many`). */
export const answerOf = (max: number, marks: Mark[]) => ({
  type: "object",
  properties: {
    picks: {
      type: "array",
      maxItems: max,
      items: {
        type: "object",
        properties: {
          unit: { type: "string" },
          reason: { type: "string" },
          ...Object.fromEntries(marks.map((m) => [m.name, m.many ? { type: "array", items: { type: "string" }, description: m.says } : { type: "string", description: m.says }])),
        },
        required: ["unit", "reason", ...marks.filter((m) => !m.many).map((m) => m.name)],
        additionalProperties: false,
      },
    },
  },
  required: ["picks"],
  additionalProperties: false,
});

interface Segment {
  ref: Ref;
  id: string;
  title: string;
  from: number;
  to: number;
  standsAlone?: boolean;
  /** Longer than `max_s`: its unit is one inside it. */
  long: boolean;
  /** Its group, as the segment's `group_by` field names it; "unknown" when it names none. */
  group: string;
  rank: number;
  /** How many segments `rank` is among: the whole recording's, or the group's own. */
  of: number;
  scores: string;
  /** The score query's first value, when it gave one. */
  score?: number;
}
interface Gathered {
  recording: string;
  eligible: Segment[];
  lines: string[];
  count: number;
  /** Set with `group_by` and `per_group`: the most one group may have picked. */
  per?: number;
  groupBy?: string;
  marks: Mark[];
  curve?: Curve;
  vars: Record<string, string>;
  max: number;
  min: number;
}

const list = (v: Ref | Ref[] | undefined): Ref[] => ([] as Ref[]).concat(v ?? []);
const number = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
const UNKNOWN = "unknown";
const groupOf = (ref: Ref, field: string): string => text(ref.data?.[field]) ?? UNKNOWN;
export const said = (output: unknown): string => (typeof output === "string" ? output : (JSON.stringify(output) ?? "nothing")).slice(0, 800);
export const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** The step's marks: at least two, named once each, the first one word; the default ones when it names none. */
function marksOf(params: Record<string, unknown>): Mark[] {
  if (!Array.isArray(params.marks)) return DEFAULT_MARKS;
  const marks = params.marks as Mark[];
  const names = marks.map((m) => m?.name);
  if (marks.length < 2 || marks[0]!.many || names.some((n, i) => typeof n !== "string" || n === "unit" || n === "reason" || names.indexOf(n) !== i))
    throw new Error(`The marks must be at least two, each named once (not "unit" or "reason"), the first not a list; they are ${JSON.stringify(names)}.`);
  return marks;
}
const curveOf = (params: Record<string, unknown>): Curve | undefined => (typeof params.curve === "object" && params.curve !== null && !Array.isArray(params.curve) ? (params.curve as Curve) : undefined);

/** The recording's lines and the eligible segments, and the variables a prompt may name. */
async function gather(inputs: Inputs, params: Record<string, unknown>, call: CallTool): Promise<Gathered> {
  const recording = list(inputs.tracks)[0]?.id;
  if (!recording) throw new Error("The node needs the recording's tracks.");
  const segments = list(inputs.segments);
  const groupBy = text(params.group_by);
  const per = groupBy && Number.isInteger(params.per_group) && (params.per_group as number) > 0 ? (params.per_group as number) : undefined;
  const skip = new Set((Array.isArray(params.skip) ? params.skip : []).map((p) => String(p).trim().toLowerCase()));
  const [min, max, tail] = [number(params.min_s, 15), number(params.max_s, 90), number(params.tail_s, 3)];
  const count = per ?? Math.min(number(params.count, 3), MAX_ELIGIBLE);
  const marks = marksOf(params);
  const curve = curveOf(params);
  // The score is the step's, else the recipe's for the segments' track by name (`<track>-scored`).
  const score = text(params.score) ?? `${text(segments[0]?.data?.track) ?? "segments"}-scored`;
  const scored = (await call("track_query", { recording, handle: score })) as QueryAnswer;
  const places = new Map(scored.spans.flatMap((s) => (s.rank !== undefined && s.ids?.[0] ? [[s.ids[0], s] as const] : [])));
  // Without per_group the recording is one group, the top half read over every segment; with it, each group's own segments are one.
  const groups = new Map<string, Ref[]>();
  for (const ref of segments) {
    const group = per ? groupOf(ref, groupBy!) : "";
    if (per && skip.has(group.toLowerCase())) continue;
    const key = group.toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), ref]);
  }
  const eligible = [...groups.values()].flatMap((refs) => {
    // The group's segments that have a score, best first: its top half is read over these (the whole recording's scored count when it is one group).
    const ranked = refs.filter((r) => places.get(r.id)?.rank !== undefined);
    const of = per ? ranked.length : scored.count;
    const half = Math.max(1, Math.ceil(of / 2));
    const order = new Map(ranked.sort((a, b) => places.get(a.id)!.rank! - places.get(b.id)!.rank!).map((r, i) => [r.id, i + 1]));
    return ranked
      .flatMap((ref): Segment[] => {
        const [from, to, span] = [Number(ref.data?.from), Number(ref.data?.to), places.get(ref.id)!];
        const rank = per ? order.get(ref.id)! : span.rank!;
        if (rank > half || !(to - from >= min && to - from <= max * LONG_FACTOR)) return [];
        const scores = Object.entries(span.scores ?? {}).map(([k, v]) => `${k} ${v}`).join(", ");
        const score = Object.values(span.scores ?? {}).find((v) => Number.isFinite(v));
        return [{ ref, id: ref.id, title: String(ref.data?.title ?? ref.id), from, to, long: to - from > max, ...(typeof ref.data?.standsAlone === "boolean" ? { standsAlone: ref.data.standsAlone } : {}), group: per ? groupOf(ref, groupBy!) : UNKNOWN, rank, of, scores, ...(score !== undefined ? { score } : {}) }];
      })
      .sort((a, b) => a.rank - b.rank)
      .slice(0, MAX_ELIGIBLE);
  });
  if (eligible.length === 0) throw new Error(`No segment is ${min} to ${max * LONG_FACTOR} s long and in the top half of ${per ? `any ${groupBy}'s segments` : "the recording's"} by score (${score}), so there is nothing to pick from.`);
  // ponytail: every word carries its id, which costs tokens, so Claude can name a word inside a line.
  const lines: string[] = [];
  for (let from = 0; ; ) {
    const page = (await call("track_lines", { recording, ...(curve?.handle ? { markers: [curve.handle] } : {}), words: true, limit: 400, from })) as LinesAnswer;
    lines.push(...page.lines);
    if (!page.truncated || page.next === undefined || page.next <= from) break;
    from = page.next;
  }
  const rows = eligible.map((s) => `${s.id} | ${s.title} | ${s.from}s | ${s.to}s | ${s.standsAlone === undefined ? "unknown" : s.standsAlone ? "yes" : "no"} | ${per ? `${s.group} | ` : ""}rank ${s.rank} of ${s.of}${s.scores ? ` (${s.scores})` : ""}${s.long ? " | LONG" : ""}`);
  return {
    recording,
    eligible,
    lines,
    count,
    ...(per ? { per, groupBy } : {}),
    marks,
    ...(curve ? { curve } : {}),
    max,
    min,
    vars: {
      lines: lines.join("\n"),
      units: rows.join("\n"),
      count: String(count),
      each: per ? ` for each ${groupBy} (the ${groupBy} column), counting each one's own segments only` : "",
      scope: per ? `that ${groupBy}'s own segments (the rank is within the ${groupBy})` : "the recording",
      long: eligible.some((s) => s.long) ? ` A segment marked LONG is longer than ${max} s: pick one whole unit inside it, its ${marks[0]!.name} as early as that unit needs.` : "",
      group_column: per ? `, ${groupBy}` : "",
      marks: marks.map((m) => `- ${m.name}${m.many ? " (a list, maybe empty)" : ""}: ${m.says}`).join("\n"),
      answer: `{"picks": [{"unit": id, "reason": "one line", ${marks.map((m) => `"${m.name}": ${m.many ? "[wordId]" : "wordId"}`).join(", ")}}]}`,
      min_s: String(min),
      max_s: String(max),
      tail_s: String(tail),
      back_s: String(BACK),
      cap_s: String(Math.max(max, CAP)),
      instructions: typeof params.instructions === "string" ? params.instructions : "",
    },
  };
}

/** The prompt with each `{name}` filled; a name nothing flows in under fails before Claude is asked. */
export function resolve(prompt: string, vars: Record<string, string>): string {
  const unknown = new Set<string>();
  const text = prompt.replace(/\{([A-Za-z_][\w.]*)\}/g, (whole, name: string) => {
    if (name in vars) return vars[name]!;
    unknown.add(whole);
    return whole;
  });
  if (unknown.size > 0) throw new Error(`The prompt names ${[...unknown].join(", ")}, which nothing flows in under; the node has ${Object.keys(vars).map((k) => `{${k}}`).join(", ")}.`);
  return text;
}

const promptOf = (params: Record<string, unknown>): string => (typeof params.prompt === "string" ? params.prompt.trim() : "");

/** What the answer depends on beyond the inputs: the resolved prompt (or, with none, the order the segments come in). Part of the cache key. */
export async function reads(inputs: Inputs, params: Record<string, unknown>, call: CallTool): Promise<unknown> {
  const g = await gather(inputs, params, call);
  const prompt = promptOf(params);
  return { prompt: prompt ? resolve(prompt, g.vars) : null, units: g.eligible.map((s) => s.id) };
}

/** A pick: the segment, why, and its marks' word ids in order (one per word of a `many` mark), null where Claude gave none. */
interface Pick {
  seg: Segment;
  reason: string;
  first: string | null;
  later: { mark: Mark; word: string | null }[];
}
const id = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** The answer's picks, each a segment offered once; every problem is named with Claude's own words after. */
function picksOf(output: unknown, g: Gathered): Pick[] {
  if (output === undefined) throw new Error("Claude's answer is not JSON: it gave no structured answer.");
  const picks = Array.isArray(output) ? output : (output as { picks?: unknown } | null)?.picks;
  if (!Array.isArray(picks)) throw new Error(`Claude's answer isn't a list of picks. Claude said: ${said(output)}`);
  const problems: string[] = [];
  const made = new Map<string, Pick>();
  picks.forEach((p: Record<string, unknown> | null, i) => {
    const seg = g.eligible.find((s) => s.id === p?.unit);
    if (!seg) problems.push(`picks[${i}].unit ${JSON.stringify(p?.unit)} isn't one of the segments offered (${g.eligible.map((s) => s.id).join(", ")}).`);
    else if (made.has(seg.id)) problems.push(`picks[${i}] picks ${seg.id} twice.`);
    else {
      const later = g.marks.slice(1).flatMap((mark) => (mark.many ? (Array.isArray(p![mark.name]) ? (p![mark.name] as unknown[]) : []).flatMap((w) => (id(w) ? [{ mark, word: id(w) }] : [])) : [{ mark, word: id(p![mark.name]) }]));
      made.set(seg.id, { seg, reason: typeof p!.reason === "string" ? p!.reason : "", first: id(p![g.marks[0]!.name]), later });
    }
  });
  if (problems.length === 0 && made.size === 0) problems.push("It picked no segment.");
  if (problems.length > 0) throw new Error(`Claude's answer doesn't fit: ${problems.join(" ")} Claude said: ${said(output)}`);
  return capped([...made.values()], (p) => p.seg, g.count, g.per);
}

/** The first `count` of a ranked list, or with `per` the first `per` of each group (a group's name read in any case). */
function capped<T>(ranked: T[], segOf: (t: T) => Segment, count: number, per?: number): T[] {
  if (!per) return ranked.slice(0, count);
  const seen = new Map<string, number>();
  return ranked.filter((t) => {
    const key = segOf(t).group.toLowerCase();
    seen.set(key, (seen.get(key) ?? 0) + 1);
    return seen.get(key)! <= per;
  });
}

export type Token = readonly [string, string];
/** The `id:word` tokens of each line the lines tool wrote with `words: true`. */
export const tokensOf = (lines: string[]): Token[][] => lines.map((l) => l.split(/\s+/).flatMap((t) => { const m = /^(w\d+):(\S+)$/.exec(t); return m ? [[m[1]!, m[2]!] as Token] : []; }));

/** A word's start or end, found by asking for a phrase of up to 4 words that starts or ends on it, as the lines carry ids and no times; null when it isn't found. */
export async function timeOf(call: CallTool, recording: string, words: string, tokens: Token[], at: number, edge: "start" | "end"): Promise<number | null> {
  const [a, b] = edge === "start" ? [at, at + 4] : [Math.max(0, at - 3), at + 1];
  const found = (await call("track_query", { recording, query: { op: "words", track: words, text: tokens.slice(a, b).map(([, text]) => text).join(" ") } })) as QueryAnswer;
  const hit = found.spans.find((s) => s.ids?.[edge === "start" ? 0 : s.ids.length - 1] === tokens[at]![0]);
  return hit ? (edge === "start" ? hit.start : hit.end) : null;
}

/** The index of the first token whose word starts at or after `t`, bisecting the words' times; null when a word isn't found, tokens.length when none starts that late. */
export async function firstFrom(call: CallTool, recording: string, words: string, tokens: Token[], t: number): Promise<number | null> {
  let [lo, hi] = [0, tokens.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const at = await timeOf(call, recording, words, tokens, mid, "start");
    if (at === null) return null;
    if (at >= t) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

const FINAL = /[.?!…]["')\]]*$/;

/**
 * Where a unit that starts at `start` starts (ticket 326): on the first word of its sentence. A sentence begins after a word ending . ? ! …, or after a
 * pause of START_PAUSE s unless the word after it is lowercase (a pause inside a sentence: "I [1.9 s] grew up in"). A start inside a sentence moves back to its
 * first word when that is at or after `lo`, else on to the next sentence's, when that is at or before `hi`; with neither it stays. With `own` (the segment's own
 * start, not a word Claude named) a sentence of at most START_TAIL words ("Oh.") or that opens with a connective ("And then…", "But…"), the first starting within ASIDE_S s of it, is
 * the tail of what came before and is passed too, up to three sentences, while the next starts by `hi`.
 * ponytail: the sentences are read in the START_LOOK s around the start, so one longer than that before it isn't seen; recordings without capitals or . ? !
 * count a pause as a sentence start; a word stretched over a peak or noise (a 15 s "I") is not looked at.
 */
export async function startOf(call: CallTool, recording: string, words: string | undefined, start: number, lo: number, hi: number, own = false): Promise<number> {
  if (!words) return start;
  const lines = tokensOf(((await call("track_lines", { recording, words: true, gap: START_PAUSE, from: Math.max(0, start - START_LOOK), to: start + START_LOOK, limit: 400 })) as LinesAnswer).lines).filter((l) => l.length > 0);
  const tokens = lines.flat();
  const firsts: number[] = [];
  lines.reduce((n, l) => {
    const last = tokens[n - 1];
    if (!last || FINAL.test(last[1]) || !/^[a-z]/.test(l[0]![1])) firsts.push(n);
    return n + l.length;
  }, 0);
  const i = tokens.length > 0 ? await firstFrom(call, recording, words, tokens, start - 0.05) : null;
  if (i === null || i >= tokens.length) return start;
  const timeAt = (c: number) => (c < firsts.length ? timeOf(call, recording, words, tokens, firsts[c]!, "start") : Promise.resolve(null));
  const inside = firsts.filter((n) => n <= i).length - 1;
  let c = inside;
  if (firsts[inside] !== i) {
    const back = await timeAt(inside);
    c = back !== null && back >= lo - 0.05 && back <= hi ? inside : inside + 1;
  }
  const tail = (k: number) => k < firsts.length && ((firsts[k + 1] ?? tokens.length) - firsts[k]! <= START_TAIL || CONNECTIVE.test(tokens[firsts[k]!]![1]));
  for (let n = 0; own && n < 3 && tail(c); n++) {
    const [here, next] = [await timeAt(c), await timeAt(c + 1)];
    if (here === null || (n === 0 && here > start + ASIDE_S) || next === null || next > hi) break;
    c++;
  }
  if (c === inside && firsts[inside] === i) return start;
  const begin = await timeAt(c);
  return begin !== null && begin <= hi ? begin : start;
}

/**
 * The peaks of the step's curve: its `query` read as it is (a curve of sound classes reads its raw channels there, as a saved query's median drops a
 * peak shorter than about 1.5 s), else, or when that can't be read, its saved `handle`; none without a curve. ponytail: one query answers at
 * most 300 spans, so a recording with more peaks than that loses its last ones.
 */
export async function peaksOf(call: CallTool, recording: string, curve: Curve | undefined): Promise<Span[]> {
  if (curve?.query) {
    try {
      return ((await call("track_query", { recording, query: curve.query })) as QueryAnswer).spans;
    } catch (error) {
      if (!curve.handle) throw error;
    }
  }
  return curve?.handle ? ((await call("track_query", { recording, handle: curve.handle })) as QueryAnswer).spans : [];
}

/**
 * Where a unit that starts at `start` in a segment ending at `to` ends (tickets 317, 324): on the last peak inside it that reaches PEAK_STRONG and
 * leaves the unit `min` s, else the last peak that does (a weak one is not the closer when a strong one came earlier); with no peak, `to` pulled
 * back to the end of the last word before it. On a peak it ends at the peak's end plus `tail`, never past `to` and never past the first word that
 * starts after the peak, and never inside a sentence: a sentence that starts over the peak and ends within ASIDE_S s of it (an aside) is kept to
 * its last word and its own peak, any other is cut before its first word. A word longer than STRETCHED s is one the peak stretched: it ends
 * STRETCH_END s after it starts.
 * With `closer` (the peak after the unit's marks, ticket 328) it ends on that peak, as on the last one.
 * ponytail: the words are found by bisecting the ids of the lines that start in the 10 s before the peak's end, and a line that began earlier than
 * that, which a pause-less stretch of speech over a long peak can, hides its words; a sentence is a run to a word ending in . ? ! or, as in `startOf`, to a
 * pause of START_PAUSE s before a capitalised word (ticket 328: "…I spent ten months in Spain and kind of Latino now [0.8 s] Ai my gods." has no stop
 * before its stretched last word), and a recording without either ends as it did before 324.
 */
export async function endOf(call: CallTool, recording: string, words: string | undefined, peaks: Span[], start: number, to: number, tail: number, min = 0, closer?: Span): Promise<number> {
  const inside = closer ? [closer] : peaks.filter((l) => l.start < to && l.end > start).sort((a, b) => b.start - a.start);
  // The words, and the places where a line ends before a capitalised one (a pause, or another speaker): a sentence's end too.
  const lines = async (from: number, until: number) => {
    const read = tokensOf(((await call("track_lines", { recording, words: true, gap: START_PAUSE, from: Math.max(0, from), to: until, limit: 400 })) as LinesAnswer).lines).filter((l) => l.length > 0);
    const ends = new Set<number>();
    read.reduce((n, l, k) => (/^[A-Z]/.test(read[k + 1]?.[0]?.[1] ?? "") && ends.add(n + l.length - 1), n + l.length), 0);
    return Object.assign(read.flat(), { ends });
  };
  if (!words) return to;
  const strong = (l: Span) => (l.peak ?? 0) >= PEAK_STRONG;
  const closeAt = async (peak: Span): Promise<number> => {
    const cap = Math.min(to, peak.end + tail);
    const tokens = await lines(peak.end - 10, Math.min(to, cap + ASIDE_S));
    const at = (i: number, edge: "start" | "end") => timeOf(call, recording, words, tokens, i, edge);
    // The first word that starts at or after the peak's last PEAK_LAP s (a word before that is the last mark's line, one inside them the speaker over the peak's tail).
    const lo = await firstFrom(call, recording, words, tokens, peak.end - PEAK_LAP);
    if (lo === null) return cap;
    const next = lo < tokens.length ? await at(lo, "start") : null;
    const plain = next === null ? cap : Math.min(cap, next);
    // The words from the last sentence-final one before the peak's end: a sentence that began over the peak and is not finished.
    const final = (i: number) => /[.?!]["')\]]*$/.test(tokens[i]![1]) || tokens.ends.has(i);
    let f = lo - 1;
    while (f >= 0 && !final(f)) f--;
    const first = f + 1;
    if (first >= lo) return plain;
    const began = await at(first, "start");
    if (began === null || began < peak.start - PEAK_LEAD) return plain;
    let e = first;
    while (e < tokens.length && !final(e)) e++;
    const [from, until] = e < tokens.length ? [await at(e, "start"), await at(e, "end")] : [null, null];
    // Not an aside: cut before the sentence, unless that leaves less than PEAK_LEAD s of the peak, when it stays as it was.
    const cut = Math.min(cap, began >= peak.start + PEAK_LEAD ? began : plain);
    if (from === null || until === null || from > peak.end + ASIDE_S) return cut;
    const done = Math.min(to, from + (until - from > STRETCHED ? STRETCH_END : until - from));
    if (done > peak.end + ASIDE_S) return cut;
    // The aside's own peak, if it has one, closes the unit as any peak does; without it the unit ends just after the aside's last word.
    const own = peaks.find((l) => l.end > peak.end && l.start >= done - 1 && l.start < done + 2);
    if (own) return closeAt(own);
    const after = e + 1 < tokens.length ? await at(e + 1, "start") : null;
    return Math.min(to, done + 1, after ?? Infinity);
  };
  // A peak that begins within KEEP_LEAD s of the end (the segment's `to`, or the next word, cut it) keeps KEEP_S s, past that word's start by KEEP_WORD s and `to` by KEEP_PAST s;
  // where that can't leave it more, the end stays (cutting before the sentence it follows would drop the last mark's line).
  const closed = async (peak: Span): Promise<number> => {
    const end = await closeAt(peak);
    const want = Math.min(peak.start + KEEP_S, peak.end + tail, to + KEEP_PAST);
    if (peak.start < end - KEEP_LEAD || want <= end) return end;
    const tokens = await lines(end - START_LOOK, want + 2);
    const at = tokens.length > 0 ? await firstFrom(call, recording, words, tokens, end - 0.05) : null;
    const next = at !== null && at < tokens.length ? await timeOf(call, recording, words, tokens, at, "start") : null;
    return Math.max(end, Math.min(want, (next ?? Infinity) + KEEP_WORD));
  };
  if (inside.length > 0) {
    const order = [...inside.filter(strong), ...inside.filter((l) => !strong(l))];
    const first = await closed(order[0]!);
    // The best peak that leaves the unit min_s; none does and the first stands; a unit under min_s then keeps the segment's end (`push`).
    if (first - start >= min) return first;
    for (const l of order.slice(1)) {
      const end = await closed(l);
      if (end - start >= min) return end;
    }
    return first;
  }
  const tokens = await lines(to - 10, to);
  const at = tokens.length > 0 ? await timeOf(call, recording, words, tokens, tokens.length - 1, "end") : null;
  return at === null ? to : Math.min(to, at);
}

/**
 * Where a unit with no curve ends: the end of the sentence its last mark's word (starting at `t`) is in, as `endOf` reads sentences, and a
 * breath after it unless the next word comes sooner; null when the words can't be read there.
 */
async function sentenceEnd(call: CallTool, recording: string, words: string, t: number): Promise<number | null> {
  const read = tokensOf(((await call("track_lines", { recording, words: true, gap: START_PAUSE, from: Math.max(0, t - 1), to: t + START_LOOK, limit: 400 })) as LinesAnswer).lines).filter((l) => l.length > 0);
  const tokens = read.flat();
  const ends = new Set<number>();
  read.reduce((n, l, k) => (/^[A-Z]/.test(read[k + 1]?.[0]?.[1] ?? "") && ends.add(n + l.length - 1), n + l.length), 0);
  const i = tokens.length > 0 ? await firstFrom(call, recording, words, tokens, t - 0.05) : null;
  if (i === null || i >= tokens.length) return null;
  let e = i;
  while (e < tokens.length - 1 && !(/[.?!]["')\]]*$/.test(tokens[e]![1]) || ends.has(e))) e++;
  const end = await timeOf(call, recording, words, tokens, e, "end");
  const next = e + 1 < tokens.length ? await timeOf(call, recording, words, tokens, e + 1, "start") : null;
  return end === null ? null : Math.max(end, Math.min(end + BREATH, next ?? Infinity));
}

interface Picked { pick: Pick; start: number; to: number; more: Record<string, unknown> }

export async function run(inputs: Inputs, params: Record<string, unknown>, { call, ask }: RunContext): Promise<Inputs> {
  const g = await gather(inputs, params, call);
  const tail = number(params.tail_s, 3);
  const prompt = promptOf(params);
  const cap = Math.max(g.max, CAP);
  const out = (seg: Segment, more: Record<string, unknown>): Ref => ({ ...seg.ref, data: { ...seg.ref.data, rank: seg.rank, ...(seg.score !== undefined ? { score: seg.score } : {}), ...(g.per ? { [g.groupBy!]: seg.group, group: seg.group } : {}), ...more } });
  let words: string | undefined | null = null;
  const wordsTrack = async () => (words === null ? (words = ((await call("recording_tracks", { recording: g.recording })) as TracksBrief).tracks.find((t) => t.kind === "words")?.id) : words);
  let peaks: Span[] | undefined;
  const allPeaks = async () => (peaks ??= await peaksOf(call, g.recording, g.curve));
  const linesOf = async (from: number, to: number) => tokensOf(((await call("track_lines", { recording: g.recording, words: true, from: Math.max(0, from), to, limit: 400 })) as LinesAnswer).lines).flat();
  const dropped: { seg: Segment; reason: string }[] = [];

  // A breath after the peak (ticket 328): the end keeps BREATH s after the last peak that starts inside the unit, past the segment's `to`,
  // unless a word starts sooner, when it ends on that word's start (cut-bits fades the sound out over it).
  const breathe = async (end: number, start: number): Promise<number> => {
    const track = await wordsTrack();
    const peak = (await allPeaks()).filter((l) => l.start >= start && l.start < end - 0.05).sort((a, b) => b.start - a.start)[0];
    if (!track || !peak || end >= peak.end + BREATH) return end;
    const tokens = await linesOf(end - START_LOOK, peak.end + BREATH + 2);
    const at = tokens.length > 0 ? await firstFrom(call, g.recording, track, tokens, end - 0.05) : null;
    if (at === null) return end;
    const next = at < tokens.length ? await timeOf(call, g.recording, track, tokens, at, "start") : null;
    return Math.max(end, Math.min(peak.end + BREATH, next ?? Infinity));
  };
  // Each pick's end is moved onto its last peak; a unit that would be under min_s keeps the segment's own end instead: a plain cut of the
  // recording ignores `data.to` and cuts the whole segment, so dropping the pick for a length it never has would lose a segment the cut makes.
  const lastPeak = async (seg: Segment, start: number): Promise<number> => {
    const moved = await endOf(call, g.recording, await wordsTrack(), await allPeaks(), start, seg.to, tail, g.min);
    return moved - start < g.min - 0.05 ? seg.to : breathe(moved, start);
  };
  const made = (s: Picked): Ref => out(s.pick.seg, { ...s.more, segment: { from: s.pick.seg.from, to: s.pick.seg.to }, ...(s.start > s.pick.seg.from ? { start: s.start } : {}), ...(s.start < s.pick.seg.from ? { from: s.start } : {}), to: r3(s.to) });
  if (!prompt) {
    const units: Ref[] = [];
    for (const seg of capped(g.eligible, (s) => s, g.count, g.per)) {
      const start = r3(await startOf(call, g.recording, await wordsTrack(), seg.from, seg.from, seg.to - g.min, true));
      units.push(made({ pick: { seg, reason: "", first: null, later: [] }, start, to: await lastPeak(seg, start), more: { reason: "By score.", marks: [] } }));
    }
    return { units, dropped: [] };
  }
  const asked = resolve(prompt, g.vars);
  if (!ask) throw new Error("The node has a prompt and no agent is configured to answer it: set `agent` in the config, or empty the prompt to pick by score.");
  // A pick is a segment offered once, so the schema's most is the segments offered; the per-group cap is checked after, as a schema can't count by key.
  const answer = await ask(asked, answerOf(g.per ? g.eligible.length : MAX_ELIGIBLE, g.marks));
  if (!answer.ok) throw new Error(`Claude's turn failed: ${answer.error}`);
  const picked = picksOf(answer.output, g);
  const tokens = tokensOf(g.lines).flat();
  const track = await wordsTrack();
  const [opening] = g.marks;
  /** A word id's start in the recording, or why it has none. */
  const place = async (word: string): Promise<number | string> => {
    const at = tokens.findIndex(([w]) => w === word);
    if (at < 0) return `${word} isn't a word of the recording's lines`;
    const t = track ? await timeOf(call, g.recording, track, tokens, at, "start") : null;
    return t === null ? `${word} couldn't be placed in time` : t;
  };
  const units: Picked[] = [];
  for (const pick of picked) {
    const { seg } = pick;
    const marks: { name: string; at: number; word?: string }[] = [];
    const more: Record<string, unknown> = { reason: pick.reason, marks };
    // The later marks that are inside the segment; the unit's peak is the one after the last of them.
    const parts: { t: number; name: string }[] = [];
    for (const { mark, word } of pick.later) {
      const t = word === null ? "none was given" : await place(word);
      if (typeof t === "number" && t >= seg.from - 0.05 && t <= seg.to) {
        parts.push({ t, name: mark.name });
        marks.push({ name: mark.name, at: r3(t), word: word! });
      } else if (!mark.many) more[`${mark.name}Dropped`] = `The ${mark.name} was dropped: ${typeof t === "string" ? t : `${word} (${r3(t)} s) isn't inside the segment`}.`;
    }
    const next = parts[0] ?? null;
    const last = parts.length > 0 ? Math.max(...parts.map((p) => p.t)) : null;
    // The start is the first mark's sentence, back to BACK s before the segment and never past it; a first mark that can't be placed, or comes
    // after the next one, gives way to the segment's own start (the check then reads it), one earlier than the limit drops the pick: it is never cut to fit.
    const lo = Math.max(0, seg.from - BACK);
    const p = pick.first === null ? "none was given" : await place(pick.first);
    if (typeof p === "number" && p < lo - 0.05) {
      dropped.push({ seg, reason: `its ${opening!.name} ${pick.first} (${r3(p)} s) is more than ${BACK} s before its segment (${seg.from} s)` });
      continue;
    }
    let start: number;
    if (typeof p === "number" && p <= (next?.t ?? seg.to)) {
      start = await startOf(call, g.recording, track, p, lo, p);
      marks.unshift({ name: opening!.name, at: r3(p), word: pick.first! });
    } else {
      more[`${opening!.name}Dropped`] = `The ${opening!.name} was dropped: ${typeof p === "string" ? p : `${pick.first} (${r3(p)} s) is after the ${next === null ? "segment's end" : next.name}`}.`;
      start = await startOf(call, g.recording, track, seg.from, seg.from, seg.to - g.min, true);
    }
    start = r3(start);
    // The unit's peak: the first strong one that starts from just before its last mark's line to MARK_PEAK s after, else the first one; with none, the segment's last peak.
    const after = last === null ? [] : (await allPeaks()).filter((l) => l.start >= last - PEAK_LEAD && l.start < Math.min(seg.to, last + MARK_PEAK)).sort((a, b) => a.start - b.start);
    const closer = after.find((l) => (l.peak ?? 0) >= PEAK_STRONG) ?? after[0];
    if (closer) marks.push({ name: g.curve?.mark ?? "peak", at: r3(closer.start) });
    // With no curve, the unit ends on its last mark's sentence, a breath after it.
    const spoken = !g.curve && last !== null && track ? await sentenceEnd(call, g.recording, track, last) : null;
    const to = closer ? await breathe(await endOf(call, g.recording, track, await allPeaks(), start, seg.to, tail, 0, closer), start) : spoken !== null ? r3(spoken) : await lastPeak(seg, start);
    if (to - start > cap + 0.05) {
      dropped.push({ seg, reason: `the unit runs ${Math.round(to - start)} s from its ${opening!.name} to its end, over ${cap} s` });
      continue;
    }
    units.push({ pick, start, to, more });
  }
  if (units.length === 0) throw new Error(`Every segment Claude picked was dropped: ${dropped.map((d) => `${d.seg.id}: ${d.reason}`).join("; ")}.`);
  // The dropped segments are the item's own, each one a cut could still take, with why it was left out.
  return { units: units.map(made), dropped: dropped.map((d) => out(d.seg, { reason: d.reason })) };
}

const MARK = { type: "object", properties: { name: { type: "string", pattern: "^[a-z][a-z0-9_]*$" }, says: { type: "string", minLength: 1 }, many: { type: "boolean" } }, required: ["name", "says"], additionalProperties: false };

const pickUnits: StepDef = {
  id: "pick-units",
  was: ["pick-shorts"],
  name: "Ask Claude: pick moments",
  summary: "Picks the best moments of a transcript as clips.",
  stage: "find",
  version: "2.0.0",
  about:
    "Picks the best moments of a transcript as clips. Claude reads a recording's lines and picks the segments that make the best units, each one whole: from the line that sets it up (who and what it is about, up to 60 s before its segment) to a breath after the end of its last mark, or the `curve`'s peak after it. The segments are ranked by the `score` query, read per group with `group_by`, and each pick names its `marks` by word id, each mark said in a line of the prompt. With an empty prompt, no Claude: the best scores first. Whether each reads alone is Check reads alone's.",
  takes: [port("tracks", "tracks", "What the prep learned of the recording."), port("segments", "bit", "Every segment of the recording (a prep's sections).", true)],
  makes: [
    port("units", "bit", "The picked units, best first; `start` (seconds of the recording) is where its first mark's sentence begins when inside its segment, `from` when before it, `to` a breath after its end, `reason` why, `marks` each `{ name, at, word? }`, `score` its score, `segment` the segment's own `{ from, to }`, and with `group_by` `group` (and that field) its group.", true),
    port("dropped", "bit", "The picks left out, each with `reason`: why. A list, maybe empty.", true),
  ],
  params: schema({
    score: { type: "string", minLength: 1, description: "The saved query that ranks the segments (a `score` query, from `recording_tracks`); the recipe's `<segments track>-scored` when left out." },
    curve: {
      type: "object",
      properties: { handle: { type: "string", minLength: 1 }, query: { type: "object" }, mark: { type: "string", minLength: 1 } },
      additionalProperties: false,
      description: "The curve whose peaks end a unit: `handle` a saved query marked into the lines (and read for its peaks when there is no `query`), `query` the peaks read as it is, `mark` what the closing peak is called among the marks (`peak`). Left out, a unit ends on its last mark's line, or its segment's last word.",
    },
    marks: { type: "array", minItems: 2, items: MARK, default: DEFAULT_MARKS, description: "What each pick names by word id, in order, each with the line of prompt text that says what it is: the first is where the unit starts, every later one is inside the segment and the unit ends after the last. `many` makes one a list (none or several)." },
    group_by: { type: "string", minLength: 1, description: "A field of the segments (`speaker`) whose value groups them: with `per_group`, each group is read on its own. A segment that names none is in the group `unknown`." },
    skip: { type: "array", items: { type: "string" }, default: [], description: "With `group_by`, the groups left out, matched in any case." },
    // ponytail: no `default: null`, so a missing value is the whole recording and an open param asked at Run still reads as an integer.
    per_group: { type: "integer", minimum: 1, maximum: 12, description: "With `group_by`: pick up to this many for each group, reading the length window, the top half by score and the cap of 12 within each group's own segments. Left out: `count` over the whole recording." },
    ...PICKING,
    prompt: { type: "string", default: PICK_PROMPT, description: "What Claude is told, with {lines}, {units}, {count}, {each}, {scope}, {group_column}, {long}, {marks}, {answer}, {min_s}, {max_s}, {tail_s}, {back_s}, {cap_s} and {instructions} filled in; a name that is none of these fails the node. Empty: no Claude, the best scores first." },
  }),
  lane: "agent",
  tool: null,
  cache: true,
  family: "choose",
  needs: { tracks: ["audio-events"], ifParam: "curve", without: "it picks from the words alone, with no peaks to weigh" },
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "pick-units" runs itself: its outputs are what its run makes.');
  },
  run: run,
  reads: reads,
};

export default pickUnits;
