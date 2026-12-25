import type { NarrationBrief } from "@homestudio/contract/api";
import type { Inputs, Ref, RunContext } from "../nodes";
import type { HeardAgain } from "../../compositions/transcript";
import { vote } from "../../compositions/two-models";
import { r3, said } from "./pick-units";
import type { StepDef } from "../nodes";

import { claudeReads, port, schema, together } from "./shared";

/**
 * The check-words node's own run (comedy-pass 506): Claude reads the voice's words in pieces of `piece_words` (PIECE, so a 40 minute talk is
 * about ten calls), each with the cast (the run's `cast`), the `city` and the kind of `show` as plain text, and answers the sure fixes (a
 * word id and what it should say) and the unsure ones (what it may be, no change). Each sure fix is a word edit through `edit_word`, made by
 * the run, one Undo each; the words of a phrase that became one word are hidden from the captions (`edit_captions`). The unsure ones go on
 * the `unsure` output for the run's report, the made ones on `fixed`.
 * A slur that is likely a mis-heard name is replaced (by the name when the context gives it, else hidden) and flagged `slur`: one Claude
 * leaves alone is hidden by SLUR here and listed. Where two transcribers heard the words differently (the voice's `disputes`, 516), each
 * piece lists the disagreements among its words, and Claude settles them with the same fixes. Each line holding a word Claude was unsure
 * of is then heard again (`hear_again`, 530: Whisper on three windows of different padding); where most windows agree on words other than
 * the line shows, those words are the fix, made the same way, its why "heard again: 2 of 3 windows", and the unsure word comes off
 * `unsure`; else its entry says what was heard (`heardAgain`). Where no two windows agree, Claude's guess for an unsure word (its `maybe`)
 * is a vote too (539): a window whose words in that word's place agree with it (the vote's rule) makes those words the fix, "heard again:
 * 1 of 3 windows and Claude's reading". With no prompt the composition passes through.
 * The pieces are asked together (783), so a name is spelled one way by asking for the names first: one short question over the whole
 * transcript (NAMES_PROMPT), whose list every piece is told; a voice of one piece needs none. Answers are applied in transcript order.
 * ponytail: a piece's answer is trusted for ids it was shown only; a word is read once, at the piece it falls in, with CONTEXT words either
 * side shown as context and not to be changed; a voice clip played twice is read once.
 */

/** Words in a piece, and the words of context shown either side. */
export const PIECE = 500;
const CONTEXT = 25;
/** A word that is only a slur: never left in a caption whatever Claude answered. ponytail: the two spellings this has met; Claude's own flag is the rest. */
const SLUR = /^n[i1]gg(a|er)s?\W*$/i;

/** A reading of a stretch Whisper heard again on one of several windows that no two agreed on (530). */
const WINDOW = /^whisper again \d+$/;
/** What the other transcriber heard (a split's readings start with the kept one's; a gap's words were heard by one alone), and each window's reading where no two agreed. */
const othersOf = (d: Dispute) => {
  const firsts = Object.entries(d.readings).filter(([k]) => !WINDOW.test(k)).map(([, v]) => v);
  return { other: d.kind === "gap" ? "" : (firsts.slice(1).find(Boolean) ?? ""), windows: Object.entries(d.readings).filter(([k, v]) => WINDOW.test(k) && v).map(([, v]) => v) };
};
/** One line per disagreement of two transcribers among a piece's words (516). */
const disagreement = (d: Dispute, kept: string) => {
  const ids = d.kept.length > 1 ? `${d.kept[0]}–${d.kept.at(-1)}` : d.kept[0];
  const { other, windows } = othersOf(d);
  const again = windows.length > 0 ? `; heard again, no two windows agreed: ${windows.map((w) => `"${w}"`).join(" / ")}` : "";
  return `Two transcribers disagree here: kept "${kept}" (${ids}), the other heard ${other ? `"${other}"` : "nothing"}${again}`;
};

