import { describe, expect, it } from "vitest";
import { autoPath, camKeys, hitsOf, type FilmData, type Row } from "../src/compositions/auto-frame";

const TALL = 9 / 16 / (16 / 9); // a 9:16 frame of a 16:9 film

/** A 1920×1080 film, 30 fps, `frames` long, each body's box per frame from `at(frame)`. */
function film(frames: number, at: (f: number) => Record<string, [number, number, number, number] | null>, extra: (f: number) => Record<string, unknown> = () => ({}), parameters: Record<string, unknown> = {}): FilmData {
  const rows: Row[] = Array.from({ length: frames }, (_, f) => ({ frame: f, regions: at(f), ...extra(f) }));
  return { fps: 30, width: 1920, height: 1080, parameters, rows };
}

describe("the recipe's camera keys", () => {
  // The format itself is the contract's (`cam-keys.test.ts`); Auto reads only when a key lands and whom it frames.
  it("read a game's cam: when each key lands and whom it frames, in clip order, and a look is none of Auto's business", () => {
    expect(camKeys("7.28:gunner/5/2/90/0.5+3.917:brute&stretch/4.6/1.7/-15/0/@brute").map((k) => ({ at: k.at, who: k.who }))).toEqual([
      { at: 3.917, who: ["brute", "stretch"] },
      { at: 7.28, who: ["gunner"] },
    ]);
    expect(camKeys(undefined)).toEqual([]);
    expect(camKeys(42)).toEqual([]);
  });
});

describe("hits on the data track", () => {
  it("are the frames a body's Hit turns on, with who hit it", () => {
    const rows: Row[] = [
      { frame: 0, bruteHit: false },
      { frame: 1, bruteHit: true, bruteHitBy: "stretch" },
      { frame: 2, bruteHit: true, bruteHitBy: "stretch" },
      { frame: 3, bruteHit: false },
      { frame: 4, bruteHit: true, bruteHitBy: "" },
    ];
    expect(hitsOf(rows)).toEqual([
      { frame: 1, victim: "brute", attacker: "stretch" },
      { frame: 4, victim: "brute", attacker: null },
    ]);
  });
});

describe("Auto's camera path", () => {
  it("follows the bodies in the picture when no camera key names any, and is the same twice", () => {
    const f = film(60, (i) => ({ brute: [800 + i * 5, 400, 100, 200], stretch: null }));
    const a = autoPath(f, TALL);
    expect(a.boxes).toHaveLength(60);
    expect(a.boxes[0]).toMatchObject({ x: 800 / 1920, w: 100 / 1920 });
    expect(a.boxes[59]!.x).toBeGreaterThan(a.boxes[0]!.x);
    expect(autoPath(f, TALL)).toEqual(a);
    expect(a.lost).toEqual([]);
  });

  it("frames the bodies the camera key names, from its second on", () => {
    const f = film(90, () => ({ brute: [100, 400, 100, 200], stretch: [1700, 400, 100, 200] }), () => ({}), { cam: "1:brute/4/1/0/0+2:stretch/4/1/0/0" });
    const a = autoPath(f, TALL);
    expect(a.boxes[45]!.x).toBeLessThan(0.2);   // 1.5 s: brute, at the left
    expect(a.boxes[89]!.x).toBeGreaterThan(0.6); // 3 s: smoothed onto stretch, at the right
  });

  it("never moves more than a little each frame: smooth, no jumps", () => {
    const f = film(60, (i) => ({ brute: i < 30 ? [100, 400, 100, 200] : [1700, 400, 100, 200] }));
    const a = autoPath(f, TALL);
    for (let i = 1; i < 60; i++) expect(Math.abs(a.boxes[i]!.x - a.boxes[i - 1]!.x)).toBeLessThan(0.3);
  });

  it("frames attacker and victim together around a hit when they fit, and flags nothing", () => {
    // The camera key names the victim alone, so only the hit rule can bring the attacker in.
    const f = film(60, () => ({ brute: [900, 400, 60, 200], stretch: [1000, 400, 60, 200] }), (i) => ({ bruteHit: i === 30, bruteHitBy: i === 30 ? "stretch" : "" }), { cam: "0:brute/4/1/0/0" });
    const a = autoPath(f, TALL);
    const box = a.boxes[30]!;
    expect(box.x).toBeLessThanOrEqual(900 / 1920 + 0.01);
    expect(box.x + box.w).toBeGreaterThanOrEqual(1060 / 1920 - 0.01);
    expect(a.lost).toEqual([]);
  });

  it("frames the attacker up to the impact and the victim from it when they don't fit, and flags the impact", () => {
    // Shrink Ray at 26 s: shooter far left, target far right.
    const f = film(90, () => ({ gunner: [80, 400, 80, 200], bomber: [1760, 400, 80, 200] }), (i) => ({ bomberHit: i === 45, bomberHitBy: i === 45 ? "gunner" : "" }));
    const a = autoPath(f, TALL);
    expect(a.boxes[40]!.x).toBeLessThan(0.3);   // just before impact: the gunner
    expect(a.boxes[60]!.x).toBeGreaterThan(0.5); // after impact: the bomber, eased over
    expect(a.lost).toHaveLength(1);
    expect(a.lost[0]!.from).toBeCloseTo(1.3, 1);
    expect(a.lost[0]!.to).toBeCloseTo(1.7, 1);
  });

  it("flags a camera key whose bodies don't fit for 0.4 s or more, not a shorter stretch", () => {
    const wide = film(90, () => ({ brute: [80, 400, 80, 200], stretch: [1760, 400, 80, 200] }), () => ({}), { cam: "0:brute&stretch/4/1/0/0" });
    expect(autoPath(wide, TALL).lost).toEqual([{ from: 0, to: 3 }]);
    const brief = film(90, (i) => ({ brute: [80, 400, 80, 200], stretch: i >= 30 && i < 36 ? [1760, 400, 80, 200] : [200, 400, 80, 200] }), () => ({}), { cam: "0:brute&stretch/4/1/0/0" });
    expect(autoPath(brief, TALL).lost).toEqual([]);
  });

  it("follows the regions a format's target names, or holds a hand-set box", () => {
    const f = film(30, () => ({ brute: [100, 400, 100, 200], stretch: [1700, 400, 100, 200] }));
    expect(autoPath(f, TALL, { target: "stretch" }).boxes[29]!.x).toBeGreaterThan(0.8);
    const rect = autoPath(f, TALL, { target: "rect:960,0,960,1080" });
    expect(rect.boxes[0]).toEqual({ x: 0.5, y: 0, w: 0.5, h: 1 });
    expect(rect.boxes[29]).toEqual(rect.boxes[0]);
  });

  it("punches in on an impact and settles back", () => {
    const f = film(60, () => ({ brute: [900, 400, 60, 200] }), (i) => ({ bruteHit: i === 30 }));
    const a = autoPath(f, TALL);
    expect(a.pads[30]).toBeLessThan(a.pads[10]!);
    expect(a.pads[59]).toBeCloseTo(a.pads[10]!, 5);
  });

  it("frames a still on the union of its regions", () => {
    const still: FilmData = { fps: 30, width: 3840, height: 2160, parameters: {}, rows: [{ frame: 0, regions: { "cell-spawn": [400, 400, 400, 400], "cell-bullet": [900, 400, 400, 400] } }] };
    expect(autoPath(still, TALL).boxes).toEqual([{ x: 400 / 3840, y: 400 / 2160, w: 900 / 3840, h: 400 / 2160 }]);
  });
});

