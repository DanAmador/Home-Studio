import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Experiment } from "@homestudio/contract";
import { shotCaseIn } from "../src/shot-case";
import { makeGroupedProducer } from "./fixtures";

let shots: string;

beforeAll(async () => {
  ({ shots } = await makeGroupedProducer());
  // `alpha`, filmed alone, saved as the case `alpha` of `turn-shots` and filmed again from it there.
  await mkdir(path.join(shots, "turn-shots", "alpha"), { recursive: true });
  await writeFile(path.join(shots, "turn-shots", "alpha", "clip.mp4"), "clip");
  await writeFile(path.join(shots, "turn-shots", "alpha", "manifest.json"), "{}");
});

const none = new Map<string, Experiment>();
const saved = new Map<string, Experiment>([
  ["turn-shots", { recipe: "turn", cases: [{ name: "alpha", set: {} }] }],
  ["cover-proof", { recipe: "cover", cases: [{ name: "a-home-run", set: {} }] }],
]);

describe("the case a shot was filmed from", () => {
  it("is its experiment's case, `a-2` being `a` filmed again; its shots newest first", async () => {
    expect(await shotCaseIn(shots, "loose-exp/a-2", none)).toEqual({ case: { experiment: "loose-exp", case: "a" }, shots: ["loose-exp/a-2", "loose-exp/a"] });
    expect(await shotCaseIn(shots, "loose-exp/a", none)).toEqual({ case: { experiment: "loose-exp", case: "a" }, shots: ["loose-exp/a-2", "loose-exp/a"] });
    expect(await shotCaseIn(shots, "loose-exp/b", none)).toEqual({ case: { experiment: "loose-exp", case: "b" }, shots: ["loose-exp/b"] });
    expect(await shotCaseIn(shots, "cover-proof/a-home-run-2", saved)).toEqual({ case: { experiment: "cover-proof", case: "a-home-run" }, shots: ["cover-proof/a-home-run-2", "cover-proof/a-home-run"] });
  });

  it("is, for a shot filmed alone, the case of `<recipe>-shots` it was saved as, with the shots filmed again from it", async () => {
    expect(await shotCaseIn(shots, "alpha", saved)).toEqual({ case: { experiment: "turn-shots", case: "alpha" }, shots: ["turn-shots/alpha", "alpha"] });
    expect(await shotCaseIn(shots, "turn-shots/alpha", saved)).toEqual({ case: { experiment: "turn-shots", case: "alpha" }, shots: ["turn-shots/alpha", "alpha"] });
  });

  it("is none for a shot filmed alone whose case isn't saved", async () => {
    expect(await shotCaseIn(shots, "alpha", none)).toBeNull();
  });

  it("is, for a take's shot, its take's case with its own clip, as its manifest says: its shots that clip's films of the case, newest first", async () => {
    const take = async (id: string, takeName: string, clip: string) => {
      await mkdir(path.join(shots, ...id.split("/")), { recursive: true });
      await writeFile(path.join(shots, ...id.split("/"), "clip.mp4"), "clip");
      await writeFile(path.join(shots, ...id.split("/"), "manifest.json"), JSON.stringify({ take: takeName, clip: { name: clip }, parameters: { clip } }));
    };
    for (const clip of ["pick-and-play", "again"]) {
      await take(`take-exp/a-${clip}`, "a", clip);
      await take(`take-exp/a-2-${clip}`, "a-2", clip);
    }
    // `a` filmed again with its clip set lands alone, with no take, as `a-3`.
    await take("take-exp/a-3", "", "again");
    expect(await shotCaseIn(shots, "take-exp/a-again", none)).toEqual({ case: { experiment: "take-exp", case: "a", clip: "again" }, shots: ["take-exp/a-3", "take-exp/a-2-again", "take-exp/a-again"] });
    expect(await shotCaseIn(shots, "take-exp/a-2-pick-and-play", none)).toEqual({ case: { experiment: "take-exp", case: "a", clip: "pick-and-play" }, shots: ["take-exp/a-2-pick-and-play", "take-exp/a-pick-and-play"] });
    expect(await shotCaseIn(shots, "take-exp/a-3", none)).toEqual({ case: { experiment: "take-exp", case: "a", clip: "again" }, shots: ["take-exp/a-3", "take-exp/a-2-again", "take-exp/a-again"] });
  });
});