export const WORDS_PROMPT = `Below is a part of an automatic transcript of a recording ("Words", each word written id:word). The transcriber hears names, places and unusual words wrongly. Find the words that were heard wrongly and say what they should be.
Show: {show}
City: {city}
Cast (the people in the room, spelled as they should be): {cast}
{names}A fix is SURE when your best reading fits the sentence and the show and nothing else would: a word that is wrong and has one reading that makes the sentence and its neighbours work is sure, with no need of certainty; UNSURE is only a word you have no reading for or several readings of. For example: a name of the cast heard as another word (every spelling of one name becomes the cast's spelling), a place of the city or a well-known place heard as other words (a station, a street, a district), the name of a person who is read about, an everyday word whose neighbours show what it should be, a word that is plainly the wrong one for the sentence. An unsure word is listed and changed in no way. If you have a reading you would put in "maybe", it is sure: put it in "sure". An unsure word has no reading, or several that fit as well ("maybe" null or the best of them).
Rules for the fixes:
- One fix per word id, the word's whole text as it should show: keep its own capital letter and the punctuation stuck to it ("Denver." becomes "Nathan."). Fix only a word shown under "Words"; "Before" and "After" are only context.
- A phrase that was heard as two or three words that make one word ("help buffer" for a station) goes whole on the first word's id, and the ids of the other words go in "hide".
- A name or a phrase of the show that comes back in many wrong spellings (a person read about on a card, a thing the people keep saying) is one thing: give every one of its words the one spelling, the clearest instance's, or the one from "Names found so far".
- Never invent a person's name: a name is sure only when the cast, "Names found so far" or the words themselves give it (the same name heard elsewhere, a name said in full). A name you can only guess at (a first name an audience member gives, heard as another word) is unsure, with your guess in "maybe".
- One word for one word: do not drop or swap a word that may be right (keep "my" in "Oh my large"; fix only "large"). Replace a phrase, or hide a word, only when the phrase fix is sure. A fix you would call a judgement call is unsure; a sense fix as the next rule says is not one.
- Sense over sound: the transcriber writes a real word that sounds like the one said, so a sentence can read fine word by word and still make no sense. When a word makes its sentence odd, and a word that sounds like it makes the sentence fit what the speaker is doing, that word is SURE: the other half of a pair or contrast the neighbours set up ("a parking problem, so I found a parking pollution" → "solution"; "a cocaine problem, and I have a cocaine smoothie" → "solution"), the answer to the question just asked ("Where are you from? Lion." → "Lyon."), a common pairing of words, the topic being talked about ("a weekend pottying in the clubs" → "partying"; "conversations about pottying and cocaine" → "partying"). Read each line against the lines around it, not alone, and fix every word of the pair that was heard wrongly (both halves when both were).
- Never rewrite grammar, filler or slang a person really says, and never make a line more sensible than it was said: a word that is odd but fits what the speaker is doing stays as it is.
- A word that is a slur and is likely a mis-heard name or word: replace it with the name when the cast or the context gives it (the same name as the other times it is heard), else put its id in "hide", and set "slur" true on that fix.
- Two transcribers heard the recording, and where they disagree it is listed under "Disagreements": the words shown are one transcriber's ("kept"), and what the other heard is beside them. Settle each by sense, as above: when the other reading is the one that makes the line fit, it is sure, written whole on the first kept id with every other kept id in "hide" (a kept id left shown is captioned beside the other reading, the line twice); when the kept words fit, change nothing. Where one of them heard nothing, the kept words stay unless the line shows they were not said. A disagreement you cannot settle is unsure, on its first id.
{before}Words: {words}
{after}{disputes}Answer JSON only: {"sure": [{"id": wordId, "text": "what it should say", "hide": [wordId], "slur": false, "why": "one line"}], "unsure": [{"id": wordId, "heard": "what it says", "maybe": "your guess or null", "why": "one line"}], "names": ["each person, place or phrase of the show this part names, spelled as it should be"]}`;

/** The one question asked before the pieces (783): the whole transcript's names, so that pieces asked together spell each the same way. */
export const NAMES_PROMPT = `Below is an automatic transcript of a whole recording. The transcriber hears names, places and unusual words wrongly. List the names it holds, so that each is spelled one way when the transcript is corrected: every person, place and phrase of the show that it names, spelled as it should be, one spelling each.
Show: {show}
City: {city}
Cast (the people in the room, spelled as they should be): {cast}
Spell a name of the cast as the cast does. List only names the cast or the words themselves give: never invent one, and leave out a name you can only guess at.
Transcript: {words}
Answer JSON only: {"names": ["name"]}`;

