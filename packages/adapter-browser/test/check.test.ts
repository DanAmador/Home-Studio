import { describe, expect, it } from "vitest";
import type { ParameterSpec, ParameterType, Parameters, ValueTypeSpec } from "@homestudio/contract";
import { checkParameters, withDefaults } from "../src/check";

const spec = (name: string, type: ParameterType, more: Partial<ParameterSpec> = {}): ParameterSpec => ({ name, type, ...more });
/** What one parameter of `type` says of `value`: its message, or null when it passes. */
const of = (type: ParameterType, value: unknown, valueTypes: ValueTypeSpec[] = []) =>
  checkParameters([spec("p", type)], valueTypes, { p: value } as Parameters)[0]?.message ?? null;

describe("checkParameters", () => {
  it("refuses parameters that aren't a JSON object", () => {
    const refused = [{ code: "invalid_parameter", parameter: null, message: "Parameters must be a JSON object." }];
    for (const params of [null, [], "x", 3]) expect(checkParameters([], [], params as unknown as Parameters)).toEqual(refused);
  });

  it("refuses a parameter the recipe doesn't take, naming the ones it does", () => {
    const specs = [spec("a", { kind: "text" }), spec("b", { kind: "text" })];
    expect(checkParameters(specs, [], { c: 1 })).toEqual([{ code: "invalid_parameter", parameter: "c", message: 'This recipe takes no parameter "c"; it takes a, b.' }]);
    expect(checkParameters([], [], { c: 1 })[0]?.message).toBe('This recipe takes no parameter "c"; it takes none.');
  });

  it("asks for a required parameter only when it has no default", () => {
    expect(checkParameters([spec("a", { kind: "text" }, { required: true })], [], {})).toEqual([{ code: "invalid_parameter", parameter: "a", message: "a is required." }]);
    expect(checkParameters([spec("a", { kind: "text" }, { required: true, default: "x" })], [], {})).toEqual([]);
    expect(checkParameters([spec("a", { kind: "text" })], [], {})).toEqual([]);
  });

  it("says every problem, in the order of the specs", () => {
    const specs = [spec("a", { kind: "boolean" }), spec("b", { kind: "text" }, { required: true })];
    expect(checkParameters(specs, [], { z: 1, a: "yes" }).map((p) => p.parameter)).toEqual(["z", "a", "b"]);
  });

  it("holds a number to being finite and to its min and max", () => {
    const type: ParameterType = { kind: "number", min: 1, max: 10 };
    expect(of(type, 1)).toBeNull();
    expect(of(type, 10)).toBeNull();
    expect(of(type, 2.5)).toBeNull();
    expect(of(type, 0.5)).toBe("p must be at least 1.");
    expect(of(type, 11)).toBe("p must be at most 10.");
    for (const v of ["3", NaN, Infinity, null, true]) expect(of(type, v)).toBe("p must be a number.");
  });

  it("holds an integer to a whole number", () => {
    expect(of({ kind: "integer" }, 3)).toBeNull();
    expect(of({ kind: "integer" }, 3.5)).toBe("p must be a whole number.");
    expect(of({ kind: "integer", min: 0 }, -1)).toBe("p must be at least 0.");
  });

  it("holds a boolean, text and a colour to their shapes", () => {
    expect(of({ kind: "boolean" }, false)).toBeNull();
    expect(of({ kind: "boolean" }, "false")).toBe("p must be true or false.");
    expect(of({ kind: "text" }, "")).toBeNull();
    expect(of({ kind: "text" }, 1)).toBe("p must be text.");
    expect(of({ kind: "colour" }, "#a0B1c2")).toBeNull();
    for (const v of ["#abc", "a0b1c2", "#a0b1c2ff", "#g0b1c2"]) expect(of({ kind: "colour" }, v)).toBe("p must be a colour written #RRGGBB.");
  });

  it("holds a choice to one of its options, and choices to a list of them, at most max", () => {
    const options = [{ id: "a" }, { id: "b" }];
    expect(of({ kind: "choice", options }, "a")).toBeNull();
    expect(of({ kind: "choice", options }, "c")).toBe("p must be one of a, b.");
    expect(of({ kind: "choices", options }, ["a", "b", "a"])).toBeNull();
    expect(of({ kind: "choices", options }, [])).toBeNull();
    expect(of({ kind: "choices", options }, ["a", "c"])).toBe("p must be a list of a, b.");
    expect(of({ kind: "choices", options }, "a")).toBe("p must be a list of a, b.");
    expect(of({ kind: "choices", options, max: 1 }, ["a", "b"])).toBe("p takes at most 1.");
  });

  it("holds times to a list of seconds, each at least 0", () => {
    expect(of({ kind: "times" }, [0, 1.5])).toBeNull();
    expect(of({ kind: "times" }, [])).toBeNull();
    for (const v of [[-1], [NaN], ["1"], 1]) expect(of({ kind: "times" }, v)).toBe("p must be a list of seconds, each at least 0.");
  });

  it("holds numbers to a list of numbers, any sign, as long as its length says", () => {
    expect(of({ kind: "numbers" }, [-0.19, 0.17, -0.31])).toBeNull();
    expect(of({ kind: "numbers" }, [])).toBeNull();
    expect(of({ kind: "numbers", length: 4 }, [0.03, 0.95, 0.09, -0.31])).toBeNull();
    for (const v of [[NaN], ["1"], 1, null]) expect(of({ kind: "numbers" }, v)).toBe("p must be a list of numbers.");
    expect(of({ kind: "numbers", length: 3 }, [1, 2])).toBe("p must be a list of 3 numbers.");
  });

  it("holds a size to WxH, both sides even and at least 2", () => {
    expect(of({ kind: "size" }, "1920x1080")).toBeNull();
    expect(of({ kind: "size" }, "2x2")).toBeNull();
    for (const v of ["1921x1080", "1920x1081", "0x0", "1920X1080", "1920 x 1080", "1920x", "x1080", 1920]) {
      expect(of({ kind: "size" }, v)).toBe("p must be a size written WxH, both sides even.");
    }
  });

  it("looks only at the shape of a catalog kind's value", () => {
    expect(of({ kind: "entry", of: "item" } as ParameterType, "sword")).toBeNull();
    expect(of({ kind: "entry", of: "item" } as ParameterType, 1)).toBe("p must name an entry.");
    expect(of({ kind: "entries", of: "item" } as ParameterType, [])).toBeNull();
    expect(of({ kind: "steps", of: "item" } as ParameterType, {})).toBe("p must be a list.");
    expect(of({ kind: "tuning" }, {})).toBeNull();
    expect(of({ kind: "tuning" }, [])).toBe("p must be an object.");
  });
});

