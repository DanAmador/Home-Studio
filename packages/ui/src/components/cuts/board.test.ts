import { describe, expect, it } from "vitest";
import type { CompositionDetail, SourceCut, SourceRange } from "@homestudio/contract/api";
import { runCutCounts, spanCounts, alreadyDone, approvedLine, at, boardCuts, cutFromWords, cutPanelOf, goingRangeExportsOf, laneSpans, madeByWords, markedCut, matchCutParam, mergeCurves, rangeRef, rangeRenders, rangesToApprove, rangesToExport, caughtUp, clipsProjectOf, countsLine, cutRecordingsOf, rendersOf, cutSourcesOf, endAfterNextMark, markedWords, markTones, neighbour, nextSpan, openingSpan, packRows, placeSpans, playFromWord, wordAt, rangeTitle, referenceOf, renderStale, restoredFrom, shownState, runProgressLine, soundGroups, soundGroupsFor, sourceWords, stateCounts, toApprove, toRender } from "./board";

const cut = (name: string, from: number, to: number, over: Partial<SourceCut> = {}): SourceCut => ({ name, title: name, from, to, seconds: to - from, unit: null, state: "proposed", renders: [], ...over });

/** A tutorial recording cut by a step whose marks are its own (setup, payoff), with no score query and no group. */
const tutorial = {
  source: "talks/tutorial.wav",
  cuts: [
    cut("tutorial-1", 30, 75, { unit: { reason: "Explains the trick and shows it work.", marks: [{ name: "setup", at: 30, word: "w1" }, { name: "payoff", at: 62, word: "w4" }] } }),
    cut("tutorial-2", 120, 180, { state: "approved", unit: { marks: [{ name: "setup", at: 121 }, { name: "payoff", at: 170 }] } }),
  ],
};

describe("state counts", () => {
  it("counts each state and says only the ones it has", () => {
    const counts = stateCounts([cut("a", 0, 1), cut("b", 1, 2, { state: "approved" }), cut("c", 2, 3, { state: "approved" }), cut("d", 3, 4, { state: "rejected" })]);
    expect(counts).toEqual({ proposed: 1, approved: 2, rejected: 1, rendered: 0 });
    expect(countsLine(counts)).toBe("4 cuts · 1 proposed · 2 approved · 1 rejected");
    expect(countsLine(stateCounts([cut("a", 0, 1)]))).toBe("1 cut · 1 proposed");
  });

  it("asks a render only of approved cuts with none going (a finished one makes the engine call the cut rendered), and a stale one is asked again", () => {
    const cuts = [
      cut("failed", 0, 1, { state: "approved", renders: [{ item: "r@a", state: "failed" }] }),
      cut("going", 1, 2, { state: "approved", renders: [{ item: "r@b", state: "queued" }] }),
      cut("none", 2, 3, { state: "approved" }),
      cut("stale", 3, 4, { state: "approved", renders: [{ state: "done", render: "old", stale: true }] }),
      cut("rendered", 4, 5, { state: "rendered", renders: [{ state: "done", render: "now" }] }),
      cut("proposed", 5, 6),
    ];
    expect(toRender(cuts).map((c) => c.name)).toEqual(["failed", "none", "stale"]);
    expect(toRender(cuts, new Set(["none"])).map((c) => c.name)).toEqual(["failed", "stale"]);
  });

  it("calls a render out of date when the cut has one and none of its current state", () => {
    expect(renderStale(cut("a", 0, 1, { state: "approved", renders: [{ state: "done", render: "old", stale: true }] }))).toBe(true);
    expect(renderStale(cut("b", 0, 1, { state: "rendered", renders: [{ state: "done", render: "old", stale: true }, { state: "done", render: "new" }] }))).toBe(false);
    expect(renderStale(cut("c", 0, 1, { state: "approved", renders: [{ item: "r@c", state: "failed" }] }))).toBe(false);
  });
});

describe("rendersOf", () => {
  it("keeps each composition's newest finished video, and which have a render going", () => {
    const { files, going } = rendersOf([
      { composition: "a", state: "done", file: "/a/old.mp4", endedAt: "2026-11-01T10:00:00Z" },
      { composition: "a", state: "done", file: "/a/new.mp4", endedAt: "2026-11-01T11:00:00Z" },
      { composition: "a", state: "done", file: null, endedAt: "2026-11-01T12:00:00Z" },
      { composition: "b", state: "queued", file: null, endedAt: null },
      { composition: "c", state: "rendering", file: null, endedAt: null },
    ]);
    expect([...files]).toEqual([["a", "/a/new.mp4"]]);
    expect([...going]).toEqual(["b", "c"]);
  });
});

