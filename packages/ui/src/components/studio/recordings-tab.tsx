import { useRef, useState, type DragEvent, type MouseEvent, type PointerEvent } from "react";
import { useDraggable } from "@dnd-kit/core";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { AudioLines, AudioWaveform, FileImage, Link2, ListChecks, Mic, MoreHorizontal, Plus, RotateCw, Scissors, Search, Trash2, Video } from "lucide-react";
import type { CompositionDetail, Recording, Workflow, WorkflowRun } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ask, tell } from "@/lib/dialogs";
import { api, explain, retryReach } from "@/lib/api";
import { asksMoreThanRecording, projectScope, bitsStep, cutWorkflowFor, distinctNames, folderFor, hasFiles, isRecordingFile, lengthWords, recordingInputs, searchFolders, sizeWords, staleSteps, thumbnailOf } from "@/lib/library";
import { queuedWords } from "@/lib/prep";
import { cn } from "@/lib/utils";
import { LibraryReading } from "@/components/LibraryReading";
import { RunSheet } from "@/components/workflows/RunDialog";
import { useShows } from "@/components/workflows/shows";
import { landingHref } from "@/components/workflows/runs";
import { PrepSheet } from "./prep-sheet";
import { RecordingPrepSteps } from "./prep-steps";
import { Button } from "@/components/parts";
import { useSimpleShow } from "./studio-context";
import { type DragData, useStudioDnd } from "./timeline-dnd";
import { hasTracks, RecordingTracksPreview } from "./track-bands";
import { bringFiles, type PutIn } from "./use-put-in";

