import { describe, expect, it } from "vitest";
import { casesOfShots, type ShotOfRecipe } from "../src/cases";

const shot = (over: Partial<ShotOfRecipe>): ShotOfRecipe => ({ id: "s", group: null, case: null, recipe: "cover", parameters: { seconds: 10 }, filmedAt: "2026-10-05T10:00:00.000Z", ...over });

describe("cases of shots", () => {
  it("makes a shot of an experiment a case of it, and a shot filmed alone a case of <recipe>-shots, with every value it was filmed with", () => {
    const { save, left } = casesOfShots([
      shot({ id: "cover-proof/a-home-run", group: "cover-proof", case: "a-home-run", parameters: { bulkyHolds: [{ item: "Bat" }] } }),
      shot({ id: "cover-20261003-005322" }),
      shot({ id: "range-hook", recipe: "range", parameters: { round: "Hook" } }),
    ]);
    expect(left).toEqual([]);
    expect(save.map((s) => [s.name, s.experiment.recipe, s.experiment.cases!.map((c) => c.name)])).toEqual([
      ["cover-proof", "cover", ["a-home-run"]],
      ["cover-shots", "cover", ["cover-20261003-005322"]],
      ["range-shots", "range", ["range-hook"]],
    ]);
    expect(save[0]!.experiment.cases![0]!.set).toEqual({ bulkyHolds: [{ item: "Bat" }] });
    expect(save[0]!.from).toEqual({ "a-home-run": "cover-proof/a-home-run" });
  });

  it("names a case after its folder's slug when a producer's own experiment named it with `_` or `.`", () => {
    const { save, left } = casesOfShots([shot({ id: "turn-height-loadout/character-height-1.6_loadout-bat", group: "turn-height-loadout", case: "character-height-1.6_loadout-bat" })]);
    expect(left).toEqual([]);
    expect(save[0]!.from).toEqual({ "character-height-1-6-loadout-bat": "turn-height-loadout/character-height-1.6_loadout-bat" });
  });

  it("keeps the newest shot's values for a case filmed more than once", () => {
    const { save } = casesOfShots([
      shot({ id: "cover-proof/a", group: "cover-proof", case: "a", parameters: { seconds: 1 }, filmedAt: "2026-10-01T00:00:00.000Z" }),
      shot({ id: "cover-proof/a-2", group: "cover-proof", case: "a", parameters: { seconds: 2 }, filmedAt: "2026-10-05T00:00:00.000Z" }),
    ]);
    expect(save[0]!.experiment.cases).toEqual([{ name: "a", set: { seconds: 2 } }]);
    expect(save[0]!.from).toEqual({ a: "cover-proof/a-2" });
  });

  it("leaves out, and says why, a shot of no recipe it knows and one of another recipe than the rest of its group", () => {
    const { save, left } = casesOfShots([
      shot({ id: "ui-revolver", recipe: null }),
      shot({ id: "mixed/x", group: "mixed", case: "x" }),
      shot({ id: "mixed/y", group: "mixed", case: "y" }),
      shot({ id: "mixed/z", group: "mixed", case: "z", recipe: "range" }),
    ]);
    expect(save.map((s) => [s.name, s.experiment.cases!.length])).toEqual([["mixed", 2]]);
    expect(left).toEqual([
      { id: "ui-revolver", why: "no recipe the producer describes made it" },
      { id: "mixed/z", why: "filmed by range, not cover like the rest of mixed" },
    ]);
  });
});
