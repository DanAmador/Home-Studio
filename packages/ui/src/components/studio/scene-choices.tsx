import { useQuery } from "@tanstack/react-query";
import { Check, Play, Plus } from "lucide-react";
import type { CompositionDetail, CompositionShot, SceneAlternative } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { api, explain, retryReach } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { footageOf, type Run } from "./composition-helpers";

/**
 * A leaf scene's choices of footage: the films it holds, the one it was made with first and the one playing
 * ticked, each a Play away, and the films on offer (the other films of its case, the newest of each other case
 * of its experiment) to add beside them or add and play. Choosing only builds on top: nothing is overwritten,
 * so the one it was made with is always there to go back to. Each is one change Undo takes back.
 */
export function SceneChoices({ detail, scene, run }: { detail: CompositionDetail; scene: CompositionShot; run: Run }) {
  const f = footageOf(detail, scene);
  // Read again when what it holds or plays changes; the films on offer change only as films land.
  const choices = useQuery({
    queryKey: ["composition", detail.name, "alternatives", scene.slot, scene.playing ?? 0, scene.alternatives?.length ?? 1],
    queryFn: () => api.sceneAlternatives(detail.name, scene.slot),
    retry: retryReach,
    staleTime: 30_000,
  });
  if (choices.isPending) return <p className="text-[12px] text-muted-foreground">Reading its choices…</p>;
  if (choices.isError) return <p className="text-[12px] text-muted-foreground">{explain(choices.error).detail}</p>;
  const { alternatives, playing, offered } = choices.data;
  return (
    <div className="space-y-1">
      {f && !f.present && (
        <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[12px] text-amber-200">
          Its clip ({f.shot}) is missing on disk. Record it again from Recipe above, or pick another film below.
        </p>
      )}
      {alternatives.map((a, i) => (
        <div key={`${a.producer}/${a.shot}`} className={cn("flex items-center gap-2 rounded-md px-1.5 py-1", i === playing && "bg-primary/[0.08]")}>
          <span className={cn("flex size-3.5 shrink-0 items-center justify-center", i === playing ? "text-primary" : "text-transparent")}>
            <Check className="size-3" />
          </span>
          <FilmName film={a} made={i === 0} />
          {i === playing ? (
            <span className="tc ml-auto shrink-0 text-[12px] text-primary">plays</span>
          ) : (
            <Button size="xs" variant="outline" className="ml-auto h-5 shrink-0 px-1.5 text-[12px]" onClick={() => void run(() => api.chooseAlternative(detail.name, scene.slot, i))} title={`Play ${a.shot} here`}>
              <Play className="size-2.5" /> Play
            </Button>
          )}
        </div>
      ))}
      {offered.length > 0 && (
        <>
          <p className="legend pt-1.5">On offer</p>
          {offered.map((a) => (
            <div key={`${a.producer}/${a.shot}`} className="flex items-center gap-2 px-1.5 py-1">
              <span className="size-3.5 shrink-0" />
              <FilmName film={a} />
              <Button size="xs" variant="ghost" className="ml-auto h-5 shrink-0 px-1.5 text-[12px]" onClick={() => void run(() => api.addAlternative(detail.name, scene.slot, { shot: a.shot }))} title={`Keep ${a.shot} beside the films it holds, to play later`}>
                <Plus className="size-2.5" /> Add
              </Button>
              <Button size="xs" variant="outline" className="h-5 shrink-0 px-1.5 text-[12px]" onClick={() => void run(() => api.addAlternative(detail.name, scene.slot, { shot: a.shot, play: true }))} title={`Add ${a.shot} and play it`}>
                Add and play
              </Button>
            </div>
          ))}
        </>
      )}
      {offered.length === 0 && alternatives.length === 1 && <p className="text-[12px] text-muted-foreground">{alternatives[0]!.case ? `No other film of ${alternatives[0]!.case.experiment} to choose yet.` : "It has no case, so there is no other film of it to choose."}</p>}
    </div>
  );
}

/** A film by its case and which film of it, with when it was filmed. */
function FilmName({ film, made = false }: { film: SceneAlternative; made?: boolean }) {
  const folder = film.shot.split("/").pop() ?? film.shot;
  return (
    <span className="min-w-0 truncate text-[12px]" title={`${film.producer}:${film.shot}${film.filmedAt ? `, filmed ${relativeTime(film.filmedAt)}` : ""}${made ? ", the film it was made with" : ""}`}>
      {film.case ? film.case.case : folder}
      {film.case && folder !== film.case.case && <span className="text-muted-foreground"> · {folder}</span>}
      {made && <span className="tc text-[12px] text-muted-foreground"> · made with</span>}
    </span>
  );
}
