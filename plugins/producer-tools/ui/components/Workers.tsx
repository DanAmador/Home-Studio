import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProducerSummary, Worker } from "@homestudio/contract/api";
import { describeStatus } from "./EditorStatus";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { recipesHref } from "@/lib/route";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useWorkers } from "@/hooks/useWorkers";
import { describeWorker, workerWords, workersFor, type WorkerTone } from "@/lib/workers";

const TONE: Record<WorkerTone, string> = {
  ok: "bg-ok shadow-[0_0_10px_color-mix(in_oklab,var(--ok)_70%,transparent)]",
  run: "bg-primary shadow-[0_0_10px_color-mix(in_oklab,var(--primary)_70%,transparent)] animate-[tally_1.2s_ease-in-out_infinite]",
  wait: "bg-primary",
  bad: "bg-destructive",
  off: "bg-muted-foreground/50",
};

/** Turns a producer's hold on or off, and puts the answer straight into the workers row. */
function useSetHold() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setHold = async (producer: string, on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const worker = await api.setHold(producer, on);
      queryClient.setQueryData<Worker[]>(["workers"], (workers) => workers?.map((w) => (w.id === worker.id ? worker : w)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return { setHold, busy, error };
}

type ProducerWorker = Worker & { producer: string; job: { id: string; shot: string; recipe: string } | null };

/** The renderer: its light, and the render it runs. */
function RendererChip({ worker }: { worker: Worker }) {
  const { label, tone } = describeWorker(worker);
  const job = worker.job && "composition" in worker.job ? worker.job : null;
  return (
    <div
      role="status"
      aria-label={`Renderer: ${label}`}
      title={job ? `Rendering ${job.composition}${worker.detail ? ` · ${worker.detail}` : ""}` : `Renderer: ${label}. Renders compositions, one at a time`}
      className="flex h-7 items-center gap-2 whitespace-nowrap rounded-md px-2"
    >
      <span className={cn("size-2 rounded-full", TONE[tone])} />
      <span className="tc text-[11px] text-muted-foreground">renderer</span>
      {worker.state !== "free" && <span className="tc text-[11px] text-foreground/90">{job ? `${label} ${job.composition}` : label}</span>}
    </div>
  );
}

/** One producer's worker (a live Editor, a browser): its tally light and state, opening the hold switch, why it halted, what it runs and what the worker says of itself. */
function WorkerChip({ worker, producer, named }: { worker: ProducerWorker; producer: ProducerSummary | undefined; named: boolean }) {
  const { label, tone } = describeWorker(worker);
  const name = producer?.name ?? worker.producer;
  const words = workerWords(producer);
  const { setHold, busy, error } = useSetHold();
  const [open, setOpen] = useState(false);
  const status = useQuery({ queryKey: ["status", worker.producer], queryFn: () => api.status(worker.producer), enabled: open, refetchInterval: open ? 30_000 : false });
  // The address it's reached at goes on a small line of its own; the rest is said in words.
  const { said, address } = plainDetail(worker.detail, words.noun);
  const url = address ?? (status.data && typeof status.data.details.url === "string" ? status.data.details.url : null);
  const details = status.data ? Object.entries(status.data.details).filter(([key]) => key !== "url").map(([key, value]) => `${key} ${value}`).join(" · ") : "";
  // Beside the menu it sits in, not over its list: pushed out past the menu's left edge.
  const trigger = useRef<HTMLButtonElement>(null);
  const [offset, setOffset] = useState(12);
  const onOpenChange = (isOpen: boolean) => {
    setOpen(isOpen);
    const button = trigger.current;
    const menu = button?.closest("[role=menu]");
    if (isOpen && button && menu) setOffset(Math.max(12, button.getBoundingClientRect().left - menu.getBoundingClientRect().left + 8));
  };
  return (
    <Popover onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          ref={trigger}
          type="button"
          aria-label={`${name} ${words.name}: ${label}`}
          title={`${name} · ${words.name}: ${label}`}
          className="flex h-7 items-center gap-2 whitespace-nowrap rounded-md px-2 outline-none transition-colors hover:bg-card focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className={cn("size-2 rounded-full", TONE[tone])} />
          <span className="tc text-[11px] text-muted-foreground">{named ? name : words.name}</span>
          {worker.state !== "free" && <span className="tc text-[11px] text-foreground/90">{label}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent side="left" align="start" sideOffset={offset} className="w-80 space-y-3 text-sm">
        <div className="space-y-0.5">
          <p className="legend">{name} · {words.name}</p>
          <p className="flex items-center gap-2">
            <span className={cn("size-2 rounded-full", TONE[tone])} />
            {label}
            {worker.hold && <span className="tc text-[10px] text-muted-foreground">since {relativeTime(worker.hold.since)}</span>}
          </p>
        </div>

        {worker.state === "halted" && (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs leading-snug">
            {said ?? `The ${words.noun} answered halted.`} Films wait until you turn Pause filming off.
          </p>
        )}
        {worker.state !== "halted" && said && <p className="text-xs leading-snug text-muted-foreground">{said}</p>}

        {worker.job && (
          <p className="text-xs">
            {worker.state === "checking" ? "Checking" : "Filming"}{" "}
            <a href={recipesHref(worker.producer, worker.job.recipe)} className="text-primary underline-offset-4 hover:underline">
              {worker.job.recipe}
            </a>{" "}
            <span className="tc text-muted-foreground">into {worker.job.shot}</span>
          </p>
        )}

        <label className="flex items-start gap-3 rounded-md border px-3 py-2.5">
          <Switch aria-label="Pause filming" checked={worker.hold !== null} disabled={busy} onCheckedChange={(on) => void setHold(worker.producer, on)} className="mt-0.5" />
          <span className="space-y-0.5">
            <span className="block text-sm">Pause filming</span>
            <span className="block text-xs leading-snug text-muted-foreground">
              {words.holdHint}
            </span>
          </span>
        </label>
        {error && <p className="text-xs text-destructive">{error}</p>}

        {(status.data || url) && (
          <div className="space-y-0.5 border-t pt-2 text-[10px] leading-relaxed text-muted-foreground">
            {status.data && (
              <p className="tc">
                {words.Noun}: {describeStatus(status.data).label}
                {details && ` · ${details}`}
              </p>
            )}
            {url && <p className="tc truncate text-muted-foreground/70" title={url}>{url}</p>}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * A worker's detail in plain words: "http://localhost:4200 doesn't answer: fetch failed" says it can't be reached,
 * its address kept apart for the small line under it.
 */
export function plainDetail(detail: string | null, noun: string): { said: string | null; address: string | null } {
  if (!detail) return { said: null, address: null };
  const unanswered = /^(https?:\/\/\S+) doesn't answer(?::.*)?$/.exec(detail);
  if (unanswered) return { said: `Can't reach it. Is the ${noun} open?`, address: unanswered[1]! };
  return { said: detail.replace(/\bfetch failed\b/g, "can't reach it"), address: null };
}

/** In the header: one chip per worker. A worker is the renderer, or what films for a producer: its live Editor, its browser. An open producer shows its own and the renderer. */
export function Workers({ producers, producer = null, poll = true }: { producers: ProducerSummary[]; producer?: string | null; poll?: boolean }) {
  const workers = useWorkers(poll);
  if (!workers.data) return <div className="legend flex h-8 items-center px-3">{workers.isError ? "engine unreachable" : "checking"}</div>;
  const producerOf = (id: string) => producers.find((p) => p.id === id);
  return (
    <div className="flex flex-wrap items-center justify-end gap-0.5 rounded-md border bg-card/60 px-0.5">
      {workersFor(workers.data, producer).map((w) =>
        w.kind === "renderer" || w.producer === null ? <RendererChip key={w.id} worker={w} /> : <WorkerChip key={w.id} worker={w as ProducerWorker} producer={producerOf(w.producer)} named={producer === null} />,
      )}
    </div>
  );
}

/** Under the header while a producer's worker has halted: why, and the way to clear it. */
export function HaltBanner({ producers, producer = null }: { producers: ProducerSummary[]; producer?: string | null }) {
  const workers = useWorkers();
  const { setHold, busy } = useSetHold();
  const halted = workersFor(workers.data ?? [], producer).filter((w) => w.hold?.reason === "halted");
  if (halted.length === 0) return null;
  return (
    <div className="border-b border-destructive/40 bg-destructive/10">
      {halted.map((w) => {
        const producer = producers.find((p) => p.id === w.producer);
        return (
          <div key={w.id} className="mx-auto flex max-w-[1680px] flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2 text-sm">
            <span className="font-medium">{producer?.name ?? w.producer} halted filming.</span>
            <span className="text-muted-foreground">{w.hold?.detail ?? `The ${workerWords(producer).noun} answered halted.`} Its films wait until you clear it.</span>
            <Button size="sm" variant="outline" className="ml-auto h-7" disabled={busy} onClick={() => w.producer && void setHold(w.producer, false)}>
              Clear and film again
            </Button>
          </div>
        );
      })}
    </div>
  );
}
