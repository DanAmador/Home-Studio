import { useEffect, useState } from "react";
import type { FilmJob, ShotSummary } from "@homestudio/contract/api";
import { api, ApiError } from "@/lib/api";
import { describeJob, problemsOf } from "@/lib/films";
import type { CaseGridModel, GridCase } from "./model";

/**
 * Ticking a grid's cells and filming the ticked ones that have no current take, through the film queue as it is.
 * The ticks live in the page's address (`ticks=<experiment>/<case>,…`), so a reload or a shared link keeps them.
 */

/** A tick names its case by its shot's folder: `<experiment>/<case>`. */
export const tickKey = (experiment: string, name: string): string => `${experiment}/${name}`;

const TICKS = "ticks";
const queryOf = (hash: string) => new URLSearchParams(hash.split("?").slice(1).join("?"));

/** The ticks an address holds. */
export function ticksOf(hash: string): Set<string> {
  return new Set((queryOf(hash).get(TICKS) ?? "").split(",").filter(Boolean));
}

/**
 * The address with these ticks in it, in the order they were ticked (the order Make short plays them), and nothing else of
 * it changed; no `ticks` at all when there are none.
 */
export function hashWithTicks(hash: string, ticks: Iterable<string>): string {
  const [path = "#/"] = hash.split("?");
  const query = queryOf(hash);
  const list = [...ticks];
  if (list.length) query.set(TICKS, list.join(","));
  else query.delete(TICKS);
  const q = query.toString().replace(/%2F/g, "/").replace(/%2C/g, ",");
  return q ? `${path}?${q}` : path;
}

/** The page's ticks, read from its address and written back to it without a new history entry. */
export function useAddressTicks(): [Set<string>, (next: Set<string>) => void] {
  const [ticks, setTicks] = useState(() => ticksOf(window.location.hash));
  useEffect(() => {
    const on = () => setTicks(ticksOf(window.location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const set = (next: Set<string>) => {
    setTicks(next);
    window.history.replaceState(window.history.state, "", hashWithTicks(window.location.hash, next));
  };
  return [ticks, set];
}

/** A case's take is current when it has one and nothing it was filmed from has changed since (the experiment's rule for filming again). */
export const isCurrent = (shot: ShotSummary | null): boolean => shot !== null && !shot.health.some((h) => h.code === "outdated");

/** Whether a job films this case: its own folder, or a later film of it beside the first (`<case>-2`). */
export function filmsCase(job: FilmJob, producer: string, experiment: string, name: string): boolean {
  if (job.producer !== producer || job.dry) return false;
  const key = tickKey(experiment, name);
  return job.shot === key || (job.shot.startsWith(`${key}-`) && /^\d+$/.test(job.shot.slice(key.length + 1)));
}

/** The newest job queued for a case, if any. */
export function jobOfCase(jobs: readonly FilmJob[], producer: string, experiment: string, name: string): FilmJob | undefined {
  let newest: FilmJob | undefined;
  for (const j of jobs) if (filmsCase(j, producer, experiment, name) && (!newest || j.enqueuedAt > newest.enqueuedAt)) newest = j;
  return newest;
}

export type CellPhase = "waiting" | "filming" | "done" | "failed";

/** A cell's film as it goes: waiting its turn, filming, done, or failed with why. */
export interface CellState {
  phase: CellPhase;
  label: string;
  /** Why it failed, in words, for the cell's hover. */
  why?: string;
  job: FilmJob;
}

const PHASE: Record<FilmJob["state"], CellPhase> = { queued: "waiting", checking: "waiting", filming: "filming", done: "done", refused: "failed", failed: "failed", cancelled: "failed" };

export function cellState(job: FilmJob | undefined): CellState | null {
  if (!job) return null;
  const phase = PHASE[job.state];
  const label = phase === "waiting" ? "Waiting" : phase === "filming" ? "Filming" : phase === "done" ? "Done" : describeJob(job).label;
  if (phase !== "failed") return { phase, label, job };
  const said = [...problemsOf(job).map((p) => p.message), job.outcome && "message" in job.outcome ? (job.outcome as { message?: string | null }).message : null, describeJob(job).detail].filter((s): s is string => !!s);
  return { phase, label, why: said[0] ?? "The film ended without a shot.", job };
}

const LIVE = new Set<CellPhase>(["waiting", "filming"]);

/** The ticked cases Film queues: not those with a current take, nor those a film in the queue is making now. */
export function toFilm(model: CaseGridModel, ticks: ReadonlySet<string>, jobs: readonly FilmJob[], producer: string): { film: GridCase[]; current: GridCase[] } {
  const ticked = model.cases.filter((c) => ticks.has(tickKey(model.experiment, c.name)));
  const current = ticked.filter((c) => isCurrent(c.shot));
  const film = ticked.filter((c) => !isCurrent(c.shot) && !LIVE.has(cellState(jobOfCase(jobs, producer, model.experiment, c.name))?.phase ?? "done"));
  return { film, current };
}

/** How many later films of one case Film tries names for before it gives up. */
const MAX_AGAIN = 50;

/**
 * Queues one case's film through the films route into `<experiment>/<case>`, or beside a take it already has
 * (`<case>-2`, …): a name the engine says is taken (409) is tried with the next number, as the experiment's own queue does.
 */
export async function filmCase(producer: string, recipe: string, experiment: string, c: GridCase): Promise<FilmJob> {
  const key = tickKey(experiment, c.name);
  for (let n = 1; ; n++) {
    try {
      return await api.film({ producer, recipe, parameters: c.parameters, shot: n === 1 ? key : `${key}-${n}` });
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409) || n >= MAX_AGAIN) throw error;
    }
  }
}
