import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { FilmJob } from "@homestudio/contract/api";
import { ProblemList } from "./ProblemList";
import { Button } from "@/components/ui/button";
import { REFUSAL_WORDS } from "./EditorStatus";
import { api, retryReach } from "@/lib/api";
import { filmPercent } from "@/lib/exports";
import { activeJobs, describeJob, landedShots, problemsOf, recordJob, type Tone } from "@/lib/films";
import { relativeTime } from "@/lib/format";
import { hrefTo, recipesHref } from "@/lib/route";
import { cn } from "@/lib/utils";

const DOT: Record<Tone, string> = {
  wait: "bg-muted-foreground/50",
  run: "bg-primary shadow-[0_0_10px_color-mix(in_oklab,var(--primary)_70%,transparent)] animate-[tally_1.2s_ease-in-out_infinite]",
  ok: "bg-ok",
  bad: "bg-destructive",
};

/** The one dot a film's state is drawn with, in every list and page. */
export function FilmDot({ tone }: { tone: Tone }) {
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", DOT[tone])} />;
}

/** When a film last moved, in words. */
export const whenOf = (job: FilmJob) => relativeTime(job.endedAt ?? job.startedAt ?? job.enqueuedAt);

/** What a film says it is: a verify keeps nothing, so it says so. */
export const nameOf = (job: FilmJob) => `${job.recipe}${job.dry ? " · verify" : ""}`;

/** Why the Editor last refused the job, in words, if it did. */
function refusalOf(job: FilmJob): string | null {
  return job.outcome?.state === "refused" ? (REFUSAL_WORDS[job.outcome.code] ?? job.outcome.code) : null;
}

/** The frames bar of a film checking or filming, the same wherever it is drawn. */
export function Progress({ job }: { job: FilmJob }) {
  if (job.state !== "filming" && job.state !== "checking") return null;
  const percent = filmPercent(job);
  const frames = job.progress?.frames;
  return (
    <div className="space-y-1">
      <div role="progressbar" aria-label="Frames filmed" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} className={cn("h-1 overflow-hidden rounded-full bg-muted", percent === null && "bg-primary/30 animate-[tally_1.2s_ease-in-out_infinite]")}>
        {percent !== null && <div className="h-full bg-primary transition-[width] duration-300" style={{ width: `${percent}%` }} />}
      </div>
      {frames && (
        <p className="tc text-[10px] text-muted-foreground">
          {frames.done} / {frames.total} frames
        </p>
      )}
    </div>
  );
}

