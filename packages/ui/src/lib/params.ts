import type { ParameterSpec, ParameterType } from "@homestudio/contract";

/**
 * What a field component holds: text for the text-like inputs (and for JSON), a number (or "" while
 * empty) for number inputs, a boolean for a switch, a list of ids for choices and entries.
 */
export type FieldValue = string | number | boolean | string[];

/** The recipe's value when the parameter is left out. The contract types it `unknown`: any JSON can sit there. */
const defaultOf = (spec: ParameterSpec): unknown => spec.default ?? undefined;

const SIZE = /^\d+x\d+$/i;
const COLOUR = /^#[0-9a-f]{6}$/i;

/** Whether text is a `#RRGGBB` colour, for the colour field's swatch. */
export const isColour = (text: string): boolean => COLOUR.test(text.trim());

/** The form's starting value for one parameter: its default, or an empty value of its kind. */
export function initialValue(spec: ParameterSpec): FieldValue {
  const d = defaultOf(spec);
  switch (spec.type.kind) {
    case "number":
    case "integer":
      return typeof d === "number" ? d : "";
    case "boolean":
      return d === true;
    case "text":
    case "choice":
    case "size":
    case "colour":
    case "entry":
      return typeof d === "string" ? d : "";
    case "choices":
    case "entries":
      return Array.isArray(d) ? d.map(String) : [];
    case "times":
    case "numbers":
      return Array.isArray(d) ? d.join(", ") : "";
    case "steps":
    case "tuning":
    case "value":
    case "values":
      return d === undefined || d === "" ? "" : JSON.stringify(d, null, 2);
  }
}

type Parsed = { value: unknown } | { error: string } | null;

const asText = (raw: FieldValue): string => (typeof raw === "string" ? raw.trim() : "");

/** One field's text or value as the JSON the recipe takes. Null means there is nothing to send: the field is empty. */
function parse(type: ParameterType, raw: FieldValue): Parsed {
  switch (type.kind) {
    case "number":
    case "integer": {
      if (raw === "" || (typeof raw === "string" && raw.trim() === "")) return null;
      const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
      return Number.isFinite(n) ? { value: n } : { error: "That isn't a number." };
    }
    case "boolean":
      return { value: raw === true };
    case "text":
      return { value: typeof raw === "string" ? raw : "" };
    case "choice":
    case "entry": {
      const id = asText(raw);
      return id === "" ? null : { value: id };
    }
    case "choices": {
      const picked = Array.isArray(raw) ? raw : [];
      const inOrder = type.options.map((o) => o.id).filter((id) => picked.includes(id));
      return { value: [...inOrder, ...picked.filter((id) => !type.options.some((o) => o.id === id))] };
    }
    case "entries":
      return { value: Array.isArray(raw) ? raw : [] };
    case "times": {
      const times: number[] = [];
      for (const part of asText(raw).split(",").map((p) => p.trim()).filter(Boolean)) {
        const n = Number(part);
        if (!Number.isFinite(n)) return { error: `"${part}" isn't a number. Write seconds separated by commas, like 6.5, 7.8.` };
        times.push(n);
      }
      return { value: times };
    }
    case "numbers": {
      const numbers: number[] = [];
      for (const part of asText(raw).split(",").map((p) => p.trim()).filter(Boolean)) {
        const n = Number(part);
        if (!Number.isFinite(n)) return { error: `"${part}" isn't a number. Write numbers separated by commas, like -0.19, 0.17, -0.31.` };
        numbers.push(n);
      }
      if (numbers.length === 0) return null;
      return type.length !== undefined && numbers.length !== type.length ? { error: `Write ${type.length} numbers, separated by commas.` } : { value: numbers };
    }
    case "size": {
      const size = asText(raw);
      if (size === "") return null;
      return SIZE.test(size) ? { value: size } : { error: "Write the size as WIDTHxHEIGHT, like 1920x1080." };
    }
    case "colour": {
      const colour = asText(raw);
      if (colour === "") return null;
      return COLOUR.test(colour) ? { value: colour } : { error: "Write the colour as #RRGGBB, like #7DB33F." };
    }
    case "steps":
    case "tuning":
    case "value":
    case "values": {
      const text = asText(raw);
      if (text === "") return null;
      try {
        return { value: JSON.parse(text) as unknown };
      } catch (error) {
        return { error: `That isn't valid JSON: ${(error as Error).message}` };
      }
    }
  }
}

/** What a kind holds when nothing is declared and nothing is typed. */
function emptyOf(type: ParameterType): unknown {
  switch (type.kind) {
    case "boolean":
      return false;
    case "text":
      return "";
    case "choices":
    case "entries":
    case "times":
      return [];
    default:
      return undefined;
  }
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  }
  const [ka, kb] = [Object.keys(a), Object.keys(b)];
  return ka.length === kb.length && ka.every((k) => k in b && sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** The choices are a set, so a different order is the same choice. */
const sameChoices = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && sameJson([...a].sort(), [...b].sort());

/** Nothing at all: no value, empty text, an empty list or an empty object. */
const isBlank = (v: unknown): boolean =>
  v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);

/** Whether two values of a parameter say the same: the same JSON, the same choices in any order, or nothing both times. */
export function sameValue(spec: ParameterSpec, a: unknown, b: unknown): boolean {
  if (spec.type.kind === "choices" && sameChoices(a, b)) return true;
  return sameJson(a, b) || (isBlank(a) && isBlank(b));
}

