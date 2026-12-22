import type { ParameterSpec, ParameterType } from "@homestudio/contract";
import { describe, expect, it } from "vitest";
import { defaultHint, initialValue, isChanged, isEmptied, kindLabel, leaveOutDefaults, sameValue, toParameters } from "./params";

const spec = (name: string, type: ParameterType, extra: Partial<ParameterSpec> = {}): ParameterSpec => ({ name, type, ...extra });

const holdable = { kind: "entries", of: "item", tag: "holdable", max: 2 } as const;
const options = [{ id: "fat" }, { id: "bulky" }, { id: "hidden" }];

describe("initialValue", () => {
  it("starts from the default, or from an empty value of the kind", () => {
    expect(initialValue(spec("apart", { kind: "number" }, { default: 1.6 }))).toBe(1.6);
    expect(initialValue(spec("apart", { kind: "number" }))).toBe("");
    expect(initialValue(spec("on", { kind: "boolean" }, { default: true }))).toBe(true);
    expect(initialValue(spec("on", { kind: "boolean" }))).toBe(false);
    expect(initialValue(spec("title", { kind: "text" }, { default: "UN-DE-CA" }))).toBe("UN-DE-CA");
    expect(initialValue(spec("explosive", { kind: "choices", options }, { default: ["fat", "hidden"] }))).toEqual(["fat", "hidden"]);
    expect(initialValue(spec("explosive", { kind: "choices", options }))).toEqual([]);
    expect(initialValue(spec("fatHolds", holdable, { default: ["Revolver"] }))).toEqual(["Revolver"]);
    expect(initialValue(spec("blast", { kind: "entry", of: "item" }, { default: "Grenade" }))).toBe("Grenade");
  });

  it("writes times as comma-separated seconds and JSON kinds as pretty JSON", () => {
    expect(initialValue(spec("fatRight", { kind: "times" }, { default: [7.5, 7.8] }))).toBe("7.5, 7.8");
    expect(initialValue(spec("fatLeft", { kind: "times" }, { default: [] }))).toBe("");
    expect(initialValue(spec("holds", { kind: "values", name: "weapon" }, { default: [{ item: "Revolver" }] }))).toBe(
      JSON.stringify([{ item: "Revolver" }], null, 2),
    );
  });

  it("treats a missing, null or empty-string default of a JSON kind as nothing typed", () => {
    expect(initialValue(spec("tuning", { kind: "tuning" }))).toBe("");
    expect(initialValue(spec("tuning", { kind: "tuning" }, { default: "" }))).toBe("");
    expect(initialValue(spec("tuning", { kind: "tuning" }, { default: null }))).toBe("");
  });
});

