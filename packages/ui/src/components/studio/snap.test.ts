import { describe, expect, it } from "vitest";
import { snapShift } from "./snap";

describe("snapping a drag (HomeStudio#102)", () => {
  it("lands the edge nearest a point on it, within reach, and says where", () => {
    // A cue from 10 to 20 dragged 28.6 frames: its end (48.6) is 1.4 from 50, its start (38.6) 2.4 from 41.
    expect(snapShift([10, 20], 28.6, [41, 50, 90], 3)).toEqual({ by: 30, at: 50 });
    // Out of reach it moves by whole frames.
    expect(snapShift([10, 20], 12.4, [40, 90], 3)).toEqual({ by: 12, at: null });
    // A lone edge dragged by hand: by 0, from where it is.
    expect(snapShift([101.5], 0, [100, 110], 3)).toEqual({ by: -1.5, at: 100 });
    expect(snapShift([10], 5, [], 3)).toEqual({ by: 5, at: null });
  });
});
