/**
 * The tracker of the people.bytetrack prep module: the detections a detector made (boxes at a few frames a second) become
 * a few people, each with a stable name, as FilmData's regions (the shape the framer reads). Pure, no dependencies, and
 * written as TypeScript that Node runs as it is, so the engine's tests import it and the module's command runs it.
 *
 * The matching is ByteTrack's: the boxes the detector is sure of take the tracks first, the ones it is less sure of take
 * what is left, and a box nothing took starts a track. A track predicts where its person is now from the way they were
 * going (a constant velocity), and a box takes a track by how much it overlaps the prediction and how far its centre is.
 * A second pass holds people who stay in their place as one each, by place (a fixed camera on a row of people), a third joins
 * the tracks left that are the same person leaving and coming back, by time, and the people are named P1, P2, ... by how long they
 * are on screen, the longest first.
 */

/** A box in pixels of the picture, origin top left. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The first line of a detections file: what the picture is and how it was sampled. */
export interface DetectionsHeader {
  width: number;
  height: number;
  /** The recording's own frame rate: a row's `frame` counts in it. */
  fps: number;
  /** How many samples a second the detector looked at. */
  sampleFps: number;
  /** The recording's frame count, when the detector knew it. */
  frames?: number;
}

/** One sample: the frame it is, its time, and each box the detector found as [x, y, w, h, confidence] in pixels. A sample with nobody in it is still a line. */
export interface Sample {
  t: number;
  frame: number;
  boxes: number[][];
}

export interface TrackParams {
  /** Boxes whose top (the head) is below this share of the picture's height are the audience's, not the stage's, whatever the picture's shape; 1 keeps every box. */
  stage: number;
  /** A box below this confidence is not looked at. */
  minConfidence: number;
  /** A box at or above this takes tracks first; the ones between it and `minConfidence` take what is left. */
  highConfidence: number;
  /** A person on screen for less than this, in all, is left out. */
  minSeconds: number;
  /** A track nobody takes a box for this long is finished. */
  lostSeconds: number;
  /** A finished track is joined to one that starts at most this long after it (a person who left and came back); 0 turns it off. */
  rejoinSeconds: number;
  /** A person missed for at most this long between two boxes gets the boxes between, so a missed sample is not a gap. */
  fillSeconds: number;
  /**
   * Two people whose boxes stand, as a rule, at most this many box widths apart (their middles and their tops) and as wide as one
   * another are one person who stays in their place, however long they were missed in between: a camera that doesn't move, on
   * people who stand in a row. 0 turns it off.
   */
  sameSpot: number;
}

export const DEFAULTS: TrackParams = { stage: 0.65, minConfidence: 0.1, highConfidence: 0.5, minSeconds: 1, lostSeconds: 1, rejoinSeconds: 10, fillSeconds: 1, sameSpot: 0.5 };

/** FilmData as the framer reads it: a filmed game's data track. */
export interface Regions {
  fps: number;
  width: number;
  height: number;
  parameters: Record<string, unknown>;
  rows: { frame: number; regions: Record<string, [number, number, number, number]> }[];
}

/** What the tracker found, besides the regions: the people by name, with how long each is on screen. */
export interface Tracked {
  film: Regions;
  people: { id: string; seconds: number; first: number; last: number }[];
}

/** Sideways, a body's width is the measure: people standing in a row are a width or so apart, and a box more than half a width off where a person was going is the neighbour's. */
const SIDEWAYS = 0.5;
const centre = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  const both = w * h;
  return both / (a.w * a.h + b.w * b.h - both);
}

/** How far apart two boxes' centres are, in heights of the taller one: people are tall, so their own size is the measure. */
const apart = (a: Rect, b: Rect) => Math.hypot(centre(a).x - centre(b).x, centre(a).y - centre(b).y) / Math.max(a.h, b.h, 1);

/** How much a box is wanted by a track's predicted one, lower the better; null when they are too far apart to be one person. */
function cost(predicted: Rect, box: Rect): number | null {
  const iou = overlap(predicted, box);
  const far = apart(predicted, box);
  if (iou < 0.05 && far > 0.5) return null;
  if (Math.abs(centre(predicted).x - centre(box).x) > SIDEWAYS * Math.max(predicted.w, box.w)) return null;
  return 1 - iou + 0.5 * far;
}

interface Track {
  id: number;
  /** Where each box of it was seen: the sample's index and the box. */
  seen: { at: number; box: Rect }[];
  /** Centre velocity, pixels a second. */
  vx: number;
  vy: number;
  /** The last sample time it took a box. */
  t: number;
}

