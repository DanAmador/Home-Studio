import { useCallback, useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronLeft, ChevronRight, FlaskConical } from "lucide-react";
import type { ProducerSummary, ShotDetail } from "@homestudio/contract/api";
import { AddToComposition } from "../components/recipe-editor/add-to-composition";
import { DataTrack } from "../components/DataTrack";
import { ParamsTable } from "../components/ParamsTable";
import { ShotPlayer } from "../components/Player";
import { Notice } from "@/components/Notice";
import { Slate } from "../components/Slate";
import { StillView } from "../components/StillView";
import { Skeleton } from "@/components/ui/skeleton";
import { usePlayer } from "../hooks/usePlayer";
import { ApiError, api, retryReach } from "@/lib/api";
import { compositionsHref, hrefTo } from "@/lib/route";

export function ShotView({ producer, id }: { producer: ProducerSummary; id: string }) {
  const shotHref = useCallback((shot: string) => hrefTo(producer.id, shot), [producer.id]);
  // The studio's take route shows this page when its own read failed: reading again on mount would put the query back to
  // pending, the route would unmount this page, and the two would ask the engine for the missing shot in a loop.
  const detail = useQuery({ queryKey: ["shot", producer.id, id], queryFn: () => api.shot(producer.id, id), retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2, retryOnMount: false });
  const back = compositionsHref(producer.id);

  if (detail.isError) {
    const missing = detail.error instanceof ApiError && detail.error.status === 404;
    return (
      <Notice
        title={missing ? "Nothing here" : "Couldn't load this shot"}
        action={
          <a href={compositionsHref(producer.id)} className="text-sm text-primary underline-offset-4 hover:underline">
            Back to {producer.name}'s compositions
          </a>
        }
      >
        <p>{missing ? `${producer.name} has no page or shot called "${id}".` : detail.error.message}</p>
      </Notice>
    );
  }
  if (!detail.data) {
    return (
      <div className="mx-auto max-w-[1680px] px-5 pt-8">
        <Skeleton className="h-10 w-64" />
        <div className="mt-8 grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
          <Skeleton className="aspect-video rounded-xl" />
          <Skeleton className="h-96 rounded-xl" />
        </div>
      </div>
    );
  }
  // Keyed by id so moving between shots starts the lanes and the player afresh.
  return <Loaded key={id} producer={producer} detail={detail.data} back={back} shotHref={shotHref} />;
}

function Loaded({ producer, detail, back, shotHref }: { producer: ProducerSummary; detail: ShotDetail; back: string; shotHref: (shot: string) => string }) {
  const { shot } = detail;
  const videoRef = useRef<HTMLVideoElement>(null);
  const fps = shot.fps ?? 30;
  const frames = shot.frames ?? 1;
  const player = usePlayer(videoRef, fps, frames);
  const { step, seek, toggle, setLoop, loop } = player;

  const data = useQuery({
    queryKey: ["data", producer.id, shot.id],
    queryFn: () => api.data(producer.id, shot.id),
    enabled: shot.hasData && detail.columns.length > 0,
  });

  const siblings = detail.experiment?.shotIds ?? [];
  const at = siblings.indexOf(shot.id);
  const prev = at > 0 ? siblings[at - 1] : undefined;
  const next = at >= 0 && at < siblings.length - 1 ? siblings[at + 1] : undefined;

  useEffect(() => {
    if (shot.media !== "clip") return;
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable) return;
      const jump = e.shiftKey ? 10 : 1;
      switch (e.key) {
        case " ":
          if (t instanceof HTMLButtonElement) return;
          e.preventDefault();
          return toggle();
        case "ArrowLeft":
        case ",":
          e.preventDefault();
          return step(-jump);
        case "ArrowRight":
        case ".":
          e.preventDefault();
          return step(jump);
        case "Home":
          e.preventDefault();
          return seek(0);
        case "End":
          e.preventDefault();
          return seek(frames - 1);
        case "l":
          return setLoop(!loop);
        case "[":
          if (prev) window.location.hash = shotHref(prev);
          return;
        case "]":
          if (next) window.location.hash = shotHref(next);
          return;
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [shot.media, step, seek, toggle, setLoop, loop, frames, prev, next, shotHref]);

  return (
    <div className="mx-auto max-w-[1680px] px-5 pb-24 pt-6">
      <nav className="flex items-center gap-4 text-xs text-muted-foreground" aria-label="Breadcrumb">
        <a href={back} className="flex items-center gap-1.5 transition-colors hover:text-foreground">
          <ArrowLeft className="size-3.5" /> {producer.name}
        </a>
        {shot.group && (
          <>
            <span className="opacity-40">/</span>
            <span className="tc flex items-center gap-1.5 text-primary">
              <FlaskConical className="size-3" /> {shot.group}
            </span>
            <span className="ml-auto flex items-center gap-1">
              <a
                href={prev ? shotHref(prev) : undefined}
                aria-disabled={!prev}
                className="grid size-7 place-items-center rounded-md border transition-colors aria-disabled:pointer-events-none aria-disabled:opacity-30 hover:text-foreground"
                aria-label="Previous shot in the experiment"
                title="Previous ( [ )"
              >
                <ChevronLeft className="size-4" />
              </a>
              <span className="tc px-2 text-[11px]">{at + 1} / {siblings.length}</span>
              <a
                href={next ? shotHref(next) : undefined}
                aria-disabled={!next}
                className="grid size-7 place-items-center rounded-md border transition-colors aria-disabled:pointer-events-none aria-disabled:opacity-30 hover:text-foreground"
                aria-label="Next shot in the experiment"
                title="Next ( ] )"
              >
                <ChevronRight className="size-4" />
              </a>
            </span>
          </>
        )}
      </nav>

      <div className="mt-4 flex flex-wrap items-end gap-4">
        <h1 className="break-words font-display text-5xl leading-[1.02] tracking-tight">{shot.name}</h1>
        {shot.media === "clip" && (
          <div className="ml-auto">
            <AddToComposition producer={producer.id} shot={shot.id} />
          </div>
        )}
      </div>

      <div className="mt-7 grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-5">
          {shot.media === "clip" && (
            <>
              <ShotPlayer shot={shot} videoRef={videoRef} player={player} />
              {data.data && detail.columns.length > 0 ? (
                <DataTrack rows={data.data} columns={detail.columns} fps={fps} frames={frames} frame={player.frame} onSeek={seek} />
              ) : (
                <div className="rounded-xl border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
                  {data.isPending && shot.hasData ? "Reading the data track…" : data.isError ? `The data track didn't load: ${data.error.message}` : "This shot has no data track."}
                </div>
              )}
            </>
          )}
          {shot.media === "still" && <StillView shot={shot} rows={data.data} />}
          {shot.media === "none" && (
            <div className="rounded-xl border border-dashed px-4 py-16 text-center text-sm text-muted-foreground">There's no clip or still in this shot's folder.</div>
          )}
        </div>

        <div className="space-y-5 xl:sticky xl:top-[4.5rem] xl:max-h-[calc(100vh-5.5rem)] xl:overflow-y-auto xl:pr-1 xl:[scrollbar-width:thin]">
          <Slate detail={detail} />
          {detail.manifest && <ParamsTable parameters={detail.manifest.parameters} />}
        </div>
      </div>
    </div>
  );
}
