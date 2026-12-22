import type { QueryAnswer, Span } from "@homestudio/contract/tracks";
import type { TracksBrief } from "../../tracks/tools";
import type { Inputs, Ref, RunContext } from "../nodes";
import { endAt, endsAt, JOKE_PROMPT, laughsQuery, run as jokeRun, type Word, window } from "./check-joke";
import { r3 } from "./pick-units";
import { BREATH } from "./check-joke";
import type { StepDef } from "../nodes";


import { claudeReads, port, schema } from "./shared";

/**
 * The more-clips node (comedy-pass 505): the strong laughs of the recording that no short unit holds, each made a candidate unit and run
 * through Check the joke (its own `run`, called here: one Claude call per BATCH candidates, so at most one per 10 units), which finds the
 * premise and last laugh, moves the edges, marks the joke and scores it. The units it was given pass through, followed by the proposals.
 * - a laugh is strong at `strong` (peak of the most of the laugh channels) or over; it is held when a given unit of `short_s` or less spans it,
 *   or a dropped one that says `heldBy` (comedy-pass 521: Check reads alone dropped it as the longer unit around it holds what it misses, so
 *   that unit is the clip for the stretch and a proposal there would miss the same);
 * - the strong laughs left are grouped (those `cluster_gap_s` or less apart are one laugh), and a group's candidate runs from `look_s` before
 *   its first laugh (never before the previous group's end) to a breath after its last;
 * - a proposal's start is snapped to the turns of the words' speakers (`snapStart`), not left to Claude's premise line: the start of the
 *   punchline speaker's turn (its opening filler skipped), or the line before it that puts the problem to them, said within ANSWER s of the punchline;
 * - its end (`endOf`): its last strong laugh, not a weak tag after it; an answer still going there runs to its speaker's turn's end and its laugh;
 * - a proposal Check the joke couldn't place, mostly held by a short unit or with its punchline in one, or mostly overlapping a better proposal, is dropped
 *   (one answer read as two jokes snaps to one start, so the longer stays; two reads on one punchline keep the shorter, which ends on its laughs);
 *   a weak one stays, marked.
 * Each proposal says `madeBy: "more-clips"` and its `reason` (which a cut shows) starts "More clips".
 * ponytail: no cap on proposals (ruled: more clips that might work beat certain ones); with no prompt the units pass through unchanged.
 */

export const MORE_PROMPT = JOKE_PROMPT.replace(
  /- premise:.*\n/,
  `- premise: the id of the first word of the line where the joke the clip's LAST laugh belongs to starts. The clip is a stretch cut with room before its last laugh, so it may begin in the tail of an earlier bit, a vote, a hand-off or another person's answer: find the joke that laugh answers and start on its first line, the earliest line the joke needs. For an answer to a problem the joke is the whole answer from its start: the line that puts the problem to that person (the host restating it in a sentence, or the card read out, said within about 10 s before the answer) when the answer only makes sense after it, else the answer's own first line, never a later line of the same answer. For crowd work (kind "crowd") it is the first line to the room, or the room's line, that starts the exchange (a name asked, a question to them or their heckle counts), and the exchange runs through the comeback's laugh; for a story its opening. Never the tail of an earlier bit, never a hand-off ("what do you think?"), never a remark before the question is put. A line that opens the joke counts even before its subject is said.\n`,
).replace("- score: 1 to 5,", "- score: 1 to 5 (1 or 2 too when the joke's setup is not in the clip, so a viewer wouldn't get it),");

/** A laugh peaking this much or more is strong. */
const STRONG = 0.6;
/** A unit this many seconds or shorter makes a short; a longer one holds no laugh as a short's joke. */
const SHORT = 90;
/** Strong laughs this many seconds apart or closer are one joke. */
const CLUSTER = 12;
/** A candidate starts this many seconds before its first laugh. */
const LOOK = 45;
/** A proposal this much of which another unit or proposal holds is a repeat. */
const REPEAT = 0.6;
/** Two punchlines this many seconds apart or closer are one. */
const SAME = 0.5;
const LAUGH_CHANNELS = ["laughter", "giggling", "snicker", "belly_laugh", "chuckle_chortle"];
const PAGE = 300;
/** Seconds past a candidate's end Check the joke reads (its default is 10). */
const AFTER = 20;

