import { describe, expect, it } from "vitest";
import type { ParameterSpec, ValueTypeSpec } from "@homestudio/contract";
import { cameraSpecs, clipCameras, scheduleSpecs } from "./schedule";
import { regionNames, regionWords, scenesOfTrack, trackOfScenes } from "./camera";

/** Two scenes end to end: hook 0–2 s, card 2–5 s. */
const scenes = [
  { slot: "hook", start: 0, seconds: 2, camera: [{ t: 0.5, do: "frame", who: "play", size: "close" as const }, { t: 1.5, do: "wide" }] },
  { slot: "card", start: 2, seconds: 3, camera: [{ t: 1, do: "frame", who: "step-3", follow: false }] },
];

describe("a composition's Camera lane", () => {
  it("is every scene's camera track end to end, in seconds of the composition, wide with no who", () => {
    expect(trackOfScenes(scenes)).toEqual([
      { t: 0.5, do: "frame", who: "play", size: "close" },
      { t: 1.5, do: "wide", who: "" },
      { t: 3, do: "frame", who: "step-3", follow: false },
    ]);
  });

  it("goes back to each scene's own track: an action lands in the scene it's in, in its seconds, and scenes it left are emptied", () => {
    const track = trackOfScenes(scenes);
    expect(scenesOfTrack(scenes, track)).toEqual([]);
    // The wide moved past the cut into card; card's frame moved earlier.
    const moved = [track[0]!, { ...track[1]!, t: 2.25 }, { ...track[2]!, t: 2.5 }];
    expect(scenesOfTrack(scenes, moved)).toEqual([
      { slot: "hook", actions: [{ t: 0.5, do: "frame", who: "play", size: "close" }] },
      { slot: "card", actions: [{ t: 0.25, do: "wide" }, { t: 0.5, do: "frame", who: "step-3", follow: false }] },
    ]);
    expect(scenesOfTrack(scenes, [])).toEqual([
      { slot: "hook", actions: [] },
      { slot: "card", actions: [] },
    ]);
  });
});

describe("a recipe's camera track filmed in the picture", () => {
  const cameraAction: ValueTypeSpec = {
    name: "cameraAction",
    fields: [
      { name: "t", type: { kind: "number", min: 0 } },
      { name: "do", type: { kind: "choice", options: [{ id: "frame" }, { id: "wide" }, { id: "orbit" }] } },
      { name: "who", type: { kind: "text" } },
      { name: "size", type: { kind: "text" } },
    ],
  };
  const webAction: ValueTypeSpec = { name: "webAction", fields: [{ name: "t", type: { kind: "number" } }, { name: "who", type: { kind: "text" } }, { name: "do", type: { kind: "text" } }] };
  const specs: ParameterSpec[] = [
    { name: "schedule", type: { kind: "values", name: "webAction" } },
    { name: "camera", type: { kind: "values", name: "cameraAction" }, role: "view" },
  ];

  it("isn't a schedule: it's its own lane, with the verbs the producer films", () => {
    expect(scheduleSpecs(specs, [webAction, cameraAction]).map((s) => s.spec.name)).toEqual(["schedule"]);
    expect(cameraSpecs(specs, [webAction, cameraAction]).map((s) => [s.spec.name, s.verbs, s.subjects])).toEqual([["camera", ["frame", "wide", "orbit"], null]]);
  });

  it("of a take, is each clip's own (`<clip>-camera`): a take's shot shows only its clip's, the whole take every one", () => {
    const take: ParameterSpec[] = [
      { name: "turn", type: { kind: "values", name: "webAction" } },
      { name: "turn-camera", type: { kind: "values", name: "cameraAction" }, role: "view" },
      { name: "play", type: { kind: "values", name: "webAction" } },
      { name: "play-camera", type: { kind: "values", name: "cameraAction" }, role: "view" },
    ];
    const tracks = cameraSpecs(take, [webAction, cameraAction]);
    expect(clipCameras(tracks, { clip: "play" }).map((s) => s.spec.name)).toEqual(["play-camera"]);
    expect(clipCameras(tracks, {}).map((s) => s.spec.name)).toEqual(["turn-camera", "play-camera"]);
    // A recipe's one track, whatever it's called, stays the shot's.
    expect(clipCameras(cameraSpecs(specs, [webAction, cameraAction]), { clip: "play" }).map((s) => s.spec.name)).toEqual(["camera"]);
  });
});

describe("the Who picker's names", () => {
  const framing = [
    { slot: "hook", elements: [{ regionLabels: [{ id: "P1", name: "Ben" }, { id: "P2", name: null }] }, {}] },
    { slot: "card", elements: [{ regionLabels: [{ id: "P1", name: "Someone else" }] }] },
  ];

  it("are the owner's names for the scene's regions, and a region without one says only its id", () => {
    const names = regionNames(framing, "hook");
    expect(names).toEqual({ P1: "Ben" });
    expect(regionWords("P1", names)).toBe("P1 · Ben");
    expect(regionWords("P2", names)).toBe("P2");
    expect(regionWords("all", names)).toBe("all");
    expect(regionNames(undefined, "hook")).toEqual({});
    expect(regionNames(framing, "nowhere")).toEqual({});
  });
});
