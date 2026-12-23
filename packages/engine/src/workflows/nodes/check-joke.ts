import type { QueryAnswer, Span, SpanQuery } from "@homestudio/contract/tracks";
import type { TracksBrief } from "../../tracks/tools";
import type { Inputs, Ref, RunContext } from "../nodes";
import { fixedWords } from "./fixed-words";
import { r3, said } from "./pick-units";
import type { StepDef } from "../nodes";

import { claudeReads, port, schema, together } from "./shared";

/**
 * The check-joke node's own run (comedy-pass 504): Claude reads each unit's words as sentences, with the room's laughs written between
 * them (soft ones too: the max of the laugh channels, on `laugh_on`, off `laugh_off`, gaps of `laugh_gap_s` or less merged), and names
 * per unit the premise's sentence, the punchline's, the laugh after the punchline, the last laugh of the joke and a 1 to 5 score; at most
 * BATCH units a call. The step then moves the unit's edges by rule, never mid-word:
 * - start: LEAD s before the premise sentence's first word, never into the word before it;
 * - end: `breath_s` (BREATH) after the last laugh. Landing inside speech, it goes to the end of that sentence when that ends within WITHIN s,
 *   else to the middle of the widest pause after the laugh (one that starts NEAR s or more after it ends) up to SPAN_PAST s past that
 *   point, else after the word said over the laugh's end (its sentence's, within WITHIN s): a clip never ends before its laugh is over.
 * Crowd work (`kind` "crowd": a line from the room or a question to someone in it, and the comic's comeback) is told from a written joke (Claude's `kind`; without one, a
 * unit Check reads alone already marked) and marked `crowdWork`: it keeps the whole exchange (its premise is the first line to the room, never moved by a caller's turn snap), is scored on the exchange
 * and the comeback's laugh, and is weak only at CROWD_WEAK.
 * Each unit gets the four marks (premise, punchline, laugh, laugh end) and the score, which cut-bits writes on its cut (the Cuts lane draws
 * the marks); one scored WEAK or less stays, marked `weak` with why. With no prompt the units pass through.
 * ponytail: a unit the answer leaves out, or whose premise or last laugh isn't one shown, keeps its edges; the run counts one Claude call
 * for the item, and more than BATCH units make one more call per BATCH. No call needs another's answer, so they are asked together (783).
 */

/** The most units one Claude call reads. */
export const BATCH = 10;
/** A pause this long between words ends a sentence, as does a word ending . ? ! …, and one of CAPITAL_PAUSE does before a word that isn't lowercase. */
const PAUSE = 0.5;
const CAPITAL_PAUSE = 0.4;
/** The start comes this many s before the premise sentence's first word. */
const LEAD = 0.25;
/** A sentence that ends within this many s of where the breath lands is kept whole. */
const WITHIN = 1.5;
/** A sentence's end keeps this many s, unless the next word starts sooner. */
const TAIL = 0.1;
/** A pause counts as after the laugh when it starts this many s or more after its end: a word ending as the laugh does is still over it. */
const NEAR = 0.1;
/** The widest pause is looked for up to this many s past where the breath lands. */
const SPAN_PAST = 0.5;
/**
 * The breath after the last laugh, from the laugh's end as the curve query gives it: a frame's time is a quarter second into its window, so
 * a laugh ends there about 0.25 s after the last window that heard it, and 0.75 s after that end is about 1 s after the laugh (the 2026-11-08
 * hand check of Ask the Panel read the windows' own starts). ponytail: the quarter second is that curve's (hop 0.5 s, start 0.25 s).
 */
export const BREATH = 0.75;
/**
 * A laugh that reaches TAG_PEAK and starts within TAG_GAP s of the last laugh's end is a tag's on the same joke: the last laugh moves on to it
 * (again, while one follows). Ruled on the 2026-11-08 hand check: no last laugh there has such a laugh after it, and a soft one over a hand-off doesn't count.
 */
const TAG_GAP = 1.5;
const TAG_PEAK = 0.4;
/** A score at or under this is weak: the unit stays, marked. */
const WEAK = 2;
/** Crowd work is tested with more leniency: weak only at this score or under. */
const CROWD_WEAK = 1;
/** The seconds of words one read asks for: `track_query` answers at most 300 spans, so longer stretches are read in windows. */
const PAGE = 60;
/** The sound classes a laugh is the most of. */
const LAUGH_CHANNELS = ["laughter", "giggling", "snicker", "belly_laugh", "chuckle_chortle"];