/**
 * The library's Library tab (HomeStudio#112): the owner's recordings in folders, searched by name. Files
 * dragged onto it, or picked with Add, are filed in the folder named above (one named after the
 * composition unless another is typed). A recording drags to where it is wanted on the timeline, and + puts it in at the
 * playhead, by reference (editor-by-hand 837); a click picks one, ⌘ and ⇧ more, which go in together in the list's order.
 * A recording its prep made tracks of shows them under its row, the timeline's bands over its whole length
 * (prep-recipes#161), when its waveform button is pressed; its prep's steps, with a re-run for each, when its
 * steps button is. Prep opens the sheet where preps are made and folders bound to them (prep-recipes#163), and each
 * folder says the prep it runs. What tells a folder's files apart is the name a row shows; a recording whose prep is out
 * of date says so on its row and its folder offers to run it again; one whose prep cut bits has Cut into bits, which runs a cut workflow on it
 * and opens the run's Cuts board (Claude's `cut_bits` makes the old sections-only composition).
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
    if (out.length > 0 && !(await ask(`${r.file}'s prep is out of date (${out.join(", ")}). Cutting runs its prep again, which asks Claude for the parts again, and they may change. Go on?`, "Cut again"))) return;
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
export function RecordingsTab({ detail, putIn }: { detail: CompositionDetail | null; putIn?: PutIn }) {
  const library = useQuery({ queryKey: ["library"], queryFn: () => api.library(), retry: retryReach });
  const queryClient = useQueryClient();
  const [q, setQ] = useState("");
  const [folder, setFolder] = useState("");
  const [over, setOver] = useState(false);
  // The recordings whose tracks are shown under their rows, and those whose prep steps are.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [stepsOpen, setStepsOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [prepOpen, setPrepOpen] = useState(false);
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
    if (!(await ask(`Run ${steps.join(", ")} again on ${out.length} ${out.length === 1 ? "recording" : "recordings"} in ${folder}?${bits ? " What comes after runs again too, so Claude is asked for the parts again and they may change; compositions already cut from them stay as they are." : ""}`, "Run again"))) return;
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
      <div className="flex items-center gap-1.5">
        <label className="relative block min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={simpleShow ? "Find a video" : "Find a recording"} aria-label={simpleShow ? "Find a video" : "Find a recording"} className="h-8 pl-7 text-xs md:text-xs" />
        </label>
        {!simpleShow && <button
          type="button"
          onClick={() => setPrepOpen(true)}
          className="flex h-8 shrink-0 items-center gap-1 rounded-md border px-2 text-[12px] text-muted-foreground hover:border-white/25 hover:text-foreground"
          title="Prep"
        >
          <ListChecks className="size-3.5" /> Prep
        </button>}
      </div>
      <PrepSheet open={prepOpen} onOpenChange={setPrepOpen} />
      <div className="space-y-1.5">
        {!simpleShow && <label className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
          Into
          <Input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={folderFor(home, null)} list="library-folders" aria-label="Folder to bring files into" className="tc h-7 flex-1 text-[12px] md:text-[12px]" />
          <datalist id="library-folders">
            {(library.data?.folders ?? []).map((f) => (
              <option key={f.name} value={f.name} />
            ))}
          </datalist>
        </label>}
        <input ref={input} type="file" accept={simpleShow ? "video/*,.mkv,.mov" : "video/*,audio/*,image/*,.mkv,.mov"} multiple hidden onChange={(e) => e.target.files && void bring([...e.target.files], folder).then(() => (e.target.value = ""))} />
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => input.current?.click()}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed px-2 py-2.5 text-[12px] text-muted-foreground transition-colors hover:border-white/25 hover:text-foreground disabled:opacity-50"
        >
          <Plus className="size-3.5" /> {busy ?? (simpleShow ? "Add videos" : "Add recordings")}
        </button>
        {said && (
          <p role="status" className="text-[12px] text-destructive">
            {said}
          </p>
        )}
      </div>
      {note && (
        <p role="status" className="text-[12px] text-muted-foreground">
          {note}
        </p>
      )}
      {dialog}
      {library.isError && <p className="text-xs text-destructive">The library didn't load.</p>}
      {library.isPending && <LibraryReading />}
      {summary && (
        <label className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} aria-label="Whole library" />
          Whole library
          <span className="ml-auto truncate">{whole ? "everything the library holds" : `${summary.title ?? project}'s footage`}</span>
        </label>
      )}
      {library.data && total === 0 && <p className="text-xs text-muted-foreground">{scoped ? `Nothing in ${summary?.title ?? project} yet: Whole library shows the rest.` : simpleShow ? "No videos yet." : "No recordings yet."}</p>}
      {library.data && total > 0 && folders.length === 0 && <p className="text-xs text-muted-foreground">No {simpleShow ? "video" : "recording"} is called that.</p>}
      {folders.map((f) => {
        const names = distinctNames(f.recordings.map((r) => r.file));
        const out = f.recordings.filter((r) => staleSteps(r).length > 0);
        return (
          <section key={f.name} aria-label={`Folder ${f.name}`} className="space-y-1">
            <p className="legend flex items-center gap-1 normal-case tracking-normal">
              <span className="tc truncate text-[12px]">{f.name}</span>
              <span className="tc ml-auto text-[12px]">{f.recordings.length}</span>
            </p>
            {out.length > 0 && (
              <button type="button" onClick={() => void rerun(f.name, out)} className="flex w-full items-center gap-1.5 rounded-md border border-amber-300/30 bg-amber-300/5 px-2 py-1 text-left text-[12px] text-amber-200/90 hover:border-amber-300/60" title={simpleShow ? "Update" : "Run again"}>
                <RotateCw className="size-3 shrink-0" /> {simpleShow ? `Update (${out.length} ${out.length === 1 ? "video" : "videos"})` : `Needs a refresh (${out.length} ${out.length === 1 ? "recording" : "recordings"}): run again`}
              </button>
            )}
            <ul className="space-y-1">
              {f.recordings.map((r) => (
                <RecordingRow
                  key={r.path}
                  recording={r}
                  shown={names.get(r.file) ?? r.file}
                  onCut={bitsStep(r) && !r.missing ? () => void cut(r, names.get(r.file) ?? r.file) : undefined}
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
        );
      })}
    </div>
  );
}

/** Whether it can go on the timeline at all. */
const canGoIn = (r: Recording) => !r.missing;

