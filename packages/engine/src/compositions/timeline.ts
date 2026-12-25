import type { AnchorState, CompositionDetail, CompositionShot, CueElement, NarrationBrief } from "@homestudio/contract/api";
import { isGoneWord } from "@homestudio/contract/scenes";

/** Compositions run at 30 frames a second, as anchors count them. */
export const TIMELINE_FPS = 30;

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** An anchor as the timeline lists it: what it holds, to which word's (or moment's) edge, where it lands, and why not where it says. */
export const anchorOf = (a: AnchorState) => ({ word: isGoneWord(a.word) ? "(a word that is gone)" : a.word, ...(a.moment ? { moment: a.moment } : {}), edge: a.edge, frames: a.frames, text: a.text, at: a.at === null ? null : r3(a.at), flag: a.flag });

/**
 * Where a composition plays (HomeStudio#115): each composition holding it and the scene there, one level
 * up; and, when the studio is editing it from inside another, `target` (itself) and the `path` down to it.
 */
export interface Where {
  heldIn: { composition: string; slot: string; start: number; end: number }[];
  target?: string;
  path?: string[];
}

/** A scene as the timeline lists it: a holding scene's `scenes` nest, and a scene at depth names the holders it is inside in `path`. */
interface TimelineScene {
  path?: string[];
  scenes?: TimelineScene[];
  slot: string;
  producer: string;
  shot: string;
  composition?: string;
  /** The library recording it plays by reference. */
  recording?: string;
  title: string | null;
  start: number;
  end: number;
  seconds: number;
  head: number;
  rate: number;
  hold?: number;
  anchor?: ReturnType<typeof anchorOf>;
  cues: { id: string; kind: string; start: number; end: number; inScene: { start: number; duration: number }; text: string | null; target?: string; trimmedOut?: boolean; anchor?: ReturnType<typeof anchorOf>; anchorEnd?: ReturnType<typeof anchorOf> }[];
  elements?: { id: string; tag: string; start: number; end: number; text: string | null }[];
  camera: { id: string; at: number; t: number; do: unknown; who: string | null; size?: unknown; anchor?: ReturnType<typeof anchorOf> }[];
}

/**
 * The whole timeline as the studio draws it (HomeStudio#107), in seconds of the composition: scenes end to
 * end with their head, speed and held last frame, their cues and camera keyframes; the audio tracks with
 * their clips; each voice's words; the captions; and every anchor with its flag. One read for an agent
 * about to edit, in place of `composition`'s files-and-props view.
 */
