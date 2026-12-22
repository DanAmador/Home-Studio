import { describe, expect, it } from "vitest";
import { fit, rest } from "../src/camera";
import { atLeast, mediaFrame, pathAt, pathView, placement } from "../src/footage-frame";

describe("the media frame a footage element shows", () => {
  it("is its media start plus the scene time since its start, at its rate, clamped to the film", () => {
    expect(mediaFrame(0, { start: 0, mediaStart: 3.917, rate: 1 }, 30, 527)).toBe(118);
    expect(mediaFrame(2, { start: 1, mediaStart: 0, rate: 0.5 }, 30, 527)).toBe(15);
    expect(mediaFrame(0.5, { start: 1, mediaStart: 0, rate: 1 }, 30, 527)).toBe(0);
    expect(mediaFrame(100, { start: 0, mediaStart: 0, rate: 1 }, 30, 527)).toBe(527);
  });
});

describe("placing the picture so a view of it fills the element's box", () => {
  it("sizes the picture by the view's share and moves its top-left out of the box", () => {
    expect(placement({ x: 0.25, y: 0, w: 0.5, h: 1 }, 540, 1920)).toEqual({ width: 1080, height: 1920, left: -270, top: 0 });
    expect(placement({ x: 0, y: 0, w: 1, h: 1 }, 1920, 1080)).toEqual({ width: 1920, height: 1080, left: 0, top: 0 });
  });
});

describe("never past the film's own pixels", () => {
  const TALL = 9 / 16 / (16 / 9);
  it("widens a close view of a 1080p film to the widest tall view, and lets a 4K film's stay closer", () => {
    const close = { x: 0.45, y: 0.4, w: 0.1, h: 0.1 / TALL };
    expect(atLeast(close, 1080 / 1920, TALL).w).toBeCloseTo(TALL, 6); // the widest 9:16 view of 16:9: pan only
    expect(atLeast(close, 1080 / 3840, TALL).w).toBeCloseTo(1080 / 3840, 6);
    const wide = { x: 0, y: 0, w: TALL, h: 1 };
    expect(atLeast(wide, 0.1, TALL)).toBe(wide);
  });
});

describe("a path holding only the frames its element shows", () => {
  it("reads the same box at a scene second as the whole film's path would, clamped to the frames it holds", () => {
    const whole = Array.from({ length: 100 }, (_, f) => [f / 100, 0, 0.5, 1] as const);
    const pads = whole.map((_, f) => f / 1000);
    const el = { start: 0.5, mediaStart: 2, rate: 0.5 };
    const part = { fps: 30, from: 59, boxes: whole.slice(59, 77), pads: pads.slice(59, 77) };
    for (const t of [0, 0.5, 0.7, 1, 1.4, 1.5]) expect(pathAt(part, t, el)).toEqual(pathAt({ fps: 30, boxes: whole, pads }, t, el));
    // Past the frames it holds it keeps its last; a path without `from` starts at the film's first frame.
    expect(pathAt(part, 30, el).box).toEqual(whole[76]);
    expect(pathAt({ fps: 30, boxes: whole, pads }, 0, { start: 0, mediaStart: 0, rate: 1 }).box).toEqual(whole[0]);
  });
});

describe("the view a camera path gives", () => {
  const ratio = 0.3164;
  const boxes = [[0.1, 0.2, 0.1, 0.5], [0.7, 0.2, 0.1, 0.5], null] as const;
  const path = { fps: 30, width: 1920, from: 100, boxes: [...boxes], pads: [0.25, 0.25, 0.25] };

  it("is the path's box with its room, drawn as an element's picture is, at the frame counted from the path's first", () => {
    const view = pathView(path, 101, 30, ratio, 1080);
    expect(view).toEqual(atLeast(fit({ x: 0.7, y: 0.2, w: 0.1, h: 0.5 }, 0.25, ratio), 1080 / 1920, ratio));
    // A 1080p film in a 1080 px wide frame is panned and not zoomed: the view is the widest of the frame's shape.
    expect(view.w).toBeCloseTo(rest(ratio).w, 9);
    expect(view.x).toBeGreaterThan(pathView(path, 100, 30, ratio, 1080).x);
  });

  it("holds the first and last frames it has beyond them, and is the widest view where it has no box", () => {
    expect(pathView(path, 0, 30, ratio, 1080)).toEqual(pathView(path, 100, 30, ratio, 1080));
    expect(pathView(path, 999, 30, ratio, 1080)).toEqual(rest(ratio));
  });

  it("counts frames of the scene's data in the path's own rate when the two differ", () => {
    // The scene's data says 30 fps and the film is 25: the second box starts at second 1, frame 30 of the data and frame 25 of the path.
    const slow = { fps: 25, width: 1920, from: 0, boxes: Array.from({ length: 250 }, (_, f) => (f < 25 ? [0.1, 0.2, 0.1, 0.5] : [0.7, 0.2, 0.1, 0.5])) as [number, number, number, number][], pads: Array.from({ length: 250 }, () => 0.25) };
    expect(pathView(slow, 29, 30, ratio, 1080).x).toBeLessThan(pathView(slow, 31, 30, ratio, 1080).x);
    expect(pathView(slow, 29, 30, ratio, 1080)).toEqual(pathView(slow, 0, 30, ratio, 1080));
  });
});
