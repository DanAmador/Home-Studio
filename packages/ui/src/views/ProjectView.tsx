import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Clapperboard, ExternalLink, Film, Folder, Play, Plus, X } from "lucide-react";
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
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { postsToYouTube, workflowGroups } from "@/components/workflows/graph";
import { useWorkflowForm } from "@/components/workflows/form";
import { RunSheet } from "@/components/workflows/RunDialog";
import { useShows } from "@/components/workflows/shows";
import { landingHref, newestFirst } from "@/components/workflows/runs";
import { api, explain, retryReach } from "@/lib/api";
import { cutNameOf, shapeOf, STATE_WORD, uploadsOf } from "@/lib/exports";
import { formatDuration, relativeTime } from "@/lib/format";
import { broughtWords, prepWords, recordingInputs } from "@/lib/library";
import { runName } from "@/lib/made-by";
import { exportsHref, libraryHref, PROJECT_TABS, projectExportsHref, projectHref, projectTabOf, projectWorkflowsHref, runHref, useRoute, workflowsHref, type BuiltInProjectTab } from "@/lib/route";
import { cn } from "@/lib/utils";

const ProjectCutsBoard = lazy(() => import("@/views/CutsView").then((m) => ({ default: m.ProjectCutsBoard })));

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** The Footage tab's count: `1 folder · 2 picked`, `0` with nothing in it. */
export function footageCount(p: Pick<ProjectSummary, "folders" | "picks">): string {
  return [...(p.folders.length ? [n(p.folders.length, "folder")] : []), ...(p.picks.length ? [`${p.picks.length} picked`] : [])].join(" · ") || "0";
}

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

const TAB_WORD: Record<BuiltInProjectTab, string> = { compositions: "Compositions", footage: "Footage", runs: "Runs", exports: "Exports", cuts: "Clips" };

export type { ProjectNext, ProjectState };

/** What follows exporting: Upload when nothing is posted yet (one clip opens on its own row), else open the exports. */
function afterExport(s: ProjectState, name: string): ProjectNext {
  const clips = s.uploads?.length ?? s.exports;
  if (s.posted === 0 && clips > 0) return { key: "post", word: `Upload ${n(clips, "clip")}`, href: projectExportsHref(name, clips === 1 ? s.uploads?.[0] : null) };
  return { key: "done", word: `Open ${n(s.exports, "export")}`, href: projectHref(name, "exports") };
}

/**
 * The project's next step, worked out from its kind and what it holds. A show (and a blank project): footage, prep, find, review, export, upload.
 * A trailer starts from its composition, then the same end; a kind a plug-in brings says its own (lib/extensions.ts).
 */
