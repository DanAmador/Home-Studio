import { afterEach, describe, expect, it, vi } from "vitest";
import { available, entriesOf, groupEntries, keycaps, type PaletteEntry } from "./palette-entries";
import type { KeyBinding } from "./use-studio-keys";

const binding = (over: Partial<KeyBinding> & { id: string }): KeyBinding => ({ takes: () => false, run: () => {}, ...over });

describe("entriesOf", () => {
  it("lists only the bindings with a label", () => {
    const entries = entriesOf([binding({ id: "palette", keys: "⌘K" }), binding({ id: "undo", label: "Undo", keys: "⌘Z", group: "Project" })]);
    expect(entries.map((e) => e.id)).toEqual(["undo"]);
    expect(entries[0]).toMatchObject({ label: "Undo", keys: "⌘Z", group: "Project" });
  });

  it("puts a binding that says no group under View", () => {
    expect(entriesOf([binding({ id: "format", label: "Next format" })])[0]!.group).toBe("View");
  });

  describe("running", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("runs a binding with a key press, and a variant with its own", () => {
      class FakeKey {
        constructor(
          public type: string,
          public init: KeyboardEventInit = {},
        ) {}
        get key() {
          return this.init.key;
        }
      }
      vi.stubGlobal("KeyboardEvent", FakeKey);
      const seen: (string | undefined)[] = [];
      const run = (e: KeyboardEvent) => void seen.push(e.key);
      const entries = entriesOf([
        binding({ id: "split", label: "Split", run }),
        binding({ id: "mark", label: "Mark", run, variants: [{ keys: "I", label: "Mark the in", event: { key: "i" } }, { keys: "O", label: "Mark the out", event: { key: "o" } }] }),
      ]);
      expect(entries.map((e) => e.id)).toEqual(["split", "mark:0", "mark:1"]);
      expect(entries.map((e) => e.label)).toEqual(["Split", "Mark the in", "Mark the out"]);
      for (const e of entries) e.run();
      expect(seen).toEqual([undefined, "i", "o"]);
    });
  });
});

describe("available", () => {
  const entry = (id: string, group: PaletteEntry["group"], can?: () => boolean): PaletteEntry => ({ id, group, label: id, can, run: () => {} });

  it("hides what doesn't apply now and groups the rest in the palette's order", () => {
    const groups = available([entry("cut", "Range", () => false), entry("words", "Words", () => true), entry("split", "Scenes"), entry("undo", "Project"), entry("step", "Playhead")]);
    expect(groups.map((g) => g.group)).toEqual(["Project", "Playhead", "Scenes", "Words"]);
  });

  it("asks again each time", () => {
    let range = false;
    const entries = [entry("cut", "Range", () => range)];
    expect(available(entries)).toEqual([]);
    range = true;
    expect(available(entries)[0]!.entries.map((e) => e.id)).toEqual(["cut"]);
  });
});

describe("keycaps", () => {
  it("splits modifiers from the key", () => {
    expect(keycaps("⌘Z")).toEqual([["⌘", "Z"]]);
    expect(keycaps("⇧I")).toEqual([["⇧", "I"]]);
    expect(keycaps("Esc")).toEqual([["Esc"]]);
  });
  it("splits alternatives", () => {
    expect(keycaps("I / O")).toEqual([["I"], ["O"]]);
    expect(keycaps("← →")).toEqual([["←"], ["→"]]);
    expect(keycaps("S / ⌘B")).toEqual([["S"], ["⌘", "B"]]);
  });
  it("writes ⌘ as Ctrl off a Mac", () => {
    expect(keycaps("⌘K", false)).toEqual([["Ctrl", "K"]]);
  });
});

describe("groupEntries", () => {
  it("lists Group and Ungroup under Scenes, each running its own", () => {
    const ran: string[] = [];
    const entries = groupEntries(
      [
        { kind: "group", slots: ["round3-a", "round3-b"], label: "Group 2 scenes" },
        { kind: "ungroup", slot: "round3", label: "Ungroup round3" },
      ],
      (a) => ran.push(a.kind),
    );
    expect(entries.map((e) => [e.id, e.group, e.label])).toEqual([
      ["group", "Scenes", "Group 2 scenes"],
      ["ungroup", "Scenes", "Ungroup round3"],
    ]);
    for (const e of entries) e.run();
    expect(ran).toEqual(["group", "ungroup"]);
  });
});
