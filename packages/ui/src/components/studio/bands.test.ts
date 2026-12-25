import { describe, expect, it } from "vitest";
import type { RecordingPrep } from "@homestudio/contract/api";
import { evaluateNamed, type FilmData, type NamedTrackQuery, type Span } from "@homestudio/contract/tracks";
import type { CurveBytes, ListedTrack, TracksListing } from "@/lib/api";
import { waveformPath } from "./audio-lane";
import {
  bandsOf,
  barPatch,
  barValue,
  barWords,
  blocksIn,
  curvePath,
  dragEdge,
  edgePatch,
  freeName,
  isBits,
  labelColor,
  labelPatch,
  LABEL_COLORS,
  needsOf,
  onCut,
  openByDefault,
  personWords,
  piecesOf,
  presenceOf,
  recordingOfVoice,
  soundBand,
  wordBox,
  recordingsOf,
  ROOM_COLOR,
  shortName,
  speakerAt,
  speakerLookup,
  spansPath,
  stepState,
  titlePatch,
  trackSet,
  visibleCols,
  voiceRecording,
} from "./bands";

/** Track bands under a recording's clip (prep-recipes#161): the pure part. */

const made = (capability: string, module = `${capability}.x`) => ({ capability, module, implementation: "", version: "1", params: {}, inputs: [], hash: "h", madeAt: "" });
const curveTrack = (labels: string[], frames: number, names: ListedTrack["names"] = []): ListedTrack =>
  ({ id: "sounds", recording: "sets/club.mp4", file: "club.mp4.sounds.u8", kind: "curve", hop: 0.5, start: 0, frames, labels, names, made: made("audio-events") }) as ListedTrack;
const segmentsTrack = (id: string, labels: string[], capability = "sections"): ListedTrack =>
  ({ id, recording: "sets/club.mp4", file: `${id}.json`, kind: "segments", labels, names: labels.map((l) => ({ id: l, name: l === "S2" ? "Heckler" : null, link: null })), made: made(capability) }) as ListedTrack;

/** A stand-up preset in miniature: a laugh curve of two channels, the laughs above a bar drawn on it. */
const queries: NamedTrackQuery[] = [
  { id: "c", handle: "laugh-curve", label: "Laugh curve", returns: "curve", query: { op: "max", of: [{ op: "channel", track: "sounds", label: "laughter" }, { op: "channel", track: "sounds", label: "Giggles" }] } },
  {
    id: "l",
    handle: "laughs",
    label: "Laughs",
    returns: "spans",
    params: { bar: { value: 0.6, min: 0, max: 1, step: 0.01, bar: { op: "ref", handle: "laugh-curve" } } },
    query: { op: "above", of: { op: "ref", handle: "laugh-curve" }, on: { param: "bar" } },
    show: { lane: true },
  },
  { id: "b", handle: "bits-scored", returns: "spans", query: { op: "spans", track: "bits" }, show: { lane: true } },
];