describe("close hits and dropouts", () => {
  /** gunner hits bomber at frame 30 (both at the left), brute hits stretch at frame 45. */
  const two = (brute: number, stretch: number) =>
    film(
      90,
      () => ({ gunner: [100, 400, 60, 200], bomber: [200, 400, 60, 200], brute: [brute, 400, 60, 200], stretch: [stretch, 400, 60, 200] }),
      (i) => ({ bomberHit: i === 30, bomberHitBy: i === 30 ? "gunner" : "", stretchHit: i === 45, stretchHitBy: i === 45 ? "brute" : "" }),
    );

  it("frames the hit whose impact is nearest, so a second hit 0.5 s after the first is framed", () => {
    const a = autoPath(two(1700, 1800), TALL);
    expect(a.lost).toEqual([]);
    expect(a.boxes[30]!.x).toBeLessThan(0.2);   // gunner and bomber, at the left
    expect(a.boxes[48]!.x).toBeGreaterThan(0.4); // 0.1 s after the second impact: brute and stretch, not the first pair (still in its window)
    expect(a.boxes[60]!.x).toBeGreaterThan(0.8);
  });

  it("flags the second hit's impact when its pair doesn't fit, around frame 45", () => {
    const a = autoPath(two(1000, 1760), TALL);
    expect(a.lost).toHaveLength(1);
    expect(a.lost[0]!.from).toBeCloseTo(1.3, 1);
    expect(a.lost[0]!.to).toBeCloseTo(1.7, 1);
    expect(a.boxes[60]!.x).toBeGreaterThan(0.6); // the victim, stretch, after the impact
  });

  it("keeps a wide camera key's lost span whole when one body's region drops out now and then", () => {
    const f = film(90, (i) => ({ brute: [80, 400, 80, 200], stretch: i % 5 === 4 ? null : [1760, 400, 80, 200] }), () => ({}), { cam: "0:brute&stretch/4/1/0/0" });
    expect(autoPath(f, TALL).lost).toEqual([{ from: 0, to: 3 }]);
  });

  it("holds a body's last box through a dropout, so the frame doesn't jump to the other body", () => {
    const f = film(60, (i) => ({ brute: [900, 400, 60, 200], stretch: i >= 25 && i < 33 ? null : [600, 400, 60, 200] }), () => ({}), { cam: "0:brute&stretch/4/1/0/0" });
    const a = autoPath(f, TALL);
    for (let i = 1; i < 60; i++) expect(Math.abs(a.boxes[i]!.x - a.boxes[i - 1]!.x)).toBeLessThan(0.02);
    expect(a.lost).toEqual([]);
  });
});

