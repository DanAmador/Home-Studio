import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { sceneOf } from "@homestudio/contract/scenes";
import { resolveConfig } from "../src/config";
import { type CompositionRecord, hashOf, type ShotRecord } from "../src/compositions/record";
import { holderRecord, leafUnder, prune, resum, sceneIn, takenSlots } from "../src/compositions/tree";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * Scenes made of scenes: a holding scene's file hosts its scenes end to end, the way `index.html` hosts the
 * top level, and Group, Ungroup, Split, the retimes, a range cut and the anchors act on the tree, each one
 * change that Undo takes back.
 */

let engine: Engine;
let store: string;
let sounds: string;

/** "One two three." from 0 s, "Four five six seven." from 2 s, as anchors.test.ts hears them. */
const WORDS = [
  { id: "w0", text: "One", start: 0, end: 0.3 },
  { id: "w1", text: "two", start: 0.4, end: 0.7 },
  { id: "w2", text: "three.", start: 0.8, end: 1.1 },
  { id: "w3", text: "Four", start: 2.0, end: 2.3 },
  { id: "w4", text: "five", start: 2.4, end: 2.7 },
  { id: "w5", text: "six", start: 2.8, end: 3.1 },
  { id: "w6", text: "seven.", start: 3.2, end: 3.5 },
];

beforeAll(async () => {
  sounds = path.join(path.dirname(await makeStore()), "sounds");
  await mkdir(sounds, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=5:c=pink:a=0.5:r=48000", "-ac", "1", path.join(sounds, "voice.wav")]);
}, 60_000);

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
  for (const id of ["a", "b", "c", "long", "other"]) await longShot(made.shots, id);
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: WORDS }) });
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
const undo = async () => ((await call("POST", "/api/compositions/cut/undo")).json() as { composition: CompositionDetail }).composition;

/** "cut", made of `a`, `b` and `c`, three seconds each. */
const cut = () => json("POST", "/api/compositions", { name: "cut", shots: ["a", "b", "c"].map((shot) => ({ producer: "t", shot })) });
const top = (d: CompositionDetail) => d.shotsInOrder.map((s) => s.slot);
const kids = (d: CompositionDetail, slot: string) => sceneOf(d.shotsInOrder, slot)!.scenes!.map((s) => [s.slot, s.start, s.seconds]);
const sceneFile = (slot: string) => readFile(path.join(store, "compositions", "cut", "compositions", `${slot}.html`), "utf8");

describe("a record's tree", () => {
  const leaf = (slot: string, seconds: number): ShotRecord => ({ slot, producer: "t", shot: slot, recipe: null, seconds, fps: 30, width: 1920, height: 1080, filmedAt: null, marksHash: hashOf([]) });
  const made = () => {
    const x = leaf("x", 2);
    const y = leaf("y", 3);
    const g = holderRecord("g", [x, y], { width: 1920, height: 1080 });
    const record: CompositionRecord = { version: 1, name: "cut", createdAt: "", shots: [leaf("a", 1), g, leaf("z", 1)] };
    return { record, g, x, y };
  };

  it("finds the leaf playing a moment of a holder, prunes the holders left empty and sums the holders again", () => {
    const { record, g, y } = made();
    expect(g).toMatchObject({ slot: "g", producer: "", shot: "", recipe: null, seconds: 5, fps: 30, filmedAt: null });
    expect(leafUnder(g, 2.5)).toEqual({ leaf: y, at: 0.5, path: ["g"] });
    expect(leafUnder(g, 0)).toMatchObject({ leaf: { slot: "x" }, at: 0 });
    // Past its end, the last leaf at its end.
    expect(leafUnder(g, 9)).toMatchObject({ leaf: { slot: "y" }, at: 3 });
    expect(sceneIn(record, "y", "cut")).toMatchObject({ index: 1, path: ["g"] });
    expect(takenSlots(record, ["far"])).toEqual(["a", "g", "x", "y", "z", "far"]);
    y.scenes = [];
    expect(prune(record)).toEqual(["y"]);
    resum(record);
    expect(g.seconds).toBe(2);
    expect(() => sceneIn(record, "nope", "cut")).toThrow(expect.objectContaining({ status: 404 }));
  });

  it("takes out a holder its last scene left with it", () => {
    const { record, g } = made();
    g.scenes = [holderRecord("h", [], { width: 1, height: 1 })];
    expect(prune(record)).toEqual(["h", "g"]);
    expect(record.shots.map((s) => s.slot)).toEqual(["a", "z"]);
  });
});

