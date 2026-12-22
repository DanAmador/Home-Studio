import { describe, expect, it } from "vitest";
import {
  QueryError,
  answer,
  collectRefs,
  decimate,
  evaluate,
  evaluateNamed,
  evaluateSpans,
  findRefCycle,
  normalizeHandle,
  queryProblems,
  sketch,
  trackLines,
  trackSentences,
  type CurveQuery,
  type Curve,
  type EvalTrack,
  type EvalWord,
  type NamedTrackQuery,
  type Span,
  type SpanQuery,
  type TrackSet,
} from "../src/tracks";

const HOP = 0.04;

/** A curve track of channels given as 0–1 numbers, stored as bytes the way the runner does. */
function curveTrack(id: string, channels: Record<string, number[]>, over: Partial<{ hop: number; start: number }> = {}): EvalTrack {
  const labels = Object.keys(channels);
  const frames = channels[labels[0]!]!.length;
  const bytes = new Uint8Array(labels.length * frames);
  labels.forEach((l, i) => channels[l]!.forEach((v, f) => (bytes[i * frames + f] = Math.round(v * 255))));
  return { id, kind: "curve", labels, hop: over.hop ?? HOP, start: over.start ?? 0, frames, bytes };
}

/** frames of `v` for `n` frames. */
const rep = (v: number, n: number): number[] => Array.from({ length: n }, () => v);
const set = (tracks: EvalTrack[], extra: Partial<TrackSet> = {}): TrackSet => ({ seconds: 100, tracks: Object.fromEntries(tracks.map((t) => [t.id, t])), ...extra });
const q = (handle: string, returns: "curve" | "spans", query: NamedTrackQuery["query"], params?: NamedTrackQuery["params"]): NamedTrackQuery => ({ id: `id-${handle}`, handle, returns, query, params });
const spans = (x: unknown): Span[] => x as Span[];
const ab = (s: Span[]) => s.map((x) => [x.start, x.end]);

const events = (rows: [string, number, number, string?][]): EvalTrack => ({
  id: "ev",
  kind: "events",
  labels: [...new Set(rows.map((r) => r[3] ?? "x"))],
  events: rows.map(([id, start, end, label]) => ({ id, label: label ?? "x", start, end })),
});
const segs = (id: string, rows: [string, string, number, number, string[]?][], names?: EvalTrack["names"]): EvalTrack => ({
  id,
  kind: "segments",
  labels: [...new Set(rows.map((r) => r[1]))],
  names,
  segments: rows.map(([sid, label, start, end, tags]) => ({ id: sid, label, start, end, tags })),
});

describe("curves", () => {
  // 1 s of 0.1, 1 s of 0.9, 1 s of 0.1 at 40 ms: 25 frames each.
  const c = curveTrack("sounds", { A: [...rep(0.1, 25), ...rep(0.9, 25), ...rep(0.1, 25)], B: rep(0.5, 75) });

  it("reads a channel as bytes over 255", () => {
    const got = evaluate({ op: "channel", track: "sounds", label: "A" }, set([c])) as Curve;
    expect(got.hop).toBe(HOP);
    expect(got.values.length).toBe(75);
    expect(got.values[30]).toBeCloseTo(0.9, 2);
  });

  it("refuses a channel or a track that isn't there", () => {
    expect(() => evaluate({ op: "channel", track: "sounds", label: "Z" }, set([c]))).toThrow(QueryError);
    expect(() => evaluate({ op: "channel", track: "nope", label: "A" }, set([c]))).toThrow(/no track/);
  });

  it("takes the max and the mean of curves", () => {
    const a: CurveQuery = { op: "channel", track: "sounds", label: "A" };
    const b: CurveQuery = { op: "channel", track: "sounds", label: "B" };
    const mx = evaluate({ op: "max", of: [a, b] }, set([c])) as Curve;
    const mn = evaluate({ op: "mean", of: [a, b] }, set([c])) as Curve;
    expect(mx.values[0]).toBeCloseTo(0.5, 2);
    expect(mx.values[30]).toBeCloseTo(0.9, 2);
    expect(mn.values[0]).toBeCloseTo(0.3, 2);
    expect(mn.values[30]).toBeCloseTo(0.7, 2);
    expect(() => evaluate({ op: "max", of: [] }, set([c]))).toThrow(QueryError);
  });

  it("median drops a blip shorter than half its window and keeps a plateau", () => {
    const blip = curveTrack("s", { A: [...rep(0, 20), 1, ...rep(0, 20), ...rep(1, 20), ...rep(0, 20)] });
    const got = evaluate({ op: "median", of: { op: "channel", track: "s", label: "A" }, seconds: 0.4 }, set([blip])) as Curve;
    expect(got.values[20]).toBe(0); // the one-frame blip is gone
    expect(got.values[50]).toBe(1); // the plateau stays
    expect(got.values[0]).toBe(0);
  });

  it("median of zero seconds is the curve itself", () => {
    const got = evaluate({ op: "median", of: { op: "channel", track: "sounds", label: "A" }, seconds: 0 }, set([c])) as Curve;
    expect(got.values[30]).toBeCloseTo(0.9, 2);
  });

  it("reads a curve that starts late from where it starts", () => {
    const late = curveTrack("s", { A: [...rep(0, 5), ...rep(1, 5)] }, { start: 10 });
    const got = evaluateSpans({ op: "above", of: { op: "channel", track: "s", label: "A" }, on: 0.5 }, set([late]));
    expect(got).toEqual([{ start: 10.2, end: 10.4, peak: 1 }]);
  });
});

