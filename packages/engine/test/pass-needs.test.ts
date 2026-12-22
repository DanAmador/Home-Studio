import { describe, expect, it } from "vitest";
import type { FramingElement, FramingScene } from "@homestudio/contract/api";
import { filmableAtSize, needsOf, passOutdated } from "../src/compositions/pass-needs";

describe("a clip filmable at a size", () => {
  it("is one whose film was made with a size parameter", () => {
    expect(filmableAtSize({ parameters: { size: "1920x1080", cam: "0:all/14/7/0/0" } })).toBe(true);
    expect(filmableAtSize({ parameters: { seconds: 3 } })).toBe(false);
    expect(filmableAtSize(null)).toBe(false);
  });
});

describe("a pass of a case", () => {
  it("is outdated when any of the case's own values differs from what the pass was filmed with", () => {
    const pass = { parameters: { seconds: 3, title: "DUEL", cam: "0:all/14/7/0/0", size: "2160x3840" } };
    expect(passOutdated({ seconds: 3, title: "DUEL", cam: "0:all/14/7/0/0" }, pass)).toBe(false);
    expect(passOutdated({ seconds: 3, title: "BRAWL", cam: "0:all/14/7/0/0" }, pass)).toBe(true);
    expect(passOutdated({ seconds: 3, title: "DUEL", bruteDamage: 200 }, pass)).toBe(true);
  });

  it("leaves out the values the pass sets itself", () => {
    const pass = { parameters: { title: "DUEL", size: "2160x3840", cam: "tall" } };
    expect(passOutdated({ title: "DUEL", size: "1920x1080", cam: "0:all/14/7/0/0" }, pass)).toBe(true);
    expect(passOutdated({ title: "DUEL", size: "1920x1080", cam: "0:all/14/7/0/0" }, pass, new Set(["size", "cam"]))).toBe(false);
    expect(passOutdated({ title: "BRAWL", size: "1920x1080" }, pass, new Set(["size"]))).toBe(true);
  });

  it("isn't outdated when the case's values aren't known (an unsaved case), or there's no pass", () => {
    expect(passOutdated(null, { parameters: { seconds: 3 } })).toBe(false);
    expect(passOutdated({ seconds: 3 }, null)).toBe(false);
  });
});

/** A footage element of a hand-built scene, with what framing says of it for 9x16. */
function footage(over: Partial<FramingElement> & { index: number; element: string }): FramingElement {
  return {
    kind: "footage",
    label: `#${over.element}`,
    shot: "alpha",
    ref: "t:fight/duel",
    media: "clip",
    shared: { target: null, pad: null },
    formats: {},
    film: { width: 1920, height: 1080 },
    regions: [],
    losesAction: { "9x16": [] },
    passes: { "9x16": false },
    needsPass: { "9x16": true },
    pass: { "9x16": null },
    ...over,
  };
}
const sceneOf = (slot: string, start: number, elements: FramingElement[]): FramingScene => ({ src: `compositions/${slot}.html`, slot, start, seconds: 4, elements });

describe("what a format needs", () => {
  const scenes = [
    sceneOf("fight", 0, [
      footage({ index: 0, element: "a", losesAction: { "9x16": [{ from: 2, to: 3 }] } }),
      footage({ index: 1, element: "b", losesAction: { "9x16": [{ from: 0.5, to: 1 }] } }),
      footage({ index: 2, element: "still", media: "still", shot: "poster", ref: "t:fight/poster", needsPass: { "9x16": false }, formats: { "9x16": { target: "p1" } } }),
    ]),
    sceneOf("rematch", 4, [
      footage({ index: 0, element: "c", losesAction: { "9x16": [{ from: 4.5, to: 5 }] } }),
      footage({ index: 1, element: "loose", shot: "beta", ref: null, needsPass: { "9x16": false }, losesAction: { "9x16": [{ from: 6, to: 7 }] } }),
    ]),
  ];

  it("lists game footage by case, a case once however many clips play it, and what is framed by crop", () => {
    expect(needsOf(scenes, "9x16")).toEqual({
      format: "9x16",
      footage: [
        {
          ref: "t:fight/duel",
          clips: [
            { slot: "fight", element: "a", label: "#a" },
            { slot: "fight", element: "b", label: "#b" },
            { slot: "rematch", element: "c", label: "#c" },
          ],
          state: "needs",
          pass: null,
          losesAction: [
            { from: 0.5, to: 1 },
            { from: 2, to: 3 },
            { from: 4.5, to: 5 },
          ],
        },
        { ref: "", clips: [{ slot: "rematch", element: "loose", label: "#loose" }], state: "uncased", pass: null, losesAction: [{ from: 6, to: 7 }] },
      ],
      crop: [
        { slot: "fight", element: "still", label: "#still", media: "still", target: "p1" },
        { slot: "rematch", element: "loose", label: "#loose", media: "clip", target: null },
      ],
    });
  });

  it("says a case's pass plays, or is outdated", () => {
    const withPass = (outdated: boolean) =>
      scenes.map((sc) => ({ ...sc, elements: sc.elements.map((e) => (e.ref === "t:fight/duel" ? { ...e, needsPass: { "9x16": outdated }, pass: { "9x16": { shot: "fight/duel-in-tall", outdated } } } : e)) }));
    expect(needsOf(withPass(false), "9x16").footage[0]).toMatchObject({ state: "plays", pass: "fight/duel-in-tall" });
    expect(needsOf(withPass(true), "9x16").footage[0]).toMatchObject({ state: "outdated", pass: "fight/duel-in-tall" });
  });

  it("never calls a pass outdated for a clip whose film has no size", () => {
    const odd = [sceneOf("fight", 0, [footage({ index: 0, element: "a", needsPass: { "9x16": false }, pass: { "9x16": { shot: "fight/duel-in-tall", outdated: true } } })])];
    expect(needsOf(odd, "9x16").footage[0]).toMatchObject({ state: "plays", pass: "fight/duel-in-tall" });
  });

  it("frames a cased clip whose film has no size by crop only", () => {
    const fixed = [sceneOf("fight", 0, [footage({ index: 0, element: "a", needsPass: { "9x16": false }, formats: { "9x16": { target: "p2" } } })])];
    expect(needsOf(fixed, "9x16")).toEqual({ format: "9x16", footage: [], crop: [{ slot: "fight", element: "a", label: "#a", media: "clip", target: "p2" }] });
  });
});
