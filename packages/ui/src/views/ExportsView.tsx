import { useMemo, useState, type ReactNode } from "react";
import { MadeBy } from "@/components/MadeBy";
import { madeByWho } from "@/lib/made-by";
import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronRight, Copy, Download, ExternalLink, FolderInput, Ship, Trash2, X } from "lucide-react";
import type { CompositionSummary, Export, ExportFootage, ExportShot, ShotLineage } from "@homestudio/contract/api";
import { ExportActions } from "@/components/ExportActions";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, explain, retryReach } from "@/lib/api";
import { languageName } from "@/lib/language-name";
import { clock, cutNameOf, exportError, formatWords, languageOf, compositionsOf, exportName, filterExports, filtersOf, formatsOf, groupByComposition, leftovers, paramsOf, factsOf, projectsOf, RECORDINGS, renderProducersOf, rowClass, runHistoryOf, shapeOf, shortSha, siblingsOf, slidesOf, STATE_FILTERS, STATE_WORD, takeWords, type CompositionFacts, type CompositionGroup, type ExportFilters, type Kind, type RunRow, zipHref } from "@/lib/exports";
import { formatBytes, formatDuration, relativeTime, shortDateTime } from "@/lib/format";
import { devlogsHref } from "@/lib/library";
import { useOwnerTools } from "@/lib/owner-tools";
import { compositionsHref, cutsHref, exportsHref, hrefTo, useRoute, workflowsHref } from "@/lib/route";
import { cn } from "@/lib/utils";
import { DiagnosticsButton } from "@/views/DiagnosticsButton";
import { QUALITY } from "@/components/studio/project-panels";
import { RenderControls } from "@/views/ExportsControls";
import { ShipsBadge } from "@/components/composition/delivery";
import { StateDot } from "@/components/workflows/states";
import { Slot } from "@/lib/extensions";

/** The most one read of the list takes; the API's own cap. */
/** How many renders are read at first, and how many more each "Show more" reads. */
const LIMIT = 500;

const ALL = "all";

/** What a download is called (712): the composition, the cut or take, the shape and the day, as a file name: `trailer-whole-cut-16-9-2026-11-13.mp4`. */
export function downloadName(e: Pick<Export, "title" | "composition" | "label" | "range" | "cut" | "format" | "width" | "height" | "startedAt" | "enqueuedAt">): string {
  const part = (text: string) => text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const day = (e.startedAt ?? e.enqueuedAt ?? "").slice(0, 10);
  const words = [e.title ?? e.composition, cutNameOf(e, new Map()) ?? exportName(e), shapeOf(e).split(" · ")[0]!, day].map(part).filter(Boolean);
  return `${words.join("-")}.mp4`;
}

/** Said on a row whose composition was edited after its render began (712); nothing for one that isn't, or can't be told. */
function EditedChip({ e }: { e: Pick<Export, "asRendered"> }) {
  return e.asRendered === false ? <span className="shrink-0 rounded border border-destructive/50 px-1 text-[10px] text-destructive" title="The composition was edited after this export began, so it may not show what it plays now.">Edited since</span> : null;
}

/**
 * `#/:exports`: every render of every composition on one page, with the ones waiting or running on top, and one
 * opened beside the list: its mp4, what it was rendered from, and what each scene was made of (`#/:exports/<id>`).
 */
