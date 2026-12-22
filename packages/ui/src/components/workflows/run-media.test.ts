import { describe, expect, it } from "vitest";
import type { Export, WorkflowNode } from "@homestudio/contract/api";
import { showsFrom } from "./shows";
import { barsPath, binPeaks, compositionToPicture, formatAspect, isSound, labelHue, landings, laneOf, layoutWords, pictureToComposition, rawWords, renderOf, rulerLabel, ticks, transcriptLines, turns } from "./run-media";

describe("run media", () => {
  it("bins peaks by their loudest, and 0 outside the recording", () => {
    const peaks = [0.1, 0.5, 0.2, 0.9, 0.3, 0.4]; // 2 a second: 3 s
    expect(binPeaks(peaks, 2, 0, 3, 3)).toEqual([0.5, 0.9, 0.4]);
    expect(binPeaks(peaks, 2, 2, 4, 2)).toEqual([0.4, 0]);
    expect(binPeaks(peaks, 2, -1, 0, 1)).toEqual([0.1]);
  });

  it("draws bins as mirrored bars a unit wide", () => {
    expect(barsPath([0, 1], 20)).toBe("M0.5 9.5V10.5M1.5 0V20");
    expect(barsPath([0.1, 0.4], 20)).toBe("M0.5 5V15M1.5 0V20");
    expect(barsPath([0.04], 20, 1)).toBe("M0.5 8V12");
  });

  it("lays words as boxes, labels on two rows, the rest left out", () => {
    const words = [
      { id: "a", text: "Und", start: 10, end: 10.6 },
      { id: "b", text: "ich", start: 10.6, end: 10.7 },
      { id: "c", text: "war", start: 10.7, end: 10.8 },
      { id: "d", text: "so,", start: 11.5, end: 11.7, was: [11, 11.7] as [number, number] },
      { id: "e", text: "out", start: 20, end: 21 },
    ];
    const boxes = layoutWords(words, 10, 12, 100, 6);
    expect(boxes.map((b) => b.id)).toEqual(["a", "b", "c", "d"]);
    expect(boxes[0]).toMatchObject({ x: 0, row: 0 });
    expect(boxes[0]!.w).toBeCloseTo(60);
    expect(boxes.map((b) => b.row)).toEqual([0, 0, 1, 0]); // "ich" fits after "Und" (22 px); "war" only below
    expect(boxes[3]!.wasX).toBeCloseTo(100);
    expect(boxes[3]!.wasW).toBeCloseTo(70);
    expect(layoutWords([{ id: "x", text: "a", start: 1, end: 1.1 }, { id: "y", text: "b", start: 1.01, end: 1.1 }, { id: "z", text: "c", start: 1.02, end: 1.1 }], 0, 2, 10).map((b) => b.row)).toEqual([0, 1, null]);
  });

  it("spaces ruler ticks to leave room", () => {
    expect(ticks(-2, 30, 40)).toEqual([-2, 0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30]);
    expect(ticks(0, 30, 10)).toEqual([0, 5, 10, 15, 20, 25, 30]);
    expect(rulerLabel(-1)).toBe("-1s");
    expect(rulerLabel(65)).toBe("1:05");
  });

  it("maps picture seconds to the composition's and back", () => {
    const scene = { slot: "s", recording: "f/v.mp4", start: 0, seconds: 4924.666, head: 14.392, rate: 1 };
    expect(pictureToComposition(scene, 2535.032)).toBeCloseTo(2520.64);
    expect(compositionToPicture(scene, 2520.64)).toBeCloseTo(2535.032);
    expect(compositionToPicture({ ...scene, start: 10, rate: 2 }, 12)).toBeCloseTo(18.392);
  });

  it("lists the shots landing over a cut, the first at the cut's start", () => {
    const scene = { slot: "s", recording: "f/v.mp4", start: 0, seconds: 100, head: 10, rate: 1 };
    const segs = [
      { start: 40, end: 45, label: "two-shot", tags: ["P1", "P2"], title: "trade" },
      { start: 30, end: 40, label: "single", tags: ["P1"], title: "turn" },
      { start: 80, end: 90, label: "wide" },
    ];
    expect(landings(scene, segs, { from: 25, to: 40 })).toEqual([
      { at: 0, picture: 35, recording: "f/v.mp4", kind: "single", people: ["P1"], why: "turn" },
      { at: 5, picture: 40, recording: "f/v.mp4", kind: "two-shot", people: ["P1", "P2"], why: "trade" },
    ]);
    expect(landings({ ...scene, start: 200 }, segs, { from: 25, to: 40 })).toEqual([]);
    expect(landings({ ...scene, recording: undefined }, segs, { from: 25, to: 40 })).toEqual([]);
  });

  it("reads a format's shape", () => {
    expect(formatAspect("9x16")).toBeCloseTo(0.5625);
    expect(formatAspect(null)).toBeNull();
  });
});

