import { describe, expect, it } from "vitest";
import { keptByCover, WHOLE_BELOW, showsWhole } from "../src/image-fit";

describe("what a cover crop keeps of a picture", () => {
  it("is the share of the picture left once its box's shape is filled: all of it in its own shape", () => {
    expect(keptByCover(1920, 1080, 1920, 1080)).toBe(1);
    expect(keptByCover(960, 540, 1920, 1080)).toBeCloseTo(1, 9);
  });

  it("is a third of a wide picture in a tall box, and the same of a tall picture in a wide one", () => {
    expect(keptByCover(1080, 1920, 1920, 1080)).toBeCloseTo(0.316, 3);
    expect(keptByCover(1920, 1080, 1080, 1920)).toBeCloseTo(0.316, 3);
  });
});

describe("when the whole picture is shown instead", () => {
  const fill = { fills: true, cover: true };

  it("is when a crop would keep less than the threshold of a picture that fills its box, and not otherwise", () => {
    expect(showsWhole({ ...fill, boxW: 1080, boxH: 1920, width: 1920, height: 1080 })).toBe(true);
    // 16:9 into a 4:3 box keeps 75%: left cropped.
    expect(showsWhole({ ...fill, boxW: 1440, boxH: 1080, width: 1920, height: 1080 })).toBe(false);
    expect(WHOLE_BELOW).toBeGreaterThan(0.5);
  });

  it("leaves a picture the author doesn't crop to its box alone", () => {
    expect(showsWhole({ fills: true, cover: false, boxW: 1080, boxH: 1920, width: 1920, height: 1080 })).toBe(false);
    expect(showsWhole({ fills: false, cover: true, boxW: 1080, boxH: 1920, width: 1920, height: 1080 })).toBe(false);
  });

  it("is always when asked for", () => {
    expect(showsWhole({ fills: false, cover: false, boxW: 100, boxH: 100, width: 100, height: 100, mode: "whole" })).toBe(true);
  });
});
