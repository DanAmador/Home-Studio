import { useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import type { CompositionSummary, CutState, Export, ProducerSummary, ProjectKind, ProjectSummary } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CUT_STATES, runCutCounts } from "@/components/cuts/board";
import { newestFirst } from "@/components/workflows/runs";
import { api, explain, retryReach } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { useConfiguration } from "@/lib/configuration";
import { useOwnerTools } from "@/lib/owner-tools";
import { kindsOffered, LOOSE_NAME, projectLines } from "@/lib/projects";
import { compositionsListHref, projectHref } from "@/lib/route";
import { cn } from "@/lib/utils";
import { ShapedPicture, useLatestRenders } from "@/views/CompositionsView";
import { leadOf } from "@/views/lead";
import { keepSeen, lastSeen } from "@/views/last-seen";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Projects (gig-stress-test 347): one card per piece of work, as the approved wireframe draws it: its name, when it last
 * rendered, its compositions and cuts, its footage (library folders, producers) and its cuts by state; New project, and Loose.
 * Reached from the top bar and by `#/:projects`.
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
  const latest = useLatestRenders();
  const [q, setQ] = useState("");
  const [making, setMaking] = useState(false);
  // Each project's cuts by state: its newest run's board, read as the project page's Next line and the board read it (runCutCounts).
  const runs = useQuery({ queryKey: ["workflow-runs", "all"], queryFn: () => api.workflowRuns(), retry: retryReach, staleTime: 30_000 });
  const newestRun = (name: string | null) => newestFirst((runs.data ?? []).filter((r) => (r.project ?? null) === name))[0]?.id;
  const runIds = [...new Set((projects.data?.projects ?? []).flatMap((p) => (p.name === null ? [] : [newestRun(p.name)])).filter((id): id is string => !!id))];
  const boards = useQueries({ queries: runIds.map((id) => ({ queryKey: ["cuts", "run", id], queryFn: () => api.runCuts(id), retry: retryReach, staleTime: 30_000 })) });
  const countsOf = (name: string | null) => runCutCounts(boards.find((b) => b.data?.run === newestRun(name))?.data);
  const producerName = (id: string) => producers.find((p) => p.id === id)?.name ?? id;
  const needle = q.trim().toLowerCase();
  const allProjects = projects.data?.projects ?? [];
  const shown = allProjects.filter((p) => !needle || [p.name ?? LOOSE_NAME, ...p.folders.map((f) => f.name), ...p.producers.map(producerName)].some((w) => w.toLowerCase().includes(needle)));
  const onlySample = allProjects.length === 1 && allProjects[0]!.name !== null && allProjects[0]!.name.startsWith("sample-") && allProjects[0]!.folders.length === 0 && allProjects[0]!.compositions.length === 0 && !allProjects[0]!.lastRender;
  return (
    <div className="mx-auto max-w-[1376px] space-y-6 px-5 pb-24 pt-6">
      <header className="flex flex-wrap items-end gap-4">
        <div className="min-w-0 flex-[1_1_420px] space-y-1.5">
          <h1 className="font-display text-5xl leading-none tracking-tight">Projects</h1>
        </div>
        <label className="flex flex-[0_1_280px] flex-col gap-1.5">
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={simple ? "Find a project" : "Name, folder or producer"} aria-label="Find a project" />
        </label>
        <Button onClick={() => setMaking((m) => !m)}>
          <Plus className="size-4" /> New project
        </Button>
        {!simple && (
          <a href={compositionsListHref(null)} className="w-full text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline sm:w-auto">
            All compositions →
          </a>
        )}
      </header>
      {making && <NewProject onDone={() => setMaking(false)} />}
      {projects.isError && <p className="text-sm text-destructive">{explain(projects.error).detail}</p>}
      {projects.data && shown.length === 0 && needle && <p className="text-sm text-muted-foreground">{simple ? "No project matches that." : "No project is called that, nor has a folder or producer called that."}</p>}
      {projects.data && shown.length === 0 && !needle && <FirstRun onStart={() => setMaking(true)} simple={simple} />}
      {projects.data && onlySample && !needle ? (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]">
          <ul>
            {shown.map((p) => (
              <li key={p.name ?? ""}>
                <ProjectCard p={p} lead={leadOf(p, compositions.data ?? [])} render={(l => l && latest.get(l.name))(leadOf(p, compositions.data ?? []))} producerName={producerName} states={countsOf(p.name)} simple={simple} />
              </li>
            ))}
          </ul>
          <FirstRun hasSample onStart={() => setMaking(true)} simple={simple} />
        </div>
      ) : (
        <ul className="grid gap-3.5 [grid-template-columns:repeat(auto-fill,minmax(min(320px,100%),1fr))]">
          {!projects.data && !projects.isError && [0, 1, 2].map((i) => <li key={i} aria-hidden className="space-y-2"><Skeleton className="aspect-video rounded-xl" /><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-3/4" /></li>)}
          {shown.map((p) => (
            <li key={p.name ?? ""}>
              <ProjectCard p={p} lead={leadOf(p, compositions.data ?? [])} render={(l => l && latest.get(l.name))(leadOf(p, compositions.data ?? []))} producerName={producerName} states={countsOf(p.name)} simple={simple} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const CHIP: Record<CutState, string> = {
  proposed: "border-dashed border-sky-300/70 text-sky-300",
  approved: "border-emerald-300/70 text-emerald-300",
  rejected: "text-muted-foreground",
  rendered: "border-primary bg-primary text-primary-foreground",
};

function ProjectCard({ p, lead, render, producerName, states, simple }: { p: ProjectSummary; lead: CompositionSummary | undefined; render: Export | undefined; producerName: (id: string) => string; states: Record<CutState, number>; simple: boolean }) {
  // The cuts count comes from the same reading as the chips below, not the project's own `cuts` field.
  const { counts, footage } = projectLines(p, producerName, simple);
  const loose = p.name === null;
  const total = CUT_STATES.reduce((a, s) => a + states[s], 0);
  return (
    <a
      href={projectHref(p.name)}
      className="group block space-y-2 rounded-xl outline-none ring-offset-2 ring-offset-background focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="grid aspect-video place-items-center overflow-hidden rounded-xl border bg-muted/40 text-xs text-muted-foreground transition-colors group-hover:border-primary group-focus-visible:border-primary">{lead ? <ShapedPicture c={lead} render={render} /> : "no picture yet"}</div>
      <div className="space-y-0.5 px-0.5">
        <p className="break-words text-sm font-medium group-hover:text-primary">{p.name ?? (simple ? "Not in a project" : LOOSE_NAME)}</p>
                <p className="tc text-[12px] text-muted-foreground">{p.lastRender ? `last export ${relativeTime(p.lastRender)}` : loose ? "not in a project yet" : "not exported yet"}</p>
        <p className="text-[12px] text-foreground/85">{[counts.split(" · ")[0], ...(total > 0 ? [`${total} ${total === 1 ? (simple ? "clip" : "cut") : (simple ? "clips" : "cuts")}`] : [])].join(" · ")}</p>
        <p className="tc text-[12px] text-muted-foreground">{footage}</p>
      </div>
      {CUT_STATES.some((s) => states[s] > 0) && (
        <div className="flex flex-wrap gap-1.5 px-0.5">
          {CUT_STATES.filter((s) => states[s] > 0).map((s) => (
            <span key={s} className={cn("tc rounded-full border px-2 py-0.5 text-xs", CHIP[s])}>
              {states[s]} {s}
            </span>
          ))}
        </div>
      )}
      <span className="block px-0.5 text-sm text-primary">{loose ? "Move into a project" : "Open"}</span>
    </a>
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
      className="flex max-w-2xl flex-wrap gap-2 rounded-xl border bg-card/40 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim() && kind) make.mutate();
      }}
    >
      <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={configuration.namePlaceholder} aria-label="Project name" maxLength={100} autoFocus className="flex-[1_1_240px]" />
      {offered.length > 1 && <fieldset className="w-full">
        <legend className="mb-1.5 text-sm text-muted-foreground">What are you making?</legend>
        <div className="grid gap-2 sm:grid-cols-4">
          {offered.map((k) => (
            <label key={k.id} className={cn("cursor-pointer rounded-lg border p-3 text-sm has-[:focus-visible]:ring-2", kind === k.id ? "border-primary bg-primary/10" : "hover:bg-muted/40")}>
              <input type="radio" name="kind" value={k.id} checked={kind === k.id} onChange={() => setKind(k.id)} className="sr-only" />
              <span className="block font-medium">{k.label}</span>
              <span className="block text-xs text-muted-foreground">{k.blurb}</span>
            </label>
          ))}
        </div>
      </fieldset>}
      {only && <p className="w-full text-sm text-muted-foreground">Starts as a {only.label.toLowerCase()}: {only.blurb}</p>}
      <Button type="submit" disabled={!name.trim() || !kind || make.isPending}>
        {make.isPending ? "Making…" : "Make the project"}
      </Button>
      <Button type="button" variant="outline" onClick={onDone}>
        Cancel
      </Button>
      {make.isError && <p className="w-full text-xs text-destructive">{explain(make.error).detail}</p>}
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
  ["Find clips", "Press Run Find clips and pick the Stand-up, Every moment or Comedy show preset. Its clips land on the source."],
  ["Review the cuts", "Play each one, move its edges, approve or reject."],
  ["Export approved", "Exports show under the project and in Exports."],
] as const;

function FirstRun({ onStart, simple, hasSample = false }: { onStart: () => void; simple: boolean; hasSample?: boolean }) {
  return (
    <section aria-label="First run" className="max-w-2xl space-y-4 rounded-xl border bg-card/60 p-5">
      <h2 className="font-display text-2xl">{hasSample ? "Five steps to your first shorts" : "No projects yet. Five steps to your first shorts"}</h2>
      <ol className="space-y-2 text-sm">
        {(simple ? FIRST_RUN_STEPS : OWNER_FIRST_RUN_STEPS).map(([title, line], i) => (
          <li key={title} className="flex gap-3">
            <span className="tc grid size-5 shrink-0 place-items-center rounded-full bg-accent text-[12px]">{i + 1}</span>
            <span>
              <span className="font-medium">{title}.</span> <span className="text-muted-foreground">{line}</span>
            </span>
          </li>
        ))}
      </ol>
      <Button onClick={onStart}>
        <Plus className="size-4" /> New project
      </Button>
    </section>
  );
}