/** What the recipe does with a parameter left out: its default, or its kind's empty value. */
const recipesOwn = (spec: ParameterSpec): unknown => (defaultOf(spec) !== undefined ? defaultOf(spec) : emptyOf(spec.type));

/**
 * Only the values that differ from what the recipe does on its own, for an editor that holds JSON
 * values rather than form text: what check is asked about and what a film is sent. `defaults` are
 * the recipe's defaults as that editor reads them (an older text form read into JSON); without
 * them, each parameter's declared default.
 */
export function leaveOutDefaults(specs: ParameterSpec[], values: Record<string, unknown>, defaults?: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const spec of specs) {
    if (!(spec.name in values)) continue;
    const base = defaults && spec.name in defaults ? defaults[spec.name] : recipesOwn(spec);
    if (!sameValue(spec, values[spec.name], base)) out[spec.name] = values[spec.name];
  }
  return out;
}

/**
 * Only the parameters the user changed from their defaults, as the JSON the recipe takes. Returns
 * per-field errors for text that doesn't parse (bad JSON, a time that isn't a number); those
 * fields are left out of `parameters`. A field with nothing typed in it is left out too: the recipe uses its default.
 */
export function toParameters(
  specs: ParameterSpec[],
  values: Record<string, FieldValue>,
): { parameters: Record<string, unknown>; errors: Record<string, string> } {
  const parameters: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const spec of specs) {
    const parsed = parse(spec.type, spec.name in values ? values[spec.name]! : initialValue(spec));
    if (parsed === null) continue;
    if ("error" in parsed) {
      errors[spec.name] = parsed.error;
      continue;
    }
    if (!sameValue(spec, parsed.value, recipesOwn(spec))) parameters[spec.name] = parsed.value;
  }
  return { parameters, errors };
}

/** Whether the field differs from what the recipe would do on its own: it would be sent, or it can't be read. */
export function isChanged(spec: ParameterSpec, value: FieldValue): boolean {
  const { parameters, errors } = toParameters([spec], { [spec.name]: value });
  return spec.name in parameters || spec.name in errors;
}

/** The kinds whose empty field sends nothing, so the recipe films with the parameter's default. */
const EMPTY_FILMS_DEFAULT: ReadonlySet<ParameterType["kind"]> = new Set(["number", "integer", "choice", "entry", "size", "colour", "steps", "tuning", "value", "values"]);
const HINT_MAX = 60;

/**
 * What an empty field will film with, for its placeholder: the parameter's default written for
 * reading (an entry or choice by its title, if `titleOf` knows it; JSON on one line, cut short).
 * Null when the parameter has no default, or its kind sends what's typed even when empty.
 */
export function defaultHint(spec: ParameterSpec, titleOf: (id: string) => string = (id) => id): string | null {
  const d = defaultOf(spec);
  if (d === undefined || d === null || d === "" || !EMPTY_FILMS_DEFAULT.has(spec.type.kind)) return null;
  switch (spec.type.kind) {
    case "choice":
    case "entry":
      return titleOf(String(d));
    case "steps":
    case "tuning":
    case "value":
    case "values": {
      const text = JSON.stringify(d);
      return text.length > HINT_MAX ? `${text.slice(0, HINT_MAX)}…` : text;
    }
    default:
      return String(d);
  }
}

/** Whether the field is empty but its parameter has a default: nothing is sent, and the recipe films with the default. */
export const isEmptied = (spec: ParameterSpec, value: FieldValue): boolean =>
  defaultHint(spec) !== null && parse(spec.type, value) === null;

const upTo = (max?: number) => (max === undefined ? "" : `, up to ${max}`);
const subset = (tag?: string) => (tag ? `, ${tag}` : "");

/** What a field takes, in a few words for under its name. */
export function kindLabel(type: ParameterType): string {
  switch (type.kind) {
    case "number":
    case "integer": {
      const noun = type.kind === "integer" ? "whole number" : "number";
      const unit = "unit" in type && type.unit ? ` ${type.unit}` : "";
      if (type.min !== undefined && type.max !== undefined) return `${noun}, ${type.min} to ${type.max}${unit}`;
      if (type.min !== undefined) return `${noun}, at least ${type.min}${unit}`;
      if (type.max !== undefined) return `${noun}, at most ${type.max}${unit}`;
      return `${noun}${unit}`;
    }
    case "boolean":
      return "on or off";
    case "text":
      return "text";
    case "choice":
      return "one choice";
    case "choices":
      return `choices${upTo(type.max)}`;
    case "times":
      return "times in seconds";
    case "numbers":
      return type.length === undefined ? "numbers" : `${type.length} numbers`;
    case "size":
      return "WIDTHxHEIGHT";
    case "colour":
      return "colour, #RRGGBB";
    case "entry":
      return `one ${type.of}${subset(type.tag)}`;
    case "entries":
      return `list of ${type.of}${subset(type.tag)}${upTo(type.max)}`;
    case "steps":
      return `list of ${type.of} steps${upTo(type.max)}`;
    case "tuning":
      return "tuning, JSON";
    case "value":
      return `${type.name}, JSON`;
    case "values":
      return `list of ${type.name}${upTo(type.max)}`;
  }
}