describe("above, with hysteresis", () => {
  // Rises past 0.6, sags to 0.5 (under the on bar, over the off bar), falls to 0.1, then a bump to 0.55 that never reaches on.
  const wobble = curveTrack("s", { A: [0.1, 0.7, 0.8, 0.5, 0.6, 0.7, 0.1, 0.1, 0.55, 0.55, 0.1] });
  const a: CurveQuery = { op: "channel", track: "s", label: "A" };

  it("holds a span through a sag that stays over the off bar", () => {
    const got = evaluateSpans({ op: "above", of: a, on: 0.6, off: 0.4 }, set([wobble]));
    expect(ab(got)).toEqual([[0.04, 0.24]]);
    expect(got[0]!.peak).toBeCloseTo(0.8, 2);
  });

  it("is cut in two by the same sag without hysteresis, and off defaults to on", () => {
    const got = evaluateSpans({ op: "above", of: a, on: 0.6 }, set([wobble]));
    expect(ab(got)).toEqual([
      [0.04, 0.12],
      [0.16, 0.24],
    ]);
  });

  it("a bump that never reaches on starts nothing, however low off is", () => {
    expect(evaluateSpans({ op: "above", of: a, on: 0.6, off: 0.2 }, set([wobble])).some((s) => s.start >= 0.3)).toBe(false);
  });

  it("closes a span still open at the end of the curve", () => {
    const end = curveTrack("s", { A: [0, 1, 1] });
    expect(ab(evaluateSpans({ op: "above", of: { op: "channel", track: "s", label: "A" }, on: 0.5 }, set([end])))).toEqual([[0.04, 0.12]]);
  });

  it("an off above on is no higher than on", () => {
    const got = evaluateSpans({ op: "above", of: a, on: 0.6, off: 0.9 }, set([wobble]));
    expect(ab(got)).toEqual([
      [0.04, 0.12],
      [0.16, 0.24],
    ]);
  });
});