function RecordingRow({
  recording: r,
  shown,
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
  shown: string;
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
  const simpleShow = useSimpleShow();
  const busy = r.prep?.steps.some((s) => s.state === "queued" || s.state === "running") ?? false;
  const failed = r.prep?.steps.some((s) => s.state === "failed") ?? false;
  const thumb = thumbnailOf(r);
  const { justDragged } = useStudioDnd();
  const chip = (
    <span className="flex w-max max-w-64 items-center gap-1.5 rounded-md border border-primary bg-card px-2 py-1 type-small shadow-lg">
      <span className="truncate">{shown}</span>
      {carries && carries.length > 1 && <span className="shrink-0 text-muted-foreground">and {carries.length - 1} more</span>}
    </span>
  );
  const { setNodeRef, listeners } = useDraggable({ id: `recording:${r.path}`, disabled: !carries, data: { type: "recording", recordings: carries, ready, overlay: chip } satisfies DragData });
  // Its buttons, and the menu they open, are pressed and not dragged.
  const own = (e: { target: EventTarget; currentTarget: Element }) => e.currentTarget.contains(e.target as Node) && !(e.target as Element).closest("button, a, input");
  const Kind = r.kind === "audio" ? AudioLines : r.kind === "image" ? FileImage : Video;
  const words =
    r.transcript.state === "queued" || r.transcript.state === "running"
      ? simpleShow ? "Transcribing…" : "hearing…"
      : r.transcript.state === "done"
        ? "words"
        : r.transcript.state === "failed"
          ? "no words"
          : null;
  return (
    <li className={cn("rounded-lg border bg-card/60", picked && "border-primary bg-primary/10")} data-recording={r.path} data-picked={picked || undefined}>
      <div
        ref={setNodeRef}
        onPointerDown={(e: PointerEvent) => own(e) && listeners?.onPointerDown?.(e)}
        onClick={(e) => own(e) && !justDragged() && onPick?.(e)}
        className={cn("group/rec flex flex-wrap items-start gap-x-2 gap-y-1 p-1.5", onPick && "select-none", carries && "cursor-grab active:cursor-grabbing")}
      >
        <span className="grid h-9 w-14 shrink-0 place-items-center self-center overflow-hidden rounded bg-well text-muted-foreground">
          {thumb ? <img src={thumb} alt="" loading="lazy" draggable={false} className="size-full object-cover" /> : <Kind className="size-4" />}
        </span>
        <span className="min-w-32 flex-1 basis-32 self-center">
          <span className="flex items-start gap-1 text-[12px]">
            <span className="line-clamp-2 min-w-0 break-words" title={r.path}>
              {shown}
            </span>
            {picked && <span className="sr-only">Picked</span>}
            {r.linked && <Link2 className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-label="Linked" />}
          </span>
          <span className="tc flex flex-wrap items-center gap-x-1.5 whitespace-nowrap text-[12px] text-muted-foreground" title={r.linked ? `Linked to ${r.linked}` : undefined}>
            {r.missing ? <span className="text-destructive">original is gone</span> : null}
            {r.seconds !== null && <span>{lengthWords(r.seconds)}</span>}
            {r.width && r.height && (
              <span>
                {r.width}×{r.height}
              </span>
            )}
            <span>{sizeWords(r.size)}</span>
            {words && (
              <span className="inline-flex items-center gap-0.5" title={r.transcript.state === "failed" ? r.transcript.error : undefined}>
                <Mic className="size-2.5" /> {words}
              </span>
            )}
            {playing && <span className="text-primary">on the timeline</span>}
            {staleSteps(r).length > 0 && (
              <button type="button" onClick={onSteps} className="whitespace-nowrap text-amber-300/90 hover:underline" title={`Needs a refresh: ${staleSteps(r).join(", ")} changed since they ran`}>
                Needs a refresh
              </button>
            )}
          </span>
          {onCut && (
            <button type="button" disabled={cutting} onClick={onCut} className="mt-1 inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[12px] text-muted-foreground hover:border-primary hover:text-primary disabled:opacity-50" title="Run Recording → cuts on it">
              <Scissors className="size-3" /> {cutting ? "Cutting…" : "Cut into parts"}
            </button>
          )}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1 self-center">
          {onAdd && (
            <Button look="bare" className="size-6 p-0" onClick={onAdd} title="Add at the playhead" aria-label={`Add ${r.file} at the playhead`}>
              <Plus className="size-3.5" />
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className={cn("grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:text-foreground", busy && "text-sky-300/90", failed && "text-red-300")} aria-label={`More for ${r.file}`}>
                <MoreHorizontal className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-40">
              {onAdd && (
                <DropdownMenuItem className="text-xs" onSelect={onAdd}>
                  <Plus /> Add
                </DropdownMenuItem>
              )}
              {steps !== undefined && (
                <DropdownMenuItem className="text-xs" onSelect={onSteps}>
                  <ListChecks /> {steps ? "Hide the prep" : "Show the prep"}
                </DropdownMenuItem>
              )}
              {tracks !== undefined && (
                <DropdownMenuItem className="text-xs" onSelect={onTracks}>
                  <AudioWaveform /> {tracks ? "Hide the tracks" : "Show the tracks"}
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
