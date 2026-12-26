import type { QueryClient } from "@tanstack/react-query";
import type { Problem } from "@homestudio/contract";
import type { CaseRef, FilmJob, ScheduleActionStatus } from "@homestudio/contract/api";

/** The engine lists jobs newest first. A job it already holds is replaced where it is; a new one goes to the front. */
export function upsertJob(jobs: FilmJob[], job: FilmJob): FilmJob[] {
  const at = jobs.findIndex((j) => j.id === job.id);
  if (at < 0) return [job, ...jobs];
  const next = jobs.slice();
  next[at] = job;
  return next;
}

/** Jobs still to run or running; a refused job waiting to retry is `queued`, so it counts. */
export const activeJobs = (jobs: FilmJob[]): FilmJob[] => jobs.filter((j) => j.state === "queued" || j.state === "checking" || j.state === "filming");

/** The shots a job landed, by id: its own, or, for a take, each shot it filmed (one per clip, beside the folder it named), under the same experiment. */
export function landedShots(job: FilmJob): string[] {
  if (job.state !== "done" || job.dry) return [];
  const shots = job.outcome?.state === "done" ? job.outcome.shots : undefined;
  if (!shots?.length) return [job.shot];
  const group = job.shot.includes("/") ? `${job.shot.split("/")[0]}/` : "";
  return shots.map((s) => group + s.folder.split(/[\\/]/).pop()!);
}

/** Puts a job into the `["films"]` query as it changes; if the list hasn't loaded yet, asks for it instead. */
export function recordJob(queryClient: QueryClient, job: FilmJob): void {
  const jobs = queryClient.getQueryData<FilmJob[]>(["films"]);
  if (jobs) queryClient.setQueryData(["films"], upsertJob(jobs, job));
  else void queryClient.invalidateQueries({ queryKey: ["films"] });
}

export type Tone = "wait" | "run" | "ok" | "bad";

export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const times = (n: number) => (n === 1 ? "once" : `${n} times`);

/** A job's state in a few words, and what else is worth saying. A `queued` job with attempts is a refused one waiting to retry. */
export function describeJob(job: FilmJob): { label: string; tone: Tone; detail?: string } {
  // A verify films nothing it keeps: it verified, or failed to.
  if (job.dry && !job.cancelling) {
    if (job.state === "done") return { label: "Verified", tone: "ok" };
    if (job.state === "failed") return { label: "Failed to verify", tone: "bad" };
    if (job.state === "filming") return { label: "Verifying", tone: "run" };
  }
  if (job.cancelling) return { label: "Cancelling", tone: "run", detail: job.state === "filming" ? "Asked the producer to stop" : "Stops after its check" };
  switch (job.state) {
    case "queued":
      return job.attempts === 0
        ? { label: "Waiting for its turn", tone: "wait" }
        : { label: "Waiting to retry", tone: "wait", detail: `Refused ${times(job.attempts)}` };
    case "checking":
      return { label: "Checking", tone: "run" };
    case "filming":
      return { label: job.progress ? capital(job.progress.phase) : "Filming", tone: "run" };
    case "done":
      return { label: "Done", tone: "ok" };
    case "refused":
      return { label: "Gave up", tone: "bad", detail: `Refused ${times(job.attempts)}` };
    case "failed":
      return { label: "Failed", tone: "bad" };
    case "cancelled":
      return { label: "Cancelled", tone: "wait" };
  }
}

/** The problems a failed job ended with: the producer's, when the film ran, and then check's or the thrown error's. */
export function problemsOf(job: FilmJob): Problem[] {
  return [...(job.outcome?.state === "failed" ? job.outcome.problems : []), ...job.problems];
}

/** What a film that landed went without because check refused it, in a line; null when it skipped nothing. */
export function skippedSaid(job: FilmJob | undefined): string | null {
  if (!job || job.state !== "done" || !job.skipped?.length) return null;
  return `Filmed without what the game no longer has: ${job.skipped.map((p) => p.message).join(" ")}`;
}

/** Whether a job's shot is a case's: `<experiment>/<case>`, or that filmed again (`-2`, `-3`…). A verify of a case is named so too. */
const isOfCase = (job: FilmJob, producer: string, ref: CaseRef) => {
  if (job.producer !== producer) return false;
  const own = `${ref.experiment}/${ref.case}`;
  return job.shot === own || (job.shot.startsWith(`${own}-`) && /^\d+$/.test(job.shot.slice(own.length + 1)));
};

/** Whether an ended job has something to report in Last run: schedule action statuses, or a failure (check problems, a failed outcome, or a refusal). */
const hasRunReport = (job: FilmJob) => Boolean(job.endedAt && (job.statuses || job.state === "failed" || job.state === "refused"));

/** A case's last run that says how its actions went or why it failed: the newest verify or film of it that ended with statuses or failed. */
export function lastRunOf(jobs: FilmJob[], producer: string, ref: CaseRef): FilmJob | undefined {
  return jobs
    .filter((j) => hasRunReport(j) && isOfCase(j, producer, ref))
    .sort((a, b) => b.endedAt!.localeCompare(a.endedAt!))[0];
}

/** A verify or film of the case still to end, if any. */
export const runningOf = (jobs: FilmJob[], producer: string, ref: CaseRef): FilmJob | undefined => activeJobs(jobs).find((j) => isOfCase(j, producer, ref));

/** An action's status in a run, while the schedule still holds the action the run had at that place. */
export function statusOf(run: FilmJob | undefined, parameter: string, index: number, action: { t: number; do: string; who: string }): ScheduleActionStatus | undefined {
  const s = run?.statuses?.find((x) => x.parameter === parameter)?.actions.find((a) => a.index === index);
  return s && s.t === action.t && s.do === action.do && s.who === action.who ? s : undefined;
}

/** A recipe's last run that says how its actions went or why it failed, whatever shot it named: its draft's verify, or a film of it (HomeStudio#95). */
export function lastRunOfRecipe(jobs: FilmJob[], producer: string, recipe: string): FilmJob | undefined {
  return jobs
    .filter((j) => j.producer === producer && j.recipe === recipe && hasRunReport(j))
    .sort((a, b) => b.endedAt!.localeCompare(a.endedAt!))[0];
}

/** A verify or film of the recipe still to end, if any. */
export const runningOfRecipe = (jobs: FilmJob[], producer: string, recipe: string): FilmJob | undefined => activeJobs(jobs).find((j) => j.producer === producer && j.recipe === recipe);
