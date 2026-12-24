import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import type { FilmData as TrackFilm, TrackHead, TrackIndex } from "@homestudio/contract/tracks";
import type { FilmData } from "../src/compositions/auto-frame";
import { fit, padOfFill, rest, SHOT_SIZES, type Box } from "@homestudio/runtime/camera";
import { boxesOf, capped, CHEST, followKeys, type FollowKey, HEAD, wider } from "../src/compositions/follow-speakers";
import { bodyOfFace, boxesOf as boxesOver, cutBy, type Line, planShots, type Shot, type Speaking, speakingLinks, stageOf, sureLines, whoSaidLines } from "../src/compositions/plan-shots";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * The camera follows whoever talks (two-new-shows 413): a key per shot of its plan (441: a turn is a single, a short line or one
 * over the talker a two-shot held past it, a quick exchange one two-shot, no shot under 1.2 s), written as the scene's ordinary
 * camera keys, one change Undo takes back; every move between shots is a quick pan landing just before the new shot's first word
 * (444), or with `cut: "far"` a cut where the framings don't overlap.
 */

type Px = [number, number, number, number];
/** A 1000×1000 picture at 30 fps, 10 s, a row a frame: the people where `at` puts them. */
const picture = (cam: string, at: Record<string, Px>): FilmData => ({
  fps: 30,
  width: 1000,
  height: 1000,
  parameters: { cam },
  rows: Array.from({ length: 300 }, (_, frame) => ({ frame, regions: { ...at } })),
});
const APART: Record<string, Px> = { P1: [150, 300, 100, 300], P2: [750, 300, 100, 300] };
const NEAR: Record<string, Px> = { P1: [200, 300, 100, 200], P2: [650, 300, 100, 200] };
/** Close by, a little apart: a framing of one shows part of the other. */
const CLOSEBY: Record<string, Px> = { P1: [300, 300, 100, 300], P2: [430, 300, 100, 300] };
/** Shoulder to shoulder, tall: a tall frame on one cuts the other's face. */
const SHOULDERS: Record<string, Px> = { P1: [300, 100, 150, 800], P2: [565, 100, 150, 800] };
const TALL = 9 / 16;
const MEDIUM = { size: "medium" } as const;
/** 433's flat zoom cap: the test picture is 1000 px, which the cap by resolution (440) holds near the picture in a tall frame. */
const CAP = { zoom: 1.8 } as const;
/** The framings without the box each frames (the boxes and the pushes are checked on their own). */
const plain = (keys: FollowKey[]) => keys.filter((k) => k.why !== "push").map(({ box: _, ...k }) => k);

describe("the shot list, planned like an editor (441)", () => {
  const BOXES = new Map<string, Box>([
    ["P1", { x: 0.15, y: 0.3, w: 0.1, h: 0.3 }],
    ["P2", { x: 0.75, y: 0.3, w: 0.1, h: 0.3 }],
  ]);
  const line = (who: string, start: number, end: number): Line => ({ start, end, who });
  const brief = (shots: Shot[]) => shots.map((s) => [s.start, s.end, s.kind, s.people.join("+"), s.why]);

  it("gives a turn of 2 s or more a single on whoever takes it", () => {
    expect(brief(planShots([line("P1", 0, 5), line("P2", 5, 10)], BOXES, { from: 0, to: 10 }))).toEqual([
      [0, 5, "single", "P1", "turn"],
      [5, 10, "single", "P2", "turn"],
    ]);
  });

  it("shows a short line over the talker in a two-shot held 1.5 s past it, and one of its own in a single on whoever says it (445)", () => {
    expect(brief(planShots([line("P1", 0, 10), line("P2", 4, 5)], BOXES, { from: 0, to: 10 }))).toEqual([
      [0, 4, "single", "P1", "turn"],
      [4, 6.5, "two-shot", "P1+P2", "overlap"],
      [6.5, 10, "single", "P1", "turn"],
    ]);
    // A short line between the talker's turns: a single on its speaker, held 1.5 s past it, then back.
    expect(brief(planShots([line("P1", 0, 4), line("P2", 4.2, 5), line("P1", 7, 10)], BOXES, { from: 0, to: 10 }))).toEqual([
      [0, 4.2, "single", "P1", "turn"],
      [4.2, 6.5, "single", "P2", "reply"],
      [6.5, 10, "single", "P1", "turn"],
    ]);
    // The talker back sooner: the single gives way where their line starts, though under 1.2 s, so the pan lands before they speak.
    expect(brief(planShots([line("P1", 0, 4), line("P2", 4.2, 5), line("P1", 5.2, 10)], BOXES, { from: 0, to: 10 }))).toEqual([
      [0, 4.2, "single", "P1", "turn"],
      [4.2, 5.2, "single", "P2", "reply"],
      [5.2, 10, "single", "P1", "turn"],
    ]);
    // Too little voice (under 0.5 s), or no room to pan to them and back before the talker goes on: a two-shot, as before.
    expect(brief(planShots([line("P1", 0, 4), line("P2", 4.2, 4.6), line("P1", 7, 10)], BOXES, { from: 0, to: 10 }))[1]).toEqual([4.2, 6.1, "two-shot", "P1+P2", "reply"]);
    expect(brief(planShots([line("P1", 0, 4), line("P2", 4.2, 4.9), line("P1", 4.9, 10)], BOXES, { from: 0, to: 10 }))[1]).toEqual([4.2, 6.4, "two-shot", "P1+P2", "reply"]);
    // A short line from the one in shot changes nothing.
    expect(brief(planShots([line("P1", 0, 4), line("P1", 5, 6), line("P2", 7, 10)], BOXES, { from: 0, to: 10 }))).toEqual([
      [0, 7, "single", "P1", "turn"],
      [7, 10, "single", "P2", "turn"],
    ]);
  });

  it("holds one two-shot through turns all under 3 s traded back to back", () => {
    expect(brief(planShots([line("P1", 0, 4), line("P2", 4, 6), line("P1", 6, 8.5), line("P2", 8.5, 10)], BOXES, { from: 0, to: 10 }))).toEqual([
      [0, 4, "single", "P1", "turn"],
      [4, 10, "two-shot", "P1+P2", "exchange"],
    ]);
  });

  it("keeps the shot through a reaction right after a line: no new move", () => {
    expect(brief(planShots([line("P1", 0, 10), line("P2", 4, 5)], BOXES, { from: 0, to: 10 }, [{ start: 5.5, end: 8 }]))).toEqual([
      [0, 4, "single", "P1", "turn"],
      [4, 8, "two-shot", "P1+P2", "overlap"],
      [8, 10, "single", "P1", "turn"],
    ]);
  });

  it("never re-frames inside 1.2 s: a shot that short goes to a neighbour that shows its people", () => {
    // P2 talks long, P1 has a turn, P2 answers and P1 talks over the answer 1 s in (the test clip's 3038–3045 s).
    expect(brief(planShots([line("P2", 0, 5), line("P1", 5, 8), line("P2", 8, 15), line("P1", 9, 10)], BOXES, { from: 0, to: 15 }))).toEqual([
      [0, 5, "single", "P2", "turn"],
      [5, 8, "single", "P1", "turn"],
      [8, 11.5, "two-shot", "P1+P2", "overlap"],
      [11.5, 15, "single", "P2", "turn"],
    ]);
  });

  it("shows someone cut by the picture's edge with everyone, and everyone for someone talking who isn't on stage", () => {
    const edge = new Map([...BOXES, ["P1", { x: 0, y: 0.3, w: 0.15, h: 0.6 }]]);
    expect(brief(planShots([line("P2", 0, 4), line("P1", 4, 8), line("P2", 8, 10)], edge, { from: 0, to: 10 }))).toEqual([
      [0, 4, "single", "P2", "turn"],
      [4, 8, "two-shot", "P1+P2", "edge"],
      [8, 10, "single", "P2", "turn"],
    ]);
    expect(brief(planShots([line("P3", 0, 10)], BOXES, { from: 0, to: 10 }))).toEqual([[0, 10, "two-shot", "P1+P2", "away"]]);
    expect(planShots([], BOXES, { from: 0, to: 10 })).toEqual([]);
  });

  it("opens on the whole picture over lines nobody on stage says with no shot before them, until the first line on stage (519)", () => {
    // The recording's first words are someone off stage's (`off`, or anyone the people track doesn't show): no framing of where P2 will stand.
    expect(brief(planShots([line("off", 0, 1.2), line("P2", 1.2, 10)], BOXES, { from: 0, to: 10 }))).toEqual([
      [0, 1.2, "wide", "", "room"],
      [1.2, 10, "single", "P2", "turn"],
    ]);
    expect(brief(planShots([line("P3", 2, 3.5), line("P1", 4, 10)], BOXES, { from: 2, to: 10 }))).toEqual([
      [2, 4, "wide", "", "room"],
      [4, 10, "single", "P1", "turn"],
    ]);
    // Too short to pan in from (under 0.8 s): the first speaker's shot from the start.
    expect(brief(planShots([line("off", 0, 0.5), line("P2", 0.5, 10)], BOXES, { from: 0, to: 10 }))).toEqual([[0, 10, "single", "P2", "turn"]]);
    // With a shot before them, a short one holds the shot (a longer one is the whole picture, 543).
    expect(brief(planShots([line("P1", 0, 4), line("off", 4, 4.6), line("P1", 4.8, 10)], BOXES, { from: 0, to: 10 }))).toEqual([[0, 10, "single", "P1", "turn"]]);
  });

  it("is the whole picture over a run of lines from off stage in the middle of a stretch, a second or longer, then the next speaker (543)", () => {
    // Run 7 clip 9's shape: P1 (Kira) talks, a laugh, off camera "I respect it." and "Nice!" (one run, 1.7 s), then Kira again or the host:
    // the wide holds until the next line on stage, as a reply's shot does.
    const before = [line("P1", 0, 6), line("off", 8, 8.8), line("off", 9.1, 9.7)];
    const laugh = [{ start: 6, end: 8 }];
    expect(brief(planShots([...before, line("P1", 10, 16)], BOXES, { from: 0, to: 16 }, laugh))).toEqual([
      [0, 8, "single", "P1", "turn"],
      [8, 10, "wide", "", "off"],
      [10, 16, "single", "P1", "turn"],
    ]);
    expect(brief(planShots([...before, line("P2", 10, 16)], BOXES, { from: 0, to: 16 }, laugh))).toEqual([
      [0, 8, "single", "P1", "turn"],
      [8, 10, "wide", "", "off"],
      [10, 16, "single", "P2", "turn"],
    ]);
    // Under a second ("Nice!" alone), or with someone on stage talking over it: the shot holds, as before.
    expect(brief(planShots([line("P1", 0, 6), line("off", 8, 8.6), line("P1", 10, 16)], BOXES, { from: 0, to: 16 }, laugh))).toEqual([[0, 16, "single", "P1", "turn"]]);
    expect(brief(planShots([line("P1", 0, 6), line("off", 8, 9.7), line("P1", 8.2, 16)], BOXES, { from: 0, to: 16 }, laugh))).toEqual([[0, 16, "single", "P1", "turn"]]);
  });
});