export const NAMES_ANSWER = { type: "object", properties: { names: { type: "array", items: { type: "string" } } }, required: ["names"], additionalProperties: false };

export const WORDS_ANSWER = {
  type: "object",
  properties: {
    sure: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, text: { type: "string" }, hide: { type: "array", items: { type: "string" } }, slur: { type: "boolean" }, why: { type: "string" } },
        required: ["id", "text", "hide", "slur", "why"],
        additionalProperties: false,
      },
    },
    unsure: {
      type: "array",
      items: { type: "object", properties: { id: { type: "string" }, heard: { type: "string" }, maybe: { type: ["string", "null"] }, why: { type: "string" } }, required: ["id", "heard", "maybe", "why"], additionalProperties: false },
    },
    names: { type: "array", items: { type: "string" } },
  },
  required: ["sure", "unsure", "names"],
  additionalProperties: false,
};

interface Word {
  /** The word's id in its file, `w<n>`. */
  id: string;
  file: string;
  /** The id the clip names it by, `<clip>:w<n>`. */
  clipId: string;
  text: string;
}
/** A disagreement of two transcribers, by its file's word ids. */
interface Dispute {
  file: string;
  kind: "split" | "gap";
  kept: string[];
  readings: Record<string, string>;
}
interface Fix {
  id?: unknown;
  text?: unknown;
  hide?: unknown;
  slur?: unknown;
  why?: unknown;
}
/** A text's words, lowercase and without punctuation. */
const tokens = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}']+/u).filter(Boolean);
/** A word as a vote compares it (530): lowercase, no punctuation. */
const plainWord = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** The runs where two word lists differ, as `[a0, a1, b0, b1]` index ranges, between the longest run of words they share in order. */
function differs(a: string[], b: string[]): [number, number, number, number][] {
  const [n, m] = [a.length, b.length];
  const dp = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: [number, number, number, number][] = [];
  let [i, j, i0, j0] = [0, 0, 0, 0];
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      if (i > i0 || j > j0) out.push([i0, i, j0, j]);
      [i, j] = [i + 1, j + 1];
      [i0, j0] = [i, j];
    } else if (j >= m || (i < n && dp[i + 1]![j]! >= dp[i]![j + 1]!)) i++;
    else j++;
  }
  if (i > i0 || j > j0) out.push([i0, n, j0, m]);
  return out;
}
/**
 * A fix on a disagreement's first kept word that writes mostly the other transcriber's words is the other reading taken: the
 * disagreement's other kept words go too, whatever Claude put in "hide", or the line shows twice (516: "the trams, like," put on
 * "to" of "to try out for, like," with "try out for, like," left shown).
 */
function takesOther(d: Dispute, kept: string, to: string): boolean {
  const { other: first, windows } = othersOf(d);
  const other = new Set(tokens([first, ...windows].join(" ")));
  const ours = new Set(tokens(kept));
  const t = tokens(to);
  const theirs = t.filter((x) => other.has(x) && !ours.has(x)).length;
  return t.length >= 2 && theirs > t.filter((x) => ours.has(x) && !other.has(x)).length;
}
/** Two readings agree by the vote's own rule (530): more than AGREE alike, five words or fewer word for word. */
const agrees = (x: string[], y: string[]) => vote([x, y].map((ws) => ws.map((t) => ({ text: t, start: 0, end: 0 }))))?.agree === 2;
/**
 * Claude's reading as the second vote on a line no two windows agreed on (539): each window's reading set against the line's words run by
 * run, and a run that holds an unsure word is Claude's when the words there, or the whole reading, agree with that word's `maybe` ("was
 * thinking." heard "I respect it.", maybe "I respect it."). The first window with such a run: its words, the runs (by the line's first
 * index) a fix may change, and how many windows Claude agrees with. Null with no maybe or no window agreeing.
 * ponytail: a maybe is compared with one run or the whole reading; one standing for a run and some of the words the line shares with it is missed.
 */
