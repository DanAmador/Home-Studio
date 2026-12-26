import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { useQuery } from "@tanstack/react-query";
import { AudioLines, Headphones, Mic, Plus, VolumeX } from "lucide-react";
import type { AudioClip, AudioFile, AudioTrack, CompositionDetail, Transcript } from "@homestudio/contract/api";
import { applyEdit, timelineOf, type HandEdit } from "@homestudio/contract/hand-edits";
import { placedLeaves, placedScenes } from "@homestudio/contract/scenes";
import { api, retryReach } from "@/lib/api";
import { hasFiles } from "@/lib/library";
import { cn } from "@/lib/utils";
import { soundBand, wordBox } from "./bands";
import { inSpan, Row, useAxis, useAxisSource, useScale, useViewSpan } from "../recipe-editor/timeline";
import { r3 } from "./composition-helpers";
import { EdgeLabelAt, edgeStyles, NARROW_PX, useEdgeDrag, type EdgeSays } from "./edge-drag";
import { IncomingBlocks } from "./lanes/incoming";
import type { EditByHand } from "./use-hand-edits";
import { type Carry, type CarryHand, GLIDE, useCarried, useCarry, useCarryNow, useSnapPoints, useStudioDnd, type DragData, type DropData } from "./timeline-dnd";
import { liveValue, type SettableValue } from "@/lib/live-value";
import { useSimpleShow, useStudio } from "./studio-context";
import { ItemMenu, type MenuItem } from "./studio-toolbar";
import { useDragged, useLanded, useStable } from "./tracks";
import { Retype } from "./transcript-panel";
import { useWordEditor } from "./word-editor";
import { placesOf, quietEdges, snapTime, type VoiceWord } from "./words";
import { RowSwitches, Toggle } from "./row-switches";

/**
 * The composition's audio tracks on its timeline (HomeStudio#103): A1…An, free, with gaps, each a
 * HyperFrames audio bus (its fader, mute and solo) holding `<audio>` clips in the root. A clip shows
 * its file's waveform; drag it to move it, snapping (onto another track too), its edges to trim it, the dots on
 * its top corners to fade it in and out, and its line to set its gain. M mutes a track, S solos it,
 * the mic marks it a voice and the duck makes a music track duck under the voice. A sound file
 * dropped from the computer or the library's Audio tab goes where it's let go; the row under the
 * last track makes a new one. A voice track keeps room under its waveform for its words (HomeStudio#104).
 */

export const MUSIC = "var(--chart-2)";
export const VOICE = "var(--chart-5)";

/** The gain line's scale: +12 dB at the clip's top, -40 dB at its foot (silence below). */
const TOP_DB = 12;
const RANGE_DB = 52;
const dbOf = (v: number) => (v <= 0 ? -Infinity : 20 * Math.log10(v));
const gainY = (v: number) => Math.min(1, Math.max(0, (TOP_DB - dbOf(v)) / RANGE_DB));
const gainAt = (y: number) => {
  const db = TOP_DB - Math.min(1, Math.max(0, y)) * RANGE_DB;
  return db <= TOP_DB - RANGE_DB + 1 ? 0 : Math.round(10 ** (db / 20) * 1000) / 1000;
};
export const dbText = (v: number) => (v <= 0 ? "−∞ dB" : `${dbOf(v) >= 0 ? "+" : ""}${dbOf(v).toFixed(1)} dB`);

/** A file's peaks, read once per file. */
function usePeaks(composition: string, file: string) {
  return useQuery({ queryKey: ["peaks", composition, file], queryFn: () => api.audioPeaks(composition, file), staleTime: Infinity, retry: retryReach });
}

/** The same set while its words are the same: a clip carried along makes the shots anew at each step, and every sound is told what is held to it. */
function useSameWords(words: ReadonlySet<string>): ReadonlySet<string> {
  const last = useRef(words);
  if (last.current.size !== words.size || [...words].some((w) => !last.current.has(w))) last.current = words;
  return last.current;
}