export function ExportsView() {
  const { simple } = useOwnerTools();
  const route = useRoute();
  const queryClient = useQueryClient();
  const selected = route.page === "exports" ? route.exportId : null;
  const filters = filtersOf(route.params);
  const [limit, setLimit] = useState(LIMIT);
  const list = useQuery({
    queryKey: ["exports", "list", limit],
    queryFn: () => api.exports({ limit: String(limit), lineage: "true" }),
    placeholderData: keepPreviousData,
    retry: retryReach,
    // The engine's job events read it again as they land; this covers a missed one while something is rendering.
    refetchInterval: (q) => (q.state.data?.exports.some((e) => e.state === "queued" || e.state === "rendering") ? 5000 : false),
  });
  const producers = useQuery({ queryKey: ["producers"], queryFn: api.producers, retry: retryReach });
  // The renders' producer: an export doesn't say one, so it comes from the composition it is of.
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  const madeBy = useMemo(() => factsOf(compositions.data ?? []), [compositions.data]);
  // The history of workflow runs (the Workflows page reads the same list); the ones that made renders are listed here.
  const workflowRuns = useQuery({ queryKey: ["workflow-runs", {}], queryFn: () => api.workflowRuns(), retry: retryReach });

  const all = list.data?.exports ?? [];
  const shown = useMemo(() => filterExports(all, filters, madeBy), [all, madeBy, filters.composition, filters.format, filters.producer, filters.project, filters.source, filters.run, filters.state]);
  const live = all.filter((e) => e.state === "queued" || e.state === "rendering");
  // The queue runs in the order listed: the first waiting one is the next.
  const nextQueued = live.find((e) => e.state === "queued")?.id;
  const rest = shown.filter((e) => e.state !== "queued" && e.state !== "rendering");
  // The grouped view keeps the live ones in place, so a composition says what is happening to it.
  const groups = useMemo(() => groupByComposition(shown, madeBy), [shown, madeBy]);
  // A run group's header names its workflow: one read per run in view.
  const workflowOf = useQueries({
    queries: [...new Set(groups.flatMap((g) => (g.run ? [g.run] : [])))].map((run) => ({ queryKey: ["workflow-run", run], queryFn: () => api.workflowRun(run), retry: retryReach, staleTime: 5 * 60_000 })),
  }).reduce((m, q) => (q.data ? m.set(q.data.id, q.data.workflow) : m), new Map<string, string>());
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach, staleTime: 60_000 });
  const workflowName = (id: string) => workflows.data?.find((w) => w.id === id)?.name ?? id;
  // A run as people read it: its workflow and when it started; the id stays in tooltips and links.
  const runName = (run: string) => {
    const row = workflowRuns.data?.find((r) => r.id === run);
    const wf = row?.workflow ?? workflowOf.get(run);
    return wf ? `${workflowName(wf)}${row ? ` · ${shortDateTime(row.startedAt)}` : ""}` : "Run";
  };
  const titleOf = (name: string) => compositions.data?.find((c) => c.name === name)?.title ?? name;
  const runRows = useMemo(() => runHistoryOf(workflowRuns.data ?? [], all), [workflowRuns.data, all]);
  const zip = zipHref(shown, filters);
  // The ticked exports (the tick boxes of the list): only ones still listed and finished count.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const pickable = useMemo(() => new Set(shown.filter((e) => e.state === "done" && e.render).map((e) => e.id)), [shown]);
  const pick: Ticks = { ids: new Set([...ticked].filter((id) => pickable.has(id))), toggle: (ids, on) => setTicked((t) => new Set(on ? [...t, ...ids] : [...t].filter((id) => !ids.includes(id)))) };

  // `keepPick` false: the picked render goes too.
  const setFilters = (next: ExportFilters, keepPick = true) => {
    history.replaceState(null, "", exportsHref(keepPick ? selected : null, paramsOf(next)));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  };
  const keep = paramsOf(filters);
  const grouped = filters.kind === "compositions";
  const busy = live.length;
  // The queue as one row: the export running now, its percent, and how many are in the queue.
  const running = live.find((e) => e.state === "rendering");
  const runningCount = live.filter((e) => e.state === "rendering").length ;

  return (
    <div className="mx-auto max-w-[1680px] space-y-6 px-5 pb-24 pt-6">
      <header className="flex flex-wrap items-end gap-4">
        <div>
          <h1 className="font-display text-4xl leading-none">Exports</h1>
        </div>
        <p className="tc ml-auto text-xs text-muted-foreground" aria-live="polite">
          {list.data ? `${grouped ? `${groups.length} ${groups.length === 1 ? (simple ? "show" : "composition") : (simple ? "shows" : "compositions")} · ` : ""}${shown.filter((e) => e.state === "done").length} exported` : ""}
        </p>
      </header>

      {list.isError && <p role="alert" className="text-sm text-destructive">{explain(list.error).detail}</p>}
      {list.data && list.data.total > all.length && <p className="text-xs text-muted-foreground">Showing the newest {all.length} of {list.data.total}.</p>}

      {busy > 0 && (
        <Collapsible asChild>
        <section aria-label="Exporting" className="group space-y-2">
          <CollapsibleTrigger className="tc flex w-full items-center gap-2 rounded-lg border bg-card/50 px-3 py-2 text-left text-xs outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
            <span className="shrink-0">{runningCount > 0 ? `Exporting ${runningCount} of ${busy}` : `${busy} waiting`}</span>
            {running && <span className="min-w-0 flex-1 truncate text-muted-foreground">{running.title ?? running.composition}</span>}
            {running && (
              <>
                <span role="progressbar" aria-label="Export progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={running.progress?.percent ?? 0} className="hidden h-1 w-24 shrink-0 overflow-hidden rounded-full bg-muted sm:block">
                  <span className="block h-full bg-primary transition-[width] duration-300" style={{ width: `${running.progress?.percent ?? 0}%` }} />
                </span>
                <span className="shrink-0">{running.progress?.percent ?? 0}%</span>
              </>
            )}
          </CollapsibleTrigger>
          <CollapsibleContent>
          <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
            {live.map((e) => (
              <LiveRow key={e.id} e={e} isNext={e.id === nextQueued} keep={keep} />
            ))}
          </ul>
          </CollapsibleContent>
        </section>
        </Collapsible>
      )}

      <div className={cn("grid gap-6", selected && "lg:grid-cols-[minmax(0,1fr)_30rem]")}>
        <section aria-label={grouped ? "Compositions" : "Exports"} className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <KindToggle kind={filters.kind} onChange={(kind) => setFilters({ ...filters, kind }, false)} />
            <Slot name="exports.views" props={{}} />
            {zip && (
              <Button asChild variant="outline" size="sm" className="ml-auto h-8 text-xs">
                <a href={zip} download>
                  <Download className="size-3.5" /> Download all as .zip ({shown.filter((e) => e.state === "done").length})
                </a>
              </Button>
            )}
          </div>
          {runRows.length > 0 && <RunsHistory runs={runRows} workflowName={workflowName} picked={filters.run ?? null} onPick={(run) => setFilters({ ...filters, run })} />}
          <Tidy all={all} shown={grouped ? groups.flatMap((g) => g.renders) : shown} names={new Set((compositions.data ?? []).map((c) => c.name))} pick={pick} clear={() => setTicked(new Set())} />
          <Filters all={all} madeBy={madeBy} filters={filters} onChange={setFilters} runName={runName} titleOf={titleOf} />
          {grouped ? (
            <>
              {list.isPending && <p className="text-sm text-muted-foreground">Reading the exports…</p>}
              {list.data && groups.length === 0 && <p className="text-sm text-muted-foreground">{emptyWord(all.length)}</p>}
              {groups.length > 0 && <Groups groups={groups} selected={selected} keep={keep} workflowOf={workflowOf} runName={runName} pick={pick} />}
              {list.data && all.length >= limit && (
                <div className="flex justify-center">
                  <Button size="sm" variant="outline" disabled={list.isPlaceholderData} onClick={() => setLimit((n) => n + LIMIT)}>
                    {list.isPlaceholderData ? "Reading more…" : `Show more (${all.length} read)`}
                  </Button>
                </div>
              )}
            </>
          ) : (
            <>
              {list.isPending && <p className="text-sm text-muted-foreground">Reading the exports…</p>}
              {list.data && rest.length === 0 && <p className="text-sm text-muted-foreground">{emptyWord(all.length)}</p>}
              {rest.length > 0 && <RendersTable list={rest} selected={selected} keep={keep} pick={pick} />}
              {list.data && all.length >= limit && (
                <div className="flex justify-center">
                  <Button size="sm" variant="outline" disabled={list.isPlaceholderData} onClick={() => setLimit((n) => n + LIMIT)}>
                    {list.isPlaceholderData ? "Reading more…" : `Show more (${all.length} read)`}
                  </Button>
                </div>
              )}
            </>
          )}
        </section>

        {selected && (
          <aside aria-label="Details" className="min-w-0 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:self-start lg:overflow-y-auto">
            <Detail id={selected} all={all} keep={keep} nextQueued={nextQueued} />
          </aside>
        )}
      </div>
    </div>
  );
}

