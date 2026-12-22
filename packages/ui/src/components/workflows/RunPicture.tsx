import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { api, explain, retryReach } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { compositionToPicture, formatAspect, isSound, renderOf } from "./run-media";
import { at, rangeUrl, recordingUrl } from "./run-view";


/** A finished video at its own shape: a tall one phone-sized (at most 360 px high), a wide one the panel's width. */
export function VideoAt({ src, format, label }: { src: string; format: string | null; label?: string }) {
  const aspect = formatAspect(format);
  return aspect !== null && aspect < 1 ? (
    <video src={src} controls preload="metadata" playsInline aria-label={label} className="mx-auto block h-[min(360px,70vh)] max-w-full rounded-md bg-black" style={{ aspectRatio: String(aspect) }} />
  ) : (
    <video src={src} controls preload="metadata" playsInline aria-label={label} className="max-h-72 w-full rounded-md bg-black" />
  );
}

/**
 * What a cut, or a composition, looks like (inspects-runs 470): its render when one was made (a draft or a finished one), else the camera
 * footage under it at its range as filmed, with a button that makes a draft; never a black box over its sound. A cut without its range
 * reads it from its source's cuts.
 */
export function CutPicture({ source, cut, from: given, to: givenTo, seconds }: { source: string; cut?: string | null; from?: number | null; to?: number | null; seconds?: number | null }) {
  const client = useQueryClient();
  const cuts = useQuery({ queryKey: ["cuts", source], queryFn: () => api.cuts(source), enabled: !!cut && (given == null || givenTo == null), retry: retryReach, staleTime: 30_000 });
  const range = cut ? cuts.data?.ranges.find((r) => r.id === cut) : null;
  const from = given ?? range?.from ?? (cut ? null : 0);
  const to = givenTo ?? range?.to ?? (cut ? null : (seconds ?? null));
  const [asked, setAsked] = useState(false);
  const exports = useQuery({
    queryKey: ["exports", "of", source],
    queryFn: () => api.exports({ composition: source, limit: "500" }),
    retry: retryReach,
    staleTime: 10_000,
    refetchInterval: (q) => (asked || q.state.data?.exports.some((e) => e.state === "queued" || e.state === "rendering") ? 4000 : false),
  });
  const detail = useQuery({ queryKey: ["composition", source], queryFn: () => api.composition(source), retry: retryReach, staleTime: 30_000 });
  const make = useMutation({
    mutationFn: async (): Promise<unknown> => (cut ? api.renderCutRange(source, cut, { quality: "draft" }) : api.render({ composition: source, quality: "draft" })),
    onSuccess: () => {
      setAsked(true);
      void client.invalidateQueries({ queryKey: ["exports", "of", source] });
    },
  });
  const { done, making } = renderOf(exports.data?.exports ?? [], { cut, from, to });
  if (done?.file) {
    return (
      <div className="space-y-1">
        <VideoAt src={done.file} format={done.format} label={`Plays the ${done.quality === "draft" ? "draft" : "render"} of it`} />
        <p className="tc text-[10px] text-muted-foreground">
          Its {done.quality === "draft" ? "draft" : "render"}
          {done.format && `, ${done.format}`}
          {done.endedAt && `, made ${formatDateTime(done.endedAt)}`}
        </p>
      </div>
    );
  }
  // The camera under it: the scene whose picture is a video over the cut's start, played from there to the cut's end or the scene's.
  const scene = from === null ? null : (detail.data?.shotsInOrder ?? []).find((s) => s.recording && !isSound(s.recording) && s.start <= from + 1e-3 && s.start + s.seconds > from);
  const a = scene && from !== null ? compositionToPicture(scene, from) : null;
  const b = scene && to !== null ? compositionToPicture(scene, Math.min(to, scene.start + scene.seconds)) : null;
  const long = to !== null && from !== null && to - from > 600;
  // A cut its source no longer has: nothing to show or draft.
  const gone = !!cut && (given == null || givenTo == null) && cuts.isSuccess && !range;
  if (gone && !making) return <p className="text-xs text-muted-foreground">Its cut isn't in {source} any more, and no render of it is left.</p>;
  return (
    <div className="space-y-1.5">
      {scene?.recording && a !== null && b !== null ? (
        <video key={`${scene.recording}${a}`} src={rangeUrl(recordingUrl(source, scene.recording), a, b)} controls preload="metadata" playsInline aria-label="Plays the camera at this range" className="max-h-72 w-full rounded-md bg-black" />
      ) : (
        <p className="text-xs text-muted-foreground">{detail.isLoading || cuts.isLoading || exports.isLoading ? "Finding its picture…" : "It has no picture to show yet."}</p>
      )}
      {scene && <p className="tc text-[10px] text-muted-foreground">The camera at {from !== null && to !== null ? `${at(from)}–${at(to)}` : "this range"}, as filmed: no draft of it yet.</p>}
      {making ? (
        <p className="tc text-[11px] text-primary">Making a draft{making.progress ? ` · ${Math.round(making.progress.percent)} %` : "…"}</p>
      ) : long ? (
        <p className="text-[11px] text-muted-foreground">Too long for a quick draft: cut it shorter first.</p>
      ) : (
        <Button size="sm" variant="outline" disabled={make.isPending} onClick={() => make.mutate()}>
          {make.isPending ? "Asking…" : "Make a draft"}
        </Button>
      )}
      {make.error && <p className="text-[11px] text-destructive">{explain(make.error).detail}</p>}
    </div>
  );
}
