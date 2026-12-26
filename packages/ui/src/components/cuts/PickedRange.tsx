import { Check, Clapperboard, ExternalLink, FilePlus2, MoreHorizontal, Play, RotateCcw, Trash2, Undo2, X } from "lucide-react";
import type { CompositionSummary, CutRecut, CutState, RangeSetState, SourceCut, SourceDropped, SourceRange } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { devlogsHref } from "@/lib/library";
import { useOwnerTools } from "@/lib/owner-tools";
import { workflowsHref } from "@/lib/route";
import { ItemMenu, type MenuItem } from "@/components/studio/studio-toolbar";
import { ExportActions } from "@/components/ExportActions";
import { exportIdOfFile } from "@/lib/exports";
import { MadeBy } from "@/components/MadeBy";
import { at, cutPanelOf, type LaneSpan, rangeRenders, type SourceWord, studioHref } from "./board";
import { CutWordEditor } from "./CutWordEditor";
import type { CutWord } from "./cut-words";
import { RANGE_LOOK, StateDot } from "./SourceTimeline";

const EDGE_STEPS = [
  ["sentence", -1, "−sentence"],
  ["word", -1, "−word"],
  ["word", 1, "+word"],
  ["sentence", 1, "+sentence"],
] as const;

/**
 * A cut picked on the board or in the studio's inspector (548): one unified component for both ranges of a source and cuts
 * promoted to compositions of their own. Shows the head (state, who made it, Approve and Reject, Export, Detach a copy in the
 * menu, and its edges) and the body (why it was picked, transcript with marks, its exports to save or upload, and where it came from).
 */
export function PickedRange(props: RangeHeadProps & RangeBodyProps & { source: string }) {
  const span = props.span ?? (props.range ? { kind: "range" as const, key: `range:${props.range.id}`, from: props.range.from, to: props.range.to, range: props.range } : undefined);
  if (!span) return null;
  const panel = cutPanelOf(span, props.stateOf);
  return (
    <article aria-label={`Clip ${panel.title}`} className="min-w-0 space-y-4">
      <RangeHead {...props} span={span} />
      <RangeBody {...props} span={span} />
    </article>
  );
}

export interface RangeHeadProps {
  span?: LaneSpan;
  range?: SourceRange;
  source: string;
  summary?: CompositionSummary;
  stateOf?: (c: SourceCut) => CutState;
  /** What it is called on screen (`rangeTitle`): its first words when its name is only a file's; its name when unsaid. */
  title?: string;
  busy: boolean;
  error: string | null;
  onState?: (state: RangeSetState) => void;
  onEdges: (body: CutRecut, what: string) => void;
  onRender?: () => void;
  onRemove?: () => void;
  /** Detach a copy; none where it can't be. */
  onPromote?: () => void;
  /** Plays the source from a moment, in its seconds (the studio's player); none where there's no player of the source. */
  onPlay?: (t: number) => void;
  // Handlers for kind promoted (from PickedCut)
  onApprove?: () => void;
  onReject?: () => void;
  onBringBack?: () => void;
}

