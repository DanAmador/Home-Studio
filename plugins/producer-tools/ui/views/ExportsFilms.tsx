import { Clapperboard, Circle } from "lucide-react";
import type { FilmJob, RecordRun } from "@homestudio/contract/api";
import { REFUSAL_WORDS } from "../components/EditorStatus";
import { FilmDot, JobActions, nameOf, Progress, whenOf } from "../components/FilmJobs";
import { ProblemList } from "../components/ProblemList";
import { Button } from "@/components/ui/button";
import { failurePictureUrl } from "@/lib/api";
import { filmSeconds, rowClass } from "@/lib/exports";
import { describeJob, landedShots, problemsOf, type Tone } from "@/lib/films";
import { relativeTime } from "@/lib/format";
import { hrefTo, recipesHref } from "@/lib/route";
import { FILMS } from "../names";
import { cn } from "@/lib/utils";
import { Fact } from "@/views/ExportsView";

/** Films and recordings on the films page (`#/:films`): the takes the producers' Editors film, and the performances their recorders play. */

/** The films page's address: `#/:films`, with its filters. */
export const filmsHref = (params?: URLSearchParams): string => `#/${FILMS}${params && [...params].length ? `?${params}` : ""}`;

/** A film job's address in the list: the films page with it picked. */
export const filmHref = (id: string, keep: URLSearchParams) => filmsHref(new URLSearchParams([...[...keep].filter(([k]) => k !== "film"), ["film", id]]));

/** A film waiting, checking or filming: its recipe and frames, with Cancel and Run next. */
export function LiveFilm({ job, keep }: { job: FilmJob; keep: URLSearchParams }) {
  const { label, tone, detail } = describeJob(job);
  return (
    <li className="space-y-2 rounded-xl border bg-card/50 p-3">
      <div className="flex items-center gap-2">
        <FilmDot tone={tone} />
        <a href={filmHref(job.id, keep)} className="tc min-w-0 flex-1 truncate text-sm outline-none focus-visible:underline">
          {nameOf(job)} <span className="text-muted-foreground">· {job.producer} · {job.shot}</span>
        </a>
        <span className="legend shrink-0">Film</span>
      </div>
      <Progress job={job} />
      {job.state !== "filming" && (
        <p className="tc text-[10px] text-muted-foreground">
          {label}
          {detail && ` · ${detail}`}
        </p>
      )}
      <JobActions job={job} />
    </li>
  );
}

/** A recorder's performance being played now: the clip it is on, and Cancel. */
export function LiveRecording({ run, cancel, cancelling }: { run: RecordRun; cancel: () => void; cancelling: boolean }) {
  const at = run.clips.findIndex((c) => c.recording);
  const now = at >= 0 ? run.clips[at] : undefined;
  return (
    <li className="space-y-2 rounded-xl border bg-card/50 p-3">
      <div className="flex items-center gap-2">
        <Circle aria-hidden className="size-2.5 shrink-0 animate-pulse fill-destructive text-destructive" />
        <span className="tc min-w-0 flex-1 truncate text-sm">
          {run.name} <span className="text-muted-foreground">· {run.producer}</span>
        </span>
        <span className="legend shrink-0">Recording</span>
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={cancelling || run.cancelling} onClick={cancel}>
          Cancel
        </Button>
      </div>
      <p className="tc text-[10px] text-muted-foreground">
        {run.open ? "Open in the recorder" : "Opening the recorder"}
        {run.clips.length > 0 && ` · ${now ? `clip ${at + 1} of ${run.clips.length}: ${now.title ?? now.name}` : `${run.clips.length} clips`}`}
        {run.moments.length > 0 && ` · ${run.moments.length} moments`}
      </p>
    </li>
  );
}

const OUTCOME: Record<RecordRun["state"], { word: string; tone: Tone }> = {
  recording: { word: "Recording", tone: "run" },
  done: { word: "Kept", tone: "ok" },
  cancelled: { word: "Cancelled", tone: "wait" },
  failed: { word: "Failed", tone: "bad" },
};

