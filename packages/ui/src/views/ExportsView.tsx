import { useMemo, useState, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Download, ExternalLink, FolderInput, Trash2, X } from "lucide-react";
import type { Export, ExportFootage, ExportShot, ShotLineage } from "@homestudio/contract/api";
import { ShipsBadge } from "@/components/composition/delivery";
import { ExportActions } from "@/components/ExportActions";
import { MadeBy } from "@/components/MadeBy";
import { Button, Notice, Page, Row, Rows, Status, Switch } from "@/components/parts";
import { QUALITY } from "@/components/studio/project-panels";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, explain, retryReach } from "@/lib/api";
import { clock, compositionsOf, cutNameOf, exportError, exportName, factsOf, filterExports, filtersOf, formatsOf, formatWords, languageOf, leftovers, madeAt, paramsOf, projectsOf, RECORDINGS, renderProducersOf, shapeOf, shortSha, siblingsOf, slidesOf, STATE_FILTERS, STATE_WORD, videoKey, videosOf, zipHref, type CompositionFacts, type ExportFilters, type Video } from "@/lib/exports";
import { Slot } from "@/lib/extensions";
import { capital } from "@/lib/films";
import { formatBytes, formatDuration, relativeTime, shortDateTime } from "@/lib/format";
import { languageName } from "@/lib/language-name";
import { devlogsHref } from "@/lib/library";
import { useOwnerTools } from "@/lib/owner-tools";
import { compositionsHref, cutsHref, exportsHref, hrefTo, projectsHref, useRoute } from "@/lib/route";
import { cn } from "@/lib/utils";
import { DiagnosticsButton } from "@/views/DiagnosticsButton";
import { RenderControls } from "@/views/ExportsControls";

/** How many exports are read at first, and how many more each "Show older" reads once those are all on show: the API's own cap. */
const LIMIT = 500;
/** How many videos are on show at first, and how many more each "Show older" adds. */
const PAGE = 30;
/** How many of the running, waiting and failed ones are on top before "Show all". */
const TOP = 8;

const ALL = "all";

/** What a download is called (712): the composition, the cut or take, the shape and the day, as a file name: `trailer-whole-cut-16-9-2026-11-13.mp4`. */
export function downloadName(e: Pick<Export, "title" | "composition" | "label" | "range" | "cut" | "format" | "width" | "height" | "startedAt" | "enqueuedAt">): string {
  const part = (text: string) => text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const day = (e.startedAt ?? e.enqueuedAt ?? "").slice(0, 10);
  const words = [e.title ?? e.composition, cutNameOf(e, new Map()) ?? exportName(e), shapeOf(e).split(" · ")[0]!, day].map(part).filter(Boolean);
  return `${words.join("-")}.mp4`;
}

/** A finished export's picture: its first slide, else one frame of its mp4, which the engine cuts. */
const pictureOf = (e: Export): string | null => slidesOf(e)[0] ?? e.file?.replace(/render\.mp4$/, "thumb.jpg") ?? null;

function Picture({ e }: { e: Export }) {
  const [broken, setBroken] = useState(false);
  const src = pictureOf(e);
  return (
    <span aria-hidden className="h-12 w-20 shrink-0 overflow-hidden rounded-sm bg-black">
      {src && !broken && <img src={src} alt="" loading="lazy" onError={() => setBroken(true)} className="size-full object-contain" />}
    </span>
  );
}

/** The names of the cuts these exports are of, by cut id, and by `composition:id`; with each source's cuts and their states. */
function useCuts(list: readonly Export[], names?: ReadonlySet<string>) {
  const sources = [...new Set(list.flatMap((e) => (e.cut && (!names || names.has(e.composition)) ? [e.composition] : [])))];
  const queries = useQueries({ queries: sources.map((source) => ({ queryKey: ["cuts", source], queryFn: () => api.cuts(source), retry: retryReach, staleTime: 30_000 })) });
  return {
    names: new Map(queries.flatMap((q, i) => (q.data?.ranges ?? []).flatMap((r): [string, string][] => [[r.id, r.name], [`${sources[i]!}:${r.id}`, r.name]]))),
    states: new Map(queries.flatMap((q, i) => (q.data ? [[sources[i]!, new Map(q.data.ranges.map((r) => [r.id, r.state === "stale" ? "approved" : r.state] as const))] as const] : []))),
  };
}

