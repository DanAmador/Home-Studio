import { useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CompositionSummary, Export, LibraryFolder, ProducerSummary, ProjectKind, ProjectSummary } from "@homestudio/contract/api";
import { Check, ChevronRight } from "lucide-react";
import { runCutCounts } from "@/components/cuts/board";
import { Button, Card, Cards, Field, Notice, Page, Status } from "@/components/parts";
import { FOCUS } from "@/components/parts/look";
import { Skeleton } from "@/components/ui/skeleton";
import { newestFirst } from "@/components/workflows/runs";
import { api, explain, mediaUrl, retryReach } from "@/lib/api";
import { FIRST_STEPS, useConfiguration, type FirstStep, type FirstSteps } from "@/lib/configuration";
import { projectKindOf } from "@/lib/extensions";
import { relativeTime } from "@/lib/format";
import { projectScope, thumbnailOf } from "@/lib/library";
import { useOwnerTools } from "@/lib/owner-tools";
import { usePoster } from "@/lib/poster";
import { kindsOffered, LOOSE_NAME } from "@/lib/projects";
import { compositionHref, compositionsListHref, newProjectHref, projectHref, projectsHref, useRoute } from "@/lib/route";
import { cn } from "@/lib/utils";
import { useDoneExports, useLatestRenders } from "@/views/CompositionsView";
import { leadOf } from "@/views/lead";
import { editOf, footageCount, projectNext, recordingCount, type ProjectNext } from "@/views/ProjectView";
import { keepSeen, lastSeen } from "@/views/last-seen";

/**
 * Projects (gig-stress-test 347): one card per piece of work, each one link: a frame of it, its name and what is next in it.
 * New project, Loose, and the first steps until something is exported. Reached from the top bar and by `#/:projects`.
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
  const done = useDoneExports();
  const latest = useLatestRenders();
  const [q, setQ] = useState("");
  // New project is open while the address says so, so a step can link to it.
  const making = useRoute().params.has("new");
  const steps = useConfiguration().firstSteps ?? FIRST_STEPS;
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
  const sample = all.find((p) => p.name?.startsWith("sample-") && footageCount(p) === 0 && p.compositions.length === 0);
  const edits = compositions.data ?? [];
  // The project the steps go on with: the furthest along, the sample left out while nothing is in it.
  const own = all.filter((p) => p !== sample && p.name !== null);
  const editIn = (p: ProjectSummary) => editOf(p.name!, p.kind ?? "blank", edits);
  const at = own.find(editIn) ?? own.find((p) => footageCount(p) > 0) ?? own[0];
  const edit = at && editIn(at);
  const counts = boards.map((b) => runCutCounts(b.data));
  const page = at ? projectHref(at.name) : newProjectHref;
  const firstSteps = {
    project: { href: page, done: own.length > 0 },
    videos: { href: at ? projectHref(at.name, "footage") : newProjectHref, done: own.some((p) => footageCount(p) > 0) || !!edit?.shots },
    find: { href: page, done: own.some((p) => p.cuts > 0) || counts.some((c) => Object.values(c).some(Boolean)) },
    review: { href: at ? projectHref(at.name, "cuts") : newProjectHref, done: counts.some((c) => c.approved + c.rejected + c.rendered + c.stale > 0) },
    edit: { href: edit ? compositionHref(edit.name, at!.name) : page, done: !!edit?.shots },
    export: { href: edit ? compositionHref(edit.name, at!.name) : page, done: false },
  };
  const guide = !!projects.data && !compositions.isPending && done.data?.exports.length === 0;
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
          {!making && (
            <Button look="main" onClick={() => (window.location.hash = newProjectHref)}>
              New project
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-6">
        {making && <NewProject onDone={() => (window.location.hash = projectsHref)} />}
        {guide && !needle && <FirstRun steps={steps} at={firstSteps} />}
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
              const run = newestRun(p.name);
              return <ProjectCard key={p.name ?? ""} p={p} simple={simple} compositions={edits} library={library.isPending ? undefined : (library.data?.folders ?? [])} latest={latest} states={countsOf(p.name)} producer={producers[0]?.id ?? null} known={!compositions.isPending && !done.isPending && !runs.isPending && !(run && boards[runIds.indexOf(run)]?.isPending)} />;
            })}
          </Cards>
        )}
      </div>
    </Page>
  );
}

/** The recordings a project holds, those whose file is there. */
const footageOf = (p: ProjectSummary, library: readonly LibraryFolder[]) => projectScope([...library], p, new Set()).flatMap((f) => f.recordings).filter((r) => !r.missing);

