import { type PointerEvent, type RefObject, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useDraggable } from "@dnd-kit/core";
import { useQuery } from "@tanstack/react-query";
import { AudioLines, Pause, Play, X } from "lucide-react";
import type { Recording, TimeRange } from "@homestudio/contract/api";
import { Button } from "@/components/parts";
import { recordingUrl } from "@/components/workflows/run-view";
import { api, retryReach } from "@/lib/api";
import { useLiveSelect } from "@/lib/live-value";
import { cn } from "@/lib/utils";
import { lasts } from "./bring-in";
import { r3 } from "./composition-helpers";
import { pressed } from "./keys";
import { markIn, markOut } from "./range";
import { type DragData, useStudioDnd } from "./timeline-dnd";
import { usePlayhead } from "./use-playhead";
import type { KeyBinding } from "./use-studio-keys";
import type { Looked, PutIn } from "./use-put-in";

/**
 * A recording looked at before it goes in (editor-by-hand 838): it plays over the picture, I and O mark the part wanted,
 * and Enter, Add or a drag from the picture puts that part on the timeline. The edit underneath stays as it was: while it's
 * open the page's keys are these, and Escape closes it. A photo is shown still, with no time in it to play or mark.
 */
export interface PreviewKeys {
  toggle: () => void;
  shuttle: (way: -1 | 0 | 1) => void;
  mark: (edge: "i" | "o", go: boolean) => void;
  /** Frames on (below 0 back). */
  step: (by: number) => void;
  goTo: (where: "start" | "end") => void;
  add: () => void;
  close: () => void;
}

/** The page's keys while a recording is looked at: each of keys.ts's that means something here, done on the recording. */
export function previewBindings(keys: RefObject<PreviewKeys | null>): KeyBinding[] {
  const bind = (id: Parameters<typeof pressed>[0], run: (on: PreviewKeys, e: KeyboardEvent) => void, takes?: (e: KeyboardEvent) => boolean): KeyBinding => ({
    id,
    takes: (e) => pressed(id, e) && takes?.(e) !== false,
    run: (e) => keys.current && run(keys.current, e),
  });
  const by = (e: KeyboardEvent) => (e.code === "Comma" || e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1);
  return [
    bind("play", (on) => on.toggle()),
    bind("play-back", (on) => on.shuttle(-1)),
    bind("play-stop", (on) => on.shuttle(0)),
    bind("play-on", (on) => on.shuttle(1)),
    bind("mark", (on, e) => on.mark(e.key.toLowerCase() as "i" | "o", e.shiftKey)),
    bind("step", (on, e) => on.step(by(e))),
    bind("step-arrows", (on, e) => on.step(by(e))),
    bind("go-start", (on) => on.goTo("start")),
    bind("go-end", (on) => on.goTo("end")),
    // Enter on Close closes, as any button's does.
    bind("enter-scene", (on) => on.add(), (e) => !(e.target instanceof Element && e.target.closest("[data-preview-close], [role=menu], [role=dialog]"))),
    bind("escape", (on) => on.close()),
  ];
}

const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

export function RecordingPreview({ composition, fps, putIn, keys }: { composition: string; fps: number; putIn: PutIn; keys: RefObject<PreviewKeys | null> }) {
  const looked = useLiveSelect(putIn.looking, (v) => v);
  if (!looked) return null;
  return <Looking key={looked.recording.path} composition={composition} fps={fps} putIn={putIn} looked={looked} keys={keys} />;
}

