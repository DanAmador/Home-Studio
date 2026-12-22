import { useEffect, useMemo, useRef, useState } from "react";
import { applyNodeChanges, Background, Controls, Handle, type Edge, type Node, type NodeProps, Position, ReactFlow, type ReactFlowInstance } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { NodePort, ValueKind, Workflow, WorkflowNode, WorkflowStep } from "@homestudio/contract/api";
import { cn } from "@/lib/utils";
import { addStep, askedOf, connect, type Counts, disconnect, INPUT, layoutOf, moveStep, paletteName, plainAbout, type PortMap, removeStep, type StepPorts } from "./graph";
import { type StepState, STEP_WORD } from "./run-view";
import { KindBadge, StateCounts } from "./states";

const ROW = 18;

/** What a node is dragged out of the palette as. */
export const DRAG_NODE = "application/x-homestudio-node";

/** A port's colour by the kind of value it carries. */
const KIND_HUE: Record<ValueKind, number> = { recording: 210, tracks: 250, bit: 40, offsets: 280, composition: 150, cut: 75, approved: 120, render: 20, stills: 330, shots: 180, text: 0, brand: 0, words: 300 };
const kindColour = (kind: ValueKind) => `oklch(0.72 0.13 ${KIND_HUE[kind]})`;
const handleStyle = (p: Pick<NodePort, "kind">) => ({ background: kindColour(p.kind), width: 10, height: 10 });

type StepData = { step: WorkflowStep; node: WorkflowNode | undefined; ports: StepPorts | undefined; asked: string[]; counts: Counts; lit?: StepState | null; focus?: boolean; needs?: boolean; onOpen?: () => void; implicit?: boolean; off?: boolean };

/** A step lit by its run's state (inspects-runs 449): its border, and a word in its footer. */
const LIT_LOOK: Record<StepState, string> = {
  failed: "border-2 border-destructive",
  waiting: "border-2 border-primary",
  running: "border-2 border-primary/70 animate-pulse motion-reduce:animate-none",
  queued: "border-2 border-dashed border-muted-foreground/60",
  planned: "border-dashed",
  done: "border-2 border-ok",
  skipped: "opacity-50",
};
const LIT_TEXT: Record<StepState, string> = { failed: "text-destructive", waiting: "text-primary", running: "text-primary", queued: "text-muted-foreground", planned: "text-muted-foreground", done: "text-ok", skipped: "text-muted-foreground" };
type InputData = { name: string; kind: string };

const paramsLine = (params: WorkflowStep["params"]) =>
  Object.entries(params ?? {})
    .map(([k, v]) => `${k} ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(" · ");

/** One step: its id and node, what the node does, its params, its ports as handles named by port, and its items' states from the run. */
function StepNode({ data, selected }: NodeProps<Node<StepData, "step">>) {
  const { step, node, ports, asked, counts, lit, focus, needs, onOpen, implicit, off } = data;
  const params = paramsLine(step.params);
  const name = paletteName(node, step.node);
  const summary = node?.summary ?? (node ? plainAbout(node.about) : "This node is not in the registry.");
  const cannot = node?.runs && !node.runs.ok ? node.runs.why : undefined;
  return (
    <div
      data-focused={focus || undefined}
      data-needs={needs || undefined}
      title={cannot ? `Can't run on this machine: ${cannot}` : undefined}
      className={cn(
        "w-[260px] rounded-lg border bg-card text-card-foreground shadow-sm transition-shadow",
        (cannot || off) && "opacity-60",
        off && "border-dashed grayscale",
        !lit && !focus && needs && "border-amber-400/60",
        lit && LIT_LOOK[lit],
        focus && "border-2 border-primary ring-2 ring-primary/60 shadow-md",
        selected && "ring-2 ring-primary",
      )}
    >
      <header className="space-y-0.5 px-3 pt-2">
        <div className="flex items-center justify-between gap-1.5">
          {node ? (node.kind ? <KindBadge kind={node.kind} /> : <p className="legend">workflow</p>) : <span />}
          {needs && <span className="tc shrink-0 rounded-full border border-amber-400/50 bg-amber-400/10 px-1.5 py-px text-[10px] leading-snug text-amber-300">needs an answer</span>}
        </div>
        <p className="tc truncate text-xs font-medium">{name}</p>
        {step.id !== step.node && step.id !== name && <p className="tc truncate text-[10px] text-muted-foreground">{step.id}</p>}
        <p className="line-clamp-2 text-[11px] leading-snug text-muted-foreground" title={summary}>
          {summary}
        </p>
        {cannot && <p className="tc line-clamp-2 text-[10px] text-destructive">Can't run here: {cannot}</p>}
        {off && <p className="tc truncate text-[10px] text-muted-foreground">switched off in this variation</p>}
        {implicit && <p className="tc truncate text-[10px] text-primary">added by prep: a step reads it</p>}
        {asked.length > 0 && <p className="tc truncate text-[10px] text-primary">ask at Run: {asked.join(", ")}</p>}
        {params && (
          <p className="tc truncate text-[10px] text-muted-foreground" title={params}>
            {params}
          </p>
        )}
      </header>
      <div className="mt-1.5 grid grid-cols-2">
        <ul>
          {ports?.takes.map((p) => (
            <li key={p.name} className="tc relative flex items-center text-[10px] text-muted-foreground" style={{ height: ROW }} title={p.description}>
              <Handle type="target" position={Position.Left} id={p.name} style={handleStyle(p)} />
              <span className="truncate pl-3">{p.name}</span>
            </li>
          ))}
        </ul>
        <ul>
          {ports?.makes.map((p) => (
            <li key={p.name} className="tc relative flex items-center justify-end text-[10px] text-muted-foreground" style={{ height: ROW }} title={p.description}>
              <span className="truncate pr-3">
                {p.name}
                {p.list ? " []" : ""}
              </span>
              <Handle type="source" position={Position.Right} id={p.name} style={handleStyle(p)} />
            </li>
          ))}
        </ul>
      </div>
      <footer className="flex items-center justify-between gap-2 border-t px-3 py-1.5">
        <StateCounts counts={counts} />
        {lit && <span className={cn("tc shrink-0 text-[10px]", LIT_TEXT[lit])}>{STEP_WORD[lit]}</span>}
        {onOpen && (
          <button onClick={onOpen} className="nodrag tc shrink-0 rounded border px-1.5 py-0.5 text-[10px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
            open inside ▸
          </button>
        )}
      </footer>
    </div>
  );
}

