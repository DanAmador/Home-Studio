import { describe, expect, it } from "vitest";
import { boxAt, bridgeOf, cameraAt, chainKeys, openAt, cursorAt, cursorScale, EASE_FRAMES, easeAt, easing, fillOf, fit, FULL, onFrame, regionTracks, rest, SHOT_SIZES, smooth, textPlace, whipBlur, whipping, type Framed, type Span } from "../src/camera";

const rows = (boxes: ([number, number, number, number] | null)[]) => boxes.map((b, frame) => ({ frame, regions: { p1: b, p2: null } }));
const zoom = (id: string, over: Partial<Framed>) => ({ id, kind: "zoom", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, ...over });
const span = (from: number, to: number): Span => ({ from, to, orphan: false });
/** The same numbers, give or take floating point. */
const near = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? expect.closeTo(v, 9) : v]));

describe("the regions a shot records", () => {
  it("are shares of the picture by frame, null while out of it", () => {
    const tracks = regionTracks(rows([null, [960, 540, 192, 108]]), 1920, 1080);
    expect(tracks.get("p1")).toEqual([null, { x: 0.5, y: 0.5, w: 0.1, h: 0.1 }]);
    expect(tracks.get("p2")).toEqual([null, null]);
    expect(regionTracks(rows([null]), 0, 0).size).toBe(0);
  });

  it("ease toward a moving region and hold where it was while it's gone", () => {
    const a = { x: 0, y: 0, w: 0.1, h: 0.1 };
    const b = { x: 1, y: 0, w: 0.1, h: 0.1 };
    const s = smooth([null, a, b, null], 0.5);
    expect(s[0]).toBeNull();
    expect(s[1]).toEqual(a);
    expect(s[2]).toEqual({ x: 0.5, y: 0, w: 0.1, h: 0.1 });
    expect(s[3]).toEqual(s[2]);
  });
});

describe("a sampled track, whose rows are a few a second", () => {
  /** 5 rows a second of a 30 fps film: a row every 6 frames, P1 moving right 60 px a row. */
  const sampled = Array.from({ length: 6 }, (_, i) => ({ frame: i * 6, regions: { P1: [i * 60, 0, 192, 108] as number[] } }));

  it("is bridged by how many frames a row is held for: 1.5 samples, and none for a track with a row on every frame", () => {
    expect(bridgeOf({ fps: 30, parameters: { sampleFps: 5 } })).toBe(9);
    expect(bridgeOf({ fps: 25, parameters: { sampleFps: 2 } })).toBe(19);
    expect(bridgeOf({ fps: 30, parameters: {} })).toBe(0);
    expect(bridgeOf({ fps: 30 })).toBe(0);
    expect(bridgeOf({ fps: 30, parameters: { sampleFps: 30 } })).toBe(0);
    expect(bridgeOf({ fps: 30, parameters: { sampleFps: "5" } })).toBe(0);
  });

  it("shows a region on every frame between two rows that show it, its box moving in a straight line", () => {
    const track = regionTracks(sampled, 1920, 1080, { bridge: 9 }).get("P1")!;
    expect(track).toHaveLength(31);
    expect(track.every((b) => b !== null)).toBe(true);
    expect(track[3]!.x).toBeCloseTo(30 / 1920, 9);
    expect(track[6]).toEqual({ x: 60 / 1920, y: 0, w: 0.1, h: 0.1 });
    expect(track[30]!.x).toBeCloseTo(300 / 1920, 9);
  });

  it("leaves a region absent across rows further apart than the bridge, and across a row that doesn't show it", () => {
    const gone = sampled.map((r, i) => (i === 2 ? { frame: r.frame, regions: {} } : r));
    const track = regionTracks(gone, 1920, 1080, { bridge: 9 }).get("P1")!;
    // Rows 6 and 18 are 12 frames apart, more than 9: nothing is made up between them.
    expect(track.slice(7, 18).every((b) => b === null)).toBe(true);
    expect(track[6]).not.toBeNull();
    expect(track[18]).not.toBeNull();
    expect(track[3]).not.toBeNull();
    // And the same rows with no bridge are only the rows.
    expect(regionTracks(sampled, 1920, 1080).get("P1")!.filter((b) => b !== null)).toHaveLength(6);
  });

  it("is as long as the film when it is told how long that is, and not shorter than its rows", () => {
    expect(regionTracks(sampled, 1920, 1080, { frames: 300 }).get("P1")).toHaveLength(300);
    expect(regionTracks(sampled, 1920, 1080, { frames: 10 }).get("P1")).toHaveLength(31);
  });

  it("is what it was for a track with a row on every frame, whatever bridge it is given", () => {
    const dense = Array.from({ length: 40 }, (_, frame) => ({ frame, regions: { a: frame % 7 === 0 ? null : [frame, 5, 20, 40], b: [100, frame, 20, 40] } }));
    expect(regionTracks(dense, 1920, 1080, { bridge: 0 })).toEqual(regionTracks(dense, 1920, 1080));
    expect(regionTracks(dense, 1920, 1080, { bridge: 1 })).toEqual(regionTracks(dense, 1920, 1080));
  });
});

