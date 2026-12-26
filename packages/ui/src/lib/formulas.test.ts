import { describe, expect, it } from "vitest";
import type { Formula, FormulaStep } from "@homestudio/contract/formulas";
import { accountOf, formulaCounts, formulaId, formulaSentence, madeOf, partSaid, partsOf, plainName, saveState, stepSaid, takenBy } from "./formulas";

const scene = (slot: string, extra: { block?: string; components?: string[] } = {}) => ({ slot, ...extra });
const cut = (...scenes: ReturnType<typeof scene>[]) => ({ shotsInOrder: scenes.map((s, i) => ({ start: i * 3, seconds: 3, ...s })) }) as never;

const formula = (applications: Formula["applications"]): Formula => ({ id: "opener", name: "Opener", from: "devlog", savedAt: "2026-10-23T00:00:00Z", applications });

const titleThenEnd = formula([
  { kind: "block", block: "title-card", at: 0, seconds: 3, values: { title: "Hello", subtitle: "World" } },
  { kind: "component", component: "grain-overlay", to: { application: 0 } },
  { kind: "block", block: "end-card", at: 9, seconds: 4, fit: "whole" },
]);

describe("madeOf and saveState", () => {
  it("counts the blocks and the components its scenes say, and nothing a scene does not say", () => {
    const made = madeOf(cut(scene("a", { block: "title-card", components: ["grain-overlay"] }), scene("b"), scene("c", { components: ["shimmer-sweep"] })));
    expect(made.blocks).toBe(1);
    expect(made.components).toBe(2);
    expect(made.scenes.map((s) => s.slot)).toEqual(["a", "c"]);
  });

  it("offers no save for a composition made of none, and says why", () => {
    const state = saveState(cut(scene("a"), scene("b")));
    expect(state.can).toBe(false);
    expect(!state.can && state.why).toContain("Nothing here to save yet");
  });

  it("offers a save with the pieces in a line", () => {
    const state = saveState(cut(scene("a", { block: "title-card", components: ["grain-overlay"] }), scene("b", { block: "end-card" })));
    expect(state).toEqual({ can: true, words: "title card with grain overlay, then end card" });
  });
});

describe("formulaId and takenBy", () => {
  it("makes a name a file name as the store does, and nothing of a name with no letter or digit", () => {
    expect(formulaId("My Devlog Opener!")).toBe("my-devlog-opener");
    expect(formulaId("myOpener")).toBe("my-opener");
    expect(formulaId("  --  ")).toBeNull();
  });

  it("finds the formula a spelling of the name would replace", () => {
    expect(takenBy("OPENER", [titleThenEnd])?.id).toBe("opener");
    expect(takenBy("another", [titleThenEnd])).toBeUndefined();
  });
});

describe("what a formula is made of before it is applied", () => {
  it("puts a component under the block it was applied to, in order", () => {
    expect(formulaSentence(titleThenEnd)).toBe("title card with grain overlay, then end card");
    expect(formulaCounts(titleThenEnd)).toBe("2 blocks and 1 component");
  });

  it("finds a component on a scene no block made by the second it plays at, one piece for the scene", () => {
    const f = formula([
      { kind: "component", component: "grain-overlay", to: { at: 4, seconds: 2 } },
      { kind: "component", component: "shimmer-sweep", to: { at: 4, seconds: 2 } },
    ]);
    expect(partsOf(f)).toHaveLength(1);
    expect(formulaSentence(f)).toBe("the scene at 4 s with grain overlay and shimmer sweep");
    expect(formulaCounts(f)).toBe("2 components");
  });

  it("says a piece with its time, its components, its values and its fit", () => {
    const [title, end] = partsOf(titleThenEnd);
    expect(partSaid(title!)).toBe("title card at 0 s for 3 s, with grain overlay, 2 values of its own");
    expect(partSaid(end!)).toBe("end card at 9 s for 4 s, fitted whole");
  });

  it("says registry names as people do", () => {
    expect(plainName("bottom-up-letters")).toBe("bottom up letters");
  });
});

const step = (extra: Partial<FormulaStep>): FormulaStep => ({ application: 0, kind: "block", name: "title-card", ...extra });
const said = { id: "opener", name: "Opener" };

