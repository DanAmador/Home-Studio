import type { ParameterSpec } from "@homestudio/contract";

/**
 * Parameter values as the JSON a recipe takes. A shot's manifest, or a recipe's defaults, may hold an
 * older text form of one (`Barrel+Barrel`, `7.5+7.8`); a producer module's `readText` reads its own,
 * and this reads the rest. Shared by the recipe editor and the engine, which saves shots as cases.
 */

/** Until a shot says otherwise. Every clip HomeStudio has filmed so far is 30 fps. */
const FPS = 30;
const toSec = (frame: number, fps: number) => Math.round((frame / fps) * 1000) / 1000;

/** Keys on whole frames, one per frame, in order. */
export function sortKeys(keys: number[], fps = FPS): number[] {
  return [...new Set(keys.map((k) => toSec(Math.round(k * fps), fps)))].sort((a, b) => a - b);
}

/** A producer module's reader of its older text forms, bound to its catalog. Undefined when it can't read one. */
export type ReadText = (spec: ParameterSpec, text: string) => unknown;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** A stored value as the JSON the editor edits. `undefined` means none could be read: the recipe's default holds. */
export function normalise(spec: ParameterSpec, raw: unknown, readText?: ReadText): unknown {
  if (raw === undefined || raw === null) return undefined;
  const t = spec.type;
  if (typeof raw === "string" && readText && !["text", "colour", "size", "choice", "entry"].includes(t.kind)) {
    const read = readText(spec, raw);
    if (read !== undefined) return normalise(spec, read);
  }
  switch (t.kind) {
    case "number":
    case "integer": {
      if (raw === "") return undefined;
      const n = typeof raw === "number" ? raw : Number(raw);
      return Number.isFinite(n) ? n : undefined;
    }
    case "boolean":
      return raw === true || raw === "true";
    case "times": {
      // `7.5+7.8`, `7.5, 7.8` or a list.
      const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[+,\s]+/) : [];
      return sortKeys(list.map((x) => String(x).trim()).filter((x) => x !== "").map(Number).filter((n) => Number.isFinite(n)));
    }
    case "numbers": {
      // `-0.19, 0.17` or a list, in its own order.
      const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,\s]+/) : [];
      return list.map((x) => String(x).trim()).filter((x) => x !== "").map(Number).filter((n) => Number.isFinite(n));
    }
    case "choices":
    case "entries":
    case "steps":
    case "values": {
      const list = Array.isArray(raw) ? raw : typeof raw === "string" ? (raw.trim() === "" ? [] : parseJson(raw)) : undefined;
      if (!Array.isArray(list)) return undefined;
      return t.kind === "choices" || t.kind === "entries" ? list.map(String) : list;
    }
    case "value":
      return isObj(raw) ? raw : typeof raw === "string" ? parseJson(raw) : undefined;
    case "tuning":
      // Knob values, or one A/B candidate by name.
      return isObj(raw) || typeof raw === "string" ? (raw === "" ? {} : raw) : undefined;
    default:
      return typeof raw === "string" ? raw : String(raw);
  }
}
