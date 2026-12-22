import { parseArgs as parseFlags } from "node:util";
import type { WorkflowRunBrief, WorkflowRunState } from "@homestudio/contract/api";
import { isEntry } from "../is-entry";

/**
 * Workflow runs from a shell, for an agent that has one (ticket 467): the engine's HTTP API in a few short commands whose
 * answers are lines, not JSON. `runs watch` prints one line per change and leaves when the run ends or parks, so a whole run
 * costs the agent a handful of lines where polling `run_status` costs a screen each time.
 *
 * Exit codes: 0 done (or the answer printed), 1 failed, cancelled or refused, 2 bad arguments, 3 parked (waiting on the owner).
 */

export const USAGE = `usage: homestudio <command>
  runs watch <run>                      one line per change until the run ends or parks
  runs list [--state s] [--workflow w]  one line per run
  run plan <workflow> [run options]     what a run would do, in a few lines
  run start <workflow> [run options]    starts a run and prints its id
  run again <run> --item <id> | --step <id>
  step show <run> <item> [--full]       one item: state, error, jobs (--full: inputs and outputs too, cut at 8000 characters)
run options: --input '<json>' --overrides '<json>' --preset <id> --from <step> --project <name>
The engine is at http://127.0.0.1:4710, or HOMESTUDIO_URL, or HOMESTUDIO_PORT.`;

export class UsageError extends Error {
  constructor(problem: string) {
    super(`${problem}\n${USAGE}`);
    this.name = "UsageError";
  }
}

/** A refusal or failure the engine answered, said as it said it. */
export class EngineError extends Error {}

const ENDED: readonly WorkflowRunState[] = ["done", "failed", "cancelled"];
const FULL_LIMIT = 8000;

export function baseUrl(env: Record<string, string | undefined> = process.env): string {
  if (env.HOMESTUDIO_URL) return env.HOMESTUDIO_URL.replace(/\/+$/, "");
  return `http://127.0.0.1:${env.HOMESTUDIO_PORT ?? 4710}`;
}

export interface Io {
  fetch: typeof fetch;
  base: string;
  out: (line: string) => void;
  /** A hold between watch rounds that got no answer from the engine; tests make it instant. */
  sleep: (ms: number) => Promise<void>;
}

async function call(io: Io, method: "GET" | "POST", url: string, body?: unknown): Promise<any> {
  let res: Response;
  try {
    res = await io.fetch(io.base + url, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  } catch (error) {
    throw new EngineError(`HomeStudio's engine isn't answering at ${io.base} (${(error as Error).message}). Start it with \`pnpm dev\`, or set HOMESTUDIO_URL.`);
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON: said as it is below.
  }
  if (!res.ok) {
    const e = json as { message?: string; problems?: unknown } | null;
    throw new EngineError(`${res.status} ${e?.message ?? text.slice(0, 300)}${e?.problems ? ` (${JSON.stringify(e.problems).slice(0, 300)})` : ""}`);
  }
  return json;
}

const counts = (c: WorkflowRunBrief["counts"]) =>
  Object.entries(c)
    .map(([state, n]) => `${n} ${state}`)
    .join(", ") || "no items";
const short = (text: string | undefined, n = 200) => (text && text.length > n ? `${text.slice(0, n)}…` : (text ?? ""));
const progressText = (p?: { percent?: number; phase?: string }) => (p ? ` ${[p.percent !== undefined ? `${Math.round(p.percent)}%` : "", p.phase ?? ""].filter(Boolean).join(" ")}` : "");

/** The line a run's state earns when it is first seen or when it ends. */
export function headline(b: WorkflowRunBrief): string {
  return `run ${b.id} ${b.workflow}: ${b.state} (${counts(b.counts)}; claude ${b.claude.used}/${b.claude.cap})`;
}

/**
 * Watches a run: a line for the run as it is, then one per item that changes, until the run ends or parks. The engine holds
 * each answer up to 30 seconds until something changes, so this is one request per change, not a poll. Returns the exit code.
 */
export async function watchRun(io: Io, run: string): Promise<number> {
  const id = encodeURIComponent(run);
  let b: WorkflowRunBrief = await call(io, "GET", `/api/workflow-runs/${id}?brief=true`);
  io.out(headline(b));
  const said = new Map<string, string>();
  const say = (item: string, text: string) => {
    if (said.get(item) === text) return;
    said.set(item, text);
    io.out(`${item} ${text}`);
  };
  const report = (r: WorkflowRunBrief) => {
    for (const f of r.failed) say(f.id, `failed${f.error ? `: ${short(f.error)}` : ""}`);
    for (const p of r.parked) say(p.id, `parked${p.why ? `: ${p.why}` : ""}`);
    for (const c of r.changed ?? []) if (!["failed", "parked", "running", "queued"].includes(c.state)) say(c.id, c.state);
    for (const x of r.running) say(x.id, `running${progressText(x.progress && { ...x.progress, percent: x.progress.percent === undefined ? undefined : Math.floor(x.progress.percent / 10) * 10 })}`);
  };
  report(b);
  // `changed` lists what started or ended after `since`, so the first round asks from the first answer's own clock.
  while (!ENDED.includes(b.state) && b.state !== "parked") {
    try {
      b = await call(io, "GET", `/api/workflow-runs/${id}?brief=true&wait_seconds=30&since=${encodeURIComponent(b.at)}`);
    } catch (error) {
      if (error instanceof EngineError && /^404/.test(error.message)) throw error;
      io.out(`(engine not answering; trying again)`);
      await io.sleep(2000);
      continue;
    }
    report(b);
  }
  io.out(`${b.state === "parked" ? "parked, waiting on the owner" : `ended ${b.state}`}: ${headline(b)}`);
  return b.state === "done" ? 0 : b.state === "parked" ? 3 : 1;
}

export interface RunOptions {
  input?: unknown;
  overrides?: unknown;
  preset?: string;
  startFrom?: string;
  project?: string;
}

export type Command =
  | { cmd: "watch"; run: string }
  | { cmd: "list"; state?: string; workflow?: string }
  | { cmd: "plan" | "start"; workflow: string; options: RunOptions }
  | { cmd: "again"; run: string; item?: string; step?: string }
  | { cmd: "step"; run: string; item: string; full: boolean };

const json = (name: string, text: string | undefined): unknown => {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new UsageError(`--${name} is not valid JSON: ${(error as Error).message}`);
  }
};

