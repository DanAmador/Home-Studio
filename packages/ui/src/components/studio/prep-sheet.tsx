import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Plus, RotateCcw, Trash2 } from "lucide-react";
import type { FolderBindingAnswer, PrepCapabilityChoice, PrepModuleEntry, PrepSaveAnswer } from "@homestudio/contract/api";
import type { PrepRecipe, PrepStep } from "@homestudio/contract/prep";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ask } from "@/lib/dialogs";
import { api, explain, retryReach } from "@/lib/api";
import {
  addStep,
  bindingFor,
  bindingOffer,
  choiceFor,
  copyOf,
  DEFAULT_PREP,
  formModule,
  freeId,
  idFrom,
  isSet,
  modulesFor,
  type ParamField,
  paramFields,
  pinned,
  queuedWords,
  recipeErrors,
  rerunOn,
  shownValue,
  staleOffer,
  stringsText,
  withParam,
  withStep,
} from "@/lib/prep";
import { cn } from "@/lib/utils";

/**
 * Prep (prep-recipes#163, the word ruled in 147): what the library learns of a recording, as a named chain of
 * modules run on the analyser. A sheet from the right, opened from the library: the preps, one made from a preset a
 * module ships or from nothing, its steps by capability with the module that would run here and why the others were
 * passed over, each step's params as a small form from its module's schema, a module pinned or not, and which prep
 * each library folder runs on arrival. Saving and binding run nothing: each says what a prep would run and offers it.
 */

const SELECT = "tc h-7 min-w-0 rounded-md border bg-card px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function PrepSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [editing, setEditing] = useState<{ recipe: PrepRecipe; isNew: boolean } | null>(null);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-[480px] max-w-full gap-0 sm:max-w-[480px]">
        <SheetHeader className="border-b pr-12">
          <SheetTitle>Get ready</SheetTitle>
          <SheetDescription>What the library learns of a recording when it comes in: a chain of modules, run on the analyser one recording at a time.</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto pb-6 [scrollbar-width:thin]">
          {open && (editing ? <PrepEditor key={editing.recipe.id} start={editing.recipe} isNew={editing.isNew} onBack={() => setEditing(null)} /> : <PrepList onEdit={(recipe, isNew) => setEditing({ recipe, isNew })} />)}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h3 className="border-b bg-muted/40 px-3.5 py-1.5 text-[12px] font-medium text-foreground">{title}</h3>
      <div className="space-y-2 px-3.5 py-3 text-xs">{children}</div>
    </section>
  );
}

const usePreps = () => useQuery({ queryKey: ["prep", "preps"], queryFn: api.preps, retry: retryReach });
const useModules = () => useQuery({ queryKey: ["prep", "modules"], queryFn: () => api.prepModules(), retry: retryReach });

// ---- the list -------------------------------------------------------------------------------------------------------

