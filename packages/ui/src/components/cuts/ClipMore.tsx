import { useMemo } from "react";
import type { CompositionDetail, SourceCuts, SourceDropped, WorkflowItemState, WorkflowRun } from "@homestudio/contract/api";
import { MadeBy } from "@/components/MadeBy";
import { Button } from "@/components/parts";
import { FPS } from "@/components/studio/composition-helpers";
import { StudioProvider, type Studio } from "@/components/studio/studio-context";
import { StateCounts } from "@/components/workflows/states";
import { shortDateTime } from "@/lib/format";
import { devlogsHref } from "@/lib/library";
import type { LiveValue } from "@/lib/live-value";
import { workflowsHref } from "@/lib/route";
import { at, cutPanelOf, restoredFrom, runProgressLine, type Clip } from "./board";
import { RangeBody } from "./PickedRange";
import { useSourceRead } from "./source-read";
import { SourceTimeline } from "./SourceTimeline";

/** What the page does for the clip and its show from here. */
export interface MoreActs {
  pick: (key: string) => void;
  restore: (source: string, d: SourceDropped) => void;
  exportAgain: () => void;
  detach: () => void;
  remove: () => void;
}

/**
 * What a clip is seldom asked for (790): where it sits in the whole recording, with its sound, its laughs and what was dropped; why it was
 * picked, its exports and who made it; and what the runs that cut it are doing.
 */
export function ClipMore({ clip, boards, runs, runName, render, playhead, seek, busy, acts }: { clip: Clip | null; /** The sources drawn: the clip's own, and any with no clip to pick. */ boards: readonly SourceCuts[]; runs: readonly { id: string; run: WorkflowRun | null }[]; runName: (workflow: string) => string; /** Its newest finished video, for a clip that is a composition of its own. */ render: string | null; playhead: LiveValue<number>; seek: (t: number) => void; busy: boolean; acts: MoreActs }) {
  const panel = clip && cutPanelOf(clip.span, () => (clip.state === "stale" ? "rendered" : clip.state));
  return (
    <section aria-label="More about this clip" className="space-y-6 border-t pt-6">
      {boards.map((b) => (
        <WholeRecording key={b.source} board={b} clip={clip?.source === b.source ? clip : null} playhead={playhead} seek={seek} busy={busy} acts={acts} />
      ))}
      {clip && panel && (
        <div className="space-y-4">
          <p className="text-muted-foreground">
            From <span className="tc type-small">{at(panel.from, true)}</span> to <span className="tc type-small">{at(panel.to, true)}</span> of the recording.
          </p>
          {panel.madeBy && <MadeBy madeBy={panel.madeBy} />}
          {panel.edited && <MadeBy madeBy={panel.edited} verb="Changed" />}
          <RangeBody
            key={clip.key}
            span={clip.span}
            words={null}
            onPlay={seek}
            workflowOf={(id) => runs.find((r) => r.id === id)?.run?.workflow ?? null}
            restoredFrom={clip.span.kind === "promoted" && clip.span.cut.restored ? restoredFrom(boards.flatMap((b) => b.dropped), clip.span.cut.name) : null}
            render={render}
            onExport={acts.exportAgain}
            busy={busy}
          />
          {clip.span.kind === "range" && (
            <div className="flex flex-wrap items-center gap-2">
              {clip.span.range.promoted ? (
                <Button asChild>
                  <a href={devlogsHref(clip.span.range.promoted)}>Open the copy</a>
                </Button>
              ) : (
                <Button disabled={busy} onClick={acts.detach}>
                  Make it its own video
                </Button>
              )}
              <Button look="bare" disabled={busy} onClick={acts.remove}>
                Remove the clip
              </Button>
            </div>
          )}
        </div>
      )}
      {runs.length > 0 && (
        <ul aria-label="Runs that made these clips" className="space-y-1.5 text-muted-foreground">
          {runs.map(({ id, run }) => (
            <RunLine key={id} id={id} run={run} name={runName} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** One recording from end to end: its sound, its laughs, the clips on it and what the runs dropped, which Restore brings back. */
function WholeRecording({ board, clip, playhead, seek, busy, acts }: { board: SourceCuts; clip: Clip | null; playhead: LiveValue<number>; seek: (t: number) => void; busy: boolean; acts: MoreActs }) {
  const { detail } = useSourceRead(board);
  const { source, seconds } = board;
  const studio = useMemo<Studio | null>(() => {
    if (!detail) return null;
    return { name: source, detail, edit: async () => null, run: async (work) => ((await work().catch(() => null)) as CompositionDetail | null), busy: false, fps: FPS, playhead, seek: (frame: number) => seek(frame / FPS), say: () => {}, refuse: () => {}, locked: null };
  }, [source, detail, playhead, seek]);
  const timeline = (
    <SourceTimeline
      seconds={seconds || Math.max(1, ...board.cuts.map((c) => c.to), ...board.ranges.map((r) => r.to))}
      cuts={board.cuts}
      picked={clip?.span.kind === "promoted" ? clip.span.cut.name : null}
      onPick={(name) => acts.pick(`cut:${name}`)}
      // A unit restored is a clip now: it leaves the dropped lane.
      dropped={board.dropped.filter((d) => !d.restored)}
      onRestore={(d) => acts.restore(source, d)}
      restoring={busy}
      playhead={playhead}
      ranges={board.ranges}
      pickedRange={clip?.span.kind === "range" ? clip.span.range.id : null}
      onPickRange={(id) => acts.pick(`range:${source}/${id}`)}
      source={source}
      detail={detail}
      board={board}
      onSeek={seek}
    />
  );
  return studio ? <StudioProvider value={studio}>{timeline}</StudioProvider> : timeline;
}

/** A run's line: its workflow and date (its steps' page), what it is doing, and its steps by state. */
function RunLine({ id, run, name }: { id: string; run: WorkflowRun | null; name: (workflow: string) => string }) {
  const tally: Partial<Record<WorkflowItemState, number>> = {};
  for (const i of run?.items ?? []) tally[i.state] = (tally[i.state] ?? 0) + 1;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {run ? (
        <a href={workflowsHref(run.workflow, id)} className="text-foreground underline underline-offset-4">
          {name(run.workflow)}, {shortDateTime(run.startedAt)}
        </a>
      ) : (
        <span>A run</span>
      )}
      {run && (
        <>
          <span>{runProgressLine(tally, run.state)}</span>
          <StateCounts counts={tally} />
        </>
      )}
    </li>
  );
}
