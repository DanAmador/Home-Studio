import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataRow, DescribeResponse, EventRule, RecipeSpec } from "@homestudio/contract";
import type { AudioClip, AudioTrack, Comment, CompositionDetail, MentionsAnswer, NarrationBrief, Script, ScriptMoment, ShotBrief } from "@homestudio/contract/api";
import { briefOf } from "../src/brief";
import { resolveConfig } from "../src/config";
import type { CompositionFolders } from "../src/compositions/record";
import type { BeatAnalysis } from "../src/compositions/beats";
import { footageMomentsOf, footageOf, Moments, musicMoments, recipeMomentsOf, type ScriptScene, scriptOf } from "../src/compositions/script";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * The Script (T3.1): a composition's moments in its own seconds. A scene's shot brief (actions, beats,
 * marks) placed through its head and speed and kept only inside the scene; the narration's sentences; the
 * open comments. Ids stay the same across a refilm.
 */

/** A shot of 10 s at 30 fps: a click at 2 s, a beat at 4 s, another click at 6 s and a mark on the first click, half a second either side. */
const shotManifest = (over: { frames?: number; at?: [number, number, number]; words?: string } = {}) =>
  manifest({
    frames: over.frames ?? 300,
    actions: [
      { frame: over.at?.[0] ?? 60, do: "click", who: "testid:detailsBtn", words: over.words ?? "Click the Details button" },
      { frame: over.at?.[2] ?? 180, do: "click", who: "testid:detailsBtn", words: "Click the Details button again" },
    ],
    beats: [{ name: "graph appears", frame: over.at?.[1] ?? 120 }],
  });
