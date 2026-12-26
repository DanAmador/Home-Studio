import { describe, expect, it } from "vitest";
import type { CompositionDetail, CompositionShot } from "@homestudio/contract/api";
import { blendOf, groupRuns, hasCamera, inFocus, type LaneContext, type LaneDef, levelBlocks, overlayBlocks, placeLanes, registerLane, registeredLanes, sceneCues, unregisterLane } from "./lanes";
import "./lanes/index";
import { sceneLevel } from "./scene-level";
import type { TrackCue } from "./tracks";

/** Two scenes end to end: hook 0–2 s, card 2–5 s. */
const scenes = [
  { slot: "hook", start: 0, seconds: 2, camera: [{ t: 0.5, do: "frame", who: "play", size: "close" as const }] },
  { slot: "card", start: 2, seconds: 3, camera: [] as { t: number; do: string }[] },
];
const cue: TrackCue = { key: "card:title", kind: "caption", label: "Hello", from: 60, to: 90 };

const detailOf = (over: { source?: boolean; camera?: boolean; tracks?: number; captions?: number } = {}) =>
  ({
    source: over.source ? { producer: "x" } : null,
    shotsInOrder: over.camera === false ? scenes.map((s) => ({ ...s, camera: [] })) : scenes,
    audio: { tracks: Array.from({ length: over.tracks ?? 0 }, (_, i) => ({ n: i + 1 })), clips: [], files: [] },
    captions: over.captions ? { hidden: false, groups: Array.from({ length: over.captions }, (_, i) => ({ id: `g${i}` })) } : null,
  }) as unknown as CompositionDetail;

const ctxOf = (over: Partial<LaneContext> = {}): LaneContext => ({ detail: detailOf(), cues: [cue], focus: false, animation: false, moments: false, soundOffered: false, sound: false, lineKinds: new Set(), ...over });

const lanes = registeredLanes();
const ids = (ls: readonly { id: string }[]) => ls.map((l) => l.id);

describe("the studio's lanes", () => {
  it("draws a source's Cuts lane when it plays a recording: folded into + Add while empty, not inside a scene (348)", () => {
    const source = { ...detailOf(), shotsInOrder: scenes.map((sc) => ({ ...sc, recording: "g/rec.wav" })) } as unknown as CompositionDetail;
    expect(ids(placeLanes(lanes, ctxOf()).folded)).not.toContain("cuts");
    expect(ids(placeLanes(lanes, ctxOf({ detail: source })).folded)).toContain("cuts");
    expect(ids(placeLanes(lanes, ctxOf({ detail: source, cuts: 2 })).body).slice(0, 2)).toEqual(["tracks", "cuts"]);
    expect(ids(placeLanes(lanes, ctxOf({ detail: source, cuts: 2, focus: true })).body)).not.toContain("cuts");
  });

  it("puts Blocks and Tracks next to each other in one group, so they fold into one Tracks row", () => {
    const rec = { ...detailOf(), shotsInOrder: scenes.map((sc) => ({ ...sc, recording: "g/rec.wav", overlays: [{}] })) } as unknown as CompositionDetail;
    const runs = groupRuns(placeLanes(lanes, ctxOf({ detail: rec })).body);
    expect(runs[0]).toMatchObject({ group: "tracks" });
    expect(ids(runs[0]!.lanes)).toEqual(["blocks", "tracks"]);
  });

  it("keeps every scene's moments off until it is asked for, and off inside a scene where the scene says it", () => {
    // Not pinned: it is a row per scene, and pinning them would leave no room under the ruler.
    expect(ids(placeLanes(lanes, ctxOf()).body)).not.toContain("moments");
    expect(ids(placeLanes(lanes, ctxOf({ moments: true })).body)).toContain("moments");
    // Inside a scene the picked scene's own rows carry its moments, so the lane stands down.
    expect(ids(placeLanes(lanes, ctxOf({ moments: true, focus: true })).body)).not.toContain("moments");
  });

  it("by default: Scenes pinned, then the Overlays, Comments and Audio's fold, no motion", () => {
    const placed = placeLanes(lanes, ctxOf());
    // The rows above are there with no clip in them, drawing nothing, for the first one carried up.
    expect(ids(placed.pinned)).toEqual(["above", "scenes", "pickedScene"]);
    expect(ids(placed.body)).toEqual(["text", "camera", "comments"]);
    expect(ids(placed.folded)).toEqual(["audio"]);
  });

  it("draws the motion and a scene's insides only inside a scene or with Show animation on", () => {
    expect(ids(placeLanes(lanes, ctxOf({ focus: true })).body)).toContain("motion");
    expect(ids(placeLanes(lanes, ctxOf({ focus: true })).pinned)).toContain("inside");
    expect(ids(placeLanes(lanes, ctxOf({ animation: true })).body)[0]).toBe("motion");
    expect(ids(placeLanes(lanes, ctxOf()).body)).not.toContain("motion");
  });

  it("folds empty lanes that can be started from here into + Add, in the registry's order", () => {
    const placed = placeLanes(lanes, ctxOf({ detail: detailOf({ camera: false }), cues: [] }));
    expect(ids(placed.folded)).toEqual(["text", "camera", "audio"]);
    expect(ids(placed.body)).toEqual(["comments"]);
  });

  it("draws Audio while a sound is dragged over the page, and when it has tracks", () => {
    expect(ids(placeLanes(lanes, ctxOf({ soundOffered: true })).body)).toContain("audio");
    expect(ids(placeLanes(lanes, ctxOf({ detail: detailOf({ tracks: 1 }) })).body)).toContain("audio");
  });

  it("has no Camera on a brought-in composition, not even folded", () => {
    const placed = placeLanes(lanes, ctxOf({ detail: detailOf({ source: true, camera: false }) }));
    expect(ids(placed.body)).not.toContain("camera");
    expect(ids(placed.folded)).not.toContain("camera");
  });

  it("draws Captions only when the composition has some", () => {
    expect(ids(placeLanes(lanes, ctxOf()).body)).not.toContain("captions");
    expect(ids(placeLanes(lanes, ctxOf({ detail: detailOf({ captions: 2 }) })).body)).toContain("captions");
  });

  it("groups Camera and Text & effects into one Overlays run", () => {
    const runs = groupRuns(placeLanes(lanes, ctxOf({ animation: true })).body);
    expect(runs.map((r) => [r.group, ids(r.lanes)])).toEqual([
      ["advanced", ["motion"]],
      ["overlays", ["text", "camera"]],
      ["comments", ["comments"]],
    ]);
  });

  it("registers a throwaway lane definition and verifies it appears in the placed lanes", () => {
    const throwaway: LaneDef = {
      id: "throwaway-test-lane",
      group: "advanced",
      label: "Throwaway",
      height: 24,
      visible: () => true,
      empty: () => false,
      Rows: () => null,
    };
    try {
      registerLane(throwaway);
      const placed = placeLanes(registeredLanes(), ctxOf());
      expect(ids(placed.body)).toContain("throwaway-test-lane");
    } finally {
      unregisterLane(throwaway.id);
    }
  });
});

