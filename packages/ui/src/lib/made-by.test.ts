import { describe, expect, it } from "vitest";
import { madeByLine, madeByTitle, madeByWho, runName } from "./made-by";

describe("the Made by line (352)", () => {
  it("says who: you, Claude by its tool and turn, a run with its node and prompt, HomeStudio, outside", () => {
    expect(madeByWho({ by: "person", at: "" })).toBe("you");
    expect(madeByWho({ by: "claude", at: "", tool: "set_about" })).toBe("Claude (set_about)");
    expect(madeByWho({ by: "claude", at: "", tool: "cut_words", turn: 3 })).toBe("Claude (cut_words, turn 3)");
    expect(madeByWho({ by: "claude", at: "" })).toBe("Claude");
    expect(madeByWho({ by: "run", at: "", run: "20261101-194351-comedian-set-14c1", item: "cut@bit:bits-12", node: "cut-bits@2.0.0" })).toBe("run comedian-set-14c1 · cut-bits@2.0.0");
    expect(madeByWho({ by: "run", at: "", run: "r1", item: "pick@run", promptHash: "a1b2c3d4e5" })).toBe("run r1 · pick@run · prompt a1b2c3");
    expect(madeByWho({ by: "engine", at: "" })).toBe("HomeStudio");
  });

  it("is one line with when, a verb of its own, and says so for what was made before it was kept", () => {
    expect(madeByLine({ by: "person", at: "2026-11-01T14:02:00" })).toBe("Made by you · 2026-11-01 14:02");
    expect(madeByLine({ by: "claude", at: "2026-11-01T14:02:00", tool: "save_brand" }, "Saved")).toBe("Saved by Claude (save_brand) · 2026-11-01 14:02");
    expect(madeByLine({ by: "outside", at: "2026-11-01T14:02:00" })).toBe("Made outside HomeStudio · 2026-11-01 14:02");
    expect(madeByLine(undefined)).toBe("Made before HomeStudio kept who made it");
    expect(madeByLine(null, "Set")).toBe("Set before HomeStudio kept who made it");
  });

  it("keeps the run's whole id, its item and the whole prompt hash for the tooltip", () => {
    expect(runName("20261101-194351-comedian-set-14c1")).toBe("comedian-set-14c1");
    expect(runName("not-a-run-id")).toBe("not-a-run-id");
    expect(madeByTitle({ by: "run", at: "t", run: "20261101-194351-x", item: "cut@run", node: "n@1", promptHash: "abcdef0123" })).toBe("t\nrun 20261101-194351-x\nitem cut@run\nnode n@1\nprompt abcdef0123");
  });
});