describe("what applying came to", () => {
  it("reads a changed: false answer as done, not as a failure", () => {
    const account = accountOf({ formula: said, changed: false, steps: [step({ slot: "title-card" }), step({ application: 1, kind: "component", name: "grain-overlay", slot: "title-card" })] }, "zz-b");
    expect(account.tone).toBe("settled");
    expect(account.headline).toBe("Nothing to do: zz-b already says what Opener says it is made of. Nothing was written and Undo has nothing new to take back.");
    expect(account.lines).toEqual(["Title card was there already (title-card).", "Grain overlay was there already (title-card)."]);
  });

  it("says what went in when something did", () => {
    const account = accountOf(
      {
        formula: said,
        changed: true,
        steps: [step({ slot: "title-card", placed: true, values: ["title", "subtitle"] }), step({ application: 1, kind: "component", name: "grain-overlay", slot: "title-card", applied: true }), step({ application: 2, name: "end-card", slot: "end-card" })],
      },
      "zz-b",
    );
    expect(account.tone).toBe("applied");
    expect(account.headline).toBe("Applied Opener to zz-b. Undo takes it back as one change.");
    expect(account.lines).toEqual(["Put title card in the video as title-card, wrote title, subtitle.", "Applied grain overlay to title-card.", "End card was there already (end-card)."]);
  });

  it("says a piece the cut had no place for, and that the rest went in regardless", () => {
    const account = accountOf({ formula: said, changed: true, steps: [step({ slot: "t", placed: true }), step({ application: 1, kind: "component", name: "grain-overlay", skipped: "no scene plays at 4 s" })] }, "zz-b");
    expect(account.tone).toBe("partly");
    expect(account.headline).toContain("except 1 piece");
    expect(account.lines[1]).toBe("Left out grain overlay: no scene plays at 4 s");
  });

  it("does not call a no-change answer with a piece left out the composition already saying it", () => {
    const account = accountOf({ formula: said, changed: false, steps: [step({ skipped: "no" })] }, "zz-b");
    expect(account.tone).toBe("none");
    expect(account.headline).toContain("could not be applied");
  });

  it("says values written on a scene that was there already", () => {
    expect(stepSaid(step({ slot: "t", values: ["title"] }))).toBe("Wrote title in title card (t).");
  });
});

describe("a formula that carries an overlay (HomeStudio#146)", () => {
  const withOverlay = {
    applications: [
      { kind: "block", block: "title-card", at: 0, seconds: 3, fit: "whole" },
      { kind: "component", component: "grain-overlay", to: { application: 0 } },
      { kind: "overlay", block: "lt-clean-bar", over: { application: 0 }, start: 1, seconds: 2 },
      { kind: "block", block: "end-card", at: 3, seconds: 2 },
    ],
  } as unknown as Formula;

  it("gathers an overlay under the scene it covers, apart from the components merged into it", () => {
    expect(partsOf(withOverlay)).toEqual([
      { name: "title-card", kind: "block", at: 0, seconds: 3, components: ["grain-overlay"], overlays: ["lt-clean-bar"], values: 0, fit: "whole" },
      { name: "end-card", kind: "block", at: 3, seconds: 2, components: [], overlays: [], values: 0 },
    ]);
  });

  it("says a block laid over a scene as over it and not as part of it, which is what it is", () => {
    expect(formulaSentence(withOverlay)).toBe("title card with grain overlay under lt clean bar, then end card");
    expect(partSaid(partsOf(withOverlay)[0]!)).toBe("title card at 0 s for 3 s, with grain overlay, under lt clean bar, fitted whole");
  });

  it("counts an overlay apart from the blocks put on the cut, being a block that does not become a scene", () => {
    expect(formulaCounts(withOverlay)).toBe("2 blocks and 1 component and 1 block over a scene");
  });

  it("says a mount in the words of a mount when the formula is applied", () => {
    expect(stepSaid({ application: 2, kind: "overlay", name: "lt-clean-bar", slot: "title-card-over", over: "title-card", mounted: true } as FormulaStep)).toBe("Laid lt clean bar over title-card.");
    // Found there already: the same "was there already" every other application answers.
    expect(stepSaid({ application: 2, kind: "overlay", name: "lt-clean-bar", over: "title-card" } as FormulaStep)).toBe("Lt clean bar was there already.");
  });

  it("gathers an overlay on a scene no block made under that scene, beside the components on it", () => {
    const loose = { applications: [{ kind: "overlay", block: "lt-clean-bar", over: { at: 6, seconds: 4 }, start: 1, seconds: 2 }, { kind: "component", component: "grain-overlay", to: { at: 6, seconds: 4 } }] } as unknown as Formula;
    expect(partsOf(loose)).toEqual([{ name: "the scene at 6 s", kind: "scene", at: 6, seconds: 4, components: ["grain-overlay"], overlays: ["lt-clean-bar"], values: 0 }]);
  });
});
