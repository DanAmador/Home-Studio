import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Clapperboard, Loader2 } from "lucide-react";
import type { FilmJob } from "@homestudio/contract/api";
import { FilmJobs } from "../FilmJobs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api, explain, retryReach } from "@/lib/api";
import { activeJobs, describeJob, landedShots, recordJob } from "@/lib/films";
import { cn } from "@/lib/utils";
import type { Doc } from "@/components/recipe-editor/doc";
import { onFilmLanded, type Values } from "@/components/recipe-editor/model";

/** What a job is doing, in a few words, for the Film button while it runs. */
function runningLabel(job: FilmJob): string {
  const frames = job.progress?.frames;
  if (job.state === "filming" && frames) return `Filming ${frames.done}/${frames.total}`;
  return describeJob(job).label;
}

/**
 * Film: queues a shot of the recipe with the values on the page (only those that differ from the
 * defaults), under an optional name. It turns on only after a check passed for exactly these values.
 * The panel lists the recipe's films. When one this page asked for is done, its shot goes on the
 * page, unless something was edited since Film was pressed: then it is offered instead.
 */
export function FilmControl({ doc }: { doc: Doc }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [shot, setShot] = useState("");
  const films = useQuery({ queryKey: ["films"], queryFn: api.films, retry: retryReach });
  const jobs = (films.data ?? []).filter((j) => j.producer === doc.producer.id && j.recipe === doc.recipe.name);
  const running = activeJobs(jobs)[0];

  /** The film this page asked for, with the values it was asked with. */
  const asked = useRef<{ job: string; values: Values } | null>(null);
  /** A landed shot offered rather than opened, because the page was edited since. */
  const [landed, setLanded] = useState<string | null>(null);
  const film = useMutation({
    mutationFn: () => api.film({ producer: doc.producer.id, recipe: doc.recipe.name, parameters: doc.changed, ...(shot.trim() ? { shot: shot.trim() } : {}) }),
    onSuccess: (job, _vars, values) => {
      recordJob(queryClient, job);
      asked.current = { job: job.id, values };
    },
    onMutate: () => doc.values,
  });

  const { selectShot, specs, values } = doc;
  useEffect(() => {
    const mine = asked.current;
    const job = mine && jobs.find((j) => j.id === mine.job);
    if (!mine || job?.state !== "done") return;
    asked.current = null;
    // A take lands a shot per clip: its first is the one opened.
    const shot = landedShots(job)[0] ?? job.shot;
    if (onFilmLanded(specs, values, mine.values) === "open") selectShot(shot);
    else setLanded(shot);
  }, [jobs, selectShot, specs, values]);

  // A changed value, or name, is a new question: the last answer to Film no longer holds.
  const sendsKey = JSON.stringify(doc.changed);
  const { reset } = film;
  useEffect(() => reset(), [sendsKey, reset]);

  const { canFilm, why } = doc.verdict;
  const n = Object.keys(doc.changed).length;
  const show = landed && (
    <Button
      size="sm"
      variant="secondary"
      className="h-7 gap-1.5"
      title={`${landed} was filmed: show it`}
      onClick={() => {
        selectShot(landed);
        setLanded(null);
      }}
    >
      Show the new shot
    </Button>
  );
  return (
    <div className="flex items-center gap-2">
      {show}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button size="sm" variant={canFilm ? "default" : "outline"} className="h-7 gap-1.5" title={running ? `${runningLabel(running)}: ${running.shot}` : why}>
            {running ? <Loader2 className="size-3.5 animate-spin" /> : <Clapperboard className="size-3.5" />}
            {running ? runningLabel(running) : "Film"}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[26rem] max-w-[calc(100vw-2rem)] space-y-3 p-3">
          <div className="flex items-baseline justify-between">
            <h2 className="legend">Film {doc.recipe.name}</h2>
            <span className="tc text-[10px] text-muted-foreground">{n === 0 ? "its defaults" : `${n} changed`}</span>
          </div>
          <p className={cn("flex items-start gap-1.5 text-xs leading-snug", canFilm ? "text-ok" : doc.verdict.current && !doc.verdict.current.ok ? "text-destructive" : "text-muted-foreground")} aria-live="polite">
            {canFilm && <CheckCircle2 className="mt-px size-3.5 shrink-0" />}
            {why}
          </p>

          <div className="space-y-1.5">
            <label htmlFor="film-shot-name" className="legend block">
              Shot name <span className="opacity-60">(optional)</span>
            </label>
            <Input
              id="film-shot-name"
              value={shot}
              onChange={(e) => {
                setShot(e.target.value);
                film.reset();
              }}
              placeholder={`${doc.recipe.name}-<date>-<time>`}
              spellCheck={false}
              className="tc h-8 text-xs"
            />
            <p className="text-[11px] leading-snug text-muted-foreground">Lowercase letters, digits and single dashes. A &quot;/&quot; puts it in an experiment&apos;s folder.</p>
          </div>

          <div className="flex items-center gap-2">
            <Button disabled={!canFilm || film.isPending} onClick={() => film.mutate()} className="gap-1.5">
              {film.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Clapperboard className="size-3.5" />}
              {film.isPending ? "Queueing…" : "Film"}
            </Button>
            {film.isSuccess && <p className="text-xs leading-snug text-muted-foreground">Queued as {film.data.shot}. It films when the Editor is free.</p>}
          </div>
          {film.isError && (
            <p className="text-xs leading-snug text-destructive">
              <span className="font-medium">{explain(film.error).title}.</span> {explain(film.error).detail}
            </p>
          )}

          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none transition-colors hover:text-foreground">Parameters this sends</summary>
            <pre className="tc mt-2 max-h-56 overflow-auto rounded-lg border bg-well p-2.5 text-[11px] leading-snug text-foreground">{JSON.stringify(doc.changed, null, 2)}</pre>
          </details>

          <div className="max-h-72 overflow-y-auto [scrollbar-width:thin]">
            <FilmJobs jobs={jobs} title={`Films of ${doc.recipe.name}`} />
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
