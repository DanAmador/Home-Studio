import { useEffect, useMemo, useRef, useState } from "react";
import type { CompositionDetail, CutState, SourceCut, SourceCuts, SourceDropped, SourceRange } from "@homestudio/contract/api";
import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { liveValue, type LiveValue } from "@/lib/live-value";
import { at, packRows } from "./board";
import { MAX_ZOOM, Row, Ruler, Timeline, useAxis } from "../recipe-editor/timeline";
import { CutsLane } from "../studio/cuts-lane";
import { RecordingTracksLane } from "../studio/track-bands";
import { VoiceWaveformRow } from "../studio/audio-lane";
import { StudioProvider, useStudio, type Studio } from "../studio/studio-context";
import { FPS } from "../studio/composition-helpers";
import { GUTTER } from "../studio/tracks";

/** Each state's look on the strip and in the pills: proposed waits (outlined), approved is green, rendered is filled cyan, rejected is struck. */
export const STATE_LOOK: Record<CutState, { span: string; dot: string; word: string }> = {
  proposed: { span: "border-primary bg-primary/15 text-foreground", dot: "border-2 border-primary", word: "proposed" },
  approved: { span: "border-ok bg-ok/25 text-foreground", dot: "bg-ok", word: "approved" },
  rendered: { span: "border-chart-2 bg-chart-2/35 text-foreground", dot: "bg-chart-2", word: "exported" },
  rejected: { span: "border-dashed border-muted-foreground/50 bg-muted/40 text-muted-foreground line-through", dot: "bg-muted-foreground/40", word: "rejected" },
};

/** A range's look (348): a cut's, and stale, a render of older edges, the rendered look outlined dashed. */
export const RANGE_LOOK: Record<CutState | "stale", { span: string; dot: string; word: string }> = {
  ...STATE_LOOK,
  stale: { span: "border-dashed border-chart-2 bg-chart-2/15 text-foreground", dot: "border-2 border-dashed border-chart-2", word: "export out of date" },
};

import { StateDot } from "@/components/workflows/states";

export { StateDot };

function useOptionalStudio(): Studio | null {
  try {
    return useStudio();
  } catch {
    return null;
  }
}

/** One dropped unit block inside the dropped row */
function DroppedBlock({ drop: d, opened, onToggle, fps }: { drop: SourceDropped & { from: number; to: number }; opened: boolean; onToggle: () => void; fps: number }) {
  const a = useAxis();
  const left = a.x(d.from * fps);
  const width = Math.max(8, a.x(d.to * fps) - left);
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={opened}
      aria-label={`Dropped ${d.title ?? d.unit}: ${d.reason}`}
      title={`${d.title ?? d.unit}\n${d.reason}`}
      className={cn(
        "tc absolute overflow-hidden rounded-[4px] border border-dashed border-destructive/60 bg-destructive/10 px-1 text-[12px] leading-[14px] text-muted-foreground outline-none hover:bg-destructive/20 focus-visible:ring-2 focus-visible:ring-ring",
        opened && "ring-2 ring-destructive",
      )}
      style={{ left, width, top: 3, height: 18 }}
    >
      <span className="block truncate">{d.title ?? d.unit}</span>
    </button>
  );
}

/**
 * The source timeline for the Cuts board: built from the studio's timeline parts (Timeline, Ruler, Row,
 * CutsLane, RecordingTracksLane, VoiceWaveformRow). Zooms with Cmd+wheel and zoom slider, fits with Fit,
 * and keeps the picked range or cut in view.
 */
