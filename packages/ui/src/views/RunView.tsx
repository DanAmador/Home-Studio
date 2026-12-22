import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CompositionSummary, ShowsAs, WorkflowItem, WorkflowRun, WorkflowStep, WorkflowValue, WorkflowValues } from "@homestudio/contract/api";
import { MadeBy } from "@/components/MadeBy";
import { Button } from "@/components/ui/button";
import { aboutParts, portMap, registryOf, type Counts } from "@/components/workflows/graph";
import { RunLinks, runStatus, useRunActions } from "@/components/workflows/RunPanel";
import { ShotFrames } from "@/components/workflows/RunMedia";
import { type InspectSpan, TimelineInspector } from "@/components/workflows/RunInspector";
import { SyncView } from "@/components/workflows/RunSync";
import { PortValues, ShowData } from "@/components/workflows/RunValue";
import { plainError } from "@/components/workflows/errors";
import { at, countsByNode, itemName, valueLabel, itemWord, madeWords, runAsWorkflow, STEP_WORD, stepState, tookWords } from "@/components/workflows/run-view";
import { useShows } from "@/components/workflows/shows";
import { StateCounts, StateDot } from "@/components/workflows/states";
import { WorkflowGraph } from "@/components/workflows/WorkflowGraph";
import { WorkflowsShell } from "@/components/workflows/WorkflowsShell";
import { api, explain, retryReach } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useOwnerTools } from "@/lib/owner-tools";
import { runsHref, workflowsHref } from "@/lib/route";
import { cn } from "@/lib/utils";
import { runName } from "@/components/workflows/runs";

const noop = () => {};
const clock = (iso: string | undefined) => (iso ? new Date(iso).toLocaleTimeString() : null);

/**
 * `#/:runs/<run>` (inspects-runs 449): one run, to see what each step got and made. Its header says its state, who started it, when and for how long,
 * with Continue all and Cancel; its steps as run are drawn read-only, each lit by its items' state; a step picked lists its items, and an item picked
 * shows what went in and came out, port by port, readable by kind, its times, its error in full and each Claude turn it took. It only reads the workflow.
 */
export function RunView({ id }: { id: string }) {
  const run = useQuery({ queryKey: ["workflow-run", id], queryFn: () => api.workflowRun(id), retry: retryReach, refetchInterval: (q) => (q.state.data?.state === "running" ? 5000 : false) });
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach });
  const nodes = useQuery({ queryKey: ["workflow-nodes"], queryFn: api.workflowNodes, retry: retryReach, staleTime: Infinity });
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  // On the one Workflows page (499): the run's workflow is lit in the list beside it.
  if (run.isError) return <WorkflowsShell current="runs"><p role="alert" className="p-6 text-sm text-destructive">{explain(run.error).detail}</p></WorkflowsShell>;
  if (!run.data) return <WorkflowsShell current="runs"><p className="p-6 text-sm text-muted-foreground">Loading the run…</p></WorkflowsShell>;
  const name = runName(workflows.data, run.data);
  return (
    <WorkflowsShell current={run.data.workflow}>
      <RunPage run={run.data} name={name} registry={nodes.data?.nodes} compositions={compositions.data ?? []} error={nodes.error ?? compositions.error} />
    </WorkflowsShell>
  );
}

/** One-sentence reason a failed run failed, with the step and item that failed, for the top of the run page (755). */
export function runFailureReason(run: WorkflowRun, nameOf: (node: string) => string = (node) => node): { says: string; step: string; item: string; stepName: string } | null {
  if (run.state !== "failed") return null;
  const failedItem = run.items.find((i) => i.state === "failed" && i.error) ?? run.items.find((i) => i.state === "failed");
  if (!failedItem) return null;
  const says = failedItem.error ? plainError(failedItem.error).says : "A step failed without saying why.";
  const stepDef = run.nodes.find((s) => s.id === failedItem.node);
  return { says, step: failedItem.node, item: failedItem.id, stepName: stepDef ? nameOf(stepDef.node) : failedItem.node };
}