/** What a row calls its export: the cut's name, else the composition's title; `of` is that title when the name is the cut's. */
function wordsOf(e: Export, cuts: ReadonlyMap<string, string>): { name: string; of: string | null } {
  const title = e.title ?? e.composition;
  const cut = cutNameOf(e, cuts);
  return cut ? { name: cut, of: title } : { name: title, of: e.label || e.range ? exportName(e) : null };
}

const when = (e: Export): string => {
  const at = madeAt(e);
  return at ? relativeTime(at) : "";
};

/** The line under a row's name: what it is of, its shape and language, then `more`. */
const under = (e: Export, of: string | null, ...more: (string | null | undefined)[]): string =>
  [of, shapeOf(e).split(" · ")[0], languageOf(e) && languageName(languageOf(e)!), ...more].filter(Boolean).join(" · ");

/**
 * `#/:exports`: the finished videos, one row each with its picture, newest first under their projects, with what is running,
 * waiting or failed on top. A row opens its export beside the list: play it, find its file, post it (`#/:exports/<id>`).
 */
export function ExportsView() {
  const { work } = useOwnerTools();
  const route = useRoute();
  const selected = route.page === "exports" ? route.exportId : null;
  const filters = filtersOf(route.params);
  const [limit, setLimit] = useState(LIMIT);
  const [count, setCount] = useState(PAGE);
  const [allTop, setAllTop] = useState(false);
  const list = useQuery({
    queryKey: ["exports", "list", limit],
    queryFn: () => api.exports({ limit: String(limit), lineage: "true" }),
    placeholderData: keepPreviousData,
    retry: retryReach,
    // The engine's job events read it again as they land; this covers a missed one while something is rendering.
    refetchInterval: (q) => (q.state.data?.exports.some((e) => e.state === "queued" || e.state === "rendering") ? 5000 : false),
  });
  // An export says neither its producer nor its project: both come from the composition it is of.
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  const madeBy = useMemo(() => factsOf(compositions.data ?? []), [compositions.data]);
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects, retry: retryReach });
  const projectTitle = (name: string) => projects.data?.projects.find((p) => p.name === name)?.title ?? name;
  // A run is named only in the chip that filters by it.
  const workflowRuns = useQuery({ queryKey: ["workflow-runs", {}], queryFn: () => api.workflowRuns(), retry: retryReach, enabled: !!filters.run });
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach, staleTime: 60_000, enabled: !!filters.run });
  const runName = (run: string) => {
    const row = workflowRuns.data?.find((r) => r.id === run);
    return row ? `${workflows.data?.find((w) => w.id === row.workflow)?.name ?? row.workflow} · ${shortDateTime(row.startedAt)}` : "Run";
  };
  const titleOf = (name: string) => compositions.data?.find((c) => c.name === name)?.title ?? name;

  const all = list.data?.exports ?? [];
  const shown = filterExports(all, filters, madeBy);
  // The state filter picks among the videos, so it is left out while they are worked out: a failure a newer export made good stays off the top.
  const sorted = videosOf(filterExports(all, { ...filters, state: "all" }, madeBy));
  const videos = filters.state === "all" || filters.state === "done" ? sorted.videos : [];
  const top = filters.state === "all" ? [...sorted.live, ...sorted.failed] : filters.state === "done" ? [] : shown;
  // The queue runs in the order listed: the first waiting one is the next.
  const nextQueued = all.find((e) => e.state === "queued")?.id;
  const visible = videos.slice(0, count);
  const groups = new Map<string | null, Video[]>();
  for (const v of visible) {
    const project = madeBy.get(v.latest.composition)?.project ?? null;
    const had = groups.get(project);
    if (had) had.push(v);
    else groups.set(project, [v]);
  }
  const inOrder = [...groups.values()].flat().map((v) => v.latest);
  const older = videos.length - visible.length;
  const unread = !!list.data && list.data.total > all.length;
  const zip = zipHref(shown, filters);

  // The tick boxes, shown after "Select": only videos still on show count.
  const [selecting, setSelecting] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const pickable = inOrder.filter((e) => e.render).map((e) => e.id);
  const pick: Ticks = { ids: new Set(pickable.filter((id) => ticked.has(id))), toggle: (ids, on) => setTicked((t) => new Set(on ? [...t, ...ids] : [...t].filter((id) => !ids.includes(id)))) };
  const cuts = useCuts([...inOrder, ...top]);

  // `keepPick` false: the picked export goes too.
  const setFilters = (next: ExportFilters, keepPick = true) => {
    setCount(PAGE);
    history.replaceState(null, "", exportsHref(keepPick ? selected : null, paramsOf(next)));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  };
  const keep = paramsOf(filters);

  return (
    <Page
      title="Exports"
      action={
        <>
          <Slot name="exports.views" props={{}} />
          {zip && (
            <Button asChild look="bare">
              <a href={zip} download>
                <Download className="size-3.5" /> Download all (.zip)
              </a>
            </Button>
          )}
          {(pickable.length > 0 || selecting) && (
            <Button
              aria-pressed={selecting}
              onClick={() => {
                setSelecting(!selecting);
                setTicked(new Set());
              }}
            >
              {selecting ? "Done selecting" : "Select"}
            </Button>
          )}
        </>
      }
    >
      <div className={cn("grid gap-6", selected && "lg:grid-cols-[minmax(0,1fr)_30rem]")}>
        <div className="min-w-0 space-y-4">
          {all.length > 0 && <Filters all={all} madeBy={madeBy} filters={filters} onChange={setFilters} runName={runName} titleOf={titleOf} projectTitle={projectTitle} />}
          {list.data && all.length > 0 && (
            <p className="type-small text-muted-foreground" aria-live="polite">
              {videos.length === 1 ? "1 video exported" : `${videos.length} videos exported`}
              {unread && `, in the newest ${all.length} of ${list.data.total} exports`}
            </p>
          )}
          {list.isError && (
            <Notice error title="The exports couldn't be read." action={<Button onClick={() => void list.refetch()}>Try again</Button>}>
              {explain(list.error).detail}
            </Notice>
          )}
          {list.isPending && <p className="text-muted-foreground">Reading the exports…</p>}
          {selecting && <Tidy all={all} shown={inOrder} names={new Set((compositions.data ?? []).map((c) => c.name))} pick={pick} pickable={pickable} />}

          {top.length > 0 && (
            <section aria-label="Not finished">
              <Rows aria-label="Running, waiting and failed exports">
                {(allTop ? top : top.slice(0, TOP)).map((e) => {
                  const words = wordsOf(e, cuts.names);
                  const problem = e.state === "failed" || e.state === "cancelled" ? exportError(e) : null;
                  return (
                    <Row
                      key={e.id}
                      title={words.name}
                      sub={under(e, words.of, QUALITY[e.quality] ?? e.quality, problem?.line ?? e.warning)}
                      picture={<Picture e={e} />}
                      href={exportsHref(e.id, keep)}
                      selected={e.id === selected}
                      status={<LiveStatus e={e} isNext={e.id === nextQueued} />}
                      actions={<RenderControls e={e} isNext={e.id === nextQueued} keep={keep} compact />}
                    />
                  );
                })}
              </Rows>
              {!allTop && top.length > TOP && (
                <Button look="bare" onClick={() => setAllTop(true)}>
                  Show all ({top.length - TOP} more)
                </Button>
              )}
            </section>
          )}

          {[...groups].map(([project, mine]) => (
            <section key={project ?? ""} aria-label={project ? projectTitle(project) : "Not in a project"}>
              {(project || groups.size > 1) && <h2 className="px-2.5 pb-1 type-lead font-semibold">{project ? projectTitle(project) : "Not in a project"}</h2>}
              <Rows aria-label={project ? `Videos of ${projectTitle(project)}` : "Videos"}>
                {mine.map(({ latest: e, exports }) => {
                  const words = wordsOf(e, cuts.names);
                  return (
                    <Row
                      key={e.id}
                      title={words.name}
                      sub={under(e, words.of, when(e), exports > 1 ? `${exports} exports` : null)}
                      picture={<Picture e={e} />}
                      lead={selecting && e.render && <input type="checkbox" aria-label={`Tick ${words.name}`} checked={pick.ids.has(e.id)} onChange={(ev) => pick.toggle([e.id], ev.target.checked)} />}
                      href={exportsHref(e.id, keep)}
                      selected={e.id === selected}
                      status={
                        <>
                          {e.ships && <ShipsBadge />}
                          {e.asRendered === false && <Status is="quiet">Edited since</Status>}
                        </>
                      }
                      time={e.seconds === null ? undefined : formatDuration(e.seconds)}
                    />
                  );
                })}
              </Rows>
            </section>
          ))}

          {(older > 0 || unread) && (
            <Button
              disabled={list.isPlaceholderData}
              onClick={() => {
                // What is read runs out before what is on show does: the next of the store's exports are read then.
                if (older <= PAGE && unread) setLimit((n) => n + LIMIT);
                setCount((n) => n + PAGE);
              }}
            >
              {list.isPlaceholderData ? "Reading more…" : older > 0 ? `Show older (${older})` : "Show older"}
            </Button>
          )}

          {list.data && top.length === 0 && videos.length === 0 && !unread && (
            all.length === 0 ? (
              <Notice
                title="No exports yet"
                action={
                  <Button asChild look="main">
                    <a href={projectsHref}>Go to projects</a>
                  </Button>
                }
              >
                Open a {work[0]} and press Export. The finished video shows up here.
              </Notice>
            ) : (
              <Notice title="No export matches these filters." action={<Button onClick={() => setFilters(filtersOf(new URLSearchParams()))}>Show all</Button>} />
            )
          )}
        </div>

        {selected && (
          <aside key={selected} ref={intoView} aria-label="Details" className="order-first min-w-0 lg:sticky lg:top-20 lg:order-last lg:max-h-[calc(100vh-6rem)] lg:self-start lg:overflow-y-auto">
            <Detail id={selected} all={all} keep={keep} nextQueued={nextQueued} />
          </aside>
        )}
      </div>
    </Page>
  );
}