export const AudioLanes = memo(function AudioLanes({
  detail,
  fps,
  words,
  edit,
  run,
  pickedClip,
  picked = NO_SLOTS,
  pickedTrack,
  onPickClip,
  onPickTrack,
  onPeek,
  menu,
}: {
  detail: CompositionDetail;
  fps: number;
  /** The voice's words (HomeStudio#106): their edges are snap points. */
  words: VoiceWord[];
  edit: EditByHand;
  run: (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>;
  pickedClip: string | null;
  /** The others picked with it (⇧ or ⌘ click). */
  picked?: ReadonlySet<string>;
  pickedTrack: number | null;
  onPickClip: (clip: AudioClip, more: boolean) => void;
  onPickTrack: (n: number) => void;
  /** The frame a dragged end is at, as it goes; null once it's over. */
  onPeek?: (frame: number | null) => void;
  /** What a right-click on a clip offers. */
  menu?: (clip: AudioClip) => MenuItem[] | null;
}) {
  const { tracks, clips, files } = detail.audio;
  const clipEdges = useMemo(() => clips.flatMap((c) => [Math.round(c.start * fps), Math.round((c.start + c.duration) * fps)]), [clips, fps]);
  useSnapPoints("audio", clipEdges);
  const wordEdges = useMemo(() => words.flatMap((w) => [Math.round(w.start * fps), Math.round(w.end * fps)]), [words, fps]);
  useSnapPoints("words", wordEdges);
  // What holds to each word, to show on it.
  const { shotsInOrder } = detail;
  const anchored = useSameWords(useMemo(
    () => new Set([...placedScenes(shotsInOrder).map((s) => s.anchor?.word), ...placedLeaves(shotsInOrder).flatMap((s) => s.elements.flatMap((e) => [e.anchor?.word, e.anchorEnd?.word]))].filter((w): w is string => !!w)),
    [shotsInOrder],
  ));
  // Sound goes on any composition, a brought-in one too (HomeStudio#106).
  const editable = true;
  // Whether the rules let an edge be there (another sound may be in the way): it's asked as the edge goes.
  const fits = useStable((e: HandEdit) => {
    const now = timelineOf(detail);
    return applyEdit(now, e) !== now;
  });
  // A sound carried: along its row or onto another, its ends snapping; where the rules won't have it, it says so.
  const { setCarry, snapMove, holdPoints } = useStudioDnd();
  const carry = useCarryNow();
  const held = useRef<{ clip: AudioClip; start: number; track: number; fits: boolean; at: SettableValue<{ frame: number; y: number }> } | null>(null);
  const moved = (h: NonNullable<typeof held.current>): HandEdit => ({ do: "moveSound", id: h.clip.id, start: r3(h.start / fps), ...(h.track !== h.clip.track ? { track: h.track } : {}) });
  const place = (h: NonNullable<typeof held.current>, start: number, track: number, y: number) => {
    const home = Math.round(h.clip.start * fps);
    h.at.set({ frame: start, y });
    if (start === h.start && track === h.track) return;
    Object.assign(h, { start, track });
    const ok = (start === home && track === h.clip.track) || fits(moved(h));
    if (ok === h.fits) return;
    h.fits = ok;
    setCarry({ clips: NO_SLOTS, sounds: new Set([h.clip.id]), from: home, line: null, refused: !ok, at: h.at });
  };
  const letGo = () => {
    held.current = null;
    setCarry(null);
    holdPoints(false);
    snapMove([], 0, 1, true);
  };
  const follow = (h: NonNullable<typeof held.current>, hand: CarryHand) => {
    const from = Math.round(h.clip.start * fps);
    // Over the drawer it would only be mentioned: it's back in its place, on no snap point.
    if (hand.away) {
      snapMove([], 0, 1, true);
      return place(h, from, h.clip.track, 0);
    }
    const start = Math.max(0, from + snapMove([from, Math.round((h.clip.start + h.clip.duration) * fps)], hand.by, hand.pxPerFrame, hand.free));
    const rows = [...hand.scroller.querySelectorAll<HTMLElement>("[data-sound-row]")].map((el) => ({ n: Number(el.dataset.soundRow), box: el.getBoundingClientRect() }));
    const own = rows.find((r) => r.n === h.clip.track);
    // Off every row, it stays on its own.
    const over = rows.find((r) => hand.y >= r.box.top && hand.y < r.box.bottom) ?? own;
    place(h, start, over?.n ?? h.clip.track, over && own ? over.box.top - own.box.top : 0);
  };
  useCarry("audio", {
    lift: (id) => {
      const clip = clips.find((c) => `audio:${c.id}` === id);
      if (!clip) return false;
      const start = Math.round(clip.start * fps);
      held.current = { clip, start, track: clip.track, fits: true, at: liveValue({ frame: start, y: 0 }) };
      holdPoints(true);
      setCarry({ clips: NO_SLOTS, sounds: new Set([clip.id]), from: start, line: null, at: held.current.at });
      return true;
    },
    move: (hand) => held.current && follow(held.current, hand),
    step: (by) => held.current && place(held.current, Math.max(0, held.current.start + by), held.current.track, 0),
    drop: (hand) => {
      const h = held.current;
      if (!h) return;
      if (hand) follow(h, hand);
      if (h.start !== Math.round(h.clip.start * fps) || h.track !== h.clip.track) void edit(moved(h));
      letGo();
    },
    back: letGo,
  });
  const next = tracks.reduce((m, t) => Math.max(m, t.n), 0) + 1;
  const byTrack = useMemo(() => {
    const out = new Map<number, AudioClip[]>();
    for (const c of clips) (out.get(c.track) ?? out.set(c.track, []).get(c.track)!).push(c);
    return out;
  }, [clips]);
  return (
    <>
      {tracks.map((t) => {
        const own = byTrack.get(t.n) ?? NO_CLIPS;
        return (
          // Only the track holding the picked clip is told of it.
          <TrackRow key={t.n} locked={!!detail.rows?.locked?.includes(`a${t.n}`)} composition={detail.name} track={t} clips={own} files={files} fps={fps} edit={edit} run={run} editable={editable} on={pickedTrack === t.n} pickedClip={pickedClip !== null && own.some((c) => c.id === pickedClip) ? pickedClip : null} picked={own.some((c) => picked.has(c.id)) ? picked : NO_SLOTS} onPickClip={onPickClip} onPickTrack={onPickTrack} anchored={anchored} fits={fits} onPeek={onPeek} menu={menu} carry={carry} />
        );
      })}
      {editable && <TrackRow composition={detail.name} track={null} n={next} clips={NO_CLIPS} files={files} fps={fps} edit={edit} run={run} editable on={false} pickedClip={null} picked={NO_SLOTS} onPickClip={onPickClip} onPickTrack={onPickTrack} anchored={anchored} fits={fits} carry={null} />}
    </>
  );
});

const NO_CLIPS: AudioClip[] = [];
/** The most columns of a waveform drawn at once while its sound is held. */
const HELD_COLS = 8000;
const NO_SLOTS: ReadonlySet<string> = new Set();

/**
 * The detail a sound is drawn in where a second is `pxPerSec` wide: that or a little more, stretched to fit, so a zoom draws its waveform and words again
 * every few steps and not at each. In `steps` to each doubling: 4 is up to a fifth more, 1 up to twice.
 */
const detailOf = (pxPerSec: number, steps: number) => 2 ** (Math.ceil(Math.log2(Math.max(1e-6, pxPerSec)) * steps) / steps);

const TrackRow = memo(function TrackRow({
  composition,
  track,
  n: newN,
  clips,
  files,
  fps,
  edit,
  run,
  editable,
  on,
  pickedClip,
  picked,
  onPickClip,
  onPickTrack,
  anchored,
  fits,
  onPeek,
  menu,
  carry,
  locked,
}: {
  composition: string;
  /** Null for the row under the last track, which makes a new one. */
  track: AudioTrack | null;
  n?: number;
  clips: AudioClip[];
  files: AudioFile[];
  fps: number;
  edit: EditByHand;
  run: (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>;
  editable: boolean;
  on: boolean;
  pickedClip: string | null;
  picked: ReadonlySet<string>;
  onPickClip: (clip: AudioClip, more: boolean) => void;
  onPickTrack: (n: number) => void;
  /** Words something is held to, `<clip>:w<n>`. */
  anchored: ReadonlySet<string>;
  fits: (edit: HandEdit) => boolean;
  onPeek?: (frame: number | null) => void;
  menu?: (clip: AudioClip) => MenuItem[] | null;
  /** What is carried along the timeline now. */
  carry: Carry | null;
  /** The track's lock (`rows.ts`). */
  locked?: boolean;
}) {
  const a = useAxis();
  const { snapFrame, showGuide } = useStudioDnd();
  const simpleShow = useSimpleShow();
  const n = track?.n ?? newN!;
  const plot = useRef<HTMLElement | null>(null);
  const frameAt = (clientX: number) => a.frameAt(clientX, plot.current?.getBoundingClientRect().left ?? 0);
  // The part of the plot in view: a waveform draws only that (the page scrolls it, in steps).
  const view = useViewSpan();
  // A file from the library's Audio tab.
  const { setNodeRef, isOver, active } = useDroppable({
    id: `audio-track:${n}`,
    data: {
      accepts: "audio",
      onDrop: (d, clientX) => {
        const file = (d as DragData & { audioFile?: string }).audioFile;
        // A clip dragged here is let go by `AudioLanes`.
        if (file && !locked) {
          const f = snapFrame(frameAt(clientX), a.pxPerFrame);
          showGuide(null);
          void run(() => api.addAudioClip(composition, { file, track: n, start: f / fps }));
        }
      },
    } satisfies DropData,
  });
  const offered = (active?.data.current as DragData | undefined)?.type === "audio";
  const fileOf = useMemo(() => new Map(files.map((f) => [f.file, f])), [files]);
  const voice = !!track?.voice;
  const h = voice ? 64 : 48;
  const color = voice ? VOICE : MUSIC;
  const set = (edit: Parameters<typeof api.editAudioTrack>[2]) => void run(() => api.editAudioTrack(composition, n, edit));
  const setRefs = useCallback(
    (el: HTMLDivElement | null) => {
      setNodeRef(el);
      plot.current = el;
    },
    [setNodeRef],
  );
  const label = track ? (
    <div className={cn("flex h-full flex-col justify-center gap-1 px-2 text-[12px]", on ? "bg-accent text-foreground" : "text-muted-foreground")}>
      <button type="button" onClick={() => onPickTrack(n)} className="flex min-w-0 items-center gap-1.5 text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" title={`${track.label}: pick it for its fader and name`}>
        {voice ? <Mic className="size-3.5 shrink-0" style={{ color }} /> : <AudioLines className="size-3.5 shrink-0" style={{ color }} />}
        <span className={cn("truncate", track.hidden && "line-through opacity-60")}>{track.label}</span>
      </button>
      {editable && (
        <div className="flex gap-1">
          {/* A comedian's show finds these in the track's inspector, a press on its name away. */}
          {!simpleShow && (
            <>
              <Toggle on={track.muted} onClick={() => set({ muted: !track.muted })} label="M" title={track.muted ? "Unmute" : "Mute: out of the mix, in the preview and the render"} tone="destructive" />
              <Toggle on={track.solo} onClick={() => set({ solo: !track.solo })} label="S" title={track.solo ? "Unsolo" : "Solo: only the soloed tracks play, in the preview and the render"} tone="amber" />
              <Toggle on={voice} onClick={() => set({ voice: !voice })} label={<Mic className="size-3" />} title={voice ? "A voice track: music ducks under it. Click to make it a plain track" : "Mark it a voice track: what music ducks under"} tone="violet" />
              {!voice && <Toggle on={track.duck} onClick={() => set({ duck: !track.duck })} label={<Headphones className="size-3" />} title={track.duck ? "Ducks under the voice: click to let go" : "Duck under voice: HyperFrames carves room for the voice tracks out of this one"} tone="sky" />}
            </>
          )}
          <RowSwitches row={`a${n}`} />
        </div>
      )}
    </div>
  ) : (
    <div className="flex h-full items-center gap-1.5 px-3 text-[12px] text-muted-foreground">
      <Plus className="size-3.5" /> A{n}
    </div>
  );
  const pxPerSec = a.pxPerFrame * fps;
  const density = detailOf(pxPerSec, 4);
  // A long show seen whole has hundreds of sounds a few pixels wide.
  const coarse = detailOf(pxPerSec, 1);
  const narrow = (c: AudioClip) => c.duration * pxPerSec < NARROW_PX;
  /** The seconds of a sound in view, when it's longer than the view; a shorter one is drawn whole, whatever is in view. */
  const seen = (c: AudioClip) => {
    if (c.duration * pxPerSec <= view.to - view.from) return { seenFrom: 0, seenTo: Infinity };
    const left = a.x(Math.round(c.start * fps));
    return { seenFrom: (view.from - left) / pxPerSec, seenTo: (view.to - left) / pxPerSec };
  };
  return (
    <Row h={track ? h : 30} label={label} className={cn(!track && "border-b-0")}>
      <div
        ref={setRefs}
        data-sound-row={n}
        inert={locked}
        className={cn("absolute inset-0", locked && "opacity-70", offered && "bg-primary/[0.03]", offered && isOver && "bg-primary/15 ring-1 ring-inset ring-primary/60")}
      >
        {!track && <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[12px] text-muted-foreground">{offered && isOver ? "Let go to put it on a new track" : "Drop a sound file here, or from the library's Audio tab"}</span>}
        {clips.filter((c) => view.to === Infinity || c.id === pickedClip || carry?.sounds.has(c.id) || inSpan(a, view, Math.round(c.start * fps), Math.round((c.start + c.duration) * fps))).map((c) => (
          <AudioClipBlock key={c.id} carry={carry?.sounds.has(c.id) ? carry : null} glide={!!carry && (carry.room || carry.clips.size > 0)} composition={composition} clip={c} file={fileOf.get(c.file)} h={h} color={color} voice={voice} on={pickedClip === c.id || picked.has(c.id)} editable={editable} fps={fps} edit={edit} run={run} onPick={onPickClip} anchored={anchored} fits={fits} onPeek={onPeek} menu={menu} narrow={narrow(c)} density={narrow(c) ? coarse : density} {...seen(c)} simpleShow={simpleShow} />
        ))}
        <IncomingBlocks track={n} />
      </div>
    </Row>
  );
});

type Live = Partial<{ from: number; to: number; mediaStart: number; fadeIn: number; fadeOut: number; volume: number; says: EdgeSays | null }>;

const AudioClipBlock = memo(function AudioClipBlock({
  composition,
  clip: c,
  carry,
  glide,
  file,
  h,
  color,
  voice,
  on,
  editable,
  fps,
  edit,
  run,
  onPick,
  anchored,
  fits,
  onPeek,
  menu,
  narrow,
  density,
  seenFrom,
  seenTo,
  simpleShow,
}: {
  composition: string;
  clip: AudioClip;
  /** Held, or its clip is: it goes with the hand. */
  carry: Carry | null;
  /** A clip is held: this one glides to make room. */
  glide: boolean;
  file: AudioFile | undefined;
  h: number;
  color: string;
  voice: boolean;
  on: boolean;
  editable: boolean;
  fps: number;
  edit: EditByHand;
  run: (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>;
  onPick: (clip: AudioClip, more: boolean) => void;
  anchored: ReadonlySet<string>;
  /** Whether the rules take this edit as the sound is now. */
  fits: (edit: HandEdit) => boolean;
  onPeek?: (frame: number | null) => void;
  /** Made when it's right-clicked, not before. */
  menu?: (clip: AudioClip) => MenuItem[] | null;
  /** Too narrow for its gain and fades to be dragged, and for its edges to be grabbed all the way up. */
  narrow: boolean;
  /** Pixels a second it is drawn in (`detailOf`). */
  density: number;
  /** The seconds of it in view: its waveform and words are drawn there. */
  seenFrom: number;
  seenTo: number;
  /** Told, not read from the studio, which is another at each step of a drag. */
  simpleShow: boolean;
}) {
  const scale = useScale();
  const axis$ = useAxisSource();
  const { justDragged } = useStudioDnd();
  const takeEdge = useEdgeDrag();
  const peaks = usePeaks(composition, c.file);
  const [live, setLive, dragged] = useDragged<Live>();
  // What it was let go as stays until the edit has come back, instead of snapping back for the engine's answer.
  const landed = useLanded(() => setLive(null), [c.start, c.duration, c.mediaStart, c.rate, c.fadeIn, c.fadeOut, c.volume]);
  const grab = useRef<{ x0: number; y0: number; mode: "in" | "out" | "gain" } | null>(null);
  const from = Math.round(c.start * fps);
  const to = Math.round((c.start + c.duration) * fps);
  const seconds = file?.seconds ?? peaks.data?.seconds ?? Infinity;
  const { setNodeRef, node, listeners, attributes, isDragging } = useDraggable({
    id: `audio:${c.id}`,
    disabled: !editable,
    data: {
      type: "audio",
      axis: "x",
      mention: { kind: "audioClip", id: c.id },
    } satisfies DragData,
  });
  useCarried(carry, node);

  const f0 = live?.from ?? from;
  const f1 = live?.to ?? to;
  const ms = live?.mediaStart ?? c.mediaStart;
  const duration = (f1 - f0) / fps;
  const fadeIn = Math.min(duration, live?.fadeIn ?? c.fadeIn);
  const fadeOut = Math.min(duration, live?.fadeOut ?? c.fadeOut);
  const volume = live?.volume ?? c.volume;
  const wave = h - (voice ? 20 : 0);
  const rate = c.rate ?? 1;
  const band = soundBand({ mediaStart: ms, duration, rate }, density);
  // As drawn: stretched to its real width.
  const width = Math.max(2, duration * density);
  const zones = edgeStyles(narrow, h - 10);

  // An end dragged by hand: a trim, no further than its file goes nor into the sound beside it.
  const trim = (end: "head" | "tail") => (e: React.PointerEvent<HTMLElement>) => {
    landed.cancel();
    const first = from - Math.floor((c.mediaStart / rate) * fps + 1e-6);
    const last = from + Math.floor(((seconds - c.mediaStart) / rate) * fps + 1e-6);
    const now = (f: number): Live => (end === "tail" ? { to: f } : { from: f, mediaStart: Math.max(0, c.mediaStart + ((f - from) / fps) * rate) });
    const made = (f: number): HandEdit =>
      end === "tail"
        ? { do: "trimSound", id: c.id, duration: r3((f - from) / fps) }
        : { do: "trimSound", id: c.id, start: r3(f / fps), mediaStart: r3(now(f).mediaStart!), duration: r3((to - f) / fps) };
    const back = () => {
      setLive(null);
      onPeek?.(null);
    };
    const was = end === "head" ? from : to;
    takeEdge(e, {
      at: was,
      min: end === "head" ? Math.max(0, first) : from + 1,
      max: end === "head" ? to - 1 : Math.max(to, last),
      own: [from, to],
      pxPerFrame: axis$.get().pxPerFrame,
      onMove: (f, past) => {
        if (f !== was && !fits(made(f))) return false;
        const frames = end === "head" ? to - f : f - from;
        const stopped = end === "tail" && past === "max" ? "end of file" : end === "head" && past === "min" && first >= 0 ? "start of file" : null;
        setLive({ ...now(f), says: { frames, change: frames - (to - from), stopped } });
        onPeek?.(end === "head" ? f : f - 1);
        return true;
      },
      onEnd: (f) => {
        if (f === null) return back();
        setLive({ ...now(f), says: null });
        // Where it was let go stays until the edit comes back.
        landed.hold(edit(made(f)));
        onPeek?.(null);
      },
      onCancel: back,
    });
  };

  // One handle dragged by hand: a fade's dot, or the gain line.
  const handle = (mode: "in" | "out" | "gain") =>
    editable && {
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        landed.cancel();
        grab.current = { x0: e.clientX, y0: e.clientY, mode };
      },
      onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
        const g = grab.current;
        if (!g) return;
        const by = (e.clientX - g.x0) / Math.max(0.0001, axis$.get().pxPerFrame);
        if (mode === "in") setLive({ fadeIn: Math.max(0, Math.min(c.duration, c.fadeIn + by / fps)) });
        else if (mode === "out") setLive({ fadeOut: Math.max(0, Math.min(c.duration, c.fadeOut - by / fps)) });
        else {
          const rect = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
          setLive({ volume: gainAt((e.clientY - rect.top) / Math.max(1, wave)) });
        }
      },
      onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
        // The sound itself let go with this under the hand: the drag has to hear it.
        if (!grab.current) return;
        e.stopPropagation();
        grab.current = null;
        const l = dragged.current;
        if (!l) return;
        let result: Promise<unknown> | undefined;
        if (mode === "in" && l.fadeIn !== undefined) result = run(() => api.editAudioClip(composition, c.id, { fadeIn: r3(l.fadeIn!) }));
        if (mode === "out" && l.fadeOut !== undefined) result = run(() => api.editAudioClip(composition, c.id, { fadeOut: r3(l.fadeOut!) }));
        if (mode === "gain" && l.volume !== undefined) result = run(() => api.editAudioClip(composition, c.id, { volume: l.volume! }));
        // Where it was let go stays until the edit comes back.
        landed.hold(result);
      },
      onClick: (e: React.MouseEvent) => e.stopPropagation(),
    };

  // The file's peaks across what the clip plays, drawn against the file's loudest (a quiet take still
  // shows its shape), louder or quieter with its gain: one path, and only the columns in view.
  const p = peaks.data;
  const loudest = useMemo(() => loudestOf(p?.peaks), [p]);
  // Its head trimmed as it goes, what's in view starts elsewhere in it.
  const viewFrom = seenFrom - (f0 - from) / fps;
  const viewTo = seenTo - (f0 - from) / fps;
  const cols = Math.max(1, Math.floor(width / 2));
  // Held, it can be brought into view from off it.
  const colFrom = carry ? 0 : Math.max(0, Math.floor((viewFrom * density) / 2));
  const colTo = carry ? Math.min(cols, HELD_COLS) : Math.min(cols, Math.ceil((viewTo * density) / 2));
  const fi = fadeIn * density;
  const fo = fadeOut * density;
  const gy = gainY(volume) * wave;
  const lasts = live?.volume !== undefined ? dbText(volume) : live?.fadeIn !== undefined ? `in ${fadeIn.toFixed(2)}s` : live?.fadeOut !== undefined ? `out ${fadeOut.toFixed(2)}s` : null;
  return (
    <ItemMenu items={menu && (() => menu(c))}>
    <div
      ref={setNodeRef}
      {...listeners}
      onPointerDown={(e) => {
        e.stopPropagation();
        listeners?.onPointerDown?.(e);
      }}
      onClick={(e) => !justDragged() && onPick(c, e.shiftKey || e.metaKey || e.ctrlKey)}
      onKeyDown={(e) => {
        if (!(e.target as HTMLElement).hasAttribute("data-clip-button")) return; // a key in its words band is the band's
        if (isDragging) return listeners?.onKeyDown?.(e); // held: the drag's
        if (e.key === "Enter") return e.preventDefault(), onPick(c, false);
        listeners?.onKeyDown?.(e);
      }}
      data-sound={c.id}
      title={`${c.file} · ${c.start.toFixed(2)}s for ${c.duration.toFixed(2)}s${c.ducked ? " · ducked" : ""}`}
      className={cn(
        "group/audio absolute top-1 touch-none select-none rounded-md border outline-none",
        on ? "z-10 border-foreground shadow-[0_0_0_1px_var(--foreground)]" : "border-black/40 hover:brightness-110 has-[>[data-clip-button]:focus-visible]:ring-2 has-[>[data-clip-button]:focus-visible]:ring-ring",
        editable && "cursor-grab active:cursor-grabbing",
        glide && !carry && GLIDE,
        carry && "z-[18] opacity-85 shadow-[0_10px_24px_-8px_rgb(0_0_0/0.9)]",
        carry?.refused && "border-destructive ring-2 ring-destructive",
      )}
      style={{ left: scale.at(f0), width: scale.wide(f0, f1, 0, 6), height: h - 8, background: `color-mix(in oklch, ${color} 22%, var(--card))` }}
    >
      {/* The clip's own control lies under its words and handles, which are controls too: none sits inside another. */}
      <span {...attributes} data-clip-button role="button" tabIndex={0} aria-pressed={on} aria-label={c.file} title={`${c.file} · ${c.start.toFixed(2)}s for ${c.duration.toFixed(2)}s${c.ducked ? " · ducked" : ""}`} className="absolute inset-0 outline-none" />
      <span className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
      <svg className="pointer-events-none absolute inset-x-0 top-0" width="100%" height={wave - 8} viewBox={`0 0 ${+width.toFixed(2)} ${wave - 8}`} preserveAspectRatio="none" aria-hidden>
        {p && <Waveform peaks={p} loudest={loudest} ms={band.from} duration={band.to - band.from} cols={cols} from={colFrom} to={colTo} mid={(wave - 8) / 2} volume={volume} color={color} />}
        {fi > 0 && <polygon points={`0,0 ${fi},0 0,${wave - 8}`} fill="rgb(0 0 0 / 0.45)" />}
        {fo > 0 && <polygon points={`${width},0 ${width - fo},0 ${width},${wave - 8}`} fill="rgb(0 0 0 / 0.45)" />}
        {fi > 0 && <line x1={0} y1={wave - 8} x2={fi} y2={0} stroke="white" strokeOpacity={0.7} strokeWidth={1} vectorEffect="non-scaling-stroke" />}
        {fo > 0 && <line x1={width} y1={wave - 8} x2={width - fo} y2={0} stroke="white" strokeOpacity={0.7} strokeWidth={1} vectorEffect="non-scaling-stroke" />}
      </svg>
      <span className="tc pointer-events-none absolute bottom-0.5 left-1.5 max-w-[90%] truncate text-[12px] text-white/85" style={voice ? { bottom: 22 } : undefined}>
        {c.file}
        {c.ducked && " · ducked"}
      </span>
      {/* A voice's words under its waveform, at their times (HomeStudio#105), edited there too (HomeStudio#73). */}
      {voice && <WordsRow composition={composition} file={file} mediaStart={band.from} mediaEnd={band.to} pxPerSec={band.pxPerSec} named={c.wordsOf} anchored={anchored} rate={rate} from={viewFrom * density} to={viewTo * density} simpleShow={simpleShow} />}
      </span>
      {editable && !narrow && (
        <>
          {/* The gain line: drag it up or down. */}
          <span {...handle("gain")} className="absolute inset-x-0 z-10 h-2 -translate-y-1/2 cursor-ns-resize" style={{ top: gy }} title={`Gain ${dbText(volume)}: drag up or down`}>
            <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-white/70 group-hover/audio:bg-white" />
          </span>
          <span {...handle("in")} className="absolute top-0 z-20 size-2.5 -translate-x-1/2 cursor-ew-resize rounded-full border border-black/50 bg-white opacity-0 transition-opacity group-hover/audio:opacity-100" style={{ left: `max(5px, ${share(fi, width)})` }} title="Drag to fade in" />
          <span {...handle("out")} className="absolute top-0 z-20 size-2.5 translate-x-1/2 cursor-ew-resize rounded-full border border-black/50 bg-white opacity-0 transition-opacity group-hover/audio:opacity-100" style={{ right: `max(5px, ${share(fo, width)})` }} title="Drag to fade out" />
        </>
      )}
      {editable && (
        <>
          <span data-sound-edge="start" onPointerDown={trim("head")} onClick={(e) => e.stopPropagation()} className="absolute z-[11] cursor-ew-resize hover:bg-white/40" style={zones.start} title="Drag to trim its start" />
          <span data-sound-edge="end" onPointerDown={trim("tail")} onClick={(e) => e.stopPropagation()} className="absolute z-[11] cursor-ew-resize hover:bg-white/40" style={zones.end} title="Drag to trim its end" />
        </>
      )}
      {c.volume === 0 && <VolumeX className="pointer-events-none absolute right-1.5 top-1 size-3 text-white/80" />}
      {live?.says && <EdgeLabelAt says={live.says} at={f0 === from ? f1 : f0} from={f0} />}
      {lasts && <span className="tc pointer-events-none absolute left-1/2 top-1 z-30 -translate-x-1/2 rounded bg-background/90 px-1 text-[12px] text-foreground shadow">{lasts}</span>}
    </div>
    </ItemMenu>
  );
});

/** The loudest of a file's peaks (the floor 0.05 keeps a silent one from filling the lane): a loop, as a long file's peaks are more than `Math.max(...)` can be given. */
export function loudestOf(peaks: readonly number[] | undefined): number {
  if (!peaks) return 0.05;
  const known = LOUDEST.get(peaks);
  if (known !== undefined) return known;
  let m = 0.05;
  for (let i = 0; i < peaks.length; i++) if (peaks[i]! > m) m = peaks[i]!;
  LOUDEST.set(peaks, m);
  return m;
}
/** Told once for a file, however many sounds play it. */
const LOUDEST = new WeakMap<readonly number[], number>();

/** `px` of something `of` pixels wide, as CSS. */
const share = (px: number, of: number) => `${+((px / of) * 100).toFixed(4)}%`;

/**
 * The bars of a waveform as one path: `cols` columns two pixels apart across a clip's width, each from
 * the loudest peak of the file in the time it covers, against `loudest` and the clip's gain; only
 * columns `from` to `to` are made. `perSecond` peaks make a second of the file.
 */
export function waveformPath(file: { perSecond: number; peaks: readonly number[] }, loudest: number, ms: number, duration: number, cols: number, from: number, to: number, mid: number, volume: number): string {
  const { peaks, perSecond } = file;
  const parts: string[] = [];
  for (let i = Math.max(0, from); i < Math.min(cols, to); i++) {
    const t0 = ms + (i / cols) * duration;
    const t1 = ms + ((i + 1) / cols) * duration;
    let m = 0;
    for (let k = Math.max(0, Math.floor(t0 * perSecond)); k <= Math.min(peaks.length - 1, Math.floor(t1 * perSecond)); k++) if (peaks[k]! > m) m = peaks[k]!;
    const half = Math.max(0.5, Math.min(1, (m / loudest) * volume) * mid);
    parts.push(`M${i * 2 + 0.7} ${+(mid - half).toFixed(2)}v${+(half * 2).toFixed(2)}`);
  }
  return parts.join("");
}

/** A clip's waveform: one node however far it's zoomed, drawn again only when what it shows changes. */
export const Waveform = memo(function Waveform({ peaks, loudest, ms, duration, cols, from, to, mid, volume, color }: { peaks: { perSecond: number; peaks: readonly number[] }; loudest: number; ms: number; duration: number; cols: number; from: number; to: number; mid: number; volume: number; color: string }) {
  const d = useMemo(() => waveformPath(peaks, loudest, ms, duration, cols, from, to, mid, volume), [peaks, loudest, ms, duration, cols, from, to, mid, volume]);
  return <path d={d} stroke={color} strokeWidth={1.4} vectorEffect="non-scaling-stroke" opacity={0.85} fill="none" />;
});

/** One Row drawing a voice clip's waveform with usePeaks and Waveform as AudioLanes does: used on the Cuts board. */
export function VoiceWaveformRow({ detail, clip: c }: { detail: CompositionDetail; clip: AudioClip }) {
  const a = useAxis();
  const view = useViewSpan();
  const fps = a.fps;
  const peaks = usePeaks(detail.name, c.file);
  const p = peaks.data;
  const loudest = useMemo(() => loudestOf(p?.peaks), [p]);
  const from = Math.round(c.start * fps);
  const to = Math.round((c.start + c.duration) * fps);
  const left = a.x(from);
  const width = Math.max(6, a.x(to) - left);
  const band = soundBand(c, a.pxPerFrame * fps);
  const h = 36;
  const wave = h - 8;
  const cols = Math.max(1, Math.floor(width / 2));
  const colFrom = Math.max(0, Math.floor((view.from - left) / 2));
  const colTo = Math.min(cols, Math.ceil((view.to - left) / 2));
  const color = VOICE;

  return (
    <Row h={h} label={<div className="flex h-full items-center px-3 text-[12px] text-muted-foreground">Waveform</div>} group="Waveform">
      <div className="absolute inset-0">
        {(view.to === Infinity || inSpan(a, view, from, to)) && (
          <div
            className="absolute top-1 select-none overflow-hidden rounded-md border border-black/40"
            style={{ left, width, height: wave, background: `color-mix(in oklch, ${color} 22%, var(--card))` }}
          >
            <svg className="pointer-events-none absolute inset-x-0 top-0" width={width} height={wave} aria-hidden>
              {p && <Waveform peaks={p} loudest={loudest} ms={band.from} duration={band.to - band.from} cols={cols} from={colFrom} to={colTo} mid={wave / 2} volume={c.volume} color={color} />}
            </svg>
            <span className="tc pointer-events-none absolute bottom-0.5 left-1.5 max-w-[90%] truncate text-[12px] text-white/85">
              {c.file}
            </span>
          </div>
        )}
      </div>
    </Row>
  );
}

/**
 * The band under a voice clip's waveform: its file's words where the clip plays them, each from its
 * start to its end (`mediaStart`, `mediaEnd` and `pxPerSec` are its file's seconds, drawn at that detail and stretched to fit); while it's being transcribed, a bar running; if that failed, why. It's the word
 * editor's too (HomeStudio#73), one with the running text: click a word to pick it (⇧ for more), double
 * click to correct it, drag its edges to retime it (snapping to the waveform's quiets; ⌘ held goes
 * free); H hides the picked from the captions and ⌫ cuts them.
 */
const WordsRow = memo(function WordsRow({ composition, file, mediaStart, mediaEnd, pxPerSec, rate, named, anchored, from: viewFrom, to: viewTo, simpleShow }: { composition: string; file: AudioFile | undefined; mediaStart: number; mediaEnd: number; pxPerSec: number; rate: number; named: string; anchored: ReadonlySet<string>; from: number; to: number; simpleShow: boolean }) {
  const state = file?.transcript ?? { state: "none" as const };
  const words = useQuery({ queryKey: ["transcript", composition, file?.file], queryFn: () => api.transcript(composition, file!.file), enabled: state.state === "done" && !!file, staleTime: Infinity, retry: retryReach });
  const ed = useWordEditor();
  const axis$ = useAxisSource();
  const [live, setLive] = useState<{ id: string; edge: "start" | "end"; t: number } | null>(null);
  const grab = useRef<{ x0: number; t0: number } | null>(null);
  const all = words.data?.words ?? NO_WORDS;
  const shown = useMemo(() => all.filter((w) => (w.start + w.end) / 2 >= mediaStart && (w.start + w.end) / 2 < mediaEnd), [all, mediaStart, mediaEnd]);
  const edges = useMemo(() => quietEdges(words.data?.quiets ?? []), [words.data?.quiets]);
  // Each word's place among the editor's: one map, not a search through every word of the voice for each one drawn.
  const placeOf = ed && placesOf(ed.words);
  const voiceWord = (id: string) => placeOf?.get(`${named}:${id}`) ?? -1;
  // The band is one tab stop (a listbox): the word picked in it is the active one, and ←/→ walk the picks as they always did. With none picked here, a key takes the first word in view.
  const rowId = useId();
  const active = shown.find((w) => ed?.isPicked(voiceWord(w.id)))?.id;

  // A word's edge dragged: seconds of its file, between its neighbours, snapped to a quiet's edge.
  const edge = (id: string, which: "start" | "end") => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      e.stopPropagation();
      e.preventDefault();
      const at = all.findIndex((w) => w.id === id);
      e.currentTarget.setPointerCapture(e.pointerId);
      grab.current = { x0: e.clientX, t0: all[at]![which] };
      setLive({ id, edge: which, t: all[at]![which] });
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const g = grab.current;
      if (!g) return;
      const at = all.findIndex((w) => w.id === id);
      const w = all[at]!;
      const { pxPerFrame, fps } = axis$.get();
      const real = Math.max(1, (pxPerFrame * fps) / rate);
      const raw = g.t0 + (e.clientX - g.x0) / real;
      const t = e.metaKey ? raw : snapTime(raw, edges, 6 / real);
      const lo = which === "start" ? (all[at - 1]?.end ?? 0) : w.start + 0.02;
      const hi = which === "start" ? w.end - 0.02 : (all[at + 1]?.start ?? words.data!.seconds);
      setLive({ id, edge: which, t: Math.round(Math.min(hi, Math.max(lo, t)) * 1000) / 1000 });
    },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      e.stopPropagation();
      const l = live;
      grab.current = null;
      setLive(null);
      const v = ed?.words[voiceWord(id)];
      if (!l || !v || Math.abs(l.t - (which === "start" ? v.fileStart : v.fileEnd)) < 0.0005) return;
      ed!.retime(v, { [which]: l.t });
    },
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
  });

  const whole = Math.max(1e-6, (mediaEnd - mediaStart) * pxPerSec);
  return (
    <div
      data-words-row
      data-transcript={state.state}
      role="listbox"
      aria-label="Words"
      aria-multiselectable
      aria-activedescendant={active ? `${rowId}-${active}` : undefined}
      tabIndex={shown.length > 0 && ed ? 0 : undefined}
      onKeyDown={(e) => {
        if (active || e.target !== e.currentTarget || e.shiftKey || !(e.key === "Enter" || e.key === " " || e.key === "ArrowLeft" || e.key === "ArrowRight")) return;
        const first = e.currentTarget.querySelector<HTMLElement>("[data-word]")?.dataset.word;
        const v = ed?.words[voiceWord(first ?? "")];
        if (!v || !ed) return;
        e.preventDefault();
        e.stopPropagation();
        const band = e.currentTarget;
        ed.pick(v.word); // lets go of the focus, so it's given back
        ed.seek(v);
        band.focus();
      }}
      className="pointer-events-auto absolute inset-x-0 bottom-0 h-5 overflow-hidden border-t border-white/10 bg-black/25 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      title={state.state === "failed" ? state.error : undefined}
    >
      {shown.map((raw) => {
        const w = live?.id === raw.id ? { ...raw, [live.edge]: live.t } : raw;
        const { left, width } = wordBox(w, { from: mediaStart, to: mediaEnd, pxPerSec });
        const at = { left: share(left, whole), width: share(width, whole) };
        const id = `${named}:${w.id}`;
        const i = voiceWord(w.id);
        const v = ed?.words[i];
        const on = !!ed && i >= 0 && ed.isPicked(i);
        // Only the words in view (a screen either side): the voice's whole transcript would be a thousand nodes. Picked, retimed and retyped ones stay.
        if (left + width < viewFrom - 12 || left > viewTo + 12) {
          if (!on && live?.id !== raw.id && !(ed?.correcting?.word === id)) return null;
        }
        // A word under 3 px wide (zoomed out) is a sliver nobody reads; the band says words are there at their places once they have room.
        if (width < 3 && !on && !anchored.has(id) && live?.id !== raw.id) return null;
        const hidden = ed?.captions?.hide.has(id);
        const held = anchored.has(id);
        if (v && ed?.correcting?.word === id && ed.correcting.where === "band")
          return (
            <span key={w.id} className="absolute inset-y-0 z-30" style={{ left: at.left, minWidth: Math.max(width, 72) }}>
              <Retype w={v} ed={ed} className="h-5 w-full rounded-sm text-[12px]" />
            </span>
          );
        return (
          <span
            key={w.id}
            id={`${rowId}-${w.id}`}
            role="option"
            aria-selected={on}
            data-word={w.id}
            data-anchored={held || undefined}
            data-picked={on || undefined}
            onPointerDown={(e) => {
              e.stopPropagation();
              if (v && ed) {
                ed.pick(v.word, e.shiftKey);
                if (!e.shiftKey) ed.seek(v);
              }
            }}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (v) ed?.startCorrecting(v.word, "band");
            }}
            className={cn(
              "tc group/word absolute inset-y-0 cursor-pointer truncate border-l border-white/35 pl-0.5 text-[12px] leading-5 text-white/90 hover:bg-white/10",
              held && "border-l-2 border-[var(--chart-5)] bg-[var(--chart-5)]/25 font-semibold",
              hidden && "text-white/45 line-through decoration-dotted",
              raw.heard !== undefined && "underline decoration-[var(--chart-5)] underline-offset-2",
              on && "z-10 bg-primary/80 text-primary-foreground hover:bg-primary/80",
              live?.id === raw.id && "z-20 bg-amber-300/30",
            )}
            style={at}
            title={[w.text, raw.heard !== undefined ? (simpleShow ? `Heard “${raw.heard}”` : `Parakeet heard “${raw.heard}”`) : null, hidden ? "hidden from the captions" : null, held ? "something is held to it" : null, "double click to correct, drag its edges to retime"].filter(Boolean).join(" · ")}
          >
            {w.text}
            {width >= 10 && (
              <>
                <span {...edge(w.id, "start")} aria-label={`Drag to move where “${w.text}” starts`} className="absolute inset-y-0 left-0 w-1 cursor-ew-resize opacity-0 hover:bg-amber-300 hover:opacity-100 group-hover/word:opacity-60 group-hover/word:bg-white/60" />
                <span {...edge(w.id, "end")} aria-label={`Drag to move where “${w.text}” ends`} className="absolute inset-y-0 right-0 w-1 cursor-ew-resize opacity-0 hover:bg-amber-300 hover:opacity-100 group-hover/word:opacity-60 group-hover/word:bg-white/60" />
              </>
            )}
          </span>
        );
      })}
      {live && <span className="tc pointer-events-none absolute right-1 top-0 z-30 rounded bg-background/90 px-1 text-[12px] leading-5 text-foreground">{live.edge === "start" ? "starts" : "ends"} {live.t.toFixed(2)}s</span>}
      {(state.state === "queued" || state.state === "running") && (
        <span className="pointer-events-none absolute inset-0 flex items-center gap-1.5 px-1.5 text-[12px] text-white/75">
          <span className="relative h-0.5 w-10 shrink-0 overflow-hidden rounded bg-white/15">
            <span className="absolute inset-y-0 w-1/3 animate-[words-run_1.2s_ease-in-out_infinite] motion-reduce:animate-none rounded bg-white/70" />
          </span>
          {state.state === "queued" ? "Waiting to transcribe…" : simpleShow ? "Transcribing…" : "Transcribing with Parakeet…"}
        </span>
      )}
      {state.state === "failed" && <span className="pointer-events-none absolute inset-0 truncate px-1.5 text-[12px] leading-5 text-red-300">Couldn't transcribe: {state.error}</span>}
      {state.state === "done" && words.data && shown.length === 0 && <span className="pointer-events-none absolute inset-0 px-1.5 text-[12px] leading-5 text-white/50">No words here</span>}
    </div>
  );
});

