import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { AudioLines, FileImage, ListChecks, Palette, Play, Scissors, Search, Video, Clapperboard } from "lucide-react";
import type { ProjectPick, BrandKit, FolderBrought, CompositionSummary, LibraryFolder, ProducerSummary, Recording, ShotSummary } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { PrepSheet } from "@/components/studio/prep-sheet";
import { RecordingPrepSteps } from "@/components/studio/prep-steps";
import { RecordingTracksPreview } from "@/components/studio/track-bands";
import { useCutIntoBits } from "@/components/studio/recordings-tab";
import { RunStart } from "@/components/workflows/RunStart";
import { FolderPicker } from "@/components/FolderPicker";
import { MadeBy } from "@/components/MadeBy";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, explain, mediaUrl, retryReach } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { folderProjectName, pickOf, projectsOfRecording, projectsOfShot, readableFolderTitle } from "@/lib/projects";
import { useOwnerTools } from "@/lib/owner-tools";
import { bitsStep, broughtWords, devlogsHref, distinctNames, lengthWords, prepWords, recordingInputs, sizeWords, takesOneRecording, thumbnailOf } from "@/lib/library";
import { compositionsHref, hrefTo, libraryHref, projectHref, useRoute, workflowsHref } from "@/lib/route";
import { cn } from "@/lib/utils";
import { ProducerHeader } from "./ProducerHeader";
import { emptyProducerWords } from "./producer-header";

/**
 * `#/` and `#/:library`, the home (homestudio/workflows#296): everything a composition can be cut from on one board. The rail picks a
 * source (one of the owner's footage folders or a producer), the chips a kind (recordings, shots, brand kits), and the grid shows each
 * with its prep; the side panel says what prep learned of the one picked, which compositions use it, and starts the work on it: a
 * workflow run, a new composition, its parts cut. Source, kind, search and pick ride in the address, so the back button works.
 */

type Kind = "recordings" | "shots" | "brands";
const KINDS: { id: Kind | null; label: string }[] = [
  { id: null, label: "All" },
  { id: "recordings", label: "Recordings" },
  { id: "shots", label: "Shots" },
  { id: "brands", label: "Brand kits" },
];

/** The end of the grid: its entering the view draws the next cards, so a scroll reaches the last; the button does the same for a keyboard. */
function MoreCards({ shown, total, onMore }: { shown: number; total: number; onMore: () => void }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = end.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const seen = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && onMore(), { rootMargin: "600px" });
    seen.observe(el);
    return () => seen.disconnect();
  }, [shown, onMore]);
  return (
    <div ref={end} className="flex items-center justify-center gap-3 text-xs text-muted-foreground">
      <span className="tc">
        {shown} of {total} shown
      </span>
      <Button size="sm" variant="outline" onClick={onMore}>
        Show more
      </Button>
    </div>
  );
}

type Asset =
  | { kind: "recording"; key: string; name: string; recording: Recording }
  | { kind: "shot"; key: string; name: string; shot: ShotSummary }
  | { kind: "brand"; key: string; name: string; brand: BrandKit };

/** The grid draws this many cards at first and this many more each time its end comes into view (or "Show more" is pressed). */
const SHOWN = 120;

const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
const freeName = (base: string, taken: ReadonlySet<string>) => {
  let name = slug(base) || "composition";
  for (let i = 2; taken.has(name); i++) name = `${slug(base)}-${i}`;
  return name;
};

const TONE = { ok: "text-ok", warn: "text-amber-300/90", run: "text-sky-300/90", dim: "text-muted-foreground" } as const;

const LAST_SOURCE_KEY = "homestudio.library.source";

/** Where a composition opens: a devlog (no producer) under the Recordings, else under its first producer. */
const compositionHref = (c: Pick<CompositionSummary, "name" | "producers">) => (c.producers[0] ? compositionsHref(c.producers[0], c.name) : devlogsHref(c.name));