describe("checkParameters on a recipe's own value types", () => {
  const point: ValueTypeSpec = {
    name: "point",
    title: "Point",
    fields: [spec("x", { kind: "number" }, { required: true }), spec("y", { kind: "number", min: 0 })],
  };
  const path: ValueTypeSpec = { name: "path", fields: [spec("from", { kind: "value", name: "point" }, { required: true }), spec("via", { kind: "values", name: "point" })] };
  const types = [point, path];

  it("passes a value of the type's fields, an optional one left out", () => {
    expect(of({ kind: "value", name: "point" }, { x: 1 }, types)).toBeNull();
    expect(of({ kind: "value", name: "point" }, { x: 1, y: 2 }, types)).toBeNull();
  });

  it("refuses what isn't an object of its fields, a field it doesn't take, or a required one missing", () => {
    expect(of({ kind: "value", name: "point" }, [1, 2], types)).toBe("p must be a Point, an object of x, y.");
    expect(of({ kind: "value", name: "path" }, null, types)).toBe("p must be a path, an object of from, via.");
    expect(of({ kind: "value", name: "point" }, { x: 1, z: 2 }, types)).toBe('p has "z", which a point doesn\'t take.');
    expect(of({ kind: "value", name: "point" }, { y: 2 }, types)).toBe("p needs x.");
    expect(of({ kind: "value", name: "point" }, { x: 1, y: -1 }, types)).toBe("p y must be at least 0.");
  });

  it("holds a list of values to its max, and names the first item that's wrong by its place", () => {
    expect(of({ kind: "values", name: "point" }, [], types)).toBeNull();
    expect(of({ kind: "values", name: "point" }, [{ x: 1 }, { x: 2 }], types)).toBeNull();
    expect(of({ kind: "values", name: "point" }, { x: 1 }, types)).toBe("p must be a list of Point.");
    expect(of({ kind: "values", name: "path" }, {}, types)).toBe("p must be a list of path.");
    expect(of({ kind: "values", name: "point", max: 1 }, [{ x: 1 }, { x: 2 }], types)).toBe("p takes at most 1.");
    expect(of({ kind: "values", name: "point" }, [{ x: 1 }, { x: "2" }, { y: 1 }], types)).toBe("p [1] x must be a number.");
  });

  it("checks a value type inside another", () => {
    expect(of({ kind: "value", name: "path" }, { from: { x: 0 }, via: [{ x: 1 }, { x: 2, y: 3 }] }, types)).toBeNull();
    expect(of({ kind: "value", name: "path" }, { from: { x: 0 }, via: [{ x: 1, y: -2 }] }, types)).toBe("p via [0] y must be at least 0.");
    expect(of({ kind: "value", name: "path" }, { from: {} }, types)).toBe("p from needs x.");
  });

  it("refuses a value type the recipe doesn't declare", () => {
    expect(of({ kind: "value", name: "nope" }, {}, types)).toBe('p names the value type "nope", which the recipe doesn\'t declare.');
    expect(of({ kind: "values", name: "nope" }, [], types)).toBe('p names the value type "nope", which the recipe doesn\'t declare.');
  });

  it("never changes what it's given", () => {
    const params = { p: [{ x: 1 }] };
    const before = structuredClone(params);
    checkParameters([spec("p", { kind: "values", name: "point" })], types, params);
    expect(params).toEqual(before);
  });
});

describe("withDefaults", () => {
  const specs = [spec("a", { kind: "number" }, { default: 1 }), spec("b", { kind: "text" }), spec("c", { kind: "text" }, { default: "c" })];

  it("fills each parameter left out with its default, and keeps what was sent", () => {
    expect(withDefaults(specs, {})).toEqual({ a: 1, c: "c" });
    expect(withDefaults(specs, { a: 5, b: "b" })).toEqual({ a: 5, b: "b", c: "c" });
  });

  it("keeps a value that was sent even when it's falsy", () => {
    expect(withDefaults(specs, { a: 0, c: "" })).toEqual({ a: 0, c: "" });
  });

  it("treats a parameter set to undefined as left out, as checkParameters does", () => {
    // checkParameters passes { a: undefined } because a has a default; the recipe must then get it.
    expect(checkParameters(specs, [], { a: undefined })).toEqual([]);
    expect(withDefaults(specs, { a: undefined })).toEqual({ a: 1, c: "c" });
  });
});
