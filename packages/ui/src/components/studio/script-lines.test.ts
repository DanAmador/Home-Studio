import { describe, expect, it } from "vitest";
import type { CompositionShot, CueElement, ScriptMoment } from "@homestudio/contract/api";
import { captionsOf, captionsOnLines, clock, groupScript, leafGroups, lineAt, linesBetween, momentMention, playingAt, sceneTitle, shownAt, spanOf, scopeOf, spansOf, stepMoment, toNext, type SceneSpan } from "./script-lines";

const m = (id: string, at: number, over: Partial<ScriptMoment> = {}): ScriptMoment => ({ id, at, kind: "beat", slot: "a", path: [over.slot ?? "a"], source: { kind: "footage" }, text: id, ref: {}, ...over });
const scenes = [
  { slot: "a", title: "Intro", start: 0, seconds: 10 },
  { slot: "b", title: "b", start: 10, seconds: 5 },
  { slot: "c", title: "Empty", start: 15, seconds: 3 },
];
const moments: ScriptMoment[] = [
  m("a/beat:open#1", 1),
  m("a/beat:zoom#1", 4),
  m("a/mark:m1", 6, { kind: "mark", end: 7.5 }),
  m("c1", 2, { kind: "comment", end: 3, text: "too fast" }),
  m("b/beat:orbit#1", 12, { slot: "b" }),
  m("stray", 13.5, { slot: "nested/x" }),
  m("a/beat:late#1", 8),
];

describe("the Script's groups", () => {
  it("puts each moment under its scene in the cut's order, sorted, every scene keeping its header", () => {
    const groups = groupScript(moments, scenes);
    expect(groups.map((g) => [g.title, g.lines.map((l) => l.id)])).toEqual([
      ["Intro", ["a/beat:open#1", "a/beat:zoom#1", "a/mark:m1", "a/beat:late#1"]],
      ["b", ["b/beat:orbit#1", "stray"]],
      ["Empty", []],
    ]);
  });
  it("shows comments only in Comment mode", () => {
    expect(groupScript(moments, scenes, { comments: true })[0]!.lines.map((l) => l.id)).toContain("c1");
  });
});

describe("the line under the playhead", () => {
  const groups = groupScript(moments, scenes, { comments: true });
  it("is the last line started in the scene playing", () => {
    expect(lineAt(groups, 4.5)).toBe("a/beat:zoom#1");
    expect(lineAt(groups, 9.9)).toBe("a/beat:late#1");
  });
  it("is none before a scene's first line, even though the scene before had lines", () => {
    expect(lineAt(groups, 11)).toBeNull();
    expect(lineAt(groups, 0.5)).toBeNull();
    expect(lineAt(groups, 16)).toBeNull();
  });
  it("counts a line starting within half a frame after the playhead, which sits on frames", () => {
    expect(lineAt(groups, 3.99)).toBe("a/beat:zoom#1");
    expect(lineAt(groups, 3.98)).toBe("a/beat:open#1");
  });
  it("is a comment only while it lasts", () => {
    expect(lineAt(groups, 2.5)).toBe("c1");
    expect(lineAt(groups, 3.5)).toBe("a/beat:open#1");
  });
});

describe("the range of picked lines (D-6)", () => {
  const groups = groupScript(moments, scenes, { comments: true });
  const byId = (id: string) => moments.find((x) => x.id === id)!;
  it("runs a beat with no length to the next moment, passing over comments", () => {
    expect(spanOf([byId("a/beat:open#1")], groups)).toEqual({ start: 1, end: 4 });
  });
  it("runs from the first line's start to the last line's end, in either order", () => {
    expect(spanOf(linesBetween(groups, "a/mark:m1", "a/beat:zoom#1"), groups)).toEqual({ start: 4, end: 7.5 });
  });
  it("stops the last moment of a scene at the scene's end", () => {
    expect(spanOf([byId("a/beat:late#1")], groups)).toEqual({ start: 8, end: 10 });
  });
  it("cuts from a line to the next moment, a mark's own end not counting", () => {
    expect(toNext(byId("a/mark:m1"), groups)).toEqual({ start: 6, end: 8 });
  });
  it("picks the lines between two, comments left out", () => {
    expect(linesBetween(groups, "a/beat:late#1", "a/beat:open#1").map((l) => l.id)).toEqual(["a/beat:open#1", "a/beat:zoom#1", "a/mark:m1", "a/beat:late#1"]);
  });
  it("is nothing for comments alone", () => {
    expect(spanOf([byId("c1")], groups)).toBeNull();
  });
});

