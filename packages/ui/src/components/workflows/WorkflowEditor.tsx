import { useCallback, useEffect, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Workflow } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { api, explain, retryReach } from "@/lib/api";
import { copyOf, recipeOf, sourceOf, staleOffer } from "@/lib/prep";
import { workflowsHref } from "@/lib/route";
import { aboutParts, addStep, builtinNote, copyHref, copyId, countsByStep, type Crumb, fileOf, insideHref, newId, portMap, type PortMap, prepShape, registryOf, removeStep, runnableOf, type Touched } from "./graph";
import { Palette } from "./Palette";
import { RunForm } from "./RunForm";
import { RunPanel } from "./RunPanel";
import { stepState } from "./run-view";
import { RunsList } from "./RunsList";
import { SidePanel } from "./SidePanel";
import { WorkflowGraph } from "./WorkflowGraph";
import { leaving } from "./WorkflowsShell";

const EMPTY_STEPS: ReadonlySet<string> = new Set();

/** An unsaved draft is kept per workflow for the tab's session, so leaving the page (a top-bar link, Back, a reload) doesn't lose it; it comes back on return. */
const draftKey = (id: string) => `homestudio.workflow-draft.${id}`;
const storedDraft = (id: string): Workflow | null => {
  try {
    const w = JSON.parse(window.sessionStorage.getItem(draftKey(id)) ?? "null") as Workflow | null;
    return w && w.id === id && Array.isArray(w.nodes) ? w : null;
  } catch {
    return null;
  }
};

