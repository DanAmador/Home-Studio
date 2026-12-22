import { describe, expect, it } from "vitest";
import type { CatalogEntry, ValueTypeSpec } from "@homestudio/contract";
import { knobsOf, knobsText, offered, shortTitle, spotsOf, startOf, stepEntry, tuningKnobs } from "./knobs";

const entry = (kind: string, id: string, facts: Record<string, unknown> = {}, title = id): CatalogEntry => ({ kind, id, title, text: null, tags: [], facts, picture: null });

const vortex = entry("buildStep", "Vortex", {
  source: "card",
  at: ["lands", "card"],
  knobs: [
    { id: "0.module.blastRadius", title: "Explode Up · Blast Radius", type: "number", value: 5, min: 0.5, max: 20 },
    { id: "1.radius", title: "Within · Radius", type: "number", value: 5, dial: true },
    { id: "1.who", title: "Within · Who", type: "choice", value: "Players", options: ["Anybody", "Players"] },
    { id: "1.0.seconds", title: "Lash · Seconds", type: "number", value: 0.2, menu: false },
    { title: "no id, so not a knob" },
  ],
});
const revolver = entry("item", "Revolver", { knobs: [{ id: "launchers.speed", title: "Launchers · Speed", type: "number", value: 60 }, { id: "launchers.payload", title: "Launchers · Payload", type: "entry", of: "item", value: "Bullet" }] });
const knob = entry("tuningKnob", "jumpHeight", { type: "number", value: 1.2, min: 0, max: 4, header: "Jump" }, "Jump Height");

const weapon: ValueTypeSpec = {
  name: "weapon",
  fields: [
    { name: "item", type: { kind: "entry", of: "item", tag: "holdable" }, required: true },
    { name: "knobs", type: { kind: "tuning", from: "item" } },
  ],
};

describe("knobs", () => {
  it("reads an entry's knobs in tree order, dropping one without an id", () => {
    const knobs = knobsOf(vortex);
    expect(knobs.map((k) => k.id)).toEqual(["0.module.blastRadius", "1.radius", "1.who", "1.0.seconds"]);
    expect(knobs[2]).toMatchObject({ type: "choice", options: ["Anybody", "Players"], value: "Players" });
    expect(knobsOf(undefined)).toEqual([]);
  });

  it("offers the dials first and what the game's menu hides last, leaving out what is set", () => {
    expect(offered(knobsOf(vortex), { "0.module.blastRadius": 8 }).map((k) => k.id)).toEqual(["1.radius", "1.who", "1.0.seconds"]);
  });

  it("starts an added knob at its authored value", () => {
    const [blast, , who] = knobsOf(vortex);
    expect(startOf(blast!)).toBe(5);
    expect(startOf(who!)).toBe("Players");
    expect(startOf({ id: "x", title: "x", type: "boolean" })).toBe(false);
  });

  it("takes a tuning field's knobs from a catalog kind, or from the entry a sibling field picks", () => {
    const entries = [vortex, revolver, knob];
    expect(tuningKnobs({ knobs: "tuningKnob" }, entries, undefined)).toEqual([expect.objectContaining({ id: "jumpHeight", title: "Jump Height", min: 0, max: 4, on: "Jump" })]);
    expect(tuningKnobs({}, entries, undefined)).toBeNull();
    expect(tuningKnobs({ from: "item" }, entries, undefined, { type: weapon, value: { item: "revolver" } })!.map((k) => k.id)).toEqual(["launchers.speed", "launchers.payload"]);
    expect(tuningKnobs({ from: "item" }, entries, undefined, { type: weapon, value: {} })).toEqual([]);
  });

  it("lists a step's spots, default first, and finds its entry in any case", () => {
    expect(spotsOf(vortex)).toEqual(["lands", "card"]);
    expect(stepEntry([vortex], "vortex")).toBe(vortex);
  });

  it("titles a knob apart from what it sits on", () => {
    expect(shortTitle({ id: "1.radius", title: "Field · Radius", on: "Field", type: "number" })).toBe("Radius");
    expect(shortTitle({ id: "jumpHeight", title: "Jump Height", on: "Jump", type: "number" })).toBe("Jump Height");
  });

  it("writes changed knobs in a line by title", () => {
    expect(knobsText({ "1.radius": 6, "1.who": "Anybody" }, knobsOf(vortex))).toBe("Within · Radius 6, Within · Who Anybody");
    expect(knobsText({ "launchers.speed": 4 })).toBe("launchers.speed 4");
  });
});
