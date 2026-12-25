import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CompositionDetail } from "@homestudio/contract/api";
import { camKeys } from "@homestudio/contract/cam-keys";
import { placedLeaves } from "@homestudio/contract/scenes";
import type { Segment, TrackHead, TrackIndex } from "@homestudio/contract/tracks";
import { soundPlay } from "@homestudio/contract/sound";
import { bridgeOf, regionTracks, type Box } from "@homestudio/runtime/camera";
import { loadTracks, META } from "../tracks/body";
import { emptyEdits, readEdits } from "../tracks/edits";
import { readTracks } from "../tracks/reader";
import type { FilmData } from "./auto-frame";
import { filmData } from "./film-data";
import { onsetsOf, withOnsets } from "./onsets";
import { onUnkept } from "./ranges";
import { CompositionError, type CompositionFolders, r3 } from "./record";
import { replaceFile } from "../replace-file";

/**
 * The camera plans its shots like an editor (two-new-shows 441): from each person's box over the stretch, who speaks (speaker
 * segments linked to people), the words and the reactions the audio events heard, a shot list, each shot
 * `{ start, end, kind: single | two-shot | wide, people, why }`. Rules, in order: a turn of `turn` seconds or more is a single on
 * whoever takes it; a line shorter than that from someone not in shot is a single on them (445), held from the line's start to
 * `after` seconds past its end or until the next speaker's line starts, so each pan lands before its speaker talks; a short line
 * over someone else's (two voices at once), or one too short to whip to and back, is a two-shot of them and the one in shot; turns all under `hold` seconds traded
 * back to back are one two-shot through the run; a reaction right after a line keeps the shot through it (no new move); someone
 * cut by the picture's edge is shown with everyone on stage; a stretch that opens on lines nobody on stage says is the whole
 * picture until the first line on stage (519), and so is a run of lines from off stage (`off`) `OFF_LEAST` s or longer after it (543); no shot is shorter than `least` seconds but a single cut short by the
 * next speaker. The list is a segments
 * track of the picture's recording (`shots`: label the kind, tags the people, title why), visible and editable like any track;
 * `follow-speakers` turns it into camera keys.
 */

export type ShotKind = "single" | "two-shot" | "wide";

/** One shot, in seconds of the picture's recording: who is in it (people track regions), how many make its kind, and why. A wide of nobody is the whole picture. */
export interface Shot {
  start: number;
  end: number;
  kind: ShotKind;
  people: string[];
  why: string;
}

/** A line someone says, in seconds of the picture's recording: who is a region of its people track. */
export interface Line {
  start: number;
  end: number;
  who: string;
  /** When its first word starts, where the words say (who-said, 443): a pan to its speaker lands just before it (444). */
  first?: number;
}

export interface PlanOptions {
  /** A line this long or longer is a turn, a single on whoever says it. 2 when unsaid. */
  turn?: number;
  /** Seconds a shot for a short line holds past the line's end. 1.5 when unsaid. */
  after?: number;
  /** The shortest shot: never re-frame inside it. 1.2 when unsaid. */
  least?: number;
  /** Turns all shorter than this traded back to back are held as one two-shot. 3 when unsaid. */
  hold?: number;
  /** The picture's person each speaker of the voice is (`{ S4: "P1" }`): the voice's speakers are then the lines. Unsaid, the picture's own linked speakers. */
  links?: Record<string, string>;
}

const TURN = 2;
const AFTER = 1.5;
const LEAST = 1.2;
const RUN = 3;
/** A person's lines this close together are one line. */
const MERGE = 0.5;
/** A line is over someone's longer line when they share this many seconds. */
const OVER = 0.2;
/** A short line with this many seconds of voice (first word to last) or more, from someone not in shot, is a single on them (445). */
const VOICED = 0.5;
/** ...when it can be held this long before the next speaker: room for the pan in and the pan out. Else a two-shot. */
const REPLY_LEAST = 0.8;
/** A reaction keeps a shot this many seconds past its hold at most. ponytail: long applause still lets the camera go. */
const REACTION_MOST = 6;
/** An audio events channel this loud (a share) or louder is a reaction, of every channel but these. */
const REACTION = 0.5;
const NOT_REACTIONS = new Set(["speech", "music"]);
/** A person is on stage over a stretch when the people track shows them on this share of its frames. */
const ON_STAGE = 0.2;
/** The share of a person's edges left out of their box over a stretch, on each side: where they stand most, not a stray frame. */
const BOUNDS = 0.05;
/** A box this close to the picture's side or top edge is partly out of it. */
const EDGE = 0.01;
/** Someone is cut by the picture's edge over a shot when their box crosses it on this share or more of the frames they are seen in (446). */
const CUT_MOST = 0.5;
/** The track the plan is, beside the picture's recording. */
export const SHOTS_TRACK = "shots";
const PLAN_VERSION = "1.6.0";
/** Who-said's label for a voice nobody in the picture has: the audience, someone off camera (who-said.mjs `OFF`). */
const OFF = "off";
/**
 * A run of off lines after the first line on stage this long or longer is the whole picture (543); a shorter one keeps the shot. A
 * second holds a whole remark ("I respect it. Nice!", run 7's 1504 s, 1.7 s) and leaves a cut to the wide and a pan back with room
 * (REPLY_LEAST is the least a shot needs for its pan); a lone "Yes!" or a whoop under it would be two moves for a blink.
 */
const OFF_LEAST = 1;

/** The `q` quantile of `values` (sorted in place). */
const quantile = (values: number[], q: number) => values.sort((a, b) => a - b)[Math.min(values.length - 1, Math.max(0, Math.round(q * (values.length - 1))))]!;

/**
 * Each person's one box over frames `a`..`b`, of those on stage there: the bounds of where they are with `BOUNDS` of each edge's
 * frames left out, so a held framing has one box and a stray detection doesn't widen it.
 */
