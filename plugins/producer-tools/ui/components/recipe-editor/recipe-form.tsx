import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Clapperboard } from "lucide-react";
import type { RecipeSpec, ValueTypeSpec } from "@homestudio/contract";
import type { FilmJob, ProducerSummary } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { api, explain } from "@/lib/api";
import { recordJob } from "@/lib/films";
import { cn } from "@/lib/utils";
import { useRecipeDoc } from "@/components/recipe-editor/doc";
import { problemsFor } from "@/components/recipe-editor/model";
import { PropertyRow, type PropCtx } from "@/components/recipe-editor/props";
import { hintsFor } from "@/components/recipe-editor/hints";

/**
 * A recipe's settings as a form, built from what the producer declares and its catalog (the same
 * fields the recipe page edits), with a Film that turns on once a check passed for exactly these
 * values. Only what differs from the defaults is sent. `onQueued` hears the job the engine took.
 */
export function RecipeForm({ producer, recipe, valueTypes, onQueued }: { producer: ProducerSummary; recipe: RecipeSpec; valueTypes: ValueTypeSpec[]; onQueued?: (job: FilmJob) => void }) {
  const doc = useRecipeDoc(producer, recipe, valueTypes);
  const queryClient = useQueryClient();
  const hints = useMemo(() => hintsFor(producer.id, recipe), [producer.id, recipe]);
  const ctx = useMemo<PropCtx>(() => ({ catalog: doc.catalog, valueTypes: doc.valueTypes, hints }), [doc.catalog, doc.valueTypes, hints]);
  const film = useMutation({
    mutationFn: () => api.film({ producer: producer.id, recipe: recipe.name, parameters: doc.changed }),
    onSuccess: (job) => {
      recordJob(queryClient, job);
      onQueued?.(job);
    },
  });
  const { canFilm, why } = doc.verdict;
  const changed = Object.keys(doc.changed).length;
  const specs = doc.specs.filter((s) => s.role !== "moment" || !s.universal);
  return (
    <div className="space-y-2 border-t bg-background/40 px-4 py-3">
      <div className="grid gap-x-8 gap-y-0.5 md:grid-cols-2">
        {specs.map((sp) => {
          const w = doc.layout.words(sp, doc.values, doc.catalog.entries);
          return (
            <PropertyRow
              key={sp.name}
              spec={sp}
              values={doc.values}
              base={doc.origin?.[sp.name] ?? doc.defaults[sp.name]}
              onChange={(value) => doc.set(sp.name, value)}
              onReset={() => doc.reset(sp.name)}
              ctx={ctx}
              problems={problemsFor(doc.problems, sp.name)}
              stale={doc.stale}
              title={w.label}
              hint={w.hint}
            />
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-3 pt-1">
        <Button size="sm" disabled={!canFilm || film.isPending} onClick={() => film.mutate()}>
          <Clapperboard className="size-3.5" /> Film with these
        </Button>
        <span className="tc text-[10px] text-muted-foreground">{changed === 0 ? "its defaults" : `${changed} changed`}</span>
        <p className={cn("flex items-center gap-1.5 text-xs", canFilm ? "text-ok" : doc.verdict.current && !doc.verdict.current.ok ? "text-destructive" : "text-muted-foreground")} aria-live="polite">
          {canFilm && <CheckCircle2 className="size-3.5 shrink-0" />}
          {why}
        </p>
      </div>
      {film.isError && <p className="text-xs text-destructive">{explain(film.error).detail}</p>}
    </div>
  );
}
