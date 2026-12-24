import { mkdtemp, rm } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { FilmData, QueryAnswer, Span, SpanQuery } from "@homestudio/contract/tracks";
import { loadConfig } from "../../config";
import { stackReach, stackReference, type StackTimeline } from "../../cut-bits";
import { hostMedia, still } from "../../media";
import { loadTracks, META } from "../../tracks/body";
import type { TracksBrief } from "../../tracks/tools";
import type { CallTool, Inputs, Ref, RunContext } from "../nodes";
import { endsAt } from "./check-joke";
import { r3, said } from "./pick-units";
import type { StepDef } from "../nodes";

import { one, port, recordingSource, schema } from "./shared";

/**
 * The check-on-screen node's own run (comedy-pass 508): who-said can give a quick jab on one camera mic to the person whose voice that mic
 * mostly carries, so Claude looks at the picture where a line starts and says who is talking there, by whose mic is at the mouth and whose
 * mouth moves. A line starts where who-said's label changes and at each sentence's end by check-joke's rule (a final . ? ! …, a 0.5 s pause, or 0.4 s before a word that isn't lowercase): a jab inside one person's run of
 * words starts a sentence too. Each look is `frames` frames over `span_s` seconds from `into_s` into the line (or its middle, for a shorter
 * line), never past its end, each frame a row of the people on stage left to right, each one's head and shoulders from the people track's
 * box, as one picture Claude reads (the session may Read files, and the pictures are written where it runs). At most BATCH cuts and LOOKS looks a call.
 * DRAWS pictures are drawn at once, and the groups of BATCH cuts are drawn and asked side by side (the conductor's session slots hold how
 * many ask at once). Every group's words are read before the first relabel, and the relabels are made afterwards, group by group.
 * A look Claude is sure of that gives the line to another person on stage, or to nobody on it ("off", who-said's label for the audience
 * and anyone off camera, 538: every mouth closed, no microphone at one), relabels its words: the line's who-said segments removed and
 * the same words added with the new label, one track edit a line, made by the run, which Undo takes back one at a time.
 * The shots are not planned here: planning from the fixed lines is Plan shots' own step (525), which reads the labels this leaves. With an empty prompt the cuts pass through.
 * ponytail: the picture is the cut's own recording at the who-said track's seconds, so a stack whose voice is another take (who-said's
 * `picture` and `offset`) is looked at wrongly; a line holding two people (no sentence end between them) gets one label; Claude's `sure`
 * isn't steady run to run (2026-11-08, the panel show: each of four wrong lines was caught in 2 to 3 runs of 3; 2026-11-13 on who-said's newer labels, 3 runs of the committed config: jab 1 in 1, jab 2 in 2, the host's question already the host's and untouched), and one call is all a batch gets. A look is made at lines, not at shot landings: shots are planned from the labels, so a landing is a label change that is looked at already.
 */

/** The most cuts one Claude call looks at. */
export const BATCH = 10;
/**
 * The most looks one Claude call reads, so a whole recording (over 1000 looks on a long show) is asked in groups side by side, not as one
 * question everything after waits on (785). ponytail: 100 is the size its quick calls had; fewer spends more of the run's Claude calls.
 */
export const LOOKS = 100;
/** The most pictures drawn at once, by every run together (each starts an ffmpeg a frame): at most half the machine's cores. */
export const DRAWS = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
/** A head-and-shoulders tile's side, in pixels of the picture Claude reads. */
const TILE = 192;
/** A person missing from the people track's row nearest a frame is taken from a row this many seconds away at most. */
const NEAR_S = 1;
/** The track the who-said step writes (plan-shots' WHO_SAID_TRACK). */
const WHO_SAID = "who-said";
/** The seconds of words one read asks for: `track_query` answers at most 300 spans. */
const PAGE = 60;

