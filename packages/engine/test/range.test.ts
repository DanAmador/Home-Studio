import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, CueElement, MentionsAnswer, StudioState } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { planCut } from "../src/compositions/range";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * A range of the timeline taken out (the studio's I to O and ⌫, the agent's `cut_range`): the scenes it
 * covers go, those it cuts into are trimmed or split around it with their cues, the sound on every track
 * is cut the same way, and the scenes and clips after it close up. One change, so Undo takes it all back.
 */

let engine: Engine;
let store: string;
let sounds: string;

/** A shot of three seconds at 30 fps, its data track a row a frame. */
async function longShot(shots: string, id: string): Promise<void> {
  const dir = path.join(shots, id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 90 })));
  await writeFile(path.join(dir, "clip.mp4"), "0123456789");
  await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 90 }, (_, frame) => ({ frame, t: frame / 30 }))));
}

beforeAll(async () => {
  sounds = path.join(path.dirname(await makeStore()), "sounds");
  await mkdir(sounds, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-ac", "1", path.join(sounds, "bed.wav")]);
});

beforeEach(async () => {
  const made = await makeProducer();
  for (const id of ["long", "other", "third"]) await longShot(made.shots, id);
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "none", words: [] }) });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
const json = async <T = CompositionDetail>(method: "GET" | "PUT" | "POST", url: string, payload?: unknown, headers?: Record<string, string>) => {
  const res = await call(method, url, payload, headers);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
};
const cue = (id: string, start: number, duration: number) => ({ id, kind: "caption", start, duration, text: id, target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null });
const cutRange = (start: number, end: number) => call("POST", "/api/compositions/cut/range/cut", { start, end });

/** "cut": `long`, `other` and `third`, three seconds each, with two captions on `long`: early (0.2–0.6) and late (2–2.5). */
async function cut(): Promise<CompositionDetail> {
  await json("POST", "/api/compositions", { name: "cut", shots: ["long", "other", "third"].map((shot) => ({ producer: "t", shot })) });
  await json("PUT", "/api/compositions/cut/cues", { slot: "long", cue: cue("early", 0.2, 0.4) });
  return json("PUT", "/api/compositions/cut/cues", { slot: "long", cue: cue("late", 2, 0.5) });
}

const scenes = (d: CompositionDetail) => d.shotsInOrder.map((s) => ({ slot: s.slot, start: s.start, seconds: s.seconds, head: s.head }));
const el = (d: CompositionDetail, slot: string, id: string): CueElement => d.shotsInOrder.find((s) => s.slot === slot)!.elements.find((e) => e.id === id)!;
/** The change Undo would take back now. */
const lastChange = async () => (await call("GET", "/api/compositions/cut/undo")).json() as unknown;

describe("planning a cut", () => {
  const three = [
    { slot: "a", start: 0, seconds: 3 },
    { slot: "b", start: 3, seconds: 3 },
    { slot: "c", start: 6, seconds: 3 },
  ];

  it("removes a scene inside the range, trims those it cuts the head or tail of, and cuts through one it falls inside", () => {
    expect(planCut(three, 1, 2)).toEqual([{ slot: "a", do: "through", keep: 1, from: 2 }]);
    expect(planCut(three, 2, 7)).toEqual([
      { slot: "a", do: "tail", keep: 2 },
      { slot: "b", do: "remove" },
      { slot: "c", do: "head", by: 1 },
    ]);
    expect(planCut(three, 3, 6)).toEqual([{ slot: "b", do: "remove" }]);
  });

  it("takes a piece of a scene shorter than a frame with the range", () => {
    expect(planCut(three, 0.02, 3)).toEqual([{ slot: "a", do: "remove" }]);
    expect(planCut(three, 3, 5.98)).toEqual([{ slot: "b", do: "remove" }]);
  });
});

