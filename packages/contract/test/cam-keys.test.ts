import { describe, expect, it } from "vitest";
import { camKeys, camLook, lookText, lookWords, withLook } from "../src/cam-keys";

describe("a game's cam", () => {
  it("reads t:who/back/up/bearing/blend, keys joined by +, bodies by &", () => {
    expect(camKeys("3.917:brute&stretch/4.6/1.7/-15/0+7.28:gunner/5/2/90/0.5")).toEqual([
      { at: 3.917, who: ["brute", "stretch"], back: 4.6, up: 1.7, bearing: -15, blend: 0, text: "3.917:brute&stretch/4.6/1.7/-15/0" },
      { at: 7.28, who: ["gunner"], back: 5, up: 2, bearing: 90, blend: 0.5, text: "7.28:gunner/5/2/90/0.5" },
    ]);
    expect(camKeys(undefined)).toEqual([]);
    expect(camKeys(42)).toEqual([]);
  });

  it("reads the look after the blend, and leaves a key without one looking at the bodies it frames", () => {
    expect(camKeys("0:all/14/7/0/0")[0]!.look).toBeUndefined();
    expect(camKeys("0:all/14/7/0/0/")[0]!.look).toBeUndefined();
    expect(camKeys("0:all/14/7/0/0/@brute")[0]!.look).toEqual({ kind: "body", who: "brute" });
    expect(camKeys("0:all/14/7/0/0/1.6")[0]!.look).toEqual({ kind: "height", metres: 1.6 });
    expect(camKeys("0:all/14/7/0/0/ 7.5, -3 ")[0]!.look).toEqual({ kind: "point", x: 7.5, z: -3 });
  });

  it("gives up a step's time and bodies even where its numbers don't parse, and never throws", () => {
    expect(camKeys("2:brute/wide/7/0/0")).toEqual([{ at: 2, who: ["brute"], up: 7, bearing: 0, blend: 0, text: "2:brute/wide/7/0/0" }]);
    expect(camKeys("soon:brute/4/7/0/0")).toEqual([]);
    expect(camKeys("0:/14/7/0/0")).toEqual([]);
    expect(camKeys("")).toEqual([]);
  });

  it("reads a look in words, and refuses one that is neither a body, a height nor a point", () => {
    expect(camLook("chest")).toBeUndefined();
    expect(camLook("1,2,3")).toBeUndefined();
    expect(camLook("@")).toBeUndefined();
    expect(lookText({ kind: "body", who: "brute" })).toBe("@brute");
    expect(lookText({ kind: "height", metres: 1.6 })).toBe("1.6");
    expect(lookText({ kind: "point", x: 7.5, z: -3 })).toBe("7.5,-3");
    expect(lookWords(undefined)).toBe("the bodies it frames");
    expect(lookWords({ kind: "height", metres: 1.6 })).toBe("1.6 m over the floor");
  });
});

describe("setting a cam key's look", () => {
  const cam = "0:all/14/7/0/0+4.5:brute&gunner/9/6/90/0.6";

  it("writes it onto that key only, leaving every other key's text exactly as it was", () => {
    expect(withLook(cam, 1, { kind: "body", who: "brute" })).toBe("0:all/14/7/0/0+4.5:brute&gunner/9/6/90/0.6/@brute");
    expect(withLook(cam, 0, { kind: "height", metres: 1.6 })).toBe("0:all/14/7/0/0/1.6+4.5:brute&gunner/9/6/90/0.6");
    expect(withLook(cam, 0, { kind: "point", x: 7.5, z: -3 })).toBe("0:all/14/7/0/0/7.5,-3+4.5:brute&gunner/9/6/90/0.6");
  });

  it("takes it away again, back to the text it had", () => {
    const set = withLook(cam, 1, { kind: "body", who: "brute" });
    expect(withLook(set, 1, null)).toBe(cam);
    expect(camKeys(withLook(set, 1, null))[1]!.look).toBeUndefined();
  });

  it("gives a key written with no blend the 0 it meant, since the look sits after it", () => {
    expect(withLook("0:all/14/7/0", 0, { kind: "height", metres: 2 })).toBe("0:all/14/7/0/0/2");
  });

  it("picks the key in clip order however the text orders them, and leaves cam alone past its end", () => {
    const back = "4.5:brute/9/6/90/0.6+0:all/14/7/0/0";
    expect(withLook(back, 0, { kind: "height", metres: 2 })).toBe("4.5:brute/9/6/90/0.6+0:all/14/7/0/0/2");
    expect(withLook(cam, 9, { kind: "height", metres: 2 })).toBe(cam);
    expect(withLook(cam, 0, null)).toBe(cam);
  });
});
