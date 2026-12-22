import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, SceneChoices } from "@homestudio/contract/api";
import { sceneOf } from "@homestudio/contract/scenes";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * A scene's other films and cases as choices that only build on top (scenes made of scenes, D): a leaf
 * keeps the film it was made with, every other one it is given is a reference beside it, choosing one
 * repoints its footage and data, switching back puts its file back exactly, and nothing of the
 * producer's, or of another composition, changes.
 */

let engine: Engine;
let store: string;
let shots: string;

/** A shot of three seconds at 30 fps, its data track a row a frame, filmed at `at`. */
async function longShot(id: string, at: string): Promise<void> {
  const dir = path.join(shots, ...id.split("/"));
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 90, filmedAt: at })));
  await writeFile(path.join(dir, "clip.mp4"), `clip of ${id}`);
  await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 90 }, (_, frame) => ({ frame, t: frame / 30, id }))));
}

beforeEach(async () => {
  const made = await makeProducer();
  shots = made.shots;
  await longShot("trail/open", "2026-10-01T10:00:00.000Z");
  await longShot("trail/close", "2026-10-02T10:00:00.000Z");
  await longShot("trail/open-2", "2026-10-03T10:00:00.000Z");
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  fake.describe = async () =>
    ({ contract: "1", producer: "t", commit: null, recipes: [{ name: "range", about: "a range", needs: { ui: false, stage: null }, parameters: [{ name: "seconds", type: { kind: "number" } }, { name: "title", type: { kind: "text" } }] }], valueTypes: [] }) as never;
  fake.catalog = async () => ({ contract: "1", producer: "t", commit: null, entries: [] }) as never;
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null });
  expect((await call("POST", "/api/experiments", { producer: "t", name: "trail", experiment: { recipe: "range", fixed: { seconds: 2 }, cases: [{ name: "open", set: { title: "OPEN" } }, { name: "close", set: { title: "CLOSE" } }] } })).statusCode).toBe(200);
  await json("POST", "/api/compositions", { name: "pick", shots: [{ producer: "t", shot: "trail/open" }] });
  // Its scene notes the case it was filmed from, trail/open, as a scene added from an experiment's film does.
  const file = path.join(store, "compositions", "pick", "composition.json");
  const record = JSON.parse(await readFile(file, "utf8")) as { shots: { slot: string; case?: unknown }[] };
  record.shots.find((s) => s.slot === "open")!.case = { experiment: "trail", case: "open" };
  // Written straight into its file: the engine records it as a change made outside before its next edit.
  await writeFile(file, `${JSON.stringify(record, null, 2)}\n`);
  // Saving the experiment checks it with the producer, slow on a loaded machine.
}, 60_000);

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const json = async <T = CompositionDetail>(method: "GET" | "PUT" | "POST", url: string, payload?: unknown): Promise<T> => {
  const res = await call(method, url, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
};

describe("a scene's choices of footage", () => {
  it("reads what it holds, the one playing, and the other films of its case and the newest of each other case on offer", async () => {
    const choices = await json<SceneChoices>("GET", "/api/compositions/pick/scenes/open/alternatives");
    expect(choices.alternatives.map((a) => a.shot)).toEqual(["trail/open"]);
    expect(choices.alternatives[0]).toMatchObject({ producer: "t", case: { experiment: "trail", case: "open" } });
    expect(choices.playing).toBe(0);
    expect(choices.offered.map((a) => a.shot)).toEqual(["trail/open-2", "trail/close"]);
    expect(choices.offered[1]).toMatchObject({ case: { experiment: "trail", case: "close" }, filmedAt: "2026-10-02T10:00:00.000Z" });
  });

  it("refuses a scene that plays no producer footage, and one that isn't there", async () => {
    await json("POST", "/api/compositions/pick/authored", { slot: "made", html: `<template id="made"><div id="made-root" data-composition-id="made" data-width="1920" data-height="1080"></div></template>`, seconds: 1 });
    const authored = await call("GET", "/api/compositions/pick/scenes/made/alternatives");
    expect(authored.statusCode).toBe(409);
    expect(authored.json().message).toContain("plays no producer footage");
    expect((await call("GET", "/api/compositions/pick/scenes/nope/alternatives")).statusCode).toBe(404);
    // Its lint runs HyperFrames' CLI, slow on a loaded machine.
  }, 120_000);
});

const sceneFile = (slot: string, name = "pick") => readFile(path.join(store, "compositions", name, "compositions", `${slot}.html`), "utf8");
const dataJs = (slot: string) => readFile(path.join(store, "compositions", "pick", "shots", slot, "data.js"), "utf8");
/** Every file under a folder with what it holds, by its path there. */
async function listing(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    out[path.relative(dir, file)] = await readFile(file, "utf8");
  }
  return out;
}

