import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";
import { type QueryClient, replaceEqualDeep, useQueryClient } from "@tanstack/react-query";
import type { AboveShot, AudioClip, AudioTrack, CommentsAnswer, CompositionDetail, CompositionShot, Cue, CueElement, ElementTimes, Footage } from "@homestudio/contract/api";
import { applyEdit, commentsAfter, freeSlot, type HandEdit, movedTexts, playedIn, renamedId, type Timeline, type TimelineClip, timelineOf, type TimelineSound, type TimelineText } from "@homestudio/contract/hand-edits";
import { findScene, isHolding, leafUnder, leavesOf, slotsOf } from "@homestudio/contract/scenes";
import { cameraTrackOf } from "@homestudio/runtime/camera-track";
import { api, explain, failedActions } from "@/lib/api";
import { r3, type Run } from "./composition-helpers";

/**
 * Editing by hand on the page (editor-by-hand 829): an edit is drawn the moment it is made, by the rules the engine is held
 * to (`@homestudio/contract/hand-edits`), then sent. A composition's edits go one at a time, in the order they were made,
 * whatever else changes it among them. The engine's answer is what the rest are drawn on, and what stays once nothing is
 * left to send; an edit it refuses is taken off again. Undo and Redo go the same way (editor-by-hand 830): the page keeps
 * the composition from before and after each of its edits, and draws the one asked for. The queue is the composition's, not
 * the page's: leaving the studio leaves nothing unsent, and closing the tab asks first.
 */

// ---- an edit drawn --------------------------------------------------------------------------------------------------

/** The composition as the page draws it with its clips, sounds and texts as `to` has them; what `to` leaves alone is the same object. `edit` is what made it, for the texts it puts on other clips. */
export function drawOn(detail: CompositionDetail, to: Timeline, edit?: HandEdit): CompositionDetail {
  const footage: Footage[] = [...detail.footage];
  const inside = (s: CompositionShot): CompositionShot[] => [s, ...(s.scenes ?? []).flatMap(inside)];
  /** Every clip as it was, a block's too: one lifted or brought down is looked for where it came from. */
  const all: CompositionShot[] = [...detail.shotsInOrder.flatMap(inside), ...(detail.above ?? []).map(({ row: _, over: _o, at: _a, ...shot }) => shot)];
  const look = edit?.do === "textTimes" ? movedLooks(detail, all, to, edit.edits) : undefined;
  /** The new half of a clip cut in two, which stands after the half it was cut from. */
  const halfOf = <S extends CompositionShot>(first: S, slot: string): S => {
    const plays = detail.source ? undefined : footage.find((f) => f.shot === first.slot);
    if (plays) footage.push({ ...plays, shot: slot });
    return pieceOf(first, slot);
  };
  /** The clips of a level that begins at `from`, on the shots it had. */
  const level = (clips: readonly TimelineClip[], was: CompositionShot[], from: number): CompositionShot[] => {
    const out: CompositionShot[] = [];
    for (const c of clips) {
      const shot = was.find((s) => s.slot === c.slot) ?? all.find((s) => s.slot === c.slot) ?? halfOf(out.at(-1)!, c.slot);
      const drawn = shotAt(shot, c, r3(c.start - from), !detail.source, look);
      out.push(isHolding(c) ? changed(drawn, { scenes: level(c.scenes, shot.scenes ?? [], c.start) }) : drawn);
    }
    return alike(out, was);
  };
  const shotsInOrder = level(to.clips, detail.shotsInOrder, 0);
  const wasAbove = detail.above ?? [];
  const nowAbove: AboveShot[] = [];
  for (const c of to.above ?? []) {
    const place = { row: c.row, over: c.over, at: c.at };
    const lifted = all.find((s) => s.slot === c.slot);
    const own = wasAbove.find((s) => s.slot === c.slot) ?? (lifted ? { ...lifted, ...place } : halfOf(nowAbove.at(-1)!, c.slot));
    nowAbove.push(changed(shotAt(own, c, r3(c.start), !detail.source, look), place));
  }
  const above = alike(nowAbove, wasAbove);
  const { clips, tracks } = detail.audio;
  const { above: _, ...rest } = detail;
  return {
    ...rest,
    shotsInOrder,
    ...(above.length ? { above } : {}),
    footage: alike(footage, detail.footage),
    audio: {
      ...detail.audio,
      clips: alike(to.sounds.map((s) => soundAt(clips, s)), clips),
      tracks: alike(to.tracks.map((t) => tracks.find((x) => x.n === t.n) ?? newTrack(t.n, t.voice)), tracks),
    },
    seconds: r3(shotsInOrder.reduce((end, s) => Math.max(end, s.start + s.seconds), 0)),
    shots: shotsInOrder.length,
  };
}