function RunPage({ run, name, registry: nodes, compositions, error }: { run: WorkflowRun; name: string; registry: Parameters<typeof registryOf>[0] | undefined; compositions: readonly CompositionSummary[]; error: unknown }) {
  const initialFailed = run.state === "failed" ? (run.items.find((i) => i.state === "failed" && i.error) ?? run.items.find((i) => i.state === "failed") ?? null) : null;
  const [step, setStep] = useState<string | null>(() => initialFailed?.node ?? run.nodes[0]?.id ?? null);
  const [itemId, setItemId] = useState<string | null>(() => {
    if (initialFailed) return initialFailed.id;
    const first = run.items.filter((i) => i.node === run.nodes[0]?.id);
    return first.length === 1 ? first[0]!.id : null;
  });
  const { simple } = useOwnerTools();
  const [graph, setGraph] = useState(false);
  const { cont, cancel, retry } = useRunActions(run);
  const { parked, ended, word } = runStatus(run);
  const registry = useMemo(() => registryOf(nodes ?? []), [nodes]);
  const shownName = (node: string) => registry.get(node)?.name ?? node;
  // Keyed on the parts that draw it (kept the same object across refetches while unchanged), so a live update doesn't redraw the graph.
  const workflow = useMemo(() => runAsWorkflow({ workflow: run.workflow, nodes: run.nodes, input: run.input }, name), [run.workflow, run.nodes, run.input, name]);
  // The steps as run, flattened ids and all, drawn from the registry's ports: the engine's check reads a workflow file, not a run's steps.
  const ports = useMemo(() => portMap(workflow, registry), [workflow, registry]);
  const counts = useMemo(() => countsByNode(run.items), [run.items]);
  const lit = useMemo(() => Object.fromEntries(run.nodes.map((s) => [s.id, stepState(counts[s.id])])), [run.nodes, counts]);
  const picked = run.nodes.find((s) => s.id === step) ?? null;
  const item = run.items.find((i) => i.id === itemId) ?? null;
  const took = tookWords(run.startedAt, run.endedAt);
  const failed = cont.error ?? cancel.error ?? retry.error ?? error;
  const failure = useMemo(() => runFailureReason(run, shownName), [run, registry]);
  // A cancelled run's failures stay as they are; any other's run again from where they failed.
  const again = run.state !== "cancelled" ? (target: { item: string } | { step: string }) => retry.mutate(target) : null;
  // A step of one item opens that item: its list would be a click that shows nothing new (472).
  const only = (s: string | null) => {
    const items = s ? run.items.filter((i) => i.node === s) : [];
    return items.length === 1 ? items[0]!.id : null;
  };
  const pick = (s: string | null) => {
    setStep(s);
    setItemId(only(s));
  };

  return (
    <div className="flex flex-col md:h-full">
      <header className="space-y-1.5 border-b px-4 py-3">
        <a href={runsHref()} className="tc text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
          ← All runs
        </a>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h1 className="font-display text-3xl leading-none">{name}</h1>
          <span className={cn("tc text-sm", run.state === "failed" && "text-destructive", parked.length > 0 && !ended && "text-primary")}>{word}</span>
          <div className="ml-auto flex flex-wrap gap-2">
            {parked.length > 1 && (
              <Button size="sm" disabled={cont.isPending} onClick={() => cont.mutate({ item: null })}>
                Continue all {parked.length}
              </Button>
            )}
            {!ended && (
              <Button size="sm" variant="outline" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
                Cancel run
              </Button>
            )}
          </div>
        </div>
        <div className="tc flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
          <MadeBy madeBy={run.madeBy} verb="Started" missing />
          {/* Who started it says when; a run from before that was kept says only when. */}
          {!run.madeBy && <span>Started {formatDateTime(run.startedAt)}</span>}
          {run.endedAt && <span>Ended {formatDateTime(run.endedAt)}</span>}
          {took && <span>{ended ? `Took ${took}` : `${took} so far`}</span>}
          <span>
            {simple ? `AI uses left: ${Math.max(0, run.claude.cap - run.claude.used)} of ${run.claude.cap}` : `Claude calls ${run.claude.used} of ${run.claude.cap}`}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {!simple && (
            <a href={workflowsHref(run.workflow)} className="tc text-xs text-primary underline-offset-4 hover:underline">
              Open the workflow →
            </a>
          )}
          <RunLinks run={run} compositions={compositions} />
        </div>
        {failure && (
          <div role="alert" className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            <span className="font-medium">{failure.says}</span>
            <button
              type="button"
              onClick={() => {
                setStep(failure.step);
                setItemId(failure.item);
              }}
              className="tc ml-auto text-xs underline underline-offset-4 hover:text-foreground"
            >
              See {failure.stepName}
            </button>
          </div>
        )}
        {failed ? (
          <p role="alert" className="text-xs text-destructive">
            {explain(failed).detail}
          </p>
        ) : null}
      </header>
      {/* The steps as a strip of chips in run order (473); the graph is there behind its toggle, and the picked step's result has the width. */}
      <StepStrip run={run} nameOf={shownName} counts={counts} picked={step} onPick={pick} graph={graph} onGraph={() => setGraph((g) => !g)} />
      {graph && (
        <div className="relative h-[45vh] min-w-0 shrink-0 border-b">
          {nodes ? <WorkflowGraph workflow={workflow} ports={ports} nodes={registry} counts={counts} lit={lit} selected={step} onSelect={pick} onOpen={noop} readOnly onChange={noop} onRefuse={noop} /> : <p className="p-4 text-sm text-muted-foreground">Loading the steps…</p>}
        </div>
      )}
      <main aria-label="Step" className="min-w-0 flex-1 space-y-4 p-4 md:overflow-y-auto">
        {item && picked ? (
          <ItemDetail run={run} step={picked} stepName={shownName(picked.node)} item={item} compositions={compositions} onBack={only(picked.id) ? null : () => setItemId(null)} again={again} pending={retry.isPending} />
        ) : picked ? (
          <StepItems run={run} step={picked} stepName={shownName(picked.node)} about={registry.get(picked.node)?.about} counts={counts[picked.id] ?? {}} onPick={setItemId} again={again} pending={retry.isPending} />
        ) : (
          <p className="text-sm text-muted-foreground">Pick a step above to see what it made.</p>
        )}
      </main>
    </div>
  );
}

