import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Clapperboard, ExternalLink, Film, History, Play, X } from "lucide-react";
import { type Export, type LibraryFolder, type ProducerSummary, type ProjectKind, type ProjectPick, type ProjectsAnswer, type ProjectSummary, type ProjectWorkflow, type ShotSummary, type SourceCuts, type ValueKind, type Workflow, type WorkflowValue, type WorkflowValues, withPreset } from "@homestudio/contract/api";
import { cutRecordingsOf, laneSpans, runCutCounts } from "@/components/cuts/board";
export { emptyLine } from "@/lib/projects";
import { emptyLine, kindsOffered } from "@/lib/projects";
import { useConfiguration } from "@/lib/configuration";
import { useOwnerTools } from "@/lib/owner-tools";
import { projectKindOf, projectTabs, Slot, type ProjectNext, type ProjectState } from "@/lib/extensions";
import { AgentReason } from "@/components/AgentReason";
import { MadeBy } from "@/components/MadeBy";
import { ExportActions } from "@/components/ExportActions";
import { FolderPicker } from "@/components/FolderPicker";
import { RunsList } from "@/components/RunsList";
import { Button, Field, Notice, Page, Row, Rows, Status, Tabs } from "@/components/parts";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { postsToYouTube, workflowGroups } from "@/components/workflows/graph";
import { useWorkflowForm } from "@/components/workflows/form";
import { RunSheet } from "@/components/workflows/RunDialog";
import { useShows } from "@/components/workflows/shows";
import { landingHref, newestFirst } from "@/components/workflows/runs";
import { api, explain, retryReach } from "@/lib/api";
import { cutNameOf, shapeOf, STATE_WORD, uploadsOf } from "@/lib/exports";
import { formatDuration, relativeTime } from "@/lib/format";
import { broughtWords, prepWords, recordingInputs } from "@/lib/library";
import { exportsHref, libraryHref, parseHash, projectExportsHref, projectHref, projectTabOf, projectWorkflowsHref, useRoute, workflowsHref } from "@/lib/route";
import { cn } from "@/lib/utils";

const ProjectCutsBoard = lazy(() => import("@/views/CutsView").then((m) => ({ default: m.ProjectCutsBoard })));

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** The Footage tab's count: its folders' files and its picks. */
export const footageCount = (p: Pick<ProjectSummary, "folders" | "picks">): number => p.folders.reduce((sum, f) => sum + f.recordings, 0) + p.picks.length;

/** A pick as a row names it: a recording's `<folder>/<file>`, a shot's `<producer>/<id>`. */
export const pickName = (k: ProjectPick): string => (k.kind === "recording" ? k.recording : `${k.producer}/${k.shot}`);

/** What Add from Library offers: the recordings and shots not in the project yet (a recording of a folder it holds is in it). */
export function notYetIn(p: Pick<ProjectSummary, "folders" | "picks">, folders: readonly Pick<LibraryFolder, "name" | "recordings">[], shots: readonly Pick<ShotSummary, "producer" | "id">[]): ProjectPick[] {
  const held = new Set(p.picks.map(pickName));
  const whole = new Set(p.folders.map((f) => f.name));
  return [
    ...folders.filter((f) => !whole.has(f.name)).flatMap((f) => f.recordings.map((r): ProjectPick => ({ kind: "recording", recording: r.path }))),
    ...shots.map((s): ProjectPick => ({ kind: "shot", producer: s.producer, shot: s.id })),
  ].filter((k) => !held.has(pickName(k)));
}

export type { ProjectNext, ProjectState };

/** What follows exporting: Upload when nothing is posted yet (one clip opens on its own row), else open the exports. */
function afterExport(s: ProjectState, name: string): ProjectNext {
  const clips = s.uploads?.length ?? s.exports;
  if (s.posted === 0 && clips > 0) return { key: "post", word: `Upload ${n(clips, "clip")}`, href: projectExportsHref(name, clips === 1 ? s.uploads?.[0] : null) };
  return { key: "done", word: `Open ${n(s.exports, "export")}`, href: projectHref(name, "exports") };
}