describe("group", () => {
  it("groups neighbours into one holding scene, one change", async () => {
    await cut();
    await json("PUT", "/api/compositions/cut/scenes/a/copy", { title: "Opening" });
    const g = await json("POST", "/api/compositions/cut/scenes/group", { slots: ["a", "b"] });
    expect(top(g)).toEqual(["group", "c"]);
    expect(kids(g, "group")).toEqual([["a", 0, 3], ["b", 3, 3]]);
    expect(sceneOf(g.shotsInOrder, "group")).toMatchObject({ start: 0, seconds: 6, copy: { title: "Opening…" } });
    expect(sceneOf(g.shotsInOrder, "b")).toMatchObject({ start: 3, path: ["group"] });
    expect(sceneOf(g.shotsInOrder, "c")).toMatchObject({ start: 6, seconds: 3 });
    // A scene inside keeps what its host said of it, in the holder's file now.
    expect(sceneOf(g.shotsInOrder, "a")!.copy.title).toBe("Opening");
    const file = await sceneFile("group");
    expect(file).toMatch(/data-composition-src="compositions\/a\.html"[^>]*style="position: absolute; inset: 0;"/);
    expect(file).toContain('window.__timelines["group"]');
    expect(await readFile(path.join(store, "compositions/cut/index.html"), "utf8")).not.toContain('data-composition-src="compositions/a.html"');
    expect(top(await undo())).toEqual(["a", "b", "c"]);
    expect(existsSync(path.join(store, "compositions/cut/compositions/group.html"))).toBe(false);
    expect((await call("POST", "/api/compositions/cut/scenes/group", { slots: ["a", "c"] })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/cut/scenes/group", { slots: ["a"] })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/cut/scenes/group", { slots: ["b", "a"] })).statusCode).toBe(400);
  });

  it("groups inside a group and names it apart", async () => {
    await cut();
    const g = await json("POST", "/api/compositions/cut/scenes/group", { slots: ["a", "b"], title: "Both" });
    expect(sceneOf(g.shotsInOrder, "group")!.copy.title).toBe("Both");
    const inner = await json("POST", "/api/compositions/cut/scenes/group", { slots: ["a", "b"] });
    expect(kids(inner, "group")).toEqual([["group-2", 0, 6]]);
    expect(kids(inner, "group-2")).toEqual([["a", 0, 3], ["b", 3, 3]]);
    expect(sceneOf(inner.shotsInOrder, "b")).toMatchObject({ start: 3, path: ["group", "group-2"] });
    expect(await sceneFile("group")).toContain('data-composition-src="compositions/group-2.html"');
  });

  it("moves the first scene's anchor to the group's host and lets the others go, saying so", async () => {
    await cut();
    const index = path.join(store, "compositions/cut/index.html");
    const html = await readFile(index, "utf8");
    await writeFile(index, html.replace('data-composition-id="b"', 'data-composition-id="b" data-anchor="moment:a/x/start"').replace('data-composition-id="c"', 'data-composition-id="c" data-anchor="moment:a/y/start"'));
    await json("POST", "/api/compositions/cut/scenes/group", { slots: ["b", "c"] });
    const after = await readFile(index, "utf8");
    expect(after).toMatch(/<div[^>]*id="group"[^>]*data-anchor="moment:a\/x\/start"|<div[^>]*data-anchor="moment:a\/x\/start"[^>]*id="group"/);
    expect(after).not.toContain("moment:a/y/start");
    expect(await sceneFile("group")).not.toContain("data-anchor");
    expect((await call("GET", "/api/compositions/cut/undo")).json()).toMatchObject({ next: expect.stringContaining("let go of c's anchor") });
  });
});

