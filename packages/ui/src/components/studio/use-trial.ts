import { useEffect, useMemo, useRef, useState } from "react";
import type { CompositionDetail, CompositionShot } from "@homestudio/contract/api";
import { applyEdit, type HandEdit, type Timeline, timelineOf } from "@homestudio/contract/hand-edits";
import { placedLeaves } from "@homestudio/contract/scenes";
import { sceneCues } from "./lanes";
import type { ClipEnd } from "./lanes/host";
import { clipInDocument, filmsIn, PaintedFilms, playingAt, windTo } from "./films";
import type { PlayerElement } from "./project-panels";
import { everyClip, type SceneLevel, sceneLevel, seamsOf, subtreeLeaves } from "./scene-level";
import { type TrackClip, type TrackCue, useStable } from "./tracks";
import { drawOn } from "./use-hand-edits";

/** The first or last scene playing footage in a clip, itself when it holds none. */
const leafAt = (detail: CompositionDetail, { slot, end }: ClipEnd): CompositionShot | undefined => {
  const under = placedLeaves(everyClip(detail)).filter((l) => l.slot === slot || l.path?.includes(slot));
  return end === "head" ? under[0] : under.at(-1);
};

/** What the picture is to show: a second of the player's document, and a film to wind to a moment no second of it plays. */
interface Spot {
  time: number;
  wind?: { film: HTMLVideoElement; second: number };
}

/** `was` with its times as they are now; the same object when they are. */
const timed = <T extends { from: number; to: number }>(was: T, from: number, to: number): T => (was.from === from && was.to === to ? was : { ...was, from, to });

/** The clips drawn where `scenes` have them, a holder's seams too: those of every row, as one held over another row stays drawn by its own. */
const retimed = (clips: TrackClip[], scenes: readonly CompositionShot[], fps: number): TrackClip[] => {
  const bySlot = new Map(scenes.map((s) => [s.slot, s]));
  return clips.map((c) => {
    const s = bySlot.get(c.key);
    if (!s) return c;
    const at = timed(c, Math.round(s.start * fps), Math.round((s.start + s.seconds) * fps));
    return at === c || !c.seams ? at : { ...at, seams: seamsOf(s, fps) };
  });
};

/**
 * A clip's edge while it is dragged (editor-by-hand 831): the timeline as the edit would leave it, made by the same rules the
 * edit is drawn by when it's let go (`applyEdit`, `drawOn`), so the later clips, their texts and every linked sound go along;
 * and the picture at that edge. Nothing is sent. The document in the player is still the one from before: a frame it plays is
 * shown by going there, one of footage let out by winding that clip's film.
 *
 * Clips carried along (832) are tried the same (`drawEdit`, `showTrial`), and the picture is left alone: it may be playing.
 */