export function boxesOf(track: Map<string, (Box | null)[]>, a: number, b: number): Map<string, Box> {
  const out = new Map<string, Box>();
  const n = Math.max(1, b - a);
  for (const [name, boxes] of track) {
    const seen = boxes.slice(Math.max(0, a), Math.max(a + 1, b)).filter((x): x is Box => !!x && x.w > 0 && x.h > 0);
    if (seen.length < ON_STAGE * n) continue;
    const x = quantile(seen.map((v) => v.x), BOUNDS);
    const y = quantile(seen.map((v) => v.y), BOUNDS);
    out.set(name, { x, y, w: quantile(seen.map((v) => v.x + v.w), 1 - BOUNDS) - x, h: quantile(seen.map((v) => v.y + v.h), 1 - BOUNDS) - y });
  }
  return out;
}

/** Whether a person's box over a stretch (seconds) is cut by the picture's edge: a test `planShots` asks of each shot (446). */
export type CutBy = (name: string, start: number, end: number) => boolean;

/**
 * Who the picture's edge really cuts (446): a person whose box (from their face where it has one: head top, shoulders across)
 * crosses the picture's side or top edge on `CUT_MOST` or more of the frames they are seen in over the shot, not on a stray few.
 * The box's bottom is left out: every framing of someone standing cuts them somewhere below.
 */
export function cutBy(raw: Map<string, (Box | null)[]>, frame: (seconds: number) => number): CutBy {
  return (name, start, end) => {
    const boxes = raw.get(name);
    if (!boxes) return false;
    const a = Math.max(0, frame(start));
    let seen = 0;
    let cut = 0;
    for (let f = a; f < Math.min(boxes.length, Math.max(a + 1, frame(end))); f++) {
      const b = boxes[f];
      if (!b || !(b.w > 0) || !(b.h > 0)) continue;
      seen++;
      if (b.x <= EDGE || b.y <= EDGE || b.x + b.w >= 1 - EDGE) cut++;
    }
    return seen > 0 && cut >= CUT_MOST * seen;
  };
}

/**
 * A person's box made from their face (446), in face boxes: the head's top a little above the face, as tall as a body standing
 * whole would be cut at the waist by Follow speakers' `chest` part (its top 70 %: head to waist), and as wide as their shoulders
 * are in its middle 70 %. The people track's box reaches as far down as the detector sees legs, into an audience in front of a
 * stage, and as wide as an arm or a mic: a face is where the person is.
 */
export const FROM_FACE = { above: 0.45, tall: 6.6, wide: 3.2 } as const;
export const bodyOfFace = (f: Box): Box => ({ x: f.x + f.w / 2 - (FROM_FACE.wide * f.w) / 2, y: f.y - FROM_FACE.above * f.h, w: FROM_FACE.wide * f.w, h: FROM_FACE.tall * f.h });
/** A face holds for this long past where it was last found (a head turned away, a hand in front): seconds. */
const FACE_HOLD = 2;

/**
 * The people track of a film as boxes a frame, and the frame a second of it is. Where the film has its people's faces (446),
 * a person's box is made from their face (`bodyOfFace`) wherever one was found within `FACE_HOLD` seconds, else it is the people track's.
 */
export function stageOf(film: FilmData): { raw: Map<string, (Box | null)[]>; frame: (seconds: number) => number } {
  const fps = film.fps > 0 ? film.fps : 30;
  const length = typeof film.parameters.frames === "number" && Number.isFinite(film.parameters.frames) ? Math.floor(film.parameters.frames) : 0;
  const raw = regionTracks(film.rows, film.width, film.height, { bridge: bridgeOf(film), ...(length > 0 ? { frames: length } : {}) });
  if (film.faces?.length) {
    const faces = regionTracks(film.faces, film.width, film.height, { bridge: Math.round(FACE_HOLD * fps), ...(length > 0 ? { frames: length } : {}) });
    for (const [name, boxes] of raw) {
      const face = faces.get(name);
      if (!face) continue;
      raw.set(name, boxes.map((b, f) => (face[f] ? bodyOfFace(face[f]!) : b)));
    }
  }
  return { raw, frame: (s) => Math.round(s * fps) };
}

/** Two people on stage together this many seconds or less never are: the people track may have lost one and found them again as the other. */
const TOGETHER = 1;

/**
 * The lines over `window` with each person the people track lost and found again under a new name (434): a line whose person
 * isn't on stage then (seen on under `ON_STAGE` of its frames) goes to whoever is seen most in it of those never on stage with
 * them (`TOGETHER` s at most) whom no line names. A voice linked to one name keeps to the person under the next.
 */
export function refound(lines: Line[], raw: Map<string, (Box | null)[]>, frame: (seconds: number) => number, window: { from: number; to: number }): Line[] {
  const named = new Set(lines.map((l) => l.who));
  const others = [...raw.keys()].filter((n) => !named.has(n));
  if (others.length === 0) return lines;
  const seen = (name: string, a: number, b: number) => {
    let n = 0;
    const boxes = raw.get(name)!;
    for (let f = Math.max(0, a); f < Math.min(b, boxes.length); f++) if (boxes[f]) n++;
    return n;
  };
  const apart = new Map<string, boolean>();
  const never = (a: string, b: string) => {
    const key = `${a}\n${b}`;
    if (!apart.has(key)) {
      const [x, y] = [raw.get(a)!, raw.get(b)!];
      let both = 0;
      for (let f = 0; f < Math.min(x.length, y.length); f++) if (x[f] && y[f]) both++;
      apart.set(key, both <= TOGETHER * frame(1));
    }
    return apart.get(key)!;
  };
  return lines.map((l) => {
    if (!raw.has(l.who) || l.end <= window.from || l.start >= window.to) return l;
    const [a, b] = [frame(l.start), Math.max(frame(l.start) + 1, frame(l.end))];
    const least = ON_STAGE * (b - a);
    if (seen(l.who, a, b) >= least) return l;
    let best: string | undefined;
    let most = least;
    for (const n of others) {
      const s = seen(n, a, b);
      if (s >= most && s > 0 && never(l.who, n)) [best, most] = [n, s];
    }
    return best ? { ...l, who: best } : l;
  });
}

