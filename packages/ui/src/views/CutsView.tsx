import { isTyping } from "@/components/recipe-editor/controls";
import { type MutableRefObject, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCheck, Clapperboard } from "lucide-react";
import type { CompositionDetail, CompositionSummary, CutRangeAdd, CutRangeAnswer, CutRecut, CutState, RangeSetState, SourceCut, SourceCuts, SourceDropped, SourceRange, WorkflowItemState, WorkflowRun } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { api, explain, retryReach } from "@/lib/api";
import { formatDateTime, shortDateTime } from "@/lib/format";
import { liveValue } from "@/lib/live-value";
import { emptyLine } from "@/lib/projects";
import { useOwnerTools } from "@/lib/owner-tools";
import { cutsHref, projectClipsHref, projectHref, projectsHref, exportsHref, runCutsHref, workflowsHref } from "@/lib/route";
import { StateCounts } from "@/components/workflows/states";
import { alreadyDone, approvedLine, at, boardCuts, caughtUp, clipsProjectOf, cutFromWords, goingRangeExportsOf, laneSpans, markTones, matchCutParam, neighbour, nextSpan, openingSpan, rangeRef, rangeRenders, rangesToApprove, rangesToExport, rangeTitle, referenceOf, runProgressLine, renderGoing, rendersOf, restoredFrom, shownState, sourceWords, spanCounts, studioHref, toApprove, toRender, type LaneSpan, type SourceWord } from "@/components/cuts/board";
import { CutWordEditor } from "@/components/cuts/CutWordEditor";
import type { CutWord } from "@/components/cuts/cut-words";
import { PickedRange, RangeBody, RangeHead } from "@/components/cuts/PickedRange";
import { RangePlayer, type RangeKeys } from "@/components/cuts/RangePlayer";
import { RANGE_LOOK, SourceTimeline, StateDot } from "@/components/cuts/SourceTimeline";
import { isSpeakers, labelColor, labelName, speakerLookup } from "@/components/studio/bands";
import { StudioProvider, type Studio } from "@/components/studio/studio-context";
import { FPS } from "@/components/studio/composition-helpers";

/** How long a state the owner set stands on the board without the engine saying it too (a render that failed, say). */
const HOLD_MS = 30_000;
const isPin = (pin: string) => /^([^:]+:)?w[0-9]+$/.test(pin);
const pinOr = (pin: string, sec: number) => (isPin(pin) ? pin : sec);

const hashParam = (key: string): string | null => new URLSearchParams(window.location.hash.split("?")[1] ?? "").get(key);

/**
 * `#/:compositions/<source>/cuts` redirects to the Clips tab (760) of the project that lists the source's cuts, preserving `?cut=`.
 * Falls back to the standalone board only when no project does (Loose).
 */
export function CutsView({ source }: { source: string }) {
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects, retry: retryReach });
  const project = useMemo(() => {
    const all = compositions.data ?? [];
    const cut = hashParam("cut");
    const holds = clipsProjectOf(source, all, cut?.startsWith(`${source}/`) ? cut.slice(source.length + 1) : cut);
    // A recording nothing was cut from yet opens its own project's tab, which says how to find clips.
    if (holds || !compositions.data || all.some((c) => c.name === source || c.cut?.source.source === source)) return holds;
    const folder = source.includes("/") ? source.split("/")[0] : null;
    const proj = projects.data?.projects.find(
      (p) =>
        p.name !== null &&
        ((folder && p.folders.some((f) => f.name === folder)) || p.picks.some((k) => k.kind === "recording" && k.recording === source)),
    );
    return proj?.name ?? null;
  }, [compositions.data, projects.data, source]);
  const loading = compositions.isPending || projects.isPending;
  useEffect(() => {
    if (!project) return;
    const cut = hashParam("cut");
    const qualified = cut ? (cut.includes("/") ? cut : rangeRef(source, cut)) : null;
    window.location.replace(projectClipsHref(project, { cut: qualified }));
  }, [project, source]);
  if (loading || project) {
    return (
      <div className="mx-auto max-w-[1680px] px-5 pt-6">
        <p className="text-sm text-muted-foreground">Opening Clips…</p>
      </div>
    );
  }
  return <CutsBoard source={source} run={null} />;
}

/**
 * `#/:compositions/cuts?run=<run>` redirects to the run's project Clips tab (760), preserving `?cut=` and naming the run, so the tab
 * lists what it cut even when it isn't the project's newest. Falls back to the standalone board only when no project is known (Loose).
 */
export function RunCutsView({ run }: { run: string }) {
  const runQuery = useQuery({ queryKey: ["workflow-run", run], queryFn: () => api.workflowRun(run), retry: retryReach });
  const runCuts = useQuery({ queryKey: ["cuts", "run", run], queryFn: () => api.runCuts(run), retry: retryReach });
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  const project = useMemo(() => {
    if (runQuery.data?.project) return runQuery.data.project;
    const all = compositions.data ?? [];
    return (runCuts.data?.sources ?? []).map((s) => clipsProjectOf(s.source, all)).find((p) => p !== null) ?? null;
  }, [runQuery.data, runCuts.data, compositions.data]);
  const loading = runQuery.isPending || (!runQuery.data?.project && (runCuts.isPending || compositions.isPending));
  useEffect(() => {
    if (project) window.location.replace(projectClipsHref(project, { cut: hashParam("cut"), run }));
  }, [project, run]);
  if (loading || project) {
    return (
      <div className="mx-auto max-w-[1680px] px-5 pt-6">
        <p className="text-sm text-muted-foreground">Opening Clips…</p>
      </div>
    );
  }
  return <CutsBoard source={null} run={run} />;
}

/**
 * The project's Clips tab (760): Play, Approve, Reject and Export approved for every show in the project.
 */
export function ProjectCutsBoard({ project, sources }: { project: string; sources: readonly string[] }) {
  return <CutsBoard source={null} run={null} projectScope={project} projectSources={sources} />;
}

type Held = Map<string, { state: CutState; from: CutState }>;
/** Which part of a picked range is drawn where: its head beside the player, its body under the timeline, or both in one column. */
type RangePart = "head" | "body" | "both";

