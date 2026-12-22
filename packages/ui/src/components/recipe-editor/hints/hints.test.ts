import { describe, expect, it } from "vitest";
import { cover, spec } from "../__fixtures__/cover";
import { genericHints, hintsFor, registerHints } from ".";

describe("a recipe's hints", () => {
  it("come from what it declares first, then its producer module's hints, then the generic reading", () => {
    registerHints("words-module", { words: (s) => (s.name === "fatRight" ? { label: "From the module" } : null), globalLane: "camera" });
    const read = hintsFor("words-module", cover);
    expect(read.lanes(cover).map((l) => l.id)).toEqual(["fat", "bulky", "hidden", "stage", "camera"]);
    expect(read.words!(spec("fatRight"), {}, null)?.label).toBe("From the module");
    // Cover declares its main group, so the module's guess gives way.
    expect(read.globalLane).toBe("stage");
  });

  it("read a producer with neither declarations nor a module the generic way", () => {
    const bare = { ...cover, groups: undefined, events: undefined, aliases: undefined, parameters: cover.parameters.map(({ group: _group, ...rest }) => rest) };
    expect(hintsFor("no-module", bare).lanes(bare)).toEqual(genericHints.lanes(bare));
    expect(hintsFor("no-module", bare).events).toBeUndefined();
  });

  it("take a recipe's older names and its tuning knobs' catalog kind from what it declares", () => {
    const declared = { ...cover, aliases: ["itch-cover"], parameters: [...cover.parameters, { name: "tuning", type: { kind: "tuning" as const, knobs: "tuningKnob" } }] };
    expect(hintsFor("no-module", declared)).toMatchObject({ recipeAliases: { "itch-cover": "cover" }, tuningKind: "tuningKnob" });
  });
});