describe("the bar is a param", () => {
  const curve = curveTrack("s", { A: [...rep(0, 10), ...rep(0.3, 10), ...rep(0, 10), ...rep(0.8, 10), ...rep(0, 10)] });
  const laughs = q("laughs", "spans", { op: "above", of: { op: "channel", track: "s", label: "A" }, on: { param: "bar" }, off: { param: "bar", plus: -0.2 } }, { bar: { value: 0.5, min: 0, max: 1 } });
  const tracks = set([curve], { queries: [laughs] });

  it("changing the param changes the events, with nothing else run", () => {
    expect(evaluateNamed("laughs", tracks).result).toHaveLength(1);
    expect(evaluateNamed("laughs", tracks, { bar: 0.2 }).result).toHaveLength(2);
    expect(evaluateNamed("laughs", tracks, { bar: 0.9 }).result).toHaveLength(0);
  });

  it("takes the call's value over the recording's, and the recording's over the default", () => {
    expect(evaluateNamed("laughs", tracks).params).toEqual({ bar: 0.5 });
    const saved = set([curve], { queries: [laughs], saved: { laughs: { bar: 0.2 } } });
    expect(evaluateNamed("laughs", saved).params).toEqual({ bar: 0.2 });
    expect(evaluateNamed("laughs", saved).result).toHaveLength(2);
    expect(evaluateNamed("laughs", saved, { bar: 0.9 }).params).toEqual({ bar: 0.9 });
  });

  it("an offset param reads its value times and plus", () => {
    const got = evaluateSpans({ op: "above", of: { op: "channel", track: "s", label: "A" }, on: { param: "bar", times: 0.5, plus: 0.1 } }, tracks, { bar: 0.4 });
    expect(got).toHaveLength(2); // 0.3 bar: both bumps clear it
    expect(() => evaluateSpans({ op: "above", of: { op: "channel", track: "s", label: "A" }, on: { param: "bar" } }, tracks)).toThrow(/bar/);
  });

  it("answers a call with the params it used, the count and the seconds, and caps it", () => {
    const a = answer(tracks, { recording: "f/a.mp4", handle: "@Laughs", params: { bar: 0.2 } });
    expect(a).toMatchObject({ recording: "f/a.mp4", handle: "laughs", params: { bar: 0.2 }, count: 2 });
    expect(a.seconds).toBeCloseTo(0.8, 5);
    const capped = answer(tracks, { recording: "f/a.mp4", handle: "laughs", params: { bar: 0.2 }, cap: 1 });
    expect(capped.spans).toHaveLength(1);
    expect(capped.truncated).toBe(true);
    expect(capped.count).toBe(2);
  });
});

describe("spans, words and silences", () => {
  const ev = events([
    ["e1", 1, 2, "hit"],
    ["e2", 5, 6, "miss"],
    ["e3", 8, 9, "hit"],
  ]);
  const seg = segs(
    "sp",
    [
      ["sp-1", "S1", 0, 4, ["a"]],
      ["sp-2", "S2", 4, 7, ["b"]],
      ["sp-3", "S1", 7, 10],
    ],
    [{ id: "S1", name: "Heckler", link: "P1" }],
  );

  it("reads events and segments with their ids and labels, filtered by label", () => {
    expect(evaluateSpans({ op: "spans", track: "ev", labels: ["hit"] }, set([ev]))).toEqual([
      { start: 1, end: 2, label: "hit", ids: ["e1"] },
      { start: 8, end: 9, label: "hit", ids: ["e3"] },
    ]);
    expect(evaluateSpans({ op: "spans", track: "sp", labels: ["S2"] }, set([seg]))).toEqual([{ start: 4, end: 7, label: "S2", ids: ["sp-2"] }]);
  });

  it("a label matches the owner's name for it, case-insensitively, and tags filter segments", () => {
    expect(evaluateSpans({ op: "spans", track: "sp", labels: ["heckler"] }, set([seg])).map((s) => s.ids)).toEqual([["sp-1"], ["sp-3"]]);
    expect(evaluateSpans({ op: "spans", track: "sp", tags: ["b"] }, set([seg])).map((s) => s.ids)).toEqual([["sp-2"]]);
  });

  it("refuses spans of a track that has none", () => {
    expect(() => evaluateSpans({ op: "spans", track: "s", labels: [] }, set([curveTrack("s", { A: [0] })]))).toThrow(/events or segments/);
  });

  const words: EvalWord[] = [
    { id: "w0", text: "So", start: 0, end: 0.3, speaker: "S1" },
    { id: "w1", text: "I", start: 0.4, end: 0.5, speaker: "S1" },
    { id: "w2", text: "went", start: 0.5, end: 0.9, speaker: "S1" },
    { id: "w3", text: "home.", start: 0.9, end: 1.4, speaker: "S1" },
    { id: "w4", text: "Went", start: 3, end: 3.3, speaker: "S2" },
    { id: "w5", text: "home?", start: 3.3, end: 3.8, speaker: "S2" },
  ];
  const wt: EvalTrack = { id: "w", kind: "words", labels: [], words, names: [{ id: "S2", name: "Host", link: null }] };

  it("reads words, one span each, and filters by speaker id or name", () => {
    expect(evaluateSpans({ op: "words", track: "w" }, set([wt]))).toHaveLength(6);
    expect(evaluateSpans({ op: "words", track: "w", speakers: ["S2"] }, set([wt])).map((s) => s.ids)).toEqual([["w4"], ["w5"]]);
    expect(evaluateSpans({ op: "words", track: "w", speakers: ["host"] }, set([wt])).map((s) => s.ids)).toEqual([["w4"], ["w5"]]);
  });

  it("finds a phrase of whole words in a row, ignoring case and punctuation", () => {
    expect(evaluateSpans({ op: "words", track: "w", text: "went home" }, set([wt]))).toEqual([
      { start: 0.5, end: 1.4, label: "S1", ids: ["w2", "w3"] },
      { start: 3, end: 3.8, label: "S2", ids: ["w4", "w5"] },
    ]);
    expect(evaluateSpans({ op: "words", track: "w", text: "wen" }, set([wt]))).toEqual([]);
    expect(evaluateSpans({ op: "words", track: "w", text: "home", speakers: ["S2"] }, set([wt])).map((s) => s.ids)).toEqual([["w5"]]);
  });

  it("silences are the gaps between words at least min long, and not the recording's ends", () => {
    expect(evaluateSpans({ op: "silences", track: "w", min: 1 }, set([wt]))).toEqual([{ start: 1.4, end: 3 }]);
    expect(evaluateSpans({ op: "silences", track: "w", min: 0.05 }, set([wt])).map((s) => [s.start, s.end])).toEqual([
      [0.3, 0.4],
      [1.4, 3],
    ]);
    expect(evaluateSpans({ op: "silences", track: "w", min: 3 }, set([wt]))).toEqual([]);
  });
});