function CutsBoard({ source, run: runScope, projectScope = null, projectSources }: { source: string | null; run: string | null; projectScope?: string | null; projectSources?: readonly string[] }) {
  const queryClient = useQueryClient();
  const goingRefetch = (boards: readonly SourceCuts[] | undefined) => (boards?.some((b) => b.cuts.some(renderGoing)) ? 5000 : false);
  const one = useQuery({ queryKey: ["cuts", source], queryFn: () => api.cuts(source!), enabled: source !== null, retry: retryReach, refetchInterval: (q) => goingRefetch(q.state.data ? [q.state.data] : undefined) });
  const many = useQuery({ queryKey: ["cuts", "run", runScope], queryFn: () => api.runCuts(runScope!), enabled: runScope !== null, retry: retryReach, refetchInterval: (q) => goingRefetch(q.state.data?.sources) });
  const projectQueries = useQueries({
    queries: (projectScope ? (projectSources ?? []) : []).map((s) => ({
      queryKey: ["cuts", s],
      queryFn: () => api.cuts(s),
      retry: retryReach,
      refetchInterval: (q: { state: { data?: SourceCuts } }) => goingRefetch(q.state.data ? [q.state.data] : undefined),
    })),
  });
  const projectLoading = projectScope !== null && projectQueries.some((q) => q.isPending);
  const projectError = projectScope !== null ? (projectQueries.find((q) => q.isError)?.error ?? null) : null;
  const boardError = projectScope !== null ? projectError : runScope ? many.error : one.error;
  const boardPending = projectScope !== null ? projectLoading : runScope ? many.isPending : one.isPending;
  const boards = useMemo<SourceCuts[] | undefined>(() => {
    if (projectScope !== null) {
      if (projectLoading) return undefined;
      return projectQueries.flatMap((q) => (q.data ? [q.data] : [])).filter((b) => b.ranges.length > 0 || b.cuts.length > 0 || b.dropped.length > 0);
    }
    return runScope ? many.data?.sources : one.data ? [one.data] : undefined;
  }, [projectScope, projectLoading, projectQueries, runScope, many.data, one.data]);
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach, staleTime: 60_000 });

  const all = useMemo(() => boardCuts(boards ?? []), [boards]);
  const list = all.map((e) => e.cut);
  const sourceOf = new Map(all.map((e) => [e.cut.name, e.source]));
  const droppedAll = (boards ?? []).flatMap((b) => b.dropped);
  const runIds = [...new Set([...(runScope ? [runScope] : []), ...list.flatMap((c) => c.run ?? []), ...droppedAll.map((d) => d.run)])];
  const runQueries = useQueries({ queries: runIds.map((id) => ({ queryKey: ["workflow-run", id], queryFn: () => api.workflowRun(id), retry: retryReach })) });
  const runs = new Map(runQueries.flatMap((q) => (q.data ? [[q.data.id, q.data] as const] : [])));
  // Its renders as Exports has them: its newest finished video to download, and which have one going, which holds Export approved back.
  const exportsList = useQuery({
    queryKey: ["exports", "board"],
    queryFn: () => api.exports({ limit: "500" }),
    retry: retryReach,
    refetchInterval: (q) => (q.state.data?.exports.some((e) => e.state === "queued" || e.state === "rendering") ? 5000 : false),
  });
  const renders = useMemo(() => rendersOf(exportsList.data?.exports ?? []), [exportsList.data]);
  // A render that ends is read by the engine into the cut's state (rendered, or still stale).
  const finished = (exportsList.data?.exports ?? []).filter((e) => e.state === "done").length;
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: ["cuts"] });
  }, [finished]);

  // A state the owner just set shows at once and stands until the engine says something else (340): Approve all never flashes back.
  const [held, setHeld] = useState<Held>(() => new Map());
  useEffect(() => {
    const gone = caughtUp(held, list);
    if (gone.length > 0)
      setHeld((h) => {
        const next = new Map(h);
        for (const name of gone) next.delete(name);
        return next;
      });
  }, [boards]);
  const hold = (pairs: readonly (readonly [SourceCut, CutState])[]) => {
    const set = pairs.map(([c, state]) => [c.name, { state, from: c.state }] as const);
    setHeld((h) => new Map([...h, ...set]));
    setTimeout(() => setHeld((h) => new Map([...h].filter(([name, v]) => !set.some(([n, s]) => n === name && s === v)))), HOLD_MS);
  };
  const release = (names: readonly string[]) => setHeld((h) => new Map([...h].filter(([name]) => !names.includes(name))));
  const shown = (c: SourceCut) => shownState(c, renders.going, held);
  const states = new Map<string, CutState>(list.map((c) => [c.name, shown(c)]));
  // What the header counts is what the lane draws: the ranges and the cuts no range holds, each in its state.
  const spans = (boards ?? []).flatMap((b) => laneSpans(b.ranges, b.cuts, b.source));
  const counts = spanCounts(spans, (c) => states.get(c.name) ?? c.state);
  const tones = useMemo(() => markTones(list), [boards]);
  const summaries = new Map((compositions.data ?? []).map((c) => [c.name, c]));

  // The cut picked rides in the hash's query (`?cut=`), so the studio's way back lands on it.
  const [picked, setPickedState] = useState<string | null>(null);
  const [pickedRange, setPickedRange] = useState<{ source: string; id: string } | null>(null);
  const [playhead, setPlayhead] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const replaceCutUrl = (id: string | null) => {
    const target = projectScope
      ? projectClipsHref(projectScope, { cut: id, run: hashParam("run") })
      : runScope
        ? runCutsHref(runScope, id)
        : `${cutsHref(source!)}${id ? `?cut=${encodeURIComponent(id)}` : ""}`;
    window.history.replaceState(null, "", target);
  };
  const setPicked = (name: string | null) => {
    setPickedState(name);
    setPlayhead(null);
    setError(null);
    replaceCutUrl(name);
  };
  const cut = list.find((c) => c.name === picked) ?? null;

  const start = () => {
    setError(null);
    setSaid(null);
  };
  const after = async (run?: WorkflowRun) => {
    if (run) queryClient.setQueryData(["workflow-run", run.id], run);
    await queryClient.invalidateQueries({ queryKey: ["cuts"] });
    void queryClient.invalidateQueries({ queryKey: ["workflow-runs"] });
  };
  // A cut that is a range of its source (348), picked on the same lane: its panel stands in for the picked cut's.
  const rangesAll = (boards ?? []).flatMap((b) => b.ranges.map((range) => ({ source: b.source, range })));
  const rangePicked = pickedRange ? (rangesAll.find((e) => e.source === pickedRange.source && e.range.id === pickedRange.id) ?? null) : null;
  const pickCut = (name: string) => {
    setPickedRange(null);
    setPicked(name);
  };
  const pickRange = (s: string, id: string) => {
    setError(null);
    setPlayhead(null);
    setPickedState(null);
    setPickedRange({ source: s, id });
    replaceCutUrl(projectScope || runScope ? rangeRef(s, id) : id);
  };
  const decideRange = (s: string, r: SourceRange, state: RangeSetState) => rangeAct.mutate({ work: () => api.decideCutRange(s, r, state), said: `${r.name}: ${state}` });
  // A misheard word fixed here is the show's word, through the studio's own Correct: every cut holding it says it, and Undo in the
  // show's studio takes it back. The player isn't read again for it (it would stop and reload): its captions catch up on the next open.
  const fixWord = useMutation({
    mutationFn: ({ source: s, file, w, text }: { source: string; file: string; w: CutWord; text: string }) => api.editWord(s, file, w.pin, { text }),
    onMutate: start,
    onSuccess: async (_, { source: s, w, text }) => {
      const hasCopy = (boards ?? []).some((b) => b.cuts.some((c) => c.from <= w.end && c.to >= w.start));
      setSaid(`“${w.text}” is “${text}” now, ${hasCopy ? "copies keep the old word" : "in every cut that holds it"}: Undo in the show's studio takes it back`);
      await queryClient.invalidateQueries({ queryKey: ["transcript", s] });
    },
    onError: (e) => setError(explain(e).detail),
  });
  // What the keys reach of the side player; its time, a tenth of a second at a time, is the board's playhead.
  const keys = useRef<RangeKeys>({ player: null, playOn: null });
  const playerTime = (t: number) => setPlayhead(Math.round(t * 10) / 10);
  // The span picked on the lanes, and the board opening on the first that waits on you (not played), unless a way back names its cut.
  const pickedKey = rangePicked ? `range:${rangeRef(rangePicked.source, rangePicked.range.id)}` : cut ? `cut:${cut.name}` : null;
  const lanes = (boards ?? []).flatMap((b) => laneSpans(b.ranges, b.cuts, b.source));
  const pickSpan = (span: LaneSpan, play: boolean) => {
    if (span.kind === "range") {
      const spanSource = span.source ?? source ?? "";
      keys.current.playOn = play ? rangeRef(spanSource, span.range.id) : null;
      pickRange(spanSource, span.range.id);
    } else pickCut(span.cut.name);
  };
  const opened = useRef(false);
  // The source of the clip a link named: a project lists several, and its section may be below the fold.
  const [landOn, setLandOn] = useState<string | null>(null);
  useEffect(() => {
    if (opened.current || !boards || lanes.length === 0) return;
    opened.current = true;
    const param = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("cut");
    if (param) {
      const matched = matchCutParam(param, rangesAll, all);
      if (matched) setLandOn(matched.entry.source);
      if (matched?.kind === "range") {
        pickRange(matched.entry.source, matched.entry.range.id);
        return;
      }
      if (matched?.kind === "cut") {
        pickCut(matched.entry.cut.name);
        return;
      }
    }
    const first = openingSpan(lanes, shown);
    if (first) pickSpan(first, false);
  }, [boards, lanes.length]);
  const rangeAct = useMutation({
    mutationFn: async ({ work }: { work: () => Promise<unknown>; said: string | ((res: unknown) => string); onDone?: (res: unknown) => void }) => work(),
    onMutate: start,
    onSuccess: async (res, { said: words, onDone }) => {
      setSaid(typeof words === "function" ? words(res) : words);
      await Promise.all([after(), queryClient.invalidateQueries({ queryKey: ["exports"] })]);
      onDone?.(res);
    },
    onError: (e) => setError(explain(e).detail),
  });
  const review = useMutation({
    mutationFn: ({ c, drop }: { c: SourceCut; drop: boolean }) => api.continueWorkflowRun(c.run!, { item: c.review!, ...(drop ? { drop: true } : {}) }),
    onMutate: ({ c, drop }) => {
      start();
      hold([[c, drop ? "rejected" : "approved"]]);
    },
    onSuccess: (run, { c, drop }) => {
      setSaid(`${drop ? "Rejected" : "Approved"} ${c.title}`);
      void after(run);
    },
    onError: (e, { c }) => {
      release([c.name]);
      if (alreadyDone(e)) setSaid(`${c.title} was reviewed already`);
      else setError(explain(e).detail);
      void after();
    },
  });
  // Undo a reject (340): its run's Review waits on the owner again.
  const bringBack = useMutation({
    mutationFn: (c: SourceCut) => api.continueWorkflowRun(c.run!, { item: c.review!, undrop: true }),
    onMutate: (c) => {
      start();
      hold([[c, "proposed"]]);
    },
    onSuccess: (run, c) => {
      setSaid(`Brought back ${c.title}: it is proposed again`);
      void after(run);
    },
    onError: (e, c) => {
      release([c.name]);
      setError(explain(e).detail);
      void after();
    },
  });
  // A cut no run holds (a restored unit) is rejected by deleting it (into the store's trash): its unit goes back among the dropped, where Restore brings it back.
  const rejectRestored = useMutation({
    mutationFn: (c: SourceCut) => api.deleteComposition(c.name),
    onMutate: start,
    onSuccess: async (_, c) => {
      setSaid(`Rejected ${c.title}: its unit is back among the dropped, where Restore brings it back`);
      setPicked(neighbour(list, c.name, 1) ?? neighbour(list, c.name, -1));
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["compositions"] }), after()]);
    },
    onError: (e) => setError(explain(e).detail),
  });
  const proposed = toApprove(list, shown);
  const proposedRanges = rangesToApprove(rangesAll);
  const proposedCount = proposed.length + proposedRanges.length;
  const approveAll = useMutation({
    mutationFn: async (items: typeof proposed) => {
      let last: WorkflowRun | undefined;
      let approved = 0;
      let already = 0;
      for (const { cut: c, by } of items) {
        if (by === "render") {
          if (!renders.going.has(c.name)) await api.render({ composition: c.name, formats: ["9x16"] });
          approved += 1;
          continue;
        }
        try {
          last = await api.continueWorkflowRun(c.run!, { item: c.review! });
          approved += 1;
        } catch (e) {
          if (!alreadyDone(e)) throw e;
          already += 1;
        }
      }
      for (let i = 0; i < proposedRanges.length; i += 3) {
        await Promise.all(
          proposedRanges.slice(i, i + 3).map(async ({ source: s, range: r }) => {
            try {
              const res = await api.decideCutRange(s, r, "approved");
              if ("items" in res) last = res;
              approved += 1;
            } catch (e) {
              if (!alreadyDone(e)) throw e;
              already += 1;
            }
          }),
        );
      }
      return { last, approved, already };
    },
    onMutate: (items) => {
      start();
      hold(items.map(({ cut: c }) => [c, "approved"] as const));
    },
    onSuccess: async ({ last, approved, already }) => {
      setSaid(approvedLine(approved, already));
      await queryClient.invalidateQueries({ queryKey: ["exports"] });
      await after(last);
    },
    onError: (e, items) => {
      release(items.map(({ cut: c }) => c.name));
      setError(explain(e).detail);
      void after();
    },
  });
  // Approved cuts render by their run (its render step follows the Review); a cut whose run's render failed, or that has none,
  // is rendered here at 9:16, as its delivery is.
  const goingRangeExports = useMemo(() => goingRangeExportsOf(exportsList.data?.exports ?? []), [exportsList.data]);
  const renderable = toRender(list, renders.going);
  const renderableRanges = rangesToExport(rangesAll, goingRangeExports);
  const renderableCount = renderable.length + renderableRanges.length;
  const renderApproved = useMutation({
    mutationFn: async () => {
      for (const c of renderable) await api.render({ composition: c.name, formats: ["9x16"] });
      for (let i = 0; i < renderableRanges.length; i += 3) {
        await Promise.all(renderableRanges.slice(i, i + 3).map(({ source: s, range: r }) => api.renderCutRange(s, r.id)));
      }
      return renderable.length + renderableRanges.length;
    },
    onMutate: start,
    onSuccess: async (count) => {
      setSaid(`Asked for ${count} ${count === 1 ? "export" : "exports"} at 9:16: Exports shows them going`);
      await Promise.all([after(), queryClient.invalidateQueries({ queryKey: ["exports"] })]);
    },
    onError: (e) => setError(explain(e).detail),
  });
  const exportAgain = useMutation({
    mutationFn: (c: SourceCut) => api.render({ composition: c.name, formats: ["9x16"] }),
    onMutate: start,
    onSuccess: async (_, c) => {
      setSaid(`Exporting ${c.title} again at 9:16: Exports shows it going`);
      await queryClient.invalidateQueries({ queryKey: ["exports"] });
    },
    onError: (e) => setError(explain(e).detail),
  });
  // A cut no run holds (a restored unit) is approved by rendering it, at 9:16 as the run's render is.
  const renderOne = useMutation({
    mutationFn: (c: SourceCut) => api.render({ composition: c.name, formats: ["9x16"] }),
    onMutate: (c) => {
      start();
      hold([[c, "approved"]]);
    },
    onSuccess: async (_, c) => {
      setSaid(`Approved ${c.title}: it exports at 9:16, Exports shows it going`);
      await queryClient.invalidateQueries({ queryKey: ["exports"] });
    },
    onError: (e, c) => {
      release([c.name]);
      setError(explain(e).detail);
    },
  });
  const restore = useMutation({
    mutationFn: ({ source: s, d }: { source: string; d: SourceDropped }) => api.restoreCut(s, { run: d.run, item: d.item, unit: d.unit }),
    onMutate: start,
    onSuccess: async (made, { d }) => {
      queryClient.setQueryData(["composition", made.name], made);
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["compositions"] }), after()]);
      setPicked(made.name);
      setSaid(`Restored ${d.title ?? d.unit}: ${made.title} is a proposed cut now`);
    },
    onError: (e) => setError(explain(e).detail),
  });
  const recut = useMutation({
    mutationFn: ({ c, body }: { c: SourceCut; body: CutRecut; what: string }) => api.recut(c.name, body),
    onMutate: start,
    onSuccess: (made, { c, what }) => {
      setSaid(`Re-cut ${c.title}: ${what}`);
      queryClient.setQueryData(["composition", made.name], made);
      void queryClient.invalidateQueries({ queryKey: ["compositions"] });
      void after();
    },
    onError: (e) => setError(explain(e).detail),
  });
  const busy = rangeAct.isPending || review.isPending || bringBack.isPending || rejectRestored.isPending || approveAll.isPending || recut.isPending || restore.isPending || renderOne.isPending;
  const going = list.filter((c) => renderGoing(c) || renders.going.has(c.name)).length + rangesAll.filter(({ source: s, range }) => rangeRenders(range).going || goingRangeExports.has(rangeRef(s, range.id))).length;
  const approve = (c: SourceCut) => (c.review ? review.mutate({ c, drop: false }) : renderOne.mutate(c));
  const reject = (c: SourceCut) => (c.review ? review.mutate({ c, drop: true }) : rejectRestored.mutate(c));

  // ↓/↑ (J/K, →/←) pick the cut after or before in time and play it, Space plays or pauses, A approves, R rejects, as the
  // buttons do (a run's waiting review goes on); not while typing.
  const latestKeys = useRef({ cut, states, busy, lanes, pickedKey, rangePicked });
  latestKeys.current = { cut, states, busy, lanes, pickedKey, rangePicked };
  const actions = useRef({ approve, reject, pickSpan, decideRange });
  actions.current = { approve, reject, pickSpan, decideRange };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e)) return;
      const { cut: c, states: s, busy: b, lanes: l, pickedKey: k, rangePicked: rp } = latestKeys.current;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const step = key === "ArrowDown" || key === "ArrowRight" || key === "j" ? 1 : key === "ArrowUp" || key === "ArrowLeft" || key === "k" ? -1 : 0;
      if (step !== 0) {
        const next = nextSpan(l, k, step);
        if (next) actions.current.pickSpan(next, true);
        e.preventDefault();
      } else if (key === " ") {
        // Space belongs to a focused button (it presses it) and to a dialog.
        if ((e.target as HTMLElement | null)?.closest?.("button, [role='button'], a[href], summary")) return;
        const p = keys.current.player;
        if (!p) return;
        if (p.paused) p.play();
        else p.pause();
        e.preventDefault();
      } else if ((key === "a" || key === "r") && !e.repeat && !b) {
        if (rp) {
          const r = rp.range;
          if (key === "a" && r.state === "proposed") actions.current.decideRange(rp.source, r, "approved");
          else if (key === "r" && r.state !== "rejected") actions.current.decideRange(rp.source, r, "rejected");
          else return;
        } else if (c && s.get(c.name) === "proposed") {
          if (key === "a") actions.current.approve(c);
          else actions.current.reject(c);
        } else return;
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const runOf = (id: string) => runs.get(id) ?? null;
  const scopeRun = runScope ? runOf(runScope) : null;
  // The crumb names the source's project when it is known (the first source's, on a run's board).
  const project = summaries.get(source ?? boards?.[0]?.source ?? "")?.project ?? null;
  const workflowName = scopeRun ? (workflows.data?.find((w) => w.id === scopeRun.workflow)?.name ?? scopeRun.workflow) : null;
  // What the run waits on that isn't a cut on this board (a sync's offsets): its steps' page is where that is answered.
  const reviews = new Set([...list.flatMap((c) => (c.run && c.review ? [`${c.run}/${c.review}`] : [])), ...rangesAll.flatMap(({ range }) => (range.review ? [`${range.review.run}/${range.review.item}`] : []))]);
  const elsewhere = scopeRun ? scopeRun.items.filter((i) => i.state === "parked" && !reviews.has(`${scopeRun.id}/${i.id}`)) : [];

  // A cut span picked (a range or a promoted copy, 548): its head (Approve, Reject, its edges) beside the player, its body (why it was picked, its words) under the timeline;
  // both in one column where there is no player (a recording's ranges).
  const rangePanel = (
    source: string,
    span: LaneSpan,
    ctx: { words: SourceWord[] | null; cutWords: CutWord[] | null; speakerMeta?: ReadonlyMap<string, { name: string; color: string }>; file: string | null; onPlay?: (t: number) => void },
    part: RangePart,
  ) => {
    const boardInfo = (boards ?? []).find((b) => b.source === source);
    const onUndo =
      boardInfo?.kind === "composition"
        ? () =>
            rangeAct.mutateAsync({
              work: async () => {
                const ans = await api.undo(source);
                await Promise.all([
                  queryClient.invalidateQueries({ queryKey: ["transcript", source] }),
                  queryClient.invalidateQueries({ queryKey: ["composition", source] }),
                ]);
                return ans;
              },
              said: (res) => `Undid ${(res as { undid?: string })?.undid ?? "last change"}`,
            })
        : undefined;

    if (span.kind === "range") {
      const r = span.range;
      const sortedRanges = [...(boardInfo?.ranges ?? [])].sort((a, b) => a.from - b.from || a.to - b.to);
      const idx = sortedRanges.findIndex((x) => x.id === r.id);
      const hasNext = idx >= 0 && idx < sortedRanges.length - 1;
      const props = {
        span,
        range: r,
        source,
        words: ctx.cutWords,
        speakerMeta: ctx.speakerMeta,
        hasNext,
        title: rangeTitle(r, ctx.words),
        onPlay: ctx.onPlay,
        playhead: rangePicked?.source === source && rangePicked?.range.id === r.id ? playhead : null,
        onPause: () => {
          const p = keys.current.player;
          if (!p) return null;
          p.pause();
          return p.currentTime;
        },
        onCorrect: ctx.file ? (w: CutWord, text: string) => fixWord.mutateAsync({ source, file: w.file || ctx.file!, w, text }) : undefined,
        onTakeOut: (from: CutWord, to: CutWord) =>
          rangeAct.mutate({
            work: () => api.takeOutWords(source, r.id, { from: pinOr(from.pin, from.start), to: pinOr(to.pin, to.end) }),
            said: `${r.name}: took out ${from.pin === to.pin ? `“${from.text}”` : `“${from.text}…${to.text}”`}`,
          }),
        onBringBackWords: (at: number) =>
          rangeAct.mutate({
            work: () => api.bringBackWords(source, r.id, { at }),
            said: `${r.name}: brought back words`,
          }),
        onMoveToWord: (edge: "start" | "end", w: CutWord) =>
          rangeAct.mutate({
            work: () =>
              api.moveCutRange(
                source,
                r.id,
                edge === "start" ? (isPin(w.pin) ? { fromPin: w.pin } : { from: w.start }) : isPin(w.pin) ? { toPin: w.pin } : { to: w.end },
              ),
            said: `${r.name}: ${edge} to “${w.text}”`,
          }),
        onSplit: (at: CutWord) =>
          rangeAct.mutate({
            work: () => api.splitCut(source, r.id, { at: pinOr(at.pin, at.start) }),
            said: `${r.name}: split at “${at.text}”`,
          }),
        onJoin: () =>
          rangeAct.mutate({
            work: () => api.joinCuts(source, r.id),
            said: `${r.name}: joined with next`,
          }),
        onUndo,
        busy,
        error,
        onState: (state: RangeSetState) => decideRange(source, r, state),
        onPromote: () => rangeAct.mutate({ work: () => api.promoteCutRange(source, r.id), said: `Detached a copy: ${r.name}` }),
        onEdges: (body: CutRecut, what: string) => rangeAct.mutate({ work: () => api.moveCutRange(source, r.id, body), said: `${r.name}: ${what}` }),
        onRender: () => rangeAct.mutate({ work: () => api.renderCutRange(source, r.id), said: `Exporting ${r.name}: Exports shows it going` }),
        onRemove: () => {
          setPickedRange(null);
          rangeAct.mutate({ work: () => api.removeCutRange(source, r.id), said: `Removed ${r.name}: Undo in the source's studio brings it back` });
        },
      };
      const rangeKey = rangeRef(source, r.id);
      return part === "head" ? <RangeHead key={rangeKey} {...props} /> : part === "body" ? <RangeBody key={rangeKey} {...props} /> : <PickedRange key={rangeKey} {...props} />;
    }

    const c = span.cut;
    const props = {
      span,
      source,
      summary: summaries.get(c.name),
      stateOf: shown,
      words: ctx.cutWords,
      speakerMeta: ctx.speakerMeta,
      title: c.title,
      onPlay: ctx.onPlay,
      playhead: cut?.name === c.name ? playhead : null,
      onPause: () => {
        const p = keys.current.player;
        if (!p) return null;
        p.pause();
        return p.currentTime;
      },
      onCorrect: undefined,
      busy,
      error,
      onApprove: () => approve(c),
      onReject: () => reject(c),
      onBringBack: () => bringBack.mutate(c),
      onEdges: (body: CutRecut, what: string) => recut.mutate({ c, body, what }),
      onRender: () => exportAgain.mutate(c),
      onExport: () => exportAgain.mutate(c),
      workflowOf: (id: string) => runOf(id)?.workflow ?? null,
      restoredFrom: c.restored ? restoredFrom(droppedAll, c.name) : null,
      render: renders.files.get(c.name) ?? null,
      rendering: renderGoing(c) || renders.going.has(c.name),
    };
    return part === "head" ? <RangeHead key={c.name} {...props} /> : part === "body" ? <RangeBody key={c.name} {...props} /> : <PickedRange key={c.name} {...props} />;
  };

  const { simple } = useOwnerTools();
  const actionButtons = (
    <div className={projectScope ? "flex flex-wrap items-center gap-2" : "flex flex-wrap items-center gap-2 sm:ml-auto"}>
      <Button size="sm" disabled={proposedCount === 0 || busy} onClick={() => approveAll.mutate(proposed)} title={proposedCount === 0 ? "No clip waits on you" : `${simple ? "Keep" : "Approve"} the ${proposedCount} proposed`}>
        <CheckCheck /> {approveAll.isPending ? (simple ? "Keeping…" : "Approving…") : `${simple ? "Keep all" : "Approve all proposed"}${proposedCount ? ` · ${proposedCount}` : ""}`}
      </Button>
      <Button size="sm" variant="outline" disabled={renderableCount === 0 || renderApproved.isPending} onClick={() => renderApproved.mutate()} title={renderableCount === 0 ? (going ? `${going} exporting by their run` : "Every approved clip is exported or exporting") : `Export ${renderableCount} approved ${renderableCount === 1 ? "clip" : "clips"} at 9:16`}>
        <Clapperboard /> {renderApproved.isPending ? "Asking…" : `Export approved${renderableCount ? ` · ${renderableCount}` : ""}`}
      </Button>
      <a href={projectScope ? projectHref(projectScope, "exports") : exportsHref(null, source ? { kind: "renders", source } : { kind: "renders" })} className="text-xs text-primary underline-offset-4 hover:underline">
        Exports
      </a>
    </div>
  );

  const body = (
    <>
      {projectScope ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          {actionButtons}
        </div>
      ) : (
        <header className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <div className="min-w-0 space-y-1">
            <a href={project ? projectHref(project) : projectsHref} className="inline-flex items-center gap-1 text-[12px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
              <ArrowLeft className="size-3" /> {project ?? "Projects"}
            </a>
            {runScope ? (
              <>
                <h1 className="font-display break-words text-4xl leading-none tracking-tight sm:text-5xl">{workflowName ?? "Run"}</h1>
                <p className="tc text-xs text-muted-foreground">
                  {scopeRun ? `started ${formatDateTime(scopeRun.startedAt)} · ` : ""}
                  {boards ? `${boards.length} ${boards.length === 1 ? "source" : "sources"}` : "…"}
                  {scopeRun && !simple && (
                    <>
                      {" · "}
                      <a href={workflowsHref(scopeRun.workflow, scopeRun.id)} className="text-primary underline-offset-4 hover:underline">
                        Steps of this run
                      </a>
                    </>
                  )}
                </p>
              </>
            ) : (
              <>
                <SourceHeading source={source!} board={one.data ?? null} summary={summaries.get(source!)} />
                {(one.data?.seconds ?? 0) > 0 && <p className="tc text-xs text-muted-foreground">{at(one.data!.seconds)} long</p>}
              </>
            )}
          </div>
          {actionButtons}
        </header>
      )}

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
        <ul aria-label="Cuts by state" className="tc flex flex-wrap gap-x-3 gap-y-1">
          <li className="text-foreground">
            {spans.length} {spans.length === 1 ? "clip" : "clips"}
          </li>
          {(["proposed", "approved", "rejected", "rendered", "stale"] as const).filter((s) => counts[s] > 0).map((s) => (
            <li key={s} className="flex items-center gap-1.5 text-muted-foreground">
              <StateDot state={s} /> {counts[s]} {s === "stale" ? (simple ? "Changed since export" : "out of date") : RANGE_LOOK[s].word}
            </li>
          ))}
          {droppedAll.filter((d) => !d.restored).length > 0 && <li className="text-muted-foreground">{droppedAll.filter((d) => !d.restored).length} dropped</li>}
          {going > 0 && <li className="text-muted-foreground">{going} exporting</li>}
        </ul>
        {runIds.map((id) => (
          <RunLine key={id} id={id} run={runOf(id)} name={(w) => workflows.data?.find((x) => x.id === w)?.name ?? w} />
        ))}
      </div>
      {elsewhere.length > 0 && scopeRun && (
        <p role="status" className="rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 text-xs">
          The run also waits on you at {[...new Set(elsewhere.map((i) => i.node))].join(", ")}, which isn't a cut:{" "}
          <a href={workflowsHref(scopeRun.workflow, scopeRun.id)} className="text-primary underline-offset-4 hover:underline">
            answer it in the steps of this run
          </a>
          .
        </p>
      )}

      {/* What the last action did; a refusal shows by the picked cut's buttons, or here when none is picked. */}
      {(said || (error && !cut)) && (
        <p role={error && !cut ? "alert" : "status"} className={error && !cut ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
          {error && !cut ? error : said}
        </p>
      )}
      {boardError && <p className="text-sm text-destructive">{explain(boardError).detail}</p>}
      {boardPending && <p className="text-sm text-muted-foreground">Reading the clips…</p>}

      {boards?.map((b) => (
        <SourceSection
          key={b.source}
          board={b}
          land={landOn === b.source && boards[0] !== b}
          heading={projectScope !== null || runScope !== null}
          hideBoardLink={projectScope !== null}
          summary={summaries.get(b.source)}
          states={states}
          picked={!rangePicked && cut && sourceOf.get(cut.name) === b.source ? cut : null}
          onPick={pickCut}
          pickedRange={rangePicked?.source === b.source ? rangePicked.range : null}
          onPickRange={(id) => pickRange(b.source, id)}
          renderRange={(span, ctx, part) => rangePanel(b.source, span, ctx, part)}
          onRestore={(d) => restore.mutate({ source: b.source, d })}
          restoring={restore.isPending}
          onMakeCut={(span) =>
            rangeAct.mutate({
              work: () => api.addCutRange(b.source, span),
              said: (res) => `Made a cut: ${(res as CutRangeAnswer).range?.name ?? span.name ?? "cut"}`,
              onDone: (res) => {
                const made = (res as CutRangeAnswer).range;
                if (made) pickRange(b.source, made.id);
              },
            })
          }
          onCorrectWord={(file, w, text) => fixWord.mutateAsync({ source: b.source, file, w, text })}
          onUndo={
            b.kind === "composition"
              ? () =>
                  rangeAct.mutateAsync({
                    work: async () => {
                      const ans = await api.undo(b.source);
                      await Promise.all([
                        queryClient.invalidateQueries({ queryKey: ["transcript", b.source] }),
                        queryClient.invalidateQueries({ queryKey: ["composition", b.source] }),
                      ]);
                      return ans;
                    },
                    said: (res) => `Undid ${(res as { undid?: string })?.undid ?? "last change"}`,
                  })
              : undefined
          }
          busy={busy}
          playhead={(rangePicked ? rangePicked.source === b.source : cut && sourceOf.get(cut.name) === b.source) ? playhead : null}
          onPlayerTime={playerTime}
          keys={keys}
        />
      ))}
      {boards && list.length === 0 && rangesAll.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {projectScope
            ? emptyLine("cuts", projectScope)
            : runScope
              ? scopeRun && (scopeRun.state === "running" || scopeRun.state === "parked")
                ? "The run is still going: its cuts land here as each is made."
                : scopeRun?.items.some((i) => i.state === "failed")
                  ? `This run made no cuts: ${scopeRun.items.filter((i) => i.state === "failed").length} of its items failed, and the steps of this run say why.`
                  : "This run made no cuts."
              : "No cuts yet."}
        </p>
      )}
    </>
  );

  return projectScope ? (
    <section aria-label="Clips" className="space-y-5">
      {body}
    </section>
  ) : (
    <div className="mx-auto max-w-[1680px] space-y-5 px-4 pb-24 pt-6 sm:px-5">{body}</div>
  );
}