describe("a mark's box", () => {
  const tracks = new Map([["p1", [null, { x: 0.2, y: 0.4, w: 0.2, h: 0.4 }, { x: 0.6, y: 0.4, w: 0.2, h: 0.4 }]]]);

  it("is its crop of its target's box at the frame, or of the picture without a target", () => {
    expect(boxAt({ target: "p1", crop: { x: 0, y: 0, w: 1, h: 0.5 } }, 2, tracks)).toEqual({ x: 0.6, y: 0.4, w: 0.2, h: 0.2 });
    expect(boxAt({ target: null, crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }, 2, tracks)).toEqual({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 });
  });

  it("is where its target first shows, before it does; none for a target the shot never had", () => {
    expect(boxAt({ target: "p1", crop: { x: 0, y: 0, w: 1, h: 1 } }, 0, tracks)).toEqual({ x: 0.2, y: 0.4, w: 0.2, h: 0.4 });
    expect(boxAt({ target: "p9", crop: { x: 0, y: 0, w: 1, h: 1 } }, 0, tracks)).toBeNull();
  });

  it("on regions joined by +, is the box round every one of them that shows, cropped as one", () => {
    const two = new Map([
      ["a", [{ x: 0.1, y: 0.2, w: 0.1, h: 0.1 }]],
      ["b", [{ x: 0.5, y: 0.4, w: 0.2, h: 0.2 }]],
      ["gone", [null]],
    ]);
    expect(boxAt({ target: "a+b", crop: { x: 0, y: 0, w: 1, h: 1 } }, 0, two)).toEqual(near({ x: 0.1, y: 0.2, w: 0.6, h: 0.4 }));
    expect(boxAt({ target: "a+b", crop: { x: 0, y: 0, w: 0.5, h: 1 } }, 0, two)).toEqual(near({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }));
    expect(boxAt({ target: "a+gone+p9", crop: { x: 0, y: 0, w: 1, h: 1 } }, 0, two)).toEqual({ x: 0.1, y: 0.2, w: 0.1, h: 0.1 });
    expect(boxAt({ target: "gone+p9", crop: { x: 0, y: 0, w: 1, h: 1 } }, 0, two)).toBeNull();
  });
});

