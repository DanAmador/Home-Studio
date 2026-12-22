import type { ShotResult, ShotResultStatus } from "./generated";

export const SHOT_RESULT_STATUSES = ["worked", "nothing", "broke"] as const satisfies readonly ShotResultStatus[];

const VALID_STATUS = new Set<string>(SHOT_RESULT_STATUSES);

export interface ParsedShotResult {
  result: ShotResult | null;
  problem: string | null;
}

/**
 * Parses a producer-written `result` field from a shot manifest.
 * Accepts `{ status: "worked" | "nothing" | "broke", note?: string }` (or a bare status word).
 * Unknown result words or malformed shapes are dropped at the door with a problem message,
 * so the shot still lists without a result.
 */
export function parseShotResult(raw: unknown): ParsedShotResult {
  if (raw === undefined || raw === null) return { result: null, problem: null };

  if (typeof raw === "string") {
    if (VALID_STATUS.has(raw)) return { result: { status: raw as ShotResultStatus }, problem: null };
    return {
      result: null,
      problem: `manifest.json has an unknown result "${raw}" (expected worked, nothing or broke).`,
    };
  }

  if (typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const status = obj.status;
    if (typeof status !== "string" || !VALID_STATUS.has(status)) {
      const shown = typeof status === "string" ? `"${status}"` : String(status);
      return {
        result: null,
        problem: `manifest.json has an unknown result status ${shown} (expected worked, nothing or broke).`,
      };
    }
    const result: ShotResult = { status: status as ShotResultStatus };
    if (obj.note !== undefined && obj.note !== null) {
      if (typeof obj.note !== "string") {
        return {
          result,
          problem: "manifest.json result.note must be a string; dropped the note.",
        };
      }
      const trimmed = obj.note.trim();
      if (trimmed.length > 0) result.note = trimmed;
    }
    return { result, problem: null };
  }

  return {
    result: null,
    problem: "manifest.json has an invalid result (expected worked, nothing or broke).",
  };
}

/** Parses an optional producer-written `label` from a shot manifest. Empty/non-string values become null. */
export function parseShotLabel(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export interface SanitizedShotManifest {
  /** A shallow copy ready for schema validation, with any invalid `result` dropped and any valid one normalized. */
  value: unknown;
  label: string | null;
  result: ShotResult | null;
  /** Non-null when `result` was dropped or partially dropped due to an unknown word or bad shape. */
  resultProblem: string | null;
}

/**
 * Inspects a raw manifest object before schema validation so an unknown `result` word is
 * dropped at the door instead of rejecting the entire manifest.
 */
export function sanitizeShotManifest(raw: unknown): SanitizedShotManifest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { value: raw, label: null, result: null, resultProblem: null };
  }
  const obj = raw as Record<string, unknown>;
  const label = parseShotLabel(obj.label);
  const { result, problem } = parseShotResult(obj.result);

  if (obj.result === undefined) {
    return { value: raw, label, result: null, resultProblem: null };
  }

  const copy: Record<string, unknown> = { ...obj };
  if (result) copy.result = result;
  else delete copy.result;

  return { value: copy, label, result, resultProblem: problem };
}
