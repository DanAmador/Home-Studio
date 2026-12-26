import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useShows } from "./shows";
import { stillFinding, stretchOf, type CompositionSummary, type WorkflowItem, type WorkflowValue, type WorkflowValues, type WorkflowRun } from "@homestudio/contract/api";
import { clipsProjectOf, rangeRef } from "@/components/cuts/board";
import { MadeBy } from "@/components/MadeBy";
import { Button } from "@/components/parts";
import { api, explain, retryReach } from "@/lib/api";
import { lengthWords } from "@/lib/library";
import { useOwnerTools } from "@/lib/owner-tools";
import { projectClipsHref, runCutsHref, runExportsHref, runHref } from "@/lib/route";
import { opensOf, parkedFirst, rowsOf } from "./graph";
import { plainError } from "./errors";
import { SyncReview } from "./SyncReview";
import { FINDING } from "./runs";
import { StateDot, stateWord } from "./states";

const RUN_WORD: Record<WorkflowRun["state"], string> = { running: "running", parked: "waiting on you", done: "done", failed: "failed", cancelled: "cancelled" };

/** An item row's name when it made nothing to name it by: its lineage under its step (`bit:s4`), or the run's own. */
const keyWord = (item: WorkflowItem) => (item.key === "run" ? item.node : `${item.node} · ${item.key.replace(/^.*\//, "")}`);

/** Continue (one item, with its answer, or all) and Cancel of a run; each answer is the run as it now is, and the events that follow keep it current. */
export function useRunActions(run: Pick<WorkflowRun, "id">) {
  const queryClient = useQueryClient();
  const apply = { onSuccess: (r: WorkflowRun) => queryClient.setQueryData(["workflow-run", r.id], r) };
  const cont = useMutation({ mutationFn: ({ item, outputs }: { item: string | null; outputs?: WorkflowValues }) => api.continueWorkflowRun(run.id, item ? { item, ...(outputs ? { outputs } : {}) } : { all: true }), ...apply });
  const cancel = useMutation({ mutationFn: () => api.cancelWorkflowRun(run.id), ...apply });
  // Run again (inspects-runs 450): a failed item, or a step's failed items.
  const retry = useMutation({ mutationFn: (target: { item: string } | { step: string }) => api.retryWorkflowRun(run.id, target), ...apply });
  return { cont, cancel, retry };
}

/** A run's Reviews waiting on the owner, whether it ended, and its state in words: one that keeps going while Reviews wait says it waits on the owner. */
export function runStatus(run: Pick<WorkflowRun, "state" | "items" | "nodes">) {
  const parked = run.items.filter((i) => i.state === "parked" && i.parked === "review");
  const ended = run.state === "done" || run.state === "failed" || run.state === "cancelled";
  return { parked, ended, word: parked.length > 0 && !ended ? `waiting on you · ${parked.length}${stillFinding(run) ? ` · ${FINDING}` : ""}` : RUN_WORD[run.state] };
}

/** The clip name(s) parked review items approve, from their cut or composition inputs (760). */
export function clipNamesOf(items: readonly Pick<WorkflowItem, "inputs">[]): string[] {
  const names: string[] = [];
  for (const item of items) {
    for (const v of Object.values(item.inputs ?? {}).flat()) {
      if (v.kind === "cut") names.push(String(v.data?.name ?? v.id));
      else if (v.kind === "composition" || v.kind === "approved") names.push(v.id);
    }
  }
  return [...new Set(names)];
}

/** Formats clip names for a Continue button without overflowing the panel. */
export function formatClipList(names: readonly string[]): string {
  if (names.length <= 3) return names.join(", ");
  return `${names.slice(0, 3).join(", ")} +${names.length - 3} more`;
}

/** The project's Clips tab for a run (falling back to the run's board when no project is known). */
export function runClipsHref(
  run: Pick<WorkflowRun, "id"> & Partial<Pick<WorkflowRun, "project">> & { items?: readonly Pick<WorkflowItem, "inputs" | "outputs">[] },
  compositions: readonly CompositionSummary[],
  opts?: { cut?: string | null; sources?: readonly string[] },
): string {
  const project =
    run.project ??
    (opts?.sources ?? [])
      .map((s) => clipsProjectOf(s, compositions))
      .find((p): p is string => !!p) ??
    (run.items ?? [])
      .flatMap((i) => [...Object.values(i.inputs ?? {}).flat(), ...Object.values(i.outputs ?? {}).flat()])
      .map((v) => (v.kind === "cut" && typeof v.data?.source === "string" ? v.data.source : v.kind === "composition" || v.kind === "approved" ? v.id : null))
      .map((name) => (name ? (compositions.find((c) => c.name === name)?.project ?? null) : null))
      .find((p): p is string => !!p) ??
    null;
  if (!project) return runCutsHref(run.id, opts?.cut);
  return projectClipsHref(project, { cut: opts?.cut, run: run.id });
}