/** The cut's head: its state and who made it, Approve, Reject, Export, Detach a copy in the row menu, and its edges. */
export function RangeHead({
  span: givenSpan,
  range,
  source,
  summary,
  stateOf,
  title,
  busy,
  error,
  onState,
  onEdges,
  onRender,
  onRemove,
  onPromote,
  onPlay,
  onApprove,
  onReject,
  onBringBack,
}: RangeHeadProps) {
  const span = givenSpan ?? (range ? { kind: "range" as const, key: `range:${range.id}`, from: range.from, to: range.to, range } : null);
  if (!span) return null;
  const panel = cutPanelOf(span, stateOf);
  const look = RANGE_LOOK[panel.state] ?? RANGE_LOOK.proposed;
  const renders = span.kind === "range" ? rangeRenders(span.range) : { going: false, failed: false, file: null, stale: false };
  const back = panel.state === "rejected" && (span.kind === "promoted" ? !!panel.review && !!panel.run : true);

  // Studio address for "Open in the studio": studio address plus ?cut=<id>
  const cutId = span.kind === "range" ? span.range.id : span.cut.name;
  const studioBase = summary ? studioHref(summary) : devlogsHref(source);
  const studioUrl = `${studioBase}?cut=${encodeURIComponent(cutId)}`;

  const menuItems: MenuItem[] = [];
  const { simple } = useOwnerTools();
  if (span.kind === "range") {
    menuItems.push({
      id: "open-studio",
      label: "Open in the studio",
      icon: ExternalLink,
      run: () => {
        window.location.href = studioUrl;
      },
    });
    if (onPromote && !panel.copy) {
      menuItems.push({
        id: "detach",
        label: simple ? "Make it its own video" : "Detach a copy",
        icon: FilePlus2,
        disabled: busy,
        run: () => {
          onPromote();
        },
      });
    }
    if (panel.copy) {
      menuItems.push({
        id: "open-copy",
        label: "Open the copy",
        icon: ExternalLink,
        run: () => {
          window.location.href = devlogsHref(panel.copy!);
        },
      });
    }
  } else {
    // Promoted cut: menu holds "Open the copy"
    menuItems.push({
      id: "open-copy",
      label: "Open the copy",
      icon: ExternalLink,
      run: () => {
        window.location.href = summary ? studioHref(summary) : devlogsHref(panel.copy!);
      },
    });
    menuItems.push({
      id: "open-studio",
      label: "Open in the studio",
      icon: ExternalLink,
      run: () => {
        window.location.href = studioUrl;
      },
    });
  }

  return (
    <div aria-label={`Clip ${panel.title}`} className="min-w-0 space-y-4">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="tc inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[12px]">
            <StateDot state={panel.state} /> {look.word}
            {renders.going ? " · exporting" : renders.failed && panel.state !== "rendered" ? " · export failed" : ""}
          </span>
          {panel.unit?.group && <span className="tc rounded-full bg-muted px-2 py-0.5 text-[12px] text-muted-foreground">{panel.unit.group}</span>}
        </div>
        <h2 className="font-display break-words text-2xl leading-tight tracking-tight">{title ?? panel.title}</h2>
        {title && title !== panel.title && <p className="tc break-all text-[12px] text-muted-foreground">{panel.title}</p>}
        <p className="tc text-xs text-muted-foreground">
          {at(panel.from, true)} – {at(panel.to, true)} of the source · {at(panel.seconds, true)} long
          {panel.start !== undefined && ` · plays from ${at(panel.start, true)}`}
        </p>
        {panel.madeBy && <MadeBy madeBy={panel.madeBy} />}
        {panel.edited && <MadeBy madeBy={panel.edited} verb="Changed" />}
        {panel.review && (
          <p className="text-[12px] text-chart-1">
            Its run waits on your review: Approve or Reject answers it.
          </p>
        )}
        {!simple && panel.foldedFrom && <p className="text-[12px] text-muted-foreground" title="That composition is in the store's trash; its exports are this clip's">Was the composition {panel.foldedFrom.composition}, folded back</p>}
        {panel.copy && span.kind === "range" && (
          <a href={devlogsHref(panel.copy)} className="inline-flex items-center gap-1 text-xs text-primary underline-offset-4 hover:underline" title={simple ? "A video of its own" : "A composition of its own"}>
            <ExternalLink className="size-3" /> {simple ? `Open ${panel.copy}` : `Detached copy → open ${panel.copy}`}
          </a>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {back ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={onBringBack ?? (() => onState?.("proposed"))}
                title={span.kind === "promoted" ? "Undo the reject" : "Bring it back"}
              >
                {span.kind === "promoted" ? <Undo2 /> : <RotateCcw />} Bring back
              </Button>
              {span.kind === "promoted" && <span className="text-[12px] text-muted-foreground">{simple ? "Rejected. Bring back to reconsider." : "Rejected: its run skipped it. Bring back puts it back to proposed."}</span>}
            </>
          ) : (
            <>
              <Button
                size="sm"
                disabled={busy || panel.state !== "proposed"}
                onClick={onApprove ?? (() => onState?.("approved"))}
                title={panel.state === "proposed" ? (panel.review ? "Approve: its run goes on with it (A)" : "Approve it (A)") : "Approved already"}
              >
                <Check /> Approve <Kbd className="ml-1 bg-primary-foreground/15 text-primary-foreground">A</Kbd>
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || (panel.state !== "proposed" && !onReject && !onState)}
                onClick={onReject ?? (() => onState?.("rejected"))}
                title={panel.review ? "Reject: its run drops it (R)" : "Reject: it stays on the lane, struck through (R)"}
              >
                <X /> Reject <Kbd className="ml-1">R</Kbd>
              </Button>
              {span.kind === "promoted" && !panel.review && panel.state === "proposed" && (
                <span className="text-[12px] text-muted-foreground">{simple ? "Approving exports it as a vertical video." : "Restored, so no run holds it: approving exports it at 9:16."}</span>
              )}
            </>
          )}
          {onRender && (
            <Button size="sm" variant="outline" disabled={busy || renders.going || panel.state === "rejected"} onClick={onRender} title={panel.state === "rejected" ? "Rejected: bring it back to export" : renders.going ? "Exporting now" : "Export from the source"}>
              <Clapperboard /> {renders.going ? "Exporting…" : panel.state === "rendered" ? "Export again" : "Export"}
            </Button>
          )}
          <ItemMenu items={menuItems}>
            <Button
              size="icon-sm"
              variant="outline"
              disabled={busy}
              aria-label="More actions"
              title="More actions"
              onClick={(e) => {
                e.currentTarget.dispatchEvent(
                  new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    clientX: e.clientX,
                    clientY: e.clientY,
                  }),
                );
              }}
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </ItemMenu>
          {onRemove && span.kind === "range" && (
            <Button size="icon-sm" variant="ghost" disabled={busy} onClick={onRemove} title="Remove the clip from the source" aria-label="Remove the clip">
              <Trash2 />
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </header>

      <section aria-label="Edges" className="space-y-2">
        <p className="legend">{span.kind === "promoted" ? "Move an edge · cut again from the source" : "Move an edge"}</p>
        {(["start", "end"] as const).map((edge) => (
          <div key={edge} role="group" aria-label={`Move the ${edge}`} className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
            <span className="tc basis-full text-[12px] text-muted-foreground">{edge}</span>
            {EDGE_STEPS.map(([by, step, label]) => (
              <Button key={label} size="xs" variant="outline" disabled={busy} className="tc" title={`${edge === "start" ? "Start" : "End"} a ${by} ${step < 0 ? "earlier" : "later"}`} onClick={() => onEdges({ edge, by, step }, `${edge} ${label}`)}>
                {label}
              </Button>
            ))}
          </div>
        ))}
        {onPlay && (
          <Button size="xs" variant="ghost" onClick={() => onPlay(panel.start ?? panel.from)} title="Play the source from where the clip starts">
            <Play /> Play from its start
          </Button>
        )}
      </section>
    </div>
  );
}