describe("the camera", () => {
  it("fits a box with room round it, inside the picture, keeping its shape", () => {
    expect(fit({ x: 0.45, y: 0.45, w: 0.1, h: 0.2 }, 0.25)).toEqual(near({ x: 0.35, y: 0.4, w: 0.3, h: 0.3 }));
    expect(fit({ x: 0.95, y: 0, w: 0.1, h: 0.1 }, 0)).toMatchObject({ x: 0.9, y: 0 });
    expect(fit({ x: 0, y: 0, w: 1, h: 1 }, 0.5).w).toBe(1);
  });

  it("keeps the frame's shape when it isn't the picture's: a 9:16 frame of a 16:9 shot", () => {
    const ratio = 9 / 16 / (16 / 9);
    expect(rest(ratio)).toEqual(near({ x: (1 - ratio) / 2, y: 0, w: ratio, h: 1 }));
    const tall = fit({ x: 0.45, y: 0.4, w: 0.05, h: 0.2 }, 0, ratio);
    expect(tall.w / tall.h).toBeCloseTo(ratio, 6);
    expect(tall.h).toBeCloseTo(0.2, 6);
    expect(fit({ x: 0, y: 0, w: 1, h: 1 }, 0, ratio)).toEqual(near({ x: (1 - ratio) / 2, y: 0, w: ratio, h: 1 }));
  });

  it("eases in and out over its span's ends", () => {
    expect(easeAt(span(10, 100), 9)).toBe(0);
    expect(easeAt(span(10, 100), 10)).toBe(0);
    expect(easeAt(span(10, 100), 10 + EASE_FRAMES)).toBe(1);
    expect(easeAt(span(10, 100), 55)).toBe(1);
    expect(easeAt(span(10, 100), 101)).toBe(0);
    expect(easeAt({ ...span(10, 100), orphan: true }, 55)).toBe(0);
  });

  it("eases by a GSAP ease's name, the bare name being its out, and a smooth step when unsaid or unknown", () => {
    // GSAP's own values: power1 is a square, power2 a cube; inOut is the in for the first half, mirrored.
    expect(easing("power1.in")(0.5)).toBeCloseTo(0.25, 9);
    expect(easing("power2.out")(0.5)).toBeCloseTo(0.875, 9);
    expect(easing("power2")(0.5)).toBeCloseTo(0.875, 9);
    expect(easing("power2.inOut")(0.25)).toBeCloseTo(0.0625, 9);
    expect(easing("cubic.inOut")(0.25)).toBeCloseTo(0.0625, 9);
    expect(easing("sine.inOut")(0.5)).toBeCloseTo(0.5, 9);
    expect(easing("expo.in")(1)).toBe(1);
    expect(easing("back.out")(0.5)).toBeGreaterThan(1);
    expect(easing("none")(0.3)).toBeCloseTo(0.3, 9);
    expect(easing("linear")(0.3)).toBeCloseTo(0.3, 9);
    expect(easing(undefined)(0.25)).toBeCloseTo(0.15625, 9);
    expect(easing("wobbly.in")(0.25)).toBeCloseTo(0.15625, 9);
  });

  it("takes its ease in over its start and out over its end", () => {
    const quarter = 10 + EASE_FRAMES / 4;
    expect(easeAt(span(10, 100), quarter, "none")).toBeCloseTo(0.25, 9);
    expect(easeAt(span(10, 100), quarter, "power1.in")).toBeCloseTo(0.0625, 9);
    expect(easeAt(span(10, 100), 100 - EASE_FRAMES / 4, "power1.in")).toBeCloseTo(0.0625, 9);
    const tracks = new Map([["p1", Array.from({ length: 100 }, () => ({ x: 0, y: 0, w: 0.5, h: 0.5 }))]]);
    const linear = cameraAt([zoom("z", { target: "p1", ease: "none" })], new Map([["z", span(10, 90)]]), 10 + EASE_FRAMES / 2, tracks);
    expect(linear).toEqual(near({ x: 0, y: 0, w: 0.75, h: 0.75 }));
  });

  it("is the whole picture without a zoom on, and follows the zoom that started last", () => {
    const tracks = new Map([["p1", Array.from({ length: 200 }, () => ({ x: 0.4, y: 0.4, w: 0.1, h: 0.1 }))]]);
    const early = zoom("a", { crop: { x: 0, y: 0, w: 0.5, h: 0.5 } });
    const late = zoom("b", { target: "p1" });
    const spans = new Map([["a", span(0, 150)], ["b", span(40, 150)]]);
    expect(cameraAt([early, late], spans, 199, tracks)).toEqual(FULL);
    expect(cameraAt([early, late], spans, 30, tracks)).toEqual({ x: 0, y: 0, w: 0.5, h: 0.5 });
    expect(cameraAt([early, late], spans, 100, tracks)).toEqual(near({ x: 0.4, y: 0.4, w: 0.1, h: 0.1 }));
  });

  it("follows its region, or with hold keeps the box the region had when it started", () => {
    // The region slides right a hundredth of the picture a frame.
    const tracks = new Map([["p1", Array.from({ length: 100 }, (_, f) => ({ x: f / 100, y: 0.4, w: 0.1, h: 0.1 }))]]);
    const spans = new Map([["z", span(10, 90)]]);
    expect(cameraAt([zoom("z", { target: "p1" })], spans, 50, tracks)).toEqual(near({ x: 0.5, y: 0.4, w: 0.1, h: 0.1 }));
    expect(cameraAt([zoom("z", { target: "p1", hold: true })], spans, 50, tracks)).toEqual(near({ x: 0.1, y: 0.4, w: 0.1, h: 0.1 }));
  });
});

