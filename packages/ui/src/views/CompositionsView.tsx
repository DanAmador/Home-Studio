import { useEffect, useRef, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Clapperboard, Copy, Ellipsis, FolderInput, Pencil, Play, Plus, Trash2 } from "lucide-react";
import type { CompositionSummary, Export, ProducerSummary } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api, explain, mediaUrl, retryReach } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { thumbnailOf } from "@/lib/library";
import { usePoster } from "@/lib/poster";
import { devlogsHref, devlogsOf } from "@/lib/library";
import { compositionHref, compositionsHref, cutsHref, LOOSE, producerProjectName, projectHref, useRoute } from "@/lib/route";
import { byProject, emptyLine, fromWords, LOOSE_NAME, projectNames } from "@/lib/projects";
import { useOwnerTools } from "@/lib/owner-tools";
import { countsLine, cutSourcesOf, stateCounts } from "@/components/cuts/board";
import { capital } from "@/lib/films";
import { cn } from "@/lib/utils";
import { noRecipes } from "@/lib/workers";
import { CopyDialog, MoveDialog, RenameDialog } from "@/components/composition/composition-dialogs";
import { SHAPES } from "@/components/studio/project-panels";
import { RunOnComposition } from "@/components/workflows/RunOnComposition";
import { ProjectView } from "@/views/ProjectView";
import { DiagnosticsButton } from "@/views/DiagnosticsButton";
import { Slot } from "@/lib/extensions";

/** The `?source=` that picks the compositions of the owner's recordings alone. */
export const RECORDINGS = "recordings";

/** Every composition in the store, newest first (homestudio/workflows#297); `source` is a producer (opening its project page), `recordings` (those of the owner's recordings alone) or null for all. A producer's project also records for it and makes compositions from its shots or recipes. */
export function CompositionsView({ producers, source }: { producers: ProducerSummary[]; source: string | null }) {
  const { simple, work } = useOwnerTools();
  const all = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  const projectsList = useQuery({ queryKey: ["projects"], queryFn: api.projects, retry: retryReach });
  const producer = producers.find((p) => p.id === source) ?? null;
  // `?project=` holds the page to one project (gig-stress-test 347); `:loose` to Loose. A producer route opens that producer's unified project page.
  const said = useRoute().params.get("project");
  const project = said === LOOSE ? null : said ?? (producer ? producerProjectName(producer, projectsList.data?.projects) : null);
  const matchingProject = project ? projectsList.data?.projects.find((p) => p.name === project) : undefined;
  const activeProducer =
    producer ??
    (project
      ? producers.find((pr) => pr.id === project || pr.name === project || (matchingProject?.producers.length === 1 && matchingProject.producers[0] === pr.id)) ?? null
      : null);
  const bySource = all.data && (source === RECORDINGS && said === null ? devlogsOf(all.data) : all.data);
  const list = {
    ...all,
    data: bySource && (project !== null ? bySource.filter((c) => c.project === project) : said === LOOSE ? bySource.filter((c) => c.project === null) : bySource),
  };
  const [making, setMaking] = useState(false);
  const newComposition = (
    <Button variant={project ? "outline" : "default"} onClick={() => setMaking((m) => !m)}>
      <Plus className="size-4" /> New {work[0]}
    </Button>
  );
  const grid = (
    <>
      {making && <NewComposition producer={activeProducer ?? undefined} project={project ?? undefined} onDone={() => setMaking(false)} />}
      {list.isError && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-destructive">{explain(list.error).detail}</p>
          <DiagnosticsButton />
        </div>
      )}
      {list.data?.length === 0 && !making && (
        <p className="text-sm text-muted-foreground">{project ? emptyLine("compositions", project, simple, work[1]) : `No ${work[1]} yet.`}</p>
      )}
      {list.data && <CompositionGrid list={list.data} producer={activeProducer} projects={projectNames(all.data ?? [])} held={said !== null || project !== null} />}
    </>
  );
  // A named project's page holds its footage, runs and exports too (483); its compositions are the first tab.
  if (project)
    return (
      <ProjectView name={project} producers={producers} compositions={list.data?.length ?? null}>
        <div className="space-y-6">
          {/* A plug-in's actions sit beside New composition; one that opens a panel gives it the whole row (basis-full). */}
          <div className="flex flex-wrap items-center gap-2">
            {newComposition}
            {activeProducer && <Slot name="project.compositions" props={{ producer: activeProducer }} />}
          </div>
          {grid}
        </div>
      </ProjectView>
    );
  return (
    <div className="mx-auto max-w-[1680px] space-y-6 px-5 pb-24 pt-6">
      <header className="flex flex-wrap items-end gap-4">
        <div>
          <h1 className="font-display text-5xl leading-none tracking-tight">{said === null ? capital(work[1]) : (simple ? "Not in a project" : LOOSE_NAME)}</h1>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {newComposition}
        </div>
      </header>
      {grid}
    </div>
  );
}