/** A run input: what the run is started on. */
function InputNode({ data }: NodeProps<Node<InputData, "input">>) {
  return (
    <div className="relative w-[150px] rounded-full border border-dashed bg-background px-3 py-1.5 text-center">
      <p className="tc truncate text-xs">{data.name}</p>
      <p className="tc text-[10px] text-muted-foreground">{data.kind}</p>
      <Handle type="source" position={Position.Right} id={data.name} style={handleStyle({ kind: data.kind as ValueKind })} />
    </div>
  );
}

/**
 * A step is a focusable node (React Flow gives it Tab): Enter picks it, which opens it in the inspector, and the arrow keys move focus to the nearest
 * step that way, the key spent so React Flow does not also nudge the node (⇧ + arrow still nudges it, when the graph is editable).
 */
function keyOnNode(e: React.KeyboardEvent<HTMLElement>, onSelect: (step: string | null) => void) {
  const node = (e.target as HTMLElement).closest<HTMLElement>(".react-flow__node");
  if (!node || e.target !== node || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "Enter" && node.classList.contains("react-flow__node-step")) {
    e.preventDefault();
    return onSelect(node.dataset.id ?? null);
  }
  if (e.shiftKey || !e.key.startsWith("Arrow")) return;
  const dir = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number] | undefined>)[e.key];
  if (!dir) return;
  const at = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const from = at(node);
  let best: { el: HTMLElement; cost: number } | null = null;
  for (const el of e.currentTarget.querySelectorAll<HTMLElement>(".react-flow__node-step")) {
    if (el === node) continue;
    const p = at(el);
    const along = (p.x - from.x) * dir[0] + (p.y - from.y) * dir[1];
    if (along <= 0) continue;
    const across = Math.abs((p.x - from.x) * dir[1]) + Math.abs((p.y - from.y) * dir[0]);
    const cost = along + 2 * across;
    if (!best || cost < best.cost) best = { el, cost };
  }
  e.preventDefault();
  e.stopPropagation();
  best?.el.focus();
}

/** The smallest zoom the opening fit may use, so a wide workflow stays readable. */
const FIT_MIN_ZOOM = 0.6;

const nodeTypes = { step: StepNode, input: InputNode };

/**
 * A workflow as React Flow draws it, left to right (dagre), and edits: nodes move (their place goes into the file's `layout`), wires are made
 * and taken away through `connect` and `disconnect`, which say why they refuse, a node dropped from the palette is added and Delete removes one.
 * The nodes and edges are derived from the file; the nodes are held here only while one is dragged.
 */
