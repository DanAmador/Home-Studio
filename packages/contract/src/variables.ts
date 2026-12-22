import type { CompositionVariable, VariableValue } from "./api";
import type { CatalogEntry, Experiment, ParameterSpec } from "./generated";

/**
 * A scene's case as HyperFrames variables. Each parameter of the case's recipe is declared on the
 * scene, typed so HyperFrames Studio edits it as the recipe means it (a number with its range, a
 * switch, a choice, a catalog pick), and the case's values are the scene's values. A value richer
 * than one scalar (a weapon, a list of keys) travels as JSON text. The case stays the record (ADR
 * 0002): a scene whose values differ from its case's has an edit to save, and footage to film again.
 */

/** Parameters a scene doesn't declare: the view (its size, its camera) frames a case, it isn't part of one (ADR 0003). */
export const declares = (spec: ParameterSpec): boolean => spec.role !== "view";

/** A parameter's value as a variable's: the scalars as they are, anything richer as JSON. */
export function toVariable(spec: ParameterSpec, value: unknown): VariableValue {
  const t = spec.type.kind;
  if (t === "number" || t === "integer") return typeof value === "number" ? value : Number(value ?? 0) || 0;
  if (t === "boolean") return value === true || value === "true";
  if (t === "text" || t === "size" || t === "choice" || t === "colour" || t === "entry") return value === null || value === undefined ? "" : String(value);
  return JSON.stringify(value ?? null);
}

/** A variable's value back as the parameter's: what a case is saved with. */
export function fromVariable(spec: ParameterSpec, value: VariableValue): unknown {
  const t = spec.type.kind;
  if (t === "number") return Number(value);
  if (t === "integer") return Math.round(Number(value));
  if (t === "boolean") return value === true || value === "true";
  if (t === "entry") return value === "" ? null : String(value);
  if (t === "text" || t === "size" || t === "choice" || t === "colour") return String(value);
  try {
    return JSON.parse(String(value));
  } catch {
    return value;
  }
}

const words = (name: string) => {
  const s = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** The variable a parameter is declared as, its recipe default its default. Catalog picks list the catalog's entries of their kind. */
export function declarationOf(spec: ParameterSpec, catalog: CatalogEntry[] | null): CompositionVariable {
  const t = spec.type;
  const base = { id: spec.name, label: spec.title ?? words(spec.name) };
  const fallback = toVariable(spec, spec.default);
  switch (t.kind) {
    case "number":
    case "integer":
      return { ...base, type: "number", default: Number(fallback), ...(t.min !== undefined ? { min: t.min } : {}), ...(t.max !== undefined ? { max: t.max } : {}), step: t.kind === "integer" ? 1 : 0.1, ...(t.kind === "number" && t.unit ? { unit: t.unit } : {}) };
    case "boolean":
      return { ...base, type: "boolean", default: fallback === true };
    case "colour":
      return { ...base, type: "color", default: String(fallback) || "#ffffff" };
    case "choice": {
      const options = t.options.map((o) => ({ value: o.id, label: o.title ?? o.id }));
      return { ...base, type: "enum", options, default: options.some((o) => o.value === fallback) ? String(fallback) : (options[0]?.value ?? "") };
    }
    case "entry": {
      const entries = (catalog ?? []).filter((e) => e.kind === t.of && (!t.tag || e.tags.includes(t.tag)));
      if (entries.length === 0) return { ...base, type: "string", default: String(fallback) };
      const options = [{ value: "", label: "none" }, ...entries.map((e) => ({ value: e.id, label: e.title }))];
      return { ...base, type: "enum", options, default: options.some((o) => o.value === fallback) ? String(fallback) : "" };
    }
    default:
      return { ...base, type: "string", default: String(fallback) };
  }
}

/** What a case films with: its experiment's fixed values, then its view's, then its own. */
export function caseValues(experiment: Experiment, caseName: string): Record<string, unknown> {
  const c = experiment.cases?.find((x) => x.name === caseName);
  const view = c?.view ? experiment.views?.[c.view] : undefined;
  return { ...(experiment.fixed ?? {}), ...(view ?? {}), ...(c?.set ?? {}) };
}

/** A scene's variables and values, made from its case: what linking writes. */
export function linkOf(specs: ParameterSpec[], values: Record<string, unknown>, catalog: CatalogEntry[] | null): { declared: CompositionVariable[]; values: Record<string, VariableValue> } {
  const own = specs.filter(declares);
  return {
    declared: own.map((s) => declarationOf(s, catalog)),
    values: Object.fromEntries(own.map((s) => [s.name, toVariable(s, values[s.name] ?? s.default)])),
  };
}

/** A variable's id, as HyperFrames and CSS custom properties take it. */
export const VARIABLE_ID = /^[A-Za-z][A-Za-z0-9_-]*$/;

/**
 * The parameters a scene can declare as variables: one whose name a variable can't take, or a choice with no options
 * (an enum needs some), is left out, so one odd parameter never fails a write that has already begun.
 */
export const linkableParameters = (parameters: readonly ParameterSpec[]): ParameterSpec[] =>
  parameters.filter((p) => VARIABLE_ID.test(p.name) && !(p.type.kind === "choice" && p.type.options.length === 0));
