import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { FilmData, Segment, TrackEdits, TrackHead } from "@homestudio/contract/tracks";
import { camKeys } from "@homestudio/contract/cam-keys";
import { autoPath } from "../src/compositions/auto-frame";
import { filmData, filmReads } from "../src/compositions/film-data";
import { aloneOnStage, eliminationLinks, speakerLinks, talkingKeys, talkingSpans, type Spoken } from "../src/compositions/talking";
import type { CompositionFolders } from "../src/compositions/record";

/**
 * Auto following whoever is talking (prep-recipes#172): the speakers a module made (S1 and on) joined to the people the people
 * module found (P1 and on) by the owner's link, else the module's, else the rule 170 found (a person on stage alone is the one
 * talking), and the joined talk turned into `cam` keys. All of it on made-up data, a stage and a few voices.
 */

const FPS = 30;
const SAMPLE = 5;
type Box = [number, number, number, number];
const LEFT: Box = [200, 300, 200, 600];
const RIGHT: Box = [1500, 300, 200, 600];

/** A row every sample for `seconds`, each with the people `on` says are on stage then, where P1 stands left and P2 right. */
function stage(seconds: number, on: (t: number) => string[]): FilmData["rows"] {
  const rows: FilmData["rows"] = [];
  for (let i = 0; i < seconds * SAMPLE; i++) {
    const t = i / SAMPLE;
    rows.push({ frame: Math.round(t * FPS), regions: Object.fromEntries(on(t).map((p) => [p, p === "P1" ? LEFT : RIGHT])) });
  }
  return rows;
}

/** 100 s: P1 on stage all but the last 20 s; P2 comes on at 50 s and is alone on stage from 80 s. */
const people = (parameters: Record<string, unknown> = {}): FilmData => ({
  fps: FPS,
  width: 1920,
  height: 1080,
  parameters: { sampleFps: SAMPLE, frames: 100 * FPS, ...parameters },
  rows: stage(100, (t) => (t < 50 ? ["P1"] : t < 80 ? ["P1", "P2"] : ["P2"])),
});

const seg = (label: string, start: number, end: number, n: number): Segment => ({ id: `speakers-${n}`, label, start, end });
/** S1 talks while P1 is alone and after; S2 while P2 is alone; S3 is a heckler who talks 6 s while P1 is alone; room is a laugh. */
const voices: Segment[] = [seg("S1", 0, 10, 1), seg("S3", 10, 13, 2), seg("S1", 13, 20, 3), seg("S3", 20, 23, 4), seg("S1", 23, 45, 5), seg("room", 45, 47, 6), seg("S1", 60, 78, 7), seg("S2", 82, 99, 8)];
const spoken = (s: Segment[]): Spoken[] => s.map(({ start, end, label }) => ({ start, end, label }));

const rounded = (spans: [number, number][] | undefined) => spans?.map(([a, b]) => [Math.round(a * 100) / 100, Math.round(b * 100) / 100]);

describe("who is alone on stage", () => {
  it("is each person's seconds as the only one with a box, a row speaking until the next, and none while two are on", () => {
    const alone = aloneOnStage(people().rows, FPS, SAMPLE);
    expect(rounded(alone.get("P1"))).toEqual([[0, 50]]);
    expect(rounded(alone.get("P2"))).toEqual([[80, 100]]);
  });

  it("does not let a long gap between rows count as time alone", () => {
    const rows = [{ frame: 0, regions: { P1: LEFT } }, { frame: 30 * 60, regions: { P1: LEFT } }];
    expect(rounded(aloneOnStage(rows, FPS, SAMPLE).get("P1"))).toEqual([[0, 0.4], [60, 60.2]]);
  });
});

describe("a speaker linked to the person on stage by the time that person was alone", () => {
  const free = { speakers: ["S1", "S2", "S3"], people: ["P1", "P2"] };

  it("links each speaker to the person whose alone time their talk falls in, each person once", () => {
    // S3's talk falls in P1's alone time too, but S1 has it more and P1 is taken.
    expect(speakerLinks(spoken(voices), people(), free)).toEqual({ S1: "P1", S2: "P2" });
  });

  it("links nobody for a speaker whose talk hardly falls where anyone was alone, and a speaker needs seconds of it, not a moment", () => {
    const quiet = spoken([seg("S1", 55, 75, 1)]);
    expect(speakerLinks(quiet, people(), free)).toEqual({});
    expect(speakerLinks(spoken([seg("S1", 0, 3, 1)]), people(), free)).toEqual({});
  });

  it("leaves out the speakers and people already linked", () => {
    expect(speakerLinks(spoken(voices), people(), { speakers: ["S2", "S3"], people: ["P2"] })).toEqual({ S2: "P2" });
  });
});

