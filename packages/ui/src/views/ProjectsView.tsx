import { useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CompositionSummary, CutState, Export, LibraryFolder, ProducerSummary, ProjectKind, ProjectSummary } from "@homestudio/contract/api";
import { runCutCounts } from "@/components/cuts/board";
import { Button, Card, Cards, Field, Notice, Page, Status } from "@/components/parts";
import { Skeleton } from "@/components/ui/skeleton";
import { newestFirst } from "@/components/workflows/runs";
import { api, explain, mediaUrl, retryReach } from "@/lib/api";
import { useConfiguration } from "@/lib/configuration";
import { relativeTime } from "@/lib/format";
import { thumbnailOf } from "@/lib/library";
import { useOwnerTools } from "@/lib/owner-tools";
import { usePoster } from "@/lib/poster";
import { kindsOffered, LOOSE_NAME } from "@/lib/projects";
import { compositionsListHref, projectHref } from "@/lib/route";
import { cn } from "@/lib/utils";
import { useLatestRenders } from "@/views/CompositionsView";
import { leadOf } from "@/views/lead";
import { keepSeen, lastSeen } from "@/views/last-seen";

/**
 * Projects (gig-stress-test 347): one card per piece of work, each one link: a frame of it, its name and how it stands.
 * New project, and Loose. Reached from the top bar and by `#/:projects`.
 */