/** `was` when `now` holds the very same things, so what reads it isn't drawn again. */
const alike = <T,>(now: T[], was: T[]): T[] => (now.length === was.length && now.every((x, i) => x === was[i]) ? was : now);

/** `was` with these fields, `undefined` taking one away; `was` itself when nothing is different. */
function changed<T extends object>(was: T, fields: Partial<T>): T {
  const keys = Object.keys(fields) as (keyof T)[];
  if (keys.every((k) => was[k] === fields[k])) return was;
  const now = { ...was, ...fields };
  for (const k of keys) if (fields[k] === undefined) delete now[k];
  return now;
}

function pieceOf<S extends CompositionShot>(first: S, slot: string): S {
  const { anchor: _, ...same } = first;
  const named = <T extends { id: string }>(x: T): T => ({ ...x, id: renamedId(x.id, first.slot, slot) });
  return { ...same, slot, elements: first.elements.map(named), cues: first.cues.map(named) } as S;
}

/** What a text new to a clip looks like: that of the one it was moved from, or is a piece of. */
type LookOf = (slot: string, x: TimelineText) => { element: CueElement; cue?: Cue } | undefined;

function movedLooks(detail: CompositionDetail, shots: readonly CompositionShot[], to: Timeline, edits: ElementTimes["edits"]): LookOf {
  const looks = new Map<string, ReturnType<LookOf>>();
  const clips = new Map(leavesOf<TimelineClip>([...to.clips, ...(to.above ?? [])]).map((l) => [l.scene.slot, l.scene]));
  movedTexts(timelineOf(detail), edits)?.forEach(({ slot, id }, i) => {
    // One moved twice is by then where the first move put it.
    const [from, name] = [edits[i]!.slot, edits[i]!.id];
    const shot = shots.find((s) => s.slot === from);
    const element = shot?.elements.find((e) => e.id === name);
    const look = element ? { element, cue: shot!.cues.find((q) => q.id === name) } : looks.get(`${from}:${name}`);
    const pieceOf = clips.get(slot)?.texts.find((x) => x.id === id)?.pieceOf;
    looks.set(`${slot}:${id}`, look);
    if (pieceOf !== undefined) looks.set(pieceOf, look);
  });
  return (slot, x) => looks.get(`${slot}:${x.id}`) ?? (x.pieceOf === undefined ? undefined : looks.get(x.pieceOf));
}