describe("shaping spans", () => {
  const seg = segs("t", [
    ["a", "x", 1, 2],
    ["b", "x", 2.5, 3],
    ["c", "x", 6, 9],
  ]);
  const all: SpanQuery = { op: "spans", track: "t" };
  const t = set([seg]);

  it("minLength keeps spans at least that long, with their identity", () => {
    expect(evaluateSpans({ op: "minLength", of: all, seconds: 1 }, t)).toEqual([
      { start: 1, end: 2, label: "x", ids: ["a"] },
      { start: 6, end: 9, label: "x", ids: ["c"] },
    ]);
    expect(evaluateSpans({ op: "minLength", of: all, seconds: { param: "m" } }, t, { m: 2 }).map((s) => s.ids)).toEqual([["c"]]);
  });

  it("mergeGaps joins spans a gap apart or less, keeping every id", () => {
    expect(evaluateSpans({ op: "mergeGaps", of: all, seconds: 0.5 }, t)).toEqual([
      { start: 1, end: 3, label: "x", ids: ["a", "b"] },
      { start: 6, end: 9, label: "x", ids: ["c"] },
    ]);
    expect(evaluateSpans({ op: "mergeGaps", of: all, seconds: 0.4 }, t)).toHaveLength(3);
    expect(evaluateSpans({ op: "mergeGaps", of: all, seconds: 10 }, t)).toHaveLength(1);
  });

  it("pad widens each side and stays inside the recording", () => {
    expect(ab(evaluateSpans({ op: "pad", of: all, before: 2, after: 0.5 }, t))).toEqual([
      [0, 2.5],
      [0.5, 3.5],
      [4, 9.5],
    ]);
    expect(ab(evaluateSpans({ op: "pad", of: all, before: 0, after: 5 }, set([seg], { seconds: 10 })))[2]).toEqual([6, 10]);
  });

  it("and clips the left side to the time the others share, keeping its label and ids", () => {
    const other = segs("u", [["o1", "y", 1.5, 7]]);
    const got = evaluateSpans({ op: "and", of: [all, { op: "spans", track: "u" }] }, set([seg, other]));
    expect(got).toEqual([
      { start: 1.5, end: 2, label: "x", ids: ["a"] },
      { start: 2.5, end: 3, label: "x", ids: ["b"] },
      { start: 6, end: 7, label: "x", ids: ["c"] },
    ]);
    expect(evaluateSpans({ op: "and", of: [] }, t)).toEqual([]);
  });

  it("and of three is the time all three share", () => {
    const u = segs("u", [["o1", "y", 0, 6.5]]);
    const v = segs("v", [["v1", "z", 1.8, 8]]);
    const got = evaluateSpans({ op: "and", of: [all, { op: "spans", track: "u" }, { op: "spans", track: "v" }] }, set([seg, u, v]));
    expect(ab(got)).toEqual([
      [1.8, 2],
      [2.5, 3],
      [6, 6.5],
    ]);
  });

  it("or is the union in time, the left side's label and ids where they meet", () => {
    const other = segs("u", [["o1", "y", 2.8, 4]]);
    const got = evaluateSpans({ op: "or", of: [all, { op: "spans", track: "u" }] }, set([seg, other]));
    expect(got).toEqual([
      { start: 1, end: 2, label: "x", ids: ["a"] },
      { start: 2.5, end: 4, label: "x", ids: ["b"] },
      { start: 6, end: 9, label: "x", ids: ["c"] },
    ]);
    const first = evaluateSpans({ op: "or", of: [{ op: "spans", track: "u" }, all] }, set([seg, other]));
    expect(first[1]).toEqual({ start: 2.5, end: 4, label: "y", ids: ["o1"] });
  });

  it("not is the rest of the recording", () => {
    expect(ab(evaluateSpans({ op: "not", of: all }, set([seg], { seconds: 10 })))).toEqual([
      [0, 1],
      [2, 2.5],
      [3, 6],
      [9, 10],
    ]);
    expect(ab(evaluateSpans({ op: "not", of: { op: "or", of: [all, { op: "spans", track: "t", labels: ["none"] }] } }, set([seg], { seconds: 9 })))).toEqual([
      [0, 1],
      [2, 2.5],
      [3, 6],
    ]);
  });

  it("near keeps the spans with another within a gap, on the side asked", () => {
    const host = segs("h", [["h1", "H", 0, 4.9]]);
    const guest = segs("g", [
      ["g1", "G", 5, 6],
      ["g2", "G", 7, 8],
      ["g3", "G", 3, 4.5],
    ]);
    const s = set([host, guest]);
    const of: SpanQuery = { op: "spans", track: "g" };
    const to: SpanQuery = { op: "spans", track: "h" };
    expect(evaluateSpans({ op: "near", of, to, within: 0.5, side: "after" }, s).map((x) => x.ids)).toEqual([["g3"], ["g1"]]);
    expect(evaluateSpans({ op: "near", of, to, within: 2.5, side: "after" }, s).map((x) => x.ids)).toEqual([["g3"], ["g1"], ["g2"]]);
    // g3 starts inside the host's span, so it came in after the host began: a gap under zero is a gap of nothing.
    expect(evaluateSpans({ op: "near", of, to, within: 0.5 }, s).map((x) => x.ids)).toEqual([["g3"], ["g1"]]);
    const front = set([segs("h", [["h1", "H", 6.2, 7]]), guest]);
    expect(evaluateSpans({ op: "near", of, to, within: 0.3, side: "before" }, front).map((x) => x.ids)).toEqual([["g1"]]);
    expect(evaluateSpans({ op: "near", of, to, within: 0.3, side: "after" }, front).map((x) => x.ids)).toEqual([["g2"]]);
  });

  it("within keeps whole spans that lie in a span of the other, and drops the ones that stick out", () => {
    const into = segs("i", [
      ["i1", "I", 0, 3],
      ["i2", "I", 3, 4],
      ["i3", "I", 6, 8],
    ]);
    const got = evaluateSpans({ op: "within", of: all, in: { op: "spans", track: "i" } }, set([seg, into]));
    // a and b lie in i1+i2 (adjacent in-spans are one stretch); c sticks out of i3.
    expect(got.map((s) => s.ids)).toEqual([["a"], ["b"]]);
  });
});