/** A copy made to test or check something: `audit`, `check` or `copy` a word of its name anywhere, `scratch-…`, or titled a test copy. Listed apart, folded unless they are all there is. */
const isTestCopy = (c: CompositionSummary) => /(^|-)(audit|check|copy)(-|$)/.test(c.name) || c.name.startsWith("scratch-") || /test copy/i.test(c.title);

/** The compositions by project (347), newest first in each, Loose last, the test copies folded at the bottom; a title two share shows the name of each one not named it. */
function CompositionGrid({ list, producer, projects, held = false }: { list: CompositionSummary[]; producer: ProducerSummary | null; projects: string[]; held?: boolean }) {
  const { simple } = useOwnerTools();
  const [unfolded, setShowCopies] = useState<boolean | null>(null);
  const latest = useLatestRenders();
  const titles = new Map<string, number>();
  for (const c of list) titles.set(c.title, (titles.get(c.title) ?? 0) + 1);
  const sorted = [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const copies = sorted.filter(isTestCopy);
  const kept = sorted.filter((c) => !isTestCopy(c));
  const showCopies = unfolded ?? kept.length === 0;
  // The sources cut from (330 R6): each links to its Cuts board, its cuts' states read from the board's API.
  const sources = cutSourcesOf(list);
  const boards = useQueries({ queries: [...sources.keys()].map((source) => ({ queryKey: ["cuts", source], queryFn: () => api.cuts(source), retry: retryReach, staleTime: 30_000 })) });
  const lineOf = new Map([...sources].map(([source, { count }], i) => [source, boards[i]?.data ? countsLine(stateCounts(boards[i]!.data!.cuts)) : `${count} ${count === 1 ? "cut" : "cuts"}`]));
  const names = new Set(list.map((c) => c.name));
  const recordings = [...sources.keys()].filter((s) => !names.has(s));
  const cutLink = (c: CompositionSummary): { href: string; line: string } | undefined => {
    if (lineOf.has(c.name)) return { href: cutsHref(c.name), line: lineOf.get(c.name)! };
    if (!c.cut) return undefined;
    const state = boards[[...sources.keys()].indexOf(c.cut.source.source)]?.data?.cuts.find((x) => x.name === c.name)?.state;
    return { href: `${cutsHref(c.cut.source.source)}?cut=${encodeURIComponent(c.name)}`, line: `Cut of ${c.cut.source.source}${state ? ` · ${state}` : ""}` };
  };
  const [moved, setMoved] = useState<{ name: string; to: string | null } | null>(null);
  const card = (c: CompositionSummary) => <CompositionCard key={c.name} c={c} href={c.producers[0] || producer ? compositionsHref(c.producers[0] ?? producer!.id, c.name) : devlogsHref(c.name)} render={latest.get(c.name)} shared={(titles.get(c.title) ?? 0) > 1 && c.title !== c.name} cuts={cutLink(c)} projects={projects} onMoved={(to) => setMoved({ name: c.name, to })} />;
  return (
    <>
      {recordings.length > 0 && (
        <nav aria-label={simple ? "Clips" : "Cuts of recordings"} className="flex flex-wrap items-center gap-2 text-xs">
          <span className="legend">{simple ? "Clips" : "Cut from recordings"}</span>
          {recordings.map((r) => (
            <a key={r} href={cutsHref(r)} className="tc rounded-full border px-3 py-1 text-muted-foreground hover:border-primary hover:text-foreground">
              {r} · {lineOf.get(r)}
            </a>
          ))}
        </nav>
      )}
      {moved && <MovedNotice key={`${moved.name}:${moved.to}`} {...moved} onDone={() => setMoved(null)} />}
      {byProject(kept).map((g, _, groups) => (
        <section key={g.project ?? LOOSE} aria-label={g.project ?? (simple ? "Not in a project" : LOOSE_NAME)} className="space-y-3">
          {/* Held to one project, its one group's name is already the page's (and the tab's) count. */}
          {!(held && groups.length === 1) && <h2 className="flex items-baseline gap-2 text-lg font-medium">
            <a href={projectHref(g.project)} className="hover:text-primary">
              {g.project ?? (simple ? "Not in a project" : LOOSE_NAME)}
            </a>
            <span className="tc text-xs text-muted-foreground">{g.list.length}</span>
          </h2>}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">{g.list.map(card)}</div>
        </section>
      ))}
      {!simple && copies.length > 0 && (
        <section aria-label="Test copies" className="space-y-3 pt-4">
          <button type="button" aria-expanded={showCopies} onClick={() => setShowCopies(!showCopies)} className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
            <ChevronRight className={cn("size-3.5 transition-transform", showCopies && "rotate-90")} />
            Test copies <span className="tc">{copies.length}</span>
          </button>
          {showCopies && <div className="grid gap-4 opacity-80 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">{copies.map(card)}</div>}
        </section>
      )}
    </>
  );
}

/** What Move to project did, with Undo: the move is one change of the composition, which Undo takes back. */
function MovedNotice({ name, to, onDone }: { name: string; to: string | null; onDone: () => void }) {
  const { simple } = useOwnerTools();
  const queryClient = useQueryClient();
  const undo = useMutation({
    mutationFn: () => api.undo(name),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["compositions"] });
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      onDone();
    },
  });
  return (
    <p role="status" className="flex flex-wrap items-center gap-2 rounded-lg border bg-card/60 px-3 py-2 text-sm">
      <span>
        Moved <span className="tc">{name}</span> to <a href={projectHref(to)} className="font-medium hover:text-primary">{to ?? (simple ? "Not in a project" : LOOSE_NAME)}</a>.
      </span>
      <Button size="sm" variant="outline" disabled={undo.isPending} onClick={() => undo.mutate()}>
        {undo.isPending ? "Undoing…" : "Undo"}
      </Button>
      <Button size="sm" variant="ghost" onClick={onDone}>
        Close
      </Button>
      {undo.isError && <span className="text-xs text-destructive">{explain(undo.error).detail}</span>}
    </p>
  );
}