/** Where one column is, the opened export is above the list: brought into view from a row far down it. */
const intoView = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: "nearest" });

/** How an export that isn't finished stands. */
function LiveStatus({ e, isNext }: { e: Export; isNext: boolean }) {
  if (e.state === "failed") return <Status is="failed" />;
  if (e.state === "rendering") return <Status is="quiet">{`Exporting ${e.progress?.percent ?? 0}%`}</Status>;
  if (e.state === "queued") return <Status is="quiet">{isNext ? "Next to export" : "Waiting"}</Status>;
  return <Status is="quiet">{STATE_WORD[e.state]}</Status>;
}

/** The ticked videos of the list: the parent holds them, the tick boxes go through `toggle`. */
interface Ticks {
  ids: ReadonlySet<string>;
  toggle: (ids: readonly string[], on: boolean) => void;
}

/**
 * What can be done with several at once, shown after "Select": save them to the post folder, delete them, and clear leftovers,
 * the finished exports whose composition is gone, or whose cut was removed or rejected (listed first). Deleting moves the exports'
 * folders to the store's trash (Settings can put them back), after a second press. `shown` comes in the order the list shows it,
 * which is the order Save to folder numbers the files in.
 */
function Tidy({ all, shown, names, pick, pickable }: { all: Export[]; shown: Export[]; names: ReadonlySet<string>; pick: Ticks; pickable: string[] }) {
  const { simple, work } = useOwnerTools();
  const queryClient = useQueryClient();
  const [asked, setAsked] = useState<"selected" | "leftovers" | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const left = leftovers(all, names, useCuts(all, names).states);
  const chosen = shown.filter((e) => pick.ids.has(e.id));
  const allTicked = pickable.length > 0 && pickable.every((id) => pick.ids.has(id));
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
    <li key={e.id} className="flex min-w-0 gap-2">
      <span className="truncate">{e.title ?? e.composition}</span>
      <span className="shrink-0 text-muted-foreground">{exportName(e)} · {shapeOf(e)}</span>
    </li>
  );
  const confirm = (list: Export[]) => (
    <>
      <Button disabled={remove.isPending} onClick={() => remove.mutate(list)} className="text-destructive">
        <Trash2 className="size-3.5" /> {remove.isPending ? "Deleting…" : `Delete ${list.length} to the trash`}
      </Button>
      <Button look="bare" onClick={() => setAsked(null)}>Keep</Button>
    </>
  );
  return (
    <div className="space-y-2 rounded-md bg-card px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="mr-2 flex items-center gap-2">
          <input type="checkbox" aria-label="Tick every finished export in this list" disabled={pickable.length === 0} checked={allTicked} onChange={(ev) => pick.toggle(pickable, ev.target.checked)} />
          All
        </label>
        {asked === "selected" && chosen.length > 0 ? (
          confirm(chosen)
        ) : (
          <>
            <Button disabled={chosen.length === 0 || saveSelected.isPending} onClick={() => saveSelected.mutate(chosen)}>
              <FolderInput className="size-3.5" /> {saveSelected.isPending ? "Saving…" : `Save to folder (${chosen.length})`}
            </Button>
            <Button disabled={chosen.length === 0} onClick={() => setAsked("selected")}>
              <Trash2 className="size-3.5" /> Delete selected ({chosen.length})
            </Button>
          </>
        )}
        {left.length > 0 && asked !== "leftovers" && (
          <Button look="bare" className="ml-auto" onClick={() => setAsked("leftovers")} title={simple ? `Exports whose ${work[0]} or clip was removed` : "Exports whose composition is gone, or whose cut was removed or rejected"}>
            {simple ? `Remove unused files (${left.length})` : `Clear leftovers (${left.length})`}
          </Button>
        )}
      </div>
      {asked === "leftovers" && (
        <div className="space-y-2">
          <ul className="max-h-40 space-y-0.5 overflow-y-auto type-small">{left.map(row)}</ul>
          <div className="flex gap-2">{confirm(left)}</div>
        </div>
      )}
      {savedNotice && <p role="status" className="type-small text-muted-foreground">{savedNotice}</p>}
      {error && <p role="alert" className="type-small text-destructive">{error}</p>}
    </div>
  );
}