export function LibraryView({ producers }: { producers: ProducerSummary[] }) {
  const { params } = useRoute();
  const source = params.get("source");
  const kind = params.get("kind") as Kind | null;
  const pick = params.get("pick");
  const q = params.get("q") ?? "";
  const go = (change: Record<string, string | null>) => {
    if ("source" in change) {
      try {
        if (change.source) window.localStorage.setItem(LAST_SOURCE_KEY, change.source);
        else window.localStorage.removeItem(LAST_SOURCE_KEY);
      } catch {
        // storage unavailable
      }
    }
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(change)) if (v) next.set(k, v);
    else next.delete(k);
    window.location.hash = libraryHref(next);
  };
  const restored = useRef(false);
  useEffect(() => {
    if (source) {
      restored.current = true;
      try {
        window.localStorage.setItem(LAST_SOURCE_KEY, source);
      } catch {
        // storage unavailable
      }
      return;
    }
    if (restored.current) return;
    restored.current = true;
    try {
      const stored = window.localStorage.getItem(LAST_SOURCE_KEY);
      if (stored) go({ source: stored });
    } catch {
      // storage unavailable
    }
  }, [source]);

  const { simple } = useOwnerTools();
  const [prepOpen, setPrepOpen] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects, retry: retryReach, staleTime: 15_000 });
  const projectsFor = (a: Asset): string[] => (a.kind === "recording" ? projectsOfRecording(projects.data?.projects ?? [], a.recording.path) : a.kind === "shot" ? projectsOfShot(projects.data?.projects ?? [], a.shot.producer, a.shot.id) : []);
  const library = useQuery({ queryKey: ["library"], queryFn: () => api.library(), retry: retryReach });
  const brands = useQuery({ queryKey: ["brands"], queryFn: api.brands, retry: retryReach, staleTime: 30_000 });
  const bindings = useQuery({ queryKey: ["prep", "bindings"], queryFn: api.prepBindings, retry: retryReach, staleTime: 30_000 });
  const preps = useQuery({ queryKey: ["prep", "preps"], queryFn: api.preps, retry: retryReach, staleTime: 30_000 });
  const shots = useQueries({ queries: producers.map((p) => ({ queryKey: ["shots", p.id], queryFn: () => api.shots(p.id), retry: retryReach, staleTime: 30_000 })) });
  const prepName = (id: string | null | undefined) => (id ? (preps.data?.preps.find((p) => p.id === id)?.name ?? id) : null);

  const folders = library.data?.folders ?? [];
  const sourceFolder = source?.startsWith("folder:") ? source.slice(7) : null;
  const sourceProducer = source?.startsWith("producer:") ? source.slice(9) : null;
  const recipesOf = useQuery({ queryKey: ["recipes", sourceProducer], queryFn: () => api.recipes(sourceProducer!), retry: retryReach, staleTime: 60_000, enabled: !!sourceProducer });
  const needle = q.trim().toLowerCase();
  const all: Asset[] = [
    ...(sourceProducer || (kind && kind !== "recordings")
      ? []
      : folders.filter((f) => !sourceFolder || f.name === sourceFolder).flatMap((f) => {
          const names = distinctNames(f.recordings.map((r) => r.file));
          return f.recordings.map((r): Asset => ({ kind: "recording", key: `recording:${r.path}`, name: names.get(r.file) ?? r.file, recording: r }));
        })),
    ...(source || (kind && kind !== "brands") ? [] : (brands.data?.brands ?? []).map((b): Asset => ({ kind: "brand", key: `brand:${b.id}`, name: b.name, brand: b }))),
    ...(sourceFolder || (kind && kind !== "shots")
      ? []
      : shots
          .flatMap((s) => s.data?.shots ?? [])
          .filter((s) => !sourceProducer || s.producer === sourceProducer)
          .sort((a, b) => (b.filmedAt ?? "").localeCompare(a.filmedAt ?? ""))
          .map((s): Asset => ({ kind: "shot", key: `shot:${s.producer}/${s.id}`, name: s.id, shot: s }))),
  ];
  const [shown, setShown] = useState(SHOWN);
  useEffect(() => setShown(SHOWN), [source, kind, needle]);
  const found = needle ? all.filter((a) => `${a.key} ${a.name} ${a.kind === "shot" ? (a.shot.recipeLabel ?? "") : ""}`.toLowerCase().includes(needle)) : all;
  // The pick is kept from the whole board, so a search that hides it doesn't close its panel.
  const picked = pick ? (all.find((a) => a.key === pick) ?? null) : null;

  return (
    <div className={cn("mx-auto grid max-w-[1680px] items-start gap-6 px-5 pb-24 pt-6", picked ? "lg:grid-cols-[220px_minmax(0,1fr)_360px]" : "lg:grid-cols-[220px_minmax(0,1fr)]")}>
      <nav aria-label="Sources" className="space-y-5 text-sm lg:sticky lg:top-4">
        <div className="space-y-0.5">
          <p className="legend px-2 pb-1">Folders</p>
          <RailRow on={!source} onClick={() => go({ source: null })} label="Everything" />
          {folders.map((f) => {
            const prep = prepName(bindings.data?.bindings.find((b) => b.folder === f.name)?.prep);
            return <RailRow key={f.name} on={sourceFolder === f.name} onClick={() => go({ source: `folder:${f.name}`, kind: null })} label={f.name} sub={[folderProjectName(f), prep].filter(Boolean).join(" · ") || undefined} meta={String(f.recordings.length)} action={{ label: `Prep for ${f.name}`, icon: <ListChecks className="size-3.5" />, onClick: () => setPrepOpen(true) }} />;
          })}
          {library.isError && <p className="px-2 text-xs text-destructive">The library didn't load.</p>}
          <PrepSheet open={prepOpen} onOpenChange={setPrepOpen} />
          <AddFolder startOpen={folders.length === 0 && !needle && !library.isPending && !library.isError} onAdded={(folder) => go({ source: `folder:${folder}`, kind: null })} />
        </div>
        {!simple && (
          <div className="space-y-0.5">
            <p className="legend px-2 pb-1">Producers</p>
            {producers.map((p, i) => (
              <RailRow key={p.id} on={sourceProducer === p.id} onClick={() => go({ source: `producer:${p.id}`, kind: null })} label={p.name} meta={shots[i]?.data ? String(shots[i].data.shots.length) : shots[i]?.isError ? "—" : "…"} />
            ))}
          </div>
        )}
      </nav>

      <section aria-label="Library" className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="mr-2 font-display text-5xl leading-none tracking-tight">Library</h1>
          {!simple && (
            <div role="radiogroup" aria-label="Kind" className="flex flex-wrap gap-1.5">
              {KINDS.map((k) => (
                <button
                  key={k.label}
                  type="button"
                  role="radio"
                  aria-checked={kind === k.id}
                  onClick={() => go({ kind: k.id })}
                  className={cn("rounded-full border px-3 py-1 text-xs", kind === k.id ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}
                >
                  {k.label}
                </button>
              ))}
            </div>
          )}
          <label className="relative ml-auto block w-64">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input defaultValue={q} key={q} onKeyDown={(e) => e.key === "Enter" && go({ q: e.currentTarget.value.trim() || null })} onBlur={(e) => e.target.value.trim() !== q && go({ q: e.target.value.trim() || null })} placeholder="Find by name" aria-label="Find by name" className="h-8 pl-7 text-xs md:text-xs" />
          </label>
        </div>
        {sourceProducer && producers.some((p) => p.id === sourceProducer) && <ProducerHeader producer={producers.find((p) => p.id === sourceProducer)!} />}
        {sourceFolder && folders.some((f) => f.name === sourceFolder) && <FolderProject key={sourceFolder} folder={folders.find((f) => f.name === sourceFolder)!} />}
        {found.length === 0 && !library.isPending && <p className="text-sm text-muted-foreground">{needle ? "Nothing here is called that." : sourceProducer ? emptyProducerWords(recipesOf.data?.recipes.length ?? 0) : folders.length === 0 ? "Add a folder to begin." : "Nothing here yet: pick another folder, or add one."}</p>}
        {chosen.length > 0 && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">{chosen.length} chosen</span>
            <AddToProject picks={all.filter((a) => chosen.includes(a.key)).flatMap((a) => pickOf(a) ?? [])} projects={(projects.data?.projects ?? []).flatMap((p) => p.name ?? [])} onAdded={() => setChosen([])} />
            <Button size="sm" variant="ghost" onClick={() => setChosen([])}>
              Clear
            </Button>
          </div>
        )}
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {found.slice(0, shown).map((a) => (
            <li key={a.key}>
              <AssetCard
                asset={a}
                on={a.key === pick || chosen.includes(a.key)}
                projects={projectsFor(a)}
                onPick={(e) => (a.kind !== "brand" && (e.metaKey || e.ctrlKey) ? setChosen((c) => (c.includes(a.key) ? c.filter((k) => k !== a.key) : [...c, a.key])) : go({ pick: a.key === pick ? null : a.key }))}
              />
            </li>
          ))}
        </ul>
        {found.length > shown && <MoreCards shown={shown} total={found.length} onMore={() => setShown((n) => n + SHOWN)} />}
      </section>

      {picked && (
        <aside aria-label="Picked" className="space-y-4 rounded-xl border bg-card/40 p-4 lg:sticky lg:top-4 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto">
          <Panel key={picked.key} asset={picked} projectNames={(projects.data?.projects ?? []).flatMap((p) => p.name ?? [])} />
        </aside>
      )}
    </div>
  );
}