export function timelineOf(detail: CompositionDetail, narration: NarrationBrief, where?: Where) {
  const anchors: ({ what: string } & ReturnType<typeof anchorOf>)[] = [];
  const hold = (what: string, a: AnchorState | undefined) => {
    if (!a) return undefined;
    const it = anchorOf(a);
    anchors.push({ what, ...it });
    return it;
  };
  const cueText = (e: CueElement) => e.words.map((w) => w.text).filter(Boolean).join(" / ") || e.props.label || null;

  /**
   * One scene as the timeline lists it, in seconds of the composition. A scene that holds scenes lists
   * them, nested, each from the composition's start; its cues and camera are its leaves'. `from` is where
   * its level starts on the composition's clock: a scene's own `start` is from its holder's.
   */
  const sceneEntry = (s: CompositionShot, from: number, path: string[]): TimelineScene => {
    const start = from + s.start;
    const camera = s.elements.filter((e) => e.props.camera !== undefined);
    return {
      slot: s.slot,
      producer: s.producer,
      shot: s.shot,
      ...(s.composition ? { composition: s.composition } : {}),
      ...(s.recording ? { recording: s.recording } : {}),
      ...(path.length ? { path } : {}),
      title: s.copy?.title ?? null,
      start: r3(start),
      end: r3(start + s.seconds),
      seconds: r3(s.seconds),
      /** Footage second `head + t × rate` plays at scene second `t`. */
      head: s.head,
      rate: s.rate,
      ...(s.hold ? { hold: r3(s.hold) } : {}),
      ...(s.anchor ? { anchor: hold(`scene:${s.slot}`, s.anchor) } : {}),
      /** A holding scene's scenes, in order, each as a scene is listed here (absolute start and end). */
      ...(s.scenes ? { scenes: s.scenes.map((k) => sceneEntry(k, start, [...path, s.slot])) } : {}),
      cues: s.elements
        .filter((e) => e.props.camera === undefined)
        .map((e) => ({
          id: e.id,
          kind: e.kind,
          start: r3(start + e.start),
          end: r3(start + e.start + e.duration),
          inScene: { start: e.start, duration: e.duration },
          text: cueText(e),
          ...(e.props.target ? { target: e.props.target } : {}),
          ...(e.props.hidden !== undefined || e.start >= s.seconds - 1e-6 ? { trimmedOut: true } : {}),
          ...(e.anchor ? { anchor: hold(`cue:${s.slot}/${e.id}`, e.anchor) } : {}),
          ...(e.anchorEnd ? { anchorEnd: hold(`cue-end:${s.slot}/${e.id}`, e.anchorEnd) } : {}),
        })),
      /** The elements of its own file by id, read-only (`CompositionShot.sceneElements`): what a comment's `#id` names. */
      ...(s.sceneElements ? { elements: s.sceneElements.map((e) => ({ id: e.id, tag: e.tag, start: r3(start + e.start), end: r3(start + e.start + e.duration), text: e.text })) } : {}),
      camera: camera.map((e) => ({
        id: e.id,
        at: r3(start + e.start),
        t: e.start,
        do: e.props.camera,
        who: e.props.target ?? null,
        ...(e.props.size ? { size: e.props.size } : {}),
        ...(e.anchor ? { anchor: hold(`camera:${s.slot}/${e.id}`, e.anchor) } : {}),
      })),
    };
  };
  const scenes = detail.shotsInOrder.map((s) => sceneEntry(s, 0, []));

  const tracks = detail.audio.tracks.map((t) => ({
    n: t.n,
    label: t.label,
    volume: t.volume,
    muted: t.muted,
    solo: t.solo,
    hidden: t.hidden,
    voice: t.voice,
    duck: t.duck,
    clips: detail.audio.clips
      .filter((c) => c.track === t.n)
      .map((c) => ({ id: c.id, file: c.file, start: r3(c.start), end: r3(c.start + c.duration), duration: c.duration, mediaStart: c.mediaStart, ...(c.rate ? { rate: c.rate } : {}), volume: c.volume, fadeIn: c.fadeIn, fadeOut: c.fadeOut, ducked: c.ducked, wordsOf: c.wordsOf, ...(c.recording ? { recording: c.recording } : {}), ...(c.fileFrom ? { fileFrom: c.fileFrom } : {}) })),
  }));

  return {
    composition: detail.name,
    ...(where?.target ? { target: where.target, path: where.path } : {}),
    ...(where ? { heldIn: where.heldIn } : {}),
    fps: TIMELINE_FPS,
    width: detail.width,
    height: detail.height,
    seconds: r3(detail.seconds),
    formats: detail.formats.map((f) => f.id),
    scenes,
    audio: { tracks, files: detail.audio.files.map((f) => ({ file: f.file, seconds: f.seconds, transcript: f.transcript.state })) },
    voices: narration.voices.map((v) => ({ clip: v.clip, track: v.track, file: v.file, start: v.start, end: v.end, transcript: v.transcript, words: v.words.map(({ confidence: _, ...w }) => w) })),
    captions: detail.captions && { hidden: detail.captions.hidden, groups: detail.captions.groups, hide: detail.captions.hide, text: detail.captions.text, breaks: detail.captions.breaks },
    anchors,
  };
}