/**
 * Every step in run order as a chip lit by its state (473): a step inside a held workflow sits after a small label of where it is held, so a
 * branch reads as a group, not a line. The Graph toggle shows the steps as drawn.
 */
function StepStrip({ run, nameOf, counts, picked, onPick, graph, onGraph }: { run: WorkflowRun; nameOf: (node: string) => string; counts: Record<string, Counts>; picked: string | null; onPick: (step: string) => void; graph: boolean; onGraph: () => void }) {
  const groups: { at: string; steps: WorkflowStep[] }[] = [];
  for (const s of run.nodes) {
    const at = s.id.includes("/") ? s.id.slice(0, s.id.lastIndexOf("/")) : "";
    const last = groups[groups.length - 1];
    if (last && last.at === at) last.steps.push(s);
    else groups.push({ at, steps: [s] });
  }
  return (
    <nav aria-label="Steps" className="flex flex-wrap items-center gap-x-1.5 gap-y-2 border-b px-4 py-2.5">
      {groups.map((g, gi) => (
        <span key={`${g.at}-${gi}`} className="flex flex-wrap items-center gap-1.5">
          {g.at && <span className="tc text-[10px] text-muted-foreground">{g.at}:</span>}
          {g.steps.map((s) => {
            const state = stepState(counts[s.id]);
            const n = run.items.filter((i) => i.node === s.id).length;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => onPick(s.id)}
                aria-current={picked === s.id ? "step" : undefined}
                title={`${s.id} · ${state ? STEP_WORD[state] : "no items"}`}
                className={cn("tc flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring", picked === s.id ? "border-primary bg-primary/10 text-foreground" : "bg-background/40 text-muted-foreground")}
              >
                <StateDot state={state === "done" ? "done" : state === "failed" ? "failed" : state === "running" ? "running" : state === "waiting" ? "parked" : state === "skipped" ? "skipped" : state === "queued" ? "queued" : "planned"} />
                {nameOf(s.node)}
                {n > 1 && <span className="text-[10px] text-muted-foreground">{n}</span>}
              </button>
            );
          })}
          {gi < groups.length - 1 && <span className="px-0.5 text-muted-foreground/60">›</span>}
        </span>
      ))}
      <Button size="sm" variant={graph ? "secondary" : "ghost"} className="ml-auto h-7 text-[11px]" aria-pressed={graph} onClick={onGraph}>
        Graph
      </Button>
    </nav>
  );
}