describe("a recording's pieces on the cut", () => {
  // A set cut in two by a word cut: 0–10 s of it, then from 12 s of it on, the 2 s between cut out.
  const leaves = [
    { slot: "set", start: 0, seconds: 10, head: 0, rate: 1, recording: "sets/club.mp4" },
    { slot: "title", start: 10, seconds: 3, head: 0, rate: 1 },
    { slot: "set-2", start: 13, seconds: 20, head: 12, rate: 1, recording: "sets/club.mp4" },
    { slot: "other", start: 33, seconds: 5, head: 0, rate: 1, recording: "sets/other.mp4" },
  ];

  it("are each piece of a cut scene with the slice of the recording it plays, and the recordings played once each", () => {
    expect(piecesOf(leaves, "sets/club.mp4")).toEqual([
      { key: "set", start: 0, seconds: 10, from: 0, to: 10, rate: 1 },
      { key: "set-2", start: 13, seconds: 20, from: 12, to: 32, rate: 1 },
    ]);
    expect(recordingsOf(leaves)).toEqual(["sets/club.mp4", "sets/other.mp4"]);
    // Sped up: a piece plays twice its length of the recording.
    expect(piecesOf([{ ...leaves[0]!, rate: 2 }], "sets/club.mp4")[0]).toMatchObject({ from: 0, to: 20, rate: 2 });
  });

  it("place a second of the recording where the piece that plays it is, and nowhere for the seconds cut out", () => {
    const [a, b] = piecesOf(leaves, "sets/club.mp4");
    expect(onCut(a!, 4)).toBe(4);
    expect(onCut(b!, 15)).toBe(16);
    expect(onCut({ start: 0, from: 10, rate: 2 }, 14)).toBe(2);
    // A laugh at 9–13 s of the recording: its first second shows at the end of the first piece, its last at the start of the second.
    const laugh = [{ start: 9, end: 13 }];
    const first = { width: 100, from: a!.from, to: a!.to };
    const second = { width: 200, from: b!.from, to: b!.to };
    expect(blocksIn(laugh, first, 0, 100).map(({ x, w, cutStart, cutEnd }) => ({ x, w, cutStart, cutEnd }))).toEqual([{ x: 90, w: 10, cutStart: false, cutEnd: true }]);
    expect(blocksIn(laugh, second, 0, 200).map(({ x, w, cutStart }) => ({ x, w, cutStart }))).toEqual([{ x: 0, w: 10, cutStart: true }]);
    // 10–12 s is in neither piece.
    expect(blocksIn([{ start: 10.2, end: 11.8 }], first, 0, 100)).toEqual([]);
    expect(blocksIn([{ start: 10.2, end: 11.8 }], second, 0, 200)).toEqual([]);
  });

  it("draw only the part on screen", () => {
    expect(visibleCols({ left: 100, width: 500 }, { from: 0, to: 300 })).toEqual({ c0: 0, c1: 200 });
    expect(visibleCols({ left: 100, width: 500 }, { from: 400, to: Infinity })).toEqual({ c0: 300, c1: 500 });
    expect(visibleCols({ left: 100, width: 500 }, { from: 700, to: 900 })).toBeNull();
    // The scroller's width not known yet: a zoomed-in hour isn't drawn whole.
    expect(visibleCols({ left: 0, width: 2_000_000 }, { from: 0, to: Infinity })).toEqual({ c0: 0, c1: 6000 });
  });
});

describe("a sound clip at another speed", () => {
  // The same 10 s of a file, from its second 2, as filmed and twice as fast: a peak in each second, a word at each.
  const normal = { mediaStart: 2, duration: 10 };
  const fast = { mediaStart: 2, duration: 5, rate: 2 };
  const PX = 100;
  const file = { perSecond: 100, peaks: Array.from({ length: 1500 }, (_, i) => (i % 100 === 47 ? 1 : 0)) };
  /** The x of every loud column of the waveform the lane draws. */
  const peaksAt = (c: { mediaStart: number; duration: number; rate?: number }) => {
    const band = soundBand(c, PX);
    const cols = (c.duration * PX) / 2;
    return [...waveformPath(file, 1, band.from, band.to - band.from, cols, 0, cols, 20, 1).matchAll(/M([\d.]+) [\d.]+v([\d.]+)/g)].filter((m) => Number(m[2]) > 20).map((m) => Number(m[1]));
  };

  it("draws the same waveform at half its width", () => {
    const [slow, quick] = [peaksAt(normal), peaksAt(fast)];
    expect(slow).toHaveLength(10);
    expect(quick).toHaveLength(10);
    // To within a column, two pixels.
    quick.forEach((x, i) => expect(Math.abs(x - slow[i]! / 2)).toBeLessThanOrEqual(2));
  });

  it("draws each word at half its width, half as far in, cut off at the clip's ends", () => {
    for (const w of [{ start: 3, end: 3.5 }, { start: 11.4, end: 12.8 }, { start: 1.8, end: 2.4 }]) {
      const slow = wordBox(w, soundBand(normal, PX));
      const quick = wordBox(w, soundBand(fast, PX));
      expect(quick.width).toBeCloseTo(slow.width / 2);
      expect(quick.left).toBeCloseTo(slow.left / 2);
    }
    expect(wordBox({ start: 3, end: 3.5 }, soundBand(fast, PX))).toEqual({ left: 50, width: 25 });
  });
});