describe("inside a scene", () => {
  const voiced = detailOf({ tracks: 1, captions: 2 });
  it("keeps the Scenes row, the scene's own rows, its insides and its motion, and leaves out the sound and the captions", () => {
    const placed = placeLanes(lanes, ctxOf({ detail: voiced, focus: true }));
    expect(ids(placed.pinned)).toEqual(["scenes", "pickedScene", "inside"]);
    expect(ids(placed.body)).toEqual(["motion", "text", "camera", "comments"]);
    expect(ids(placed.folded)).toEqual([]);
  });

  it("draws the sound and the captions again with Show sound on, or while a sound is dragged in", () => {
    expect(ids(placeLanes(lanes, ctxOf({ detail: voiced, focus: true, sound: true })).body)).toEqual(expect.arrayContaining(["captions", "audio"]));
    expect(ids(placeLanes(lanes, ctxOf({ detail: voiced, focus: true, soundOffered: true })).body)).toContain("audio");
  });

  it("leaves Show sound alone outside a scene: the sound is always there", () => {
    expect(ids(placeLanes(lanes, ctxOf({ detail: voiced, sound: false })).body)).toEqual(expect.arrayContaining(["captions", "audio"]));
  });

  it("keeps only what falls in the scene gone into: not a neighbour's cue that ends where it starts", () => {
    const blocks = overlayBlocks([cue], scenes, 30);
    expect(inFocus(blocks, { from: 0, to: 60 }).map((b) => b.key)).toEqual(["camera#0"]);
    expect(inFocus(blocks, { from: 60, to: 150 }).map((b) => b.key)).toEqual(["card:title"]);
    expect(inFocus(blocks, null)).toHaveLength(2);
  });
});

describe("the Overlays row shut", () => {
  it("merges the cues and the camera keyframes in start order, a keyframe held to its scene's end", () => {
    expect(overlayBlocks([cue], scenes, 30)).toEqual([
      { key: "camera#0", kind: "camera", label: "frame play, close", from: 15, to: 60, camera: 0 },
      { key: "card:title", kind: "caption", label: "Hello", from: 60, to: 90 },
    ]);
  });

  it("holds a keyframe until the next one in the same scene", () => {
    const two = [{ ...scenes[0]!, camera: [{ t: 0.5, do: "frame", who: "play" }, { t: 1, do: "wide" }] }];
    expect(overlayBlocks([], two, 30).map((b) => [b.from, b.to])).toEqual([
      [15, 30],
      [30, 60],
    ]);
  });
});