export function claudeVote(line: string[], maybes: { at: number; words: string[] }[], readings: string[]): { words: string[]; runs: Set<number>; n: number } | null {
  let first: { words: string[]; runs: Set<number> } | null = null;
  let n = 0;
  for (const r of readings) {
    const rw = r.split(/\s+/).filter((w) => plainWord(w) !== "");
    if (rw.length === 0) continue;
    const runs = differs(line, rw.map(plainWord)).filter(([a0, a1, b0, b1]) => maybes.some((m) => a0 <= m.at && m.at < a1 && (agrees(rw.slice(b0, b1), m.words) || agrees(rw, m.words))));
    if (runs.length === 0) continue;
    n++;
    first ??= { words: rw, runs: new Set(runs.map(([a0]) => a0)) };
  }
  return first && { ...first, n };
}
const text = (v: unknown, fallback = "") => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : fallback);

export async function run(inputs: Inputs, params: Record<string, unknown>, { call, ask }: RunContext): Promise<Inputs> {
  const stack = ([] as Ref[]).concat(inputs.composition ?? [])[0];
  const prompt = typeof params.prompt === "string" ? params.prompt.trim() : "";
  if (!stack) throw new Error("The node needs the composition whose voice it reads.");
  if (!prompt) return { composition: stack, fixed: [], unsure: [] };
  if (!ask) throw new Error("The node has a prompt and no agent is configured to answer it: set `agent` in the config, or empty the prompt to pass the composition through unchecked.");
  const plain = (k: string, d: string) => text(params[k]) || d;
  const size = typeof params.piece_words === "number" && params.piece_words >= 50 ? Math.floor(params.piece_words) : PIECE;
  const [cast, city, show] = [plain("cast", "(not given)"), plain("city", "(not given)"), plain("show", "(not given)")];

  const brief = (await call("narration_brief", { name: stack.id })) as NarrationBrief;
  const seen = new Set<string>();
  const words: Word[] = [];
  /** The words someone corrected by hand (790), `file/id`: no fix changes or hides one. */
  const mine = new Set<string>();
  for (const v of brief.voices)
    for (const w of v.words) {
      const id = w.id.slice(w.id.indexOf(":") + 1);
      if (seen.has(`${v.file}/${id}`)) continue;
      seen.add(`${v.file}/${id}`);
      words.push({ id, file: v.file, clipId: w.id, text: w.text });
      if (w.byHand) mine.add(`${v.file}/${id}`);
    }
  if (words.length === 0) return { composition: stack, fixed: [], unsure: [] };
  // Where two transcribers heard the words differently (516), each read once, by its file's word ids.
  const disputes: Dispute[] = [];
  const known = new Set<string>();
  for (const v of brief.voices)
    for (const d of v.disputes ?? []) {
      const kept = d.kept.map((id) => id.slice(id.indexOf(":") + 1));
      if (kept.length === 0 || known.has(`${v.file}/${kept[0]}`)) continue;
      known.add(`${v.file}/${kept[0]}`);
      disputes.push({ file: v.file, kind: d.kind, kept, readings: d.readings });
    }

  const line = (ws: Word[]) => ws.map((w) => `${w.id}:${w.text}`).join(" ");
  const pieces: { at: number; words: Word[] }[] = [];
  for (let at = 0; at < words.length; at += size) pieces.push({ at, words: words.slice(at, at + size) });
  // The names come first (783): the pieces are asked together, so none can be told what another found.
  let names = "";
  if (pieces.length > 1 && prompt.includes("{names}")) {
    const p = NAMES_PROMPT.replace("{show}", () => show)
      .replace("{city}", () => city)
      .replace("{cast}", () => cast)
      .replace("{words}", () => words.map((w) => w.text).join(" "));
    const answer = await ask(p, NAMES_ANSWER);
    if (!answer.ok) throw new Error(`Claude's list of the names failed: ${answer.error}`);
    const out = answer.output as { names?: unknown } | null;
    if (!out || !Array.isArray(out.names)) throw new Error(`Claude's list of the names isn't a list. Claude said: ${said(answer.output)}`);
    const found = [...new Set(out.names.map((n) => text(n)).filter(Boolean))];
    if (found.length > 0) names = `Names found so far (one spelling each): ${found.join(", ")}\n`;
  }
  const asked = async ({ at, words: ws }: (typeof pieces)[number]): Promise<{ sure: Fix[]; unsure: Record<string, unknown>[] }> => {
    const [b, a] = [words.slice(Math.max(0, at - CONTEXT), at), words.slice(at + ws.length, at + ws.length + CONTEXT)];
    const p = prompt
      .replace("{show}", () => show)
      .replace("{city}", () => city)
      .replace("{cast}", () => cast)
      .replace("{names}", () => names)
      .replace("{before}", () => (b.length > 0 ? `Before: ${line(b)}\n` : ""))
      .replace("{after}", () => (a.length > 0 ? `After: ${line(a)}\n` : ""))
      .replace("{disputes}", () => {
        const byId = new Map(ws.map((w) => [`${w.file}/${w.id}`, w]));
        const lines = disputes
          .filter((d) => byId.has(`${d.file}/${d.kept[0]}`))
          .map((d) => disagreement(d, d.kept.map((id) => byId.get(`${d.file}/${id}`)?.text ?? "").filter(Boolean).join(" ")));
        return lines.length > 0 ? `Disagreements:\n${lines.join("\n")}\n` : "";
      })
      .replace("{words}", () => line(ws));
    const answer = await ask(p, WORDS_ANSWER);
    if (!answer.ok) throw new Error(`Claude's check of the words from ${ws[0]!.id} failed: ${answer.error}`);
    const out = answer.output as { sure?: unknown; unsure?: unknown } | null;
    if (!out || !Array.isArray(out.sure) || !Array.isArray(out.unsure)) throw new Error(`Claude's check of the words from ${ws[0]!.id} isn't a list of fixes. Claude said: ${said(answer.output)}`);
    return { sure: out.sure as Fix[], unsure: out.unsure as Record<string, unknown>[] };
  };
  const answers = await together(pieces.map(asked));

  const fixed: Ref[] = [];
  const unsure: Ref[] = [];
  /** The words a fix changed or hid, `file/id`: the line heard again leaves them as they are. */
  const touched = new Set<string>(mine);
  const settledByHand = (w: Word) => mine.has(`${w.file}/${w.id}`);
  const note = (list: Ref[], w: Word, data: Record<string, unknown>) => list.push({ kind: "words", id: `${w.file}:${w.id}`, data: { word: w.clipId, file: w.file, heard: w.text, ...data } });
  for (const [i, a] of answers.entries()) {
    const shown = new Map(pieces[i]!.words.map((w) => [w.id, w]));
    const done = new Set<string>();
    for (const f of a.sure) {
      const w = shown.get(text(f.id));
      const to = text(f.text);
      if (!w || settledByHand(w) || done.has(w.id) || to === "" || to.length > 100) continue;
      done.add(w.id);
      const asked = (Array.isArray(f.hide) ? f.hide : []).map((h) => text(h));
      const d = disputes.find((x) => x.file === w.file && x.kept[0] === w.id && x.kept.length > 1);
      if (d && takesOther(d, d.kept.map((id) => words.find((x) => x.file === w.file && x.id === id)?.text ?? "").join(" "), to)) asked.push(...d.kept.slice(1));
      const hide = [...new Set(asked)].map((h) => shown.get(h)).filter((h): h is Word => !!h && h !== w && !settledByHand(h));
      const slur = f.slur === true || SLUR.test(w.text);
      try {
        if (to !== w.text) await call("edit_word", { name: stack.id, file: w.file, id: w.id, text: to });
        if (hide.length > 0) await call("edit_captions", { name: stack.id, hide: Object.fromEntries(hide.map((h) => [h.clipId, true])) });
        note(fixed, w, { text: to, ...(hide.length > 0 ? { hidden: hide.map((h) => h.clipId) } : {}), ...(slur ? { slur: true } : {}), why: text(f.why) });
        for (const x of [w, ...hide]) touched.add(`${x.file}/${x.id}`);
      } catch (error) {
        note(unsure, w, { maybe: to, why: `the edit failed: ${error instanceof Error ? error.message : String(error)}` });
      }
    }
    for (const u of a.unsure) {
      const w = shown.get(text(u.id));
      if (w && !done.has(w.id) && !settledByHand(w)) note(unsure, w, { maybe: typeof u.maybe === "string" ? u.maybe : null, why: text(u.why) });
    }
    // A slur Claude left as it was never reaches a caption: hidden, and listed.
    for (const w of pieces[i]!.words.filter((x) => SLUR.test(x.text) && !done.has(x.id) && !settledByHand(x))) {
      await call("edit_captions", { name: stack.id, hide: { [w.clipId]: true } });
      note(fixed, w, { text: null, hidden: [w.clipId], slur: true, why: "a slur Claude left as it was, hidden" });
      touched.add(`${w.file}/${w.id}`);
    }
  }

  // Each line holding a word Claude was unsure of, heard again by the vote of three windows (530), once per line.
  const lines = new Map<string, { v: (typeof brief.voices)[number]; first: number; last: number; start: number; end: number; refs: Ref[] }>();
  for (const u of unsure) {
    const clip = u.data?.word;
    const v = brief.voices.find((x) => x.words.some((w) => w.id === clip));
    if (!v) continue;
    const at = (id: string) => v.words.findIndex((w) => w.id === id);
    const i = at(String(clip));
    const s = (v.sentences ?? []).find((x) => at(x.words[0]) <= i && i <= at(x.words[1]));
    if (!s) continue;
    const key = `${v.clip}/${s.words[0]}`;
    if (!lines.has(key)) lines.set(key, { v, first: at(s.words[0]), last: at(s.words[1]), start: s.start, end: s.end, refs: [] });
    lines.get(key)!.refs.push(u);
  }
  const settled = new Set<Ref>();
  for (const { v, first, last, start, end, refs } of lines.values()) {
    const mark = (data: Record<string, unknown>) => refs.forEach((u) => (u.data = { ...u.data, heardAgain: data }));
    const inFile = (at: number) => v.mediaStart + (at - v.start) * (v.rate ?? 1);
    let heard: HeardAgain;
    try {
      heard = (await call("hear_again", { name: stack.id, file: v.file, from: r3(Math.max(0, inFile(start))), to: r3(inFile(end)) })) as HeardAgain;
    } catch (error) {
      mark({ failed: error instanceof Error ? error.message : String(error) });
      continue;
    }
    if (!heard || !Array.isArray(heard.readings)) continue;
    const shown: Word[] = v.words.slice(first, last + 1).map((w) => ({ id: w.id.slice(w.id.indexOf(":") + 1), file: v.file, clipId: w.id, text: w.text }));
    const a = shown.map((w) => plainWord(w.text));
    let got: { text: string }[] = (heard.words ?? []).filter((w) => plainWord(w.text) !== "");
    let why = `heard again: ${heard.agree} of ${heard.of} windows`;
    /** The runs of the line (by their first index) a fix may change: all, unless Claude's reading is the second vote (539). */
    let only: Set<number> | null = null;
    const claude = heard.words ? null : claudeVote(a, refs.flatMap((u) => (typeof u.data?.maybe === "string" && u.data.maybe.trim() ? [{ at: shown.findIndex((w) => w.clipId === u.data!.word), words: u.data.maybe.trim().split(/\s+/) }] : [])).filter((m) => m.at >= 0), heard.readings);
    if (claude) [got, why, only] = [claude.words.map((t) => ({ text: t })), `heard again: ${claude.n} of ${heard.of} windows and Claude's reading`, claude.runs];
    if (got.length === 0) {
      mark({ agree: heard.agree, of: heard.of, readings: heard.readings });
      continue;
    }
    const b = got.map((w) => plainWord(w.text));
    const edited = new Set<string>();
    // Where the heard words differ from the line's, run by run; a run of words only one side has is left as it is (an edge of the line, or a word the windows did not hear).
    // ponytail: a run Claude already fixed a word of is left as Claude made it.
    for (const [a0, a1, b0, b1] of differs(a, b)) {
      if (only && !only.has(a0)) continue;
      const [was, now] = [shown.slice(a0, a1), got.slice(b0, b1)];
      if (was.length === 0 || now.length === 0 || was.some((w) => touched.has(`${w.file}/${w.id}`))) continue;
      // As many words heard as shown: word for word; else the heard words on the run's first word, the rest hidden.
      const edits = was.length === now.length ? was.map((w, k) => ({ w, to: now[k]!.text, hide: [] as Word[] })) : [{ w: was[0]!, to: now.map((x) => x.text).join(" "), hide: was.slice(1) }];
      for (const { w, to, hide } of edits) {
        if (plainWord(to) === plainWord(w.text) && hide.length === 0) continue;
        try {
          await call("edit_word", { name: stack.id, file: w.file, id: w.id, text: to });
          if (hide.length > 0) await call("edit_captions", { name: stack.id, hide: Object.fromEntries(hide.map((h) => [h.clipId, true])) });
          note(fixed, w, { text: to, ...(hide.length > 0 ? { hidden: hide.map((h) => h.clipId) } : {}), why, heardAgain: true });
          for (const x of [w, ...hide]) edited.add(x.clipId);
        } catch {
          // ponytail: an edit that fails leaves the word as it was; the line's unsure entry says what was heard.
        }
      }
    }
    for (const u of refs) if (edited.has(String(u.data?.word))) settled.add(u);
    mark({ agree: heard.agree, of: heard.of, text: got.map((w) => w.text).join(" "), ...(claude ? { claude: true, readings: heard.readings } : {}), ...(a.join(" ") === b.join(" ") ? { same: true } : {}) });
  }
  return { composition: stack, fixed, unsure: unsure.filter((u) => !settled.has(u)) };
}