describe("a curve band", () => {
  it("is one path of a bar per two-pixel column, from the least to the most in the frames it covers", () => {
    // 8 frames of half a second across 8 px: four columns of two frames each.
    const bytes = Uint8Array.from([0, 255, 51, 102, 0, 0, 255, 255]);
    const d = curvePath(bytes, 1 / 255, { hop: 0.5, start: 0 }, { width: 8, from: 0, to: 4 }, 0, 8, 10);
    // Column 0: 0–1, the whole height; column 1: 0.2–0.4; column 2 silent, so nothing; column 3 a full 1, a sliver at the top.
    expect(d).toBe("M0.5 0v10M2.5 6v2M6.5 0v0.75");
  });

  it("draws a long recording in as many columns as it has pixels, not frames", () => {
    const frames = 31_500; // 21 minutes at 40 ms
    const bytes = new Uint8Array(frames).map((_, i) => (i % 7) * 30);
    const d = curvePath(bytes, 1 / 255, { hop: 0.04, start: 0 }, { width: 600, from: 0, to: frames * 0.04 }, 0, 600, 30);
    expect(d.split("M").length - 1).toBe(300);
    // Only the columns on screen are made.
    const part = curvePath(bytes, 1 / 255, { hop: 0.04, start: 0 }, { width: 600, from: 0, to: frames * 0.04 }, 100, 200, 30);
    expect(part.split("M").length - 1).toBe(50);
    expect(part.startsWith("M100.5 ")).toBe(true);
  });

  it("draws a piece's slice of the curve, and nothing past its end", () => {
    const bytes = Uint8Array.from([255, 255, 0, 0, 255, 255]);
    // The piece plays seconds 1–2 (frames 2 and 3, silent): nothing.
    expect(curvePath(bytes, 1 / 255, { hop: 0.5, start: 0 }, { width: 4, from: 1, to: 2 }, 0, 4, 10)).toBe("");
    expect(curvePath(bytes, 1 / 255, { hop: 0.5, start: 0 }, { width: 4, from: 2, to: 3 }, 0, 4, 10)).toBe("M0.5 0v0.75M2.5 0v0.75");
    expect(curvePath(bytes, 1 / 255, { hop: 0.5, start: 0 }, { width: 4, from: 10, to: 11 }, 0, 4, 10)).toBe("");
  });

  it("draws spans as blocks of one path", () => {
    const d = spansPath([{ start: 1, end: 2 }, { start: 3, end: 3.01 }, { start: 9, end: 12 }], { width: 100, from: 0, to: 10 }, 0, 100, 2, 6);
    expect(d).toBe("M10 2H20V8H10ZM30 2H31V8H30ZM90 2H100V8H90Z");
  });
});