/** Every finished export, the newest 500. */
export const useDoneExports = () => useQuery({ queryKey: ["exports", "done"], queryFn: () => api.exports({ state: "done", limit: "500" }), retry: retryReach, staleTime: 60_000 });

/** Each composition's newest finished render: its scenes' shots, and its file to take a frame from when they have no picture. */
export function useLatestRenders(): Map<string, Export> {
  const renders = useDoneExports();
  const latest = new Map<string, Export>();
  const ended = (e: Export) => e.endedAt ?? "";
  for (const e of renders.data?.exports ?? []) if (e.file && ended(e) >= ended(latest.get(e.composition) ?? e)) latest.set(e.composition, e);
  return latest;
}

/** `1:15`: a composition's length on its card. */
const length = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;

/** One composition: its picture at its shape, its title (and name, when another has the title), its scenes and when it changed; its ··· to rename or delete it. */
export function CompositionCard({ c, href, render, shared = false, cuts, projects = [], onMoved }: { c: CompositionSummary; href: string; render: Export | undefined; shared?: boolean; cuts?: { href: string; line: string }; projects?: string[]; onMoved?: (to: string | null) => void }) {
  // While its menu or a dialog of it is open, and the click that closes one, the card's link stays put.
  const held = useRef(false);
  const hold = (on: boolean) => {
    if (on) held.current = true;
    else setTimeout(() => (held.current = false), 100);
  };
  return (
    <div className="group/card relative">
      <a href={href} onClick={(e) => held.current && e.preventDefault()} className="group block space-y-2 rounded-xl outline-none ring-offset-2 ring-offset-background focus-visible:ring-2 focus-visible:ring-ring">
        <div className="relative grid aspect-video place-items-center overflow-hidden rounded-xl border bg-muted/40 transition-colors group-hover:border-primary group-focus-visible:border-primary">
          <ShapedPicture c={c} render={render} />
          {c.width !== 1920 || c.height !== 1080 ? <span className="tc absolute left-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[12px] text-white">{shapeLabel(c)}</span> : null}
          {c.seconds > 0 && <span className="tc absolute bottom-2 right-2 rounded bg-black/60 px-1.5 py-0.5 text-[12px] text-white">{length(c.seconds)}</span>}
        </div>
        <div className="px-0.5">
          <p className="truncate text-sm font-medium group-hover:text-primary">{c.title || c.name}</p>
          {shared && <p className="tc truncate text-[12px] text-muted-foreground">{c.name}</p>}
          <p className="text-[12px] text-muted-foreground">
            <span className="tc">{c.shots}</span> {c.shots === 1 ? "scene" : "scenes"} · {relativeTime(c.updatedAt)}
          </p>
        </div>
      </a>
      {/* A source's cuts, or the source a cut is of, on its Cuts board: a link of its own beside the card's. */}
      {cuts && (
        <a href={cuts.href} className={cn("tc mx-0.5 mt-0.5 block truncate text-[12px] underline-offset-4 hover:underline", c.cut ? "text-muted-foreground hover:text-foreground" : "text-primary")}>
          {cuts.line}
        </a>
      )}
      <CompositionMenu c={c} onHold={hold} projects={projects} onMoved={onMoved} />
    </div>
  );
}