/** Who talks in a film, as lines: the spans of its linked speakers (`talk`), else each key of its `cam` running to the next. */
export function linesOf(film: FilmData, window: { from: number; to: number }): Line[] {
  if (film.talk) return film.talk.filter((s) => s.label).map((s) => ({ start: s.start, end: s.end, who: s.label! }));
  const keys = camKeys(film.parameters.cam).sort((a, b) => a.at - b.at);
  return keys.flatMap((k, i) => [...new Set(k.who)].map((who) => ({ start: k.at, end: keys[i + 1]?.at ?? Math.max(window.to, k.at), who })));
}

const kindOf = (people: string[]): ShotKind => (people.length <= 1 ? "single" : people.length === 2 ? "two-shot" : "wide");

/**
 * The shot list over `window` (seconds of the picture's recording), from the lines said (`who` a person of `boxes`, the people on
 * stage there and where each stands) and the reactions heard. Pure. None when nobody on stage says anything there.
 */
export function planShots(said: Line[], boxes: Map<string, Box>, window: { from: number; to: number }, reactions: { start: number; end: number }[] = [], opts: PlanOptions = {}, cut?: CutBy): Shot[] {
  const turn = opts.turn ?? TURN;
  const after = opts.after ?? AFTER;
  const least = opts.least ?? LEAST;
  const run = opts.hold ?? RUN;
  const onStage = [...boxes.keys()].sort();
  const inWindow = (l: Line) => l.end > window.from + 1e-9 && l.start < window.to - 1e-9 && l.end > l.start;
  // A person's lines close together are one line.
  const lines: Line[] = [];
  for (const l of said.filter((x) => boxes.has(x.who) && inWindow(x)).sort((a, b) => a.start - b.start)) {
    const mine = lines.findLast((x) => x.who === l.who);
    if (mine && l.start - mine.end < MERGE) mine.end = Math.max(mine.end, l.end);
    else lines.push({ ...l });
  }
  lines.sort((a, b) => a.start - b.start);
  if (lines.length === 0) {
    // Someone talks whom the people track doesn't show: everyone on stage.
    return said.some(inWindow) && onStage.length ? [{ start: r3(window.from), end: r3(window.to), kind: kindOf(onStage), people: onStage, why: "away" }] : [];
  }
  const lasts = (l: Line) => l.end - l.start;
  const over = lines.map((l) => lines.some((o) => o.who !== l.who && lasts(o) > lasts(l) && Math.min(o.end, l.end) - Math.max(o.start, l.start) >= OVER));
  // Quick runs: lines back to back (each within `after` of the last), none over another's, all under `hold`, of two or more people.
  const runs: number[][] = [];
  let open: number[] = [];
  lines.forEach((l, i) => {
    const quick = !over[i] && lasts(l) < run;
    const last = open.at(-1);
    if (quick && last !== undefined && l.start - lines[last]!.end <= after) open.push(i);
    else {
      if (open.length) runs.push(open);
      open = quick ? [i] : [];
    }
  });
  if (open.length) runs.push(open);
  const exchanges = runs.filter((r) => new Set(r.map((i) => lines[i]!.who)).size > 1);
  const inRun = new Set(exchanges.flat());
  // Who is in shot when no line asks for more: whoever took the last turn (the first turn's, before it).
  const takes = lines.map((l, i) => lasts(l) >= turn && !over[i] && !inRun.has(i));
  const first = lines.find((_, i) => takes[i]) ?? lines[0]!;
  const anchor = (t: number) => (lines.findLast((l, i) => takes[i] && l.start <= t + 1e-9) ?? first).who;
  // A hold runs `after` past a line, and on through a reaction under way then.
  const heard = [...reactions].sort((a, b) => a.start - b.start);
  const until = (end: number) => {
    let h = end + after;
    for (const r of heard) if (r.start <= h && r.end > h && r.end > end) h = Math.min(r.end, end + after + REACTION_MOST);
    return h;
  };
  const holds: { start: number; end: number; people: string[]; why: string }[] = [];
  /** Where someone not among `people` next starts a line after `t`: a hold gives way there, so the pan to them lands before they speak (445). */
  const nextOther = (t: number, people: string[]) => lines.find((o) => o.start > t + 1e-9 && !people.includes(o.who))?.start ?? Infinity;
  /** A reply shot that short or shorter than `least`, cut short by the next speaker: kept, not given to a neighbour. */
  const short = new Set<string>();
  lines.forEach((l, i) => {
    if (takes[i] || inRun.has(i)) return;
    const a = anchor(l.start);
    if (a === l.who) return;
    // Two voices at once: both in shot.
    const both = lines.some((o, j) => j !== i && o.who !== l.who && overlap(o, l) >= OVER);
    // A short line of its own (445): a single on whoever says it, held `after` past it (so `least` at least), given way to the next speaker's line.
    const end = Math.min(until(l.end), nextOther(l.start, [l.who]));
    if (!both && l.end - (l.first ?? l.start) >= VOICED && end - l.start >= REPLY_LEAST) {
      holds.push({ start: l.start, end, people: [l.who], why: "reply" });
      if (end - l.start < least) short.add(`${r3(l.start)}`);
    } else holds.push({ start: l.start, end: Math.min(until(l.end), nextOther(l.start, [l.who, a])), people: [l.who, a], why: both ? "overlap" : "reply" });
  });
  for (const r of exchanges) {
    holds.push({ start: lines[r[0]!]!.start, end: until(Math.max(...r.map((i) => lines[i]!.end))), people: [...new Set(r.map((i) => lines[i]!.who))], why: "exchange" });
  }
  // Cut over the shot by `cut` when it is given (446), else by the person's one box over the stretch.
  const atEdge = (name: string, a: number, b: number) => {
    if (cut) return cut(name, a, b);
    const x = boxes.get(name)!;
    return x.x <= EDGE || x.y <= EDGE || x.x + x.w >= 1 - EDGE;
  };
  // The stretch opens on lines nobody on stage says, with no shot before them (519): the whole picture until the first line on
  // stage starts, when that leaves room for the pan in. Framing the next speaker there frames where they will stand, which the
  // picture may not show yet (a camera still turning to them).
  const opening = lines[0]!.start;
  const room = opening - window.from >= REPLY_LEAST && said.some((x) => !boxes.has(x.who) && inWindow(x) && x.start < opening - 1e-9);
  if (room) short.add(`${r3(window.from)}`);
  // Lines from off stage after that (543): a run of them, `MERGE` apart at most with no line on stage between or over them, is the whole
  // picture when it lasts `OFF_LEAST` s, held like a reply (`after` past it, through a reaction) and giving way to the next line on stage;
  // then the shot is as it would be. ponytail: only who-said's `off`, so a person on stage the people track lost there still holds the shot (433).
  const offs: { start: number; end: number }[] = [];
  for (const l of said.filter((x) => x.who === OFF && inWindow(x) && x.start >= opening - 1e-9).sort((a, b) => a.start - b.start)) {
    const last = offs.at(-1);
    if (last && l.start - last.end < MERGE && !lines.some((o) => o.start < l.start && o.end > last.end)) last.end = Math.max(last.end, Math.min(l.end, window.to));
    else offs.push({ start: l.start, end: Math.min(l.end, window.to) });
  }
  const wides = offs
    .filter((o) => o.end - o.start >= OFF_LEAST - 1e-9 && !lines.some((l) => overlap(l, o) >= OVER))
    .map((o) => ({ start: o.start, end: Math.min(until(o.end), lines.find((l) => l.start > o.start)?.start ?? Infinity, window.to) }));
  for (const o of wides) short.add(`${r3(o.start)}`);
  const marks = [window.from, window.to, ...(room ? [opening] : []), ...wides.flatMap((o) => [o.start, o.end]), ...holds.flatMap((h) => [h.start, h.end]), ...lines.filter((_, i) => takes[i]).map((l) => l.start)];
  const cuts = [...new Set(marks.filter((t) => t >= window.from && t <= window.to))].sort((a, b) => a - b);
  let shots: Shot[] = [];
  const same = (a: string[], b: string[]) => a.join("+") === b.join("+");
  const add = (s: Shot) => {
    const last = shots.at(-1);
    if (last && same(last.people, s.people)) last.end = s.end;
    else shots.push(s);
  };
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [a, b] = [cuts[i]!, cuts[i + 1]!];
    if (b - a < 1e-6) continue;
    const mid = (a + b) / 2;
    if (room && mid < opening) {
      add({ start: a, end: b, kind: "wide", people: [], why: "room" });
      continue;
    }
    if (wides.some((o) => o.start <= mid && mid < o.end)) {
      add({ start: a, end: b, kind: "wide", people: [], why: "off" });
      continue;
    }
    const on = holds.filter((h) => h.start <= mid && mid < h.end);
    let people = on.length ? [...new Set(on.flatMap((h) => h.people))] : [anchor(mid)];
    let why = on.length ? on.at(-1)!.why : "turn";
    // Someone cut by the picture's edge: everyone whole.
    if (people.some((p) => atEdge(p, a, b)) && onStage.length > people.length) [people, why] = [onStage, "edge"];
    people.sort();
    add({ start: a, end: b, kind: kindOf(people), people, why });
  }
  // No shot shorter than `least`: the shortest goes to a neighbour that already shows its people, else the one before (the first to the next).
  for (;;) {
    let i = -1;
    shots.forEach((s, j) => {
      if (s.end - s.start < least - 1e-9 && !short.has(`${r3(s.start)}`) && (i < 0 || s.end - s.start < shots[i]!.end - shots[i]!.start)) i = j;
    });
    if (i < 0 || shots.length < 2) break;
    const s = shots[i]!;
    const shows = (o: Shot | undefined) => !!o && s.people.every((p) => o.people.includes(p));
    const prev = shots[i - 1];
    const next = shots[i + 1];
    const into = shows(prev) ? prev! : shows(next) ? next! : (prev ?? next)!;
    if (into === prev) prev.end = s.end;
    else next!.start = s.start;
    const rest = shots.filter((_, j) => j !== i);
    shots = [];
    for (const o of rest) add(o);
  }
  return shots.map((s) => ({ ...s, start: r3(s.start), end: r3(s.end) }));
}