/**
 * Add a folder from disk (homestudio/gig-stress-test#322): the path of a directory on the engine's machine, pasted, whose media files
 * are linked where they are into one folder, so a gig's 11 GB never crosses the browser. A browser never gives a page a dropped folder's path,
 * so the path is typed or picked from the engine's own list of folders (Browse, 555).
 */
function AddFolder({ onAdded, startOpen = false }: { onAdded: (folder: string) => void; startOpen?: boolean }) {
  const queryClient = useQueryClient();
  const [opened, setOpened] = useState<boolean | null>(null);
  // An empty Library opens it by itself; a person's own click on it wins either way.
  const open = opened ?? startOpen;
  const setOpen = setOpened;
  const [browsing, setBrowsing] = useState(false);
  const { simple } = useOwnerTools();
  const [path, setPath] = useState("");
  const [deep, setDeep] = useState(false);
  const [project, setProject] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<FolderBrought | null>(null);
  const [error, setError] = useState<string | null>(null);
  const choose = (next: string) => {
    if (!project || project === readableFolderTitle(path)) setProject(readableFolderTitle(next));
    setPath(next);
  };
  const add = async () => {
    setBusy(true);
    setDone(null);
    setError(null);
    try {
      const brought = await api.bringFolder({ path: path.trim(), ...(deep ? { recursive: true } : {}) });
      // Which project it is for (347); left empty, the folder's own name is its project.
      if (project.trim()) await api.setFolderProject(brought.folder, project.trim());
      setDone(brought);
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      void queryClient.invalidateQueries({ queryKey: ["library"] });
      if (brought.added.length + brought.duplicates.length > 0) onAdded(brought.folder);
    } catch (e) {
      setError(explain(e).detail);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="px-2 pt-1 text-xs">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="text-muted-foreground hover:text-foreground">
        Add a folder from disk
      </button>
      {open && (
        <form
          className="mt-1.5 space-y-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (path.trim() && !busy) void add();
          }}
        >
          {startOpen && <p className="text-sm text-foreground">Add the folder that holds your recordings.</p>}
          <div className="flex gap-1.5">
            <Input value={path} onChange={(e) => choose(e.target.value)} placeholder="/Users/you/Movies/Footage" aria-label="Path of a folder on this computer" spellCheck={false} className="tc h-8 min-w-0 flex-1 text-xs md:text-xs" />
            <Button type="button" size="sm" variant="outline" aria-expanded={browsing} onClick={() => setBrowsing(!browsing)}>
              Browse
            </Button>
          </div>
          {browsing && (
            <FolderPicker
              from={path.trim()}
              onChoose={(p) => {
                choose(p);
                setBrowsing(false);
              }}
            />
          )}
          {!simple && <Input value={project} onChange={(e) => setProject(e.target.value)} placeholder="Its project (its own name if empty)" aria-label="Project it is for" maxLength={100} className="h-8 text-xs md:text-xs" />}
          <label className="flex items-center gap-1.5 text-muted-foreground">
            <input type="checkbox" checked={deep} onChange={(e) => setDeep(e.target.checked)} /> Folders inside too
          </label>
          <Button type="submit" size="sm" disabled={busy || !path.trim()}>
            {busy ? "Adding…" : "Add the folder"}
          </Button>
          <p className="text-[11px] leading-snug text-muted-foreground">
            Browse to it, or paste its path. The files are linked where they are, not copied, and copies of one file are skipped. A browser never gives a page a folder's path, so a drop can't fill this.
          </p>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          {done && (
            <div role="status" className="space-y-1">
              <p>{broughtWords(done)}</p>
              {done.refused.length > 0 && (
                <ul className="space-y-0.5 text-destructive">
                  {done.refused.slice(0, 6).map((r) => (
                    <li key={r.file} className="break-words">
                      {r.file}: {r.why}
                    </li>
                  ))}
                  {done.refused.length > 6 && <li>and {done.refused.length - 6} more</li>}
                </ul>
              )}
            </div>
          )}
        </form>
      )}
    </div>
  );
}

