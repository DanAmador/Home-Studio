import { useState } from "react";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Loader2 } from "lucide-react";
import type { ProducerSummary } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, explain, retryReach } from "@/lib/api";
import { compositionHref } from "@/lib/route";
import { freeName, makeTutorial, tutorialSlug } from "../lib/tutorial";
import { shotsOfRecipe } from "./ProjectRecipes";

/**
 * New tutorial: the producer's recipes listed, the owner ticks and orders them and names it; the composition
 * comes out with one scene per recipe, the unfilmed ones queued to film (lib/tutorial.ts).
 */
export function NewTutorial({ project, producer, taken, onOpenChange }: { project: string; producer: ProducerSummary; taken: readonly string[]; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  /** The recipes ticked, in the order they play. */
  const [picked, setPicked] = useState<string[]>([]);
  const [recipes, shots] = useQueries({
    queries: [
      { queryKey: ["recipes", producer.id], queryFn: () => api.recipes(producer.id), retry: retryReach, staleTime: 60_000 },
      { queryKey: ["shots", producer.id], queryFn: () => api.shots(producer.id), retry: retryReach, staleTime: 5_000 },
    ],
  });
  const specs = recipes.data?.recipes ?? [];
  const filmOf = (recipe: string) => {
    const spec = specs.find((r) => r.name === recipe);
    return spec ? (shotsOfRecipe(producer.id, spec, shots.data)[0] ?? null) : null;
  };
  const slug = tutorialSlug(title);
  const make = useMutation({
    mutationFn: () =>
      makeTutorial(api, { name: freeName(slug, taken), title: title.trim(), project, producer: producer.id, steps: picked.map((recipe) => ({ recipe, shot: filmOf(recipe)?.id ?? null })) }),
    onSuccess: async (made) => {
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["projects"] }), queryClient.invalidateQueries({ queryKey: ["compositions"] }), queryClient.invalidateQueries({ queryKey: ["films"] })]);
      onOpenChange(false);
      window.location.hash = compositionHref(made.name, project).replace(/^#/, "");
    },
  });
  const move = (i: number, by: -1 | 1) => setPicked((p) => {
    const next = [...p];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    return next;
  });
  const toggle = (recipe: string) => setPicked((p) => (p.includes(recipe) ? p.filter((r) => r !== recipe) : [...p, recipe]));
  const unfilmed = picked.filter((r) => !filmOf(r)).length;
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>New tutorial</DialogTitle>
          <DialogDescription>Tick {producer.name}'s recipes in the order they should play. Each becomes a scene; the ones never filmed are filmed now.</DialogDescription>
        </DialogHeader>
        <Input aria-label="Tutorial name" placeholder="Name this tutorial" value={title} onChange={(e) => setTitle(e.target.value)} />
        {!recipes.data && !recipes.isError && <p className="text-sm text-muted-foreground">Asking {producer.name} for its recipes…</p>}
        {recipes.isError && <p className="text-sm text-destructive">{explain(recipes.error).detail}</p>}
        <ul className="max-h-72 space-y-1 overflow-y-auto">
          {specs.map((r) => (
            <li key={r.name} className="flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm">
              <label className="flex min-w-0 flex-1 items-center gap-2">
                <input type="checkbox" checked={picked.includes(r.name)} onChange={() => toggle(r.name)} aria-label={`Include ${r.name}`} />
                <span className="truncate font-medium">{r.name}</span>
                <span className="tc ml-auto shrink-0 text-[11px] text-muted-foreground">{shots.data ? (filmOf(r.name) ? "filmed" : "will be filmed") : ""}</span>
              </label>
              {picked.includes(r.name) && (
                <>
                  <span className="tc w-5 text-center text-xs text-primary">{picked.indexOf(r.name) + 1}</span>
                  <Button size="icon" variant="ghost" className="size-6" aria-label={`Move ${r.name} earlier`} disabled={picked.indexOf(r.name) === 0} onClick={() => move(picked.indexOf(r.name), -1)}><ArrowUp className="size-3.5" /></Button>
                  <Button size="icon" variant="ghost" className="size-6" aria-label={`Move ${r.name} later`} disabled={picked.indexOf(r.name) === picked.length - 1} onClick={() => move(picked.indexOf(r.name), 1)}><ArrowDown className="size-3.5" /></Button>
                </>
              )}
            </li>
          ))}
        </ul>
        {make.isError && <p role="alert" className="text-xs text-destructive">{explain(make.error).detail}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!slug || picked.length === 0 || !shots.data || make.isPending} onClick={() => make.mutate()}>
            {make.isPending && <Loader2 className="size-3.5 animate-spin" />} Make tutorial{picked.length > 0 ? ` of ${picked.length}${unfilmed ? ` (film ${unfilmed})` : ""}` : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