export const JOKE_PROMPT = `Each clip below is cut from a recording of a live show, for a viewer who starts watching at its start. Its words are written one sentence a line, each line led by its first word's id, its time in seconds and who says it; the room's laughs are written between them as "(laugh L3 371.0-373.5 s, peak 0.94)", the peak from 0 to 1 (under 0.5 is a soft laugh). "Before" is what is said just before the clip, "After" what comes after its end.
For each clip find how its joke works:
- premise: the id of the first word of the line where the joke starts. That is the clip's own first line, unless that line is no part of the joke: a hand-off to someone (a name and "what do you think?"), a name asked or said back, the tail of what came before; then the first line after it. A line that opens the joke counts even before its subject is said: an announcement that the next one is coming, a lead-in ("Alright, so ..."), someone starting to read a question out. Never skip ahead to where the subject's own words come. Pick a "Before" line only when the clip's own words never set the joke up. A remark before the question is put (about who asked it, or that they are back) is no part of the joke either: start on the question.
- punchline: the id of the first word of the sentence that gets the joke's main laugh.
- laugh: the id of the laugh right after the punchline (it may start while the punchline is still being said), or null when the room doesn't laugh.
- last_laugh: the id of the last laugh the joke earns: the punchline's laugh, or a later one for a tag, a callback or a comeback on the same joke. Look at the first lines of "After" too: a comeback or tag on the clip's joke said right after its end (a reaction to it, a closing quip on it) that the room laughs at is part of it, and its laugh is the last one. The clip's own end may run past its joke: then end earlier, on the joke's own last laugh. A joke is over at: the next person's turn or answer; a hand-off to someone (a name and "what do you think?"), and a soft laugh (peak under 0.4) over it; someone else in the room speaking up (a heckle, a shout) and the comeback to them, which is a new bit (crowd work: that whole exchange is the bit, from the line that starts it through the comeback's laugh); a new subject. A clip that holds a whole segment (a question put to several people, their answers and how it ends) ends on the segment's last laugh, a reaction to how it ended included. A line whose speaker is "room" is said from the room: it, and the reply to it, start a new bit, crowd work.
- kind: "crowd" for crowd work, else "joke". Crowd work is the comic talking to someone in the room and getting something back: a line from the room (a heckle, a shout, an answer to "where are you from?") or a question put to an audience member, and the comic's reply to it. It is judged as its own thing, not as a written joke: there is no premise and punchline to find, the exchange is the joke. For crowd work, premise is the first line to the room, or the first line from the room, that starts the exchange (the question to them, their line), punchline is the comic's comeback (or the line that gets the exchange's biggest laugh), last_laugh is the comeback's laugh or a later one on the same exchange, and the room's line and the reply to it are one bit, not two. Who the person is, or what they said, need not be set up: the exchange tells it.
- score: 1 to 5, how well the clip plays alone as a joke: 5 a clean setup and a big payoff, 3 it works, 1 or 2 weak (no clear payoff, or it needs what the viewer hasn't seen). For crowd work score the exchange and the comeback's laugh, with more leniency: 5 a comeback that lands big on what the person said, 3 a fun exchange that gets a laugh, 2 or less only when the comeback gets no laugh or the exchange goes nowhere.
- reason: one line on how the joke works (for crowd work, how the comic turns the person's line).
{units}
Answer JSON only: {"clips": [{"clip": id, "kind": "joke" or "crowd", "premise": wordId, "punchline": wordId, "laugh": laughId or null, "last_laugh": laughId or null, "score": 1-5, "reason": "one line"}]}`;