describe("a bar dragged on a curve", () => {
  const frames = 8;
  const head = curveTrack(["laughter", "giggling", "speech"], frames, [{ id: "giggling", name: "Giggles", link: null }]);
  const listing: TracksListing = { recording: "sets/club.mp4", seconds: 4, tracks: [head, segmentsTrack("bits", ["bit"])], queries, params: {}, lost: [], problems: [], read: { sounds: "s1", edits: "e1" } };
  const bytes = (values: number[]): CurveBytes => ({ hop: 0.5, start: 0, frames, bytes: Uint8Array.from(values) });

  it("reads only the channels its query reads, an owner's name for one found by its id", () => {
    const needs = needsOf({ op: "ref", handle: "laughs" }, queries);
    expect([...needs.channels.get("sounds")!]).toEqual(["laughter", "Giggles"]);
    expect([...needs.tracks]).toEqual([]);
    expect([...needsOf({ op: "ref", handle: "bits-scored" }, queries).tracks]).toEqual(["bits"]);
    // A cycle ends.
    expect(() => needsOf({ op: "ref", handle: "a" }, [{ id: "a", handle: "a", returns: "spans", query: { op: "ref", handle: "a" } }])).not.toThrow();
  });

  it("re-reads the query in the page on the bar's value, so the spans follow it with nothing fetched", () => {
    const needs = needsOf({ op: "ref", handle: "laughs" }, queries);
    const channels = new Map([
      ["sounds\nlaughter", bytes([0, 100, 200, 250, 100, 0, 0, 0])],
      ["sounds\ngiggling", bytes([0, 0, 0, 0, 0, 0, 130, 0])],
    ]);
    expect(trackSet(listing, needs, new Map(), new Map())).toBeNull();
    const set = trackSet(listing, needs, channels, new Map())!;
    // The speech channel nobody reads is left at 0; the channels sit where the evaluator reads them.
    expect(Array.from((set.tracks.sounds as { bytes: Uint8Array }).bytes.subarray(16))).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    const spans = (v?: number) => evaluateNamed("laughs", set, v === undefined ? undefined : { bar: v }).result as Span[];
    // At its saved 0.6: one laugh, frames 2–3.
    expect(spans().map((s) => [s.start, s.end])).toEqual([[1, 2]]);
    // Dragged down to 0.3 from the band's height: the giggle and more of the laugh count.
    const v = barValue(28, 40, { min: 0, max: 1, step: 0.01 });
    expect(v).toBe(0.3);
    expect(spans(v).map((s) => [s.start, s.end])).toEqual([[0.5, 2.5], [3, 3.5]]);
    // Let go: the recording's own value, the recipe's left as it is.
    expect(barPatch({ handle: "laughs", param: "bar" }, v)).toEqual({ params: { laughs: { bar: 0.3 } } });
    // The owner's value on the recording is what reads when nothing is dragged.
    const saved = trackSet({ ...listing, params: { laughs: { bar: 0.95 } } }, needs, channels, new Map())!;
    expect((evaluateNamed("laughs", saved).result as Span[]).map((s) => [s.start, s.end])).toEqual([[1.5, 2]]);
  });

  it("holds the bar inside its range and on its step", () => {
    expect(barValue(-5, 40, { min: 0, max: 1, step: 0.01 })).toBe(1);
    expect(barValue(39, 40, { min: 0.2, max: 0.9, step: 0.05 })).toBe(0.2);
    expect(barValue(14, 40, { min: 0, max: 1, step: 0.05 })).toBe(0.65);
  });
});

describe("which bands a recording has", () => {
  const listing = {
    tracks: [
      { ...segmentsTrack("speakers", ["S1", "S2", "room"], "speakers") },
      curveTrack(["laughter", "giggling"], 8, [{ id: "giggling", name: "Giggles", link: null }]),
      { id: "words", kind: "words", labels: [], names: [], made: made("words") } as unknown as ListedTrack,
      segmentsTrack("bits", ["bit"]),
      { id: "hits", kind: "events", labels: ["Hit"], names: [], made: made("film-events") } as unknown as ListedTrack,
      { id: "regions", kind: "regions", fps: 30, sampleFps: 5, labels: ["P1", "P2"], names: [], made: made("people", "people.bytetrack") } as unknown as ListedTrack,
    ],
    queries,
  };

  it("are a curve band with its bars first, segments with speakers last, the people, events, then the saved queries no bar draws", () => {
    const bands = bandsOf(listing);
    expect(bands.map((b) => b.key)).toEqual(["curve:sounds", "segments:bits", "segments:speakers", "people:regions", "events:hits", "query:bits-scored"]);
    const curve = bands[0]!;
    expect(curve.kind === "curve" && curve.options.map((o) => o.label)).toEqual(["Laughs", "laughter", "Giggles"]);
    // Open: a curve with a bar, and segments; the rest (the people too) start folded, listed to be opened.
    expect(bands.map(openByDefault)).toEqual([true, true, true, false, false, false]);
    // The bits a sections module cut can be made shorts; the speakers can't.
    expect(listing.tracks.filter(isBits).map((t) => t.id)).toEqual(["bits"]);
  });

  it("say how the step that makes a track stands, when it is worth saying", () => {
    const prep = (state: RecordingPrep["steps"][number]["state"], fraction: number | null = null): RecordingPrep => ({
      recipe: "standup-set",
      steps: [{ id: "laughter", capability: "audio-events", module: "audio-events.x", why: "", state, progress: fraction === null ? null : { phase: "", fraction, detail: null } }],
    });
    const t = curveTrack(["laughter"], 8);
    expect(stepState(prep("done"), t)).toBeNull();
    expect(stepState(prep("stale"), t)).toEqual({ state: "stale", words: "stale" });
    expect(stepState(prep("running", 0.42), t)).toEqual({ state: "running", words: "running 42%" });
    expect(stepState(prep("queued"), t)).toEqual({ state: "queued", words: "queued" });
    expect(stepState(null, t)).toBeNull();
  });
});

