import type { ProducerSummary, Worker } from "@homestudio/contract/api";
import { ApiError, explain, unreachable } from "./api";

export type WorkerTone = "ok" | "run" | "wait" | "bad" | "off";

/** A busy worker's detail says what it is doing ("Compiling."); short ones make a better label than "Busy". */
const SHORT_DETAIL = 28;

/** A worker's state in a word or two, and the tally light that goes with it. */
export function describeWorker(worker: Worker): { label: string; tone: WorkerTone } {
  switch (worker.state) {
    case "free":
      return { label: "Free", tone: "ok" };
    case "checking":
      return { label: "Checking", tone: "run" };
    case "filming":
      return { label: "Filming", tone: "run" };
    case "rendering":
      return { label: "Rendering", tone: "run" };
    case "analysing":
      return { label: "Getting ready", tone: "run" };
    case "yielding":
      return { label: "Waiting", tone: "wait" };
    case "held":
      return { label: "On hold", tone: "wait" };
    case "halted":
      return { label: "Halted", tone: "bad" };
    case "busy": {
      const detail = worker.detail?.replace(/\.$/, "");
      return { label: detail && detail.length <= SHORT_DETAIL ? detail : "Busy", tone: "wait" };
    }
    case "unreachable":
      return { label: "Unreachable", tone: "off" };
    case "unknown":
      return { label: "Not asked yet", tone: "off" };
  }
}

/** The workers an open producer's pages show: its own and the renderer; on the producers home (`null`), every one. */
export function workersFor<W extends Pick<Worker, "producer">>(workers: W[], producer: string | null): W[] {
  return producer === null ? workers : workers.filter((w) => w.producer === null || w.producer === producer);
}

const HOLD = "Nothing new films while it's on, and waiting films spend no attempts.";

/**
 * How the studio speaks of what films for a producer: its name on the chip ("live Editor"), the
 * word for it in a sentence ("the Editor"), and when to hold it. A producer it can't find has a
 * plain "worker", as the engine says for an adapter that names none.
 */
export function workerWords(producer: Pick<ProducerSummary, "worker" | "adapter"> | undefined) {
  const name = producer?.worker ?? "worker";
  const noun = name.replace(/^live /, "");
  const where = producer?.adapter === "unity" ? "work in Unity" : "work on the project yourself";
  return { name, noun, Noun: noun.charAt(0).toUpperCase() + noun.slice(1), holdHint: `${HOLD} Switch it on while you ${where}.` };
}

/**
 * Why a producer's recipes aren't listed, in a sentence. A busy or filming worker is a wait, not a
 * question (the header already says it's busy); asking whether it's open is for one that didn't answer.
 */
export function noRecipes(error: unknown, producer: Pick<ProducerSummary, "worker" | "adapter"> | undefined): string {
  const { noun } = workerWords(producer);
  if (unreachable(error)) {
    const { title, detail } = explain(error);
    return `${title}. ${detail}`;
  }
  if (error instanceof ApiError && error.status === 503 && (error.code === "filming" || error.code === "busy")) {
    return error.code === "filming"
      ? `The ${noun} is filming, so it can't describe its recipes; they come back when the film ends.`
      : `The ${noun} is busy, so it can't describe its recipes; they come back when it's free.`;
  }
  const said = error instanceof Error ? ` ${error.message.replace(/\.?$/, ".")}` : "";
  return `The producer didn't describe its recipes:${said} Is its ${noun} open?`;
}