/**
 * The project a picked folder is in (gig-stress-test 347): the one set, else the folder's own name. Its recordings, and the compositions made
 * of them that name no project of their own, are in it. Set here, or taken off ("Use the folder's name").
 */
function FolderProject({ folder }: { folder: LibraryFolder }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(folder.project ?? folder.name);
  const project = folder.project ?? folder.name;
  const save = useMutation({
    mutationFn: (to: string | null) => api.setFolderProject(folder.name, to),
    onSuccess: () => {
      for (const key of ["library", "compositions", "projects"]) void queryClient.invalidateQueries({ queryKey: [key] });
      setEditing(false);
    },
  });
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card/40 px-3 py-2 text-sm">
      <span className="text-muted-foreground">
        <span className="tc">{folder.name}</span> is in project
      </span>
      {editing ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) save.mutate(name.trim() === folder.name ? null : name.trim());
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} aria-label="Project" maxLength={100} autoFocus className="h-8 w-56 text-sm" />
          <Button type="submit" size="sm" disabled={!name.trim() || save.isPending}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
          {folder.project && (
            <Button type="button" size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate(null)}>
              Use the folder’s name
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <>
          <a href={projectHref(project)} className="font-medium hover:text-primary">
            {project}
          </a>
          {!folder.project && <span className="text-xs text-muted-foreground">(its own name)</span>}
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            Change project…
          </Button>
        </>
      )}
      {save.isError && <span className="w-full text-xs text-destructive">{explain(save.error).detail}</span>}
      {/* What last set its project or prep (352). */}
      {folder.madeBy && <MadeBy madeBy={folder.madeBy} verb="Set" className="w-full" />}
    </div>
  );
}

function RailRow({ on, onClick, label, sub, meta, action }: { on: boolean; onClick: () => void; label: string; sub?: string; meta?: string; action?: { label: string; icon: ReactNode; onClick: () => void } }) {
  const row = (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn("flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left", on ? "bg-accent text-foreground" : "text-foreground/90 hover:bg-accent/50")}>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {sub && <span className="block truncate text-[11px] text-muted-foreground">{sub}</span>}
      </span>
      {meta && <span className="tc shrink-0 text-[11px] text-muted-foreground">{meta}</span>}
    </button>
  );
  if (!action) return row;
  // A button beside the row, not inside it: a folder's Prep opens its sheet.
  return (
    <div className="flex items-center gap-0.5">
      {row}
      <button type="button" onClick={action.onClick} aria-label={action.label} title={action.label} className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-accent/50 hover:text-foreground">
        {action.icon}
      </button>
    </div>
  );
}

