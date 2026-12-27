import type { AddedRecording, AddRecordings, AnchorState, AudioClip, CompositionDetail, CompositionShot, CueElement, CueElementRef, ElementTimes, LiftClips, LowerClips, MoveAbove, PasteItems, RangeCut, Recording, RecordingSpan, RemoveItems, SceneSplit, SoundSplit } from "./api";
import { clipRow, type RowName } from "./rows";
import { type Above, closeAbove, findScene, headAbove, isHolding, keepAbove, leafUnder, leavesOf, liftedStarts, overAt, raiseAbove, ROWS, ROWS_FULL, rowTaken, type SceneSpan, slotsOf, spansOf, spansWithAbove, splitsAbove, sumUp, trackWithRoom, withoutEmpty } from "./scenes";
import { soundPlay } from "./sound";

/**
 * The rules of editing by hand, once (editor-by-hand 819): what a move, a trim, a cut and the rest do to a timeline. The
 * studio shows an edit by them the moment it is made; the engine makes it in the files and answers. Where the two differ
 * the engine is right, and the rule here is the one to mend: `packages/engine/test/hand-edits-agree.test.ts` makes every
 * edit both ways. Pure: no files, no page.
 *
 * - `timelineOf` reads a timeline from the engine's answer, `applyEdit` gives the one an edit leaves.
 * - `commentsAfter` keeps comments, which are timed on the timeline, on the moment they were pinned to.
 * - Clips play end to end, so the main row closes its gaps. Texts are timed in their clip's seconds, so they go with it.
 * - A text that runs over a cut is a piece on each side (`pieceOf`) and stays one text as long as they touch: an edit names
 *   any of them. Pulled apart, they are texts of their own (`tornTexts`).
 * - A clip in a row above starts over a clip of the main row and goes with it (`keepAbove`). It is edited by itself: a trim
 *   of its start keeps its end where it is. Two never overlap in one row: the later one, or the one put down there, goes up
 *   to the next row with room (`raiseAbove`), and an edit that leaves one with none is refused.
 * - An edit the engine refuses gives back the very timeline it was given.
 * - Times are the timeline's seconds, except a clip's `head`, `footageSeconds` and a sound's `from`, `holds` and
 *   `footageSeconds`: those are seconds of the recording (or the file) it plays. One second at `rate` plays `rate` of them.
 */

// ---- a timeline ---------------------------------------------------------------------------------------------------

export interface Timeline {
  /** The main row, in order. A clip that holds clips (`scenes`) is a block, as a split made one before ticket 823. */
  clips: TimelineClip[];
  /** The clips in the rows above, by row, then by start; absent when there are none. */
  above?: TimelineAbove[];
  sounds: TimelineSound[];
  /** The sound tracks: a `voice` one is what a clip pinned to a word is as long as. */
  tracks: { n: number; voice: boolean; locked?: boolean }[];
  /** The rows locked; absent when none is. */
  locked?: RowName[];
  /** True for a brought-in project: its clips keep their order, and only their ends, texts and sounds are edited here. */
  broughtIn?: boolean;
}

export interface TimelineClip {
  slot: string;
  /** Seconds of the timeline, inside a block too. */
  start: number;
  seconds: number;
  /** Where it begins in its footage. */
  head: number;
  rate: number;
  /** How long its footage is; absent when unknown. */
  footageSeconds?: number;
  /** Its footage's frames a second, when not 30. */
  fps?: number;
  /** The library recording it plays. */
  recording?: string;
  /** The footage it plays, whatever it is: two clips of the same are pieces of one, where a moment is looked for. */
  plays?: string;
  /** It plays no footage of its own: nothing to split, speed up or trim the start of. */
  noFootage?: boolean;
  /** Where a copy of it can go: into any composition when it plays a recording alone, nowhere when it can play only once. Absent: into its own. */
  copies?: "anywhere" | "nowhere";
  /** What its start is held to; dropped by an edit of it when that is a word of its own sound. */
  pin?: Pin;
  /** Its texts and the marks drawn as cues. */
  texts: TimelineText[];
  scenes?: TimelineClip[];
}

/** A clip in a row above: a recording's. It may play past the clip it starts over, and leaves gaps in its row. */
export type TimelineAbove = TimelineClip & Above;

/** A text (any cue element) on a clip, in the clip's seconds. */
export interface TimelineText {
  id: string;
  start: number;
  duration: number;
  /** Where it would start, before its clip does: a trim of the clip's start cut into it. */
  trimmedFrom?: number;
  /** Not shown: `trimmed` when a trim of its clip did it, else by hand. */
  hidden?: string;
  /** A camera move, which lasts until the next one. */
  camera?: boolean;
  /** The text it is a piece of, when a cut runs through it: every piece says the same. */
  pieceOf?: string;
  pin?: Pin;
  pinEnd?: Pin;
}

/** What a start or an end is held to: a word of a sound (`clip` names the sound), or a moment of a clip's footage (`<slot>/…`). */
export interface Pin {
  ref: string;
  clip?: string;
  moment?: string;
  edge: "start" | "end";
  frames: number;
  /** When the word is said or the moment happens, in seconds of the recording; absent when it can't be found, and then it holds nothing. */
  heard?: { start: number; end: number };
}

export interface TimelineSound {
  id: string;
  track: number;
  start: number;
  duration: number;
  /** Where it begins in what it plays. */
  from: number;
  rate: number;
  /** The clip it goes with; null for none; undefined for an edit made before sounds were linked, until an edit of a clip looks for it. */
  clip: string | null | undefined;
  recording: string | null;
  file: string;
  /** The sound its words are named by: its own id, or the one it was cut from. */
  wordsOf: string;
  /** The stretch of what it plays that its file holds. */
  holds: { from: number; to: number };
  /** How long what it plays is: the whole recording, or as far as its file goes. Absent when unknown. */
  footageSeconds?: number;
  recordingGone?: boolean;
}

// ---- an edit ------------------------------------------------------------------------------------------------------

/** One edit by hand: one call to the engine, and one Undo. */
export type HandEdit =
  /** The clips of a level in a new order, every one named once: the main row's, or a block's (`within`). */
  | { do: "move"; order: string[]; within?: string }
  /** Where a clip starts in its footage; its end stays on the frame it was on. One above keeps its end on the timeline too. */
  | { do: "trimStart"; slot: string; head: number }
  /** How long a clip plays. */
  | { do: "trimEnd"; slot: string; seconds: number }
  | ({ do: "delete" } & RemoveItems)
  /** A clip in two at `at`, seconds of it. */
  | ({ do: "split"; slot: string } & SceneSplit)
  /** A sound in two at `at`, seconds of the timeline. */
  | ({ do: "splitSound"; id: string } & SoundSplit)
  | { do: "speed"; slot: string; rate: number }
  | ({ do: "lift" } & LiftClips)
  | ({ do: "lower" } & LowerClips)
  /** Clips of the rows above, together, to another moment or row. */
  | ({ do: "moveAbove" } & MoveAbove)
  | { do: "moveSound"; id: string; start: number; track?: number }
  /** `mediaStart` is in seconds of the sound's file, as the engine takes it (`from - holds.from`). */
  | { do: "trimSound"; id: string; start?: number; duration?: number; mediaStart?: number }
  | { do: "link"; id: string; clip: string }
  | { do: "unlink"; id: string }
  /** Texts moved or trimmed, each whole: `start` is the clip's second its first piece starts at, before 0 or past its end too, and the clip that plays then has it. */
  | { do: "textTimes"; edits: ElementTimes["edits"] }
  | ({ do: "cutRange" } & RangeCut)
  /** Copies put in; `source` is the timeline they come from, when that is another composition's (`from`). */
  | ({ do: "paste"; source?: Timeline } & PasteItems)
  /** Library recordings put in, every one named; `library` is what the library says of them, which the engine isn't sent. */
  | ({ do: "add"; recordings: NamedRecording[]; library: readonly LibraryFacts[] } & Omit<AddRecordings, "recordings">);

/** A recording to put in with the names of what it makes, as the page always sends it. */
type NamedRecording = AddedRecording & Required<Pick<AddedRecording, "as" | "sound">>;

/** What an add must know of a recording: how long it is, and whether it has a picture and sound. */
export type LibraryFacts = Pick<Recording, "path" | "kind" | "seconds" | "voice" | "missing" | "linked">;

/** Seconds rounded as the engine writes them. */
const r3 = (n: number) => Math.round(n * 1000) / 1000;
/** The frames a second the timeline is cut in. */
const FPS = 30;
const FRAME = 1 / FPS;
/** The shortest piece of a sound a cut leaves. */
const SLIVER = 0.01;
/** The longest a clip's sound may stop before its picture, and what the voice cut for a part of a recording keeps either side of it, so a trim or a word cut has a little to move into (ponytail: 2 s is a guess). */
const END_SLACK = 0.5;
const VOICE_MARGIN = 2;
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** What an edit throws when the engine would refuse it. */
class Refused extends Error {}
function refuse(why: string): never {
  throw new Refused(why);
}

// ---- the engine's answer as a timeline ----------------------------------------------------------------------------

export function timelineOf(detail: Pick<CompositionDetail, "shotsInOrder" | "above" | "audio" | "source" | "rows">): Timeline {
  const sounds = detail.audio.clips.map(soundFrom);
  const clipFrom = (s: CompositionShot, from: number): TimelineClip => {
    const start = from + s.start;
    const plays = s.shot ? `${s.producer}/${s.shot}` : s.recording;
    return {
      slot: s.slot,
      start,
      seconds: s.seconds,
      head: s.head,
      rate: s.rate || 1,
      ...(s.footageSeconds !== undefined ? { footageSeconds: s.footageSeconds } : {}),
      ...(s.fps !== undefined ? { fps: s.fps } : {}),
      ...(s.recording ? { recording: s.recording } : {}),
      ...(plays ? { plays } : {}),
      ...(s.noFootage ? { noFootage: true } : {}),
      ...(copiesOf(s, !!s.overlays?.length) ? { copies: copiesOf(s, !!s.overlays?.length) } : {}),
      ...(s.anchor ? { pin: pinFrom(s.anchor, sounds) } : {}),
      texts: s.elements.map((e) => textFrom(e, sounds)),
      ...(s.scenes ? { scenes: s.scenes.map((k) => clipFrom(k, start)) } : {}),
    };
  };
  return {
    clips: detail.shotsInOrder.map((s) => clipFrom(s, 0)),
    ...(detail.above?.length ? { above: detail.above.map((s) => ({ ...clipFrom(s, 0), row: s.row, over: s.over, at: s.at })) } : {}),
    sounds,
    tracks: detail.audio.tracks.map((t) => ({ n: t.n, voice: t.voice, ...(detail.rows?.locked?.includes(`a${t.n}`) ? { locked: true } : {}) })),
    ...(detail.rows?.locked ? { locked: detail.rows.locked } : {}),
    ...(detail.source ? { broughtIn: true } : {}),
  };
}

function soundFrom(c: AudioClip): TimelineSound {
  const base = c.fileFrom ?? 0;
  return {
    id: c.id,
    track: c.track,
    start: c.start,
    duration: c.duration,
    from: r3(base + c.mediaStart),
    rate: c.rate ?? 1,
    clip: c.unmatched ? undefined : (c.clip ?? null),
    recording: c.recording ?? null,
    file: c.file,
    wordsOf: c.wordsOf,
    holds: c.holds ?? { from: base, to: Infinity },
    ...(c.footageSeconds !== undefined ? { footageSeconds: c.footageSeconds } : {}),
    ...(c.recordingGone ? { recordingGone: true } : {}),
  };
}

/** A cue element as a text of a timeline; held to a word of `sounds`. */
export function textFrom(e: CueElement, sounds: readonly TimelineSound[] = []): TimelineText {
  const trimmedFrom = e.props["trimmed-from"];
  return {
    id: e.id,
    start: e.start,
    duration: e.duration,
    ...(trimmedFrom !== undefined ? { trimmedFrom: Number(trimmedFrom) } : {}),
    ...(e.props.hidden !== undefined ? { hidden: e.props.hidden } : {}),
    ...(e.kind === "zoom" && e.props.camera !== undefined ? { camera: true } : {}),
    ...(e.pieceOf !== undefined ? { pieceOf: e.pieceOf } : {}),
    ...(e.anchor ? { pin: pinFrom(e.anchor, sounds) } : {}),
    ...(e.anchorEnd ? { pinEnd: pinFrom(e.anchorEnd, sounds) } : {}),
  };
}