const markOnFirst = { id: "m1", kind: "zoom", pin: { type: "event", event: "action:click:testid:detailsBtn#1", before: 15, after: 15 }, text: "Punch in", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom" } as const;

const brief = (m = shotManifest()): ShotBrief => briefOf({ producer: "t", shot: "tour", manifest: m, rows: [], marks: [markOnFirst as never] });

const scene = (over: Partial<ScriptScene> = {}): ScriptScene => ({ slot: "tour", start: 0, seconds: 10, head: 0, rate: 1, shot: "tour", moments: footageMomentsOf(brief()), ...over });
const silent: NarrationBrief = { composition: "c", voices: [] };
const script = (scenes: ScriptScene[], narration = silent, comments: Comment[] = [], more: { tracks?: AudioTrack[]; music?: ScriptMoment[] } = {}) => scriptOf({ composition: "c", seconds: 30, scenes, narration, comments, ...more });
const at = (s: Script, id: string) => s.moments.find((m) => m.id === id)?.at;

describe("a scene's moments", () => {
  it("are its shot's actions, beats and marks, in the producer's words, sorted by when they happen", () => {
    const s = script([scene()]);
    expect(s.moments.map((m) => [m.kind, m.text, m.at])).toEqual([
      ["mark", "Punch in", 1.5],
      ["action", "Click the Details button", 2],
      ["beat", "graph appears", 4],
      ["action", "Click the Details button again", 6],
    ]);
    const mark = s.moments.find((m) => m.kind === "mark")!;
    expect(mark).toMatchObject({ at: 1.5, end: 2.5, slot: "tour", ref: { shot: "tour", clipSecond: 1.5 } });
    expect(s.moments[1]!.id).toBe("tour/action:click:testid:detailsBtn#1");
  });

  it("are placed through the scene's start, head and speed: start + (second − head) / rate", () => {
    // Starts at 20 s, from 1 s into its footage, twice as fast: footage 4 s plays at 20 + 3 / 2.
    const s = script([scene({ start: 20, head: 1, rate: 2, seconds: 4.5 })]);
    expect(at(s, "tour/beat:graph appears#1")).toBe(21.5);
    expect(at(s, "tour/action:click:testid:detailsBtn#1")).toBe(20.5);
    expect(at(s, "tour/action:click:testid:detailsBtn#2")).toBe(22.5);
    expect(s.moments.find((m) => m.kind === "beat")!.ref.clipSecond).toBe(4);
  });

  it("leave out what a trimmed head or tail has pushed outside the scene", () => {
    // From 3 s of its footage, 2 s long: only the beat at 4 s plays.
    const s = script([scene({ head: 3, seconds: 2 })]);
    expect(s.moments.map((m) => m.id)).toEqual(["tour/beat:graph appears#1"]);
    expect(at(s, "tour/beat:graph appears#1")).toBe(1);
  });

  it("leave out a moment a cut took out, and keep the rest in the halves either side", () => {
    // The shot split at 3 s and 5 s of footage cut out: 0–3 s plays, then 5–10 s from 3 s.
    const s = script([scene({ seconds: 3 }), scene({ slot: "tour-2", start: 3, head: 5, seconds: 5 })]);
    expect(s.moments.map((m) => m.id)).not.toContain("tour/beat:graph appears#1");
    expect(s.moments.map((m) => m.id)).not.toContain("tour-2/beat:graph appears#1");
    expect(at(s, "tour/action:click:testid:detailsBtn#1")).toBe(2);
    expect(at(s, "tour-2/action:click:testid:detailsBtn#2")).toBe(4);
    expect(s.moments.find((m) => m.id === "tour-2/action:click:testid:detailsBtn#2")!.slot).toBe("tour-2");
  });

  it("keep a span the scene's trimmed head cuts into, from the scene's start", () => {
    // The mark runs 1.5–2.5 s of the footage; the scene plays from 2 s, so it shows from the scene's start to 0.5 s.
    const s = script([scene({ head: 2, seconds: 8 })]);
    expect(s.moments.find((m) => m.kind === "mark")).toMatchObject({ at: 0, end: 0.5 });
  });

  it("leave out a moment on the very edge a cut took, and keep the one the second half starts on", () => {
    // The beat at 4 s: a cut of 4–6 s ends the first half there (the beat went with it); a cut of 2–4 s starts the second half on it.
    const at4 = script([scene({ seconds: 4 }), scene({ slot: "tour-2", start: 4, head: 6, seconds: 4 })]);
    expect(at4.moments.map((m) => m.id).filter((id) => id.includes("beat"))).toEqual([]);
    const from4 = script([scene({ seconds: 2 }), scene({ slot: "tour-2", start: 2, head: 4, seconds: 6 })]);
    expect(from4.moments.filter((m) => m.kind === "beat").map((m) => [m.id, m.at])).toEqual([["tour-2/beat:graph appears#1", 2]]);
  });

  it("from a composition played as a scene, are shifted by where it plays", () => {
    const inner = script([scene()]);
    const s = script([scene({ slot: "intro", seconds: 5, moments: [] }), { slot: "inner", start: 5, seconds: 10, head: 0, rate: 1, shot: null, moments: [], nested: inner }]);
    expect(at(s, "inner/tour/beat:graph appears#1")).toBe(9);
    expect(s.moments.find((m) => m.id === "inner/tour/beat:graph appears#1")!.slot).toBe("inner");
  });
});

describe("ids", () => {
  it("stay the same across a refilm whose timing and words moved", () => {
    const before = footageMomentsOf(brief()).map((m) => m.id);
    const after = footageMomentsOf(brief(shotManifest({ frames: 330, at: [75, 140, 200], words: "Click Details" }))).map((m) => m.id);
    expect(after).toEqual(before);
    expect(before).toEqual(["action:click:testid:detailsBtn#1", "action:click:testid:detailsBtn#2", "beat:graph appears#1", "mark:m1"]);
  });
});

/** A game's recipe as a game declares it: its data track's event rules, and timed settings. */
const rules: EventRule[] = [
  { kind: "hit", label: "hit", columns: "*Damage", when: "rises", by: 0.5, detail: "+{by} damage" },
  { kind: "exit", label: "leaves", columns: "regions", when: "leaves", gap: 5, detail: "leaves the picture" },
  { kind: "push", label: "presses", columns: "*Right", when: "on", detail: "pressed {rest}" },
  { kind: "jump", label: "jumps", columns: "*Jump", when: "on", detail: "presses jump" },
  { kind: "landing", label: "lands", columns: "*Grounded", when: "on", gap: 4, detail: "touches down", minor: true },
  { kind: "camera", label: "camera", columns: "camera", when: "says", key: "camera_key" },
];
const brawl: RecipeSpec = {
  name: "range",
  about: "A brawl.",
  aliases: ["shooting-range"],
  needs: {} as RecipeSpec["needs"],
  events: rules,
  parameters: [
    { name: "seconds", type: { kind: "number" } },
    { name: "bruteRight", type: { kind: "times" } },
    { name: "bomberJump", type: { kind: "times" } },
    { name: "bruteThrow", type: { kind: "times" } },
    { name: "faceOff", type: { kind: "number" }, role: "moment", short: "Face off" },
    { name: "hiddenAims", type: { kind: "number" }, role: "moment", title: "Hidden shooter turns to aim", short: "Aims" },
    { name: "punchAt", type: { kind: "number" }, role: "moment" },
    { name: "lens", type: { kind: "number" }, role: "view" },
  ] as RecipeSpec["parameters"],
};
const settings = { seconds: 10, bruteRight: [3, 7], bomberJump: [4], bruteThrow: "5.5+8.0", faceOff: 6, hiddenAims: 6.5, punchAt: 2.5, lens: 40 };

/**
 * 10 s at 30 fps: the brute hit at 2 s, then burning from 5 s, a little more every frame for six frames; the
 * bomber jumping at 4 s; the brute pressing right at 7 s; the gunner leaving the picture at 8 s; the brute
 * hopping (a landing) and the camera's words, which aren't moments.
 */
const brawlRows = (shift = 0): DataRow[] =>
  Array.from({ length: 300 }, (_, frame) => {
    const f = frame - shift;
    const burnt = Math.max(0, Math.min(f, 155) - 149);
    return {
      frame,
      t: frame / 30,
      bruteDamage: (f >= 60 ? 3 : 0) + burnt,
      bruteRight: f >= 210 && f < 220,
      bomberJump: f >= 120 && f < 125,
      bruteGrounded: !(f >= 90 && f < 100),
      camera: f === 30 ? "wide" : "",
      regions: { p1: [0, 0, 1, 1], gunner: f < 240 ? [0, 0, 0.5, 0.5] : null },
    };
  });
const fromRecipe = (rows = brawlRows(), values: Record<string, unknown> = settings) => recipeMomentsOf(brawl, { parameters: values, fps: 30 }, rows);

describe("a game's shot, by its recipe (T3.5)", () => {
  it("has its data-track events as beats in words, a dense run as one, landings and the camera left out", () => {
    const beats = fromRecipe().filter((m) => m.kind === "beat");
    expect(beats).toEqual([
      { id: "event:hit:brute#1", kind: "beat", at: 2, text: "brute takes a hit (+3.0 damage)" },
      { id: "event:jump:bomber#1", kind: "beat", at: 4, text: "bomber jumps" },
      { id: "event:hit:brute#2", kind: "beat", at: 5, end: 5.167, text: "brute takes 6 hits" },
      { id: "event:push:brute#1", kind: "beat", at: 7, text: "brute presses right" },
      { id: "event:exit:gunner#1", kind: "beat", at: 8, text: "gunner leaves the picture" },
    ]);
  });

  it("has its timed settings as actions: a times list's seconds and a moment number, by title, short or name", () => {
    const actions = fromRecipe().filter((m) => m.kind === "action");
    expect(actions.map((m) => [m.id, m.at, m.text])).toEqual([
      ["setting:bruteRight#1", 3, "brute presses right"],
      ["setting:bruteThrow#1", 5.5, "brute throw"],
      ["setting:bruteThrow#2", 8, "brute throw"],
      ["setting:faceOff#1", 6, "Face off"],
      ["setting:hiddenAims#1", 6.5, "Hidden shooter turns to aim"],
      ["setting:punchAt#1", 2.5, "punch at"],
    ]);
  });

  it("folds many things that only come and go into one line per kind, keeping a body's own", () => {
    // A board's shop: five cards slide in and out (this recipe reads only their leaving, 2 s to 4 s); the gunner, one of the bodies, keeps its own line.
    const cards = ["card-stretch", "card-swole", "card-bulk", "card-bulk-2", "card-longarm"];
    const rows = brawlRows().map((r, frame) => ({
      ...r,
      // A card out of the picture isn't in its frame's regions at all, as the producer writes them.
      regions: { ...(r.regions as Record<string, unknown>), ...Object.fromEntries(cards.flatMap((c, i) => (frame >= 30 + i * 15 && frame < 60 + i * 15 ? [[c, [0, 0, 0.2, 0.3]]] : []))) },
    }));
    const beats = fromRecipe(rows, {}).filter((m) => m.kind === "beat");
    expect(beats.filter((m) => m.id.includes("card"))).toEqual([{ id: "event:come-go:card#1", kind: "beat", at: 2, end: 4, text: "cards come and go: stretch, swole, bulk, longarm" }]);
    expect(beats.map((m) => m.id)).toContain("event:exit:gunner#1");
  });

  it("says a setting once when its event happened at that instant to the same who", () => {
    const ids = fromRecipe().map((m) => m.id);
    // bruteRight's 7 s and bomberJump's 4 s are the press and the jump the data track has.
    expect(ids).not.toContain("setting:bruteRight#2");
    expect(ids).not.toContain("setting:bomberJump#1");
    expect(ids).toContain("event:push:brute#1");
    // With no data track, the settings are all there is.
    expect(fromRecipe([]).map((m) => m.id)).toEqual(["setting:bruteRight#1", "setting:bruteRight#2", "setting:bomberJump#1", "setting:bruteThrow#1", "setting:bruteThrow#2", "setting:faceOff#1", "setting:hiddenAims#1", "setting:punchAt#1"]);
  });

  it("keeps its ids across a refilm whose timing moved", () => {
    const later = fromRecipe(brawlRows(6), { ...settings, bruteRight: [3.2, 7.2], bomberJump: [4.2], faceOff: 6.4 });
    expect(later.map((m) => m.id)).toEqual(fromRecipe().map((m) => m.id));
    expect(later.find((m) => m.id === "event:hit:brute#1")!.at).toBe(2.2);
  });

  it("are placed through the scene's head and speed, and clipped as other moments are", () => {
    // From 1 s of its footage, twice as fast, 4 s long: footage 1–9 s plays at 20–24 s.
    const s = script([scene({ start: 20, head: 1, rate: 2, seconds: 4, moments: fromRecipe() })]);
    expect(at(s, "tour/event:hit:brute#1")).toBe(20.5);
    const burn = s.moments.find((m) => m.id === "tour/event:hit:brute#2")!;
    expect(burn).toMatchObject({ at: 22, kind: "beat", ref: { shot: "tour", clipSecond: 5 } });
    expect(burn.end).toBeCloseTo(22.083, 2);
    expect(at(s, "tour/setting:faceOff#1")).toBe(22.5);
    // The gunner leaving at 8 s plays at 23.5; the bruteThrow at 8 s too; nothing past 9 s of footage.
    expect(s.moments.map((m) => m.id)).toContain("tour/event:exit:gunner#1");
    const short = script([scene({ seconds: 6, moments: fromRecipe() })]);
    expect(short.moments.map((m) => m.id)).not.toContain("tour/event:exit:gunner#1");
    expect(short.moments.map((m) => m.id)).not.toContain("tour/setting:hiddenAims#1");
  });
});

describe("a moment as an anchor finds it (T3.3)", () => {
  const moments = footageMomentsOf(brief());
  const held = new Moments(new Map([["a", { shot: "tour", moments }], ["a-2", { shot: "tour", moments }], ["again", { shot: "tour", moments }]]));
  // a split at 3 s and 5 s of its footage cut out; "again" plays the whole shot once more after.
  const scenes = [
    { slot: "a", start: 0, seconds: 3, head: 0, rate: 1 },
    { slot: "a-2", start: 3, seconds: 5, head: 5, rate: 1 },
    { slot: "again", start: 8, seconds: 10, head: 0, rate: 1 },
  ];

  it("lands in the piece of its footage that plays it, after a split", () => {
    expect(held.land("a/action:click:testid:detailsBtn#2", "start", 0, scenes)).toEqual({ slot: "a-2", offset: 1, text: "Click the Details button again", flag: null, heard: { start: 6, end: 6 } });
    expect(held.land("a/action:click:testid:detailsBtn#1", "start", 15, scenes)).toEqual({ slot: "a", offset: 2.5, text: "Click the Details button", flag: null, heard: { start: 2, end: 2 } });
  });

  it("is cut when a cut took it from between two pieces, holding at the join, and missing when there's no such moment", () => {
    expect(held.land("a/beat:graph appears#1", "start", 0, scenes)).toEqual({ slot: "a", offset: 3, text: "graph appears", flag: "cut", heard: { start: 4, end: 4 } });
    expect(held.land("a/beat:nothing#1", "start", 0, scenes).flag).toBe("missing");
    expect(held.land("gone/beat:graph appears#1", "start", 0, scenes).flag).toBe("missing");
  });

  it("follows a mark's end with edge end", () => {
    expect(held.land("again/mark:m1", "end", 0, scenes)).toMatchObject({ slot: "again", offset: 2.5 });
  });
});

describe("the narration and the comments", () => {
  const narration: NarrationBrief = {
    composition: "c",
    voices: [
      {
        clip: "voice",
        track: 1,
        file: "voice.wav",
        start: 1,
        end: 14,
        mediaStart: 0,
        transcript: "done",
        words: [],
        sentences: [
          { text: "One two three.", start: 1, end: 2.1, words: ["voice:w0", "voice:w2"] },
          { text: "Four five.", start: 12, end: 13, words: ["voice:w3", "voice:w4"] },
        ],
        pauses: [],
      },
    ],
  };
  const comment = (id: string, state: "open" | "resolved"): Comment => ({ id, start: 3, end: 4, words: "Tighter here", who: "owner", state, at: "", thread: [], answeredBy: [] });

  it("are sentences by their first word, with their end and words, in the scene they start in", () => {
    const s = script([scene(), scene({ slot: "b", start: 10, moments: [] })], narration);
    expect(s.moments.filter((m) => m.kind === "sentence")).toEqual([
      { id: "voice:w0", at: 1, end: 2.1, kind: "sentence", slot: "tour", path: ["tour"], source: { kind: "audio", track: "track-a1", clip: "voice" }, text: "One two three.", ref: { words: ["voice:w0", "voice:w2"] } },
      { id: "voice:w3", at: 12, end: 13, kind: "sentence", slot: "b", path: ["b"], source: { kind: "audio", track: "track-a1", clip: "voice" }, text: "Four five.", ref: { words: ["voice:w3", "voice:w4"] } },
    ]);
  });

  it("are the open comments, with their start and end", () => {
    const s = script([scene()], silent, [comment("c1", "open"), comment("c2", "resolved")]);
    expect(s.moments.filter((m) => m.kind === "comment")).toEqual([{ id: "c1", at: 3, end: 4, kind: "comment", slot: "tour", path: ["tour"], source: { kind: "comment" }, text: "Tighter here", ref: { comment: "c1" } }]);
  });
});

describe("a moment's path and source", () => {
  const voice = (track: number): NarrationBrief => ({
    composition: "c",
    voices: [{ clip: "voice-1", track, file: "v.wav", start: 1, end: 3, mediaStart: 0, transcript: "done", words: [], sentences: [{ text: "Hello there.", start: 1, end: 2, words: ["voice-1:w0", "voice-1:w1"] }], pauses: [] }],
  });
  const track = (n: number, label: string, voice = false): AudioTrack => ({ n, id: `track-a${n}`, label, volume: 1, muted: false, solo: false, hidden: false, voice, duck: false });
  const comment: Comment = { id: "c1", start: 3, end: 4, words: "Tighter", who: "owner", state: "open", at: "", thread: [], answeredBy: [] };

  it("is the scene's path for its footage, the sentences and comments in it, and a source by kind", () => {
    const s = script([{ ...scene({ slot: "a-1", seconds: 10 }), path: ["g", "a-1"] }], voice(1), [comment]);
    expect(s.moments.find((m) => m.kind === "action")).toMatchObject({ slot: "a-1", path: ["g", "a-1"], source: { kind: "footage" } });
    expect(s.moments.find((m) => m.kind === "mark")).toMatchObject({ path: ["g", "a-1"], source: { kind: "mark" } });
    expect(s.moments.find((m) => m.kind === "sentence")).toMatchObject({ slot: "a-1", path: ["g", "a-1"], source: { kind: "audio", track: "track-a1", clip: "voice-1" } });
    expect(s.moments.find((m) => m.kind === "comment")).toMatchObject({ path: ["g", "a-1"], source: { kind: "comment" } });
  });

  it("names a sentence's track by the track's own id", () => {
    const s = script([scene()], voice(3), [], { tracks: [track(3, "Mic", true)] });
    expect(s.moments.find((m) => m.kind === "sentence")!.source).toEqual({ kind: "audio", track: "track-a3", clip: "voice-1" });
  });

  it("takes the music's moments into the sort, each with its own source", () => {
    const bar: ScriptMoment = { id: "bounce:bar2", at: 1.7, kind: "beat", slot: "tour", path: ["tour"], source: { kind: "audio", track: "track-a2", clip: "bounce" }, text: "bar 2", ref: {} };
    const s = script([scene()], silent, [], { music: [bar] });
    expect(s.moments.map((m) => m.id).slice(0, 3)).toEqual(["tour/mark:m1", "bounce:bar2", "tour/action:click:testid:detailsBtn#1"]);
    expect(s.moments.find((m) => m.id === "bounce:bar2")!.source).toEqual({ kind: "audio", track: "track-a2", clip: "bounce" });
  });

  it("calls a nested composition's own voice and music its scene's footage, not a track of this one", () => {
    const inner = script([scene()], voice(1));
    const s = script([{ slot: "inner", start: 0, seconds: 10, head: 0, rate: 1, shot: null, moments: [], nested: inner }]);
    expect(s.moments.find((m) => m.kind === "sentence")).toMatchObject({ slot: "inner", source: { kind: "footage" } });
  });
});

describe("music's moments", () => {
  const bounce: AudioTrack = { n: 2, id: "track-a2", label: "The Slow Shuffle", volume: 1, muted: false, solo: false, hidden: false, voice: false, duck: false };
  const clip = { id: "bounce", track: 2, file: "bounce.wav", src: "audio/bounce.wav", start: 4, duration: 8, mediaStart: 2, volume: 1, fadeIn: 0, fadeOut: 0, ducked: false, wordsOf: "bounce" } as AudioClip;
  // Bars every two seconds from half a second; the music gets louder at 16.5 s.
  const analysis: BeatAnalysis = { version: 1, file: "bounce.wav", size: 1, mtimeMs: 1, bpm: 120, confidence: "high", beats: [], downbeats: [0.5, 2.5, 4.5, 6.5, 8.5, 10.5, 12.5], sections: [{ time: 8.5, change: "louder" }, { time: 30, change: "quieter" }] };

  it("are the bars and sections the clip plays, on the composition's clock, by their number in the file", () => {
    const m = musicMoments(clip, bounce, analysis);
    // Seconds 2–10 of the file play at 4–12: its bars at 2.5, 4.5, 6.5 and 8.5 are bars 2 to 5 of the file.
    expect(m.map((x) => [x.id, x.text, x.at])).toEqual([
      ["bounce:bar2", "bar 2", 4.5],
      ["bounce:bar3", "bar 3", 6.5],
      ["bounce:bar4", "bar 4", 8.5],
      ["bounce:bar5", "bar 5", 10.5],
      ["bounce:section1", "section: louder", 10.5],
    ]);
    expect(m.every((x) => x.kind === "beat" && x.source.kind === "audio" && x.source.track === "track-a2" && x.source.clip === "bounce")).toBe(true);
  });

  it("are the clip's start and end until its beats are analysed", () => {
    expect(musicMoments(clip, bounce, null).map((x) => [x.text, x.at])).toEqual([["The Slow Shuffle starts", 4], ["The Slow Shuffle ends", 12]]);
  });

  it("are its start and end too when the analysis found no bar or section in what it plays", () => {
    const none = { ...analysis, downbeats: [20, 22], sections: [] };
    expect(musicMoments(clip, bounce, none).map((x) => x.text)).toEqual(["The Slow Shuffle starts", "The Slow Shuffle ends"]);
  });
});

describe("a grouped composition's footage (scenes made of scenes)", () => {
  // A brought-in project's own copy of the shot, so no producer is needed: its file is where footageOf reads it.
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "script-leaves-"));
    await mkdir(path.join(root, "compositions/cut/.hyper/shots"), { recursive: true });
    await writeFile(path.join(root, "compositions/cut/.hyper/shots/tour.js"), `window.__shots["tour"] = ${JSON.stringify({ manifest: shotManifest(), rows: [] })};`);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const io = () => ({ store: { path: (rel: string) => path.join(root, rel) }, rel: (name: string, file: string) => `compositions/${name}/${file}`, files: { marks: async () => [] }, recipeOf: async () => null, producerOf: () => null }) as unknown as CompositionFolders;
  const leaf = (slot: string, over: Record<string, unknown> = {}) => ({ slot, producer: "t", shot: "tour", composition: null, recording: null, authored: false, ...over });

  it("reads the footage of the leaves at any depth, and never of a holding scene", async () => {
    const shotsInOrder = [leaf("g", { shot: "", scenes: [leaf("a-1"), leaf("a-2", { scenes: undefined })] }), leaf("z")];
    const got = await footageOf(io(), "cut", { shotsInOrder: shotsInOrder as never, source: {} as never }, new Map());
    expect([...got.keys()]).toEqual(["a-1", "a-2", "z"]);
    expect(got.get("a-2")!.moments.map((m) => m.id)).toContain("action:click:testid:detailsBtn#1");
  });

  it("reads the playing alternative's shot, so its moments and marks are the ones that play", async () => {
    const chosen = leaf("a-1", { alternatives: [{ producer: "t", case: null, shot: "tour", filmedAt: null }, { producer: "t", case: null, shot: "other", filmedAt: null }], playing: 1 });
    const got = await footageOf(io(), "cut", { shotsInOrder: [chosen] as never, source: {} as never }, new Map());
    expect(got.get("a-1")!.shot).toBe("other");
  });

  it("lands a moment by its leaf's slot wherever the leaf is", () => {
    const moments = footageMomentsOf(brief());
    const held = new Moments(new Map([["a-1", { shot: "tour", moments }], ["a-2", { shot: "tour", moments }]]));
    // The leaves' absolute starts, as the Script and anchors place them: a-1 at 4, a-2 at 7 after a holder at 4.
    const scenes = [{ slot: "a-1", start: 4, seconds: 3, head: 0, rate: 1 }, { slot: "a-2", start: 7, seconds: 3, head: 5, rate: 1 }];
    expect(held.land("a-1/action:click:testid:detailsBtn#1", "start", 0, scenes)).toMatchObject({ slot: "a-1", offset: 2, flag: null });
  });
});