export interface RangeBodyProps {
  span?: LaneSpan;
  range?: SourceRange;
  stateOf?: (c: SourceCut) => CutState;
  /** The source's words, in its seconds; null when it has none to read. */
  words: readonly (CutWord | SourceWord)[] | null;
  speakerMeta?: ReadonlyMap<string, { name: string; color: string }>;
  hasNext?: boolean;
  onPlay?: (t: number) => void;
  /** Where the player is, in the source's seconds: its word is lit and kept in view. */
  playhead?: number | null;
  /** Pauses the player and says where it stopped, in the source's seconds: a word opened to fix stops it, so what it said stays on screen. */
  onPause?: () => number | null;
  /** A misheard word corrected, the source's own word (the studio's Correct); none where its words can't be changed here. */
  onCorrect?: (w: CutWord, text: string) => Promise<unknown>;
  onTakeOut?: (from: CutWord, to: CutWord) => Promise<unknown> | void;
  onBringBackWords?: (at: number) => Promise<unknown> | void;
  onMoveToWord?: (edge: "start" | "end", word: CutWord) => Promise<unknown> | void;
  onSplit?: (at: CutWord) => Promise<unknown> | void;
  onJoin?: () => Promise<unknown> | void;
  onUndo?: () => Promise<unknown> | void;
  // For promoted cuts (moved from PickedCut):
  workflowOf?: (run: string) => string | null;
  restoredFrom?: SourceDropped | null;
  render?: string | null;
  rendering?: boolean;
  onExport?: () => void;
  busy?: boolean;
}