/** The line that puts the problem to someone is said at most this many seconds before the punchline. */
const ANSWER = 45;
/** A hand-off or a question put to someone; one that says who has the problem (PROBLEM, and HANDOFF_WORDS or more words) puts the problem too. */
const PUT = /\bwhat (do you think|advice would you give|about you)\b/i;
const HANDOFF_WORDS = 8;
/** A question put to someone says the problem when this many words or more follow it ("what advice would you give to help me ..."). */
const ASKS = 5;
/** A line about the person with the problem, or the problem itself: the problem said again. ponytail: English words, the show's format. */
const PROBLEM = /\b(she|her|he|him|his|problems?)\b/i;
/** A line said back to a name; a turn never starts on one, nor on one word, nor on three or fewer that open with one of FILLER. */
const NAME = /\byour name\b/i;
const FILLER = /^(alright|all right|okay|ok|so|oh|um|uh|well|right|yeah)\b/i;

interface Line {
  i: number;
  n: number;
  text: string;
  start: number;
  /** The most of its words' speaker labels, "room" not counted; unsaid when none. */
  who?: string;
}

/** `words` as sentences, each with its speaker. */
function lines(words: Word[]): Line[] {
  const out: Line[] = [];
  for (let i = 0; i < words.length; ) {
    let e = i;
    while (e < words.length - 1 && !endsAt(words, e)) e++;
    const these = words.slice(i, e + 1);
    const count = new Map<string, number>();
    for (const w of these) if (w.label && w.label !== "room") count.set(w.label, (count.get(w.label) ?? 0) + 1);
    const who = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
    out.push({ i, n: these.length, text: these.map((w) => w.text).join(" "), start: these[0]!.start, ...(who ? { who } : {}) });
    i = e + 1;
  }
  return out;
}
/** A line that says the problem: about the person with it, or a question put to someone that goes on to say it (ASKS or more words after it). */
const restates = (l: Line) => {
  const q = PUT.exec(l.text);
  if (!q) return PROBLEM.test(l.text);
  const after = l.text.slice(q.index + q[0].length).split(/\s+/).filter(Boolean).length;
  return after >= ASKS || (PROBLEM.test(l.text) && l.n >= HANDOFF_WORDS);
};
const filler = (l: Line) => !l.who || l.n === 1 || NAME.test(l.text) || (PUT.test(l.text) && !restates(l)) || (l.n <= 3 && FILLER.test(l.text));

/**
 * Where a proposal starts, as the index of a sentence's first word, from Claude's premise word `p` and punchline word `k`: never mid-turn.
 * The punchline speaker's turn (lines with no speaker go with it) is the answer; it starts on its first line that isn't filler, or, when Claude's
 * premise line is before it, on that line's own turn's first; on Claude's premise line when that turn began over ANSWER s before the punchline or
 * before the words read (a set: one turn). Before the answer, the first hand-off or question put to someone within ANSWER s decides: the
 * line it is, when it says the problem, else the line after it (before the answer) or before it that does; with none, the line just before the
 * answer when another speaker says the problem in it. The earliest of that and the answer's start wins.
 * ponytail: speaker labels as diarized (a host may carry two); words without labels keep Claude's premise.
 */
export function snapStart(words: Word[], p: number, k: number): number {
  const L = lines(words);
  const at = (i: number) => L.findIndex((l) => l.i <= i && i < l.i + l.n);
  const P = at(p);
  const K = at(k >= 0 ? k : p);
  const who = L[K]?.who ?? L[P]?.who;
  if (P < 0 || K < P || !who) return p;
  // The turn holding line j: back over its speaker's lines and those with none.
  const turn = (j: number) => {
    const by = L[j]!.who ?? who;
    while (j > 0 && (L[j - 1]!.who === by || !L[j - 1]!.who)) j--;
    return j;
  };
  const t = turn(K);
  const begin = L[K]!.start - ANSWER;
  // Claude's premise line before the answer: the start of its own turn instead.
  const own = P < t ? turn(P) : t;
  // A turn whose start isn't in the words read (a set from the recording's start, or longer than the read) keeps Claude's line.
  let s = own === 0 || L[own]!.start < begin ? P : own;
  while (s < K && filler(L[s]!)) s++;
  let r = -1;
  const h = L.findLastIndex((l, j) => j < t && l.start >= begin && PUT.test(l.text));
  if (h >= 0) r = restates(L[h]!) ? h : h + 1 < t && restates(L[h + 1]!) ? h + 1 : h > 0 && L[h - 1]!.start >= begin && restates(L[h - 1]!) ? h - 1 : -1;
  else {
    let b = t - 1;
    while (b >= 0 && filler(L[b]!)) b--;
    if (b >= 0 && L[b]!.start >= begin && L[b]!.who !== who && restates(L[b]!)) r = b;
  }
  return L[r >= 0 ? Math.min(r, s) : s]!.i;
}

