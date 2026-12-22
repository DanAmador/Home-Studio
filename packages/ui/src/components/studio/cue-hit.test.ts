import { describe, expect, it } from "vitest";
import { cueAt, type Drawn } from "./cue-hit";

const words = (id: string, left: number, top: number, width: number, height: number): Drawn => ({ slot: "s", id, part: "words", left, top, width, height });
const box = (id: string, left: number, top: number, width: number, height: number): Drawn => ({ slot: "s", id, part: "box", left, top, width, height });

describe("cueAt", () => {
  it("finds the cue whose words hold the point", () => {
    expect(cueAt([words("cap", 600, 900, 700, 100)], 900, 950)).toEqual({ slot: "s", id: "cap" });
    expect(cueAt([words("cap", 600, 900, 700, 100)], 500, 950)).toBeNull();
  });

  it("takes the last drawn where two overlap", () => {
    expect(cueAt([words("under", 0, 0, 100, 100), words("over", 50, 50, 100, 100)], 75, 75)?.id).toBe("over");
  });

  it("takes a box along its edge, not what it frames inside", () => {
    const zoom = box("zoom", 100, 100, 400, 300);
    expect(cueAt([zoom], 110, 200)?.id).toBe("zoom");
    expect(cueAt([zoom], 300, 250)).toBeNull();
  });
});
