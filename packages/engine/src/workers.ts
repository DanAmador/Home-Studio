import type { FilmJob, Hold, PrepJob, ProducerStatus, RenderJob, Worker } from "@homestudio/contract/api";
import { workerOf } from "./films";

/** What a producer's live Editor is doing, in order: the job it runs, then a hold, then its producer's last status. */
export function workerFor(producer: string, job: FilmJob | null, hold: Hold | null, status: ProducerStatus | null): Worker {
  const base = { id: workerOf(producer), kind: "live-editor" as const, producer, hold, job: job && { id: job.id, shot: job.shot, recipe: job.recipe } };
  if (job && (job.state === "checking" || job.state === "filming")) return { ...base, state: job.state, detail: null };
  if (hold) return { ...base, state: hold.reason === "halted" ? "halted" : "held", detail: hold.detail };
  if (!status) return { ...base, state: "unknown", detail: null };
  if (status.state === "ready") return { ...base, state: "free", detail: null };
  if (status.state === "offline") return { ...base, state: "unreachable", detail: status.detail };
  return { ...base, state: "busy", detail: status.detail };
}

/** The worker that renders compositions, one at a time. */
export const RENDERER = "renderer";

/** What the renderer is doing: the render it runs, or nothing. */
export function rendererWorker(job: RenderJob | null): Worker {
  const running = job?.state === "rendering" ? job : null;
  return {
    id: RENDERER,
    kind: "renderer",
    producer: null,
    hold: null,
    job: running && { id: running.id, composition: running.composition },
    state: running ? "rendering" : "free",
    detail: running?.progress ? `${running.progress.percent}% ${running.progress.phase}` : null,
  };
}

/** The worker that preps recordings, one at a time. */
export const ANALYSER = "analyser";

/** What the analyser is doing: the prep it runs and the step it is on, or the render or film a heavy step waits for, or nothing. */
export function analyserWorker(job: PrepJob | null, waitingOn: string | null): Worker {
  const running = job?.state === "running" ? job : null;
  const step = running?.steps.find((s) => s.state === "running" || s.state === "waiting") ?? null;
  const percent = step?.progress?.fraction != null ? ` ${Math.round(step.progress.fraction * 100)}%` : "";
  return {
    id: ANALYSER,
    kind: "analyser",
    producer: null,
    hold: null,
    job: running && { id: running.id, recording: running.recording, step: step?.id ?? null },
    state: running ? (waitingOn ? "yielding" : "analysing") : "free",
    detail: running ? (waitingOn ?? (step ? `${step.id}${percent} · ${running.recording}` : running.recording)) : null,
  };
}
