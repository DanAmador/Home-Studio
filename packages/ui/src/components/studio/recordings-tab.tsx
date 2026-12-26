import { useRef, useState, type DragEvent, type MouseEvent, type PointerEvent } from "react";
import { useDraggable } from "@dnd-kit/core";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { AudioLines, AudioWaveform, FileImage, Link2, ListChecks, MoreHorizontal, Plus, RotateCw, Scissors, Trash2, Video } from "lucide-react";
import type { CompositionDetail, Recording, Workflow, WorkflowRun } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ask, tell } from "@/lib/dialogs";
import { api, explain, retryReach } from "@/lib/api";
import { asksMoreThanRecording, projectScope, bitsStep, cutWorkflowFor, folderFor, hasFiles, isRecordingFile, lengthWords, recordingInputs, searchFolders, sizeWords, staleSteps, thumbnailOf } from "@/lib/library";
import { queuedWords } from "@/lib/prep";
import { cn } from "@/lib/utils";
import { LibraryReading } from "@/components/LibraryReading";
import { RunSheet } from "@/components/workflows/RunDialog";
import { useShows } from "@/components/workflows/shows";
import { landingHref } from "@/components/workflows/runs";
import { PrepSheet } from "./prep-sheet";
import { RecordingPrepSteps } from "./prep-steps";
import { Button, Field, Notice } from "@/components/parts";
import { PanelMenu } from "./panel-menu";
import { useSimpleShow } from "./studio-context";
import { type DragData, useStudioDnd } from "./timeline-dnd";
import { hasTracks, RecordingTracksPreview } from "./track-bands";
import { bringFiles, type PutIn } from "./use-put-in";

/**
 * Media's files (editor-by-hand 849): a search, one Add button for everything that comes in, and each file with its
 * picture, full name and length. What is used rarely sits behind the panel's ⋯: the whole library, Media's other
 * lists, preps and the folder files are brought into (one named after the composition unless another is typed). A file
 * drags to where it is wanted on the timeline, and + puts it in at the playhead, by reference (editor-by-hand 837); a
 * click picks one, ⌘ and ⇧ more, which go in together in the list's order. Files dropped on the list come in too.
 * A recording's row ⋯ has Cut into parts, which runs a cut workflow on it and opens the run's Cuts board (Claude's
 * `cut_bits` makes the old sections-only composition), its prep's steps with a re-run for each, and the tracks its
 * prep made (prep-recipes#161).
 */

/** Files brought into the library under a folder, one after the other. */
function useBringIn(composition: string) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const bring = async (files: File[], folder: string | null) => {
    const media = files.filter((f) => isRecordingFile(f.name));
    const refused = files.length - media.length;
    setSaid(refused > 0 && media.length === 0 ? `${files.length === 1 ? files[0]!.name : `${refused} files`} isn't footage, sound or a picture the library takes.` : null);
    if (!media.length) return;
    const { problems } = await bringFiles(media, folderFor(composition, folder), (nth) => setBusy(`Bringing in ${media[nth]!.name}${media.length > 1 ? ` (${nth + 1} of ${media.length})` : ""}…`));
    void queryClient.invalidateQueries({ queryKey: ["library"] });
    setBusy(null);
    if (problems.length) setSaid(problems.join(" "));
    else if (refused > 0) setSaid(`${refused} of the files weren't footage, sound or a picture, and were left.`);
  };
  return { bring, busy, said };
}

/**
 * Cut into parts (358): a recording's whole units found and marked as cuts by a workflow run on it: Recording → cuts, or the
 * workflow its prep recipe calls for (`cutWorkflowFor`: Comedian set for a stand-up set), whose cuts land as ranges of the recording's source
 * on the run's Cuts board, where it opens. One that asks for more than a recording at Run (a cast) opens its Run dialog with the recording
 * already in, which `dialog` draws: render it beside the button. A prep out of date is run again by the workflow's own prep step
 * (cached by what each step read), only once the owner says so. `say` gets what went wrong, or null as a cut starts.
 * The old sections-only cut stays for Claude as `cut_bits`. The Library's side panel cuts the same way.
 */
