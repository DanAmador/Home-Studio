import { describe, expect, it } from "vitest";
import { aspectLabel, formatBytes, formatDuration, relativeTime, shortDateTime, sizeLabel, timecode } from "./format";

describe("format", () => {
  it("writes a run's start as day, month and time", () => {
    expect(shortDateTime(new Date(2026, 10, 1, 12, 27).toISOString())).toBe("1 Nov 12:27");
    expect(shortDateTime("not a date")).toBe("not a date");
  });
  it("writes durations", () => {
    expect(formatDuration(10)).toBe("0:10");
    expect(formatDuration(75.4)).toBe("1:15");
    expect(formatDuration(3725)).toBe("1:02:05");
  });

  it("writes a frame as mm:ss:ff", () => {
    expect(timecode(0, 30)).toBe("00:00:00");
    expect(timecode(125, 30)).toBe("00:04:05");
    expect(timecode(30 * 61 + 7, 30)).toBe("01:01:07");
  });

  it("names the shapes a game films in", () => {
    expect(aspectLabel(1920, 1080)).toBe("16:9");
    expect(aspectLabel(1080, 1920)).toBe("9:16");
    expect(aspectLabel(3840, 2160)).toBe("16:9");
    expect(aspectLabel(1260, 1000)).toBe("5:4");
    expect(aspectLabel(2720, 2160)).toBe("5:4");
  });

  it("names the sizes", () => {
    expect(sizeLabel(3840, 2160)).toBe("4K");
    expect(sizeLabel(2160, 3840)).toBe("4K");
    expect(sizeLabel(1080, 1920)).toBe("1080p");
    expect(sizeLabel(1260, 1000)).toBe("1260×1000");
  });

  it("writes byte counts", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(5_476_127)).toBe("5.2 MB");
    expect(formatBytes(412 * 1024 ** 2)).toBe("412 MB");
  });

  it("says how long ago", () => {
    const now = Date.parse("2026-10-02T00:00:00Z");
    expect(relativeTime("2026-10-01T23:59:40Z", now)).toBe("just now");
    expect(relativeTime("2026-10-01T22:00:00Z", now)).toBe("2 h ago");
    expect(relativeTime("2026-09-30T00:00:00Z", now)).toBe("2 d ago");
  });
});