describe("a camera key that names all", () => {
  const cast = (xs: number[]) => film(90, () => Object.fromEntries(["brute", "gunner", "bomber", "stretch"].map((n, i) => [n, [xs[i]!, 400, 80, 200]])), () => ({}), { cam: "0:all/14/6/20/0" });

  it("names every body in the film, so a cast too wide for the shape is flagged", () => {
    const a = autoPath(cast([80, 700, 1200, 1760]), TALL);
    expect(a.lost).toEqual([{ from: 0, to: 3 }]);
  });

  it("frames the whole cast when it fits, and flags nothing", () => {
    const a = autoPath(cast([900, 960, 1020, 1080]), TALL);
    expect(a.lost).toEqual([]);
    const box = a.boxes[45]!;
    expect(box.x).toBeLessThanOrEqual(900 / 1920 + 0.01);
    expect(box.x + box.w).toBeGreaterThanOrEqual(1160 / 1920 - 0.01);
  });

  it("drops a body that has left the picture out of all after half a second", () => {
    const f = film(90, (i) => ({ brute: i < 30 ? [1760, 400, 80, 200] : null, gunner: [900, 400, 80, 200], bomber: [960, 400, 80, 200], stretch: [1020, 400, 80, 200] }), () => ({}), { cam: "0:all/14/6/20/0" });
    const a = autoPath(f, TALL);
    expect(a.lost).toHaveLength(1);
    expect(a.lost[0]!.from).toBe(0);
    expect(a.lost[0]!.to).toBeLessThanOrEqual(1.6); // gone at frame 30, out of all by about 45
    expect(a.lost[0]!.to).toBeGreaterThan(1);
    const box = a.boxes[80]!;
    expect(box.x + box.w).toBeLessThan(1200 / 1920);
  });
});

describe("a sampled track, a recording's people at a few rows a second", () => {
  /** A 1920x1080 film of 300 frames at 30 fps with a row every 6th frame (5 a second): P1 walking right 30 px a row. */
  const sampled = (parameters: Record<string, unknown> = { sampleFps: 5, frames: 300 }): FilmData => ({
    fps: 30,
    width: 1920,
    height: 1080,
    parameters,
    rows: Array.from({ length: 50 }, (_, i) => ({ frame: i * 6, regions: { P1: [400 + i * 30, 300, 200, 600] as [number, number, number, number] } })),
  });

  it("is framed on every frame between its rows, its box moving in a line, and as long as its film", () => {
    const a = autoPath(sampled(), TALL);
    expect(a.boxes).toHaveLength(300);
    // The raw box moves 5 px a frame; smoothing follows it, so no two frames are the same box (a stepping path repeats five of six).
    const distinct = new Set(a.boxes.slice(0, 295).map((b) => b!.x));
    expect(distinct.size).toBe(295);
    for (let f = 1; f < 295; f++) expect(a.boxes[f]!.x).toBeGreaterThan(a.boxes[f - 1]!.x);
    expect(a.lost).toEqual([]);
  });

  it("steps from row to row when it isn't told its sampling rate, as a track with rows on some frames only always did", () => {
    const a = autoPath(sampled({}), TALL);
    expect(a.boxes).toHaveLength(295);
    const distinct = new Set(a.boxes.map((b) => b!.x));
    expect(distinct.size).toBeLessThan(60);
  });

  it("counts the people on screen between rows as on screen: the one who leaves for one sample is not framed alone", () => {
    const f = sampled();
    // P2 is on stage in every row but the 11th.
    f.rows = f.rows.map((r, i) => ({ ...r, regions: { ...(r.regions as object), P2: i === 10 ? null : [1500, 300, 200, 600] } }));
    const a = autoPath(f, TALL);
    // Frames 60 to 66 are between the rows 10 and 11 (frames 60 and 66), 12 frames from P2's rows either side: beyond the bridge, P2 is not shown there.
    // The path holds its box (P2's last), so there is no sudden jump to P1 alone and back.
    for (let g = 1; g < 295; g++) expect(Math.abs(a.boxes[g]!.x - a.boxes[g - 1]!.x)).toBeLessThan(0.05);
  });

  it("makes a track with a row on every frame come out exactly as it did, whatever sampling it says", () => {
    const dense = film(90, (i) => ({ brute: [800 + i * 5, 400, 100, 200], stretch: i < 40 ? null : [1500 - i * 3, 400, 100, 200] }), () => ({}), {});
    const base = autoPath(dense, TALL);
    expect(autoPath({ ...dense, parameters: { sampleFps: 30, frames: 500 } }, TALL)).toEqual(base);
    expect(autoPath({ ...dense, parameters: { frames: 500 } }, TALL)).toEqual(base);
    expect(base.boxes).toHaveLength(90);
  });
});
