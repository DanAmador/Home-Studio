import { describe, expect, it } from "vitest";
import { frameOnChoice, frameOnOptions, lostIn, outsideTitleSafe, panRect, parseRect, rectTarget, wholeFilm, zoomRect } from "./framing";

const film = { width: 3840, height: 2160 };

describe("a format's framing box", () => {
  it("reads and writes rect targets, and nothing else", () => {
    expect(parseRect("rect:730,1533,1740,100")).toEqual([730, 1533, 1740, 100]);
    expect(parseRect("p1+p2")).toBeNull();
    expect(rectTarget([1.4, 2.6, 100, 50])).toBe("rect:1,3,100,50");
    expect(wholeFilm(film)).toBe("rect:0,0,3840,2160");
  });

  it("zooms round its centre and moves by its own size, staying inside the film", () => {
    expect(zoomRect([0, 0, 3840, 2160], 0.1, film)).toEqual([192, 108, 3456, 1944]);
    expect(zoomRect([0, 0, 3840, 2160], -0.5, film)).toEqual([0, 0, 3840, 2160]);
    expect(zoomRect([1000, 1000, 400, 200], 0.9, film)[2]).toBe(384);
    expect(panRect([100, 100, 1000, 500], 0.1, 0, film)).toEqual([200, 100, 1000, 500]);
    expect(panRect([100, 100, 1000, 500], -1, -1, film)).toEqual([0, 0, 1000, 500]);
  });
});

describe("Frame on", () => {
  it("offers Auto first, then everyone, each region of the film, and a hand-set box", () => {
    const el = { kind: "footage", regions: ["brute", "stretch"], film: { width: 1920, height: 1080 } } as never;
    expect(frameOnOptions(el).map((o) => [o.value, o.label])).toEqual([
      [null, "Auto"],
      ["all", "Everyone"],
      ["brute", "brute"],
      ["stretch", "stretch"],
      ["rect", "A box I set"],
    ]);
  });
});

describe("where a scene's crop loses the action", () => {
  it("joins its footage's spans in a format, in order", () => {
    const scene = { elements: [{ losesAction: { "9x16": [{ from: 3, to: 4 }] } }, { losesAction: { "9x16": [{ from: 1, to: 1.5 }] } }, { kind: "zoom" }] } as never;
    expect(lostIn(scene, "9x16")).toEqual([{ from: 1, to: 1.5 }, { from: 3, to: 4 }]);
    expect(lostIn(scene, "1x1")).toEqual([]);
    expect(lostIn(undefined, "9x16")).toEqual([]);
  });
});

describe("title-safe", () => {
  it("names the words whose box leaves the middle 80% of the frame", () => {
    expect(
      outsideTitleSafe(
        [
          { text: "SHRINK RAY", x: 200, y: 1500, w: 680, h: 120 },
          { text: "ROUND 3", x: 20, y: 40, w: 300, h: 60 },
        ],
        1080,
        1920,
      ),
    ).toEqual(["ROUND 3"]);
  });
});

describe("what a clip's Frame on shows", () => {
  const el = { regions: ["brute", "stretch"], film: { width: 1920, height: 1080 } };
  it("picks the option a target has, and says any other as it is, so Auto can reset it", () => {
    expect(frameOnChoice(el, null).picked).toBe("");
    expect(frameOnChoice(el, "brute").picked).toBe("brute");
    expect(frameOnChoice(el, "all").picked).toBe("all");
    expect(frameOnChoice(el, "rect:0,0,960,1080").picked).toBe("rect");
    const joined = frameOnChoice(el, "brute+stretch");
    expect(joined.picked).toBe("custom:brute+stretch");
    expect(joined.options.at(-1)).toEqual({ value: "custom:brute+stretch", label: "Custom: brute+stretch", disabled: true });
    expect(joined.options[0]).toEqual({ value: null, label: "Auto" });
    // A box with no film to nudge it in has no "A box I set": it shows as itself.
    expect(frameOnChoice({ regions: [], film: null }, "rect:0,0,10,10").picked).toBe("custom:rect:0,0,10,10");
  });
});