/** Puts the picks into a project: the few existing ones, or a new one made first. */
function AddToProject({ picks, projects, onAdded }: { picks: ProjectPick[]; projects: string[]; onAdded?: () => void }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [making, setMaking] = useState(false);
  const [name, setName] = useState("");
  const add = useMutation({
    mutationFn: async ({ to, create }: { to: string; create: boolean }) => {
      if (create) await api.newProject(to);
      return api.projectPicks(to, { add: picks });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      setOpen(false);
      setMaking(false);
      setName("");
      onAdded?.();
    },
  });
  return (
    <div className="relative">
      <Button size="sm" variant="outline" className="w-full" disabled={picks.length === 0 || add.isPending} onClick={() => setOpen(!open)}>
        Add to project
      </Button>
      {open && (
        <div role="menu" className="absolute z-10 mt-1 w-56 space-y-0.5 rounded-lg border bg-popover p-1 text-sm shadow-md">
          {projects.slice(0, 6).map((p) => (
            <button key={p} type="button" role="menuitem" className="block w-full truncate rounded px-2 py-1 text-left hover:bg-accent" onClick={() => add.mutate({ to: p, create: false })}>
              {p}
            </button>
          ))}
          {making ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim()) add.mutate({ to: name.trim(), create: true });
              }}
            >
              <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="New project" maxLength={100} autoFocus className="h-8 text-xs md:text-xs" />
            </form>
          ) : (
            <button type="button" role="menuitem" className="block w-full rounded px-2 py-1 text-left text-muted-foreground hover:bg-accent" onClick={() => setMaking(true)}>
              New project…
            </button>
          )}
          {add.isError && <p role="alert" className="px-2 text-xs text-destructive">{explain(add.error).detail}</p>}
        </div>
      )}
    </div>
  );
}

const KIND_WORD = { recording: "Recording", shot: "Shot", brand: "Brand kit" } as const;

const FAILED_THUMBS_KEY = "homestudio.library.failed-thumbs";

/** Thumbnail URLs that answered 404 in this session, so a remount or revisit shows the placeholder without asking again. */
const failedThumbs = new Set<string>(
  (() => {
    try {
      const raw = typeof window !== "undefined" ? window.sessionStorage.getItem(FAILED_THUMBS_KEY) : null;
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  })(),
);

function markThumbFailed(src: string): void {
  failedThumbs.add(src);
  try {
    window.sessionStorage.setItem(FAILED_THUMBS_KEY, JSON.stringify([...failedThumbs]));
  } catch {
    // storage unavailable
  }
}

function Thumb({ src, brand, fallback }: { src: string; brand?: boolean; fallback: ReactNode }) {
  const [failed, setFailed] = useState(() => failedThumbs.has(src));
  if (failed || failedThumbs.has(src)) return <>{fallback}</>;
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      onError={() => {
        markThumbFailed(src);
        setFailed(true);
      }}
      className={cn("size-full", brand ? "object-contain p-4" : "object-cover")}
    />
  );
}