describe("placeSpans", () => {
  it("places spans as fractions of the source, stacking only those that overlap", () => {
    const { placed, rows } = placeSpans([cut("b", 50, 80), cut("a", 0, 25), cut("c", 70, 90)], 100);
    expect(placed.map((p) => [p.item.name, p.left, p.width, p.row])).toEqual([
      ["a", 0, 0.25, 0],
      ["b", 0.5, 0.3, 0],
      ["c", 0.7, 0.2, 1],
    ]);
    expect(rows).toBe(2);
  });

  it("keeps a short span wide enough to click, and that width when it shares a row", () => {
    const { placed, rows } = placeSpans([cut("a", 10, 10.1), cut("b", 10.2, 12)], 1000, 0.01);
    expect(placed[0]!.width).toBe(0.01);
    expect(rows).toBe(2);
  });
});

describe("packRows", () => {
  it("packs spans into non-overlapping rows for CutsLane", () => {
    const cuts = [cut("b", 50, 80), cut("a", 0, 25), cut("c", 70, 90)];
    const rows = packRows(cuts);
    expect(rows.length).toBe(2);
    expect(rows[0]!.map((c) => c.name)).toEqual(["a", "b"]);
    expect(rows[1]!.map((c) => c.name)).toEqual(["c"]);
  });

  it("stacks overlapping cuts across multiple rows", () => {
    const cuts = [cut("1", 0, 10), cut("2", 5, 15), cut("3", 8, 20), cut("4", 12, 25)];
    const rows = packRows(cuts);
    expect(rows.length).toBe(3);
    expect(rows[0]!.map((c) => c.name)).toEqual(["1", "4"]);
    expect(rows[1]!.map((c) => c.name)).toEqual(["2"]);
    expect(rows[2]!.map((c) => c.name)).toEqual(["3"]);
  });

  it("works with a span extractor function", () => {
    const spans = [
      { start: 0, end: 10, id: "s1" },
      { start: 5, end: 12, id: "s2" },
      { start: 10, end: 20, id: "s3" },
    ];
    const rows = packRows(spans, (s) => ({ from: s.start, to: s.end }));
    expect(rows.length).toBe(2);
    expect(rows[0]!.map((s) => s.id)).toEqual(["s1", "s3"]);
    expect(rows[1]!.map((s) => s.id)).toEqual(["s2"]);
  });
});

describe("the reference recording", () => {
  const audio = (clips: Partial<CompositionDetail["audio"]["clips"][number]>[]): Pick<CompositionDetail, "audio"> =>
    ({
      audio: {
        tracks: [
          { n: 1, id: "a1", label: "Voice", volume: 1, muted: false, solo: false, hidden: false, voice: true, duck: false },
          { n: 2, id: "a2", label: "Music", volume: 1, muted: false, solo: false, hidden: false, voice: false, duck: false },
        ],
        clips: clips.map((c, i) => ({ id: `c${i}`, track: 1, file: "f.m4a", src: "", start: 0, duration: 10, mediaStart: 0, volume: 1, fadeIn: 0, fadeOut: 0, ducked: false, ...c })),
      },
    }) as unknown as Pick<CompositionDetail, "audio">;

  it("is a recording's own, and a stack's longest heard voice clip, its seconds shifted by where the clip plays from", () => {
    expect(referenceOf({ kind: "recording", recording: "talks/tutorial.wav" })).toEqual({ recording: "talks/tutorial.wav", shift: 0 });
    const stack = audio([
      { recording: "mic/camera-1.mp4", duration: 2722, volume: 0 },
      { recording: "mic/audience-h1.wav", duration: 2722, mediaStart: 2, fileFrom: 49.806 },
      { recording: "mic/lapel.m4a", duration: 900, start: 600 },
      { recording: "mic/music.wav", duration: 3000, track: 2 },
    ]);
    const ref = referenceOf({ kind: "composition", detail: stack });
    expect(ref?.recording).toBe("mic/audience-h1.wav");
    expect(ref?.shift).toBeCloseTo(51.806);
    // Its own words are its clip's sound file's transcript.
    expect(ref?.file).toBe("f.m4a");
    expect(referenceOf({ kind: "composition", detail: audio([{ volume: 0 }]) })).toBeNull();
  });

  it("puts the recording's words in the source's seconds, those in it", () => {
    expect(sourceWords([{ id: "w0", text: "a", start: 1, end: 2 }, { id: "w1", text: "b", start: 60, end: 61 }], { recording: "r", shift: 50 }, 100)).toEqual([{ id: "w1", text: "b", start: 10, end: 11 }]);
  });

  it("keeps what was heard of a corrected word", () => {
    expect(sourceWords([{ id: "w4", text: "Kira", start: 126, end: 127, heard: "Mowers" }], { recording: "r", shift: 0 }, 200)).toEqual([{ id: "w4", text: "Kira", start: 126, end: 127, heard: "Mowers" }]);
  });

  it("plays a word from the breath before it, never before 0", () => {
    expect(playFromWord({ start: 10 })).toBeCloseTo(9.7);
    expect(playFromWord({ start: 0.1 })).toBe(0);
  });

  it("finds the word playing: the last started, through the pause after it, none before the first or long after", () => {
    const ws = [{ id: "a", start: 1, end: 1.5 }, { id: "b", start: 2, end: 2.4 }, { id: "c", start: 6, end: 6.5 }];
    expect(wordAt(ws, 0.5)).toBeNull();
    expect(wordAt(ws, 1)?.id).toBe("a");
    expect(wordAt(ws, 1.8)?.id).toBe("a");
    expect(wordAt(ws, 2.2)?.id).toBe("b");
    expect(wordAt(ws, 4)).toBeNull();
    expect(wordAt(ws, 6.2)?.id).toBe("c");
  });
});

