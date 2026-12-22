import { useEffect, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Clapperboard, Grid3x3, Loader2 } from "lucide-react";
import type { ExperimentSummary, FilmJob, ProducerSummary, ShotSummary } from "@homestudio/contract/api";
import { CaseGridPanel } from "../components/case-grid/CaseGridPanel";
import { ticksOf } from "../components/case-grid/film";
import { caseGrid, isGrid } from "../components/case-grid/model";
import { FilmDot, FilmJobs, JobActions, Progress } from "../components/FilmJobs";
import { RecipeForm } from "../components/recipe-editor/recipe-form";
import { hintsFor } from "@/components/recipe-editor/hints";
import { matchesRecipe, recipeMedia } from "@/components/recipe-editor/model";
import { Button } from "@/components/ui/button";
import { api, explain, retryReach } from "@/lib/api";
import { activeJobs, describeJob, recordJob } from "@/lib/films";
import { hrefTo, recipesHref } from "@/lib/route";

/** The shots a recipe has filmed, newest first. */
export function shotsOfRecipe(producer: string, recipe: Parameters<typeof hintsFor>[1], list: { shots: ShotSummary[]; experiments: { id: string; recipe: string | null }[] } | undefined): ShotSummary[] {
  if (!list) return [];
  const aliases = hintsFor(producer, recipe).recipeAliases;
  const media = recipeMedia(list.shots, recipe.name, aliases);
  return list.shots.filter((s) => matchesRecipe(s, recipe.name, list.experiments, aliases, media)).sort((a, b) => (b.filmedAt ?? "").localeCompare(a.filmedAt ?? ""));
}

/** The experiments saved in the store for a recipe, from the shot list the page reads. */
export const savedExperimentsOf = (recipe: string, experiments: readonly ExperimentSummary[] | undefined): ExperimentSummary[] => (experiments ?? []).filter((e) => e.defined === "store" && e.recipe === recipe);

/** A recipe's saved experiments that vary two values or more, each with a Grid view of its cases. */
function ExperimentGrids({ producer, recipe, experiments, shots, jobs }: { producer: string; recipe: string; experiments: ExperimentSummary[]; shots: ShotSummary[]; jobs: FilmJob[] }) {
  // Until one is picked, the grid the address holds ticks of opens by itself, so a reload shows the ticks it kept.
  const [picked, setOpen] = useState<string | null | undefined>(undefined);
  const answers = useQueries({ queries: experiments.map((e) => ({ queryKey: ["experiment-cases", producer, e.id], queryFn: () => api.experimentCases(producer, e.id), retry: retryReach, staleTime: 60_000 })) });
  const grids = experiments.flatMap((e, i) => {
    const cases = answers[i]?.data?.cases;
    if (!cases) return [];
    const model = caseGrid(e.id, cases, shots);
    return isGrid(model) ? [model] : [];
  });
  if (grids.length === 0) return null;
  const inAddress = [...ticksOf(window.location.hash)].map((t) => t.split("/")[0]);
  const open = picked === undefined ? (grids.find((g) => inAddress.includes(g.experiment))?.experiment ?? null) : picked;
  const shown = grids.find((g) => g.experiment === open);
  return (
    <div className="space-y-2 px-4 pb-3">
      <div className="flex flex-wrap gap-1.5">
        {grids.map((g) => (
          <Button key={g.experiment} size="sm" variant={open === g.experiment ? "default" : "outline"} aria-pressed={open === g.experiment} onClick={() => setOpen(open === g.experiment ? null : g.experiment)}>
            <Grid3x3 className="size-3.5" /> Grid view · {g.experiment}
          </Button>
        ))}
      </div>
      {shown && <CaseGridPanel key={shown.experiment} producer={producer} recipe={recipe} model={shown} jobs={jobs} />}
    </div>
  );
}