describe("a person framed from their face (446)", () => {
  // Nathan at the picture's right: his people box reaches the edge (an arm, the mic, the audience in front), his face doesn't.
  const people: Record<string, Px> = { P1: [200, 300, 150, 600], P2: [740, 300, 260, 650] };
  const faces: Record<string, Px> = { P1: [250, 310, 50, 50], P2: [800, 320, 50, 50] };
  const film = (faceRows: number[]): FilmData => ({
    ...picture("", people),
    faces: faceRows.map((frame) => ({ frame, regions: { ...faces } })),
  });
  const line = (who: string, start: number, end: number): Line => ({ start, end, who });

  it("takes each person's box from their face where it was found, held across a short miss, and keeps the people track's elsewhere", () => {
    const { raw } = stageOf(film([0, 30, 60]));
    expect(raw.get("P2")![0]).toEqual(bodyOfFace({ x: 0.8, y: 0.32, w: 0.05, h: 0.05 }));
    // Between two finds 1 s apart the face holds; past the last one the people track's box is back.
    expect(raw.get("P2")![45]).toEqual(raw.get("P2")![30]);
    expect(raw.get("P2")![200]).toEqual({ x: 0.74, y: 0.3, w: 0.26, h: 0.65 });
    const head = bodyOfFace({ x: 0.8, y: 0.32, w: 0.05, h: 0.05 });
    // The head's top just above the face, shoulders three face widths across, centred on it; waist up is its top 70 %.
    expect(head.y).toBeCloseTo(0.32 - 0.45 * 0.05);
    expect(head.x + head.w / 2).toBeCloseTo(0.825);
    expect(head.w).toBeCloseTo(0.16);
  });

  it("calls someone cut by the edge only when their face and shoulders are, not their people box", () => {
    const lines = [line("P1", 0, 3), line("P2", 3, 10)];
    const byBody = planShots(lines, boxesOver(stageOf(picture("", people)).raw, 0, 300), { from: 0, to: 10 });
    expect(byBody.map((s) => [s.kind, s.why])).toEqual([["single", "turn"], ["two-shot", "edge"]]);
    const everyFrame = Array.from({ length: 300 }, (_, f) => f);
    const byFace = planShots(lines, boxesOver(stageOf(film(everyFrame)).raw, 0, 300), { from: 0, to: 10 });
    expect(byFace.map((s) => [s.kind, s.people.join("+"), s.why])).toEqual([["single", "P1", "turn"], ["single", "P2", "turn"]]);
  });

  it("calls someone cut by the edge only when their face or shoulders are cut for most of the shot", () => {
    // Nathan steps to the right edge (his face at x 0.95, shoulders past it) for `out` of his 7 s answer, 3..10 s.
    const atEdge: Px = [950, 320, 50, 50];
    const steps = (out: number): FilmData => ({
      ...picture("", people),
      faces: Array.from({ length: 300 }, (_, frame) => ({ frame, regions: { ...faces, ...(frame >= 90 && frame < 90 + out * 30 ? { P2: atEdge } : {}) } })),
    });
    const lines = [line("P1", 0, 3), line("P2", 3, 10)];
    const plan = (film: FilmData) => {
      const { raw, frame } = stageOf(film);
      return planShots(lines, boxesOver(raw, 0, 300), { from: 0, to: 10 }, [], {}, cutBy(raw, frame)).map((s) => [s.kind, s.people.join("+"), s.why]);
    };
    // A second at the edge: a stray, not a cut (the stretch's one box alone would have called it one).
    expect(plan(steps(1))).toEqual([["single", "P1", "turn"], ["single", "P2", "turn"]]);
    expect(plan(steps(5))).toEqual([["single", "P1", "turn"], ["two-shot", "P1+P2", "edge"]]);
    // Over the shot's own frames: the second he stands there is cut, his whole answer isn't.
    const { raw, frame } = stageOf(steps(1));
    expect(cutBy(raw, frame)("P2", 3, 4)).toBe(true);
    expect(cutBy(raw, frame)("P2", 3, 10)).toBe(false);
    expect(cutBy(raw, frame)("P1", 0, 10)).toBe(false);
  });
});

