import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Scissors } from "lucide-react";
import type { CompositionDetail, CutRecut, RangeSetState, SourceCut, SourceCuts, SourceRange, TimeRange } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { laneSpans, markedCut, packRows, type LaneSpan } from "@/components/cuts/board";
import type { CutWord } from "@/components/cuts/cut-words";
import { PickedRange } from "@/components/cuts/PickedRange";
import { RANGE_LOOK } from "@/components/cuts/SourceTimeline";
import { api, explain, retryReach } from "@/lib/api";
import { cutsHref } from "@/lib/route";
import { cn } from "@/lib/utils";
import { inSpan, Row, useAxis, useViewSpan } from "../recipe-editor/timeline";
import { arrowFocus } from "./arrow-focus";
import { useAddressParam } from "./address";
import type { Run } from "./composition-helpers";
import { itemOf, type Pick } from "./selection";
import { usePlayheadSelect, useSimpleShow } from "./studio-context";
import { useVoiceSpeakers } from "./track-bands";
import type { VoiceWord } from "./words";
import type { PlayerElement } from "./project-panels";

/**
 * The source's Cuts lane (gig-stress-test 348): its cuts as ranges of it, each a block in its state's colour with its marks as
 * ticks, and the cuts promoted to compositions of their own as outlined blocks that open on the Cuts board. A block picked plays
 * from its start and opens in the inspector (`PickedRange`); "+" adds the range marked on the ruler as a cut. Every change is one
 * edit of the source, so the studio's Undo takes it back.
 */

const ROW_H = 26;

export type MakeCut = (span: { from: number; to: number; name?: string; fromPin?: string; toPin?: string }) => void;

const MakeCutContext = createContext<MakeCut | undefined>(undefined);
export const MakeCutProvider = MakeCutContext.Provider;
export const useMakeCut = () => useContext(MakeCutContext);

export interface CutsLane {
  lane: ReactNode;
  /** The picked range's panel, for the inspector; null when none is picked. */
  inspector: ReactNode | null;
  /** The picked range's id (kept in the address as `cut`, so a run's Review opens on it, 415); null when none is picked. */
  picked: string | null;
  /** How many cuts the lane holds: none, and it folds into "+ Add". */
  count: number;
  /** Adds the range marked as a cut, or says how to mark one. */
  add: () => void;
  /** Adds a proposed cut for an explicit span and name (from selected words/lines) and picks it. */
  addSpan: MakeCut;
}

