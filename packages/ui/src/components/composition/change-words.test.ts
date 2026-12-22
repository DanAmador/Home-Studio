import { describe, expect, it } from "vitest";
import { changeWords } from "./change-words";

/** A change Claude made, in the owner's words: cues by their kind, moments by their words. Pure. */

describe("a change chip's words", () => {
  it("name a cue Claude placed by its kind", () => {
    expect(changeWords("cue graph-scene-20261006-211730-caption-1")).toBe("Caption");
    expect(changeWords("cue intro-zoom-mv6trn68")).toBe("Zoom");
  });

  it("name a moment a cue was held to by its words", () => {
    expect(changeWords('graph-scene-20261006-211730-caption-1\'s start held to moment:graph-scene-20261006-211730/beat:zoom-in services#1/start+0 ("zoom-in services")')).toBe(
      "Caption's start held to ◆ zoom-in services",
    );
  });

  it("leave what they don't know as the history says it", () => {
    expect(changeWords("cut 1.00 s at 9.40")).toBe("Cut 1.00 s at 9.40");
    expect(changeWords("graph-scene-20261007-110826 moved to 1")).toBe("Graph-scene-20261007-110826 moved to 1");
  });
});