/** Where a run's work is looked at: the project's Clips tab (760) and the Exports it rendered (356); each only when there is one. */
export function RunLinks({ run, compositions }: { run: Pick<WorkflowRun, "id"> & Partial<Pick<WorkflowRun, "project" | "items">>; compositions: readonly CompositionSummary[] }) {
  // The count is the list's own, so a run that rendered nothing links nowhere.
  const cuts = useQuery({ queryKey: ["cuts", "run", run.id], queryFn: () => api.runCuts(run.id), retry: retryReach });
  const exported = useQuery({ queryKey: ["exports", "run", run.id], queryFn: () => api.exports({ run: run.id, limit: "1" }), retry: retryReach });
  const sources = (cuts.data?.sources ?? []).filter((s) => s.cuts.length > 0 || s.ranges.length > 0);
  const clipsHref = runClipsHref(run, compositions, { sources: sources.map((s) => s.source) });
  return (
    <>
      {sources.length > 0 && (
        <a href={clipsHref} className="block break-words type-small text-primary underline-offset-4 hover:underline">
          Review its clips{sources.length > 1 ? ` across ${sources.length} shows` : ""} →
        </a>
      )}
      {exported.data && exported.data.total > 0 && (
        <a href={runExportsHref(run.id)} className="block break-words type-small text-primary underline-offset-4 hover:underline">
          Its {exported.data.total === 1 ? "export" : `${exported.data.total} exports`} →
        </a>
      )}
    </>
  );
}

/**
 * The run on show: its state and Claude calls, Cancel while it goes, and the items of the step picked in the graph (all of them when none is; a step that
 * holds a workflow lists the items of its inner steps): the items of one composition are one row named by it, at its current step. A parked one has
 * Continue, one that made something (or waits on a Review of it) opens it.
 */