export function useCutsLane({
  name,
  detail,
  pick,
  setPick,
  marked,
  run,
  seek,
  say,
  fps,
  words,
  player,
  keepCut,
}: {
  name: string;
  detail: CompositionDetail | undefined;
  pick: Pick;
  setPick: (p: Pick) => void;
  /** The range marked on the ruler, in seconds. */
  marked: TimeRange | null;
  run: Run;
  seek: (frame: number) => void;
  say: (words: string) => void;
  fps: number;
  words: readonly VoiceWord[];
  /** The studio's player, which previews the picked cut opening on its framing as its render does (436). */
  player: PlayerElement | null;
  /** The studio is held to this cut (`only=1`): `?cut=` is what holds it, so it stays in the address after picking the cut. */
  keepCut?: boolean;
}): CutsLane {
  const queryClient = useQueryClient();
  const cuts = useQuery({
    queryKey: ["cuts", name],
    queryFn: () => api.cuts(name),
    enabled: !!detail,
    retry: retryReach,
    refetchInterval: (q) => (q.state.data?.ranges.some((r) => r.renders.some((x) => x.state === "queued" || x.state === "rendering")) ? 4000 : false),
  });
  // Any change of the source, an Undo too, may be a range's: read them again once its history moves.
  const head = detail?.history?.head ?? null;
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: ["cuts", name] });
  }, [head, name, queryClient]);
  // One pick: a cut is `item:cuts:<id>` in ?sel=. An old link's ?cut= is moved onto it once, when nothing else is picked.
  const picked = itemOf(pick, "cuts");
  const setPicked = (id: string | null) => setPick(id === null ? null : { kind: "item", lane: "cuts", id });
  const [oldCut, setOldCut] = useAddressParam("cut");
  useEffect(() => {
    if (!oldCut) return;
    if (!pick) setPick({ kind: "item", lane: "cuts", id: oldCut });
    if (!keepCut) setOldCut(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oldCut, keepCut]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ranges = cuts.data?.ranges ?? [];
  const range = ranges.find((r) => r.id === picked) ?? null;
  const promotedCut = cuts.data?.cuts.find((c) => c.name === picked) ?? null;
  // A range picked by the address (a link from a run's Review) plays from its start once it is read.
  const sought = useRef(false);
  useEffect(() => {
    if (sought.current) return;
    if (range) {
      sought.current = true;
      seek(Math.round((range.start ?? range.from) * fps));
    } else if (promotedCut) {
      sought.current = true;
      seek(Math.round(promotedCut.from * fps));
    }
  }, [range, promotedCut, seek, fps]);
  // The player opens the picked cut on its framing, as its render does (two-new-shows 436): the scene playing at its first frame
  // says that second (`data-hs-opens`), and the cue runtime plays a key starting just after it from there, or the key on there landed.
  // ponytail: a scene of the composition's own, not one inside a group.
  const opensAt = range ? (range.start ?? range.from) : promotedCut ? promotedCut.from : null;
  const opensIn = opensAt === null ? undefined : detail?.shotsInOrder.find((s) => s.start <= opensAt && opensAt < s.start + s.seconds);
  const opensSlot = opensIn?.slot ?? null;
  const opensSecond = opensIn && opensAt !== null ? String(Math.round((opensAt - opensIn.start) * 1000) / 1000) : null;
  useEffect(() => {
    const iframe = player?.iframeElement;
    if (!iframe || opensSlot === null || opensSecond === null) return;
    let host: HTMLElement | null = null;
    const mark = () => {
      host = iframe.contentDocument?.querySelector<HTMLElement>(`[data-composition-id="${CSS.escape(opensSlot)}"]`) ?? null;
      if (host) host.dataset.hsOpens = opensSecond;
    };
    mark();
    iframe.addEventListener("load", mark);
    return () => {
      iframe.removeEventListener("load", mark);
      if (host) delete host.dataset.hsOpens;
    };
  }, [player, opensSlot, opensSecond]);
  const isPin = (pin: string) => /^([^:]+:)?w[0-9]+$/.test(pin);
  const pinOr = (pin: string, sec: number) => (isPin(pin) ? pin : sec);

  /** One change of the source, then the composition read again so its Undo knows it. */
  const act = async (work: () => Promise<unknown>, said: string | (() => string)) => {
    setBusy(true);
    setError(null);
    let failed: unknown = null;
    await run(async () => {
      try {
        await work();
      } catch (e) {
        failed = e;
      }
      return api.composition(name);
    });
    setBusy(false);
    await queryClient.invalidateQueries({ queryKey: ["cuts", name] });
    if (failed) setError(explain(failed).detail);
    else say(typeof said === "function" ? said() : said);
  };
  const choose = (r: SourceRange) => {
    setPicked(r.id);
    setError(null);
    seek(Math.round((r.start ?? r.from) * fps));
  };
  const choosePromoted = (c: SourceCut) => {
    setPicked(c.name);
    setError(null);
    seek(Math.round(c.from * fps));
  };
  const add = () => {
    const span = markedCut(marked);
    if (!span) return say("Mark a range first (I and O at the playhead, or ⇧ drag on the ruler), then add it as a clip");
    void act(async () => {
      const made = await api.addCutRange(name, span);
      if (made.range) setPicked(made.range.id);
    }, "Added a clip: it is proposed, on the Clips row");
  };
  const addSpan: MakeCut = (span) => {
    const from = Math.round(span.from * 1000) / 1000;
    const to = Math.round(span.to * 1000) / 1000;
    if (!(to - from >= 0.1)) return say("Pick a slightly longer stretch to make a clip");
    let madeName = span.name ?? "cut";
    void act(
      async () => {
        const made = await api.addCutRange(name, {
          from,
          to,
          ...(span.name ? { name: span.name } : {}),
          ...(span.fromPin ? { fromPin: span.fromPin } : {}),
          ...(span.toPin ? { toPin: span.toPin } : {}),
        });
        if (made.range) {
          madeName = made.range.name;
          setPicked(made.range.id);
          seek(Math.round((made.range.start ?? made.range.from) * fps));
        }
      },
      () => `Made a clip: ${madeName}`,
    );
  };

  const hasNextRange = useMemo(() => {
    if (!range) return false;
    const sorted = [...ranges].sort((a, b) => a.from - b.from || a.to - b.to);
    const idx = sorted.findIndex((r) => r.id === range.id);
    return idx >= 0 && idx < sorted.length - 1;
  }, [range, ranges]);

  const pausePlayer = () => {
    if (!player) return null;
    player.pause();
    return player.currentTime ?? null;
  };

  const inspector = detail && range ? (
    <CutRangeInspector
      detail={detail}
      words={words}
      hasNext={hasNextRange}
      onClose={() => setPicked(null)}
      range={range}
      source={name}
      busy={busy}
      error={error}
      onState={(state: RangeSetState) => void act(() => api.decideCutRange(name, range, state), `${range.name}: ${state}`)}
      onEdges={(body: CutRecut, what: string) => void act(() => api.moveCutRange(name, range.id, body), `${range.name}: ${what}`)}
      onRender={() => void act(() => api.renderCutRange(name, range.id), `Exporting ${range.name}: Exports shows it going`)}
      onRemove={() => {
        setPicked(null);
        void act(() => api.removeCutRange(name, range.id), `Removed ${range.name}: Undo brings it back`);
      }}
      onPromote={() => void act(() => api.promoteCutRange(name, range.id), `Detached a copy: ${range.name}`)}
      onPlay={(t) => seek(Math.round(t * fps))}
      onPause={pausePlayer}
      onCorrect={(w, text) => run(() => api.editWord(name, w.file, w.pin, { text }))}
      onTakeOut={(from, to) =>
        void act(
          () => api.takeOutWords(name, range.id, { from: pinOr(from.pin, from.start), to: pinOr(to.pin, to.end) }),
          `${range.name}: took out ${from.pin === to.pin ? `“${from.text}”` : `“${from.text}…${to.text}”`}`,
        )
      }
      onBringBack={(at) => void act(() => api.bringBackWords(name, range.id, { at }), `${range.name}: brought back words`)}
      onMoveToWord={(edge, w) =>
        void act(
          () =>
            api.moveCutRange(
              name,
              range.id,
              edge === "start" ? (isPin(w.pin) ? { fromPin: w.pin } : { from: w.start }) : isPin(w.pin) ? { toPin: w.pin } : { to: w.end },
            ),
          `${range.name}: ${edge} to “${w.text}”`,
        )
      }
      onSplit={(at) =>
        void act(() => api.splitCut(name, range.id, { at: pinOr(at.pin, at.start) }), `${range.name}: split at “${at.text}”`)
      }
      onJoin={() => void act(() => api.joinCuts(name, range.id), `${range.name}: joined with next`)}
    />
  ) : detail && promotedCut ? (
    <PromotedCutInspector
      detail={detail}
      words={words}
      onClose={() => setPicked(null)}
      promotedCut={promotedCut}
      source={name}
      busy={busy}
      error={error}
      onEdges={(body: CutRecut, what: string) => void act(() => api.recut(promotedCut.name, body), `Moved the edges of ${promotedCut.title}: ${what}`)}
      onRender={() => void act(() => api.render({ composition: promotedCut.name, formats: ["9x16"] }), `Exporting ${promotedCut.title}: Exports shows it going`)}
      onPlay={(t) => seek(Math.round(t * fps))}
      onPause={pausePlayer}
    />
  ) : null;

  const count = ranges.length + (cuts.data?.cuts.length ?? 0);
  const lane = cuts.data ? <CutsLaneRows cuts={cuts.data} fps={fps} picked={picked} onPick={choose} onPickPromoted={choosePromoted} onAdd={add} canAdd={!!markedCut(marked) && !busy} source={name} /> : null;
  return { lane, inspector, picked, count, add, addSpan };
}

export function CutsLaneRows({
  cuts,
  fps,
  picked,
  onPick,
  onAdd,
  canAdd = false,
  source,
  onPickPromoted,
}: {
  cuts: SourceCuts;
  fps: number;
  picked: string | null;
  onPick: (r: SourceRange) => void;
  onAdd?: () => void;
  canAdd?: boolean;
  source: string;
  onPickPromoted?: (cut: SourceCut) => void;
}) {
  const a = useAxis();
  const simpleShow = useSimpleShow();
  const view = useViewSpan();
  const spans = useMemo(() => laneSpans(cuts.ranges, cuts.cuts), [cuts]);
  const packedRows = useMemo(() => packRows(spans, (s) => ({ from: s.from, to: s.to })), [spans]);
  const rows = Math.max(1, packedRows.length);
  const label = (i: number) =>
    i === 0 ? (
      <div className="flex h-full items-center gap-1 pr-1.5">
        <a href={cutsHref(source)} className="flex min-w-0 flex-1 items-center gap-2 px-3 text-[12px] text-muted-foreground hover:text-foreground" title={simpleShow ? "Open this show's clips" : "The recording's clips: open them on the Clips board"}>
          <Scissors className="size-3.5 shrink-0" />
          <span className="truncate">Clips</span>
        </a>
        {/* On a comedian's show the + comes with a range to add. */}
        {onAdd && (canAdd || !simpleShow) && (
          <Button size="icon-xs" variant="ghost" disabled={!canAdd} onClick={onAdd} title={canAdd ? "Add the marked range as a clip" : "Mark with I and O to add a clip"} aria-label="Add marked range">
            <Plus />
          </Button>
        )}
      </div>
    ) : (
      <span />
    );
  return (
    <>
      {Array.from({ length: rows }, (_, row) => (
        <Row key={row} h={ROW_H} label={label(row)} group={row === 0 ? "Clips" : `Clips, row ${row + 1}`} className={row < rows - 1 ? "border-b-0" : undefined}>
          {spans.length === 0 && row === 0 && <div className="flex h-full items-center px-3 text-[12px] text-muted-foreground">{simpleShow ? "Pick words in the Script, then Make a clip" : "No clips yet: mark on the ruler and press + to add one"}</div>}
          {(packedRows[row] ?? [])
            .filter((item) => view.to === Infinity || inSpan(a, view, item.from * fps, item.to * fps))
            .map((item) => (
              <CutChip key={item.key} span={item} fps={fps} picked={item.kind === "range" && item.range.id === picked} onPick={onPick} source={source} onPickPromoted={onPickPromoted} />
            ))}
        </Row>
      ))}
    </>
  );
}

export const CutsLane = CutsLaneRows;

/** One block: a range (its state's colour, its marks as ticks), or a promoted cut, outlined, opening on the board. */
export function CutChip({
  span,
  fps,
  picked,
  onPick,
  source,
  onPickPromoted,
}: {
  span: LaneSpan;
  fps: number;
  picked: boolean;
  onPick: (r: SourceRange) => void;
  source: string;
  onPickPromoted?: (cut: SourceCut) => void;
}) {
  const simpleShow = useSimpleShow();
  const a = useAxis();
  const left = a.x(span.from * fps);
  const width = Math.max(8, a.x(span.to * fps) - left);
  if (span.kind === "promoted") {
    const c = span.cut;
    if (onPickPromoted) {
      return (
        <button
          type="button"
          onClick={() => onPickPromoted(c)}
          data-cut={c.name}
          onKeyDown={(e) => arrowFocus(e, Array.from(e.currentTarget.ownerDocument.querySelectorAll<HTMLElement>("[data-range], [data-cut]")))}
          title={`${c.title}\nDetached copy, ${c.state}`}
          className="tc absolute top-[3px] flex h-5 items-center truncate rounded-[4px] border border-dashed border-foreground/40 bg-background/60 px-1.5 text-[12px] leading-[18px] text-muted-foreground outline-none hover:border-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          style={{ left, width }}
        >
          ↗ {c.title}
        </button>
      );
    }
    return (
      <a
        href={`${cutsHref(source)}?cut=${encodeURIComponent(c.name)}`}
        data-cut={c.name}
        title={simpleShow ? `${c.title}\nSeparate video, ${c.state}` : `${c.title}\nDetached copy, ${c.state}: opens on the Clips board`}
        className="tc absolute top-[3px] flex h-5 items-center truncate rounded-[4px] border border-dashed border-foreground/40 bg-background/60 px-1.5 text-[12px] leading-[18px] text-muted-foreground outline-none hover:border-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        style={{ left, width }}
      >
        ↗ {c.title}
      </a>
    );
  }
  const r = span.range;
  return (
    <button
      type="button"
      data-range={r.id}
      onKeyDown={(e) => arrowFocus(e, Array.from(e.currentTarget.ownerDocument.querySelectorAll<HTMLElement>("[data-range], [data-cut]")))}
      data-state={r.state}
      aria-pressed={picked}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => onPick(r)}
      title={`${r.name}\n${RANGE_LOOK[r.state].word}`}
      className={cn("tc absolute top-[3px] h-5 overflow-hidden rounded-[4px] border px-1.5 text-left text-[12px] leading-[18px] outline-none focus-visible:ring-2 focus-visible:ring-ring", RANGE_LOOK[r.state].span, picked && "z-10 ring-2 ring-primary ring-offset-1 ring-offset-background")}
      style={{ left, width }}
    >
      {(r.unit?.marks ?? [])
        .filter((m) => m.at > r.from && m.at < r.to)
        .map((m, i) => (
          <span key={i} aria-hidden title={m.name} className="pointer-events-none absolute inset-y-0 w-px bg-foreground/60" style={{ left: a.x(m.at * fps) - left }} />
        ))}
      <span className="relative truncate">{r.name}</span>
    </button>
  );
}

