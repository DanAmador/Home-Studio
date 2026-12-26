import { execFileSync } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, CueElement } from "@homestudio/contract/api";
import { sceneOf } from "@homestudio/contract/scenes";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * Retiming a composition's scenes (HomeStudio#102): a scene's head trimmed into its footage, its speed,
 * a split at a moment, the scenes put in a new order, and several cues moved at once. Every one is one
 * change, so Undo takes it back whole, and a scene's cues keep to the moment of its footage they were on.
 */

let engine: Engine;
let store: string;

/** A shot of three seconds at 30 fps, its data track a row a frame. */
async function longShot(shots: string, id: string): Promise<void> {
  const dir = path.join(shots, id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 90 })));
  await writeFile(path.join(dir, "clip.mp4"), "0123456789");
  await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 90 }, (_, frame) => ({ frame, t: frame / 30 }))));
}

beforeEach(async () => {
  const made = await makeProducer();
  await longShot(made.shots, "long");
  await longShot(made.shots, "other");
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const json = async (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => {
  const res = await call(method, url, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as CompositionDetail;
};
const cue = (id: string, start: number, duration: number) => ({ id, kind: "caption", start, duration, text: id, target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null });

/** "cut", made of `long` then `other`, with three captions on `long`: early (0.2–0.6), across (0.5–1.5) and late (1.5–2). */
async function cut(): Promise<CompositionDetail> {
  await json("POST", "/api/compositions", { name: "cut", shots: [{ producer: "t", shot: "long" }, { producer: "t", shot: "other" }] });
  await json("PUT", "/api/compositions/cut/cues", { slot: "long", cue: cue("early", 0.2, 0.4) });
  await json("PUT", "/api/compositions/cut/cues", { slot: "long", cue: cue("across", 0.5, 1) });
  return json("PUT", "/api/compositions/cut/cues", { slot: "long", cue: cue("late", 1.5, 0.5) });
}

const scene = (d: CompositionDetail, slot: string) => sceneOf(d.shotsInOrder, slot)!;
const top = (d: CompositionDetail) => d.shotsInOrder.map((s) => s.slot);
const kids = (d: CompositionDetail, slot: string) => sceneOf(d.shotsInOrder, slot)!.scenes!.map((s) => [s.slot, s.start, s.seconds]);
const el = (d: CompositionDetail, slot: string, id: string): CueElement => scene(d, slot).elements.find((e) => e.id === id)!;
const sceneFile = (slot: string) => readFile(path.join(store, "compositions", "cut", "compositions", `${slot}.html`), "utf8");

describe("a scene's head", () => {
  it("is trimmed into its footage: the scene starts later in its clip, its cues keep to their moment, and those trimmed out are kept hidden", async () => {
    await cut();
    const trimmed = await json("PUT", "/api/compositions/cut/scenes/long/head", { head: 1 });
    expect(scene(trimmed, "long")).toMatchObject({ head: 1, rate: 1, seconds: 2 });
    expect(scene(trimmed, "other").start).toBe(2);
    expect(await sceneFile("long")).toMatch(/<video[^>]*data-media-start="1"/);
    // The late caption is still on the moment of its footage it was on, one second earlier in the scene.
    expect(el(trimmed, "long", "late")).toMatchObject({ start: 0.5, duration: 0.5 });
    // The early one was trimmed out: kept, hidden, and where it would start.
    expect(el(trimmed, "long", "early")).toMatchObject({ start: 0, props: { hidden: "trimmed", "trimmed-from": "-0.8" } });
    // The one across the cut shows from the scene's start to its own end.
    expect(el(trimmed, "long", "across")).toMatchObject({ start: 0, duration: 0.5, props: { "trimmed-from": "-0.5" } });
    expect(el(trimmed, "long", "across").props.hidden).toBeUndefined();
    const data = (await call("GET", "/api/compositions/cut/scenes/long/data")).json();
    expect(data).toMatchObject({ clipOffset: 1, rate: 1 });

    // Let out again, every cue is as it was.
    const back = await json("PUT", "/api/compositions/cut/scenes/long/head", { head: 0 });
    expect(scene(back, "long")).toMatchObject({ head: 0, seconds: 3 });
    expect(["early", "across", "late"].map((id) => [el(back, "long", id).start, el(back, "long", id).duration, el(back, "long", id).props.hidden, el(back, "long", id).props["trimmed-from"]])).toEqual([
      [0.2, 0.4, undefined, undefined],
      [0.5, 1, undefined, undefined],
      [1.5, 0.5, undefined, undefined],
    ]);
  });

  it("can't go past its footage's end, and is one change Undo takes back", async () => {
    await cut();
    const far = await json("PUT", "/api/compositions/cut/scenes/long/head", { head: 99 });
    expect(scene(far, "long").seconds).toBeCloseTo(1 / 30, 3);
    const undone = (await call("POST", "/api/compositions/cut/undo")).json() as { composition: CompositionDetail };
    expect(scene(undone.composition, "long")).toMatchObject({ head: 0, seconds: 3 });
    expect((await call("PUT", "/api/compositions/cut/scenes/nope/head", { head: 1 })).statusCode).toBe(404);
    expect((await call("PUT", "/api/compositions/cut/scenes/long/head", { head: -1 })).statusCode).toBe(400);
  });

  it("moves the voice track and captions together when trimmed 14 s later, and restores them when let back out (753)", async () => {
    const made = await makeProducer();
    const localStore = await makeStore();
    const clipPath = path.join(path.dirname(localStore), "set30.mp4");
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=160x90:rate=30:duration=30",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=30",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      clipPath,
    ]);
    const localConfig = resolveConfig({ port: 80, store: localStore, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
    const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
    const local = await createEngine({
      config: localConfig,
      adapters: { fake: { create: () => fake } },
      commitOf: async () => null,
      transcriber: async () => ({
        model: "test",
        words: [
          { id: "w0", text: "Intro", start: 1, end: 1.8 },
          { id: "w1", text: "Punchline", start: 16, end: 16.8 },
          { id: "w2", text: "Tag", start: 18, end: 18.8 },
        ],
      }),
    });
    try {
      const req = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown, headers?: Record<string, string>) =>
        local.app.inject({ method, url, payload: payload as never, headers });
      const raw = await readFile(clipPath);
      const up = await req("POST", "/api/library/recordings?folder=gig&name=set30.mp4", raw, { "content-type": "video/mp4" });
      expect(up.statusCode, up.body).toBeLessThan(300);
      const metaDir = path.join(localStore, "library", "gig", ".meta");
      await mkdir(metaDir, { recursive: true });
      await writeFile(
        path.join(metaDir, "set30.mp4.transcript.json"),
        JSON.stringify({
          file: "gig/set30.mp4",
          engine: "parakeet",
          model: "test",
          seconds: 30,
          words: [
            { id: "w0", text: "Intro", start: 1, end: 1.8, confidence: null },
            { id: "w1", text: "Punchline", start: 16, end: 16.8, confidence: null },
            { id: "w2", text: "Tag", start: 18, end: 18.8, confidence: null },
          ],
          silences: [],
          quiets: [],
          madeAt: new Date().toISOString(),
        }),
      );
      const madeComp = await req("POST", "/api/compositions", { name: "show", title: "Show", shots: [], width: 160, height: 90 });
      expect(madeComp.statusCode, madeComp.body).toBeLessThan(300);
      const added = await req("POST", "/api/compositions/show/recordings", { recording: "gig/set30.mp4" });
      expect(added.statusCode, added.body).toBeLessThan(300);
      const before = added.json() as CompositionDetail;
      const slot = before.shotsInOrder[0]!.slot;
      const voiceBefore = before.audio.clips[0]!;
      expect(voiceBefore.start).toBe(0);
      expect(voiceBefore.mediaStart).toBe(0);
      const firstCaptionBefore = before.captions?.groups[0]?.start;
      expect(firstCaptionBefore).toBeDefined();
      const punchBefore = before.captions?.groups.find((g) => g.text.includes("Punchline"));
      expect(punchBefore).toBeDefined();

      // Trim the scene head 14 s later: video head, voice track mediaStart, and captions all move by 14 s.
      const res = await req("PUT", `/api/compositions/show/scenes/${slot}/head`, { head: 14 });
      expect(res.statusCode, res.body).toBeLessThan(300);
      const after = res.json() as CompositionDetail;
      expect(scene(after, slot)).toMatchObject({ head: 14, seconds: 16 });
      const voiceAfter = after.audio.clips[0]!;
      expect(voiceAfter.start).toBe(0);
      expect(voiceAfter.mediaStart).toBe(14);
      expect(voiceAfter.duration).toBeCloseTo(16, 1);
      // Words before 14 s are trimmed off; Punchline is now the first caption, 14 s earlier.
      expect(after.captions?.groups[0]?.text).toContain("Punchline");
      expect(punchBefore!.start - after.captions!.groups[0]!.start).toBeCloseTo(14, 2);

      // Letting the head back out to 0 restores picture, voice, and captions together.
      const restoredRes = await req("PUT", `/api/compositions/show/scenes/${slot}/head`, { head: 0 });
      expect(restoredRes.statusCode, restoredRes.body).toBeLessThan(300);
      const restored = restoredRes.json() as CompositionDetail;
      expect(scene(restored, slot)).toMatchObject({ head: 0, seconds: 30 });
      expect(restored.audio.clips[0]!.mediaStart).toBe(0);
      expect(restored.audio.clips[0]!.duration).toBeCloseTo(30, 1);
      expect(restored.captions?.groups[0]?.start).toBeCloseTo(firstCaptionBefore!, 2);
    } finally {
      await local.close();
    }
  });
});

describe("a scene's speed", () => {
  it("plays its footage faster or slower: its length and its cues' times scale, each cue on its moment", async () => {
    await cut();
    const fast = await json("PUT", "/api/compositions/cut/scenes/long/speed", { rate: 2 });
    expect(scene(fast, "long")).toMatchObject({ rate: 2, seconds: 1.5 });
    expect(scene(fast, "other").start).toBe(1.5);
    expect(await sceneFile("long")).toMatch(/<video[^>]*data-playback-rate="2"/);
    expect(el(fast, "long", "late")).toMatchObject({ start: 0.75, duration: 0.25 });
    expect((await call("GET", "/api/compositions/cut/scenes/long/data")).json()).toMatchObject({ clipOffset: 0, rate: 2 });
    // Its length still keeps within its footage: 3 s of footage at 2× is 1.5 s.
    expect(scene(await json("PUT", "/api/compositions/cut/scenes/long/length", { seconds: 9 }), "long").seconds).toBe(1.5);
    // A head trim at speed moves the cues by the footage it trims over the speed.
    const trimmed = await json("PUT", "/api/compositions/cut/scenes/long/head", { head: 1 });
    expect(scene(trimmed, "long")).toMatchObject({ head: 1, seconds: 1 });
    expect(el(trimmed, "long", "late")).toMatchObject({ start: 0.25, duration: 0.25 });
    const normal = await json("PUT", "/api/compositions/cut/scenes/long/speed", { rate: 1 });
    expect(scene(normal, "long")).toMatchObject({ rate: 1, seconds: 2 });
    expect(await sceneFile("long")).not.toContain("data-playback-rate");
    expect((await call("PUT", "/api/compositions/cut/scenes/long/speed", { rate: 20 })).statusCode).toBe(400);
  });
});

describe("a split", () => {
  it("makes two neighbours of a top-level scene, the first keeping its slot, each playing the same shot with the cues on its side", async () => {
    await cut();
    const split = await json("POST", "/api/compositions/cut/scenes/long/split", { at: 1 });
    expect(split.shotsInOrder.map((s) => [s.slot, s.start, s.seconds])).toEqual([["long", 0, 1], ["long-2", 1, 2], ["other", 3, 3]]);
    expect(scene(split, "long-2")).toMatchObject({ head: 1, shot: "long" });
    expect(scene(split, "other").start).toBe(3);
    expect(await sceneFile("long")).toContain('src="refs/shots/t/long/clip.mp4"');
    const dir = path.join(store, "compositions", "cut");
    // Both play the producer's clip where it is kept: nothing is copied, each half has only its own data track.
    expect(existsSync(path.join(dir, "shots", "long-2", "clip.mp4"))).toBe(false);
    expect(await readFile(path.join(dir, "shots", "long", "data.js"), "utf8")).toContain('window.__homestudioData["long"]');
    expect(await readFile(path.join(dir, "shots", "long-2", "data.js"), "utf8")).toContain('window.__homestudioData["long-2"]');
    const second = await sceneFile("long-2");
    expect(second).toContain('data-composition-id="long-2"');
    expect(second).toContain('window.__timelines["long-2"]');
    // The late caption plays in the second half on its moment; the early one is kept hidden there; in the first half the late one is past its end, kept.
    expect(el(split, "long-2", "long-2-late")).toMatchObject({ start: 0.5, duration: 0.5 });
    expect(el(split, "long-2", "long-2-early").props.hidden).toBe("trimmed");
    expect(el(split, "long", "late")).toMatchObject({ start: 1.5 });
    // A half splits like any scene; a scene inside a scene splits beside itself; a holder splits the scene under the cut.
    const again = await json("POST", "/api/compositions/cut/scenes/long-2/split", { at: 1 });
    expect(top(again)).toEqual(["long", "long-2", "long-2-2", "other"]);
    await json("POST", "/api/compositions/cut/scenes/group", { slots: ["long", "long-2"] });
    const inner = await json("POST", "/api/compositions/cut/scenes/long-2/split", { at: 0.5 });
    expect(kids(inner, "group").map((k) => k[0])).toEqual(["long", "long-2", "long-2-3"]);
    const onHolder = await json("POST", "/api/compositions/cut/scenes/group/split", { at: 0.5 });
    expect(kids(onHolder, "group").map((k) => k[0])).toEqual(["long", "long-3", "long-2", "long-2-3"]);
    expect(top(onHolder)).toEqual(["group", "long-2-2", "other"]);
    // Each one change: Undo five times makes it one scene again.
    for (let i = 0; i < 4; i++) await call("POST", "/api/compositions/cut/undo");
    const undone = (await call("POST", "/api/compositions/cut/undo")).json() as { composition: CompositionDetail };
    expect(undone.composition.shotsInOrder.map((s) => [s.slot, s.seconds, s.scenes])).toEqual([
      ["long", 3, undefined],
      ["other", 3, undefined],
    ]);
    expect((await call("POST", "/api/compositions/cut/scenes/long/split", { at: 0 })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/cut/scenes/long/split", { at: 3 })).statusCode).toBe(400);
  });
});

describe("a cue a split runs through", () => {
  it("plays as a piece on each side of the cut, the first ending at it, and an edit of one piece's words or look is made to both", async () => {
    await cut();
    const split = await json("POST", "/api/compositions/cut/scenes/long/split", { at: 1 });
    // across ran 0.5 to 1.5: 0.5 s before the cut, 0.5 s after it.
    expect(el(split, "long", "across")).toMatchObject({ start: 0.5, duration: 0.5 });
    expect(el(split, "long-2", "long-2-across")).toMatchObject({ start: 0, duration: 0.5 });
    expect(el(split, "long", "across").props["piece-of"]).toBeUndefined();
    expect(await sceneFile("long")).toContain('data-piece-of="across"');
    expect(await sceneFile("long-2")).toContain('data-piece-of="across"');
    // A cue on one side only is no piece.
    expect(await sceneFile("long")).not.toMatch(/id="early"[^>]*data-piece-of/);
    const edited = await json("PATCH", "/api/compositions/cut/elements", { slot: "long-2", id: "long-2-across", words: [{ part: null, text: "One line" }], props: { "text-at": "top" } });
    for (const [slot, id] of [["long", "across"], ["long-2", "long-2-across"]] as const) {
      expect(el(edited, slot, id).words[0]?.text).toBe("One line");
      expect(el(edited, slot, id).props["text-at"]).toBe("top");
    }
    // Timing stays each piece's own.
    const moved = await json("PATCH", "/api/compositions/cut/elements", { slot: "long-2", id: "long-2-across", duration: 0.4 });
    expect(el(moved, "long", "across").duration).toBe(0.5);
    expect(el(moved, "long-2", "long-2-across").duration).toBe(0.4);
    // One change each: Undo takes the duration back, then the words of both pieces.
    await call("POST", "/api/compositions/cut/undo");
    const undone = ((await call("POST", "/api/compositions/cut/undo")).json() as { composition: CompositionDetail }).composition;
    expect(el(undone, "long", "across").words[0]?.text).not.toBe("One line");
    expect(el(undone, "long-2", "long-2-across").words[0]?.text).not.toBe("One line");
    // A duplicate is a cue of its own.
    await json("POST", "/api/compositions/cut/elements/copy", { slot: "long-2", id: "long-2-across", start: 0.6 });
    expect((await sceneFile("long-2")).match(/data-piece-of="across"/g)?.length).toBe(1);
  });
});

describe("the scenes' order and cues moved together", () => {
  it("sets the order whole, and moves several cues at once, each one change", async () => {
    await cut();
    const ordered = await json("PUT", "/api/compositions/cut/order", { slots: ["other", "long"] });
    expect(ordered.shotsInOrder.map((s) => [s.slot, s.start])).toEqual([
      ["other", 0],
      ["long", 3],
    ]);
    expect((await call("PUT", "/api/compositions/cut/order", { slots: ["other"] })).statusCode).toBe(400);
    expect((await call("PUT", "/api/compositions/cut/order", { slots: ["other", "other"] })).statusCode).toBe(400);
    const moved = await json("PATCH", "/api/compositions/cut/elements/times", { edits: [{ slot: "long", id: "early", start: 1 }, { slot: "long", id: "late", start: 2, duration: 1 }] });
    expect([el(moved, "long", "early").start, el(moved, "long", "late").start, el(moved, "long", "late").duration]).toEqual([1, 2, 1]);
    const undone = (await call("POST", "/api/compositions/cut/undo")).json() as { composition: CompositionDetail; undid: string };
    expect(undone.undid).toBe("2 cues moved");
    expect([el(undone.composition, "long", "early").start, el(undone.composition, "long", "late").start]).toEqual([0.2, 1.5]);
    expect((await call("PATCH", "/api/compositions/cut/elements/times", { edits: [{ slot: "long", id: "nope", start: 1 }] })).statusCode).toBe(404);
  });
});

describe("a scene's camera track and marks across a trim", () => {
  it("keeps a keyframe trimmed out hidden, out of the track, and through the track's next edit", async () => {
    await cut();
    await json("PUT", "/api/compositions/cut/scenes/long/camera", { actions: [{ t: 0.2, do: "frame", who: "all", size: "close" }, { t: 0.4, do: "wide" }, { t: 2, do: "frame", who: "all" }] });
    const trimmed = await json("PUT", "/api/compositions/cut/scenes/long/head", { head: 1 });
    // The first was replaced by the second before the cut: hidden. The second holds across the cut: it's on from the start.
    expect(scene(trimmed, "long").camera).toEqual([
      { t: 0, do: "wide", blend: 0.4 },
      { t: 1, do: "frame", who: "all", blend: 0.4 },
    ]);
    const edited = await json("PUT", "/api/compositions/cut/scenes/long/camera", { actions: [{ t: 0, do: "wide" }, { t: 1.5, do: "frame", who: "all" }] });
    expect(scene(edited, "long").camera.map((a) => a.t)).toEqual([0, 1.5]);
    const hidden = scene(edited, "long").elements.filter((e) => e.props.camera !== undefined && e.props.hidden === "trimmed");
    expect(hidden).toHaveLength(1);
    const ids = scene(edited, "long").elements.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("a shot's marks copied in again", () => {
  it("land on their moment of the footage in a scene whose head is trimmed and played at a speed", async () => {
    await cut();
    await json("PUT", "/api/compositions/cut/scenes/long/head", { head: 1 });
    await json("PUT", "/api/compositions/cut/scenes/long/speed", { rate: 2 });
    await call("PUT", "/api/marks", { producer: "t", shot: "long", marks: [{ id: "m1", kind: "zoom", pin: { type: "range", from: 60, to: 75 }, text: "Here", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom" }] });
    const marked = await json("POST", "/api/compositions/cut/shots/long/marks", {});
    // Footage 2 s to 2.5 s, from 1 s in at 2×: scene 0.5 s for 0.25 s.
    expect(el(marked, "long", "long-m1")).toMatchObject({ start: 0.5, duration: 0.25 });
  });
});