export function RunPanel({ run, step, prefix = "", compositions }: { run: WorkflowRun; step: string | null; prefix?: string; compositions: readonly CompositionSummary[] }) {
  const { simple } = useOwnerTools();
  const { cont, cancel } = useRunActions(run);
  const at = step && prefix + step;
  const rows = rowsOf(parkedFirst(run.items.filter((i) => !at || i.node === at || i.node.startsWith(`${at}/`))), keyWord);
  const { parked, ended, word: runWord } = runStatus(run);
  const shows = useShows();
  const isSync = (i: WorkflowItem) => !!run.nodes.find((n) => n.id === i.node)&& shows(run.nodes.find((n) => n.id === i.node)) === "sync-review";
  const thresholdOf = (i: WorkflowItem) => {
    const t = { ...run.nodes.find((n) => n.id === i.node)?.params, ...run.overrides[i.node] }.threshold;
    return typeof t === "number" ? t : 0.6;
  };
  const error = cont.error ?? cancel.error;
  const stretch = stretchOf(run.input);
  const allClipNames = clipNamesOf(parked.filter((i) => !isSync(i)));
  const clipsHref = runClipsHref(run, compositions);

  return (
    <section aria-label="Run" className="space-y-3 rounded-xl border bg-card/50 p-4">
      <header className="space-y-1">
        <p className="type-small font-semibold text-muted-foreground">{simple ? "Progress" : `Run ${run.id}`}</p>
        <p className="type-body">{runWord}</p>
        {stretch && (
          <p className="type-small text-muted-foreground">
            A try on {lengthWords(stretch.from)} to {lengthWords(stretch.to)} of {stretch.recording.split("/").pop()}: its cuts stay on this run, and nothing is dressed, reviewed or exported.
          </p>
        )}
        {run.notes?.map((note) => (
          <p key={note} className="type-small text-muted-foreground">
            {note}
          </p>
        ))}
        <MadeBy madeBy={run.madeBy} verb="Started" missing className="font-sans" />
        <RunLinks run={run} compositions={compositions} />
        <a href={runHref(run.id)} className="block type-small text-primary underline-offset-4 hover:underline">
          What each step got and made →
        </a>
        <p className="type-small text-muted-foreground">
          {simple ? `AI uses left: ${Math.max(0, run.claude.cap - run.claude.used)} of ${run.claude.cap}` : `Claude calls ${run.claude.used} of ${run.claude.cap}`}
        </p>
      </header>
      <div className="flex flex-wrap gap-2">
        {parked.length > 1 && (
          <Button
           
            disabled={cont.isPending}
            title={allClipNames.length > 0 ? `Approves ${allClipNames.join(", ")} and opens Clips` : undefined}
            onClick={() =>
              cont.mutate(
                { item: null },
                allClipNames.length > 0
                  ? {
                      onSuccess: () => {
                        window.location.hash = clipsHref;
                      },
                    }
                  : undefined,
              )
            }
          >
            {allClipNames.length > 0 ? `Continue all ${parked.length} · approve ${formatClipList(allClipNames)}` : `Continue all ${parked.length}`}
          </Button>
        )}
        {!ended && (
          <Button disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            Cancel run
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="type-small text-destructive">
          {explain(error).detail}
        </p>
      )}
      <p className="type-small font-semibold text-muted-foreground">{step ? `Items of ${step}` : "Items"}</p>
      {rows.length === 0 && <p className="type-small text-muted-foreground">None yet.</p>}
      <ul className="max-h-[40vh] space-y-2 overflow-y-auto">
        {rows.map(({ id, name, item, items, step: now }) => (
          <li key={id} className="space-y-1 rounded-lg border bg-background/50 p-2">
            <p className="flex flex-wrap items-baseline gap-x-2 type-small">
              <StateDot state={item.state} />
              <span className="min-w-0 break-words" title={items.map((i) => i.id).join("\n")}>
                {name}
              </span>
              <span className="ml-auto type-small text-muted-foreground">{items.length > 1 && !["done", "cached", "parked"].includes(item.state) ? `${stateWord(item)} · ${now}` : stateWord(item)}</span>
            </p>
            {item.error && (
              <p className={item.state === "failed" ? "type-small text-destructive" : "type-small text-muted-foreground"} title={item.error}>
                {plainError(item.error).says}
              </p>
            )}
            {/* What made what it made (352): its node at its version, and the prompt it asked Claude with. */}
            {item.nodeVersion && (
              <p className="type-small text-muted-foreground" title={item.promptHash ? `prompt sha256 ${item.promptHash}` : undefined}>
                Ran as {run.nodes.find((n) => n.id === item.node)?.node ?? item.node}@{item.nodeVersion}
                {item.promptHash && ` · prompt ${item.promptHash.slice(0, 6)}`}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {[...new Map(items.flatMap((i) => opensOf(i, compositions)).map((o) => [o.href, o])).values()].map((o) => (
                <a key={o.href} href={o.href} className="max-w-full truncate type-small text-primary underline-offset-4 hover:underline" title={`Open ${o.label}`}>
                  Open {o.label}
                </a>
              ))}
              {item.state === "parked" && item.parked === "review" && !isSync(item) && (() => {
                const itemClips = clipNamesOf([item]);
                const cutVal = Object.values(item.inputs ?? {}).flat().find((v) => v.kind === "cut");
                const cutId = cutVal ? (typeof cutVal.data?.source === "string" ? rangeRef(cutVal.data.source, cutVal.id) : cutVal.id) : null;
                const itemClipsHref = runClipsHref(run, compositions, { cut: cutId });
                return (
                  <Button
                   
                    disabled={cont.isPending}
                    title={itemClips.length > 0 ? `Approves ${itemClips.join(", ")} and opens Clips` : undefined}
                    onClick={() =>
                      cont.mutate(
                        { item: item.id },
                        itemClips.length > 0
                          ? {
                              onSuccess: () => {
                                window.location.hash = itemClipsHref;
                              },
                            }
                          : undefined,
                      )
                    }
                  >
                    {itemClips.length > 0 ? `Continue · approve ${formatClipList(itemClips)}` : "Continue"}
                  </Button>
                );
              })()}
            </div>
            {item.state === "parked" && item.parked === "review" && isSync(item) && (
              <SyncReview offsets={item.inputs.offsets as WorkflowValue} threshold={thresholdOf(item)} pending={cont.isPending} onContinue={(offsets) => cont.mutate({ item: item.id, outputs: { offsets } })} />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