export const SpanBlock = CutChip;

function useInspectorCutWords(detail: CompositionDetail, words: readonly VoiceWord[]) {
  const speakers = useVoiceSpeakers(detail, words);
  const cutWords = useMemo<CutWord[]>(
    () =>
      words.map((w, i) => ({
        pin: w.id,
        file: w.file,
        text: w.text,
        start: w.start,
        end: w.end,
        ...(w.heard !== undefined ? { heard: w.heard } : {}),
        ...(speakers?.[i] ? { who: speakers[i]!.label } : {}),
      })),
    [words, speakers],
  );
  const speakerMeta = useMemo(() => {
    if (!speakers) return undefined;
    const map = new Map<string, { name: string; color: string }>();
    for (const s of speakers) if (s && !map.has(s.label)) map.set(s.label, { name: s.name, color: s.color });
    return map.size > 0 ? map : undefined;
  }, [speakers]);
  return { cutWords, speakerMeta };
}

function CutRangeInspector({
  detail,
  words,
  hasNext,
  onClose,
  range,
  source,
  busy,
  error,
  onState,
  onEdges,
  onRender,
  onRemove,
  onPromote,
  onPlay,
  onPause,
  onCorrect,
  onTakeOut,
  onBringBack,
  onMoveToWord,
  onSplit,
  onJoin,
}: {
  detail: CompositionDetail;
  words: readonly VoiceWord[];
  hasNext: boolean;
  onClose: () => void;
  range: SourceRange;
  source: string;
  busy: boolean;
  error: string | null;
  onState: (state: RangeSetState) => void;
  onEdges: (body: CutRecut, what: string) => void;
  onRender: () => void;
  onRemove: () => void;
  onPromote: () => void;
  onPlay: (t: number) => void;
  onPause: () => number | null;
  onCorrect: (w: CutWord, text: string) => Promise<unknown>;
  onTakeOut: (from: CutWord, to: CutWord) => void;
  onBringBack: (at: number) => void;
  onMoveToWord: (edge: "start" | "end", w: CutWord) => void;
  onSplit: (at: CutWord) => void;
  onJoin: () => void;
}) {
  const playhead = usePlayheadSelect((t) => Math.round(t * 10) / 10);
  const { cutWords, speakerMeta } = useInspectorCutWords(detail, words);
  return (
    <div className="space-y-3 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="legend">Clip of this recording</p>
        <button type="button" onClick={onClose} className="text-[12px] text-muted-foreground underline-offset-4 hover:underline">
          Close
        </button>
      </div>
      <PickedRange
        key={range.id}
        span={{ kind: "range", key: `range:${range.id}`, from: range.from, to: range.to, range }}
        range={range}
        source={source}
        words={cutWords.length ? cutWords : null}
        speakerMeta={speakerMeta}
        hasNext={hasNext}
        playhead={playhead}
        busy={busy}
        error={error}
        onState={onState}
        onEdges={onEdges}
        onRender={onRender}
        onRemove={onRemove}
        onPromote={onPromote}
        onPlay={onPlay}
        onPause={onPause}
        onCorrect={onCorrect}
        onTakeOut={onTakeOut}
        onBringBackWords={onBringBack}
        onMoveToWord={onMoveToWord}
        onSplit={onSplit}
        onJoin={onJoin}
      />
    </div>
  );
}