/**
 * The project's next step, worked out from its kind and what it holds. A show (and a blank project): clips waiting or kept come first,
 * whatever its footage says (its clips may be cut from footage no longer in it); then add videos, or find clips in the ones it has.
 * A trailer starts from its composition, then the same end; a kind a plug-in brings says its own (lib/extensions.ts).
 */
export function projectNext(s: ProjectState, name: string, kind: ProjectKind = "show"): ProjectNext {
  const review = (): ProjectNext | null => {
    if (s.proposed > 0) return { key: "review", word: `Review ${n(s.proposed, "clip")}`, href: projectHref(name, "cuts") };
    if (s.approved > 0) return { key: "export", word: `Export ${n(s.approved, "clip")}`, href: projectHref(name, "cuts") };
    if (s.exports > 0) return afterExport(s, name);
    return null;
  };
  const own = projectKindOf(kind)?.next;
  if (own) return own(s, name, review);
  if (kind === "trailer") {
    if (!s.compositions) return { key: "build", word: "Make the first cut", href: projectHref(name) };
    return review() ?? { key: "build", word: "Edit the timeline", href: projectHref(name) };
  }
  const footage = projectHref(name, "footage");
  return review() ?? (s.recordings === 0 ? { key: "footage", word: "Add videos", href: footage } : { key: "find", word: "Find clips", href: footage });
}

/** Resolves the project's chosen workflow (`ProjectSummary.workflow`) from `workflows`, falling back to `id === "find-moments"` with its default preset. */
export function projectWorkflowOf(
  workflows: readonly Workflow[] | undefined,
  chosen?: ProjectWorkflow,
): { workflow: Workflow | undefined; preset?: string } {
  if (!workflows) return { workflow: undefined };
  if (chosen?.id) {
    const match = workflows.find((w) => w.id === chosen.id);
    if (match) return { workflow: match, preset: chosen.preset ?? match.defaultPreset };
  }
  const fallback = workflows.find((w) => w.id === "find-moments");
  return { workflow: fallback, preset: fallback?.defaultPreset };
}

/** Pre-fills every recording input of a workflow with all recording paths in the project using `recordingInputs`. */
export function projectRecordingInputs(inputs: Record<string, ValueKind> | undefined, paths: readonly string[]): WorkflowValues | undefined {
  if (paths.length === 0) return undefined;
  const merged: Record<string, WorkflowValue[]> = {};
  for (const path of paths) {
    for (const [key, value] of Object.entries(recordingInputs(inputs, path))) {
      const vals = Array.isArray(value) ? value : [value];
      (merged[key] ??= []).push(...vals);
    }
  }
  if (Object.keys(merged).length === 0) return undefined;
  return Object.fromEntries(Object.entries(merged).map(([key, vals]) => [key, vals.length === 1 ? vals[0]! : vals]));
}

/**
 * A project's page (projects-hold-the-work 483): its name, the one button that is its next step, a menu with the rest (its runs, its
 * workflow, its kind) and its tabs, kept in `?tab=`. `children` is the Compositions tab's body, the Compositions page's grid.
 */