function pinFrom(a: AnchorState, sounds: readonly TimelineSound[]): Pin {
  const clip = a.moment ? undefined : a.word.slice(0, a.word.lastIndexOf(":"));
  // A word is timed in its sound's file; here in the recording's own seconds, which a voice cut again keeps.
  const base = clip === undefined ? 0 : (familyOf(sounds, clip)[0]?.holds.from ?? 0);
  return {
    ref: a.ref,
    ...(clip !== undefined ? { clip } : {}),
    ...(a.moment ? { moment: a.moment } : {}),
    edge: a.edge,
    frames: a.frames,
    ...(a.heard ? { heard: { start: a.heard.start + base, end: a.heard.end + base } } : {}),
  };
}

// ---- edits --------------------------------------------------------------------------------------------------------

/** The timeline an edit leaves, as the engine makes it; the same object when the engine would refuse it. */
export function applyEdit(timeline: Timeline, edit: HandEdit): Timeline {
  const next = structuredClone(timeline);
  try {
    change(next, edit);
    settle(next);
    raise(next, spansIn(timeline));
    if (!next.broughtIn) for (const { slot, id, pieceOf } of tornTexts(allLeaves(next))) pieceIs(textIn(next, { slot, id }), pieceOf);
  } catch (error) {
    if (error instanceof Refused) return timeline;
    throw error;
  }
  inOrder(next.sounds);
  if (next.above?.length) next.above.sort((a, b) => a.row - b.row || a.start - b.start);
  else delete next.above;
  return next;
}

/**
 * The locked row an edit would change, or null (editor-by-hand 842). Its own clips, texts and sounds are not edited, and
 * nothing is put on it; a clip above and a linked sound still go with their clip, and the texts with theirs.
 */
export function lockedBy(t: Timeline, edit: HandEdit): RowName | null {
  const locked = t.locked;
  if (!locked?.length) return null;
  const is = (row: RowName) => (locked.includes(row) ? row : null);
  const soundRow = (track: number | undefined) => (track === undefined ? null : is(`a${track}`));
  const soundAt = (id: string) => soundRow(t.sounds.find((s) => s.id === id)?.track);
  const aboveRow = (slots: readonly string[]) => (t.above ?? []).reduce<RowName | null>((found, c) => found ?? (slots.includes(c.slot) ? is(clipRow(c.row)) : null), null);

  // What the edit names.
  let named: RowName | null = null;
  if (edit.do === "textTimes" || (edit.do === "delete" && edit.texts?.length) || (edit.do === "paste" && edit.texts?.length)) named = is("text");
  if (edit.do === "delete") named ??= (edit.sounds ?? []).reduce<RowName | null>((found, id) => found ?? soundAt(id), null);
  if (edit.do === "moveSound") named ??= soundAt(edit.id) ?? soundRow(edit.track);
  if (edit.do === "trimSound" || edit.do === "splitSound" || edit.do === "link" || edit.do === "unlink") named ??= soundAt(edit.id);
  if (edit.do === "add") named ??= soundRow(edit.track);
  if (edit.do === "moveAbove" || edit.do === "lower") named ??= aboveRow(edit.slots);
  if (named) return named;

  // What it would leave of the rows.
  const now = applyEdit(t, edit);
  if (now === t) return null;
  const clips = (x: Timeline, row: RowName) => {
    const on = row === "main" ? leavesOf<TimelineClip>(x.clips).map((l) => l.scene) : (x.above ?? []).filter((c) => clipRow(c.row) === row).sort((a, b) => (a.slot < b.slot ? -1 : 1));
    return JSON.stringify(on.map((c) => [c.slot, c.seconds, c.head, c.rate]));
  };
  // A linked sound follows its clip; one of its own stays as it is, and no other comes onto the row.
  const own = (x: Timeline, track: number) => JSON.stringify(x.sounds.filter((s) => s.track === track && !s.clip).map((s) => [s.id, s.start, s.duration, s.from]).sort());
  return locked.find((row) => (row === "main" || row.startsWith("above") ? clips(t, row) !== clips(now, row) : row !== "text" && own(t, Number(row.slice(1))) !== own(now, Number(row.slice(1))))) ?? null;
}

/** The clips above that came to lie on another each a row up, then the sounds of them all on tracks with room. */
function raise(t: Timeline, was: ReadonlyMap<string, SceneSpan & { row?: number }>, dropped?: readonly string[]): void {
  if (!t.above?.length) return;
  const { rows, full } = raiseAbove(spansIn(t), was, dropped);
  if (full) refuse(ROWS_FULL);
  for (const c of t.above) c.row = rows.get(c.slot) ?? c.row;
  makeRoom(t, dropped ?? t.above.map((c) => c.slot));
}

function change(t: Timeline, edit: HandEdit): void {
  if (t.broughtIn && ["move", "trimStart", "split", "speed", "link", "lift", "lower", "moveAbove", "cutRange"].includes(edit.do)) refuse("a brought-in project's clips are its own");
  switch (edit.do) {
    case "move":
      return move(t, edit.order, edit.within);
    case "trimStart":
      return trimStart(t, edit.slot, edit.head);
    case "trimEnd":
      return trimEnd(t, edit.slot, edit.seconds);
    case "delete":
      return remove(t, edit);
    case "split":
      return split(t, edit.slot, edit);
    case "splitSound":
      return splitSound(t, edit.id, edit);
    case "speed":
      return speed(t, edit.slot, edit.rate);
    case "lift":
      return lift(t, edit);
    case "lower":
      return lower(t, edit);
    case "moveAbove":
      return moveAbove(t, edit);
    case "moveSound":
      return editSound(t, edit.id, { start: edit.start, track: edit.track });
    case "trimSound":
      return editSound(t, edit.id, { start: edit.start, duration: edit.duration, mediaStart: edit.mediaStart });
    case "link":
      return link(t, edit.id, edit.clip);
    case "unlink":
      return link(t, edit.id, null);
    case "textTimes":
      textTimes(t, edit.edits);
      return;
    case "cutRange":
      return cutRange(t, edit.start, edit.end);
    case "paste":
      return paste(t, edit, edit.source);
    case "add":
      return add(t, edit, edit.library);
  }
}

function move(t: Timeline, order: readonly string[], within?: string): void {
  const level = within === undefined ? t.clips : (findScene(t.clips, within)?.scene.scenes ?? refuse(`no block ${within}`));
  if (order.length !== level.length || new Set(order).size !== order.length || order.some((x) => !level.some((c) => c.slot === x))) refuse("an order names every clip of its level once");
  const before = spansIn(t);
  matchSounds(t);
  level.splice(0, level.length, ...order.map((slot) => level.find((c) => c.slot === slot)!));
  layOut(t, before);
  followClips(t, before);
  dropOwnWordPins(t);
}

function trimStart(t: Timeline, slot: string, head: number): void {
  if (!(Number.isFinite(head) && head >= 0)) refuse("a head is 0 or more");
  const { scene, path } = found(t, slot);
  const leaf = isHolding(scene) ? leafUnder(scene, 0).leaf : scene;
  if (leaf.noFootage) refuse("no footage to trim");
  const before = spansIn(t);
  const was = leaf.head;
  const slots = new Set([slot, leaf.slot]);
  const up = aboveIn(t, slot);
  const to = up ? headAbove(up, head, endOf(t)) : head;
  matchSounds(t);
  soundPerClip(t, path);
  reachSound(t, before, slots, (was - r3(to)) / leaf.rate, "head");
  headIn(leaf, to);
  layOut(t, before);
  if (up) placeAbove(t, up, up.start + (leaf.head - was) / leaf.rate);
  followClips(t, before, { headTrim: { slots, by: r3((leaf.head - was) / leaf.rate) } });
  dropOwnWordPins(t);
}

/** A clip starting `head` seconds into its footage, its end on the frame it was on, a frame of it at least left. */
function headIn(leaf: TimelineClip, head: number): void {
  const end = Math.min(leaf.head + leaf.seconds * leaf.rate, leaf.footageSeconds ?? Infinity);
  const to = r3(Math.max(0, Math.min(head, end - leaf.rate * frameOf(leaf))));
  const by = (to - leaf.head) / leaf.rate;
  leaf.texts = leaf.texts.map((x) => retimed(x, (s) => s - by, 1));
  leaf.head = to;
  leaf.seconds = r3((end - to) / leaf.rate);
}

function trimEnd(t: Timeline, slot: string, seconds: number): void {
  if (!(Number.isFinite(seconds) && seconds > 0)) refuse("a clip lasts longer than 0");
  const { scene, path } = found(t, slot);
  const before = spansIn(t);
  matchSounds(t);
  soundPerClip(t, path);
  // The clips that end where this one does, going down into a block.
  const ending = [scene];
  for (let s = scene; isHolding(s); ) ending.push((s = s.scenes.at(-1)!));
  const last = ending.at(-1)!;
  const more = seconds - scene.seconds;
  if (more > 0) reachSound(t, before, new Set(ending.map((s) => s.slot)), heldTo(last, last.seconds + more) - last.seconds, "end");
  last.seconds = heldTo(last, last === scene ? seconds : Math.max(frameOf(last), seconds - (scene.seconds - last.seconds)));
  layOut(t, before);
  followClips(t, before);
  dropOwnWordPins(t);
}

/** How long a clip asked to last `seconds` does: held within its footage, a frame at least. */
const heldTo = (c: TimelineClip, seconds: number): number => r3(Math.max(frameOf(c), Math.min(seconds, ((c.footageSeconds ?? Infinity) - c.head) / c.rate)));

function speed(t: Timeline, slot: string, rate: number): void {
  if (!(rate >= 0.1 && rate <= 10)) refuse("a speed is 0.1 to 10");
  const { scene, path } = found(t, slot);
  if (isHolding(scene) || scene.noFootage) refuse("no footage to speed up");
  const [from, to] = [scene.rate, r3(rate)];
  const before = spansIn(t);
  matchSounds(t);
  soundPerClip(t, path);
  const scale = from / to;
  scene.texts = scene.texts.map((x) => retimed(x, (s) => s * scale, scale));
  scene.seconds = r3(Math.min(scene.seconds * scale, ((scene.footageSeconds ?? Infinity) - scene.head) / to));
  // Held longer than its footage lasts and cut there, a clip starts past the end of it.
  if (scene.seconds <= 0) refuse("no footage left to play at another speed");
  scene.rate = to;
  layOut(t, before);
  followClips(t, before, { speed: { slot, from, to } });
  dropOwnWordPins(t);
}

function split(t: Timeline, slot: string, { at, next, nextSounds = {} }: SceneSplit): void {
  const asked = found(t, slot).scene;
  const under = isHolding(asked) ? leafUnder(asked, at) : { leaf: asked, at };
  const first = under.leaf;
  const cut = splitAt(first, under.at);
  if (aboveIn(t, slot) && !splitsAbove(first.start + cut, endOf(t))) refuse("the video ends before that");
  const { path } = found(t, first.slot);
  const before = spansIn(t);
  matchSounds(t);
  soundPerClip(t, path);
  const taken = namesIn(t);
  const named = next === undefined ? freeSlot(first.slot, taken) : freeName(next, taken);
  const used = new Set([...taken, named, ...t.sounds.map((s) => s.wordsOf)]);
  for (const id of Object.values(nextSounds)) used.add(freeName(id, [...used]));

  // The sounds linked to it: cut there, and what plays from there on goes with the second half.
  const join = before.get(first.slot)!.start + cut;
  cutSounds(t, join, join, (s) => s.clip === first.slot && s.start < join - SLIVER && s.start + s.duration > join + SLIVER, nextSounds, [named]);
  for (const s of t.sounds) if (s.clip === first.slot && s.start >= join - SLIVER) s.clip = named;

  splitApart(t, first, cut, named);
  layOut(t, before);
  dropOwnWordPins(t);
}