/** A stretch the picture's speaking track says someone talks (two-new-shows 442), in seconds of the picture's recording. */
export interface Speaking {
  start: number;
  end: number;
  who: string;
  /** How far their score leads the next best person there; unsaid with nobody else there. */
  lead?: number;
  /** The share of its frames their face was found in (the rest were placed where it sits in their box). */
  seen?: number;
}

/** A voice's speaker linked to a person by what the picture saw: who, and the share of the speaking seen in its lines that is theirs. */
export interface AutoLink {
  person: string;
  confidence: number;
}

/** A voice is linked to the person seen speaking in its lines at least this many seconds. */
const LINK_LEAST = 0.5;
/** The picture is sure of a stretch whose person leads everyone else there by this much (Light-ASD's logit), their face found in half its frames, this long. */
const SURE_LEAD = 0.5;
const SURE_SEEN = 0.5;
const SURE_LEAST = 0.5;

const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

/**
 * Each voice speaker (`lines` labelled by the voice's own speakers, in the picture's seconds) linked to the person whose speaking
 * overlaps its lines most, at least `LINK_LEAST` seconds; `confidence` is that person's share of all the speaking seen in them.
 */
export function speakingLinks(lines: { start: number; end: number; label: string }[], speaking: Speaking[]): Record<string, AutoLink> {
  const seconds = new Map<string, Map<string, number>>();
  for (const l of lines) {
    const mine = seconds.get(l.label) ?? new Map<string, number>();
    seconds.set(l.label, mine);
    for (const s of speaking) {
      const o = overlap(l, s);
      if (o > 0) mine.set(s.who, (mine.get(s.who) ?? 0) + o);
    }
  }
  const out: Record<string, AutoLink> = {};
  for (const [label, by] of [...seconds].sort(([a], [b]) => a.localeCompare(b))) {
    const [best] = [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (!best || best[1] < LINK_LEAST) continue;
    const all = [...by.values()].reduce((a, b) => a + b, 0);
    out[label] = { person: best[0], confidence: Math.round((best[1] / all) * 100) / 100 };
  }
  return out;
}

/**
 * The lines with what the picture is sure of laid over them: a line someone else is surely seen saying most of is theirs, and
 * where someone is surely seen speaking inside another's line, `SURE_LEAST` or longer, that stretch is a line of theirs too (a
 * short comment the voice heard as the main talker's). Sure: leading everyone else there by `SURE_LEAD`, the face found.
 */
export function sureLines(lines: Line[], speaking: Speaking[]): Line[] {
  const sure = speaking.filter((s) => (s.lead ?? 0) >= SURE_LEAD && (s.seen ?? 1) >= SURE_SEEN && s.end - s.start >= SURE_LEAST);
  const out = lines.map((l) => {
    const by = new Map<string, number>();
    for (const s of sure) if (s.who !== l.who) by.set(s.who, (by.get(s.who) ?? 0) + overlap(l, s));
    const [other] = [...by].sort((a, b) => b[1] - a[1]);
    return other && other[1] >= (l.end - l.start) / 2 ? { ...l, who: other[0] } : l;
  });
  for (const s of sure) {
    // A stretch mostly inside their own lines, or starting in or right after one, is them going on (the scores lag a turn's end),
    // not a comment the voice missed.
    const own = out.filter((x) => x.who === s.who);
    if (own.reduce((n, x) => n + overlap(x, s), 0) >= (s.end - s.start) / 2 || own.some((x) => x.start <= s.start + MERGE && x.end >= s.start - MERGE)) continue;
    for (const l of out.filter((x) => x.who !== s.who && overlap(x, s) >= SURE_LEAST)) out.push({ start: Math.max(l.start, s.start), end: Math.min(l.end, s.end), who: s.who });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** A curve's reactions over `from`..`to` of its own seconds: where any channel but speech and music is at `REACTION` or over. */
function reactionsOf(head: { labels: string[]; hop: number; start: number; frames: number }, bytes: Uint8Array, from: number, to: number): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const channels = head.labels.map((l, c) => [l, c] as const).filter(([l]) => !NOT_REACTIONS.has(l)).map(([, c]) => c);
  const a = Math.max(0, Math.floor((from - head.start) / head.hop));
  const b = Math.min(head.frames, Math.ceil((to - head.start) / head.hop) + 1);
  for (let f = a; f < b; f++) {
    if (!channels.some((c) => (bytes[c * head.frames + f] ?? 0) / 255 >= REACTION)) continue;
    const t = head.start + f * head.hop;
    const last = out.at(-1);
    if (last && t - head.hop / 2 <= last.end + 1e-6) last.end = t + head.hop / 2;
    else out.push({ start: t - head.hop / 2, end: t + head.hop / 2 });
  }
  return out;
}

export type Scene = ReturnType<typeof placedLeaves>[number];

/** A recording's tracks with the owner's edits laid over them; null for one nothing has prepped. */
export async function tracksOf(io: CompositionFolders, rec: string) {
  const loaded = await loadTracks(path.join(io.refRoots.library(), rec.split("/")[0]!, META), rec, null);
  if (loaded.heads.length === 0) return null;
  return readTracks(loaded, await readEdits(io.store, rec).catch(() => emptyEdits(rec)));
}

/**
 * A voice recording's tracks as `tracksOf` reads them, its words starting where each is really heard (445): the onsets, made
 * once from its sound and its speakers' turns and kept, laid over them. Without its sound, the words as they were.
 */
export async function heardOf(io: CompositionFolders, rec: string) {
  const read = await tracksOf(io, rec);
  const words = read?.tracks.find((t) => t.kind === "words");
  if (!read || words?.kind !== "words" || words.transcript.words.length === 0) return read;
  const speakers = read.tracks.find((t) => t.kind === "segments" && t.made?.capability === "speakers");
  const speech = speakers?.kind === "segments" ? speakers.segments.filter((s) => s.label !== "room") : undefined;
  const onsets = await onsetsOf(io, rec, words.transcript.words, speech).catch(() => null);
  if (!onsets) return read;
  words.transcript.words = withOnsets(words.transcript.words, onsets);
  const evaluated = read.set.tracks[words.id];
  if (evaluated?.kind === "words") evaluated.words = withOnsets(evaluated.words, onsets);
  return read;
}

/**
 * The voice of a scene: the composition's voice clip of another recording over it, else the scene's own recording; and a second
 * of the voice's recording as one of the picture's, through the composition.
 */
export function voiceOf(detail: CompositionDetail, scene: Scene): { recording: string; toPicture: (t: number) => number } {
  const rate = scene.rate > 0 ? scene.rate : 1;
  const voiceTracks = new Set(detail.audio.tracks.filter((t) => t.voice && !t.hidden).map((t) => t.n));
  const voice = detail.audio.clips.find((c) => c.recording && c.recording !== scene.recording && c.volume > 0 && voiceTracks.has(c.track) && c.start < scene.start + scene.seconds && c.start + c.duration > scene.start);
  const voiceRate = voice ? soundPlay(voice).rate : 1;
  return {
    recording: voice?.recording ?? scene.recording!,
    toPicture: (t: number) => (voice ? scene.head + ((t - (voice.fileFrom ?? 0) - voice.mediaStart) / voiceRate + voice.start - scene.start) * rate : t),
  };
}

/** The track the who-said step writes beside the voice's recording: one segment a word, labelled with the picture's person (443). */
export const WHO_SAID_TRACK = "who-said";
/**
 * A line from who-said starts this many seconds before its first word, a shot on its speaker with it: follow-speakers' pan to
 * them (444) is timed from it, to land just before they speak.
 */
export const LEAD = 0.2;

/**
 * The lines of who said each word (in seconds of the picture): a person's words with no one else's between and under `MERGE`
 * apart are one line, from `LEAD` before its first word to its last word's end; where two lines then meet, whoever talks more gives way.
 */
export function whoSaidLines(words: { start: number; end: number; who: string }[]): Line[] {
  const out: Line[] = [];
  let last: Line | undefined;
  let end = -Infinity;
  for (const w of [...words].sort((a, b) => a.start - b.start)) {
    if (last && last.who === w.who && w.start - end < MERGE) {
      end = Math.max(end, w.end);
      last.end = end;
      continue;
    }
    last = { start: r3(Math.max(0, w.start - LEAD)), end: w.end, who: w.who, first: w.start };
    end = w.end;
    out.push(last);
  }
  // Where a lead reaches into the line before, whoever talks more over the words gives way, so the one who talks less (a
  // partner's comments) is seen from before their first word through their last, and the two don't read as talking over each other.
  const talk = new Map<string, number>();
  for (const l of out) talk.set(l.who, (talk.get(l.who) ?? 0) + l.end - l.start);
  for (let i = 1; i < out.length; i++) {
    const [a, b] = [out[i - 1]!, out[i]!];
    if (a.end <= b.start) continue;
    if (talk.get(a.who)! >= talk.get(b.who)!) a.end = Math.max(a.start, b.start);
    else b.start = a.end;
  }
  return out.map((l) => ({ ...l, start: r3(l.start), end: r3(l.end), first: r3(l.first!) }));
}

/**
 * What a scene's plan reads, in seconds of its recording: the lines (who said each word, when the who-said step ran for this
 * picture and no links are given; else the voice's speakers by `links`, the voice being the
 * composition's voice clip over the scene, else the scene's own recording; without links, by who the picture's speaking track
 * sees talking in their lines (`auto`, with what it is sure of laid over: `sureLines`), else the film's own linked speakers),
 * each kept where the words say something was said in it, and the reactions the voice's audio events heard.
 */
export async function soundOf(
  io: CompositionFolders,
  detail: CompositionDetail,
  scene: Scene,
  film: FilmData,
  links?: Record<string, string>,
): Promise<{ lines: Line[]; reactions: { start: number; end: number }[]; auto?: Record<string, AutoLink>; whoSaid?: boolean }> {
  const rate = scene.rate > 0 ? scene.rate : 1;
  const { recording, toPicture } = voiceOf(detail, scene);
  const heard = await heardOf(io, recording).catch(() => null);
  let lines = linesOf(film, { from: scene.head, to: scene.head + scene.seconds * rate });
  // Who said each word (443), made for this picture: its lines are the lines, unless links are given.
  const said = heard?.tracks.find((t) => t.id === WHO_SAID_TRACK && t.kind === "segments" && t.made?.params?.picture === scene.recording);
  if (!links && said?.kind === "segments" && said.segments.length) {
    // Each word when it is heard (445), as the words now say, unless the owner moved its edges on the track.
    const words = heard!.tracks.find((t) => t.kind === "words");
    const byId = new Map(words?.kind === "words" ? words.transcript.words.map((w) => [w.id, w] as const) : []);
    lines = whoSaidLines(
      said.segments.map((s) => {
        const w = s.edited?.includes("edges") ? undefined : byId.get(String(s.attrs?.word));
        return { start: toPicture(w?.start ?? s.start), end: toPicture(w?.end ?? s.end), who: s.label };
      }),
    );
    return { lines, reactions: reactionsIn(heard!, toPicture), whoSaid: true };
  }
  const speakers = heard?.tracks.find((t) => t.kind === "segments" && t.made?.capability === "speakers");
  const voiced = speakers?.kind === "segments" ? speakers.segments.filter((s) => s.label !== "room").map((s) => ({ start: toPicture(s.start), end: toPicture(s.end), label: s.label })) : [];
  // Who the picture sees speaking (442): without links given, each voice is linked to them, and what they are sure of is laid over.
  let auto: Record<string, AutoLink> | undefined;
  if (!links && voiced.length) {
    const seen = await tracksOf(io, scene.recording!).catch(() => null);
    const track = seen?.tracks.find((t) => t.kind === "segments" && t.made?.capability === "speaking");
    if (track?.kind === "segments") {
      const speaking: Speaking[] = track.segments.map((s) => ({
        start: s.start,
        end: s.end,
        who: s.label,
        ...(typeof s.attrs?.lead === "number" ? { lead: s.attrs.lead } : {}),
        ...(typeof s.attrs?.seen === "number" ? { seen: s.attrs.seen } : {}),
      }));
      auto = speakingLinks(voiced, speaking);
      lines = sureLines(voiced.filter((s) => auto![s.label]).map((s) => ({ start: s.start, end: s.end, who: auto![s.label]!.person })), speaking);
    }
  }
  if ((links || auto) && heard) {
    if (links) lines = voiced.filter((s) => links[s.label] !== undefined).map((s) => ({ start: s.start, end: s.end, who: links[s.label]! }));
    // Only lines something was said in: a cough or a chair is no line.
    const words = heard.tracks.find((t) => t.kind === "words");
    if (words?.kind === "words" && words.transcript.words.length) {
      const said = words.transcript.words.map((w) => [toPicture(w.start), toPicture(w.end)] as const).sort((a, b) => a[0] - b[0]);
      lines = lines.filter((l) => said.some(([a, b]) => b > l.start && a < l.end));
    }
  }
  return { lines, reactions: heard ? reactionsIn(heard, toPicture) : [], ...(auto ? { auto } : {}) };
}

/** The reactions a recording's audio events heard, in the picture's seconds. */
function reactionsIn(heard: NonNullable<Awaited<ReturnType<typeof tracksOf>>>, toPicture: (t: number) => number): { start: number; end: number }[] {
  const curve = heard.tracks.find((t) => t.kind === "curve" && t.made?.capability === "audio-events");
  const bytes = curve ? heard.set.tracks[curve.id] : undefined;
  return curve?.kind === "curve" && bytes?.kind === "curve"
    ? reactionsOf(curve as unknown as { labels: string[]; hop: number; start: number; frames: number }, bytes.bytes, 0, Infinity).map((r) => ({ start: toPicture(r.start), end: toPicture(r.end) }))
    : [];
}

/** A recording's stored plan: its shots (the owner's edits laid over) and what made it; null when it has none. */
export async function storedPlan(io: CompositionFolders, rec: string): Promise<{ shots: Shot[]; links?: Record<string, string> } | null> {
  const read = await tracksOf(io, rec).catch(() => null);
  const track = read?.tracks.find((t) => t.id === SHOTS_TRACK);
  if (track?.kind !== "segments") return null;
  const links = track.made?.params?.links;
  return {
    shots: track.segments.map((s) => ({ start: s.start, end: s.end, kind: s.label as ShotKind, people: s.tags ?? [], why: s.title ?? "plan" })),
    ...(links && typeof links === "object" ? { links: links as Record<string, string> } : {}),
  };
}

/** The shots of a plan over `window`, cut to it; null unless they cover all of it. */
export function shotsIn(shots: Shot[], window: { from: number; to: number }): Shot[] | null {
  const inside = shots
    .filter((s) => s.end > window.from + 1e-6 && s.start < window.to - 1e-6 && (s.people.length > 0 || s.kind === "wide"))
    .sort((a, b) => a.start - b.start)
    .map((s) => ({ ...s, start: Math.max(s.start, window.from), end: Math.min(s.end, window.to) }));
  if (inside.length === 0 || inside[0]!.start > window.from + 0.05 || inside.at(-1)!.end < window.to - 0.05) return null;
  // A gap between two shots is the shot before's.
  return inside.map((s, i) => ({ ...s, end: inside[i + 1]?.start ?? s.end }));
}

/** What made a track a composition step writes: its id, labels and the step. */
export interface Writer {
  id: string;
  labels: string[];
  module: string;
  implementation: string;
  version: string;
}

/**
 * Writes `segments` as the track `writer.id` of `rec` over `window` (seconds of it): its segments outside the window stay, those
 * inside are replaced, and its head says what made it. ponytail: not under the prep runner's lock.
 */
export async function writeSegments(io: CompositionFolders, rec: string, writer: Writer, window: { from: number; to: number }, segments: Segment[], params: Record<string, unknown>): Promise<void> {
  const meta = path.join(io.refRoots.library(), rec.split("/")[0]!, META);
  const file = rec.slice(rec.indexOf("/") + 1);
  const atomic = async (to: string, value: unknown) => {
    const text = JSON.stringify(value, null, 1);
    await writeFile(`${to}.tmp`, text);
    await replaceFile(`${to}.tmp`, to);
    return text;
  };
  const bodyFile = `${file}.${writer.id}.json`;
  const old = await readFile(path.join(meta, bodyFile), "utf8").then((t) => JSON.parse(t) as Segment[], () => [] as Segment[]);
  const kept = (Array.isArray(old) ? old : []).filter((s) => s.end <= window.from + 1e-6 || s.start >= window.to - 1e-6);
  const text = await atomic(path.join(meta, bodyFile), [...kept, ...segments].sort((a, b) => a.start - b.start));
  const indexFile = path.join(meta, `${file}.tracks.json`);
  const index = await readFile(indexFile, "utf8").then((t) => JSON.parse(t) as TrackIndex, () => ({ recording: rec, seconds: 0, tracks: [] }) as TrackIndex);
  const head: TrackHead = {
    id: writer.id,
    kind: "segments",
    recording: rec,
    file: bodyFile,
    labels: writer.labels,
    made: { capability: writer.id, module: writer.module, implementation: writer.implementation, version: writer.version, params, inputs: [], hash: createHash("sha256").update(text).digest("hex"), madeAt: new Date().toISOString() },
  };
  index.tracks = [...index.tracks.filter((t) => t.id !== writer.id), head];
  await atomic(indexFile, index);
}

/** The track a picture's faces are (446), beside its people: each person's face box where the who-said step found it. */
export const FACES_TRACK = "faces";

/**
 * Writes `rows` (frames of `rec`, each `{ frame, regions: { person: [x, y, w, h] } }` in its pixels) as the regions track `writer.id`
 * of `rec` over `window` (seconds): its rows outside the window stay, those inside are replaced, and its head says what made it.
 */
export async function writeRegions(io: CompositionFolders, rec: string, writer: Writer & { fps: number; sampleFps: number; width: number; height: number }, window: { from: number; to: number }, rows: { frame: number; regions: Record<string, number[]> }[], params: Record<string, unknown>): Promise<void> {
  const meta = path.join(io.refRoots.library(), rec.split("/")[0]!, META);
  const file = rec.slice(rec.indexOf("/") + 1);
  const atomic = async (to: string, value: unknown, indent?: number) => {
    const text = JSON.stringify(value, null, indent);
    await writeFile(`${to}.tmp`, text);
    await replaceFile(`${to}.tmp`, to);
    return text;
  };
  const bodyFile = `${file}.${writer.id}.json`;
  const old = await readFile(path.join(meta, bodyFile), "utf8").then((t) => JSON.parse(t) as { rows?: typeof rows }, () => null);
  const [a, b] = [window.from * writer.fps, window.to * writer.fps];
  const kept = (Array.isArray(old?.rows) ? old.rows : []).filter((r) => r.frame < a - 1e-6 || r.frame > b + 1e-6);
  const body = { fps: writer.fps, width: writer.width, height: writer.height, parameters: { sampleFps: writer.sampleFps }, rows: [...kept, ...rows].sort((x, y) => x.frame - y.frame) };
  const text = await atomic(path.join(meta, bodyFile), body);
  const indexFile = path.join(meta, `${file}.tracks.json`);
  const index = await readFile(indexFile, "utf8").then((t) => JSON.parse(t) as TrackIndex, () => ({ recording: rec, seconds: 0, tracks: [] }) as TrackIndex);
  const labels = [...new Set(body.rows.flatMap((r) => Object.keys(r.regions ?? {})))].sort();
  const head = {
    id: writer.id,
    kind: "regions",
    recording: rec,
    file: bodyFile,
    labels,
    fps: writer.fps,
    sampleFps: writer.sampleFps,
    made: { capability: writer.id, module: writer.module, implementation: writer.implementation, version: writer.version, params, inputs: [], hash: createHash("sha256").update(text).digest("hex"), madeAt: new Date().toISOString() },
  } as TrackHead;
  index.tracks = [...index.tracks.filter((t) => t.id !== writer.id), head];
  await atomic(indexFile, index, 1);
}

/** Writes `shots` as the plan of `rec` over `window`. */
function writePlan(io: CompositionFolders, rec: string, window: { from: number; to: number }, shots: Shot[], params: Record<string, unknown>): Promise<void> {
  const made = shots.map((s): Segment => ({ id: `${SHOTS_TRACK}-${Math.round(s.start * 1000)}`, label: s.kind, start: r3(s.start), end: r3(s.end), title: s.why, tags: s.people }));
  return writeSegments(io, rec, { id: SHOTS_TRACK, labels: ["single", "two-shot", "wide"], module: "plan-shots", implementation: "HomeStudio plan-shots", version: PLAN_VERSION }, window, made, params);
}

/** What `planShotsIn` answers: each scene's shots, in seconds of the composition. */
export interface PlanAnswer {
  shots: (Shot & { slot: string })[];
}

/**
 * Plans the shots of every scene of a recording that plays in `from`..`to` (seconds of the composition; all of it when unsaid) and
 * writes each as its recording's `shots` track there. Refused (409) where nobody on stage says anything. With `span.id`, the cut the
 * stretch is, what another cut the owner approved plays of it keeps its shots (785).
 */
export function planShotsIn(io: CompositionFolders, name: string, { id, ...asked }: { from?: number; to?: number; id?: string } = {}, opts: PlanOptions = {}): Promise<PlanAnswer> {
  const plan = async (span: { from?: number; to?: number }): Promise<PlanAnswer> => {
    const detail = await io.read(name);
    const end = detail.seconds ?? Infinity;
    const from = Math.max(0, span.from ?? 0);
    const to = Math.min(end, span.to ?? end);
    if (!(to > from)) throw new CompositionError(400, "from must come before to, inside the composition.");
    const film = filmData(io);
    const out: PlanAnswer["shots"] = [];
    for (const scene of placedLeaves(detail.shotsInOrder)) {
      if (!scene.recording) continue;
      const a = Math.max(from, scene.start);
      const b = Math.min(to, scene.start + scene.seconds);
      if (!(b > a)) continue;
      const data = await film({ kind: "recording", recording: scene.recording });
      if (!data) continue;
      const rate = scene.rate > 0 ? scene.rate : 1;
      const window = { from: scene.head + (a - scene.start) * rate, to: scene.head + (b - scene.start) * rate };
      const { raw, frame } = stageOf(data);
      const { lines, reactions, auto, whoSaid } = await soundOf(io, detail, scene, data, opts.links);
      const shots = planShots(refound(lines, raw, frame, window), boxesOf(raw, frame(window.from), frame(window.to)), window, reactions, opts, cutBy(raw, frame));
      if (shots.length === 0) continue;
      // The links the picture made are kept as `auto`, not `links`: a later plan makes them again and lays the sure lines over.
      await writePlan(io, scene.recording, window, shots, { ...opts, ...(auto ? { auto } : {}), ...(whoSaid ? { from: WHO_SAID_TRACK } : {}) });
      for (const s of shots) out.push({ ...s, slot: scene.slot, start: r3(scene.start + (s.start - scene.head) / rate), end: r3(scene.start + (s.end - scene.head) / rate) });
    }
    if (out.length === 0) throw new CompositionError(409, `Nobody to follow in "${name}" there: nobody on stage says anything in ${r3(from)}–${r3(to)} s. Prep the recording's people and speakers first.`);
    return { shots: out };
  };
  return io.one(name, async () => {
    if (!id) return plan(asked);
    const span = { from: asked.from ?? 0, to: asked.to ?? (await io.read(name)).seconds ?? Infinity };
    return { shots: (await onUnkept(io, name, id, span, plan)).flatMap((p) => p.shots) };
  });
}
