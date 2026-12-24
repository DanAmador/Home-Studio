import { type MutableRefObject, useEffect, useRef, useState } from "react";
import { Pause, Play, Volume2, VolumeX } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import type { SourceRange } from "@homestudio/contract/api";
import { HfPlayer, type PlayerElement } from "@/components/studio/project-panels";
import { api, retryReach } from "@/lib/api";
import { rangeRef } from "./board";
import { playedAtTime, playedDuration, skipOutTime, sourceTimeAtPlayed } from "./cut-words";

/** How close to its end a playing cut is taken back to its start: about a frame. */
const END_SLACK = 0.05;
/** The picture is never higher than this, in px, so the clip and its two buttons are on screen together (790). */
const TALLEST = 430;

/** What the board's keys reach of the player: the one showing (Space plays or pauses it), and the cut to start playing once it is taken to its start (↓ picks and plays). */
export interface RangeKeys {
  player: PlayerElement | null;
  playOn: string | null;
}

/**
 * A range of a source composition played on its own: the source's player (9:16 when it has it) opening where the cut plays from
 * and stopping at its end, taken back to its start for the next play. Nothing is copied: it is the source itself, held to the cut.
 * `onSeek` hands over how to play from a moment, in the source's seconds (the panel's words and marks seek with it); `onTime` says where
 * it is, in the source's seconds, so the board's timeline draws its line there. One not in `front` (790) opens its cut and waits, unseen:
 * the clip after the one watched, its picture ready before it is asked for. `onReady` says a player has its picture.
 */
