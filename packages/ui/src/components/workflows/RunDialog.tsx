import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Workflow, WorkflowRun, WorkflowValues } from "@homestudio/contract/api";
import { Button } from "@/components/parts";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { api, retryReach } from "@/lib/api";
import { useOwnerTools } from "@/lib/owner-tools";
import { workflowsHref } from "@/lib/route";
import { countsByStep, portMap, type PortMap, registryOf } from "./graph";
import { RunForm } from "./RunForm";
import { stepState } from "./run-view";
import { WorkflowGraph } from "./WorkflowGraph";

const noop = () => {};
const EMPTY_STEPS: ReadonlySet<string> = new Set();

export interface RunSheetProps {
  workflow: Workflow;
  input?: WorkflowValues;
  project?: string | null;
  startOn?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onRun: (run: WorkflowRun) => void;
}

function RunSheetBody({
  workflow: whole,
  input,
  project,
  startOn,
  onRun,
  onClose,
}: Omit<RunSheetProps, "open" | "onOpenChange"> & { onClose: () => void }) {
  const { simple } = useOwnerTools();
  const [focus, setFocus] = useState<string | null>(null);
  const [needs, setNeeds] = useState<ReadonlySet<string>>(EMPTY_STEPS);
  const [selectedStep, setSelectedStep] = useState<string | null>(null);
  const [focusQuestion, setFocusQuestion] = useState<{ step: string; seq: number } | null>(null);
  const [resolved, setResolved] = useState<{ workflow: Workflow; ports?: PortMap }>({ workflow: whole });
  const [activeRunId, setActiveRunId] = useState<string | null>(null);

  const nodesQuery = useQuery({ queryKey: ["workflow-nodes"], queryFn: api.workflowNodes, retry: retryReach, staleTime: Infinity });
  const registry = useMemo(() => registryOf(nodesQuery.data?.nodes ?? []), [nodesQuery.data]);
  const ports = useMemo(() => portMap(resolved.workflow, registry, resolved.ports), [resolved.workflow, registry, resolved.ports]);

  const liveRun = useQuery({
    queryKey: ["workflow-run", activeRunId],
    queryFn: () => api.workflowRun(activeRunId!),
    enabled: !!activeRunId,
    retry: retryReach,
    refetchInterval: (q) => (q.state.data?.state === "running" ? 5000 : false),
  });
  const counts = useMemo(() => (liveRun.data ? countsByStep(liveRun.data.items) : {}), [liveRun.data]);
  const lit = useMemo(
    () => (liveRun.data ? Object.fromEntries(resolved.workflow.nodes.map((s) => [s.id, stepState(counts[s.id])])) : undefined),
    [liveRun.data, resolved.workflow.nodes, counts],
  );

  const handleWorkflowChange = useCallback((workflow: Workflow, nextPorts?: PortMap) => {
    setResolved((cur) => (cur.workflow === workflow && cur.ports === nextPorts ? cur : { workflow, ports: nextPorts }));
  }, []);

  const viewerHref = workflowsHref(whole.id) + (project ? `?project=${encodeURIComponent(project)}` : "");

  return (
    <>
      <SheetHeader className="border-b px-4 py-3 pr-12">
        <SheetTitle>{simple ? whole.name : `Run ${whole.name}`}</SheetTitle>
        <SheetDescription className="flex flex-wrap items-center gap-x-3 gap-y-1 type-small">
          <span>Pick what it runs on.</span>
          {!simple && !project && (
            <a href={viewerHref} onClick={onClose} className="text-primary underline-offset-4 hover:underline">
              Open in the workflow viewer
            </a>
          )}
        </SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {/* From a project the window asks its questions and no more (788): the graph stays on the Workflows page. */}
        {!project && <div className="h-48 overflow-hidden rounded-lg border bg-card/30">
          {nodesQuery.data ? (
            <WorkflowGraph
              workflow={resolved.workflow}
              ports={ports}
              nodes={registry}
              counts={counts}
              lit={lit}
              focus={focus}
              needs={needs}
              compact
              selected={selectedStep}
              onSelect={(id) => {
                setSelectedStep(id);
                if (id) setFocusQuestion((t) => ({ step: id, seq: (t?.seq ?? 0) + 1 }));
              }}
              onOpen={noop}
              readOnly
              onChange={noop}
              onRefuse={noop}
            />
          ) : (
            <p className="p-3 type-small text-muted-foreground">Loading the steps…</p>
          )}
        </div>}
        <RunForm
          key={whole.id}
          workflow={whole}
          input={input}
          project={project}
          plain={!!project}
          startOn={startOn}
          selectedStep={selectedStep}
          focusQuestion={focusQuestion}
          onFocusStep={setFocus}
          onMissing={setNeeds}
          onWorkflowChange={handleWorkflowChange}
          onCancel={onClose}
          onRun={(made) => {
            setActiveRunId(made.id);
            onRun(made);
          }}
        />
      </div>
    </>
  );
}

/**
 * Right-side Run sheet (580): compact read-only workflow graph above `RunForm` with a link to open in the workflow viewer.
 */
export function RunSheet({ workflow, onRun, input, open: held, onOpenChange, project, startOn }: RunSheetProps) {
  const [own, setOwn] = useState(false);
  const open = held ?? own;
  const setOpen = (o: boolean) => {
    setOwn(o);
    onOpenChange?.(o);
  };

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      {held === undefined && (
        <SheetTrigger asChild>
          <Button look="main">Run</Button>
        </SheetTrigger>
      )}
      <SheetContent side="right" className="flex w-[min(640px,100vw)] max-w-none flex-col gap-0 p-0 sm:max-w-none">
        {open && (
          <RunSheetBody
            key={workflow.id}
            workflow={workflow}
            input={input}
            project={project}
            startOn={startOn}
            onRun={onRun}
            onClose={() => setOpen(false)}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

/** Compatibility alias while callers finish moving to `RunSheet`. */
export const RunDialog = RunSheet;
