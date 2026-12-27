import { beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * A scene's timeline drawn on a stand-in page (the runtime reads a document, so these are the few
 * elements and selectors it asks for). A library recording's data track holds no row per frame (HomeStudio
 * prep-recipes#173): `frames` says how long its film is and a row says which frame it is, so a cue
 * at 2 s has to come on at frame 60, not at 0.
 */

interface Fake {
  dataset: Record<string, string>;
  style: Record<string, string>;
  offsetWidth: number;
  setAttribute: () => void;
  querySelector: (selector: string) => Fake | null;
  querySelectorAll: (selector: string) => Fake[];
  childNodes: never[];
}

const el = (dataset: Record<string, string> = {}, parts: Partial<Fake> = {}): Fake => ({ dataset, style: {}, offsetWidth: 0, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [], childNodes: [], ...parts });

/** A camera with a film in it: no photo, whose clip has no end. */
const filmed = () => el({}, { querySelector: (s) => (s.startsWith("img") ? null : el()) });

let draws: ((t: number) => void)[];
let length: number;

beforeAll(async () => {
  const gsap = {
    timeline: () => ({
      to(_target: object, vars: { duration: number; onUpdate: (this: { time(): number }) => void }) {
        length = vars.duration;
        draws.push((t) => vars.onUpdate.call({ time: () => t }));
      },
    }),
  };
  Object.assign(globalThis, { window: { gsap, __homestudioData: {} }, document: { querySelector: () => null } });
  await import("../src/index");
});

beforeEach(() => {
  draws = [];
});

/** A scene of one footage in a camera, with a zoom cue at 2 s for 1 s on a quarter of the picture, drawn at each time given: the camera's transform. */
function scene(slot: string, data: object, cue: Record<string, string> = { cue: "zoom", start: "2", duration: "1", crop: "0.25,0.25,0.5,0.5", pad: "0" }): (t: number) => string {
  const win = (globalThis as unknown as { window: { __homestudioData: Record<string, unknown>; homestudioCues: { timeline: (slot: string) => unknown } } }).window;
  win.__homestudioData[slot] = data;
  const camera = filmed();
  const cueEl = el(cue);
  const root = el({ width: "1920", height: "1080" }, {
    offsetWidth: 1920,
    querySelector: (s) => (s.startsWith(".hs-camera") ? camera : null),
    querySelectorAll: (s) => (s.startsWith(".cue") ? [cueEl] : []),
  });
  const doc = (globalThis as unknown as { document: { querySelector: (s: string) => Fake | null } }).document;
  doc.querySelector = (s) => (s.includes(`"${slot}"`) ? root : null);
  win.homestudioCues.timeline(slot);
  return (t) => {
    draws[0]!(t);
    return camera.style.transform!;
  };
}

describe("a library recording's scene, whose data track holds no row for most frames", () => {
  it("switches a zoom cue on at its second, the film's length given by `frames`", () => {
    const at = scene("rec-empty", { fps: 30, width: 1920, height: 1080, frames: 300, rows: [] });
    const rest = at(0);
    expect(at(1)).toBe(rest);
    expect(at(2.5)).not.toBe(rest);
    expect(at(2.5)).toContain("scale(2)");
    expect(at(5)).toBe(rest);
    // The scene is as long as its film: 300 frames at 30 fps.
    expect(length).toBe(10);
  });

  it("looks a row up by its frame, not by its place in the list", () => {
    // Rows at 5 fps of a 30 fps film: the row at frame 60 is the third, and the one a cue at 2 s follows.
    const rows = [0, 6, 12, 18, 24, 30, 36, 42, 48, 54, 60].map((frame) => ({ frame, regions: { P1: frame < 60 ? [0, 0, 192, 108] : [960, 540, 192, 108] } }));
    const at = scene("rec-sparse", { fps: 30, width: 1920, height: 1080, frames: 300, rows }, { cue: "zoom", start: "2", duration: "1", target: "P1", pad: "0" });
    expect(at(2.5)).toContain("scale(");
    expect(at(0)).not.toBe(at(2.5));
  });
});

describe("a shot filmed by a producer, whose rows are one per frame", () => {
  it("is as long as its rows, a cue at its second on as before", () => {
    const rows = Array.from({ length: 150 }, (_, frame) => ({ frame }));
    const at = scene("dense", { fps: 30, width: 1920, height: 1080, rows });
    expect(at(2.5)).toContain("scale(2)");
    expect(length).toBe(5);
  });
});

/** A slot scene in a 9:16 frame (1080x1920) of a 16:9 recording, its camera at rest drawn at each time given. */
function tall(slot: string, data: object): { at: (t: number) => string; frame: (paths: object[]) => void } {
  const win = (globalThis as unknown as { window: { __homestudioData: Record<string, unknown>; __timelines?: Record<string, unknown>; homestudioCues: { timeline: (slot: string) => unknown; frame: (slot: string, paths: object[], seconds: number) => void } } }).window;
  win.__homestudioData[slot] = data;
  const camera = filmed();
  const root = el({ width: "1080", height: "1920" }, {
    offsetWidth: 1080,
    querySelector: (s) => (s.startsWith(".hs-camera") ? camera : null),
    querySelectorAll: () => [],
  });
  const doc = (globalThis as unknown as { document: { querySelector: (s: string) => Fake | null } }).document;
  doc.querySelector = (s) => (s.includes(`"${slot}"`) ? root : null);
  const tl = win.homestudioCues.timeline(slot);
  win.__timelines = { ...win.__timelines, [slot]: tl };
  const index = draws.length - 1;
  return {
    at: (t) => {
      draws[index]!(t);
      return camera.style.transform!;
    },
    frame: (paths) => win.homestudioCues.frame(slot, paths, 10),
  };
}

describe("a library recording's scene in a format of another shape, framed by Auto", () => {
  const film = { fps: 30, width: 1920, height: 1080, frames: 300, rows: [] };
  /** Auto's path: the comedian at the left for the first second and at the right for the rest, a box per frame of the 10 s. */
  const path = (over: object = {}) => ({ key: "0", camera: true, fps: 30, width: 1920, height: 1080, from: 0, boxes: Array.from({ length: 300 }, (_, f) => (f < 30 ? [0.1, 0.2, 0.1, 0.6] : [0.8, 0.2, 0.1, 0.6])), pads: Array.from({ length: 300 }, () => 0.25), ...over });
  const x = (transform: string) => Number(/translate\((-?[\d.]+)px/.exec(transform)![1]);

  it("rests on the centre of the picture until Auto's path is given, then on the person it follows, frame by frame", () => {
    const scene = tall("rec-tall", film);
    const centred = scene.at(0);
    expect(centred).toBe(scene.at(5));
    scene.frame([path()]);
    // The path is on its first box at the start, and on the second from the 30th frame.
    const first = x(scene.at(0));
    const second = x(scene.at(5));
    expect(first).toBeGreaterThan(x(centred));
    expect(second).toBeLessThan(first);
    expect(scene.at(0)).not.toBe(centred);
  });

  it("counts the path's frames in its own rate, a film of 25 fps whose data says 30 included", () => {
    const scene = tall("rec-slow", film);
    // 1 s of the scene is frame 30 of the data and frame 25 of a 25 fps path: the second box starts at its frame 25.
    scene.frame([path({ fps: 25, boxes: Array.from({ length: 250 }, (_, f) => (f < 25 ? [0.1, 0.2, 0.1, 0.6] : [0.8, 0.2, 0.1, 0.6])) })]);
    expect(scene.at(0.9)).toBe(scene.at(0));
    expect(scene.at(1.1)).not.toBe(scene.at(0));
  });
});