export function SourceTimeline({
  seconds,
  cuts,
  states,
  picked,
  onPick,
  dropped,
  onRestore,
  restoring,
  playhead,
  ranges = [],
  pickedRange = null,
  onPickRange,
  titleOf = (r) => r.name,
  source,
  detail,
  board,
  onSeek,
}: {
  seconds: number;
  /** What a range is called on screen (`rangeTitle`); its name when unsaid. */
  titleOf?: (range: SourceRange) => string;
  cuts: readonly SourceCut[];
  /** The source's cuts as ranges of it (348), on the same lane; the cuts above are the promoted ones. */
  ranges?: readonly SourceRange[];
  pickedRange?: string | null;
  onPickRange?: (id: string) => void;
  states: ReadonlyMap<string, CutState>;
  picked: string | null;
  onPick: (name: string) => void;
  /** The units the runs dropped, as the engine lists them with their spans in the source's seconds. */
  dropped: readonly SourceDropped[];
  onRestore: (d: SourceDropped) => void;
  restoring: boolean;
  curve?: { label: string; values: number[]; labels: string[]; onLabel: (label: string) => void } | null;
  playhead: number | LiveValue<number> | null;
  source?: string;
  detail?: CompositionDetail | null;
  board?: SourceCuts;
  onSeek?: (seconds: number) => void;
}) {
  const contextStudio = useOptionalStudio();
  const compositionDetail = detail ?? contextStudio?.detail ?? null;
  const sourceName = source ?? board?.source ?? contextStudio?.name ?? "";

  const [zoom, setZoom] = useState(1);
  const set = (z: number) => setZoom(Math.min(MAX_ZOOM, Math.max(1, +z.toFixed(2))));

  const droppedWithSpan = useMemo(
    () => dropped.filter((d): d is SourceDropped & { from: number; to: number } => d.from !== null && d.to !== null),
    [dropped],
  );
  const unplaced = useMemo(() => dropped.filter((d) => d.from === null || d.to === null), [dropped]);
  const packedDrops = useMemo(() => packRows(droppedWithSpan, (d) => ({ from: d.from, to: d.to })), [droppedWithSpan]);
  const [opened, setOpened] = useState<string | null>(null);

  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (!pickedRange || !list.current) return;
    const el = list.current.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (el) el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pickedRange]);

  const open = dropped.find((d) => d.unit === opened) ?? null;

  const cutsData: SourceCuts = useMemo(
    () =>
      board ?? {
        source: sourceName,
        kind: compositionDetail ? "composition" : "recording",
        seconds,
        cuts: [...cuts],
        ranges: [...ranges],
        dropped: [...dropped],
      },
    [board, sourceName, compositionDetail, seconds, cuts, ranges, dropped],
  );

  const frames = Math.max(1, Math.round(seconds * FPS));

  // The playhead in frames for the Timeline axis
  const playheadFrame = useMemo<number | LiveValue<number>>(() => {
    if (playhead === null) return 0;
    if (typeof playhead === "number") return Math.round(playhead * FPS);
    return {
      get: () => Math.round(playhead.get() * FPS),
      subscribe: playhead.subscribe,
    };
  }, [playhead]);

  // Which range or cut is picked, kept in view via Timeline's focus
  const pickedItem = useMemo(() => {
    if (pickedRange) return ranges.find((r) => r.id === pickedRange) ?? null;
    if (picked) return cuts.find((c) => c.name === picked) ?? null;
    return null;
  }, [pickedRange, picked, ranges, cuts]);

  const focus = useMemo(
    () => (pickedItem ? { from: Math.round(pickedItem.from * FPS), to: Math.round(pickedItem.to * FPS) } : null),
    [pickedItem],
  );

  const handleSeek = (f: number) => {
    const sec = f / FPS;
    if (onSeek) onSeek(sec);
    else if (contextStudio?.seek) contextStudio.seek(f);
  };

  // The longest heard voice clip of the composition, for the waveform row
  const refClip = useMemo(() => {
    if (!compositionDetail) return null;
    const voices = new Set(compositionDetail.audio.tracks.filter((t) => t.voice && !t.hidden && t.volume > 0).map((t) => t.n));
    return (
      compositionDetail.audio.clips
        .filter((c) => c.recording && voices.has(c.track) && c.volume > 0)
        .sort((a, b) => b.duration - a.duration)[0] ??
      compositionDetail.audio.clips[0] ??
      null
    );
  }, [compositionDetail]);

  // Fallback local studio if not wrapped by parent
  const localStudio = useMemo<Studio | null>(() => {
    if (contextStudio || !compositionDetail) return null;
    const liveSec: LiveValue<number> = typeof playhead === "number" ? liveValue(playhead) : (playhead ?? liveValue(0));
    return {
      name: sourceName,
      detail: compositionDetail,
      run: async () => null,
      busy: false,
      fps: FPS,
      playhead: liveSec,
      seek: handleSeek,
      say: () => {},
    };
  }, [contextStudio, compositionDetail, sourceName, playhead]);

  const timelineContent = (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="tc text-xs text-muted-foreground">
          {at(seconds)}
        </div>
        <div className="flex items-center gap-1">
          <span className="text-xs text-muted-foreground mr-1">Zoom</span>
          <Button size="icon-xs" variant="ghost" onClick={() => set(zoom / 1.4)} disabled={zoom <= 1} aria-label="Zoom out" title="Zoom out (⌘ scroll)">
            <Minus className="size-3" />
          </Button>
          <input
            type="range"
            min={1}
            max={MAX_ZOOM}
            step={0.1}
            value={zoom}
            onChange={(e) => set(Number(e.target.value))}
            aria-label="Zoom"
            className="h-1 w-24 cursor-pointer accent-[var(--primary)]"
          />
          <Button size="icon-xs" variant="ghost" onClick={() => set(zoom * 1.4)} disabled={zoom >= MAX_ZOOM} aria-label="Zoom in" title="Zoom in (⌘ scroll)">
            <Plus className="size-3" />
          </Button>
          <Button size="xs" variant="ghost" onClick={() => set(1)} disabled={zoom === 1}>
            Fit
          </Button>
        </div>
      </div>

      <Timeline
        frames={frames}
        fps={FPS}
        zoom={zoom}
        gutter={GUTTER}
        playhead={playheadFrame}
        seek={handleSeek}
        onZoom={set}
        follow={true}
        focus={focus}
        className="rounded-lg border bg-background/50 overflow-y-auto max-h-[480px]"
      >
        <div className="sticky top-0 z-30 border-b bg-background">
          <Ruler />
        </div>

        {compositionDetail && refClip && <VoiceWaveformRow detail={compositionDetail} clip={refClip} />}

        {compositionDetail && <RecordingTracksLane detail={compositionDetail} fps={FPS} kinds={["curve"]} />}

        <CutsLane
          cuts={cutsData}
          fps={FPS}
          picked={pickedRange}
          onPick={(r) => onPickRange?.(r.id)}
          onPickPromoted={(c) => onPick(c.name)}
          source={sourceName}
        />

        {packedDrops.length > 0 &&
          packedDrops.map((dropRow, row) => (
            <Row
              key={row}
              h={24}
              label={row === 0 ? <div className="flex h-full items-center px-3 text-[12px] text-muted-foreground">Dropped</div> : <span />}
              group={row === 0 ? "Dropped" : `Dropped, row ${row + 1}`}
              className="border-dashed"
            >
              {dropRow.map((d) => (
                <DroppedBlock key={`${d.run}/${d.unit}`} drop={d} opened={opened === d.unit} onToggle={() => setOpened(opened === d.unit ? null : d.unit)} fps={FPS} />
              ))}
            </Row>
          ))}
      </Timeline>
    </div>
  );

  return (
    <section aria-label="Source timeline" className="space-y-1.5 rounded-xl border bg-card/40 p-3">
      {localStudio ? <StudioProvider value={localStudio}>{timelineContent}</StudioProvider> : timelineContent}

      {/* Ranges in order: expands to page height */}
      {ranges.length > 0 && (
        <ol ref={list} aria-label="Ranges in order" className="relative flex flex-wrap gap-1.5 pt-1.5">
          {ranges.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => onPickRange?.(r.id)}
                aria-pressed={pickedRange === r.id}
                className={cn(
                  "tc flex max-w-[16rem] items-center gap-1.5 rounded-md border px-2 py-1 text-[12px] outline-none transition-colors hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring",
                  pickedRange === r.id ? "border-foreground bg-muted/60" : "bg-background/40",
                )}
              >
                <StateDot state={r.state} />
                <span className="truncate">{titleOf(r)}</span>
                <span className="shrink-0 text-muted-foreground">{at(r.seconds)}</span>
                <span className="sr-only">{RANGE_LOOK[r.state].word}</span>
              </button>
            </li>
          ))}
        </ol>
      )}

      {/* Promoted cuts in order */}
      {cuts.length > 0 && (
        <ol aria-label="Cuts in order" className="flex flex-wrap gap-1.5 pt-1.5">
          {cuts.map((c, i) => {
            const state = states.get(c.name) ?? c.state;
            return (
              <li key={c.name}>
                <button
                  type="button"
                  onClick={() => onPick(c.name)}
                  aria-pressed={picked === c.name}
                  className={cn(
                    "tc flex items-center gap-1.5 rounded-md border px-2 py-1 text-[12px] outline-none transition-colors hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring",
                    picked === c.name ? "border-foreground bg-muted/60" : "bg-background/40",
                  )}
                >
                  <StateDot state={state} />
                  <b className="font-semibold">{i + 1}</b>
                  {c.unit?.group && <span className="text-muted-foreground">{c.unit.group}</span>}
                  <span>
                    {at(c.from)}–{at(c.to)}
                  </span>
                  <span className="text-muted-foreground">{at(c.seconds)}</span>
                  <span className="sr-only">{STATE_LOOK[state].word}</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}

      {/* Dropped unit details */}
      {(open || unplaced.length > 0) && (
        <ul className="space-y-1.5 pt-1">
          {(open ? [open] : unplaced).map((d) => (
            <li key={`${d.run}/${d.unit}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-lg border border-dashed border-destructive/40 bg-background/50 px-2.5 py-1.5 text-xs">
              <span className="font-medium">{d.title ?? d.unit}</span>
              {d.from !== null && d.to !== null && (
                <span className="tc text-[12px] text-muted-foreground">
                  {at(d.from)}–{at(d.to)}
                </span>
              )}
              <span className="min-w-0 basis-full text-muted-foreground sm:basis-auto sm:flex-1">Dropped: {d.reason}</span>
              <Button size="xs" variant="outline" disabled={restoring} onClick={() => onRestore(d)} title="Cut this as a kept cut">
                {restoring ? "Restoring…" : "Restore"}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