describe("choosing a scene's footage", () => {
  it("adds a film beside the one it was made with by reference, plays it, switches back to the file exactly, and Undo and Redo bring its data along (Review focus 4)", async () => {
    // Another composition playing the same film: nothing it refers to may change.
    await json("POST", "/api/compositions", { name: "other", shots: [{ producer: "t", shot: "trail/open" }] });
    const otherBefore = await listing(path.join(store, "compositions", "other"));
    const producerBefore = await listing(shots);
    const before = await sceneFile("open");
    expect(before).toContain('src="refs/shots/t/trail/open/clip.mp4"');

    const added = await json("POST", "/api/compositions/pick/scenes/open/alternatives", { shot: "trail/close", play: true });
    expect(sceneOf(added.shotsInOrder, "open")).toMatchObject({ playing: 1, alternatives: [{ shot: "trail/open" }, { shot: "trail/close", case: { experiment: "trail", case: "close" } }] });
    expect(sceneOf(added.shotsInOrder, "open")).toMatchObject({ seconds: 3, head: 0, rate: 1 });
    expect(await sceneFile("open")).toContain('src="refs/shots/t/trail/close/clip.mp4"');
    expect((await dataJs("open")).split("\n")[0]).toBe("/* film t/trail/close */");
    expect(await dataJs("open")).toContain('"id":"trail/close"');
    expect(added.footage.find((f) => f.shot === "open")!.case).toEqual({ experiment: "trail", case: "close" });
    // A reference: nothing is copied into the composition, and the producer's folder is as it was.
    expect(existsSync(path.join(store, "compositions", "pick", "shots", "open", "clip.mp4"))).toBe(false);
    expect(await listing(shots)).toEqual(producerBefore);

    await json("PUT", "/api/compositions/pick/scenes/open/alternatives/playing", { playing: 0 });
    expect(await sceneFile("open")).toBe(before);
    expect((await dataJs("open")).split("\n")[0]).toBe("/* film t/trail/open */");

    await json("POST", "/api/compositions/pick/undo");
    expect((await dataJs("open")).split("\n")[0]).toBe("/* film t/trail/close */");
    expect(await sceneFile("open")).toContain("trail/close/clip.mp4");
    await json("POST", "/api/compositions/pick/redo");
    expect((await dataJs("open")).split("\n")[0]).not.toContain("trail/close");
    expect(await sceneFile("open")).toBe(before);

    expect((await call("PUT", "/api/compositions/pick/scenes/open/alternatives/playing", { playing: 5 })).statusCode).toBe(400);
    expect((await call("POST", "/api/compositions/pick/scenes/open/alternatives", { shot: "exp/a" })).statusCode).toBe(409);
    expect((await call("POST", "/api/compositions/pick/scenes/open/alternatives", { shot: "trail/nope" })).statusCode).toBe(404);

    // The old "use newer" of a filmed scene adds the film beside the ones it holds and plays it.
    const used = await json("PUT", "/api/compositions/pick/footage/open", { shot: "trail/open-2" });
    expect(sceneOf(used.shotsInOrder, "open")).toMatchObject({ playing: 2, alternatives: [{ shot: "trail/open" }, { shot: "trail/close" }, { shot: "trail/open-2" }] });
    expect(await sceneFile("open")).toContain('src="refs/shots/t/trail/open-2/clip.mp4"');
    // Added again, a film it holds is chosen, not held twice.
    const again = await json("POST", "/api/compositions/pick/scenes/open/alternatives", { shot: "trail/close", play: true });
    expect(sceneOf(again.shotsInOrder, "open")).toMatchObject({ playing: 1 });
    expect(sceneOf(again.shotsInOrder, "open")!.alternatives).toHaveLength(3);

    // Undone back past the first add, it plays the film it was made with, data and all.
    for (let i = 0; i < 4; i++) await json("POST", "/api/compositions/pick/undo");
    expect(sceneOf((await json("GET", "/api/compositions/pick")).shotsInOrder, "open")!.alternatives).toBeUndefined();
    expect(await sceneFile("open")).toBe(before);
    expect(await dataJs("open")).toContain('"id":"trail/open"');

    expect(await listing(shots)).toEqual(producerBefore);
    expect(await listing(path.join(store, "compositions", "other"))).toEqual(otherBefore);
  }, 60_000);
});