export function WorkflowGraph({ workflow, ports, nodes: registry, counts, lit, focus, needs, compact = false, selected, onSelect, onOpen, readOnly, implicit, off, onChange, onRefuse }: { workflow: Workflow; ports: PortMap; nodes: ReadonlyMap<string, WorkflowNode>; counts: Record<string, Counts>; lit?: Record<string, StepState | null>; focus?: string | null; needs?: ReadonlySet<string>; compact?: boolean; selected: string | null; onSelect: (step: string | null) => void; onOpen: (step: string) => void; readOnly: boolean; implicit?: readonly string[]; off?: readonly string[]; onChange: (workflow: Workflow) => void; onRefuse: (why: string | null) => void }) {
  const { places, edges } = useMemo(() => layoutOf(workflow, ports), [workflow, ports]);
  const derived = useMemo(
    () =>
      places.map((p): Node => {
        const position = { x: p.x, y: p.y };
        if (p.kind === "input") return { id: p.id, type: "input", position, data: { name: p.id.slice(INPUT.length), kind: workflow.inputs?.[p.id.slice(INPUT.length)] ?? "" } satisfies InputData };
        const step = workflow.nodes.find((s) => s.id === p.id)!;
        return {
          id: p.id,
          type: "step",
          position,
          selected: p.id === selected,
          data: {
            step,
            node: registry.get(step.node),
            ports: ports[step.id],
            asked: Object.keys(askedOf(step, ports[step.id])),
            counts: counts[p.id] ?? {},
            lit: lit?.[p.id],
            focus: focus === p.id,
            needs: needs?.has(p.id),
            onOpen: step.node === "workflow" && step.params?.workflow ? () => onOpen(step.id) : undefined,
            implicit: implicit?.includes(step.id),
            off: off?.includes(step.id),
          } satisfies StepData,
        };
      }),
    [places, workflow, registry, ports, counts, lit, focus, needs, selected, onOpen, implicit, off],
  );
  const [nodes, setNodes] = useState(derived);
  useEffect(() => setNodes(derived), [derived]);
  const flowEdges = useMemo(
    (): Edge[] =>
      edges.map((e) => {
        const hot = !!focus && (e.source === focus || e.target === focus);
        return {
          ...e,
          animated: hot,
          style: hot ? { stroke: "var(--primary)", strokeWidth: 2.5 } : { stroke: "var(--muted-foreground)" },
        };
      }),
    [edges, focus],
  );
  const flow = useRef<ReactFlowInstance | null>(null);
  const fitMin = compact ? 0.15 : FIT_MIN_ZOOM;
  useEffect(() => {
    if (!compact || !flow.current) return;
    const frame = requestAnimationFrame(() => void flow.current?.fitView({ padding: 0.12, minZoom: fitMin }));
    return () => cancelAnimationFrame(frame);
  }, [compact, fitMin, places]);
  const apply = (made: { workflow: Workflow } | { refused: string }) => {
    if ("refused" in made) return onRefuse(made.refused);
    onRefuse(null);
    onChange(made.workflow);
  };

  return (
    <div className="h-full min-h-0 bg-card/30" onKeyDownCapture={(e) => keyOnNode(e, onSelect)}>
      <ReactFlow
        nodes={nodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        onInit={(i) => {
          flow.current = i;
          if (compact) return;
          // A graph too wide to fit at readable size (minZoom below) opens at its left edge, not its middle.
          // ponytail: waits a beat for the fit; a slow measure leaves it centred.
          setTimeout(() => {
            const { y, zoom } = i.getViewport();
            if (zoom <= FIT_MIN_ZOOM + 0.01) void i.setViewport({ x: 24 - i.getNodesBounds(i.getNodes()).x * zoom, y, zoom });
          }, 150);
        }}
        onNodesChange={(c) => setNodes((ns) => applyNodeChanges(c, ns))}
        onNodeDragStop={(_, n) => onChange(moveStep(workflow, n.id, n.position))}
        onConnect={(c) => apply(connect(workflow, ports, c))}
        onBeforeDelete={async ({ nodes: ns, edges: es }) => ({ nodes: ns.filter((n) => n.type === "step"), edges: es })}
        onDelete={({ nodes: ns, edges: es }) => {
          // The edges of a node deleted go with it; the others are wires taken away.
          const gone = new Set(ns.map((n) => n.id));
          if (gone.size > 0) onSelect(null);
          const removed = ns.reduce((w, n) => removeStep(w, n.id), workflow);
          const wires = es.filter((e) => !gone.has(e.source) && !gone.has(e.target));
          apply(wires.reduce<{ workflow: Workflow } | { refused: string }>((made, e) => ("workflow" in made ? disconnect(made.workflow, e.target, e.targetHandle!, e) : made), { workflow: removed }));
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes(DRAG_NODE)) e.preventDefault();
        }}
        onDrop={(e) => {
          const raw = e.dataTransfer.getData(DRAG_NODE);
          if (!raw || !flow.current) return;
          e.preventDefault();
          // The payload is the drop as JSON: `{ id, params? }`.
          const added = addStep(workflow, JSON.parse(raw), flow.current.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
          onChange(added.workflow);
          onSelect(added.id);
        }}
        // A Prep workflow has no places of its own: dagre lays it out every time.
        nodesDraggable={!readOnly && !workflow.prep}
        nodesConnectable={!readOnly}
        deleteKeyCode={readOnly ? null : undefined}
        fitView
        fitViewOptions={{ padding: compact ? 0.12 : 0.15, minZoom: fitMin }}
        minZoom={compact ? 0.15 : 0.2}
        onNodeClick={(_, n) => onSelect(n.type === "step" ? n.id : null)}
        onPaneClick={() => onSelect(null)}
        colorMode="dark"
      >
        <Background />
        {!compact && <Controls showInteractive={false} />}
      </ReactFlow>
    </div>
  );
}
