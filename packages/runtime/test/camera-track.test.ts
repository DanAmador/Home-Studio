import { describe, expect, it } from "vitest";
import { cameraBlend, cameraCues, cameraProblem, cameraTrackOf, cameraWords } from "../src/camera-track";

describe("a camera action's words", () => {
  it("say what it does to what, at what size, naming its subject as the app does when given a name", () => {
    expect(cameraWords({ do: "frame", who: "testid:details", size: "close" }, "Details")).toBe("frame Details, close");
    expect(cameraWords({ do: "frame", who: "step-3+play", size: 0.7 })).toBe("frame step-3+play, 0.7");
    expect(cameraWords({ do: "frame", who: "play" })).toBe("frame play");
    expect(cameraWords({ do: "wide" })).toBe("wide");
    expect(cameraWords({ do: "orbit", who: "model" })).toBe("orbit model");
    // A fixed framing (a crop, no who) is named by whom it shows (435).
    expect(cameraWords({ do: "frame", shows: "P1+P2", size: "close" })).toBe("frame P1+P2, close");
  });
});

describe("a scene's camera track applied after", () => {
  const track = [
    { t: 2, do: "wide" },
    { t: 0.5, do: "frame", who: "step-3", size: "close" as const, ease: "power2.inOut" },
    { t: 1, do: "frame", who: "play+step-3", size: 0.5, move: 6, follow: false },
  ];

  it("is one zoom cue per action, in order, each lasting until the next one, the last until the scene's end", () => {
    const cues = cameraCues("steps", track, 4);
    expect(cues.map((c) => [c.id, c.start, c.duration])).toEqual([
      ["steps-camera-1", 0.5, 0.5],
      ["steps-camera-2", 1, 1],
      ["steps-camera-3", 2, 2],
    ]);
    expect(cues[0]!.attributes).toEqual({ "data-cue": "zoom", "data-camera": "frame", "data-target": "step-3", "data-size": "close", "data-blend": "0.4", "data-ease": "power2.inOut" });
    expect(cues[1]!.attributes).toEqual({ "data-cue": "zoom", "data-camera": "frame", "data-target": "play+step-3", "data-size": "0.5", "data-blend": "0.2", "data-hold": "" });
    expect(cues[2]!.attributes).toEqual({ "data-cue": "zoom", "data-camera": "wide", "data-blend": "0.4" });
  });

  it("reads back from its cues as the actions it was made from", () => {
    const elements = cameraCues("steps", track, 4).map((c) => ({ kind: "zoom", start: c.start, props: Object.fromEntries(Object.entries(c.attributes).filter(([k]) => k !== "data-cue").map(([k, v]) => [k.slice(5), v])) }));
    // Other cues aren't the track's.
    elements.push({ kind: "zoom", start: 0, props: { target: "play" } });
    expect(cameraTrackOf(elements)).toEqual([
      { t: 0.5, do: "frame", who: "step-3", size: "close", blend: 0.4, ease: "power2.inOut" },
      { t: 1, do: "frame", who: "play+step-3", size: 0.5, blend: 0.2, follow: false },
      { t: 2, do: "wide", blend: 0.4 },
    ]);
    // An older key's data-move stays readable; a blend and a move to the same key read as the blend.
    expect(cameraTrackOf([{ kind: "zoom", start: 1, props: { camera: "wide", move: "6" } }])).toEqual([{ t: 1, do: "wide", move: 6 }]);
    expect(cameraBlend({ move: 6 }, 2)).toBe(0.1);
    // Whom a fixed framing shows is kept as its data-shows (435).
    const fixed = { t: 0, do: "frame", shows: "P2", size: "close" as const, crop: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, blend: 0 };
    const [cue] = cameraCues("s", [fixed], 1);
    expect(cue!.attributes["data-shows"]).toBe("P2");
    expect(cameraTrackOf([{ kind: "zoom", start: 0, props: Object.fromEntries(Object.entries(cue!.attributes).map(([k, v]) => [k.slice(5), v])) }])).toEqual([fixed]);
    expect(cameraBlend({}, 1)).toBe(0.4);
  });

  it("frames a subject or goes wide, at a shot size, inside the scene", () => {
    expect(cameraProblem({ t: 0, do: "frame", who: "play", size: "medium" }, 4)).toBeNull();
    expect(cameraProblem({ t: 0, do: "orbit", who: "play" }, 4)).toMatch(/frame or wide/);
    expect(cameraProblem({ t: 0, do: "frame" }, 4)).toMatch(/who/);
    // Without a who, a crop is a fixed part of the picture (433), read back as it was written.
    expect(cameraProblem({ t: 0, do: "frame", size: "close", crop: { x: 0.2, y: 0.1, w: 0.5, h: 0.4 } }, 4)).toBeNull();
    expect(cameraTrackOf([{ kind: "zoom", start: 1, props: { camera: "frame", size: "close", crop: "0.2,0.1,0.5,0.4", blend: "0.9" } }])).toEqual([{ t: 1, do: "frame", size: "close", crop: { x: 0.2, y: 0.1, w: 0.5, h: 0.4 }, blend: 0.9 }]);
    expect(cameraProblem({ t: 0, do: "frame", who: "play", size: 2 }, 4)).toMatch(/size/);
    expect(cameraProblem({ t: 0, do: "frame", who: "play", size: "huge" as never }, 4)).toMatch(/size/);
    expect(cameraProblem({ t: 5, do: "wide" }, 4)).toMatch(/scene/);
    expect(cameraProblem({ t: 0, do: "wide", move: -1 }, 4)).toMatch(/move/);
    expect(cameraProblem({ t: 0, do: "wide", blend: -1 }, 4)).toMatch(/blend/);
    expect(cameraProblem({ t: 0, do: "frame", who: "play", pose: {} }, 4)).toMatch(/pose/);
  });
});