/** The picture of one recording, wherever the library keeps it. */
function recordingFrame(path: string, library: readonly LibraryFolder[] | undefined): string | undefined {
  const found = library?.flatMap((f) => f.recordings).find((r) => r.path === path && !r.missing);
  return (found && thumbnailOf(found)) ?? undefined;
}

/** A frame of the project: of its newest video, else its newest photo, else of its newest composition's first scene with a video, else of that one's newest export. */
function useProjectPicture(p: ProjectSummary, lead: CompositionSummary | undefined, render: Export | undefined, library: readonly LibraryFolder[] | undefined): string | undefined {
  const pictured = footageOf(p, library ?? [])
    .filter((r) => thumbnailOf(r))
    .sort((a, b) => Number(b.kind === "video") - Number(a.kind === "video") || b.addedAt.localeCompare(a.addedAt))[0];
  const footage = pictured && thumbnailOf(pictured)!;
  // The library came in one request for every card; a composition is asked for only when that gave no frame.
  const ask = !!library && !footage && !!lead && lead.shots > 0;
  const detail = useQuery({ queryKey: ["composition", lead?.name], queryFn: () => api.composition(lead!.name), enabled: ask, retry: retryReach, staleTime: 60_000, refetchOnWindowFocus: false });
  // A title card or a composition in it is no picture of a video: the first scene that is one.
  const first = ask ? detail.data?.shotsInOrder.find((s) => s.recording || (!s.authored && !s.composition)) : undefined;
  const producer = first && !first.recording ? first.producer : "";
  const filmed = useQuery({ queryKey: ["shots", producer], queryFn: () => api.shots(producer), enabled: !!producer, retry: retryReach, staleTime: 60_000, refetchOnWindowFocus: false });
  const scene = first?.recording
    ? recordingFrame(first.recording, library)
    : first && filmed.data?.shots.some((s) => s.producer === producer && s.id === first.shot)
      ? mediaUrl("thumb", producer, first.shot, first.filmedAt)
      : undefined;
  const waiting = !library || (ask && detail.isPending) || (!!producer && filmed.isPending);
  const poster = usePoster(render?.file ?? "", !waiting && !footage && !scene && !!render?.file);
  return footage ?? scene ?? poster ?? undefined;
}

/** These steps said without their number: the project page counts every clip, a card only the newest run's. */
const STEP_WORDS: Record<string, string> = { review: "review the clips", export: "export the clips", done: "open the exports" };
const STEP_STATUS: Record<string, "needs-you" | "ready" | "exported"> = { review: "needs-you", export: "ready", done: "exported" };

/** The last thing that happened to the project. */
function lastWords(p: ProjectSummary): string {
  if (p.lastRender) return `Exported ${relativeTime(p.lastRender)}`;
  if (p.updatedAt) return `Edited ${relativeTime(p.updatedAt)}`;
  return footageCount(p) || p.compositions.length ? "Not exported yet" : "No videos yet";
}

/** What the page knows of a project beside its summary; `known` once every list its next step is worked out from has answered. The library isn't one: until it has been read, which takes minutes for a big one, the project's own counts stand in. */
interface CardFacts {
  compositions: readonly CompositionSummary[];
  library: readonly LibraryFolder[] | undefined;
  latest: ReadonlyMap<string, Export>;
  states: ReturnType<typeof runCutCounts>;
  producer: string | null;
  known: boolean;
}