const last = (track: Track) => track.seen[track.seen.length - 1]!;

/** Where a track's person is by `t`, going on the way they were (for at most a second, or a lost track flies off). */
function predicted(track: Track, t: number): Rect {
  const box = last(track).box;
  const dt = Math.min(Math.max(0, t - track.t), 1);
  return { ...box, x: box.x + track.vx * dt, y: box.y + track.vy * dt };
}

/** One-to-one matches by lowest cost first: with a handful of people in a picture this is the best assignment the Hungarian method would find, without it. */
function assign(tracks: Track[], boxes: Rect[], t: number): { pairs: [number, number][]; tracks: number[]; boxes: number[] } {
  const options: { cost: number; track: number; box: number }[] = [];
  tracks.forEach((track, i) => {
    const there = predicted(track, t);
    boxes.forEach((box, j) => {
      const c = cost(there, box);
      if (c !== null) options.push({ cost: c, track: i, box: j });
    });
  });
  options.sort((a, b) => a.cost - b.cost);
  const takenTrack = new Set<number>();
  const takenBox = new Set<number>();
  const pairs: [number, number][] = [];
  for (const o of options) {
    if (takenTrack.has(o.track) || takenBox.has(o.box)) continue;
    takenTrack.add(o.track);
    takenBox.add(o.box);
    pairs.push([o.track, o.box]);
  }
  return {
    pairs,
    tracks: tracks.map((_, i) => i).filter((i) => !takenTrack.has(i)),
    boxes: boxes.map((_, j) => j).filter((j) => !takenBox.has(j)),
  };
}

function take(track: Track, at: number, t: number, box: Rect): void {
  const before = last(track).box;
  const dt = t - track.t;
  if (dt > 0) {
    // Smoothed, so one box that jumps doesn't send the prediction away.
    track.vx = 0.5 * track.vx + (0.5 * (centre(box).x - centre(before).x)) / dt;
    track.vy = 0.5 * track.vy + (0.5 * (centre(box).y - centre(before).y)) / dt;
  }
  track.seen.push({ at, box });
  track.t = t;
}

/** The first pass: tracks made frame to frame from the stage's boxes. */
function follow(samples: Sample[], stageBoxes: { box: Rect; confidence: number }[][], p: TrackParams): Track[] {
  const all: Track[] = [];
  let live: Track[] = [];
  samples.forEach((sample, at) => {
    const t = sample.t;
    live = live.filter((track) => t - track.t <= p.lostSeconds);
    const boxes = stageBoxes[at]!;
    const high = boxes.filter((b) => b.confidence >= p.highConfidence).map((b) => b.box);
    const low = boxes.filter((b) => b.confidence < p.highConfidence).map((b) => b.box);
    const first = assign(live, high, t);
    for (const [i, j] of first.pairs) take(live[i]!, at, t, high[j]!);
    const rest = first.tracks.map((i) => live[i]!);
    const second = assign(rest, low, t);
    for (const [i, j] of second.pairs) take(rest[i]!, at, t, low[j]!);
    for (const j of first.boxes) {
      const track: Track = { id: all.length, seen: [{ at, box: high[j]! }], vx: 0, vy: 0, t };
      all.push(track);
      live.push(track);
    }
  });
  return all;
}

/** The third pass: finished tracks chained when one is a person leaving and the next the same one coming back, by where and how big and how soon. */
function rejoin(tracks: Track[], samples: Sample[], p: TrackParams): Track[][] {
  const chains = tracks.map((t) => [t]);
  if (p.rejoinSeconds <= 0) return chains;
  const options: { cost: number; from: number; to: number }[] = [];
  tracks.forEach((a, i) => {
    tracks.forEach((b, j) => {
      const gap = samples[b.seen[0]!.at]!.t - a.t;
      if (i === j || gap <= 0 || gap > p.rejoinSeconds) return;
      const out = last(a).box;
      const back = b.seen[0]!.box;
      const ratio = Math.log(back.h / out.h);
      // Someone can walk about two thirds of a body's height in a second: how far away they may come back grows with how long they were gone.
      const reach = 1 + 0.7 * gap;
      const far = apart(out, back);
      if (far > reach || Math.abs(ratio) > Math.log(1.7)) return;
      options.push({ cost: far / reach + Math.abs(ratio), from: i, to: j });
    });
  });
  options.sort((a, b) => a.cost - b.cost);
  const next = new Map<number, number>();
  const before = new Set<number>();
  for (const o of options) {
    if (next.has(o.from) || before.has(o.to)) continue;
    next.set(o.from, o.to);
    before.add(o.to);
  }
  const out: Track[][] = [];
  tracks.forEach((track, i) => {
    if (before.has(i)) return;
    const chain = [track];
    for (let at = next.get(i); at !== undefined; at = next.get(at)) chain.push(tracks[at]!);
    out.push(chain);
  });
  return out;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

const median = (xs: number[]) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};