/** An answer runs on past its last laugh at most this many seconds to its turn's end; a laugh starting this close after the turn's end is its laugh. */
const RUN_ON = 20;
const TURN_LAUGH = 1.5;

/**
 * Where a proposal ends, from Check the joke's end `to` and its marks: the joke's laughs end on a strong one, and an answer ends with its turn.
 * - a last laugh under `strong` (a weak tag Claude or the tag chain added) gives way to the latest strong laugh from the punchline's laugh on;
 * - when the punchline's speaker took their turn inside the proposal (an answer, not a set or the host's run of talk) and is still talking at its end,
 *   the proposal runs to that turn's end (lines with no speaker or the room's go with it), and the laugh that starts within TURN_LAUGH s of it;
 *   at most RUN_ON s on.
 * The host (who says the most words) runs on through the crowd work and the hand-offs, so their turn is no answer.
 * ponytail: speaker labels as diarized; a turn that started before the words read is a set, left as it is.
 */
const hosts = new WeakMap<Word[], string | undefined>();
/** Who says the most words, "room" not counted. */
function host(words: Word[]): string | undefined {
  if (!hosts.has(words)) {
    const count = new Map<string, number>();
    for (const w of words) if (w.label && w.label !== "room") count.set(w.label, (count.get(w.label) ?? 0) + 1);
    hosts.set(words, [...count].sort((a, b) => b[1] - a[1])[0]?.[0]);
  }
  return hosts.get(words);
}

export function endOf(words: Word[], laughs: Span[], from: number, to: number, marks: { name: string; at: number }[], strong: number, breath: number): { to: number; laughEnd?: number } {
  const at = (name: string) => marks.find((m) => m.name === name)?.at;
  const [punch, first, lastEnd] = [at("punchline"), at("laugh"), at("laugh end")];
  if (punch === undefined || lastEnd === undefined) return { to };
  let end = to;
  let laughEnd = lastEnd;
  const last = laughs.find((l) => Math.abs(l.end - lastEnd) < 0.01);
  if (last && (last.peak ?? 0) < strong) {
    const kept = laughs.filter((l) => l.start >= (first ?? punch) - 0.01 && l.end <= last.end && (l.peak ?? 0) >= strong).at(-1);
    if (kept) [end, laughEnd] = [endAt(words, kept.end, breath), kept.end];
  }
  const k = words.findIndex((w) => w.start >= punch - 0.01);
  const who = words[k]?.label;
  if (k < 0 || !who || who === "room" || who === host(words)) return { to: end, laughEnd };
  const mine = (w: Word) => !w.label || w.label === who || w.label === "room";
  let s = k;
  while (s > 0 && mine(words[s - 1]!)) s--;
  // A turn from the first word read, or begun before the proposal: a set or the host's talk, not an answer.
  if (s === 0 || words[s]!.start < from - 1) return { to: end, laughEnd };
  let e = k;
  while (e < words.length - 1 && mine(words[e + 1]!)) e++;
  // The room's last words go with the next turn.
  while (e > k && words[e]!.label === "room") e--;
  // A word stretched over the pause after it (as a diarizer leaves the last of a turn) ends a second in.
  const over = Math.min(words[e]!.end, words[e]!.start + 1);
  if (over <= end || over > end + RUN_ON) return { to: end, laughEnd };
  const laugh = laughs.find((l) => l.start <= over + TURN_LAUGH && l.end > over);
  return laugh ? { to: Math.max(end, endAt(words, laugh.end, breath)), laughEnd: laugh.end } : { to: r3(over + breath), laughEnd };
}

