import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clapperboard, Film, Loader2 } from "lucide-react";
import type { FilmJob } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, explain, retryReach } from "@/lib/api";
import { recordJob } from "@/lib/films";
import { runHref } from "@/lib/route";
import { CaseGrid } from "./CaseGrid";
import { cellState, filmCase, jobOfCase, tickKey, toFilm, useAddressTicks, type CellState } from "./film";
import type { CaseGridModel } from "./model";
import { shortInput, shortWorkflowOf, textInputsOf, tickedInOrder } from "./short";

/** The refusal of ticked cells with no take, in one line that names them. */
const refusalOf = (unfilmed: readonly string[]) => `Not filmed yet, so not in a short: ${unfilmed.join(", ")}. Film or untick ${unfilmed.length === 1 ? "it" : "them"} first.`;

/**
 * A grid with its ticks and Film: Film queues one film per ticked case that has no current take, through the films
 * route, and each cell then shows its film from the queue the page reads. A cell is unticked once its film lands;
 * one that fails stays ticked, saying why on hover, so Film queues it again. Make short, offered when the loaded
 * configuration has a workflow that takes a list of shots, asks for its text (a title, a description) and starts that
 * workflow with the ticked cells' latest takes in the order they were ticked, then opens the run's page.
 */
export function CaseGridPanel({ producer, recipe, model, jobs }: { producer: string; recipe: string; model: CaseGridModel; jobs: readonly FilmJob[] }) {
  const queryClient = useQueryClient();
  const [ticks, setTicks] = useAddressTicks();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The jobs this grid's Film queued: a cell is unticked when one of them lands, never for a film it didn't ask for.
  const queued = useRef(new Set<string>());
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach, staleTime: 30_000 });
  const short = shortWorkflowOf(workflows.data);
  const [asking, setAsking] = useState<Record<string, string> | null>(null);
  const inOrder = tickedInOrder(model, ticks);

  const states = new Map<string, CellState>();
  for (const c of model.cases) {
    const state = cellState(jobOfCase(jobs, producer, model.experiment, c.name));
    if (state) states.set(c.name, state);
  }
  const plan = toFilm(model, ticks, jobs, producer);
  const mine = model.cases.filter((c) => ticks.has(tickKey(model.experiment, c.name))).length;

  const landed = model.cases.filter((c) => {
    const s = states.get(c.name);
    return s?.phase === "done" && queued.current.has(s.job.id) && ticks.has(tickKey(model.experiment, c.name));
  });
  const landedKey = landed.map((c) => c.name).join(",");
  useEffect(() => {
    if (landed.length === 0) return;
    const next = new Set(ticks);
    for (const c of landed) next.delete(tickKey(model.experiment, c.name));
    setTicks(next);
    // Runs when what landed changes, not on every tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landedKey]);

  const film = async () => {
    setBusy(true);
    setError(null);
    const failed: string[] = [];
    let count = 0;
    for (const c of plan.film) {
      try {
        const job = await filmCase(producer, recipe, model.experiment, c);
        queued.current.add(job.id);
        recordJob(queryClient, job);
        count++;
      } catch (e) {
        failed.push(`${c.name}: ${explain(e).detail}`);
      }
    }
    // A ticked case with a current take has nothing to film: its tick goes.
    if (plan.current.length) {
      const next = new Set(ticks);
      for (const c of plan.current) next.delete(tickKey(model.experiment, c.name));
      setTicks(next);
    }
    const parts = [count ? `Queued ${count} ${count === 1 ? "film" : "films"}.` : null, plan.current.length ? `${plan.current.length} already had a current take.` : null].filter(Boolean);
    setSaid(parts.join(" ") || null);
    setError(failed.length ? failed.join(" ") : null);
    setBusy(false);
  };

  const askShort = () => {
    setSaid(null);
    const unfilmed = inOrder.filter((c) => !c.shot).map((c) => c.name);
    if (unfilmed.length) {
      setAsking(null);
      setError(refusalOf(unfilmed));
      return;
    }
    setError(null);
    setAsking({});
  };

  const makeShort = async () => {
    if (!short || !asking) return;
    const texts = Object.fromEntries(Object.entries(asking).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v !== ""));
    const made = shortInput(short.shots, inOrder, producer, texts);
    if ("unfilmed" in made) {
      setError(refusalOf(made.unfilmed));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const run = await api.runWorkflow(short.workflow.id, { input: made.input });
      void queryClient.invalidateQueries({ queryKey: ["workflow-runs"] });
      setAsking(null);
      window.location.hash = runHref(run.id);
    } catch (e) {
      setError(explain(e).detail);
    } finally {
      setBusy(false);
    }
  };

  const texts = short ? textInputsOf(short.workflow) : [];
  // A title, when the workflow asks for one, is the one text Make short won't start without.
  const ready = !!asking && texts.every((t) => t.key !== "title" || (asking[t.key] ?? "").trim() !== "");

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" disabled={busy || plan.film.length + plan.current.length === 0} onClick={() => void film()} aria-label={`Film the ticked cases of ${model.experiment}`}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Clapperboard className="size-3.5" />} Film{plan.film.length ? ` ${plan.film.length}` : ""}
        </Button>
        {short && (
          <Button size="sm" variant="outline" disabled={busy || inOrder.length === 0} onClick={askShort} aria-label={`Make short of ${model.experiment}`} title={`${short.workflow.name}: the ticked takes in the order ticked`}>
            <Film className="size-3.5" /> Make short{inOrder.length ? ` of ${inOrder.length}` : ""}
          </Button>
        )}
        <span className="text-xs text-muted-foreground">
          {mine === 0 ? "Tick cells to film them." : `${mine} ticked${plan.film.length !== mine ? `, ${plan.film.length} to film` : ""}`}
        </span>
        {said && <span className="text-xs text-muted-foreground" role="status">{said}</span>}
      </div>
      {short && asking && (
        <form
          aria-label="Make short"
          className="flex flex-wrap items-end gap-2 rounded-md border bg-card/50 p-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) void makeShort();
          }}
        >
          {texts.map((t) => (
            <label key={t.key} className="flex min-w-48 flex-1 flex-col gap-1 text-xs text-muted-foreground">
              {t.label}
              <Input aria-label={t.label} value={asking[t.key] ?? ""} placeholder={t.example} onChange={(e) => setAsking({ ...asking, [t.key]: e.target.value })} className="h-8 text-xs" />
            </label>
          ))}
          <Button size="sm" type="submit" disabled={busy || !ready}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : null} Start {short.workflow.name}
          </Button>
          <Button size="sm" type="button" variant="ghost" onClick={() => setAsking(null)}>
            Cancel
          </Button>
        </form>
      )}
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
      <CaseGrid producer={producer} model={model} ticking={{ ticks, onTicks: setTicks, states }} />
    </div>
  );
}
