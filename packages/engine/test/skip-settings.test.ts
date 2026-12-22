import type { Problem } from "@homestudio/contract";
import { describe, expect, it } from "vitest";
import { skipRefusedSettings } from "../src/skip-settings";

const bad = (parameter: string | null, message: string): Problem => ({ code: parameter ? "invalid_parameter" : "unknown_recipe", parameter, message });

describe("skipRefusedSettings", () => {
  it("takes a hold naming an item the game no longer has out of its list, keeping the rest", () => {
    const out = skipRefusedSettings(
      { fatHolds: [{ item: "Revolver" }, { item: "Bat" }], seconds: 10 },
      [bad("fatHolds", "fatHolds: no item tagged holdable has the id 'Revolver'.")],
    );
    expect(out?.parameters).toEqual({ fatHolds: [{ item: "Bat" }], seconds: 10 });
    expect(out?.skipped).toHaveLength(1);
  });

  it("takes a removed card off a hold without dropping the hold", () => {
    const out = skipRefusedSettings({ gunnerHolds: [{ item: "Pistol", cards: ["TimeBomb", "Blast"] }] }, [bad("gunnerHolds", "gunnerHolds: no weaponCard has the id 'TimeBomb'.")]);
    expect(out?.parameters).toEqual({ gunnerHolds: [{ item: "Pistol", cards: ["Blast"] }] });
  });

  it("handles a hold that names both a removed item and a removed card", () => {
    const out = skipRefusedSettings({ gunnerHolds: [{ item: "Revolver", cards: ["TimeBomb"] }], bruteHolds: [{ item: "BoomBat" }] }, [
      bad("bruteHolds", "bruteHolds: no item tagged holdable has the id 'BoomBat'."),
      bad("gunnerHolds", "gunnerHolds: no item tagged holdable has the id 'Revolver'."),
      bad("gunnerHolds", "gunnerHolds: no weaponCard has the id 'TimeBomb'."),
    ]);
    expect(out?.parameters).toEqual({ gunnerHolds: [], bruteHolds: [] });
  });

  it("takes a segment out of an old A+B string, and a plain matching value falls back to the default", () => {
    expect(skipRefusedSettings({ cards: "Stretch+Bulk" }, [bad("cards", "cards: no body has the id 'Bulk'.")])?.parameters).toEqual({ cards: "Stretch" });
    expect(skipRefusedSettings({ blast: "Nuke", seconds: 3 }, [bad("blast", "blast: no item has the id 'Nuke'.")])?.parameters).toEqual({ seconds: 3 });
  });

  it("drops a refused setting that names no id, so it falls back to the recipe's default", () => {
    expect(skipRefusedSettings({ seconds: 900, title: "x" }, [bad("seconds", "seconds must be at most 60.")])?.parameters).toEqual({ title: "x" });
  });

  it("can't help when a problem names no setting, or nothing would change", () => {
    expect(skipRefusedSettings({}, [bad(null, "arcade has no recipe called 'rooftop'.")])).toBeNull();
    expect(skipRefusedSettings({ seconds: 3 }, [bad("missing", "missing is required.")])).toBeNull();
    expect(skipRefusedSettings({ seconds: 3 }, [])).toBeNull();
  });
});