describe("who the picture sees speaking (442)", () => {
  const seen = (who: string, start: number, end: number, lead = 0.8, seenShare = 1): Speaking => ({ start, end, who, lead, seen: seenShare });

  it("links each voice to the person seen speaking most in its lines, with that person's share of it", () => {
    const voice = [
      { start: 0, end: 10, label: "S1" },
      { start: 12, end: 20, label: "S1" },
      { start: 10, end: 12, label: "S4" },
      { start: 30, end: 30.3, label: "S5" },
    ];
    const speaking = [seen("P2", 0, 9), seen("P1", 4, 5), seen("P2", 13, 20), seen("P1", 10, 12)];
    expect(speakingLinks(voice, speaking)).toEqual({ S1: { person: "P2", confidence: 0.94 }, S4: { person: "P1", confidence: 1 } });
  });

  it("gives a line the picture is sure someone else says to them, and a sure comment inside another's line a line of its own", () => {
    const lines: Line[] = [
      { start: 0, end: 10, who: "P2" },
      { start: 12, end: 14, who: "P2" },
    ];
    expect(sureLines(lines, [seen("P1", 4, 5.5), seen("P1", 12, 14)])).toEqual([
      { start: 0, end: 10, who: "P2" },
      { start: 4, end: 5.5, who: "P1" },
      { start: 12, end: 14, who: "P1" },
    ]);
    // A sure stretch mostly inside their own line is them going on, not a comment.
    expect(sureLines([{ start: 0, end: 10, who: "P2" }, { start: 10, end: 12, who: "P1" }], [seen("P1", 9, 12)])).toEqual([
      { start: 0, end: 10, who: "P2" },
      { start: 10, end: 12, who: "P1" },
    ]);
    // ...and so is one starting right where their own line was.
    expect(sureLines([{ start: 0, end: 2, who: "P1" }, { start: 2, end: 10, who: "P2" }], [seen("P1", 1.8, 5)])).toEqual([
      { start: 0, end: 2, who: "P1" },
      { start: 2, end: 10, who: "P2" },
    ]);
    // Not sure: a small lead, a face not found, or too short a stretch.
    expect(sureLines(lines, [seen("P1", 4, 5.5, 0.3), seen("P1", 6, 7.5, 0.8, 0.2), seen("P1", 8, 8.3)])).toEqual(lines);
  });
});

describe("who said each word (443)", () => {
  it("makes a line of a person's words, from 0.2 s before the first through the last, so a partner's short comment is a line of its own", () => {
    const w = (start: number, end: number, who: string) => ({ start, end, who });
    const words = [w(0, 0.4, "P2"), w(0.5, 1, "P2"), w(1.2, 2, "P2"), w(2.1, 2.5, "P1"), w(2.6, 3, "P1"), w(3.1, 5, "P2"), w(5.6, 6, "P2")];
    // The one who talks less keeps their lead and their last word; the one who talks more gives way either side.
    expect(whoSaidLines(words)).toEqual([
      { start: 0, end: 1.9, who: "P2", first: 0 },
      { start: 1.9, end: 3, who: "P1", first: 2.1 },
      { start: 3, end: 5, who: "P2", first: 3.1 },
      { start: 5.4, end: 6, who: "P2", first: 5.6 },
    ]);
  });

  it("shows the partner from before their first word through their last, in a long turn of the other's", () => {
    const boxes = new Map([
      ["P1", { x: 0.2, y: 0.3, w: 0.2, h: 0.6 }],
      ["P2", { x: 0.6, y: 0.3, w: 0.2, h: 0.6 }],
    ]);
    const w = (start: number, end: number, who: string) => ({ start, end, who });
    const words = [w(0, 9.8, "P2"), w(10, 11, "P1"), w(11.2, 20, "P2")];
    const shots = planShots(whoSaidLines(words), boxes, { from: 0, to: 20 });
    const on = shots.find((s) => s.start <= 9.8 + 1e-9 && s.end >= 11 - 1e-9);
    expect(on?.people).toContain("P1");
  });

  it("whips to whoever says a short sentence and back, each pan landing 0.05 s before its line's first word, never after (445)", () => {
    const w = (start: number, end: number, who: string) => ({ start, end, who });
    // The talker goes on 2.2 s after a 0.7 s line (room for the whole 0.35 s pan), and again 0.2 s after it (the pan squeezed to 0.2 s, so P1 finishes: last word 4.9, pan starts 4.85, lands 5.05).
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const boxes = new Map([...Object.entries(APART)].map(([n, [x, y, bw, bh]]) => [n, { x: x / 1000, y: y / 1000, w: bw / 1000, h: bh / 1000 }] as const));
    for (const [back, keys] of [
      [7.1, [[0, 0, "P2"], [3.8, 0.35, "P1"], [6.2, 0.35, "P2"]]],
      [5.1, [[0, 0, "P2"], [3.8, 0.35, "P1"], [4.85, 0.2, "P2"]]],
    ] as const) {
      const lines = whoSaidLines([w(0, 3.5, "P2"), w(4.2, 4.9, "P1"), w(back, 10, "P2")]);
      const shots = planShots(lines, boxes, { from: 0, to: 10 });
      expect(shots.map((s) => [s.kind, s.people.join("+")])).toEqual([["single", "P2"], ["single", "P1"], ["single", "P2"]]);
      const moves = plain(followKeys(picture("", APART), { from: 0, to: 10 }, [1], MEDIUM, { lines, shots }));
      expect(moves.map((k) => [k.at, k.blend, k.who])).toEqual(keys);
      // Each pan lands (at + blend) before the first word of the line it pans to: 0.05 s before, where the shot starts on that line.
      expect(r2(moves[1]!.at + moves[1]!.blend!)).toBe(4.15);
      expect(r2(moves[2]!.at + moves[2]!.blend!)).toBeLessThanOrEqual(r2(back - 0.05));
    }
  });
});