function shotAt<S extends CompositionShot>(shot: S, c: TimelineClip, start: number, ours: boolean, look?: LookOf): S {
  const texts = new Map(c.texts.map((x) => [x.id, x]));
  const came = look ? c.texts.flatMap((x) => (shot.elements.some((e) => e.id === x.id) ? [] : [{ id: x.id, look: look(c.slot, x) }])) : [];
  const elements = alike([...shot.elements, ...came.flatMap(({ id, look }) => (look ? [{ ...look.element, id }] : []))].flatMap((e) => (texts.has(e.id) ? [elementAt(e, texts.get(e.id)!)] : [])), shot.elements);
  const cues = alike(
    [...shot.cues, ...came.flatMap(({ id, look }) => (look?.cue ? [{ ...look.cue, id }] : []))].flatMap((q) => {
      const x = texts.get(q.id);
      return x ? [changed(q, { start: x.start, duration: x.duration })] : [];
    }),
    shot.cues,
  );
  const held = shot.hold === undefined || c.footageSeconds === undefined ? 0 : r3(c.seconds - (c.footageSeconds - c.head) / c.rate);
  return changed<CompositionShot>(shot, {
    start,
    seconds: c.seconds,
    head: c.head,
    rate: c.rate,
    elements,
    cues,
    ...(elements !== shot.elements && ours ? { camera: cameraTrackOf(elements) } : {}),
    ...(c.pin ? {} : { anchor: undefined }),
    ...(shot.hold === undefined ? {} : { hold: held > 0.001 ? held : undefined }),
  }) as S;
}

function elementAt(e: CueElement, x: TimelineText): CueElement {
  const trimmed = x.trimmedFrom === undefined ? undefined : String(x.trimmedFrom);
  const props = changed(e.props, { hidden: x.hidden, "trimmed-from": trimmed } as unknown as Record<string, string>);
  return changed(e, { start: x.start, duration: x.duration, props, pieceOf: x.pieceOf, ...(x.pin ? {} : { anchor: undefined }), ...(x.pinEnd ? {} : { anchorEnd: undefined }) });
}

function soundAt(clips: readonly AudioClip[], s: TimelineSound): AudioClip {
  const own = clips.find((c) => c.id === s.id);
  // A piece cut off a sound plays on with its gain and all.
  const c = own ?? { ...clips.find((x) => x.wordsOf === s.wordsOf && x.file === s.file)!, id: s.id };
  const holds = c.holds && (c.holds.from !== s.holds.from || c.holds.to !== s.holds.to) ? s.holds : c.holds;
  return changed(c, {
    track: s.track,
    start: s.start,
    duration: s.duration,
    // Its file as the page knows it, until the engine cuts it again.
    mediaStart: r3(s.from - (c.fileFrom ?? 0)),
    rate: s.rate === 1 ? undefined : s.rate,
    clip: s.clip ?? (c.clip === undefined ? undefined : null),
    unmatched: s.clip === undefined ? true : undefined,
    holds,
  });
}

const newTrack = (n: number, voice: boolean): AudioTrack => ({ n, id: `track-a${n}`, label: voice ? "Voice" : `A${n}`, volume: 1, muted: false, solo: false, hidden: false, voice, duck: false });

// ---- an edit sent ---------------------------------------------------------------------------------------------------

/** What an edit asks of the engine: one call, one Undo. */
export function send(name: string, edit: HandEdit): Promise<CompositionDetail> {
  switch (edit.do) {
    case "move":
      return api.setOrder(name, edit.order, edit.within);
    case "trimStart":
      return api.setHead(name, edit.slot, edit.head);
    case "trimEnd":
      return api.setSceneLength(name, edit.slot, edit.seconds);
    case "speed":
      return api.setSpeed(name, edit.slot, edit.rate);
    case "delete": {
      const { do: _, ...items } = edit;
      return api.removeItems(name, items);
    }
    case "split": {
      const { do: _, slot, ...how } = edit;
      return api.splitScene(name, slot, how);
    }
    case "splitSound": {
      const { do: _, id, ...how } = edit;
      return api.splitAudioClip(name, id, how);
    }
    case "lift": {
      const { do: _, ...clips } = edit;
      return api.liftClips(name, clips);
    }
    case "lower": {
      const { do: _, ...clips } = edit;
      return api.lowerClips(name, clips);
    }
    case "moveAbove": {
      const { do: _, ...clips } = edit;
      return api.moveAbove(name, clips);
    }
    case "paste": {
      const { do: _, source: _s, ...items } = edit;
      return api.pasteItems(name, items);
    }
    case "add": {
      const { do: _, library: _l, ...add } = edit;
      return api.addRecordings(name, add);
    }
    case "moveSound":
    case "trimSound": {
      const { do: _, id, ...to } = edit;
      return api.editAudioClip(name, id, to);
    }
    case "link":
      return api.linkAudioClip(name, edit.id, edit.clip);
    case "unlink":
      return api.unlinkAudioClip(name, edit.id);
    case "textTimes":
      return api.setTimes(name, edit.edits);
    case "cutRange":
      return api.cutRange(name, { start: edit.start, end: edit.end });
  }
}