export const ON_SCREEN_PROMPT = `Each look below is one moment of a recording of people on a stage, just after a line starts, and the picture of it you read with the Read tool. A picture has one row per frame, time going down (about 0.2 s apart), and one column per person on stage, left to right as they stand, each one's head and shoulders; the look says which person each column is. A speech-to-speaker step said who says the line ("who-said"), and it can be wrong: a quick remark said into one person's mic may be given to someone else.
For each look, read its picture and say who is saying the line at that moment: the person holding a microphone at their mouth whose mouth moves (opens and closes across the rows), or, with no microphone at anyone's mouth, the one whose mouth moves with speech. Use the words: a question put to someone is asked by someone else than who answers it.
- who: the person id of the column who is talking; "off" when nobody in the picture is saying it (every person on stage has their mouth closed and no microphone at it: the voice is the audience's or someone's off camera); or null when you can't tell (two people talk, the faces are hidden or turned away, nobody has a microphone up and you can't see whose mouth moves).
- sure: true only when the picture plainly shows that someone else than who-said's person is talking: the one you name holds a microphone at their mouth (raised to it, not at the chest) with their mouth open or moving, and who-said's person isn't talking (mouth closed, listening, reacting away from any microphone). Someone without a microphone can be the one talking (mouth moving, gesturing while the others turn to listen): a microphone held up by a listener doesn't make them the talker. For "off", sure only when every face is plainly seen in every row with the mouth closed and no microphone at any mouth. Whenever who-said's person could be talking, sure is false.
- why: a few words on what you saw.
{looks}
Answer JSON only: {"looks": [{"look": id, "who": "P1", "off" or null, "sure": true or false, "why": "P1 holds the mic at his mouth, mouth open"}]}`;