describe("a whip pan's motion blur (444)", () => {
  const at = (x: number, w = 0.5) => ({ x, y: 0.2, w, h: w });
  it("smears across a fast pan, most at its middle, fading to nothing where it starts and lands", () => {
    // 0.35 s at 30 fps, eased expo.inOut, half the picture across in a half-picture view: a frame's view at each frame.
    const ease = easing("expo.inOut");
    const views = Array.from({ length: 14 }, (_, f) => at(0.5 * ease(Math.min(1, Math.max(0, (f - 1) / 10.5)))));
    const blur = views.map((v, f) => whipBlur(views[Math.max(0, f - 1)]!, v, views[Math.min(views.length - 1, f + 1)]!));
    expect(blur[0]).toBe(0);
    expect(blur.at(-1)).toBe(0);
    expect(blur[2]!).toBeLessThan(0.001);
    expect(blur.at(-3)!).toBeLessThan(0.001);
    expect(Math.max(...blur)).toBeGreaterThan(0.02);
    expect(Math.max(...blur)).toBeLessThanOrEqual(0.04);
    expect(blur.indexOf(Math.max(...blur))).toBeGreaterThan(4);
    expect(blur.indexOf(Math.max(...blur))).toBeLessThan(9);
    // A zoom in on the middle doesn't smear: only moving across does.
    expect(whipBlur(at(0.2, 0.6), at(0.25, 0.5), at(0.3, 0.4))).toBe(0);
  });

  it("is on only while a key that blurs moves: past its first frame, before it lands", () => {
    const keys = [zoom("a", { camera: true, move: 0 }), zoom("b", { camera: true, move: 10, blur: true }), zoom("c", { camera: true, move: 10 })];
    const spans = chainKeys(keys, new Map([["a", span(0, 1)], ["b", span(20, 21)], ["c", span(50, 51)]]), 99);
    expect([0, 10, 20, 21, 25, 29, 30, 40, 55].map((f) => whipping(keys, spans, f))).toEqual([false, false, false, true, true, true, false, false, false]);
  });
});

describe("a cut previewed opens on its framing (436)", () => {
  const keys = [
    zoom("a", { camera: true, move: 0, crop: { x: 0, y: 0, w: 1, h: 1 } }),
    zoom("b", { camera: true, move: 10, blur: true, crop: { x: 0.1, y: 0.3, w: 0.4, h: 0.4 } }),
    zoom("c", { camera: true, move: 10, crop: { x: 0.5, y: 0.3, w: 0.4, h: 0.4 } }),
  ];
  const spans = chainKeys(keys, new Map([["a", span(0, 1)], ["b", span(30, 31)], ["c", span(80, 81)]]), 199);
  const view = (o: { cues: typeof keys; spans: Map<string, Span> }, f: number) => cameraAt(o.cues, o.spans, f, new Map());

  it("is on a key starting within its half second from its first frame, at once and without a whip", () => {
    const opened = openAt(keys, spans, 21, 15);
    // Frames 0, 0.2 and 0.5 s in (at 30 fps) show one view, b's; played as it is, the camera pans to b 0.3 s in.
    expect([21, 27, 36].map((f) => view(opened, f))).toEqual([21, 27, 36].map(() => view({ cues: keys, spans }, 45)));
    expect(view({ cues: keys, spans }, 21)).not.toEqual(view({ cues: keys, spans }, 36));
    expect([21, 30, 35].some((f) => whipping(opened.cues, opened.spans, f))).toBe(false);
    // What comes after, and the frames before, play as they are.
    expect(view(opened, 85)).toEqual(view({ cues: keys, spans }, 85));
    expect(view(opened, 10)).toEqual(view({ cues: keys, spans }, 10));
    expect(keys[1]!.move).toBe(10);
  });

  it("has the key still moving at its first frame landed there, and leaves keys well after it", () => {
    const opened = openAt(keys, spans, 35, 15);
    expect([35, 41, 50].map((f) => view(opened, f))).toEqual([35, 41, 50].map(() => view({ cues: keys, spans }, 45)));
    expect(openAt(keys, spans, 50, 15).cues.find((k) => k.id === "b")!.move).toBe(10);
    expect(openAt([], new Map(), 50, 15).cues).toEqual([]);
  });
});

