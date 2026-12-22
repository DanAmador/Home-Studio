import { describe, expect, it } from "vitest";
import { clipsOf, framesOf, nudge, nudged, secondsOf, signed } from "./sync-review";

const v = { kind: "offsets" as const, id: "o", data: { reference: "g/r.m4a", clips: [{ recording: "g/a.mp4", offset_s: 1.24, confidence: 0.4 }, { recording: "g/b.wav", offset_s: -7.3, confidence: 0.99 }] } };

describe("sync review", () => {
  it("converts frames and seconds at 25 fps", () => {
    expect(framesOf(1.24)).toBe(31);
    expect(secondsOf(25)).toBe(1);
  });
  it("nudges by whole frames", () => {
    expect(nudge(1.24, 1)).toBeCloseTo(1.28);
    expect(nudge(1.24, -10)).toBeCloseTo(0.84);
  });
  it("nudges one clip only and leaves the input alone", () => {
    const n = nudged(v, "g/a.mp4", 10);
    expect(clipsOf(n)[0]!.offset_s).toBeCloseTo(1.64);
    expect(clipsOf(n)[1]).toEqual(v.data.clips[1]);
    expect(n.data!.reference).toBe("g/r.m4a");
    expect(v.data.clips[0]!.offset_s).toBe(1.24);
  });
  it("signs the offset", () => {
    expect(signed(1.24)).toBe("+1.240 s");
    expect(signed(-7.3)).toBe("-7.300 s");
  });
});
