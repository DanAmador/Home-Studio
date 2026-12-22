import { describe, expect, it } from "vitest";
import { DEFAULTS, parseDetections, trackPeople, type DetectionsHeader, type Sample } from "../../prep-modules/people-bytetrack/bytetrack";

/**
 * The tracker of the people.bytetrack prep module on detections made up for it: a picture of 1920x1080 at 30 fps looked
 * at 5 times a second, a person a box and the audience a row of small ones along the bottom.
 */

const header: DetectionsHeader = { width: 1920, height: 1080, fps: 30, sampleFps: 5 };
type Box = number[];

/** Samples from `from` to `to` seconds, each with the boxes `at` gives for its time. */
function samples(to: number, at: (t: number) => Box[], from = 0): Sample[] {
  const out: Sample[] = [];
  for (let i = Math.round(from * 5); i < to * 5; i++) {
    const t = i / 5;
    out.push({ t, frame: Math.round(t * 30), boxes: at(t) });
  }
  return out;
}

/** A person 120 wide and 360 tall, standing on the stage with the left edge at `x`. */
const person = (x: number, confidence = 0.99): Box => [x, 300, 120, 360, confidence];
/** An audience member's head, low in the picture. */
const head = (x: number): Box => [x, 880, 90, 110, 0.8];

const where = (film: ReturnType<typeof trackPeople>["film"], row: number, id: string) => film.rows[row]!.regions[id]?.[0];