export const JOKE_ANSWER = {
  type: "object",
  properties: {
    clips: {
      type: "array",
      items: {
        type: "object",
        properties: {
          clip: { type: "string" },
          kind: { type: "string", enum: ["joke", "crowd"] },
          premise: { type: "string" },
          punchline: { type: "string" },
          laugh: { type: ["string", "null"] },
          last_laugh: { type: ["string", "null"] },
          score: { type: "integer", minimum: 1, maximum: 5 },
          reason: { type: "string" },
        },
        required: ["clip", "kind", "premise", "punchline", "laugh", "last_laugh", "score", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["clips"],
  additionalProperties: false,
};

export interface Word {
  id: string;
  text: string;
  start: number;
  end: number;
  label?: string;
}
/** A start rule: the index of the word a unit starts on, from Claude's premise word `p` and punchline word `k` (-1 when not shown). */
export type Snap = (words: Word[], p: number, k: number) => number;
interface Laugh extends Span {
  id: string;
}
interface Verdict {
  clip?: unknown;
  kind?: unknown;
  premise?: unknown;
  punchline?: unknown;
  laugh?: unknown;
  last_laugh?: unknown;
  score?: unknown;
  reason?: unknown;
}

const list = (v: Ref | Ref[] | undefined): Ref[] => ([] as Ref[]).concat(v ?? []);
const number = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const FINAL = /[.?!…]["')\]]*$/;

/** Whether a sentence ends after `words[i]`: its text ends one, or a pause of PAUSE s follows it, or one of CAPITAL_PAUSE s before a word that isn't lowercase. */
export const endsAt = (words: Word[], i: number): boolean => {
  if (FINAL.test(words[i]!.text)) return true;
  const next = words[i + 1];
  if (!next) return false;
  const pause = next.start - words[i]!.end;
  return pause >= PAUSE - 1e-6 || (pause >= CAPITAL_PAUSE - 1e-6 && !/^[a-z]/.test(next.text));
};

/** The index of the first word of the sentence `words[i]` is in. */
export function sentenceStart(words: Word[], i: number): number {
  while (i > 0 && !endsAt(words, i - 1)) i--;
  return i;
}

/** Where a unit whose premise sentence holds `words[i]` starts: LEAD s before the sentence's first word, never into the word before it. */
export function startAt(words: Word[], i: number): number {
  const s = sentenceStart(words, i);
  return r3(Math.max(words[s]!.start - LEAD, words[s - 1]?.end ?? 0, 0));
}

/** Where a unit whose last laugh ends at `end` ends: `breath` s after it, out of speech as the node's doc says. `words` cover the stretch around it. */
export function endAt(words: Word[], end: number, breath: number): number {
  const t = end + breath;
  let i = words.findIndex((w) => w.start < t && t < w.end);
  if (i < 0) {
    const j = words.findIndex((w) => w.start >= t);
    // In a pause, or past the words: it lands out of speech.
    if (j <= 0 || endsAt(words, j - 1)) return r3(t);
    i = j - 1;
  }
  let e = i;
  while (e < words.length - 1 && !endsAt(words, e)) e++;
  if (words[e]!.end <= t + WITHIN) return r3(Math.min(words[e]!.end + TAIL, words[e + 1]?.start ?? Infinity));
  const gaps = words.slice(0, -1).flatMap((w, k) => (w.end >= end + NEAR - 1e-6 && words[k + 1]!.start <= t + SPAN_PAST ? [{ a: w.end, b: words[k + 1]!.start }] : []));
  const mid = (g: { a: number; b: number }) => (g.a + g.b) / 2;
  const widest = gaps.sort((x, y) => r3(y.b - y.a) - r3(x.b - x.a) || Math.abs(mid(x) - t) - Math.abs(mid(y) - t))[0];
  if (widest) return r3(mid(widest));
  // No pause. A clip never ends before its laugh is over: with a word said over the laugh's end (however stretched), the end goes
  // after it, at the end of its sentence when that ends within WITHIN s, else at the end of the word; with none over it, before the next word.
  const k = words.findIndex((w) => w.end > end);
  if (k < 0) return r3(Math.max(t, words[words.length - 1]!.end));
  const w = words[k]!;
  if (w.start >= end) return r3(Math.max(w.start - 0.05, words[k - 1]?.end ?? 0, end));
  let s = k;
  while (s < words.length - 1 && !endsAt(words, s)) s++;
  const last = words[s]!.end <= w.end + WITHIN ? s : k;
  return r3(Math.max(end, Math.min(words[last]!.end + TAIL, words[last + 1]?.start ?? Infinity)));
}

/** The query for the room's laughs: the most of the laugh channels of `track`, above `on` until at or under `off`, gaps of `gap` s or less merged. */
export const laughsQuery = (track: string, channels: string[], on: number, off: number, gap: number): SpanQuery => ({
  op: "mergeGaps",
  seconds: gap,
  of: { op: "above", on, off, of: { op: "max", of: channels.map((label) => ({ op: "channel" as const, track, label })) } },
});

/**
 * The seconds from `a` to `b` as a span query: the whole recording (the gaps between no words, since none is 1e9 s long) padded in to them.
 * ponytail: a query can't name seconds plainly, so the window is made of ops `track_query` already reads.
 */
export const window = (words: string, seconds: number, a: number, b: number): SpanQuery => ({
  op: "pad",
  of: { op: "not", of: { op: "minLength", seconds: 1e9, of: { op: "words", track: words } } },
  before: -Math.max(0, a),
  after: Math.min(seconds, b) - seconds,
});

export async function run(inputs: Inputs, params: Record<string, unknown>, { call, ask }: RunContext): Promise<Inputs> {
  const given = list(inputs.units);
  const prompt = typeof params.prompt === "string" ? params.prompt.trim() : "";
  if (!prompt || given.length === 0) return { units: given };
  if (!ask) throw new Error("The node has a prompt and no agent is configured to answer it: set `agent` in the config, or empty the prompt to pass the units through unchecked.");
  const recording = list(inputs.tracks)[0]?.id;
  if (!recording) throw new Error("The node needs the recording's tracks.");
  const [on, off, gap, breath] = [number(params.laugh_on, 0.3), number(params.laugh_off, 0.2), number(params.laugh_gap_s, 0.5), number(params.breath_s, BREATH)];
  const [before, after] = [number(params.before_s, 10), number(params.after_s, 10)];
  // A caller's own start rule (more-clips' turn snap), by code only: a workflow's params can't hold a function.
  const snap = typeof params.snap === "function" ? (params.snap as Snap) : undefined;
  const brief = (await call("recording_tracks", { recording })) as TracksBrief;
  const wordsTrack = brief.tracks.find((t) => t.kind === "words")?.id;
  if (!wordsTrack) throw new Error(`${recording} has no words track: prep it for words first.`);
  const curve = brief.tracks.find((t) => t.kind === "curve" && t.labels.some((l) => LAUGH_CHANNELS.includes(l.id)));
  if (!curve) throw new Error(`${recording} has no sound-class curve with a laugh channel (${LAUGH_CHANNELS.join(", ")}): prep it for audio events first.`);
  const channels = LAUGH_CHANNELS.filter((c) => curve.labels.some((l) => l.id === c));
  const laughs = laughsQuery(curve.id, channels, on, off, gap);

  // The composition's corrected words (Check the words, a hand fix) are what Claude reads, not the first hearing.
  const fixed = await fixedWords(call, list(inputs.composition)[0]);
  const query = (q: SpanQuery, withWords = false) => call("track_query", { recording, query: q, ...(withWords ? { withWords } : {}) }) as Promise<Omit<QueryAnswer, "spans"> & { spans: (Span & { words?: string })[] }>;
  // The words from a to b, by windows of PAGE s (halved when one still holds over 300), each word read once where it starts.
  const wordsIn = async (a: number, b: number): Promise<Word[]> => {
    const read = async (x: number, y: number): Promise<Word[]> => {
      const found = await query({ op: "within", of: { op: "words", track: wordsTrack }, in: window(wordsTrack, brief.seconds, x, y + 5) }, true);
      if (found.truncated && y - x > 2) return [...(await read(x, (x + y) / 2)), ...(await read((x + y) / 2, y))];
      return found.spans.filter((s) => s.start >= x && s.start < y && s.ids?.[0]).map((s) => ({ id: s.ids![0]!, text: s.words ?? "", start: s.start, end: s.end, ...(s.label ? { label: s.label } : {}) }));
    };
    const out: Word[] = [];
    for (let x = Math.max(0, a); x < b; x += PAGE) out.push(...(await read(x, Math.min(b, x + PAGE))));
    return out;
  };
  const laughsIn = async (a: number, b: number): Promise<Span[]> => (await query({ op: "within", of: laughs, in: window(wordsTrack, brief.seconds, a, b + 30) })).spans.filter((s) => s.start >= a && s.start < b);

  // Each unit's words and laughs, from `before_s` before its start to `after_s` after its end; laughs numbered across the call.
  const units = given.map((ref) => {
    const d = ref.data ?? {};
    const from = Number(d.from);
    return { ref, start: typeof d.start === "number" ? d.start : from, to: Number(d.to), words: [] as Word[], laughs: [] as Laugh[] };
  });
  const out = new Map<Ref, Ref>();
  // Read batch by batch, so the laughs are numbered in order; asked together.
  const reads: { batch: typeof units; question: string }[] = [];
  let n = 0;
  for (let b = 0; b < units.length; b += BATCH) {
    const batch = units.slice(b, b + BATCH);
    const blocks: string[] = [];
    for (const u of batch) {
      if (!(u.to > u.start)) continue;
      u.words = (await wordsIn(u.start - before, u.to + after + 5)).map((w) => (fixed.has(w.id) ? { ...w, text: fixed.get(w.id)! } : w));
      u.laughs = (await laughsIn(u.start - before, u.to + after)).map((l) => ({ ...l, id: `L${++n}` }));
      blocks.push(`Clip ${u.ref.id} (${r3(u.start)} to ${r3(u.to)} s):\n${write(u.words, u.laughs, u.start, u.to, u.to + after)}`);
    }
    if (blocks.length > 0) reads.push({ batch, question: prompt.replace("{units}", () => blocks.join("\n\n")) });
  }
  const answers = await together(
    reads.map(async ({ batch, question }) => {
      const answer = await ask(question, JOKE_ANSWER);
      if (!answer.ok) throw new Error(`Claude's check of the jokes failed: ${answer.error}`);
      const found = (answer.output as { clips?: unknown } | null)?.clips;
      if (!Array.isArray(found)) throw new Error(`Claude's check isn't a list of clips. Claude said: ${said(answer.output)}`);
      return { batch, verdicts: new Map((found as Verdict[]).map((v) => [String(v?.clip), v])) };
    }),
  );
  for (const { batch, verdicts } of answers)
    for (const u of batch) {
      const v = verdicts.get(u.ref.id);
      if (v) out.set(u.ref, moved(u, v, breath, snap));
    }
  return { units: given.map((ref) => out.get(ref) ?? ref) };
}

/** A unit's words, a sentence a line, with its laughs between them where they start; "Before" up to `start`, "After" from `to` to `until`. */
function write(words: Word[], laughs: Laugh[], start: number, to: number, until: number): string {
  const rows: { at: number; text: string }[] = [];
  for (let i = 0; i < words.length; ) {
    let e = i;
    while (e < words.length - 1 && !endsAt(words, e)) e++;
    const w = words[i]!;
    if (w.start < until) rows.push({ at: w.start, text: `${w.id} ${r3(w.start)}${w.label ? ` ${w.label}` : ""}: ${words.slice(i, e + 1).map((x) => x.text).join(" ")}` });
    i = e + 1;
  }
  for (const l of laughs) rows.push({ at: l.start, text: `(laugh ${l.id} ${l.start}-${l.end} s, peak ${l.peak ?? "?"})` });
  rows.sort((a, b) => a.at - b.at);
  const part = (name: string, a: number, b: number) => {
    const these = rows.filter((r) => r.at >= a - 0.05 && r.at < b - 0.05);
    return these.length > 0 ? [`${name}:`, ...these.map((r) => r.text)] : [];
  };
  return [...part("Before", -Infinity, start), ...part("Clip", start, to), ...part("After", to, Infinity)].join("\n");
}

/** The unit with its edges moved on Claude's answer, its marks and score; as it was where the answer doesn't place its premise or last laugh. */
function moved(u: { ref: Ref; start: number; to: number; words: Word[]; laughs: Laugh[] }, v: Verdict, breath: number, snap?: Snap): Ref {
  const at = (id: unknown) => u.words.findIndex((w) => w.id === id);
  const laugh = (id: unknown) => u.laughs.find((l) => l.id === id);
  const k = at(v.punchline);
  // Crowd work keeps the whole exchange: a caller's turn snap would skip the line to the room (a name asked, a hand-off) as filler.
  // Claude's `kind` tells it; a unit Check reads alone marked is crowd work only when the answer gives no kind.
  const crowd = v.kind === "crowd" || v.kind === "joke" ? v.kind === "crowd" : u.ref.data?.crowdWork === true;
  const p = snap && !crowd && at(v.premise) >= 0 ? snap(u.words, at(v.premise), k) : at(v.premise);
  const first = laugh(v.laugh);
  let last = laugh(v.last_laugh);
  for (let tag: Laugh | undefined; last && (tag = u.laughs.find((l) => l.start > last!.start && l.start - last!.end <= TAG_GAP && (l.peak ?? 0) >= TAG_PEAK)); ) last = tag;
  const score = typeof v.score === "number" ? Math.round(v.score) : undefined;
  const why = typeof v.reason === "string" ? v.reason.trim() : "";
  let [from, to] = [p >= 0 ? startAt(u.words, p) : u.start, last ? endAt(u.words, last.end, breath) : u.to];
  if (!(to - from > 1)) [from, to] = [u.start, u.to];
  const s = p >= 0 ? sentenceStart(u.words, p) : -1;
  const marks = [
    ...(s >= 0 ? [{ name: "premise", at: r3(u.words[s]!.start), word: u.words[s]!.id }] : []),
    ...(k >= 0 ? [{ name: "punchline", at: r3(u.words[k]!.start), word: u.words[k]!.id }] : []),
    ...(first ? [{ name: "laugh", at: r3(first.start) }] : []),
    ...(last ? [{ name: "laugh end", at: r3(last.end) }] : []),
  ];
  const { start: _start, crowdWork: _crowdWork, ...data } = u.ref.data ?? {};
  const weak = score !== undefined && score <= (crowd ? CROWD_WEAK : WEAK);
  return {
    ...u.ref,
    data: {
      ...data,
      from,
      to,
      marks,
      ...(crowd ? { crowdWork: true } : {}),
      ...(score !== undefined ? { score } : {}),
      ...(weak ? { weak: true, reason: `Weak (${score}/5): ${why || (crowd ? "the exchange doesn't land alone" : "the joke doesn't land alone")}` } : {}),
      ...(why ? { joke: crowd ? `Crowd work: ${why}` : why } : {}),
    },
  };
}

const checkJoke: StepDef = {
  id: "check-joke",
  name: "Ask Claude: check the joke",
  summary: "Marks each joke's setup, punchline and last laugh, then scores it.",
  stage: "find",
  version: "1.2.1",
  about:
    `Marks each joke's setup, punchline and last laugh, then scores it. Claude reads each unit's words with the room's laughs written between them (soft ones too) and names its premise, punchline, the laugh after the punchline, the joke's last laugh and a 1 to 5 score, at most ${BATCH} units a call. Each unit then starts just before its premise's sentence and ends a breath after its last laugh, never mid-word, with the four marks and the score, which its cut shows; one scored 1 or 2 stays, marked weak. Crowd work (a line from the room or to someone in it, and the comeback) is told from a written joke and marked \`crowdWork\`: it keeps the whole exchange from the first line to the room, is scored on the exchange and the comeback's laugh, and is weak only at 1. Given the composition, the words it corrected are the ones Claude reads. With an empty prompt it passes the units through.`,
  takes: [port("units", "bit", "The units to check, from Pick units or Check reads alone.", true), port("tracks", "tracks", "What the prep learned of their recording: its words and its sound classes."), { ...port("composition", "composition", "The composition whose voice reads the recording (Check the words ran on it): its corrected words, a hand fix included, are the words Claude reads. Left out, the recording's words as first heard."), optional: true }],
  makes: [port("units", "bit", "The same units, each one Claude read with its `from` and `to` moved, its `marks` (premise, punchline, laugh, laugh end), its `score`, `crowdWork: true` for crowd work (the whole exchange, scored more leniently), and `weak` with why when it scored 1 or 2 (1 for crowd work).", true)],
  params: schema({
    prompt: { type: "string", default: JOKE_PROMPT, description: "What Claude is told, with {units} filled in (each unit's sentences with the laughs between them, and what comes just before and after). Empty: no Claude, the units pass through." },
    laugh_on: { type: "number", minimum: 0, maximum: 1, default: 0.3, description: "A laugh starts where the most of the laugh channels goes over this." },
    laugh_off: { type: "number", minimum: 0, maximum: 1, default: 0.2, description: "And holds until it is at or under this." },
    laugh_gap_s: { type: "number", minimum: 0, default: 0.5, description: "Laughs this many seconds apart or closer are one." },
    breath_s: { type: "number", minimum: 0, default: BREATH, description: "How long a unit runs on after its last laugh's end as the laugh curve gives it (a quarter second after the laugh), in seconds, before it is kept out of speech." },
    before_s: { type: "number", minimum: 0, default: 10, description: "How much before a unit Claude reads, in seconds." },
    after_s: { type: "number", minimum: 0, default: 10, description: "How much after a unit Claude reads, in seconds: a tag's laugh there may end it." },
  }),
  lane: "agent",
  tool: null,
  cache: true,
  family: "choose",
  needs: { tracks: ["audio-events"], without: "skips with a note: no laughs to read" },
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "check-joke" runs itself: its outputs are what its run makes.');
  },
  run: run,
  reads: claudeReads(JOKE_PROMPT),
};

export default checkJoke;