describe("markedWords", () => {
  const words = [
    { id: "w0", text: "Before.", start: 28, end: 29 },
    { id: "w1", text: "First", start: 30, end: 30.5 },
    { id: "w2", text: "you", start: 30.6, end: 31 },
    { id: "w3", text: "fold.", start: 31, end: 32 },
    { id: "w4", text: "Done!", start: 62, end: 63 },
    { id: "w5", text: "After.", start: 76, end: 77 },
  ];

  it("keeps the span's words, each mark on the word it names, whatever the marks are called", () => {
    const pieces = markedWords(words, 30, 75, tutorial.cuts[0]!.unit!.marks);
    expect(pieces.map((p) => (p.kind === "word" ? p.word.text : "·"))).toEqual(["First", "you", "fold.", "Done!"]);
    expect(pieces.filter((p) => p.marks.length).map((p) => [p.kind === "word" ? p.word.id : null, p.marks.map((m) => m.name)])).toEqual([
      ["w1", ["setup"]],
      ["w4", ["payoff"]],
    ]);
  });

  it("puts a mark that names no word as a moment before the first word after it, and one past the last word at the end", () => {
    const pieces = markedWords(words, 30, 75, [
      { name: "reaction", at: 40 },
      { name: "applause", at: 74 },
    ]);
    expect(pieces.map((p) => (p.kind === "word" ? p.word.id : p.marks.map((m) => m.name).join("+")))).toEqual(["w1", "w2", "w3", "reaction", "w4", "applause"]);
  });

  it("gives each mark name one tone over the board, in the order they first appear", () => {
    expect([...markTones(tutorial.cuts)]).toEqual([
      ["setup", 0],
      ["payoff", 1],
    ]);
  });

  it("ends after the next mark past the playhead: its word's end, or a moment's time and a breath", () => {
    const marks = [{ name: "payoff", at: 62, word: "w4" }, { name: "reaction", at: 70 }];
    expect(endAfterNextMark(marks, words, 40, 1000)).toBe(63);
    expect(endAfterNextMark(marks, words, 62, 1000)).toBe(71.5);
    expect(endAfterNextMark(marks, words, 70, 1000)).toBeNull();
    expect(endAfterNextMark(marks, words, 65, 71)).toBe(71);
  });
});

