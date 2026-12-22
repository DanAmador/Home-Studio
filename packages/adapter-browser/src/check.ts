import type { ParameterSpec, ParameterType, Parameters, Problem, ValueTypeSpec } from "@homestudio/contract";

/**
 * A web recipe's parameters against their specs, without a browser. Values are only looked at,
 * never changed: what passes reaches `stage` and `film` exactly as it was sent, a value of a
 * recipe's own value type (a schedule, say) included.
 */
export function checkParameters(specs: ParameterSpec[], valueTypes: ValueTypeSpec[], params: Parameters): Problem[] {
  const problems: Problem[] = [];
  const problem = (parameter: string, message: string) => problems.push({ code: "invalid_parameter", parameter, message });
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return [{ code: "invalid_parameter", parameter: null, message: "Parameters must be a JSON object." }];
  }
  const known = new Set(specs.map((s) => s.name));
  for (const name of Object.keys(params)) {
    if (!known.has(name)) problem(name, `This recipe takes no parameter "${name}"; it takes ${[...known].join(", ") || "none"}.`);
  }
  const types = new Map(valueTypes.map((t) => [t.name, t]));
  for (const spec of specs) {
    const value = params[spec.name];
    if (value === undefined) {
      if (spec.required && spec.default === undefined) problem(spec.name, `${spec.name} is required.`);
      continue;
    }
    const why = whyNot(spec.type, value, types);
    if (why) problem(spec.name, `${spec.name} ${why}`);
  }
  return problems;
}

/**
 * The parameters with each one left out given its default. Values that were sent are kept as they
 * are; one set to undefined is left out, as `checkParameters` counts it.
 */
export function withDefaults(specs: ParameterSpec[], params: Parameters): Parameters {
  const filled: Parameters = {};
  for (const spec of specs) if (spec.default !== undefined) filled[spec.name] = spec.default;
  for (const [name, value] of Object.entries(params)) if (value !== undefined) filled[name] = value;
  return filled;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const SIZE = /^(\d+)x(\d+)$/;

/** Why `value` isn't of `type`, in words that follow the parameter's name, or null when it is. */
function whyNot(type: ParameterType, value: unknown, types: Map<string, ValueTypeSpec>): string | null {
  switch (type.kind) {
    case "number":
    case "integer": {
      if (typeof value !== "number" || !Number.isFinite(value)) return "must be a number.";
      if (type.kind === "integer" && !Number.isInteger(value)) return "must be a whole number.";
      if (type.min !== undefined && value < type.min) return `must be at least ${type.min}.`;
      if (type.max !== undefined && value > type.max) return `must be at most ${type.max}.`;
      return null;
    }
    case "boolean":
      return typeof value === "boolean" ? null : "must be true or false.";
    case "text":
      return typeof value === "string" ? null : "must be text.";
    case "choice": {
      const ids = type.options.map((o) => o.id);
      return typeof value === "string" && ids.includes(value) ? null : `must be one of ${ids.join(", ")}.`;
    }
    case "choices": {
      const ids = type.options.map((o) => o.id);
      if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || !ids.includes(v))) return `must be a list of ${ids.join(", ")}.`;
      if (type.max !== undefined && value.length > type.max) return `takes at most ${type.max}.`;
      return null;
    }
    case "times":
      return Array.isArray(value) && value.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0) ? null : "must be a list of seconds, each at least 0.";
    case "numbers": {
      if (!Array.isArray(value) || value.some((v) => typeof v !== "number" || !Number.isFinite(v))) return "must be a list of numbers.";
      return type.length !== undefined && value.length !== type.length ? `must be a list of ${type.length} numbers.` : null;
    }
    case "size": {
      const m = typeof value === "string" ? SIZE.exec(value) : null;
      const even = (n: string) => Number(n) >= 2 && Number(n) % 2 === 0;
      return m && even(m[1]!) && even(m[2]!) ? null : "must be a size written WxH, both sides even.";
    }
    case "colour":
      return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? null : "must be a colour written #RRGGBB.";
    case "value":
    case "values": {
      const shape = types.get(type.name);
      if (!shape) return `names the value type "${type.name}", which the recipe doesn't declare.`;
      if (type.kind === "value") return whyNotValue(shape, value, types);
      if (!Array.isArray(value)) return `must be a list of ${shape.title ?? shape.name}.`;
      if (type.max !== undefined && value.length > type.max) return `takes at most ${type.max}.`;
      for (const [i, item] of value.entries()) {
        const why = whyNotValue(shape, item, types);
        if (why) return `[${i}] ${why}`;
      }
      return null;
    }
    // Catalog kinds: a web producer's catalog is empty for now, so only the shape is looked at.
    case "entry":
      return typeof value === "string" ? null : "must name an entry.";
    case "entries":
    case "steps":
      return Array.isArray(value) ? null : "must be a list.";
    case "tuning":
      return isObject(value) ? null : "must be an object.";
  }
}

/** Why `value` isn't one of the value type `shape`: an object of its fields, each of its own type. */
function whyNotValue(shape: ValueTypeSpec, value: unknown, types: Map<string, ValueTypeSpec>): string | null {
  if (!isObject(value)) return `must be a ${shape.title ?? shape.name}, an object of ${shape.fields.map((f) => f.name).join(", ")}.`;
  const known = new Set(shape.fields.map((f) => f.name));
  const stray = Object.keys(value).find((k) => !known.has(k));
  if (stray !== undefined) return `has "${stray}", which a ${shape.name} doesn't take.`;
  for (const field of shape.fields) {
    const v = value[field.name];
    if (v === undefined) {
      if (field.required) return `needs ${field.name}.`;
      continue;
    }
    const why = whyNot(field.type, v, types);
    if (why) return `${field.name} ${why}`;
  }
  return null;
}
