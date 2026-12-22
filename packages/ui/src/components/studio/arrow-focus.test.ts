import { describe, expect, it } from "vitest";
import { arrowTarget } from "./arrow-focus";

describe("arrowTarget", () => {
  const lefts = [200, 0, 100]; // DOM order differs from reading order
  it("moves right and left in reading order", () => {
    expect(arrowTarget(lefts, 1, "ArrowRight")).toBe(2);
    expect(arrowTarget(lefts, 2, "ArrowRight")).toBe(0);
    expect(arrowTarget(lefts, 0, "ArrowLeft")).toBe(2);
  });
  it("stops at the ends and ignores other keys", () => {
    expect(arrowTarget(lefts, 1, "ArrowLeft")).toBeNull();
    expect(arrowTarget(lefts, 0, "ArrowRight")).toBeNull();
    expect(arrowTarget(lefts, 0, "Enter")).toBeNull();
    expect(arrowTarget(lefts, -1, "ArrowRight")).toBeNull();
  });
});