describe("the board's sources and moves", () => {
  it("lists the sources compositions were cut from, with how many cuts each has", () => {
    const compositions = [{ cut: undefined }, { cut: { source: { source: "talks/tutorial.wav", kind: "recording" as const, from: 30, to: 75 }, unit: null } }];
    expect([...cutSourcesOf([...compositions, { cut: compositions[1]!.cut }])]).toEqual([["talks/tutorial.wav", { kind: "recording", count: 2 }]]);
  });

  it("sends a source's board to a project whose Clips tab lists it (760)", () => {
    const from = (source: string, kind: "recording" | "composition") => ({ source: { source, kind, from: 0, to: 1 }, unit: null });
    const all = [
      { name: "show", project: "Tour", cut: undefined },
      { name: "loose-cut", project: null, cut: from("gig/a.mp4", "recording") },
      { name: "jab", project: "Gig", cut: from("gig/a.mp4", "recording") },
      { name: "jab-2", project: "Tour", cut: from("gig/a.mp4", "recording") },
      { name: "bit", project: "Gig", cut: from("show", "composition") },
      { name: "alone", project: null, cut: from("gig/b.mp4", "recording") },
    ];
    expect(clipsProjectOf("show", all)).toBe("Tour");
    expect(clipsProjectOf("gig/a.mp4", all)).toBe("Gig");
    expect(clipsProjectOf("gig/a.mp4", all, "jab-2")).toBe("Tour");
    expect(clipsProjectOf("gig/b.mp4", all)).toBeNull();
    // A show cut in another project stays that project's to review.
    expect(cutRecordingsOf(all, "Gig")).toEqual(["gig/a.mp4"]);
    expect(cutRecordingsOf(all, "Tour")).toEqual(["gig/a.mp4"]);
  });

  it("steps through the cuts in order, starting at an end when none is picked", () => {
    expect(neighbour(tutorial.cuts, null, 1)).toBe("tutorial-1");
    expect(neighbour(tutorial.cuts, null, -1)).toBe("tutorial-2");
    expect(neighbour(tutorial.cuts, "tutorial-1", 1)).toBe("tutorial-2");
    expect(neighbour(tutorial.cuts, "tutorial-2", 1)).toBeNull();
    expect(neighbour([], null, 1)).toBeNull();
  });

  it("says moments as m:ss", () => {
    expect(at(716.164)).toBe("11:56");
    expect(at(716.164, true)).toBe("11:56.2");
    expect(at(3725)).toBe("1:02:05");
  });
});

describe("states that stay true (340)", () => {
  const run = (name: string, from: number, over: Partial<SourceCut> = {}) => cut(name, from, from + 10, { run: "r1", review: `review@${name}`, ...over });
  const restored = cut("mom", 50, 60, { restored: true });

  it("shows a state the owner set until the engine says something else, and lets it go then", () => {
    const held = new Map([["a", { state: "approved" as const, from: "proposed" as const }]]);
    expect(shownState(run("a", 0), new Set(), held)).toBe("approved");
    // The engine caught up (or moved on): its word stands, and the hold is let go.
    expect(shownState(run("a", 0, { state: "rendered" }), new Set(), held)).toBe("rendered");
    expect(caughtUp(held, [run("a", 0)])).toEqual([]);
    expect(caughtUp(held, [run("a", 0, { state: "approved" })])).toEqual(["a"]);
    // Gone from the board (a restored cut rejected): let go too.
    expect(caughtUp(held, [])).toEqual(["a"]);
    // Brought back: proposed while the engine still says rejected.
    expect(shownState(run("b", 0, { state: "rejected" }), new Set(), new Map([["b", { state: "proposed", from: "rejected" }]]))).toBe("proposed");
  });

  it("calls a restored cut approved while its render goes, since approving it is rendering it", () => {
    expect(shownState(restored, new Set())).toBe("proposed");
    expect(shownState(restored, new Set(["mom"]))).toBe("approved");
    expect(shownState({ ...restored, renders: [{ state: "queued" }] }, new Set())).toBe("approved");
    // A run's cut is approved by its Review, not by a render going.
    expect(shownState(run("a", 0), new Set(["a"]))).toBe("proposed");
  });

  it("approves every proposed cut, a run's by its Review and a restored one by rendering it", () => {
    const cuts = [run("a", 0), run("b", 20, { state: "rejected" }), restored, run("c", 70, { state: "approved" })];
    expect(toApprove(cuts, (c) => c.state).map(({ cut: c, by }) => [c.name, by])).toEqual([["a", "review"], ["mom", "render"]]);
    // What the board shows counts: a held approval is not asked again.
    expect(toApprove(cuts, (c) => (c.name === "a" ? "approved" : c.state)).map(({ cut: c }) => c.name)).toEqual(["mom"]);
  });

  it("approves proposed ranges and exports approved ranges without a render going, never a rejected one", () => {
    const r = (id: string, over: Partial<SourceRange> = {}): { source: string; range: SourceRange } => ({
      source: "panel-show",
      range: { id, name: id, from: 0, to: 10, seconds: 10, state: "proposed", madeBy: { by: "person", at: "" }, renders: [], ...over },
    });
    const entries = [
      r("prop"),
      r("app", { state: "approved", approved: true }),
      r("stale-app", { state: "stale", approved: true, renders: [{ state: "done", render: "old", format: "9x16", from: 0, to: 8, stale: true }] }),
      r("stale-unapp", { state: "stale", renders: [{ state: "done", render: "old", format: "9x16", from: 0, to: 8, stale: true }] }),
      r("queued", { state: "approved", approved: true, renders: [{ state: "queued", job: "j1", format: "9x16", from: 0, to: 10 }] }),
      r("rendering", { state: "approved", approved: true, renders: [{ state: "rendering", job: "j2", format: "9x16", from: 0, to: 10 }] }),
      r("failed", { state: "approved", approved: true, renders: [{ state: "failed", job: "j3", format: "9x16", from: 0, to: 10 }] }),
      r("done", { state: "rendered", approved: true, renders: [{ state: "done", render: "now", format: "9x16", from: 0, to: 10 }] }),
      r("rej", { state: "rejected" }),
    ];
    expect(rangesToApprove(entries).map((e) => e.range.id)).toEqual(["prop"]);
    expect(rangesToExport(entries).map((e) => e.range.id)).toEqual(["app", "stale-app", "failed"]);
    expect(rangesToExport(entries, new Set(["failed"])).map((e) => e.range.id)).toEqual(["app", "stale-app"]);
  });

  it("says a second approve was approved already, never the engine's raw refusal", () => {
    const refusal = Object.assign(new Error("set/finish/review@offsets:x/bit:bits-13 isn't parked in run r1: the parked items are …"), { status: 409 });
    expect(alreadyDone(refusal)).toBe(true);
    expect(alreadyDone(Object.assign(new Error("No workflow run"), { status: 404 }))).toBe(false);
    expect(alreadyDone(new Error("isn't parked"))).toBe(false);
    expect(approvedLine(4, 0)).toBe("Approved 4 cuts");
    expect(approvedLine(1, 0)).toBe("Approved 1 cut");
    expect(approvedLine(3, 1)).toBe("Approved 3 cuts · 1 was approved already");
    expect(approvedLine(0, 2)).toBe("2 were approved already");
  });

  it("names the run and unit a restored cut came from, and lays a run's sources' cuts in one order", () => {
    const dropped = [{ unit: "bits-12", run: "r1", item: "set/pick@x", restored: "mom" }, { unit: "bits-9", run: "r1", item: "set/pick@x" }];
    expect(restoredFrom(dropped, "mom")).toMatchObject({ unit: "bits-12", run: "r1" });
    expect(restoredFrom(dropped, "other")).toBeNull();
    expect(boardCuts([{ source: "h1", cuts: [run("a", 0), run("b", 9)] }, { source: "h2", cuts: [run("c", 0)] }]).map((e) => [e.source, e.cut.name])).toEqual([["h1", "a"], ["h1", "b"], ["h2", "c"]]);
  });
});

