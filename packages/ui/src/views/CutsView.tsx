import { isTyping } from "@/components/recipe-editor/controls";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { type SourceCuts, type SourceRange, stillFinding } from "@homestudio/contract/api";
import { Button, Notice, Page, Switch } from "@/components/parts";
import { afterLeaving, alreadyDone, at, type Clip, clipsProjectOf, exportComing, goingRangeExportsOf, keepOrder, laneSpans, matchCutParam, nextSpan, type Pile, pileCounts, pileOf, PILES, rangeRef, rangeRenders, rangeStateOf, type RangeState, renderGoing, rendersOf, shownState, studioHref } from "@/components/cuts/board";
import { ClipEdit, type MakeEdit } from "@/components/cuts/ClipEdit";
import { ClipMore } from "@/components/cuts/ClipMore";
import { ClipList, ClipQuote, ClipSide, EmptyPile, SourceTitles } from "@/components/cuts/ClipReview";
import { ClipStage, playingOf, playOnOf } from "@/components/cuts/ClipStage";
import { playedDuration } from "@/components/cuts/cut-words";
import type { RangeKeys } from "@/components/cuts/RangePlayer";
import { useSourceRead } from "@/components/cuts/source-read";
import { api, explain, retryReach } from "@/lib/api";
import { devlogsHref } from "@/lib/library";
import { liveValue } from "@/lib/live-value";
import { emptyLine } from "@/lib/projects";
import { cutsHref, exportsHref, projectClipsHref, projectHref, runCutsHref, workflowsHref } from "@/lib/route";

/** How long what the owner said stands on the page without the engine saying it too. */
const HOLD_MS = 30_000;
/** How long the next decision waits for the clips to be read again after the last one. */
const REREAD_MS = 5_000;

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
        <p className="type-body text-muted-foreground">Opening Clips…</p>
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
        <p className="type-body text-muted-foreground">Opening Clips…</p>
      </div>
    );
  }
  return <CutsBoard source={null} run={run} />;
}

/**
 * The project's Clips tab (760): every clip of its shows, reviewed one after another.
 */
export function ProjectCutsBoard({ project, sources }: { project: string; sources: readonly string[] }) {
  return <CutsBoard source={null} run={null} projectScope={project} projectSources={sources} />;
}

/** What the owner said of a clip before the engine did: it stands until the engine's own word (`from`) changes. */
type Held = ReadonlyMap<string, { state: RangeState; from: RangeState }>;
/** What the last action did, and how to take it back; an error is read out at once. */
type Said = { text: string; undo?: () => void; error?: boolean; /** The clip kept, whose Undo is over once its run has gone on to export it. */ kept?: string };

/**
 * Clips reviewed one after another (790): one switch with the page's only counts, the list, the clip playing, and Keep or Reject beside
 * it. A decision shows at once and picks the next clip, whose picture was made ready behind the one watched; the engine is told in turn.
 */