const list = (v: Ref | Ref[] | undefined): Ref[] => ([] as Ref[]).concat(v ?? []);
const number = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const bounds = (u: Ref) => [Number(u.data?.from), Number(u.data?.to)] as const;
/** The share of `a` that `b` holds. */
const held = (a: readonly [number, number], b: readonly [number, number]) => Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0])) / (a[1] - a[0]);

const punchOf = (u: Ref) => ((u.data?.marks ?? []) as { name: string; at: number }[]).find((m) => m.name === "punchline")?.at;
const scoreOf = (u: Ref) => (typeof u.data?.score === "number" ? u.data.score : 0);
/** Two proposals of one stretch, the same joke: one scored two or more over the other wins; on one punchline (the same joke, the longer running on
 * to a later laugh) the shorter, which ends on the punchline's own laughs; else (one answer read as two jokes) the longer, through its tags. */
function better(a: Ref, b: Ref): boolean {
  const d = scoreOf(a) - scoreOf(b);
  if (Math.abs(d) >= 2) return d > 0;
  const [la, lb] = [bounds(a), bounds(b)].map(([f, t]) => t - f) as [number, number];
  const [pa, pb] = [punchOf(a), punchOf(b)];
  return pa !== undefined && pb !== undefined && Math.abs(pa - pb) <= SAME ? la < lb : la > lb;
}

/** The recording's words, read by pages (halved when one comes back cut short), each once where it starts. */
async function wordsOf(ctx: RunContext, recording: string, track: string, seconds: number): Promise<Word[]> {
  const read = async (x: number, y: number): Promise<Word[]> => {
    const found = (await ctx.call("track_query", { recording, query: { op: "within", of: { op: "words", track }, in: window(track, seconds, x, y + 5) }, withWords: true })) as Omit<QueryAnswer, "spans"> & { spans: (Span & { words?: string })[] };
    if (found.truncated && y - x > 2) return [...(await read(x, (x + y) / 2)), ...(await read((x + y) / 2, y))];
    return found.spans.filter((s) => s.start >= x && s.start < y && s.ids?.[0]).map((s) => ({ id: s.ids![0]!, text: s.words ?? "", start: s.start, end: s.end, ...(s.label ? { label: s.label } : {}) }));
  };
  const out: Word[] = [];
  for (let x = 0; x < seconds; x += PAGE) out.push(...(await read(x, Math.min(seconds, x + PAGE))));
  return out;
}

