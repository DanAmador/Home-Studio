import { useState } from "react";
import { Maximize, Pause, Play, SkipBack, SkipForward, Volume2, VolumeX } from "lucide-react";
import type { TimeRange } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { timecode } from "@/lib/format";
import { type LiveValue, useLiveSelect } from "@/lib/live-value";
import { keysOf } from "./keys";
import { Tip } from "./tip";

/** How fast the picture can be watched. The video itself keeps its speed. */
const PACES = [0.5, 1, 1.5, 2];

/**
 * The row under the picture: the studio's one clock on the left, what plays the video in the middle, and
 * how it's watched (sound, speed, full screen) on the right.
 */
export function PlayRow({
  playhead,
  fps,
  from,
  frames,
  range,
  playing,
  onPlay,
  onStart,
  onEnd,
  muted,
  onMuted,
  onPace,
  onFullScreen,
}: {
  /** Seconds. */
  playhead: LiveValue<number>;
  fps: number;
  /** Where the clock counts from, and how much it counts, in frames: a cut opened on its own reads from its own start. */
  from: number;
  frames: number;
  range: TimeRange | null;
  playing: LiveValue<boolean>;
  onPlay: () => void;
  onStart: () => void;
  onEnd: () => void;
  muted: boolean;
  onMuted: (off: boolean) => void;
  onPace: (speed: number) => void;
  onFullScreen: () => void;
}) {
  const [pace, setPace] = useState(1);
  return (
    <div role="group" aria-label="Play the video" className="grid h-10 grid-cols-[1fr_auto_1fr] items-center px-3">
      <div className="tc flex min-w-0 items-baseline gap-1.5 overflow-hidden whitespace-nowrap pl-1 text-sm">
        <Clock playhead={playhead} fps={fps} from={from} />
        <span className="text-muted-foreground">/ {timecode(frames, fps)}</span>
        {range && (
          <span className="ml-1.5 truncate text-muted-foreground" title={`The part marked: ${timecode(Math.round(range.start * fps), fps)} to ${timecode(Math.round(range.end * fps), fps)}. ⌫ cuts it out, Esc lets it go, ⇧I and ⇧O go to its edges`}>
            range {(range.end - range.start).toFixed(2)} s
          </span>
        )}
      </div>
      <div className="flex items-center gap-0.5">
        <Tip label="Go to the start" keys={keysOf("go-start")}>
          <Button size="icon-sm" variant="ghost" onClick={onStart} aria-label="To the start">
            <SkipBack />
          </Button>
        </Tip>
        <PlayButton playing={playing} onPlay={onPlay} />
        <Tip label="Go to the end" keys={keysOf("go-end")}>
          <Button size="icon-sm" variant="ghost" onClick={onEnd} aria-label="To the end">
            <SkipForward />
          </Button>
        </Tip>
      </div>
      <div className="flex items-center justify-end gap-0.5">
        <Tip label={muted ? "Turn the sound on" : "Turn the sound off, here only: the video keeps its sound"}>
          <Button size="icon-sm" variant="ghost" onClick={() => onMuted(!muted)} aria-label="Sound" aria-pressed={!muted} className="text-muted-foreground">
            {muted ? <VolumeX /> : <Volume2 />}
          </Button>
        </Tip>
        <DropdownMenu>
          <Tip label="How fast it plays here: the video keeps its speed">
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost" aria-label={`Playback speed, ${pace}×`} className="px-2 text-sm font-normal text-muted-foreground">
                {pace}×
              </Button>
            </DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent align="end" className="min-w-24">
            <DropdownMenuRadioGroup
              value={String(pace)}
              onValueChange={(v) => {
                setPace(Number(v));
                onPace(Number(v));
              }}
            >
              {PACES.map((p) => (
                <DropdownMenuRadioItem key={p} value={String(p)}>
                  {p}×
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Tip label="Full screen" keys={keysOf("fullscreen")}>
          <Button size="icon-sm" variant="ghost" onClick={onFullScreen} aria-label="Full screen" className="text-muted-foreground">
            <Maximize />
          </Button>
        </Tip>
      </div>
    </div>
  );
}

/** The one part of the row drawn again as the playhead moves. */
function Clock({ playhead, fps, from }: { playhead: LiveValue<number>; fps: number; from: number }) {
  return <span data-clock>{timecode(Math.max(0, useLiveSelect(playhead, (t) => Math.round(t * fps)) - from), fps)}</span>;
}

function PlayButton({ playing, onPlay }: { playing: LiveValue<boolean>; onPlay: () => void }) {
  const on = useLiveSelect(playing, (p) => p);
  return (
    <Tip label={on ? "Pause" : "Play"} keys={keysOf("play")}>
      <Button size="icon-sm" variant="ghost" onClick={onPlay} aria-label={on ? "Pause" : "Play"}>
        {on ? <Pause /> : <Play />}
      </Button>
    </Tip>
  );
}