/** A source's name, kind and length, as the board of one source heads its page. */
function SourceHeading({ source, board, summary, small = false }: { source: string; board: SourceCuts | null; summary: CompositionSummary | undefined; small?: boolean }) {
  const kind = board?.kind;
  const title = summary?.title || source;
  const Tag = small ? "h2" : "h1";
  return (
    <>
      <Tag className={small ? "font-display break-words text-2xl leading-none tracking-tight sm:text-3xl" : "font-display break-words text-4xl leading-none tracking-tight sm:text-5xl"}>
        {kind === "composition" && summary ? (
          <a href={studioHref(summary)} className="underline-offset-8 hover:underline" title="Open the source in the studio">
            {title}
          </a>
        ) : (
          title
        )}
      </Tag>
    </>
  );
}

/** A run's line on the board: its workflow and date (its steps' page; the id in the tooltip), what it is doing, and its items by state. */
function RunLine({ id, run, name }: { id: string; run: WorkflowRun | null; name: (workflow: string) => string }) {
  const tally: Partial<Record<WorkflowItemState, number>> = {};
  for (const i of run?.items ?? []) tally[i.state] = (tally[i.state] ?? 0) + 1;
  return (
    <span className="tc flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
      <a href={run ? workflowsHref(run.workflow, id) : "#"} className="text-primary underline-offset-4 hover:underline" title={`Its steps · ${id}`}>
        {run ? `${name(run.workflow)} · ${shortDateTime(run.startedAt)}` : "Run"}
      </a>
      {run && (
        <>
          <span>{runProgressLine(tally, run.state)}</span>
          <details className="text-[12px]">
            <summary className="cursor-pointer select-none hover:text-foreground">Details</summary>
            <StateCounts counts={tally} />
          </details>
        </>
      )}
    </span>
  );
}

