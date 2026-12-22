import { describe, expect, it } from "vitest";
import { freeName, makeTutorial, tutorialSlug, type TutorialApi } from "./tutorial";

const recorder = () => {
  const calls: string[] = [];
  const api: TutorialApi = {
    newComposition: async (r) => (calls.push(`new ${r.name} project=${r.meta?.project} producer=${r.producer} shots=${r.shots.map((s) => s.shot).join(",")} size=${r.width ?? "-"}`), {} as never),
    addShots: async (name, shots) => (calls.push(`shot ${shots.map((s) => s.shot).join(",")}`), {} as never),
    addScene: async (name, scene) => (calls.push(`scene ${scene.recipe}`), { composition: {} as never }),
  };
  return { calls, api };
};

describe("a tutorial made of recipes", () => {
  it("names its folder from its title, and never over a composition that exists", () => {
    expect(tutorialSlug("  The Motor: 3 features! ")).toBe("the-motor-3-features");
    expect(freeName("motor", ["motor", "motor-2"])).toBe("motor-3");
    expect(freeName("motor", [])).toBe("motor");
  });
  it("puts one scene per recipe in the order picked: a filmed recipe plays its film, an unfilmed one is queued to film", async () => {
    const { calls, api } = recorder();
    const made = await makeTutorial(api, { name: "motor", title: "Motor", project: "Motor", producer: "t", steps: [{ recipe: "open", shot: "open-1" }, { recipe: "edit", shot: null }, { recipe: "share", shot: null }] });
    expect(calls).toEqual(["new motor project=Motor producer=t shots=open-1 size=-", "scene edit", "scene share"]);
    expect(made.queued).toBe(2);
  });
  it("starts empty at a size when the first recipe was never filmed", async () => {
    const { calls, api } = recorder();
    await makeTutorial(api, { name: "m", title: "M", project: "P", producer: "t", steps: [{ recipe: "a", shot: null }, { recipe: "b", shot: "b-1" }] });
    expect(calls).toEqual(["new m project=P producer=t shots= size=1920", "scene a", "shot b-1"]);
  });
  it("refuses no recipes", async () => {
    await expect(makeTutorial(recorder().api, { name: "m", title: "M", project: "P", producer: "t", steps: [] })).rejects.toThrow();
  });
});