export const ON_SCREEN_ANSWER = {
  type: "object",
  properties: {
    looks: {
      type: "array",
      items: {
        type: "object",
        properties: { look: { type: "string" }, who: { type: ["string", "null"] }, sure: { type: "boolean" }, why: { type: "string" } },
        required: ["look", "who", "sure", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["looks"],
  additionalProperties: false,
};

/** One who-said word: its segment's id, the word, when, and who said it. */
export interface Word {
  id: string;
  text: string;
  start: number;
  end: number;
  label: string;
}
/** A line: who-said's words from where it starts to where the next one does, one label. */
export interface Line {
  words: Word[];
  label: string;
}
/** A box in pixels of the upright picture: x, y, width, height. */
type Box = [number, number, number, number];
/** One look: its line, the frames' seconds, and per frame the people's tiles left to right (null where the person isn't found). */
export interface Look {
  id: string;
  cut: Ref;
  line: Line;
  times: number[];
  people: string[];
  tiles: (Box | null)[][];
  file: string;
  picture: string;
}

/** What the run needs of the picture, so a test can do without a video: the people track's body, and the picture of a look written. */
export interface Seeing {
  people(recording: string): Promise<FilmData | null>;
  draw(video: string, look: Pick<Look, "times" | "tiles">, out: string, ffmpeg?: string): Promise<void>;
}

const list = (v: Ref | Ref[] | undefined): Ref[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const number = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** The lines of who-said's words in time order: a new one where the label changes and where a sentence ends (check-joke's rule). */
export function linesOf(words: Word[]): Line[] {
  const out: Line[] = [];
  for (const [i, w] of words.entries()) {
    const before = words[i - 1];
    if (!before || before.label !== w.label || endsAt(words, i - 1)) out.push({ words: [w], label: w.label });
    else out[out.length - 1]!.words.push(w);
  }
  return out;
}

/** The seconds a look's frames are at: from `into` s into the line (its middle, for a shorter one), `count` frames over `span` s, not past the line's end. */
export function timesOf(line: Line, into: number, count: number, span: number): number[] {
  const start = line.words[0]!.start;
  const end = line.words[line.words.length - 1]!.end;
  const first = start + Math.min(into, Math.max(0, (end - start) / 2));
  // Never past the line's last word: the frames after it show whoever speaks next (the 2026-11-08 measure).
  const last = Math.min(first + span, Math.max(first, end));
  return Array.from({ length: count }, (_, k) => r3(first + (count > 1 ? (k * (last - first)) / (count - 1) : 0)));
}

/** The people track's row nearest `t` seconds, by its frame. */
function rowAt(film: FilmData, t: number): FilmData["rows"][number] | undefined {
  const frame = t * film.fps;
  let [lo, hi] = [0, film.rows.length - 1];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (film.rows[mid]!.frame < frame) lo = mid + 1;
    else hi = mid;
  }
  const a = film.rows[lo - 1];
  const b = film.rows[lo];
  return a && (!b || Math.abs(a.frame - frame) <= Math.abs(b.frame - frame)) ? a : b;
}

/** A person's box at `t`: the nearest row's, else the nearest row within NEAR_S s that has them. */
function boxAt(film: FilmData, t: number, person: string): Box | null {
  const at = rowAt(film, t)?.regions?.[person];
  if (at) return at;
  let best: { d: number; box: Box } | null = null;
  for (const r of film.rows) {
    const d = Math.abs(r.frame / film.fps - t);
    const box = r.regions?.[person];
    if (box && d <= NEAR_S && (!best || d < best.d)) best = { d, box };
  }
  return best?.box ?? null;
}

/** A person's head and shoulders in their body box: a square as wide as the box (at least 45 % of its height), from just over its top. */
function headOf([x, y, w, h]: Box, film: FilmData): Box {
  const side = Math.round(Math.min(Math.max(w, 0.45 * h), film.width, film.height));
  const left = Math.max(0, Math.min(film.width - side, Math.round(x + w / 2 - side / 2)));
  const top = Math.max(0, Math.min(film.height - side, Math.round(y - 0.05 * side)));
  return [left, top, side, side];
}

/** Who is on stage at a look's frames, left to right, and each one's tile per frame. */
export function stageAt(film: FilmData, times: number[]): { people: string[]; tiles: (Box | null)[][] } {
  const seen = new Map<string, number[]>();
  for (const t of times)
    for (const [p, b] of Object.entries(rowAt(film, t)?.regions ?? {})) (seen.get(p) ?? seen.set(p, []).get(p)!).push(b[0] + b[2] / 2);
  const people = [...seen].sort((a, b) => a[1].reduce((s, x) => s + x, 0) / a[1].length - b[1].reduce((s, x) => s + x, 0) / b[1].length).map(([p]) => p);
  return { people, tiles: times.map((t) => people.map((p) => {
      const box = boxAt(film, t, p);
      return box ? headOf(box, film) : null;
    })) };
}

// ponytail: a node's RunContext carries no store, so it is found as the engine's config finds it; a store named only in an engine's own
// options (a test engine) isn't found, and the cuts pass through unlooked. The ffmpeg is the run's own (the config's).
let store: Promise<string | null> | null = null;

/** The engine's own seeing: the people track read off the store's library, a look drawn with ffmpeg (each frame) and sharp (the tiles). */
export const SEEING: Seeing = {
  async people(recording) {
    store ??= loadConfig().then((c) => c.store, () => null);
    const root = await store;
    if (!root) return null;
    const meta = path.join(root, "library", recording.split("/")[0]!, META);
    const loaded = await loadTracks(meta, recording, null);
    const head = loaded.heads.find((h) => h.kind === "regions" && h.id === "regions") ?? loaded.heads.find((h) => h.kind === "regions" && h.id !== "faces");
    const body = head ? loaded.bodies.get(head.id) : undefined;
    return body?.kind === "regions" && Array.isArray(body.data.rows) && body.data.width > 0 ? body.data : null;
  },
  async draw(video, look, out, ffmpeg = hostMedia().ffmpeg) {
    const frames = await Promise.all(look.times.map((t, i) => still(ffmpeg, video, t, `${out}.${i}.jpg`, { quality: 2 })));
    try {
      const columns = Math.max(1, ...look.tiles.map((r) => r.length));
      const parts = await Promise.all(
        look.tiles.flatMap((row, r) =>
          row.map(async (box, c) => (box ? { input: await sharp(frames[r]!).extract({ left: box[0], top: box[1], width: box[2], height: box[3] }).resize(TILE, TILE).toBuffer(), left: c * TILE, top: r * TILE } : null)),
        ),
      );
      await sharp({ create: { width: columns * TILE, height: look.tiles.length * TILE, channels: 3, background: "#000" } })
        .composite(parts.filter((p) => p !== null))
        .jpeg({ quality: 85 })
        .toFile(out);
    } finally {
      await Promise.all(frames.map((f) => rm(f, { force: true })));
    }
  },
};

/** The query for the whole recording from `a` to `b` seconds, as the words track's complement padded in. */
const window = (track: string, seconds: number, a: number, b: number): SpanQuery => ({
  op: "pad",
  of: { op: "not", of: { op: "minLength", seconds: 1e9, of: { op: "spans", track } } },
  before: -Math.max(0, a),
  after: Math.min(seconds, b) - seconds,
});

const waiting: (() => void)[] = [];
let drawing = 0;
/** `work` once one of the DRAWS places is free. */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (drawing >= DRAWS) await new Promise<void>((go) => waiting.push(go));
  else drawing++;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else drawing--;
  }
}

/** A composition's whole voice as one cut (its seconds), so the whole recording is looked at once, before clips are picked (524). */
async function wholeOf(stack: Ref, timelineOf: (name: string) => Promise<StackTimeline>): Promise<Ref> {
  const tl = await timelineOf(stack.id);
  const recording = stackReference(tl, stack.id);
  const { shift, first, end } = stackReach(tl, stack.id, recording);
  return { kind: "cut", id: `${stack.id}:whole`, data: { recording, source: stack.id, from: r3(first - shift), to: r3(end - shift), whole: true } };
}

export async function run(inputs: Inputs, params: Record<string, unknown>, { call, ask, file, ffmpeg }: RunContext, seeing: Seeing = SEEING): Promise<Inputs> {
  const recording = inputs.tracks && !inputs.composition && !inputs.cut ? one(inputs, "tracks").id : undefined;
  const stack = recording ? ({ kind: "composition", id: (await recordingSource(recording, call)).name, data: { recording } } as Ref) : list(inputs.composition)[0];
  const timelines = new Map<string, Promise<StackTimeline>>();
  const timelineOf = (name: string): Promise<StackTimeline> => timelines.get(name) ?? timelines.set(name, call("timeline", { name }) as Promise<StackTimeline>).get(name)!;
  const cuts = stack ? [await wholeOf(stack, timelineOf)] : list(inputs.cut);
  const back = (c: Ref[]): Inputs => ({ ...(stack ? { composition: stack } : { cut: c }), ...(inputs.tracks ? { tracks: one(inputs, "tracks") } : {}) });
  const prompt = typeof params.prompt === "string" ? params.prompt.trim() : "";
  if (!prompt || cuts.length === 0) return back(cuts);
  if (!ask) throw new Error("The node has a prompt and no agent is configured to answer it: set `agent` in the config, or empty the prompt to pass the cuts through unlooked.");
  const [into, count, span] = [number(params.into_s, 0.3), Math.max(1, Math.round(number(params.frames, 3))), number(params.span_s, 0.4)];
  const briefs = new Map<string, Promise<TracksBrief>>();
  const films = new Map<string, Promise<FilmData | null>>();
  const out = new Map<Ref, Ref>();
  const dir = await mkdtemp(path.join(tmpdir(), "check-on-screen-"));
  let n = 0;
  /** One group's pictures drawn, then Claude's verdicts on them. */
  const lookAt = async (looks: Look[]): Promise<Verdict[]> => {
    // Every draw settles before one's failure is told, so none still writes when the pictures' folder goes.
    const drawn = await Promise.allSettled(looks.map((l) => inTurn(() => seeing.draw(l.file, l, l.picture, ffmpeg))));
    const failed = drawn.find((d) => d.status === "rejected");
    if (failed) throw failed.reason;
    const answer = await ask(prompt.replace("{looks}", () => looks.map(write).join("\n")), ON_SCREEN_ANSWER);
    if (!answer.ok) throw new Error(`Claude's look at who is on screen failed: ${answer.error}`);
    const found = (answer.output as { looks?: unknown } | null)?.looks;
    if (!Array.isArray(found)) throw new Error(`Claude's look isn't a list of looks. Claude said: ${said(answer.output)}`);
    return found as Verdict[];
  };
  const groups: { looks: Look[]; verdicts: Promise<Verdict[]> }[] = [];
  try {
    for (let b = 0; b < cuts.length; b += BATCH) {
      const looks: Look[] = [];
      for (const cut of cuts.slice(b, b + BATCH)) {
        const d = cut.data ?? {};
        const [recording, source, from, to] = [d.recording, d.source, Number(d.from), Number(d.to)];
        if (typeof recording !== "string" || typeof source !== "string" || !(to > from)) continue;
        if (!briefs.has(recording)) briefs.set(recording, call("recording_tracks", { recording }) as Promise<TracksBrief>);
        const brief = await briefs.get(recording)!;
        if (!brief.tracks.some((t) => t.id === WHO_SAID && t.kind === "segments")) continue;
        if (!films.has(recording)) films.set(recording, seeing.people(recording).catch(() => null));
        const film = await films.get(recording)!;
        if (!film) continue;
        // The cut's seconds are its source's, the recording's less `shift`.
        const { shift } = stackReach(await timelineOf(source), source, recording);
        const words = await wordsIn(call, recording, brief.seconds, from + shift, to + shift);
        const video = await file(recording);
        for (const line of linesOf(words)) {
          const times = timesOf(line, into, count, span);
          const stage = stageAt(film, times);
          if (stage.people.length < 2) continue;
          const id = `L${++n}`;
          looks.push({ id, cut, line, times, ...stage, file: video, picture: path.join(dir, `${id}.jpg`) });
        }
      }
      for (let g = 0; g < looks.length; g += LOOKS) {
        const group = looks.slice(g, g + LOOKS);
        const verdicts = lookAt(group);
        // Awaited below, in order: a failure before then isn't an unhandled one.
        verdicts.catch(() => undefined);
        groups.push({ looks: group, verdicts });
      }
    }
    // Cuts that overlap look at the same words: each is given away once, or it would be added twice.
    const relabelled = new Set<string>();
    // Kept over the groups: one cut's looks may be in several.
    const moved = new Map<Ref, { at: number; words: string; was: string; now: string; why: string }[]>();
    const looked = new Map<Ref, number>();
    for (const { looks, verdicts } of groups) {
      const given = givenTo(looks, await verdicts);
      for (const l of looks) {
        looked.set(l.cut, (looked.get(l.cut) ?? 0) + 1);
        const to = given.get(l);
        if (!to) continue;
        const recording = String(l.cut.data!.recording);
        const words = l.line.words.filter((w) => !relabelled.has(`${recording} ${w.id}`));
        if (words.length === 0) continue;
        for (const w of words) relabelled.add(`${recording} ${w.id}`);
        await relabel(call, recording, { ...l.line, words }, to.who);
        (moved.get(l.cut) ?? moved.set(l.cut, []).get(l.cut)!).push({ at: r3(words[0]!.start), words: words.map((w) => w.text).join(" "), was: l.line.label, now: to.who, why: to.why });
      }
    }
    for (const [cut, count] of looked) out.set(cut, { ...cut, data: { ...cut.data!, onScreen: { looked: count, moved: moved.get(cut) ?? [] } } });
  } finally {
    await Promise.allSettled(groups.map((g) => g.verdicts));
    await rm(dir, { recursive: true, force: true });
  }
  return back(cuts.map((c) => out.get(c) ?? c));
}

/** What Claude said of one look. */
export interface Verdict {
  look?: unknown;
  who?: unknown;
  sure?: unknown;
  why?: unknown;
}

/** The label of a line nobody in the picture says: who-said's OFF (the audience, someone off camera), which plan-shots shows no one for. */
export const OFF = "off";

/** The lines that go to someone else: each look Claude is sure names another person on stage, or nobody on it (OFF), with why. */
export function givenTo(looks: Pick<Look, "id" | "line" | "people">[], verdicts: Verdict[]): Map<Pick<Look, "id">, { who: string; why: string }> {
  const said = new Map(verdicts.map((v) => [String(v?.look), v]));
  const out = new Map<Pick<Look, "id">, { who: string; why: string }>();
  for (const l of looks) {
    const v = said.get(l.id);
    const who = typeof v?.who === "string" ? v.who : null;
    if (v?.sure === true && who && who !== l.line.label && (l.people.includes(who) || who === OFF)) out.set(l, { who, why: String(v.why ?? "") });
  }
  return out;
}

/** A look as Claude is given it. */
const write = (l: Look): string =>
  `Look ${l.id} at ${l.times[0]} s: picture ${l.picture}; columns left to right ${l.people.join(", ")}; who-said ${l.line.label}: "${l.line.words.map((w) => w.text).join(" ")}"`;

/** Who-said's words from `a` to `b` seconds of the recording, by windows of PAGE s (halved while one still holds over 300). */
async function wordsIn(call: RunContext["call"], recording: string, seconds: number, a: number, b: number): Promise<Word[]> {
  const read = async (x: number, y: number): Promise<Word[]> => {
    const found = (await call("track_query", { recording, query: { op: "within", of: { op: "spans", track: WHO_SAID }, in: window(WHO_SAID, seconds, x, y + 5) }, withWords: true })) as Omit<QueryAnswer, "spans"> & { spans: (Span & { words?: string })[] };
    if (found.truncated && y - x > 2) return [...(await read(x, (x + y) / 2)), ...(await read((x + y) / 2, y))];
    return found.spans.filter((s) => s.start >= x && s.start < y && s.ids?.[0] && s.label).map((s) => ({ id: s.ids![0]!, text: s.words ?? "", start: s.start, end: s.end, label: s.label! }));
  };
  const out: Word[] = [];
  for (let x = Math.max(0, a); x < b; x += PAGE) out.push(...(await read(x, Math.min(b, x + PAGE))));
  return out;
}

/** A segment's words as its title: a track title holds 300 characters (a long who-said segment's words cut there), and none for no words. */
const titleOf = (text: string): { title?: string } => {
  const t = text.trim();
  return t === "" ? {} : { title: t.length <= 300 ? t : `${t.slice(0, 299).trimEnd()}…` };
};

/** The line's who-said segments taken away and its words added again under `who`: one track edit, made by the run. */
export async function relabel(call: RunContext["call"], recording: string, line: Line, who: string): Promise<void> {
  const [folder, ...rest] = recording.split("/");
  await call("edit_tracks", {
    folder,
    file: rest.join("/"),
    segments: { [WHO_SAID]: Object.fromEntries(line.words.map((w) => [w.id, { removed: true }])) },
    added: { [WHO_SAID]: line.words.map((w) => ({ label: who, start: w.start, end: w.end, ...titleOf(w.text), tags: ["on-screen"] })) },
  });
}

const checkOnScreen: StepDef = {
  id: "check-on-screen",
  name: "Ask Claude: check who is on screen",
  summary: "Looks at the picture to see who is speaking.",
  stage: "find",
  version: "1.5.0",
  about:
    `Looks at the picture to see who is speaking. Claude looks at the picture where each line of the cuts starts (where who-said's label changes, and each sentence, by a final . ? ! … or a pause): a few frames just into the line, the people on stage left to right, head and shoulders, at most ${BATCH} cuts and ${LOOKS} looks a call. Where Claude is sure someone else is talking (their mic at the mouth, their mouth moving), the line is given to them, and where Claude is sure nobody on stage is saying it (every mouth closed, no mic at one) it is given to \`off\`, who-said's label for the audience and anyone off camera: its who-said words relabelled, one track edit a line (one Undo each), made by the run. It plans no shots: Plan shots reads the fixed lines. With an empty prompt it passes the cuts through.`,
  takes: [{ ...port("cut", "cut", "The cuts to look at, after Who said each line.", true), optional: true }, { ...port("composition", "composition", "Or a composition: the whole of its voice is looked at once, after Who said each line, before any clip is picked."), optional: true }, { ...port("tracks", "tracks", "Or a recording's tracks: the whole recording is looked at once, after Who said each line, before any clip is picked."), optional: true }],
  makes: [port("composition", "composition", "The same composition, when one was given."), port("tracks", "tracks", "The tracks it was given, so the step after reads them once the picture is checked."), port("cut", "cut", "The same cuts, each with `onScreen`: how many lines it looked at and the ones it gave to someone else (when, the words, who-said's person, the new one, why).", true)],
  params: schema({
    prompt: { type: "string", default: ON_SCREEN_PROMPT, description: "What Claude is told, with {looks} filled in (each look's picture, the people left to right, who-said's person and the line's words). Empty: no Claude, the cuts pass through." },
    into_s: { type: "number", minimum: 0, maximum: 5, default: 0.3, description: "How far into a line its first frame is, in seconds (a shorter line is looked at from its middle)." },
    frames: { type: "integer", minimum: 1, maximum: 6, default: 3, description: "Frames a look shows, one row each." },
    span_s: { type: "number", minimum: 0, maximum: 3, default: 0.4, description: "The seconds a look's frames are spread over, never past the line's end." },
  }),
  lane: "agent",
  tool: null,
  // Who-said runs again without changing the cut it is given: a cached look would miss the lines it now gives.
  cache: false,
  family: "analyse",
  args: () => ({}),
  outputs: () => {
    throw new Error('The node "check-on-screen" runs itself: its outputs are what its run makes.');
  },
  run: run,
};

export default checkOnScreen;