describe("GET /api/compositions/:name/script", () => {
  let engine: Engine;

  beforeEach(async () => {
    const made = await makeProducer();
    const dir = path.join(made.shots, "tour");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify(shotManifest()));
    await writeFile(path.join(dir, "clip.mp4"), "0123456789");
    await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 300 }, (_, frame) => ({ frame }))));
    const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, {});
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
  });

  afterEach(async () => {
    await engine.close();
  });

  const call = async <T>(method: "GET" | "POST" | "PUT", url: string, payload?: unknown) => {
    const res = await engine.app.inject({ method, url, payload: payload as never });
    expect(res.statusCode, res.body).toBeLessThan(300);
    return res.json() as T;
  };

  it("answers the moments of every scene as it plays now, and mention resolves one", async () => {
    const made = await call<CompositionDetail>("POST", "/api/compositions", { name: "c", shots: [{ producer: "t", shot: "tour" }, { producer: "t", shot: "tour" }] });
    const [first, second] = made.shotsInOrder;
    // The second scene from 3 s of its footage, at half speed: the beat at 4 s plays 2 s into it.
    await call("PUT", `/api/compositions/c/scenes/${second!.slot}/head`, { head: 3 });
    await call("PUT", `/api/compositions/c/scenes/${second!.slot}/speed`, { rate: 0.5 });
    const s = await call<Script>("GET", "/api/compositions/c/script");
    expect(s.moments.filter((m) => m.slot === first!.slot).map((m) => m.text)).toEqual(["Click the Details button", "graph appears", "Click the Details button again"]);
    const beat = s.moments.find((m) => m.id === `${second!.slot}/beat:graph appears#1`)!;
    expect(beat.at).toBeCloseTo(10 + 2, 2);
    expect(s.moments.some((m) => m.id === `${second!.slot}/action:click:testid:detailsBtn#1`)).toBe(false);

    const answer = await call<MentionsAnswer>("POST", "/api/compositions/c/mentions", { mentions: [{ kind: "moment", id: beat.id }, { kind: "moment", id: "nope" }] });
    expect(answer.mentions[0]).toMatchObject({ kind: "moment", found: true, what: "beat", at: beat.at, slot: second!.slot, text: "graph appears" });
    expect(answer.mentions[1]).toMatchObject({ kind: "moment", found: false });
  });

  it("puts the holding scene in a scene's path once its scenes are grouped, and keeps the moments where they play", async () => {
    const made = await call<CompositionDetail>("POST", "/api/compositions", { name: "c", shots: [{ producer: "t", shot: "tour" }, { producer: "t", shot: "tour" }] });
    const [a, b] = made.shotsInOrder.map((s) => s.slot) as [string, string];
    const flat = await call<Script>("GET", "/api/compositions/c/script");
    const grouped = await call<CompositionDetail>("POST", "/api/compositions/c/scenes/group", { slots: [a, b] });
    const holder = grouped.shotsInOrder[0]!.slot;
    const s = await call<Script>("GET", "/api/compositions/c/script");
    // The same lines at the same seconds, now under the holder, and none of them the holder's own.
    expect(s.moments.map((m) => [m.id, m.at])).toEqual(flat.moments.map((m) => [m.id, m.at]));
    for (const slot of [a, b]) {
      const own = s.moments.filter((m) => m.slot === slot && m.source.kind === "footage");
      expect(own.length).toBeGreaterThan(0);
      expect(own.every((m) => m.path.join("/") === `${holder}/${slot}`)).toBe(true);
    }
    expect(s.moments.some((m) => m.slot === holder)).toBe(false);
  });

  describe("an anchor held to a moment (T3.3)", () => {
    const put = (body: Record<string, unknown>) => engine.app.inject({ method: "PUT", url: "/api/compositions/c/anchors", payload: body as never });
    const two = async () => {
      const made = await call<CompositionDetail>("POST", "/api/compositions", { name: "c", shots: [{ producer: "t", shot: "tour" }, { producer: "t", shot: "tour" }] });
      return made.shotsInOrder.map((s) => s.slot) as [string, string];
    };

    it("sets a scene's start on a moment of the scene before, and follows it through a trim and a speed change", async () => {
      const [a, b] = await two();
      const beat = `${a}/beat:graph appears#1`;
      let d = await call<CompositionDetail>("PUT", "/api/compositions/c/anchors", { slot: b, moment: beat });
      // The beat is 4 s into a's footage: b starts there, a cut to 4 s.
      expect(d.shotsInOrder[1]!.start).toBeCloseTo(4, 2);
      expect(d.shotsInOrder[1]!.anchor).toMatchObject({ moment: beat, word: `moment:${beat}`, text: "graph appears", flag: null });
      // a from 1 s of its footage: the beat comes a second sooner, and so does b.
      d = await call<CompositionDetail>("PUT", `/api/compositions/c/scenes/${a}/head`, { head: 1 });
      expect(d.shotsInOrder[1]!.start).toBeCloseTo(3, 2);
      // a twice as fast: the beat 1.5 s in.
      d = await call<CompositionDetail>("PUT", `/api/compositions/c/scenes/${a}/speed`, { rate: 2 });
      expect(d.shotsInOrder[1]!.start).toBeCloseTo(1.5, 2);
      expect(d.shotsInOrder[1]!.anchor!.at).toBeCloseTo(1.5, 2);
      // The timeline lists it with its moment.
      const t = await call<{ anchors: { what: string; moment?: string }[] }>("GET", "/api/compositions/c/timeline");
      expect(t.anchors).toContainEqual(expect.objectContaining({ what: `scene:${b}`, moment: beat }));
    });

    it("holds a cue to a moment of its scene, flagged cut once a trim takes the moment off", async () => {
      const [, b] = await two();
      await call("PUT", "/api/compositions/c/cues", { slot: b, cue: { id: "say", kind: "caption", start: 0, duration: 1, text: "Again", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null } });
      const click = `${b}/action:click:testid:detailsBtn#2`;
      let d = await call<CompositionDetail>("PUT", "/api/compositions/c/anchors", { slot: b, id: "say", moment: click, frames: -15 });
      const cue = () => d.shotsInOrder[1]!.elements.find((e) => e.id === "say")!;
      // The second click is 6 s into the footage; half a second before it.
      expect(cue().start).toBeCloseTo(5.5, 2);
      expect(cue().anchor).toMatchObject({ moment: click, text: "Click the Details button again", frames: -15, flag: null });
      d = await call<CompositionDetail>("PUT", `/api/compositions/c/scenes/${b}/head`, { head: 2 });
      expect(cue().start).toBeCloseTo(3.5, 2);
      // From 7 s of the footage the click is gone: the cue holds at the join, flagged as a cut word's is.
      d = await call<CompositionDetail>("PUT", `/api/compositions/c/scenes/${b}/head`, { head: 7 });
      expect(cue().anchor!.flag).toBe("cut");
      // Let go.
      d = await call<CompositionDetail>("PUT", "/api/compositions/c/anchors", { slot: b, id: "say", moment: null });
      expect(cue().anchor).toBeUndefined();
    });

    it("refuses a moment there isn't, a moment of a later scene for a scene's start, and a word and a moment at once", async () => {
      const [a, b] = await two();
      expect((await put({ slot: b, moment: `${a}/beat:nothing#1` })).statusCode).toBe(400);
      expect((await put({ slot: b, moment: `${b}/beat:graph appears#1` })).statusCode).toBe(400);
      expect((await put({ slot: b, moment: `${a}/beat:graph appears#1`, word: "voice:w1" })).statusCode).toBe(400);
      expect((await put({ slot: b })).statusCode).toBe(400);
    });
  });
});

const haveFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!haveFfmpeg)("GET /api/compositions/:name/script, with music", () => {
  let engine: Engine;
  let store: string;

  beforeEach(async () => {
    const made = await makeProducer();
    const dir = path.join(made.shots, "tour");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify(shotManifest()));
    await writeFile(path.join(dir, "clip.mp4"), "0123456789");
    await writeFile(path.join(dir, "data.json"), "[]");
    store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
  });

  afterEach(async () => {
    await engine.close();
  });

  it("has a music track's clip as its start and end, tracks apart by their ids, until it is analysed", async () => {
    await engine.app.inject({ method: "POST", url: "/api/compositions", payload: { name: "c", shots: [{ producer: "t", shot: "tour" }] } });
    await mkdir(path.join(store, "compositions/c/audio"), { recursive: true });
    // A tone has no beats: whatever the analysis finds, the Script's lines for it are its start and end.
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-ac", "1", path.join(store, "compositions/c/audio/bed.wav")]);
    const placed = await engine.app.inject({ method: "POST", url: "/api/compositions/c/audio/clips", payload: { file: "bed.wav", track: 2, start: 1, duration: 6 } });
    expect(placed.statusCode, placed.body).toBeLessThan(300);
    const named = await engine.app.inject({ method: "PATCH", url: "/api/compositions/c/audio/tracks/2", payload: { label: "The Slow Shuffle" } });
    expect(named.statusCode, named.body).toBeLessThan(300);
    const s = (await engine.app.inject({ method: "GET", url: "/api/compositions/c/script" })).json() as Script;
    const music = s.moments.filter((m) => m.source.kind === "audio");
    expect(music.map((m) => [m.text, m.at, m.kind])).toEqual([["The Slow Shuffle starts", 1, "beat"], ["The Slow Shuffle ends", 7, "beat"]]);
    expect(music[0]!.source).toEqual({ kind: "audio", track: "track-a2", clip: "bed" });
    expect(music[0]).toMatchObject({ slot: expect.any(String), path: [expect.any(String)] });
    // Once the analysis is kept beside the file, the Script is asked again and still says where the music plays.
    await vi.waitFor(() => expect(existsSync(path.join(store, "compositions/c/audio/bed.wav.beats.json"))).toBe(true), { timeout: 15_000 });
    const again = await engine.app.inject({ method: "GET", url: "/api/compositions/c/script" });
    expect(again.statusCode).toBe(200);
    expect((again.json() as Script).moments.filter((m) => m.source.kind === "audio").map((m) => m.text)).toEqual(["The Slow Shuffle starts", "The Slow Shuffle ends"]);
  });
});

