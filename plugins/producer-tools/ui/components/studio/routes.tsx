import { useQuery } from "@tanstack/react-query";
import type { DescribeResponse, RecipeSpec } from "@homestudio/contract";
import type { ProducerSummary, ShotDetail, ShotSummary } from "@homestudio/contract/api";
import { Notice, TryAgainNotice } from "@/components/Notice";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, api, retryReach } from "@/lib/api";
import { compositionsHref, hrefTo } from "@/lib/route";
import { ShotView } from "../../views/ShotView";
import { hintsFor } from "@/components/recipe-editor/hints";
import { matchesRecipe, newestShotOf, recipeMedia } from "@/components/recipe-editor/model";
import { TemplateStudio } from "./template-studio";

/**
 * The studio's recipe pages, from the address: a recipe opens on its newest shot, and a shot opens
 * in its recipe. A shot whose recipe the producer doesn't describe (its Editor closed, an old script)
 * opens on its own page, as before.
 */

function Waiting() {
  return (
    <div className="grid h-[calc(100dvh-3.5rem)] grid-cols-[272px_minmax(0,1fr)_348px] gap-px bg-border/60">
      <Skeleton className="rounded-none" />
      <Skeleton className="rounded-none opacity-60" />
      <Skeleton className="rounded-none" />
    </div>
  );
}

const follow = (producer: string) => (id: string) => history.replaceState(null, "", hrefTo(producer, id));

export function TemplateRoute({ producer, name }: { producer: ProducerSummary; name: string }) {
  const recipes = useQuery({ queryKey: ["recipes", producer.id], queryFn: () => api.recipes(producer.id), retry: retryReach });
  // Read again when the engine says the producer's shots changed (useEngineEvents), not each time a page shows them.
  const shots = useQuery({ queryKey: ["shots", producer.id], queryFn: () => api.shots(producer.id), retry: retryReach, staleTime: Infinity });
  if (recipes.isError && !recipes.data) return <TryAgainNotice error={recipes.error} onRetry={() => void recipes.refetch()} />;
  if (!recipes.data || !shots.data) return <Waiting />;
  const recipe = recipes.data.recipes.find((r) => r.name === name);
  if (!recipe)
    return (
      <Notice title="No such recipe" action={<a href={compositionsHref(producer.id)} className="text-sm text-primary underline-offset-4 hover:underline">Back to compositions</a>}>
        <p>
          {producer.name} has no recipe called "{name}".
        </p>
      </Notice>
    );
  const newest = newestShotOf(shots.data.shots, recipe.name, shots.data.experiments.map((e) => ({ id: e.id, recipe: e.recipe })), hintsFor(producer.id, recipe).recipeAliases);
  return <TemplateStudio key={`${producer.id}/${recipe.name}`} producer={producer} recipe={recipe} valueTypes={recipes.data.valueTypes} take={newest?.id} onTake={follow(producer.id)} />;
}

/** The recipe a take was filmed with, among those the producer describes now. A still opens in its recipe only when that recipe makes stills. */
function recipeOf(detail: ShotDetail, described: DescribeResponse, producer: string, shots: ShotSummary[]): RecipeSpec | null {
  const experiments = detail.experiment ? [{ id: detail.experiment.id, recipe: detail.experiment.recipe }] : [];
  return (
    described.recipes.find((r) => {
      const aliases = hintsFor(producer, r).recipeAliases;
      return matchesRecipe(detail.shot, r.name, experiments, aliases, detail.shot.media === "still" ? recipeMedia(shots, r.name, aliases) : "clip");
    }) ?? null
  );
}

export function TakeRoute({ producer, id }: { producer: ProducerSummary; id: string }) {
  const detail = useQuery({ queryKey: ["shot", producer.id, id], queryFn: () => api.shot(producer.id, id), retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2 });
  const recipes = useQuery({ queryKey: ["recipes", producer.id], queryFn: () => api.recipes(producer.id), retry: retryReach, staleTime: 60_000 });
  const shots = useQuery({ queryKey: ["shots", producer.id], queryFn: () => api.shots(producer.id), staleTime: Infinity, retry: retryReach });
  if (detail.isError || (recipes.isError && !recipes.data)) return <ShotView producer={producer} id={id} />;
  if (!detail.data || (recipes.isPending && recipes.failureCount === 0)) return <Waiting />;
  const recipe = recipes.data ? recipeOf(detail.data, recipes.data, producer.id, shots.data?.shots ?? []) : null;
  if (!recipe || !recipes.data) return <ShotView producer={producer} id={id} />;
  return <TemplateStudio key={`${producer.id}/${recipe.name}`} producer={producer} recipe={recipe} valueTypes={recipes.data.valueTypes} take={id} onTake={follow(producer.id)} />;
}