/** The producers' last recordings, one row each. */
export function Recordings({ runs }: { runs: RecordRun[] }) {
  if (runs.length === 0) return null;
  return (
    <section aria-label="Recordings" className="space-y-2">
      <h2 className="legend">Recordings</h2>
      <ul className="divide-y rounded-xl border">
        {runs.map((r) => {
          const { word, tone } = OUTCOME[r.state];
          return (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <FilmDot tone={tone} />
              <a href={recipesHref(r.producer, r.name)} className="tc text-sm underline-offset-4 hover:underline">
                {r.name}
              </a>
              <span className="tc text-xs text-muted-foreground">
                {r.producer} · {word.toLowerCase()} · {r.clips.length} {r.clips.length === 1 ? "clip" : "clips"}
                {r.moments.length > 0 && ` · ${r.moments.length} moments`}
              </span>
              <span className="tc ml-auto text-[11px] text-muted-foreground">{relativeTime(r.endedAt ?? r.startedAt)}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The films, one row each, the picked one marked. */
export function FilmsTable({ jobs, selected, keep }: { jobs: FilmJob[]; selected: string | null; keep: URLSearchParams }) {
  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full min-w-[40rem] text-left text-sm">
        <thead className="legend border-b bg-card/50">
          <tr>
            <th className="px-3 py-2 font-normal">Film</th>
            <th className="px-3 py-2 font-normal">Producer</th>
            <th className="px-3 py-2 font-normal">State</th>
            <th className="px-3 py-2 font-normal">Took</th>
            <th className="px-3 py-2 font-normal">Made</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => {
            const { label, tone } = describeJob(job);
            const took = filmSeconds(job);
            return (
              <tr
                key={job.id}
                aria-selected={job.id === selected}
                onClick={() => (window.location.hash = filmHref(job.id, keep))}
                className={rowClass(job.id === selected)}
              >
                <td className="max-w-[22rem] px-3 py-2">
                  <a href={filmHref(job.id, keep)} className="flex min-w-0 items-center gap-2 outline-none focus-visible:underline">
                    <FilmDot tone={tone} />
                    <span className="min-w-0">
                      <span className="tc block truncate">{nameOf(job)}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">{job.shot}</span>
                    </span>
                  </a>
                </td>
                <td className="tc whitespace-nowrap px-3 py-2 text-xs">{job.producer}</td>
                <td className="tc whitespace-nowrap px-3 py-2 text-xs">{label}</td>
                <td className="tc whitespace-nowrap px-3 py-2 text-xs">{took !== null ? `${took} s` : "—"}</td>
                <td className="tc whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">
                  {whenOf(job)}
                  {job.requestedBy && ` · ${job.requestedBy}`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** One film: where it is or how it ended, the shots it landed, why it was refused or failed, and what it was filmed with. */
export function FilmDetail({ job }: { job: FilmJob }) {
  const { label, tone, detail } = describeJob(job);
  const shots = landedShots(job);
  const problems = problemsOf(job);
  const said = job.outcome?.state === "failed" || job.outcome?.state === "refused" ? job.outcome.message : undefined;
  const changed = Object.keys(job.parameters);
  const took = filmSeconds(job);
  return (
    <article className="space-y-4 rounded-xl border bg-card/50 p-4">
      <header className="space-y-1">
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <FilmDot tone={tone} /> {label}
          <span>· {whenOf(job)}</span>
        </p>
        <h2 className="tc flex items-center gap-2 text-lg leading-tight">
          <Clapperboard aria-hidden className="size-4 text-muted-foreground" /> {nameOf(job)}
        </h2>
        <p className="text-sm text-muted-foreground">{job.producer} · {job.shot}</p>
      </header>

      {job.state === "filming" && job.progress?.frames && (
        <p className="tc text-xs">{job.progress.frames.done} / {job.progress.frames.total} frames</p>
      )}
      {(detail || said) && <p className="break-words text-xs leading-snug text-muted-foreground">{[detail, said].filter(Boolean).join(": ")}</p>}
      <ProblemList problems={problems} named />
      {/* Only a verify keeps the picture of where it stopped. */}
      {job.dry && job.outcome?.state === "failed" && job.outcome.screenshot && (
        <a href={failurePictureUrl(job.id)} target="_blank" rel="noreferrer" title="Where it stopped">
          <img src={failurePictureUrl(job.id)} alt="Where the verify stopped" className="w-full rounded border" />
        </a>
      )}

      {shots.length > 0 && (
        <div className="space-y-1">
          <h3 className="legend">Landed</h3>
          <ul className="tc space-y-0.5 text-xs">
            {shots.map((shot) => (
              <li key={shot}>
                <a href={hrefTo(job.producer, shot)} className="text-primary underline-offset-4 hover:underline">
                  {shot}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Fact label="Recipe">
          <a href={recipesHref(job.producer, job.recipe)} className="underline-offset-4 hover:underline">{job.recipe}</a>
        </Fact>
        <Fact label="Took">{took !== null ? `${took} s` : "—"}</Fact>
      </dl>
      <details>
        <summary className="cursor-pointer select-none text-xs text-muted-foreground hover:text-foreground">Details</summary>
        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-3">
          <Fact label="Asked by">{job.requestedBy}</Fact>
          <Fact label="Worker">{job.worker}</Fact>
          <Fact label="Attempts">{job.attempts}</Fact>
          <Fact label="Producer commit">{job.commits.producer ? job.commits.producer.slice(0, 7) : "—"}</Fact>
          <Fact label="HomeStudio">{job.commits.homestudio ? job.commits.homestudio.slice(0, 7) : "—"}</Fact>
          <Fact label="Experiment job">{job.parent ? job.parent.slice(0, 8) : "—"}</Fact>
        </dl>
      </details>

      {job.refusals.length > 0 && (
        <div className="space-y-1">
          <h3 className="legend">Refused</h3>
          <ul className="space-y-0.5 text-[11px] text-muted-foreground">
            {job.refusals.map((r) => (
              <li key={r.at} className="tc">
                {relativeTime(r.at)} · {REFUSAL_WORDS[r.code] ?? r.code}
                {r.message && `: ${r.message}`}
              </li>
            ))}
          </ul>
        </div>
      )}

      <details>
        <summary className="tc cursor-pointer select-none text-xs text-muted-foreground">
          {changed.length === 0 ? "Filmed with its defaults" : `${changed.length} parameters changed: ${changed.slice(0, 6).join(", ")}${changed.length > 6 ? "…" : ""}`}
        </summary>
        {changed.length > 0 && <pre className="tc mt-1 max-h-64 overflow-auto rounded-md bg-muted/50 p-2 text-[10px] leading-snug">{JSON.stringify(job.parameters, null, 2)}</pre>}
      </details>

      <JobActions job={job} />
    </article>
  );
}