describe("link", () => {
  const speakers = segs(
    "speakers",
    [
      ["s-1", "S1", 0, 5],
      ["s-2", "S2", 5, 9],
      ["s-3", "S3", 9, 12],
    ],
    [
      { id: "S1", name: "Heckler", link: null },
      { id: "S2", name: null, link: "P2" },
    ],
  );
  const people: EvalTrack = {
    id: "people",
    kind: "regions",
    labels: ["P1", "P2"],
    data: { fps: 30, width: 1920, height: 1080, parameters: { speakers: { S1: "P1", S2: "P1" } }, rows: [] },
  };

  it("relabels speaker spans by the region they are linked to, the owner's link over the module's, and drops the unlinked", () => {
    const got = evaluateSpans({ op: "link", of: { op: "spans", track: "speakers" }, to: "people" }, set([speakers, people]));
    expect(got).toEqual([
      { start: 0, end: 5, label: "P1", ids: ["s-1"] },
      { start: 5, end: 9, label: "P2", ids: ["s-2"] },
    ]);
  });

  it("links through the other side's names too: a region that says whom it is", () => {
    const named: EvalTrack = { ...people, names: [{ id: "P1", name: null, link: "S3" }] };
    const only: EvalTrack = { ...speakers, names: [] };
    const bare: EvalTrack = { ...named, data: { ...people.data, parameters: {} } };
    const got = evaluateSpans({ op: "link", of: { op: "spans", track: "speakers" }, to: "people" }, set([only, bare]));
    expect(got).toEqual([{ start: 9, end: 12, label: "P1", ids: ["s-3"] }]);
  });
});