/**
 * One source of a board: its timeline (its reference recording's curve, its cuts, what was dropped) and, when the cut picked is
 * one of its own, that cut. On a run's board each source heads its own section and links to its own board.
 */
function SourceSection({
  board,
  land,
  heading,
  hideBoardLink = false,
  summary,
  states,
  picked,
  onPick,
  onRestore,
  restoring,
  onMakeCut,
  onCorrectWord,
  onUndo,
  busy,
  playhead,
  onPlayerTime,
  keys,
  pickedRange,
  onPickRange,
  renderRange,
}: {
  board: SourceCuts;
  /** Whether the page scrolls to it: a link named a clip of it. */
  land: boolean;
  pickedRange: SourceRange | null;
  onPickRange: (id: string) => void;
  renderRange: (span: LaneSpan, ctx: { words: SourceWord[] | null; cutWords: CutWord[] | null; speakerMeta?: ReadonlyMap<string, { name: string; color: string }>; file: string | null; onPlay?: (t: number) => void }, part: RangePart) => ReactNode;
  heading: boolean;
  hideBoardLink?: boolean;
  summary: CompositionSummary | undefined;
  states: ReadonlyMap<string, CutState>;
  picked: SourceCut | null;
  onPick: (name: string) => void;
  onRestore: (d: SourceDropped) => void;
  restoring: boolean;
  onMakeCut: (span: CutRangeAdd) => void;
  onCorrectWord: (file: string, w: CutWord, text: string) => Promise<unknown>;
  onUndo?: () => Promise<unknown>;
  busy: boolean;
  playhead: number | null;
  /** Where the side player is, in the source's seconds. */
  onPlayerTime: (t: number) => void;
  keys: MutableRefObject<RangeKeys>;
}) {
  const { source, kind, seconds } = board;
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (land) section.current?.scrollIntoView({ block: "start" });
  }, [land]);
  const detail = useQuery({ queryKey: ["composition", source], queryFn: () => api.composition(source), enabled: kind === "composition", retry: retryReach });
  const ref = kind === "recording" ? referenceOf({ kind, recording: source }) : kind === "composition" && detail.data ? referenceOf({ kind, detail: detail.data }) : null;
  const tracks = useQuery({ queryKey: ["tracks", ref?.recording], queryFn: () => api.recordingTracks(ref!.recording), enabled: !!ref, retry: retryReach, staleTime: 30_000 });
  const wordsTrack = tracks.data?.tracks.find((t) => t.kind === "words");
  const speakersTrack = tracks.data?.tracks.find(isSpeakers);
  const words = useQuery({
    queryKey: ["track", ref?.recording, wordsTrack?.id],
    queryFn: () => api.recordingTrack(ref!.recording, wordsTrack!.id),
    enabled: !!ref && !!wordsTrack,
    retry: retryReach,
    staleTime: 60_000,
  });
  const speakersBody = useQuery({
    queryKey: ["track-body", ref?.recording, speakersTrack?.id, tracks.data?.read[speakersTrack?.id ?? ""] ?? "", tracks.data?.read.edits ?? ""],
    queryFn: () => api.recordingTrack(ref!.recording, speakersTrack!.id),
    enabled: !!ref && !!speakersTrack && speakersTrack.labels.filter((l) => l !== "room").length >= 2,
    retry: retryReach,
    staleTime: Infinity,
  });
  // A composition's words are its own (its voice file's transcript, as corrected in the studio or here); a recording's, its prep's.
  const own = useQuery({ queryKey: ["transcript", source, ref?.file], queryFn: () => api.transcript(source, ref!.file!), enabled: kind === "composition" && !!ref?.file, retry: retryReach, staleTime: 5_000 });
  const ownFile = kind === "composition" && ref?.file && !own.isError ? ref.file : null;
  const sourceWordList = useMemo<SourceWord[] | null>(() => {
    if (ownFile && ref) return own.data ? sourceWords(own.data.words, ref, seconds || Infinity) : null;
    if (!ref || !tracks.data) return null;
    if (!wordsTrack) return null;
    const transcript = words.data?.kind === "words" ? words.data.transcript : null;
    return transcript ? sourceWords(transcript.words, ref, seconds || Infinity) : [];
  }, [ref?.recording, ref?.shift, tracks.data, wordsTrack, words.data, seconds, ownFile, own.data]);
  const { cutWords: cutWordList, speakerMeta } = useMemo(() => {
    if (!sourceWordList) return { cutWords: null as CutWord[] | null, speakerMeta: undefined };
    const file = ownFile ?? ref?.recording ?? "";
    const shift = ref?.shift ?? 0;
    const body = speakersBody.data?.kind === "segments" ? speakersBody.data : null;
    const look = body && speakersTrack ? speakerLookup(body.segments) : null;
    const meta = new Map<string, { name: string; color: string }>();
    const cutWords: CutWord[] = sourceWordList.map((w) => {
      const who = look ? look(w.start + shift, w.end + shift) : undefined;
      if (who && speakersTrack && !meta.has(who)) {
        meta.set(who, { name: labelName(speakersTrack, who), color: labelColor(speakersTrack.labels, who) });
      }
      return {
        pin: w.id,
        file,
        text: w.text,
        start: w.start,
        end: w.end,
        ...(w.heard !== undefined ? { heard: w.heard } : {}),
        ...(who !== undefined ? { who } : {}),
      };
    });
    return { cutWords, speakerMeta: meta.size > 0 ? meta : undefined };
  }, [sourceWordList, ownFile, ref?.recording, ref?.shift, speakersBody.data, speakersTrack]);
  // A unit restored is a cut now: it leaves the dropped lane.
  const dropped = board.dropped.filter((d) => !d.restored);
  const lane = seconds || Math.max(1, ...board.cuts.map((c) => c.to), ...board.ranges.map((r) => r.to));
  // A composition's ranges play in a column of their own beside the board, pinned while the cards scroll: the player is 9:16, so it
  // takes a narrow side and leaves the timeline, the cards and the cut picked their width. A recording's ranges have nothing to play.
  const playable = kind === "composition";
  const [seek, setSeek] = useState<((t: number) => void) | null>(null);
  const [lastPlayhead, setLastPlayhead] = useState(0);

  const playheadLive = useMemo(() => liveValue(playhead ?? 0), []);
  useEffect(() => {
    if (playhead !== null) {
      playheadLive.set(playhead);
      setLastPlayhead(playhead);
    }
  }, [playhead, playheadLive]);

  const studio = useMemo<Studio | null>(() => {
    if (!detail.data) return null;
    return {
      name: source,
      detail: detail.data,
      run: async (work) => {
        try {
          const res = await work();
          return res as CompositionDetail;
        } catch {
          return null;
        }
      },
      busy: false,
      fps: FPS,
      playhead: playheadLive,
      seek: (frame: number) => {
        if (seek) seek(frame / FPS);
      },
      say: () => {},
    };
  }, [source, detail.data, playheadLive, seek]);

  const rangeCtx = { words: sourceWordList, cutWords: cutWordList, speakerMeta, file: own.data ? ownFile : null, onPlay: playable ? (seek ?? undefined) : undefined };
  const pickedSpan: LaneSpan | null = pickedRange
    ? { kind: "range", key: `range:${rangeRef(source, pickedRange.id)}`, source, from: pickedRange.from, to: pickedRange.to, range: pickedRange }
    : picked
      ? { kind: "promoted", key: `cut:${picked.name}`, source, from: picked.from, to: picked.to, cut: picked }
      : null;

  // When no cut is picked on a composition, show the show's words around the last playhead (or first minute) to Make a cut from.
  const showWindow = useMemo(() => {
    if (pickedSpan || kind !== "composition" || !detail.data || !cutWordList || cutWordList.length === 0) return null;
    const anchor = lastPlayhead > 0 ? lastPlayhead : 0;
    let winFrom = anchor > 0 ? Math.max(0, anchor - 30) : 0;
    let winTo = winFrom + 60;
    let slice = cutWordList.filter((w) => w.end > winFrom && w.start < winTo);
    if (slice.length === 0 && anchor === 0) {
      winFrom = Math.max(0, Math.floor(cutWordList[0]!.start));
      winTo = winFrom + 60;
      slice = cutWordList.filter((w) => w.end > winFrom && w.start < winTo);
    }
    return { from: winFrom, to: winTo, words: slice };
  }, [pickedSpan, kind, detail.data, cutWordList, lastPlayhead]);

  const boardBody = (
    <>
      <SourceTimeline
        seconds={lane}
        cuts={board.cuts}
        states={states}
        picked={picked?.name ?? null}
        onPick={onPick}
        dropped={dropped}
        onRestore={onRestore}
        restoring={restoring}
        playhead={playheadLive}
        ranges={board.ranges}
        pickedRange={pickedRange?.id ?? null}
        onPickRange={onPickRange}
        titleOf={(r) => rangeTitle(r, sourceWordList)}
        source={source}
        detail={detail.data}
        board={board}
        onSeek={
          seek ??
          ((sec) => {
            const s = Math.round(sec * 10) / 10;
            setLastPlayhead(s);
            playheadLive.set(s);
          })
        }
      />
      {board.ranges.length + board.cuts.length > 0 && <p className="tc text-[12px] text-muted-foreground">{playable ? "↑↓ next · Space play · Enter fix the word playing · A approve · R reject" : "↑↓ next · A approve · R reject"}</p>}
      {pickedSpan ? (
        renderRange(pickedSpan, rangeCtx, playable ? "body" : "both")
      ) : showWindow ? (
        <CutWordEditor
          words={showWindow.words}
          cut={null}
          speakerMeta={speakerMeta}
          playhead={null}
          label={`Show words · ${at(showWindow.from)}–${at(showWindow.to)}`}
          onCorrect={ownFile ? (w, text) => onCorrectWord(w.file || ownFile, w, text) : undefined}
          onUndo={onUndo}
          busy={busy}
          onMakeCut={(first, last) => {
            const built = sourceWordList ? cutFromWords(sourceWordList, first.pin, last.pin) : null;
            if (!built) return;
            onMakeCut({
              ...built,
              ...(isPin(first.pin) ? { fromPin: first.pin } : {}),
              ...(isPin(last.pin) ? { toPin: last.pin } : {}),
            });
          }}
        />
      ) : null}
    </>
  );

  const boardContent = studio ? <StudioProvider value={studio}>{boardBody}</StudioProvider> : boardBody;

  return (
    <section ref={section} aria-label={`Cuts of ${summary?.title || source}`} className="scroll-mt-16 space-y-3">
      {heading && (
        <div className="flex flex-wrap items-end gap-x-4 gap-y-1 border-t pt-4">
          <div className="min-w-0 space-y-1">
            <SourceHeading source={source} board={board} summary={summary} small />
          </div>
          <p className="tc text-xs text-muted-foreground">
            {seconds > 0 ? `${at(seconds)} long · ` : ""}
            {board.ranges.length + board.cuts.length} {board.ranges.length + board.cuts.length === 1 ? "clip" : "clips"}
            {!hideBoardLink && (
              <>
                {" · "}
                <a href={cutsHref(source)} className="text-primary underline-offset-4 hover:underline" title="Every cut of this source, any run's">
                  its own board
                </a>
              </>
            )}
          </p>
        </div>
      )}
      {playable ? (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(280px,340px)] xl:grid-cols-[minmax(0,1fr)_minmax(600px,680px)]">
          <div className="min-w-0 space-y-3">{boardContent}</div>
          {/* The cut playing and what decides it, pinned while the words scroll: on a wide screen Approve and its edges stand in a
              column beside the player; narrower, under it, the player as tall as leaves its buttons in view. */}
          <aside aria-label="The cut playing" className="order-first mx-auto w-full max-w-[340px] space-y-4 lg:order-none lg:sticky lg:top-16 lg:max-h-[calc(100vh-5rem)] lg:max-w-none lg:self-start lg:overflow-y-auto xl:grid xl:grid-cols-[minmax(0,1fr)_minmax(300px,320px)] xl:items-start xl:gap-4 xl:space-y-0">
            {pickedSpan ? (
              <>
                <div className="mx-auto w-full lg:max-w-[max(200px,calc((100vh-27rem)*9/16))] xl:max-w-[max(240px,calc((100vh-8rem)*9/16))]">
                  <RangePlayer
                    source={source}
                    range={{
                      id: pickedSpan.kind === "range" ? pickedSpan.range.id : pickedSpan.cut.name,
                      from: pickedSpan.from,
                      to: pickedSpan.to,
                      start: pickedSpan.kind === "range" ? pickedSpan.range.start : undefined,
                      out: pickedSpan.kind === "range" ? pickedSpan.range.out : undefined,
                    }}
                    onSeek={(s) => setSeek(() => s)}
                    onTime={onPlayerTime}
                    keys={keys}
                  />
                </div>
                {renderRange(pickedSpan, rangeCtx, "head")}
              </>
            ) : (
              <div className="grid aspect-[9/16] place-items-center rounded-lg border border-dashed px-6 text-center text-xs text-muted-foreground">Pick a cut to play it here</div>
            )}
          </aside>
        </div>
      ) : (
        boardContent
      )}
    </section>
  );
}