describe("ranges (348)", () => {
  const range = (over: Partial<SourceRange> = {}): SourceRange => ({ id: "r1", name: "Opener", from: 10, to: 20, seconds: 10, state: "proposed", madeBy: { by: "person", at: "2026-11-01T18:00:00.000Z" }, renders: [], ...over });

  it("says who made a range", () => {
    expect(madeByWords({ by: "person", at: "" })).toBe("you");
    expect(madeByWords({ by: "claude", at: "", tool: "add_cut" })).toBe("Claude (add_cut)");
    expect(madeByWords({ by: "run", at: "", run: "20261101-1", node: "mark-cuts" })).toBe("run 20261101-1 · mark-cuts");
  });

  it("plays the render of its edges as they are, else an older one said to be stale, and knows one going", () => {
    expect(rangeRenders(range())).toEqual({ going: false, failed: false, file: null, stale: false });
    const old = { state: "done" as const, render: "a", format: "9x16", from: 9, to: 20, file: "/a.mp4", stale: true as const };
    const now = { state: "done" as const, render: "b", format: "9x16", from: 10, to: 20, file: "/b.mp4" };
    expect(rangeRenders(range({ renders: [old, now] }))).toMatchObject({ file: "/b.mp4", stale: false });
    expect(rangeRenders(range({ renders: [{ state: "queued", job: "j", format: "9x16", from: 10, to: 20 }, old] }))).toEqual({ going: true, failed: false, file: "/a.mp4", stale: true });
  });

  it("adds the range marked, in seconds, when it is long enough", () => {
    expect(markedCut(null)).toBeNull();
    expect(markedCut({ start: 1.2344, end: 1.3 })).toBeNull();
    expect(markedCut({ start: 61.23449, end: 70 })).toEqual({ from: 61.234, to: 70 });
  });

  it("lays ranges and promoted cuts on one lane in time order, keyed apart", () => {
    const cut = { name: "r1", title: "A short", from: 5, to: 8, seconds: 3, unit: null, state: "rendered", renders: [] } as SourceCut;
    expect(laneSpans([range()], [cut]).map((s) => [s.kind, s.key])).toEqual([
      ["promoted", "cut:r1"],
      ["range", "range:r1"],
    ]);
    // A composition a range was promoted to is that range's block (349).
    expect(laneSpans([{ ...range(), promoted: "r1" }], [cut]).map((s) => s.key)).toEqual(["range:r1"]);
  });

  it("counts what the lane draws: every range and the cuts no range holds, each in its state", () => {
    const cut = { name: "c1", title: "Promoted", from: 30, to: 33, seconds: 3, unit: null, state: "approved", renders: [] } as SourceCut;
    const ranges = [range({ id: "a" }), range({ id: "b", from: 1, to: 2, state: "approved" }), range({ id: "c", from: 3, to: 4, state: "stale" }), range({ id: "d", from: 5, to: 6, state: "rendered" })];
    const counts = spanCounts(laneSpans(ranges, [cut]), (c) => c.state);
    expect(counts).toEqual({ proposed: 1, approved: 2, rejected: 0, rendered: 1, stale: 1 });
    // A cut a range was promoted to is that range, drawn once.
    expect(spanCounts(laneSpans([{ ...range(), promoted: "c1" }], [cut]), (c) => c.state).proposed).toBe(1);
  });

  it("moves to the span after or before the one picked, from either end when none is, and stops at the ends", () => {
    const spans = laneSpans([range({ id: "a", from: 1, to: 2 }), range({ id: "b", from: 5, to: 6 }), range({ id: "c", from: 9, to: 10 })], []);
    expect(nextSpan(spans, null, 1)?.key).toBe("range:a");
    expect(nextSpan(spans, null, -1)?.key).toBe("range:c");
    expect(nextSpan(spans, "range:a", 1)?.key).toBe("range:b");
    expect(nextSpan(spans, "range:b", -1)?.key).toBe("range:a");
    expect(nextSpan(spans, "range:c", 1)).toBeNull();
    expect(nextSpan([], null, 1)).toBeNull();
  });

  it("opens on the first span that waits on the owner, else the first", () => {
    const cut = { name: "c1", title: "Promoted", from: 0, to: 1, seconds: 1, unit: null, state: "proposed", renders: [] } as SourceCut;
    const ranges = [range({ id: "a", from: 2, to: 3, state: "approved" }), range({ id: "b", from: 4, to: 5 })];
    expect(openingSpan(laneSpans(ranges, []), (c) => c.state)?.key).toBe("range:b");
    // A promoted cut counts in the state the board shows it in.
    expect(openingSpan(laneSpans(ranges, [cut]), () => "proposed")?.key).toBe("cut:c1");
    expect(openingSpan(laneSpans(ranges, [cut]), () => "approved")?.key).toBe("range:b");
    expect(openingSpan(laneSpans([range({ id: "a", state: "rejected" })], []), (c) => c.state)?.key).toBe("range:a");
    expect(openingSpan([], (c) => c.state)).toBeNull();
  });
});