/** `at` as a cut of this clip: a frame or more from either end of one that plays footage. */
function splitAt(c: TimelineClip, at: number): number {
  const cut = r3(at);
  if (!(cut >= frameOf(c) - 1e-6 && cut <= c.seconds - frameOf(c) + 1e-6)) refuse("a split is a moment inside its clip");
  if (c.noFootage) refuse("no footage to split");
  return cut;
}

/** The picture of a clip in two: it ends at `cut`, and `next` plays on from there beside it, each with its own copy of the texts. */
function splitApart(t: Timeline, first: TimelineClip, at: number, next: string): void {
  const cut = splitAt(first, at);
  const { siblings, index } = found(t, first.slot);
  const { pin: _, ...same } = first;
  const above = aboveIn(t, first.slot);
  // A text it runs through plays on as a piece on each side, the second held to the cut alone.
  const through = first.texts.filter((x) => x.hidden === undefined && x.start < cut - 1e-6 && x.start + x.duration > cut + 1e-6);
  for (const x of through) if (!x.camera) x.pieceOf ??= freeSlot(x.id, textGroups(allLeaves(t)));
  siblings.splice(index + 1, 0, {
    ...same,
    slot: next,
    head: r3(first.head + cut * first.rate),
    seconds: r3(first.seconds - cut),
    texts: first.texts.map((x) => {
      const { pin, ...own } = x;
      return retimed({ ...own, ...(pin && !through.includes(x) ? { pin } : {}), id: renamedId(x.id, first.slot, next) }, (s) => s - cut, 1);
    }),
    ...(above ? overAt(t.clips, r3(above.start + cut), r3(first.seconds - cut)) : {}),
  });
  first.seconds = cut;
  first.texts = first.texts.map((x) => {
    if (!through.includes(x)) return x;
    const { pinEnd: __, ...kept } = x;
    return { ...kept, duration: r3(cut - x.start) };
  });
}

function splitSound(t: Timeline, id: string, { at, next }: SoundSplit): void {
  const s = soundIn(t, id);
  const cut = r3(at);
  if (!(cut >= s.start + FRAME - 1e-3 && cut <= s.start + s.duration - FRAME + 1e-3)) refuse("a split is a moment inside its sound");
  if (next !== undefined) freeName(next, [...namesIn(t), ...t.sounds.map((x) => x.wordsOf)]);
  matchSounds(t);
  cutSounds(t, cut, cut, (x) => x.id === id, next === undefined ? {} : { [id]: next });
  dropOwnWordPins(t);
}

function remove(t: Timeline, { slots = [], sounds = [], texts = [] }: RemoveItems): void {
  if (slots.length + sounds.length + texts.length === 0) refuse("nothing to delete");
  if (slots.length && t.broughtIn) refuse("a brought-in project's clips are its own");
  const gone = new Set(slotsOf(slots.map((slot) => anyClip(t, slot))));
  for (const id of sounds) soundIn(t, id);
  for (const x of texts) if (!gone.has(x.slot)) textIn(t, x);
  dropTexts(t, piecesNamed(allLeaves(t), texts));
  if (slots.length + sounds.length === 0) return;
  matchSounds(t);
  dropOwnWordPins(t);
  t.sounds = t.sounds.filter((s) => !sounds.includes(s.id));
  if (slots.length === 0) return;
  const before = spansIn(t);
  takeOut(t, slots);
  layOut(t, before);
  followClips(t, before);
}

/** Clips taken out, and the blocks left with none; the main row keeps one at least. */
function takeOut(t: Timeline, slots: readonly string[]): void {
  for (const slot of slots) {
    const at = findScene(t.clips, slot);
    if (at) at.siblings.splice(at.index, 1);
  }
  t.above = t.above?.filter((c) => !slots.includes(c.slot));
  t.clips = withoutEmpty(t.clips).kept;
  if (t.clips.length === 0) refuse("a composition keeps a clip");
}

/** Clips of the main row put in a row above it, their sounds with them; the main row closes up. */
function lift(t: Timeline, { slots, row, at }: LiftClips): void {
  if (slots.length === 0) refuse("nothing to lift");
  if (at !== undefined && !(Number.isFinite(at) && at >= 0)) refuse("a clip starts at 0 or later");
  if (row !== undefined && !(Number.isInteger(row) && row >= 1 && row <= ROWS)) refuse("there is no such row");
  const before = spansIn(t);
  const clips = leavesOf(t.clips).map((l) => l.scene).filter((c) => slots.includes(c.slot));
  if (clips.length !== new Set(slots).size) refuse("only a clip of the main row goes up");
  if (clips.some((c) => c.copies !== "anywhere")) refuse("only a recording's clip goes up");
  const were = clips.map((c) => before.get(c.slot)!);
  matchSounds(t);
  dropOwnWordPins(t);
  takeOut(t, slots);
  layOut(t, before);
  const end = t.clips.reduce((n, c) => n + c.seconds, 0);
  const starts = liftedStarts(were, end, at) ?? refuse("they lie too far apart for what is left under them");
  const others = [...spansIn(t).values()];
  const fits = (n: number) => !clips.some((c, i) => rowTaken(n, starts[i]!, c.seconds, others));
  const to = [1, 2, 3].find((n) => n >= (row ?? 1) && fits(n)) ?? refuse(ROWS_FULL);
  t.above = [...(t.above ?? []), ...clips.map(({ pin: _, ...c }, i) => ({ ...c, start: starts[i]!, row: to, ...overAt(t.clips, starts[i]!, c.seconds) }))];
  followClips(t, before);
  makeRoom(t, slots);
}

/** Clips of the rows above put in the main row, end to end in the order they start. */
function lower(t: Timeline, { slots, before, after }: LowerClips): void {
  if (slots.length === 0) refuse("nothing to lower");
  if (before !== undefined && after !== undefined) refuse("before one clip or after one, not both");
  const were = spansIn(t);
  const clips = (t.above ?? []).filter((c) => slots.includes(c.slot)).sort((a, b) => a.start - b.start);
  if (clips.length !== new Set(slots).size) refuse("only a clip above comes down");
  const beside = before ?? after;
  const index = beside === undefined ? t.clips.length : t.clips.findIndex((c) => c.slot === beside) + (after === undefined ? 0 : 1);
  if (beside !== undefined && !t.clips.some((c) => c.slot === beside)) refuse(`no clip ${beside} on the main row`);
  matchSounds(t);
  dropOwnWordPins(t);
  t.above = t.above!.filter((c) => !clips.includes(c));
  t.clips.splice(index, 0, ...clips.map(({ row: _, over: __, at: ___, ...c }) => c));
  layOut(t, were);
  followClips(t, were);
  makeRoom(t, slots);
}

/** Clips of the rows above put at another moment or in other rows, as far apart as they were in both. */
function moveAbove(t: Timeline, { slots, at, row }: MoveAbove): void {
  if (at !== undefined && !(Number.isFinite(at) && at >= 0)) refuse("a clip starts at 0 or later");
  const before = spansIn(t);
  const clips = (t.above ?? []).filter((c) => slots.includes(c.slot));
  if (clips.length === 0 || clips.length !== new Set(slots).size) refuse("only a clip above moves there");
  const to = movedAbove(clips, endOf(t), { at, row });
  if (typeof to === "string") refuse(to);
  matchSounds(t);
  dropOwnWordPins(t);
  clips.forEach((c, i) => Object.assign(c, to[i]!, overAt(t.clips, to[i]!.start, c.seconds)));
  followClips(t, before);
  raise(t, before, slots);
}

/** Where clips of the rows above go when they move together (`MoveAbove`), or why they can't; one that lies on another there goes up (`raiseAbove`). */
export function movedAbove(clips: readonly (SceneSpan & { row: number })[], end: number, { at, row }: Pick<MoveAbove, "at" | "row">): { start: number; row: number }[] | string {
  const up = row === undefined ? 0 : row - Math.min(...clips.map((c) => c.row));
  if (clips.some((c) => !(Number.isInteger(c.row + up) && c.row + up >= 1 && c.row + up <= ROWS))) return `there are ${ROWS} rows above the main one`;
  const starts = liftedStarts(clips, end, at);
  return starts ? clips.map((c, i) => ({ start: starts[i]!, row: c.row + up })) : "they lie too far apart to all start before the video ends";
}

const aboveIn = (t: Timeline, slot: string) => t.above?.find((c) => c.slot === slot);
/** Where the main row ends, and the video with it. */
const endOf = (t: Timeline) => r3(t.clips.reduce((n, c) => n + c.seconds, 0));

function placeAbove(t: Timeline, c: TimelineAbove, start: number): void {
  const lies = overAt(t.clips, r3(Math.max(0, start)), c.seconds);
  Object.assign(c, lies, { start: r3(t.clips.find((x) => x.slot === lies.over)!.start + lies.at) });
}

/** The sounds of clips put in another row, each on a track where it lies on no other sound; of two that start together, by name, as the engine takes them. */
function makeRoom(t: Timeline, slots: readonly string[]): void {
  const theirs = t.sounds.filter((x) => x.clip && slots.includes(x.clip)).sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const s of inOrder(theirs)) {
    const n = trackWithRoom(s, t.sounds, t.tracks);
    if (!t.tracks.some((x) => x.n === n)) t.tracks = [...t.tracks, { n, voice: t.tracks.some((x) => x.n === s.track && x.voice) }].sort((a, b) => a.n - b.n);
    s.track = n;
  }
}

function editSound(t: Timeline, id: string, to: { start?: number; duration?: number; mediaStart?: number; track?: number }): void {
  const s = soundIn(t, id);
  for (const v of Object.values(to)) if (v !== undefined && !(Number.isFinite(v) && v >= 0)) refuse("a sound's times are 0 or more");
  const file = s.holds.to - s.holds.from;
  const from = Math.min(to.mediaStart ?? s.from - s.holds.from, Math.max(0, file - 0.01));
  const duration = r3(Math.max(0.01, Math.min(to.duration ?? s.duration, (file - from) / s.rate)));
  const start = r3(to.start ?? s.start);
  const track = to.track ?? s.track;
  if (!(Number.isInteger(track) && track >= 1 && track <= 99)) refuse("a track is 1 to 99");
  if (t.sounds.some((x) => x !== s && overlaps(x, track, start, duration))) refuse("another sound is there");
  if (!t.tracks.some((x) => x.n === track)) t.tracks = [...t.tracks, { n: track, voice: false }].sort((a, b) => a.n - b.n);
  Object.assign(s, { track, start, duration, from: r3(s.holds.from + from) });
}

function link(t: Timeline, id: string, clip: string | null): void {
  if (clip !== null && isHolding(anyClip(t, clip))) refuse("a sound is linked to one clip, not to a block");
  const s = soundIn(t, id);
  matchSounds(t);
  // A clip held to a word of its own sound lets go: while the sound is still its own, or once it is.
  if (clip === null) dropOwnWordPins(t);
  s.clip = clip;
  if (clip !== null) dropOwnWordPins(t);
}

/** Texts moved and trimmed, one after another; where each begins now. */
function textTimes(t: Timeline, edits: ElementTimes["edits"]): CueElementRef[] {
  return edits.map((e) => {
    const x = textIn(t, e);
    for (const v of [e.start, e.duration]) if (v !== undefined && !Number.isFinite(v)) refuse("a text's times are numbers");
    if (e.duration !== undefined && !(e.duration > 0)) refuse("a text lasts longer than 0");
    if (!t.broughtIn && !x.camera) {
      const plan = planText(allLeaves(t), e) ?? refuse("a text starts at 0 or later");
      lay(t, plan, x);
      return { slot: plan.pieces[0]!.slot, id: plan.pieces[0]!.id };
    }
    if (e.start !== undefined && !(e.start >= 0)) refuse("a text starts at 0 or later");
    const start = e.start ?? x.start;
    const duration = e.duration ?? x.duration;
    // Moved by hand, an edge isn't held to anything any more.
    if (Math.abs(start - x.start) >= TOUCH) delete x.pin;
    if (Math.abs(start + duration - (x.start + x.duration)) >= TOUCH) delete x.pinEnd;
    x.start = r3(start);
    x.duration = r3(duration);
    return { slot: e.slot, id: e.id };
  });
}