export function parseArgs(argv: string[]): Command {
  let parsed;
  try {
    parsed = parseFlags({
      args: argv,
      allowPositionals: true,
      options: {
        input: { type: "string" },
        overrides: { type: "string" },
        preset: { type: "string" },
        from: { type: "string" },
        project: { type: "string" },
        item: { type: "string" },
        step: { type: "string" },
        state: { type: "string" },
        workflow: { type: "string" },
        full: { type: "boolean" },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const { values: v, positionals: p } = parsed;
  const [group, verb, ...rest] = p;
  const need = (n: number, what: string) => {
    if (rest.length !== n) throw new UsageError(`${group} ${verb} takes ${what}.`);
  };
  if (group === "runs" && verb === "watch") return need(1, "a run id"), { cmd: "watch", run: rest[0]! };
  if (group === "runs" && verb === "list") return need(0, "no arguments"), { cmd: "list", state: v.state, workflow: v.workflow };
  if (group === "run" && (verb === "plan" || verb === "start")) {
    need(1, "a workflow id");
    const options: RunOptions = {};
    if (v.input !== undefined) options.input = json("input", v.input);
    if (v.overrides !== undefined) options.overrides = json("overrides", v.overrides);
    if (v.preset) options.preset = v.preset;
    if (v.from) options.startFrom = v.from;
    if (v.project !== undefined) options.project = v.project;
    return { cmd: verb, workflow: rest[0]!, options };
  }
  if (group === "run" && verb === "again") {
    need(1, "a run id");
    if (!v.item === !v.step) throw new UsageError("run again needs --item <id> or --step <id>, not both.");
    return { cmd: "again", run: rest[0]!, ...(v.item ? { item: v.item } : { step: v.step! }) };
  }
  if (group === "step" && verb === "show") return need(2, "a run id and an item id"), { cmd: "step", run: rest[0]!, item: rest[1]!, full: v.full === true };
  throw new UsageError(p.length ? `Unknown command "${p.join(" ")}".` : "No command given.");
}

/** Runs one command and returns the exit code. */
export async function runCommand(io: Io, c: Command): Promise<number> {
  switch (c.cmd) {
    case "watch":
      return watchRun(io, c.run);
    case "list": {
      const q = new URLSearchParams({ ...(c.state ? { state: c.state } : {}), ...(c.workflow ? { workflow: c.workflow } : {}) }).toString();
      const runs: { id: string; workflow: string; state: string; counts: WorkflowRunBrief["counts"]; parked: number }[] = await call(io, "GET", `/api/workflow-runs${q ? `?${q}` : ""}`);
      for (const r of runs.slice(0, 20)) io.out(`${r.id} ${r.workflow} ${r.state} (${counts(r.counts)})${r.parked ? ` ${r.parked} waiting` : ""}`);
      if (runs.length > 20) io.out(`… ${runs.length - 20} more; narrow with --state or --workflow`);
      if (!runs.length) io.out("no runs");
      return 0;
    }
    case "plan": {
      const plan = await call(io, "POST", `/api/workflows/${encodeURIComponent(c.workflow)}/plan`, c.options);
      io.out(short(JSON.stringify(plan), 2000));
      return 0;
    }
    case "start": {
      const run = await call(io, "POST", `/api/workflows/${encodeURIComponent(c.workflow)}/run`, c.options);
      io.out(`started run ${run.id} (${run.workflow}); watch it with: runs watch ${run.id}`);
      return 0;
    }
    case "again": {
      const run = await call(io, "POST", `/api/workflow-runs/${encodeURIComponent(c.run)}/retry`, c.item ? { item: c.item } : { step: c.step });
      io.out(`running again in run ${run.id ?? c.run}; watch it with: runs watch ${run.id ?? c.run}`);
      return 0;
    }
    case "step": {
      const item = await call(io, "GET", `/api/workflow-runs/${encodeURIComponent(c.run)}?brief=true&item=${encodeURIComponent(c.item)}${c.full ? "&detail=full" : ""}`);
      const text = JSON.stringify(item, null, 1);
      io.out(c.full && text.length > FULL_LIMIT ? `${text.slice(0, FULL_LIMIT)}\n… cut at ${FULL_LIMIT} of ${text.length} characters` : text);
      return 0;
    }
  }
}

export async function main(argv: string[], io: Io): Promise<number> {
  try {
    if (argv[0] === "help" || argv[0] === "--help") return io.out(USAGE), 0;
    return await runCommand(io, parseArgs(argv));
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      return 2;
    }
    console.error(error instanceof EngineError ? error.message : `${(error as Error).name}: ${(error as Error).message}`);
    return 1;
  }
}

if (isEntry(import.meta.url)) process.exitCode = await main(process.argv.slice(2), { fetch, base: baseUrl(), out: (l) => console.log(l), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