describe("a bar's label", () => {
  it("says the bar and what it finds in words, always, and counting until its query is read", () => {
    expect(barWords(0.6, 62)).toBe("bar 0.60 · 62 found");
    expect(barWords(0.455, 0)).toBe("bar 0.46 · 0 found");
    expect(barWords(0.6, null)).toBe("bar 0.60 · counting…");
  });
});

describe("the people band", () => {
  // Rows every 6 frames at 30 fps (a fifth of a second), as people.bytetrack samples them; nothing sampled from frame 30 to 60.
  const box: [number, number, number, number] = [10, 10, 100, 200];
  const rows: FilmData["rows"] = [
    { frame: 0, regions: { P1: box } },
    { frame: 6, regions: { P1: box, P2: box } },
    { frame: 12, regions: { P1: box } },
    { frame: 18, regions: {} },
    { frame: 24, regions: { P1: box, P9: box } },
    { frame: 30, regions: { P1: box } },
    { frame: 60, regions: { P1: box } },
    { frame: 66 },
  ];

  it("is a lane per person of when they have a box, rows in a row one span, a gap in the sampling a break", () => {
    const people = presenceOf({ fps: 30, rows: [...rows].reverse() }, ["P1", "P2", "P3"]);
    expect(people.map((p) => p.label)).toEqual(["P1", "P2", "P3", "P9"]);
    expect(people[0]!.spans).toEqual([
      { start: 0, end: 0.6 },
      { start: 0.8, end: 1.2 },
      { start: 2, end: 2.2 },
    ]);
    expect(people[0]!.seconds).toBe(1.2);
    expect(people[1]).toEqual({ label: "P2", spans: [{ start: 0.2, end: 0.4 }], seconds: 0.2 });
    // A label never seen is listed with nothing; a box no label names is kept, after them.
    expect(people[2]).toEqual({ label: "P3", spans: [], seconds: 0 });
    expect(people[3]!.spans).toEqual([{ start: 0.8, end: 1 }]);
    expect(presenceOf({ fps: 30, rows: [] }, ["P1"])).toEqual([{ label: "P1", spans: [], seconds: 0 }]);
  });

  it("names a person as the owner named them, else by their label", () => {
    const t = { names: [{ id: "P1", name: "Ben", link: null }, { id: "P2", name: null, link: null }] };
    expect(personWords(t, "P1")).toBe("P1 · Ben");
    expect(personWords(t, "P2")).toBe("P2");
    expect(personWords(t, "P7")).toBe("P7");
  });
});

describe("a bit made a short", () => {
  it("is named for the bit's title, and the first free of -2, -3… when that is taken", () => {
    expect(shortName("Kira' German applause!")).toBe("kira-german-applause");
    expect(shortName("Café — über alles")).toBe("cafe-uber-alles");
    expect(shortName("   ")).toBe("short");
    expect(shortName(null)).toBe("short");
    expect(shortName("a".repeat(80)).length).toBe(60);
    expect(freeName("house", new Set(["other"]))).toBe("house");
    expect(freeName("house", new Set(["house", "house-2"]))).toBe("house-3");
  });
});

