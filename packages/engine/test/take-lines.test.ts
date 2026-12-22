import { describe, expect, it } from "vitest";
import { linesOfManifest, linesOfRows, parseDataJs, soundLines, wordLines } from "../src/compositions/take-lines";

// Rows shaped as a recorded take's take-1-clip-2 (actions settle with a beat) and take-1-clip-6 (the step goes null).
const row = (t: number, more: Record<string, unknown> = {}): Record<string, unknown> => ({ frame: Math.round(t * 30), t, ...more });
const withSteps = {
  fps: 30,
  rows: [
    row(0, { action: "Add an annotation: Label, 9", action_key: "create-annotation:page", regions: { Annotation: [1, 2, 3, 4] }, stepName: "Press in piston pin" }),
    row(1, { stepName: "Press in piston pin" }),
    row(5.834, { action: "Select an annotation", action_key: "select-annotation:page", beat: "Add an annotation: Label, 9", stepName: "Press in piston pin" }),
    row(6, { stepName: null }),
    row(9.267, { action: "Select an annotation", action_key: "select-annotation:page", beat: "Select an annotation", stepName: "Place seal" }),
    row(10, { stepName: "Place seal" }),
    row(12, { beat: "Select an annotation-2", stepName: "Place seal" }),
  ],
};

describe("a take read into lines", () => {
  it("gives one action line per recorded action, ended by the beat that says it settled", () => {
    const actions = linesOfRows("acme/motor/take-1-clip-2", withSteps).filter((l) => l.kind === "action");
    expect(actions.map((a) => [a.id, a.text, a.who, a.start, a.end])).toEqual([
      ["a0", "Add an annotation: Label, 9", "page", 0, 5.834],
      ["a1", "Select an annotation", "page", 5.834, 9.267],
      ["a2", "Select an annotation", "page", 9.267, 12],
    ]);
    expect(actions[0]!.data).toEqual({ do: "create-annotation", region: "Annotation" });
    expect(actions.every((a) => a.file === "acme/motor/take-1-clip-2" && a.end <= 12)).toBe(true);
  });

  it("groups the rows into step lines where stepName marks them; a null stepName continues the step", () => {
    const steps = linesOfRows("f", withSteps).filter((l) => l.kind === "step");
    expect(steps.map((s) => [s.id, s.text, s.start, s.end])).toEqual([
      ["st0", "Press in piston pin", 0, 9.267],
      ["st1", "Place seal", 9.267, 12],
    ]);
  });

  it("gives no step lines for a take with no stepName", () => {
    const bare = { fps: 30, rows: withSteps.rows.map(({ stepName: _s, ...r }) => r) };
    const lines = linesOfRows("f", bare);
    expect(lines.filter((l) => l.kind === "step")).toEqual([]);
    expect(lines.filter((l) => l.kind === "action")).toHaveLength(3);
  });

  it("words an action with no label by its verb and what it acted on, and times a frame-only row by its frame", () => {
    const lines = linesOfRows("f", { fps: 10, rows: [{ frame: 20, action_key: "click:page", regions: { Details: [0, 0, 1, 1] } }, { frame: 50 }] });
    expect(lines[0]).toMatchObject({ text: "click Details", start: 2, end: 5, who: "page" });
  });

  it("gives nothing for a take with no actions and no steps", () => {
    expect(linesOfRows("f", { fps: 30, rows: [row(0), row(1)] })).toEqual([]);
    expect(linesOfRows("f", { fps: 30, rows: [] })).toEqual([]);
  });

  it("reads a data.js and falls back to a manifest's actions", () => {
    const js = `window.__homestudioData = window.__homestudioData || {};\nwindow.__homestudioData["x"] = ${JSON.stringify(withSteps)};`;
    expect(parseDataJs(js)?.rows).toHaveLength(7);
    expect(parseDataJs("nonsense")).toBeNull();
    expect(linesOfManifest("p/s", { fps: 30, actions: [{ frame: 30, do: "click", who: "page", words: "Click Play" }, { frame: 90, do: "click", who: "page", words: "Click Stop" }] }).map((l) => [l.text, l.start, l.end])).toEqual([["Click Play", 1, 3], ["Click Stop", 3, 3]]);
  });

  it("reads words and sounds as lines", () => {
    expect(wordLines("a/b.wav", { words: [{ id: "w0", text: "hi", start: 0, end: 0.4, confidence: null, heard: "high" }] })).toEqual([{ id: "w0", file: "a/b.wav", start: 0, end: 0.4, kind: "word", text: "hi", data: { heard: "high" } }]);
    const bytes = new Uint8Array([0, 200, 255, 0, 10, 0, 0, 0]);
    const curve = { id: "audio-events", labels: ["laughter", "applause"], kind: "curve" as const, hop: 0.5, start: 0.25, frames: 4, bytes };
    expect(soundLines("a/b.wav", curve).map((l) => [l.id, l.text, l.start, l.end])).toEqual([["s0", "laughter", 0.75, 1.75]]);
    expect(soundLines("a/b.wav", { id: "e", labels: [], kind: "events", events: [{ id: "e0", label: "laugh", start: 1, end: 2, peak: 0.9 }] })).toMatchObject([{ id: "s0", text: "laugh", data: { peak: 0.9 } }]);
  });
});