describe("the lanes of the level gone into (T2.1)", () => {
  const el = (id: string, start: number) => ({ id, kind: "caption", start, duration: 1, words: [{ text: id }], props: {} });
  const s = (slot: string, start: number, seconds: number, more: { scenes?: CompositionShot[]; elements?: unknown[]; camera?: unknown[] } = {}) =>
    ({ slot, start, seconds, copy: null, elements: more.elements ?? [], camera: more.camera ?? [], ...(more.scenes ? { scenes: more.scenes } : {}) }) as unknown as CompositionShot;
  const leaves = () => [
    s("intro", 0, 20, { elements: [el("intro-t", 1)], camera: [{ t: 2, do: "wide" }] }),
    s("round3-a", 0, 8, { elements: [el("a-t", 1)], camera: [{ t: 3, do: "wide" }] }),
    s("round3-b", 8, 12, { elements: [el("b-t", 2)] }),
    s("outro", 40, 5, { elements: [el("outro-t", 0)], camera: [{ t: 1, do: "wide" }] }),
  ];
  const grouped = () => {
    const [intro, a, b, outro] = leaves();
    return { source: null, shotsInOrder: [intro!, s("round3", 20, 20, { scenes: [a!, b!] }), outro!] } as unknown as CompositionDetail;
  };
  const flat = () => {
    const [intro, a, b, outro] = leaves();
    return { source: null, shotsInOrder: [intro!, { ...a!, start: 20 }, { ...b!, start: 28 }, outro!] } as unknown as CompositionDetail;
  };
  it("inside round3 has only round3-a's and round3-b's cues and camera keys", () => {
    const d = grouped();
    const level = sceneLevel(d, ["round3"]);
    const blocks = levelBlocks(d, level, sceneCues(level.scenes, 30), 30);
    expect(blocks.map((b) => b.key)).toEqual(["round3-a:a-t", "camera#1", "round3-b:b-t"]);
    expect(blocks.map((b) => b.from)).toEqual([630, 690, 900]);
  });

  it("at the top level has every leaf's, as the same scenes flat do", () => {
    const d = grouped();
    const top = sceneLevel(d, []);
    const f = flat();
    const flatBlocks = overlayBlocks(sceneCues(f.shotsInOrder, 30), f.shotsInOrder, 30);
    expect(levelBlocks(d, top, sceneCues(d.shotsInOrder, 30), 30)).toEqual(flatBlocks);
    expect(flatBlocks.map((b) => b.key)).toEqual(["intro:intro-t", "camera#0", "round3-a:a-t", "camera#1", "round3-b:b-t", "outro:outro-t", "camera#2"]);
  });

  it("finds a camera key on a scene inside a holder", () => {
    const d = grouped();
    const noTop = { ...d, shotsInOrder: [s("round3", 0, 20, { scenes: [leaves()[1]!, leaves()[2]!] })] } as unknown as CompositionDetail;
    expect(hasCamera(noTop)).toBe(true);
  });
});

describe("a cue's blend (scenes-blend 396)", () => {
  it("reads data-blend in seconds, and an old cue says none", () => {
    expect(blendOf({ props: { blend: "0.4" } })).toBe(0.4);
    expect(blendOf({ props: { blend: "0" } })).toBe(0);
    expect(blendOf({ props: {} })).toBeUndefined();
    expect(blendOf({ props: { blend: "x" } })).toBeUndefined();
  });
});

describe("placed line lanes (574)", () => {
  it("registers Steps, Actions and Sounds right after Tracks", () => {
    const all = ids(lanes);
    const tracksAt = all.indexOf("tracks");
    expect(all.slice(tracksAt, tracksAt + 4)).toEqual(["tracks", "lines-step", "lines-action", "lines-sound"]);
  });

  it("shows Steps and Actions for a tutorial inside the tracks group without folding missing kinds", () => {
    const rec = { ...detailOf(), shotsInOrder: scenes.map((sc) => ({ ...sc, recording: "g/rec.wav", overlays: [{}] })) } as unknown as CompositionDetail;
    const placed = placeLanes(lanes, ctxOf({ detail: rec, lineKinds: new Set(["step", "action"]) }));
    const runs = groupRuns(placed.body);
    expect(runs[0]).toMatchObject({ group: "tracks" });
    expect(ids(runs[0]!.lanes)).toEqual(["blocks", "tracks", "lines-step", "lines-action"]);
    expect(ids(placed.body)).not.toContain("lines-sound");
    expect(ids(placed.folded)).not.toContain("lines-sound");
  });

  it("shows only Sounds for a show that has sound lines", () => {
    const placed = placeLanes(lanes, ctxOf({ lineKinds: new Set(["sound"]) }));
    const runs = groupRuns(placed.body);
    expect(runs[0]).toMatchObject({ group: "tracks" });
    expect(ids(runs[0]!.lanes)).toEqual(["lines-sound"]);
    expect(ids(placed.folded)).not.toContain("lines-step");
    expect(ids(placed.folded)).not.toContain("lines-action");
  });
});
