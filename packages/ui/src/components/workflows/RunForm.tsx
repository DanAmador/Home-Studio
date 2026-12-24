import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormQuestion, type ValueKind, type Workflow, type WorkflowRun, type WorkflowValue, type WorkflowValues, withPreset } from "@homestudio/contract/api";
import { AgentReason } from "@/components/AgentReason";
import { Field, type FieldControl, Button as PartButton, Status } from "@/components/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, explain, retryReach } from "@/lib/api";
import { lengthWords } from "@/lib/library";
import { useWorkflowForm } from "./form";
import { useOwnerTools } from "@/lib/owner-tools";
import { askedOf, countsByStep, edgesOf, fileOf, foldersOf, INPUT, paletteName, portMap, type PortMap, type Registry, registryOf, runnableOf, waitsOn } from "./graph";
import { RunPanel } from "./RunPanel";
import { TryOnOneClip } from "./TryOnOneClip";
import { StateCounts } from "./states";
import { bySuit, useProjectKind } from "./suits";

/** The kinds a run can be started on from here: a recording out of the library, a composition out of the store, and what a param left open asks for: a brand kit or a text. */
const PICKABLE: ValueKind[] = ["recording", "composition", "brand", "text", "cut"];
/** The kinds that take several: one branch each (283). */
const MANY: ValueKind[] = ["recording", "composition"];
const EMPTY_STEPS: ReadonlySet<string> = new Set();

const listed = (v: WorkflowValues[string] | undefined): WorkflowValue[] => ([] as WorkflowValue[]).concat(v ?? []);

const valuesOf = (v?: WorkflowValues): Record<string, WorkflowValue[]> =>
  v ? Object.fromEntries(Object.entries(v).map(([name, val]) => [name, listed(val)])) : {};

/** Every step id in `workflow` that reads the run input `question.id`, in workflow step order (falling back to `question.step`). */
export function stepsForQuestion(workflow: Workflow, ports: PortMap, question: Pick<FormQuestion, "id" | "step">): string[] {
  const hit = new Set<string>();
  for (const e of edgesOf(workflow, ports)) if (e.source === INPUT + question.id) hit.add(e.target);
  for (const step of workflow.nodes) {
    const stepPorts = ports[step.id];
    if (stepPorts) {
      if (Object.values(askedOf(step, stepPorts)).includes(question.id)) hit.add(step.id);
    } else if (Object.values(step.from ?? {}).flat().includes(question.id)) {
      hit.add(step.id);
    }
  }
  if (question.step && (workflow.nodes.some((s) => s.id === question.step) || hit.size === 0)) hit.add(question.step);
  const ordered = workflow.nodes.map((s) => s.id).filter((id) => hit.has(id));
  for (const id of hit) if (!ordered.includes(id)) ordered.push(id);
  return ordered;
}

/** Human-readable step names for `stepIds`, disambiguated with step id when two steps in the workflow share a display name. */
export function stepFeedLabels(workflow: Workflow, registry: Registry, stepIds: readonly string[]): string[] {
  const names = new Map<string, number>();
  for (const s of workflow.nodes) {
    const label = paletteName(registry.get(s.node), s.id);
    names.set(label, (names.get(label) ?? 0) + 1);
  }
  return stepIds.map((id) => {
    const step = workflow.nodes.find((s) => s.id === id);
    if (!step) return id;
    const label = paletteName(registry.get(step.node), step.id);
    return (names.get(label) ?? 0) > 1 && label !== step.id ? `${label} (${step.id})` : label;
  });
}

/** Every step id that depends on a required question whose answer is currently empty. */
export function missingSteps(
  questions: readonly FormQuestion[],
  optional: ReadonlySet<string>,
  given: (id: string) => boolean,
  workflow: Workflow,
  ports: PortMap,
): Set<string> {
  const missing = new Set<string>();
  for (const q of questions) {
    if (optional.has(q.id) || given(q.id)) continue;
    for (const stepId of stepsForQuestion(workflow, ports, q)) missing.add(stepId);
  }
  return missing;
}