export function useCutIntoBits(say: (note: string | null) => void) {
  const queryClient = useQueryClient();
  const shows = useShows();
  const [cutting, setCutting] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ workflow: Workflow; recording: string } | null>(null);
  const land = (workflow: string, run: WorkflowRun) => {
    setAsking(null);
    void queryClient.invalidateQueries({ queryKey: ["workflow-runs"] });
    window.location.hash = landingHref(workflow, run, shows);
  };
  const cut = async (r: Recording, shown: string) => {
    const out = staleSteps(r);
    if (out.length > 0 && !(await ask(`${r.file} needs getting ready again (${out.join(", ")}). Cutting gets it ready again, which asks Claude for the parts again, and they may change. Go on?`, "Get ready and cut"))) return;
    setCutting(r.path);
    say(null);
    try {
      const id = cutWorkflowFor(r.prep?.recipe);
      const workflows = await queryClient.fetchQuery({ queryKey: ["workflows"], queryFn: api.workflows, staleTime: 30_000 });
      const workflow = workflows.find((w) => w.id === id);
      if (!workflow) throw new Error(`The ${id} workflow isn't here, so ${shown} can't be cut into parts.`);
      if (asksMoreThanRecording(workflow.inputs)) {
        setAsking({ workflow, recording: r.path });
        return;
      }
      land(workflow.id, await api.runWorkflow(workflow.id, { input: recordingInputs(workflow.inputs, r.path) }));
    } catch (error) {
      say(explain(error).detail);
    } finally {
      setCutting(null);
    }
  };
  const dialog = asking && (
    <RunSheet key={asking.workflow.id + asking.recording} workflow={asking.workflow} input={recordingInputs(asking.workflow.inputs, asking.recording)} open onOpenChange={(o) => !o && setAsking(null)} onRun={(run) => land(asking.workflow.id, run)} />
  );
  return { cut, cutting, dialog };
}

/** Each folder's videos, a folder without one left out. */
export const videosOf = <F extends { recordings: Recording[] }>(folders: readonly F[]): F[] => folders.map((f) => ({ ...f, recordings: f.recordings.filter((r) => r.kind === "video") })).filter((f) => f.recordings.length > 0);
const isVideoFile = (f: File) => f.type.startsWith("video/") || /\.(mkv|mov|mp4|m4v|webm|avi)$/i.test(f.name);

