import type { QueryAnswer, Span } from "@homestudio/contract/tracks";
import { stackReach, type StackTimeline } from "../../cut-bits";
import type { LinesAnswer, TracksBrief } from "../../tracks/tools";
import type { Inputs, Ref, RunContext } from "../nodes";
import { BACK, CAP, firstFrom, r3, said, START_LOOK, startOf, timeOf, type Token, tokensOf } from "./pick-units";
import type { StepDef } from "../nodes";
import { fixedWords } from "./fixed-words";


import { claudeReads, port, schema } from "./shared";

/**
 * The check-reads-alone node's own run (ticket 328; its own node since gig-stress-test 333, 330 R3): one Claude call reads each unit's own
 * words alone, with the words before it (back to `back_s` before the segment it was picked in) to say where what it misses is introduced. A
 * unit that misses something introduced there moves its start back to the sentence of the earliest such word, and those units are read once
 * more; a unit that still misses something, one whose payoff isn't set up by its own words, or one that would run over `max_s` once moved, is
 * dropped with its reason. The units dropped before it (`dropped`, a pick's) go on with its own, so one port lists all a run left out.
 * With no prompt it passes the units through. ponytail: a unit the answer leaves out is kept, unchecked; no `selfContained` says so.
 * A unit inside another (an answer in its round) never moves back over another person's answer (ticket 426): see `answerIn`. Given the
 * stack (`composition`), who said each word there is found first (two-new-shows 489): see `hear`. A unit said after another person's answer
 * in its round is marked so, with the round's opening words, and kept only when Claude says its own words say the problem it answers; else it
 * misses the problem, put at the round's start, and the 426 rule moves it or drops it (comedy-pass 518). A unit the 426 rule drops, at once or
 * when its stopped move still misses something, says `heldBy`: the id of the unit around it, which holds both (comedy-pass 521).
 */

/** Seconds a third person says in the stretch a unit would move back over that make it their answer, not an aside (ticket 426). */
const ANSWER_S = 5;
/** A person's words closer than this make one turn. */
const TURN_GAP = 1.5;
/** Labels that are no one person: who-said's voice off camera, the speakers track's room. */
const NOBODY = new Set(["off", "room"]);
/** Seconds of a round's opening shown with a unit said after another person's answer: where the problem or question is put (518). */
const OPENING_S = 40;

/** The most Claude calls one check makes: the check and its re-check of the units it moved. The run counts these. */
export const CHECK_CALLS = 2;

export const CHECK_PROMPT = `Each unit below is cut from a longer recording, as a viewer who starts watching it sees it. For each one read ONLY its own words ("Words") and list each word or phrase a viewer needs to follow it that refers to someone or something the unit never makes clear: a pronoun (she, he, they, it, that, this), "the thing", a name or place said as if known, a reference back to something said before. Not missing: what the unit makes clear before or soon after ("she always makes me cook", then "my wife"), what any stranger knows, a word that is plainly a mis-transcription, and a name from "Cast" below (the people in the room: a viewer knows them, never list them or ask who they are). A unit that opens by stating its own subject (a suggestion, a note or a question read aloud) makes that subject clear: a pronoun it later uses for it is not missing. Nor is an aside or a nod to something earlier that its point doesn't hang on (someone who doesn't get it still follows what the unit is about and gets its payoff: "it's you again", "like your socks earlier"), or a reply to someone in the room the recording doesn't hear: list a reference back only when the payoff needs it. Crowd work (the comic talking to someone in the room: a line from the room or a question put to an audience member, and the comeback) is judged on the exchange: who the audience member is, what they wear or look like, "you" and what they said are no missing reference, since a viewer sees and hears the exchange: never list them. Give "crowdWork" true for such a unit, else false; a unit marked "Crowd work" is one. List for it only what the comeback needs that the exchange doesn't give. Then say whether its payoff (its point, answer or result) is fully set up by the unit alone.
For each missing reference, find in "Before" (what was said just before the unit, each word written id:word) the word where it is introduced, and give that word's id, or null when it isn't there.
A unit marked "Follows" is said after another person's answer to a problem or question put to several people; "Follows" gives how that stretch opens. A viewer who starts at the unit has heard neither the problem nor the other answer, so the unit reads alone only when its own Words say the problem: whose it is and what it is, as a restatement to the one answering does ("They have a friend who gossips, and it bugs her. What should she do?"). Naming the subject inside the answer ("if you really want to learn German") doesn't say the problem, and a reply to the other answer ("I love a good case for Spanish, but") is a reference back the payoff needs. Give "saysProblem" true only when its Words say the problem, false when they don't, null for a unit not marked "Follows".
Cast: {cast}
{units}
Answer JSON only: {"units": [{"unit": id, "crowdWork": true or false, "missing": [{"words": "she", "needs": "who she is", "introduced": wordId or null}], "setUp": true or false, "saysProblem": true, false or null}]}`;