describe("score", () => {
  const bits = segs("bits", [
    ["b1", "bit", 0, 60],
    ["b2", "bit", 60, 120],
    ["b3", "bit", 120, 180],
  ]);
  const laughs = events([
    ["l1", 10, 12, "l"],
    ["l2", 20, 22, "l"],
    ["l3", 30, 32, "l"],
    ["l4", 70, 71, "l"],
    ["l5", 130, 133, "l"],
  ]);
  const bitsQ: SpanQuery = { op: "spans", track: "bits" };
  const lq: SpanQuery = { op: "spans", track: "ev" };
  const s = set([bits, laughs], { seconds: 180 });

  it("z-scores each measure within the recording and ranks by the weighted sum", () => {
    const got = evaluateSpans({ op: "score", of: bitsQ, measures: { count: { count: lq }, share: { share: lq } }, rank: { count: 1, share: 0.5 } }, s);
    expect(got.map((x) => x.ids)).toEqual([["b1"], ["b2"], ["b3"]]);
    // counts 3, 1, 1: mean 5/3, sd sqrt(8/9)
    expect(got[0]!.scores!.count).toBeCloseTo((3 - 5 / 3) / Math.sqrt(8 / 9), 2);
    expect(got[1]!.scores!.count).toBeCloseTo((1 - 5 / 3) / Math.sqrt(8 / 9), 2);
    expect(got.map((x) => x.rank)).toEqual([1, 3, 2]); // b3's laugh is the longer
  });

  it("measures longest, perMinute, peak and mean over a curve, and what follows the span", () => {
    const curve = curveTrack("c", { A: [...rep(1, 25), ...rep(0, 25)] });
    const two = set([segs("bits", [["x1", "bit", 0, 1], ["x2", "bit", 1, 2]]), events([["l1", 0.2, 0.7, "l"], ["l2", 2.5, 4, "l"], ["l3", 2.2, 2.4, "l"]]), curve], { seconds: 10 });
    const got = evaluateSpans(
      {
        op: "score",
        of: bitsQ,
        measures: {
          longest: { longest: lq },
          perMinute: { count: lq, perMinute: true },
          peak: { peak: { op: "channel", track: "c", label: "A" } },
          mean: { mean: { op: "channel", track: "c", label: "A" } },
          closer: { after: lq, within: 1, take: "longest" },
          first: { after: lq, within: 1, take: "first" },
        },
      },
      two,
    );
    // Two spans: every measure z-scores to +1 and -1.
    expect(got[0]!.scores).toEqual({ longest: 1, perMinute: 1, peak: 1, mean: 1, closer: -1, first: -1 });
    expect(got[1]!.scores).toEqual({ longest: -1, perMinute: -1, peak: -1, mean: -1, closer: 1, first: 1 });
  });

  it("scores of one span or of equal spans are 0, never NaN", () => {
    const got = evaluateSpans({ op: "score", of: { op: "spans", track: "bits", labels: ["bit"] }, measures: { c: { count: { op: "spans", track: "bits", labels: ["none"] } } } }, s);
    expect(got.every((x) => x.scores!.c === 0)).toBe(true);
  });
});

