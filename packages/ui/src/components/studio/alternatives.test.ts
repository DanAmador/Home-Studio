import { describe, expect, it } from "vitest";
import type { CompositionShot, FootageOutdated, LinkedFootage, SceneAlternative } from "@homestudio/contract/api";
import { choiceCount } from "./alternatives";

const film = (shot: string): SceneAlternative => ({ producer: "t", case: { experiment: "trail", case: shot.split("/")[1]! }, shot, filmedAt: null });
const scene = (slot: string, over: Partial<CompositionShot> = {}) => ({ slot, start: 0, seconds: 2, ...over }) as CompositionShot;
const newer = (shot: string, film: string): FootageOutdated => ({ shot, producer: "t", playing: null, outdated: null, newer: { shot: film, filmedAt: null, outdated: null } });

describe("choiceCount", () => {
  it("counts a leaf's other films and a newer one on offer", () => {
    const leaf = scene("open", { alternatives: [film("trail/open"), film("trail/close"), film("trail/far")], playing: 0 });
    expect(choiceCount(leaf, [newer("open", "trail/open-2")])).toBe(3);
    expect(choiceCount(leaf, undefined)).toBe(2);
    // A newer film it holds already isn't on offer again.
    expect(choiceCount(leaf, [newer("open", "trail/close")])).toBe(2);
    expect(choiceCount(scene("plain"), undefined)).toBe(0);
  });

  it("sums a holding scene's leaves", () => {
    const two = (slot: string) => scene(slot, { alternatives: [film("trail/open"), film("trail/close")], playing: 1 });
    expect(choiceCount(scene("g", { scenes: [two("a"), two("b")] }), [])).toBe(2);
  });

  it("counts a linked element's other cases and a newer film of a link", () => {
    const link = { ref: "t:trail/open", newest: "trail/open-2", elements: [{ id: "v1", tag: "video", src: "", start: 0, mediaStart: 0, rate: 1, alternatives: [{ ref: "t:trail/open", src: "a" }, { ref: "t:trail/close", src: "b" }] }] } as unknown as LinkedFootage;
    expect(choiceCount(scene("tour", { authored: true, footage: [link] }), undefined)).toBe(2);
  });
});