describe("ungroup", () => {
  it("lifts a holder's scenes into its place and takes its file away, one change", async () => {
    await cut();
    await json("PUT", "/api/compositions/cut/scenes/b/copy", { title: "Middle" });
    await json("POST", "/api/compositions/cut/scenes/group", { slots: ["a", "b"] });
    const u = await json("POST", "/api/compositions/cut/scenes/group/ungroup");
    expect(u.shotsInOrder.map((s) => [s.slot, s.start])).toEqual([["a", 0], ["b", 3], ["c", 6]]);
    expect(sceneOf(u.shotsInOrder, "b")!.path).toBeUndefined();
    // Its host in index.html again, saying what it said inside.
    expect(sceneOf(u.shotsInOrder, "b")!.copyOf.scene.title).toBe("Middle");
    expect(existsSync(path.join(store, "compositions/cut/compositions/group.html"))).toBe(false);
    expect(top(await undo())).toEqual(["group", "c"]);
    expect(existsSync(path.join(store, "compositions/cut/compositions/group.html"))).toBe(true);
    expect((await call("POST", "/api/compositions/cut/scenes/c/ungroup")).statusCode).toBe(409);
    expect((await call("POST", "/api/compositions/cut/scenes/nope/ungroup")).statusCode).toBe(404);
  });
});

describe("a split of a top-level scene", () => {
  it("keeps the comments and moment anchors on the scene with its first half, and Undo makes it one again", async () => {
    await json("POST", "/api/compositions", { name: "cut", shots: ["long", "other"].map((shot) => ({ producer: "t", shot })) });
    await json("PUT", "/api/compositions/cut/cues", { slot: "long", cue: { id: "late", kind: "caption", start: 1.5, duration: 0.5, text: "late", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null } });
    const pinned = await call("POST", "/api/compositions/cut/comments", { words: "Tighter", start: 0.5, element: { slot: "long", id: "late" } });
    expect(pinned.statusCode, pinned.body).toBeLessThan(300);
    // `other`'s start held to a moment of `long`, and a cue's end too.
    const index = path.join(store, "compositions/cut/index.html");
    await writeFile(index, (await readFile(index, "utf8")).replace('data-composition-id="other"', 'data-composition-id="other" data-anchor="moment:long/beat-1/start+0"'));
    const otherFile = path.join(store, "compositions/cut/compositions/other.html");
    await writeFile(otherFile, (await readFile(otherFile, "utf8")).replace(/<video /, '<video data-anchor-end="moment:long/beat-1/end+0" '));
    // Committed with a change of their own, so the split's Undo comes back to them.
    await json("PUT", "/api/compositions/cut/scenes/other/copy", { title: "Other" });

    const split = await json("POST", "/api/compositions/cut/scenes/long/split", { at: 1 });
    expect(split.shotsInOrder.map((s) => [s.slot, s.seconds, s.scenes])).toEqual([["long", 1, undefined], ["long-2", 2, undefined], ["other", 3, undefined]]);
    const comments = (await call("GET", "/api/compositions/cut/comments")).json() as { comments: { element?: unknown }[] };
    expect(comments.comments[0]!.element).toEqual({ slot: "long", id: "late" });
    expect(await readFile(index, "utf8")).toContain('data-anchor="moment:long/beat-1/start+0"');
    expect(await readFile(otherFile, "utf8")).toContain('data-anchor-end="moment:long/beat-1/end+0"');
    expect(existsSync(path.join(store, "compositions/cut/shots/long/data.js"))).toBe(true);

    const back = await undo();
    expect(existsSync(path.join(store, "compositions/cut/shots/long/data.js"))).toBe(true);
    expect(sceneOf(back.shotsInOrder, "long")).toMatchObject({ head: 0, seconds: 3 });
    expect(sceneOf(back.shotsInOrder, "long")!.scenes).toBeUndefined();
    const again = (await call("GET", "/api/compositions/cut/comments")).json() as { comments: { element?: unknown }[] };
    expect(again.comments[0]!.element).toEqual({ slot: "long", id: "late" });
    expect(await readFile(index, "utf8")).toContain('data-anchor="moment:long/beat-1/start+0"');
    expect(await readFile(otherFile, "utf8")).toContain('data-anchor-end="moment:long/beat-1/end+0"');
    // The scene plays as it did, its footage and data where they were.
    expect(await sceneFile("long")).toContain("<video");
    expect((await call("GET", "/api/compositions/cut/scenes/long/data")).json()).toMatchObject({ clipOffset: 0, rate: 1 });
  });
});