describe("segments edited on a band", () => {
  it("drag an edge inside the recording and short of the other edge, and send that edge alone", () => {
    const s = { start: 10, end: 20 };
    expect(dragEdge(s, "start", 12.34567, 100)).toBe(12.346);
    expect(dragEdge(s, "start", 25, 100)).toBe(19.9);
    expect(dragEdge(s, "start", -3, 100)).toBe(0);
    expect(dragEdge(s, "end", 5, 100)).toBe(10.1);
    expect(dragEdge(s, "end", 130, 100)).toBe(100);
    expect(edgePatch("bits", "bits-3", "end", 21.0004)).toEqual({ segments: { bits: { "bits-3": { end: 21 } } } });
  });

  it("are retitled, or a speaker renamed, and given back by an empty name", () => {
    expect(titlePatch("bits", "bits-3", "  Airport  ")).toEqual({ segments: { bits: { "bits-3": { title: "Airport" } } } });
    expect(titlePatch("bits", "bits-3", " ")).toEqual({ segments: { bits: { "bits-3": { title: null } } } });
    expect(labelPatch("speakers", "S2", "Heckler")).toEqual({ labels: { speakers: { S2: { name: "Heckler" } } } });
    expect(labelPatch("speakers", "S2", "")).toEqual({ labels: { speakers: { S2: { name: null } } } });
  });
});

describe("speakers", () => {
  const labels = ["S1", "room", "S2", "S3"];

  it("take one colour each, the same wherever they are drawn, and the room none of theirs", () => {
    expect(labelColor(labels, "S1")).toBe(LABEL_COLORS[0]);
    expect(labelColor(labels, "S2")).toBe(LABEL_COLORS[1]);
    expect(labelColor(labels, "S3")).toBe(LABEL_COLORS[2]);
    expect(labelColor(labels, "room")).toBe(ROOM_COLOR);
    expect(labelColor(labels, "S9")).toBe(ROOM_COLOR);
    // The band and the transcript read the same track's labels: the same speaker, the same colour.
    expect(labelColor([...labels], "S2")).toBe(labelColor(labels, "S2"));
  });

  it("say who said a word by most overlap, room where nobody did, the quick way agreeing with the plain one", () => {
    const segments = [
      { label: "S1", start: 0, end: 4 },
      { label: "S2", start: 3.5, end: 9 },
      { label: "S1", start: 12, end: 30 },
      { label: "S3", start: 14, end: 14.5 },
    ];
    expect(speakerAt(segments, 3.4, 3.9)).toBe("S1");
    expect(speakerAt(segments, 3.6, 4.4)).toBe("S2");
    expect(speakerAt(segments, 10, 11)).toBe("room");
    // In any order the track has them (a tie goes to the one it lists first, as the reader weighs them).
    for (const order of [segments, [...segments].reverse()]) {
      const quick = speakerLookup(order);
      for (let t = 0; t < 32; t += 0.37) expect(quick(t, t + 0.3)).toBe(speakerAt(order, t, t + 0.3));
    }
  });

  it("are a recording's when the voice is named for it: a scene's first, else the one library recording of that name", () => {
    const leaves = [{ recording: "sets/club.mp4" }, {}];
    expect(recordingOfVoice("club.m4a", leaves, [])).toBe("sets/club.mp4");
    expect(recordingOfVoice("pod.m4a", leaves, ["talks/pod.wav", "sets/club.mp4"])).toBe("talks/pod.wav");
    expect(recordingOfVoice("pod.m4a", leaves, ["talks/pod.wav", "old/pod.wav"])).toBeNull();
    expect(recordingOfVoice("voiceover.wav", leaves, [])).toBeNull();
  });

  it("are the recording the clip says it is the voice of, whatever the file is called, and the name's guess only where it says none", () => {
    const leaves = [{ recording: "sets/club.mp4" }];
    const clips = [{ file: "voiceover.wav", recording: "talks/pod.wav" }, { file: "club.m4a", recording: null }, { file: "mix.wav" }];
    expect(voiceRecording("voiceover.wav", clips, leaves, [])).toBe("talks/pod.wav");
    // The clip's word beats a file named for another recording.
    expect(voiceRecording("voiceover.wav", clips, [{ recording: "sets/voiceover.mp4" }], [])).toBe("talks/pod.wav");
    expect(voiceRecording("club.m4a", clips, leaves, [])).toBe("sets/club.mp4");
    expect(voiceRecording("mix.wav", clips, leaves, [])).toBeNull();
  });
});