describe("stepping between moments", () => {
  it("goes to the next or the one before, past one on the playhead", () => {
    expect(stepMoment(moments, 4, 1, 30)).toBe(6);
    expect(stepMoment(moments, 4, -1, 30)).toBe(1);
    expect(stepMoment(moments, 0.2, 1, 30)).toBe(1);
    expect(stepMoment(moments, 13.5, 1, 30)).toBeNull();
    expect(stepMoment(moments, 1, -1, 30)).toBeNull();
  });
});

describe("a line's words", () => {
  it("shows times as m:ss.f", () => {
    expect(clock(34.666)).toBe("0:34.7");
    expect(clock(125.04)).toBe("2:05.0");
    expect(clock(59.97)).toBe("1:00.0");
  });
  it("names a moment as a chip", () => {
    expect(momentMention(m("a/beat:zoom#1", 34.666, { text: "graph appears" }))).toEqual({ kind: "moment", id: "a/beat:zoom#1", label: "@◆ graph appears 34.7 s" });
    expect(momentMention(m("w", 2, { kind: "sentence", text: "Hello there." })).label).toBe("@“Hello there.” 2 s");
  });
});

describe("scenes made of scenes", () => {
  // a (0-10) and g (10-20) holding g1 (10-14) and g2 (14-20).
  const tree: SceneSpan[] = [
    { slot: "a", title: "a", start: 0, seconds: 10 },
    {
      slot: "g",
      title: "g",
      start: 10,
      seconds: 10,
      scenes: [
        { slot: "g1", title: "g1", start: 10, seconds: 4 },
        { slot: "g2", title: "g2", start: 14, seconds: 6 },
      ],
    },
  ];
  const at = (id: string, t: number, path: string[], over: Partial<ScriptMoment> = {}) => m(id, t, { slot: path.at(-1)!, path, ...over });
  const all = [at("a1", 2, ["a"]), at("a2", 5, ["a"]), at("g1x", 11, ["g", "g1"]), at("g1y", 12.5, ["g", "g1"]), at("g2x", 15, ["g", "g2"]), at("c", 11.5, ["g", "g1"], { kind: "comment" })];

  it("groups by path at every depth, each header counting what is under it", () => {
    const groups = groupScript(all, tree);
    expect(groups.map((g) => [g.slot, g.count])).toEqual([["a", 2], ["g", 3]]);
    expect(groups[1]!.groups.map((g) => [g.slot, g.depth, g.path, g.lines.map((l) => l.id)])).toEqual([
      ["g1", 1, ["g", "g1"], ["g1x", "g1y"]],
      ["g2", 1, ["g", "g2"], ["g2x"]],
    ]);
    expect(leafGroups(groups).map((g) => g.slot)).toEqual(["a", "g1", "g2"]);
  });

  it("lists only the level the studio is inside, its times from the level's start", () => {
    const scope = { path: ["g"], from: 10, to: 20 };
    const groups = groupScript(all, tree, { scope });
    expect(groups.map((g) => [g.slot, g.depth])).toEqual([["g1", 0], ["g2", 0]]);
    expect(groups[0]!.lines.map((l) => shownAt(l, scope))).toEqual(["0:01.0", "0:02.5"]);
  });

  it("narrows to a span inside a scene that plays something", () => {
    const scope = { path: ["g", "g1"], from: 12, to: 13 };
    const groups = groupScript(all, tree, { scope });
    expect(groups.map((g) => g.slot)).toEqual(["g1"]);
    expect(linesIds(groups)).toEqual(["g1y"]);
  });

  it("finds the line and the scenes playing in a holding scene", () => {
    const groups = groupScript(all, tree);
    expect(lineAt(groups, 15.2)).toBe("g2x");
    expect(playingAt(groups, 15.2)).toEqual(["g", "g2"]);
    expect(playingAt(groups, 25)).toEqual([]);
  });

  it("applies the filter to lines and counts", () => {
    const groups = groupScript(all, tree, { show: (x) => x.id !== "g1x" });
    expect(groups[1]!.count).toBe(2);
  });

  it("reads a detail's scenes with absolute starts", () => {
    const shot = (slot: string, start: number, seconds: number, scenes?: CompositionShot[]) => ({ slot, start, seconds, ...(scenes ? { scenes } : {}) }) as CompositionShot;
    const spans = spansOf([shot("a", 0, 10), shot("g", 10, 10, [shot("g1", 0, 4), shot("g2", 4, 6)])]);
    expect(spans[1]!.scenes!.map((s) => [s.slot, s.start])).toEqual([["g1", 10], ["g2", 14]]);
  });
});