export function RangePlayer({ source, range, front = true, onReady, onSeek, onTime, keys }: { front?: boolean; onReady?: () => void; source: string; range: Pick<SourceRange, "from" | "to" | "out"> & { id: string; start?: number }; onSeek: (seek: ((t: number) => void) | null) => void; onTime?: (t: number) => void; keys?: MutableRefObject<RangeKeys> }) {
  const detail = useQuery({ queryKey: ["composition", source], queryFn: () => api.composition(source), retry: retryReach });
  const player = useRef<PlayerElement | null>(null);
  const opens = skipOutTime(range.start ?? range.from, range.out);
  const startAt = useRef({ current: opens });
  startAt.current.current = opens;
  // The edges as they are now, read when time moves (a re-edge keeps the same player).
  const edges = useRef({ opens, to: range.to, out: range.out });
  edges.current = { opens, to: range.to, out: range.out };
  const lastSkip = useRef<{ to: number; at: number } | null>(null);
  const playKey = rangeRef(source, range.id);
  // Another cut picked keeps the player (the source is the same) and takes it to that cut's start.
  useEffect(() => {
    const p = player.current;
    if (!p) return;
    p.pause();
    p.seek(edges.current.opens);
    playIfAsked(p);
  }, [source, range.id]);
  // Picked by a key: it plays once it is at its start, now or when the player is ready.
  const rangeKey = useRef(playKey);
  rangeKey.current = playKey;
  const playIfAsked = (p: PlayerElement) => {
    if (!inFront.current || !keys || keys.current.playOn !== rangeKey.current) return;
    keys.current.playOn = null;
    p.play();
  };
  const inFront = useRef(front);
  inFront.current = front;
  // What the keys and a click on a word reach: the player in front.
  const takeOver = (p: PlayerElement) => {
    if (!inFront.current) return;
    if (keys) keys.current.player = p;
    onSeek((t) => {
      p.seek(t);
      p.play();
    });
    playIfAsked(p);
  };
  useEffect(() => {
    const p = player.current;
    if (!p) return;
    if (front) takeOver(p);
    else p.pause();
  }, [front]);
  // Gone (another source's cut picked, or none): the keys reach no player.
  useEffect(
    () => () => {
      if (keys && keys.current.player === player.current) keys.current.player = null;
    },
    [],
  );
  // The cut's own clock: seconds from its start, whether it plays, whether it is muted.
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const span = Math.max(0.001, playedDuration(range.from, range.to, range.out));
  const seekTo = (clientX: number, bar: HTMLElement) => {
    const r = bar.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - r.left) / Math.max(1, r.width)));
    const t = sourceTimeAtPlayed(f * span, range.from, range.to, range.out);
    player.current?.seek(t);
    setNow(t);
  };
  const toggle = () => {
    const p = player.current;
    if (!p) return;
    if (!p.paused) return p.pause();
    if (p.currentTime < range.from || p.currentTime >= range.to - END_SLACK) {
      p.seek(edges.current.opens);
    } else {
      const skipped = skipOutTime(p.currentTime, edges.current.out);
      if (skipped !== p.currentTime) p.seek(skipped >= edges.current.to - END_SLACK ? edges.current.opens : skipped);
    }
    p.play();
  };
  const toggleMute = () => {
    const p = player.current as (PlayerElement & { muted: boolean }) | null;
    if (!p) return;
    p.muted = !p.muted;
    setMuted(p.muted);
  };
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const done = Math.min(span, playedAtTime(now, range.from, range.to, range.out));
  const format = detail.data ? (detail.data.formats.find((f) => f.id === "9x16") ?? detail.data.formats[0]) : null;
  const src = detail.data && format ? `${detail.data.src}?v=${detail.data.player?.version ?? detail.data.updatedAt}&format=${format.id}` : null;

  if (!src || !format) {
    return <div className="mx-auto grid aspect-[9/16] w-full max-w-[242px] place-items-center rounded-[10px] bg-card type-small text-muted-foreground">{detail.isError ? "This cut can’t be played here." : "Opening the cut…"}</div>;
  }
  return (
    // As wide as leaves its picture 430 px high at most, in any shape.
    <div className="mx-auto" style={{ maxWidth: Math.round((TALLEST * format.width) / format.height) }}>
    <HfPlayer
      bare
      key={`${source}:${format.id}`}
      src={src}
      width={format.width}
      height={format.height}
      startAt={startAt.current}
      onTime={(t) => {
        const p = player.current;
        if (p && !p.paused) {
          const skipped = skipOutTime(t, edges.current.out);
          if (skipped !== t) {
            const recent = lastSkip.current && Math.abs(lastSkip.current.to - skipped) < 0.05 && Date.now() - lastSkip.current.at < 250;
            if (!recent) {
              lastSkip.current = { to: skipped, at: Date.now() };
              if (skipped >= edges.current.to - END_SLACK) {
                p.pause();
                p.seek(edges.current.opens);
                setNow(edges.current.opens);
                onTime?.(edges.current.opens);
                return;
              }
              p.seek(skipped);
              setNow(skipped);
              onTime?.(skipped);
              return;
            }
          }
        }
        onTime?.(t);
        setNow(t);
        if (!p || p.paused || t < edges.current.to - END_SLACK) return;
        p.pause();
        p.seek(edges.current.opens);
      }}
      onPlayer={(p) => {
        player.current = p;
        setPlaying(!p.paused);
        p.addEventListener("play", () => setPlaying(true));
        p.addEventListener("pause", () => setPlaying(false));
        takeOver(p);
        onReady?.();
      }}
    />
    <div className="mt-1.5 flex items-center gap-2 type-small tabular-nums text-muted-foreground">
      <button type="button" onClick={toggle} aria-label={playing ? "Pause" : "Play"} className="grid size-6 shrink-0 place-items-center rounded hover:bg-muted">
        {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
      </button>
      <div
        role="slider"
        aria-label="Seek in the cut"
        aria-valuemin={0}
        aria-valuemax={Math.round(span)}
        aria-valuenow={Math.round(done)}
        className="relative h-4 min-w-0 flex-1 cursor-pointer touch-none"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          seekTo(e.clientX, e.currentTarget);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) seekTo(e.clientX, e.currentTarget);
        }}
      >
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-muted">
          <div className="h-full bg-primary" style={{ width: `${(done / span) * 100}%` }} />
        </div>
      </div>
      <span data-testid="cut-clock">{clock(done)} / {clock(Math.round(span))}</span>
      <button type="button" onClick={toggleMute} aria-label={muted ? "Unmute" : "Mute"} className="grid size-6 shrink-0 place-items-center rounded hover:bg-muted">
        {muted ? <VolumeX className="size-3.5" /> : <Volume2 className="size-3.5" />}
      </button>
    </div>
    </div>
  );
}