export async function run(inputs: Inputs, params: Record<string, unknown>, ctx: RunContext): Promise<Inputs> {
  const given = list(inputs.units);
  const prompt = typeof params.prompt === "string" ? params.prompt.trim() : "";
  if (!prompt || given.length === 0) return { units: given };
  const recording = list(inputs.tracks)[0]?.id;
  if (!recording) throw new Error("The node needs the recording's tracks.");
  const [strong, short, gap, look] = [number(params.strong, STRONG), number(params.short_s, SHORT), number(params.cluster_gap_s, CLUSTER), number(params.look_s, LOOK)];
  const [on, off, merge, breath] = [number(params.laugh_on, 0.3), number(params.laugh_off, 0.2), number(params.laugh_gap_s, 0.5), number(params.breath_s, 0.75)];
  const brief = (await ctx.call("recording_tracks", { recording })) as TracksBrief;
  const wordsTrack = brief.tracks.find((t) => t.kind === "words")?.id;
  const curve = brief.tracks.find((t) => t.kind === "curve" && t.labels.some((l) => LAUGH_CHANNELS.includes(l.id)));
  if (!wordsTrack || !curve) throw new Error(`${recording} needs a words track and a sound-class curve with a laugh channel: prep it for words and audio events first.`);
  const laughs = laughsQuery(curve.id, LAUGH_CHANNELS.filter((c) => curve.labels.some((l) => l.id === c)), on, off, merge);
  const all: Span[] = [];
  for (let a = 0; a < brief.seconds; a += PAGE) {
    const found = (await ctx.call("track_query", { recording, query: { op: "within", of: laughs, in: window(wordsTrack, brief.seconds, a, a + PAGE + 30) } })) as QueryAnswer;
    all.push(...found.spans.filter((s) => s.start >= a && s.start < a + PAGE));
  }
  // The stretches whose laughs are held: the short units', and those of the units dropped as held by the unit around them.
  const shorts = [...given.map(bounds).filter(([f, t]) => t - f <= short), ...list(inputs.dropped).filter((u) => u.data?.heldBy).map(bounds)].filter(([f, t]) => t > f);
  const left = all.filter((l) => (l.peak ?? 0) >= strong && !shorts.some(([f, t]) => l.start >= f && l.start < t));
  // The strong laughs grouped twice, at `gap` and at a third of it: the wide groups hold a joke with its tags, the narrow ones the several jokes of a
  // laugh-dense stretch. Check the joke reads `after_s` past a candidate's end, so a weaker tag after it is seen and held.
  const groups = new Map<string, Span[]>();
  for (const width of [gap, gap / 3]) {
    let g: Span[] = [];
    for (const l of left) {
      if (g.length > 0 && l.start - g[g.length - 1]!.end > width) (groups.set(`${r3(g[0]!.start)}`, g), (g = []));
      g.push(l);
    }
    if (g.length > 0) groups.set(`${r3(g[0]!.start)}`, g);
  }
  const base = (given[0]!.data ?? {}) as Record<string, unknown>;
  // Candidates overlap: a joke's premise may come before an earlier laugh (a round's answer, with the crowd work in it); repeats are dropped below.
  const seen = new Set<string>();
  const candidates: Ref[] = [];
  for (const g of [...groups.values()].sort((x, y) => x[0]!.start - y[0]!.start)) {
    const end = g[g.length - 1]!.end;
    const from = r3(Math.max(g[0]!.start - look, 0));
    const to = r3(Math.min(brief.seconds, end + breath));
    if (seen.has(`${from}-${to}`)) continue;
    seen.add(`${from}-${to}`);
    candidates.push({ kind: "bit", id: `more-${candidates.length + 1}`, data: { recording: base.recording ?? recording, from, to } });
  }
  if (candidates.length === 0) return { units: given };
  const checked = list((await jokeRun({ units: candidates, tracks: inputs.tracks!, ...(inputs.composition ? { composition: inputs.composition } : {}) }, { after_s: AFTER, ...params, prompt, snap: snapStart }, ctx)).units);
  const kept: Ref[] = [];
  const words = await wordsOf(ctx, recording, wordsTrack, brief.seconds);
  for (const c of checked) {
    const marks = (Array.isArray(c.data?.marks) ? c.data.marks : []) as { name: string; at: number }[];
    const [from, before] = bounds(c);
    // Crowd work keeps its exchange to the comeback's laugh: no answer's turn-end run-on, no swap of the last laugh.
    const end = c.data?.crowdWork ? { to: before } : endOf(words, all, from, before, marks, strong, breath);
    const u: Ref = end.to === before ? c : { ...c, data: { ...c.data, to: end.to, marks: marks.map((m) => (m.name === "laugh end" && end.laughEnd !== undefined ? { ...m, at: r3(end.laughEnd) } : m)) } };
    const d = u.data ?? {};
    const own = bounds(u);
    if (!Array.isArray(d.marks) || d.marks.length === 0 || !(own[1] > own[0])) continue;
    const repeat = (o: readonly [number, number]) => held(own, o) >= REPEAT || held(o, own) >= REPEAT;
    // A short's repeat: mostly held by it, or its joke's punchline is in it (a proposal through a short answer and on to the next is another joke).
    const punch = (d.marks as { name: string; at: number }[]).find((m) => m.name === "punchline")?.at;
    if (shorts.some((o) => held(own, o) >= REPEAT || (punch !== undefined && punch >= o[0] && punch < o[1]))) continue;
    const score = typeof d.score === "number" ? d.score : 0;
    const twin = kept.findIndex((k) => repeat(bounds(k)));
    // The same joke twice: the longer (through its tags) unless it scored two or more less.
    if (twin >= 0 && !better(u, kept[twin]!)) continue;
    const joke = typeof d.joke === "string" ? d.joke : "";
    const made: Ref = { ...u, data: { ...d, madeBy: "more-clips", reason: `More clips${d.weak ? ` (weak ${score}/5)` : ""}: ${joke || "a laugh no short clip holds"}` } };
    if (twin >= 0) kept[twin] = made;
    else kept.push(made);
  }
  kept.forEach((u, i) => (u.id = `more-${i + 1}`));
  return { units: [...given, ...kept] };
}