function CutsBoard({ source, run: runScope, projectScope = null, projectSources }: { source: string | null; run: string | null; projectScope?: string | null; projectSources?: readonly string[] }) {
  const queryClient = useQueryClient();
  const reread = (keys: readonly string[]) => Promise.all(keys.map((k) => queryClient.invalidateQueries({ queryKey: [k] })));

  // ---- What there is to review ----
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
  const boardError = projectScope !== null ? (projectQueries.find((q) => q.isError)?.error ?? null) : runScope ? many.error : one.error;
  const boards = useMemo<SourceCuts[] | undefined>(() => {
    if (projectScope !== null) return projectLoading ? undefined : projectQueries.flatMap((q) => (q.data && q.data.ranges.length + q.data.cuts.length + q.data.dropped.length > 0 ? [q.data] : []));
    return runScope ? many.data?.sources : one.data ? [one.data] : undefined;
  }, [projectScope, projectLoading, projectQueries, runScope, many.data, one.data]);
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  const summaries = new Map((compositions.data ?? []).map((c) => [c.name, c]));
  const nameOf = (s: string) => summaries.get(s)?.title || s;
  const exportsList = useQuery({
    queryKey: ["exports", "board"],
    queryFn: () => api.exports({ limit: "500" }),
    retry: retryReach,
    refetchInterval: (q) => (q.state.data?.exports.some((e) => e.state === "queued" || e.state === "rendering") ? 5000 : false),
  });
  const renders = useMemo(() => rendersOf(exportsList.data?.exports ?? []), [exportsList.data]);
  const goingRanges = useMemo(() => goingRangeExportsOf(exportsList.data?.exports ?? []), [exportsList.data]);
  // A render that ends is read by the engine into the clip's state.
  const finished = (exportsList.data?.exports ?? []).filter((e) => e.state === "done").length;
  const finishedBefore = useRef<number | null>(null);
  useEffect(() => {
    if (!exportsList.data) return;
    if (finishedBefore.current !== null && finishedBefore.current !== finished) void queryClient.invalidateQueries({ queryKey: ["cuts"] });
    finishedBefore.current = finished;
  }, [finished, exportsList.data]);
  const projectRuns = useQuery({ queryKey: ["workflow-runs", { project: projectScope }], queryFn: () => api.workflowRuns({ project: projectScope! }), enabled: projectScope !== null, retry: retryReach });
  const scoped = useQuery({ queryKey: ["workflow-run", runScope], queryFn: () => api.workflowRun(runScope!), enabled: runScope !== null, retry: retryReach });
  const scopeRun = scoped.data ?? null;
  const finding = projectScope !== null ? !!projectRuns.data?.some((r) => r.finding) : !!scopeRun && stillFinding(scopeRun);

  // ---- Every clip once, in the order first shown: the counts, the lists and the picture all read this ----
  const [held, setHeld] = useState<Held>(() => new Map());
  const [working, setWorking] = useState(0);
  const [titles, setTitles] = useState<ReadonlyMap<string, ReadonlyMap<string, string>>>(() => new Map());
  const onTitles = useCallback((s: string, t: ReadonlyMap<string, string>) => setTitles((all) => new Map(all).set(s, t)), []);
  const order = useRef<readonly string[]>([]);
  const clips = useMemo(() => {
    const found = (boards ?? []).flatMap((b) =>
      laneSpans(b.ranges, b.cuts, b.source).map((span): Clip => {
        const raw = span.kind === "range" ? rangeStateOf(span.range) : shownState(span.cut, renders.going);
        const h = held.get(span.key);
        const range = span.kind === "range" ? rangeRenders(span.range) : null;
        const exporting = span.kind === "range" ? exportComing(span.range) || goingRanges.has(rangeRef(b.source, span.range.id)) : renderGoing(span.cut) || renders.going.has(span.cut.name);
        const state = h && (working > 0 || h.from === raw) ? h.state : raw;
        return {
          key: span.key,
          source: b.source,
          span,
          raw,
          // Exported once, and its next export comes by itself: its run bettered it since, and asks nothing more of anyone.
          state: state === "stale" && exporting ? "rendered" : state,
          title: span.kind === "range" ? (titles.get(b.source)?.get(span.range.id) ?? span.range.name) : span.cut.title,
          seconds: span.kind === "range" ? playedDuration(span.range.start ?? span.from, span.to, span.range.out) : span.cut.seconds,
          exporting,
          failed: !!range?.failed && raw !== "rendered" && raw !== "rejected",
        };
      }),
    );
    const kept = keepOrder(order.current, found);
    order.current = kept.map((c) => c.key);
    return kept;
  }, [boards, held, working, titles, renders, goingRanges]);
  const counts = pileCounts(clips);

  // ---- The clip being watched ----
  const [pile, setPile] = useState<Pile>("review");
  const [chosen, setChosen] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const [editing, setEditing] = useState(false);
  const [more, setMore] = useState(false);
  const list = clips.filter((c) => pileOf(c.state) === pile);
  // One picked stays, even when a run or an export moved it to another pile meanwhile.
  const clip = clips.find((c) => c.key === chosen) ?? list[0] ?? null;
  const next = clip && afterLeaving(list, clip.key);
  const board = clip && boards?.find((b) => b.source === clip.source);
  useEffect(() => {
    if (opened || !boards || clips.length === 0) return;
    setOpened(true);
    const param = hashParam("cut");
    const match = param ? matchCutParam(param, boards.flatMap((b) => b.ranges.map((range) => ({ source: b.source, range }))), boards.flatMap((b) => b.cuts.map((cut) => ({ source: b.source, cut })))) : null;
    const key = match && (match.kind === "range" ? `range:${rangeRef(match.entry.source, match.entry.range.id)}` : `cut:${match.entry.cut.name}`);
    const named = clips.find((c) => c.key === key);
    if (!named) return;
    setPile(pileOf(named.state));
    setChosen(named.key);
  }, [boards, clips, opened]);
  // The clip watched rides in the address, so the editor's way back lands on it.
  const watched = opened && clip ? (clip.span.kind === "promoted" ? clip.span.cut.name : source !== null ? clip.span.range.id : rangeRef(clip.source, clip.span.range.id)) : null;
  useEffect(() => {
    if (!opened) return;
    const to = projectScope ? projectClipsHref(projectScope, { cut: watched, run: hashParam("run") }) : runScope ? runCutsHref(runScope, watched) : `${cutsHref(source!)}${watched ? `?cut=${encodeURIComponent(watched)}` : ""}`;
    window.history.replaceState(null, "", to);
  }, [opened, watched]);

  const keys = useRef<RangeKeys>({ player: null, playOn: null });
  const playhead = useMemo(() => liveValue(0), []);
  const seekRef = useRef<((t: number) => void) | null>(null);
  const seek = useCallback((t: number) => seekRef.current?.(t), []);
  const pause = () => {
    const p = keys.current.player;
    if (!p || !clip) return null;
    p.pause();
    return p.currentTime + playingOf(clip.span).offset;
  };
  const show = (key: string | null, play = false) => {
    const to = clips.find((c) => c.key === key);
    keys.current.playOn = to && play ? playOnOf(playingOf(to.span)) : null;
    setChosen(key);
    setEditing(false);
  };
  const step = (by: 1 | -1) => {
    const to = nextSpan(list, clip?.key ?? null, by);
    if (to) show(to.key, true);
  };
  const openPile = (to: Pile) => {
    setPile(to);
    show(clips.find((c) => pileOf(c.state) === to)?.key ?? null);
  };

  // ---- Telling the engine, one thing after another, while the page is already on the next clip ----
  const [said, setSaid] = useState<Said | null>(null);
  const queue = useRef({ tail: Promise.resolve() as Promise<unknown>, waiting: 0 });
  const tell = <T,>(work: () => Promise<T>): Promise<T> => {
    const q = queue.current;
    setWorking(++q.waiting);
    const done = q.tail.then(work);
    q.tail = done
      .catch(() => undefined)
      .then(async () => {
        // Read again only once nothing waits: a list read between two decisions would show the second undone.
        if (q.waiting === 1) await Promise.race([reread(["cuts"]).catch(() => undefined), new Promise((go) => setTimeout(go, REREAD_MS))]);
        setWorking(--q.waiting);
        if (q.waiting === 0) void reread(["workflow-runs", "workflow-run", "exports", "compositions"]);
      });
    return done;
  };
  const hold = (c: Clip, state: RangeState) => {
    const entry = { state, from: c.raw };
    setHeld((h) => new Map(h).set(c.key, entry));
    setTimeout(() => setHeld((h) => (h.get(c.key) === entry ? new Map([...h].filter(([k]) => k !== c.key)) : h)), HOLD_MS);
  };
  const release = (key: string) => setHeld((h) => new Map([...h].filter(([k]) => k !== key)));
  // Once the engine says something else, what was held is over: later changes are its own.
  useEffect(() => {
    if (working > 0) return;
    const over = clips.filter((c) => held.has(c.key) && held.get(c.key)!.from !== c.raw);
    if (over.length > 0) setHeld((h) => new Map([...h].filter(([k]) => !over.some((c) => c.key === k))));
  }, [clips, working]);

  /** The state a clip is put back to by Undo: what it was, an exported one kept (its export is found again by itself). */
  const back = (state: RangeState) => (state === "proposed" || state === "rejected" ? state : "approved");
  const send = (c: Clip, to: "approved" | "rejected" | "proposed"): Promise<unknown> => {
    if (c.span.kind === "range") {
      const r = c.span.range;
      return c.state === "proposed" ? api.decideCutRange(c.source, r, to) : api.setCutRangeState(c.source, r.id, to);
    }
    const cut = c.span.cut;
    const review = cut.review && cut.run ? { run: cut.run, item: cut.review } : null;
    if (to === "proposed") return api.continueWorkflowRun(review!.run, { item: review!.item, undrop: true });
    if (to === "rejected") return review ? api.continueWorkflowRun(review.run, { item: review.item, drop: true }) : api.deleteComposition(cut.name);
    if (!review) return api.render({ composition: cut.name, formats: ["9x16"] });
    const undropped = c.state === "rejected" ? api.continueWorkflowRun(review.run, { item: review.item, undrop: true }) : Promise.resolve();
    return undropped.then(() => api.continueWorkflowRun(review.run, { item: review.item }));
  };
  // The Reviews Undo gave back to their run: a clip says its own again only once the clips are read, and may be decided before that.
  const givenBack = useRef(new Map<string, NonNullable<SourceRange["review"]>>());
  const withReview = (c: Clip): Clip => {
    const review = givenBack.current.get(c.key);
    givenBack.current.delete(c.key);
    return review && c.span.kind === "range" && !c.span.range.review ? { ...c, span: { ...c.span, range: { ...c.span.range, review } } } : c;
  };
  const decide = (decided: Clip, to: "approved" | "rejected") => {
    const c = withReview(decided);
    // Deciding a clip its run waits on answers the run: a rejection is taken back there, and after Keep the run has gone on to its export.
    const answered = c.span.kind === "range" && c.state === "proposed" ? c.span.range.review : undefined;
    const word = to === "approved" ? "Kept" : "Rejected";
    const undo = () => {
      hold(c, c.state);
      setPile(pile);
      show(c.key);
      setSaid({ text: `“${c.title}” is back` });
      if (answered) givenBack.current.set(c.key, answered);
      tell(() => (answered ? api.continueWorkflowRun(answered.run, { item: answered.item, undrop: true }) : c.span.kind === "range" ? api.setCutRangeState(c.source, c.span.range.id, back(c.state)) : send(c, "proposed"))).catch((e) => failed(c, "bring back", e));
    };
    // One its run went on with, or that is exporting, can't be taken back from here.
    const undoable = c.span.kind === "range" ? !answered || to === "rejected" : to === "rejected" && !!c.span.cut.review && !!c.span.cut.run;
    hold(c, to);
    show(c.key === clip?.key ? (next?.key ?? null) : chosen);
    setSaid({ text: `${word} “${c.title}”`, ...(undoable ? { undo } : {}), ...(to === "approved" ? { kept: c.key } : {}) });
    tell(() => send(c, to)).catch((e) => !alreadyDone(e) && failed(c, to === "approved" ? "keep" : "reject", e));
  };
  const failed = (c: Clip, what: string, e: unknown) => {
    release(c.key);
    setSaid({ text: `Couldn’t ${what} “${c.title}”: ${explain(e).detail}`, error: true });
  };
  const canKeep = (c: Clip) => c.state === "proposed" || (c.state === "rejected" && (c.span.kind === "range" || !!c.span.cut.review));
  const canReject = (c: Clip) => (c.span.kind === "range" ? c.state !== "rejected" : c.state === "proposed");

  const undoChange = async (s: string) => {
    const { undid } = await api.undo(s);
    await reread(["transcript", "composition"]);
    return undid;
  };
  const edit: MakeEdit = async (text, work, changes) => {
    if (!clip) return;
    const s = clip.source;
    try {
      await tell(async () => {
        const made = await work();
        if (changes) await queryClient.invalidateQueries({ queryKey: [changes === "words" ? "transcript" : "composition"] });
        return made;
      });
      setSaid({ text, ...(clip.span.kind === "range" ? { undo: () => void tell(() => undoChange(s)).then((undid) => setSaid({ text: `Took back: ${undid}` }), (e) => setSaid({ text: explain(e).detail, error: true })) } : {}) });
    } catch (e) {
      setSaid({ text: explain(e).detail, error: true });
    }
  };

  // ---- Everything at once ----
  const kept = clips.filter((c) => pileOf(c.state) === "kept" && !c.exporting);
  const exportOne = (c: Clip) => (c.span.kind === "range" ? api.renderCutRange(c.source, c.span.range.id) : api.render({ composition: c.span.cut.name, formats: ["9x16"] }));
  const exportClips = (which: readonly Clip[]) => {
    setSaid({ text: which.length === 1 ? `Exporting “${which[0]!.title}”` : `Exporting ${which.length} clips` });
    tell(async () => {
      for (const c of which) await exportOne(c);
      await reread(["exports"]);
    }).catch((e) => setSaid({ text: explain(e).detail, error: true }));
  };
  const waiting = clips.filter((c) => c.state === "proposed");
  const keepAll = () => {
    for (const c of waiting) hold(c, "approved");
    setSaid({ text: `Kept ${waiting.length} ${waiting.length === 1 ? "clip" : "clips"}` });
    show(null);
    for (const c of waiting) {
      const held = withReview(c);
      tell(() => send(held, "approved")).catch((e) => !alreadyDone(e) && failed(c, "keep", e));
    }
  };

  const undo = said?.kept && clips.some((c) => c.key === said.kept && c.span.kind === "range" && (c.raw === "rendered" || rangeRenders(c.span.range).going || goingRanges.has(rangeRef(c.source, c.span.range.id)))) ? undefined : said?.undo;

  // The keys: ↑ ↓ (J K, ← →) pick and play the clip before or after, Space plays or stops, A keeps, R rejects, Z takes the last one back.
  const latest = useRef({ step, decide, clip, canKeep, canReject, undo });
  latest.current = { step, decide, clip, canKeep, canReject, undo };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTyping(e)) return;
      const now = latest.current;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const by = key === "ArrowDown" || key === "ArrowRight" || key === "j" ? 1 : key === "ArrowUp" || key === "ArrowLeft" || key === "k" ? -1 : 0;
      if (by !== 0) now.step(by);
      else if (key === " ") {
        // Space belongs to a focused button (it presses it) and to a dialog; on a clip of the list it plays it.
        const on = e.target as HTMLElement | null;
        if (on?.closest?.("button, [role='button'], a[href], summary") && !on.closest("[data-row]")) return;
        const p = keys.current.player;
        if (!p) return;
        if (p.paused) p.play();
        else p.pause();
      } else if (e.repeat) return;
      else if (key === "a" && now.clip && now.canKeep(now.clip)) now.decide(now.clip, "approved");
      else if (key === "r" && now.clip && now.canReject(now.clip)) now.decide(now.clip, "rejected");
      else if (key === "z" && now.undo) now.undo();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // ---- Behind More ----
  const runIds = more ? [...new Set([...(runScope ? [runScope] : []), ...(boards ?? []).flatMap((b) => [...b.cuts.flatMap((c) => c.run ?? []), ...b.ranges.flatMap((r) => (r.madeBy.by === "run" && r.madeBy.run ? [r.madeBy.run] : [])), ...b.dropped.map((d) => d.run)])])] : [];
  const runQueries = useQueries({ queries: runIds.map((id) => ({ queryKey: ["workflow-run", id], queryFn: () => api.workflowRun(id), retry: retryReach })) });
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, enabled: more || runScope !== null, retry: retryReach, staleTime: 60_000 });
  const runName = (w: string) => workflows.data?.find((x) => x.id === w)?.name ?? w;
  // What the run waits on that is no clip (a sync's offsets) is answered on its steps' page.
  const reviews = new Set(clips.flatMap(({ span }) => (span.kind === "range" ? (span.range.review ? [`${span.range.review.run}/${span.range.review.item}`] : []) : span.cut.run && span.cut.review ? [`${span.cut.run}/${span.cut.review}`] : [])));
  const elsewhere = scopeRun?.items.some((i) => i.state === "parked" && !reviews.has(`${scopeRun.id}/${i.id}`));

  const change = (text: string, work: () => Promise<unknown>) => tell(work).then(() => setSaid({ text }), (e) => setSaid({ text: explain(e).detail, error: true }));
  const moreActs = {
    pick: (key: string) => {
      const to = clips.find((c) => c.key === key);
      if (!to) return;
      setPile(pileOf(to.state));
      show(key);
    },
    restore: (s: string, d: SourceCuts["dropped"][number]) => void change(`“${d.title ?? d.unit}” is a clip to review now`, () => api.restoreCut(s, { run: d.run, item: d.item, unit: d.unit })),
    exportAgain: () => clip && exportClips([clip]),
    detach: () => clip?.span.kind === "range" && void change(`“${clip.title}” is a video of its own too`, () => api.promoteCutRange(clip.source, (clip.span as Extract<Clip["span"], { kind: "range" }>).range.id)),
    remove: () => {
      if (clip?.span.kind !== "range") return;
      const { id } = clip.span.range;
      const s = clip.source;
      show(next?.key ?? null);
      void change(`Removed “${clip.title}”`, () => api.removeCutRange(s, id)).then(() => setSaid((now) => (now?.error ? now : { text: `Removed “${clip.title}”`, undo: () => void change(`“${clip.title}” is back`, () => undoChange(s)) })));
    },
  };

  const cutId = clip && (clip.span.kind === "range" ? clip.span.range.id : clip.span.cut.name);
  const editorOf = clip && (clip.span.kind === "range" ? clip.source : clip.span.cut.name);
  const editor = editorOf ? `${summaries.has(editorOf) ? studioHref(summaries.get(editorOf)!) : devlogsHref(editorOf)}${clip!.span.kind === "range" ? `?cut=${encodeURIComponent(cutId!)}` : ""}` : "";
  const later = clip?.span.kind === "range" && !!board?.ranges.some((r) => r.from > clip.span.from);
  const exportsAt = projectScope ? projectHref(projectScope, "exports") : exportsHref(null, source ? { kind: "renders", source } : { kind: "renders" });
  const label = PILES.find((p) => p.id === pile)!.label;
  const moreBelow = more && boards && (
    <div className="space-y-6">
      {waiting.length > 1 && (
        <Button onClick={keepAll}>Keep all {waiting.length}</Button>
      )}
      <ClipMore
        clip={clip}
        boards={boards.filter((b) => !clip || b.source === clip.source || b.ranges.length + b.cuts.length === 0)}
        runs={runIds.map((id, i) => ({ id, run: runQueries[i]?.data ?? null }))}
        runName={runName}
        render={clip?.span.kind === "promoted" ? (renders.files.get(clip.span.cut.name) ?? null) : null}
        playhead={playhead}
        seek={seek}
        busy={working > 0}
        acts={moreActs}
      />
    </div>
  );

  const body = (
    <>
      <div className="mb-4 flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2.5">
        <Switch aria-label="Which clips" items={PILES.map((p) => ({ ...p, count: counts[p.id] }))} value={pile} onChange={openPile} />
        {said && (
          <p role={said.error ? "alert" : "status"} className={said.error ? "min-w-0 text-destructive" : "min-w-0 text-muted-foreground"}>
            {said.text}
            {undo && (
              <Button look="bare" className="ml-1 text-foreground" aria-keyshortcuts="Z" onClick={undo}>
                Undo
              </Button>
            )}
          </p>
        )}
        <div className="ml-auto flex items-center gap-2">
          {counts.exported > 0 && (
            <Button look="bare" asChild>
              <a href={exportsAt}>Exports</a>
            </Button>
          )}
          {kept.length > 0 && (
            <Button look={waiting.length === 0 ? "main" : "plain"} onClick={() => exportClips(kept)}>
              Export {kept.length} kept
            </Button>
          )}
        </div>
      </div>
      {elsewhere && scopeRun && (
        <p role="status" className="mb-4">
          This run also waits on you for something that isn’t a clip.{" "}
          <a href={workflowsHref(scopeRun.workflow, scopeRun.id)} className="underline underline-offset-4">
            Answer it in its steps
          </a>
        </p>
      )}
      {boards?.some((b) => b.ranges.some((r) => !/\s/.test(r.name))) && boards.map((b) => b.ranges.some((r) => !/\s/.test(r.name)) && <SourceTitles key={b.source} board={b} onTitles={onTitles} />)}
      {boardError ? (
        <Notice error title="The clips couldn’t be read." action={<Button onClick={() => void reread(["cuts"])}>Try again</Button>}>
          {explain(boardError).detail}
        </Notice>
      ) : !boards ? (
        <p className="text-muted-foreground">Reading the clips…</p>
      ) : clips.length === 0 && !finding ? (
        <p className="text-muted-foreground">{projectScope ? emptyLine("cuts", projectScope) : runScope ? (scopeRun?.items.some((i) => i.state === "failed") ? "This run made no clips: some of its steps failed, and its steps say why." : "This run made no clips.") : "No clips yet."}</p>
      ) : !clip || !board ? (
        <>
          <EmptyPile pile={pile} counts={counts} finding={finding} onPile={openPile} />
          {boards.some((b) => b.dropped.length > 0) && (
            <Button look="bare" aria-expanded={more} onClick={() => setMore(!more)}>
              What wasn’t picked
            </Button>
          )}
          {moreBelow}
        </>
      ) : (
        <div className="grid items-start gap-7 min-[821px]:grid-cols-[minmax(220px,300px)_minmax(200px,300px)_minmax(0,1fr)]">
          <div className="order-last min-w-0 min-[821px]:order-none">
            <ClipList clips={list} current={clip.key} label={label} finding={finding && pile === "review"} onPick={(key) => show(key)} onStep={step} />
          </div>
          <ClipStage current={playingOf(clip.span)} next={next ? playingOf(next.span) : null} keys={keys} onSeek={(s) => (seekRef.current = s)} onTime={(t) => playhead.set(Math.round(t * 10) / 10)} />
          <ClipSide
            clip={clip}
            from={boards.length > 1 ? nameOf(clip.source) : null}
            editing={editing}
            more={more}
            onKeep={canKeep(clip) ? () => decide(clip, "approved") : undefined}
            onReject={canReject(clip) ? () => decide(clip, "rejected") : undefined}
            onExport={clip.state === "rendered" && !clip.exporting ? () => exportClips([clip]) : undefined}
            onEdit={() => setEditing(!editing)}
            onMore={() => setMore(!more)}
          >
            {editing ? <EditOf key={clip.key} clip={clip} board={board} playhead={playhead} seek={seek} pause={pause} hasNext={later} busy={working > 0} edit={edit} onUndo={clip.span.kind === "range" ? async () => said?.undo?.() : undefined} editor={editor} onDone={() => setEditing(false)} /> : <ClipQuote clip={clip} board={board} />}
          </ClipSide>
          {more && <div className="min-w-0 min-[821px]:col-span-full">{moreBelow}</div>}
        </div>
      )}
    </>
  );

  if (projectScope)
    return (
      <section aria-label="Clips" className="type-body">
        {body}
      </section>
    );
  const title = runScope ? (scopeRun ? `Clips from ${runName(scopeRun.workflow)}` : "Clips of a run") : `Clips from ${nameOf(source!)}`;
  return <Page title={title}>{body}</Page>;
}

/** The small changes with what they need read of the clip's recording. */
function EditOf({ board, ...props }: Omit<Parameters<typeof ClipEdit>[0], "read"> & { board: SourceCuts }) {
  return <ClipEdit {...props} read={useSourceRead(board)} />;
}
