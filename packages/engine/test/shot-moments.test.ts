import { describe, expect, it } from "vitest";
import { defaultSync, syncedMediaStart } from "../src/compositions/shot-moments";

const m = (id: string, at: number, kind: "action" | "beat" | "mark" = "beat") => ({ id, kind, at, text: id });

describe("the moment a clip is cut on", () => {
  it("is the first event inside the stretch of its film it plays", () => {
    const moments = [m("event:hit:brute#1", 1), m("event:hit:stretch#1", 4.1), m("setting:faceOff#1", 4.5, "action")];
    expect(defaultSync(moments, { mediaStart: 3.917, rate: 1, duration: 2 })).toBe("event:hit:stretch#1");
    expect(defaultSync(moments, { mediaStart: 10, rate: 1, duration: 2 })).toBeNull();
    // Marks aren't something a refilm keeps the same.
    expect(defaultSync([m("mark:m1", 4, "mark")], { mediaStart: 3, rate: 1, duration: 2 })).toBeNull();
  });
});

describe("a swap kept in sync", () => {
  it("moves the media start so the new film's moment plays at the old one's second", () => {
    const old = [m("event:hit:stretch#1", 4.133)];
    const next = [m("event:hit:stretch#1", 3.8)];
    expect(syncedMediaStart(old, next, "event:hit:stretch#1", 3.917)).toEqual({ mediaStart: 3.584, synced: true, note: null });
  });

  it("keeps the in-point and says why when the new film hasn't the moment, or it would start before the film", () => {
    expect(syncedMediaStart([m("event:hit:stretch#1", 4)], [], "event:hit:stretch#1", 3.9)).toEqual({ mediaStart: 3.9, synced: false, note: "The new film has no event:hit:stretch#1, so its in-point stays." });
    expect(syncedMediaStart([m("event:x#1", 4)], [m("event:x#1", 0.5)], "event:x#1", 1)).toEqual({ mediaStart: 0, synced: false, note: "event:x#1 comes 2.500 s too early in the new film to keep its second; it plays from the film's start." });
  });
});
