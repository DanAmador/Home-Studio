import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FootageCandidates, SwapAnswer } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Swapping a footage clip of an authored scene for another shot of its recipe: the shots on offer, ranked,
 * and the swap, which keeps the clip's sync moment on the same second of the composition by moving its in-point.
 */

let engine: Engine;
let store: string;
let made: { project: string; shots: string };
let fake: FakeProducer;

/** 3 s at 30 fps: the brute's damage rises at `hitAt` (a frame), none when null. */
const rowsHit = (hitAt: number | null) => Array.from({ length: 90 }, (_, frame) => ({ frame, t: frame / 30, bruteDamage: hitAt !== null && frame >= hitAt ? 3 : 0 }));

async function film(shot: string, filmedAt: string, hitAt: number | null, recipe = "range"): Promise<void> {
  const dir = path.join(made.shots, ...shot.split("/"));
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ recipe, parameters: { seconds: 3 }, commit: "def", fps: 30, width: 1920, height: 1080, frames: 90, filmedAt }));
  await writeFile(path.join(dir, "clip.mp4"), "clip");
  await writeFile(path.join(dir, "data.json"), JSON.stringify(rowsHit(hitAt)));
}

beforeEach(async () => {
  made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  // The events go on the top-level describe: the engine caches the first one it asks for.
  const events = [{ kind: "hit", label: "hit", columns: "*Damage", when: "rises", by: 0.5, detail: "+{by} damage" }];
  const parameters = [{ name: "seconds", type: { kind: "number" } }];
  fake.describe = async () =>
    ({ contract: "1", producer: "t", commit: null, recipes: [{ name: "range", about: "a range", events, needs: { ui: false, stage: null }, parameters }, { name: "turn", about: "a turn", needs: { ui: false, stage: null }, parameters }], valueTypes: [] }) as never;
  fake.catalog = async () => ({ contract: "1", producer: "t", commit: null, entries: [] }) as never;
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null });
  await film("trail/open", "2026-10-05T12:00:00.000Z", 30);
  await film("trail/open-2", "2026-10-06T12:00:00.000Z", 36);
  await film("trail/close", "2026-10-05T13:00:00.000Z", null);
  await film("other/punch", "2026-10-05T14:00:00.000Z", 21);
  await film("else/x", "2026-10-05T15:00:00.000Z", 21, "turn");
  expect((await call("POST", "/api/compositions", { name: "devlog", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);
  expect((await call("POST", "/api/experiments", { producer: "t", name: "trail", experiment: { recipe: "range", fixed: { seconds: 3 }, cases: [{ name: "open", set: {} }, { name: "close", set: {} }] } })).statusCode).toBe(200);
  expect((await call("POST", "/api/experiments", { producer: "t", name: "other", experiment: { recipe: "range", fixed: { seconds: 3 }, cases: [{ name: "punch", set: {} }] } })).statusCode).toBe(200);
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const sceneFile = () => readFile(path.join(store, "compositions", "devlog", "compositions", "open.html"), "utf8");

const scene = `<template id="open"><div id="open-root" data-composition-id="open" data-width="1920" data-height="1080" data-duration="2">
  <video id="open-v" class="clip" data-case="t:trail/open" src="refs/shots/t/trail/open/clip.mp4" data-start="0.5" data-duration="1" data-media-start="0.8" muted playsinline></video>
</div><script>(function(){window.__timelines["open"]=gsap.timeline({paused:true});})();</script></template>`;

const author = async () => expect((await call("POST", "/api/compositions/devlog/authored", { slot: "open", html: scene, seconds: 2 })).statusCode).toBe(201);
const candidates = async () => (await call("GET", "/api/compositions/devlog/scenes/open/footage/candidates?element=open-v")).json() as FootageCandidates;

describe("the shots a clip can swap to", () => {
  it("offers other films of the case, other cases of the experiment, then other experiments of the recipe, kept first, each saying if it has the sync moment", async () => {
    await author();
    const c = await candidates();
    expect(c.sync).toBe("event:hit:brute#1");
    expect(c.candidates.map((x) => [x.shot, x.group, x.hasSync, x.playing])).toEqual([
      // What the element plays comes first (ruling R19), then its case's newer films.
      ["trail/open", "case", true, true],
      ["trail/open-2", "case", true, false],
      ["trail/close", "experiment", false, false],
      ["other/punch", "recipe", true, false],
    ]);
  }, 60_000);

  it("ranks a kept film before a newer one nobody flagged, within its group", async () => {
    await author();
    expect((await call("PUT", "/api/review", { producer: "t", shot: "trail/open", flag: "kept" })).statusCode).toBe(200);
    const c = await candidates();
    expect(c.candidates.map((x) => [x.shot, x.review])).toEqual([
      ["trail/open", "kept"],
      ["trail/open-2", "new"],
      ["trail/close", "new"],
      ["other/punch", "new"],
    ]);
  }, 60_000);
});

describe("swapping a clip for another shot", () => {
  it("swaps the element to another experiment's shot, its moment kept on its second, one change Undo takes back", async () => {
    await author();
    // The authored route stamps ids on the file it writes (data-hf-id), so Undo restores the file as authored.
    const authoredFile = await sceneFile();
    const res = await call("PUT", "/api/compositions/devlog/scenes/open/footage/swap", { element: "open-v", shot: "other/punch" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json() as SwapAnswer).toMatchObject({ synced: true, note: null });
    const file = await sceneFile();
    expect(file).toContain('data-case="t:other/punch"');
    expect(file).toContain('src="refs/shots/t/other/punch/clip.mp4"');
    expect(file).toContain('data-media-start="0.5"'); // 0.8 + (0.7 − 1.0)
    expect(file).toContain('data-sync="event:hit:brute#1"');
    expect(file).toContain('data-start="0.5" data-duration="1"');
    expect(file).toContain("data-hs-alternatives=");
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(await sceneFile()).toBe(authoredFile);
  }, 60_000);

  it("swaps to a shot without the moment keeping its in-point, and says so", async () => {
    await author();
    const answer = (await call("PUT", "/api/compositions/devlog/scenes/open/footage/swap", { element: "open-v", shot: "trail/close" })).json() as SwapAnswer;
    expect(answer).toMatchObject({ synced: false, note: "The new film has no event:hit:brute#1, so its in-point stays." });
    expect(await sceneFile()).toContain('data-media-start="0.8"');
  }, 60_000);

  it("leaves a still's in-point alone and says it is in sync", async () => {
    const still = scene.replace(/<video[^>]*><\/video>/, '<img id="open-v" data-case="t:trail/open" src="refs/shots/t/trail/open/still.png" data-start="0.5" data-duration="1">');
    await writeFile(path.join(made.shots, "trail", "open", "still.png"), "png");
    await writeFile(path.join(made.shots, "other", "punch", "still.png"), "png");
    expect((await call("POST", "/api/compositions/devlog/authored", { slot: "open", html: still, seconds: 2 })).statusCode).toBe(201);
    const res = await call("PUT", "/api/compositions/devlog/scenes/open/footage/swap", { element: "open-v", shot: "other/punch" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json() as SwapAnswer).toMatchObject({ synced: true, note: null });
    const file = await sceneFile();
    expect(file).toContain('src="refs/shots/t/other/punch/still.png"');
    expect(file).not.toContain("data-media-start");
    expect(file).not.toContain("data-sync");
  }, 60_000);

  it("refuses a shot of another recipe", async () => {
    await author();
    const res = await call("PUT", "/api/compositions/devlog/scenes/open/footage/swap", { element: "open-v", shot: "else/x" });
    expect(res.statusCode, res.body).toBe(409);
  }, 60_000);
});

/** Two elements naming one case, each playing its own film of it: A the second film (hit at 1.2 s), B the first (hit at 1.0 s). */
const two = scene.replace(
  "</video>",
  '</video>\n  <video id="open-b" class="clip" data-case="t:trail/open" src="refs/shots/t/trail/open-2/clip.mp4" data-start="0.5" data-duration="1" data-media-start="1" muted playsinline></video>',
).replace('src="refs/shots/t/trail/open/clip.mp4" data-start="0.5" data-duration="1" data-media-start="0.8"', 'src="refs/shots/t/trail/open/clip.mp4" data-start="0.5" data-duration="1" data-media-start="0.8"');
const elementAttr = async (id: string, name: string) => new RegExp(`<video[^>]*\\sid="${id}"[^>]*\\s${name}="([^"]*)"`).exec(await sceneFile())?.[1];

describe("an element among others naming its case", () => {
  it("is swapped from the film it plays itself, not the first element's, and lists its own film as playing", async () => {
    // B (open-b) plays open-2 (hit 1.2 s) from 1.0 s; A (open-v), first in the file, plays open (hit 1.0 s).
    expect((await call("POST", "/api/compositions/devlog/authored", { slot: "open", html: two, seconds: 2 })).statusCode).toBe(201);
    const of = async (id: string) => ((await call("GET", `/api/compositions/devlog/scenes/open/footage/candidates?element=${id}`)).json() as FootageCandidates).candidates.filter((c) => c.playing).map((c) => c.shot);
    expect(await of("open-v")).toEqual(["trail/open"]);
    expect(await of("open-b")).toEqual(["trail/open-2"]);
    // B to the first film of its case: its hit moves from 1.2 s to 1.0 s, so its in-point from 1.0 to 0.8.
    const toOpen = await call("PUT", "/api/compositions/devlog/scenes/open/footage/swap", { element: "open-b", shot: "trail/open" });
    expect(toOpen.statusCode, toOpen.body).toBe(200);
    expect(toOpen.json() as SwapAnswer).toMatchObject({ synced: true, note: null });
    expect(await elementAttr("open-b", "data-media-start")).toBe("0.8");
    // Then to another experiment's shot (hit 0.7 s): 0.8 + (0.7 - 1.0).
    const toPunch = await call("PUT", "/api/compositions/devlog/scenes/open/footage/swap", { element: "open-b", shot: "other/punch" });
    expect(toPunch.json() as SwapAnswer).toMatchObject({ synced: true, note: null });
    expect(await elementAttr("open-b", "data-media-start")).toBe("0.5");
    expect(await elementAttr("open-v", "data-media-start")).toBe("0.8");
  }, 60_000);
});

describe("when the moment can't be kept", () => {
  it("says so for a clip that doesn't play a producer's shot", async () => {
    const copy = scene.replace('src="refs/shots/t/trail/open/clip.mp4"', 'src="shots/copy/clip.mp4" data-sync="event:hit:brute#1"');
    // The composition's own copy of a film, not a producer's shot.
    await mkdir(path.join(store, "compositions", "devlog", "shots", "copy"), { recursive: true });
    await writeFile(path.join(store, "compositions", "devlog", "shots", "copy", "clip.mp4"), "copy");
    const made = await call("POST", "/api/compositions/devlog/authored", { slot: "open", html: copy, seconds: 2 });
    expect(made.statusCode, made.body).toBe(201);
    const answer = (await call("PUT", "/api/compositions/devlog/scenes/open/footage/swap", { element: "open-v", shot: "other/punch" })).json() as SwapAnswer;
    expect(answer).toMatchObject({ synced: false, note: "#open-v doesn't play a producer's shot, so its in-point stays." });
    expect(await elementAttr("open-v", "data-media-start")).toBe("0.8");
  }, 60_000);

  it("says so for a clip with no moment to keep", async () => {
    // From 1.5 s there is no hit in the stretch it plays.
    const quiet = scene.replace('data-media-start="0.8"', 'data-media-start="1.5"');
    expect((await call("POST", "/api/compositions/devlog/authored", { slot: "open", html: quiet, seconds: 2 })).statusCode).toBe(201);
    const answer = (await call("PUT", "/api/compositions/devlog/scenes/open/footage/swap", { element: "open-v", shot: "other/punch" })).json() as SwapAnswer;
    expect(answer).toMatchObject({ synced: false, note: "This clip has no moment to keep in sync on, so its in-point stays." });
    expect(await elementAttr("open-v", "data-media-start")).toBe("1.5");
  }, 60_000);
});

describe("ranking the shots on offer", () => {
  it("lists the film it plays first as a film of its case, even where its folder places it as a case of its own", async () => {
    await film("trail/open-re", "2026-10-07T12:00:00.000Z", 33);
    const refilmed = scene.replace("trail/open/clip.mp4", "trail/open-re/clip.mp4");
    expect((await call("POST", "/api/compositions/devlog/authored", { slot: "open", html: refilmed, seconds: 2 })).statusCode).toBe(201);
    const c = await candidates();
    expect(c.candidates[0]).toMatchObject({ shot: "trail/open-re", group: "case", playing: true });
    expect(c.candidates.filter((x) => x.shot === "trail/open-re")).toHaveLength(1);
  }, 60_000);

  it("orders films newest first by the time they were filmed, whatever shape the date is written in", async () => {
    // 21:00 UTC written with an offset sorts after 22:00 UTC as text, but is the older.
    await film("trail/open-3", "2026-10-06T23:00:00+02:00", 30);
    await film("trail/open-4", "2026-10-06T22:00:00.000Z", 30);
    await author();
    const c = await candidates();
    expect(c.candidates.filter((x) => x.group === "case").map((x) => x.shot)).toEqual(["trail/open", "trail/open-4", "trail/open-3", "trail/open-2"]);
  }, 60_000);
});

describe("the edges of a swap", () => {
  it("changes nothing swapping to the film already playing", async () => {
    await author();
    const before = await sceneFile();
    const res = await call("PUT", "/api/compositions/devlog/scenes/open/footage/swap", { element: "open-v", shot: "trail/open" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json() as SwapAnswer).toMatchObject({ synced: true, note: null });
    expect(await sceneFile()).toBe(before);
  }, 60_000);

  it("is a 404 for a shot that doesn't exist, before any talk of recipes", async () => {
    await author();
    const res = await call("PUT", "/api/compositions/devlog/scenes/open/footage/swap", { element: "open-v", shot: "trail/nothing" });
    expect(res.statusCode, res.body).toBe(404);
  }, 60_000);
});

describe("a format's pass of a case", () => {
  it("is never on offer to swap to, and a swap to it is refused", async () => {
    // The tall passes of trail/open and other/punch, filmed through the experiments' tall views beside their cases.
    await film("trail/open-in-tall", "2026-10-08T12:00:00.000Z", 30);
    await film("trail/open-in-tall-2", "2026-10-09T12:00:00.000Z", 30);
    await film("other/punch-in-square", "2026-10-08T12:00:00.000Z", 21);
    await author();
    const c = await candidates();
    expect(c.candidates.map((x) => x.shot)).toEqual(["trail/open", "trail/open-2", "trail/close", "other/punch"]);
    const before = await sceneFile();
    for (const shot of ["trail/open-in-tall", "trail/open-in-tall-2", "other/punch-in-square"]) {
      const res = await call("PUT", "/api/compositions/devlog/scenes/open/footage/swap", { element: "open-v", shot });
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json().message).toBe(`${shot} is a format's pass of ${shot.startsWith("trail") ? "open" : "punch"}, not a shot to cut with.`);
    }
    expect(await sceneFile()).toBe(before);
  }, 60_000);
});

describe("a producer that hasn't described its recipes yet", () => {
  /** The engine started again on the same store, its producer not answering a describe (a game's Editor still loading). */
  async function restartUndescribed(): Promise<void> {
    await engine.close();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
    fake.describe = () => new Promise(() => undefined);
    engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null });
  }

  it("reads the composition and a clip's candidates without waiting on it, and refuses a swap saying so, not calling the shot another recipe's", async () => {
    // A second clip plays a film of a case no experiment saves (else/x): its recipe is read off the film once the producer says what it is.
    const both = scene.replace("</video>", '</video>\n  <video id="open-x" class="clip" src="refs/shots/t/else/x/clip.mp4" data-start="0" data-duration="1" muted playsinline></video>');
    expect((await call("POST", "/api/compositions/devlog/authored", { slot: "open", html: both, seconds: 2 })).statusCode).toBe(201);
    await restartUndescribed();
    let t = Date.now();
    const detail = (await call("GET", "/api/compositions/devlog")).json() as { shotsInOrder: { slot: string; footage?: { ref: string; recipe: string | null; values: unknown; elements: { sync?: string }[] }[] }[] };
    expect(Date.now() - t).toBeLessThan(4000);
    const footage = detail.shotsInOrder.find((s) => s.slot === "open")!.footage!;
    // The saved case keeps its experiment's recipe; the unsaved one has none yet, its values still the film's. No clip has a default moment.
    expect(footage.map((f) => [f.ref, f.recipe, f.values])).toEqual([
      ["t:trail/open", "range", { seconds: 3 }],
      ["t:else/x", null, { seconds: 3 }],
    ]);
    expect(footage.flatMap((f) => f.elements.map((e) => e.sync))).toEqual([undefined, undefined]);
    t = Date.now();
    const res = await call("GET", "/api/compositions/devlog/scenes/open/footage/candidates?element=open-v");
    expect(res.statusCode, res.body).toBe(200);
    expect(Date.now() - t).toBeLessThan(4000);
    expect((res.json() as FootageCandidates).sync).toBeNull();
    const swap = await call("PUT", "/api/compositions/devlog/scenes/open/footage/swap", { element: "open-v", shot: "other/punch" });
    expect(swap.statusCode, swap.body).toBe(409);
    expect(swap.json().message).toContain("can't describe range now");
    expect(swap.json().message).not.toContain("another recipe");
  }, 60_000);
});