function AssetCard({ asset: a, on, onPick, projects }: { asset: Asset; on: boolean; onPick: (e: MouseEvent) => void; projects: string[] }) {
  const picture =
    a.kind === "recording" ? thumbnailOf(a.recording) : a.kind === "shot" ? (a.shot.media !== "none" ? mediaUrl("thumb", a.shot.producer, a.shot.id, a.shot.filmedAt) : null) : a.brand.picture ? api.brandPicture(a.brand.id) : null;
  const seconds = a.kind === "recording" ? a.recording.seconds : a.kind === "shot" ? a.shot.durationSeconds : null;
  const Icon = a.kind === "brand" ? Palette : a.kind === "shot" ? Clapperboard : a.recording.kind === "audio" ? AudioLines : a.recording.kind === "image" ? FileImage : Video;
  const status =
    a.kind === "recording"
      ? prepWords(a.recording)
      : a.kind === "shot"
        ? { text: `${a.shot.producer}${a.shot.recipeLabel ? ` · ${a.shot.recipeLabel}` : ""}${a.shot.filmedAt ? ` · ${relativeTime(a.shot.filmedAt)}` : ""}`, tone: "dim" as const }
        : { text: a.brand.tagline ?? a.brand.fonts.display, tone: "dim" as const };
  const peaks = a.kind === "recording" && a.recording.kind === "audio" && !!a.recording.prep?.steps.some((st) => st.capability === "peaks" && st.state === "done");
  const badge = "tc absolute rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white";
  const placeholder = (
    <div className="grid size-full place-items-center text-muted-foreground/60">
      <Icon className="size-7" strokeWidth={1.25} />
    </div>
  );
  return (
    <div className="space-y-1">
    <button type="button" aria-pressed={on} onClick={onPick} className="group block w-full space-y-2 rounded-xl text-left outline-none ring-offset-2 ring-offset-background focus-visible:ring-2 focus-visible:ring-ring">
      <div className={cn("relative aspect-video overflow-hidden rounded-xl border bg-muted/40 transition-colors group-hover:border-primary", on && "border-primary")} style={a.kind === "brand" ? { background: `linear-gradient(135deg, ${a.brand.colours.background}, ${a.brand.colours.backgroundTo ?? a.brand.colours.background})` } : undefined}>
        {picture ? (
          <Thumb src={picture} brand={a.kind === "brand"} fallback={placeholder} />
        ) : peaks && a.kind === "recording" ? (
          <Waveform rec={a.recording.path} glyph={<Icon className="size-7" strokeWidth={1.25} />} />
        ) : (
          placeholder
        )}
        <span className={cn(badge, "left-2 top-2")}>{KIND_WORD[a.kind]}</span>
        {seconds !== null && seconds !== undefined && <span className={cn(badge, "bottom-2 right-2")}>{lengthWords(seconds)}</span>}
      </div>
      <div className="px-0.5">
        <p className="truncate text-sm font-medium group-hover:text-primary" title={a.key.slice(a.key.indexOf(":") + 1)}>
          {a.name}
        </p>
        <p className={cn("tc truncate text-[11px]", TONE[status.tone])}>{status.text}</p>
      </div>
    </button>
    {projects.length > 0 && (
      <div className="flex flex-wrap gap-1 px-0.5">
        {projects.map((p) => (
          <a key={p} href={projectHref(p)} className="tc rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground hover:border-primary hover:text-foreground">
            {p}
          </a>
        ))}
      </div>
    )}
    </div>
  );
}

/** An audio recording's own sound as bars across its card, from the peaks its prep kept; the glyph while they load or when there are none. */
function Waveform({ rec, glyph }: { rec: string; glyph: ReactNode }) {
  const peaks = useQuery({ queryKey: ["peaks", rec], queryFn: () => api.recordingPeaks(rec), retry: false, staleTime: Infinity });
  if (!peaks.data?.peaks.length) return <div className="grid size-full place-items-center text-muted-foreground/60">{glyph}</div>;
  const { peaks: p } = peaks.data;
  const BARS = 96;
  // Each bar is its slice's mean, scaled to the loudest bar: a bar's max saturates on speech, drawing a solid block.
  const means = Array.from({ length: BARS }, (_, b) => {
    const slice = p.slice(Math.floor((b * p.length) / BARS), Math.max(Math.floor((b * p.length) / BARS) + 1, Math.floor(((b + 1) * p.length) / BARS)));
    return slice.reduce((sum, v) => sum + Math.max(0, v), 0) / slice.length;
  });
  const loudest = Math.max(...means) || 1;
  const bars = means.map((v, b) => {
    const h = Math.max(0.5, (v / loudest) * 12);
    return `M${b + 0.5} ${20 - h}V${20 + h}`;
  });
  return (
    <svg viewBox={`0 0 ${BARS} 40`} preserveAspectRatio="none" className="size-full p-3 text-muted-foreground/50" role="img" aria-label="Its sound">
      <path d={bars.join("")} stroke="currentColor" strokeWidth="0.7" />
    </svg>
  );
}

/** The compositions that play it: each one's scenes at any depth, and its sound (a recording's voice or music), read from its details, which the studio caches under the same key. */
function useUsedIn(asset: Asset): { list: CompositionSummary[] | null; failed: boolean } {
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  // ponytail: a recording reads every composition's details (40 today); an engine route answering "used in" is the ceiling past a few hundred.
  const candidates = asset.kind === "brand" ? [] : (compositions.data ?? []).filter((c) => (asset.kind === "recording" || (c.shots > 0 && c.producers.includes(asset.shot.producer))));
  const details = useQueries({ queries: candidates.map((c) => ({ queryKey: ["composition", c.name], queryFn: () => api.composition(c.name), retry: retryReach, staleTime: 60_000, refetchOnWindowFocus: false })) });
  if (!compositions.data || details.some((d) => d.isPending)) return { list: null, failed: compositions.isError };
  const plays = (i: number) =>
    placedLeaves(details[i]!.data?.shotsInOrder ?? []).some((s) => (asset.kind === "recording" ? s.recording === asset.recording.path : asset.kind === "shot" && s.producer === asset.shot.producer && s.shot === asset.shot.id)) ||
    (asset.kind === "recording" && !!details[i]!.data?.audio.clips.some((c) => c.recording === asset.recording.path));
  return { list: candidates.filter((_, i) => plays(i)), failed: details.some((d) => d.isError) };
}

