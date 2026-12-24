import { type MutableRefObject, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/parts";
import { api, retryReach } from "@/lib/api";
import { libraryHref } from "@/lib/route";
import { cn } from "@/lib/utils";
import { rangeRef, type LaneSpan } from "./board";
import { RangePlayer, type RangeKeys } from "./RangePlayer";

/** What plays a clip: its source held to the clip's span, or, for a clip that is a composition of its own, that one. `offset` turns its seconds into the source's. */
export interface Playing {
  key: string;
  source: string;
  range: { id: string; from: number; to: number; start?: number; out?: readonly { from: number; to: number }[] };
  offset: number;
}

export function playingOf(span: LaneSpan): Playing {
  if (span.kind === "promoted") return { key: span.key, source: span.cut.name, range: { id: span.cut.name, from: 0, to: span.cut.seconds }, offset: span.from };
  const { id, from, to, start, out } = span.range;
  return { key: span.key, source: span.source ?? "", range: { id, from, to, start, out }, offset: 0 };
}

/** What the keys ask to play once it is in front (`RangeKeys.playOn`). */
export const playOnOf = (p: Playing): string => rangeRef(p.source, p.range.id);

/** Whether the footage under a clip can't be read any more: a recording it shows was only pointed at, and its original is gone. */
function useGone(playing: Playing): boolean {
  const library = useQuery({ queryKey: ["library"], queryFn: () => api.library(), retry: retryReach, staleTime: 30_000 });
  const detail = useQuery({ queryKey: ["composition", playing.source], queryFn: () => api.composition(playing.source), retry: retryReach });
  return useMemo(() => {
    const missing = new Set((library.data?.folders ?? []).flatMap((f) => f.recordings.filter((r) => r.missing).map((r) => r.path)));
    if (missing.size === 0 || !detail.data) return false;
    const { from, to } = playing.range;
    const shown = detail.data.shotsInOrder.filter((s) => s.recording && s.start < to && s.start + s.seconds > from);
    return shown.some((s) => missing.has(s.recording!));
  }, [library.data, detail.data, playing.range.from, playing.range.to]);
}

/**
 * The clip being watched, and unseen behind it the one after it, so its picture is there the moment a decision asks for it (790).
 * Two players that take turns: the one behind comes to the front, and the other opens the clip after.
 */
export function ClipStage({ current, next, onSeek, onTime, keys }: { current: Playing; next: Playing | null; onSeek: (seek: ((t: number) => void) | null) => void; onTime: (t: number) => void; keys: MutableRefObject<RangeKeys> }) {
  const slots = useRef<{ held: [Playing | null, Playing | null]; front: 0 | 1 }>({ held: [current, null], front: 0 });
  // The one behind opens only once the one watched has its picture: they'd share the disk otherwise.
  const [ready, setReady] = useState(false);
  const s = slots.current;
  const behind = (s.front ? 0 : 1) as 0 | 1;
  if (s.held[s.front]?.key !== current.key && s.held[behind]?.key === current.key) s.front = behind;
  s.held[s.front] = current;
  if (ready) s.held[s.front ? 0 : 1] = next;
  const gone = useGone(current);

  if (gone)
    return (
      <div role="alert" className="mx-auto grid aspect-[9/16] w-full max-w-[242px] content-center justify-items-center gap-3 rounded-[10px] bg-card px-4 text-center type-body">
        <p>The original video is gone</p>
        <p className="text-muted-foreground">It was moved, deleted or its drive is unplugged, so this clip can’t play.</p>
        <Button asChild>
          <a href={libraryHref()}>Find it in the Library</a>
        </Button>
      </div>
    );
  return (
    <div className="relative">
      {s.held.map((p, i) => {
        const front = i === s.front;
        return (
          p && (
            <div key={i} data-clip-player={front ? "front" : "next"} aria-hidden={!front || undefined} inert={!front} className={cn(!front && "pointer-events-none absolute inset-x-0 top-0 opacity-0")}>
              <RangePlayer
                source={p.source}
                range={{ ...p.range, out: p.range.out as { from: number; to: number }[] | undefined }}
                front={front}
                onReady={() => setReady(true)}
                keys={keys}
                onSeek={(seek) => onSeek(seek && ((t) => seek(Math.max(0, t - p.offset))))}
                onTime={front ? (t) => onTime(t + p.offset) : undefined}
              />
            </div>
          )
        );
      })}
    </div>
  );
}