export function projectNext(s: ProjectState, name: string, kind: ProjectKind = "show"): ProjectNext {
  const review = (): ProjectNext | null => {
    if (s.proposed > 0) return { key: "review", word: `Review ${n(s.proposed, "clip")}`, href: projectHref(name, "cuts") };
    if (s.approved > 0) return { key: "export", word: `Export ${s.approved} approved`, href: projectHref(name, "cuts") };
    if (s.exports > 0) return afterExport(s, name);
    return null;
  };
  const own = projectKindOf(kind)?.next;
  if (own) return own(s, name, review);
  if (kind === "trailer") {
    if (!s.compositions) return { key: "build", word: "Make the first cut", href: projectHref(name) };
    return review() ?? { key: "build", word: "Edit the timeline", href: projectHref(name) };
  }
  if (s.recordings === 0) return { key: "footage", word: "Add footage", href: projectHref(name, "footage") };
  if (s.preparing > 0 || s.unprepared > 0) {
    const count = s.preparing || s.unprepared;
    return { key: "preparing", word: `Preparing ${n(count, "recording")}`, href: projectHref(name, "footage") };
  }
  return review() ?? { key: "find", word: "Find clips", href: projectHref(name, "footage") };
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
 * A project's page (projects-hold-the-work 483): its name, chosen workflow Run button and picker, next-step line, and tabs kept in `?tab=`: its compositions
 * (`children`, the Compositions page's grid), its footage (folders whole, and picks), the runs started in it and its exports.
 */
export function ProjectView({ name, producers, compositions, children }: { name: string; producers: ProducerSummary[]; compositions: number | null; children: ReactNode }) {
  const { params } = useRoute();
  const tab = projectTabOf(params);
  const queryClient = useQueryClient();
  const [running, setRunning] = useState(false);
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
  const first = projectRecordings[0];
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
  const pickWorkflow = useMutation({
    mutationFn: (workflow: ProjectWorkflow) => api.editProject(name, { workflow }),
    onSuccess: (updated) => {
      queryClient.setQueryData<ProjectsAnswer>(["projects"], (old) =>
        old ? { projects: old.projects.map((x) => (x.name === name ? updated : x)) } : old,
      );
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
  });
  const pickKind = useMutation({
    mutationFn: (kind: ProjectKind) => api.editProject(name, { kind }),
    onSuccess: (updated) => {
      queryClient.setQueryData<ProjectsAnswer>(["projects"], (old) => (old ? { projects: old.projects.map((x) => (x.name === name ? updated : x)) } : old));
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
  });
  const count: Record<BuiltInProjectTab, string | number | null> = {
    compositions,
    footage: projects.data ? footageCount(p) : null,
    runs: runs.data?.length ?? null,
    exports: exports.data ? mine.length : null,
    cuts: cutsLoaded ? cutsTotal : null,
  };
  const filmers = producers.filter((x) => filmProducers.includes(x.id));
  const Actions = kindDef?.Actions;
  const ownTabs = projectTabs().filter((t) => t.shown(filmers) || tab === t.id);
  return (
    <div className="mx-auto max-w-[1680px] space-y-6 px-5 pb-24 pt-6">
      <header className="flex flex-wrap items-end gap-4">
        <h1 className="font-display text-5xl leading-none tracking-tight">{name}</h1>
        {!simple && kinds.length > 1 && <select
          aria-label="What this project is"
          title={stored?.kindGuessed ? "Guessed from what is in it; pick one to keep it" : "What this project is"}
          value={stored?.kind ?? "blank"}
          disabled={!stored || pickKind.isPending}
          onChange={(e) => pickKind.mutate(e.target.value as ProjectKind)}
          className="h-8 rounded-md border bg-transparent px-2 text-sm"
        >
          {kinds.map((k) => <option key={k.id} value={k.id}>{k.label}{stored?.kindGuessed && stored.kind === k.id ? " (guessed)" : ""}</option>)}
        </select>}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {agentReason && <AgentReason reason={agentReason} />}
          <div className="flex items-center gap-1">
            {Actions ? (
              <Actions project={name} producer={producers.find((x) => x.id === (filmProducers[0] ?? producers[0]?.id)) ?? null} next={next} compositions={p.compositions} />
            ) : (
              <Button disabled={runDisabled} title={agentReason ?? undefined} onClick={() => setRunning(true)}>
                <Play className="size-4" /> {simple ? (activeWorkflow?.name ?? "Find clips") : activeWorkflow ? `Run ${activeWorkflow.name}` : "Run"}
              </Button>
            )}
            {!simple && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" aria-label="Choose workflow" disabled={!workflows.data || pickWorkflow.isPending}>
                    <ChevronDown className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="max-h-80 w-64 overflow-y-auto">
                  {Actions && activeWorkflow && (
                    <>
                      <DropdownMenuItem disabled={!!agentReason} onSelect={() => setRunning(true)}>
                        <Play className="size-3.5" /> Run {activeWorkflow.name}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                    </>
                  )}
                  {groups.map((g, gi) => (
                    <DropdownMenuGroup key={g.key}>
                      {gi > 0 && <DropdownMenuSeparator />}
                      <DropdownMenuLabel>{g.title}</DropdownMenuLabel>
                      {g.list.map((w) => (
                        <DropdownMenuItem
                          key={w.id}
                          onSelect={() => pickWorkflow.mutate({ id: w.id, ...(w.defaultPreset ? { preset: w.defaultPreset } : {}) })}
                        >
                          <Check className={cn("size-3.5", activeWorkflow?.id === w.id ? "opacity-100" : "opacity-0")} />
                          <span className="truncate">{w.name}</span>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuGroup>
                  ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <a href={activeWorkflow ? `${workflowsHref(activeWorkflow.id)}?project=${encodeURIComponent(name)}` : projectWorkflowsHref(name)}>
                      <ExternalLink className="size-3.5" /> Open the workflow viewer
                    </a>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      </header>
      {pickWorkflow.isError && <p role="alert" className="text-xs text-destructive">{explain(pickWorkflow.error).detail}</p>}
      <div className="flex items-baseline gap-2.5 rounded-xl border bg-card/50 px-4 py-2.5 text-sm">
        <span className="tc text-xs uppercase tracking-wider text-muted-foreground">Next</span>
        <a
          href={next.href}
          onClick={(e) => {
            if (next.key === "find" && first && activeWorkflow && !agentReason) {
              e.preventDefault();
              setRunning(true);
            }
          }}
          className={cn(
            "font-medium underline-offset-4 hover:underline",
            // Every step to take is the accent; waiting (preparing), done and the first one (footage) are not.
            !["footage", "preparing", "done"].includes(next.key) && "text-primary",
            next.key === "preparing" && "text-sky-300/90",
            next.key === "done" && "text-ok",
          )}
        >
          {next.word}
        </a>
      </div>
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
            window.location.hash = landingHref(activeWorkflow.id, run, shows);
          }}
        />
      )}
      <nav aria-label="Project" className="flex flex-wrap gap-1.5">
        {PROJECT_TABS.filter((t) => t !== "cuts" || tab === "cuts" || !cutsLoaded || cutsTotal > 0).map((t) => (
          <a key={t} href={projectHref(name, t)} aria-current={tab === t ? "page" : undefined} className={cn("rounded-full border px-3 py-1 text-xs", tab === t ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
            {simple && t === "compositions" ? "Shows" : TAB_WORD[t]}
            {count[t] !== null && <span className="tc ml-1.5 opacity-80">{count[t]}</span>}
          </a>
        ))}
        {ownTabs.map((t) => (
          <a key={t.id} href={projectHref(name, t.id)} aria-current={tab === t.id ? "page" : undefined} className={cn("rounded-full border px-3 py-1 text-xs", tab === t.id ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
            {t.label}
          </a>
        ))}
      </nav>
      {projects.isError && <p className="text-sm text-destructive">{explain(projects.error).detail}</p>}
      {tab === "compositions" && children}
      {tab === "footage" && <Footage p={p} producers={producers} filmers={filmers} />}
      {ownTabs.map((t) => tab === t.id && <t.View key={t.id} producers={filmers} loading={!projects.data} />)}
      {tab === "runs" && <RunsList project={name} />}
      {tab === "exports" && <Exports list={mine} error={exports.error} name={name} open={params.get("export")} />}
      {tab === "cuts" && !clipSourcesKnown && <p className="text-sm text-muted-foreground">Reading the clips…</p>}
      {tab === "cuts" && clipSourcesKnown && (
        <Suspense fallback={<p className="text-sm text-muted-foreground">Reading the clips…</p>}>
          <ProjectCutsBoard project={name} sources={clipSourceNames} />
        </Suspense>
      )}
    </div>
  );
}

function Footage({ p, producers, filmers }: { p: Pick<ProjectSummary, "name" | "folders" | "picks">; producers: ProducerSummary[]; filmers: ProducerSummary[] }) {
  const queryClient = useQueryClient();
  const { simple } = useOwnerTools();
  const [adding, setAdding] = useState(false);
  const [addingVideos, setAddingVideos] = useState(false);
  const [folderPath, setFolderPath] = useState("");
  const [browsePath, setBrowsePath] = useState("");
  const [importResult, setImportResult] = useState<string | null>(null);
  const importFolder = useMutation({
    mutationFn: async (path: string) => {
      const existing = await api.library();
      const base = (path.split(/[\\/]/).filter(Boolean).pop() ?? "videos").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "videos";
      const names = new Set(existing.folders.map((f) => f.name));
      let folder = base.slice(0, 90);
      for (let i = 2; names.has(folder); i++) folder = `${base.slice(0, 90)}-${i}`;
      const brought = await api.bringFolder({ path, folder });
      if (!brought.added.length && !brought.duplicates.length) throw new Error(brought.refused.map((r) => `${r.file}: ${r.why}`).join("; ") || "No videos were found in this folder.");
      await api.setFolderProject(brought.folder, p.name);
      return brought;
    },
    onSuccess: (brought) => {
      setImportResult(`${broughtWords(brought)} ${brought.refused.map((r) => `${r.file}: ${r.why}`).join("; ")}`);
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      void queryClient.invalidateQueries({ queryKey: ["library"] });
      setAddingVideos(false);
    },
  });
  const change = useMutation({
    mutationFn: (c: { add?: ProjectPick[]; remove?: ProjectPick[] }) => api.projectPicks(p.name!, c),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["projects"] }),
  });
  return (
    <section aria-label="Footage" className="space-y-3">
      <Button onClick={() => setAddingVideos(true)}><Plus className="size-4" /> Add videos</Button>{" "}
      {!simple && <Button variant="outline" onClick={() => setAdding(true)}>
        <Plus className="size-4" /> Add from Library
      </Button>}
      {importResult && <p role="status" className="text-sm">{importResult}</p>}
      {change.isError && <p className="text-sm text-destructive">{explain(change.error).detail}</p>}
      {p.folders.length + p.picks.length === 0 && <p className="text-sm text-muted-foreground">{emptyLine("footage", p.name ?? "", simple)}</p>}
      {p.folders.length + p.picks.length > 0 && (
        <ul className="divide-y rounded-xl border bg-card/50">
          {p.folders.map((f) => (
            <li key={`folder:${f.name}`} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              <Folder className="size-4 text-muted-foreground" />
              <a href={libraryHref({ source: `folder:${f.name}` })} className="font-medium hover:text-primary">
                {f.name}
              </a>
              <span className="tc text-[12px] text-muted-foreground">whole folder · {n(f.recordings, "file")}</span>
            </li>
          ))}
          {p.picks.map((k) => (
            <li key={pickName(k)} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              {k.kind === "recording" ? <Film className="size-4 text-muted-foreground" /> : <Clapperboard className="size-4 text-muted-foreground" />}
              <span className="tc min-w-0 truncate">{pickName(k)}</span>
              {k.missing && <span className="tc text-[12px] text-destructive">missing</span>}
              <MadeBy madeBy={k.madeBy} verb="Picked" className="ml-auto" />
              <Button size="sm" variant="ghost" aria-label={`Remove ${pickName(k)}`} disabled={change.isPending} onClick={() => change.mutate({ remove: [k.kind === "recording" ? { kind: "recording", recording: k.recording } : { kind: "shot", producer: k.producer, shot: k.shot }] })}>
                <X className="size-3.5" /> Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {filmers.length > 0 && <Slot name="project.footage" props={{ producers: filmers }} />}
      {addingVideos && <Dialog open onOpenChange={(open) => !open && !importFolder.isPending && setAddingVideos(false)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader><DialogTitle>Add videos</DialogTitle></DialogHeader>
          <p>Choose the folder containing your videos. The files stay where they are.</p>
          <form onSubmit={(e) => { e.preventDefault(); setBrowsePath(folderPath.trim()); }} className="flex gap-2">
            <Input aria-label="Folder path" value={folderPath} onChange={(e) => setFolderPath(e.target.value)} placeholder="Paste a folder path" />
            <Button type="submit" variant="outline">Go</Button>
          </form>
          <FolderPicker key={browsePath} from={browsePath} onChoose={(path) => { if (!importFolder.isPending) importFolder.mutate(path); }} />
          {importFolder.isPending && <p role="status">Adding videos…</p>}
          {importFolder.isError && <p role="alert" className="text-destructive">{explain(importFolder.error).detail}</p>}
        </DialogContent>
      </Dialog>}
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
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find by name" aria-label="Find by name" autoFocus />
        <ul className="max-h-[50vh] space-y-0.5 overflow-y-auto">
          {library.isPending && <li className="text-xs text-muted-foreground">Loading…</li>}
          {!library.isPending && shown.length === 0 && (
            <li className="text-xs text-muted-foreground">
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
                  <span className="tc truncate text-xs">{key}</span>
                </label>
              </li>
            );
          })}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={chosen.length === 0 || pending} onClick={() => onAdd(offered.filter((k) => chosen.includes(`${k.kind}:${pickName(k)}`)))}>
            {pending ? "Adding…" : chosen.length ? `Add ${chosen.length}` : "Add"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Brings a linked row into view once, as it is drawn (the ref keeps its identity, so a refresh doesn't scroll back). */
const intoView = (row: HTMLElement | null) => row?.scrollIntoView({ block: "nearest" });

/** The project's exports, each with Save and Open YouTube upload; `open` is the one a link here names (`&export=`), lit and brought into view. */
function Exports({ list, error, name, open }: { list: Export[]; error: unknown; name: string; open: string | null }) {
  const sources = [...new Set(list.flatMap((e) => (e.cut ? [e.composition] : [])))];
  const cuts = useQueries({ queries: sources.map((source) => ({ queryKey: ["cuts", source], queryFn: () => api.cuts(source), retry: retryReach, staleTime: 30_000 })) });
  const names = new Map(cuts.flatMap((q, i) => (q.data?.ranges ?? []).flatMap((r): [string, string][] => [[r.id, r.name], [`${sources[i]!}:${r.id}`, r.name]])));
  if (error) return <p className="text-sm text-destructive">{explain(error).detail}</p>;
  if (list.length === 0) return <p className="text-sm text-muted-foreground">{emptyLine("exports", name)}</p>;
  return (
    <ul className="divide-y rounded-xl border bg-card/50">
      {list.map((e) => {
        const at = e.endedAt ?? e.startedAt ?? e.enqueuedAt;
        const cut = cutNameOf(e, names);
        const show = e.title || e.composition;
        return (
          <li key={e.id} ref={e.id === open ? intoView : undefined} aria-current={e.id === open ? "true" : undefined} className={cn("flex flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-2.5 text-sm first:rounded-t-xl last:rounded-b-xl", e.id === open && "bg-accent ring-1 ring-inset ring-primary/60")}>
            <a href={exportsHref(e.id)} className="font-medium hover:text-primary">
              {cut ?? show}
            </a>
            {cut && <span className="tc text-[12px] text-muted-foreground">{show}</span>}
            <span className="tc text-[12px] text-muted-foreground">{shapeOf(e)}</span>
            {e.seconds !== null && <span className="tc text-[12px] text-muted-foreground">{formatDuration(e.seconds)}</span>}
            <span className="tc text-[12px] text-muted-foreground">{e.quality}</span>
            <span className="tc text-[12px] text-muted-foreground">{STATE_WORD[e.state]}</span>
            {e.run ? (
              <a href={runHref(e.run)} className="tc ml-auto text-[12px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                Made by run {runName(e.run)}
              </a>
            ) : (
              <MadeBy madeBy={e.madeBy} missing className="ml-auto" />
            )}
            {at && <span className="tc w-24 text-right text-[12px] text-muted-foreground">{relativeTime(at)}</span>}
            {e.state === "done" && e.render && <ExportActions id={e.id} file={e.file} className="w-full pt-1" />}
          </li>
        );
      })}
    </ul>
  );
}