describe("a linked element's case", () => {
  /** An authored scene playing case trail/open's film in two elements. */
  const tour = `<template id="tour">
  <div id="tour-root" data-composition-id="tour" data-width="1920" data-height="1080">
    <video id="v1" class="clip" data-case="t:trail/open" src="refs/shots/t/trail/open/clip.mp4" data-start="0" data-duration="1" muted playsinline></video>
    <video id="v2" class="clip" data-case="t:trail/open" src="refs/shots/t/trail/open/clip.mp4" data-start="1" data-duration="1" muted playsinline></video>
  </div>
  <script>
    (function () {
      window.__timelines["tour"] = gsap.timeline({ paused: true });
    })();
  </script>
</template>
`;
  const tag = (html: string, id: string) => new RegExp(`<video\\b[^>]*\\bid="${id}"[^>]*>`).exec(html)?.[0] ?? "";
  const choose = (choice: unknown) => call("PUT", "/api/compositions/pick/scenes/tour/footage/choice", choice);

  it("plays another case in one element, keeps what it played to go back to, and each choice is one change Undo takes back", async () => {
    await json("POST", "/api/compositions/pick/authored", { slot: "tour", html: tour, seconds: 2 });
    const producerBefore = await listing(shots);
    const before = await sceneFile("tour");

    const chose = await choose({ element: "v1", ref: "t:trail/close" });
    expect(chose.statusCode, chose.body).toBe(200);
    expect(tag(await sceneFile("tour"), "v1")).toMatch(/data-case="t:trail\/close"[^>]*src="refs\/shots\/t\/trail\/close\/clip\.mp4"/);
    // Only that element plays it.
    expect(tag(await sceneFile("tour"), "v2")).toBe(tag(before, "v2"));
    const links = sceneOf((chose.json() as CompositionDetail).shotsInOrder, "tour")!.footage!;
    const v1 = links.find((l) => l.ref === "t:trail/close")!.elements[0]!;
    expect(v1.id).toBe("v1");
    expect(v1.alternatives).toEqual([{ ref: "t:trail/open", src: "refs/shots/t/trail/open/clip.mp4" }, { ref: "t:trail/close", src: "refs/shots/t/trail/close/clip.mp4" }]);

    // Back by its case: the film it played of it, not that case's newest (trail/open-2).
    expect((await choose({ element: "v1", ref: "t:trail/open" })).statusCode).toBe(200);
    expect(tag(await sceneFile("tour"), "v1")).toMatch(/data-case="t:trail\/open"[^>]*src="refs\/shots\/t\/trail\/open\/clip\.mp4"/);
    // A film of the case named plays that one.
    expect((await choose({ element: "v1", ref: "t:trail/open", shot: "trail/open-2" })).statusCode).toBe(200);
    expect(tag(await sceneFile("tour"), "v1")).toContain('src="refs/shots/t/trail/open-2/clip.mp4"');

    expect((await choose({ element: "v1", ref: "t:trail/open", shot: "trail/close" })).statusCode).toBe(409);
    expect((await choose({ element: "nope", ref: "t:trail/open" })).statusCode).toBe(404);
    expect((await call("PUT", "/api/compositions/pick/scenes/open/footage/choice", { element: "v1", ref: "t:trail/open" })).statusCode).toBe(409);

    await json("POST", "/api/compositions/pick/undo");
    expect(tag(await sceneFile("tour"), "v1")).toContain('src="refs/shots/t/trail/open/clip.mp4"');
    await json("POST", "/api/compositions/pick/undo");
    expect(tag(await sceneFile("tour"), "v1")).toContain('src="refs/shots/t/trail/close/clip.mp4"');
    await json("POST", "/api/compositions/pick/undo");
    expect(await sceneFile("tour")).toBe(before);
    expect(await listing(shots)).toEqual(producerBefore);
  }, 120_000);
});