describe("who the camera follows", () => {
  it("frames each speaker at medium when turns are far apart, panning from one to the other to land just before they speak (444)", () => {
    // A shot starts 0.2 s before its first word (who-said's lead): the 0.35 s pan starts 0.2 s before the shot and lands 0.05 s before the word.
    expect(plain(followKeys(picture("0:P1+4:P2+8:P1", APART), { from: 0, to: 10 }, [1], MEDIUM))).toEqual([
      { at: 0, who: "P1", size: "medium", why: "turn", blend: 0 },
      { at: 3.95, who: "P2", size: "medium", why: "turn", blend: 0.2 },
      { at: 7.95, who: "P1", size: "medium", why: "turn", blend: 0.2 },
    ]);
    // The speaker before ends at 4 and the new shot's first word is at 4.2: the gap less 0.05 is 0.15 s, under the 0.35 s pan, so the pan is 0.2 s (never quicker) and starts 0.15 s later than before.
    // Asked for 0.6 s it is squeezed the same; `cut: "far"` cuts between framings that don't overlap, at the shot's start (441).
    expect(plain(followKeys(picture("0:P1+4:P2+8:P1", APART), { from: 0, to: 10 }, [1], { ...MEDIUM, pan: 0.6 })).map((k) => [k.at, k.blend])).toEqual([[0, 0], [3.95, 0.2], [7.95, 0.2]]);
    expect(plain(followKeys(picture("0:P1+4:P2+8:P1", APART), { from: 0, to: 10 }, [1], { ...MEDIUM, cut: "far" })).map((k) => [k.at, k.blend])).toEqual([[0, 0], [4, 0], [8, 0]]);
    // A line whose words say where its first word is: the pan lands 0.05 s before it, wherever its line starts (one that gave way starts on it).
    const lines: Line[] = [
      { start: 0, end: 4, who: "P1", first: 0 },
      { start: 4, end: 8, who: "P2", first: 4 },
      { start: 8, end: 10, who: "P1", first: 8.2 },
    ];
    expect(plain(followKeys(picture("", APART), { from: 0, to: 10 }, [1], MEDIUM, { lines })).map((k) => [k.at, k.blend])).toEqual([[0, 0], [3.75, 0.2], [7.95, 0.2]]);
  });

  it("squeezes a whip into a short gap so the speaker before isn't left mid-word, never quicker than 0.2 s", () => {
    const keysFor = (second: Line) => plain(followKeys(picture("", APART), { from: 0, to: 10 }, [1], MEDIUM, { lines: [{ start: 0, end: 4, who: "P1", first: 0 }, second] })).map((k) => [k.at, k.blend, k.who]);
    // P1's last word ends at 4 and P2's first is at 4.25: the 0.25 s gap less the 0.05 s landing leaves 0.2 s, so the pan is 0.2 s, starts at 4 and lands at 4.2, 0.05 s before the word.
    expect(keysFor({ start: 4.05, end: 8, who: "P2", first: 4.25 })).toEqual([[0, 0, "P1"], [4, 0.2, "P2"]]);
    // A gap of 1 s has room for the whole 0.35 s pan: unchanged, starting at 4.6 and landing at 4.95, 0.05 s before the word at 5.
    expect(keysFor({ start: 4.8, end: 9, who: "P2", first: 5 })).toEqual([[0, 0, "P1"], [4.6, 0.35, "P2"]]);
  });

  it("frames a quick exchange together, then pans to the next speaker, who was in it, and on to the other (444)", () => {
    expect(plain(followKeys(picture("0:P1+1:P2+2:P1+3:P2+7:P1", NEAR), { from: 0, to: 10 }, [1], MEDIUM))).toEqual([
      { at: 0, who: "P1+P2", size: "medium", why: "exchange", blend: 0 },
      { at: 4.3, who: "P2", size: "medium", why: "turn", blend: 0.35 },
      { at: 6.95, who: "P1", size: "medium", why: "turn", blend: 0.2 },
    ]);
    // With `cut: "far"`, the move to someone who was in the framing still pans; one talker to the other cuts.
    expect(plain(followKeys(picture("0:P1+1:P2+2:P1+3:P2+7:P1", NEAR), { from: 0, to: 10 }, [1], { ...MEDIUM, cut: "far" })).map((k) => [k.at, k.blend])).toEqual([[0, 0], [4.3, 0.35], [7, 0]]);
  });

  it("follows a stored plan's shots as they are", () => {
    const shots: Shot[] = [
      { start: 0, end: 3, kind: "single", people: ["P2"], why: "turn" },
      { start: 3, end: 10, kind: "two-shot", people: ["P1", "P2"], why: "owner" },
    ];
    expect(plain(followKeys(picture("0:P1", APART), { from: 0, to: 10 }, [1], MEDIUM, { shots }))).toEqual([
      { at: 0, who: "P2", size: "medium", why: "turn", blend: 0 },
      { at: 2.8, who: "P1+P2", size: "medium", why: "owner", blend: 0.35 },
    ]);
  });

  it("frames the talker alone, leaning toward a neighbour close by so a slice of them shows at the edge, the talker never cut (440)", () => {
    const view = (b: Box) => fit(b, padOfFill(SHOT_SIZES.close), TALL);
    // P1 0.3–0.4 across, P2 0.43–0.53: the view keeps P1 whole and shows a slice of P2 at its right edge.
    const [k] = followKeys(picture("0:P1", CLOSEBY), { from: 0, to: 10 }, [TALL], { zoom: 3, push: 0 });
    expect([k!.who, k!.why]).toEqual(["P1", "turn"]);
    const v = view(k!.box);
    expect(v.x).toBeLessThanOrEqual(0.3);
    expect(v.x + v.w).toBeGreaterThanOrEqual(0.43 + 0.3 * 0.1 - 1e-3);
    expect(v.x + v.w).toBeLessThan(0.53);
    // Hung from the top of the waist-up part (0.3 down), its pad of headroom over it, and 4 % of the view's height above that; the room is below.
    expect(v.y).toBeCloseTo(0.3 - padOfFill(SHOT_SIZES.close) * 0.21 - 0.07 * v.h, 2);
    // Over a hold, the push keeps the talker whole across.
    for (const p of followKeys(picture("0:P1", CLOSEBY), { from: 0, to: 10 }, [TALL], { zoom: 3 })) expect(view(p.box).x <= 0.3 + 1e-3 && view(p.box).x + view(p.box).w >= 0.4 - 1e-3).toBe(true);
    // Far from anyone, it is centred on the talker.
    const [a] = followKeys(picture("0:P1", APART), { from: 0, to: 10 }, [TALL], { zoom: 3, push: 0 });
    expect(view(a!.box).x + view(a!.box).w / 2).toBeCloseTo(0.2, 2);
  });

  it("frames the one talking from the waist up unless said, at head and shoulders when said (425, 433)", () => {
    expect(plain(followKeys(picture("0:P1+5:P2", SHOULDERS), { from: 0, to: 10 }, [TALL], { size: "head", ...CAP })).map((k) => [k.at, k.who, k.size])).toEqual([
      [0, "P1", "head"],
      [4.95, "P2", "head"],
    ]);
    expect(plain(followKeys(picture("0:P1+5:P2", APART), { from: 0, to: 10 }, [TALL])).map((k) => [k.at, k.who, k.size])).toEqual([
      [0, "P1", "chest"],
      [4.95, "P2", "chest"],
    ]);
  });

  it("starts with whoever talks at the stretch's start and keeps to the stretch", () => {
    expect(plain(followKeys(picture("0:P1+4:P2+8:P1", APART), { from: 2, to: 7 }, [1], MEDIUM)).map((k) => [k.at, k.who])).toEqual([
      [2, "P1"],
      [3.95, "P2"],
    ]);
    // P1 has a second left at the stretch's start: it opens on P2, with no move a moment in.
    expect(plain(followKeys(picture("0:P1+4:P2+8:P1", APART), { from: 3, to: 7 }, [1], MEDIUM)).map((k) => [k.at, k.who])).toEqual([[3, "P2"]]);
    expect(plain(followKeys(picture("", APART), { from: 0, to: 10 }, [1]))).toEqual([]);
  });

  it("frames each person's one box over their shot, still where they stand most then, and never closer than the zoom cap (433, 441)", () => {
    // P1 sways 100 px to the right on one frame in ten, and walks 100 px to the right at 5 s, after their shot: their box is where they stand most in it.
    const film = picture("0:P1+5:P2", APART);
    film.rows = film.rows.map((r) => (r.frame >= 150 ? { ...r, regions: { ...APART, P1: [250, 300, 100, 300] as Px } } : r.frame % 10 === 0 ? { ...r, regions: { ...APART, P1: [250, 300, 100, 300] as Px } } : r));
    const keys = followKeys(film, { from: 0, to: 10 }, [1], { ...MEDIUM, zoom: 10 });
    expect(keys.filter((k) => k.why !== "push").map((k) => k.box)).toEqual([
      { x: 0.15, y: 0.3, w: 0.2, h: 0.3 },
      { x: 0.75, y: 0.3, w: 0.1, h: 0.3 },
    ]);
    // Capped at 1.8×: the view round P2's box is at least 1/1.8 of the picture.
    const capBox = followKeys(picture("0:P1+5:P2", APART), { from: 0, to: 10 }, [1], MEDIUM)[1]!.box;
    expect(capBox.w).toBeGreaterThan(0.1);
    expect(capped({ x: 0.4, y: 0.4, w: 0.1, h: 0.1 }, 0, [1], 2)).toEqual({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 });
    expect(capped({ x: 0, y: 0, w: 0.9, h: 0.9 }, 0, [1], 2)).toEqual({ x: 0, y: 0, w: 0.9, h: 0.9 });
    expect([...boxesOf(new Map([["A", [null, null, null, null, null, { x: 0, y: 0, w: 1, h: 1 }]]]), 0, 6).keys()]).toEqual([]);
  });

  it("keeps a voice to its person when the people track loses them and finds them again under a new name (434)", () => {
    // P1 stands left for the first 10 s; the track loses them, and from 12 s finds them on the right as P3, beside P2.
    const film: FilmData = {
      fps: 30,
      width: 1000,
      height: 1000,
      parameters: {},
      rows: Array.from({ length: 900 }, (_, frame) => ({ frame, regions: frame < 300 ? { P1: [150, 300, 100, 300] as Px } : frame >= 360 ? { P2: [450, 300, 100, 300] as Px, P3: [750, 300, 100, 300] as Px } : {} })),
    };
    const lines: Line[] = [
      { start: 0, end: 8, who: "P1" },
      { start: 14, end: 19, who: "P2" },
      { start: 20, end: 25, who: "P1" },
    ];
    const opts = { ...MEDIUM, push: 0 };
    expect(plain(followKeys(film, { from: 0, to: 30 }, [1], opts, { lines })).map((k) => [k.at, k.who])).toEqual([
      [0, "P1"],
      [13.8, "P2"],
      [19.8, "P3"],
    ]);
    // Someone another line names is someone else: the line stays P1's, framed where they stood over the stretch, as before.
    expect(plain(followKeys(film, { from: 0, to: 30 }, [1], opts, { lines: [...lines, { start: 26, end: 29, who: "P3" }] })).map((k) => [k.at, k.who])).toEqual([
      [0, "P1"],
      [13.8, "P2"],
      [19.8, "P1"],
      [25.8, "P3"],
    ]);
  });

  it("opens on the whole picture where the stretch starts on lines nobody on stage says, then pans in to the first speaker (519)", () => {
    const lines: Line[] = [
      { start: 0, end: 1.2, who: "off", first: 0.18 },
      { start: 1.2, end: 10, who: "P1", first: 1.4 },
    ];
    const keys = followKeys(picture("", APART), { from: 0, to: 10 }, [TALL], MEDIUM, { lines });
    expect(plain(keys)).toEqual([
      { at: 0, who: "", size: "medium", why: "room", blend: 0 },
      { at: 1.15, who: "P1", size: "medium", why: "turn", blend: 0.2 },
    ]);
    // The whole picture, and no push on it: the next key is the pan in.
    expect(keys[0]!.box).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(keys[1]!.why).toBe("turn");
  });

  it("goes to the whole picture over an off-stage remark in the middle of a stretch, then pans back to the speaker (543)", () => {
    const lines: Line[] = [
      { start: 0, end: 6, who: "P1", first: 0.2 },
      { start: 8, end: 9.7, who: "off", first: 8.2 },
      { start: 10, end: 16, who: "P1", first: 10.2 },
    ];
    const keys = followKeys(picture("", APART), { from: 0, to: 16 }, [TALL], MEDIUM, { lines });
    expect(plain(keys).map((k) => [k.at, k.who, k.why])).toEqual([
      [0, "P1", "turn"],
      [7.8, "", "off"],
      [9.8, "P1", "turn"],
    ]);
    expect(keys.find((k) => k.why === "off")!.box).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it("never frames someone partly out of the picture alone, and holds for someone talking who isn't on stage (433)", () => {
    const EDGEWISE: Record<string, Px> = { P1: [0, 300, 150, 600], P2: [400, 300, 150, 600] };
    expect(plain(followKeys(picture("0:P2+4:P1+8:P2", EDGEWISE), { from: 0, to: 10 }, [1], { ...MEDIUM, push: 0 })).map((k) => [k.at, k.who, k.why])).toEqual([
      [0, "P2", "turn"],
      [3.8, "P1+P2", "edge"],
      [7.95, "P2", "turn"],
    ]);
    // P3 talks but the people track never shows them there: the camera stays.
    expect(plain(followKeys(picture("0:P1+4:P3+8:P2", APART), { from: 0, to: 10 }, [1], MEDIUM)).map((k) => [k.at, k.who])).toEqual([
      [0, "P1"],
      [7.95, "P2"],
    ]);
  });

  it("pushes in slowly over each hold, never past the zoom cap, and leans a two-shot gently toward who talks (440)", () => {
    const view = (b: Box, ratio = TALL) => fit(b, padOfFill(SHOT_SIZES.close), ratio);
    const zoomOf = (b: Box, ratio = TALL) => rest(ratio).w / view(b, ratio).w;
    /** Inside, but for the crop rounded to thousandths. */
    const inside = (a: Box, b: Box) => a.x >= b.x - 3e-3 && a.y >= b.y - 3e-3 && a.x + a.w <= b.x + b.w + 3e-3 && a.y + a.h <= b.y + b.h + 3e-3;
    // P1 talks 10 s: the framing at 0 (unchanged, the opening), then a push from its move's end, eased to the stretch's end.
    const one = followKeys(picture("0:P1", APART), { from: 0, to: 10 }, [TALL], CAP);
    expect(one.map((k) => [k.at, k.why])).toEqual([[0, "turn"], [0.6, "push"]]);
    const [framing, pushed] = [one[0]!.box, one[1]!.box];
    // A hold of 8 s or more pushes the view in 20 % (rounded out to thousandths), inside the framing's view, at the cap at most.
    expect(zoomOf(pushed) / zoomOf(framing)).toBeGreaterThan(1.19);
    expect(zoomOf(pushed) / zoomOf(framing)).toBeLessThanOrEqual(1.2 + 1e-9);
    expect(inside(view(pushed), view(framing))).toBe(true);
    // The push keeps the framing's top, its headroom: it takes the room below, waist up to chest up.
    expect(view(pushed).y).toBeCloseTo(view(framing).y, 2);
    expect(zoomOf(pushed)).toBeLessThanOrEqual(1.8 + 1e-9);
    // A short hold pushes less (no faster), and a hold too short after its move, or push 0, doesn't push.
    const short = followKeys(picture("0:P1+5:P2", APART), { from: 0, to: 10 }, [TALL], CAP);
    // The next shot's push starts after its pan lands (444): the 0.2 s pan starts at 4.95, the push 0.6 s on.
    expect(short.filter((k) => k.why === "push").map((k) => k.at)).toEqual([0.6, 5.55]);
    expect(zoomOf(short[1]!.box) / zoomOf(short[0]!.box)).toBeGreaterThan(1.09);
    expect(zoomOf(short[1]!.box) / zoomOf(short[0]!.box)).toBeLessThanOrEqual(1 + (0.2 * 4.4) / 8 + 1e-9);
    expect(followKeys(picture("0:P1+5:P2", APART), { from: 0, to: 7 }, [TALL], CAP).map((k) => k.why)).toEqual(["turn", "push", "turn"]);
    expect(followKeys(picture("0:P1", APART), { from: 0, to: 10 }, [TALL], { push: 0 }).map((k) => k.why)).toEqual(["turn"]);
    // A wide framing a tall format shows whole height (zoom 1 there) still pushes in there.
    const WIDE: Record<string, Px> = { P1: [250, 300, 150, 600], P2: [600, 300, 150, 600] };
    const wide = followKeys(picture("0:P1+1:P2+2:P1+3:P2+4:P1+5:P2+6:P1+7:P2+8:P1+9:P2", WIDE), { from: 0, to: 10 }, [TALL], CAP);
    expect(zoomOf(wide[0]!.box)).toBeCloseTo(1, 3);
    expect(zoomOf(wide.at(-1)!.box)).toBeGreaterThan(1.19);
    // A two-shot (turns all under `hold` traded back to back): a push key per turn, drifting toward the one talking, the view shrinking all along.
    const two = followKeys(picture("0:P1+4:P2+7:P1", CLOSEBY), { from: 0, to: 10 }, [TALL], { hold: 10, ...CAP });
    expect(two.map((k) => [k.at, k.who, k.why])).toEqual([[0, "P1+P2", "exchange"], [0.6, "P1+P2", "push"], [4, "P1+P2", "push"], [7, "P1+P2", "push"]]);
    const mid = (b: Box) => view(b).x + view(b).w / 2;
    const [base, toP1, toP2, back] = two.map((k) => k.box) as [Box, Box, Box, Box];
    expect(mid(toP1)).toBeLessThan(mid(base));
    expect(mid(toP2)).toBeGreaterThan(mid(toP1));
    expect(mid(back)).toBeLessThan(mid(toP2));
    for (const [a, b] of [[base, toP1], [toP1, toP2], [toP2, back]] as const) expect(zoomOf(b)).toBeGreaterThan(zoomOf(a));
    for (const b of [toP1, toP2, back]) expect(inside(view(b), view(base))).toBe(true);
    // The lean never cuts one of the two off: both stay across (0.3 to 0.53) in every view.
    for (const b of two.map((k) => k.box)) expect(view(b).x <= 0.3 + 1e-3 && view(b).x + view(b).w >= 0.53 - 1e-3).toBe(true);
    // No visible swing: the middle moves no faster than the push, a share of the view.
    expect(Math.abs(mid(toP2) - mid(toP1))).toBeLessThan(0.03);
  });

  it("frames two or more from the chest up, a little headroom on top, and caps the zoom by the source's resolution (440)", () => {
    // A quick exchange, uncapped: the top 62 % of their joined box (0.2 to 0.75 across, 0.3 down, 0.2 tall).
    const [two] = followKeys(picture("0:P1+1:P2+2:P1+3:P2+7:P1", NEAR), { from: 0, to: 10 }, [1], { zoom: 10, push: 0 });
    expect([two!.who, two!.why]).toEqual(["P1+P2", "exchange"]);
    expect(two!.box.h).toBeCloseTo(0.2 * 0.62, 3);
    expect(two!.box.w).toBeCloseTo(0.55, 3);
    // The square view is taller than the framing needs: it hangs from the framing's top, its pad plus 4 % of the view's height of headroom, the room below.
    const view = fit(two!.box, padOfFill(SHOT_SIZES.close), 1);
    expect(view.y).toBeLessThan(0.3);
    expect(0.3 - view.y).toBeGreaterThan(0.07 * view.h);
    expect(0.3 - view.y).toBeLessThan(0.07 * view.h + 0.02);
    // By resolution: a 1000 px picture in a square frame at most 1000/380 = 2.63x, in a tall one 562/380 = 1.48x, push included; or as `pixels` says.
    const zoomOf = (b: Box, ratio: number) => rest(ratio).w / fit(b, padOfFill(SHOT_SIZES.close), ratio).w;
    for (const [ratio, pixels] of [[1, undefined], [TALL, undefined], [1, 540]] as const) {
      const most = (rest(ratio).w * 1000) / (pixels ?? 380);
      const keys = followKeys(picture("0:P1", APART), { from: 0, to: 10 }, [ratio], pixels ? { pixels } : {});
      for (const k of keys) expect(zoomOf(k.box, ratio)).toBeLessThanOrEqual(most + 1e-6);
      expect(zoomOf(keys.at(-1)!.box, ratio)).toBeGreaterThan(most * 0.99);
    }
  });

  it("steps out one size at a time", () => {
    expect([wider("chest"), wider("head"), wider("close"), wider("medium"), wider("wide"), wider(0.7)]).toEqual(["close", "close", "medium", "wide", 0.245, "medium"]);
  });
});

let engine: Engine;
let store: string;
let media: string;

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media-follow");
  await mkdir(media, { recursive: true });
  for (const [file, seconds] of [["set.mp4", 2], ["long.mp4", 5]] as const) execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=320x180:rate=30:duration=${seconds}`, "-pix_fmt", "yuv420p", path.join(media, file)]);
});

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: [] }) });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const meta = (file: string) => path.join(store, "library", "devlog", ".meta", file);
const made: TrackHead["made"] = { capability: "people", module: "people.test", implementation: "test", version: "1", params: {}, inputs: [], hash: "h", madeAt: "2026-11-06T00:00:00.000Z" };

/** A 2 s 16:9 recording in a 16:9 composition with a 9:16 format, its people track saying who talks when (`cam`). */
async function twoPeople(cam?: string, file = "set.mp4"): Promise<void> {
  const seconds = file === "set.mp4" ? 2 : 5;
  expect((await call("POST", "/api/compositions", { name: "devlog", shots: [], width: 1280, height: 720 })).statusCode).toBe(201);
  expect((await call("POST", "/api/compositions/devlog/formats", { width: 360, height: 640 })).statusCode).toBe(201);
  expect((await engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=devlog&name=${file}`, payload: await readFile(path.join(media, file)), headers: { "content-type": "video/mp4" } })).statusCode).toBe(201);
  const film: TrackFilm = {
    fps: 30,
    width: 320,
    height: 180,
    parameters: { sampleFps: 5, frames: seconds * 30, ...(cam ? { cam } : {}) },
    rows: Array.from({ length: seconds * 5 }, (_, i) => i * 6).map((frame) => ({ frame, regions: { P1: [10, 5, 60, 160] as Px, P2: [220, 40, 60, 120] as Px } })),
  };
  await writeFile(meta(`${file}.regions.json`), JSON.stringify(film));
  const tracks: TrackIndex["tracks"] = [{ id: "regions", kind: "regions", recording: `devlog/${file}`, file: `${file}.regions.json`, labels: ["P1", "P2"], fps: 30, sampleFps: 5, made }];
  await writeFile(meta(`${file}.tracks.json`), JSON.stringify({ recording: `devlog/${file}`, seconds, tracks } satisfies TrackIndex));
  expect((await call("POST", "/api/compositions/devlog/recordings", { recording: `devlog/${file}` })).statusCode).toBe(201);
}
const cameraOf = (c: CompositionDetail) => c.shotsInOrder[0]!.camera;