/** Why the list is empty: nothing rendered at all, or nothing the filters keep. */
const emptyWord = (total: number): string =>
  total === 0 ? "No exports yet" : "No export matches these filters.";

/**
 * What the list below shows: the compositions with their takes under them, every render as one flat job list,
 * The flat list is the render farm's log and stays a view of its own; a plug-in's own lists sit beside this switch.
 */
function KindToggle({ kind, onChange }: { kind: Kind; onChange: (kind: Kind) => void }) {
  const { simple } = useOwnerTools();
  const kinds: { id: Kind; word: string; title: string }[] = [
    { id: "compositions", word: simple ? "Shows" : "Compositions", title: simple ? "One row per show, its exports under it" : "One row per composition, its exports under it" },
    { id: "renders", word: "All exports", title: "Every export as one list, newest first" },
  ];
  return (
    <div role="radiogroup" aria-label="Show" className="inline-flex rounded-md border p-0.5 text-xs">
      {kinds.map((k) => (
        <button key={k.id} type="button" role="radio" aria-checked={kind === k.id} title={k.title} onClick={() => onChange(k.id)} className={cn("rounded px-2.5 py-1", kind === k.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
          {k.word}
        </button>
      ))}
    </div>
  );
}

/**
 * The renders as a table. `inGroup`: the composition is the row above, so each row leads with the take's own name
 * and the quality it was rendered at — what tells one take of a composition from another.
 */
function RendersTable({ list, selected, keep, inGroup = false, ofRun = false, pick }: { list: Export[]; selected: string | null; keep: URLSearchParams; inGroup?: boolean; ofRun?: boolean; pick?: Ticks }) {
  const tickable = list.filter((e) => e.state === "done" && e.render).map((e) => e.id);
  const allTicked = !!pick && tickable.length > 0 && tickable.every((id) => pick.ids.has(id));
  const sources = [...new Set(list.flatMap((e) => (e.cut ? [e.composition] : [])))];
  const cuts = useQueries({ queries: sources.map((source) => ({ queryKey: ["cuts", source], queryFn: () => api.cuts(source), retry: retryReach, staleTime: 30_000 })) });
  const names = new Map(cuts.flatMap((q, i) => (q.data?.ranges ?? []).flatMap((r): [string, string][] => [[r.id, r.name], [`${sources[i]!}:${r.id}`, r.name]])));
  return (
    <div className={cn("overflow-hidden", !inGroup && "rounded-xl border")}>
      {/* A fixed column set: Export and Format always, Length from 1024 px, Size from 1280, Made from 1536, the least useful last. */}
      <table className="w-full text-left text-sm">
        <thead className="legend border-b bg-card/50">
          <tr>
            {pick && (
              <th className="w-8 px-3 py-2 font-normal">
                <input type="checkbox" aria-label="Tick every finished export in this list" disabled={tickable.length === 0} checked={allTicked} onChange={(ev) => pick.toggle(tickable, ev.target.checked)} />
              </th>
            )}
            <th className="px-3 py-2 font-normal">{"Export"}</th>
            <th className="px-3 py-2 font-normal">Format</th>
            <th className="px-3 py-2 font-normal max-lg:hidden">Length</th>
            <th className="px-3 py-2 font-normal max-xl:hidden">Size</th>
            <th className="px-3 py-2 font-normal max-2xl:hidden">Made</th>
            {!selected && <th className="px-3 py-2 font-normal"><span className="sr-only">Save or upload</span></th>}
          </tr>
        </thead>
        <tbody>
          {list.map((e) => {
            const cut = cutNameOf(e, names);
            const show = e.title ?? e.composition;
            const words = inGroup ? takeWords(e, ofRun, names) : cut ? { name: cut, under: `${show} · ${QUALITY[e.quality] ?? e.quality}` } : { name: show, under: exportName(e) };
            return (
              <tr key={e.id} aria-selected={e.id === selected} onClick={() => (window.location.hash = exportsHref(e.id, keep))} className={rowClass(e.id === selected)}>
                {pick && (
                  <td className="w-8 px-3 py-2" onClick={(ev) => ev.stopPropagation()}>
                    {e.state === "done" && e.render && <input type="checkbox" aria-label={`Tick ${words.name}`} checked={pick.ids.has(e.id)} onChange={(ev) => pick.toggle([e.id], ev.target.checked)} />}
                  </td>
                )}
                <td className="max-w-[22rem] px-3 py-2">
                  <a href={exportsHref(e.id, keep)} className="flex min-w-0 items-center gap-2 outline-none focus-visible:underline">
                    <StateDot state={e.state} />
                    <span className="min-w-0">
                      <span className="tc flex min-w-0 items-center gap-1.5">
                        <span className="truncate">{words.name}</span>
                        {e.ships && <ShipsBadge />}
                        <EditedChip e={e} />
                      </span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {words.under}
                        {languageOf(e) && ` · ${languageName(languageOf(e)!)}`}
                        {e.state !== "done" && ` · ${STATE_WORD[e.state].toLowerCase()}`}
                      </span>
                    </span>
                  </a>
                </td>
                <td className="tc whitespace-nowrap px-3 py-2 text-xs">{shapeOf(e)}</td>
                <td className="tc whitespace-nowrap px-3 py-2 text-xs max-lg:hidden">{e.seconds !== null ? formatDuration(e.seconds) : "—"}</td>
                <td className="tc whitespace-nowrap px-3 py-2 text-xs max-xl:hidden">{e.bytes !== null ? formatBytes(e.bytes) : "—"}</td>
                <td className="tc whitespace-nowrap px-3 py-2 text-xs text-muted-foreground max-2xl:hidden" title={e.startedAt ?? e.enqueuedAt ?? ""}>
                  {when(e)}
                  {/* What made it (352), else who asked, as the job said. */}
                  {e.madeBy ? ` · by ${madeByWho(e.madeBy)}` : e.requestedBy && ` · ${e.requestedBy}`}
                </td>
                {/* With an export open beside the list, the open one's own buttons are there. */}
                {!selected && (
                  <td className="px-3 py-2">{e.state === "done" && e.render && <ExportActions id={e.id} file={e.file} downloadAs={downloadName(e)} className="justify-end" />}</td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The ticked exports of the list: the parent holds them, each table ticks and unticks through `toggle`. */
interface Ticks {
  ids: ReadonlySet<string>;
  toggle: (ids: readonly string[], on: boolean) => void;
}

/**
 * Delete selected and Clear leftovers, above the list. Both move the exports' folders to the store's trash (Settings can put them back),
 * after a second press. Leftovers are the finished exports whose composition is gone, or whose cut was removed or rejected: listed first.
 * `shown` comes in the order the list shows it, which is the order Save to folder numbers the files in.
 */
function Tidy({ all, shown, names, pick, clear }: { all: Export[]; shown: Export[]; names: ReadonlySet<string>; pick: Ticks; clear: () => void }) {
  const { simple } = useOwnerTools();
  const queryClient = useQueryClient();
  const [asked, setAsked] = useState<"selected" | "leftovers" | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sources = [...new Set(all.flatMap((e) => (e.cut && names.has(e.composition) ? [e.composition] : [])))];
  const cutQueries = useQueries({ queries: sources.map((source) => ({ queryKey: ["cuts", source], queryFn: () => api.cuts(source), retry: retryReach, staleTime: 30_000 })) });
  const cuts = new Map(cutQueries.flatMap((q, i) => (q.data ? [[sources[i]!, new Map(q.data.ranges.map((r) => [r.id, r.state === "stale" ? "approved" : r.state] as const))] as const] : [])));
  const left = leftovers(all, names, cuts);
  const chosen = shown.filter((e) => pick.ids.has(e.id));
  const saveSelected = useMutation({
    mutationFn: (list: Export[]) => api.saveExportsToFolder(list.map((e) => e.id)),
    onMutate: () => {
      setError(null);
      setSavedNotice(null);
    },
    onSuccess: (r) => setSavedNotice(`Saved ${r.saved.length} ${r.saved.length === 1 ? "export" : "exports"} to ${r.folder}`),
    onError: (err) => setError(explain(err).detail),
  });
  const remove = useMutation({
    mutationFn: async (list: Export[]) => {
      const failed: string[] = [];
      for (const e of list) await api.deleteRender(e.composition, e.format, e.render!).catch((err: unknown) => failed.push(`${exportName(e)}: ${explain(err).detail}`));
      if (failed.length > 0) throw new Error(`${failed.length} of ${list.length} stayed: ${failed[0]}`);
    },
    onSettled: (_d, _e, list) => {
      pick.toggle(list.map((e) => e.id), false);
      setAsked(null);
      void queryClient.invalidateQueries({ queryKey: ["exports"] });
      void queryClient.invalidateQueries({ queryKey: ["trash"] });
    },
    onError: (err) => setError(err.message),
    onMutate: () => setError(null),
  });
  const row = (e: Export) => (
    <li key={e.id} className="tc flex min-w-0 gap-2">
      <span className="truncate">{e.title ?? e.composition}</span>
      <span className="shrink-0 text-muted-foreground">{exportName(e)} · {shapeOf(e)}</span>
    </li>
  );
  if (chosen.length === 0 && left.length === 0) return null;
  return (
    <div className="space-y-2 rounded-lg border bg-card/50 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        {chosen.length > 0 &&
          (asked === "selected" ? (
            <>
              <Button type="button" variant="destructive" size="sm" className="h-8 text-xs" disabled={remove.isPending} onClick={() => remove.mutate(chosen)}>
                <Trash2 className="size-3.5" /> {remove.isPending ? "Deleting…" : `Delete ${chosen.length} to the trash`}
              </Button>
              <Button type="button" variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setAsked(null)}>Keep</Button>
            </>
          ) : (
            <>
              <Button type="button" variant="outline" size="sm" className="h-8 text-xs" disabled={saveSelected.isPending} onClick={() => saveSelected.mutate(chosen)}>
                <FolderInput className="size-3.5" /> {saveSelected.isPending ? "Saving…" : `Save to folder (${chosen.length})`}
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => setAsked("selected")}>
                <Trash2 className="size-3.5" /> Delete selected ({chosen.length})
              </Button>
              <Button type="button" variant="ghost" size="sm" className="h-8 text-xs text-muted-foreground" onClick={clear}>Untick all</Button>
            </>
          ))}
        {left.length > 0 && asked !== "leftovers" && (
          <Button type="button" variant="ghost" size="sm" className="ml-auto h-8 text-xs text-muted-foreground" onClick={() => setAsked("leftovers")} title={simple ? "Exports whose show or clip was removed" : "Exports whose composition is gone, or whose cut was removed or rejected"}>
            {simple ? `Remove unused files (${left.length})` : `Clear leftovers (${left.length})`}
          </Button>
        )}
      </div>
      {asked === "leftovers" && (
        <div className="space-y-2">
          <ul className="max-h-40 space-y-0.5 overflow-y-auto">{left.map(row)}</ul>
          <div className="flex gap-2">
            <Button type="button" variant="destructive" size="sm" className="h-8 text-xs" disabled={remove.isPending} onClick={() => remove.mutate(left)}>
              <Trash2 className="size-3.5" /> {remove.isPending ? "Deleting…" : `Delete ${left.length} to the trash`}
            </Button>
            <Button type="button" variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setAsked(null)}>Keep</Button>
          </div>
        </div>
      )}
      {savedNotice && <p role="status" className="text-muted-foreground">{savedNotice}</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  );
}

/** A carousel's slides as a scrollable strip of thumbnails. */
function Slides({ e }: { e: Export }) {
  return (
    <span className="mt-1 flex gap-1.5 overflow-x-auto">
      {slidesOf(e).map((src, i) => (
        <img key={src} src={src} alt={`Slide ${i + 1} of ${exportName(e)}`} loading="lazy" className="h-[120px] w-auto shrink-0 rounded border bg-muted" />
      ))}
    </span>
  );
}

/** Which of a composition's formats have a take chosen: what the grouped list leads with. */
function ChosenFormats({ group }: { group: CompositionGroup }) {
  const picked = group.renders.filter((e) => e.ships);
  if (picked.length === 0) return <span className="hidden w-28 shrink-0 text-right text-[11px] text-muted-foreground lg:block">—</span>;
  return (
    <span className="tc hidden w-28 shrink-0 items-center justify-end gap-1 whitespace-nowrap text-right text-[11px] text-ok lg:flex" title={`Chosen: ${picked.map((e) => `${e.format ? formatWords(e.format) : ""} ${exportName(e)}`).join(", ")}`}>
      <Ship aria-hidden className="size-3" />
      {picked.length === group.formats.length ? "all formats" : `${picked.length} of ${group.formats.length}`}
    </span>
  );
}

/** How many takes a composition holds, and how many of them are going on or went wrong. */
function Tally({ group }: { group: CompositionGroup }) {
  return (
    <span className="ml-auto flex w-32 shrink-0 items-center justify-end gap-2 text-[11px] text-muted-foreground">
      <span className="tc">{group.renders.length === 1 ? "1 export" : `${group.renders.length} exports`}</span>
      {group.live > 0 && <span className="tc text-primary">{group.live} running</span>}
      {group.problems > 0 && <span className="tc text-destructive">{group.problems} failed</span>}
    </span>
  );
}

/**
 * One row per composition, its renders under it. A group opens when it is clicked, and the one holding the render
 * being read opens by itself, so a link to a render still lands on it.
 */
function Groups({ groups, selected, keep, workflowOf, runName, pick }: { groups: CompositionGroup[]; selected: string | null; keep: URLSearchParams; workflowOf: ReadonlyMap<string, string>; runName: (run: string) => string; pick: Ticks }) {
  const holding = (id: string | null) => (id ? (groups.find((g) => g.renders.some((e) => e.id === id))?.name ?? null) : null);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => {
    const first = holding(selected) ?? (groups.length === 1 ? groups[0]!.name : null);
    return new Set(first ? [first] : []);
  });
  // Another render opened (from a link, or from Render again): its composition comes open with it.
  const [was, setWas] = useState(selected);
  if (selected !== was) {
    setWas(selected);
    const name = holding(selected);
    if (name && !open.has(name)) setOpen(new Set([...open, name]));
  }
  const toggle = (name: string, want: boolean) => setOpen(want ? new Set([...open, name]) : new Set([...open].filter((n) => n !== name)));

  return (
    <ul className="space-y-2">
      {groups.map((g) => (
        <li key={g.name}>
          <details open={open.has(g.name)} onToggle={(ev) => toggle(g.name, ev.currentTarget.open)} className="group overflow-hidden rounded-xl border">
            <summary className="flex cursor-pointer select-none flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 sm:flex-nowrap hover:bg-accent/40">
              {/* Narrow: the name takes a line of its own and the facts wrap under it, rather than truncating to "Gree…". */}
              <span className="flex min-w-0 basis-full items-center gap-2 sm:min-w-40 sm:flex-1 sm:basis-0">
                <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
                <span className="min-w-0">
                  {g.run ? (
                    <a href={workflowsHref(workflowOf.get(g.run), g.run)} title={g.run} onClick={(ev) => ev.stopPropagation()} className="tc block truncate text-sm underline-offset-2 hover:underline">
                      {runName(g.run)}
                    </a>
                  ) : (
                    <span className="tc block truncate text-sm">{g.title}</span>
                  )}
                </span>
              </span>
              <span className="tc hidden w-28 shrink-0 truncate text-right text-[11px] text-muted-foreground sm:block" title={g.project ? `${g.producers.join(", ")} · ${g.project}` : g.producers.join(", ") || "Cut from your own recordings: no producer"}>
                {g.project ?? (g.producers.join(", ") || "Recordings")}
              </span>
              <span className="tc hidden w-32 shrink-0 truncate text-right text-[11px] text-muted-foreground xl:block">{g.formats.map(formatWords).join(" · ") || "—"}</span>
              <ChosenFormats group={g} />
              <Tally group={g} />
              <span className="tc w-20 shrink-0 text-right text-[11px] text-muted-foreground" title={g.at ?? ""}>
                {g.at ? relativeTime(g.at) : "—"}
              </span>
            </summary>
            <div className="border-t">
              <RendersTable list={g.renders.filter((e) => slidesOf(e).length === 0)} selected={selected} keep={keep} inGroup ofRun={!!g.run} pick={pick} />
              {g.renders.filter((e) => slidesOf(e).length > 0).map((e) => (
                <a key={e.id} href={exportsHref(e.id, keep)} aria-selected={e.id === selected} className={cn("block border-t px-3 py-2", rowClass(e.id === selected))}>
                  <span className="tc block truncate text-xs">{g.run ? `${e.title ?? e.composition} · ` : ""}{exportName(e)} · {slidesOf(e).length} slides</span>
                  <EditedChip e={e} />
                  <Slides e={e} />
                </a>
              ))}
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}

const when = (e: Export): string => {
  const at = e.startedAt ?? e.enqueuedAt;
  return at ? relativeTime(at) : "—";
};

function Filters({ all, madeBy, filters, onChange, runName, titleOf }: { all: Export[]; madeBy: ReadonlyMap<string, CompositionFacts>; filters: ExportFilters; onChange: (next: ExportFilters) => void; runName: (run: string) => string; titleOf: (name: string) => string }) {
  // A render's producer is its composition's.
  const { simple } = useOwnerTools();
  const producers = renderProducersOf(all, madeBy);
  const projects = projectsOf(all, madeBy);
  const compositions = compositionsOf(all, filters, madeBy);
  const formats = formatsOf(all);
  // A composition belongs to a producer and to a project, so picking another of either leaves it behind.
  const pickProducer = (v: string) => onChange({ ...filters, producer: v === ALL ? null : v, composition: null });
  const pickProject = (v: string) => onChange({ ...filters, project: v === ALL ? null : v, composition: null });
  return (
    <div className="flex flex-wrap items-center gap-2">
      {!simple && (
        <Select value={filters.producer ?? ALL} onValueChange={pickProducer}>
          <SelectTrigger size="sm" className="tc h-8 w-auto min-w-40 gap-2 text-xs" aria-label="Producer">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL} className="tc text-xs">All producers</SelectItem>
            {producers.map((p) => (
              <SelectItem key={p} value={p} className="tc text-xs">
                {p === RECORDINGS ? "Recordings" : p}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {projects.length > 0 && (
        <Select value={filters.project ?? ALL} onValueChange={pickProject}>
          <SelectTrigger size="sm" className="tc h-8 w-auto min-w-36 gap-2 text-xs" aria-label="Project">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL} className="tc text-xs">All projects</SelectItem>
            {projects.map((p) => (
              <SelectItem key={p} value={p} className="tc text-xs">
                {p}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <>
          <Select value={filters.composition ?? ALL} onValueChange={(v) => onChange({ ...filters, composition: v === ALL ? null : v })}>
            {/* The trigger says the title alone; the options carry whose it is and how many renders it holds. */}
            <SelectTrigger size="sm" className="tc h-8 w-auto min-w-40 max-w-56 gap-2 text-xs" aria-label={simple ? "Show" : "Composition"}>
              <SelectValue>{compositions.find((c) => c.name === filters.composition)?.title ?? (simple ? "All shows" : "All compositions")}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL} className="tc text-xs">{simple ? "All shows" : "All compositions"}</SelectItem>
              {compositions.map((c) => (
                <SelectItem key={c.name} value={c.name} className="text-xs">
                  <span className="tc min-w-0 flex-1 truncate">{c.title}</span>
                  <span className="tc shrink-0 text-[10px] text-muted-foreground">
                    {c.producers.join(", ") || "Recordings"} · {c.renders}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={filters.format ?? ALL} onValueChange={(v) => onChange({ ...filters, format: v === ALL ? null : v })}>
            <SelectTrigger size="sm" className="tc h-8 w-auto min-w-28 gap-2 text-xs" aria-label="Format">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL} className="tc text-xs">All formats</SelectItem>
              {formats.map((f) => (
                <SelectItem key={f} value={f} className="tc text-xs">
                  {formatWords(f)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
      </>
      {filters.run && (
        // One workflow run's renders: set by a run's link or its row in the history, taken off here.
        <span className="tc inline-flex h-8 items-center gap-1.5 rounded-md border border-primary bg-primary/10 pl-2.5 pr-1 text-xs">
          {runName(filters.run)}
          <Button size="icon-xs" variant="ghost" aria-label="Show every run's exports" onClick={() => onChange({ ...filters, run: null })}>
            <X />
          </Button>
        </span>
      )}
      {filters.source && (
        // The renders of a Cuts board's cuts: set by its Exports link, taken off here.
        <span className="tc inline-flex h-8 items-center gap-1.5 rounded-md border border-primary bg-primary/10 pl-2.5 pr-1 text-xs">
          <a href={cutsHref(filters.source)} className="underline-offset-4 hover:underline">
            Cuts of {titleOf(filters.source)}
          </a>
          <Button size="icon-xs" variant="ghost" aria-label={`Show every source, not only ${filters.source}`} onClick={() => onChange({ ...filters, source: null })}>
            <X />
          </Button>
        </span>
      )}
      <div role="radiogroup" aria-label="State" className="inline-flex rounded-md border p-0.5 text-xs">
        {STATE_FILTERS.map((s) => (
          <button key={s.id} type="button" role="radio" aria-checked={filters.state === s.id} onClick={() => onChange({ ...filters, state: s.id })} className={cn("rounded px-2.5 py-1", filters.state === s.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
            {s.word}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * The runs that made renders as a compact history: which workflow, when, what became of it and how many exports it left. A row filters
 * the list to that run's exports; the one picked again lets go.
 */
function RunsHistory({ runs, picked, onPick, workflowName }: { runs: RunRow[]; workflowName: (id: string) => string; picked: string | null; onPick: (run: string | null) => void }) {
  return (
    <section aria-label="Workflow runs" className="space-y-1">
      <h2 className="legend">Runs</h2>
      <ul className="max-h-36 divide-y overflow-y-auto rounded-lg border">
        {runs.map((r) => (
          <li key={r.id}>
            <button type="button" aria-pressed={r.id === picked} title={r.id} onClick={() => onPick(r.id === picked ? null : r.id)} className={cn("tc flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1.5 text-left text-xs sm:flex-nowrap hover:bg-accent/40", r.id === picked && "bg-primary/15")}>
              <span className="min-w-0 basis-full truncate sm:flex-1 sm:basis-0">{workflowName(r.workflow)} · {shortDateTime(r.startedAt)}</span>
              <span className="w-14 text-muted-foreground">{r.state}</span>
              <span className="w-20 whitespace-nowrap text-right text-muted-foreground max-xl:hidden">{r.items} items</span>
              <span className="w-24 whitespace-nowrap text-right">{r.exports === 1 ? "1 export" : `${r.exports} exports`}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A render running or waiting: its progress, and what can be done with it. */
function LiveRow({ e, isNext, keep }: { e: Export; isNext: boolean; keep: URLSearchParams }) {
  const percent = e.progress?.percent ?? 0;
  return (
    <li className="space-y-2 rounded-xl border bg-card/50 p-3">
      <div className="flex items-center gap-2">
        <StateDot state={e.state} />
        <a href={exportsHref(e.id, keep)} className="tc min-w-0 flex-1 truncate text-sm outline-none focus-visible:underline">
          {e.title ?? e.composition} <span className="text-muted-foreground">· {exportName(e)} · {shapeOf(e)}</span>
        </a>
        <span className="legend shrink-0">Export</span>
      </div>
      {e.state === "rendering" ? (
        <div className="space-y-1">
          <div role="progressbar" aria-label="Export progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1 overflow-hidden rounded-full bg-muted">
            <div className="h-full bg-primary transition-[width] duration-300" style={{ width: `${percent}%` }} />
          </div>
          <p className="tc text-[10px] text-muted-foreground">
            {percent}% · {e.progress?.phase ?? "Starting"}
          </p>
        </div>
      ) : (
        <p className="tc text-[10px] text-muted-foreground">{isNext ? "Next to export" : "Waiting its turn"} · {QUALITY[e.quality] ?? e.quality}</p>
      )}
      {e.warning && <p role="alert" className="text-[11px] text-amber-200">{e.warning}</p>}
      <RenderControls e={e} isNext={isNext} keep={keep} compact />
    </li>
  );
}

export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="legend">{label}</dt>
      <dd className="tc truncate text-xs">{children}</dd>
    </div>
  );
}

/** One export, opened: its mp4 and facts, the ways to reach it, and what each scene was made of. */
function Detail({ id, all, keep, nextQueued }: { id: string; all: Export[]; keep: URLSearchParams; nextQueued: string | undefined }) {
  const { simple } = useOwnerTools();
  const queryClient = useQueryClient();
  const one = useQuery({ queryKey: ["exports", "one", id], queryFn: () => api.exportOf(id), retry: false });
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  const [copied, setCopied] = useState(false);
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: (e: Export) => api.deleteRender(e.composition, e.format, e.render!),
    onSuccess: (_done, e) => {
      void queryClient.invalidateQueries({ queryKey: ["exports"] });
      void queryClient.invalidateQueries({ queryKey: ["renders", e.composition] });
      window.location.hash = exportsHref(null, keep);
    },
    onError: (err) => setError(explain(err).detail),
  });

  if (one.isPending) return <p className="text-sm text-muted-foreground">Reading it…</p>;
  if (one.isError || !one.data)
    return (
      <div role="alert" className="space-y-3 rounded-xl border p-4 text-sm text-destructive">
        <p>{one.error ? explain(one.error).detail : "That export isn't there."} It may have been deleted.</p>
        <DiagnosticsButton />
      </div>
    );
  const e = one.data;
  const problem = exportError(e);
  const summary = compositions.data?.find((c) => c.name === e.composition);
  const compositionHref = summary ? (summary.producers[0] ? compositionsHref(summary.producers[0], e.composition) : devlogsHref(e.composition)) : null;
  const siblings = siblingsOf(all, e);
  const api_ = `/api/exports/${e.id.split("/").map(encodeURIComponent).join("/")}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${api_}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* the address is shown; it can be copied by hand */
    }
  };

  return (
    <article className="space-y-4 rounded-xl border bg-card/50 p-4">
      <header className="space-y-1">
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <StateDot state={e.state} /> {STATE_WORD[e.state]}
          {e.state === "done" && e.startedAt && <span>· {relativeTime(e.startedAt)}</span>}
        </p>
        <h2 className="tc text-lg leading-tight">{e.title ?? e.composition}</h2>
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {exportName(e)} {e.ships && <ShipsBadge />} <EditedChip e={e} />
        </p>
      </header>

      {slidesOf(e).length > 0 && <Slides e={e} />}
      {e.file && (
        <video src={e.file} controls preload="metadata" className="mx-auto max-h-[60vh] w-full rounded-lg bg-black" style={e.width && e.height ? { aspectRatio: `${e.width} / ${e.height}` } : undefined} />
      )}
      {e.state === "done" && e.render && <ExportActions key={e.id} id={e.id} file={e.file} downloadAs={downloadName(e)} />}
      {problem && (
        <div role="alert" className={cn("space-y-2 rounded-lg border p-3 text-xs", e.state === "failed" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-border bg-muted/40 text-muted-foreground")}>
          <p>{problem.line}</p>
          {problem.details && (
            <details>
              <summary className="cursor-pointer select-none text-muted-foreground hover:text-foreground">Details</summary>
              <pre className="mt-1.5 whitespace-pre-wrap break-words text-muted-foreground">{problem.details}</pre>
            </details>
          )}
        </div>
      )}
      {e.warning && <p role="alert" className="break-words rounded-lg border border-amber-300/40 bg-amber-300/10 p-3 text-xs text-amber-200">{e.warning}</p>}

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Fact label="Format">{shapeOf(e)}</Fact>
        {languageOf(e) && <Fact label="Language">{languageName(languageOf(e)!)}</Fact>}
        <Fact label="Length">{e.seconds !== null ? formatDuration(e.seconds) : "—"}</Fact>
        <Fact label="Quality">{QUALITY[e.quality] ?? e.quality}</Fact>
        <Fact label="Size">{e.bytes !== null ? formatBytes(e.bytes) : "—"}</Fact>
      </dl>

      {siblings.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Asked for with{" "}
          {siblings.map((s, i) => (
            <span key={s.id}>
              {i > 0 && ", "}
              <a className="underline-offset-2 hover:underline" href={exportsHref(s.id, keep)}>{s.format ? formatWords(s.format) : s.state}</a>
            </span>
          ))}
          .
        </p>
      )}

      <RenderControls e={e} isNext={e.id === nextQueued} keep={keep} />
      <MadeBy madeBy={e.madeBy} missing />

      {/* What made it, for whoever traces a render back: folded, the panel leads with the film. */}
      {!simple && (
      <details>
        <summary className="cursor-pointer select-none text-xs text-muted-foreground hover:text-foreground">Details</summary>
        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-3">
          <Fact label="Export time">{e.renderSeconds !== null ? `${e.renderSeconds} s` : "—"}</Fact>
          <Fact label="Asked by">{e.requestedBy ?? "—"}</Fact>
          <Fact label="HyperFrames">{e.hyperframes ?? "—"}</Fact>
          <Fact label="Edit">{e.commits.edit ?? "—"}</Fact>
          <Fact label="HomeStudio">{shortSha(e.commits.homestudio)}</Fact>
          <Fact label="Producers">
            {Object.entries(e.commits.producers).filter(([id]) => id).map(([id, sha]) => `${id} ${shortSha(sha)}`).join(", ") || "—"}
          </Fact>
        </dl>
      </details>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {compositionHref && (
          <Button asChild variant="outline" size="sm" className="h-8 text-xs">
            <a href={compositionHref}><ExternalLink className="size-3.5" /> {simple ? "Open show" : "Open composition"}</a>
          </Button>
        )}
        {!simple && (
          <Button type="button" variant="ghost" size="sm" className="h-8 text-xs" onClick={() => void copy()} title={api_}>
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy API address"}
          </Button>
        )}
        {e.state === "done" && e.render && (
          sure ? (
            <span className="ml-auto flex items-center gap-1">
              <Button type="button" variant="destructive" size="sm" className="h-8 text-xs" disabled={remove.isPending} onClick={() => remove.mutate(e)}>
                <Trash2 className="size-3.5" /> Delete the mp4 and its record
              </Button>
              <Button type="button" variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setSure(false)}>Keep</Button>
            </span>
          ) : (
            <Button type="button" variant="ghost" size="sm" className="ml-auto h-8 text-xs text-muted-foreground" onClick={() => setSure(true)}>
              <Trash2 className="size-3.5" /> Delete
            </Button>
          )
        )}
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

      {e.shots.length > 0 && <MadeFrom e={e} />}
    </article>
  );
}

const provenance = (e: Export): string => {
  if (e.asRendered === true) return "The composition hasn't been edited since this export, so the footage below is exactly what it played.";
  if (e.asRendered === false) return "The composition has been edited since this export. The footage below is what it plays now, which may differ from what was exported.";
  return "This export has no edit record to compare with, so the footage below is what the composition plays now.";
};

/**
 * Each scene as the render placed it, and what it was made from: folded, because it is a trace tool and it ran to
 * two thirds of the panel's height, pushing Deliver — what the page is for — out of reach (the audit's F4).
 */
function MadeFrom({ e }: { e: Export }) {
  const scenes = e.shots.length;
  return (
    <section aria-label="Made from" className="border-t pt-4">
      <details>
        <summary className="flex cursor-pointer select-none items-center gap-2 text-muted-foreground hover:text-foreground">
          <h3 className="legend">Made from</h3>
          <span className="text-[11px]">{scenes === 1 ? "1 scene" : `${scenes} scenes`}</span>
          {e.asRendered === false && <span className="text-[11px] text-destructive">edited since</span>}
        </summary>
        <p className="mt-2 text-[11px] leading-snug text-muted-foreground">{provenance(e)}</p>
        <ol className="mt-3 space-y-3">
          {e.shots.map((s) => (
            <Scene key={s.slot} shot={s} />
          ))}
        </ol>
      </details>
    </section>
  );
}

function Scene({ shot }: { shot: ExportShot }) {
  const own = shot.lineage?.found ? shot.lineage : null;
  const footage = shot.footage ?? [];
  return (
    <li className="space-y-1.5 rounded-lg border bg-background/40 p-2.5">
      <p className="tc flex flex-wrap items-baseline gap-x-2 text-xs">
        <span>{shot.slot}</span>
        <span className="text-muted-foreground">
          {clock(shot.start)} – {clock(shot.start + shot.seconds)}
        </span>
      </p>
      {own && <Lineage producer={shot.producer} shot={shot.shot} lineage={own} recipe />}
      {footage.map((f) => (
        <Footage key={f.ref} f={f} />
      ))}
      {!own && footage.length === 0 && <p className="text-[11px] text-muted-foreground">No footage of the producer's: an authored scene.</p>}
    </li>
  );
}

function Footage({ f }: { f: ExportFootage }) {
  return (
    <div className="space-y-0.5 border-l-2 pl-2">
      <p className="tc text-[11px]">
        {f.lineage?.recipeLabel ?? "No film"} <span className="text-muted-foreground">· {f.experiment}/{f.case}{f.saved ? "" : " · case not saved"}</span>
      </p>
      {f.lineage?.found && f.playing ? <Lineage producer={f.producer} shot={f.playing} lineage={f.lineage} /> : <p className="text-[11px] text-muted-foreground">{f.playing ? `${f.playing} isn't in the producer's shots any more.` : "Plays a copy in the composition's folder."}</p>}
      {f.outdated && <p className="text-[11px] text-destructive">Outdated: {f.outdated}</p>}
    </div>
  );
}

/** A shot's lineage as a line and its parameters: `recipe` names the recipe when the line above doesn't. */
function Lineage({ producer, shot, lineage, recipe = false }: { producer: string; shot: string; lineage: ShotLineage; recipe?: boolean }) {
  const parameters = lineage.parameters && Object.keys(lineage.parameters).length > 0 ? lineage.parameters : null;
  return (
    <div className="space-y-0.5 text-[11px] text-muted-foreground">
      <p className="tc">
        {recipe && lineage.recipeLabel && <span className="text-foreground">{lineage.recipeLabel} · </span>}
        <a className="text-foreground underline-offset-2 hover:underline" href={hrefTo(producer, shot)}>{shot}</a>
        {lineage.case && lineage.experiment && ` · ${lineage.experiment}/${lineage.case}`}
        {lineage.commit && ` · ${shortSha(lineage.commit)}`}
        {lineage.filmedAt && ` · filmed ${relativeTime(lineage.filmedAt)}`}
      </p>
      {parameters && (
        <details>
          <summary className="cursor-pointer select-none">Parameters ({Object.keys(parameters).length})</summary>
          <pre className="tc mt-1 max-h-48 overflow-auto rounded-md bg-muted/50 p-2 text-[10px] leading-snug">{JSON.stringify(parameters, null, 2)}</pre>
        </details>
      )}
    </div>
  );
}