type Seen = { at: number; box: Rect }[];

/**
 * The pass before the rejoin, for people who stay in their place: a person (longest on screen first) whose usual box is where another's is,
 * and as wide, is that person, missed for longer than `rejoinSeconds` (a head in front, a turn away); two people can't stand in
 * one place, so where both have a box (the detector's second box over one person) the longer one's stands.
 */
function sameSpot(people: Seen[], p: TrackParams, sampleFps: number): Seen[] {
  if (p.sameSpot <= 0) return people;
  const kept: { seen: Seen; at: Set<number>; x: number; top: number; w: number }[] = [];
  for (const seen of [...people].sort((a, b) => b.length - a.length)) {
    const x = median(seen.map((s) => s.box.x + s.box.w / 2));
    const top = median(seen.map((s) => s.box.y));
    const w = median(seen.map((s) => s.box.w));
    let best: (typeof kept)[number] | null = null;
    let bestFar = Infinity;
    for (const k of kept) {
      const far = Math.max(Math.abs(k.x - x), Math.abs(k.top - top)) / Math.max(k.w, w);
      if (far > p.sameSpot || Math.abs(Math.log(w / k.w)) > Math.log(1.5) || far >= bestFar) continue;
      best = k;
      bestFar = far;
    }
    if (!best) {
      kept.push({ seen: [...seen], at: new Set(seen.map((s) => s.at)), x, top, w });
      continue;
    }
    for (const s of seen) if (!best.at.has(s.at)) (best.seen.push(s), best.at.add(s.at));
  }
  // A person who keeps to their spot (most of their boxes in it) and has a box well out of it, in the spot of a neighbour who
  // keeps to theirs and was seen a moment before or after but not then, was handed the neighbour's box: it goes back to them.
  const off = (k: (typeof kept)[number], box: Rect) => Math.abs(box.x + box.w / 2 - k.x) / k.w;
  const settled = kept.filter((k) => k.seen.filter((s) => off(k, s.box) <= p.sameSpot).length >= 0.7 * k.seen.length);
  const near = Math.max(1, Math.round(2 * sampleFps));
  const around = (o: (typeof kept)[number], at: number) => {
    for (let d = 1; d <= near; d++) if (o.at.has(at - d) || o.at.has(at + d)) return true;
    return false;
  };
  for (const k of settled) {
    k.seen = k.seen.filter((s) => {
      if (off(k, s.box) <= p.sameSpot * 1.5) return true;
      const to = settled.find((o) => o !== k && off(o, s.box) <= p.sameSpot && !o.at.has(s.at) && around(o, s.at));
      if (!to) return true;
      to.seen.push(s);
      to.at.add(s.at);
      k.at.delete(s.at);
      return false;
    });
  }
  for (const k of kept) k.seen.sort((a, b) => a.at - b.at);
  return kept.map((k) => k.seen).filter((seen) => seen.length > 0);
}

/**
 * The detections as people: boxes by name, a row for every sample (an empty one too, so a missing row is never mistaken for
 * a gap), and the people by how long they are on screen. The picture's frame count and the rate the detector looked at
 * go into `parameters`, since the framer holds a person between rows that far apart.
 */