describe("cutPanelOf (548)", () => {
  const r: SourceRange = {
    id: "r1",
    name: "Opener",
    from: 10,
    to: 20,
    seconds: 10,
    start: 11,
    state: "proposed",
    unit: { reason: "Intro topic", marks: [], score: 4 },
    madeBy: { by: "person", at: "" },
    renders: [],
  };
  const c: SourceCut = {
    name: "cut-c1",
    title: "Closing joke",
    from: 40,
    to: 55,
    seconds: 15,
    state: "proposed",
    unit: { reason: "Great payoff", marks: [] },
    renders: [],
    run: "run-99",
    review: "review-item-1",
    item: "item-1",
  };

  it("gives one shape for a range, with copy from range.promoted and range.state", () => {
    const span = { kind: "range" as const, key: "range:r1", from: r.from, to: r.to, range: r };
    const panel = cutPanelOf(span);
    expect(panel).toEqual({
      key: "range:r1",
      kind: "range",
      title: "Opener",
      from: 10,
      to: 20,
      seconds: 10,
      start: 11,
      state: "proposed",
      unit: { reason: "Intro topic", marks: [], score: 4 },
      madeBy: { by: "person", at: "" },
      review: null,
      run: null,
      copy: null,
      range: r,
    });

    const promotedRange: SourceRange = { ...r, promoted: "copy-comp-1" };
    expect(cutPanelOf({ kind: "range", key: "range:r1", from: r.from, to: r.to, range: promotedRange }).copy).toBe("copy-comp-1");
  });

  it("gives one shape for a promoted cut, with copy from cut.name and state from stateOf", () => {
    const span = { kind: "promoted" as const, key: "cut:cut-c1", from: c.from, to: c.to, cut: c };
    const panel = cutPanelOf(span, () => "approved");
    expect(panel).toEqual({
      key: "cut:cut-c1",
      kind: "promoted",
      title: "Closing joke",
      from: 40,
      to: 55,
      seconds: 15,
      state: "approved",
      unit: { reason: "Great payoff", marks: [] },
      review: "review-item-1",
      run: "run-99",
      item: "item-1",
      copy: "cut-c1",
      restored: undefined,
      cut: c,
    });
  });
});