/** Picks the best question to focus when a step is clicked on the graph (missing required first, then required, then optional). */
export function questionForStep(
  stepId: string,
  questions: readonly FormQuestion[],
  workflow: Workflow,
  ports: PortMap,
  isMissing: (id: string) => boolean,
): FormQuestion | undefined {
  const matches = questions.filter((q) => stepsForQuestion(workflow, ports, q).includes(stepId));
  return matches.find((q) => isMissing(q.id)) ?? matches.find((q) => q.required) ?? matches[0];
}

/** A cut picked out of a composition's cuts (inspects-runs 460): its range goes with it, so the steps act on that stretch only. */
function CutPicker({ compositions, picked, onChange, error }: { compositions: { value: string; label: string }[]; picked: WorkflowValue[]; onChange: (values: WorkflowValue[]) => void; error?: string }) {
  const [source, setSource] = useState<string>(typeof picked[0]?.data?.source === "string" ? (picked[0].data.source as string) : "");
  const cuts = useQuery({ queryKey: ["cuts", source], queryFn: () => api.cuts(source), retry: retryReach, enabled: !!source });
  const ranges = cuts.data?.ranges ?? [];
  const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
  return (
    <span className="block space-y-1.5">
      <Select value={source} onValueChange={(v) => { setSource(v); onChange([]); }}>
        <SelectTrigger size="sm" className="tc w-full text-xs" aria-label="The composition the cut is of">
          <SelectValue placeholder="Pick the composition first" />
        </SelectTrigger>
        <SelectContent>
          {compositions.map((o) => (
            <SelectItem key={o.value} value={o.value} className="tc text-xs">
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {source && cuts.isPending && <span className="block text-xs text-muted-foreground">Reading its cuts…</span>}
      {source && cuts.data && ranges.length === 0 && <span className="block rounded-md border p-1.5 text-xs text-muted-foreground">No cuts</span>}
      {ranges.length > 0 && (
        <span className="block max-h-48 space-y-0.5 overflow-y-auto rounded-md border p-1.5">
          {ranges.map((r) => {
            const on = picked.some((v) => v.id === r.id);
            return (
              <label key={r.id} className="tc flex items-center gap-2 text-xs">
                <input type="checkbox" checked={on} onChange={() => onChange(on ? picked.filter((v) => v.id !== r.id) : [...picked, { kind: "cut", id: r.id, data: { source, name: r.name, from: r.from, to: r.to } }])} />
                <span className="min-w-0 flex-1 truncate" title={r.name}>{r.name}</span>
                <span className="shrink-0 text-[12px] text-muted-foreground">{clock(r.from)}–{clock(r.to)}</span>
              </label>
            );
          })}
        </span>
      )}
      {error && <span role="alert" className="block text-xs text-destructive">{error}</span>}
    </span>
  );
}

export interface RunFormProps {
  workflow: Workflow;
  input?: WorkflowValues;
  project?: string | null;
  startOn?: string;
  onRun: (run: WorkflowRun) => void;
  onFocusStep?: (step: string | null) => void;
  onMissing?: (steps: ReadonlySet<string>) => void;
  /** Incrementing request to scroll/focus the question feeding `step` when clicked on the graph. */
  focusQuestion?: { step: string; seq: number } | null;
  /** Passed through to `RunPanel` after Run starts. */
  selectedStep?: string | null;
  prefix?: string;
  /** Reports the preset-resolved workflow and checked ports so an accompanying graph stays in sync. */
  onWorkflowChange?: (workflow: Workflow, ports?: PortMap) => void;
  onCancel?: () => void;
  /** The window opened from a project (788): only the questions, in the shared parts, everything else behind More, and no graph to feed. */
  plain?: boolean;
}

/**
 * The run form of a workflow (579, 580): its preset switch, questions (each showing which steps it feeds), Save these settings as…,
 * dry plan preview and Run; once Run starts it becomes `RunPanel` for that run.
 */
export function RunForm({ workflow: whole, input: preset, project, startOn, onRun, onFocusStep, onMissing, focusQuestion, selectedStep = null, prefix = "", onWorkflowChange, onCancel, plain }: RunFormProps) {
  const queryClient = useQueryClient();
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [startedRun, setStartedRun] = useState<WorkflowRun | null>(null);
  const activeRunId = startedRun?.id ?? null;

  const lastRun = useQuery({ queryKey: ["workflow-runs", { project, workflow: whole.id }], queryFn: () => api.workflowRuns({ project: project!, workflow: whole.id }), retry: retryReach, enabled: !!project && !activeRunId });
  const last = project ? (lastRun.data ?? []).find((r) => r.preset)?.preset : undefined;
  const asking = chosen ?? startOn ?? last;
  const form = useWorkflowForm(whole, asking, { otherwise: chosen, enabled: (!project || !lastRun.isPending) && !activeRunId });
  // Why no AI agent can answer this preset's run, by the engine's own rule (755).
  const agentReason = form.data?.agent ?? null;
  const presets = form.data?.presets ?? [];
  const projectKind = useProjectKind(project);
  const { suited: suitedPresets, other: otherPresets } = bySuit(presets, projectKind);
  const current = presets.find((p) => p.id === (chosen ?? form.data?.preset));
  const workflow = useMemo(() => withPreset(whole, current?.by === "you" ? current.steps : current?.id) ?? whole, [whole, current?.by, current?.steps, current?.id]);
  const asked = { ...(current ? { preset: current.id } : {}), ...(project !== undefined ? { project } : {}) };

  // Who is on stage is rarely new: the plain window starts with what the project's newest run was told. The list carries no inputs, so that run is read.
  const newest = plain ? [...(lastRun.data ?? [])].sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0]?.id : undefined;
  const before = useQuery({ queryKey: ["workflow-run", newest], queryFn: () => api.workflowRun(newest!), retry: retryReach, enabled: !!newest && !activeRunId });
  const lastCast = before.data?.input.cast;
  const [typed, setPicked] = useState<Record<string, WorkflowValue[]>>(() => valuesOf(preset));
  const picked = useMemo(() => (lastCast && !typed.cast ? { ...typed, cast: listed(lastCast) } : typed), [typed, lastCast]);
  const touchedInput = useRef(false);
  useEffect(() => {
    if (!touchedInput.current && preset) setPicked(valuesOf(preset));
  }, [preset]);

  const questions: FormQuestion[] = form.data?.questions ?? [];
  const hasRecording = questions.some((q) => q.kind === "recording");
  const optional = useMemo(() => new Set(questions.filter((q) => !q.required || (hasRecording && q.kind === "composition")).map((q) => q.id)), [questions, hasRecording]);
  const inputs: [string, ValueKind][] = questions.map((q) => [q.id, q.kind]);

  const pickPreset = (id: string) => {
    touchedInput.current = true;
    setChosen(id);
    const p = presets.find((x) => x.id === id);
    if (p?.by === "you") setPicked(Object.fromEntries(Object.entries(p.answers).map(([name, v]) => [name, listed(v)])));
  };

  const [saving, setSaving] = useState<string | null>(null);
  const given = (name: string) => (picked[name]?.length ?? 0) > 0 && picked[name]!.every((v) => v.id.trim());
  const unsupported = inputs.filter(([name, kind]) => !PICKABLE.includes(kind) && !optional.has(name) && !given(name));
  const complete = inputs.every(([name]) => optional.has(name) || given(name)) && unsupported.length === 0;
  const recordingsGiven = inputs.filter(([name, kind]) => kind === "recording" && given(name)).flatMap(([name]) => picked[name]!);
  const input: WorkflowValues = Object.fromEntries(
    inputs
      .map(([name, kind]): [string, WorkflowValue[]] => [name, given(name) ? picked[name]! : kind === "composition" ? recordingsGiven : []])
      .filter(([, values]) => values.length > 0)
      .map(([name, values]) => [name, values.length === 1 ? values[0]! : values]),
  );

  const [tried, setTried] = useState(false);
  const missing = (name: string, kind: ValueKind) => (tried && !optional.has(name) && !given(name) ? (kind === "cut" ? "Tick a cut" : "Pick one") : undefined);
  const [more, setMore] = useState(false);
  const words = (q: FormQuestion) => (q.label === q.id ? q.id.replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase()) : q.label);
  const set = (name: string, values: WorkflowValue[]) => {
    touchedInput.current = true;
    setPicked((p) => ({ ...p, [name]: values }));
  };

  const nodesQuery = useQuery({ queryKey: ["workflow-nodes"], queryFn: api.workflowNodes, retry: retryReach, staleTime: Infinity });
  const registry = useMemo(() => registryOf(nodesQuery.data?.nodes ?? []), [nodesQuery.data]);
  const library = useQuery({ queryKey: ["library"], queryFn: () => api.library(), retry: retryReach, enabled: !activeRunId });
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.projects(), retry: retryReach, enabled: !!project && !activeRunId });
  const mine = new Set((projects.data?.projects ?? []).find((p) => p.name === project)?.folders.map((f) => f.name) ?? []);
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  const machine = useQuery({ queryKey: ["workflow-machine", workflow], queryFn: () => api.checkWorkflow(fileOf(runnableOf(workflow))), retry: false, enabled: !activeRunId });
  const ports = useMemo(() => portMap(workflow, registry, machine.data?.ports), [workflow, registry, machine.data?.ports]);
  const plan = useQuery({ queryKey: ["workflow-plan", workflow.id, chosen, input], queryFn: () => api.planWorkflow(workflow.id, { ...asked, input }), retry: false, enabled: complete && !form.isPending && !activeRunId });

  useEffect(() => {
    onWorkflowChange?.(workflow, machine.data?.ports);
  }, [onWorkflowChange, workflow, machine.data?.ports]);

  const [hoveredStep, setHoveredStep] = useState<string | null>(null);
  const [focusedStep, setFocusedStep] = useState<string | null>(null);
  const activeFocus = activeRunId ? null : (hoveredStep ?? focusedStep);
  const lastFocusRef = useRef<string | null>(null);
  useEffect(() => {
    if (!onFocusStep || lastFocusRef.current === activeFocus) return;
    lastFocusRef.current = activeFocus;
    onFocusStep(activeFocus);
  }, [onFocusStep, activeFocus]);
  useEffect(() => () => {
    if (lastFocusRef.current !== null) onFocusStep?.(null);
    onMissing?.(EMPTY_STEPS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const missingSet = useMemo(() => {
    if (activeRunId) return EMPTY_STEPS;
    return missingSteps(questions, optional, given, workflow, ports);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRunId, questions, optional, picked, workflow, ports]);
  const missingKey = useMemo(() => [...missingSet].sort().join("\0"), [missingSet]);
  const lastMissingRef = useRef<string>("");
  useEffect(() => {
    if (!onMissing || lastMissingRef.current === missingKey) return;
    lastMissingRef.current = missingKey;
    onMissing(missingSet);
  }, [onMissing, missingKey, missingSet]);

  const formRef = useRef<HTMLDivElement>(null);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  useEffect(() => {
    if (!focusQuestion || activeRunId) return;
    const match = questionForStep(focusQuestion.step, questions, workflow, ports, (id) => !optional.has(id) && !given(id));
    if (!match) return;
    if (optional.has(match.id) && !more) {
      setMore(true);
      setPendingFocusId(match.id);
      return;
    }
    setPendingFocusId(match.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusQuestion?.seq, focusQuestion?.step]);

  useEffect(() => {
    if (!pendingFocusId) return;
    const box = formRef.current?.querySelector<HTMLElement>(`[data-question-id="${CSS.escape(pendingFocusId)}"]`);
    if (!box) return;
    setPendingFocusId(null);
    box.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    box.querySelector<HTMLElement>("input:not([aria-hidden]), textarea, [role=combobox]")?.focus();
  }, [pendingFocusId, more, questions]);

  const liveRunQuery = useQuery({
    queryKey: ["workflow-run", activeRunId],
    queryFn: () => api.workflowRun(activeRunId!),
    enabled: !!activeRunId,
    retry: retryReach,
    refetchInterval: (q) => (q.state.data?.state === "running" ? 5000 : false),
  });

  // Try on one clip (581): the one recording picked, run on a stretch of it marked on its sound.
  const footage = inputs.find(([name, kind]) => kind === "recording" && picked[name]?.length === 1)?.[0];
  const footageId = footage ? picked[footage]![0]!.id : null;
  const footageSeconds = footageId ? (library.data?.folders ?? []).flatMap((f) => f.recordings).find((r) => r.path === footageId)?.seconds : null;
  const [trying, setTrying] = useState(false);
  const run = useMutation({
    mutationFn: (stretch?: { from: number; to: number }) => api.runWorkflow(workflow.id, { ...asked, input: stretch && footage ? { ...input, [footage]: { kind: "recording", id: footageId!, data: stretch } } : input }),
    onSuccess: (made) => {
      queryClient.setQueryData(["workflow-run", made.id], made);
      setStartedRun(made);
      setHoveredStep(null);
      setFocusedStep(null);
      onRun(made);
    },
  });

  const [saveWhere, setSaveWhere] = useState<"store" | "configuration">("store");
  const save = useMutation({
    mutationFn: (name: string) => api.saveRunPreset(whole.id, { name, answers: input, where: saveWhere, ...(current ? { steps: current.by === "you" ? current.steps : current.id } : {}) }),
    onSuccess: (made) => {
      setSaving(null);
      setChosen(made.id);
      void form.refetch();
    },
  });

  const brands = useQuery({ queryKey: ["brands"], queryFn: api.brands, retry: retryReach, enabled: !activeRunId && inputs.some(([, k]) => k === "brand") });
  const options = (kind: ValueKind) =>
    kind === "brand"
      ? (brands.data?.brands ?? []).map((b) => ({ value: b.id, label: b.name === b.id ? b.id : `${b.name} (${b.id})` }))
      : kind === "recording"
        ? [...(library.data?.folders ?? [])]
            .sort((a, b) => Number(mine.has(b.name)) - Number(mine.has(a.name)))
            .flatMap((f) => f.recordings.filter((r) => r.kind !== "image").map((r) => ({ value: r.path, label: `${r.path.split("/").pop()}${r.seconds ? ` · ${lengthWords(r.seconds)}` : ""} · ${f.name}` })))
        : (compositions.data ?? []).map((c) => ({ value: c.name, label: c.title === c.name ? c.name : `${c.title} (${c.name})` }));

  const { simple } = useOwnerTools();
  const activeRun = liveRunQuery.data ?? startedRun;
  if (activeRun) {
    return <RunPanel run={activeRun} step={selectedStep} prefix={prefix} compositions={compositions.data ?? []} />;
  }

  const presetSelect = (control?: FieldControl) => (
          <Select value={current?.id ?? ""} onValueChange={pickPreset}>
            <SelectTrigger {...control} size="sm" className={control ? "w-full type-body" : "tc w-full text-xs"} aria-label={simple || control ? "Style" : "Preset"}>
              <SelectValue placeholder={simple ? "Pick a style" : "Pick a preset"} />
            </SelectTrigger>
            <SelectContent>
              {suitedPresets.map((p) => (
                <SelectItem key={p.id} value={p.id} className="tc text-xs">
                  {p.name}{p.by === "you" ? " (yours)" : ""}
                </SelectItem>
              ))}
              {otherPresets.length > 0 && <SelectSeparator />}
              {otherPresets.length > 0 && (
                <SelectGroup>
                  <SelectLabel className="legend">Other kinds</SelectLabel>
                  {otherPresets.map((p) => (
                    <SelectItem key={p.id} value={p.id} className="tc text-xs">
                      {p.name}{p.by === "you" ? " (yours)" : ""}
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
            </SelectContent>
          </Select>
  );

  // The plain window's recordings are the project's own and what is picked already; More lists the whole library.
  const startedWith = new Set(Object.values(valuesOf(preset)).flat().map((v) => v.id));
  const offered = (name: string, kind: ValueKind) => {
    const all = [...options(kind), ...(picked[name] ?? []).filter((v) => !options(kind).some((o) => o.value === v.id)).map((v) => ({ value: v.id, label: v.id.split("/").pop()! }))];
    if (!plain || more || kind !== "recording") return all;
    const near = all.filter((o) => mine.has(o.value.split("/")[0]!) || startedWith.has(o.value) || (picked[name] ?? []).some((v) => v.id === o.value));
    return near.length > 0 ? near : all;
  };
  const checklist = (name: string, kind: ValueKind) => (
    <>
      {kind === "recording" &&
        foldersOf(offered(name, kind).map((o) => o.value)).map(({ folder, paths }) => {
          const all = paths.every((p) => (picked[name] ?? []).some((v) => v.id === p));
          if (plain && paths.length < 2) return null;
          return (
            <label key={folder} className={plain ? "flex items-center gap-2 type-small text-muted-foreground" : "tc flex items-center gap-2 text-xs text-muted-foreground"}>
              <input type="checkbox" aria-label={`All of ${folder}`} checked={all} onChange={() => set(name, all ? (picked[name] ?? []).filter((v) => !paths.includes(v.id)) : [...(picked[name] ?? []), ...paths.filter((p) => !(picked[name] ?? []).some((v) => v.id === p)).map((id) => ({ kind, id }))])} />
              all of {folder} ({paths.length})
            </label>
          );
        })}
      <span className={plain ? "block max-h-40 space-y-1.5 overflow-y-auto rounded-md border bg-card p-2.5 type-body" : "block max-h-40 space-y-0.5 overflow-y-auto rounded-md border p-1.5"}>
        {offered(name, kind).map((o) => {
          const on = (picked[name] ?? []).some((v) => v.id === o.value);
          return (
            <label key={o.value} className={plain ? "flex items-center gap-2 break-all" : "tc flex items-center gap-2 text-xs"}>
              <input type="checkbox" aria-label={o.label} checked={on} onChange={() => set(name, on ? (picked[name] ?? []).filter((v) => v.id !== o.value) : [...(picked[name] ?? []), { kind, id: o.value }])} />
              {o.label}
            </label>
          );
        })}
      </span>
    </>
  );

  const plainQuestion = (q: FormQuestion) => {
    const { id: name, kind } = q;
    const label = `${kind === "recording" ? "Which recordings" : words(q)}${optional.has(name) ? " (optional)" : ""}`;
    const needed = !optional.has(name) && !given(name);
    const help = name === "cast" ? "Their names, with a comma between them." : kind === "recording" ? undefined : q.help;
    const hint = needed ? (
      <span className="flex flex-wrap items-center gap-x-2">
        <Status is="needs-you">Needed</Status>
        {help}
      </span>
    ) : help;
    const error = tried && needed ? (name === "cast" ? "Say who is on stage." : kind === "cut" ? "Tick a cut." : "Pick one.") : undefined;
    if (kind === "text")
      return <Field key={name} label={label} hint={hint} error={error} required={!optional.has(name)} placeholder={q.example ? `For example: ${q.example}` : undefined} value={picked[name]?.[0]?.id ?? ""} onChange={(e) => set(name, [{ kind, id: e.target.value }])} />;
    return (
      <Field key={name} label={label} hint={hint} error={error}>
        {(control) =>
          MANY.includes(kind) ? (
            <div {...control} role="group" aria-label={label} className="space-y-1.5">{checklist(name, kind)}</div>
          ) : kind === "cut" ? (
            <div {...control}>
              <CutPicker compositions={(compositions.data ?? []).map((c) => ({ value: c.name, label: c.title === c.name ? c.name : `${c.title} (${c.name})` }))} picked={picked[name] ?? []} onChange={(values) => set(name, values)} />
            </div>
          ) : (
            <Select value={picked[name]?.[0]?.id ?? ""} onValueChange={(v) => set(name, [{ kind, id: v }])}>
              <SelectTrigger {...control} size="sm" className="w-full type-body">
                <SelectValue placeholder="Pick one" />
              </SelectTrigger>
              <SelectContent>
                {options(kind).map((o) => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        }
      </Field>
    );
  };

  const tryOne = () => (complete ? setTrying(true) : setTried(true));
  const start = () => (complete ? run.mutate(undefined) : setTried(true));
  // Everything but the questions waits behind More in the plain window.
  const extras = !plain || more;
  const shownQuestions = [...questions.filter((q) => !optional.has(q.id)), ...(more ? questions.filter((q) => optional.has(q.id)) : [])];

  return (
    <div ref={formRef} className={plain ? "min-w-0 space-y-4" : "min-w-0 space-y-3"}>
      {presets.length > 0 && plain && (
        <Field label="Style" hint={current?.summary}>
          {(control) => presetSelect(control)}
        </Field>
      )}
      {presets.length > 0 && !plain && (
        <div className="block space-y-1">
          <span className="legend">{simple ? "Style" : "preset"}</span>
          {presetSelect()}
          {current?.summary && <p className="text-xs text-muted-foreground">{current.summary}</p>}
        </div>
      )}
      {plain && shownQuestions.map(plainQuestion)}
      {!plain && shownQuestions.map((q) => {
        const name = q.id;
        const kind = q.kind;
        const help = simple && name === "cast" && q.step === "prep"
          ? "List the names as they should appear in captions. Include the host’s role if there is one."
          : q.help;
        const stepIds = stepsForQuestion(workflow, ports, q);
        const feedNames = stepFeedLabels(workflow, registry, stepIds);
        const emptyRequired = !optional.has(name) && !given(name);
        return (
          <div
            key={name}
            data-question-id={name}
            data-question-step={q.step}
            onMouseEnter={() => setHoveredStep(q.step)}
            onMouseLeave={() => setHoveredStep((cur) => (cur === q.step ? null : cur))}
            onFocusCapture={() => setFocusedStep(q.step)}
            onBlurCapture={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusedStep((cur) => (cur === q.step ? null : cur));
            }}
            className="block space-y-1 rounded-md p-1 -m-1 transition-colors hover:bg-accent/30"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="legend">
                {words(q)}
                {optional.has(name) && " · optional"}
              </span>
              {feedNames.length > 0 && <span className="tc text-[12px] text-muted-foreground">feeds {feedNames.join(", ")}</span>}
            </div>
            {help && kind !== "recording" && <p className="text-[12px] leading-snug text-muted-foreground">{help}</p>}
            {kind === "text" ? (
              <Textarea className="tc text-xs" aria-label={words(q)} placeholder={q.example ? `For example: ${q.example}` : optional.has(name) ? "Optional: the run goes without it when left empty." : undefined} value={picked[name]?.[0]?.id ?? ""} onChange={(e) => set(name, [{ kind, id: e.target.value }])} />
            ) : MANY.includes(kind) ? (
              checklist(name, kind)
            ) : kind === "cut" ? (
              <CutPicker
                compositions={(compositions.data ?? []).map((c) => ({ value: c.name, label: c.title === c.name ? c.name : `${c.title} (${c.name})` }))}
                picked={picked[name] ?? []}
                onChange={(values) => set(name, values)}
                error={missing(name, kind)}
              />
            ) : PICKABLE.includes(kind) ? (
              <Select value={picked[name]?.[0]?.id ?? ""} onValueChange={(v) => set(name, [{ kind, id: v }])}>
                <SelectTrigger size="sm" className="tc w-full text-xs" aria-label={words(q)}>
                  <SelectValue placeholder="Pick one" />
                </SelectTrigger>
                <SelectContent>
                  {options(kind).map((o) => (
                    <SelectItem key={o.value} value={o.value} className="tc text-xs">
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <p className="text-xs text-muted-foreground">{given(name) ? (picked[name]!.length > 1 ? `${picked[name]!.length} ${kind}s, one item each` : picked[name]![0]!.id.split("/").pop()) : `A ${kind} can't be picked here.`}</p>
            )}
            {emptyRequired && !missing(name, kind) && <p className="tc text-[12px] text-amber-300/90">needs an answer</p>}
          </div>
        );
      })}
      {!plain && questions.some((q) => optional.has(q.id)) && (
        <button type="button" className="tc mr-4 text-xs underline underline-offset-4 hover:text-foreground" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? "Fewer options" : "More"}
        </button>
      )}
      {plain && !form.isPending && (
        <PartButton look="bare" className="-ml-3.5" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? "Fewer options" : "More"}
        </PartButton>
      )}
      {!plain && inputs.map(([name, kind]) => kind !== "cut" && missing(name, kind) && (
        <p key={name} role="alert" className="text-xs text-destructive">{words(questions.find((q) => q.id === name)!)}: {missing(name, kind)}</p>
      ))}
      {form.isPending && <p className="text-xs text-muted-foreground">Reading the form…</p>}
      {extras && inputs.length > 0 && (
        saving === null ? (
          <button type="button" className="tc text-xs underline underline-offset-4 hover:text-foreground disabled:opacity-50" disabled={!complete} onClick={() => setSaving("")}>
            {simple ? "Remember these" : "Save these settings as…"}
          </button>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Input className="tc h-7 text-xs" aria-label={simple ? "Style name" : "Name of the preset"} autoFocus placeholder={simple ? "Style name" : "Name of the preset"} value={saving} onChange={(e) => setSaving(e.target.value)} />
            {!simple && (
              <select
                aria-label="Preset save target"
                value={saveWhere}
                onChange={(e) => setSaveWhere(e.target.value as "store" | "configuration")}
                className="h-7 rounded-md border bg-background px-1.5 text-xs text-foreground"
              >
                <option value="store">Store only</option>
                <option value="configuration">Configuration</option>
              </select>
            )}
            <Button size="xs" disabled={!saving.trim() || save.isPending} onClick={() => save.mutate(saving.trim())}>Save</Button>
            <Button size="xs" variant="outline" onClick={() => setSaving(null)}>Cancel</Button>
          </div>
        )
      )}
      {save.isError && <p role="alert" className="text-xs text-destructive">{explain(save.error).detail}</p>}
      {!form.isPending && inputs.length === 0 && <p className="text-xs text-muted-foreground">{simple ? "No inputs needed." : "This workflow takes no input."}</p>}
      {machine.data && machine.data.problems.some((p) => /can't run on this machine/.test(p)) && (
        <ul role="alert" className="space-y-1 rounded-lg border border-destructive/50 p-3 text-xs text-destructive">
          {machine.data.problems.filter((p) => /can't run on this machine/.test(p)).map((p) => <li key={p}>{p.replace(/^nodes\[\d+\]: /, "")}</li>)}
        </ul>
      )}
      {extras && machine.data && (machine.data.notes ?? []).length > 0 && (
        <ul className="space-y-1 rounded-lg border p-3 text-xs text-muted-foreground">
          <li className="legend">On this machine</li>
          {machine.data.notes!.map((n) => <li key={n}>{n.replace(/^(nodes\[\d+\]: )+/, "")}</li>)}
        </ul>
      )}
      {extras && complete && !form.isPending && plan.isPending && <p className="text-xs text-muted-foreground">Planning…</p>}
      {plan.isError && (
        <p role="alert" className="text-xs text-destructive">
          {explain(plan.error).detail}
        </p>
      )}
      {extras && plan.data && (
        <div className="space-y-2 rounded-lg border p-3">
          <p className="legend">{simple ? "This makes" : "A run would make"}</p>
          {!simple && (
            <ul className="space-y-1">
              {workflow.nodes.map((s) => (
                <li key={s.id} className="flex items-center gap-3">
                  <span className="tc w-28 shrink-0 truncate text-xs">{s.id}</span>
                  {!countsByStep(plan.data.items)[s.id] && waitsOn(plan.data.waiting, s.id) ? <span className="text-[12px] text-muted-foreground">known once the list above it is made</span> : <StateCounts counts={countsByStep(plan.data.items)[s.id] ?? {}} />}
                </li>
              ))}
            </ul>
          )}
          <p className="tc text-xs">
            {simple ? `AI uses left: ${Math.max(0, plan.data.claude.cap - plan.data.claude.calls)} of ${plan.data.claude.cap}` : `Claude calls ${plan.data.claude.calls} of ${plan.data.claude.cap}`}
          </p>
        </div>
      )}
      {run.isError && (
        <p role="alert" className="text-xs text-destructive">
          {explain(run.error).detail}
        </p>
      )}
      {agentReason && <AgentReason reason={agentReason} />}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {onCancel && (plain ? (
          <PartButton look="bare" onClick={onCancel}>Not now</PartButton>
        ) : (
          <Button variant="outline" size="sm" onClick={onCancel}>
            Not now
          </Button>
        ))}
        {footage && !trying && (plain ? (
          <PartButton disabled={run.isPending || !!agentReason} onClick={tryOne}>Try on one clip</PartButton>
        ) : (
          <Button variant="outline" size="sm" disabled={run.isPending || !!agentReason} onClick={tryOne}>
            Try on one clip
          </Button>
        ))}
        {plain ? (
          <PartButton look="main" disabled={run.isPending || !!agentReason} title={agentReason ?? undefined} onClick={start}>Run</PartButton>
        ) : (
          <Button size="sm" disabled={run.isPending || !!agentReason} title={agentReason ?? undefined} onClick={start}>
            Run
          </Button>
        )}
      </div>
      {trying && !agentReason && footageId && <TryOnOneClip key={footageId} recording={footageId} seconds={footageSeconds} pending={run.isPending} onTry={(stretch) => run.mutate(stretch)} onCancel={() => setTrying(false)} />}
    </div>
  );
}
