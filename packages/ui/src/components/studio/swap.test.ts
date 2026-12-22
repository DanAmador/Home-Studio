import { describe, expect, it } from "vitest";
import type { CompositionShot } from "@homestudio/contract/api";
import { droppedCount, footageOfPick, stripGroups, varyFilm } from "./swap";

const c = (shot: string, group: "case" | "experiment" | "recipe", review: "new" | "kept" | "dropped" = "new") => ({ shot, group, review, producer: "t", ref: "", filmedAt: "", outdated: null, hasSync: true, playing: false });

describe("the Swap strip's groups", () => {
  it("keeps the engine's order, labels each group, and hides dropped shots until asked", () => {
    const all = [c("trail/open-2", "case"), c("trail/open", "case", "dropped"), c("trail/close", "experiment"), c("other/punch", "recipe")];
    expect(stripGroups(all, false).map((g) => [g.label, g.shots.map((s) => s.shot)])).toEqual([
      ["Films of this case", ["trail/open-2"]],
      ["Other cases", ["trail/close"]],
      ["Same recipe", ["other/punch"]],
    ]);
    expect(stripGroups(all, true)[0]!.shots.map((s) => s.shot)).toEqual(["trail/open-2", "trail/open"]);
    expect(stripGroups([], false)).toEqual([]);
  });

  it("counts the dropped shots the toggle would show", () => {
    expect(droppedCount([c("a/1", "case", "dropped"), c("a/2", "case"), c("b/1", "recipe", "dropped")])).toBe(2);
    expect(droppedCount([])).toBe(0);
  });
});

describe("what Vary opens", () => {
  it("is the case's newest film by when it was filmed, whatever shape the date is written in, else the film playing", () => {
    const at = (shot: string, filmedAt: string, group: "case" | "experiment" = "case", playing = false) => ({ ...c(shot, group), filmedAt, playing });
    // 23:00 at +02:00 is 21:00 UTC: older than 22:00 UTC, though it sorts after it as text.
    expect(varyFilm([at("a/3", "2026-10-06T23:00:00+02:00"), at("a/4", "2026-10-06T22:00:00.000Z")])?.shot).toBe("a/4");
    expect(varyFilm([at("b/1", "2026-10-07T00:00:00Z", "experiment"), at("a/1", "", "experiment", true)])?.shot).toBe("a/1");
  });
});

describe("the footage a picked clip plays", () => {
  const link = (ref: string, elements: { id: string; src: string }[]) => ({ ref, elements }) as never;
  const scenes = [
    { slot: "one", footage: [link("t:trail/open", [{ id: "open-v", src: "refs/shots/t/trail/open/clip.mp4" }])] },
    { slot: "two", footage: [link("t:unsaved/duel", [{ id: "duel-v", src: "refs/shots/t/unsaved/duel/clip.mp4" }])] },
  ] as unknown as CompositionShot[];
  it("is the case it names, else its scene's footage it is by id, else by src", () => {
    expect(footageOfPick(scenes, { slot: "one", ref: "t:trail/open", elements: [] })?.link.ref).toBe("t:trail/open");
    // Footage that names no case: found by the element's id, or its src.
    expect(footageOfPick(scenes, { slot: "two", ref: null, elements: [{ id: "duel-v", src: null }] })?.scene.slot).toBe("two");
    expect(footageOfPick(scenes, { slot: "two", ref: null, elements: [{ id: null, src: "refs/shots/t/unsaved/duel/clip.mp4" }] })?.link.ref).toBe("t:unsaved/duel");
    // Only in its own scene.
    expect(footageOfPick(scenes, { slot: "one", ref: null, elements: [{ id: "duel-v", src: null }] })).toBeNull();
    expect(footageOfPick(scenes, { slot: "two", ref: null, elements: [{ id: "logo", src: "logo.png" }] })).toBeNull();
  });
});
