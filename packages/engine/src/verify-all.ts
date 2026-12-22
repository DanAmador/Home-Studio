import { randomUUID } from "node:crypto";
import type { FilmJob, ScheduleActionStatus, VerifyAllRecipe, VerifyAllReport } from "@homestudio/contract/api";
import type { Problem } from "@homestudio/contract";
import { SHOT_SEGMENT } from "./experiments";

/** How many runs are kept in memory, newest last; an older one is read as not found. */
const KEPT_RUNS = 20;

/** The prefix of a verify-all shot's first segment: a shot's name has at most two segments, so the run is part of the first. */
const SHOT_PREFIX = "verify-all-";

interface Row {
  recipe: string;
  /** The dry film's shot name (a label only: a dry film keeps nothing). */
  shot: string;
  /** The job as it was last announced; absent for a refused recipe. */
  job?: FilmJob;
  /** check's problems when it refused the recipe. */
  problems?: Problem[];
}

interface Run {
  id: string;
  producer: string;
  startedAt: string;
  rows: Row[];
}

const lowered = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * Verify-all runs (HomeStudio#220): every recipe of a producer checked on its defaults and a dry film queued for each that passed,
 * read back as one report built from the jobs. Kept in memory (the last few), as a record run is: a run ends with the engine that started it.
 */
export class VerifyAllRuns {
  private readonly runs = new Map<string, Run>();
  /** Each live row by its shot name, so a job announced by the queue lands in its run. */
  private readonly byShot = new Map<string, Row>();

  /** A new run over `recipes`: those `refused` carry check's problems, the rest wait for `attach`. The shots it names are returned in recipe order. */
  start(producer: string, recipes: { recipe: string; problems?: Problem[] }[]): { run: string; startedAt: string; shots: Map<string, string> } {
    const id = randomUUID().slice(0, 8);
    const taken = new Set<string>();
    const shots = new Map<string, string>();
    const rows = recipes.map(({ recipe, problems }): Row => {
      // A recipe's name may not fit a shot segment (an underscore, a capital): slugged, and numbered when two slug alike.
      let slug = lowered(recipe) || "recipe";
      for (let n = 2; taken.has(slug); n++) slug = `${lowered(recipe) || "recipe"}-${n}`;
      taken.add(slug);
      const shot = `${SHOT_PREFIX}${id}/${slug}`;
      if (!SHOT_SEGMENT.test(`${SHOT_PREFIX}${id}`) || !SHOT_SEGMENT.test(slug)) throw new Error(`"${shot}" can't be a shot name.`);
      shots.set(recipe, shot);
      return { recipe, shot, ...(problems ? { problems } : {}) };
    });
    const run: Run = { id, producer, startedAt: new Date().toISOString(), rows };
    this.runs.set(id, run);
    for (const row of rows) if (!row.problems) this.byShot.set(row.shot, row);
    for (const old of [...this.runs.keys()].slice(0, Math.max(0, this.runs.size - KEPT_RUNS))) this.forget(old);
    return { run: id, startedAt: run.startedAt, shots };
  }

  /** A job the queue announced: kept on its row when it is one of a run's. */
  observe(job: FilmJob): void {
    if (!job.dry) return;
    const row = this.byShot.get(job.shot);
    if (row) row.job = job;
  }

  /** The run's report, or null when there is no such run of this producer. */
  report(producer: string, id: string): VerifyAllReport | null {
    const run = this.runs.get(id);
    if (!run || run.producer !== producer) return null;
    const recipes = run.rows.map(recipeOf);
    const counts = { verified: 0, failed: 0, refused: 0, running: 0, queued: 0 };
    for (const r of recipes) counts[r.state]++;
    return { run: run.id, producer, startedAt: run.startedAt, state: counts.running + counts.queued > 0 ? "running" : "done", counts, recipes };
  }

  private forget(id: string): void {
    for (const row of this.runs.get(id)?.rows ?? []) this.byShot.delete(row.shot);
    this.runs.delete(id);
  }
}

/** One row as the report says it, built from its job's `outcome`, `statuses` and `problems`. */
function recipeOf(row: Row): VerifyAllRecipe {
  const { recipe, job } = row;
  if (row.problems) return { recipe, state: "refused", problems: row.problems };
  // Queued but not yet announced back (the enqueue's own answer lands first, so this is only a row whose job was never seen).
  if (!job) return { recipe, state: "queued" };
  const base = { recipe, job: job.id };
  if (job.state === "queued") return { ...base, state: "queued" };
  if (job.state === "checking" || job.state === "filming") return { ...base, state: "running" };
  const outcome = job.outcome;
  if (job.state === "done" && outcome?.state === "verified") {
    return { ...base, state: "verified", frames: outcome.reached.reduce((n, r) => n + r.frames, 0), beats: outcome.reached.reduce((n, r) => n + r.beats.length, 0) };
  }
  // A job that threw or was refused by check holds its problems; a verify that failed in the producer holds them in its outcome.
  const problems = job.problems.length > 0 ? job.problems : outcome?.state === "failed" ? outcome.problems : [];
  const why =
    problems.map((p) => p.message).join(" ") ||
    (outcome && "message" in outcome && outcome.message) ||
    (job.state === "cancelled" ? "Cancelled before it ended." : `The verify ended ${job.state}.`);
  // The action the film itself saw throw (a stage's or a setup's too); else the first the statuses say failed.
  const at = outcome?.state === "failed" ? outcome.failedAt : undefined;
  if (at) {
    const { section, clip = null, index, do: verb, who, residue } = at;
    return { ...base, state: "failed", firstFailure: { section, clip, index, do: verb, who, why, ...(residue ? { residue } : {}) } };
  }
  let first: { clip: string | null; action: ScheduleActionStatus } | undefined;
  for (const schedule of job.statuses ?? []) {
    const action = schedule.actions.find((a) => a.status === "failed");
    if (action) {
      first = { clip: schedule.clip ?? schedule.parameter, action };
      break;
    }
  }
  return first
    ? { ...base, state: "failed", firstFailure: { section: "clip", clip: first.clip, index: first.action.index, do: first.action.do, who: first.action.who, why } }
    : { ...base, state: "failed", message: why };
}
