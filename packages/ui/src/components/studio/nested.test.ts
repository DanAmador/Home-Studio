import { describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { nestOf, studioPath } from "./nested";

/**
 * Going inside a scene that plays another composition (HomeStudio#115): the composition edited becomes
 * that one, while the open one keeps playing; the rest of the path goes inside the edited one's scenes. Pure.
 */

const details: Record<string, CompositionDetail> = {
  devlog: { name: "devlog", seconds: 20, shotsInOrder: [{ slot: "intro", start: 0, seconds: 4 }, { slot: "seg", start: 4, seconds: 6, composition: "segment" }] } as unknown as CompositionDetail,
  segment: { name: "segment", seconds: 8, shotsInOrder: [{ slot: "a", start: 0, seconds: 3 }, { slot: "inner", start: 3, seconds: 5, composition: "deep" }] } as unknown as CompositionDetail,
  deep: { name: "deep", seconds: 5, shotsInOrder: [{ slot: "d1", start: 0, seconds: 5 }] } as unknown as CompositionDetail,
};
const of = (name: string) => details[name];

describe("the composition edited", () => {
  it("is the open one while the path goes into none", () => {
    expect(nestOf("devlog", [], of)).toMatchObject({ target: "devlog", prefix: [], rest: [], offset: 0, seconds: 20, pending: false });
    expect(nestOf("devlog", ["intro"], of)).toMatchObject({ target: "devlog", prefix: [], rest: ["intro"] });
  });

  it("is the one a scene plays once the path goes into that scene, starting where the scene starts on the open one's axis and lasting as long as it plays there", () => {
    expect(nestOf("devlog", ["seg"], of)).toMatchObject({ target: "segment", prefix: ["seg"], rest: [], offset: 4, seconds: 6, chain: [{ name: "devlog", slot: null }, { name: "segment", slot: "seg" }] });
    expect(nestOf("devlog", ["seg", "a"], of)).toMatchObject({ target: "segment", prefix: ["seg"], rest: ["a"] });
    // Two levels down: held within what the level above plays (segment is trimmed to 6 s in devlog, so deep plays 3 s of its 5).
    expect(nestOf("devlog", ["seg", "inner"], of)).toMatchObject({ target: "deep", prefix: ["seg", "inner"], rest: [], offset: 7, seconds: 3 });
  });

  it("waits for a composition on the way down that isn't read yet", () => {
    expect(nestOf("devlog", ["seg", "inner"], (n) => (n === "deep" || n === "segment" ? undefined : of(n)))).toMatchObject({ target: "segment", pending: true });
  });

  it("is told to the engine as the open composition and the scenes down to it", () => {
    expect(studioPath(nestOf("devlog", ["seg", "inner", "d1"], of))).toEqual(["devlog", "seg", "inner"]);
    expect(studioPath(nestOf("devlog", [], of))).toBeUndefined();
  });
});

describe("a scene that plays a composition inside a group", () => {
  const grouped: Record<string, CompositionDetail> = {
    ...details,
    devlog: {
      name: "devlog",
      seconds: 20,
      shotsInOrder: [
        { slot: "intro", start: 0, seconds: 4 },
        { slot: "group", start: 4, seconds: 12, scenes: [{ slot: "g-a", start: 0, seconds: 5 }, { slot: "seg", start: 5, seconds: 7, composition: "segment" }] },
      ],
    } as unknown as CompositionDetail,
  };
  const at = (name: string) => grouped[name];

  it("is found through the group, starting where it starts on the open one's axis", () => {
    expect(nestOf("devlog", ["group", "seg"], at)).toMatchObject({ target: "segment", prefix: ["group", "seg"], rest: [], offset: 9, seconds: 7, chain: [{ name: "devlog", slot: null }, { name: "segment", slot: "seg" }] });
    expect(nestOf("devlog", ["group", "seg", "a"], at)).toMatchObject({ target: "segment", prefix: ["group", "seg"], rest: ["a"] });
  });

  it("stays in the open composition while the path only goes into groups and plain scenes", () => {
    expect(nestOf("devlog", ["group"], at)).toMatchObject({ target: "devlog", prefix: [], rest: ["group"] });
    expect(nestOf("devlog", ["group", "g-a"], at)).toMatchObject({ target: "devlog", prefix: [], rest: ["group", "g-a"] });
  });
});
