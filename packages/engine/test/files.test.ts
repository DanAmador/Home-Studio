import { describe, expect, it } from "vitest";
import { parseRange } from "../src/files";

describe("parseRange", () => {
  it("serves the whole file when there is no usable Range header", () => {
    expect(parseRange(undefined, 100)).toBeNull();
    expect(parseRange("items=0-5", 100)).toBeNull();
    expect(parseRange("bytes=0-5,10-15", 100)).toBeNull();
    expect(parseRange("bytes=-", 100)).toBeNull();
  });

  it("reads from, to and suffix ranges, as <video> sends them", () => {
    expect(parseRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=50-5000", 100)).toEqual({ start: 50, end: 99 });
    expect(parseRange("bytes=-5000", 100)).toEqual({ start: 0, end: 99 });
  });

  it("refuses ranges that start past the end or run backwards", () => {
    expect(parseRange("bytes=100-", 100)).toBe("unsatisfiable");
    expect(parseRange("bytes=20-10", 100)).toBe("unsatisfiable");
    expect(parseRange("bytes=-0", 100)).toBe("unsatisfiable");
  });
});