describe("rangeTitle", () => {
  const words = ["Luxembourg's", "like,", "ooh,", "that", "sounds", "sexy", "and", "then", "more"].map((text, i) => ({ id: `w${i}`, text, start: 10 + i, end: 10.5 + i }));
  it("names a range called after its file by its first words, from where it plays", () => {
    expect(rangeTitle({ name: "en-20251115-ask-the-panel-hall-more-3", from: 9, to: 30 }, words)).toBe("“Luxembourg's like, ooh, that sounds sexy and…”");
    expect(rangeTitle({ name: "en-x-more-3", from: 9, to: 30, start: 13 }, words)).toBe("“that sounds sexy and then more”");
  });
  it("keeps a name a person or a step gave, and a stem with no words to show", () => {
    expect(rangeTitle({ name: "round · Spending Christmas", from: 9, to: 30 }, words)).toBe("round · Spending Christmas");
    expect(rangeTitle({ name: "en-x-more-3", from: 40, to: 50 }, words)).toBe("en-x-more-3");
    expect(rangeTitle({ name: "en-x-more-3", from: 9, to: 30 }, null)).toBe("en-x-more-3");
  });

  it("builds a cut span and unquoted name from selected word ids, handling single word, reversed ids, and missing ids", () => {
    expect(cutFromWords(words, "w1", "w4")).toEqual({ from: 11, to: 14.5, name: "like, ooh, that sounds" });
    expect(cutFromWords(words, "w0", "w8")).toEqual({ from: 10, to: 18.5, name: "Luxembourg's like, ooh, that sounds sexy and…" });
    expect(cutFromWords(words, "w2", "w2")).toEqual({ from: 12, to: 12.5, name: "ooh," });
    expect(cutFromWords(words, "w4", "w1")).toEqual({ from: 11, to: 14.5, name: "like, ooh, that sounds" });
    expect(cutFromWords(words, "w1", "w99")).toBeNull();
    expect(cutFromWords(words, "w99", "w1")).toBeNull();
    expect(cutFromWords([], "w0", "w1")).toBeNull();
  });
});

describe("soundGroups and mergeCurves (570)", () => {
  it("folds detector sub-kinds into Laughter, Applause, Crowd, Speech and Music, and capitalises any other label", () => {
    const raw = ["laughter", "giggling", "snicker", "belly_laugh", "chuckle_chortle", "applause", "cheering", "clapping", "crowd", "speech", "music", "sigh"];
    expect(soundGroups(raw)).toEqual([
      { name: "Laughter", labels: ["laughter", "giggling", "snicker", "belly_laugh", "chuckle_chortle"] },
      { name: "Applause", labels: ["applause", "cheering", "clapping"] },
      { name: "Crowd", labels: ["crowd"] },
      { name: "Speech", labels: ["speech"] },
      { name: "Music", labels: ["music"] },
      { name: "Sigh", labels: ["sigh"] },
    ]);
    expect(soundGroups([])).toEqual([]);
  });

  it("merges curve bins by element-wise maximum", () => {
    expect(mergeCurves([[0.1, 0.8, 0.2], [0.4, 0.3, 0.9]])).toEqual([0.4, 0.8, 0.9]);
    expect(mergeCurves([])).toEqual([]);
  });
});

describe("runCutCounts", () => {
  it("counts a run's cuts as its board's header does, so card, Next line and board agree", () => {
    const board = { ranges: [] as SourceRange[], cuts: [cut("a", 0, 1), cut("b", 1, 2, { state: "approved" }), cut("c", 2, 3)] };
    const counts = runCutCounts({ sources: [board, { ranges: [], cuts: [cut("d", 0, 1)] }] });
    expect(counts).toMatchObject({ proposed: 3, approved: 1 });
    expect(counts).toEqual(spanCounts(laneSpans([], [...board.cuts, cut("d", 0, 1)]), (c) => c.state));
    expect(runCutCounts(undefined).proposed).toBe(0);
  });
});