describe("refs", () => {
  const curve = curveTrack("s", { A: [...rep(0, 10), ...rep(0.8, 10), ...rep(0, 10), ...rep(0.8, 3), ...rep(0, 10)] });
  const loud = q("loud", "curve", { op: "median", of: { op: "channel", track: "s", label: "A" }, seconds: 0.08 });
  const laughs = q("laughs", "spans", { op: "minLength", of: { op: "above", of: { op: "ref", handle: "loud" }, on: { param: "bar" } }, seconds: { param: "min" } }, { bar: { value: 0.5 }, min: { value: 0.2 } });
  const tracks = set([curve], { queries: [loud, laughs] });

  it("a handle in a query reads the named query, curve or spans", () => {
    expect(evaluate({ op: "ref", handle: "@loud" }, tracks)).toHaveProperty("values");
    expect(evaluate({ op: "ref", handle: "laughs" }, tracks)).toHaveLength(1); // the 3-frame bump is cut by minLength 0.2
    expect(evaluateSpans({ op: "ref", handle: "laughs", params: { min: 0.05 } }, tracks)).toHaveLength(2);
  });

  it("a ref's params are the caller's numbers, so a param of the caller can be passed down", () => {
    const outer = q("outer", "spans", { op: "ref", handle: "laughs", params: { bar: { param: "b", times: 2 } } }, { b: { value: 0.1 } });
    const t = set([curve], { queries: [loud, laughs, outer] });
    expect(evaluateNamed("outer", t).result).toHaveLength(1);
    expect(evaluateNamed("outer", t, { b: 0.5 }).result).toHaveLength(0); // bar 1.0
  });

  it("a ref used where the other kind is needed is refused, and so is one that names nothing", () => {
    expect(() => evaluateSpans({ op: "above", of: { op: "ref", handle: "laughs" }, on: 0.5 }, tracks)).toThrow(/returns spans/);
    expect(() => evaluateSpans({ op: "ref", handle: "ghost" }, tracks)).toThrow(/no query "@ghost"/);
  });

  it("a cycle is refused at save and again at evaluation", () => {
    const a = q("a", "spans", { op: "ref", handle: "b" });
    const b = q("b", "spans", { op: "or", of: [{ op: "ref", handle: "c" }] });
    const c = q("c", "spans", { op: "minLength", of: { op: "ref", handle: "a" }, seconds: 1 });
    expect(findRefCycle([a, b, c])).toEqual(["a", "b", "c", "a"]);
    expect(queryProblems([a, b, c])).toEqual(["query cycle: @a → @b → @c → @a"]);
    expect(findRefCycle([loud, laughs])).toBeNull();
    expect(() => evaluateNamed("a", set([], { queries: [a, b, c] }))).toThrow(/query cycle: @a → @b → @c → @a/);
    const self = q("self", "spans", { op: "ref", handle: "self" });
    expect(() => evaluateNamed("self", set([], { queries: [self] }))).toThrow(QueryError);
    expect(queryProblems([self])).toEqual(["query cycle: @self → @self"]);
  });

  it("walks measures for refs and problems say what is wrong", () => {
    const withMeasure: SpanQuery = { op: "score", of: { op: "ref", handle: "x" }, measures: { m: { count: { op: "ref", handle: "@Y" } }, n: { peak: { op: "ref", handle: "z" } } } };
    expect(collectRefs(withMeasure)).toEqual(["x", "y", "z"]);
    expect(queryProblems([q("x", "spans", { op: "ref", handle: "gone" }), q("x", "spans", { op: "spans", track: "t" })])).toEqual(["two queries are called @x", "@x names @gone, which is not there"]);
    expect(queryProblems([q("Not A Handle", "spans", { op: "spans", track: "t" })])[0]).toMatch(/not a handle/);
    expect(normalizeHandle("@Big Laughs!")).toBe("big-laughs");
  });

  it("one evaluation reads a ref once per set of params", () => {
    let reads = 0;
    const counted = { ...curve, get labels() { reads++; return ["A"]; } } as EvalTrack;
    const two = q("two", "spans", { op: "or", of: [{ op: "ref", handle: "laughs" }, { op: "ref", handle: "laughs" }] });
    evaluateNamed("two", set([counted], { queries: [loud, laughs, two] }));
    expect(reads).toBe(1);
  });
});