const toCutWords = (words: readonly (CutWord | SourceWord)[]): CutWord[] =>
  words.map((w) => ("pin" in w ? w : { pin: w.id, file: "", text: w.text, start: w.start, end: w.end, ...(w.heard ? { heard: w.heard } : {}) }));

/** The cut's body: why it was picked, as badges (its reason, score and marks, a mark playing from where it is), its words right under them, and its renders. */
export function RangeBody({
  span: givenSpan,
  range,
  stateOf,
  words,
  speakerMeta,
  hasNext = false,
  onPlay,
  playhead = null,
  onPause,
  onCorrect,
  onTakeOut,
  onBringBackWords,
  onMoveToWord,
  onSplit,
  onJoin,
  onUndo,
  workflowOf,
  restoredFrom,
  render,
  onExport,
  busy = false,
}: RangeBodyProps) {
  const { simple } = useOwnerTools();
  const span = givenSpan ?? (range ? { kind: "range" as const, key: `range:${range.id}`, from: range.from, to: range.to, range } : null);
  if (!span) return null;
  const panel = cutPanelOf(span, stateOf);
  const unit = panel.unit;
  const stale = span.kind === "promoted" && span.cut.renders.some((r) => r.stale);
  const workflow = panel.run && workflowOf ? workflowOf(panel.run) : null;
  const cutWords = words ? toCutWords(words) : null;

  return (
    <div className="min-w-0 space-y-3">
      {unit && (unit.reason || unit.score !== undefined || (unit.marks && unit.marks.length > 0)) && (
        <div aria-label="Why it was picked" className="flex flex-wrap items-center gap-1.5 text-[12px]">
          {unit.reason && (
            <span className="max-w-full rounded-md bg-muted px-2 py-0.5 leading-5 text-muted-foreground" title="Why it was picked">
              {unit.reason}
            </span>
          )}
          {unit.score !== undefined && <span className="tc rounded-full border px-2 py-0.5 text-muted-foreground">score {unit.score.toFixed(2)}</span>}
          {unit.marks.map((m, i) => (
            <button key={`${m.name}-${i}`} type="button" disabled={!onPlay} onClick={() => onPlay?.(m.at)} className="tc rounded-full px-2 py-0.5 text-muted-foreground ring-1 ring-chart-1 enabled:hover:bg-muted enabled:hover:text-foreground" title={onPlay ? `Play from ${m.name}` : undefined}>
              {m.name} {at(m.at, true)}
            </button>
          ))}
        </div>
      )}

      {cutWords && (
        <CutWordEditor
          words={cutWords}
          cut={{
            id: span.kind === "range" ? span.range.id : span.cut.name,
            from: panel.from,
            to: panel.to,
            fromPin: span.kind === "range" ? span.range.fromPin : undefined,
            toPin: span.kind === "range" ? span.range.toPin : undefined,
            out: span.kind === "range" ? span.range.out : undefined,
            marks: unit?.marks ?? [],
          }}
          readOnly={span.kind === "promoted"}
          hasNext={span.kind === "range" && hasNext}
          speakerMeta={speakerMeta}
          playhead={playhead}
          onPlay={onPlay}
          onPause={onPause}
          onCorrect={span.kind === "promoted" ? undefined : onCorrect}
          onTakeOut={span.kind === "promoted" ? undefined : onTakeOut}
          onBringBack={span.kind === "promoted" ? undefined : onBringBackWords}
          onMoveToWord={span.kind === "promoted" ? undefined : onMoveToWord}
          onSplit={span.kind === "promoted" ? undefined : onSplit}
          onJoin={span.kind === "promoted" ? undefined : onJoin}
          onUndo={onUndo}
          busy={busy}
        />
      )}

      <section aria-label="Its exports" className="space-y-1">
        <p className="legend">Exports</p>
        {span.kind === "range" ? (
          span.range.renders.length === 0 ? (
            <p className="text-xs text-muted-foreground">Not exported yet.</p>
          ) : (
            <ul className="tc space-y-0.5 text-[12px]">
              {span.range.renders.map((r, i) => (
                <li key={r.render ?? r.job ?? i} className="flex flex-wrap gap-x-2">
                  <span className={r.state === "failed" ? "text-destructive" : "text-muted-foreground"}>{r.state === "done" ? (r.stale ? "out of date" : "done") : r.state}</span>
                  <span>{r.format ?? "own shape"}</span>
                  <span className="text-muted-foreground">
                    {at(r.from)}–{at(r.to)}
                  </span>
                  {r.file && (
                    <a href={r.file} target="_blank" rel="noreferrer" className="text-primary underline-offset-4 hover:underline">
                      Play
                    </a>
                  )}
                  {r.files?.[0] && (
                    <a href={r.files[0]} target="_blank" rel="noreferrer" className="text-primary underline-offset-4 hover:underline" title="The carousel's first slide">
                      {r.files.length} slides
                    </a>
                  )}
                  {r.state === "done" && (r.file ?? r.files?.[0]) && <ExportActions id={exportIdOfFile((r.file ?? r.files![0])!)} file={r.file} className="w-full py-0.5" />}
                </li>
              ))}
            </ul>
          )
        ) : render ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <ExportActions id={exportIdOfFile(render)} file={render} />
            {stale && <span className="text-muted-foreground">out of date</span>}
            {stale && onExport && (
              <button type="button" disabled={busy} onClick={onExport} className="text-primary underline-offset-4 hover:underline disabled:opacity-50">
                Export again
              </button>
            )}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Not exported yet.</p>
        )}
      </section>

      {!simple && span.kind === "promoted" && (
        <section aria-label="Where it came from" className="space-y-1">
          <p className="legend">Where it came from</p>
          <MadeBy madeBy={panel.madeBy} missing />
          <dl className="tc grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-0.5 text-[12px]">
            <dt className="text-muted-foreground">span</dt>
            <dd>
              {at(panel.from)} – {at(panel.to)} · {at(panel.seconds)}
            </dd>
            <dt className="text-muted-foreground">composition</dt>
            <dd className="truncate">{panel.copy}</dd>
            {panel.run && (
              <>
                <dt className="text-muted-foreground">run</dt>
                <dd className="truncate">
                  {workflow ? (
                    <a href={workflowsHref(workflow, panel.run)} className="text-primary underline-offset-4 hover:underline">
                      {panel.run}
                    </a>
                  ) : (
                    panel.run
                  )}
                </dd>
              </>
            )}
            {panel.item && (
              <>
                <dt className="text-muted-foreground">item</dt>
                <dd className="truncate">{panel.item}</dd>
              </>
            )}
            {panel.restored && (
              <>
                <dt className="text-muted-foreground">restored from</dt>
                <dd className="break-words">
                  {restoredFrom ? (
                    <>
                      {restoredFrom.title ?? restoredFrom.unit}, dropped by run{" "}
                      {workflowOf?.(restoredFrom.run) ? (
                        <a href={workflowsHref(workflowOf(restoredFrom.run)!, restoredFrom.run)} className="text-primary underline-offset-4 hover:underline">
                          {restoredFrom.run}
                        </a>
                      ) : (
                        restoredFrom.run
                      )}{" "}
                      ({restoredFrom.item})
                    </>
                  ) : (
                    "a clip a run dropped"
                  )}
                </dd>
              </>
            )}
          </dl>
        </section>
      )}
    </div>
  );
}