describe("the second of a duo, never on stage alone, linked by elimination (413)", () => {
  /** P1 alone for 50 s, then P1 and P2 together to the end: P2 is never alone. */
  const duo = (): FilmData => ({ ...people(), rows: stage(100, (t) => (t < 50 ? ["P1"] : ["P1", "P2"])) });
  const talk = spoken([seg("S1", 0, 45, 1), seg("S2", 55, 70, 2), seg("S4", 72, 78, 3), seg("S1", 80, 95, 4), seg("S5", 40, 48, 5)]);

  it("links each free speaker who talks while the one person linked to nobody is on stage, several to one", () => {
    expect(speakerLinks(talk, duo(), { speakers: ["S1", "S2", "S4", "S5"], people: ["P1", "P2"] })).toEqual({ S1: "P1" });
    // S5 talks only while P1 is alone: nobody free is on stage then.
    expect(eliminationLinks(talk, duo(), { speakers: ["S2", "S4", "S5"], people: ["P2"] })).toEqual({ S2: "P2", S4: "P2" });
    expect(talkingKeys(talkingSpans(talk, { S1: "P1", S2: "P2", S4: "P2" }))).toBe("0:P1+55:P2+80:P1");
  });

  it("links nobody when two people on stage are free, or the speaker hardly talks", () => {
    expect(eliminationLinks(talk, duo(), { speakers: ["S2"], people: ["P1", "P2"] })).toEqual({});
    expect(eliminationLinks(spoken([seg("S2", 55, 57, 1)]), duo(), { speakers: ["S2"], people: ["P2"] })).toEqual({});
  });
});

describe("talking as camera keys", () => {
  it("is a key on each change of the person talking, from where they start, and none while it is the same one", () => {
    const spans = talkingSpans(spoken(voices), { S1: "P1", S2: "P2" });
    expect(spans.map((s) => [s.start, s.end, s.label])).toEqual([[0, 10, "P1"], [13, 20, "P1"], [23, 45, "P1"], [60, 78, "P1"], [82, 99, "P2"]]);
    expect(talkingKeys(spans)).toBe("0:P1+82:P2");
    expect(camKeys(talkingKeys(spans)).map((k) => [k.at, k.who])).toEqual([[0, ["P1"]], [82, ["P2"]]]);
  });

  it("leaves out a stretch too short to be worth moving the picture for, and is empty when nobody is linked", () => {
    const aside = talkingSpans(spoken([seg("S1", 0, 30, 1), seg("S2", 30, 30.4, 2), seg("S1", 30.4, 50, 3)]), { S1: "P1", S2: "P2" });
    expect(talkingKeys(aside)).toBe("0:P1");
    expect(talkingKeys(talkingSpans(spoken(voices), {}))).toBe("");
  });
});