export const CHECK_ANSWER = {
  type: "object",
  properties: {
    units: {
      type: "array",
      items: {
        type: "object",
        properties: {
          unit: { type: "string" },
          crowdWork: { type: "boolean" },
          missing: {
            type: "array",
            items: { type: "object", properties: { words: { type: "string" }, needs: { type: "string" }, introduced: { type: ["string", "null"] } }, required: ["words", "needs", "introduced"], additionalProperties: false },
          },
          setUp: { type: "boolean" },
          saysProblem: { type: ["boolean", "null"] },
        },
        required: ["unit", "crowdWork", "missing", "setUp", "saysProblem"],
        additionalProperties: false,
      },
    },
  },
  required: ["units"],
  additionalProperties: false,
};

/** A unit as it is checked: its ref, where it starts and ends, and where the segment it was picked in starts. */
interface Unit {
  ref: Ref;
  from: number;
  start: number;
  to: number;
  segment: number;
  more: Record<string, unknown>;
}
interface Verdict {
  unit?: unknown;
  crowdWork?: unknown;
  missing?: { words?: unknown; needs?: unknown; introduced?: unknown }[];
  setUp?: unknown;
  saysProblem?: unknown;
}
const list = (v: Ref | Ref[] | undefined): Ref[] => ([] as Ref[]).concat(v ?? []);
const number = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const needs = (m: { words?: unknown; needs?: unknown }) => `"${String(m.words)}" (${String(m.needs)})`;
/** A crowd-work unit's reference to the audience member (who they are, what they wear or look like, "you"): a viewer sees them on screen (comedy-pass 528). */
const PERSON = /\b(you|your|audience|member|person|guest|heckler|crowd|front row|guy|man|woman|lady|identity|appearance|wearing|looks?)\b/i;
const passes = (v: Verdict) => (v.missing ?? []).length === 0 && v.setUp !== false;