/** A carousel's slides as a scrollable strip of thumbnails. */
function Slides({ e }: { e: Export }) {
  return (
    <span className="flex gap-1.5 overflow-x-auto">
      {slidesOf(e).map((src, i) => (
        <img key={src} src={src} alt={`Slide ${i + 1} of ${exportName(e)}`} loading="lazy" className="h-[120px] w-auto shrink-0 rounded border bg-muted" />
      ))}
    </span>
  );
}

function Filters({ all, madeBy, filters, onChange, runName, titleOf, projectTitle }: { all: Export[]; madeBy: ReadonlyMap<string, CompositionFacts>; filters: ExportFilters; onChange: (next: ExportFilters) => void; runName: (run: string) => string; titleOf: (name: string) => string; projectTitle: (name: string) => string }) {
  // A render's producer is its composition's.
  const { simple, work } = useOwnerTools();
  const producers = renderProducersOf(all, madeBy);
  const projects = projectsOf(all, madeBy);
  const compositions = compositionsOf(all, filters, madeBy);
  const formats = formatsOf(all);
  // A composition belongs to a producer and to a project, so picking another of either leaves it behind.
  const pickProducer = (v: string) => onChange({ ...filters, producer: v === ALL ? null : v, composition: null });
  const pickProject = (v: string) => onChange({ ...filters, project: v === ALL ? null : v, composition: null });
  return (
    <div className="flex flex-wrap items-center gap-2">
      {!simple && (producers.length > 1 || filters.producer) && (
        <Select value={filters.producer ?? ALL} onValueChange={pickProducer}>
          <SelectTrigger size="sm" className="h-8 w-auto min-w-40 gap-2" aria-label="Producer">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All producers</SelectItem>
            {producers.map((p) => (
              <SelectItem key={p} value={p}>
                {p === RECORDINGS ? "Recordings" : p}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {(projects.length > 1 || filters.project) && (
        <Select value={filters.project ?? ALL} onValueChange={pickProject}>
          <SelectTrigger size="sm" className="h-8 w-auto min-w-36 gap-2" aria-label="Project">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All projects</SelectItem>
            {projects.map((p) => (
              <SelectItem key={p} value={p}>
                {projectTitle(p)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {(compositions.length > 1 || filters.composition) && (
          <Select value={filters.composition ?? ALL} onValueChange={(v) => onChange({ ...filters, composition: v === ALL ? null : v })}>
            {/* The trigger says the title alone; the options carry whose it is and how many renders it holds. */}
            <SelectTrigger size="sm" className="h-8 w-auto min-w-40 max-w-56 gap-2" aria-label={capital(work[0])}>
              <SelectValue>{compositions.find((c) => c.name === filters.composition)?.title ?? `All ${work[1]}`}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All {work[1]}</SelectItem>
              {compositions.map((c) => (
                <SelectItem key={c.name} value={c.name}>
                  <span className="min-w-0 flex-1 truncate">{c.title}</span>
                  <span className="shrink-0 type-small text-muted-foreground">
                    {c.producers.join(", ") || "Recordings"} · {c.renders}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
      )}
      {(formats.length > 1 || filters.format) && (
          <Select value={filters.format ?? ALL} onValueChange={(v) => onChange({ ...filters, format: v === ALL ? null : v })}>
            <SelectTrigger size="sm" className="h-8 w-auto min-w-28 gap-2" aria-label="Format">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All formats</SelectItem>
              {formats.map((f) => (
                <SelectItem key={f} value={f}>
                  {formatWords(f)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
      )}
      {filters.run && (
        // One workflow run's exports: set by a run's link, taken off here.
        <Button onClick={() => onChange({ ...filters, run: null })} aria-label="Show every run's exports">
          {runName(filters.run)} <X />
        </Button>
      )}
      {filters.source && (
        // The renders of a Cuts board's cuts: set by its Exports link, taken off here.
        <span className="inline-flex items-center gap-1">
          <a href={cutsHref(filters.source)} className="underline-offset-4 hover:underline">
            Cuts of {titleOf(filters.source)}
          </a>
          <Button look="bare" aria-label={`Show every source, not only ${filters.source}`} onClick={() => onChange({ ...filters, source: null })}>
            <X />
          </Button>
        </span>
      )}
      <Switch aria-label="State" items={STATE_FILTERS.map((s) => ({ id: s.id, label: s.word }))} value={filters.state} onChange={(state) => onChange({ ...filters, state })} />
    </div>
  );
}

export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="type-small text-muted-foreground">{label}</dt>
      <dd className="truncate type-small">{children}</dd>
    </div>
  );
}

/** One export, opened: its mp4 and facts, the ways to reach it, and what each scene was made of. */
function Detail({ id, all, keep, nextQueued }: { id: string; all: Export[]; keep: URLSearchParams; nextQueued: string | undefined }) {
  const { simple, work } = useOwnerTools();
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

  if (one.isPending) return <p className="text-muted-foreground">Reading it…</p>;
  if (one.isError || !one.data)
    return (
      <div role="alert" className="space-y-3 rounded-lg border p-4 text-destructive">
        <p>{one.error ? explain(one.error).detail : "That export isn't there."} It may have been deleted.</p>
        <DiagnosticsButton />
      </div>
    );
  const e = one.data;
  const problem = exportError(e);
  const summary = compositions.data?.find((c) => c.name === e.composition);
  const compositionHref = summary ? (summary.producers[0] ? compositionsHref(summary.producers[0], e.composition) : devlogsHref(e.composition)) : null;
  const siblings = siblingsOf(all, e);
  const earlier = all.filter((o) => o.id !== e.id && videoKey(o) === videoKey(e)).sort((a, b) => (madeAt(b) ?? "").localeCompare(madeAt(a) ?? ""));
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
    <article className="space-y-4 rounded-lg border bg-card/50 p-4">
      <header className="space-y-1">
        <div className="flex items-start gap-2">
          <h2 className="min-w-0 flex-1 type-lead font-semibold wrap-break-word">{e.title ?? e.composition}</h2>
          <Button asChild look="bare">
            <a href={exportsHref(null, keep)}>Close</a>
          </Button>
        </div>
        <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
          {exportName(e)} · {STATE_WORD[e.state]}
          {when(e) && ` · ${when(e)}`} {e.ships && <ShipsBadge />}
          {e.asRendered === false && <Status is="quiet">Edited since</Status>}
        </p>
      </header>

      {slidesOf(e).length > 0 && <Slides e={e} />}
      {e.file && (
        <video src={e.file} poster={pictureOf(e) ?? undefined} controls preload="metadata" className="mx-auto max-h-[60vh] w-full rounded-lg bg-black" style={e.width && e.height ? { aspectRatio: `${e.width} / ${e.height}` } : undefined} />
      )}
      {e.state === "done" && e.render && <ExportActions key={e.id} id={e.id} file={e.file} downloadAs={downloadName(e)} />}
      {problem && (
        <div role="alert" className={cn("space-y-2 rounded-lg border p-3 type-small", e.state === "failed" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-border bg-muted/40 text-muted-foreground")}>
          <p>{problem.line}</p>
          {problem.details && (
            <details>
              <summary className="cursor-pointer select-none text-muted-foreground hover:text-foreground">Details</summary>
              <pre className="mt-1.5 whitespace-pre-wrap break-words text-muted-foreground">{problem.details}</pre>
            </details>
          )}
        </div>
      )}
      {e.warning && <p role="alert" className="break-words rounded-lg border border-amber-300/40 bg-amber-300/10 p-3 type-small text-amber-200">{e.warning}</p>}

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Fact label="Format">{shapeOf(e)}</Fact>
        {languageOf(e) && <Fact label="Language">{languageName(languageOf(e)!)}</Fact>}
        <Fact label="Length">{e.seconds !== null ? formatDuration(e.seconds) : "—"}</Fact>
        <Fact label="Quality">{QUALITY[e.quality] ?? e.quality}</Fact>
        <Fact label="Size">{e.bytes !== null ? formatBytes(e.bytes) : "—"}</Fact>
      </dl>

      {siblings.length > 0 && (
        <p className="type-small text-muted-foreground">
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
      {earlier.length > 0 && (
        <details>
          <summary className="cursor-pointer select-none type-small text-muted-foreground hover:text-foreground">Other exports of this video ({earlier.length})</summary>
          <Rows aria-label="Other exports of this video">
            {earlier.map((o) => (
              <Row key={o.id} title={`${when(o) || exportName(o)} · ${QUALITY[o.quality] ?? o.quality}`} href={exportsHref(o.id, keep)} status={<span className="type-small text-muted-foreground">{STATE_WORD[o.state]}</span>} />
            ))}
          </Rows>
        </details>
      )}
      <MadeBy madeBy={e.madeBy} missing />

      {/* What made it, for whoever traces a render back: folded, the panel leads with the film. */}
      {!simple && (
      <details>
        <summary className="cursor-pointer select-none type-small text-muted-foreground hover:text-foreground">Details</summary>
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
          <Button asChild>
            <a href={compositionHref}><ExternalLink className="size-3.5" /> Open {work[0]}</a>
          </Button>
        )}
        {!simple && (
          <Button look="bare" onClick={() => void copy()} title={api_}>
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy API address"}
          </Button>
        )}
        {e.state === "done" && e.render && (
          sure ? (
            <span className="ml-auto flex items-center gap-1">
              <Button className="text-destructive" disabled={remove.isPending} onClick={() => remove.mutate(e)}>
                <Trash2 className="size-3.5" /> Delete the mp4 and its record
              </Button>
              <Button look="bare" onClick={() => setSure(false)}>Keep</Button>
            </span>
          ) : (
            <Button look="bare" className="ml-auto" onClick={() => setSure(true)}>
              <Trash2 className="size-3.5" /> Delete
            </Button>
          )
        )}
      </div>
      {error && <p role="alert" className="type-small text-destructive">{error}</p>}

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
          <h3 className="type-small">Made from</h3>
          <span className="type-small">{scenes === 1 ? "1 scene" : `${scenes} scenes`}</span>
          {e.asRendered === false && <span className="type-small text-destructive">edited since</span>}
        </summary>
        <p className="mt-2 type-small leading-snug text-muted-foreground">{provenance(e)}</p>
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
      <p className="flex flex-wrap items-baseline gap-x-2 type-small">
        <span>{shot.slot}</span>
        <span className="text-muted-foreground">
          {clock(shot.start)} – {clock(shot.start + shot.seconds)}
        </span>
      </p>
      {own && <Lineage producer={shot.producer} shot={shot.shot} lineage={own} recipe />}
      {footage.map((f) => (
        <Footage key={f.ref} f={f} />
      ))}
      {!own && footage.length === 0 && <p className="type-small text-muted-foreground">No footage of the producer's: an authored scene.</p>}
    </li>
  );
}

function Footage({ f }: { f: ExportFootage }) {
  return (
    <div className="space-y-0.5 border-l-2 pl-2">
      <p className="type-small">
        {f.lineage?.recipeLabel ?? "No film"} <span className="text-muted-foreground">· {f.experiment}/{f.case}{f.saved ? "" : " · case not saved"}</span>
      </p>
      {f.lineage?.found && f.playing ? <Lineage producer={f.producer} shot={f.playing} lineage={f.lineage} /> : <p className="type-small text-muted-foreground">{f.playing ? `${f.playing} isn't in the producer's shots any more.` : "Plays a copy in the composition's folder."}</p>}
      {f.outdated && <p className="type-small text-destructive">Outdated: {f.outdated}</p>}
    </div>
  );
}

/** A shot's lineage as a line and its parameters: `recipe` names the recipe when the line above doesn't. */
function Lineage({ producer, shot, lineage, recipe = false }: { producer: string; shot: string; lineage: ShotLineage; recipe?: boolean }) {
  const parameters = lineage.parameters && Object.keys(lineage.parameters).length > 0 ? lineage.parameters : null;
  return (
    <div className="space-y-0.5 type-small text-muted-foreground">
      <p>
        {recipe && lineage.recipeLabel && <span className="text-foreground">{lineage.recipeLabel} · </span>}
        <a className="text-foreground underline-offset-2 hover:underline" href={hrefTo(producer, shot)}>{shot}</a>
        {lineage.case && lineage.experiment && ` · ${lineage.experiment}/${lineage.case}`}
        {lineage.commit && ` · ${shortSha(lineage.commit)}`}
        {lineage.filmedAt && ` · filmed ${relativeTime(lineage.filmedAt)}`}
      </p>
      {parameters && (
        <details>
          <summary className="cursor-pointer select-none">Parameters ({Object.keys(parameters).length})</summary>
          <pre className="mt-1 max-h-48 overflow-auto rounded-md bg-muted/50 p-2 type-small leading-snug">{JSON.stringify(parameters, null, 2)}</pre>
        </details>
      )}
    </div>
  );
}