describe("follow_speakers on a composition", () => {
  it("writes the scene's camera keys, as set_camera does, one change Undo takes back", async () => {
    await twoPeople("0:P1+1.2:P2");
    const res = await call("POST", "/api/compositions/devlog/follow-speakers", { turn: 0.5, least: 0.5, hold: 0, size: "medium", zoom: 1.8, push: 0 });
    expect(res.statusCode, res.body).toBe(200);
    const { composition, keys } = res.json() as { composition: CompositionDetail; keys: { slot: string; t: number; who: string; why: string }[] };
    // The key at the scene's start opens on its framing: nothing before it to blend from (433). Each frames a fixed part of the picture, the box where its person stands, and names whom it shows for the Camera lane (435); one talker to another is a whip pan (444).
    expect(cameraOf(composition).map(({ crop, ...k }) => [k, !!crop])).toEqual([
      [{ t: 0, do: "frame", shows: "P1", size: "medium", blend: 0, ease: "expo.inOut" }, true],
      [{ t: 1.15, do: "frame", shows: "P2", size: "medium", blend: 0.2, ease: "expo.inOut", blur: true }, true],
    ]);
    expect(keys.map((k) => [k.t, k.who, k.why])).toEqual([[0, "P1", "turn"], [1.15, "P2", "turn"]]);
    // Cuts when asked (441).
    const cut = await call("POST", "/api/compositions/devlog/follow-speakers", { turn: 0.5, least: 0.5, hold: 0, size: "medium", zoom: 1.8, push: 0, cut: "far" });
    expect(cameraOf((cut.json() as { composition: CompositionDetail }).composition).map((k) => [k.t, k.blend])).toEqual([[0, 0], [1.2, 0]]);
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(composition.history?.undo).toContain("camera follows who talks");
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(cameraOf((await call("GET", "/api/compositions/devlog")).json() as CompositionDetail)).toEqual([]);
  });

  it("opens wide where the recording's first words are someone's the people track doesn't show, then frames the first speaker on stage (519)", async () => {
    await twoPeople("0:P3+1.2:P2");
    const res = await call("POST", "/api/compositions/devlog/follow-speakers", { turn: 0.5, least: 0.5, hold: 0, size: "medium", zoom: 1.8, push: 0 });
    expect(res.statusCode, res.body).toBe(200);
    expect(cameraOf((res.json() as { composition: CompositionDetail }).composition).map(({ crop, ...k }) => [k, !!crop])).toEqual([
      [{ t: 0, do: "wide", blend: 0, ease: "expo.inOut" }, false],
      [{ t: 1.15, do: "frame", shows: "P2", size: "medium", blend: 0.2, ease: "expo.inOut", blur: true }, true],
    ]);
  });

  it("frames the one talking from the waist up unless said: close on the top of their box, as the key's crop (425, 433)", async () => {
    await twoPeople("0:P1+1.2:P2");
    const res = await call("POST", "/api/compositions/devlog/follow-speakers", { turn: 0.5, least: 0.5, hold: 0 });
    expect(res.statusCode, res.body).toBe(200);
    const keys = cameraOf((res.json() as { composition: CompositionDetail }).composition);
    // P1 stands at 10,5 60×160 of the 320×180 picture: the key frames the top of that box, centred on it.
    expect(keys.map((k) => [k.t, k.size])).toEqual([[0, "close"], [1.15, "close"]]);
    const p1 = keys[0]!.crop!;
    expect(p1.x + p1.w / 2).toBeCloseTo((10 + 30) / 320, 2);
    expect(p1.y).toBeLessThan((5 + 160 * CHEST.h * 0.5) / 180);
    const head = await call("POST", "/api/compositions/devlog/follow-speakers", { turn: 0.5, least: 0.5, hold: 0, size: "head", zoom: 10 });
    const headKeys = cameraOf((head.json() as { composition: CompositionDetail }).composition);
    // Head and shoulders, uncapped: the top half of the box, the middle 60 % across.
    const want = { x: (10 + 60 * HEAD.x) / 320, y: 5 / 180, w: (60 * HEAD.w) / 320, h: (160 * HEAD.h) / 180 };
    for (const side of ["x", "y", "w", "h"] as const) expect(headKeys[0]!.crop![side]).toBeCloseTo(want[side], 2);
  });

  it("frames a quick trade of lines under 3 s as one two-shot by default (441)", async () => {
    await twoPeople("0:P1+1.2:P2");
    const res = await call("POST", "/api/compositions/devlog/follow-speakers", {});
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { keys: { t: number; who: string; why: string }[] }).keys.map((k) => [k.t, k.who, k.why])).toEqual([[0, "P1+P2", "exchange"]]);
  });

  it("over a cut's range, keeps to it and puts back what was on where it ends", async () => {
    await twoPeople("0:P1+1.2:P2");
    const res = await call("POST", "/api/compositions/devlog/follow-speakers", { from: 0.5, to: 1.5, turn: 0.2, least: 0.2, hold: 0 });
    expect(res.statusCode, res.body).toBe(200);
    // The cut opens on its framing: the key at its start has no blend in (433).
    const answer = res.json() as { composition: CompositionDetail; keys: { t: number; who: string }[] };
    expect(cameraOf(answer.composition).map((k) => [k.t, k.do, k.blend])).toEqual([
      [0.5, "frame", 0],
      [1.15, "frame", 0.2],
      [1.5, "wide", 0.5],
    ]);
    expect(answer.keys.map((k) => [k.t, k.who])).toEqual([[0.5, "P1"], [1.15, "P2"]]);
  });

  it("eases each hold's slow push over until the next key, starting after the opening (440)", async () => {
    await twoPeople("0:P1", "long.mp4");
    const res = await call("POST", "/api/compositions/devlog/follow-speakers", { zoom: 1.8 });
    expect(res.statusCode, res.body).toBe(200);
    const keys = cameraOf((res.json() as { composition: CompositionDetail }).composition);
    // The opening framing, then its push from its move's end, eased over to the end: a slightly smaller crop.
    expect(keys.map((k) => [k.t, k.blend, k.ease])).toEqual([
      [0, 0, "expo.inOut"],
      [0.6, 4.4, "sine.inOut"],
    ]);
    // Every format's view of it is smaller: the 16:9 picture in the composition's own 16:9 and in its 9:16 format.
    const views = [1, 9 / 16 / (16 / 9)].map((ratio) => keys.map((k) => fit(k.crop!, padOfFill(SHOT_SIZES.close), ratio).w));
    for (const [framing, pushed] of views) expect(pushed!).toBeLessThan(framing!);
    expect(cameraOf((await call("POST", "/api/compositions/devlog/follow-speakers", { push: 0 })).json().composition as CompositionDetail)).toHaveLength(1);
  });

  it("a followed cut's edges moved follow it again over the new span, with the options it was followed with: no move to wide where the old end was (507), one Undo", async () => {
    await twoPeople("0:P1+1.2:P2");
    const added = await call("POST", "/api/compositions/devlog/cuts/ranges", { from: 0.5, to: 1.5 });
    expect(added.statusCode, added.body).toBeLessThan(300);
    const id = (added.json() as { range: { id: string } }).range.id;
    const never = await call("POST", "/api/compositions/devlog/cuts/ranges", { from: 0, to: 0.4 });
    const neverId = (never.json() as { range: { id: string } }).range.id;
    expect((await call("POST", "/api/compositions/devlog/follow-speakers", { from: 0.5, to: 1.5, turn: 0.2, least: 0.2, hold: 0 })).statusCode).toBe(200);
    const camera = async () => cameraOf((await call("GET", "/api/compositions/devlog")).json() as CompositionDetail).map((k) => [k.t, k.do]);
    expect(await camera()).toEqual([[0.5, "frame"], [1.15, "frame"], [1.5, "wide"]]);
    // Its end moved 0.4 s later: the wide that stood at the old end moves to the new one.
    const moved = await call("POST", `/api/compositions/devlog/cuts/ranges/${id}/edges`, { to: 1.9 });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(await camera()).toEqual([[0.5, "frame"], [1.15, "frame"], [1.9, "wide"]]);
    // One change: Undo puts the edges and the keys back together.
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(await camera()).toEqual([[0.5, "frame"], [1.15, "frame"], [1.5, "wide"]]);
    // A cut never followed is left alone.
    expect((await call("POST", `/api/compositions/devlog/cuts/ranges/${neverId}/edges`, { to: 0.45 })).statusCode).toBe(200);
    expect(await camera()).toEqual([[0.5, "frame"], [1.15, "frame"], [1.5, "wide"]]);
  });

  it("given its cut, leaves the shots and camera of what another cut the owner approved plays, and does the rest (785)", async () => {
    await twoPeople("0:P1+1.2:P2");
    const add = async (from: number, to: number) => ((await call("POST", "/api/compositions/devlog/cuts/ranges", { from, to })).json() as { range: { id: string } }).range.id;
    const [kept, later] = [await add(0.5, 1.5), await add(0, 2)];
    const opts = { turn: 0.2, least: 0.2, hold: 0 };
    expect((await call("POST", "/api/compositions/devlog/plan-shots", { from: 0.5, to: 1.5, id: kept, ...opts })).statusCode).toBe(200);
    expect((await call("POST", "/api/compositions/devlog/follow-speakers", { from: 0.5, to: 1.5, id: kept })).statusCode).toBe(200);
    expect((await engine.app.inject({ method: "PUT", url: `/api/compositions/devlog/cuts/ranges/${kept}/state`, payload: { state: "approved" } })).statusCode).toBe(200);
    const camera = async () => cameraOf((await call("GET", "/api/compositions/devlog")).json() as CompositionDetail);
    const shots = async () => ((await call("GET", "/api/library/recordings/devlog/set.mp4/tracks/shots")).json() as { segments: { start: number; end: number }[] }).segments;
    const inKept = <T extends { t: number }>(keys: T[]) => keys.filter((k) => k.t >= 0.5 && k.t < 1.5);
    const [cameraKept, shotsKept] = [inKept(await camera()), (await shots()).filter((x) => x.start >= 0.5 && x.end <= 1.5)];
    expect(cameraKept.length).toBeGreaterThan(0);
    expect(shotsKept.length).toBeGreaterThan(0);

    // The later clip plays all of it: other sizes and moves, on its own stretches only.
    expect((await call("POST", "/api/compositions/devlog/plan-shots", { from: 0, to: 2, id: later, ...opts })).statusCode).toBe(200);
    const res = await call("POST", "/api/compositions/devlog/follow-speakers", { from: 0, to: 2, id: later, size: "medium", zoom: 1.2 });
    expect(res.statusCode, res.body).toBe(200);
    expect(inKept(await camera())).toEqual(cameraKept);
    expect((await shots()).filter((x) => x.start >= 0.5 && x.end <= 1.5)).toEqual(shotsKept);
    const at = (await camera()).map((k) => k.t);
    expect(at.some((t) => t < 0.5)).toBe(true);
    expect(at.some((t) => t >= 1.5)).toBe(true);
    expect(new Set(at).size).toBe(at.length);

    // A clip wholly inside the kept one changes nothing, and isn't refused.
    const inside = await add(0.7, 1.3);
    const whole = await camera();
    const none = await call("POST", "/api/compositions/devlog/follow-speakers", { from: 0.7, to: 1.3, id: inside, size: "medium" });
    expect(none.statusCode, none.body).toBe(200);
    expect(none.json()).toMatchObject({ keys: [] });
    expect(await camera()).toEqual(whole);
  });

  it("plans the shots as the recording's shots track, which follow_speakers then follows (441)", async () => {
    await twoPeople("0:P1+1.2:P2");
    const res = await call("POST", "/api/compositions/devlog/plan-shots", { turn: 0.5, least: 0.5, hold: 0 });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { shots: Shot[] }).shots.map((s) => [s.start, s.end, s.kind, s.people, s.why])).toEqual([
      [0, 1.2, "single", ["P1"], "turn"],
      [1.2, 2, "single", ["P2"], "turn"],
    ]);
    const track = (await call("GET", "/api/library/recordings/devlog/set.mp4/tracks/shots")).json() as { kind: string; segments: { label: string; start: number; end: number; tags?: string[]; title?: string }[] };
    expect(track.segments.map((s) => [s.label, s.start, s.end, s.tags, s.title])).toEqual([
      ["single", 0, 1.2, ["P1"], "turn"],
      ["single", 1.2, 2, ["P2"], "turn"],
    ]);
    // Left to itself, follow_speakers would frame the quick trade as one two-shot; it follows the plan.
    const follow = await call("POST", "/api/compositions/devlog/follow-speakers", {});
    expect((follow.json() as { keys: { t: number; who: string }[] }).keys.map((k) => [k.t, k.who])).toEqual([[0, "P1"], [1.15, "P2"]]);
    // The owner edits the plan like any track: the second shot shows both.
    const edit = await engine.app.inject({ method: "PATCH", url: "/api/library/recordings/devlog/set.mp4/tracks/edits", payload: { segments: { shots: { "shots-1200": { tags: ["P1", "P2"] } } } } });
    expect(edit.statusCode, edit.body).toBe(200);
    const edited = await call("POST", "/api/compositions/devlog/follow-speakers", {});
    expect((edited.json() as { keys: { t: number; who: string; why: string }[] }).keys.filter((k) => k.why !== "push").map((k) => [k.t, k.who])).toEqual([[0, "P1"], [1, "P1+P2"]]);
  });

  it("links the voice's speakers by who the picture sees speaking, without links, and keeps the links on the plan (442)", async () => {
    await twoPeople();
    const segments = (file: string, made: TrackHead["made"], segs: object[], labels: string[], id: string) => ({ file, segs, head: { id, kind: "segments", recording: "devlog/set.mp4", file, labels, made } as TrackHead });
    const speakers = segments("set.mp4.speakers.json", { ...made, capability: "speakers", module: "speakers.test" }, [
      { id: "speakers-1", label: "S1", start: 0, end: 2 },
    ], ["S1"], "speakers");
    const speaking = segments("set.mp4.speaking.json", { ...made, capability: "speaking", module: "speaking.test" }, [
      { id: "speaking-1", label: "P2", start: 0, end: 1.2, attrs: { score: 0.5, lead: 0.4, seen: 1 } },
      { id: "speaking-2", label: "P1", start: 1.2, end: 2, attrs: { score: 0.9, lead: 0.9, seen: 1 } },
    ], ["P1", "P2"], "speaking");
    const index = JSON.parse(await readFile(meta("set.mp4.tracks.json"), "utf8")) as TrackIndex;
    for (const t of [speakers, speaking]) {
      await writeFile(meta(t.file), JSON.stringify(t.segs));
      index.tracks.push(t.head);
    }
    await writeFile(meta("set.mp4.tracks.json"), JSON.stringify(index));
    const res = await call("POST", "/api/compositions/devlog/plan-shots", { turn: 0.5, least: 0.5, hold: 0 });
    expect(res.statusCode, res.body).toBe(200);
    // S1 is P2 (seen 1.2 s of its 2 s against P1's 0.8), and P1's sure stretch inside S1's line is P1's own line.
    expect((res.json() as { shots: Shot[] }).shots.map((s) => [s.start, s.end, s.people.join("+")])).toEqual([
      [0, 1.2, "P2"],
      [1.2, 2, "P1+P2"],
    ]);
    const index2 = JSON.parse(await readFile(meta("set.mp4.tracks.json"), "utf8")) as TrackIndex;
    expect(index2.tracks.find((t) => t.id === "shots")?.made.params).toMatchObject({ auto: { S1: { person: "P2", confidence: 0.6 } } });
  });

  it("is refused, changing nothing, where nobody can be followed", async () => {
    await twoPeople();
    const res = await call("POST", "/api/compositions/devlog/follow-speakers", {});
    expect(res.statusCode).toBe(409);
    expect(res.body).toContain("Nobody to follow");
    expect((await call("POST", "/api/compositions/devlog/plan-shots", {})).statusCode).toBe(409);
  });
});