/** The project's next step, as its own page's button has it (`projectNext`); undefined until it is known, so a wrong one never shows first. */
function useNextStep(p: ProjectSummary, { compositions, library, latest, states, producer, known }: CardFacts): ProjectNext | undefined {
  const kind = p.kind ?? "blank";
  const readsShots = !!projectKindOf(kind)?.readsShots;
  const shotLists = useQueries({ queries: p.producers.map((id) => ({ queryKey: ["shots", id], queryFn: () => api.shots(id), retry: retryReach, staleTime: 60_000, enabled: readsShots })) });
  if (p.name === null || !known || (readsShots && shotLists.some((q) => q.isPending))) return undefined;
  const recordings = library ? footageOf(p, library).filter((r) => r.kind !== "image").length : recordingCount(p);
  const shots = shotLists.flatMap((q) => q.data?.shots ?? []);
  const exports = p.compositions.filter((c) => latest.has(c)).length;
  // Clips made by hand are on no run's board: the project then only says it has some.
  const byHand = exports === 0 && Object.values(states).every((n) => !n) ? p.cuts : 0;
  return projectNext(
    {
      recordings,
      footage: recordings + p.picks.filter((k) => k.kind === "shot").length + p.producers.length,
      preparing: 0,
      unprepared: 0,
      proposed: states.proposed || byHand,
      approved: states.approved + states.stale,
      exporting: states.exporting,
      exports,
      shots: !readsShots ? undefined : shotLists.every((q) => q.data) ? shots.length : null,
      unfilmed: shots.filter((x) => x.media === "none").length,
      producer: p.producers[0] ?? producer,
      compositions: p.compositions.length,
      edit: editOf(p.name, kind, compositions)?.name,
      posted: null,
    },
    p.name,
    kind,
  );
}

function ProjectCard({ p, simple, ...facts }: { p: ProjectSummary; simple: boolean } & CardFacts) {
  const lead = leadOf(p, facts.compositions.filter((c) => c.shots > 0));
  const picture = useProjectPicture(p, lead, lead && facts.latest.get(lead.name), facts.library);
  const next = useNextStep(p, facts);
  const word = p.name === null ? "put these in a project" : next && (STEP_WORDS[next.key] ?? next.word.charAt(0).toLowerCase() + next.word.slice(1));
  return (
    <Card title={p.name ?? (simple ? "Not in a project" : LOOSE_NAME)} href={projectHref(p.name)} picture={picture}>
      {word ? <Status is={(next && STEP_STATUS[next.key]) ?? "quiet"}>{`Next: ${word}`}</Status> : <Skeleton className="my-0.5 h-4 w-1/2" />}
      <p className="type-small text-muted-foreground">{lastWords(p)}</p>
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

/** What to do first, until something is exported: each step a link to where it is done, ticked off once it is. */
function FirstRun({ steps, at }: { steps: FirstSteps; at: Record<FirstStep["id"], { href: string; done: boolean }> }) {
  return (
    <section aria-label="First steps" className="max-w-2xl space-y-3 rounded-lg bg-card p-5">
      <h2 className="type-lead font-semibold">{steps.title}</h2>
      <ol>
        {steps.steps.map(({ id, name, line }, i) => (
          <li key={id}>
            <a href={at[id].href} className={cn("group flex gap-3 rounded-md py-2", FOCUS)}>
              <span aria-hidden className={cn("grid size-6 shrink-0 place-items-center rounded-full type-small", at[id].done ? "bg-ok text-background" : "bg-accent")}>{at[id].done ? <Check className="size-4" /> : i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium group-hover:underline">
                  {name}
                  {at[id].done && <span className="sr-only"> (done)</span>}
                </span>
                <span className="block text-muted-foreground">{line}</span>
              </span>
              <ChevronRight aria-hidden className="size-4 shrink-0 self-center text-muted-foreground" />
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}