describe("the tracker of the people.bytetrack module", () => {
  it("follows one person walking across the picture and writes a row for every sample, as FilmData", () => {
    const { film, people } = trackPeople({ ...header, frames: 600 }, samples(20, (t) => [person(100 + t * 70)]));
    expect(people.map((p) => [p.id, p.seconds])).toEqual([["P1", 20]]);
    expect(film.rows).toHaveLength(100);
    expect(film.rows.every((r) => Object.keys(r.regions).join() === "P1")).toBe(true);
    expect(film).toMatchObject({ fps: 30, width: 1920, height: 1080, parameters: { sampleFps: 5, frames: 600, stage: DEFAULTS.stage } });
    expect(film.rows[0]).toEqual({ frame: 0, regions: { P1: [100, 300, 120, 360] } });
    expect(where(film, 50, "P1")).toBe(100 + 10 * 70);
    expect(film.rows[50]!.frame).toBe(300);
  });

  it("keeps two people apart as they cross, by where each was going", () => {
    // Left to right and right to left at the same height and size, one over the other for a moment around 8.9 s.
    const { film, people } = trackPeople(header, samples(20, (t) => [person(300 + t * 70), person(1500 - t * 65)]));
    expect(people.map((p) => p.id)).toEqual(["P1", "P2"]);
    const startsLeft = Object.entries(film.rows[0]!.regions).find(([, b]) => b[0] < 960)![0];
    const endsRight = Object.entries(film.rows[99]!.regions).find(([, b]) => b[0] > 960)![0];
    expect(endsRight).toBe(startsLeft);
    // No jump anywhere: each name moves at most a few dozen pixels between samples.
    for (const id of ["P1", "P2"]) for (let i = 1; i < 100; i++) expect(Math.abs(where(film, i, id)! - where(film, i - 1, id)!)).toBeLessThan(60);
  });

  it("holds a person who steps off and comes back near where they left as the same P, and not when it is turned off", () => {
    const walk = (t: number): Box[] => (t < 10 ? [person(400)] : t >= 14 ? [person(460)] : []);
    const joined = trackPeople(header, samples(24, walk));
    expect(joined.people.map((p) => [p.id, p.seconds])).toEqual([["P1", 20]]);
    // Nothing is made up for the 4 s the person was off: those rows have nobody.
    expect(joined.film.rows[60]!.regions).toEqual({});
    expect(joined.film.rows[5]!.regions.P1).toBeDefined();
    expect(joined.film.rows[100]!.regions.P1).toBeDefined();

    const split = trackPeople(header, samples(24, walk), { rejoinSeconds: 0, sameSpot: 0 });
    expect(split.people.map((p) => p.id)).toEqual(["P1", "P2"]);
  });

  it("does not take someone who comes in far away, or much bigger, for the person who left", () => {
    const far = trackPeople(header, samples(24, (t) => (t < 10 ? [person(100)] : t >= 12 ? [person(1700)] : [])));
    expect(far.people.map((p) => p.id)).toEqual(["P1", "P2"]);
    const big = trackPeople(header, samples(24, (t) => (t < 10 ? [person(400)] : t >= 12 ? [[400, 100, 300, 900, 0.99]] : [])));
    expect(big.people.map((p) => p.id)).toEqual(["P1", "P2"]);
  });

  it("leaves the audience out by where its boxes are, unless the stage is the whole picture", () => {
    const room = samples(10, (t) => [person(600 + t * 20), head(200), head(900), head(1500)]);
    const stage = trackPeople(header, room);
    expect(stage.people.map((p) => p.id)).toEqual(["P1"]);
    expect(stage.film.rows.every((r) => Object.keys(r.regions).length === 1)).toBe(true);
    const everyone = trackPeople(header, room, { stage: 1 });
    expect(everyone.people).toHaveLength(4);
  });

  it("judges audience or stage by the box's top, so a tall comedian centred low in a vertical picture stays P1", () => {
    const tall: DetectionsHeader = { width: 1080, height: 1920, fps: 30, sampleFps: 5 };
    // 1080x1920: a standing comedian 400 wide and 700 tall centred at 0.66 of the height (top at 0.48), heads low down.
    const comedian = (t: number): Box => [300 + t * 5, 1267 - 350, 400, 700, 0.9];
    const heads = (x: number): Box => [x, 1500, 150, 200, 0.8];
    const { people, film } = trackPeople(tall, samples(20, (t) => [comedian(t), heads(100), heads(700)]));
    expect(people.map((p) => [p.id, p.seconds])).toEqual([["P1", 20]]);
    expect(film.rows.every((r) => Object.keys(r.regions).join() === "P1")).toBe(true);
  });

  it("names the person on screen longest P1, and drops one who is only there for a moment", () => {
    const { people, film } = trackPeople(
      header,
      samples(30, (t) => [...(t < 8 ? [person(200)] : []), ...(t >= 4 ? [person(1200)] : []), ...(t >= 20 && t < 20.6 ? [person(700)] : [])]),
    );
    expect(people.map((p) => [p.id, p.seconds, p.first])).toEqual([
      ["P1", 26, 4],
      ["P2", 8, 0],
    ]);
    expect(where(film, 0, "P2")).toBe(200);
    expect(where(film, 100, "P1")).toBe(1200);
  });

  it("gives a person the detector missed for a sample or two the boxes in between, and a longer miss no boxes", () => {
    const miss = (from: number, to: number) => trackPeople(header, samples(20, (t) => (t >= from && t < to ? [] : [person(300 + t * 30)]))).film.rows;
    const short = miss(9.9, 10.5);
    expect(short.every((r) => r.regions.P1)).toBe(true);
    // The made-up box is between its neighbours.
    const at = short.findIndex((r) => r.frame === 300);
    expect(short[at]!.regions.P1![0]).toBeGreaterThan(short[at - 1]!.regions.P1![0]);
    expect(short[at]!.regions.P1![0]).toBeLessThan(short[at + 1]!.regions.P1![0]);
    const long = miss(9, 11.2);
    expect(long.filter((r) => !r.regions.P1).length).toBeGreaterThan(5);
  });

  it("ignores a box the detector is hardly sure of unless it keeps a track going", () => {
    const faint = trackPeople(header, samples(10, () => [person(500, 0.05)]));
    expect(faint.people).toEqual([]);
    // Half sure now and then, sure the rest of the time: one person.
    const wavering = trackPeople(header, samples(10, (t) => [person(500, Math.round(t * 5) % 3 === 1 ? 0.3 : 0.9)]));
    expect(wavering.people.map((p) => p.id)).toEqual(["P1"]);
    expect(wavering.film.rows.every((r) => r.regions.P1)).toBe(true);
  });

  it("answers for a recording nobody is on stage in with a row for every sample and no one named", () => {
    const { film, people } = trackPeople({ ...header, frames: 450 }, samples(15, () => []));
    expect(people).toEqual([]);
    expect(film.rows).toHaveLength(75);
    expect(film.rows.every((r) => Object.keys(r.regions).length === 0)).toBe(true);
    expect(film.parameters.frames).toBe(450);
    expect(JSON.parse(JSON.stringify(film))).toEqual(film);
  });

  it("holds three people standing in a row as three, however long each is missed, and never hands one the neighbour's box", () => {
    // 1920x1080, three people a body and a half apart; each is missed for 15 s (a head in front) at a different time, longer
    // than a rejoin, and the middle one leans toward the left one now and then.
    const row = (t: number): Box[] => [
      ...(t >= 20 && t < 35 ? [] : [person(400)]),
      ...(t >= 50 && t < 65 ? [] : [person(t % 10 < 1 ? 520 : 580)]),
      ...(t >= 80 && t < 95 ? [] : [person(760)]),
    ];
    const { people, film } = trackPeople(header, samples(120, row));
    expect(people.map((p) => p.id)).toEqual(["P1", "P2", "P3"]);
    for (const id of ["P1", "P2", "P3"]) {
      const xs = film.rows.map((r) => r.regions[id]?.[0]).filter((x) => x !== undefined);
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(60);
    }
    const apart = trackPeople(header, samples(120, row), { sameSpot: 0 });
    expect(apart.people.length).toBeGreaterThan(3);
  });

  it("clips a box that runs past the picture and keeps one row for each frame", () => {
    const { film } = trackPeople(header, [
      { t: 0, frame: 0, boxes: [[1800, 300, 200, 360, 0.9]] },
      { t: 0.2, frame: 6, boxes: [[1800, 300, 200, 360, 0.9]] },
      { t: 0.2, frame: 6, boxes: [] },
      { t: 0.4, frame: 12, boxes: [[1800, 300, 200, 360, 0.9]] },
    ], { minSeconds: 0 });
    expect(film.rows.map((r) => r.frame)).toEqual([0, 6, 12]);
    expect(film.rows[0]!.regions.P1).toEqual([1800, 300, 120, 360]);
  });
});

describe("a detections file", () => {
  const text = ['{"width":1920,"height":1080,"fps":30,"sampleFps":5,"frames":900}', '{"t":0,"frame":0,"boxes":[[1,2,3,4,0.9]]}', '{"t":0.2,"frame":6,"boxes":[]}', ""].join("\n");

  it("is a header and a line for each sample", () => {
    const { header: h, samples: s } = parseDetections(text);
    expect(h).toEqual({ width: 1920, height: 1080, fps: 30, sampleFps: 5, frames: 900 });
    expect(s).toEqual([
      { t: 0, frame: 0, boxes: [[1, 2, 3, 4, 0.9]] },
      { t: 0.2, frame: 6, boxes: [] },
    ]);
  });

  it("says which line is wrong", () => {
    expect(() => parseDetections("")).toThrow(/empty/);
    expect(() => parseDetections('{"width":1920}')).toThrow(/header needs/);
    expect(() => parseDetections(text.replace("[]}", "}"))).toThrow(/Line 3/);
    expect(() => parseDetections(text.replace('{"t":0,', "nonsense{"))).toThrow(/Line 2/);
  });
});