describe("speed", () => {
  it("a 21-minute curve, five channels, median and hysteresis, is read in under 50 ms", () => {
    const frames = 31_500; // 21 min at 40 ms
    const bytes = new Uint8Array(5 * frames);
    let x = 12345;
    for (let i = 0; i < bytes.length; i++) {
      x = (x * 1103515245 + 12345) & 0x7fffffff;
      const f = i % frames;
      // laughs for a second every ~20 s, noise between
      bytes[i] = Math.floor(f / 25) % 20 === 0 ? 180 + (x % 70) : x % 60;
    }
    const labels = ["A", "B", "C", "D", "E"];
    const t: EvalTrack = { id: "sounds", kind: "curve", labels, hop: HOP, start: 0, frames, bytes };
    const laughter = q(
      "laughter",
      "curve",
      { op: "median", of: { op: "max", of: labels.map((label) => ({ op: "channel", track: "sounds", label }) as CurveQuery) }, seconds: 0.5 },
    );
    const laughs = q("laughs", "spans", { op: "minLength", of: { op: "mergeGaps", of: { op: "above", of: { op: "ref", handle: "laughter" }, on: { param: "bar" }, off: { param: "bar", plus: -0.2 } }, seconds: 0.5 }, seconds: 0.4 }, { bar: { value: 0.6 } });
    const s = set([t], { seconds: 1260, queries: [laughter, laughs] });
    evaluateNamed("laughs", s); // warm
    const t0 = performance.now();
    const got = evaluateNamed("laughs", s, { bar: 0.55 });
    const ms = performance.now() - t0;
    expect((got.result as Span[]).length).toBeGreaterThan(40);
    expect(ms).toBeLessThan(50);
  });
});

describe("for the page and for Claude", () => {
  it("decimates to the least and most in each bucket", () => {
    const v = [0, 1, 0.5, 0.2, 0.9, 0.1, 0.3, 0.3];
    const d = decimate(v, 4);
    expect([...d.max]).toEqual([1, 0.5, 0.9, 0.3].map(Math.fround));
    expect([...d.min]).toEqual([0, 0.2, 0.1, 0.3].map(Math.fround));
    const sub = decimate(v, 2, 2, 6);
    expect([...sub.max]).toEqual([0.5, 0.9].map(Math.fround));
  });

  it("repeats frames when there are more bins than frames, and scales bytes", () => {
    const d = decimate(Uint8Array.from([0, 255]), 4, 0, 2, 1 / 255);
    expect([...d.max]).toEqual([0, 0, 1, 1]);
    expect(decimate([], 3).max).toEqual(new Float32Array(3));
  });

  it("sketches a curve as a string of digits", () => {
    expect(sketch([0, 0.5, 1, 0, 1, 1], 3)).toBe("599");
    expect(sketch([0, 0, 0, 1], 2)).toBe("09");
  });

  const words: EvalWord[] = [
    { id: "w0", text: "I", start: 1, end: 1.2, speaker: "S1" },
    { id: "w1", text: "went", start: 1.2, end: 1.6, speaker: "S1" },
    { id: "w2", text: "home.", start: 1.6, end: 2, speaker: "S1" },
    { id: "w3", text: "Why?", start: 2.2, end: 2.6, speaker: "S2" },
    { id: "w4", text: "Because", start: 70, end: 70.5, speaker: "S1" },
    { id: "w5", text: "so", start: 71, end: 71.2, speaker: "S1" },
  ];

  it("cuts words into sentences at stops, speakers and pauses", () => {
    expect(trackSentences(words).map((s) => [s.n, s.start, s.end, s.speaker])).toEqual([
      [1, 1, 2, "S1"],
      [2, 2.2, 2.6, "S2"],
      [3, 70, 71.2, "S1"],
    ]);
    expect(trackSentences(words.slice(4)).map((s) => s.words.length)).toEqual([2]);
    expect(trackSentences(words.slice(4), { gap: 0.5 }).map((s) => s.words.length)).toEqual([1, 1]);
  });

  it("writes numbered lines with speaker names and [HANDLE n s] markers where each span begins", () => {
    const laughs: Span[] = [
      { start: 2, end: 3.4 }, // starts as "home." ends: after it, at the end of line 1
      { start: 71.1, end: 72 },
    ];
    const lines = trackLines(words, [{ handle: "laughs", spans: laughs }, { handle: "bit", spans: [{ start: 0.5, end: 70 }] }], { names: { S1: "Heckler", S2: "Host" } });
    expect(lines).toEqual([
      "1 0:01 Heckler: [BIT 1 69.5s] I went home. [LAUGHS 1 1.4s]",
      "2 0:02 Host: Why?",
      "3 1:10 Heckler: Because so [LAUGHS 2 0.9s]",
    ]);
  });

  it("writes lines without speakers when the words carry none, and a marker past the last word at its end", () => {
    const bare = words.slice(0, 3).map(({ speaker: _s, ...w }) => w);
    expect(trackLines(bare, [{ handle: "x", spans: [{ start: 9, end: 10 }] }])).toEqual(["1 0:01 I went home. [X 1 1s]"]);
    expect(trackLines([])).toEqual([]);
  });
});