describe("retiming at any depth", () => {
  it("trims a holder's head on its first scene and its end on its last, refuses its speed, orders a level, moves a subtree and prunes an emptied holder, each one change", async () => {
    await json("POST", "/api/compositions", { name: "cut", shots: ["long", "other"].map((shot) => ({ producer: "t", shot })) });
    await json("POST", "/api/compositions/cut/scenes/long/split", { at: 1 });
    await json("POST", "/api/compositions/cut/scenes/group", { slots: ["long", "long-2"] });
    const head = await json("PUT", "/api/compositions/cut/scenes/group/head", { head: 0.5 });
    expect(kids(head, "group")).toEqual([["long", 0, 0.5], ["long-2", 0.5, 2]]);
    expect(sceneOf(head.shotsInOrder, "other")!.start).toBe(2.5);
    const length = await json("PUT", "/api/compositions/cut/scenes/group/length", { seconds: 2 });
    expect(sceneOf(length.shotsInOrder, "long-2")!.seconds).toBe(1.5);
    expect(sceneOf(length.shotsInOrder, "group")!.seconds).toBe(2);
    expect((await call("PUT", "/api/compositions/cut/scenes/group/speed", { rate: 2 })).statusCode).toBe(409);
    // A scene at depth takes its own speed.
    const fast = await json("PUT", "/api/compositions/cut/scenes/long-2/speed", { rate: 2 });
    expect(kids(fast, "group")).toEqual([["long", 0, 0.5], ["long-2", 0.5, 0.75]]);
    const inner = await json("PUT", "/api/compositions/cut/order", { slots: ["long-2", "long"], in: "group" });
    expect(kids(inner, "group").map((k) => k[0])).toEqual(["long-2", "long"]);
    expect((await call("PUT", "/api/compositions/cut/order", { slots: ["long-2"], in: "group" })).statusCode).toBe(400);
    expect((await call("PUT", "/api/compositions/cut/order", { slots: ["long-2", "long"], in: "other" })).statusCode).toBe(404);
    const outer = await json("PUT", "/api/compositions/cut/order", { slots: ["other", "group"] });
    expect(sceneOf(outer.shotsInOrder, "group")).toMatchObject({ start: 3, seconds: 1.25 });
    expect(kids(outer, "group")).toEqual([["long-2", 0, 0.75], ["long", 0.75, 0.5]]);
    const moved = await json("POST", "/api/compositions/cut/shots/long/move", { to: 0 });
    expect(kids(moved, "group").map((k) => k[0])).toEqual(["long", "long-2"]);
    await json("DELETE", "/api/compositions/cut/shots/long");
    const gone = await json("DELETE", "/api/compositions/cut/shots/long-2");
    expect(top(gone)).toEqual(["other"]);
    expect(existsSync(path.join(store, "compositions/cut/compositions/group.html"))).toBe(false);
    expect(existsSync(path.join(store, "compositions/cut/compositions/long-2.html"))).toBe(false);
    expect((await call("DELETE", "/api/compositions/cut/shots/other")).statusCode).toBe(409);
    // Undo steps back one change at a time.
    expect(kids(await undo(), "group").map((k) => k[0])).toEqual(["long-2"]);
    expect(kids(await undo(), "group").map((k) => k[0])).toEqual(["long", "long-2"]);
    expect(kids(await undo(), "group").map((k) => k[0])).toEqual(["long-2", "long"]);
    expect(top(await undo())).toEqual(["group", "other"]);
    expect(kids(await undo(), "group").map((k) => k[0])).toEqual(["long", "long-2"]);
    expect(kids(await undo(), "group")).toEqual([["long", 0, 0.5], ["long-2", 0.5, 1.5]]);
    expect(kids(await undo(), "group")).toEqual([["long", 0, 0.5], ["long-2", 0.5, 2]]);
    expect(kids(await undo(), "group")).toEqual([["long", 0, 1], ["long-2", 1, 2]]);
  });

  it("removes a whole holder with its scenes' files", async () => {
    await cut();
    await json("POST", "/api/compositions/cut/scenes/group", { slots: ["a", "b"] });
    const gone = await json("DELETE", "/api/compositions/cut/shots/group");
    expect(gone.shotsInOrder.map((s) => [s.slot, s.start])).toEqual([["c", 0]]);
    for (const f of ["group", "a", "b"]) expect(existsSync(path.join(store, `compositions/cut/compositions/${f}.html`))).toBe(false);
    expect(top(await undo())).toEqual(["group", "c"]);
  });
});