/** What each prep step found, over the recording's length (the studio's bands), and the same full width to read it. */
function PrepFound({ recording: r }: { recording: Recording }) {
  const { simple } = useOwnerTools();
  const [wide, setWide] = useState(false);
  return (
    <div className="space-y-1">
      <RecordingTracksPreview recording={r.path} />
      <Button variant="ghost" size="sm" className="h-6 w-full text-[11px] text-muted-foreground" onClick={() => setWide(true)}>
        Open full width
      </Button>
      <Dialog open={wide} onOpenChange={setWide}>
        <DialogContent className="max-w-[95vw] sm:max-w-[95vw]">
          <DialogHeader>
            <DialogTitle>{simple ? "About this video" : "What prep learned"}</DialogTitle>
            <DialogDescription>{r.file}</DialogDescription>
          </DialogHeader>
          <RecordingTracksPreview recording={r.path} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Panel({ asset: a, projectNames }: { asset: Asset; projectNames: string[] }) {
  const { simple } = useOwnerTools();
  const used = useUsedIn(a);
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach, staleTime: 30_000 });
  const queryClient = useQueryClient();
  const [note, setNote] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [running, setRunning] = useState(false);
  const { cut, cutting, dialog } = useCutIntoBits(setNote);
  // A brand kit is used by the workflows whose steps name it; a composition keeps its look's words, not the kit's id.
  const brandUsers = a.kind === "brand" ? (workflows.data ?? []).filter((w) => w.nodes.some((n) => n.params?.brand === a.brand.id)) : [];
  // A recording's Run list: only the workflows whose open input is one recording (493), grouped by tag. Check a clip takes a cut, so a recording with none is told where to make one.
  const runnable = (workflows.data ?? []).filter(takesOneRecording);
  const cuts = useQuery({ queryKey: ["cuts", a.kind === "recording" ? a.recording.path : ""], queryFn: () => api.cuts(a.kind === "recording" ? a.recording.path : ""), retry: retryReach, staleTime: 30_000, enabled: a.kind === "recording" && !a.recording.missing });

  // A new composition of it alone, named for it and free, which then opens.
  const make = async () => {
    setMaking(true);
    setNote(null);
    try {
      const taken = new Set((await api.compositions()).map((c) => c.name));
      if (a.kind === "recording") {
        const r = a.recording;
        const made = await api.newComposition({ name: freeName(r.file.replace(/\.[^.]+$/, ""), taken), title: r.file.replace(/\.[^.]+$/, ""), shots: [], width: r.width ?? 1920, height: r.height ?? 1080 });
        await api.addRecording(made.name, r.path);
        window.location.hash = devlogsHref(made.name);
      } else if (a.kind === "shot") {
        const made = await api.newComposition({ name: freeName(a.shot.name, taken), shots: [{ producer: a.shot.producer, shot: a.shot.id }], producer: a.shot.producer });
        window.location.hash = compositionsHref(a.shot.producer, made.name);
      }
      void queryClient.invalidateQueries({ queryKey: ["compositions"] });
    } catch (error) {
      setNote(explain(error).detail);
    } finally {
      setMaking(false);
    }
  };

  return (
    <>
      <div>
        <p className="legend">{KIND_WORD[a.kind]}</p>
        <h2 className="break-words font-display text-2xl leading-tight tracking-tight">{a.name}</h2>
        <p className="tc mt-1 text-[11px] text-muted-foreground">
          {a.kind === "recording" && [a.recording.folder, a.recording.seconds !== null && lengthWords(a.recording.seconds), a.recording.width && `${a.recording.width}×${a.recording.height}`, sizeWords(a.recording.size)].filter(Boolean).join(" · ")}
          {a.kind === "shot" && [a.shot.producer, a.shot.recipeLabel, a.shot.durationSeconds !== null && lengthWords(a.shot.durationSeconds), a.shot.filmedAt && `filmed ${relativeTime(a.shot.filmedAt)}`].filter(Boolean).join(" · ")}
          {a.kind === "brand" && a.brand.tagline}
        </p>
      </div>

      <section aria-label={simple ? "About this video" : "What prep learned"} className="space-y-2 rounded-lg border bg-background/40 p-3">
        <p className="legend">{a.kind === "brand" ? "What it holds" : simple ? "About this video" : "What prep learned"}</p>
        {a.kind === "recording" &&
          (a.recording.missing ? (
            <p className="text-xs text-destructive">Its original is gone.</p>
          ) : (
            <>
              <RecordingPrepSteps recording={a.recording} />
              {/* What each step found, over the recording's length: the words, laughter, speakers, people and sections, the bands the studio shows. */}
              {a.recording.prep && <PrepFound recording={a.recording} />}
            </>
          ))}
        {a.kind === "shot" && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-muted-foreground">recipe</dt>
            <dd>{a.shot.recipeLabel ?? a.shot.recipe ?? "—"}</dd>
            <dt className="text-muted-foreground">data track</dt>
            <dd>{a.shot.hasData ? "yes" : "none"}</dd>
            <dt className="text-muted-foreground">review</dt>
            <dd>{a.shot.review}</dd>
            {a.shot.take && (
              <>
                <dt className="text-muted-foreground">take</dt>
                <dd>{a.shot.take}</dd>
              </>
            )}
          </dl>
        )}
        {a.kind === "brand" && (
          <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1 text-xs">
            <dt className="text-muted-foreground">colours</dt>
            <dd className="flex gap-1">
              {Object.entries(a.brand.colours).map(([k, c]) => (
                <span key={k} title={`${k} ${c}`} className="size-4 rounded-sm border" style={{ background: c }} />
              ))}
            </dd>
            <dt className="text-muted-foreground">font</dt>
            <dd>{Object.values(a.brand.fonts).join(", ")}</dd>
            <dt className="text-muted-foreground">call to action</dt>
            <dd>{a.brand.call ?? "none"}</dd>
            <dt className="text-muted-foreground">picture</dt>
            <dd>{a.brand.picture ? "set" : "none"}</dd>
          </dl>
        )}
      </section>

      <section aria-label="Used in" className="space-y-1">
        <p className="legend">Used in</p>
        {a.kind === "brand" ? (
          brandUsers.length > 0 ? (
            brandUsers.map((w) => (
              <a key={w.id} href={workflowsHref(w.id)} className="block truncate text-sm text-primary underline-offset-4 hover:underline">
                {w.name} (workflow)
              </a>
            ))
          ) : (
            <p className="text-xs text-muted-foreground">{workflows.data ? "No workflow names it yet." : "…"}</p>
          )
        ) : used.list === null ? (
          <p className="text-xs text-muted-foreground">{used.failed ? (simple ? "The shows didn't load." : "The compositions didn't load.") : (simple ? "Reading the shows…" : "Reading the compositions…")}</p>
        ) : used.list.length === 0 ? (
          <p className="text-xs text-muted-foreground">{simple ? "Not used in a show yet." : "No composition plays it yet."}</p>
        ) : (
          used.list.map((c) => (
            <a key={c.name} href={compositionHref(c)} className="block truncate text-sm text-primary underline-offset-4 hover:underline">
              {c.title}
            </a>
          ))
        )}
        {used.failed && used.list && <p className="text-[11px] text-muted-foreground">{simple ? "Some shows didn't load, so this may miss one." : "Some compositions didn't load, so this may miss one."}</p>}
      </section>

      {a.kind !== "brand" && (
        <section aria-label="Actions" className="space-y-2">
          {a.kind === "recording" && !a.recording.missing && a.recording.kind !== "image" && (
            <div className="space-y-1.5 rounded-lg border p-3">
              <p className="legend">{simple ? "Find clips" : "Run a workflow on it"}</p>
              {/* One Run button (499): the Run picker holds the workflows whose open input is one recording, by tag, and opens the picked one's Run sheet with this recording in. */}
              <Button variant="outline" className="w-full" disabled={!workflows.data || runnable.length === 0} onClick={() => setRunning(true)}>
                <Play className="size-4" /> {simple ? "Find clips…" : "Run…"}
              </Button>
              <RunStart
                title={simple ? `Find clips in ${a.name}` : `Run a workflow on ${a.name}`}
                about={simple ? "Pick one to start with this video." : "Pick one. Its Run sheet opens with this recording already in."}
                fits={takesOneRecording}
                inputOf={(w) => recordingInputs(w.inputs, a.recording.path)}
                empty={simple ? "Nothing to run on a video yet." : "No workflow takes a recording yet."}
                open={running}
                onOpenChange={setRunning}
              />
              {workflows.data && runnable.length === 0 && <p className="text-xs text-muted-foreground">{simple ? "Nothing to run on a video yet." : "No workflow takes a recording yet."}</p>}
              {cuts.data && cuts.data.ranges.length === 0 && <p className="text-[11px] text-muted-foreground">{simple ? "No clips yet. Press Find clips." : "No cuts yet: Run… Find moments on it first, then Check a clip can use one."}</p>}
            </div>
          )}
          {a.kind === "shot" && (
            <Button asChild variant="outline" className="w-full">
              <a href={hrefTo(a.shot.producer, a.shot.id)}>Open the shot</a>
            </Button>
          )}
          {(a.kind === "shot" || a.recording.kind !== "image") && (
            <Button variant="outline" className="w-full" disabled={making} onClick={() => void make()}>
              {making ? "Making…" : simple ? "New show from it" : "New composition from it"}
            </Button>
          )}
          {a.kind === "recording" && bitsStep(a.recording) && !a.recording.missing && (
            <Button variant="outline" className="w-full" disabled={cutting !== null} onClick={() => void cut(a.recording, a.name)}>
              <Scissors className="size-4" /> {cutting ? "Cutting…" : "Cut into parts"}
            </Button>
          )}
          {pickOf(a) && <AddToProject picks={[pickOf(a)!]} projects={projectNames} />}
          {dialog}
          {note && (
            <p role="alert" className="text-xs text-destructive">
              {note}
            </p>
          )}
        </section>
      )}
    </>
  );
}