describe("a cut's picture (inspects-runs 470)", () => {
  const ex = (o: Partial<Export>): Export => ({ id: "x", state: "done", file: "/f.mp4", cut: null, range: null, endedAt: "2026-11-07T10:00:00Z", ...o }) as Export;
  it("tells a sound file from a video", () => {
    expect(isSound("show/mic.wav")).toBe(true);
    expect(isSound("show/a.M4A")).toBe(true);
    expect(isSound("show/cam.mp4")).toBe(false);
  });
  it("finds the cut's newest finished render by its id or its range, and one being made; a whole composition's has neither", () => {
    const list = [
      ex({ id: "old", cut: "c1", endedAt: "2026-11-01T10:00:00Z" }),
      ex({ id: "new", cut: "c1", endedAt: "2026-11-06T10:00:00Z" }),
      ex({ id: "range", cut: null, range: { from: 10, to: 20 } }),
      ex({ id: "slides", cut: "c1", file: null }),
      ex({ id: "making", cut: "c2", state: "rendering", file: null }),
      ex({ id: "whole", cut: null, range: null }),
    ];
    expect(renderOf(list, { cut: "c1" }).done?.id).toBe("new");
    expect(renderOf(list, { cut: "c9", from: 10.01, to: 20 }).done?.id).toBe("range");
    expect(renderOf(list, { cut: "c2" })).toMatchObject({ done: null, making: { id: "making" } });
    expect(renderOf(list, {}).done?.id).toBe("whole");
  });
});

describe("the run inspector's lanes", () => {
  it("lights the lane a step changes, and none for a step that changes none", () => {
    expect(laneOf("words")).toBe("words");
    expect(laneOf("who")).toBe("who");
    expect(laneOf("shots")).toBe("shots");
    expect(laneOf("camera")).toBe("camera");
    expect(laneOf("render")).toBeNull();
    expect(laneOf(null)).toBeNull();
  });

  it("joins a speaker's words into turns over short gaps only", () => {
    const segs = [
      { label: "P1", start: 0, end: 0.5 },
      { label: "P1", start: 0.7, end: 1 },
      { label: "P2", start: 1.1, end: 2 },
      { label: "P1", start: 2.1, end: 2.5 },
      { label: "P1", start: 4, end: 4.5 },
    ];
    expect(turns(segs)).toEqual([
      { label: "P1", start: 0, end: 1 },
      { label: "P2", start: 1.1, end: 2 },
      { label: "P1", start: 2.1, end: 2.5 },
      { label: "P1", start: 4, end: 4.5 },
    ]);
  });

  it("breaks the transcript where the speaker changes, a sentence ends or a pause falls", () => {
    const w = (id: string, text: string, start: number, who: string | null = "P1") => ({ id, text, start, end: start + 0.3, who });
    const lines = transcriptLines([w("a", "Hello", 0), w("b", "there.", 0.4), w("c", "Next", 0.8), w("d", "line", 1.2), w("e", "after", 3), w("f", "you", 3.4, "P2")]);
    expect(lines.map((l) => [l.who, l.words.map((x) => x.text).join(" ")])).toEqual([
      ["P1", "Hello there."],
      ["P1", "Next line"],
      ["P1", "after"],
      ["P2", "you"],
    ]);
  });

  it("gives each label its own hue, the same every time", () => {
    const labels = ["P1", "P2", "P3"];
    const hues = labels.map((l) => labelHue(l, labels));
    expect(new Set(hues).size).toBe(3);
    expect(labelHue("P2", labels)).toBe(hues[1]);
  });

  it("spaces the ruler of a long recording in minutes", () => {
    const at = ticks(0, 4963, 700 / 4963, 56);
    expect(at[1]! - at[0]!).toBe(600);
  });
});

describe("a plug-in step that says it makes words (587)", () => {
  // A step the built-ins do not know, as the registry lists it: only `shows` tells the screens what it made.
  const shows = showsFrom([{ id: "acme.hear", shows: "words" }, { id: "acme.look" }] as WorkflowNode[]);
  it("lights the words lane and shows the words as transcribed, like the built-in words step", () => {
    const step = { node: "acme.hear" };
    expect(shows(step)).toBe("words");
    expect(laneOf(shows(step))).toBe("words");
    expect(rawWords(shows(step), "cut")).toBe(true);
    expect(laneOf(shows({ node: "acme.look" }))).toBeNull();
    expect(rawWords(shows({ node: "acme.look" }), "cut")).toBe(false);
  });
});
