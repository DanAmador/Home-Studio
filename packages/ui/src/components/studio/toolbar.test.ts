import { describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import type { CompositionShot } from "@homestudio/contract/api";
import type { Pick } from "./selection";
import { sceneLevel } from "./scene-level";
import { addLabel, deleteTarget, groupActions, ownKinds } from "./toolbar";

const el = (id: string, kind: string, text = "") => ({ id, kind, start: 0, duration: 1, words: text ? [{ text }] : [], props: {} });

const detailOf = (source = false) =>
  ({
    source: source ? { producer: "x" } : null,
    shotsInOrder: [
      { slot: "hook", copy: { title: "The hook" }, elements: [el("hook-a", "caption", "Hello"), el("hook-b", "zoom")] },
      { slot: "card", copy: null, elements: [el("card-a", "zoom"), el("card-b", "ring")] },
    ],
    audio: { tracks: [{ n: 1, label: "Voice" }], clips: [{ id: "v1", track: 1 }], files: [] },
  }) as unknown as CompositionDetail;

describe("what Delete would delete", () => {
  it("is nothing with nothing picked, or a comment or a track", () => {
    expect(deleteTarget([], detailOf())).toBeNull();
    expect(deleteTarget([{ kind: "comment", id: "c1" }], detailOf())).toBeNull();
    expect(deleteTarget([{ kind: "track", n: 1 }], detailOf())).toBeNull();
  });

  it("names the cue picked by its kind and words", () => {
    expect(deleteTarget([{ kind: "cue", slot: "hook", id: "hook-a" }], detailOf())).toEqual({ slots: [], sounds: [], texts: [{ slot: "hook", id: "hook-a" }], words: 'Delete the caption "Hello"' });
    expect(deleteTarget([{ kind: "cue", slot: "card", id: "card-a" }], detailOf())?.words).toBe("Delete the zoom");
  });

  it("names the audio clip by its track, and the scene by its title, else its slot", () => {
    expect(deleteTarget([{ kind: "audio", id: "v1" }], detailOf())?.words).toBe("Delete the audio clip on Voice");
    expect(deleteTarget([{ kind: "scene", slot: "hook" }], detailOf())).toMatchObject({ slots: ["hook"], words: expect.stringContaining("Delete the scene The hook") });
    expect(deleteTarget([{ kind: "scene", slot: "card" }], detailOf())?.words).toContain("Delete the scene card");
  });

  it("is nothing for what's no longer there", () => {
    expect(deleteTarget([{ kind: "cue", slot: "hook", id: "gone" }], detailOf())).toBeNull();
    expect(deleteTarget([{ kind: "scene", slot: "gone" }], detailOf())).toBeNull();
  });

  it("keeps a brought-in composition's scenes and sound, but its cues can go as ⌫ lets them", () => {
    expect(deleteTarget([{ kind: "scene", slot: "hook" }], detailOf(true))).toBeNull();
    expect(deleteTarget([{ kind: "audio", id: "v1" }], detailOf(true))).toBeNull();
    expect(deleteTarget([{ kind: "cue", slot: "hook", id: "hook-b" }], detailOf(true))?.texts).toEqual([{ slot: "hook", id: "hook-b" }]);
  });

  it("takes everything picked, whatever its kind; a cue of a clip that goes, goes with it", () => {
    const picks: Pick[] = [{ kind: "scene", slot: "card" }, { kind: "audio", id: "v1" }, { kind: "cue", slot: "hook", id: "hook-a" }, { kind: "cue", slot: "card", id: "card-a" }];
    expect(deleteTarget(picks, detailOf())).toEqual({ slots: ["card"], sounds: ["v1"], texts: [{ slot: "hook", id: "hook-a" }], words: "Delete 1 clip, 1 sound, and 1 text" });
  });
});

describe("the kinds the composition already uses", () => {
  it("counts each, in the order they first appear, with the first in the scene given to copy", () => {
    const kinds = ownKinds(detailOf(), "card");
    expect(kinds.map((k) => [k.kind, k.count, k.here?.id])).toEqual([
      ["caption", 1, undefined],
      ["zoom", 2, "card-a"],
      ["ring", 1, "card-b"],
    ]);
  });

  it("calls a caption Text and caption where it's added", () => {
    expect(addLabel("caption")).toBe("Text and caption");
    expect(addLabel("zoom")).toBe("Zoom");
  });
});

describe("Group and Ungroup", () => {
  const s = (slot: string, start: number, seconds: number, scenes?: CompositionShot[]) => ({ slot, start, seconds, copy: null, elements: [], camera: [], ...(scenes ? { scenes } : {}) }) as unknown as CompositionShot;
  const cut = (source = false) =>
    ({ source: source ? { producer: "x" } : null, shotsInOrder: [s("intro", 0, 20), s("round3", 20, 20, [s("round3-a", 0, 8), s("round3-b", 8, 12)]), s("outro", 40, 5)] }) as unknown as CompositionDetail;

  it("groups two neighbour scenes picked inside round3", () => {
    const d = cut();
    const picks = groupActions(d, sceneLevel(d, ["round3"]), { kind: "scene", slot: "round3-b" }, new Set(["round3-a"]));
    expect(picks).toEqual([{ kind: "group", slots: ["round3-a", "round3-b"], label: "Group 2 scenes" }]);
  });

  it("ungroups a holding scene picked", () => {
    const d = cut();
    expect(groupActions(d, sceneLevel(d, []), { kind: "scene", slot: "round3" }, new Set())).toEqual([{ kind: "ungroup", slot: "round3", label: "Ungroup round3" }]);
  });

  it("offers nothing for one scene, scenes apart, a leaf alone or a brought-in composition", () => {
    const d = cut();
    const top = sceneLevel(d, []);
    expect(groupActions(d, top, { kind: "scene", slot: "intro" }, new Set())).toEqual([]);
    expect(groupActions(d, top, { kind: "scene", slot: "intro" }, new Set(["outro"]))).toEqual([]);
    expect(groupActions(d, top, null, new Set())).toEqual([]);
    expect(groupActions(cut(true), sceneLevel(cut(true), []), { kind: "scene", slot: "round3" }, new Set(["intro"]))).toEqual([]);
  });
});