describe("a range cut across a holder's edge (review focus 5)", () => {
  const cutRange = (start: number, end: number) => json("POST", "/api/compositions/cut/range/cut", { start, end });

  it("is planned on the leaves, splits a leaf beside itself, and takes an emptied holder out in the same change", async () => {
    await cut();
    await json("POST", "/api/compositions/cut/scenes/group", { slots: ["a", "b"] });
    const across = await cutRange(2.5, 3.5);
    expect(kids(across, "group")).toEqual([["a", 0, 2.5], ["b", 2.5, 2.5]]);
    expect(sceneOf(across.shotsInOrder, "c")!.start).toBe(5);

    await undo();
    const all = await cutRange(0, 6);
    expect(top(all)).toEqual(["c"]);
    expect(existsSync(path.join(store, "compositions/cut/compositions/group.html"))).toBe(false);
    expect(top(await undo())).toEqual(["group", "c"]);

    const inside = await cutRange(1, 2);
    expect(top(inside)).toEqual(["group", "c"]);
    expect(kids(inside, "group")).toEqual([["a", 0, 1], ["a-2", 1, 1], ["b", 2, 3]]);
    expect((await call("POST", "/api/compositions/cut/range/cut", { start: 0, end: 9 })).statusCode).toBe(409);
  });
});