/** A split with its new pieces named, so the page can go on editing them before the engine has made them. */
export function named(t: Timeline, edit: HandEdit): HandEdit {
  if (edit.do !== "split" && edit.do !== "splitSound") return edit;
  if (edit.next !== undefined) return edit;
  const ids = new Set(t.sounds.map((s) => s.id));
  if (edit.do === "splitSound") {
    const made = applyEdit(t, edit).sounds.find((s) => !ids.has(s.id));
    return made ? { ...edit, next: made.id } : edit;
  }
  const above = t.above ?? [];
  const found = findScene(t.clips, edit.slot) ?? findScene<TimelineClip>(above, edit.slot);
  if (!found) return edit;
  const inBlock = isHolding(found.scene) || found.path.length > 0;
  const leaf = isHolding(found.scene) ? leafUnder(found.scene, edit.at).leaf : found.scene;
  const next = freeSlot(leaf.slot, [...slotsOf(t.clips), ...slotsOf<TimelineClip>(above), ...t.sounds.flatMap((s) => [s.id, s.wordsOf])]);
  const split: HandEdit = { ...edit, next };
  // A block's one sound is cut where its clips meet as well, and those pieces have no name to give.
  if (inBlock) return split;
  const nextSounds: Record<string, string> = {};
  for (const made of applyEdit(t, split).sounds) {
    if (ids.has(made.id)) continue;
    const from = t.sounds.find((s) => s.wordsOf === made.wordsOf && s.track === made.track && s.start < made.start && s.start + s.duration > made.start);
    if (from) nextSounds[from.id] = made.id;
  }
  return Object.keys(nextSounds).length ? { ...split, nextSounds } : split;
}

/** Whether an imported finished video has to be made editable first: its scenes stay as they came, and only their ends, its texts and its sound can be changed. */
export function needsAdopting(edit: HandEdit): boolean {
  switch (edit.do) {
    case "delete":
      return !!edit.slots?.length;
    case "paste":
      return !!edit.clips?.length;
    case "add":
      return edit.track === undefined;
    case "trimEnd":
    case "textTimes":
    case "splitSound":
    case "moveSound":
    case "trimSound":
    case "unlink":
      return false;
    default:
      return true;
  }
}

// ---- the queue ------------------------------------------------------------------------------------------------------

/** What the page draws while edits are on their way; `detail` null once none are, and then the composition as read is the one. */
export interface Drawn {
  detail: CompositionDetail | null;
  /** The comments moved with their clips; null when none are on their way, or they weren't read yet. */
  comments: CommentsAnswer | null;
  /** The composition's last change when the first of them was made: what is read of a change waits for the last. */
  head: string | null;
  /** How many changes are still to be answered. */
  waiting: number;
  /** They have taken more than a second. */
  slow: boolean;
}
const NOTHING: Drawn = { detail: null, comments: null, head: null, waiting: 0, slow: false };
/** How long edits are on their way before the page says "saving". */
const SLOW = 1000;

type Step = "undo" | "redo";