function RecipeRow({ producer, recipe, valueTypes, shots, jobs, experiments = [], allShots = [] }: { producer: ProducerSummary; recipe: Parameters<typeof hintsFor>[1]; valueTypes: Parameters<typeof RecipeForm>[0]["valueTypes"]; shots: ShotSummary[]; jobs: FilmJob[]; experiments?: ExperimentSummary[]; allShots?: ShotSummary[] }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const mine = jobs.filter((j) => j.recipe === recipe.name);
  const running = activeJobs(mine)[0];
  const film = useMutation({
    mutationFn: () => api.film({ producer: producer.id, recipe: recipe.name, parameters: {} }),
    onSuccess: (job) => recordJob(queryClient, job),
  });
  const state = running ? describeJob(running) : null;
  return (
    <li className="rounded-xl border bg-card/50" data-recipe={recipe.name}>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <button type="button" aria-expanded={open} aria-label={`Settings of ${recipe.name}`} onClick={() => setOpen((o) => !o)} className="text-muted-foreground hover:text-foreground">
          {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </button>
        <div className="min-w-0 flex-1">
          <a href={recipesHref(producer.id, recipe.name)} className="font-medium hover:text-primary">{recipe.name}</a>
          <p className="line-clamp-2 text-xs text-muted-foreground">{recipe.about}</p>
        </div>
        <span className="tc text-[11px] text-muted-foreground">{shots.length === 0 ? "no shots" : `${shots.length} ${shots.length === 1 ? "shot" : "shots"}`}</span>
        {state && (
          <span className="flex items-center gap-1.5 text-xs">
            <FilmDot tone={state.tone} /> {state.label}
          </span>
        )}
        <Button size="sm" disabled={film.isPending || Boolean(running)} onClick={() => film.mutate()} aria-label={`Film ${recipe.name}`}>
          {film.isPending || running ? <Loader2 className="size-3.5 animate-spin" /> : <Clapperboard className="size-3.5" />} Film
        </Button>
      </div>
      {film.isError && <p className="px-4 pb-2 text-xs text-destructive">{explain(film.error).detail}</p>}
      {running && (
        <div className="space-y-1 px-4 pb-3">
          <Progress job={running} />
          <JobActions job={running} />
        </div>
      )}
      {shots.length > 0 && (
        <p className="tc flex flex-wrap gap-x-3 gap-y-0.5 px-4 pb-3 text-[11px]">
          {shots.slice(0, 8).map((s) => (
            <a key={s.id} href={hrefTo(producer.id, s.id)} className="text-primary underline-offset-4 hover:underline">{s.id}</a>
          ))}
          {shots.length > 8 && <a href={hrefTo(producer.id)} className="text-muted-foreground">+{shots.length - 8} more</a>}
        </p>
      )}
      {experiments.length > 0 && <ExperimentGrids producer={producer.id} recipe={recipe.name} experiments={experiments} shots={allShots} jobs={jobs} />}
      {open && <RecipeForm producer={producer} recipe={recipe} valueTypes={valueTypes} />}
    </li>
  );
}

/** One producer's recipes on a project: each with its shots, its place in the queue, Film, and its settings as a form. */
function ProducerRecipes({ producer }: { producer: ProducerSummary }) {
  const queryClient = useQueryClient();
  const recipes = useQuery({ queryKey: ["recipes", producer.id], queryFn: () => api.recipes(producer.id), retry: retryReach, staleTime: 60_000 });
  const shots = useQuery({ queryKey: ["shots", producer.id], queryFn: () => api.shots(producer.id), retry: retryReach, staleTime: 5_000 });
  const films = useQuery({ queryKey: ["films"], queryFn: api.films, retry: retryReach, staleTime: Infinity });
  const jobs = (films.data ?? []).filter((j) => j.producer === producer.id);
  // A film that lands puts its shot on the tab.
  const landed = jobs.filter((j) => j.state === "done").length;
  useEffect(() => {
    if (landed > 0) void queryClient.invalidateQueries({ queryKey: ["shots", producer.id] });
  }, [landed, producer.id, queryClient]);
  if (recipes.isError) return <p className="text-sm text-destructive">{explain(recipes.error).detail}</p>;
  if (!recipes.data) return <p className="text-sm text-muted-foreground">Asking {producer.name} for its recipes…</p>;
  return (
    <div className="space-y-3">
      <ul className="space-y-2">
        {recipes.data.recipes.map((r) => (
          <RecipeRow key={r.name} producer={producer} recipe={r} valueTypes={recipes.data.valueTypes} shots={shotsOfRecipe(producer.id, r, shots.data)} jobs={jobs} experiments={savedExperimentsOf(r.name, shots.data?.experiments)} allShots={shots.data?.shots} />
        ))}
      </ul>
      <FilmJobs jobs={jobs} title="Queue" />
    </div>
  );
}

/** The project's Recipes tab: what its producers can film, from "this feature" to a filmed clip. */
export function ProjectRecipes({ producers, loading = false }: { producers: ProducerSummary[]; loading?: boolean }) {
  return (
    <section aria-label="Recipes" className="space-y-6">
      {producers.length === 0 && <p className="text-sm text-muted-foreground">{loading ? "Opening the project…" : "This project has no producer to film with."}</p>}
      {producers.map((p) => (
        <div key={p.id} className="space-y-2">
          {producers.length > 1 && <h2 className="legend">{p.name}</h2>}
          <ProducerRecipes producer={p} />
        </div>
      ))}
    </section>
  );
}

/** The Footage tab's filmed shots: what the project's producers have filmed, each opening its shot. */
export function FilmedShots({ producers }: { producers: ProducerSummary[] }) {
  const lists = useQueries({ queries: producers.map((p) => ({ queryKey: ["shots", p.id], queryFn: () => api.shots(p.id), retry: retryReach, staleTime: 5_000 })) });
  const all = producers.flatMap((p, i) => (lists[i]?.data?.shots ?? []).map((s) => ({ p, s })));
  if (all.length === 0) return null;
  return (
    <div className="space-y-2">
      <h2 className="legend">Filmed shots</h2>
      <ul className="divide-y rounded-xl border bg-card/50">
        {all.map(({ p, s }) => (
          <li key={`${p.id}/${s.id}`} className="flex items-center gap-3 px-4 py-2 text-sm">
            <Clapperboard className="size-4 text-muted-foreground" />
            <a href={hrefTo(p.id, s.id)} className="tc min-w-0 truncate hover:text-primary">{s.id}</a>
            <span className="tc text-[11px] text-muted-foreground">{s.recipeLabel ?? s.recipe ?? ""}{s.media === "none" ? " · no clip" : ""}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
