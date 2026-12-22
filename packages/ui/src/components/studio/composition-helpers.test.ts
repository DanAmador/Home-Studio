import { describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { sceneAt, scenePlaying } from "./composition-helpers";

/** Where the playhead is: the scene that plays footage there, however deep, so a cue added at it lands in that scene. */

const flat = { shotsInOrder: [{ slot: "a", start: 0, seconds: 10 }, { slot: "b", start: 10, seconds: 10 }] } as unknown as CompositionDetail;
// round3 (20–40 s) holds round3-a (0–8 from it) and round3-b (8–20 from it).
const deep = {
  shotsInOrder: [
    { slot: "intro", start: 0, seconds: 20 },
    { slot: "round3", start: 20, seconds: 20, scenes: [{ slot: "round3-a", start: 0, seconds: 8 }, { slot: "round3-b", start: 8, seconds: 12 }] },
    { slot: "outro", start: 40, seconds: 5 },
  ],
} as unknown as CompositionDetail;

describe("the scene at the playhead", () => {
  it("is the scene inside the group that plays there", () => {
    expect(sceneAt(deep, 30)?.slot).toBe("round3-b");
    expect(sceneAt(deep, 21)?.slot).toBe("round3-a");
    expect(scenePlaying(deep, 30)?.slot).toBe("round3-b");
  });

  it("is the last one passed past the end, and the first before any, as before", () => {
    expect(sceneAt(deep, 99)?.slot).toBe("outro");
    expect(scenePlaying(deep, 99)).toBeUndefined();
    expect(sceneAt(deep, -1)?.slot).toBe("intro");
  });

  it("answers a flat cut as it did", () => {
    expect(sceneAt(flat, 10)?.slot).toBe("b");
    expect(sceneAt(flat, 9.999)?.slot).toBe("a");
    expect(scenePlaying(flat, 3)?.slot).toBe("a");
  });
});