interface Entry {
  /** The change it makes, as Undo names it until the engine has. */
  id: string;
  /** An Undo or a Redo, and the change it was asked to take back or bring again: refused, there is nothing left of it to take back. */
  step?: { way: Step; of: string | undefined };
  /** The edit as it is on this timeline; none for a change the page can't draw. */
  edit?: (on: Timeline) => HandEdit;
  send: (on: Timeline | null) => Promise<unknown>;
  /** A change of the comments, answered with them instead of the composition. */
  beside?: boolean;
  done: (answer: unknown) => void;
  failed: (error: unknown) => void;
}

/** The composition as drawn after some of its changes. */
interface At {
  detail: CompositionDetail;
  timeline: Timeline;
  comments: CommentsAnswer | null;
}
/** How many of its last changes the page can take back or bring again at once. */
const KNOWN = 50;
/** The words for a change the engine hasn't named yet. */
const UNNAMED = "the last change";

let made = 0;

/** One composition's changes, in order. */
export class HandQueue {
  private entries: Entry[] = [];
  private running = false;
  /** The engine's last answer, which the edits still to be answered are drawn on. */
  private base: CompositionDetail | null = null;
  private baseTimeline: Timeline | null = null;
  private baseComments: CommentsAnswer | null = null;
  private tip: At | null = null;
  /** The composition before and after each change the page saw made, by the engine's id for it. */
  private known = new Map<string, { before: At; after: At }>();
  private answered = false;
  private broke = false;
  /** The last thing answered was a change of the comments: what Undo takes back now has no name here. */
  private unnamed = false;
  private slowly: ReturnType<typeof setTimeout> | undefined;
  private listeners = new Set<() => void>();
  private drawn = NOTHING;
  /** The page open on it: told as the last answer lands, before it is drawn. */
  landed: (() => void) | null = null;
  /** The open composition that holds this one, which follows its changes. */
  outer: string | null = null;

  constructor(
    private readonly client: QueryClient,
    private readonly name: string,
  ) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly now = () => this.drawn;

  /** An edit by hand: drawn now, sent when those before it are answered. The answer, or it throws. */
  edit(made: HandEdit): Promise<CompositionDetail> {
    this.begin();
    const on = this.tip?.timeline;
    const edit = on ? named(on, made) : made;
    let as = (_: Timeline) => edit;
    if (edit.do === "trimSound" && edit.mediaStart !== undefined) {
      // The page gives seconds of the file it knows; an edit still on its way may have the engine cut that file again.
      const from = edit.mediaStart + (this.tip?.detail.audio.clips.find((c) => c.id === edit.id)?.fileFrom ?? 0);
      as = (t) => ({ ...edit, mediaStart: r3(Math.max(0, from - (t.sounds.find((s) => s.id === edit.id)?.holds.from ?? 0))) });
    }
    return this.add({ edit: as, send: (t) => send(this.name, t ? as(t) : edit) }) as Promise<CompositionDetail>;
  }

  /** Any other change of the composition, in its turn. */
  work(work: () => Promise<CompositionDetail>): Promise<CompositionDetail> {
    this.begin();
    return this.add({ send: work }) as Promise<CompositionDetail>;
  }

  /** A change of its comments, in its turn. */
  beside(work: () => Promise<CommentsAnswer>): Promise<CommentsAnswer> {
    this.begin();
    return this.add({ send: work, beside: true }) as Promise<CommentsAnswer>;
  }

  /** Undo or Redo, in its turn, drawn now when the page knows what was there; null when there is nothing to take back or bring again. */
  step(way: Step, work: () => Promise<CompositionDetail>): Promise<CompositionDetail | null> {
    const history = (this.tip?.detail ?? this.client.getQueryData<CompositionDetail>(this.detailKey))?.history;
    if (!history?.[way]) return Promise.resolve(null);
    this.begin();
    return this.add({ step: { way, of: nextOf(history, way) }, send: work }) as Promise<CompositionDetail | null>;
  }

  private get detailKey() {
    return ["composition", this.name];
  }
  private get commentsKey() {
    return ["comments", this.name];
  }