describe("the camera's view at rest", () => {
  const ratio = 0.3;
  const left = { x: 0.1, y: 0, w: ratio, h: 1 };
  const right = { x: 0.6, y: 0, w: ratio, h: 1 };
  const track = [zoom("k", { camera: true, target: "p1", pad: 0, move: 0 })];

  it("is the widest centred view of the frame's shape when nothing gives it, and what it is given (by frame) when something does", () => {
    const spans = new Map([["k", span(50, 100)]]);
    expect(cameraAt([], new Map(), 10, new Map(), ratio)).toEqual(rest(ratio));
    expect(cameraAt([], new Map(), 10, new Map(), ratio, (f) => (f < 20 ? left : right))).toEqual(left);
    expect(cameraAt([], new Map(), 30, new Map(), ratio, (f) => (f < 20 ? left : right))).toEqual(right);
    // A camera key that has ended, or one that hasn't begun, is at rest.
    expect(cameraAt(track, spans, 10, new Map(), ratio, () => left)).toEqual(left);
    expect(cameraAt(track, spans, 200, new Map(), ratio, () => right)).toEqual(right);
  });

  it("is where a camera key eases from, and a zoom cue's too", () => {
    const tracks = new Map([["p1", Array.from({ length: 200 }, () => ({ x: 0.45, y: 0.4, w: 0.1, h: 0.2 }))]]);
    const spans = new Map([["k", span(50, 100)]]);
    const keyed = [zoom("k", { camera: true, target: "p1", pad: 0, move: 10 })];
    const halfway = cameraAt(keyed, spans, 55, tracks, ratio, () => left);
    const there = cameraAt(keyed, spans, 60, tracks, ratio, () => left);
    // Ten frames after it began it is on its box; five frames after, between the view it had before it began (rest, at frame 49) and its box.
    expect(halfway.x).toBeGreaterThan(left.x);
    expect(halfway.x).toBeLessThan(there.x);
    const farther = cameraAt(keyed, spans, 55, tracks, ratio, () => right);
    expect(farther.x).toBeGreaterThan(there.x);
    // With no key on, a zoom cue eases from the rest view.
    const cue = [zoom("z", { target: "p1", pad: 0 })];
    const on = new Map([["z", span(10, 50)]]);
    expect(cameraAt(cue, on, 30, tracks, ratio, () => left).x).toBeCloseTo(cameraAt(cue, on, 30, tracks, ratio).x, 9);
    expect(cameraAt(cue, on, 11, tracks, ratio, () => left).x).toBeLessThan(cameraAt(cue, on, 11, tracks, ratio, () => right).x);
  });
});

describe("a mark's words", () => {
  const box = { x: 0.2, y: 0.3, w: 0.2, h: 0.2 };
  it("sit above or below its box, at a place on the picture, or on a spot", () => {
    expect(textPlace("above", box)).toEqual(near({ x: 0.3, y: 0.3, hang: "above" }));
    expect(textPlace("below", box)).toEqual(near({ x: 0.3, y: 0.5, hang: "below" }));
    expect(textPlace("below", null)).toEqual({ x: 0.5, y: 0.94, hang: "above" });
    expect(textPlace("top", box).hang).toBe("below");
    expect(textPlace({ x: 0.1, y: 0.9 }, box)).toEqual({ x: 0.1, y: 0.9, hang: "centre" });
  });

  it("move with the camera", () => {
    expect(onFrame({ x: 0.5, y: 0.5 }, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 })).toEqual({ x: 0.5, y: 0.5 });
    expect(onFrame({ x: 0.25, y: 0.75 }, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 })).toEqual({ x: 0, y: 1 });
  });
});