/** With no `detail` it is the library on its own (the Recordings page): nothing to add to, files filed in `inbox` unless another folder is typed. */
export function RecordingsTab({ detail, putIn, lists = [], onShow }: { detail: CompositionDetail | null; putIn?: PutIn; /** Media's other lists, offered in the ⋯. */ lists?: readonly { id: string; label: string }[]; onShow?: (list: string) => void }) {
  const library = useQuery({ queryKey: ["library"], queryFn: () => api.library(), retry: retryReach });
  const queryClient = useQueryClient();
  const [q, setQ] = useState("");
  const [folder, setFolder] = useState("");
  const [over, setOver] = useState(false);
  // The recordings whose tracks are shown under their rows, and those whose prep steps are.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [stepsOpen, setStepsOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [prepOpen, setPrepOpen] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const bindings = useQuery({ queryKey: ["prep", "bindings"], queryFn: api.prepBindings, retry: retryReach, staleTime: 30_000 });
  const preps = useQuery({ queryKey: ["prep", "preps"], queryFn: api.preps, retry: retryReach, staleTime: 30_000 });
  const input = useRef<HTMLInputElement>(null);
  // A comedian's show lists its videos only; its sounds are in Audio.
  const simpleShow = useSimpleShow();
  const [note, setNote] = useState<string | null>(null);
  const { cut, cutting, dialog } = useCutIntoBits(setNote);
  // The folder's prep run again on the recordings it left out of date, once the owner has seen which steps that runs.
  const rerun = async (folder: string, out: Recording[]) => {
    const steps = [...new Set(out.flatMap(staleSteps))];
    const bits = out.some((r) => bitsStep(r));
    if (!(await ask(`Run ${steps.join(", ")} again on ${out.length} ${out.length === 1 ? "recording" : "recordings"} in ${folder}?${bits ? " What comes after runs again too, so Claude is asked for the parts again and they may change; compositions already made from them stay as they are." : ""}`, "Run again"))) return;
    setNote(null);
    try {
      const answer = await api.prepFolder(folder);
      setNote(queuedWords({ queued: answer.queued.length, current: answer.current.length }));
      void queryClient.invalidateQueries({ queryKey: ["library"] });
    } catch (error) {
      setNote(explain(error).detail);
    }
  };
  const home = detail?.name ?? "inbox";
  const { bring, busy, said } = useBringIn(home);
  const editable = detail ? !detail.source : false;
  // A composition in a project lists that project's footage (its picks, its folders, what its compositions play); a switch shows the whole library.
  // Its project is the one that lists it: set on it, or put there by its footage's folder or producer (`detail.project` is only the first).
  const [whole, setWhole] = useState(false);
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.projects(), retry: retryReach, staleTime: 15_000, enabled: !!detail });
  const summary = detail ? (projects.data?.projects.find((p) => p.name !== null && p.compositions.includes(detail.name)) ?? null) : null;
  const project = summary?.name ?? null;
  const siblings = useQueries({
    queries: (summary?.compositions ?? [])
      .filter((n) => n !== detail?.name)
      .map((n) => ({ queryKey: ["composition", n], queryFn: () => api.composition(n), staleTime: 30_000, retry: retryReach })),
  });
  const played = new Set<string>();
  for (const s of detail ? placedLeaves(detail.shotsInOrder) : []) if (s.recording) played.add(s.recording);
  for (const q of siblings) for (const s of q.data ? placedLeaves(q.data.shotsInOrder) : []) if (s.recording) played.add(s.recording);
  const scoped = !!summary && !whole;
  const all = library.data?.folders ?? [];
  const inScope = summary ? projectScope(all, summary, played) : all;
  const inView = scoped ? inScope : all;
  const listed = simpleShow ? videosOf(inView) : inView;
  const folders = searchFolders(listed, q);
  const total = listed.reduce((n, f) => n + f.recordings.length, 0);
  const projectOwn = new Set(inScope.flatMap((f) => f.recordings.map((r) => r.path)));
  // Recordings taken from the whole library that the project doesn't hold yet are picked into it, then put on the composition.
  const ready = (recordings: readonly Recording[]) => async () => {
    const add = recordings.filter((r) => !projectOwn.has(r.path)).map((r) => ({ kind: "recording" as const, recording: r.path }));
    if (!summary?.name || !add.length) return true;
    try {
      await api.projectPicks(summary.name, { add });
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      return true;
    } catch (error) {
      setNote(explain(error).detail);
      return false;
    }
  };
  // Picked here: they go in together, in the list's order.
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const lastPicked = useRef<string | null>(null);
  const inOrder = folders.flatMap((f) => f.recordings);
  const pick = (path: string, e: MouseEvent) => {
    const paths = inOrder.map((r) => r.path);
    const [from, to] = [paths.indexOf(lastPicked.current ?? ""), paths.indexOf(path)].sort((a, b) => a - b) as [number, number];
    if (e.shiftKey && from >= 0) return setPicked(new Set([...(e.metaKey || e.ctrlKey ? picked : []), ...paths.slice(from, to + 1)]));
    lastPicked.current = path;
    const next = new Set(e.metaKey || e.ctrlKey ? picked : []);
    if (!((e.metaKey || e.ctrlKey || picked.size === 1) && picked.has(path) && (next.delete(path), true))) next.add(path);
    setPicked(next);
  };
  const together = (r: Recording) => (picked.has(r.path) ? inOrder.filter((x) => picked.has(x.path) && canGoIn(x)) : [r]);
  const drop = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setOver(false);
    const files = [...e.dataTransfer.files];
    const wanted = simpleShow ? files.filter(isVideoFile) : files;
    if (wanted.length < files.length) setNote("Only videos go here. Sounds go in Audio.");
    if (wanted.length > 0) void bring(wanted, folder);
  };
  const browse = () => input.current?.click();
  const clear = () => setQ("");
  // Everything that comes in, behind one button; with nowhere else to take it from, it opens the file picker at once.
  const addButton = (
    <Button className="shrink-0" disabled={busy !== null} onClick={scoped ? undefined : browse}>
      <Plus className="size-4" /> Add
    </Button>
  );
  const add = scoped ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{addButton}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuItem onSelect={browse}>From this Mac</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setWhole(true)}>From your library</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    addButton
  );
  const stale = listed.map((f) => ({ name: f.name, out: f.recordings.filter((r) => staleSteps(r).length > 0) })).filter((f) => f.out.length > 0);
  return (
    <div
      className={cn("min-h-full space-y-3 p-3", over && "bg-primary/10 ring-1 ring-inset ring-primary/60")}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
    >
      <PanelMenu label="More for Media">
        {summary && (
          <DropdownMenuCheckboxItem checked={whole} onCheckedChange={setWhole}>
            Whole library
          </DropdownMenuCheckboxItem>
        )}
        {lists.map((l) => (
          <DropdownMenuItem key={l.id} inset={!!summary} onSelect={() => onShow?.(l.id)}>
            {l.label}
          </DropdownMenuItem>
        ))}
        {!simpleShow && (
          <>
            {(summary || lists.length > 0) && <DropdownMenuSeparator />}
            <DropdownMenuItem onSelect={() => setPrepOpen(true)}>
              <ListChecks /> Get files ready
            </DropdownMenuItem>
            <DropdownMenuCheckboxItem checked={choosing} onCheckedChange={setChoosing}>
              Choose the folder
            </DropdownMenuCheckboxItem>
          </>
        )}
        {stale.map((f) => (
          <DropdownMenuItem key={f.name} onSelect={() => void rerun(f.name, f.out)}>
            <RotateCw /> {simpleShow ? `Update (${f.out.length} ${f.out.length === 1 ? "video" : "videos"})` : `Get ready again (${f.name}, ${f.out.length})`}
          </DropdownMenuItem>
        ))}
      </PanelMenu>
      <PrepSheet open={prepOpen} onOpenChange={setPrepOpen} />
      <input ref={input} type="file" accept={simpleShow ? "video/*,.mkv,.mov" : "video/*,audio/*,image/*,.mkv,.mov"} multiple hidden onChange={(e) => e.target.files && void bring([...e.target.files], folder).then(() => (e.target.value = ""))} />
      {total > 0 && (
        <div className="flex items-end gap-2">
          <Field label={simpleShow ? "Find a video" : "Find a file"} value={q} onChange={(e) => setQ(e.target.value)} />
          {add}
        </div>
      )}
      {choosing && (
        <>
          <Field label="Folder to bring files into" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={folderFor(home, null)} list="library-folders" />
          <datalist id="library-folders">
            {all.map((f) => (
              <option key={f.name} value={f.name} />
            ))}
          </datalist>
        </>
      )}
      {busy && (
        <p role="status" className="type-small text-muted-foreground [overflow-wrap:anywhere]">
          {busy}
        </p>
      )}
      {said && (
        <p role="status" className="type-small text-destructive">
          {said}
        </p>
      )}
      {note && (
        <p role="status" className="type-small text-muted-foreground">
          {note}
        </p>
      )}
      {dialog}
      {library.isError && <Notice title="The files didn't load." error action={<Button onClick={() => void library.refetch()}>Try again</Button>} />}
      {library.isPending && <LibraryReading />}
      {library.data && total === 0 && <Notice title={scoped ? `Nothing in ${summary?.title ?? project} yet.` : simpleShow ? "No videos yet." : "No files yet."} action={add} />}
      {library.data && total > 0 && folders.length === 0 && <Notice title={simpleShow ? "No video has that name." : "No file has that name."} action={<Button look="bare" onClick={clear}>Show all</Button>} />}
      {folders.map((f) => (
        <section key={f.name} aria-label={`Folder ${f.name}`} className="space-y-1">
          {folders.length > 1 && <h3 className="type-small text-muted-foreground [overflow-wrap:anywhere]">{f.name}</h3>}
          <ul aria-label="Files" className="space-y-1">
            {f.recordings.map((r) => (
              <RecordingRow
                key={r.path}
                recording={r}
                onCut={bitsStep(r) && !r.missing ? () => void cut(r, r.file) : undefined}
                cutting={cutting === r.path}
                playing={detail ? placedLeaves(detail.shotsInOrder).some((s) => s.recording === r.path) : false}
                tracks={hasTracks(r) ? opened.has(r.path) : undefined}
                steps={r.missing ? undefined : stepsOpen.has(r.path)}
                onSteps={() =>
                  setStepsOpen((o) => {
                    const next = new Set(o);
                    if (!next.delete(r.path)) next.add(r.path);
                    return next;
                  })
                }
                onTracks={() =>
                  setOpened((o) => {
                    const next = new Set(o);
                    if (!next.delete(r.path)) next.add(r.path);
                    return next;
                  })
                }
                picked={picked.has(r.path)}
                onPick={
                  putIn &&
                  ((e) => {
                    pick(r.path, e);
                    // A plain click opens it over the picture; ⌘ and ⇧ only pick.
                    if (!(e.metaKey || e.ctrlKey || e.shiftKey) && canGoIn(r)) putIn.looking.set({ recording: r, ready: ready([r]) });
                  })
                }
                carries={putIn && canGoIn(r) ? together(r) : undefined}
                ready={ready(together(r))}
                onAdd={putIn && canGoIn(r) && (editable || r.kind === "audio") ? () => putIn.atPlayhead(together(r), ready(together(r))) : undefined}
                onRemove={async () => {
                  if (!(await ask(`Take ${r.path} out of the library? ${r.linked ? "The original stays where it is." : "Its file is deleted."}`, "Remove"))) return;
                  try {
                    await api.removeRecording(r.path);
                  } catch (error) {
                    await tell(explain(error).detail);
                  }
                  void queryClient.invalidateQueries({ queryKey: ["library"] });
                }}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Whether it can go on the timeline at all. */
const canGoIn = (r: Recording) => !r.missing;

function RecordingRow({
  recording: r,
  picked,
  onPick,
  carries,
  ready,
  onCut,
  cutting,
  playing,
  tracks,
  onTracks,
  steps,
  onSteps,
  onAdd,
  onRemove,
}: {
  recording: Recording;
  picked: boolean;
  onPick?: (e: MouseEvent) => void;
  /** What a drag of it takes to the timeline: itself, or all that's picked with it. */
  carries?: readonly Recording[];
  ready: () => Promise<boolean>;
  onCut?: () => void;
  cutting: boolean;
  playing: boolean;
  tracks: boolean | undefined;
  onTracks: () => void;
  steps: boolean | undefined;
  onSteps: () => void;
  onAdd?: () => void;
  onRemove: () => void;
}) {
  const busy = r.prep?.steps.some((s) => s.state === "queued" || s.state === "running") ?? false;
  const failed = r.prep?.steps.some((s) => s.state === "failed") ?? false;
  const thumb = thumbnailOf(r);
  const { justDragged } = useStudioDnd();
  const chip = (
    <span className="flex w-max max-w-64 items-center gap-1.5 rounded-md border border-primary bg-card px-2 py-1 type-small shadow-lg">
      <span className="truncate">{r.file}</span>
      {carries && carries.length > 1 && <span className="shrink-0 text-muted-foreground">and {carries.length - 1} more</span>}
    </span>
  );
  const { setNodeRef, listeners } = useDraggable({ id: `recording:${r.path}`, disabled: !carries, data: { type: "recording", recordings: carries, ready, overlay: chip } satisfies DragData });
  // Its buttons, and the menu they open, are pressed and not dragged.
  const own = (e: { target: EventTarget; currentTarget: Element }) => e.currentTarget.contains(e.target as Node) && !(e.target as Element).closest("button, a, input");
  const Kind = r.kind === "audio" ? AudioLines : r.kind === "image" ? FileImage : Video;
  const hearing = r.transcript.state === "queued" || r.transcript.state === "running";
  const stale = staleSteps(r);
  // What is seldom asked of a file: in its name's tooltip.
  const facts = [r.path, r.width && r.height ? `${r.width}×${r.height}` : null, sizeWords(r.size), r.linked ? `linked to ${r.linked}` : null].filter(Boolean).join(" · ");
  return (
    <li className={cn("rounded-md border border-transparent hover:bg-card", picked && "border-primary bg-primary/10")} data-recording={r.path} data-picked={picked || undefined}>
      <div
        ref={setNodeRef}
        onPointerDown={(e: PointerEvent) => own(e) && listeners?.onPointerDown?.(e)}
        onClick={(e) => own(e) && !justDragged() && onPick?.(e)}
        className={cn("group/rec flex items-center gap-2 p-1", onPick && "select-none", carries && "cursor-grab active:cursor-grabbing")}
      >
        <span className="grid h-[45px] w-20 shrink-0 place-items-center overflow-hidden rounded bg-well text-muted-foreground">
          {thumb ? <img src={thumb} alt="" loading="lazy" draggable={false} className="size-full object-cover" /> : <Kind className="size-4" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block type-body [overflow-wrap:anywhere]" title={r.path}>
            {r.file}
          </span>
          {picked && <span className="sr-only">Picked</span>}
          <span className="flex flex-wrap items-center gap-x-1.5 type-small text-muted-foreground" title={facts}>
            {r.missing && <span className="text-destructive">original is gone</span>}
            {r.seconds !== null && <span className="tc">{lengthWords(r.seconds)}</span>}
            {r.linked && <Link2 className="size-3 shrink-0" aria-label="Linked" />}
            {playing && <span>· in use</span>}
            {hearing && <span>Transcribing…</span>}
            {cutting && <span role="status">Cutting…</span>}
            {r.transcript.state === "failed" && <span title={r.transcript.error}>no words</span>}
            {stale.length > 0 && (
              <button type="button" onClick={onSteps} className="text-amber-300/90 hover:underline" title={`Needs a refresh: ${stale.join(", ")} changed since they ran`}>
                Needs a refresh
              </button>
            )}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-center">
          {onAdd && (
            <Button look="bare" className="size-6 p-0" onClick={onAdd} title="Add at the playhead" aria-label={`Add ${r.file} at the playhead`}>
              <Plus className="size-3.5" />
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button look="bare" className={cn("size-6 p-0", busy ? "text-sky-300/90" : failed ? "text-red-300" : "opacity-0 group-hover/rec:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100")} aria-label={`More for ${r.file}`}>
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-40">
              {onAdd && (
                <DropdownMenuItem className="text-xs" onSelect={onAdd}>
                  <Plus /> Add
                </DropdownMenuItem>
              )}
              {onCut && (
                <DropdownMenuItem className="text-xs" disabled={cutting} onSelect={onCut}>
                  <Scissors /> Cut into parts
                </DropdownMenuItem>
              )}
              {steps !== undefined && (
                <DropdownMenuItem className="text-xs" onSelect={onSteps}>
                  <ListChecks /> {steps ? "Hide Get ready" : "Show Get ready"}
                </DropdownMenuItem>
              )}
              {tracks !== undefined && (
                <DropdownMenuItem className="text-xs" onSelect={onTracks}>
                  <AudioWaveform /> {tracks ? "Hide what HomeStudio found" : "Show what HomeStudio found"}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem className="text-xs" variant="destructive" onSelect={onRemove}>
                <Trash2 /> Take out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </div>
      {steps && (
        <div className="px-1.5 pb-1.5">
          <RecordingPrepSteps recording={r} />
        </div>
      )}
      {tracks && (
        <div className="px-1.5 pb-1.5">
          <RecordingTracksPreview recording={r.path} />
        </div>
      )}
    </li>
  );
}