/** Cancel for a job still to end, and Run next for one waiting. The queue answers the job as it is now; a refusal says why in words. */
export function JobActions({ job }: { job: FilmJob }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (job.state !== "queued" && job.state !== "checking" && job.state !== "filming") return null;

  const act = async (call: (id: string) => Promise<FilmJob>) => {
    setBusy(true);
    setError(null);
    try {
      recordJob(queryClient, await call(job.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1">
      <div className="flex gap-1.5">
        {job.state === "queued" && (
          <Button size="sm" variant="ghost" className="h-7" disabled={busy} onClick={() => void act(api.runFilmNext)}>
            Run next
          </Button>
        )}
        {!job.cancelling && (
          <Button size="sm" variant="ghost" className="h-7 text-muted-foreground hover:text-destructive" disabled={busy} onClick={() => void act(api.cancelFilm)}>
            Cancel
          </Button>
        )}
      </div>
      {error && <p className="text-xs leading-snug text-destructive">{error}</p>}
    </div>
  );
}

function JobRow({ job }: { job: FilmJob }) {
  const { label, tone, detail } = describeJob(job);
  const problems = problemsOf(job);
  const said = job.outcome?.state === "failed" || job.outcome?.state === "refused" ? job.outcome.message : undefined;
  const note = [detail, said ?? (job.outcome?.state === "refused" ? refusalOf(job) : null)].filter(Boolean).join(": ");
  const changed = Object.keys(job.parameters);
  return (
    <li className="space-y-2 px-4 py-3">
      <div className="flex items-center gap-2.5">
        <FilmDot tone={tone} />
        <span className="tc min-w-0 flex-1 truncate text-sm">{nameOf(job)} <span className="text-muted-foreground">· {label}</span></span>
        <span className="tc shrink-0 text-[10px] text-muted-foreground">{whenOf(job)}</span>
      </div>
      <Progress job={job} />
      <p className="tc break-all text-[11px] text-muted-foreground">
        {job.state === "done"
          ? landedShots(job).map((shot, i) => (
              <span key={shot}>
                {i > 0 && " · "}
                <a href={hrefTo(job.producer, shot)} className="text-primary underline-offset-4 hover:underline">
                  {shot}
                </a>
              </span>
            ))
          : job.shot}
      </p>
      <p className="tc truncate text-[10px] text-muted-foreground" title={JSON.stringify(job.parameters)}>
        {changed.length === 0 ? "its defaults" : `${changed.length} changed: ${changed.join(", ")}`}
      </p>
      {note && <p className="break-words text-xs leading-snug text-muted-foreground">{note}</p>}
      <ProblemList problems={problems} named />
      <JobActions job={job} />
    </li>
  );
}

/** Film jobs, newest first, each with where it is: waiting, checking, filming with its frames, or how it ended. A done job links to its shot. */
export function FilmJobs({ jobs, title = "Films" }: { jobs: FilmJob[]; title?: string }) {
  return (
    <section aria-label={title} className="rounded-xl border bg-card/50">
      <div className="flex items-baseline justify-between border-b px-4 py-2.5">
        <h2 className="legend">{title}</h2>
        <span className="tc text-[10px] text-muted-foreground">{jobs.length}</span>
      </div>
      {jobs.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">Nothing filmed from here since the engine started.</p>
      ) : (
        <ul className="divide-y">
          {jobs.map((job) => (
            <JobRow key={job.id} job={job} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** In the header: a tally light and a few words while a film runs or waits, linking to the recipe it films. Nothing when the queue is empty. An open producer shows only its own films. */
export function FilmsIndicator({ producer = null }: { producer?: string | null }) {
  // Kept current by the engine's job events (recordJob): a page that shows it again doesn't read it again.
  const films = useQuery({ queryKey: ["films"], queryFn: api.films, retry: retryReach, staleTime: Infinity });
  const active = activeJobs((films.data ?? []).filter((j) => producer === null || j.producer === producer));
  // The list is newest first, so the oldest waiting job is the last.
  const lead = active.find((j) => j.state === "filming" || j.state === "checking") ?? active[active.length - 1];
  if (!lead) return null;

  const frames = lead.progress?.frames;
  const progress = lead.state === "filming" ? (frames ? `${Math.round((frames.done / Math.max(1, frames.total)) * 100)}%` : (lead.progress?.phase ?? "")) : "";
  const label =
    lead.state === "filming" || lead.state === "checking"
      ? `${lead.state === "checking" ? "checking" : "filming"} ${lead.recipe}${progress ? ` · ${progress}` : ""}`
      : `${active.length} queued`;
  const more = active.length - 1;
  return (
    <a
      href={recipesHref(lead.producer, lead.recipe)}
      title={active.map((j) => `${j.shot}: ${describeJob(j).label}`).join("\n")}
      aria-label={label}
      className="flex h-8 max-w-56 items-center gap-2.5 whitespace-nowrap rounded-md border bg-card/60 px-3 outline-none transition-colors hover:border-foreground/25 focus-visible:ring-2 focus-visible:ring-ring"
    >
      <FilmDot tone="run" />
      <span className="tc hidden truncate text-[11px] text-foreground/90 sm:inline">{label}</span>
      {more > 0 && lead.state !== "queued" && <span className="tc text-[10px] text-muted-foreground">+{more}</span>}
    </a>
  );
}
