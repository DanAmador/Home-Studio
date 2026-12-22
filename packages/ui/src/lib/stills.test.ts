import { describe, expect, it } from "vitest";
import { stillSaid, stillUrl, wantsStill } from "./hyperframes";

describe("which items HomeStudio takes a picture of", () => {
  it("is a block with no preview at all, or a video and no poster", () => {
    expect(wantsStill({ type: "block" })).toBe(true);
    expect(wantsStill({ type: "block", preview: { video: "v.mp4" } })).toBe(true);
  });

  it("is not a block that has a poster, whether or not it has a video", () => {
    expect(wantsStill({ type: "block", preview: { poster: "p.jpg" } })).toBe(false);
    expect(wantsStill({ type: "block", preview: { video: "v.mp4", poster: "p.jpg" } })).toBe(false);
  });

  it("is never a component, which is an effect with nothing to take a picture of on its own", () => {
    expect(wantsStill({ type: "component" })).toBe(false);
  });
});

describe("what a tile says of a picture HomeStudio took", () => {
  it("says it is HomeStudio's, and whether it is there, being made or could not be", () => {
    expect(stillSaid("ready")).toContain("HomeStudio took");
    expect(stillSaid("making")).toContain("is taking a picture");
    expect(stillSaid(undefined)).toBe(stillSaid("making"));
    expect(stillSaid("none")).toContain("could not take");
  });

  it("serves the picture by the block's name, kept whole", () => {
    expect(stillUrl("bar-chart-race")).toBe("/api/hyperframes/stills/bar-chart-race/picture");
  });
});
