import { useQuery } from "@tanstack/react-query";
import type { ProducerSummary } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { api, retryReach } from "@/lib/api";
import { cn } from "@/lib/utils";
import { filmRecipeHref, producerState, recipeCountWords } from "./producer-header";

const TONE = { ok: "text-ok", warn: "text-amber-300/90", dim: "text-muted-foreground" } as const;

/** The top of a producer's Library view: its state, its recipe count and the one button to film (homestudio/one-studio-every-maker#615). */
export function ProducerHeader({ producer }: { producer: ProducerSummary }) {
  const status = useQuery({ queryKey: ["status", producer.id], queryFn: () => api.status(producer.id), retry: retryReach, staleTime: 15_000 });
  const recipes = useQuery({ queryKey: ["recipes", producer.id], queryFn: () => api.recipes(producer.id), retry: retryReach, staleTime: 60_000 });
  const state = producerState(status.data, status.isError);
  const list = recipes.data?.recipes ?? [];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border bg-card/40 px-4 py-3 text-sm">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{producer.name}</p>
        <p className={cn("text-xs", TONE[state.tone])}>{state.text}</p>
      </div>
      <span className="text-xs text-muted-foreground">{recipes.isError ? "Recipes didn't load" : recipes.data ? recipeCountWords(list.length) : "…"}</span>
      <Button size="sm" asChild={list.length > 0} disabled={list.length === 0}>
        {list.length > 0 ? <a href={filmRecipeHref(producer.id, list)}>Film a recipe</a> : "Film a recipe"}
      </Button>
    </div>
  );
}