/** A text put where `plan` says, `x` being what a new piece is a copy of. */
function lay(t: Timeline, plan: TextPlan, { trimmedFrom: _, pieceOf: __, ...x }: TimelineText): void {
  for (const { slot, held, ...at } of plan.pieces) {
    const { texts } = anyClip(t, slot);
    let y = texts.find((k) => k.id === at.id);
    if (!y) texts.push((y = { ...x }));
    delete y.trimmedFrom;
    if (y.hidden === "trimmed") delete y.hidden;
    if (!held.start) delete y.pin;
    if (!held.end) delete y.pinEnd;
    pieceIs(Object.assign(y, at), plan.pieceOf);
  }
  dropTexts(t, plan.gone);
}

function pieceIs(x: TimelineText, pieceOf: string | undefined): void {
  if (pieceOf === undefined) delete x.pieceOf;
  else x.pieceOf = pieceOf;
}

function dropTexts(t: Timeline, gone: readonly CueElementRef[]): void {
  for (const { slot, id } of gone) {
    const clip = anywhere(t, slot);
    if (clip) clip.texts = clip.texts.filter((x) => x.id !== id);
  }
}

function cutRange(t: Timeline, startAt: number, endAt: number): void {
  if (!(Number.isFinite(startAt) && Number.isFinite(endAt) && startAt >= 0 && endAt > startAt)) refuse("a range runs from a moment to a later one");
  const toFrame = (s: number) => r3(Math.round(s * FPS) / FPS);
  const leaves = leavesOf(t.clips).map((l) => l.scene);
  const start = toFrame(startAt);
  const end = Math.min(toFrame(endAt), r3(t.clips.reduce((m, c) => Math.max(m, c.start + c.seconds), 0)));
  if (end - start < FRAME - 1e-6) refuse("a range is a frame or more");
  const cuts = planCut(leaves, start, end);
  const bySlot = new Map(leaves.map((l) => [l.slot, l]));
  const before = spansIn(t);
  if (cuts.some((c) => c.do !== "remove" && bySlot.get(c.slot)!.noFootage)) refuse("no footage to cut into");
  matchSounds(t);
  for (const c of [...cuts].reverse()) {
    const leaf = bySlot.get(c.slot)!;
    let was = spansIn(t);
    if (c.do === "remove") takeOut(t, [c.slot]);
    else if (c.do === "head") headIn(leaf, r3(leaf.head + c.by * leaf.rate));
    else {
      if (c.do === "through") {
        splitApart(t, leaf, c.from, freeSlot(leaf.slot, [...slotsOf(t.clips), ...(t.above ?? []).map((a) => a.slot)]));
        layOut(t, was);
        was = spansIn(t);
      }
      leaf.seconds = heldTo(leaf, c.keep);
    }
    layOut(t, was);
  }
  // A range is cut out of the main row: a clip above goes on whole over the moment it was over, its sound with it.
  closeAbove(before, t.clips, t.above ?? [], start, end);
  const now = spansIn(t);
  for (const a of t.above ?? []) a.start = now.get(a.slot)!.start;
  const above = new Set((t.above ?? []).map((a) => a.slot));
  const main = (s: TimelineSound) => !s.clip || !above.has(s.clip);
  cutSounds(t, start, end, main);
  relink(t, leavesOf(t.clips).map((l) => l.scene), main);
  followClips(t, new Map([...before].filter(([slot]) => above.has(slot))));
  dropOwnWordPins(t);
}

/** `source` is the timeline copied from, when that isn't this one as it is: another composition's, or the one a cut was made on. */
function paste(t: Timeline, { from: composition, cut, before, after, clips = [], sounds = [], texts = [] }: PasteItems, source?: Timeline): void {
  const away = composition !== undefined || (!!source && !cut);
  if (clips.length + sounds.length + texts.length === 0) refuse("nothing to paste");
  if (before !== undefined && after !== undefined) refuse("before one clip or after one, not both");
  for (const { start } of [...sounds, ...texts]) if (!(Number.isFinite(start) && start >= 0)) refuse("a paste is at 0 or later");
  for (const { start, row } of clips) {
    if (start !== undefined ? !(Number.isFinite(start) && start >= 0) : row !== undefined) refuse("a clip goes in a row above at a moment, 0 or later");
    if (row !== undefined && !(Number.isInteger(row) && row >= 1 && row <= ROWS)) refuse("there is no such row");
  }
  if (clips.length && (t.broughtIn || source?.broughtIn)) refuse("a brought-in project's clips are its own");
  const beside = before ?? after;
  const index = beside === undefined ? t.clips.length : t.clips.findIndex((c) => c.slot === beside) + (after === undefined ? 0 : 1);
  if (beside !== undefined && !t.clips.some((c) => c.slot === beside)) refuse(`no clip ${beside} on the main row`);

  const spans = spansIn(t);
  if (clips.length + sounds.length) matchSounds(t);
  const from = structuredClone(source ?? t);
  matchSounds(from);
  const taken = [t, ...(cut ? [from] : [])].flatMap((x) => [...namesIn(x), ...x.sounds.map((s) => s.wordsOf)]);
  const asked = pasteAsked({ clips, sounds });
  asked.forEach((name, i) => freeName(name, [...taken, ...asked.slice(0, i)]));
  const originals = clips.map(({ slot }) => found(from, slot).scene);
  for (const { scene } of leavesOf(originals)) if (scene.copies === "nowhere" || (away && scene.copies !== "anywhere")) refuse(`${scene.slot} can't be copied there`);
  if (clips.some((c, i) => c.start !== undefined && originals[i]!.copies !== "anywhere")) refuse("only a recording's clip goes in a row above");
  const alone = sounds.map(({ id }) => soundIn(from, id));
  const names = pasteNames({ clips, sounds }, { clips: [...from.clips, ...(from.above ?? [])], sounds: from.sounds }, taken) ?? refuse("a name for something that isn't copied");

  const voice = (s: TimelineSound) => from.tracks.some((x) => x.n === s.track && x.voice);
  const onTrack = (s: TimelineSound, asked?: number): number => {
    const n = asked ?? (away ? pasteTrack(t.tracks, { n: s.track, voice: voice(s) }) : s.track);
    if (!(Number.isInteger(n) && n >= 1 && n <= 99)) refuse("a track is 1 to 99");
    if (!t.tracks.some((x) => x.n === n)) t.tracks = [...t.tracks, { n, voice: (away || !!cut) && voice(s) }].sort((a, b) => a.n - b.n);
    return n;
  };
  const came = originals.map((scene, i) => copyOf(scene, names.clips[i]!, names.linked[i]!, from.sounds));
  t.clips.splice(index, 0, ...came.filter((_, i) => clips[i]!.start === undefined));
  layOut(t, spans);
  came.forEach((clip, i) => {
    const { start, row } = clips[i]!;
    if (start === undefined) return;
    const c: TimelineAbove = { ...clip, row: 0, over: "", at: 0 };
    placeAbove(t, c, start);
    c.row = [1, 2, 3].find((n) => n >= (row ?? 1) && !rowTaken(n, c.start, c.seconds, t.above ?? [])) ?? refuse(ROWS_FULL);
    (t.above ??= []).push(c);
  });
  if (clips.length) followClips(t, spans);
  originals.forEach((scene, i) => {
    const { clips: slots, linked } = { clips: names.clips[i]!, linked: names.linked[i]! };
    const now = new Map([scene, ...inside(scene)].map((s) => [s.slot, { was: s.start, now: found(t, slots.get(s.slot)!).scene.start }]));
    for (const s of from.sounds) {
      const id = linked.get(s.id);
      if (id === undefined) continue;
      const at = now.get(s.clip!)!;
      t.sounds.push({ ...s, id, track: onTrack(s), start: r3(Math.max(0, at.now + s.start - at.was)), clip: slots.get(s.clip!)!, wordsOf: pastedWords(from.sounds, linked, s) });
    }
  });
  makeRoom(t, clips.flatMap((c, i) => (c.start === undefined ? [] : came[i]!.slot)));
  sounds.forEach(({ start: at, track }, i) => {
    const s = alone[i]!;
    const [id, start, n] = [names.sounds[i]!, r3(at), onTrack(s, track)];
    if (t.sounds.some((x) => overlaps(x, n, start, s.duration))) refuse("another sound is there");
    t.sounds.push({ ...s, id, track: n, start, clip: null, wordsOf: id });
  });
  for (const x of texts) {
    const text = textIn(from, x);
    const leaves = allLeaves(t);
    const clip = playingAt(leavesOf(t.clips).map((l) => l.scene), x.start) ?? refuse("no clip plays then");
    if (x.as !== undefined) freeName(x.as, clip.texts.map((y) => y.id));
    // A brought-in project's texts stay on their clip.
    lay(t, planCopy(t.broughtIn ? [clip] : leaves, x, { start: x.start, seconds: textLength(allLeaves(from), x) }), text);
  }
  if (clips.length + sounds.length) dropOwnWordPins(t);
}

/** Recordings put in, each a clip with its sound, or in a sound row its sound alone. */
function add(t: Timeline, { recordings, before, after, start, row, track }: Omit<AddRecordings, "recordings"> & { recordings: NamedRecording[] }, library: readonly LibraryFacts[]): void {
  if (addAsks({ recordings, before, after, start, row, track })) refuse("no such place, or nothing to add");
  const taken = [...namesIn(t), ...t.sounds.map((s) => s.wordsOf)];
  const name = (as: string) => {
    taken.push(freeName(as, taken));
    return as;
  };
  const kept = structuredClone(t.sounds);
  const came = recordings.map(({ recording, span, as, sound }) => {
    const rec = library.find((r) => r.path === recording) ?? refuse(`no recording ${recording}`);
    if (addRefusal(rec, span, track !== undefined)) refuse(`${recording} can't go there`);
    const [from, seconds] = [span?.from ?? 0, playsFor(rec, span)];
    const clip: TimelineClip | null = track !== undefined ? null : { slot: name(as), start: 0, seconds, head: r3(from), rate: 1, ...(rec.kind === "image" ? {} : { footageSeconds: r3(rec.seconds!) }), recording, plays: recording, copies: "anywhere", texts: [] };
    if (!rec.voice) return { clip, seconds, sound: null };
    const id = name(sound);
    const holds = span ? (keptVoice(kept.filter((s) => s.recording === recording).map((s) => s.holds), span) ?? voiceWindow(span, rec.seconds)) : { from: 0, to: rec.seconds! };
    return { clip, seconds, sound: { id, start: 0, duration: r3(Math.min(seconds, holds.to - from)), from: r3(from), rate: 1, clip: clip && clip.slot, recording, file: `${id}.m4a`, wordsOf: id, holds, footageSeconds: rec.seconds! } };
  });
  const onTrack = (n: number) => {
    if (!t.tracks.some((x) => x.n === n)) t.tracks = [...t.tracks, { n, voice: true }].sort((a, b) => a.n - b.n);
    return n;
  };
  const were = spansIn(t);
  if (track !== undefined) {
    let at = r3(start!);
    for (const { sound, seconds } of came) {
      if (t.sounds.some((x) => overlaps(x, track, at, seconds))) refuse("another sound is there");
      t.sounds.push({ ...sound!, start: at, track: onTrack(track) });
      at = r3(at + seconds);
    }
    return;
  }
  if (t.broughtIn) refuse("a brought-in project's clips are its own");
  const beside = before ?? after;
  const index = beside === undefined ? t.clips.length : t.clips.findIndex((c) => c.slot === beside) + (after === undefined ? 0 : 1);
  if (beside !== undefined && !t.clips.some((c) => c.slot === beside)) refuse(`no clip ${beside} on the main row`);
  matchSounds(t);
  const clips = came.map((c) => c.clip!);
  if (start === undefined) t.clips.splice(index, 0, ...clips);
  layOut(t, were);
  if (start !== undefined) {
    if (t.clips.length === 0) refuse("nothing on the main row to lie over");
    const places = placesAbove(clips.map((c) => c.seconds), { start, row }, endOf(t), [...spansIn(t).values()]);
    if (typeof places === "string") refuse(places);
    t.above = [...(t.above ?? []), ...clips.map((c, i) => ({ ...c, start: places.starts[i]!, row: places.row, ...overAt(t.clips, places.starts[i]!, c.seconds) }))];
  }
  followClips(t, were);
  for (const { sound } of came) if (sound) t.sounds.push({ ...sound, start: r3(found(t, sound.clip!).scene.start), track: onTrack(voiceTrack(t.tracks)) });
  if (start !== undefined) makeRoom(t, clips.map((c) => c.slot));
  dropOwnWordPins(t);
}