export function ProjectsView({ producers }: { producers: ProducerSummary[] }) {
  const { simple } = useOwnerTools();
  const projects = useQuery({
    queryKey: ["projects"],
    queryFn: () => api.projects().then((a) => (keepSeen("projects", a), a)),
    retry: retryReach,
    // The last answer seen is on screen at once while the fresh one is fetched.
    placeholderData: (previous) => previous ?? lastSeen<Awaited<ReturnType<typeof api.projects>>>("projects"),
  });
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  const library = useQuery({ queryKey: ["library"], queryFn: () => api.library(), retry: retryReach, staleTime: 30_000 });
  const latest = useLatestRenders();
  const [q, setQ] = useState("");
  const [making, setMaking] = useState(false);
  // Each project's clips by state: its newest run's board, one request a project.
  const runs = useQuery({ queryKey: ["workflow-runs", "all"], queryFn: () => api.workflowRuns(), retry: retryReach, staleTime: 30_000 });
  const newestRun = (name: string | null) => newestFirst((runs.data ?? []).filter((r) => (r.project ?? null) === name))[0]?.id;
  const runIds = [...new Set((projects.data?.projects ?? []).flatMap((p) => (p.name === null ? [] : [newestRun(p.name)])).filter((id): id is string => !!id))];
  const boards = useQueries({ queries: runIds.map((id) => ({ queryKey: ["cuts", "run", id], queryFn: () => api.runCuts(id), retry: retryReach, staleTime: 30_000 })) });
  const countsOf = (name: string | null) => runCutCounts(boards.find((b) => b.data?.run === newestRun(name))?.data);
  const producerName = (id: string) => producers.find((p) => p.id === id)?.name ?? id;
  const needle = q.trim().toLowerCase();
  const all = projects.data?.projects ?? [];
  const shown = all.filter((p) => !needle || [p.name ?? LOOSE_NAME, ...p.folders.map((f) => f.name), ...p.producers.map(producerName)].some((w) => w.toLowerCase().includes(needle)));
  const onlySample = all.length === 1 && !!all[0]!.name?.startsWith("sample-") && all[0]!.folders.length === 0 && all[0]!.compositions.length === 0 && !all[0]!.lastRender;
  // The five steps carry New project themselves, so the page doesn't say it twice.
  const guide = !!projects.data && (all.length === 0 || onlySample);
  return (
    <Page
      title="Projects"
      action={
        <>
          {!simple && (
            <Button look="bare" asChild>
              <a href={compositionsListHref(null)}>All compositions</a>
            </Button>
          )}
          {!making && !guide && (
            <Button look="main" onClick={() => setMaking(true)}>
              New project
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-6">
        {making && <NewProject onDone={() => setMaking(false)} />}
        {all.length > 1 && <Field label="Find a project" type="search" value={q} onChange={(e) => setQ(e.target.value)} hint={simple ? undefined : "By its name, a folder or a producer"} className="max-w-xs" />}
        {projects.isError && (
          <Notice error title="Your projects couldn't be read." action={<Button onClick={() => void projects.refetch()}>Try again</Button>}>
            {explain(projects.error).detail}
          </Notice>
        )}
        {needle && shown.length === 0 && (
          <Notice title="No project matches that." action={<Button onClick={() => setQ("")}>Show all</Button>} />
        )}
        {(shown.length > 0 || projects.isPending) && (
          <Cards aria-label="Projects">
            {projects.isPending && [0, 1, 2].map((i) => <li key={i} aria-hidden className="space-y-2.5"><Skeleton className="aspect-video rounded-lg" /><Skeleton className="h-4 w-1/2" /><Skeleton className="h-4 w-3/4" /></li>)}
            {shown.map((p) => {
              const lead = leadOf(p, compositions.data ?? []);
              return <ProjectCard key={p.name ?? ""} p={p} lead={lead} render={lead && latest.get(lead.name)} library={library.isPending ? undefined : (library.data?.folders ?? [])} states={countsOf(p.name)} simple={simple} />;
            })}
          </Cards>
        )}
        {guide && !needle && <FirstRun hasSample={onlySample} onStart={making ? null : () => setMaking(true)} simple={simple} />}
      </div>
    </Page>
  );
}

/** A frame of the project: of its own footage when it has a picture, else of its newest composition's first scene, else of that one's newest export. */
function useProjectPicture(p: ProjectSummary, lead: CompositionSummary | undefined, render: Export | undefined, library: readonly LibraryFolder[] | undefined): string | undefined {
  const folders = new Set(p.folders.map((f) => f.name));
  const picked = new Set(p.picks.flatMap((k) => (k.kind === "recording" ? [k.recording] : [])));
  const frameOf = (own: (folder: string, path: string) => boolean) => {
    for (const f of library ?? []) for (const r of f.recordings) if (own(f.name, r.path) && !r.missing && thumbnailOf(r)) return thumbnailOf(r)!;
    return undefined;
  };
  const footage = frameOf((folder, path) => folders.has(folder) || picked.has(path));
  // The library came in one request for every card; a composition is asked for only when that gave no frame.
  const ask = !!library && !footage && !!lead && lead.shots > 0;
  const detail = useQuery({ queryKey: ["composition", lead?.name], queryFn: () => api.composition(lead!.name), enabled: ask, retry: retryReach, staleTime: 60_000, refetchOnWindowFocus: false });
  const first = ask ? detail.data?.shotsInOrder[0] : undefined;
  const producer = first && !first.authored && !first.composition && !first.recording ? first.producer : "";
  const filmed = useQuery({ queryKey: ["shots", producer], queryFn: () => api.shots(producer), enabled: !!producer, retry: retryReach, staleTime: 60_000, refetchOnWindowFocus: false });
  const scene = first?.recording
    ? frameOf((_, path) => path === first.recording)
    : first && filmed.data?.shots.some((s) => s.producer === producer && s.id === first.shot)
      ? mediaUrl("thumb", producer, first.shot, first.filmedAt)
      : undefined;
  const waiting = !library || (ask && detail.isPending) || (!!producer && filmed.isPending);
  const poster = usePoster(render?.file ?? "", !waiting && !footage && !scene && !!render?.file);
  return footage ?? scene ?? poster ?? undefined;
}

/** The card's one line: what waits on you first, else the last thing that happened to it. It says no number: the project page counts every clip, this only the newest run's. */
function ProjectStatus({ p, states }: { p: ProjectSummary; states: Record<CutState, number> }) {
  if (p.name === null) return <Status is="quiet">Not in a project yet</Status>;
  if (states.proposed > 0) return <Status is="needs-you">Clips to review</Status>;
  if (states.approved > 0) return <Status is="ready">Ready to export</Status>;
  if (p.lastRender) return <Status is="exported">{`Exported ${relativeTime(p.lastRender)}`}</Status>;
  if (!p.folders.length && !p.picks.length && !p.compositions.length) return <Status is="quiet">No footage yet</Status>;
  return <Status is="quiet">{p.updatedAt ? `Edited ${relativeTime(p.updatedAt)}` : "Not exported yet"}</Status>;
}

function ProjectCard({ p, lead, render, library, states, simple }: { p: ProjectSummary; lead: CompositionSummary | undefined; render: Export | undefined; library: readonly LibraryFolder[] | undefined; states: Record<CutState, number>; simple: boolean }) {
  const picture = useProjectPicture(p, lead, render, library);
  return (
    <Card title={p.name ?? (simple ? "Not in a project" : LOOSE_NAME)} href={projectHref(p.name)} picture={picture}>
      <ProjectStatus p={p} states={states} />
    </Card>
  );
}

/** New project: a name; it starts empty (481) and opens on its Footage tab, to add from the Library. */
function NewProject({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const configuration = useConfiguration();
  const offered = kindsOffered(configuration.kinds);
  const [chosen, setKind] = useState<ProjectKind | null>(null);
  const only = offered.length === 1 ? offered[0] : undefined;
  const kind = only ? only.id : chosen;
  const make = useMutation({
    mutationFn: () => api.newProject(name.trim(), kind ?? undefined),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      onDone();
      window.location.hash = projectHref(name.trim(), "footage");
    },
  });
  return (
    <form
      className="flex max-w-2xl flex-wrap gap-3 rounded-lg bg-card p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim() && kind) make.mutate();
      }}
    >
      <Field label="Project name" value={name} onChange={(e) => setName(e.target.value)} placeholder={configuration.namePlaceholder} maxLength={100} autoFocus error={make.isError ? explain(make.error).detail : undefined} />
      {offered.length > 1 && <fieldset className="w-full">
        <legend className="mb-1.5">What are you making?</legend>
        <div className="grid gap-2 sm:grid-cols-4">
          {offered.map((k) => (
            <label key={k.id} className={cn("cursor-pointer rounded-lg border p-3 has-[:focus-visible]:ring-2", kind === k.id ? "border-primary bg-primary/10" : "hover:bg-muted/40")}>
              <input type="radio" name="kind" value={k.id} checked={kind === k.id} onChange={() => setKind(k.id)} className="sr-only" />
              <span className="block font-medium">{k.label}</span>
              <span className="block type-small text-muted-foreground">{k.blurb}</span>
            </label>
          ))}
        </div>
      </fieldset>}
      {only && <p className="w-full text-muted-foreground">Starts as a {only.label.toLowerCase()}: {only.blurb}</p>}
      <Button look="main" type="submit" disabled={!name.trim() || !kind || make.isPending}>
        {make.isPending ? "Making…" : "Make the project"}
      </Button>
      <Button look="bare" onClick={onDone}>
        Cancel
      </Button>
    </form>
  );
}

/** The five steps from nothing to exported shorts, shown on a fresh store (empty or with only the sample project). */
export const FIRST_RUN_STEPS = [
  ["New project", "A name and a folder from disk. Prep starts by itself."],
  ["Add your videos", "Add your videos; several cameras are lined up for you."],
  ["Find clips", "Press Find clips. Its clips land on your show."],
  ["Review the clips", "Play each one, move its edges, approve or reject."],
  ["Export the ones you like", "Exports show under the project and in Exports."],
] as const;

const OWNER_FIRST_RUN_STEPS = [
  ["New project", "A name and a folder from disk. Prep starts by itself."],
  ["Make the source", "Several devices in the folder are synced into one source; one file is the source as it is."],
  ["Find clips", "Press Find clips and pick the Stand-up, Every moment or Comedy show preset. Its clips land on the source."],
  ["Review the clips", "Play each one, move its edges, approve or reject."],
  ["Export approved", "Exports show under the project and in Exports."],
] as const;

function FirstRun({ onStart, simple, hasSample = false }: { /** Null while New project is open above. */ onStart: (() => void) | null; simple: boolean; hasSample?: boolean }) {
  return (
    <section aria-label="First run" className="max-w-2xl space-y-4 rounded-lg bg-card p-5">
      <h2 className="type-lead font-semibold">{hasSample ? "Five steps to your first shorts" : "No projects yet. Five steps to your first shorts"}</h2>
      <ol className="space-y-2">
        {(simple ? FIRST_RUN_STEPS : OWNER_FIRST_RUN_STEPS).map(([title, line], i) => (
          <li key={title} className="flex gap-3">
            <span className="grid size-5 shrink-0 place-items-center rounded-full bg-accent type-small">{i + 1}</span>
            <span>
              <span className="font-medium">{title}.</span> <span className="text-muted-foreground">{line}</span>
            </span>
          </li>
        ))}
      </ol>
      {onStart && (
        <Button look="main" onClick={onStart}>
          New project
        </Button>
      )}
    </section>
  );
}
