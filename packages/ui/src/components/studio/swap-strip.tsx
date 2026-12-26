import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import type { CompositionDetail, CompositionShot, FootageCandidate, LinkedFootage } from "@homestudio/contract/api";
import { api, explain, mediaUrl, retryReach } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { hrefTo, recipesHref } from "@/lib/route";
import { cn } from "@/lib/utils";
import type { Run } from "./composition-helpers";
import { droppedCount, stripGroups, varyFilm } from "./swap";

/**
 * The shots one footage element can play instead, ranked: other films of its case, other cases, other experiments
 * of its recipe, each a thumbnail. A click swaps the element to it, its in-point moved so the moment it is cut on
 * stays on its second; when the new film has no such moment the answer's note says so, in amber, until the next swap.
 */
export function SwapStrip({ detail, scene, element, run }: { detail: CompositionDetail; scene: CompositionShot; element: string; run: Run }) {
  const queryClient = useQueryClient();
  const [showDropped, setShowDropped] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const link: LinkedFootage | undefined = scene.footage?.find((l) => l.elements.some((e) => e.id === element));
  const playing = link?.elements.find((e) => e.id === element);
  // What the element plays is in the key: Undo, a pill, a swap or a new film changes it, and the candidates are read again.
  const key = ["footage-candidates", detail.name, scene.slot, element, playing?.src ?? ""] as const;
  const found = useQuery({ queryKey: key, queryFn: () => api.footageCandidates(detail.name, scene.slot, element), retry: retryReach, staleTime: 30_000, refetchOnMount: "always" });

  const swap = async (c: FootageCandidate) => {
    setBusy(c.shot);
    setNote(null);
    let answer: Awaited<ReturnType<typeof api.swapFootage>> | undefined;
    try {
      // `run` says a failure itself and answers null.
      await run(async () => {
        answer = await api.swapFootage(detail.name, scene.slot, { element, shot: c.shot, producer: c.producer });
        return answer.detail;
      });
      if (answer) setNote(answer.note ?? (answer.synced ? null : "It could not keep the highlight on its second."));
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["footage-candidates", detail.name, scene.slot] });
      setBusy(null);
    }
  };

  const candidates = found.data?.candidates ?? [];
  const dropped = droppedCount(candidates);
  const groups = stripGroups(candidates, showDropped);
  const media = link?.media === "still" ? "still" : "thumb";
  // Off sync matters only to a video with a moment to keep.
  const keepsSync = found.data?.sync != null && playing?.tag === "video";
  // Vary: this case's newest film, as "open recipe" goes to it; the playing film when the case lists none.
  const newest = varyFilm(candidates);
  const vary = newest ? hrefTo(newest.producer, newest.shot) : link?.recipe ? recipesHref(link.producer, link.recipe) : null;
  return (
    <div className="space-y-1.5" role="group" aria-label="Swap the shot">
      <div className="flex items-baseline gap-2">
        <span className="legend">Swap</span>
        {found.data && (
          <span className="tc truncate text-[12px] text-muted-foreground" title="A swap keeps this highlight of the new shot on the second the clip is cut on">
            Keep in sync on: {found.data.sync ?? "no highlight"}
          </span>
        )}
      </div>
      {found.isPending && <p className="text-[12px] text-muted-foreground">Reading its shots…</p>}
      {found.isError && <p className="text-[12px] text-destructive">{explain(found.error).detail}</p>}
      {found.data && groups.length === 0 && <p className="text-[12px] text-muted-foreground">No other shot of its recipe to swap to.</p>}
      {groups.map((g) => (
        <div key={g.group} className="space-y-1">
          <p className="tc text-[12px] text-muted-foreground">{g.label}</p>
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {g.shots.map((c) => (
              <button
                key={`${c.producer}:${c.shot}`}
                type="button"
                disabled={c.playing || busy !== null}
                onClick={() => void swap(c)}
                title={`${c.shot}${c.filmedAt ? ` · ${relativeTime(c.filmedAt)}` : ""}${c.outdated ? ` · outdated: ${c.outdated}` : ""}${c.hasSync ? "" : ` · no ${found.data?.sync ?? "such highlight"}`}`}
                className={cn("relative w-24 shrink-0 overflow-hidden rounded-md border bg-well text-left", c.playing ? "border-primary shadow-[0_0_0_1px_var(--primary)]" : "border-white/5 hover:border-white/20", c.review === "dropped" && "opacity-60", busy === c.shot && "animate-pulse motion-reduce:animate-none")}
              >
                <Thumb src={mediaUrl(media, c.producer, c.shot, c.filmedAt)} />
                <span className="tc block truncate px-1 pt-0.5 text-[12px] text-muted-foreground">{c.shot}</span>
                <span className="flex min-h-3.5 items-center gap-1 px-1 pb-0.5 text-[12px] text-muted-foreground">
                  {c.review === "kept" && (
                    <>
                      <span className="size-1.5 rounded-full bg-ok" title="Kept" aria-hidden />
                      <span className="sr-only">kept</span>
                    </>
                  )}
                  {c.review === "dropped" && <span className="sr-only">dropped</span>}
                  {c.playing && <span className="sr-only">playing now</span>}
                  {c.outdated && <span className="rounded bg-amber-300/15 px-1 text-amber-300">outdated</span>}
                  {keepsSync && !c.hasSync && <span className="opacity-60">off sync</span>}
                </span>
                {c.playing && (
                  <span className="absolute right-1 top-1 grid size-4 place-items-center rounded-full bg-primary text-primary-foreground" aria-hidden>
                    <Check className="size-2.5" />
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      ))}
      {note && (
        <p className="rounded-md border border-amber-300/40 bg-amber-300/10 px-2 py-1 text-[12px] text-amber-300" role="status">
          {note}
        </p>
      )}
      <div className="flex items-center gap-3 text-[12px]">
        {dropped > 0 && (
          <button type="button" onClick={() => setShowDropped((v) => !v)} className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            {showDropped ? "Hide dropped" : `Show dropped (${dropped})`}
          </button>
        )}
        {vary && (
          <a href={vary} className="ml-auto text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" title="Open this case's newest film to vary it">
            Vary
          </a>
        )}
      </div>
    </div>
  );
}

/** A shot's thumbnail; "no preview" where it can't be read. */
function Thumb({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="tc grid aspect-video w-full place-items-center bg-black/30 text-[12px] text-muted-foreground">no preview</span>;
  return <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} className="aspect-video w-full object-cover" />;
}