/** A copy of a clip and of what it holds under its new names, held to nothing; its texts stay held to its own sound and footage alone. */
function copyOf({ pin: _, row: __, over: ___, at: ____, ...clip }: TimelineClip & Partial<Above>, slots: ReadonlyMap<string, string>, linked: ReadonlyMap<string, string>, sounds: readonly TimelineSound[]): TimelineClip {
  const slot = slots.get(clip.slot)!;
  const pinned = (p: Pin | undefined) => {
    const to = p && pastedPin({ clip: p.clip, moment: p.moment }, slots, linked, sounds);
    if (!p || !to) return undefined;
    const was = p.clip ?? `moment:${p.moment}`;
    return { ...p, ...to, ref: `${to.clip ?? `moment:${to.moment}`}${p.ref.slice(was.length)}` };
  };
  return {
    ...clip,
    slot,
    texts: clip.texts.map(({ pin, pinEnd, pieceOf: _____, ...x }) => {
      const [head, tail] = [pinned(pin), pinned(pinEnd)];
      return { ...x, id: renamedId(x.id, clip.slot, slot), ...(head ? { pin: head } : {}), ...(tail ? { pinEnd: tail } : {}) };
    }),
    ...(clip.scenes ? { scenes: clip.scenes.map((s) => copyOf(s, slots, linked, sounds)) } : {}),
  };
}

// ---- finding things -----------------------------------------------------------------------------------------------

const frameOf = (c: TimelineClip) => 1 / (c.fps || FPS);
/** A clip where it stands, in the main row at any depth or in the rows above, which hold no blocks. */
const found = (t: Timeline, slot: string) => findScene(t.clips, slot) ?? findScene<TimelineClip>(t.above ?? [], slot) ?? refuse(`no clip ${slot}`);
const soundIn = (t: Timeline, id: string) => t.sounds.find((s) => s.id === id) ?? refuse(`no sound ${id}`);
const textIn = (t: Timeline, { slot, id }: CueElementRef) => anyClip(t, slot).texts.find((x) => x.id === id) ?? refuse(`no text ${id} on ${slot}`);
/** A clip of the main row, at any depth, or of a row above. */
const anywhere = (t: Timeline, slot: string): TimelineClip | undefined => findScene(t.clips, slot)?.scene ?? t.above?.find((c) => c.slot === slot);
const anyClip = (t: Timeline, slot: string): TimelineClip => anywhere(t, slot) ?? refuse(`no clip ${slot}`);
/** Every clip that plays footage: the main row's, then those above. */
const allLeaves = (t: Timeline): TimelineClip[] => [...leavesOf(t.clips).map((l) => l.scene), ...(t.above ?? [])];
/** Every name a clip or a sound has: what a new one's is none of. */
const namesIn = (t: Timeline) => [...slotsOf(t.clips), ...(t.above ?? []).map((c) => c.slot), ...t.sounds.map((s) => s.id)];
const freeName = (name: string, taken: readonly string[]): string => (NAME.test(name) && name !== "captions" && !taken.includes(name) ? name : refuse(`${name} is taken`));

const overlaps = (x: TimelineSound, track: number, start: number, duration: number) => x.track === track && start < x.start + x.duration - 0.001 && x.start < start + duration - 0.001;

/** Sounds in the order the engine lists them, and names their pieces: by track, then by start. */
const inOrder = (sounds: TimelineSound[]) => sounds.sort((a, b) => a.track - b.track || a.start - b.start);

/** The sound named and the pieces cut from it, playing one file: what a word is looked for in. */
function familyOf<T extends Pick<TimelineSound, "id" | "wordsOf" | "file" | "from">>(sounds: readonly T[], id: string): T[] {
  const named = sounds.find((s) => s.id === id) ?? sounds.find((s) => s.wordsOf === id);
  if (!named) return [];
  return sounds.filter((s) => s.file === named.file && (s.id === id || s.wordsOf === id || s.wordsOf === named.wordsOf)).sort((a, b) => a.from - b.from);
}

/** A sound's file and timeline, both ways, in seconds of the recording. */
const playOf = (s: TimelineSound) => soundPlay({ start: s.start, duration: s.duration, mediaStart: s.from, rate: s.rate });

// ---- clips --------------------------------------------------------------------------------------------------------

/** Where every clip is, those above too: end to end, or where a brought-in project puts its own. */
const spansIn = (t: Timeline): Map<string, SceneSpan & { row?: number }> => (t.broughtIn ? new Map(t.clips.map((c) => [c.slot, { start: c.start, seconds: c.seconds }])) : spansWithAbove(t.clips, t.above));

/** Every clip's start from the lengths before it, a block as long as its clips. A brought-in project's move by what the clips before them grew since `before`. */
function layOut(t: Timeline, before: ReadonlyMap<string, SceneSpan & { row?: number }>): void {
  if (t.broughtIn) {
    let by = 0;
    for (const c of t.clips) {
      const was = before.get(c.slot)!;
      c.start = r3(was.start + by);
      by += c.seconds - was.seconds;
    }
    return;
  }
  sumUp(t.clips);
  const spans = spansOf(t.clips);
  const place = (level: TimelineClip[]) => {
    for (const c of level) {
      c.start = spans.get(c.slot)!.start;
      if (isHolding(c)) place(c.scenes);
    }
  };
  place(t.clips);
  if (!t.above?.length) return;
  keepAbove(before, t.clips, t.above);
  for (const c of t.above) c.start = r3(spans.get(c.over)!.start + c.at);
}

/** A text retimed by `map` (its clip's second before, to one after) and its length by `scale`: hidden when it ends before its clip starts, shown from the clip's start when it runs into it. */
function retimed(x: TimelineText, map: (t: number) => number, scale: number): TimelineText {
  const byTrim = x.hidden === "trimmed";
  const whole = x.trimmedFrom === undefined || byTrim ? x.duration : x.duration - x.trimmedFrom;
  const at = r3(map(x.trimmedFrom ?? x.start));
  const length = r3(whole * scale);
  const { trimmedFrom: _, hidden, ...kept } = x;
  const byHand = byTrim ? {} : hidden !== undefined ? { hidden } : {};
  if (at >= -1e-6) return { ...kept, ...byHand, start: Math.max(0, at), duration: length };
  if (at + length <= 1e-6) return { ...kept, hidden: hidden ?? "trimmed", start: 0, duration: length, trimmedFrom: at };
  return { ...kept, ...byHand, start: 0, duration: r3(at + length), trimmedFrom: at };
}

// ---- sounds and the clips they go with ----------------------------------------------------------------------------

/** The sounds of an edit made before they were linked, each to the clip it is in step with, or to none for good. */
function matchSounds(t: Timeline): void {
  const leaves = leavesOf(t.clips).map((l) => l.scene);
  for (const s of t.sounds) {
    if (s.clip !== undefined) continue;
    const inStep = leaves.filter((l) => s.recording && l.recording === s.recording && Math.abs(l.rate - 1) <= 1e-6 && Math.abs(l.start - l.head - (s.start - s.from)) < FRAME);
    s.clip = under(s, inStep)?.slot ?? null;
  }
}

/** The clip a sound plays the longest over. */
function under(s: TimelineSound, clips: readonly TimelineClip[]): TimelineClip | null {
  let best: { clip: TimelineClip; overlap: number } | null = null;
  for (const clip of clips) {
    const overlap = Math.min(s.start + s.duration, clip.start + clip.seconds) - Math.max(s.start, clip.start);
    if (overlap > 1e-6 && (!best || overlap > best.overlap)) best = { clip, overlap };
  }
  return best?.clip ?? null;
}

/** Linked sounds linked to the clip they now lie under, one of their own recording first. */
function relink(t: Timeline, leaves: readonly TimelineClip[], only: (s: TimelineSound) => boolean): void {
  for (const s of t.sounds) {
    if (!s.clip || !only(s)) continue;
    const own = s.recording ? leaves.filter((l) => l.recording === s.recording) : [];
    s.clip = (under(s, own) ?? under(s, leaves))?.slot ?? s.clip;
  }
}

/** One sound linked to a whole block cut where its clips meet, before one of them alone changes. */
function soundPerClip(t: Timeline, blocks: readonly string[]): void {
  if (blocks.length === 0) return;
  const leaves = leavesOf(t.clips).filter((l) => l.path.some((p) => blocks.includes(p))).map((l) => l.scene);
  const held = (s: TimelineSound) => !!s.clip && blocks.includes(s.clip);
  for (const leaf of leaves.slice(1)) cutSounds(t, leaf.start, leaf.start, held);
  relink(t, leaves, held);
}

/** How long after its clip's start a sound starts. */
const lagOf = (s: TimelineSound, clip: SceneSpan) => Math.max(0, s.start - clip.start);

/**
 * `start` to `end` taken out of these sounds, those after it moved up; with no length between them, a cut. The second
 * piece of one cut through is `names`' (by the sound's id), else a free name.
 */
function cutSounds(t: Timeline, start: number, end: number, only: (s: TimelineSound) => boolean, names: Readonly<Record<string, string>> = {}, reserved: readonly string[] = []): void {
  const taken = new Set([...namesIn(t), ...Object.values(names), ...reserved]);
  const out: TimelineSound[] = [];
  const pieces: TimelineSound[] = [];
  for (const s of inOrder(t.sounds)) {
    const until = s.start + s.duration;
    out.push(s);
    if (!only(s) || until <= start + 1e-6) continue;
    const later = r3(playOf(s).second(end));
    if (s.start >= end - 1e-6) s.start = r3(s.start - (end - start));
    else if (s.start >= start - 1e-6 && until <= end + 1e-6) out.pop();
    else if (s.start >= start - 1e-6) Object.assign(s, { start: r3(start), from: later, duration: r3(until - end) });
    else if (until <= end + 1e-6) s.duration = r3(start - s.start);
    else {
      let id = names[s.id];
      for (let n = 2; id === undefined; n++) if (!taken.has(`${s.wordsOf}-${n}`)) id = `${s.wordsOf}-${n}`;
      taken.add(id);
      pieces.push({ ...s, id, start: r3(start), from: later, duration: r3(until - end) });
      s.duration = r3(start - s.start);
    }
  }
  t.sounds = [...out, ...pieces];
}

/**
 * A voice's file holds only part of its recording: before a clip is let out by `by`, the engine cuts its sound's file
 * again to hold what it will play, a little past it. Refused when the recording is gone.
 */
function reachSound(t: Timeline, spans: ReadonlyMap<string, SceneSpan>, slots: ReadonlySet<string>, by: number, at: "head" | "end"): void {
  if (!(by > 1e-6)) return;
  const linked = t.sounds.filter((s) => s.clip && slots.has(s.clip) && s.recording);
  for (const { file, recording } of new Map(linked.map((s) => [`${s.file} ${s.recording}`, s])).values()) {
    const voices = linked.filter((s) => s.file === file && s.recording === recording);
    const { holds, recordingGone, footageSeconds } = voices[0]!;
    const needs = voices.map((s) => {
      const clip = spans.get(s.clip!)!;
      return at === "head" ? { from: s.from - by * s.rate, to: s.from + s.duration * s.rate } : { from: s.from, to: s.from + (clip.seconds - lagOf(s, clip) + by) * s.rate };
    });
    const length = (recordingGone ? allLeaves(t).find((c) => c.recording === recording)?.footageSeconds : footageSeconds) ?? Infinity;
    const from = Math.max(0, Math.min(...needs.map((n) => n.from)));
    const to = Math.min(length, Math.max(...needs.map((n) => n.to)));
    const early = from < holds.from - 0.001;
    const late = to > holds.to + (to > length - 0.05 ? END_SLACK : 0.05);
    if (!early && !late) continue;
    if (recordingGone) refuse("its recording is gone, and so is the sound past what was kept");
    const wide = voiceWindow({ from, to }, length);
    const wider = { from: early ? wide.from : holds.from, to: late ? wide.to : holds.to };
    for (const s of t.sounds) if (s.file === file && s.recording === recording) s.holds = wider;
  }
}