describe("the scope an in= path names", () => {
  const shot = (slot: string, start: number, seconds: number, scenes?: CompositionShot[]) => ({ slot, start, seconds, ...(scenes ? { scenes } : {}) }) as CompositionShot;
  const top = [shot("a", 0, 10), shot("g", 10, 10, [shot("g1", 0, 4), shot("g2", 4, 6)])];
  it("is none at the top level or for a path that names no scene", () => {
    expect(scopeOf(top, [], null)).toBeNull();
    expect(scopeOf(top, ["nope"], null)).toBeNull();
  });
  it("is the holding scene's or the leaf's span, from the placed starts", () => {
    expect(scopeOf(top, ["g"], null)).toEqual({ path: ["g"], from: 10, to: 20 });
    expect(scopeOf(top, ["g", "g2"], null)).toEqual({ path: ["g", "g2"], from: 14, to: 20 });
  });
  it("takes an element's span from the level the studio is inside, the scenes it follows only", () => {
    expect(scopeOf(top, ["g", "g1", "inset"], { from: 11, to: 12 })).toEqual({ path: ["g", "g1"], from: 11, to: 12 });
    expect(scopeOf(top, ["g", "g1", "inset"], null)).toEqual({ path: ["g", "g1"], from: 10, to: 14 });
  });
});

const linesIds = (groups: ReturnType<typeof groupScript>) => leafGroups(groups).flatMap((g) => g.lines.map((l) => l.id));

describe("scene titles (567)", () => {
  const shot = (slot: string, over: Partial<CompositionShot> = {}): CompositionShot =>
    ({ slot, start: 0, seconds: 5, elements: [], cues: [], ...over }) as CompositionShot;
  const captionEl = (id: string, start: number, text: string, hidden = false): CueElement => ({
    id,
    kind: "caption",
    start,
    duration: 2,
    props: hidden ? { hidden: "" } : {},
    words: [{ part: null, text }],
    native: true,
  });

  it("prefers copy.title, else first step/beat/action, else first caption, else Scene n (never slot)", () => {
    const named = shot("take-4-clip-1", { copy: { title: "Opening", about: null } });
    expect(sceneTitle(named, [m("take-4-clip-1/a1", 0.5, { slot: "take-4-clip-1", kind: "action", text: "Click" })])).toBe("Opening");

    const byStep = shot("take-4-clip-1");
    expect(
      sceneTitle(byStep, [
        m("a1", 0.2, { slot: "take-4-clip-1", kind: "action", text: "Click Motor" }),
        m("s1", 0.2, { slot: "take-4-clip-1", kind: "step", text: "Inspect motor" }),
      ]),
    ).toBe("Inspect motor");

    const byCaption = shot("take-4-clip-2", {
      elements: [captionEl("h1", 0, "Hidden", true), captionEl("c2", 2, "Second"), captionEl("c1", 0.5, "Assemble rotor")],
    });
    expect(sceneTitle(byCaption, [])).toBe("Assemble rotor");

    const fallback = shot("take-4-clip-3");
    expect(sceneTitle(fallback, [], 3)).toBe("Scene 3");
    expect(sceneTitle(fallback, [], 3)).not.toContain("take-4");
  });

  it("uses sceneTitle in spansOf with 1-based fallback numbers", () => {
    const s1 = shot("take-4-clip-1", { start: 0, seconds: 4 });
    const s2 = shot("take-4-clip-2", { start: 4, seconds: 4 });
    const spans = spansOf([s1, s2], [m("s1", 0.5, { slot: "take-4-clip-1", kind: "action", text: "Open panel" })]);
    expect(spans.map((s) => s.title)).toEqual(["Open panel", "Scene 2"]);
  });
});