export function ProjectView({ name, producers, compositions, children }: { name: string; producers: ProducerSummary[]; compositions: number | null; children: ReactNode }) {
  const { params } = useRoute();
  const tab = projectTabOf(params);
  const queryClient = useQueryClient();
  const [running, setRunning] = useState(false);
  const [addingVideos, setAddingVideos] = useState(false);
  const [brought, setBrought] = useState<string | null>(null);
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects, retry: retryReach });
  const stored = projects.data?.projects.find((x) => x.name === name);
  const kinds = kindsOffered(useConfiguration().kinds, stored?.kind);
  const p = stored ?? { name, compositions: [] as string[], folders: [], picks: [] };
  const library = useQuery({ queryKey: ["library"], queryFn: () => api.library(), retry: retryReach });
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach });
  // The same query RunsList makes, so the count and the tab share it.
  const runs = useQuery({ queryKey: ["workflow-runs", { project: name }], queryFn: () => api.workflowRuns({ project: name }), retry: retryReach });
  const latestRunId = newestFirst(runs.data ?? [])[0]?.id ?? null;
  // The newest run's sources, and those of the run a link here names (`?run=`), which may be older.
  const linkedRun = params.get("run");
  const runCuts = useQueries({ queries: [...new Set([linkedRun, latestRunId])].flatMap((id) => (id ? [{ queryKey: ["cuts", "run", id], queryFn: () => api.runCuts(id), retry: retryReach }] : [])) });
  const runBoards = runCuts.flatMap((q) => q.data?.sources ?? []);
  const summaries = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  // ponytail: the newest 500 renders of the whole store, held to the project's compositions here; an older render falls off.
  const exports = useQuery({ queryKey: ["exports", "recent"], queryFn: () => api.exports({ limit: "500" }), retry: retryReach });
  const mine = (exports.data?.exports ?? []).filter((e) => p.compositions.includes(e.composition));
  const folderNames = new Set(p.folders.map((f) => f.name));
  const pickedPaths = new Set(p.picks.flatMap((k) => (k.kind === "recording" ? [k.recording] : [])));
  const projectRecordings = (library.data?.folders ?? [])
    .flatMap((f) => (folderNames.has(f.name) ? f.recordings : f.recordings.filter((r) => pickedPaths.has(r.path))))
    .filter((r) => r.kind !== "image" && !r.missing);
  const prepStates = projectRecordings.map((r) => prepWords(r).text);
  const preparing = prepStates.filter((w) => w === "Getting ready").length;
  const unprepared = prepStates.filter((w) => w === "Needs a refresh").length;
  const recordingsCount = library.data ? projectRecordings.length : p.folders.reduce((s, f) => s + f.recordings, 0) + p.picks.filter((k) => k.kind === "recording" && !k.missing).length;
  // The cuts of every composition and of every recording one was cut from (the engine's list per source), plus any run sources not among them.
  const ownSources = [...new Set([...p.compositions, ...cutRecordingsOf(summaries.data ?? [], name)])];
  const cutLists = useQueries({ queries: ownSources.map((s) => ({ queryKey: ["cuts", s], queryFn: () => api.cuts(s), retry: retryReach, staleTime: 30_000 })) });
  const bySource = new Map<string, SourceCuts>();
  for (const b of [...cutLists.flatMap((q) => q.data ?? []), ...runBoards]) if (!bySource.has(b.source)) bySource.set(b.source, b);
  const projectBoards = [...bySource.values()];
  const clipSourceNames = [...new Set([...ownSources, ...runBoards.map((b) => b.source)])];
  // The board picks its first clip once, so it waits until every source is known: one read late would lose the clip a link names.
  const clipSourcesKnown = !projects.isPending && !summaries.isPending && !runs.isPending && runCuts.every((q) => !q.isPending);
  const boardCounts = runCutCounts({ sources: projectBoards });
  const cutsTotal = projectBoards.reduce((s, b) => s + laneSpans(b.ranges, b.cuts).length, 0);
  const cutsLoaded = projects.data && !summaries.isPending ? cutLists.every((q) => !q.isPending) : false;
  const doneExports = mine.filter((e) => e.state === "done").length || mine.length;
  // An empty answer counts as none, so the button waits for every list its step is worked out from: never a wrong step first.
  const settled = !!projects.data && !library.isPending && !!cutsLoaded && !runs.isPending && runCuts.every((q) => !q.isPending) && !exports.isPending;
  const kind: ProjectKind = stored?.kind ?? "blank";
  // The shots its producers have filmed, and which have no clip: fetched only for a kind whose next step reads them.
  const kindDef = projectKindOf(kind);
  const readsShots = !!kindDef?.readsShots;
  const filmProducers = stored?.producers ?? [];
  const shotLists = useQueries({ queries: filmProducers.map((id) => ({ queryKey: ["shots", id], queryFn: () => api.shots(id), retry: retryReach, staleTime: 30_000, enabled: readsShots })) });
  const shotsLoaded = readsShots && filmProducers.length > 0 && shotLists.every((q) => q.data);
  const allShots = shotLists.flatMap((q) => q.data?.shots ?? []);
  // Posted: the compositions with a send in their delivery; asked only once something is exported.
  const doneNames = [...new Set(mine.filter((e) => e.state === "done").map((e) => e.composition))];
  const deliveries = useQueries({ queries: doneNames.map((c) => ({ queryKey: ["delivery", c], queryFn: () => api.delivery(c), retry: retryReach, staleTime: 30_000 })) });
  const posted = doneNames.length && deliveries.every((q) => q.data) ? deliveries.filter((q) => q.data!.sent.length > 0).length : null;
  const known = settled && deliveries.every((q) => !q.isPending) && (!readsShots || shotLists.every((q) => !q.isPending));
  const next = projectNext(
    {
      recordings: recordingsCount,
      preparing,
      unprepared,
      proposed: boardCounts.proposed,
      approved: boardCounts.approved,
      exports: doneExports,
      runId: latestRunId,
      shots: readsShots ? (filmProducers.length === 0 ? 0 : shotsLoaded ? allShots.length : null) : undefined,
      unfilmed: allShots.filter((x) => x.media === "none").length,
      producer: filmProducers[0] ?? producers[0]?.id ?? null,
      compositions: p.compositions.length,
      posted,
      uploads: uploadsOf(mine).map((e) => e.id),
    },
    name,
    kind,
  );
  const { simple } = useOwnerTools();
  const groups = useMemo(() => workflowGroups((workflows.data ?? []).filter((w) => !simple || !postsToYouTube(w))), [workflows.data, simple]);
  const shows = useShows();
  const { workflow: activeWorkflow, preset: activePreset } = projectWorkflowOf(workflows.data, stored?.workflow);
  const effectiveWorkflow = activeWorkflow ? (withPreset(activeWorkflow, activePreset) ?? activeWorkflow) : undefined;
  // Why no AI agent can answer this run (755): the engine says it, by the rule its run endpoint refuses with.
  const agentReason = useWorkflowForm(activeWorkflow, activePreset).data?.agent ?? null;
  const runDisabled = !activeWorkflow || !!agentReason;
  const recordingPaths = library.data ? projectRecordings.map((r) => r.path) : p.picks.flatMap((k) => (k.kind === "recording" && !k.missing ? [k.recording] : []));
  const prefilledInput = effectiveWorkflow ? projectRecordingInputs(effectiveWorkflow.inputs, recordingPaths) : undefined;
  const edit = useMutation({
    mutationFn: (change: { workflow: ProjectWorkflow } | { kind: ProjectKind }) => api.editProject(name, change),
    onSuccess: (updated) => {
      queryClient.setQueryData<ProjectsAnswer>(["projects"], (old) => (old ? { projects: old.projects.map((x) => (x.name === name ? updated : x)) } : old));
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
  });
  const go = (to: string) => void (window.location.hash = to);
  const filmers = producers.filter((x) => filmProducers.includes(x.id));
  const Actions = kindDef?.Actions;
  const ownTabs = projectTabs().filter((t) => t.shown(filmers) || tab === t.id);
  const tabs = [
    { id: "footage", label: "Footage", count: projects.data && footageCount(p) },
    { id: "cuts", label: "Clips", count: cutsLoaded ? cutsTotal : undefined },
    { id: "compositions", label: simple ? "Shows" : "Compositions", count: compositions ?? undefined },
    { id: "exports", label: "Exports", count: exports.data && mine.length },
    ...ownTabs.map(({ id, label }) => ({ id, label })),
    // Runs are opened from the menu; their tab stands only while they are open, so the page still says where you are.
    ...(tab === "runs" ? [{ id: "runs", label: "Runs", count: runs.data?.length }] : []),
  ];
  const finds = next.key === "find";
  const findWord = activeWorkflow?.name ?? "Find clips";
  // On the tab a step leads to, that tab's own buttons are the step: a link to where you are would do nothing.
  const here = !finds && next.key !== "footage" && projectTabOf(parseHash(next.href).params) === tab;
  const waiting = preparing || unprepared;
  return (
    <Page
      title={name}
      action={
        <>
          {known && waiting > 0 && <Status is="quiet">{`Getting ${n(waiting, "recording")} ready`}</Status>}
          {known && (finds || Actions) && agentReason && <AgentReason reason={agentReason} />}
          {Actions ? (
            <Actions project={name} producer={producers.find((x) => x.id === (filmProducers[0] ?? producers[0]?.id)) ?? null} next={next} compositions={p.compositions} />
          ) : !known || here ? null : finds ? (
            <Button look="main" disabled={runDisabled} title={agentReason ?? undefined} onClick={() => setRunning(true)}>
              {findWord}
            </Button>
          ) : next.key === "footage" ? (
            <Button look="main" onClick={() => setAddingVideos(true)}>
              {next.word}
            </Button>
          ) : (
            <Button look="main" asChild>
              <a href={next.href}>{next.word}</a>
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button>
                More <ChevronDown aria-hidden className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-[70vh] w-64 overflow-y-auto">
              {(!finds || Actions) && (
                <DropdownMenuItem disabled={runDisabled} onSelect={() => setRunning(true)}>
                  <Play className="size-3.5" />
                  <span>
                    {findWord}
                    {agentReason && <span className="block type-small">{agentReason}</span>}
                  </span>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem asChild>
                <a href={projectHref(name, "runs")}>
                  <History className="size-3.5" /> Runs {!!runs.data?.length && <span className="ml-auto text-muted-foreground">{runs.data.length}</span>}
                </a>
              </DropdownMenuItem>
              {!simple && (
                <>
                  <DropdownMenuItem asChild>
                    <a href={activeWorkflow ? `${workflowsHref(activeWorkflow.id)}?project=${encodeURIComponent(name)}` : projectWorkflowsHref(name)}>
                      <ExternalLink className="size-3.5" /> Open the workflow viewer
                    </a>
                  </DropdownMenuItem>
                  {kinds.length > 1 && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel>What this project is</DropdownMenuLabel>
                      <DropdownMenuRadioGroup value={kind} onValueChange={(k) => edit.mutate({ kind: k as ProjectKind })}>
                        {kinds.map((k) => (
                          <DropdownMenuRadioItem key={k.id} value={k.id} disabled={!stored || edit.isPending}>
                            {k.label}
                            {stored?.kindGuessed && stored.kind === k.id ? " (guessed)" : ""}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </>
                  )}
                  {groups.map((g) => (
                    <DropdownMenuGroup key={g.key}>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel>Workflow: {g.title}</DropdownMenuLabel>
                      {g.list.map((w) => (
                        <DropdownMenuItem key={w.id} disabled={edit.isPending} onSelect={() => edit.mutate({ workflow: { id: w.id, ...(w.defaultPreset ? { preset: w.defaultPreset } : {}) } })}>
                          <Check className={cn("size-3.5", activeWorkflow?.id === w.id ? "opacity-100" : "opacity-0")} />
                          <span className="truncate">{w.name}</span>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuGroup>
                  ))}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
    >
      {edit.isError && <p role="alert" className="mb-4 text-destructive">{explain(edit.error).detail}</p>}
      {projects.isError && (
        <Notice error title="This project couldn't be read." action={<Button onClick={() => void projects.refetch()}>Try again</Button>}>
          {explain(projects.error).detail}
        </Notice>
      )}
      {running && activeWorkflow && (
        <RunSheet
          workflow={activeWorkflow}
          project={name}
          startOn={activePreset}
          input={prefilledInput}
          open
          onOpenChange={(open) => !open && setRunning(false)}
          onRun={(run) => {
            setRunning(false);
            void queryClient.invalidateQueries({ queryKey: ["workflow-runs"] });
            go(landingHref(activeWorkflow.id, run, shows));
          }}
        />
      )}
      {addingVideos && (
        <AddVideos
          project={name}
          onClose={() => setAddingVideos(false)}
          onBrought={(said) => {
            setBrought(said);
            setAddingVideos(false);
            if (tab !== "footage") go(projectHref(name, "footage"));
          }}
        />
      )}
      <Tabs aria-label="Project" items={tabs} value={tab} onChange={(id) => go(projectHref(name, id))}>
        {tab === "compositions" && children}
        {/* While the page's own button is Add videos, the tab doesn't say it a second time. */}
        {tab === "footage" && <Footage p={p} producers={producers} filmers={filmers} brought={brought} onAddVideos={!known || (next.key === "footage" && !Actions) ? null : () => setAddingVideos(true)} />}
        {ownTabs.map((t) => tab === t.id && <t.View key={t.id} producers={filmers} loading={!projects.data} />)}
        {tab === "runs" && <RunsList project={name} />}
        {tab === "exports" && <Exports list={mine} error={exports.error} onRetry={() => void exports.refetch()} name={name} open={params.get("export")} />}
        {tab === "cuts" && !clipSourcesKnown && <p className="text-muted-foreground">Reading the clips…</p>}
        {tab === "cuts" && clipSourcesKnown && (
          <Suspense fallback={<p className="text-muted-foreground">Reading the clips…</p>}>
            <ProjectCutsBoard project={name} sources={clipSourceNames} />
          </Suspense>
        )}
      </Tabs>
    </Page>
  );
}

/** Add videos: a folder on this computer, brought into the project where it stands. `onBrought` is told what came in. */
function AddVideos({ project, onBrought, onClose }: { project: string; onBrought: (said: string) => void; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [folderPath, setFolderPath] = useState("");
  const [browsePath, setBrowsePath] = useState("");
  const importFolder = useMutation({
    mutationFn: async (path: string) => {
      const existing = await api.library();
      const base = (path.split(/[\\/]/).filter(Boolean).pop() ?? "videos").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "videos";
      const names = new Set(existing.folders.map((f) => f.name));
      let folder = base.slice(0, 90);
      for (let i = 2; names.has(folder); i++) folder = `${base.slice(0, 90)}-${i}`;
      const brought = await api.bringFolder({ path, folder });
      if (!brought.added.length && !brought.duplicates.length) throw new Error(brought.refused.map((r) => `${r.file}: ${r.why}`).join("; ") || "No videos were found in this folder.");
      await api.setFolderProject(brought.folder, project);
      return brought;
    },
    onSuccess: (brought) => {
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      void queryClient.invalidateQueries({ queryKey: ["library"] });
      onBrought(`${broughtWords(brought)} ${brought.refused.map((r) => `${r.file}: ${r.why}`).join("; ")}`);
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && !importFolder.isPending && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader><DialogTitle>Add videos</DialogTitle></DialogHeader>
        <p>Choose the folder containing your videos. The files stay where they are.</p>
        <form onSubmit={(e) => { e.preventDefault(); setBrowsePath(folderPath.trim()); }} className="flex items-end gap-2">
          <Field label="Folder path" value={folderPath} onChange={(e) => setFolderPath(e.target.value)} placeholder="Paste a folder path" />
          <Button type="submit">Go</Button>
        </form>
        <FolderPicker key={browsePath} from={browsePath} onChoose={(path) => { if (!importFolder.isPending) importFolder.mutate(path); }} />
        {importFolder.isPending && <p role="status">Adding videos…</p>}
        {importFolder.isError && <p role="alert" className="text-destructive">{explain(importFolder.error).detail}</p>}
      </DialogContent>
    </Dialog>
  );
}

function Footage({ p, producers, filmers, brought, onAddVideos }: { p: Pick<ProjectSummary, "name" | "folders" | "picks">; producers: ProducerSummary[]; filmers: ProducerSummary[]; /** What Add videos just brought in. */ brought: string | null; /** Null while the page's main button is Add videos. */ onAddVideos: (() => void) | null }) {
  const queryClient = useQueryClient();
  const { simple } = useOwnerTools();
  const [adding, setAdding] = useState(false);
  const change = useMutation({
    mutationFn: (c: { add?: ProjectPick[]; remove?: ProjectPick[] }) => api.projectPicks(p.name!, c),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["projects"] }),
  });
  return (
    <section aria-label="Footage" className="space-y-4">
      {(onAddVideos || !simple) && (
        <div className="flex flex-wrap gap-2">
          {onAddVideos && <Button onClick={onAddVideos}>Add videos</Button>}
          {!simple && <Button onClick={() => setAdding(true)}>Add from Library</Button>}
        </div>
      )}
      {brought && <p role="status">{brought}</p>}
      {change.isError && <p role="alert" className="text-destructive">{explain(change.error).detail}</p>}
      {p.folders.length + p.picks.length === 0 ? (
        <p className="text-muted-foreground">{emptyLine("footage", p.name ?? "", simple)}</p>
      ) : (
        <Rows aria-label="Footage">
          {p.folders.map((f) => (
            <Row key={`folder:${f.name}`} title={f.name} href={libraryHref({ source: `folder:${f.name}` })} status={<Status is="quiet">{`Folder, ${n(f.recordings, "file")}`}</Status>} />
          ))}
          {p.picks.map((k) => (
            <Row
              key={pickName(k)}
              title={pickName(k)}
              status={k.missing ? <Status is="failed">Missing</Status> : undefined}
              actions={
                <>
                  {!simple && <MadeBy madeBy={k.madeBy} verb="Picked" />}
                  <Button look="bare" aria-label={`Remove ${pickName(k)}`} disabled={change.isPending} onClick={() => change.mutate({ remove: [k.kind === "recording" ? { kind: "recording", recording: k.recording } : { kind: "shot", producer: k.producer, shot: k.shot }] })}>
                    <X aria-hidden className="size-3.5" /> Remove
                  </Button>
                </>
              }
            />
          ))}
        </Rows>
      )}
      {filmers.length > 0 && <Slot name="project.footage" props={{ producers: filmers }} />}
      {adding && <AddFromLibrary p={p} producers={producers} onAdd={(add) => change.mutate({ add }, { onSuccess: () => setAdding(false) })} pending={change.isPending} onClose={() => setAdding(false)} />}
    </section>
  );
}

/** A picker over the Library's recordings and shots not in the project yet; Add puts the chosen ones in. */
function AddFromLibrary({ p, producers, onAdd, pending, onClose }: { p: Pick<ProjectSummary, "folders" | "picks">; producers: ProducerSummary[]; onAdd: (add: ProjectPick[]) => void; pending: boolean; onClose: () => void }) {
  const library = useQuery({ queryKey: ["library"], queryFn: () => api.library(), retry: retryReach });
  const shots = useQueries({ queries: producers.map((pr) => ({ queryKey: ["shots", pr.id], queryFn: () => api.shots(pr.id), retry: retryReach, staleTime: 30_000 })) });
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const offered = notYetIn(p, library.data?.folders ?? [], shots.flatMap((s) => s.data?.shots ?? []));
  const needle = q.trim().toLowerCase();
  const shown = needle ? offered.filter((k) => pickName(k).toLowerCase().includes(needle)) : offered;
  const toggle = (key: string) => setChosen((c) => (c.includes(key) ? c.filter((x) => x !== key) : [...c, key]));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add from Library</DialogTitle>
        </DialogHeader>
        <Field label="Find by name" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <ul className="max-h-[50vh] space-y-0.5 overflow-y-auto type-body">
          {library.isPending && <li className="text-muted-foreground">Loading…</li>}
          {!library.isPending && shown.length === 0 && (
            <li className="text-muted-foreground">
              {needle ? (
                "Nothing here is called that."
              ) : (library.data?.folders.length ?? 0) === 0 ? (
                <>
                  The Library is empty: <a href={libraryHref()} className="underline">add a folder in the Library</a> first.
                </>
              ) : (
                "Everything in the Library is in it."
              )}
            </li>
          )}
          {shown.map((k) => {
            const key = pickName(k);
            return (
              <li key={`${k.kind}:${key}`}>
                <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted">
                  <input type="checkbox" checked={chosen.includes(`${k.kind}:${key}`)} onChange={() => toggle(`${k.kind}:${key}`)} />
                  {k.kind === "recording" ? <Film className="size-3.5 text-muted-foreground" /> : <Clapperboard className="size-3.5 text-muted-foreground" />}
                  <span className="truncate">{key}</span>
                </label>
              </li>
            );
          })}
        </ul>
        <DialogFooter>
          <Button look="bare" onClick={onClose}>
            Cancel
          </Button>
          <Button look="main" disabled={chosen.length === 0 || pending} onClick={() => onAdd(offered.filter((k) => chosen.includes(`${k.kind}:${pickName(k)}`)))}>
            {pending ? "Adding…" : chosen.length ? `Add ${chosen.length}` : "Add"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Brings the row a link names into view once, as the list is drawn (the ref keeps its identity, so a refresh doesn't scroll back). */
const litIntoView = (list: HTMLElement | null) => list?.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest" });

/** How an export stands, in the shared states: `Exported 2 days ago`, `Failed`, or what it is doing. */
function ExportStatus({ e }: { e: Export }) {
  const at = e.endedAt ?? e.startedAt ?? e.enqueuedAt;
  if (e.state === "done") return <Status is="exported">{at ? `Exported ${relativeTime(at)}` : "Exported"}</Status>;
  if (e.state === "failed") return <Status is="failed" />;
  return <Status is="quiet">{STATE_WORD[e.state]}</Status>;
}

/** The project's exports, each with Save and Open YouTube upload; `open` is the one a link here names (`&export=`), lit and brought into view. */
function Exports({ list, error, onRetry, name, open }: { list: Export[]; error: unknown; onRetry: () => void; name: string; open: string | null }) {
  const sources = [...new Set(list.flatMap((e) => (e.cut ? [e.composition] : [])))];
  const cuts = useQueries({ queries: sources.map((source) => ({ queryKey: ["cuts", source], queryFn: () => api.cuts(source), retry: retryReach, staleTime: 30_000 })) });
  const names = new Map(cuts.flatMap((q, i) => (q.data?.ranges ?? []).flatMap((r): [string, string][] => [[r.id, r.name], [`${sources[i]!}:${r.id}`, r.name]])));
  if (error) return <Notice error title="The exports couldn't be read." action={<Button onClick={onRetry}>Try again</Button>}>{explain(error).detail}</Notice>;
  if (list.length === 0) return <p className="text-muted-foreground">{emptyLine("exports", name)}</p>;
  return (
    <div key={open} ref={litIntoView}>
      <Rows aria-label="Exports">
        {list.map((e) => (
          <Row
            key={e.id}
            // One clip exported at two shapes is two rows: the shape tells them apart.
            title={`${cutNameOf(e, names) ?? (e.title || e.composition)} · ${shapeOf(e).split(" · ")[0]}`}
            href={exportsHref(e.id)}
            selected={e.id === open}
            status={<ExportStatus e={e} />}
            time={e.seconds === null ? undefined : formatDuration(e.seconds)}
            actions={e.state === "done" && e.render && <ExportActions id={e.id} file={e.file} />}
          />
        ))}
      </Rows>
    </div>
  );
}