describe("anchors across a holder (review focus 3)", () => {
  /** "cut" with `a` and `b` grouped and the voice from 4.2 s: "One" at 4.2 s, "six" at 7 s. */
  async function voiced(): Promise<CompositionDetail> {
    await cut();
    await json("POST", "/api/compositions/cut/scenes/group", { slots: ["a", "b"] });
    await json("PATCH", "/api/compositions/cut/audio/tracks/1", { voice: true });
    const res = await engine.app.inject({ method: "POST", url: "/api/compositions/cut/audio/files?name=voice.wav&track=1&start=4.2", payload: await readFile(path.join(sounds, "voice.wav")), headers: { "content-type": "audio/wav" } });
    expect(res.statusCode, res.body).toBeLessThan(300);
    for (let i = 0; i < 200; i++) {
      const d = await json("GET", "/api/compositions/cut");
      if (d.audio.files.find((f) => f.file === "voice.wav")?.transcript.state === "done") return d;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("The transcript never settled.");
  }
  const near = (actual: number | undefined, expected: number) => expect(Math.abs((actual ?? NaN) - expected), `${actual} is not ${expected}`).toBeLessThan(0.01);

  it("lands a scene's start after a holder on its last scene, holds that one's last frame, and places a cue at depth by its scene's start", async () => {
    await voiced();
    const held = await json("PUT", "/api/compositions/cut/anchors", { slot: "c", word: "voice:w5", edge: "start" });
    near(sceneOf(held.shotsInOrder, "c")!.start, 7);
    near(sceneOf(held.shotsInOrder, "b")!.seconds, 4);
    near(sceneOf(held.shotsInOrder, "a")!.seconds, 3);
    near(sceneOf(held.shotsInOrder, "group")!.seconds, 7);
    near(sceneOf(held.shotsInOrder, "group")!.hold, 1);
    expect(sceneOf(held.shotsInOrder, "c")!.anchor).toMatchObject({ word: "voice:w5", flag: null });
    expect(await sceneFile("b")).toMatch(/data-duration="4"/);

    await json("PUT", "/api/compositions/cut/cues", { slot: "b", cue: { id: "b-say", kind: "caption", start: 0, duration: 0.5, text: "Say", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null } });
    const cue = await json("PUT", "/api/compositions/cut/anchors", { slot: "b", id: "b-say", word: "voice:w0", edge: "start" });
    const say = sceneOf(cue.shotsInOrder, "b")!.elements.find((e) => e.id === "b-say")!;
    near(say.start, 1.2);
    expect(say.anchor).toMatchObject({ word: "voice:w0", flag: null });
    near(say.anchor!.at ?? undefined, 4.2);

    // Each one change.
    near(sceneOf((await undo()).shotsInOrder, "b")!.elements.find((e) => e.id === "b-say")!.start, 0);
    const back = await undo();
    expect(sceneOf(back.shotsInOrder, "b")!.elements.some((e) => e.id === "b-say")).toBe(false);
    const free = await undo();
    near(sceneOf(free.shotsInOrder, "b")!.seconds, 3);
    near(sceneOf(free.shotsInOrder, "c")!.start, 6);
    expect(sceneOf(free.shotsInOrder, "group")!.hold).toBeUndefined();
  });
});

describe("adds at depth, a clip's copy and the tools", () => {
  it("adds shots inside a holder, writes a scene's copy on its host there, and offers group_scenes and ungroup_scene", async () => {
    await cut();
    await json("POST", "/api/compositions/cut/scenes/group", { slots: ["a", "b"] });
    const added = await json("POST", "/api/compositions/cut/shots", { shots: [{ producer: "t", shot: "c" }], in: "group" });
    expect(kids(added, "group").map((k) => [k[0], k[1]])).toEqual([["a", 0], ["b", 3], ["c-2", 6]]);
    expect(top(added)).toEqual(["group", "c"]);
    expect(sceneOf(added.shotsInOrder, "c")!.start).toBe(9);
    expect((await call("POST", "/api/compositions/cut/shots", { shots: [{ producer: "t", shot: "c" }], in: "c" })).statusCode).toBe(404);

    const titled = await json("PUT", "/api/compositions/cut/scenes/b/copy", { title: "Mid" });
    expect(sceneOf(titled.shotsInOrder, "b")!.copy.title).toBe("Mid");
    expect(await sceneFile("group")).toContain('data-clip-title="Mid"');

    const tools = engine.operations.routes().map((r) => r.tool).filter(Boolean);
    expect(tools).toEqual(expect.arrayContaining(["group_scenes", "ungroup_scene"]));
    const listed = await engine.app.inject({
      method: "POST",
      url: "/mcp/compose",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    const names = (listed.json().result.tools as { name: string }[]).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["group_scenes", "ungroup_scene"]));
  });
});