/**
 * Every linked sound after its clip, from where the clips were (`before`) to where they are: moved with it, trimmed with
 * it, played at its speed, gone with it. The pieces of a sound cut by itself are trimmed as the one they were.
 */
function followClips(t: Timeline, before: ReadonlyMap<string, SceneSpan>, how: { headTrim?: { slots: ReadonlySet<string>; by: number }; speed?: { slot: string; from: number; to: number } } = {}): void {
  const after = spansIn(t);
  const kinOf = (s: TimelineSound) => `${s.clip} ${s.wordsOf}`;
  // When the first and the last piece of each sound started, once for them all: a long show has hundreds, followed at each step of a drag.
  const were = new Map<string, { first: number; last: number }>();
  for (const s of t.sounds) {
    if (!s.clip) continue;
    const kin = were.get(kinOf(s));
    were.set(kinOf(s), { first: Math.min(kin?.first ?? Infinity, s.start), last: Math.max(kin?.last ?? -Infinity, s.start) });
  }
  const headTrim = how.headTrim && Math.abs(how.headTrim.by) > 1e-6 ? how.headTrim : null;
  /** The sound changed, or false when it goes. */
  const follow = (s: TimelineSound): boolean => {
    const was = s.clip ? before.get(s.clip) : undefined;
    if (!was) return true;
    const now = after.get(s.clip!);
    if (!now) return false;
    const p = { ...s };
    const kin = were.get(kinOf(s))!;
    const follows = kin.first < p.start - 1e-6;
    const leads = kin.last > p.start + 1e-6;
    const shift = r3(now.start - was.start);
    const startAt = (at: number) => (s.start = r3(Math.max(0, at)));

    if (how.speed && how.speed.slot === s.clip) {
      const { from, to } = how.speed;
      startAt(now.start + (p.start - was.start) * (from / to));
      const room = p.start + p.duration <= was.start + was.seconds + FRAME ? now.start + now.seconds - s.start : Infinity;
      s.duration = r3(Math.max(0.01, Math.min((p.duration * p.rate) / to, room)));
      s.rate = to;
      return true;
    }

    if (headTrim?.slots.has(s.clip!)) {
      // A piece after another one first moves up into what was trimmed before it, or back by what was let out there.
      const moved = follows ? Math.max(-lagOf(p, was), -headTrim.by) : 0;
      const by = follows ? Math.max(0, headTrim.by + moved) : headTrim.by;
      if (leads && by > p.duration - SLIVER) return false;
      if (moved !== 0 && by <= 1e-6) startAt(p.start + shift + moved);
      else if (by > 0) {
        s.from = r3(Math.min(p.from + by * p.rate, Math.max(p.holds.from, p.holds.to - 0.01)));
        s.duration = r3(Math.max(0.01, Math.min(p.duration - by, (p.holds.to - s.from) / p.rate)));
        startAt(p.start + shift + moved);
      } else {
        const letOut = Math.min(-by, (p.from - p.holds.from) / p.rate);
        s.from = r3(p.from - letOut * p.rate);
        s.duration = r3(Math.min(p.duration + letOut, (p.holds.to - s.from) / p.rate));
        startAt(p.start + r3(shift - by - letOut));
      }
      return true;
    }

    if (Math.abs(shift) > 1e-6) startAt(p.start + shift);
    if (Math.abs(r3(now.seconds - was.seconds)) > 1e-6) {
      const room = now.seconds - lagOf(p, was);
      if (follows && room < SLIVER) return false;
      s.duration = r3(Math.max(0.01, Math.min(room, leads ? p.duration : (p.holds.to - p.from) / p.rate)));
    }
    return true;
  };
  t.sounds = t.sounds.filter(follow);
}

// ---- pins ---------------------------------------------------------------------------------------------------------

/** A clip held to a word of its own sound lets go, so an edit by hand isn't undone by where its sound says the word. */
function dropOwnWordPins(t: Timeline): void {
  for (const c of t.clips) {
    if (c.pin?.clip === undefined) continue;
    const own = slotsOf([c]);
    if (familyOf(t.sounds, c.pin.clip).some((s) => s.clip && own.includes(s.clip))) delete c.pin;
  }
}

/** Where a pin lands, and in which clip for a moment; null when what it holds to can't be found. */
function landing(pin: Pin, sounds: readonly TimelineSound[], leaves: readonly TimelineClip[]): { at: number; leaf?: TimelineClip } | null {
  if (!pin.heard) return null;
  const second = pin.edge === "start" ? pin.heard.start : pin.heard.end;
  const offset = pin.frames / FPS;
  if (pin.clip !== undefined) {
    const family = familyOf(sounds, pin.clip);
    if (family.length === 0) return null;
    const mid = (pin.heard.start + pin.heard.end) / 2;
    const plays = family.find((s) => mid >= s.from - 1e-9 && mid < playOf(s).to);
    if (plays) return { at: r3(playOf(plays).at(second) + offset) };
    // Cut or trimmed off: where the piece before it ends.
    const last = family.filter((s) => playOf(s).to <= mid).sort((a, b) => playOf(b).to - playOf(a).to)[0];
    return { at: r3((last ? last.start + last.duration : Math.min(...family.map((s) => s.start))) + offset) };
  }
  // A moment: in the clip it names, or in another piece of that footage, one that doesn't play the same stretch again.
  const home = leaves.find((l) => l.slot === pin.moment!.split("/")[0]);
  if (!home) return null;
  const EDGE = 1 / 60;
  const until = (l: TimelineClip) => l.head + l.seconds * l.rate;
  const pieces = [home, ...leaves.filter((l) => l !== home && home.plays && l.plays === home.plays && (until(l) <= home.head + EDGE || l.head >= until(home) - EDGE))];
  const into = (l: TimelineClip) => (second - l.head) / l.rate;
  const plays = pieces.find((l) => into(l) >= -EDGE && into(l) <= l.seconds + EDGE);
  const leaf = plays ?? home;
  const at = plays ? Math.max(0, Math.min(plays.seconds, into(plays))) : into(home) < 0 ? 0 : pieces.some((l) => l !== home && l.head > second) ? home.seconds : into(home);
  return { at: r3(leaf.start + r3(at + offset)), leaf };
}

/** What is held to a word or a moment put back on it, as the engine does after every edit. */
function settle(t: Timeline): void {
  const before = spansIn(t);
  const lengths = pinnedLengths(t);
  t.clips.forEach((c, i) => {
    if (Math.abs(lengths[i]! - c.seconds) <= 0.0005) return;
    const by = lengths[i]! - c.seconds;
    const last = isHolding(c) ? leafUnder(c, c.seconds).leaf : c;
    last.seconds = r3(Math.max(FRAME, last.seconds + by));
  });
  layOut(t, before);
  // The sound of a clip above goes with it, but for one that a clip of the main row is held to: each would push the other on.
  const held = new Set(t.clips.flatMap((c) => (c.pin?.clip === undefined ? [] : familyOf(t.sounds, c.pin.clip).map((s) => s.clip))));
  followClips(t, new Map([...before].filter(([slot, s]) => s.row !== undefined && !held.has(slot))));
  const leaves = allLeaves(t);
  for (const c of leaves) settleTexts(c, t.sounds, leaves);
}

/** How long each clip of the main row is with every pinned start on its word or moment: the ones before it take up the change, and the last ends with the voice. */
function pinnedLengths(t: Timeline): number[] {
  const lengths = t.clips.map((c) => c.seconds);
  const sum = (from: number, to: number) => lengths.slice(from, to).reduce((a, b) => a + b, 0);
  let from = 0;
  let voiced = false;
  for (let i = 1; i < t.clips.length; i++) {
    const { pin } = t.clips[i]!;
    if (!pin) continue;
    // The leaves as the lengths so far have them, a block's last one taking up its change.
    const tops = new Map<TimelineClip, number>();
    const leaves = t.clips.flatMap((c, top) =>
      leavesOf([c]).map(({ scene }, k, all) => {
        const into = scene.start - c.start;
        const leaf = { ...scene, start: sum(0, top) + into, seconds: k === all.length - 1 ? lengths[top]! - into : scene.seconds };
        tops.set(leaf, top);
        return leaf;
      }),
    );
    const lands = landing(pin, t.sounds, leaves);
    // Only a moment of a clip before this one says where it starts.
    if (!lands || (lands.leaf && tops.get(lands.leaf)! >= i)) continue;
    if (!pin.moment) voiced = true;
    const need = lands.at - sum(0, from);
    if (need < (i - from) * FRAME - 1e-6) continue;
    lengths[i - 1]! += need - sum(from, i);
    for (let k = i - 1; k > from && lengths[k]! < FRAME; k--) {
      lengths[k - 1]! -= FRAME - lengths[k]!;
      lengths[k] = FRAME;
    }
    from = i;
  }
  const voices = t.sounds.filter((s) => t.tracks.some((x) => x.voice && x.n === s.track));
  if (from > 0 && voiced && voices.length) {
    const last = lengths.length - 1;
    const left = Math.max(...voices.map((s) => s.start + s.duration)) - sum(0, last);
    if (left >= FRAME - 1e-6) lengths[last] = left;
  }
  return lengths.map(r3);
}

/** A clip's pinned texts on their words and moments, inside the clip, and its camera moves each up to the next. */
function settleTexts(c: TimelineClip, sounds: readonly TimelineSound[], leaves: readonly TimelineClip[]): void {
  for (const x of c.texts) {
    if (!x.pin && !x.pinEnd) continue;
    const head = x.pin && landing(x.pin, sounds, leaves);
    const tail = x.pinEnd && landing(x.pinEnd, sounds, leaves);
    const start = head ? r3(Math.min(Math.max(0, c.seconds - FRAME), Math.max(0, head.at - c.start))) : x.start;
    const duration = tail ? r3(Math.max(FRAME, Math.min(c.seconds, tail.at - c.start) - start)) : x.duration;
    Object.assign(x, { start, duration });
    if (!head || x.trimmedFrom === undefined) continue;
    // Held to its word it plays where that is, whatever a trim of the clip's start hid.
    delete x.trimmedFrom;
    if (x.hidden === "trimmed") delete x.hidden;
  }
  if (!c.texts.some((x) => x.camera && x.pin)) return;
  const moves = c.texts.filter((x) => x.camera && x.hidden === undefined).sort((a, b) => a.start - b.start);
  moves.forEach((x, i) => (x.duration = r3(Math.max(FRAME, (moves[i + 1]?.start ?? Math.max(c.seconds, x.start)) - x.start))));
}

// ---- rules the engine and the page call by themselves ----------------------------------------------------------------

/** What a range does to one scene, in its own seconds. */
export type SceneCut =
  | { slot: string; do: "remove" }
  | { slot: string; do: "head"; by: number }
  | { slot: string; do: "tail"; keep: number }
  | { slot: string; do: "through"; keep: number; from: number };

/**
 * The cut planned on the scenes as they lie end to end, `start` to `end` snapped to frames; a piece of
 * a scene left shorter than a frame goes with the range. Pure.
 */
export function planCut(scenes: readonly { slot: string; start: number; seconds: number }[], start: number, end: number, fps = FPS): SceneCut[] {
  const frame = 1 / fps;
  const cuts: SceneCut[] = [];
  for (const s of scenes) {
    const s0 = s.start;
    const s1 = s.start + s.seconds;
    if (s1 <= start + 1e-6 || s0 >= end - 1e-6) continue;
    const before = start - s0;
    const after = s1 - end;
    const keepsHead = before >= frame - 1e-6;
    const keepsTail = after >= frame - 1e-6;
    if (!keepsHead && !keepsTail) cuts.push({ slot: s.slot, do: "remove" });
    else if (!keepsHead) cuts.push({ slot: s.slot, do: "head", by: r3(end - s0) });
    else if (!keepsTail) cuts.push({ slot: s.slot, do: "tail", keep: r3(before) });
    else cuts.push({ slot: s.slot, do: "through", keep: r3(before), from: r3(end - s0) });
  }
  return cuts;
}