  /** The first change after none: drawn on the composition as it was last read. */
  private begin(): void {
    if (this.base || this.entries.length) return;
    this.baseComments = this.client.getQueryData<CommentsAnswer>(this.commentsKey) ?? null;
    this.rebase(this.client.getQueryData<CompositionDetail>(this.detailKey) ?? null);
    this.answered = this.broke = this.unnamed = false;
  }

  private rebase(detail: CompositionDetail | null): void {
    this.base = detail;
    this.baseTimeline = detail && timelineOf(detail);
    this.tip = this.at;
  }

  /** The composition as the engine last answered it. */
  private get at(): At | null {
    return this.base && { detail: this.base, timeline: this.baseTimeline!, comments: this.baseComments };
  }

  private add(entry: Omit<Entry, "id" | "done" | "failed">): Promise<unknown> {
    return new Promise((done, failed) => {
      const first = this.entries.length === 0;
      this.entries.push({ ...entry, id: `mine-${++made}`, done, failed });
      if (first) {
        window.addEventListener("beforeunload", ask);
        clearTimeout(this.slowly);
        this.slowly = setTimeout(() => this.show({ ...this.drawn, slow: true }), SLOW);
      }
      this.draw(this.drawn.slow && !first);
      if (!this.running) void this.pump();
    });
  }

  /** The edits still to be answered, drawn one after another on the last answer. */
  private draw(slow: boolean): void {
    let at = this.at;
    if (at) {
      const steps = new Map(this.known);
      for (const e of this.entries) {
        if (e.step) {
          at = this.stepped(at, e.step.way, steps);
          continue;
        }
        const before: At = at;
        const drawn = this.edited(before, e);
        // What Undo would take back is this now, and there is nothing to bring again.
        at = { ...drawn, detail: { ...drawn.detail, history: { head: headOf(before.detail), undo: UNNAMED, undoId: e.id, redo: null, redos: [] } } };
        steps.set(e.id, { before, after: at });
      }
      this.tip = at;
    }
    const comments = at ? at.comments : this.baseComments;
    this.show({ detail: this.tip?.detail ?? null, comments, head: this.drawn.waiting ? this.drawn.head : headOf(this.base), waiting: this.entries.length, slow });
  }

  /** An edit made to it, by the rules; the same when the page can't tell what it makes. */
  private edited(at: At, e: Entry): At {
    const edit = e.edit?.(at.timeline);
    // What a paste copies or an add brings isn't on a timeline whole (its film, its look): it is drawn with the engine's answer.
    if (!edit || edit.do === "paste" || edit.do === "add") return at;
    const timeline = applyEdit(at.timeline, edit);
    return timeline === at.timeline ? at : { detail: drawOn(at.detail, timeline, edit), timeline, comments: follow(at.comments, at.timeline, timeline) };
  }

  /** Its last change taken back, or brought again; the same when the page doesn't know what was there. */
  private stepped(at: At, way: Step, steps: ReadonlyMap<string, { before: At; after: At }>): At {
    const { history, player } = at.detail;
    if (!history?.[way]) return at;
    const id = nextOf(history, way);
    const redos = history.redos ?? [];
    const to = steps.get(id ?? "")?.[way === "undo" ? "before" : "after"];
    const left = way === "undo" ? [{ id: id ?? "", label: history.undo! }, ...redos] : redos.slice(1);
    const next = way === "redo" ? { undo: history.redo, undoId: id } : { undo: to ? (to.detail.history?.undo ?? null) : history.undo, undoId: to?.detail.history?.undoId };
    // What the player plays, and the change the panels last read, stay the last answer's.
    return { ...(to ?? at), comments: to?.comments ?? at.comments, detail: { ...(to ?? at).detail, player, history: { head: history.head, ...next, redo: left[0]?.label ?? null, redos: left } } };
  }