function PrepList({ onEdit }: { onEdit: (recipe: PrepRecipe, isNew: boolean) => void }) {
  const queryClient = useQueryClient();
  const preps = usePreps();
  const presets = useQuery({ queryKey: ["prep", "presets"], queryFn: api.prepPresets, retry: retryReach });
  const bindings = useQuery({ queryKey: ["prep", "bindings"], queryFn: api.prepBindings, retry: retryReach });
  const [from, setFrom] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  const list = preps.data?.preps ?? [];
  const usable = (presets.data?.presets ?? []).filter((p) => p.recipe);
  const make = async () => {
    setSaid(null);
    const taken = list.map((p) => p.id);
    if (from === "") return onEdit({ id: freeId("my-prep", taken), name: "My steps", steps: [] }, true);
    const preset = usable.find((p) => `${p.shippedBy}/${p.id}` === from);
    if (!preset?.recipe) return;
    // A preset is the module's, read-only: using it saves a copy in the store as the owner's.
    try {
      const saved = await api.savePrep(copyOf(preset.recipe, taken));
      void queryClient.invalidateQueries({ queryKey: ["prep"] });
      onEdit(saved.prep, false);
    } catch (error) {
      setSaid(explain(error).detail);
    }
  };
  return (
    <>
      <Group title="Get ready setups">
        {preps.isError && <p className="text-destructive">The setups didn't load.</p>}
        <ul className="space-y-1">
          {list.map((p) => {
            const folders = (bindings.data?.bindings ?? []).filter((b) => b.prep === p.id).map((b) => b.folder);
            return (
              <li key={p.id}>
                <button type="button" onClick={() => onEdit(p, false)} className="flex w-full items-baseline gap-2 rounded-md border bg-card/60 px-2 py-1.5 text-left hover:border-white/25">
                  <span className="truncate text-[12px]">{p.name}</span>
                  <span className="tc truncate text-[12px] text-muted-foreground">{p.id}</span>
                  <span className="tc ml-auto shrink-0 text-[12px] text-muted-foreground" title={folders.length > 0 ? `Runs on arrival in ${folders.join(", ")}` : undefined}>
                    {p.steps.length} {p.steps.length === 1 ? "step" : "steps"}
                    {p.id === DEFAULT_PREP ? " · the engine's own" : ""}
                    {folders.length > 0 ? ` · ${folders.length === 1 ? folders[0] : `${folders.length} folders`}` : ""}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-1.5 pt-1">
          <select value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Start a new setup from" className={cn(SELECT, "flex-1")}>
            <option value="">Empty</option>
            {usable.map((p) => (
              <option key={`${p.shippedBy}/${p.id}`} value={`${p.shippedBy}/${p.id}`}>
                Preset: {p.recipe!.name}
              </option>
            ))}
          </select>
          <Button size="sm" variant="outline" onClick={() => void make()}>
            <Plus /> New setup
          </Button>
        </div>
                {said && <p className="text-destructive">{said}</p>}
      </Group>
      <Group title="Folders">
        <FolderBindings preps={list} />
      </Group>
    </>
  );
}

// ---- folders --------------------------------------------------------------------------------------------------------

function FolderBindings({ preps }: { preps: PrepRecipe[] }) {
  const queryClient = useQueryClient();
  const bindings = useQuery({ queryKey: ["prep", "bindings"], queryFn: api.prepBindings, retry: retryReach });
  // A saved workflow can be bound too (`workflow:<id>`): each new file in the folder then starts a run of it.
  // An old id (495) is offered only where a folder is still bound to it.
  const workflows = (useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach }).data ?? []).filter((w) => !w.hidden || bindings.data?.bindings.some((b) => b.prep === `workflow:${w.id}`));
  // What the last binding of each folder found waiting there, and what asking for it came to.
  const [waiting, setWaiting] = useState<Record<string, FolderBindingAnswer>>({});
  const [said, setSaid] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [prep, setPrep] = useState(DEFAULT_PREP);
  const bind = async (folder: string, to: string) => {
    try {
      const answer = await api.bindFolder(folder, bindingFor(to));
      setWaiting((w) => ({ ...w, [folder]: answer }));
      setSaid((s) => ({ ...s, [folder]: "" }));
      void queryClient.invalidateQueries({ queryKey: ["prep"] });
    } catch (error) {
      setSaid((s) => ({ ...s, [folder]: explain(error).detail }));
    }
  };
  const catchUp = async (folder: string) => {
    try {
      const answer = await api.prepFolder(folder);
      setWaiting((w) => ({ ...w, [folder]: { ...w[folder]!, waiting: [] } }));
      setSaid((s) => ({ ...s, [folder]: queuedWords({ queued: answer.queued.length, current: answer.current.length }) }));
      void queryClient.invalidateQueries({ queryKey: ["library"] });
    } catch (error) {
      setSaid((s) => ({ ...s, [folder]: explain(error).detail }));
    }
  };
  const options = (
    <>
      {preps.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
      {workflows.length > 0 && (
        <optgroup label="Workflows">
          {workflows.map((w) => (
            <option key={w.id} value={`workflow:${w.id}`}>
              {w.name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );
  return (
    <>
      {bindings.isError && <p className="text-destructive">The folders didn't load.</p>}
      <ul className="space-y-1.5">
        {(bindings.data?.bindings ?? []).map((b) => {
          const w = waiting[b.folder]?.waiting ?? [];
          const offer = waiting[b.folder] ? bindingOffer(waiting[b.folder]!) : null;
          return (
            <li key={b.folder} className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="tc w-28 shrink-0 truncate text-[12px]" title={b.folder}>
                  {b.folder}
                </span>
                <select value={b.prep} onChange={(e) => void bind(b.folder, e.target.value)} aria-label={`What gets ${b.folder} ready`} className={cn(SELECT, "flex-1")}>
                  {options}
                  {!preps.some((p) => p.id === b.prep) && !workflows.some((w) => `workflow:${w.id}` === b.prep) && <option value={b.prep}>{b.prep} (not found)</option>}
                </select>
              </div>
              {offer && (
                <div className="flex items-center gap-2 pl-30">
                  <span className="text-[12px] text-muted-foreground">
                    {w.length} {w.length === 1 ? "recording" : "recordings"} here {w.length === 1 ? "has" : "have"} steps of it to run.
                  </span>
                  <Button size="xs" variant="outline" className="ml-auto" onClick={() => void catchUp(b.folder)}>
                    {offer.label}
                  </Button>
                </div>
              )}
              {said[b.folder] && <p className="pl-30 text-[12px] text-muted-foreground">{said[b.folder]}</p>}
            </li>
          );
        })}
      </ul>
      <div className="flex items-center gap-1.5 border-t pt-2">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Another folder: sets" aria-label="A folder to bind" className="tc h-7 w-28 text-[12px] md:text-[12px]" />
        <select value={prep} onChange={(e) => setPrep(e.target.value)} aria-label="The setup it runs" className={cn(SELECT, "flex-1")}>
          {options}
        </select>
        <Button
          size="sm"
          variant="outline"
          disabled={idFrom(name) === ""}
          onClick={() => {
            const folder = idFrom(name);
            void bind(folder, prep).then(() => setName(""));
          }}
        >
          Bind
        </Button>
      </div>
    </>
  );
}

// ---- one prep -------------------------------------------------------------------------------------------------------

function PrepEditor({ start, isNew: startedNew, onBack }: { start: PrepRecipe; isNew: boolean; onBack: () => void }) {
  const queryClient = useQueryClient();
  const modules = useModules();
  const preps = usePreps();
  const [recipe, setRecipe] = useState(start);
  const [isNew, setIsNew] = useState(startedNew);
  const [savedAs, setSavedAs] = useState<PrepRecipe | null>(startedNew ? null : start);
  const [answer, setAnswer] = useState<PrepSaveAnswer | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState("");
  const all = modules.data?.modules ?? [];
  const choices = modules.data?.capabilities ?? [];
  const builtin = recipe.id === DEFAULT_PREP && !isNew;
  const errors = recipeErrors(recipe, all, choices);
  const changed = JSON.stringify(recipe) !== JSON.stringify(savedAs);
  const offer = answer ? staleOffer(answer) : null;
  const edit = (next: PrepRecipe) => {
    setRecipe(next);
    setAnswer(null);
    setSaid(null);
  };
  const save = async () => {
    setBusy(true);
    setSaid(null);
    try {
      const saved = await api.savePrep(recipe);
      setSavedAs(saved.prep);
      setRecipe(saved.prep);
      setIsNew(false);
      setAnswer(saved);
      setSaid(staleOffer(saved) ? null : "Saved.");
      void queryClient.invalidateQueries({ queryKey: ["prep"] });
    } catch (error) {
      setSaid(explain(error).detail);
    } finally {
      setBusy(false);
    }
  };
  const rerun = async () => {
    if (!answer) return;
    setBusy(true);
    try {
      setSaid(queuedWords(await rerunOn(answer.stale, api.prepFolder)));
      setAnswer(null);
      void queryClient.invalidateQueries({ queryKey: ["library"] });
    } catch (error) {
      setSaid(explain(error).detail);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!(await ask(`Take the setup "${recipe.name}" out of the store? A folder bound to it learns nothing of what comes in until it is bound to another.`, "Remove"))) return;
    try {
      await api.removePrep(recipe.id);
      void queryClient.invalidateQueries({ queryKey: ["prep"] });
      onBack();
    } catch (error) {
      setSaid(explain(error).detail);
    }
  };
  const taken = (preps.data?.preps ?? []).map((p) => p.id);
  return (
    <>
      <div className="flex items-center gap-2 border-b px-3.5 py-2">
        <Button size="xs" variant="ghost" onClick={onBack}>
          <ArrowLeft /> All setups
        </Button>
        {builtin && (
          <Button
            size="xs"
            variant="outline"
            className="ml-auto"
            onClick={() => {
              edit({ ...copyOf(recipe, taken, "My steps"), id: freeId("my-prep", taken) });
              setIsNew(true);
              setSavedAs(null);
            }}
            title="The engine's own setup is fixed">
            Make a copy
          </Button>
        )}
      </div>
      <Group title={builtin ? "The engine's own setup" : isNew ? "A new setup" : "Get ready"}>
        <label className="flex items-center gap-2">
          <span className="w-14 shrink-0 text-[12px] text-muted-foreground">Name</span>
          <Input value={recipe.name} disabled={builtin} onChange={(e) => edit({ ...recipe, name: e.target.value, ...(isNew ? { id: freeId(e.target.value, taken) } : {}) })} className="h-7 flex-1 text-xs md:text-xs" />
        </label>
        <p className="tc pl-16 text-[12px] text-muted-foreground">preps/{recipe.id}.json</p>
        <label className="flex items-start gap-2">
          <span className="w-14 shrink-0 pt-1 text-[12px] text-muted-foreground">About</span>
          <Textarea value={recipe.about ?? ""} disabled={builtin} onChange={(e) => edit({ ...recipe, about: e.target.value === "" ? undefined : e.target.value })} rows={2} className="min-h-0 flex-1 text-xs md:text-xs" />
        </label>
      </Group>
      <Group title="Steps">
        {modules.isError && <p className="text-destructive">The modules didn't load.</p>}
        {recipe.steps.length === 0 && <p className="text-muted-foreground">No steps yet</p>}
        {recipe.steps.map((s) => (
          <StepCard
            key={s.id}
            step={s}
            modules={all}
            choices={choices}
            readOnly={builtin}
            onChange={(change) => edit(withStep(recipe, s.id, change))}
            onRemove={() => edit({ ...recipe, steps: recipe.steps.filter((x) => x.id !== s.id) })}
          />
        ))}
        {!builtin && (
          <div className="flex items-center gap-1.5 pt-1">
            <select value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="A capability to add" className={cn(SELECT, "flex-1")}>
              <option value="">Add a step…</option>
              {choices.map((c) => (
                <option key={c.capability} value={c.capability}>
                  {c.capability}
                  {c.module ? ` (${c.module})` : " (nothing runs here)"}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              variant="outline"
              disabled={adding === ""}
              onClick={() => {
                edit(addStep(recipe, adding));
                setAdding("");
              }}
            >
              <Plus /> Add
            </Button>
          </div>
        )}
        {(recipe.queries?.length ?? 0) > 0 && (
          <p className="text-[12px] text-muted-foreground">
            Saved queries: {(recipe.queries ?? []).map((q) => q.label ?? q.handle).join(", ")}.
          </p>
        )}
      </Group>
      {!builtin && (
        <div className="space-y-2 px-3.5 py-3 text-xs">
          {changed && errors.length > 0 && (
            <ul className="space-y-0.5 text-[12px] text-amber-300/90">
              {errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={busy || errors.length > 0 || !changed} onClick={() => void save()}>
              Save
            </Button>
            {!isNew && (
              <Button size="sm" variant="ghost" className="ml-auto text-muted-foreground hover:text-destructive" onClick={() => void remove()}>
                <Trash2 /> Delete
              </Button>
            )}
          </div>
          {offer && (
            <div role="status" className="flex items-center gap-2 rounded-md border border-amber-300/30 bg-amber-300/5 px-2 py-1.5">
              <span className="text-[12px]">
                Saved. {offer.count} {offer.count === 1 ? "recording" : "recordings"} in {offer.folders.join(", ")} {offer.count === 1 ? "has" : "have"} steps to run again.
              </span>
              <Button size="xs" variant="outline" className="ml-auto" disabled={busy} onClick={() => void rerun()}>
                {offer.label}
              </Button>
            </div>
          )}
          {said && (
            <p role="status" className="text-[12px] text-muted-foreground">
              {said}
            </p>
          )}
        </div>
      )}
    </>
  );
}

function StepCard({ step, modules, choices, readOnly, onChange, onRemove }: { step: PrepStep; modules: PrepModuleEntry[]; choices: PrepCapabilityChoice[]; readOnly: boolean; onChange: (change: (s: PrepStep) => PrepStep) => void; onRemove: () => void }) {
  const choice = choiceFor(step, modules, choices);
  const pool = modulesFor(modules, step.capability);
  const auto = choices.find((c) => c.capability === step.capability)?.module ?? null;
  const form = formModule(step, modules, choices);
  const fields = paramFields(form?.params);
  const wiring = [
    ...Object.entries(step.from ?? {}).map(([take, feed]) => `${take} from ${feed.replace(/^query:/, "the saved query ")}`),
    ...Object.entries(step.outputs ?? {}).map(([make, name]) => `writes ${make} as ${name}`),
  ];
  return (
    <div className="space-y-2 rounded-md border bg-card/60 p-2" data-step={step.id}>
      <div className="flex items-center gap-2">
        <span className="tc text-[12px]">{step.id}</span>
        {step.id !== step.capability && <span className="tc text-[12px] text-muted-foreground">{step.capability}</span>}
        {!readOnly && (
          <button type="button" onClick={onRemove} className="ml-auto grid size-6 place-items-center rounded-md text-muted-foreground hover:text-destructive" aria-label={`Remove the step ${step.id}`} title="Remove this step">
            <Trash2 className="size-3.5" />
          </button>
        )}
      </div>
      <p className={cn("text-[12px]", choice.ok ? "text-muted-foreground" : "text-amber-300/90")} title={choice.passedOver.map((p) => `${p.module}: ${p.why}`).join("\n") || undefined}>
        {choice.ok ? `Runs here: ${choice.why}` : choice.why}
      </p>
      {choice.passedOver.length > 0 && (
        <ul className="space-y-0.5 text-[12px] text-muted-foreground/80">
          {choice.passedOver.map((p) => (
            <li key={p.module}>
              <span className="tc">{p.module}</span> passed over: {p.why}
            </li>
          ))}
        </ul>
      )}
      {pool.length > 1 && (
        <label className="flex items-center gap-2">
          <span className="w-24 shrink-0 text-[12px] text-muted-foreground">Module</span>
          <select value={step.use ?? ""} disabled={readOnly} onChange={(e) => onChange((s) => pinned(s, e.target.value === "" ? null : e.target.value))} aria-label={`The module ${step.id} runs`} className={cn(SELECT, "flex-1")}>
            <option value="">Whichever runs here{auto ? ` (${auto})` : ""}</option>
            {pool.map((m) => (
              <option key={m.id} value={m.manifest!.id}>
                Pin {m.manifest!.name} ({m.manifest!.id}){m.runs && !m.runs.ok ? ", can't run here" : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      {wiring.length > 0 && <p className="text-[12px] text-muted-foreground">{wiring.join(" · ")}</p>}
      {fields.map((f) => (
        <ParamInput key={`${form?.id}:${f.key}`} stepId={step.id} field={f} params={step.params} readOnly={readOnly} onChange={(params) => onChange((s) => ({ ...s, params: Object.keys(params).length > 0 ? params : undefined }))} />
      ))}
    </div>
  );
}

/** One param, drawn by its kind; a value the step sets itself can be put back to the module's default. */
function ParamInput({ stepId, field: f, params, readOnly, onChange }: { stepId: string; field: ParamField; params: Record<string, unknown> | undefined; readOnly: boolean; onChange: (params: Record<string, unknown>) => void }) {
  const value = shownValue(f, params);
  const set = isSet(f, params);
  // Numbers and lists are typed as text, kept as typed while the step holds what they parse to.
  const [draft, setDraft] = useState(() => (f.kind === "strings" ? stringsText(value) : value === null || value === undefined ? "" : String(value)));
  const id = `prep-param-${stepId}-${f.key}`;
  const typed = (text: string) => {
    setDraft(text);
    onChange(withParam(params, f, text));
  };
  let input: ReactNode;
  switch (f.kind) {
    case "boolean":
      input = <Switch id={id} disabled={readOnly} checked={value === true} onCheckedChange={(on) => onChange(withParam(params, f, on))} />;
      break;
    case "enum":
      input = (
        <select id={id} disabled={readOnly} value={String(value ?? "")} onChange={(e) => onChange(withParam(params, f, e.target.value))} className={cn(SELECT, "flex-1")}>
          {value === null && <option value="">—</option>}
          {f.options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
      break;
    case "string":
      input = f.long ? (
        <Textarea id={id} disabled={readOnly} value={String(value ?? "")} onChange={(e) => onChange(withParam(params, f, e.target.value))} rows={4} className="min-h-0 flex-1 text-xs md:text-xs" />
      ) : (
        <Input id={id} disabled={readOnly} value={String(value ?? "")} onChange={(e) => onChange(withParam(params, f, e.target.value))} className="h-7 flex-1 text-xs md:text-xs" />
      );
      break;
    case "number":
      input = <Input id={id} disabled={readOnly} type="number" inputMode="decimal" value={draft} min={f.min ?? undefined} max={f.max ?? undefined} step={f.integer ? 1 : "any"} onChange={(e) => typed(e.target.value)} className="tc h-7 flex-1 text-xs md:text-xs" />;
      break;
    case "strings":
      input = <Input id={id} disabled={readOnly} value={draft} placeholder={f.options ? f.options.join(", ") : "one, two, three"} onChange={(e) => typed(e.target.value)} className="tc h-7 flex-1 text-xs md:text-xs" />;
      break;
    default:
      input = <span className="tc flex-1 truncate text-[12px] text-muted-foreground" title={JSON.stringify(value)}>{JSON.stringify(value) ?? "—"} (set in the setup's file)</span>;
  }
  return (
    <div className={cn("flex gap-2", f.kind === "string" && f.long ? "items-start" : "items-center")}>
      <label htmlFor={id} className="w-24 shrink-0 truncate text-[12px] text-muted-foreground" title={f.about ?? f.key}>
        {f.label}
      </label>
      {input}
      {!readOnly && f.kind !== "other" && (
        <button
          type="button"
          disabled={!set}
          onClick={() => {
            const next = withParam(params, f, undefined);
            setDraft(f.kind === "strings" ? stringsText(f.default) : f.default === null || f.default === undefined ? "" : String(f.default));
            onChange(next);
          }}
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:text-foreground disabled:invisible"
          aria-label={`Reset ${f.label} to default`}
          title="Back to the module's default"
        >
          <RotateCcw className="size-3" />
        </button>
      )}
    </div>
  );
}
