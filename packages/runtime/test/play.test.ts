import { describe, expect, it } from "vitest";
import { footageFrame } from "../src/camera";

describe("a scene second's frame of its footage (HomeStudio#102)", () => {
  it("is where the scene starts in its footage plus the second at its speed, held to the footage's frames", () => {
    expect(footageFrame(0, { head: 0, rate: 1, fps: 30 }, 89)).toBe(0);
    expect(footageFrame(1, { head: 0, rate: 1, fps: 30 }, 89)).toBe(30);
    expect(footageFrame(0.5, { head: 1, rate: 1, fps: 30 }, 89)).toBe(45);
    expect(footageFrame(0.5, { head: 1, rate: 2, fps: 30 }, 89)).toBe(60);
    expect(footageFrame(9, { head: 1, rate: 2, fps: 30 }, 89)).toBe(89);
    expect(footageFrame(-1, { head: 0, rate: 1, fps: 30 }, 89)).toBe(0);
  });
});