const NO_WORDS: NonNullable<Transcript["words"]> = [];

/**
 * The library's Audio tab: the composition's sound files. Drag one onto a track, or + puts it at the
 * playhead on the first track free there (a new one if none is); a file from the computer dropped here,
 * or picked with Add, joins them.
 */
export function AudioTab({ detail, run }: { detail: CompositionDetail; run: (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null> }) {
  const { playhead } = useStudio();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const editable = true;
  const add = async (files: FileList | File[]) => {
    setBusy(true);
    try {
      for (const f of [...files].filter((x) => /\.(mp3|wav|m4a|ogg)$/i.test(x.name))) await run(() => api.uploadAudio(detail.name, f));
    } finally {
      setBusy(false);
    }
  };
  const place = (file: AudioFile) => {
    const time = playhead.get();
    const seconds = file.seconds ?? 1;
    const fits = (n: number) => detail.audio.clips.filter((c) => c.track === n).every((c) => c.start + c.duration <= time + 1e-6 || c.start >= time + seconds - 1e-6);
    const free = detail.audio.tracks.find((t) => !t.voice && !detail.rows?.locked?.includes(`a${t.n}`) && fits(t.n))?.n ?? detail.audio.tracks.reduce((m, t) => Math.max(m, t.n), 0) + 1;
    void run(() => api.addAudioClip(detail.name, { file: file.file, track: free, start: Math.round(time * 1000) / 1000 }));
  };
  return (
    <div
      className={cn("min-h-full space-y-3 p-3", over && "bg-primary/10 ring-1 ring-inset ring-primary/60")}
      onDragOver={(e) => {
        if (!editable || !hasFiles(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!editable || !hasFiles(e)) return;
        e.preventDefault();
        setOver(false);
        void add(e.dataTransfer.files);
      }}
    >
      {editable && (
        <>
          <input ref={input} type="file" accept=".mp3,.wav,.m4a,.ogg,audio/*" multiple hidden onChange={(e) => e.target.files && void add(e.target.files).then(() => (e.target.value = ""))} />
          <button type="button" disabled={busy} onClick={() => input.current?.click()} className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed px-2 py-2.5 text-[12px] text-muted-foreground transition-colors hover:border-white/25 hover:text-foreground disabled:opacity-50">
            <Plus className="size-3.5" /> {busy ? "Adding…" : "Add sound"}
          </button>
        </>
      )}
      {detail.audio.files.length === 0 ? (
        <p className="text-xs text-muted-foreground">No sound yet.</p>
      ) : (
        <ul className="space-y-1">
          {detail.audio.files.map((f) => (
            <AudioFileRow key={f.file} detail={detail} file={f} used={detail.audio.clips.filter((c) => c.file === f.file).length} onPlace={editable ? () => place(f) : undefined} />
          ))}
        </ul>
      )}
    </div>
  );
}

function AudioFileRow({ detail, file, used, onPlace }: { detail: CompositionDetail; file: AudioFile; used: number; onPlace?: () => void }) {
  const peaks = usePeaks(detail.name, file.file);
  const chip = (
    <span className="flex items-center gap-1.5 rounded-md border bg-card px-2 py-1 text-[12px] shadow-lg" style={{ borderColor: MUSIC }}>
      <AudioLines className="size-3.5" style={{ color: MUSIC }} /> {file.file}
    </span>
  );
  const { setNodeRef, listeners, attributes } = useDraggable({ id: `audio-file:${file.file}`, disabled: !onPlace, data: { type: "audio", audioFile: file.file, overlay: chip } satisfies DragData & { audioFile: string } });
  const p = peaks.data;
  const bars = useMemo(() => {
    if (!p) return [];
    const cols = 48;
    return Array.from({ length: cols }, (_, i) => {
      const from = Math.floor((i / cols) * p.peaks.length);
      const to = Math.max(from + 1, Math.floor(((i + 1) / cols) * p.peaks.length));
      let m = 0;
      for (let k = from; k < to; k++) m = Math.max(m, p.peaks[k] ?? 0);
      return m;
    });
  }, [p]);
  return (
    <li className="flex items-center gap-2 rounded-lg border bg-card/60 p-1.5">
      <div ref={setNodeRef} {...listeners} {...attributes} className={cn("min-w-0 flex-1 touch-none", onPlace && "cursor-grab active:cursor-grabbing")} title={onPlace ? file.file : undefined}>
        <span className="block truncate text-[12px]">{file.file}</span>
        <span className="flex items-center gap-2">
          <svg width={96} height={14} aria-hidden className="shrink-0">
            {bars.map((b, i) => (
              <rect key={i} x={i * 2} y={7 - Math.max(0.5, b * 7)} width={1.3} height={Math.max(1, b * 14)} fill={MUSIC} opacity={0.8} />
            ))}
          </svg>
          <span className="tc text-[12px] text-muted-foreground">
            {(file.seconds ?? p?.seconds) !== undefined && (file.seconds ?? p?.seconds) !== null ? `${(file.seconds ?? p!.seconds).toFixed(1)}s` : "…"}
            {used > 0 && ` · on ${used}`}
          </span>
        </span>
      </div>
      {onPlace && (
        <button type="button" onClick={onPlace} className="grid size-6 shrink-0 place-items-center rounded-md border text-muted-foreground hover:border-primary hover:text-primary" title="Add at playhead" aria-label={`Put ${file.file} at the playhead`}>
          <Plus className="size-3.5" />
        </button>
      )}
    </li>
  );
}