export async function run(inputs: Inputs, params: Record<string, unknown>, { call, ask }: RunContext): Promise<Inputs> {
  const given = list(inputs.units);
  const before = list(inputs.dropped);
  const prompt = typeof params.prompt === "string" ? params.prompt.trim() : "";
  if (!prompt) return { units: given, dropped: before };
  if (!ask) throw new Error("The node has a prompt and no agent is configured to answer it: set `agent` in the config, or empty the prompt to pass the units through unchecked.");
  const recording = list(inputs.tracks)[0]?.id;
  if (!recording) throw new Error("The node needs the recording's tracks.");
  const cast = typeof params.cast === "string" && params.cast.trim() ? params.cast.trim() : "(not given)";
  const [back, cap] = [number(params.back_s, BACK), number(params.max_s, CAP)];
  const brief = (await call("recording_tracks", { recording })) as TracksBrief;
  let seen = brief;
  const track = brief.tracks.find((t) => t.kind === "words")?.id;
  const linesOf = async (from: number, to: number) => tokensOf(((await call("track_lines", { recording, words: true, from: Math.max(0, from), to, limit: 400 })) as LinesAnswer).lines).flat();
  const units: Unit[] = given.map((ref) => {
    const d = ref.data ?? {};
    const from = Number(d.from);
    const segment = number((d.segment as { from?: unknown } | undefined)?.from, from);
    return { ref, from, start: typeof d.start === "number" ? d.start : from, to: Number(d.to), segment, more: {} };
  });
  const dropped: { unit: Unit; reason: string; heldBy?: string }[] = [];
  // The units whose move another person's answer stopped (426), with the id of their round.
  const stopped = new Map<Unit, string>();

  // Who talks when: each person's turns from the who-said track (one person a word), else from the speakers track, read once when a unit moves.
  // A who-said track's labels name only the people of the last stretch it was written over, so the people seen (regions tracks' labels) are asked for too.
  // ponytail: one query answers at most 300 turns a person, so a recording longer than that loses a person's later turns; with neither track nothing is held back.
  let turns: Promise<Span[]> | undefined;
  const turnsOf = () =>
    (turns ??= (async () => {
      const who = seen.tracks.find((t) => t.id === "who-said") ?? seen.tracks.find((t) => t.kind === "segments" && t.made.startsWith("speakers:"));
      if (!who) return [];
      const people = new Set([who, ...seen.tracks.filter((t) => t.kind === "regions")].flatMap((t) => t.labels.map((l) => l.id)).filter((l) => !NOBODY.has(l)));
      const out: Span[] = [];
      for (const label of people) {
        const found = (await call("track_query", { recording, query: { op: "mergeGaps", of: { op: "spans", track: who.id, labels: [label] }, seconds: TURN_GAP } })) as QueryAnswer;
        out.push(...found.spans.map((s) => ({ ...s, label })));
      }
      return out;
    })());
  /**
   * Who said each word from `a` to `b` (the reference's seconds), found by the stack's who-said before turns are read (two-new-shows 489): on a
   * first run the who-said node runs only after the cuts, and the speakers track alone is rougher. Each second is heard once; with no stack, or
   * where nobody can be heard or who-said fails, the tracks stay as they were.
   */
  const stack = list(inputs.composition)[0];
  // The composition's corrected words (Check the words, a hand fix) are what Claude reads; positions still come from the recording's own words.
  const fixed = await fixedWords(call, stack);
  const show = ([id, w]: Token) => fixed.get(id) ?? w;
  const heard: [number, number][] = [];
  let shift: Promise<number> | undefined;
  const hear = async (a: number, b: number) => {
    // The whole recording's who-said (Who said each line, run once before clips are picked, 524) already says who talks: never asked again per clip.
    if (!stack || seen.tracks.some((t) => t.id === "who-said")) return;
    let parts: [number, number][] = [[a, b]];
    for (const [x, y] of heard) parts = parts.flatMap(([p, q]): [number, number][] => [[p, Math.min(q, x)], [Math.max(p, y), q]]).filter(([p, q]) => q - p > 0.05);
    heard.push([a, b]);
    let found = false;
    for (const [p, q] of parts) {
      try {
        // The stack's seconds are the reference's less `shift`.
        const s = await (shift ??= (async () => stackReach((await call("timeline", { name: stack.id })) as StackTimeline, stack.id, recording).shift)());
        await call("who_said", { name: stack.id, from: r3(Math.max(0, p - s)), to: r3(q - s) });
        found = true;
      } catch {
        // Nobody to hear there, or who-said failed: what the tracks already say.
      }
    }
    if (found) [seen, turns] = [(await call("recording_tracks", { recording })) as TracksBrief, undefined];
  };
  /**
   * Where another person's answer ends in the stretch from `start` to where `u` starts, null when there is none (ticket 426): u inside another
   * unit (its round), a third person, neither the one who talks most in that round (who leads it) nor the one who talks most in u but them
   * (u's own), saying ANSWER_S s or more there. With `listen` false the tracks are read as they stand, nothing heard (518's mark, before a move).
   */
  const roundOf = (u: Unit) => units.filter((v) => v !== u && v.from <= u.from && u.to <= v.to).sort((x, y) => x.to - x.from - (y.to - y.from))[0];
  const answerIn = async (u: Unit, start: number, listen = true): Promise<number | null> => {
    const round = roundOf(u);
    if (!round) return null;
    // The rule reads who leads the round and who talks most in u, so the whole round is heard, and the stretch before it u would move back over.
    if (listen) await hear(Math.min(start, round.from), round.to);
    const all = await turnsOf();
    const people = [...new Set(all.map((t) => t.label!))];
    const said = (p: string, a: number, b: number) => all.reduce((n, t) => n + (t.label === p ? Math.max(0, Math.min(t.end, b) - Math.max(t.start, a)) : 0), 0);
    const most = (a: number, b: number, but?: string) => people.filter((p) => p !== but && said(p, a, b) > 0).sort((p, q) => said(q, a, b) - said(p, a, b))[0];
    const lead = most(round.from, round.to);
    const own = most(u.start, u.to, lead) ?? lead;
    const theirs = people.filter((p) => p !== lead && p !== own && said(p, start, u.start) >= ANSWER_S);
    const ends = all.filter((t) => theirs.includes(t.label!) && t.start < u.start && t.end > start).map((t) => Math.min(t.end, u.start));
    return ends.length > 0 ? r3(Math.max(...ends)) : null;
  };

  const check = async (them: Unit[]): Promise<{ verdicts: Map<string, Verdict>; before: Token[][] }> => {
    const before: Token[][] = [];
    const blocks: string[] = [];
    // Each unit said after another person's answer in its round (518): where its problem is put, the round's first word in Before, else Before's first.
    const follows = new Map<string, string | null>();
    for (const u of them) {
      const limit = Math.max(0, u.segment - back);
      const all = await linesOf(limit - START_LOOK, u.to);
      const at = async (t: number) => (track && all.length > 0 ? await firstFrom(call, recording, track, all, t - 0.05) : null);
      const [a, i, e] = [await at(limit), await at(u.start), await at(u.to)];
      before.push(all.slice(a ?? 0, i ?? 0));
      let block = `Unit ${u.ref.id}:\nBefore: ${before.at(-1)!.map((t) => `${t[0]}:${show(t)}`).join(" ") || "(nothing)"}\nWords: ${all.slice(i ?? 0, e ?? all.length).map(show).join(" ")}`;
      const round = roundOf(u);
      if (round && track && (await answerIn(u, round.from, false)) !== null) {
        // ponytail: only the round's first OPENING_S s are shown; a problem put later than that is in Before, or nowhere Claude reads.
        const words = await linesOf(round.from, Math.min(u.start, round.from + OPENING_S));
        const o = words.length > 0 ? ((await firstFrom(call, recording, track, words, round.from - 0.05)) ?? 0) : 0;
        const opening = words.slice(o).filter(([id]) => !all.slice(i ?? 0).some(([w]) => w === id));
        const k = before.at(-1)!.findIndex(([id]) => id === opening[0]?.[0]);
        follows.set(u.ref.id, before.at(-1)![Math.max(0, k)]?.[0] ?? null);
        block += `\nFollows: another person's answer. The stretch opens: ${opening.map(show).join(" ") || "(not heard)"}`;
      }
      if (u.ref.data?.crowdWork === true) block += "\nCrowd work: an exchange with someone in the room.";
      blocks.push(block);
    }
    const answer = await ask(prompt.replace("{cast}", () => cast).replace("{units}", () => blocks.join("\n\n")), CHECK_ANSWER);
    if (!answer.ok) throw new Error(`Claude's check of the units failed: ${answer.error}`);
    const found = (answer.output as { units?: unknown } | null)?.units;
    if (!Array.isArray(found)) throw new Error(`Claude's check isn't a list of units. Claude said: ${said(answer.output)}`);
    const verdicts = new Map((found as Verdict[]).map((v) => [String(v?.unit), { ...v, missing: Array.isArray(v?.missing) ? v.missing : [] }]));
    // Crowd work: who the audience member is isn't missing, whatever Claude listed (the reference is something the viewer sees), and `crowdWork` is kept on the unit.
    for (const u of them) {
      const v = verdicts.get(u.ref.id);
      if (!v) continue;
      if (v.crowdWork === true || u.ref.data?.crowdWork === true) {
        v.missing = v.missing.filter((m) => !PERSON.test(`${String(m.words)} ${String(m.needs)}`));
        u.more.crowdWork = true;
      }
    }
    // A unit after another's answer that Claude doesn't say states the problem misses it, introduced where the round opens.
    for (const [id, introduced] of follows) {
      const v = verdicts.get(id);
      if (v && v.saysProblem !== true) v.missing.push({ words: "an answer after another person's", needs: "the problem or question it answers", introduced });
    }
    return { verdicts, before };
  };
  const kept = new Set<Unit>();
  const moved: Unit[] = [];
  if (units.length > 0) {
    const first = await check(units);
    for (const [k, u] of units.entries()) {
      const v = first.verdicts.get(u.ref.id);
      if (!v || passes(v)) {
        if (v) u.more.selfContained = true;
        kept.add(u);
        continue;
      }
      const missing = v.missing!;
      const words = first.before[k]!;
      const at = missing.map((m) => words.findIndex(([id]) => id === m.introduced));
      const lost = missing.filter((_, n) => at[n]! < 0);
      if (missing.length === 0) dropped.push({ unit: u, reason: "its payoff isn't set up by the unit alone" });
      else if (lost.length > 0) dropped.push({ unit: u, reason: `${lost.map(needs).join(", ")} is never introduced in the ${back} s before its segment` });
      else {
        // Back to the sentence of the earliest word that introduces what it misses, then read once more.
        const t = track ? await timeOf(call, recording, track, words, Math.min(...at), "start") : null;
        let start = t === null ? null : r3(await startOf(call, recording, track, t, Math.max(0, u.segment - back), t));
        // Never back over another person's answer (ticket 426): only to the first sentence after it, and with no word left between, dropped.
        const theirs = start === null ? null : await answerIn(u, start);
        if (theirs !== null) stopped.set(u, roundOf(u)!.ref.id);
        if (theirs !== null && track) {
          const i = await firstFrom(call, recording, track, words, theirs);
          const next = i === null || i >= words.length ? null : await timeOf(call, recording, track, words, i, "start");
          start = next === null ? null : r3(await startOf(call, recording, track, next, theirs, u.start));
        }
        if (theirs !== null && (start === null || start >= u.start - 0.05))
          dropped.push({ unit: u, reason: `${missing.map(needs).join(", ")} is said only before another person's answer (to ${theirs} s): the unit around it holds both`, heldBy: stopped.get(u)! });
        else if (start === null) dropped.push({ unit: u, reason: `the word that introduces ${missing.map(needs).join(", ")} couldn't be placed in time` });
        else if (u.to - start > cap + 0.05) dropped.push({ unit: u, reason: `with ${missing.map(needs).join(", ")} it runs ${Math.round(u.to - start)} s, over ${cap} s` });
        else moved.push(Object.assign(u, { start, more: { ...u.more, movedFor: missing.map(needs) } }));
      }
    }
  }
  if (moved.length > 0) {
    const again = await check(moved);
    for (const u of moved) {
      const v = again.verdicts.get(u.ref.id);
      if (!v || passes(v)) {
        if (v) u.more.selfContained = true;
        kept.add(u);
      } else dropped.push({ unit: u, reason: `moved back to ${u.start} s, it still ${v.missing!.length > 0 ? `needs ${v.missing!.map(needs).join(", ")}` : "doesn't set its payoff up"}`, heldBy: stopped.get(u) });
    }
  }
  // A moved unit starts at `start` inside its segment, or `from` before it, as the pick writes it.
  const made = (u: Unit): Ref => {
    if (!u.more.movedFor) return { ...u.ref, data: { ...u.ref.data, ...u.more } };
    const { start: _start, ...data } = u.ref.data ?? {};
    return { ...u.ref, data: { ...data, ...u.more, from: Math.min(u.segment, u.start), ...(u.start > u.segment ? { start: u.start } : {}) } };
  };
  const out = { units: units.filter((u) => kept.has(u)).map(made), dropped: [...before, ...dropped.map((d) => ({ ...d.unit.ref, data: { ...d.unit.ref.data, reason: d.reason, ...(d.heldBy ? { heldBy: d.heldBy } : {}) } }))] };
  if (out.units.length === 0) throw new Error(`Every unit was dropped: ${out.dropped.map((d) => `${d.id}: ${String(d.data?.reason)}`).join("; ")}.`);
  return out;
}