function PromotedCutInspector({
  detail,
  words,
  onClose,
  promotedCut,
  source,
  busy,
  error,
  onEdges,
  onRender,
  onPlay,
  onPause,
}: {
  detail: CompositionDetail;
  words: readonly VoiceWord[];
  onClose: () => void;
  promotedCut: SourceCut;
  source: string;
  busy: boolean;
  error: string | null;
  onEdges: (body: CutRecut, what: string) => void;
  onRender: () => void;
  onPlay: (t: number) => void;
  onPause: () => number | null;
}) {
  const playhead = usePlayheadSelect((t) => Math.round(t * 10) / 10);
  const { cutWords, speakerMeta } = useInspectorCutWords(detail, words);
  return (
    <div className="space-y-3 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="legend">Clip copy</p>
        <button type="button" onClick={onClose} className="text-[12px] text-muted-foreground underline-offset-4 hover:underline">
          Close
        </button>
      </div>
      <PickedRange
        key={promotedCut.name}
        span={{ kind: "promoted", key: `cut:${promotedCut.name}`, from: promotedCut.from, to: promotedCut.to, cut: promotedCut }}
        source={source}
        words={cutWords.length ? cutWords : null}
        speakerMeta={speakerMeta}
        playhead={playhead}
        busy={busy}
        error={error}
        onEdges={onEdges}
        onRender={onRender}
        onPlay={onPlay}
        onPause={onPause}
      />
    </div>
  );
}