/** A throwaway library with a recording's tracks as the runner leaves them, and the owner's edits in a store beside it. */
describe("a recording's film with Auto following whoever is talking", () => {
  let root: string;
  let editsDir: string;
  let io: CompositionFolders;
  const REC = "sets/take.mp4";
  const made = (capability: string): TrackHead["made"] => ({ capability, module: `${capability}.test`, implementation: "t", version: "1", params: {}, inputs: [], hash: "h", madeAt: "2026-10-27T00:00:00.000Z" });

  async function land(film: FilmData, speakers: Segment[] | null): Promise<void> {
    const meta = path.join(root, "sets", ".meta");
    await mkdir(meta, { recursive: true });
    await writeFile(path.join(meta, "take.mp4.regions.json"), JSON.stringify(film));
    const tracks: unknown[] = [{ id: "regions", kind: "regions", recording: REC, file: "take.mp4.regions.json", labels: ["P1", "P2"], fps: FPS, sampleFps: SAMPLE, made: made("people") }];
    if (speakers) {
      await writeFile(path.join(meta, "take.mp4.speakers.json"), JSON.stringify(speakers));
      tracks.push({ id: "speakers", kind: "segments", recording: REC, file: "take.mp4.speakers.json", labels: [...new Set(speakers.map((s) => s.label))], made: made("speakers") });
    }
    await writeFile(path.join(meta, "take.mp4.tracks.json"), JSON.stringify({ recording: REC, seconds: 100, tracks }));
  }
  /** The owner's edits on the recording, where the store keeps them. */
  const edit = (edits: Partial<TrackEdits>) => writeFile(path.join(editsDir, "set-edits.json"), JSON.stringify({ recording: REC, ...edits }));
  const cam = async () => (await filmData(io)({ kind: "recording", recording: REC }))?.parameters.cam;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-talking-")));
    editsDir = path.join(root, "edits");
    await mkdir(editsDir, { recursive: true });
    await mkdir(path.join(root, "library"), { recursive: true });
    // `io.store.readJson` reads the owner's edits file for the recording, or nothing.
    const store = { readJson: async () => readFile(path.join(editsDir, "set-edits.json"), "utf8").then((t) => JSON.parse(t) as unknown, () => null) };
    io = { refRoots: { library: () => path.join(root) }, producerOf: () => null, store } as unknown as CompositionFolders;
  });

  it("writes the keys from the speakers joined to the people by the alone-on-stage rule, and Auto's path follows the one talking", async () => {
    await land(people(), voices);
    expect(await cam()).toBe("0:P1+82:P2");
    const film = (await filmData(io)({ kind: "recording", recording: REC }))!;
    // The track's own parameters are kept, with the keys added beside them; the rows are the module's.
    expect(film.parameters).toMatchObject({ sampleFps: SAMPLE, frames: 100 * FPS });
    expect(film.rows).toHaveLength(500);
    const path9x16 = autoPath(film, 9 / 16 / (1920 / 1080));
    const at = (t: number) => path9x16.boxes[Math.round(t * FPS)]!;
    // At 20 s P1 is on the left, alone; at 70 s both are on stage and P1 is talking, so the box is P1's alone; at 90 s it is P2's.
    expect(at(20).x + at(20).w / 2).toBeCloseTo((LEFT[0] + LEFT[2] / 2) / 1920, 1);
    expect(at(70).x + at(70).w / 2).toBeCloseTo((LEFT[0] + LEFT[2] / 2) / 1920, 1);
    expect(at(90).x + at(90).w / 2).toBeCloseTo((RIGHT[0] + RIGHT[2] / 2) / 1920, 1);
    // With nobody to follow, the same two on stage are framed together: the keys are what moves it to one of them.
    await land(people(), null);
    const none = autoPath((await filmData(io)({ kind: "recording", recording: REC }))!, 9 / 16 / (1920 / 1080));
    expect(none.boxes[Math.round(70 * FPS)]!.w).toBeGreaterThan(at(70).w * 2);
  });

  it("takes the module's own link (parameters.speakers) in place of the rule, and the owner's, on either side, over both", async () => {
    // The module says the heckler S3 is P2: its link stands, and the rule links S1 to the one left and S2 to nobody.
    await land(people({ speakers: { S3: "P2" } }), voices);
    expect(await cam()).toBe("0:P1+10:P2+13:P1+20:P2+23:P1");
    // The owner says S2 is P1 (on the speaker): that takes P1 from S1, who is then linked to nobody.
    await edit({ labels: { speakers: { S2: { was: { spans: [[82, 99]] }, link: "P1" } } } });
    expect(await cam()).toBe("10:P2+82:P1");
    // The owner says P2 is S2 (on the person), which takes P2 from S3.
    await edit({ labels: { regions: { P2: { was: { spans: [[50, 100]] }, link: "S2" } } } });
    expect(await cam()).toBe("0:P1+82:P2");
  });

  it("follows the second of a duo by elimination", async () => {
    await land({ ...people(), rows: stage(100, (t) => (t < 50 ? ["P1"] : ["P1", "P2"])) }, [seg("S1", 0, 45, 1), seg("S2", 55, 70, 2), seg("S1", 80, 95, 3)]);
    expect(await cam()).toBe("0:P1+55:P2+80:P1");
  });

  it("leaves a speaker the owner unlinked linked to nobody, and the person they were free for", async () => {
    await land(people(), voices);
    await edit({ labels: { speakers: { S2: { was: { spans: [[82, 99]] }, link: null } } } });
    expect(await cam()).toBe("0:P1");
    // A person the owner unlinked is not linked by the rule either.
    await edit({ labels: { regions: { P2: { was: { spans: [[50, 100]] }, link: null } } } });
    expect(await cam()).toBe("0:P1");
  });

  it("follows the owner's edges on the speakers, a segment moved or removed", async () => {
    await land(people(), voices);
    await edit({ segments: { speakers: { "speakers-8": { was: { start: 82, end: 99 }, start: 90 } } } });
    expect(await cam()).toBe("0:P1+90:P2");
    await edit({ segments: { speakers: { "speakers-8": { was: { start: 82, end: 99 }, removed: true } } } });
    expect(await cam()).toBe("0:P1");
  });

  it("leaves a cam the track already has, writes none for one person on stage or no speakers, and reads the owner's names", async () => {
    await land(people({ cam: "5:P2" }), voices);
    expect(await cam()).toBe("5:P2");
    const alone: FilmData = { ...people(), rows: stage(100, () => ["P1"]) };
    await land(alone, voices);
    expect(await cam()).toBeUndefined();
    await land(people(), null);
    expect(await cam()).toBeUndefined();
    await land(people({ speakers: { S1: "P1" } }), voices);
    await edit({ labels: { regions: { P1: { was: { spans: [[0, 80]] }, name: "Ben" } } } });
    expect(await filmReads(io).names(REC)).toEqual([
      { id: "P1", name: "Ben", link: "S1" },
      { id: "P2", name: null, link: null },
    ]);
  });
});