describe("the cursor", () => {
  // A 200×100 picture; the pointer in its px, pressed on frames 2–3 and again from 6.
  const pointers = [
    { x: 20, y: 10, down: false },
    { x: 40, y: 20, down: false },
    { x: 60, y: 30, down: true },
    { x: 60, y: 30, down: true },
    { x: 80, y: 40, down: false },
    { x: 100, y: 50, down: false },
    { x: 120, y: 60, down: true },
  ];
  const rows = pointers.map((pointer, frame) => ({ frame, pointer }));

  it("is where the data track's pointer is, as shares of the picture, pressed or not", () => {
    expect(cursorAt(rows, 1, 200, 100)).toMatchObject({ x: 0.2, y: 0.2, down: false });
    expect(cursorAt(rows, 3, 200, 100)).toMatchObject({ x: 0.3, y: 0.3, down: true });
  });

  it("ripples from where each press began, for as many frames as it's given, the last press winning", () => {
    expect(cursorAt(rows, 1, 200, 100)?.ripple).toBeNull();
    expect(cursorAt(rows, 2, 200, 100, 4)?.ripple).toEqual({ x: 0.3, y: 0.3, k: 0 });
    expect(cursorAt(rows, 4, 200, 100, 4)?.ripple).toEqual({ x: 0.3, y: 0.3, k: 0.5 });
    expect(cursorAt(rows, 5, 200, 100, 4)?.ripple).toEqual({ x: 0.3, y: 0.3, k: 0.75 });
    expect(cursorAt(rows, 6, 200, 100, 4)?.ripple).toEqual({ x: 0.6, y: 0.6, k: 0 });
    expect(cursorAt(rows, 5, 200, 100, 0)?.ripple).toBeNull();
  });

  it("is nowhere on a frame without a pointer", () => {
    expect(cursorAt([{ frame: 0 }], 0, 200, 100)).toBeNull();
    expect(cursorAt([], 0, 200, 100)).toBeNull();
  });

  it("grows with the camera's zoom as its square root, at most twice, and shrinks a little while pressed", () => {
    expect(cursorScale(FULL, false)).toBe(1);
    expect(cursorScale({ x: 0, y: 0, w: 0.25, h: 0.25 }, false)).toBeCloseTo(2, 9);
    expect(cursorScale({ x: 0, y: 0, w: 0.5, h: 0.5 }, false)).toBeCloseTo(Math.SQRT2, 9);
    expect(cursorScale({ x: 0, y: 0, w: 0.1, h: 0.1 }, false)).toBe(2);
    expect(cursorScale(FULL, true)).toBeCloseTo(0.85, 9);
    // A 9:16 frame of a 16:9 shot at rest isn't zoomed.
    const ratio = 9 / 16 / (16 / 9);
    expect(cursorScale(rest(ratio), false, ratio)).toBeCloseTo(1, 9);
  });
});