describe("a range cut", () => {
  it("through a scene splits it around the range, its cues going with the half they fall in, and the scenes after it move up; Undo brings it back", async () => {
    await cut();
    const after = (await cutRange(1, 2)).json() as CompositionDetail;
    expect(scenes(after)).toEqual([
      { slot: "long", start: 0, seconds: 1, head: 0 },
      { slot: "long-2", start: 1, seconds: 1, head: 2 },
      { slot: "other", start: 2, seconds: 3, head: 0 },
      { slot: "third", start: 5, seconds: 3, head: 0 },
    ]);
    expect(el(after, "long", "early")).toMatchObject({ start: 0.2, duration: 0.4 });
    // The late caption is on the same moment of the footage, now the second half's start.
    expect(el(after, "long-2", "long-2-late")).toMatchObject({ start: 0, duration: 0.5 });
    expect(el(after, "long-2", "long-2-late").props.hidden).toBeUndefined();
    expect(JSON.stringify(await lastChange())).toMatch(/1–2 s cut \(long cut through\)/);

    const undone = (await call("POST", "/api/compositions/cut/undo")).json() as { composition: CompositionDetail };
    expect(scenes(undone.composition).map((s) => [s.slot, s.seconds])).toEqual([
      ["long", 3],
      ["other", 3],
      ["third", 3],
    ]);
  });

  it("across scenes trims the tail of the first, removes those inside and trims the head of the last, snapped to frames", async () => {
    await cut();
    const after = (await cutRange(2.001, 7)).json() as CompositionDetail;
    expect(scenes(after)).toEqual([
      { slot: "long", start: 0, seconds: 2, head: 0 },
      { slot: "third", start: 2, seconds: 2, head: 1 },
    ]);
  });

  it("is refused, with nothing written, when it covers every scene, cuts less than a frame, or runs backwards", async () => {
    await cut();
    const before = await lastChange();
    expect((await cutRange(0, 9)).statusCode).toBe(409);
    expect((await cutRange(1, 1.01)).statusCode).toBe(400);
    expect((await cutRange(2, 1)).statusCode).toBe(400);
    expect((await cutRange(20, 30)).statusCode).toBe(400);
    expect(await lastChange()).toEqual(before);
  });

  it("cuts the sound on every track the same way: a clip it cuts through is split around it and the clips after it move up", async () => {
    await cut();
    const bed = await readFile(path.join(sounds, "bed.wav"));
    await json("POST", "/api/compositions/cut/audio/files?name=bed.wav&track=1&start=0", bed, { "content-type": "audio/wav" });
    await json("POST", "/api/compositions/cut/audio/clips", { file: "bed.wav", track: 2, start: 5 });
    const after = (await cutRange(1, 2)).json() as CompositionDetail;
    const clips = after.audio.clips.map((c) => ({ id: c.id, track: c.track, start: c.start, duration: c.duration, mediaStart: c.mediaStart }));
    expect(clips).toEqual(
      expect.arrayContaining([
        { id: "bed", track: 1, start: 0, duration: 1, mediaStart: 0 },
        { id: expect.stringMatching(/^bed-\d$/), track: 1, start: 1, duration: 2, mediaStart: 2 },
        { id: expect.stringMatching(/^bed-\d$/), track: 2, start: 4, duration: 4, mediaStart: 0 },
      ]),
    );
    expect(clips).toHaveLength(3);
  });
});

describe("cut_range, the agent's tool", () => {
  it("cuts as the route does, and tells a studio open on the composition to read it again; a read tells it nothing", async () => {
    await cut();
    const told: string[] = [];
    engine.operations.edited = (name) => void told.push(name);
    const tools = engine.operations.tools(true);
    const done = await tools.find((t) => t.name === "cut_range")!.call({ name: "cut", start: 1, end: 2 }, "localhost:80");
    expect(done.status).toBe(200);
    expect(scenes(done.body as CompositionDetail).map((s) => s.slot)).toEqual(["long", "long-2", "other", "third"]);
    await tools.find((t) => t.name === "timeline")!.call({ name: "cut" }, "localhost:80");
    const refused = await tools.find((t) => t.name === "cut_range")!.call({ name: "cut", start: 0, end: 99 }, "localhost:80");
    expect(refused.status).toBe(409);
    expect(told).toEqual(["cut"]);
  });
});

describe("a range mentioned", () => {
  it("resolves to the scenes it covers, the part of each in scene and footage seconds, and their cues; the studio publishes the range it marks", async () => {
    await cut();
    const answer = await json<MentionsAnswer>("POST", "/api/compositions/cut/mentions", { mentions: [{ kind: "range", start: 2, end: 4 }] });
    expect(answer.mentions[0]).toMatchObject({
      label: "@range 2–4 s",
      found: true,
      seconds: 2,
      scenes: [
        { slot: "long", whole: false, inScene: { start: 2, end: 3 }, footage: { start: 2, end: 3 }, cues: [{ id: "late" }] },
        { slot: "other", whole: false, inScene: { start: 0, end: 1 }, cues: [] },
      ],
    });

    expect((await call("PUT", "/api/studio", { composition: "cut", time: 2, selection: { range: { start: 2, end: 4 } } })).statusCode).toBe(204);
    const state = await json<StudioState & { selection: { range?: unknown } }>("GET", "/api/studio");
    expect(state.selection.range).toEqual({ start: 2, end: 4 });
    const picked = await json<MentionsAnswer>("POST", "/api/compositions/cut/mentions", { picked: true });
    expect(picked.mentions.map((m) => m.kind)).toEqual(["range"]);
  });
});
