import path from "node:path";
import { parseArgs as parseFlags } from "node:util";
import type { FilmProgress } from "@homestudio/contract";
import { ConfigError, loadConfig, ProducerUnavailable } from "@homestudio/engine";
import { builtInAdapters } from "./adapters";
import { isEntry } from "./is-entry";

/**
 * HomeStudio by hand: the producer contract's five operations from a shell, for trying a producer
 * without the UI and for the integration checks against the live Editor.
 *
 * The answer is pretty JSON on stdout and film progress is one line per change on stderr.
 * Exit 0 for an answer, 1 for an error or for a film that did not come out (failed or refused: its answer is
 * still printed, so a script can read why), 2 for bad arguments.
 */

/** The operations, in the order the usage lists them: the one place their names are written. */
const OPS = ["describe", "catalog", "check", "film", "status"] as const;
type Op = (typeof OPS)[number];
const isOp = (op: string): op is Op => (OPS as readonly string[]).includes(op);

/** An operation that takes a recipe; every other one takes only a producer. */
type RecipeOp = Extract<Op, "check" | "film">;

export type Command =
  | { op: Exclude<Op, RecipeOp>; producer: string | null }
  | { op: "check"; producer: string | null; recipe: string; parameters: Record<string, unknown> }
  | { op: "film"; producer: string | null; recipe: string; parameters: Record<string, unknown>; folder: string };

export const USAGE = `usage: hs <${OPS.join("|")}> [--producer <id>] [--recipe <name>] [--params '<json object>'] [--folder <absolute path>]`;

/** The arguments were wrong; the message says how, then shows the usage. */
export class UsageError extends Error {
  constructor(problem: string) {
    super(`${problem}\n${USAGE}`);
    this.name = "UsageError";
  }
}

export function parseArgs(argv: string[]): Command {
  let parsed;
  try {
    parsed = parseFlags({
      args: argv,
      allowPositionals: true,
      options: {
        producer: { type: "string" },
        recipe: { type: "string" },
        params: { type: "string" },
        folder: { type: "string" },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const { values, positionals } = parsed;
  const [op, ...extra] = positionals;
  if (op === undefined) throw new UsageError("No operation given.");
  if (extra.length > 0) throw new UsageError(`One operation at a time, got ${positionals.join(", ")}.`);
  if (!isOp(op)) throw new UsageError(`Unknown operation "${op}".`);

  const producer = values.producer ?? null;
  if (op !== "check" && op !== "film") return { op, producer };

  // `--recipe=` or `--recipe ""` names no recipe either.
  if (!values.recipe) throw new UsageError(`${op} needs --recipe.`);
  const parameters = parseParameters(values.params);
  if (op === "check") return { op, producer, recipe: values.recipe, parameters };

  if (values.folder === undefined) throw new UsageError("film needs --folder.");
  if (!path.isAbsolute(values.folder)) throw new UsageError(`--folder must be an absolute path, got "${values.folder}".`);
  return { op: "film", producer, recipe: values.recipe, parameters, folder: values.folder };
}

function parseParameters(text: string | undefined): Record<string, unknown> {
  if (text === undefined) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`--params is not valid JSON: ${(error as Error).message}`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new UsageError("--params must be a JSON object.");
  return value as Record<string, unknown>;
}

/** `filming 120/300 frames`, or just the phase until the total is known (the Editor reports 0 of 0 before that). */
export function progressLine({ phase, frames }: FilmProgress): string {
  return frames && frames.total > 0 ? `${phase} ${frames.done}/${frames.total} frames` : phase;
}

/** The exit code an answer earns: a film that failed or was refused is a failure to a script, though its answer is printed all the same. */
export function exitCodeOf(op: Op, answer: unknown): number {
  if (op !== "film") return 0;
  const state = (answer as { state?: unknown } | null)?.state;
  return state === "failed" || state === "refused" ? 1 : 0;
}

/** Runs one command and returns the process's exit code. */
async function main(argv: string[]): Promise<number> {
  try {
    const command = parseArgs(argv);
    const config = await loadConfig();
    const entry = command.producer === null ? config.producers[0] : config.producers.find((p) => p.id === command.producer);
    if (!entry) {
      const ids = config.producers.map((p) => p.id).join(", ");
      throw new UsageError(`No producer "${command.producer}" in the config; it has: ${ids}.`);
    }
    const adapters = await builtInAdapters();
    const adapter = Object.hasOwn(adapters, entry.adapter) ? adapters[entry.adapter] : undefined;
    if (!adapter) throw new UsageError(`Producer "${entry.id}" names the adapter "${entry.adapter}", which hs doesn't have.`);
    const producer = adapter.create(entry);

    let answer: unknown;
    switch (command.op) {
      case "describe":
        answer = await producer.describe();
        break;
      case "catalog":
        answer = await producer.catalog();
        break;
      case "status":
        answer = await producer.status();
        break;
      case "check":
        answer = await producer.check({ recipe: command.recipe, parameters: command.parameters });
        break;
      case "film": {
        // The Editor's progress repeats on every poll; only a change is worth a line.
        let last = "";
        answer = await producer.film({ recipe: command.recipe, parameters: command.parameters, folder: command.folder }, (progress) => {
          const line = progressLine(progress);
          if (line !== last) console.error(line);
          last = line;
        });
        break;
      }
      default: {
        const unhandled: never = command;
        throw new Error(`hs has no case for ${JSON.stringify(unhandled)}.`);
      }
    }
    console.log(JSON.stringify(answer, null, 2));
    return exitCodeOf(command.op, answer);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      return 2;
    }
    if (error instanceof ConfigError) console.error(error.message);
    else if (error instanceof ProducerUnavailable) console.error(`${error.name} (${error.refusal}): ${error.message}`);
    else if (error instanceof Error) console.error(`${error.name}: ${error.message}`);
    else console.error(error);
    return 1;
  }
}

// Only when run as `hs`, so the test can import `parseArgs` without side effects.
if (isEntry(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