/** Where a copy of a clip can go (`TimelineClip.copies`): what its own film or a composition inside it plays is keyed by an id HyperFrames has once. */
export function copiesOf(s: { recording?: string; shot: string; scene?: string; composition?: string }, overlaid: boolean): TimelineClip["copies"] {
  if (s.scene || s.composition) return "nowhere";
  return s.recording && !s.shot && !overlaid ? "anywhere" : undefined;
}

type Holding = { slot: string; scenes?: Holding[] };
/** Every clip inside one, at any depth. */
const inside = <T extends { slot: string; scenes?: T[] }>(s: T): T[] => (s.scenes ?? []).flatMap((k) => [k, ...inside(k)]);
type Pasted = Pick<PasteItems, "clips" | "sounds">;

/** The names a paste asks for its clips and sounds, those of what comes with a clip among them. */
export const pasteAsked = ({ clips = [], sounds = [] }: Pasted): string[] => [...clips.flatMap((c) => [...(c.as !== undefined ? [c.as] : []), ...Object.values(c.names ?? {})]), ...sounds.flatMap((s) => s.as ?? [])];

/**
 * What everything a paste makes is called: as asked, else the name it has, or a free one like it. For each clip, the names
 * of it and the clips it holds (`clips`) and of the sounds linked to them (`linked`), by those they have. `sounds` as the
 * engine lists them. Null when a clip's `names` has one that doesn't come with it.
 */
export function pasteNames(
  { clips = [], sounds = [] }: Pasted,
  from: { clips: Holding[]; sounds: readonly { id: string; clip?: string | null }[] },
  taken: readonly string[],
): { clips: Map<string, string>[]; linked: Map<string, string>[]; sounds: string[] } | null {
  const used = [...taken, ...pasteAsked({ clips, sounds })];
  const name = (was: string, as: string | undefined): string => {
    const now = as ?? freeSlot(was, used);
    used.push(now);
    return now;
  };
  const slots = clips.map(({ slot, as, names }) => {
    const { scene } = findScene(from.clips, slot)!;
    return new Map([scene, ...inside(scene)].map((s) => [s.slot, name(s.slot, s === scene ? as : names?.[s.slot])]));
  });
  const linked = clips.map(({ names }, i) => new Map(from.sounds.filter((s) => s.clip && slots[i]!.has(s.clip)).map((s) => [s.id, name(s.id, names?.[s.id])])));
  if (clips.some(({ slot, names }, i) => Object.keys(names ?? {}).some((k) => k === slot || (!slots[i]!.has(k) && !linked[i]!.has(k))))) return null;
  return { clips: slots, linked, sounds: sounds.map((s) => name(s.id, s.as)) };
}

/** Whose words a copied sound's are: its own, or those of the first piece copied with it of the sound both were cut from. */
export const pastedWords = (sounds: readonly { id: string; wordsOf: string }[], linked: ReadonlyMap<string, string>, s: { wordsOf: string }): string => linked.get(sounds.find((x) => x.wordsOf === s.wordsOf && linked.has(x.id))!.id)!;

/** What a copied text is held to: the same word of the sound copied with its clip, or the same moment of a clip copied with it; null when neither came along. */
export function pastedPin(
  { clip, moment }: { clip?: string; moment?: string },
  slots: ReadonlyMap<string, string>,
  linked: ReadonlyMap<string, string>,
  sounds: readonly Pick<TimelineSound, "id" | "wordsOf" | "file" | "from">[],
): { clip?: string; moment?: string } | null {
  if (moment) {
    const home = moment.split("/")[0]!;
    return slots.has(home) ? { moment: `${slots.get(home)}${moment.slice(home.length)}` } : null;
  }
  const own = clip === undefined ? undefined : familyOf(sounds, clip).find((s) => linked.has(s.id));
  return own ? { clip: pastedWords(sounds, linked, own) } : null;
}

/** The track a sound of another composition goes on: its own when that is one of its kind or, for music, a new one; a voice on the first voice track; else a new one after the rest. */
export function pasteTrack(tracks: readonly { n: number; voice: boolean; locked?: boolean }[], { n, voice }: { n: number; voice: boolean }): number {
  const same = tracks.find((t) => t.n === n);
  if (same ? same.voice === voice && !same.locked : !voice) return n;
  const first = voice ? tracks.find((t) => t.voice && !t.locked) : undefined;
  return first?.n ?? (same ? Math.max(...tracks.map((t) => t.n)) + 1 : n);
}

/** Why recordings can't be put in as asked, whatever they are; null when they can. The engine says it to who asked. */
export function addAsks({ recordings, before, after, start, row, track }: AddRecordings): string | null {
  if (recordings.length === 0) return "Say which recordings to put in.";
  if (before !== undefined && after !== undefined) return "Clips go before one clip or after one: say `before` or `after`, not both.";
  if (start === undefined ? row !== undefined || track !== undefined : before !== undefined || after !== undefined) return "A place is `before` or `after` a clip of the main row, or a `start` with a `row` above or a sound `track`.";
  if (row !== undefined && track !== undefined) return "Recordings go in a `row` above or on a sound `track`, not both.";
  if (start !== undefined && !(Number.isFinite(start) && start >= 0)) return "Recordings go in at 0 s or later.";
  if (row !== undefined && !(Number.isInteger(row) && row >= 1 && row <= ROWS)) return `The rows above the main one are 1 to ${ROWS}.`;
  if (track !== undefined && !(Number.isInteger(track) && track >= 1 && track <= 99)) return "A track is A1 to A99.";
  return null;
}

/**
 * Why a recording, or this part of it, can't be put on a composition; null when it can. `soundOnly` says where: in a sound
 * row, or (false) as a clip. Unsaid is the end of the composition, where a sound alone goes on the voice track.
 */
export function addRefusal(rec: LibraryFacts, span?: RecordingSpan, soundOnly?: boolean): string | null {
  const { path, seconds } = rec;
  if (rec.missing) return `${path} is linked to ${rec.linked}, which isn't there now.`;
  if (soundOnly && !rec.voice) return `${path} has no sound to put in a sound row.`;
  if (rec.kind === "image") return span ? `${path} is a photo: it goes in whole, a part of its time means nothing.` : null;
  if (soundOnly === false && rec.kind !== "video") return `${path} is sound alone: it goes in a sound row, with \`start\` and \`track\`.`;
  if (!(seconds && seconds > 0) && (rec.kind === "video" || soundOnly !== undefined)) return `${path} has no length to play.`;
  if (!span) return null;
  if (!Number.isFinite(span.from) || !Number.isFinite(span.to) || span.from < 0 || span.to <= span.from) return `${path}: a span runs from a second of the recording to a later one, 0 or more.`;
  return seconds && span.to > seconds + 0.05 ? `${path} is ${r3(seconds)} s long: a span ends within it.` : null;
}

/** How long a photo is first shown, in seconds. It has no end of its own: a trim makes it as long as you like. */
export const PHOTO_SECONDS = 5;

/** How long a recording, or this part of it, plays once it's put in. */
export const playsFor = (rec: Pick<LibraryFacts, "kind" | "seconds">, span?: RecordingSpan): number => r3(span ? span.to - span.from : rec.kind === "image" ? PHOTO_SECONDS : (rec.seconds ?? 0));

/** The stretch cut from a recording for the sound of a part of it: a little more at either end, for a trim to let out. */
export const voiceWindow = ({ from, to }: RecordingSpan, seconds: number | null): RecordingSpan => ({ from: r3(Math.max(0, from - VOICE_MARGIN)), to: r3(Math.min(seconds ?? Infinity, to + VOICE_MARGIN)) });

/** Of the stretches of a recording a composition has sound files of, the one a new part of it plays: the first to begin that holds it all, the shortest of those. */
export const keptVoice = <T extends RecordingSpan>(held: readonly T[], { from, to }: RecordingSpan): T | null => held.filter((h) => from >= h.from - 0.001 && to <= h.to + 0.05).sort((a, b) => a.from - b.from || a.to - b.to)[0] ?? null;

/** The track the sound of a new clip goes on: the first voice track, else a new one after the rest. */
export const voiceTrack = (tracks: readonly { n: number; voice: boolean; locked?: boolean }[]): number => pasteTrack(tracks, { n: Math.max(0, ...tracks.map((t) => t.n)) + 1, voice: true });

/** Where clips of these lengths go in a row above, one after another from `start`: when each starts, and the lowest row from `row` with room for them all; else why not. */
export function placesAbove(lengths: readonly number[], { start, row }: { start: number; row?: number }, end: number, others: readonly (SceneSpan & { row?: number })[]): { starts: number[]; row: number } | string {
  let at = start;
  const clips = lengths.map((seconds) => {
    const c = { start: r3(at), seconds };
    at += seconds;
    return c;
  });
  const starts = liftedStarts(clips, end);
  if (!starts) return "they would start past the end of the main row";
  const free = Array.from({ length: ROWS }, (_, n) => n + 1).find((n) => n >= (row ?? 1) && !clips.some((c, i) => rowTaken(n, starts[i]!, c.seconds, others)));
  return free === undefined ? ROWS_FULL : { starts, row: free };
}

// ---- a text over cuts -----------------------------------------------------------------------------------------------

/** How far apart two moments can be and still be one: half a frame. */
const TOUCH = 1 / 60;

/** A clip as the places of texts are worked out from: any that plays something, of any row. */
export type TextClip = Pick<TimelineClip, "slot" | "start" | "seconds"> & { row?: number; texts: readonly TimelineText[] };

/** What the timeline shows as one text: pieces of one (`pieceOf`) that each start where the one before ends. Texts, by when they start. */
export function joined<T extends { from: number; to: number; pieceOf?: string }>(pieces: readonly T[]): T[][] {
  const texts: T[][] = [];
  const last = new Map<string, T[]>();
  for (const p of [...pieces].sort((a, b) => a.from - b.from)) {
    const before = p.pieceOf === undefined ? undefined : last.get(p.pieceOf);
    if (before && Math.abs(p.from - before.at(-1)!.to) <= TOUCH + 1e-6) before.push(p);
    else {
      texts.push([p]);
      if (p.pieceOf !== undefined) last.set(p.pieceOf, texts.at(-1)!);
    }
  }
  return texts;
}

interface Piece {
  slot: string;
  id: string;
  row?: number;
  from: number;
  /** Where it stops: no later than its clip. */
  to: number;
  pieceOf?: string;
  text: TimelineText;
}

const pieceIn = (c: TextClip, text: TimelineText): Piece => ({ slot: c.slot, id: text.id, ...(c.row === undefined ? {} : { row: c.row }), from: c.start + text.start, to: c.start + Math.min(c.seconds, text.start + text.duration), pieceOf: text.pieceOf, text });
/** Whether it ever shows: not one trimmed off with its clip, or past its end. */
const shows = (p: Piece) => p.text.hidden !== "trimmed" && p.to > p.from;
const allPieces = (clips: readonly TextClip[]) => clips.flatMap((c) => c.texts.flatMap((x) => (x.pieceOf === undefined || x.camera ? [] : [pieceIn(c, x)])));
/** The names the pieces of cut texts go by. */
export const textGroups = (clips: readonly TextClip[]): string[] => [...new Set(allPieces(clips).map((p) => p.pieceOf!))].sort();

/** A text's pieces that play, in order, and those of it a trim took off (`rest`), whichever of them is named; null when there is none. */
export function wholeText(clips: readonly TextClip[], { slot, id }: CueElementRef): { pieces: Piece[]; rest: Piece[] } | null {
  const clip = clips.find((c) => c.slot === slot);
  const text = clip?.texts.find((x) => x.id === id);
  if (!clip || !text) return null;
  const own = pieceIn(clip, text);
  if (text.pieceOf === undefined || text.camera) return { pieces: [own], rest: [] };
  const all = allPieces(clips).filter((p) => p.pieceOf === text.pieceOf);
  const named = (p: Piece) => p.slot === slot && p.id === id;
  const pieces = joined(all.filter(shows)).find((run) => run.some(named)) ?? [own];
  return { pieces, rest: all.filter((p) => !shows(p) && !named(p)) };
}

