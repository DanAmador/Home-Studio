import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ListChecks, Loader2 } from "lucide-react";
import type { Parameters } from "@homestudio/contract";
import type { ActionStatus, CaseRef, FilmJob } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { api, explain, failurePictureUrl, retryReach } from "@/lib/api";
import { describeJob, lastRunOf, lastRunOfRecipe, recordJob, runningOf, runningOfRecipe } from "@/lib/films";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { changedFrom, fmtSec } from "../recipe-editor/model";
import type { SceneCase } from "./scene-case";

/**
 * A case's runs (HomeStudio#82): its last verify or film that said how each schedule action went,
 * and one still running. Verify runs the recipe with the settings shown in its browser and keeps
 * nothing; each action of its schedule is then reached, failed or not reached, on the timeline's
 * diamonds and in this list, and a failed verify shows the page where it stopped.
 */
export function useCaseRuns(producer: string, ref: CaseRef | null): { last: FilmJob | undefined; running: FilmJob | undefined } {
  const films = useQuery({ queryKey: ["films"], queryFn: api.films, retry: retryReach, staleTime: Infinity, enabled: !!ref });
  const jobs = films.data ?? [];
  return ref ? { last: lastRunOf(jobs, producer, ref), running: runningOf(jobs, producer, ref) } : { last: undefined, running: undefined };
}

/** A status's look: a dot's colour and its words. */
export const STATUS: Record<ActionStatus, { dot: string; words: string }> = {
  reached: { dot: "bg-ok", words: "reached" },
  failed: { dot: "bg-destructive", words: "failed here" },
  not_reached: { dot: "bg-muted-foreground/40", words: "not reached" },
};

export function CaseRuns({ c, disabled }: { c: SceneCase; disabled: boolean }) {
  const { last, running } = useCaseRuns(c.producer, c.ref);
  return <RunsPanel producer={c.producer} recipe={c.recipe.name} parameters={changedFrom(c.specs, c.values, c.defaults)} shot={`${c.ref.experiment}/${c.ref.case}`} last={last} running={running} disabled={disabled} />;
}

/** A recipe's draft runs (HomeStudio#95): its newest verify or film that said how its actions went, whatever shot it named, and one still running. */
export function useRecipeRuns(producer: string, recipe: string): { last: FilmJob | undefined; running: FilmJob | undefined } {
  const films = useQuery({ queryKey: ["films"], queryFn: api.films, retry: retryReach, staleTime: Infinity });
  const jobs = films.data ?? [];
  return { last: lastRunOfRecipe(jobs, producer, recipe), running: runningOfRecipe(jobs, producer, recipe) };
}

/**
 * A run's statuses and Verify: the last run that said how each action went, its failure and the
 * page where it stopped, and a button that verifies `parameters` (a case's settings, or a draft's).
 * `shot` names the verify (a case's); a draft's has none, so the queue names it after its recipe.
 */
export function RunsPanel({ producer, recipe, parameters, shot, last, running, disabled }: { producer: string; recipe: string; parameters: Parameters; shot?: string; last: FilmJob | undefined; running: FilmJob | undefined; disabled: boolean }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  const verify = async () => {
    setAsking(true);
    setError(null);
    try {
      const job = await api.film({ producer, recipe, parameters, ...(shot ? { shot } : {}), dry: true });
      recordJob(queryClient, job);
    } catch (e) {
      setError(explain(e).detail);
    } finally {
      setAsking(false);
    }
  };

  const failure = last?.state === "failed" && last.outcome?.state === "failed" ? last.outcome : null;
  const said = failure?.message ?? (last?.state === "failed" ? last.problems.map((p) => p.message).join(" ") : null);
  return (
    <section aria-label="Verify" className="space-y-1.5 rounded-lg border bg-card/40 px-2 py-1.5">
      <div className="flex items-center gap-2">
        <span className="shrink-0 whitespace-nowrap text-[12px]">Last run</span>
        <span className="tc min-w-0 truncate text-[12px] text-muted-foreground">
          {last ? `${last.dry ? "verify" : "film"} · ${describeJob(last).label.toLowerCase()} · ${relativeTime(last.endedAt!)}` : "none that says how its actions went"}
        </span>
        <Button
          size="xs"
          variant="outline"
          className="ml-auto shrink-0"
          disabled={disabled || asking || !!running}
          onClick={() => void verify()}
          title="Try its recipe, keep nothing"
        >
          {asking || running ? <Loader2 className="size-3 animate-spin motion-reduce:animate-none" /> : <ListChecks className="size-3" />}
          {running ? (running.dry ? "Verifying…" : "Filming…") : "Verify"}
        </Button>
      </div>
      {error && <p className="text-[12px] text-destructive">{error}</p>}
      {said && <p className="text-[12px] leading-snug text-destructive">{said}</p>}
      {failure?.screenshot && last && (
        <a href={failurePictureUrl(last.id)} target="_blank" rel="noreferrer" title="The page where it stopped">
          <img src={failurePictureUrl(last.id)} alt="The page where the run stopped" className="w-full rounded border" />
        </a>
      )}
      {last?.statuses?.map((s) => (
        <ul key={s.parameter} aria-label={`${s.parameter}'s actions`} className="space-y-0.5">
          {(last.statuses!.length > 1 || s.clip) && <li className="tc text-[12px] text-muted-foreground">{s.clip ?? s.parameter}</li>}
          {s.actions.map((a) => (
            <li key={a.index} className="flex items-center gap-1.5 text-[12px]" title={`${STATUS[a.status].words}${a.frame !== null ? ` on frame ${a.frame}` : ""}`}>
              <span className={cn("size-1.5 shrink-0 rounded-full", STATUS[a.status].dot)} />
              <span className="tc w-10 shrink-0 text-[12px] text-muted-foreground">{fmtSec(a.t)}</span>
              <span className={cn("min-w-0 flex-1 truncate", a.status === "not_reached" && "text-muted-foreground")}>{a.words ?? `${a.do} · ${a.who}`}</span>
              {a.status === "reached" && <span className="sr-only">{STATUS[a.status].words}</span>}
              {a.status !== "reached" && <span className={cn("tc shrink-0 text-[12px]", a.status === "failed" ? "text-destructive" : "text-muted-foreground")}>{STATUS[a.status].words}</span>}
            </li>
          ))}
        </ul>
      ))}
    </section>
  );
}