const useDebounced = <T,>(value: T, ms: number): T => {
  const [late, setLate] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setLate(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return late;
};

/**
 * One workflow, full screen below the app header: a palette on the left, the graph in the middle, the selected step's panel on the right (with the run
 * on show), and a bar with the check's state, Duplicate, Save and Run. A built-in has a strip instead of Save: Edit a copy, which a touch of its fields or a + offers (345). The draft is edited here; Save goes through the engine's check.
 * Below `md` the three stack (340): the palette folded away, the graph, then the step and run panel, each folding.
 */
export function WorkflowEditor({ saved, all, run: runId, root, inside, pick, project = null }: { saved: Workflow; all: readonly Workflow[]; run: string | null; root: Workflow; inside: Crumb[]; project?: string | null; pick?: { step: string | null; field: string | null } }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Workflow>(() => (saved.builtin ? null : storedDraft(saved.id)) ?? saved);
  const [step, setStep] = useState<string | null>(saved.nodes.some((s) => s.id === pick?.step) ? pick!.step : null);
  // The field to focus on arrival (a copy opened from a built-in's touched field); the first pick of another step drops it.
  const [focus, setFocus] = useState<string | null>(pick?.field ?? null);
  // What the owner touched in a built-in (a field, or a + on the palette): the strip then offers the copy.
  const [touched, setTouched] = useState<Touched | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  // At phone width the palette starts folded and the step panel open: the run on show is what is read there.
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Under 1200 px the side lists are drawers over the graph, closed until asked for; from 1200 px they sit beside it.
  const [panelOpen, setPanelOpen] = useState(() => typeof window === "undefined" || window.innerWidth >= 1200 || window.innerWidth < 768);
  const [runOpen, setRunOpen] = useState(false);
  const [runFocus, setRunFocus] = useState<string | null>(null);
  const [runNeeds, setRunNeeds] = useState<ReadonlySet<string>>(EMPTY_STEPS);
  const [focusQuestion, setFocusQuestion] = useState<{ step: string; seq: number } | null>(null);
  const [runPreview, setRunPreview] = useState<{ workflow: Workflow; ports?: PortMap } | null>(null);
  const handleWorkflowChange = useCallback((workflow: Workflow, nextPorts?: PortMap) => {
    setRunPreview((cur) => (cur?.workflow === workflow && cur.ports === nextPorts ? cur : { workflow, ports: nextPorts }));
  }, []);
  const nodes = useQuery({ queryKey: ["workflow-nodes"], queryFn: api.workflowNodes, retry: retryReach, staleTime: Infinity });
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  const runs = useQuery({ queryKey: ["workflow-runs", { workflow: root.id, project }], queryFn: () => api.workflowRuns({ workflow: root.id, ...(project ? { project } : {}) }), retry: retryReach });
  const run = useQuery({
    queryKey: ["workflow-run", runId],
    queryFn: () => api.workflowRun(runId!),
    enabled: !!runId,
    retry: retryReach,
    refetchInterval: (q) => (q.state.data?.state === "running" ? 5000 : false),
  });
  // Every edit asks the engine again, a moment after the last: its answer is the ports to draw and the problems to show.
  const settled = useDebounced(draft, 400);
  // A Prep workflow's steps are prep parts, which don't run alone: the engine's own plan of it says its problems (`prep.errors`), so the check is skipped (501).
  const prep = saved.prep;
  const check = useQuery({ queryKey: ["workflow-check", settled], queryFn: () => api.checkWorkflow(fileOf(settled)), retry: retryReach, placeholderData: keepPreviousData, enabled: !prep });
  // The recipe a Prep workflow draws, the shipped preset it may be the copy of, and which capability each prep part answers.
  const preps = useQuery({ queryKey: ["prep", "preps"], queryFn: api.preps, retry: retryReach, enabled: !!prep });
  const presets = useQuery({ queryKey: ["prep", "presets"], queryFn: api.prepPresets, retry: retryReach, enabled: !!prep });
  const modules = useQuery({ queryKey: ["prep", "modules"], queryFn: () => api.prepModules(), retry: retryReach, enabled: !!prep });
  const source = prep ? sourceOf(prep.recipe, preps.data?.preps ?? [], presets.data?.presets ?? []) : null;
  const capabilityOf = (node: string) => modules.data?.modules.find((m) => m.id === node)?.manifest?.capability;
  const registry = useMemo(() => registryOf(nodes.data?.nodes ?? []), [nodes.data]);
  const ports = useMemo(() => portMap(draft, registry, check.data?.ports), [draft, registry, check.data]);
  // A run on show is of the outermost workflow: inside one, the items under its step ids (`<step>/…`) light its own steps.
  const mine = run.data?.workflow === root.id ? run.data : undefined;
  const prefix = inside.map((c) => `${c.step}/`).join("");
  const counts = useMemo(() => {
    const own = countsByStep(mine?.items ?? [], prefix);
    // A Prep workflow runs as the one `prep` item, which lights every step of it (the per-step states come later).
    return saved.prep ? Object.fromEntries(saved.nodes.map((s) => [s.id, own.prep ?? {}])) : own;
  }, [mine, prefix, saved]);
  const dirty = prep ? prepShape(draft) !== prepShape(saved) : JSON.stringify(fileOf(draft)) !== JSON.stringify(fileOf(saved));
  // Keep the draft while it has changes; drop it once it matches the saved one again. A reload asks before it goes.
  useEffect(() => {
    try {
      if (saved.builtin || !dirty) window.sessionStorage.removeItem(draftKey(saved.id));
      else window.sessionStorage.setItem(draftKey(saved.id), JSON.stringify(draft));
    } catch {
      /* storage full or off: the leave prompts still hold */
    }
  }, [dirty, draft, saved.id, saved.builtin]);
  // The list beside the graph asks before its links leave unsaved changes (499).
  useEffect(() => {
    leaving.dirty = dirty;
    return () => {
      leaving.dirty = false;
    };
  }, [dirty]);
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [dirty]);
  const problems = prep ? prep.errors : (check.data?.problems ?? []);
  // The answer is of an older draft while the owner is still editing.
  const waiting = !prep && (settled !== draft || check.isFetching);

  const [saveWhere, setSaveWhere] = useState<"store" | "configuration">(saved.from === "configuration" ? "configuration" : "store");
  const edit = (next: Workflow) => {
    setRefused(null);
    setDraft(next);
  };
  const save = useMutation({
    mutationFn: (w: Workflow) => api.saveWorkflow(fileOf(w), saveWhere),
    onSuccess: async (made) => {
      await queryClient.invalidateQueries({ queryKey: ["workflows"] });
      await queryClient.invalidateQueries({ queryKey: ["configuration"] });
      // A workflow holding this one has other ports to draw now.
      await queryClient.invalidateQueries({ queryKey: ["workflow-check"] });
      return made;
    },
  });
  // A Prep workflow is its recipe: Save writes the recipe in the store (`PUT /api/preps/:id`), never a workflow file (501).
  const [said, setSaid] = useState<string | null>(null);
  const savePrep = useMutation({
    mutationFn: async () => {
      if (!source) throw new Error("The recipe didn't load yet.");
      return api.savePrep(recipeOf(draft, source.recipe, prep!.implicit, capabilityOf), undefined, saveWhere);
    },
    onSuccess: async (answer) => {
      await queryClient.invalidateQueries({ queryKey: ["prep"] });
      // The engine draws the saved recipe again: its wiring, its order, a step added.
      const fresh = await queryClient.fetchQuery({ queryKey: ["workflows"], queryFn: api.workflows, staleTime: 0 });
      const again = fresh.find((w) => w.id === saved.id);
      if (again) setDraft(again);
      const offer = staleOffer(answer);
      setSaid(offer ? `Saved. ${offer.count} ${offer.count === 1 ? "recording has" : "recordings have"} steps to run.` : "Saved.");
    },
  });
  // Edit a copy of a Prep workflow: the recipe (a shipped preset's, or the owner's with the changes so far) saved under a free id of the store's, and opened.
  const copyPrep = useMutation({
    mutationFn: async () => {
      if (!source) throw new Error("The recipe didn't load yet.");
      const taken = (preps.data?.preps ?? []).map((r) => r.id);
      const recipe = saved.builtin ? source.recipe : recipeOf(draft, source.recipe, prep!.implicit, capabilityOf);
      return api.savePrep(copyOf(recipe, taken), source.preset ?? undefined);
    },
    onSuccess: async (answer) => {
      await queryClient.invalidateQueries({ queryKey: ["prep"] });
      await queryClient.invalidateQueries({ queryKey: ["workflows"] });
      window.location.hash = copyHref(`prep-${answer.prep.id}`, step, touched?.field);
    },
  });
  // A built-in can't be saved over: its copy is saved under a new id and opened.
  const duplicate = useMutation({
    mutationFn: (): Promise<Workflow> => {
      const id = copyId(saved.id, all.map((w) => w.id));
      return api.saveWorkflow({ ...fileOf(draft), id, name: `${draft.name} copy`, copiedFrom: { id: saved.id } as Workflow["copiedFrom"] });
    },
    onSuccess: async (made) => {
      await queryClient.invalidateQueries({ queryKey: ["workflows"] });
      window.location.hash = copyHref(made.id, step, touched?.field, project);
    },
  });
  const createWorkflow = useMutation({
    mutationFn: (): Promise<Workflow> => api.saveWorkflow({ id: newId(all.map((w) => w.id)), name: "New workflow", nodes: [] }),
    onSuccess: async (made) => {
      await queryClient.invalidateQueries({ queryKey: ["workflows"] });
      window.location.hash = workflowsHref(made.id) + (project ? `?project=${encodeURIComponent(project)}` : "");
    },
  });
  // Leaving with unsaved changes asks first; the graph's own edits are the draft only.
  const leave = (e: { preventDefault: () => void }) => {
    if (dirty && !window.confirm("This workflow has unsaved changes. Leave without saving?")) e.preventDefault();
  };
  const openInside = (stepId: string) => {
    if (!dirty || window.confirm("This workflow has unsaved changes. Leave without saving?")) window.location.hash = insideHref(root.id, [...inside.map((c) => c.step), stepId], runId);
  };
  const crumbs = [{ name: root.name, step: null as string | null }, ...inside.map((c) => ({ name: c.workflow.name, step: c.step }))];
  const selected = draft.nodes.find((s) => s.id === step);
  const copying = prep ? copyPrep : duplicate;
  // The one Prep (537): the variation picked switches its steps on and greys the rest of the drawing.
  const variations = prep?.variations;
  const [variationId, setVariationId] = useState<string | null>(null);
  const variation = variations?.find((v) => v.id === variationId) ?? variations?.[0];
  const off = variation ? draft.nodes.map((n) => n.id).filter((id) => !variation.steps.includes(id)) : undefined;
  const previewingPreset =
    !prep && runOpen && !dirty && !!runPreview && runPreview.workflow.id === saved.id && (runPreview.workflow.nodes !== saved.nodes || runPreview.workflow.inputs !== saved.inputs);
  const graphWorkflow = previewingPreset ? runPreview.workflow : draft;
  const graphPorts = useMemo(() => (previewingPreset ? portMap(graphWorkflow, registry, runPreview.ports) : ports), [previewingPreset, graphWorkflow, registry, runPreview?.ports, ports]);
  const lit = useMemo(() => (mine ? Object.fromEntries(graphWorkflow.nodes.map((s) => [s.id, stepState(counts[s.id])])) : undefined), [mine, graphWorkflow.nodes, counts]);

  return (
    <div className="flex flex-col md:h-full">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-2">
        {project && <span className="legend">Project {project}</span>}
        {inside.length > 0 ? (
          <nav aria-label="Inside" className="tc flex items-center gap-1.5 text-sm">
            {crumbs.map((c, i) => (
              <span key={i} className="flex items-center gap-1.5">
                {i > 0 && <span className="text-muted-foreground">/</span>}
                {i < crumbs.length - 1 ? (
                  <a href={insideHref(root.id, inside.slice(0, i).map((x) => x.step), runId)} onClick={leave} className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                    {c.name}
                  </a>
                ) : (
                  <h1>{draft.name}</h1>
                )}
              </span>
            ))}
            <span className="legend">a workflow, used inside</span>
          </nav>
        ) : (
          <h1 className="tc text-sm">{draft.name}</h1>
        )}
        {dirty && <span className="text-[11px] text-muted-foreground">unsaved changes</span>}
        {prep && !dirty && said && <span role="status" className="tc text-[11px] text-muted-foreground">{said}</span>}
        <p role="status" className={problems.length > 0 && !waiting ? "tc text-xs text-destructive" : "tc text-xs text-muted-foreground"}>
          {!prep && (check.data == null || waiting) ? "Checking…" : problems.length === 0 ? (prep ? "✓ prep plans every step" : "✓ every wire checks out") : `${problems.length} ${problems.length === 1 ? "problem" : "problems"}`}
        </p>
        <div className="ml-auto flex items-center gap-2">
          {!saved.builtin && (
            <>
              <select
                aria-label="Save target"
                value={saveWhere}
                onChange={(e) => setSaveWhere(e.target.value as "store" | "configuration")}
                className="h-7 rounded-md border bg-background px-2 text-xs text-foreground"
              >
                <option value="store">Store only</option>
                <option value="configuration">Configuration</option>
              </select>
              <Button size="sm" variant="outline" disabled={copying.isPending} onClick={() => copying.mutate()}>
                Duplicate
              </Button>
              <Button size="sm" variant="secondary" disabled={!dirty || (prep ? savePrep.isPending : save.isPending)} onClick={() => (prep ? savePrep.mutate() : save.mutate(draft))}>
                Save
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant={runOpen ? "secondary" : "default"}
            aria-expanded={runOpen}
            onClick={() => {
              setRunOpen((open) => {
                const next = !open;
                if (next) setPanelOpen(true);
                else {
                  setRunFocus(null);
                  setRunNeeds(EMPTY_STEPS);
                  setRunPreview(null);
                }
                return next;
              });
            }}
          >
            {runOpen ? "Run ▾" : "Run ▸"}
          </Button>
        </div>
      </header>
      {/* The one-line summary under the name, the long about only when opened (493). */}
      {(saved.summary || saved.about) && (
        <details className="group border-b bg-card/30 px-4 py-1.5 text-xs">
          <summary className="tc cursor-pointer list-none text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            {saved.summary ?? aboutParts(saved.about ?? "").first}
            {saved.summary && saved.about && <span className="ml-2 underline underline-offset-4">More</span>}
          </summary>
          {saved.about && <p className="mt-1 max-w-3xl leading-snug">{saved.about}</p>}
        </details>
      )}
      {variations && variation && (
        <section aria-label="Variations" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b bg-card/30 px-4 py-2">
          <span className="legend">{variations.length} variations</span>
          <div role="radiogroup" aria-label="Variation" className="flex flex-wrap gap-1.5">
            {variations.map((v) => (
              <button key={v.id} type="button" role="radio" aria-checked={v.id === variation.id} onClick={() => setVariationId(v.id)} className={`tc rounded-md border px-2 py-1 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring ${v.id === variation.id ? "border-primary/60 bg-accent" : "bg-card"}`}>
                {v.name}
                {v.own && <span className="ml-1 text-[10px] text-muted-foreground">yours</span>}
              </button>
            ))}
          </div>
          <p role="status" className="tc min-w-0 flex-1 basis-60 text-xs text-muted-foreground">
            {saved.presets?.find((p) => p.id === variation.id)?.summary} Runs {variation.steps.length} of {draft.nodes.length} steps.{" "}
            <a href={workflowsHref(`prep-${variation.recipe}`)} onClick={leave} className="underline underline-offset-4 hover:text-foreground">Open its recipe</a>
          </p>
        </section>
      )}
      {saved.builtin && !variations && (
        <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-2 ${touched ? "bg-primary/10" : "bg-card/30"}`}>
          <span className="legend">Built-in</span>
          <p role="status" className="tc min-w-0 flex-1 text-xs">
            {builtinNote(touched, step)}
          </p>
          <Button size="sm" disabled={copying.isPending} onClick={() => copying.mutate()}>
            Edit a copy
          </Button>
        </div>
      )}
      {(problems.length > 0 || save.isError || savePrep.isError || copyPrep.isError || duplicate.isError || createWorkflow.isError || nodes.isError || run.isError) && (
        <ul role="alert" className="max-h-28 shrink-0 space-y-0.5 overflow-y-auto border-b bg-destructive/5 px-4 py-1.5 text-xs text-destructive">
          {[save.error, savePrep.error, copyPrep.error, duplicate.error, createWorkflow.error, nodes.error, run.error].flatMap((e) => (e ? [<li key={`e${explain(e).detail}`}>{explain(e).detail}</li>] : []))}
          {problems.map((p) => (
            <li key={p} className="tc break-words">
              {p}
            </li>
          ))}
        </ul>
      )}
      <div className="relative flex flex-col md:min-h-0 md:flex-1 md:flex-row">
        {/* The list of workflows is the page's left column (499), so the step shelf is a drawer over the graph at every width, opened from here. */}
        <div className="flex border-b md:pointer-events-none md:absolute md:inset-x-0 md:top-0 md:z-30 md:justify-between md:border-b-0">
          <button type="button" aria-expanded={paletteOpen} onClick={() => setPaletteOpen((o) => !o)} className="tc flex-1 px-4 py-2 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:pointer-events-auto md:m-2 md:flex-none md:rounded-md md:border md:bg-background md:px-2.5 md:py-1 md:shadow-sm">
            {paletteOpen ? "▾" : "▸"} Add a step
          </button>
          <button type="button" aria-expanded={panelOpen} onClick={() => setPanelOpen((o) => !o)} className="tc flex-1 border-l px-4 py-2 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:pointer-events-auto md:m-2 md:flex-none md:rounded-md md:border md:bg-background md:px-2.5 md:py-1 md:shadow-sm min-[1200px]:hidden">
            {panelOpen ? "▾" : "▸"} {runOpen ? "Run" : step ? "Step and runs" : "Runs"}
          </button>
        </div>
        <Palette
          className={paletteOpen ? "md:absolute md:bottom-0 md:left-0 md:top-12 md:z-20 md:bg-background md:shadow-lg" : "hidden"}
          nodes={nodes.data?.nodes ?? []}
          workflows={all}
          editing={saved.id}
          prep={!!prep}
          project={project}
          onLeave={leave}
          newPending={createWorkflow.isPending}
          onNew={() => {
            if (!dirty || window.confirm("This workflow has unsaved changes. Leave without saving?")) createWorkflow.mutate();
          }}
          onAdd={(drop) => {
            if (saved.builtin) return setTouched({ what: "add" });
            if (prep && !capabilityOf(drop.id)) return setRefused("Only a prep part can be a step of a prep.");
            const added = addStep(draft, drop);
            edit(added.workflow);
            setStep(added.id);
          }}
        />
        <div className="relative h-[55vh] min-w-0 shrink-0 md:h-auto md:flex-1 md:shrink">
          {nodes.data ? (
            <WorkflowGraph
              workflow={graphWorkflow}
              ports={graphPorts}
              nodes={registry}
              counts={counts}
              lit={lit}
              focus={runOpen ? (prep && runFocus === "prep" ? (draft.nodes[0]?.id ?? null) : runFocus) : null}
              needs={runOpen ? (prep && runNeeds.has("prep") && draft.nodes[0] ? new Set([draft.nodes[0].id]) : runNeeds) : undefined}
              selected={step}
              onSelect={(id) => {
                setStep(id);
                setFocus(null);
                if (runOpen && id) setFocusQuestion((t) => ({ step: prep ? "prep" : id, seq: (t?.seq ?? 0) + 1 }));
              }}
              onOpen={openInside}
              readOnly={!!saved.builtin || previewingPreset}
              implicit={prep?.implicit}
              off={off}
              onChange={edit}
              onRefuse={setRefused}
            />
          ) : (
            <p className="p-4 text-sm text-muted-foreground">Loading the nodes…</p>
          )}
          {refused && (
            <p role="alert" className="tc absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md border border-destructive/50 bg-background px-3 py-1.5 text-xs text-destructive shadow">
              {refused}
            </p>
          )}
        </div>
        <aside aria-label={runOpen ? "Run workflow" : "Step and runs"} className={`${panelOpen ? "md:max-[1199px]:absolute md:max-[1199px]:right-0 md:max-[1199px]:top-12 md:max-[1199px]:bottom-0 md:max-[1199px]:z-20 md:max-[1199px]:bg-background md:max-[1199px]:shadow-lg " : "max-[1199px]:hidden "}w-full shrink-0 space-y-4 border-t bg-card/30 p-4 md:w-80 md:overflow-y-auto md:border-l md:border-t-0`}>
          {runOpen ? (
            <RunForm
              key={saved.id}
              workflow={runnableOf(saved)}
              startOn={variation?.id}
              project={project ?? undefined}
              selectedStep={prep ? null : step}
              prefix={prefix}
              focusQuestion={focusQuestion}
              onFocusStep={setRunFocus}
              onMissing={setRunNeeds}
              onWorkflowChange={handleWorkflowChange}
              onRun={(made) => {
                void queryClient.invalidateQueries({ queryKey: ["workflow-runs"] });
                const nextHref = workflowsHref(saved.id, made.id) + (project ? `&project=${encodeURIComponent(project)}` : "");
                history.replaceState(null, "", nextHref);
                window.dispatchEvent(new HashChangeEvent("hashchange"));
              }}
            />
          ) : (() => {
            const list = (
              <section aria-label="Runs" className="space-y-1">
                <p className="legend">Runs of {root.name}{project ? ` in ${project}` : ""}</p>
                {runs.isError ? (
                  <p role="alert" className="text-xs text-destructive">{explain(runs.error).detail}</p>
                ) : !runs.data ? (
                  <p className="text-xs text-muted-foreground">Loading the runs…</p>
                ) : runs.data.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No runs yet. Run, above, starts one.</p>
                ) : (
                  <RunsList runs={runs.data} current={runId} href={(r) => insideHref(root.id, inside.map((c) => c.step), r.id)} onClick={leave} />
                )}
              </section>
            );
            const panel = mine && <RunPanel run={mine} step={prep ? null : step} prefix={prefix} compositions={compositions.data ?? []} />;
            return selected ? (
              <>
                <SidePanel
                  key={selected.id}
                  workflow={draft}
                  step={selected}
                  node={registry.get(selected.node)}
                  ports={ports}
                  readOnly={!!saved.builtin}
                  focus={focus}
                  onTouch={(field) => setTouched((t) => ({ what: "field", field: field ?? (t?.what === "field" ? t.field : undefined) }))}
                  onEditCopy={() => copying.mutate()}
                  onChange={edit}
                  onRemove={() => {
                    setStep(null);
                    edit(removeStep(draft, selected.id));
                  }}
                />
                {panel}
                {list}
              </>
            ) : (
              <>
                {list}
                {panel}
                <p className="text-xs text-muted-foreground">{prep ? "Pick a step to see what it does and its params. Prep wires the steps itself, so only the params and the steps can change." : saved.builtin ? "Pick a step to see what it does and its params." : "Pick a step to edit it. Drag from a port to another to wire them; Delete takes a wire or a step away."}</p>
              </>
            );
          })()}
        </aside>
      </div>
    </div>
  );
}