export function trackPeople(header: DetectionsHeader, samples: Sample[], params: Partial<TrackParams> = {}): Tracked {
  const p: TrackParams = { ...DEFAULTS, ...params };
  const rows = samples.filter((s, i) => i === 0 || s.frame > samples[i - 1]!.frame);
  const clamp = (r: Rect): Rect => {
    const x = Math.min(header.width, Math.max(0, r.x));
    const y = Math.min(header.height, Math.max(0, r.y));
    return { x, y, w: Math.max(0, Math.min(header.width, r.x + r.w) - x), h: Math.max(0, Math.min(header.height, r.y + r.h) - y) };
  };
  const stageBoxes = rows.map((s) =>
    s.boxes
      .filter((b) => b.length >= 4 && b.slice(0, 4).every(Number.isFinite))
      .map((b) => ({ box: clamp({ x: b[0]!, y: b[1]!, w: b[2]!, h: b[3]! }), confidence: b[4] ?? 1 }))
      .filter((b) => b.box.w > 0 && b.box.h > 0 && b.confidence >= p.minConfidence && b.box.y <= p.stage * header.height),
  );
  const interval = 1 / header.sampleFps;
  // A track of one box is a stray one, and is not offered a place in a person's chain.
  // People who keep to their place are put together first, by place, so the rejoin (by time) can't hand one the neighbour's return.
  const placed = sameSpot(follow(rows, stageBoxes, p).filter((t) => t.seen.length >= 2).map((t) => t.seen), p, header.sampleFps).map(
    (seen, id): Track => ({ id, seen, vx: 0, vy: 0, t: rows[seen[seen.length - 1]!.at]!.t }),
  );
  const people = rejoin(placed, rows, p)
    .map((chain) => chain.flatMap((t) => t.seen))
    .map((seen) => ({ seen, seconds: seen.length * interval, first: rows[seen[0]!.at]!.t }))
    .filter((person) => person.seconds >= p.minSeconds)
    .sort((a, b) => b.seconds - a.seconds || a.first - b.first);

  const named = people.map((person, i) => ({ id: `P${i + 1}`, ...person }));
  const boxesAt: Map<string, Rect>[] = rows.map(() => new Map());
  for (const person of named) {
    person.seen.forEach(({ at, box }, k) => {
      boxesAt[at]!.set(person.id, box);
      const next = person.seen[k + 1];
      if (!next || next.at - at < 2 || rows[next.at]!.t - rows[at]!.t > p.fillSeconds + 1e-9) return;
      for (let g = at + 1; g < next.at; g++) {
        const k2 = (rows[g]!.t - rows[at]!.t) / (rows[next.at]!.t - rows[at]!.t);
        boxesAt[g]!.set(person.id, { x: box.x + (next.box.x - box.x) * k2, y: box.y + (next.box.y - box.y) * k2, w: box.w + (next.box.w - box.w) * k2, h: box.h + (next.box.h - box.h) * k2 });
      }
    });
  }
  const frames = header.frames ?? rows.reduce((n, s) => Math.max(n, s.frame + 1), 0);
  return {
    film: {
      fps: header.fps,
      width: header.width,
      height: header.height,
      parameters: { sampleFps: header.sampleFps, frames, stage: p.stage },
      rows: rows.map((s, at) => ({
        frame: s.frame,
        regions: Object.fromEntries(
          [...boxesAt[at]!].map(([id, b]) => [id, [Math.round(b.x), Math.round(b.y), Math.round(b.w), Math.round(b.h)] as [number, number, number, number]]),
        ),
      })),
    },
    people: named.map((person) => ({ id: person.id, seconds: r1(person.seconds), first: rows[person.seen[0]!.at]!.t, last: rows[person.seen[person.seen.length - 1]!.at]!.t })),
  };
}

/** A detections file's text: the header line, then a sample on each. A line that isn't JSON, or a sample with no boxes list, is an error that names its line. */
export function parseDetections(text: string): { header: DetectionsHeader; samples: Sample[] } {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  if (lines.length === 0) throw new Error("The detections file is empty: it has no header line.");
  const parse = (line: string, n: number): Record<string, unknown> => {
    try {
      const value = JSON.parse(line) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch {
      /* named below */
    }
    throw new Error(`Line ${n} of the detections isn't a JSON object.`);
  };
  const head = parse(lines[0]!, 1);
  const num = (k: string) => (typeof head[k] === "number" && Number.isFinite(head[k]) && (head[k] as number) > 0 ? (head[k] as number) : null);
  const [width, height, fps, sampleFps] = [num("width"), num("height"), num("fps"), num("sampleFps")];
  if (!width || !height || !fps || !sampleFps) throw new Error("The detections' header needs a width, height, fps and sampleFps above 0.");
  const samples = lines.slice(1).map((line, i) => {
    const s = parse(line, i + 2);
    if (typeof s.t !== "number" || typeof s.frame !== "number" || !Array.isArray(s.boxes)) throw new Error(`Line ${i + 2} of the detections has no t, frame and boxes.`);
    return { t: s.t, frame: s.frame, boxes: s.boxes as number[][] };
  });
  return { header: { width, height, fps, sampleFps, ...(typeof head.frames === "number" ? { frames: head.frames } : {}) }, samples };
}