describe("toParameters", () => {
  const specs: ParameterSpec[] = [
    spec("apart", { kind: "number", min: 0 }, { default: 1.6 }),
    spec("on", { kind: "boolean" }, { default: false }),
    spec("title", { kind: "text" }, { default: "UN-DE-CA" }),
    spec("mode", { kind: "choice", options: [{ id: "a" }, { id: "b" }] }, { default: "a" }),
    spec("explosive", { kind: "choices", options }, { default: ["fat", "hidden"] }),
    spec("fatRight", { kind: "times" }, { default: [6.5] }),
    spec("size", { kind: "size" }, { default: "1920x1080", universal: true }),
    spec("fatColour", { kind: "colour" }),
    spec("blast", { kind: "entry", of: "item", tag: "blast" }, { default: "Grenade" }),
    spec("glyphs", { kind: "entries", of: "mechanism", max: 3 }, { default: ["Lash", "Explode"] }),
    spec("fatHolds", { kind: "values", name: "weapon", max: 2 }, { default: [{ item: "Revolver" }] }),
    spec("tuning", { kind: "tuning" }, { universal: true }),
    spec("flag", { kind: "boolean" }),
    spec("order", { kind: "choices", options }, { default: ["hidden", "fat"] }),
  ];
  const untouched = () => Object.fromEntries(specs.map((s) => [s.name, initialValue(s)]));

  it("leaves out every parameter still at its default", () => {
    expect(toParameters(specs, untouched())).toEqual({ parameters: {}, errors: {} });
  });

  it("leaves out a parameter that was changed and put back, or retyped as the same value", () => {
    const retyped = { ...untouched(), fatRight: "6.50", explosive: ["hidden", "fat"], fatHolds: '[ {"item":"Revolver"} ]' };
    expect(toParameters(specs, retyped)).toEqual({ parameters: {}, errors: {} });
    expect(toParameters(specs, { ...retyped, apart: 2 }).parameters).toEqual({ apart: 2 });
    expect(toParameters(specs, { ...retyped, apart: 1.6 }).parameters).toEqual({});
  });

  it("sends a changed number, boolean, text and choice as JSON", () => {
    const { parameters, errors } = toParameters(specs, { ...untouched(), apart: 2.5, on: true, title: "Hello", mode: "b" });
    expect(parameters).toEqual({ apart: 2.5, on: true, title: "Hello", mode: "b" });
    expect(errors).toEqual({});
  });

  it("sends a number typed as text and treats an empty number as left out", () => {
    expect(toParameters(specs, { ...untouched(), apart: "3" }).parameters).toEqual({ apart: 3 });
    expect(toParameters(specs, { ...untouched(), apart: "" }).parameters).toEqual({});
    expect(toParameters(specs, { ...untouched(), apart: "  " }).parameters).toEqual({});
  });

  it("treats a boolean with no default as off until it is turned on", () => {
    expect(toParameters(specs, { ...untouched(), flag: false }).parameters).toEqual({});
    expect(toParameters(specs, { ...untouched(), flag: true }).parameters).toEqual({ flag: true });
  });

  it("takes choices as a set when comparing with the default", () => {
    expect(toParameters(specs, { ...untouched(), order: ["fat", "hidden"] }).parameters).toEqual({});
    expect(toParameters(specs, { ...untouched(), order: ["bulky", "hidden"] }).parameters).toEqual({ order: ["bulky", "hidden"] });
  });

  it("sends changed choices in the options' order", () => {
    expect(toParameters(specs, { ...untouched(), explosive: ["hidden", "bulky"] }).parameters).toEqual({ explosive: ["bulky", "hidden"] });
    expect(toParameters(specs, { ...untouched(), explosive: [] }).parameters).toEqual({ explosive: [] });
  });

  it("sends an entry and an entries list as ids, keeping order and repeats", () => {
    const { parameters } = toParameters(specs, { ...untouched(), blast: "Bullet", glyphs: ["Lasting", "Lash", "Lasting"] });
    expect(parameters).toEqual({ blast: "Bullet", glyphs: ["Lasting", "Lash", "Lasting"] });
  });

  it("does not send an entry that was cleared", () => {
    expect(toParameters(specs, { ...untouched(), blast: "" }).parameters).toEqual({});
  });

  it("sends times as numbers", () => {
    expect(toParameters(specs, { ...untouched(), fatRight: "6.5, 7.8" }).parameters).toEqual({ fatRight: [6.5, 7.8] });
    expect(toParameters(specs, { ...untouched(), fatRight: "" }).parameters).toEqual({ fatRight: [] });
    expect(toParameters(specs, { ...untouched(), fatRight: "1,2," }).parameters).toEqual({ fatRight: [1, 2] });
  });

  it("sends numbers in their own order, any sign, as many as the kind says (a pose's position)", () => {
    const position = spec("position", { kind: "numbers", length: 3 }, { default: [-0.19, 0.17, -0.31] });
    expect(initialValue(position)).toBe("-0.19, 0.17, -0.31");
    expect(toParameters([position], { position: "0.3, -0.2, 0.1" })).toEqual({ parameters: { position: [0.3, -0.2, 0.1] }, errors: {} });
    expect(toParameters([position], { position: "0.3, -0.2" }).errors).toEqual({ position: "Write 3 numbers, separated by commas." });
    expect(toParameters([position], { position: "0.3, up, 1" }).errors.position).toMatch(/"up" isn't a number/);
    expect(kindLabel({ kind: "numbers", length: 4 })).toBe("4 numbers");
  });

  it("sends a size and a colour as typed", () => {
    expect(toParameters(specs, { ...untouched(), size: " 1080x1920 ", fatColour: "#7DB33F" }).parameters).toEqual({ size: "1080x1920", fatColour: "#7DB33F" });
  });

  it("sends a JSON weapon value as JSON", () => {
    const weapon = [{ item: "Revolver", cards: ["Yank", "TimeBomb"], round: "Hook", build: [{ step: "laser" }, { step: "slow", speed: 4 }] }];
    const { parameters, errors } = toParameters(specs, { ...untouched(), fatHolds: JSON.stringify(weapon) });
    expect(parameters).toEqual({ fatHolds: weapon });
    expect(errors).toEqual({});
  });

  it("sends tuning typed as JSON, and nothing for tuning left empty", () => {
    expect(toParameters(specs, { ...untouched(), tuning: '{"characterHeight": 2.1}' }).parameters).toEqual({ tuning: { characterHeight: 2.1 } });
    expect(toParameters(specs, { ...untouched(), tuning: "  " }).parameters).toEqual({});
  });

  it("sends an empty text when the default was cleared", () => {
    expect(toParameters(specs, { ...untouched(), title: "" }).parameters).toEqual({ title: "" });
  });

  it("reports bad JSON as that field's error and leaves the field out", () => {
    const { parameters, errors } = toParameters(specs, { ...untouched(), apart: 2, fatHolds: '[{"item": ' });
    expect(Object.keys(errors)).toEqual(["fatHolds"]);
    expect(errors.fatHolds).toMatch(/JSON/);
    expect(parameters).toEqual({ apart: 2 });
  });

  it("reports a time that isn't a number", () => {
    const { errors } = toParameters(specs, { ...untouched(), fatRight: "6.5, soon" });
    expect(errors.fatRight).toMatch(/soon/);
  });

  it("reports a size and a colour that aren't written the way the kind says", () => {
    const { errors } = toParameters(specs, { ...untouched(), size: "big", fatColour: "red" });
    expect(errors.size).toMatch(/WIDTHxHEIGHT/);
    expect(errors.fatColour).toMatch(/#RRGGBB/);
  });

  it("reports a number typed as something else", () => {
    expect(toParameters(specs, { ...untouched(), apart: "two" }).errors.apart).toMatch(/number/i);
  });

  it("takes the initial value for a field the form has no value for yet", () => {
    expect(toParameters(specs, {})).toEqual({ parameters: {}, errors: {} });
  });
});

describe("isChanged", () => {
  it("is true for a value that would be sent, or that doesn't parse", () => {
    const s = spec("apart", { kind: "number" }, { default: 1.6 });
    expect(isChanged(s, 1.6)).toBe(false);
    expect(isChanged(s, 2)).toBe(true);
    expect(isChanged(spec("fatRight", { kind: "times" }), "x")).toBe(true);
  });
});

describe("defaultHint", () => {
  it("writes the default of a kind whose empty field films with it", () => {
    expect(defaultHint(spec("apart", { kind: "number" }, { default: 1.6 }))).toBe("1.6");
    expect(defaultHint(spec("size", { kind: "size" }, { default: "1920x1080" }))).toBe("1920x1080");
    expect(defaultHint(spec("fatColour", { kind: "colour" }, { default: "#7DB33F" }))).toBe("#7DB33F");
    expect(defaultHint(spec("blast", { kind: "entry", of: "item" }, { default: "Grenade" }))).toBe("Grenade");
    expect(defaultHint(spec("fatHolds", { kind: "values", name: "weapon" }, { default: [{ item: "Revolver" }] }))).toBe('[{"item":"Revolver"}]');
  });

  it("writes an entry's default as its title when it is given a way to", () => {
    const blast = spec("blast", { kind: "entry", of: "item" }, { default: "Grenade" });
    expect(defaultHint(blast, (id) => (id === "Grenade" ? "Frag grenade" : id))).toBe("Frag grenade");
  });

  it("cuts a long JSON default short", () => {
    const hint = defaultHint(spec("tuning", { kind: "tuning" }, { default: { characterHeight: 2.1, note: "x".repeat(200) } }));
    expect(hint?.length).toBeLessThanOrEqual(61);
    expect(hint?.endsWith("…")).toBe(true);
  });

  it("is null without a default, and for a kind whose empty field sends a value", () => {
    expect(defaultHint(spec("apart", { kind: "number" }))).toBeNull();
    expect(defaultHint(spec("blast", { kind: "entry", of: "item" }, { default: null }))).toBeNull();
    expect(defaultHint(spec("tuning", { kind: "tuning" }, { default: "" }))).toBeNull();
    expect(defaultHint(spec("title", { kind: "text" }, { default: "UN-DE-CA" }))).toBeNull();
    expect(defaultHint(spec("on", { kind: "boolean" }, { default: true }))).toBeNull();
    expect(defaultHint(spec("fatRight", { kind: "times" }, { default: [6.5] }))).toBeNull();
    expect(defaultHint(spec("glyphs", { kind: "entries", of: "mechanism" }, { default: ["Lash"] }))).toBeNull();
  });
});

describe("isEmptied", () => {
  it("is true for an empty field of a parameter whose default it will film with", () => {
    const blast = spec("blast", { kind: "entry", of: "item" }, { default: "Grenade" });
    expect(isEmptied(blast, "")).toBe(true);
    expect(isEmptied(blast, "Bullet")).toBe(false);
    expect(isEmptied(blast, "Grenade")).toBe(false);
    expect(isEmptied(spec("apart", { kind: "number" }, { default: 1.6 }), "")).toBe(true);
    expect(isEmptied(spec("tuning", { kind: "tuning" }, { default: { a: 1 } }), "  ")).toBe(true);
  });

  it("is false when there is no default to film with, or empty is a value", () => {
    expect(isEmptied(spec("apart", { kind: "number" }), "")).toBe(false);
    expect(isEmptied(spec("title", { kind: "text" }, { default: "UN-DE-CA" }), "")).toBe(false);
    expect(isEmptied(spec("fatRight", { kind: "times" }, { default: [6.5] }), "")).toBe(false);
  });
});

describe("kindLabel", () => {
  it("says what a field takes", () => {
    expect(kindLabel({ kind: "number", min: 0, max: 10, unit: "m" })).toBe("number, 0 to 10 m");
    expect(kindLabel({ kind: "integer", min: 1 })).toBe("whole number, at least 1");
    expect(kindLabel(holdable)).toBe("list of item, holdable, up to 2");
    expect(kindLabel({ kind: "entry", of: "item", tag: "round" })).toBe("one item, round");
    expect(kindLabel({ kind: "values", name: "weapon", max: 2 })).toBe("list of weapon, up to 2");
    expect(kindLabel({ kind: "times" })).toBe("times in seconds");
    expect(kindLabel({ kind: "size" })).toBe("WIDTHxHEIGHT");
  });
});

describe("leaveOutDefaults", () => {
  const specs = [
    spec("seconds", { kind: "number" }, { default: 10 }),
    spec("explosive", { kind: "choices", options }, { default: ["fat", "hidden"] }),
    spec("fatHolds", { kind: "values", name: "weapon", max: 2 }, { default: [{ item: "Revolver" }] }),
    spec("fatRight", { kind: "times" }),
    spec("tuning", { kind: "tuning" }),
  ];

  it("sends only what differs from what the recipe does on its own", () => {
    expect(leaveOutDefaults(specs, { seconds: 10, explosive: ["hidden", "fat"], fatHolds: [{ item: "Revolver" }], fatRight: [], tuning: {} })).toEqual({});
    expect(leaveOutDefaults(specs, { seconds: 12, fatHolds: [], fatRight: [6.5] })).toEqual({ seconds: 12, fatHolds: [], fatRight: [6.5] });
  });

  it("compares with the defaults as the editor read them, when it gives them", () => {
    expect(leaveOutDefaults(specs, { fatHolds: [{ item: "Revolver" }] }, { fatHolds: "Revolver" })).toEqual({ fatHolds: [{ item: "Revolver" }] });
    expect(leaveOutDefaults(specs, { fatHolds: [{ item: "Bat" }] }, { fatHolds: [{ item: "Bat" }] })).toEqual({});
  });
});

describe("sameValue", () => {
  it("takes the same choices in any order, and nothing in any form, as the same", () => {
    expect(sameValue(spec("explosive", { kind: "choices", options }), ["fat", "hidden"], ["hidden", "fat"])).toBe(true);
    expect(sameValue(spec("fatRight", { kind: "times" }), [], undefined)).toBe(true);
    expect(sameValue(spec("tuning", { kind: "tuning" }), {}, null)).toBe(true);
    expect(sameValue(spec("fatRight", { kind: "times" }), [6.5], [6.5, 7])).toBe(false);
  });
});