export function useTrial({
  detail,
  level,
  clips,
  upper,
  cues,
  fps,
  locked,
  player,
  playhead,
  shift,
  peek,
}: {
  detail: CompositionDetail;
  level: SceneLevel;
  clips: TrackClip[];
  /** The clips of the rows above the main one. */
  upper: TrackClip[];
  cues: TrackCue[];
  fps: number;
  /** Its clips stay as they are: no trial of it, and letting go says why. */
  locked: boolean;
  player: PlayerElement | null;
  /** Where the playhead is, in seconds. */
  playhead: { get: () => number };
  /** How much later the player's document has what is edited: the open composition's start in the one holding it. */
  shift: number;
  peek: (frame: number | null) => void;
}) {
  const [tried, setTried] = useState<CompositionDetail | null>(null);
  const now = useRef<{ detail: CompositionDetail; timeline: Timeline } | null>(null);
  // The one showing: an earlier edit saved during the drag can put a new one in its place.
  const showing = useRef(player);
  showing.current = player;
  const [painted] = useState(() => new PaintedFilms());
  /** What to show, asked of whichever document is showing as each frame is drawn; null when no edge is held. */
  const wanted = useRef<((iframe: HTMLIFrameElement | null | undefined) => Spot) | null>(null);
  const gone = useRef<{ iframe: HTMLIFrameElement | null | undefined; frame: number; wound: boolean; drawn: number } | null>(null);
  const watching = useRef(0);
  useEffect(() => () => cancelAnimationFrame(watching.current), []);

  /**
   * Takes the picture to what is wanted once the films there are painted; until then the picture stays. The films at the
   * playhead are kept painted for the way back. On every frame while an edge is held, as the player hides them as it leaves,
   * and an edit saved meanwhile moves the clips in its document or puts another in its place.
   */
  const follow = useStable(() => {
    cancelAnimationFrame(watching.current);
    if (!wanted.current) return;
    watching.current = requestAnimationFrame(follow);
    const iframe = showing.current?.iframeElement;
    const spot = wanted.current(iframe);
    const frame = Math.round((spot.time - shift) * fps);
    const films = filmsIn(iframe);
    const [there, home] = [playingAt(films, frame / fps + shift), playingAt(films, playhead.get() + shift)];
    painted.only([...there, ...home].map((f) => f.film));
    const ready = there.map((f) => painted.keep(f.film, spot.wind?.film === f.film ? spot.wind.second : f.second)).every(Boolean);
    for (const f of home) if (!there.some((t) => t.film === f.film)) painted.keep(f.film, f.second);
    const at = gone.current;
    if (at?.iframe !== iframe || at?.frame !== frame) {
      if (!ready) return;
      for (const f of there) painted.let(f.film, true);
      gone.current = { iframe, frame, wound: false, drawn: 0 };
      return peek(frame);
    }
    // Once the player has gone there: it winds the film itself as it does.
    if (at.drawn++ < 2) return;
    if (spot.wind) windTo(spot.wind.film, spot.wind.second);
    else if (at.wound && there[0]) windTo(there[0].film, there[0].second);
    at.wound = !!spot.wind;
  });
  const back = useStable(() => {
    wanted.current = gone.current = null;
    cancelAnimationFrame(watching.current);
    for (const f of playingAt(filmsIn(showing.current?.iframeElement), playhead.get() + shift)) painted.let(f.film, true);
    painted.only([]);
    peek(null);
  });
  const want = useStable((spot: NonNullable<typeof wanted.current>) => {
    wanted.current = spot;
    follow();
  });

  /** The picture at a frame of the timeline as it is, for an edge of a sound or a text; null takes it back to the playhead. */
  const peekAt = useStable((frame: number | null) => (frame === null ? back() : want(() => ({ time: frame / fps + shift }))));

  const show = useStable((from: CompositionDetail, to: CompositionDetail, at: ClipEnd) => {
    const [was, is] = [leafAt(from, at), leafAt(to, at)];
    if (!was || !is) return;
    const rate = is.rate || 1;
    const second = at.end === "head" ? is.head : is.head + is.seconds * rate - rate / fps;
    want((iframe) => {
      const clip = clipInDocument(iframe, was.slot);
      const { start, end } = clip ?? { start: was.start + shift, end: was.start + was.seconds + shift };
      const footage = clip?.footage;
      const time = start + (second - (footage?.head ?? was.head)) / (footage?.rate ?? (was.rate || 1));
      const there = Math.max(start, Math.min(end - 1 / fps, time));
      return { time: there, ...(footage && Math.abs(there - time) > 0.5 / fps && { wind: { film: footage.film, second } }) };
    });
  });

  const drawEdit = useStable((edit: HandEdit): CompositionDetail | null => {
    if (locked) return null;
    if (now.current?.detail !== detail) now.current = { detail, timeline: timelineOf(detail) };
    const { timeline } = now.current;
    const edited = applyEdit(timeline, edit);
    return edited === timeline ? null : drawOn(detail, edited, edit);
  });

  const tryTrim = useStable((edit: HandEdit | null, at: ClipEnd | null): boolean => {
    const to = edit ? drawEdit(edit) : detail;
    if (!to) return false;
    setTried(edit ? to : null);
    if (at) show(detail, to, at);
    else back();
    return true;
  });

  const trial = useMemo(() => (tried ? { detail: tried, level: sceneLevel(tried, level.path) } : null), [tried, level.path]);
  const placed = useMemo(() => (trial ? [...trial.level.scenes, ...(trial.detail.above ?? [])] : null), [trial]);
  const drawnClips = useMemo(() => (placed ? retimed(clips, placed, fps) : clips), [placed, clips, fps]);
  const drawnUpper = useMemo(() => (placed ? retimed(upper, placed, fps) : upper), [placed, upper, fps]);
  const drawnCues = useMemo(() => {
    if (!trial) return cues;
    const known = new Map(cues.map((c) => [c.key, c]));
    return sceneCues(subtreeLeaves(trial.detail, trial.level), fps).map((c) => timed(known.get(c.key) ?? c, c.from, c.to));
  }, [trial, cues, fps]);
  return { trial, clips: drawnClips, upper: drawnUpper, cues: drawnCues, tryTrim, drawEdit, showTrial: setTried, peek: peekAt };
}