  /** An answer taken as the composition: what the change it answers left behind is kept for Undo and Redo. */
  private take(answer: CompositionDetail, entry: Entry): void {
    const was = this.at;
    // What is the same in both stays the same object: less to draw again, and less to keep.
    this.rebase(replaceEqualDeep(was?.detail, answer));
    if (!was) return;
    const [before, after] = [was.detail.history, answer.history];
    const undone = !!before?.undoId && after?.redos?.[0]?.id === before.undoId;
    if (entry.edit) this.baseComments = follow(was.comments, was.timeline, this.baseTimeline!);
    else if (undone) this.baseComments = this.known.get(before.undoId!)?.before.comments ?? was.comments;
    else this.baseComments = this.known.get(after?.undoId ?? "")?.after.comments ?? was.comments;
    const now = (this.tip = this.at!);
    if (undone) this.know(before.undoId!, { before: now, after: was });
    else if (after?.undoId && after.undoId !== before?.undoId && (!after.redos?.length || before?.redos?.[0]?.id === after.undoId)) this.know(after.undoId, { before: was, after: now });
    // It changed nothing, so the engine kept nothing of it.
    else if (!entry.step && after?.undoId && after.undoId === before?.undoId) this.forget(entry.id);
  }

  private know(id: string, states: { before: At; after: At }): void {
    this.known.delete(id);
    this.known.set(id, states);
    if (this.known.size > KNOWN) this.known.delete(this.known.keys().next().value!);
  }

  /** The Undos and Redos asked of a change that wasn't made aren't sent: they would take back the one before it. */
  private forget(id: string | undefined): void {
    if (id === undefined) return;
    const idle = this.entries.filter((e, i) => i > 0 && e.step?.of === id);
    this.entries = this.entries.filter((e) => !idle.includes(e));
    for (const e of idle) e.done(null);
  }

  private show(drawn: Drawn): void {
    this.drawn = drawn;
    for (const listener of [...this.listeners]) listener();
  }

  private async pump(): Promise<void> {
    this.running = true;
    while (this.entries.length) {
      const entry = this.entries[0]!;
      let settle: () => void;
      try {
        const answer = await entry.send(this.baseTimeline);
        if (entry.beside) {
          this.baseComments = answer as CommentsAnswer;
          // It is what Undo takes back now, under a name its answer doesn't say.
          const history = this.base?.history;
          if (history) this.rebase({ ...this.base!, history: { head: history.head, undo: UNNAMED, redo: null } });
          this.unnamed = true;
        } else {
          this.take(answer as CompositionDetail, entry);
          this.answered = true;
          this.unnamed = false;
        }
        settle = () => entry.done(answer);
      } catch (error) {
        this.broke = true;
        // The page open on it says why by the timeline; with none open the app's own notice does.
        if (this.landed && !entry.beside) failedActions.saidHere(error);
        this.forget(entry.step ? entry.step.of : entry.id);
        settle = () => entry.failed(error);
      }
      this.entries.shift();
      if (this.entries.length) this.draw(this.drawn.slow);
      else await this.finish();
      settle();
    }
    this.running = false;
  }

