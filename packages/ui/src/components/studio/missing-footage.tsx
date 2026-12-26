import { type CSSProperties, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Film, RotateCcw } from "lucide-react";
import type { CompositionDetail, Refilm } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { Button } from "@/components/ui/button";
import { api, explain, retryReach } from "@/lib/api";
import { describeWorker, workersFor } from "@/lib/workers";
import { missingFootage } from "./scene-status";
import { useSimpleShow } from "./studio-context";

const titleCase = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/**
 * Over the studio's player when one or more scenes have no clip on disk (`detail.footage[].present === false`),
 * instead of a white or empty frame: says how many of the composition's scenes have no clip, reassures that the
 * composition itself is intact, and offers `Film them again` (`onRefilm(undefined, false)`) or `Show the footage list`
 * (`onShowFootage`), naming which program to start when the producer's worker is unreachable.
 */
export function MissingFootageCard({
  detail,
  onRefilm,
  onShowFootage,
  style,
}: {
  detail: CompositionDetail;
  onRefilm: (shots?: string[], overwrite?: boolean) => Promise<Refilm>;
  onShowFootage: () => void;
  style?: CSSProperties;
}) {
  const leaves = placedLeaves(detail.shotsInOrder);
  const info = missingFootage(detail.footage, leaves.length);
  const workers = useQuery({ queryKey: ["workers"], queryFn: api.workers, retry: retryReach, staleTime: 5_000 });
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const simpleShow = useSimpleShow();
  if (!info) return null;

  const gone = detail.footage.filter((f) => !f.present);
  const firstShot = gone[0]?.shot ?? "clip";
  const more = gone.length - 1;
  const down = info.producers
    .flatMap((p) => workersFor(workers.data ?? [], p).filter((w) => w.producer === p && w.state === "unreachable" && describeWorker(w).tone === "off"))[0];
  const downProducer = down?.producer ? titleCase(down.producer) : null;

  const filmMissing = async () => {
    setBusy(true);
    setSaid(null);
    try {
      const answer = await onRefilm(undefined, false);
      setSaid(`${answer.copied.length} put back from earlier films, ${answer.queued.length} filming${answer.uncased.length ? `, ${answer.uncased.length} with no case` : ""}.`);
    } catch (e) {
      setSaid(explain(e).detail);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="missing-footage-card"
      className="absolute inset-x-0 top-0 z-20 grid place-items-center rounded-lg border border-amber-500/30 bg-zinc-950/95 px-6 text-center"
      style={style}
    >
      <div className="max-w-md space-y-3">
        <Film className="mx-auto size-6 text-amber-400" />
        <div className="space-y-1">
          <p className="text-base font-medium text-foreground">
            {info.missing} of {info.of} {info.of === 1 ? "scene has" : "scenes have"} no clip
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            This composition is fine — only {info.missing === 1 ? `its filmed clip (${firstShot}.mp4) is` : `its ${info.missing} filmed clips (${firstShot}.mp4${more > 0 ? ` and ${more} more` : ""}) are`} missing on disk.
          </p>
          {!simpleShow && down && downProducer && (
            <p className="tc pt-1 text-xs text-amber-300/90">
              Start {downProducer} ({down.producer}) to record them again{down.detail ? ` — ${down.detail}` : ""}.
            </p>
          )}
        </div>
        {/* A comedian films nothing here: it says what is missing and no more. */}
        {!simpleShow && <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <Button
            size="sm"
            disabled={busy || !!down || info.filmable === 0}
            onClick={() => void filmMissing()}
            title={down && downProducer ? `${downProducer} is unreachable` : "Put back earlier films or record again"}
          >
            <RotateCcw className="size-3.5" />
            {down && downProducer ? `Start ${downProducer} to record them again` : busy ? "Recording…" : "Record them again"}
          </Button>
          <Button size="sm" variant="outline" onClick={onShowFootage}>
            Show the footage list
          </Button>
        </div>}
        {said && (
          <p role="status" className="tc text-xs text-muted-foreground">
            {said}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Compact bar above the timeline when scenes have missing footage: keeps the count and actions visible even while
 * working on the timeline or in the inspector.
 */
export function MissingFootageStrip({
  detail,
  onRefilm,
  onShowFootage,
}: {
  detail: CompositionDetail;
  onRefilm: (shots?: string[], overwrite?: boolean) => Promise<Refilm>;
  onShowFootage: () => void;
}) {
  const leaves = placedLeaves(detail.shotsInOrder);
  const info = missingFootage(detail.footage, leaves.length);
  const workers = useQuery({ queryKey: ["workers"], queryFn: api.workers, retry: retryReach, staleTime: 5_000 });
  const [busy, setBusy] = useState(false);
  const simpleShow = useSimpleShow();
  if (!info) return null;

  const down = info.producers
    .flatMap((p) => workersFor(workers.data ?? [], p).filter((w) => w.producer === p && w.state === "unreachable"))[0];
  const downProducer = down?.producer ? titleCase(down.producer) : null;

  return (
    <div
      data-testid="missing-footage-strip"
      className="flex flex-wrap items-center gap-2 border-b border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200"
    >
      <AlertTriangle className="size-3.5 shrink-0 text-amber-400" />
      <span>
        {info.missing} of {info.of} {info.of === 1 ? "scene has" : "scenes have"} missing footage
        {!simpleShow && down && downProducer ? ` · Start ${downProducer} to record them again` : ""}
      </span>
      {!simpleShow && <div className="ml-auto flex items-center gap-1.5">
        <Button
          size="xs"
          variant="outline"
          disabled={busy || !!down || info.filmable === 0}
          onClick={() => {
            setBusy(true);
            void onRefilm(undefined, false).finally(() => setBusy(false));
          }}
        >
          {down && downProducer ? `Start ${downProducer} to film` : busy ? "Filming…" : `Film all ${info.missing}`}
        </Button>
        <Button size="xs" variant="ghost" onClick={onShowFootage}>
          Show the footage list
        </Button>
      </div>}
    </div>
  );
}