describe("run progress line", () => {
  it("reads in cuts and steps, with no item counts or underscores", () => {
    const line = runProgressLine({ parked: 64, done: 552, cached: 2, planned: 64, skipped: 6, failed: 2 }, "parked");
    expect(line).toBe("64 cuts waiting for your review · 554 cuts done · 2 steps failed");
    expect(line).not.toMatch(/items|planned|skipped|cached|_/);
  });
  it("says one cut, and what an empty run is doing", () => {
    expect(runProgressLine({ parked: 1 })).toBe("1 cut waiting for your review");
    expect(runProgressLine({}, "running")).toBe("Finding cuts…");
  });
});

describe("soundGroupsFor (611)", () => {
  const groups = soundGroups(["laughter", "applause", "music"]);
  it("keeps Laughter for a show and folds it away elsewhere", () => {
    expect(soundGroupsFor(groups, "show").other).toEqual([]);
    const t = soundGroupsFor(groups, "tutorial");
    expect(t.shown.map((g) => g.name)).toEqual(["Applause", "Music"]);
    expect(t.other.map((g) => g.name)).toEqual(["Laughter"]);
  });
  it("shows everything outside a project", () => {
    expect(soundGroupsFor(groups, undefined).shown).toHaveLength(3);
  });
});

describe("multi-show shared clip ids (760)", () => {
  const mkRange = (id: string, from: number, to: number, over: Partial<SourceRange> = {}): SourceRange => ({
    id,
    name: id,
    from,
    to,
    seconds: to - from,
    state: "proposed",
    madeBy: { by: "person", at: "2026-11-01T18:00:00.000Z" },
    renders: [],
    ...over,
  });

  it("keys laneSpans by show and id so nextSpan walks every clip across two shows sharing ids without looping", () => {
    const showA = [mkRange("r1", 10, 20), mkRange("r2", 30, 40)];
    const showB = [mkRange("r1", 10, 20), mkRange("r2", 30, 40)];
    const lanes = [...laneSpans(showA, [], "show-a"), ...laneSpans(showB, [], "show-b")];
    expect(lanes.map((s) => s.key)).toEqual(["range:show-a/r1", "range:show-a/r2", "range:show-b/r1", "range:show-b/r2"]);

    const forward: string[] = [];
    let cur: string | null = null;
    for (let i = 0; i < 6; i += 1) {
      const nextKey: string | null = nextSpan(lanes, cur, 1)?.key ?? null;
      if (!nextKey) break;
      forward.push(nextKey);
      cur = nextKey;
    }
    expect(forward).toEqual(["range:show-a/r1", "range:show-a/r2", "range:show-b/r1", "range:show-b/r2"]);

    const backward: string[] = [];
    cur = "range:show-b/r2";
    for (let i = 0; i < 6; i += 1) {
      const prevKey: string | null = nextSpan(lanes, cur, -1)?.key ?? null;
      if (!prevKey) break;
      backward.push(prevKey);
      cur = prevKey;
    }
    expect(backward).toEqual(["range:show-b/r1", "range:show-a/r2", "range:show-a/r1"]);
  });

  it("matches ?cut= by show/id first, then promoted cut name, then bare id", () => {
    const ranges = [
      { source: "show-a", range: mkRange("r1", 10, 20) },
      { source: "show-b", range: mkRange("r1", 10, 20) },
    ];
    const cuts = [{ source: "show-b", cut: cut("promo-1", 0, 5) }];
    expect(matchCutParam(rangeRef("show-b", "r1"), ranges, cuts)).toEqual({ kind: "range", entry: ranges[1] });
    expect(matchCutParam(rangeRef("show-a", "r1"), ranges, cuts)).toEqual({ kind: "range", entry: ranges[0] });
    expect(matchCutParam("promo-1", ranges, cuts)).toEqual({ kind: "cut", entry: cuts[0] });
    expect(matchCutParam("show-b/promo-1", ranges, cuts)).toEqual({ kind: "cut", entry: cuts[0] });
    expect(matchCutParam("r1", ranges, cuts)).toEqual({ kind: "range", entry: ranges[0] });
    expect(matchCutParam("missing", ranges, cuts)).toBeNull();
  });

  it("scopes goingRangeExports by composition/cut so one show exporting does not block another show sharing the id", () => {
    const going = goingRangeExportsOf([
      { composition: "show-a", state: "rendering", cut: "r1" },
      { composition: "show-a", state: "done", cut: "r2" },
    ]);
    expect([...going]).toEqual(["show-a/r1"]);
    const entries = [
      { source: "show-a", range: mkRange("r1", 10, 20, { state: "approved" }) },
      { source: "show-b", range: mkRange("r1", 10, 20, { state: "approved" }) },
    ];
    expect(rangesToExport(entries, going).map((e) => rangeRef(e.source, e.range.id))).toEqual(["show-b/r1"]);
  });
});
