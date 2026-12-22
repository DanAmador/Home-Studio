import { useCallback, useEffect, useReducer, useState } from "react";
import type { CheckResponse, Parameters } from "@homestudio/contract";
import { ApiError, api, explain } from "@/lib/api";

/** How long editing pauses before check is asked: a drag is many edits and one check. */
const CHECK_AFTER_MS = 450;

export interface CheckState {
  /** `waiting` is the pause before asking; `checking` the request in flight. The last answer stays shown until the next lands. */
  status: "idle" | "waiting" | "checking" | "done" | "error";
  /** The values on the page, as JSON: what check is being asked about. */
  want: string;
  /** The values the last answer (or failure) is for, as JSON. */
  key: string | null;
  result: CheckResponse | null;
  /** Why check couldn't be asked. `busy`: the Editor refused for now (a 503, say while it films), and it is asked again by itself. */
  error: { title: string; detail: string; busy: boolean } | null;
  /** Failures in a row for these values, for the backoff. */
  attempt: number;
  /** When a busy check is asked again, in ms from its failure. */
  retryIn: number | null;
  /** How long the last answer took, in ms. */
  took: number | null;
}

export type CheckEvent =
  | { type: "edit"; key: string }
  | { type: "ask"; key: string }
  | { type: "answer"; key: string; result: CheckResponse; took: number }
  | { type: "fail"; key: string; error: { title: string; detail: string }; busy: boolean };

export const initialCheck: CheckState = { status: "idle", want: "", key: null, result: null, error: null, attempt: 0, retryIn: null, took: null };

/** Asking again after "busy": 2 s, then 4, 8, 16, and every 30 s from then on. */
export const retryDelay = (attempt: number): number => Math.min(30_000, 2_000 * 2 ** Math.max(0, attempt - 1));

/**
 * What check's answers do to the page's state. An answer or failure for values the page no longer
 * has (an edit came while it was in flight) changes nothing: the page waits for the check of its own.
 */
export function reduceCheck(state: CheckState, event: CheckEvent): CheckState {
  switch (event.type) {
    case "edit":
      return event.key === state.want && state.status !== "idle" ? state : { ...state, want: event.key, status: "waiting", attempt: 0, retryIn: null };
    case "ask":
      return event.key === state.want ? { ...state, status: "checking" } : state;
    case "answer":
      if (event.key !== state.want) return state;
      return { ...state, status: "done", key: event.key, result: event.result, error: null, attempt: 0, retryIn: null, took: event.took };
    case "fail": {
      if (event.key !== state.want) return state;
      const attempt = state.attempt + 1;
      return { ...state, status: "error", key: event.key, error: { ...event.error, busy: event.busy }, attempt, retryIn: event.busy ? retryDelay(attempt) : null, took: null };
    }
  }
}

export interface Verdict {
  /** The last answer, if it is for exactly these values. */
  current: CheckResponse | null;
  canFilm: boolean;
  /** Why Film is off, or what a passed check means. */
  why: string;
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** Film turns on only after a check passed for exactly the values on the page, as the recipe form always had it. */
export function verdict(check: CheckState, key: string): Verdict {
  const current = check.result && check.key === key ? check.result : null;
  if (check.want !== key || check.status === "waiting" || check.status === "checking") return { current, canFilm: false, why: "Checking these values…" };
  if (check.status === "error" && check.key === key) {
    if (check.error?.busy) return { current: null, canFilm: false, why: `${check.error.title}. Check is asked again by itself.` };
    return { current: null, canFilm: false, why: `Check couldn't be asked. ${check.error?.title ?? ""}.` };
  }
  if (!current) return { current: null, canFilm: false, why: "Film turns on after a check passes for exactly these values." };
  if (!current.ok) return { current, canFilm: false, why: `Check found ${plural(current.problems.length, "problem")}. Fix ${current.problems.length === 1 ? "it" : "them"} to film.` };
  return { current, canFilm: true, why: "Check passed for these values." };
}

/**
 * Asks the producer's check (`POST /api/check`) about the values on the page each time editing
 * pauses, with only the parameters that differ from the defaults. A check for values since changed
 * is aborted; a busy Editor is asked again with a growing wait. `again` asks once more now.
 */
export function useLiveCheck(producer: string, recipe: string, parameters: Parameters): { check: CheckState; key: string; again: () => void } {
  const key = JSON.stringify(parameters);
  const [nonce, setNonce] = useState(0);
  const [check, dispatch] = useReducer(reduceCheck, initialCheck);

  useEffect(() => {
    dispatch({ type: "edit", key });
    const controller = new AbortController();
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> = setTimeout(ask, CHECK_AFTER_MS);
    async function ask() {
      dispatch({ type: "ask", key });
      const started = performance.now();
      try {
        const result = await api.check(producer, recipe, JSON.parse(key) as Parameters, controller.signal);
        dispatch({ type: "answer", key, result, took: Math.round(performance.now() - started) });
      } catch (error) {
        if (controller.signal.aborted) return;
        const busy = error instanceof ApiError && error.status === 503;
        dispatch({ type: "fail", key, error: explain(error), busy });
        if (busy) timer = setTimeout(ask, retryDelay(++attempt));
      }
    }
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [producer, recipe, key, nonce]);

  const again = useCallback(() => setNonce((n) => n + 1), []);
  return { check, key, again };
}
