import { describe, expect, it } from "vitest";
import { stretchAt } from "./TryOnOneClip";

describe("stretchAt (581)", () => {
  it("marks a minute from a press, held inside the recording", () => {
    expect(stretchAt(30, 30.4, 600)).toEqual({ from: 30, to: 90 });
    expect(stretchAt(590, 590, 600)).toEqual({ from: 540, to: 600 });
    expect(stretchAt(10, 10, 40)).toEqual({ from: 0, to: 40 });
  });

  it("marks a drag either way, at most a minute from where it began", () => {
    expect(stretchAt(30, 75, 600)).toEqual({ from: 30, to: 75 });
    expect(stretchAt(30, 200, 600)).toEqual({ from: 30, to: 90 });
    expect(stretchAt(100, 20, 600)).toEqual({ from: 40, to: 100 });
  });
});