describe("a camera track", () => {
  // p1 sits still in the middle-left of the picture; p2 to the right.
  const still = (box: { x: number; y: number; w: number; h: number }) => Array.from({ length: 200 }, () => box);
  const tracks = new Map([
    ["p1", still({ x: 0.2, y: 0.4, w: 0.1, h: 0.2 })],
    ["p2", still({ x: 0.7, y: 0.3, w: 0.1, h: 0.1 })],
  ]);
  const key = (id: string, over: Partial<Framed>) => zoom(id, { camera: true, ...over });

  it("holds each keyframe until the next one, moving there from where the camera was, over its move frames", () => {
    const keys = [key("a", { target: "p1", fill: 0.5 }), key("b", { target: "p2", fill: 0.5, ease: "none" }), key("c", {})];
    // Each keyframe's own span runs to the end of the scene: the next one takes over where it starts.
    const spans = chainKeys(keys, new Map([["a", span(0, 150)], ["b", span(60, 150)], ["c", span(120, 150)]]));
    expect(spans.get("a")).toEqual(span(0, 60));
    expect(spans.get("b")).toEqual(span(60, 120));
    expect(spans.get("c")).toEqual(span(120, 150));
    // The last holds to the shot's end, when that's later than its own.
    expect(chainKeys(keys, spans, 199).get("c")).toEqual(span(120, 199));
    const onA = fit({ x: 0.2, y: 0.4, w: 0.1, h: 0.2 }, 0.5);
    const onB = fit({ x: 0.7, y: 0.3, w: 0.1, h: 0.1 }, 0.5);
    // Settled on a, still there just before b begins: no easing out between keyframes.
    expect(cameraAt(keys, spans, 40, tracks)).toEqual(near(onA));
    expect(cameraAt(keys, spans, 60, tracks)).toEqual(near(onA));
    // Halfway through b's move (12 frames, straight), halfway from a to b.
    const half = cameraAt(keys, spans, 66, tracks);
    expect(half.x).toBeCloseTo((onA.x + onB.x) / 2, 9);
    expect(half.w).toBeCloseTo((onA.w + onB.w) / 2, 9);
    expect(cameraAt(keys, spans, 100, tracks)).toEqual(near(onB));
    // c has no target: wide, the whole picture again.
    expect(cameraAt(keys, spans, 149, tracks)).toEqual(near(FULL));
  });

  it("moves over the frames a keyframe says, and at once with none", () => {
    const keys = [key("a", { target: "p1", fill: 0.5, move: 30, ease: "none" })];
    const spans = chainKeys(keys, new Map([["a", span(0, 100)]]));
    const onA = fit({ x: 0.2, y: 0.4, w: 0.1, h: 0.2 }, 0.5);
    expect(cameraAt(keys, spans, 15, tracks).w).toBeCloseTo((1 + onA.w) / 2, 9);
    const cut = [key("a", { target: "p1", fill: 0.5, move: 0 })];
    expect(cameraAt(cut, chainKeys(cut, new Map([["a", span(0, 100)]])), 0, tracks)).toEqual(near(onA));
  });

  it("frames its subject at a shot size, the share of the frame its box fills, in each format's own shape", () => {
    const box = { x: 0.2, y: 0.4, w: 0.1, h: 0.2 };
    const keys = [key("a", { target: "p1", fill: SHOT_SIZES.close, move: 0 })];
    const spans = chainKeys(keys, new Map([["a", span(0, 100)]]));
    for (const ratio of [1, 9 / 16 / (16 / 9)]) {
      const view = cameraAt(keys, spans, 50, tracks, ratio);
      expect(view.w / view.h).toBeCloseTo(ratio, 6);
      // The box fills 0.85 of the frame on its binding side, and no more on the other.
      expect(Math.max(box.w / view.w, box.h / view.h)).toBeCloseTo(0.85, 6);
    }
  });

  it("follows its subject, or holds the box it had when the keyframe began", () => {
    const sliding = new Map([["p1", Array.from({ length: 100 }, (_, f) => ({ x: f / 200, y: 0.4, w: 0.1, h: 0.1 }))]]);
    const follow = [key("a", { target: "p1", fill: 0.5, move: 0 })];
    const hold = [key("a", { target: "p1", fill: 0.5, move: 0, hold: true })];
    const spans = new Map([["a", span(10, 90)]]);
    expect(cameraAt(follow, chainKeys(follow, spans), 50, sliding).x).toBeCloseTo(fit({ x: 0.25, y: 0.4, w: 0.1, h: 0.1 }, 0.5).x, 9);
    expect(cameraAt(hold, chainKeys(hold, spans), 50, sliding).x).toBeCloseTo(fit({ x: 0.05, y: 0.4, w: 0.1, h: 0.1 }, 0.5).x, 9);
  });

  it("is under a zoom cue: a zoom eases in from the camera's view and back to it", () => {
    const keys = [key("a", { target: "p1", fill: 0.5, move: 0 })];
    const z = zoom("z", { target: "p2", ease: "none" });
    const spans = chainKeys([...keys, z], new Map([["a", span(0, 100)], ["z", span(40, 80)]]));
    const onA = fit({ x: 0.2, y: 0.4, w: 0.1, h: 0.2 }, 0.5);
    expect(cameraAt([...keys, z], spans, 30, tracks)).toEqual(near(onA));
    expect(cameraAt([...keys, z], spans, 40, tracks)).toEqual(near(onA));
    expect(cameraAt([...keys, z], spans, 90, tracks)).toEqual(near(onA));
  });
});

describe("a shot size", () => {
  it("is a preset's share, or any share of the frame from just over nothing to all of it", () => {
    expect(fillOf("wide")).toBe(0.35);
    expect(fillOf("medium")).toBe(0.6);
    expect(fillOf("close")).toBe(0.85);
    expect(fillOf(0.7)).toBe(0.7);
    expect(fillOf("0.7")).toBe(0.7);
    expect(fillOf(0)).toBeNull();
    expect(fillOf(1.5)).toBeNull();
    expect(fillOf("huge")).toBeNull();
    expect(fillOf(undefined)).toBeNull();
  });
});

describe("a target of all", () => {
  it("is the box round every region that shows", () => {
    const two = new Map([
      ["a", [{ x: 0.1, y: 0.2, w: 0.1, h: 0.1 }]],
      ["b", [{ x: 0.5, y: 0.4, w: 0.2, h: 0.2 }]],
    ]);
    expect(boxAt({ target: "all", crop: { x: 0, y: 0, w: 1, h: 1 } }, 0, two)).toEqual(near({ x: 0.1, y: 0.2, w: 0.6, h: 0.4 }));
  });
});