function Looking({ composition, fps, putIn, looked, keys }: { composition: string; fps: number; putIn: PutIn; looked: Looked; keys: RefObject<PreviewKeys | null> }) {
  const { recording: r, ready } = looked;
  const photo = r.kind === "image";
  const video = useRef<HTMLVideoElement>(null);
  const { playhead, seek, toggle, shuttle, player } = usePlayhead({ fps, shift: 0, outerSeconds: null, loop: null });
  const [range, setRange] = useState<TimeRange | null>(null);
  const [playing, setPlaying] = useState(false);
  // What the library says it lasts, until the file says so itself.
  const [seconds, setSeconds] = useState(lasts(r));
  const words = useQuery({ queryKey: ["library", "transcript", r.path], queryFn: () => api.recordingTranscript(r.path), enabled: r.transcript.state === "done", retry: retryReach });

  // The video is what the playhead tells and hears.
  const onPlayer = player.onPlayer;
  const onTime = player.onTime;
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    onPlayer({
      seek: (t) => void (v.currentTime = t),
      play: () => void v.play().catch(() => {}),
      pause: () => v.pause(),
      get paused() {
        return v.paused;
      },
      get playbackRate() {
        return v.playbackRate;
      },
      set playbackRate(rate: number) {
        v.playbackRate = rate;
      },
    });
  }, [onPlayer]);
  useEffect(() => {
    if (!playing) return;
    let raf = requestAnimationFrame(function tick() {
      onTime(video.current!.currentTime);
      raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [playing, onTime]);

  const part = range ? { from: r3(range.start), to: r3(Math.min(range.end, r.seconds ?? range.end)) } : undefined;
  const taken = { ...r, ...(part && { span: part }) };
  const long = part ? part.to - part.from : seconds;
  const close = () => putIn.looking.set(null);
  const add = () => putIn.atPlayhead([taken], ready);
  const to = (at: number) => seek(Math.round(Math.max(0, Math.min(seconds, at)) * fps));
  const mark = (edge: "i" | "o", go: boolean) => {
    if (go) return void (range && to(edge === "i" ? range.start : range.end));
    setRange((now) => (edge === "i" ? markIn : markOut)(now, playhead.get(), seconds, fps));
  };
  const still = () => {};
  useImperativeHandle(keys, () => ({
    ...(photo ? { toggle: still, shuttle: still, mark: still, step: still, goTo: still } : { toggle, shuttle, mark, step: (by: number) => to(playhead.get() + by / fps), goTo: (where: "start" | "end") => to(where === "start" ? 0 : seconds) }),
    add,
    close,
  }));

  const { justDragged } = useStudioDnd();
  const chip = (
    <span className="flex w-max max-w-64 items-center gap-1.5 rounded-md border border-primary bg-card px-2 py-1 type-small shadow-lg">
      <span className="truncate">{r.file}</span>
      <span className="tc shrink-0 text-muted-foreground">{clock(long)}</span>
    </span>
  );
  const { setNodeRef, listeners } = useDraggable({ id: "looked-at", data: { type: "recording", recordings: [taken], ready, overlay: chip } satisfies DragData });

  // The bar: a press or a drag along it goes there.
  const scrub = (e: PointerEvent<HTMLDivElement>) => {
    if (e.type === "pointerdown") e.currentTarget.setPointerCapture(e.pointerId);
    else if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const box = e.currentTarget.getBoundingClientRect();
    to(((e.clientX - box.left) / box.width) * seconds);
  };
  const percent = (at: number) => `${seconds ? (at / seconds) * 100 : 0}%`;

  return (
    <section aria-label={`Looking at ${r.file}`} data-recording-preview={r.path} className="absolute inset-0 z-40 flex flex-col overflow-hidden rounded-lg bg-zinc-950">
      <div className="flex items-center gap-2 px-2 py-1">
        <span className="min-w-0 flex-1 truncate type-small text-foreground">{r.file}</span>
        <Button look="bare" className="size-6 p-0" data-preview-close title="Back to the edit (Esc)" aria-label="Back to the edit" onClick={close}>
          <X className="size-3.5" />
        </Button>
      </div>
      <div
        ref={setNodeRef}
        {...listeners}
        data-preview-picture
        title={photo ? "Drag onto the timeline to put it there" : "Click to play, drag onto the timeline to put it there"}
        className="relative min-h-0 flex-1 cursor-grab select-none active:cursor-grabbing"
        onClick={() => !photo && !justDragged() && toggle()}
      >
        {r.kind === "audio" && <AudioLines aria-hidden className="absolute inset-0 m-auto size-10 text-muted-foreground" />}
        {photo ? (
          <img src={recordingUrl(composition, r.path)} alt={r.file} draggable={false} className="absolute inset-0 size-full object-contain" />
        ) : (
          <video
            ref={video}
            src={recordingUrl(composition, r.path)}
            preload="auto"
            playsInline
            className="absolute inset-0 size-full object-contain"
            onPlay={() => setPlaying(true)}
            onPause={(e) => {
              setPlaying(false);
              onTime(e.currentTarget.currentTime);
            }}
            onSeeked={(e) => onTime(e.currentTarget.currentTime)}
            onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setSeconds(r.seconds ?? e.currentTarget.duration)}
          />
        )}
      </div>
      {words.data && words.data.words.length > 0 && (
        <p data-preview-words className="max-h-16 shrink-0 overflow-y-auto px-2 py-1 type-small leading-6 text-muted-foreground">
          {words.data.words.map((w) => (
            <Button
              key={w.id}
              look="bare"
              className={cn("inline h-auto rounded px-0.5 py-0 type-small font-normal", part && w.start < part.to && w.end > part.from && "bg-primary/20 text-foreground")}
              onClick={() => to(w.start)}
            >
              {w.text}
            </Button>
          ))}
        </p>
      )}
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-2 pb-2 pt-1">
        {!photo && (
          <>
            <Button look="bare" className="size-6 shrink-0 p-0" onClick={toggle} title="Play or pause (Space)" aria-label={playing ? "Pause the recording" : "Play the recording"}>
              {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
            </Button>
            <div data-preview-bar className="relative h-6 min-w-32 flex-1 cursor-pointer touch-none" onPointerDown={scrub} onPointerMove={scrub}>
              <div className="absolute inset-x-0 top-2 h-2 rounded-full bg-white/15" />
              {range && <div data-preview-part className="absolute top-1 h-4 rounded-sm border-x-2 border-primary bg-primary/35" style={{ left: percent(range.start), width: percent(range.end - range.start) }} />}
              <Head playhead={playhead} percent={percent} />
            </div>
          </>
        )}
        <span className="tc shrink-0 type-small text-muted-foreground" data-preview-length>
          {part ? `${clock(part.from)} – ${clock(part.to)} · ${long.toFixed(1)} s` : clock(seconds)}
        </span>
        <Button className="ml-auto h-7 shrink-0" onClick={add} title="Put it in at the playhead (Enter)">
          {part ? "Add the part" : "Add"}
        </Button>
      </div>
    </section>
  );
}

/** The line at the frame shown, drawn again alone as it plays. */
function Head({ playhead, percent }: { playhead: ReturnType<typeof usePlayhead>["playhead"]; percent: (at: number) => string }) {
  const at = useLiveSelect(playhead, (v) => v);
  return <div data-preview-head className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-full bg-foreground" style={{ left: percent(at) }} />;
}