const moreClips: StepDef = {
  id: "more-clips",
  name: "Ask Claude: find more clips",
  summary: "Finds strong laughs the picked moments missed and frames them.",
  stage: "find",
  version: "1.4.0",
  about:
    "Finds strong laughs the picked moments missed and frames them. The strong laughs (the most of the laugh channels at the `strong` peak or over) that no unit of `short_s` or less holds, nor a dropped unit the unit around it holds (`heldBy`), each a candidate stretch that Claude reads as Check the joke does, by running it on each candidate here (not a step of its own: premise, punchline, last laugh, score; the words it reads are the given composition's corrected ones), so it starts at the joke's premise and ends a breath after its last strong laugh, or, for an answer still going there, at its speaker's turn's end and its laugh; of two proposals on one punchline the one that ends on its own laughs stays. The given units pass through, followed by the proposals: answers inside long rounds, crowd work, a host's set before the first card. Crowd work (a line from the room or to someone in it, and the comeback) is told by Check the joke and keeps its whole exchange, from the first line to the room through the comeback's laugh. A proposal says `madeBy: \"more-clips\"` and its reason starts \"More clips\"; one scored 1 or 2 stays, marked weak; one a short unit mostly holds is dropped. With an empty prompt it passes the units through.",
  takes: [
    port("units", "bit", "The units the moments step found, or Check the joke's.", true),
    port("tracks", "tracks", "What the prep learned of their recording: its words and its sound classes."),
    { ...port("composition", "composition", "The composition whose voice reads the recording (Check the words ran on it): the words Claude reads for each candidate are its corrected ones. Left out, as first heard."), optional: true },
    { ...port("dropped", "bit", "The units Check reads alone dropped: one that says `heldBy` holds its laughs, as the unit around it is the clip for that stretch; the others hold none.", true), optional: true },
  ],
  makes: [port("units", "bit", "The given units, then the proposed ones, each with its marks and score, `madeBy` and a `reason` that starts \"More clips\".", true)],
  params: schema({
    prompt: { type: "string", default: MORE_PROMPT, description: "What Claude is told (Check the joke's, with the premise's rule for a stretch cut around a laugh), with {units} filled in. Empty: no Claude, the units pass through." },
    strong: { type: "number", minimum: 0, maximum: 1, default: 0.6, description: "A laugh peaking this much or more is strong." },
    short_s: { type: "number", minimum: 1, default: 90, description: "A unit this many seconds or shorter holds the strong laughs inside it; a longer one holds none." },
    cluster_gap_s: { type: "number", minimum: 1, default: 12, description: "Strong laughs this many seconds apart or closer are one candidate, and a third of it again for the several jokes of a laugh-dense stretch." },
    look_s: { type: "number", minimum: 0, default: 45, description: "How far before its first laugh a candidate starts, in seconds." },
    laugh_on: { type: "number", minimum: 0, maximum: 1, default: 0.3, description: "A laugh starts where the most of the laugh channels goes over this." },
    laugh_off: { type: "number", minimum: 0, maximum: 1, default: 0.2, description: "And holds until it is at or under this." },
    laugh_gap_s: { type: "number", minimum: 0, default: 0.5, description: "Laughs this many seconds apart or closer are one." },
    breath_s: { type: "number", minimum: 0, default: BREATH, description: "How long a unit runs on after its last laugh's end, in seconds, before it is kept out of speech." },
    before_s: { type: "number", minimum: 0, default: 10, description: "How much before a candidate Claude reads, in seconds." },
    after_s: { type: "number", minimum: 0, default: 20, description: "How much after a candidate Claude reads, in seconds: a tag's laugh there may end it." },
  }),
  lane: "agent",
  tool: null,
  cache: true,
  family: "choose",
  needs: { tracks: ["audio-events"], without: "skips with a note: no laughs to read" },
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "more-clips" runs itself: its outputs are what its run makes.');
  },
  run: run,
  reads: claudeReads(MORE_PROMPT),
};

export default moreClips;