  /** Nothing is left to send: the last answer is the composition. */
  private async finish(): Promise<void> {
    const reading = [this.detailKey, this.commentsKey].filter((queryKey) => this.client.getQueryState(queryKey)?.fetchStatus === "fetching");
    // A read begun before the last answer would bring back what was there before it: it is asked again instead.
    await Promise.all(reading.map((queryKey) => this.client.cancelQueries({ queryKey, exact: true })));
    // An edit made in between: it is drawn on this answer, and its own is the last.
    if (this.entries.length) return this.draw(this.drawn.slow);
    window.removeEventListener("beforeunload", ask);
    clearTimeout(this.slowly);
    const { base, baseComments, answered, broke, unnamed } = this;
    if (baseComments) this.client.setQueryData(this.commentsKey, baseComments);
    if (base && answered) {
      const before = this.client.getQueryData<CompositionDetail>(this.detailKey);
      this.landed?.();
      this.client.setQueryData(this.detailKey, base);
      // What the framing reads is what the player plays.
      if (!before?.player || before.player.version !== base.player?.version) void this.client.invalidateQueries({ queryKey: ["framing", this.name] });
      // A word edit, or its undo, changes the words (HomeStudio#73).
      void this.client.invalidateQueries({ queryKey: ["transcript", this.name] });
      // The open composition holding this one followed the change (HomeStudio#115): its scene may be longer now.
      if (this.outer) void this.client.invalidateQueries({ queryKey: ["composition", this.outer], exact: true });
    } else if (base && unnamed) this.client.setQueryData(this.detailKey, base);
    this.baseComments = null;
    this.rebase(null);
    this.show(NOTHING);
    for (const queryKey of broke ? [this.detailKey, this.commentsKey] : unnamed ? [this.detailKey, ...reading] : reading) void this.client.invalidateQueries({ queryKey, exact: true });
  }
}

/** The browser's own question before a tab with edits still to send is closed. */
function ask(e: BeforeUnloadEvent): void {
  e.preventDefault();
  e.returnValue = "";
}

/** The change Undo would take back, or Redo bring again; undefined when it isn't known by an id. */
const nextOf = (history: NonNullable<CompositionDetail["history"]>, way: Step) => (way === "undo" ? history.undoId : history.redos?.[0]?.id) || undefined;

const headOf = (d: CompositionDetail | null) => d?.history?.head ?? null;

function follow(answer: CommentsAnswer | null, before: Timeline, after: Timeline): CommentsAnswer | null {
  return answer && { ...answer, comments: commentsAfter(answer.comments, playedIn(before), playedIn(after)) };
}

const queues = new WeakMap<QueryClient, Map<string, HandQueue>>();
/** The queue of a composition, the same one whichever page asks. */
export function queueOf(client: QueryClient, name: string): HandQueue {
  const all = queues.get(client) ?? queues.set(client, new Map()).get(client)!;
  return all.get(name) ?? all.set(name, new HandQueue(client, name)).get(name)!;
}

// ---- the page's hold on it ------------------------------------------------------------------------------------------

export type EditByHand = (edit: HandEdit) => Promise<CompositionDetail | null>;
export type StepByHand = (way: Step, work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>;
export type Beside = (work: () => Promise<CommentsAnswer>) => Promise<CommentsAnswer>;

/**
 * A composition's changes from the page: `edit` for one by hand, `step` for Undo and Redo, `run` for any other, each null when
 * refused (`refused` is told why; null as a new one is made). `landed` runs as the last answer takes the drawn one's place.
 */
export function useHandEdits({ name, outer, landed, refused }: { name: string; outer: string | null; landed: () => void; refused: (why: string | null) => void }): { drawn: Drawn; edit: EditByHand; step: StepByHand; run: Run; beside: Beside } {
  const queue = queueOf(useQueryClient(), name);
  const drawn = useSyncExternalStore(queue.subscribe, queue.now);
  useLayoutEffect(() => {
    queue.outer = outer;
    queue.landed = landed;
    return () => void (queue.landed = null);
  }, [queue, outer, landed]);
  const said = useCallback(
    <T extends CompositionDetail | null>(work: Promise<T>) => {
      refused(null);
      return work.catch((e: unknown) => {
        refused(explain(e).detail);
        return null;
      });
    },
    [refused],
  );
  const edit = useCallback<EditByHand>((e) => said(queue.edit(e)), [queue, said]);
  const step = useCallback<StepByHand>((way, work) => said(queue.step(way, work)), [queue, said]);
  const run = useCallback<Run>((work) => said(queue.work(work)), [queue, said]);
  const beside = useCallback<Beside>((work) => queue.beside(work), [queue]);
  return { drawn, edit, step, run, beside };
}