/** Every piece of the texts named, whichever piece names each. */
export function piecesNamed(clips: readonly TextClip[], texts: readonly CueElementRef[]): CueElementRef[] {
  const all = new Map(texts.flatMap((x) => wholeText(clips, x) ?? []).flatMap(({ pieces, rest }) => [...pieces, ...rest]).map(({ slot, id }) => [`${slot}:${id}`, { slot, id }]));
  return [...all.values()];
}

/** How long a text plays, all its pieces together. One that outlasts its clip goes on only where the video ends with it. */
export function textLength(clips: readonly TextClip[], x: CueElementRef): number {
  const { pieces } = wholeText(clips, x)!;
  const last = pieces.at(-1)!;
  const until = last.from + last.text.duration;
  const clip = clips.find((c) => c.slot === last.slot)!;
  const over = until > last.to && shows(last) && clip.start + clip.seconds < filmEnd(clips) - TOUCH;
  return r3((over ? last.to : until) - pieces[0]!.from);
}

const filmEnd = (clips: readonly TextClip[]) => clips.reduce((n, c) => (c.row === undefined ? Math.max(n, c.start + c.seconds) : n), 0);

/** Where a text lies, piece by piece, and what of it goes. The rules' `applyEdit` and the engine both write this. */
export interface TextPlan {
  /** What its pieces say they are of; absent when it is one. */
  pieceOf?: string;
  /** In order; `id` is one its clip has already, or a new one. `held` says which ends stay pinned as they were. */
  pieces: { slot: string; id: string; start: number; duration: number; trimmedFrom?: number; held: { start: boolean; end: boolean } }[];
  gone: CueElementRef[];
}

/**
 * A text over the clips from `start`, a piece on each it runs over: those of its `row` as long as one plays, then the main
 * row's. It starts before the video ends, and its last piece may outlast it.
 */
function over(clips: readonly TextClip[], { start, seconds, row }: { start: number; seconds: number; row?: number }) {
  const end = filmEnd(clips);
  const at = Math.max(0, Math.min(start, end - FRAME));
  const stop = at + seconds;
  const plays = (n: number | undefined, from: number) => playingAt(clips.filter((c) => c.row === n), from + TOUCH);
  const out: { clip: TextClip; start: number; duration: number; trimmedFrom?: number }[] = [];
  for (let from = at, above = row; ; ) {
    const clip = (above === undefined ? undefined : plays(above, from)) ?? plays(undefined, from);
    if (!clip) return out;
    above = clip.row;
    const until = clip.start + clip.seconds;
    const last = stop <= until + TOUCH || until >= end - TOUCH;
    const into = r3(Math.max(0, from - clip.start));
    // A later piece is the text cut into by its clip's start, as a split leaves it.
    out.push({ clip, start: into, duration: Math.max(0.001, r3((last ? stop : until) - (clip.start + into))), ...(out.length ? { trimmedFrom: r3(at - clip.start) } : {}) });
    if (last) return out;
    from = until;
  }
}

/** The pieces of a text laid out: on a clip that has one of it (`own`) under its id, on another under a free one. */
function laid(clips: readonly TextClip[], { slot, id, as }: CueElementRef & { as?: string }, at: { start: number; seconds: number; row?: number }, own: readonly Piece[], held: { start: boolean; end: boolean }): TextPlan {
  const pieces = over(clips, at).map(({ clip, ...times }, i, all) => {
    const name = own.find((p) => p.slot === clip.slot)?.id ?? (i === 0 ? as : undefined) ?? freeSlot(pastedText({ slot, id }, clip.slot), clip.texts.map((x) => x.id));
    return { slot: clip.slot, id: name, ...times, held: { start: held.start && i === 0, end: held.end && i === all.length - 1 } };
  });
  const stays = (p: Piece) => pieces.some((x) => x.slot === p.slot && x.id === p.id);
  const pieceOf = pieces.length > 1 ? (own.find((p) => p.pieceOf !== undefined)?.pieceOf ?? freeSlot(pieces[0]!.id, textGroups(clips))) : undefined;
  return { ...(pieceOf === undefined ? {} : { pieceOf }), pieces, gone: own.filter((p) => !stays(p)).map((p) => ({ slot: p.slot, id: p.id })) };
}

/**
 * A text moved or trimmed: `start` in seconds of the clip named, inside it or not, and `duration` the whole text's, each as
 * it is when left out. Null for one that would start before the video does, or that isn't there.
 */
export function planText(clips: readonly TextClip[], { slot, id, start, duration }: ElementTimes["edits"][number]): TextPlan | null {
  const whole = wholeText(clips, { slot, id });
  if (!whole) return null;
  const { pieces, rest } = whole;
  const first = pieces[0]!;
  const was = { start: first.from, seconds: textLength(clips, { slot, id }) };
  const at = start === undefined ? was.start : clips.find((c) => c.slot === slot)!.start + start;
  if (at < -1e-6) return null;
  const seconds = duration ?? was.seconds;
  const same = Math.abs(at - was.start) < TOUCH;
  const plan = laid(clips, { slot: first.slot, id: first.id }, { start: at, seconds, row: first.row }, [...pieces, ...rest], { start: same, end: Math.abs(at + seconds - was.start - was.seconds) < TOUCH });
  // Trimmed at its end alone, it still remembers what its clip's start cut off.
  if (same && first.text.trimmedFrom !== undefined && first.text.hidden === undefined) plan.pieces[0]!.trimmedFrom = first.text.trimmedFrom;
  return plan;
}

/** A copy of a text, `seconds` long, from a second of the timeline; named `as`, or like the one it is of. */
export const planCopy = (clips: readonly TextClip[], x: CueElementRef & { as?: string }, at: { start: number; seconds: number; row?: number }): TextPlan => laid(clips, x, at, [], { start: false, end: false });

/** Pieces an edit left apart, each with what it is a piece of now: the first text keeps the name, one after it gets its own, or none when it is whole. */
export function tornTexts(clips: readonly TextClip[]): (CueElementRef & { pieceOf?: string })[] {
  const pieces = allPieces(clips).filter(shows);
  const used = textGroups(clips);
  return [...used].flatMap((group) =>
    joined(pieces.filter((p) => p.pieceOf === group))
      .slice(1)
      .flatMap((text) => {
        const pieceOf = text.length > 1 ? freeSlot(group, used) : undefined;
        if (pieceOf !== undefined) used.push(pieceOf);
        return text.map(({ slot, id }) => ({ slot, id, ...(pieceOf === undefined ? {} : { pieceOf }) }));
      }),
  );
}

/** Where texts begin once an edit of their times is made, in the order it names them; null when it is refused. */
export function movedTexts(timeline: Timeline, edits: ElementTimes["edits"]): CueElementRef[] | null {
  try {
    return textTimes(structuredClone(timeline), edits);
  } catch (error) {
    if (error instanceof Refused) return null;
    throw error;
  }
}

/** A copied text's id on the clip it lands on, before one is found that is free there. */
export const pastedText = ({ slot, id }: CueElementRef, to: string): string => (slot === to ? id : renamedId(id, slot, to));

/** The clip (none of them holding others) that plays at a second of the timeline. */
export const playingAt = <T extends SceneSpan>(clips: readonly T[], at: number): T | undefined => clips.filter((c) => c.start <= at + 1e-6 && at < c.start + c.seconds - 1e-6).at(-1);

/** An id of a scene's file as it is once the file is another slot's. */
export const renamedId = (id: string, from: string, to: string): string => (id === from ? to : id.startsWith(`${from}-`) ? `${to}${id.slice(from.length)}` : `${to}-${id}`);

/** A slot none of `taken` is: `base`, else `base-2` and up. */
export function freeSlot(base: string, taken: readonly string[]): string {
  const name = base || "shot";
  // The caption track's id (HomeStudio#106) is never a scene's.
  const used = [...taken, "captions"];
  if (!used.includes(name)) return name;
  for (let n = 2; ; n++) if (!used.includes(`${name}-${n}`)) return `${name}-${n}`;
}

/** The order of `order` after `slot` is dragged to index `to`, the picked scenes with it (what the page's reorder asks of the engine); null when nothing moves. */
export function orderAfterMove(order: string[], slot: string, to: number, picked: ReadonlySet<string>): string[] | null {
  const block = picked.has(slot) && picked.size > 1 ? order.filter((x) => picked.has(x)) : [slot];
  if (block.length === 1) {
    const i = order.indexOf(slot);
    if (i < 0 || i === to || to < 0 || to >= order.length) return null;
    const next = order.filter((x) => x !== slot);
    next.splice(to, 0, slot);
    return next;
  }
  const target = order[to];
  if (!target || block.includes(target)) return null;
  const rest = order.filter((x) => !block.includes(x));
  rest.splice(rest.indexOf(target) + (to > order.indexOf(slot) ? 1 : 0), 0, ...block);
  return rest;
}

/** `clips` in `order`, packed from where the first one starts, each as long as it was: where the engine will put them, until it says. */
export function clipsInOrder<T extends { key: string; from: number; to: number }>(clips: T[], order: string[]): T[] {
  const by = new Map(clips.map((c) => [c.key, c]));
  if (order.length !== clips.length || !order.every((k) => by.has(k))) return clips;
  let at = Math.min(...clips.map((c) => c.from));
  return order.map((k) => {
    const c = by.get(k)!;
    const moved = { ...c, from: at, to: at + (c.to - c.from) };
    at = moved.to;
    return moved;
  });
}

// ---- comments -----------------------------------------------------------------------------------------------------

/** What a comment's place is worked out from: the clips that play something, in order, blocks opened. */
export type PlayedClip = Pick<TimelineClip, "slot" | "start" | "seconds" | "head" | "rate" | "plays">;

/** A timeline's clips as `commentsAfter` takes them; none for a brought-in project, whose comments stay where they are. */
export const playedIn = (t: Timeline): PlayedClip[] => (t.broughtIn ? [] : leavesOf(t.clips).map((l) => l.scene));

/**
 * Comments after an edit made `after` of `before` (829): each goes with the moment of footage it was pinned on, in its
 * clip or in the new piece a cut made of it. Its moment trimmed or cut off, it goes to the nearest frame its clip still
 * plays; its clip gone, to where the next one left starts. It keeps its length, inside the film. One that stays is the same object.
 */
export function commentsAfter<C extends { start: number; end: number }>(comments: readonly C[], before: readonly PlayedClip[], after: readonly PlayedClip[]): C[] {
  if (before.length === 0 || after.length === 0) return [...comments];
  const endOf = (c: PlayedClip) => c.start + c.seconds;
  const known = new Set(before.map((c) => c.slot));
  const place = (at: number): number => {
    const from = before.findIndex((c) => at < endOf(c) - 1e-6);
    // Past the film's end, or on it: it stays as far past.
    if (from < 0) return at + endOf(after.at(-1)!) - endOf(before.at(-1)!);
    const was = before[from]!;
    const same = after.find((c) => c.slot === was.slot);
    const moment = was.head + (at - was.start) * was.rate;
    const pieces = [...(same ? [same] : []), ...after.filter((c) => !known.has(c.slot) && c.plays !== undefined && c.plays === was.plays)];
    const holding = pieces.find((c) => moment >= c.head - 1e-6 && moment < c.head + c.seconds * c.rate - 1e-6);
    if (holding) return holding.start + (moment - holding.head) / holding.rate;
    if (same) return moment < same.head ? same.start : Math.max(same.start, endOf(same) - FRAME);
    const next = before.slice(from + 1).flatMap((c) => after.find((x) => x.slot === c.slot) ?? [])[0];
    return next ? next.start : Math.max(0, endOf(after.at(-1)!) - FRAME);
  };
  const total = endOf(after.at(-1)!);
  return comments.map((c) => {
    const start = r3(Math.max(0, place(c.start)));
    if (Math.abs(start - c.start) < 2e-3 && c.end <= total + 1e-6) return c;
    const end = r3(Math.max(start, Math.min(start + (c.end - c.start), Math.max(total, start))));
    return start === c.start && end === c.end ? c : { ...c, start, end };
  });
}