const checkWords: StepDef = {
  id: "check-words",
  name: "Ask Claude: check the words",
  summary: "Fixes misheard names, places and words in the transcript.",
  stage: "find",
  version: "1.7.0",
  about:
    `Fixes misheard names, places and words in the transcript. Claude reads the voice's words in pieces of ${PIECE}, with the cast, the city and the kind of show, and says which were heard wrongly (the pieces are asked at the same time; for a voice of more than one, a short question over the whole transcript first lists its names, so each is spelled one way): a name, a place, an odd word, or a real word that sounds like the one said where the line around it shows which (the other half of a pair, the answer to a question, the topic). Each sure fix is a word edit the run makes (one Undo each, the captions show it), a phrase heard as several words goes on the first and hides the rest; where two transcribers heard the words differently, each disagreement is listed beside its words and settled the same way, by sense (a fix that takes the other reading hides the rest of the kept words); a slur that is likely a mis-heard name is replaced by the name, else hidden, and flagged. Each line holding a word Claude is unsure of is then heard again, three times on windows of different padding: where at least two hear the same words and they differ from the line's, those words are made the fix the same way, its why saying how many windows agreed, and the word comes off \`unsure\`; where no two agree, a window that hears Claude's guess for the word counts as the second vote (its why "1 of 3 windows and Claude's reading"). The other unsure ones, with Claude's guess and what the windows heard, go on the \`unsure\` output for the run's report and change nothing. With an empty prompt it passes the composition through.`,
  takes: [port("composition", "composition", "The composition whose voice's words to check.")],
  makes: [
    port("composition", "composition", "The same composition, its words corrected."),
    port("fixed", "words", "The words it changed: the word, what it heard, what it says now, why; `slur` when it was a slur, `heardAgain` when the line heard again made it.", true),
    port("unsure", "words", "The words that look wrong where the right one isn't sure: the word, what it says, Claude's guess, why, and what its line heard again said (`heardAgain`). Nothing changed.", true),
  ],
  params: schema({
    prompt: { type: "string", default: WORDS_PROMPT, description: "What Claude is told, with {show}, {city}, {cast}, {names}, {before}, {words}, {after} and {disputes} (where two transcribers disagree among the words) filled in. Empty: no Claude, the composition passes through." },
    cast: { type: "string", description: "The people in the room, as plain text, spelled as they should be: `chair: Omar Calder; guests: Kira, Nathan`." },
    city: { type: "string", description: "Where it was recorded: a place said there is a place of this city." },
    show: { type: "string", description: "The kind of show, in a line: what it is, its language, where, what is read or talked about." },
    piece_words: { type: "integer", minimum: 50, default: PIECE, description: "Words Claude reads in one call." },
  }),
  lane: "agent",
  tool: null,
  cache: true,
  family: "choose",
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "check-words" runs itself: its outputs are what its run makes.');
  },
  run: run,
  reads: claudeReads(WORDS_PROMPT),
};

export default checkWords;