describe("captions matched onto Script lines (567)", () => {
  const shot = (slot: string, start: number, seconds: number, elements: CueElement[]): CompositionShot =>
    ({ slot, start, seconds, elements, cues: [] }) as unknown as CompositionShot;
  const cap = (id: string, start: number, text: string, hidden = false): CueElement => ({
    id,
    kind: "caption",
    start,
    duration: 1.5,
    props: hidden ? { hidden: "" } : {},
    words: [{ part: null, text }],
    native: true,
  });

  it("assigns each caption to the line whose stretch contains its composition start", () => {
    const lines: ScriptMoment[] = [
      m("step1", 0, { slot: "s1", kind: "step", text: "Step 1" }),
      m("act1", 1, { slot: "s1", kind: "action", text: "Click Open" }),
      m("act2", 3, { slot: "s1", kind: "action", text: "Drag handle" }),
      m("c1", 2, { slot: "s1", kind: "comment", text: "note" }),
      m("s2act1", 7, { slot: "s2", kind: "action", text: "Next clip" }),
    ];
    const captions = [
      { slot: "s1", id: "cap-step", start: 0.1, text: "Step caption" },
      { slot: "s1", id: "cap-1", start: 1.0, text: "Open it" },
      { slot: "s1", id: "cap-2", start: 4.5, text: "Drag it" },
      { slot: "s2", id: "cap-early", start: 5.5, text: "Before first action in s2" },
    ];
    const mapped = captionsOnLines(lines, captions);
    expect(mapped.get("step1")?.id).toBe("cap-step");
    expect(mapped.get("act1")?.id).toBe("cap-1");
    expect(mapped.get("act2")?.id).toBe("cap-2");
    expect(mapped.has("c1")).toBe(false);
    expect(mapped.has("s2act1")).toBe(false);
  });

  it("places caption at shared step/action timestamp onto the action line", () => {
    const lines: ScriptMoment[] = [
      m("step0", 0, { slot: "s1", kind: "step", text: "Step" }),
      m("act0", 0, { slot: "s1", kind: "action", text: "First action" }),
      m("act1", 2, { slot: "s1", kind: "action", text: "Second action" }),
    ];
    const mapped = captionsOnLines(lines, [{ slot: "s1", id: "c0", start: 0, text: "Do first" }]);
    expect(mapped.has("step0")).toBe(false);
    expect(mapped.get("act0")?.id).toBe("c0");
  });

  it("extracts placed captions from leaf scenes in composition seconds", () => {
    const holder = {
      slot: "g",
      start: 10,
      seconds: 8,
      scenes: [shot("g1", 2, 6, [cap("c1", 1.5, "Step inside"), cap("c2", 0, "Hidden", true), cap("c3", 6, "Trimmed out")])],
    } as unknown as CompositionShot;
    expect(captionsOf([holder])).toEqual([{ slot: "g1", id: "c1", start: 13.5, text: "Step inside", part: null }]);
  });

  it("orders step headings before actions at the same timestamp in groupScript", () => {
    const grouped = groupScript(
      [
        m("a1", 1, { slot: "a", kind: "action", text: "Click" }),
        m("st1", 1, { slot: "a", kind: "step", text: "Step 1" }),
      ],
      [{ slot: "a", title: "Scene 1", start: 0, seconds: 5 }],
    );
    expect(grouped[0]!.lines.map((l) => l.kind)).toEqual(["step", "action"]);
  });
});