const checkReadsAlone: StepDef = {
  id: "check-reads-alone",
  name: "Ask Claude: does it stand alone",
  summary: "Checks each clip makes sense alone, moving its start back.",
  stage: "find",
  version: "1.5.0",
  about:
    "Checks each clip makes sense alone, moving its start back. Claude reads each unit's own words alone and names what it refers to and never makes clear, with the word before it that does: its start moves back to that word's sentence and it is read once more, or it is dropped with why, as is one whose payoff isn't set up. A unit inside another never moves back over a third person's answer; given the stack, who said each word there (the unit around it and the stretch before) is found first, else the speakers track says who talks; with a who-said track already on the recording (Who said each line ran once on all of it) nothing is asked again per clip. Given the stack, the words it corrected (Check the words, a hand fix) are the words Claude reads. A unit said after another person's answer to the same problem or question is shown how that stretch opens, and reads alone only when its own words say the problem; else it moves back no further than that answer, or is dropped, and a unit dropped so says `heldBy`: the unit around it, which holds both. Crowd work (the comic and someone in the room) is judged on the exchange: who the audience member is is no missing reference, and the unit is marked `crowdWork`. The units dropped before it go on with its own. With an empty prompt it passes the units through.",
  takes: [
    port("units", "bit", "The units to check, from Pick units: `segment.from` bounds how far back it reads.", true),
    port("tracks", "tracks", "What the prep learned of their recording."),
    { ...port("dropped", "bit", "Units dropped before it, passed on with its own.", true), optional: true },
    { ...port("composition", "composition", "The stack from Stack the recording is the reference of: who said each word is found on it before a unit moves back across another person's turn. Left out, the recording's speakers track says who talks."), optional: true },
  ],
  makes: [port("units", "bit", "The units that read alone, a moved one's `start` (or `from`) earlier and `movedFor` saying why, each read one `selfContained`.", true), port("dropped", "bit", "Every unit left out, the ones it was given too, each with `reason`; one the unit around it holds, with `heldBy` naming that unit.", true)],
  params: schema({
    prompt: { type: "string", default: CHECK_PROMPT, description: "What Claude is told, with {units} filled in (each unit's words, and those before it) and {cast} (who is in the recording, when given). Empty: no Claude, the units pass through." },
    cast: { type: "string", description: "Who is in the recording, by role, as \"moderator: Ana; speakers: Ben, Cleo\": each name is known to a viewer, never a missing reference. Left out, none is." },
    back_s: { type: "number", minimum: 0, default: BACK, description: "How far before a unit's segment it reads for what the unit refers to, in seconds." },
    max_s: { type: "number", minimum: 0, default: CAP, description: "The longest a unit may run once its start moves back; a longer one is dropped." },
  }),
  lane: "agent",
  tool: null,
  cache: true,
  family: "choose",
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "check-reads-alone" runs itself: its outputs are what its run makes.');
  },
  run: run,
  reads: claudeReads(CHECK_PROMPT),
};

export default checkReadsAlone;