/** A card's ···: rename it (its title; its name stays), move it to a project, or delete it, asked first. */
export function CompositionMenu({ c, onHold, projects = [], onMoved }: { c: CompositionSummary; onHold: (on: boolean) => void; projects?: string[]; onMoved?: (to: string | null) => void }) {
  const [open, setDialog] = useState<"rename" | "copy" | "move" | "delete" | "run" | null>(null);
  const setOpen = (dialog: "rename" | "copy" | "move" | "delete" | "run" | null) => {
    onHold(dialog !== null);
    setDialog(dialog);
  };
  const queryClient = useQueryClient();
  const done = () => {
    void queryClient.invalidateQueries({ queryKey: ["compositions"] });
    setOpen(null);
  };
  const remove = useMutation({ mutationFn: () => api.deleteComposition(c.name), onSuccess: done });
  const shown = c.title || c.name;
  return (
    <>
      <DropdownMenu onOpenChange={onHold}>
        <DropdownMenuTrigger asChild>
          <Button size="icon-sm" variant="secondary" aria-label={`More for ${shown}`} className="absolute right-2 top-2 bg-background/80 opacity-0 backdrop-blur transition-opacity focus-visible:opacity-100 group-focus-within/card:opacity-100 group-hover/card:opacity-100 data-[state=open]:opacity-100">
            <Ellipsis className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setOpen("run")}>
            <Play /> Run a workflow…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setOpen("rename")}>
            <Pencil /> Rename
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setOpen("copy")}>
            <Copy /> Make a copy…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setOpen("move")}>
            <FolderInput /> Move to project…
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              remove.reset();
              setOpen("delete");
            }}
          >
            <Trash2 /> Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {open === "run" && <RunOnComposition name={c.name} title={shown} cut={c.cut} open onOpenChange={(o) => !o && setOpen(null)} />}
      {open === "rename" && <RenameDialog c={c} onClose={() => setOpen(null)} />}
      {open === "copy" && <CopyDialog c={c} onClose={() => setOpen(null)} onCopied={() => undefined} />}
      {open === "move" && <MoveDialog c={c} projects={projects} onClose={() => setOpen(null)} onMoved={onMoved} />}
      <Dialog open={open === "delete"} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {shown}?</DialogTitle>
            <DialogDescription>
              The composition <span className="tc">{c.name}</span> leaves the list, its scenes, cues and sound with it: its folder is moved to the store’s trash, not erased.
            </DialogDescription>
          </DialogHeader>
          {remove.isError && <p className="text-xs text-destructive">{explain(remove.error).detail}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(null)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
              {remove.isPending ? "Moving to trash…" : "Delete (move to trash)"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** `9:16`, `1:1`, `4:5`, or the size itself for a shape none of those is. */
const shapeLabel = (c: Pick<CompositionSummary, "width" | "height">) => SHAPES.find((s) => s.width * c.height === s.height * c.width)?.label ?? `${c.width}×${c.height}`;

/**
 * The composition's shape as a box, with its picture in it: a tall one (9:16) is as high as the card and as wide as its
 * shape, so its frame sits whole. The card's frame, and the project card's frame of its newest composition.
 */
export function ShapedPicture({ c, render }: { c: CompositionSummary; render: Export | undefined }) {
  return (
    <div className={cn("relative overflow-hidden bg-muted", c.height > c.width ? "h-full" : "w-full")} style={{ aspectRatio: `${c.width} / ${c.height}` }}>
      <Picture key={render?.id ?? ""} c={c} render={render} />
    </div>
  );
}

/**
 * The picture a card shows: a frame from its first scene (a producer's shot's still, a recording's thumbnail), else a frame
 * of its newest render's file, which an authored or brought-in first scene has no still of; with neither, its scenes as a strip.
 * Shown whole (`object-contain`) in a box of the composition's own shape.
 */
function Picture({ c, render }: { c: CompositionSummary; render: Export | undefined }) {
  // The first scene says what to show; the render's shots don't tell a recording from a shot.
  const detail = useQuery({ queryKey: ["composition", c.name], queryFn: () => api.composition(c.name), enabled: c.shots > 0, retry: retryReach, staleTime: 60_000, refetchOnWindowFocus: false });
  const first = detail.data?.shotsInOrder[0];
  // A still is asked for only of a shot its producer has; a recording's is in the library listing.
  const producer = first && !first.authored && !first.composition && !first.recording ? first.producer : "";
  const filmed = useQuery({ queryKey: ["shots", producer], queryFn: () => api.shots(producer), enabled: !!producer, retry: retryReach, staleTime: 60_000, refetchOnWindowFocus: false });
  const library = useQuery({ queryKey: ["library"], queryFn: () => api.library(), enabled: !!first?.recording, retry: retryReach, staleTime: 30_000 });
  const recording = first?.recording ? library.data?.folders.flatMap((f) => f.recordings).find((r) => r.path === first.recording) : undefined;
  const still = first && producer && filmed.data?.shots.some((s) => s.producer === producer && s.id === first.shot) ? mediaUrl("thumb", producer, first.shot, first.filmedAt) : recording ? thumbnailOf(recording) : null;
  const [missed, setMissed] = useState<string | null>(null);
  // Until the first scene's still is known (not asked about, or still answering), the strip stands in.
  const waiting = (c.shots > 0 && detail.isPending) || (!!producer && filmed.isPending) || (!!first?.recording && library.isPending);
  if (waiting) return <SceneStrip c={c} />;
  if (still && missed !== still) return <img src={still} alt="" loading="lazy" onError={() => setMissed(still)} className="size-full object-contain" />;
  if (render?.file) return <RenderFrame src={render.file} c={c} />;
  return <SceneStrip c={c} />;
}

/** A frame of a render's file, taken in the browser. */
function RenderFrame({ src, c }: { src: string; c: CompositionSummary }) {
  const still = usePoster(src);
  if (still) return <img src={still} alt="" className="size-full object-contain" />;
  return <SceneStrip c={c} />;
}

/** No picture: its scenes as a strip along the bottom of its frame. */
function SceneStrip({ c }: { c: CompositionSummary }) {
  return (
    <div className="flex size-full flex-col items-center justify-center gap-3 p-3">
      <Clapperboard className="size-6 text-muted-foreground/50" />
      {c.shots > 0 && (
        <div className="flex w-full max-w-[80%] gap-0.5">
          {Array.from({ length: Math.min(c.shots, 24) }, (_, i) => (
            <span key={i} className="h-1.5 flex-1 rounded-sm bg-muted-foreground/30" />
          ))}
        </div>
      )}
    </div>
  );
}

/** `ux-audit-trailer` from `UX Audit Trailer`: the name a title gives a composition. */
const slugOf = (title: string) => title.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

type ShapeId = (typeof SHAPES)[number]["id"];

/** The picture shape a composition is made at. */
function ShapePicker({ shape, setShape }: { shape: ShapeId; setShape: (s: ShapeId) => void }) {
  return (
    <div role="radiogroup" aria-label="Shape" className="inline-flex rounded-md border p-0.5 text-xs">
      {SHAPES.map((s) => (
        <button key={s.id} type="button" role="radio" aria-checked={shape === s.id} onClick={() => setShape(s.id)} className={cn("tc rounded px-2 py-1", shape === s.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
          {s.label}
        </button>
      ))}
    </div>
  );
}

const START_FROM = { empty: "empty", recipe: "from a recipe", shots: "from shots" } as const;

/**
 * A new composition: titled as typed, named from its title; empty (nothing on its cut, at the shape picked), or for a
 * producer, from a recipe (its first scene, filmed from the recipe's defaults, to set up in the studio) or from shots
 * already filmed, picked in the order they play.
 */
function NewComposition({ producer, project, onDone }: { producer?: ProducerSummary; /** The project whose page it is made on: it is made in it. */ project?: string; onDone: () => void }) {
  const { simple, work } = useOwnerTools();
  const [from, setFrom] = useState<keyof typeof START_FROM>("empty");
  const [title, setTitle] = useState("");
  const name = slugOf(title);
  const [about, setAbout] = useState("");
  const activeFrom = producer && !simple ? from : "empty";
  return (
    <section aria-label={`New ${work[0]}`} className="space-y-3 rounded-xl border bg-card/50 p-4">
      <div className="flex flex-wrap items-start gap-2">
        <label className="block w-64 space-y-1">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="its title, e.g. Cover trailer" aria-label="Title" className="h-8" />
          <span className="tc block truncate px-0.5 text-[12px] text-muted-foreground">{name || "its name comes from its title"}</span>
        </label>
        {producer && !simple && (
          <div role="radiogroup" aria-label="Start from" className="inline-flex rounded-md border p-0.5 text-xs">
            {(Object.keys(START_FROM) as (keyof typeof START_FROM)[]).map((f) => (
              <button key={f} type="button" role="radio" aria-checked={from === f} onClick={() => setFrom(f)} className={cn("rounded px-2.5 py-1", from === f ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                {START_FROM[f]}
              </button>
            ))}
          </div>
        )}
      </div>
      <label className="block max-w-2xl space-y-1">
        <span className="text-xs text-muted-foreground">What is this video for?</span>
        <Textarea value={about} onChange={(e) => setAbout(e.target.value)} rows={2} placeholder="Who watches it, where, and what they should take away: it guides whoever composes it" className="min-h-12 text-xs md:text-xs" aria-label="What is this video for?" />
      </label>
      {activeFrom === "empty" || !producer ? (
        <FromEmpty producer={producer} project={project} name={name} title={title.trim()} about={about} onDone={onDone} />
      ) : activeFrom === "recipe" ? (
        <FromRecipe producer={producer} project={project} name={name} title={title.trim()} about={about} onDone={onDone} />
      ) : (
        <FromShots producer={producer} project={project} name={name} title={title.trim()} about={about} onDone={onDone} />
      )}
    </section>
  );
}

/** Nothing on it yet: made at the shape picked, and opened in the studio to take its scenes from there. */
function FromEmpty({ producer, project, name, title, about, onDone }: { producer?: ProducerSummary; project?: string; name: string; title: string; about: string; onDone: () => void }) {
  const [shape, setShape] = useState<ShapeId>("16x9");
  const queryClient = useQueryClient();
  const make = useMutation({
    mutationFn: () => {
      const size = SHAPES.find((s) => s.id === shape)!;
      return api.newComposition({ name, title, shots: [], width: size.width, height: size.height, about, project, ...(producer ? { producer: producer.id } : {}) });
    },
    onSuccess: (made) => {
      void queryClient.invalidateQueries({ queryKey: ["compositions"] });
      onDone();
      window.location.hash = project ? compositionHref(made.name, project) : producer ? compositionsHref(producer.id, made.name) : devlogsHref(made.name);
    },
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <ShapePicker shape={shape} setShape={setShape} />
        <span className="text-xs text-muted-foreground">Starts with nothing on it: add its scenes in the studio, from the library, a recipe or Claude.</span>
        <Button size="sm" className="ml-auto" disabled={!name || make.isPending} onClick={() => make.mutate()}>
          {make.isPending ? "Making…" : "Make it"}
        </Button>
      </div>
      {make.isError && <p className="text-xs text-destructive">{explain(make.error).detail}</p>}
    </div>
  );
}

/** Its first scene from a recipe: the composition is made empty at the shape picked, and the recipe filmed into it. */
function FromRecipe({ producer, project, name, title, about, onDone }: { producer: ProducerSummary; project?: string; name: string; title: string; about: string; onDone: () => void }) {
  const recipes = useQuery({ queryKey: ["recipes", producer.id], queryFn: () => api.recipes(producer.id), retry: retryReach, staleTime: 60_000 });
  const [recipe, setRecipe] = useState<string | null>(null);
  const [shape, setShape] = useState<ShapeId>("16x9");
  const queryClient = useQueryClient();
  const make = useMutation({
    mutationFn: async () => {
      const size = SHAPES.find((s) => s.id === shape)!;
      await api.newComposition({ name, title, shots: [], width: size.width, height: size.height, about, project, producer: producer.id });
      return api.addScene(name, { producer: producer.id, recipe: recipe! });
    },
    onSuccess: (made) => {
      void queryClient.invalidateQueries({ queryKey: ["compositions"] });
      onDone();
      window.location.hash = `${compositionsHref(producer.id, made.composition.name)}?sel=scene:${made.slot}`;
    },
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <ShapePicker shape={shape} setShape={setShape} />
        <span className="text-xs text-muted-foreground">{recipe ? `Films ${recipe} from its defaults now; set it up in the studio and record it again.` : recipes.isPending ? `Asking ${producer.name} for its recipes…` : recipes.data?.recipes.length ? "Pick the recipe its first scene is made from." : ""}</span>
        <Button size="sm" className="ml-auto" disabled={!name || !recipe || make.isPending} onClick={() => make.mutate()}>
          {make.isPending ? "Making…" : "Make it"}
        </Button>
      </div>
      {make.isError && <p className="text-xs text-destructive">{explain(make.error).detail}</p>}
      {recipes.isError && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-destructive">
          {noRecipes(recipes.error, producer)}
          <Button size="xs" variant="outline" disabled={recipes.isFetching} onClick={() => void recipes.refetch()}>
            {recipes.isFetching ? "Asking…" : "Try again"}
          </Button>
        </p>
      )}
      <div className="grid max-h-[50vh] gap-2 overflow-y-auto sm:grid-cols-2 xl:grid-cols-4">
        {(recipes.data?.recipes ?? []).map((r) => (
          <button key={r.name} type="button" onClick={() => setRecipe(r.name)} aria-pressed={recipe === r.name} className={cn("space-y-1 rounded-lg border p-2.5 text-left transition-colors", recipe === r.name ? "border-primary bg-primary/10" : "hover:border-foreground/40")}>
            <span className="font-display block text-xl leading-none">{r.name}</span>
            <span className="line-clamp-2 text-[12px] leading-snug text-muted-foreground">{r.about}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Pick shots in the order they play, name it, make it. */
function FromShots({ producer, project, name, title, about, onDone }: { producer: ProducerSummary; project?: string; name: string; title: string; about: string; onDone: () => void }) {
  const shots = useQuery({ queryKey: ["shots", producer.id], queryFn: () => api.shots(producer.id), retry: retryReach });
  const [picked, setPicked] = useState<string[]>([]);
  const queryClient = useQueryClient();
  const make = useMutation({
    mutationFn: () => api.newComposition({ name, title, shots: picked.map((shot) => ({ producer: producer.id, shot })), about, project }),
    onSuccess: (made) => {
      void queryClient.invalidateQueries({ queryKey: ["compositions"] });
      onDone();
      window.location.hash = compositionsHref(producer.id, made.name);
    },
  });
  const [query, setQuery] = useState("");
  // Newest first; a search keeps the shots whose id or recipe has every word typed.
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const all = (shots.data?.shots ?? []).filter((s) => s.media === "clip");
  const clips = all
    .filter((s) => words.every((w) => `${s.id} ${s.recipe ?? ""} ${s.recipeLabel ?? ""}`.toLowerCase().includes(w)))
    .sort((a, b) => (b.filmedAt ?? "").localeCompare(a.filmedAt ?? ""));
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a shot by its name or recipe" aria-label="Find a shot" className="h-8 w-72" />
        <span className="tc text-[12px] text-muted-foreground">{shots.isPending ? "…" : words.length ? `${clips.length} of ${all.length}` : `${all.length} shots, newest first`}</span>
        <span className="text-xs text-muted-foreground">{picked.length ? `${picked.length} shots, in the order picked` : "Pick shots below, in the order they play."}</span>
        <Button size="sm" className="ml-auto" disabled={!name || picked.length === 0 || make.isPending} onClick={() => make.mutate()}>
          Make it
        </Button>
      </div>
      {make.isError && <p className="text-xs text-destructive">{explain(make.error).detail}</p>}
      {words.length > 0 && clips.length === 0 && <p className="text-xs text-muted-foreground">No shot matches “{query.trim()}”.</p>}
      <div className="grid max-h-[50vh] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-5 xl:grid-cols-8">
        {clips.map((s) => {
          const at = picked.indexOf(s.id);
          return (
            <button key={s.id} type="button" onClick={() => toggle(s.id)} aria-pressed={at >= 0} title={s.recipeLabel ? `${s.id} · ${s.recipeLabel}` : s.id} className={cn("relative space-y-1 rounded-lg border p-1 text-left outline-none transition-colors", at >= 0 ? "border-primary" : "hover:border-foreground/40")}>
              <img src={mediaUrl("thumb", s.producer, s.id, s.filmedAt)} alt="" loading="lazy" className="aspect-video w-full rounded object-cover" />
              <span className="tc block truncate text-[12px]">{s.id}</span>
              {at >= 0 && <span className="tc absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-full bg-primary text-[12px] text-primary-foreground">{at + 1}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