describe("GET /api/compositions/:name/script, for a game's shot (T3.5)", () => {
  let engine: Engine;

  beforeEach(async () => {
    const made = await makeProducer();
    const dir = path.join(made.shots, "brawl");
    await mkdir(dir, { recursive: true });
    // The manifest names the recipe by its script, `ShootingRange.cs`: the recipe described as `range` is it, by its alias.
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 300, parameters: settings })));
    await writeFile(path.join(dir, "clip.mp4"), "0123456789");
    await writeFile(path.join(dir, "data.json"), JSON.stringify(brawlRows()));
    const described: DescribeResponse = { contract: 1, producer: "t", commit: null, recipes: [brawl], valueTypes: [] };
    const producer = () => Object.assign(new FakeProducer({ active: 0, peak: 0, log: [] }, "t"), { describe: async () => described });
    const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, {});
    engine = await createEngine({ config, adapters: { fake: { create: producer } }, commitOf: async () => null });
  });

  afterEach(async () => {
    await engine.close();
  });

  it("lists its data-track events and timed settings, by the recipe its producer describes", async () => {
    const res = await engine.app.inject({ method: "POST", url: "/api/compositions", payload: { name: "c", shots: [{ producer: "t", shot: "brawl" }] } });
    const slot = (res.json() as CompositionDetail).shotsInOrder[0]!.slot;
    const s = (await engine.app.inject({ method: "GET", url: "/api/compositions/c/script" })).json() as Script;
    expect(s.moments.map((m) => [m.id, m.kind, m.text])).toEqual(expect.arrayContaining([
      [`${slot}/event:hit:brute#1`, "beat", "brute takes a hit (+3.0 damage)"],
      [`${slot}/event:jump:bomber#1`, "beat", "bomber jumps"],
      [`${slot}/setting:faceOff#1`, "action", "Face off"],
    ]));
  });
});