function StepHeading({ step, title, onBack, back }: { step: WorkflowStep; title: string; onBack: (() => void) | null; back: string }) {
  return (
    <header className="space-y-0.5">
      {onBack && (
        <button type="button" onClick={onBack} className="tc text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
          ← {back}
        </button>
      )}
      <h2 className="text-base font-medium">{title}</h2>
      <p className="tc text-[10px] text-muted-foreground">step {step.id}</p>
    </header>
  );
}

/** A step's items: each named by what it is about, with its state, how long it took and what it made. */
type Again = ((target: { item: string } | { step: string }) => void) | null;

function StepItems({ run, step, stepName, about, counts, onPick, again, pending }: { run: WorkflowRun; step: WorkflowStep; stepName: string; about: string | undefined; counts: Counts; onPick: (item: string) => void; again: Again; pending: boolean }) {
  const items = run.items.filter((i) => i.node === step.id);
  const failed = items.filter((i) => i.state === "failed").length;
  return (
    <section className="space-y-3">
      <StepHeading step={step} title={stepName} back="" onBack={null} />
      {about && <About about={about} />}
      <StateCounts counts={counts} />
      {failed > 0 && again && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={pending} onClick={() => again({ step: step.id })}>
            {failed === 1 ? "Run the failed item again" : `Run the ${failed} failed items again`}
          </Button>
          <span className="text-[11px] text-muted-foreground">The steps before it aren't run again.</span>
        </div>
      )}
      {items.length === 0 && <p className="text-xs text-muted-foreground">No items yet: nothing has reached this step.</p>}
      <ul className="space-y-1.5">
        {items.map((i) => {
          const took = tookWords(i.startedAt, i.endedAt);
          const made = madeWords(i);
          return (
            <li key={i.id}>
              <button type="button" onClick={() => onPick(i.id)} className="w-full space-y-0.5 rounded-lg border bg-background/50 p-2 text-left outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring">
                <span className="tc flex items-baseline gap-2 text-xs">
                  <StateDot state={i.state} />
                  <span className="min-w-0 flex-1 break-words">{itemName(i)}</span>
                  <span className={cn("shrink-0 text-[10px] text-muted-foreground", i.state === "failed" && "text-destructive", i.state === "parked" && "text-primary")}>{itemWord(i)}</span>
                </span>
                <span className="tc flex gap-2 pl-4 text-[10px] text-muted-foreground">
                  {made && <span className="min-w-0 flex-1 truncate">made {made}</span>}
                  {took && <span className="ml-auto shrink-0">{took}</span>}
                </span>
                {i.error && <span className={cn("block truncate pl-4 text-[10px]", i.state === "failed" ? "text-destructive" : "text-muted-foreground")}>{plainError(i.error).says}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** What a step's node does: its first sentence, the rest folded. */
function About({ about }: { about: string }) {
  const { first, more } = aboutParts(about);
  return (
    <div className="text-xs text-muted-foreground">
      <p>{first}</p>
      {more && (
        <details>
          <summary className="cursor-pointer text-[11px] hover:text-foreground">More</summary>
          <p className="mt-1">{more}</p>
        </details>
      )}
    </div>
  );
}

const same = (a: WorkflowValue | WorkflowValue[] | undefined, b: WorkflowValue | WorkflowValue[] | undefined) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);

/** An item's ports split three ways (474): what it made, what it passed on as it got it, and what went in that it didn't pass on. */
export function splitPorts(inputs: WorkflowValues | undefined, outputs: WorkflowValues | undefined) {
  const ins = Object.entries(inputs ?? {});
  const passed: [string, WorkflowValue | WorkflowValue[]][] = [];
  const made: WorkflowValues = {};
  for (const [port, v] of Object.entries(outputs ?? {})) {
    if (ins.some(([, w]) => same(v, w))) passed.push([port, v]);
    else made[port] = v;
  }
  const went: WorkflowValues = Object.fromEntries(ins.filter(([, w]) => !passed.some(([, v]) => same(v, w))));
  return { made, passed, went };
}

/** A passed-on value as one line: its kind, name and range. */
function passLine(v: WorkflowValue | WorkflowValue[]): string {
  if (Array.isArray(v)) return v.length === 1 ? passLine(v[0]!) : `${v.length} ${v[0]?.kind ?? "value"}s`;
  if (v.kind === "offsets") return `Offsets · ${Array.isArray(v.data?.clips) ? v.data.clips.length : 0} recordings against ${valueLabel(v)}`;
  if (v.kind === "words") return `Words · ${Array.isArray(v.data?.words) ? v.data.words.length : 0} words${v.data?.heard ? ", first words where their voice starts" : ", as transcribed"}`;
  const from = typeof v.data?.from === "number" ? v.data.from : null;
  const to = typeof v.data?.to === "number" ? v.data.to : null;
  const kind = v.kind[0]!.toUpperCase() + v.kind.slice(1);
  return `${kind} · ${valueLabel(v)}${from !== null && to !== null ? ` · ${at(from)}–${at(to)}` : ""}`;
}

/** What an item's timeline shows (475, 477): the cut it worked on, or for the prep the whole recording; none for a step on neither. */
function spanOf(shows: ShowsAs | null, item: WorkflowItem): InspectSpan | null {
  const all = [...Object.values(item.outputs ?? {}), ...Object.values(item.inputs ?? {})].flatMap((v) => (Array.isArray(v) ? v : [v]));
  if (shows === "tracks") {
    const rec = all.find((v) => v.kind === "recording");
    return rec ? { kind: "recording", recording: rec.id } : null;
  }
  const cut = all.find((v) => v.kind === "cut" && typeof v.data?.source === "string" && typeof v.data?.from === "number" && typeof v.data?.to === "number");
  if (!cut) return null;
  const d = cut.data!;
  return { kind: "cut", source: d.source as string, cut: cut.id, from: (typeof d.start === "number" ? d.start : d.from) as number, to: d.to as number };
}

/** One item whole: its state and times, its error in full, what went in and came out, and each Claude turn it took. */
function ItemDetail({ run, step, stepName, item, compositions, onBack, again, pending }: { run: WorkflowRun; step: WorkflowStep; stepName: string; item: WorkflowItem; compositions: readonly CompositionSummary[]; onBack: (() => void) | null; again: Again; pending: boolean }) {
  const { made, passed, went } = splitPorts(item.inputs, item.outputs);
  const shows = useShows();
  const span = spanOf(shows(step), item);
  // With the timeline shown, a cut or words it made reads there: here it is one line.
  const offsets = [...Object.values(item.outputs ?? {}), ...Object.values(item.inputs ?? {})].flatMap((v) => (Array.isArray(v) ? v : [v])).find((v) => v.kind === "offsets") ?? null;
  const onTimeline = (v: WorkflowValue | WorkflowValue[]) => (Array.isArray(v) ? v : [v]).every((x) => (!!span && (x.kind === "cut" || x.kind === "words")) || (!!offsets && x.kind === "offsets"));
  const lined = Object.entries(made).filter(([, v]) => onTimeline(v));
  const shownMade: WorkflowValues = Object.fromEntries(Object.entries(made).filter(([, v]) => !onTimeline(v)));
  const took = tookWords(item.startedAt, item.endedAt);
  const plain = item.error ? plainError(item.error) : null;
  return (
    <section className="space-y-4">
      <StepHeading step={step} title={stepName} back={`All items of ${stepName}`} onBack={onBack} />
      <div className="space-y-1">
        <p className="text-sm font-medium break-words">{itemName(item)}</p>
        <p className="tc flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <StateDot state={item.state} />
            {itemWord(item)}
          </span>
          {item.startedAt && <span>started {clock(item.startedAt)}</span>}
          {item.endedAt && <span>ended {clock(item.endedAt)}</span>}
          {took && <span>{item.endedAt ? `took ${took}` : `${took} so far`}</span>}
        </p>
        {item.nodeVersion && (
          <p className="tc text-[10px] text-muted-foreground">
            Ran as {step.node} {item.nodeVersion}
          </p>
        )}
      </div>
      {item.error && plain && (
        <div className={cn("space-y-2 rounded-lg border p-2.5", item.state === "failed" ? "border-destructive/40 bg-destructive/5" : "bg-background/40")}>
          <p className={cn("legend", item.state === "failed" && "text-destructive")}>{item.state === "failed" ? "Why it failed" : "Why it didn't run"}</p>
          <p className="text-sm">{plain.says}</p>
          {plain.next && <p className="text-xs text-muted-foreground">{plain.next}</p>}
          {item.state === "failed" && again && (
            <Button size="sm" disabled={pending} onClick={() => again({ item: item.id })}>
              Run again from here
            </Button>
          )}
          <details>
            <summary className="tc cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">The full error</summary>
            <pre className="tc mt-1 max-h-80 overflow-auto rounded-md border bg-background/70 p-2 text-[11px] whitespace-pre-wrap break-words">{item.error}</pre>
          </details>
        </div>
      )}
      {item.leftOut && item.leftOut.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Left out {item.leftOut.length} {item.leftOut.length === 1 ? "item" : "items"} that failed or made nothing: <span className="tc break-all">{item.leftOut.join(", ")}</span>
        </p>
      )}
      {offsets && <SyncView value={offsets} compositions={compositions} />}
      {span && <TimelineInspector span={span} shows={shows(step)} compositions={compositions} />}
      {/* What the step made first; a value it only passed on is one line, not a second player of the same thing (474). */}
      {lined.length > 0 && (
        <section className="space-y-1">
          <p className="legend">What it made</p>
          {lined.map(([port, v]) => (
            <p key={port} className="tc text-[11px] break-words">
              {passLine(v)}, on the timeline above
            </p>
          ))}
        </section>
      )}
      {(lined.length === 0 || Object.keys(shownMade).length > 0) && <PortValues title={lined.length > 0 ? "And" : "What it made"} values={shownMade} compositions={compositions} empty={passed.length > 0 ? "Nothing new: it passed on what it got." : item.state === "done" || item.state === "cached" ? "Nothing: it made nothing." : item.state === "failed" ? "Nothing: it failed." : item.state === "planned" || item.state === "queued" ? "Nothing yet: the steps before it haven't reached it." : "Nothing yet."} />}
      {passed.length > 0 && (
        <section className="space-y-1">
          <p className="legend">Passed on</p>
          {passed.map(([port, v]) => (
            <p key={port} className="tc text-[11px] text-muted-foreground break-words">
              {passLine(v)}, passed on to the next step
            </p>
          ))}
        </section>
      )}
      {Object.keys(went).length > 0 && <PortValues title="What went in" values={went} compositions={compositions} />}
      {(shows(step) === "shots" || shows(step) === "camera") && <ShotFrames run={run} item={item} compositions={compositions} />}
      {item.asked && item.asked.length > 0 && (
        <section className="space-y-2">
          <p className="legend">Claude</p>
          {item.asked.map((a, n) => (
            <div key={n} className="space-y-1.5 rounded-lg border bg-background/40 p-2.5">
              <p className="tc text-[11px] text-muted-foreground">
                Turn {n + 1} · {clock(a.startedAt)} · took {tookWords(a.startedAt, a.endedAt)}
              </p>
              <details>
                <summary className="tc cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">What it was asked ({a.prompt.length.toLocaleString()} characters)</summary>
                <pre className="tc mt-1 max-h-96 overflow-auto rounded-md border bg-background/70 p-2 text-[10px] leading-snug whitespace-pre-wrap break-words">{a.prompt}</pre>
              </details>
              {a.error && <pre className="tc text-[11px] whitespace-pre-wrap break-words text-destructive">{a.error}</pre>}
              {a.answer !== undefined && (
                <div className="space-y-0.5">
                  <p className="tc text-[11px] text-muted-foreground">What it answered</p>
                  <pre className="tc max-h-96 overflow-auto rounded-md border bg-background/70 p-2 text-[10px] leading-snug whitespace-pre-wrap break-words">{JSON.stringify(a.answer, null, 2)}</pre>
                </div>
              )}
            </div>
          ))}
        </section>
      )}
      <ShowData data={item} label="Show this item's data" />
    </section>
  );
}
