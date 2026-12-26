import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, CompositionShot } from "@homestudio/contract/api";
import type { CatalogItem } from "@homestudio/contract/catalog";
import { readCatalogFromCli, type ReadCatalog } from "../src/catalog";
import { resolveConfig } from "../src/config";
import { addWithCli, type AddItem } from "../src/hyperframes-items";
import { isOverlay, mountSubcomposition, playingAt } from "../src/hyperframes-apply";
import { r3 } from "../src/compositions/record";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A block the registry tags as an overlay goes over the scene playing, not beside it (HomeStudio#140), as a host in the
 * composition's own file beside that scene's, which is what lets it reach a scene of footage and survive the next
 * refilm (HomeStudio#144). Everything here
 * runs on a fixture catalog and a stand-in for `hyperframes add`, so none of it reaches the network; the one test that
 * runs the real pinned CLI is behind HOMESTUDIO_CLI_TESTS, like the install's.
 */

const FIXTURE: CatalogItem[] = [
  // Tagged: a tall badge (1080x1920, 4.5 s) and a landscape lower third (4.8 s), as the registry has instagram-follow and lt-clean-bar.
  { name: "follow-badge", type: "block", title: "Follow Badge", description: "A follow pill at the bottom", tags: ["social", "overlay"], dimensions: { width: 1080, height: 1920 }, duration: 4.5 },
  { name: "lt-bar", type: "block", title: "Lower Third", description: "A name bar", tags: ["lower-third"], dimensions: { width: 1920, height: 1080 }, duration: 4.8 },
  // Untagged: a title card of 4 s, and a long one of 20 s that is the scene overlays are dropped over.
  { name: "title-card", type: "block", title: "Title Card", description: "A heading over a dark card", tags: ["title"], dimensions: { width: 1920, height: 1080 }, duration: 4 },
  { name: "long-card", type: "block", title: "Long Card", description: "A card that stays", tags: ["title"], dimensions: { width: 1920, height: 1080 }, duration: 20 },
  // Tagged and with no root: cannot be mounted.
  { name: "rootless-overlay", type: "block", title: "Rootless", description: "No root", tags: ["overlay"], dimensions: { width: 1920, height: 1080 }, duration: 3 },
];

/** A block as the registry ships a layer: a whole page, transparent `html` and `body`, a root named for the block with no background of its own, a paused timeline under that name. */
const page = (name: string, seconds: number, width: number, height: number, background = "#101418") => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <style>
      html, body { margin: 0; background: transparent; }
      [data-composition-id="${name}"] .pill { position: absolute; bottom: 160px; left: 50%; transform: translateX(-50%); background: ${background}; color: #fff; }
    </style>
  </head>
  <body>
    <div data-composition-id="${name}" data-start="0" data-duration="${seconds}" data-width="${width}" data-height="${height}">
      <div class="pill">${name}</div>
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      var tl = gsap.timeline({ paused: true });
      tl.fromTo("[data-composition-id='${name}'] .pill", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 0);
      window.__timelines["${name}"] = tl;
    </script>
  </body>
</html>
`;
const PAGES: Record<string, string> = {
  "follow-badge": page("follow-badge", 4.5, 1080, 1920),
  "lt-bar": page("lt-bar", 4.8, 1920, 1080),
  "title-card": page("title-card", 4, 1920, 1080),
  "long-card": page("long-card", 20, 1920, 1080),
  "rootless-overlay": "<p>no root here</p>\n",
};

const fakeAdd = (calls: string[]): AddItem => async (folder, name) => {
  calls.push(name);
  const rel = `compositions/${name}.html`;
  await mkdir(path.dirname(path.join(folder, rel)), { recursive: true });
  await writeFile(path.join(folder, rel), PAGES[name] ?? `<div data-composition-id="${name}"></div>\n`);
  await writeFile(path.join(folder, "hyperframes.json"), JSON.stringify({ paths: { blocks: "compositions", components: "compositions/components" } }));
  await writeFile(path.join(folder, "hyperframes.lock.json"), JSON.stringify({ [rel]: "hash" }));
  return { written: [rel], preserved: [] };
};

let engine: Engine;
let store: string;
let calls: string[];
let reading: ReadCatalog;
let adding: AddItem;

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  calls = [];
  reading = async () => FIXTURE;
  adding = fakeAdd(calls);
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({
    config,
    adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } },
    commitOf: async () => null,
    hyperframes: { readCatalog: () => reading(), add: (folder, name) => adding(folder, name) },
  });
  const res = await call("POST", "/api/compositions", { name: "devlog", shots: [{ producer: "t", shot: "alpha" }] });
  expect(res.statusCode, res.body).toBe(201);
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const folder = () => path.join(store, "compositions", "devlog");
const read = (rel: string) => readFile(path.join(folder(), rel), "utf8");
const detail = async () => (await call("GET", "/api/compositions/devlog")).json() as CompositionDetail;
const drop = (name: string, at?: number, alone?: boolean) => call("POST", "/api/compositions/devlog/hyperframes/items", { name, ...(at === undefined ? {} : { at }), ...(alone ? { alone } : {}) });
const slots = (d: CompositionDetail) => d.shotsInOrder.map((s) => s.slot);

/** A 20 s authored scene after the footage, the scene the overlays are dropped over; `start` is the second it begins at. */
const withLongScene = async () => {
  const before = await detail();
  const start = before.seconds;
  const res = await drop("long-card", start + 0.1);
  expect(res.statusCode, res.body).toBe(201);
  calls.length = 0;
  const scene = (await detail()).shotsInOrder.find((s) => s.slot === "long-card")!;
  expect(scene).toMatchObject({ start, seconds: 20, authored: true });
  return { start, before };
};

describe("a block tagged as an overlay goes over the scene playing", () => {
  it("is mounted in the scene playing at the second it is dropped, begins at the offset into that scene and plays its own length, with no fit, and the cut is not touched", async () => {
    const { start } = await withLongScene();
    const cut = await detail();
    const res = await drop("follow-badge", start + 5);
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json() as { files: string[]; scene?: unknown; mounted: { slot: string; over: string; start: number; seconds: number }; composition: CompositionDetail };
    // Over the scene, 5 s into it, for the badge's own 4.5 s; and no scene of its own.
    expect(body.mounted).toEqual({ slot: "long-card-over", over: "long-card", start: 5, seconds: 4.5 });
    expect(body.scene).toBeUndefined();
    expect(body.files).toEqual(["compositions/follow-badge.html"]);
    expect(slots(body.composition)).toEqual(slots(cut));
    expect(body.composition.seconds).toBeCloseTo(cut.seconds, 2);
    expect(body.composition.shotsInOrder.map((s) => [s.start, s.seconds])).toEqual(cut.shotsInOrder.map((s) => [s.start, s.seconds]));

    // The host is in the composition's own file, beside the scene's, and not in the scene's file (HomeStudio#144).
    const index = await read("index.html");
    expect(index).toContain('data-composition-id="long-card-over"');
    expect(index).toContain('data-composition-src="compositions/long-card-over.html"');
    expect(index).toContain('data-track-kind="overlay"');
    expect(index).toContain('data-block="follow-badge"');
    expect(index).toContain('data-over="long-card"');
    expect(index).toContain('data-over-at="5"');
    expect(index).toContain('data-over-seconds="4.5"');
    // Its start is the scene's second plus the offset, its length the block's own.
    expect(index).toMatch(new RegExp(`data-composition-id="long-card-over"[^>]*data-start="${start + 5}" data-duration="4.5"`));
    const file = await read("compositions/long-card.html");
    expect(file).not.toContain("follow-badge");
    // An overlay is not fitted, it covers: no data-fit anywhere, no transform.
    expect(file).not.toContain("data-fit");
    expect(index).not.toContain("data-fit");
    // The scene was not made from the badge, so it does not say so.
    expect(file).not.toContain('data-block="follow-badge"');
    expect(file).toContain('data-block="long-card"');
    // The overlay's own file is the template the SDK reads, its root named as its host is.
    expect(await read("compositions/long-card-over.html")).toMatch(/^<template id="long-card-over">/);
    expect(await read("compositions/long-card-over.html")).toContain('data-composition-id="long-card-over"');
    // The installed page is left exactly as `add` wrote it.
    expect(await read("compositions/follow-badge.html")).toBe(PAGES["follow-badge"]);
    // One change: the install and the mount, the history saying what it was.
    expect(body.composition.history?.undo).toBe(`mounted block follow-badge over long-card at ${start + 5} s`);

    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(await read("index.html")).not.toContain("long-card-over");
    expect(existsSync(path.join(folder(), "compositions/follow-badge.html"))).toBe(false);
    expect((await call("POST", "/api/compositions/devlog/redo")).statusCode).toBe(200);
    expect(await read("index.html")).toContain('data-over-at="5"');
  }, 90_000);

  it("is cut short where the scene ends first, and a lower third reads the same tag", async () => {
    const { start } = await withLongScene();
    const res = await drop("lt-bar", start + 18);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().mounted).toEqual({ slot: "long-card-over", over: "long-card", start: 18, seconds: 2 });
    // Its own 4.8 s is kept as what it would play; `data-duration` is the 2 s the scene allows.
    const index = await read("index.html");
    expect(index).toContain('data-over-seconds="4.8"');
    expect(index).toMatch(new RegExp(`data-composition-id="long-card-over"[^>]*data-start="${start + 18}" data-duration="2"`));
  }, 90_000);

  it("starts at the scene's own 0 when the drop is at the second the scene begins, the scene playing being the later at a boundary", async () => {
    const { start } = await withLongScene();
    const res = await drop("lt-bar", start);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().mounted).toEqual({ slot: "long-card-over", over: "long-card", start: 0, seconds: 4.8 });
  }, 90_000);

  it("is mounted over a second scene without the block being installed again, and refused twice over the same one", async () => {
    const { start } = await withLongScene();
    // After the long scene, past its middle: title-card begins at start + 20.
    expect((await drop("title-card", start + 21)).statusCode).toBe(201);
    expect((await detail()).shotsInOrder.find((s) => s.slot === "title-card")).toMatchObject({ start: start + 20, seconds: 4 });
    expect((await drop("follow-badge", start + 1)).statusCode).toBe(201);
    calls.length = 0;
    const second = await drop("follow-badge", start + 21);
    expect(second.statusCode, second.body).toBe(201);
    expect(second.json()).toMatchObject({ mounted: { slot: "title-card-over", over: "title-card", start: 1, seconds: 3 }, files: [] });
    expect(calls).toEqual([]);
    const again = await drop("follow-badge", start + 10);
    expect(again.statusCode).toBe(409);
    expect(again.json().message).toContain("already");
    // Undo of the second takes only that mount; the file and the first mount are the earlier change's.
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    const index = await read("index.html");
    expect(index).not.toContain("title-card-over");
    expect(index).toContain("long-card-over");
    expect(existsSync(path.join(folder(), "compositions/follow-badge.html"))).toBe(true);
  }, 120_000);

  it("keeps 'put it on its own' on the same drop: alone makes it a scene as an untagged block becomes one, fitted, and mounts nothing", async () => {
    const { start } = await withLongScene();
    const before = await detail();
    const res = await drop("follow-badge", start + 5, true);
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json() as { scene: { slot: string; at: number; seconds: number }; mounted?: unknown; composition: CompositionDetail };
    expect(body.mounted).toBeUndefined();
    expect(body.scene).toEqual({ slot: "follow-badge", at: start + 5, seconds: 4.5 });
    expect(body.composition.shotsInOrder.find((s) => s.slot === "follow-badge")).toMatchObject({ authored: true, seconds: 4.5 });
    expect(body.composition.seconds).toBeCloseTo(before.seconds + 4.5, 2);
    expect(await read("compositions/long-card.html")).not.toContain("follow-badge");
    // The scene says it is made of the block, and the tall page is shown whole, as a block of another size always was.
    expect(await read("compositions/follow-badge.html")).toContain('data-block="follow-badge"');
    expect(await read("index.html")).toContain('data-fit="whole"');
    expect(body.composition.history?.undo).toBe(`added block follow-badge at ${start + 5} s`);
  }, 90_000);

  it("leaves an untagged block exactly as it was: a scene of its own, with no mount, over a scene it is dropped on", async () => {
    const { start } = await withLongScene();
    const before = await detail();
    const res = await drop("title-card", start + 5);
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json() as { scene: { slot: string; at: number; seconds: number }; mounted?: unknown; composition: CompositionDetail };
    expect(body.mounted).toBeUndefined();
    expect(body.scene).toEqual({ slot: "title-card", at: start + 5, seconds: 4 });
    expect(body.composition.seconds).toBeCloseTo(before.seconds + 4, 2);
    expect(await read("compositions/long-card.html")).not.toContain("title-card");
    expect(await read("compositions/title-card.html")).toContain('data-block="title-card"');
    expect(body.composition.history?.undo).toBe(`added block title-card at ${start + 5} s`);
  }, 90_000);

  it("is installed and nothing more when no second is asked for, tagged or not", async () => {
    const res = await drop("follow-badge");
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().mounted).toBeUndefined();
    expect(res.json().scene).toBeUndefined();
    expect(slots(await detail())).toEqual(["alpha"]);
    expect(existsSync(path.join(folder(), "compositions/follow-badge.html"))).toBe(true);
  }, 60_000);

  it("is put on its own where no scene plays at that second: a second at the end of the cut, or past it", async () => {
    const before = await detail();
    const res = await drop("lt-bar", before.seconds + 30);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().mounted).toBeUndefined();
    expect(res.json().scene).toMatchObject({ slot: "lt-bar", seconds: 4.8 });
    expect(slots(await detail())).toEqual([before.shotsInOrder[0]!.slot, "lt-bar"]);
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    // The very end is no scene's second either: a scene plays up to its end and not at it.
    const atEnd = await drop("follow-badge", before.seconds);
    expect(atEnd.statusCode, atEnd.body).toBe(201);
    expect(atEnd.json().scene).toMatchObject({ slot: "follow-badge" });
  }, 90_000);

  it("goes over a scene of footage, which is the case the whole thing is for, and stays there across a refilm", async () => {
    const footage = (await detail()).shotsInOrder[0]!;
    const at = r3(footage.start + footage.seconds / 2);
    const res = await drop("follow-badge", at);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().mounted).toEqual({ slot: `${footage.slot}-over`, over: footage.slot, start: r3(footage.seconds / 2), seconds: Math.min(4.5, r3(footage.seconds / 2)) });
    // It is a host of the composition's own file, so the scene's file is untouched and the cut is as it was.
    const index = await read("index.html");
    expect(index).toContain(`data-over="${footage.slot}"`);
    expect(slots(await detail())).toEqual([footage.slot]);

    // A cue change writes a footage scene's file again, whole, from the record: exactly what #140's mount could not survive.
    const cue = await call("PUT", "/api/compositions/devlog/cues", {
      slot: footage.slot,
      cue: { id: `${footage.slot}-note`, kind: "caption", start: 0, duration: 1, text: "Hello", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null },
    });
    expect([200, 201]).toContain(cue.statusCode);
    expect(await read("compositions/" + footage.slot + ".html")).not.toContain("follow-badge");
    expect(await read("index.html")).toContain(`data-over="${footage.slot}"`);
    expect(await read("index.html")).toContain('data-block="follow-badge"');
  }, 120_000);

  it("moves with the scene it is over, and keeps its offset into it, when the cut is reordered", async () => {
    const { start } = await withLongScene();
    const res = await drop("follow-badge", start + 5);
    expect(res.statusCode, res.body).toBe(201);
    expect(await read("index.html")).toMatch(new RegExp(`data-composition-id="long-card-over"[^>]*data-start="${start + 5}"`));
    // The long scene to the front of the cut: its overlay follows it, still 5 s in.
    const moved = await call("POST", "/api/compositions/devlog/shots/long-card/move", { to: 0 });
    expect(moved.statusCode, moved.body).toBe(200);
    const after = await detail();
    expect(after.shotsInOrder.find((s) => s.slot === "long-card")!.start).toBe(0);
    const index = await read("index.html");
    expect(index).toContain('data-over-at="5"');
    expect(index).toMatch(/data-composition-id="long-card-over"[^>]*data-start="5" data-duration="4.5"/);
  }, 120_000);

  it("is squeezed and not deleted when its scene is trimmed shorter than it, and held inside the scene", async () => {
    const { start } = await withLongScene();
    expect((await drop("follow-badge", start + 18)).statusCode).toBe(201);
    // 18 s in, so the 20 s scene leaves it 2 s.
    expect(await read("index.html")).toMatch(/data-composition-id="long-card-over"[^>]*data-duration="2"/);
    // The scene cut to 6 s: the overlay no longer fits where it was, so its start is held inside and its length is what is left.
    const shorter = await call("PUT", "/api/compositions/devlog/scenes/long-card/length", { seconds: 6 });
    expect(shorter.statusCode, shorter.body).toBe(200);
    const index = await read("index.html");
    expect(index).toContain("long-card-over");
    const at = Number(/data-over-at="([\d.]+)"/.exec(index)![1]);
    expect(at).toBeLessThanOrEqual(6);
    const host = /data-composition-id="long-card-over"[^>]*data-start="([\d.]+)" data-duration="([\d.]+)"/.exec(index)!;
    expect(Number(host[1])).toBe(r3(start + at));
    expect(Number(host[2])).toBeGreaterThan(0);
    expect(Number(host[1]) + Number(host[2])).toBeLessThanOrEqual(r3(start + 6) + 0.001);
    // The block's own length is still what it says it would play, so undoing the trim gives it back.
    expect(index).toContain('data-over-seconds="4.5"');
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(await read("index.html")).toMatch(/data-composition-id="long-card-over"[^>]*data-duration="2"/);
  }, 120_000);

  it("is copied with the scene it is over when that is pasted, a mount and a file of its own, and one Undo takes both", async () => {
    const { start } = await withLongScene();
    expect((await drop("follow-badge", start + 5)).statusCode).toBe(201);
    const was = await read("index.html");
    const pasted = await call("POST", "/api/compositions/devlog/paste", { clips: [{ slot: "long-card", as: "twin" }] });
    expect(pasted.statusCode, pasted.body).toBe(200);
    expect(slots(pasted.json())).toEqual(["alpha", "long-card", "twin"]);
    const index = await read("index.html");
    expect(index).toMatch(new RegExp(`data-composition-id="twin-over"[^>]*data-start="${start + 25}" data-duration="4.5"`));
    expect(index).toMatch(new RegExp(`data-composition-id="long-card-over"[^>]*data-start="${start + 5}" data-duration="4.5"`));
    // Both files name themselves everywhere: in their style, their script and their timeline.
    for (const [slot, from] of [["twin", "long-card"], ["twin-over", "long-card-over"]]) {
      // The block it is made of (`data-block`) keeps its name.
      const copy = (await read(`compositions/${slot}.html`)).replace(/ data-block="[^"]*"/, "");
      expect(copy).toContain(`__timelines["${slot}"]`);
      expect(copy).toContain(`[data-composition-id='${slot}'] .pill`);
      expect(copy).not.toContain(`"${from}"`);
      expect(copy).not.toContain(`'${from}'`);
    }
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(await read("index.html")).toBe(was);
  }, 120_000);

  it("goes when the scene it is over goes, rather than being left pinned to nothing, and its file stays for Undo", async () => {
    const { start } = await withLongScene();
    expect((await drop("follow-badge", start + 5)).statusCode).toBe(201);
    expect(await read("index.html")).toContain("long-card-over");
    const gone = await call("DELETE", "/api/compositions/devlog/shots/long-card");
    expect([200, 204]).toContain(gone.statusCode);
    const index = await read("index.html");
    expect(index).not.toContain("long-card-over");
    expect(index).not.toContain('data-block="follow-badge"');
    // The template is left where it is: the delete is one change, and Undo has to find it again.
    expect(existsSync(path.join(folder(), "compositions/long-card-over.html"))).toBe(true);
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(await read("index.html")).toContain("long-card-over");
  }, 120_000);

  it("takes the install away again when the block cannot be mounted, and leaves the scene as it was", async () => {
    const { start } = await withLongScene();
    const sceneBefore = await read("compositions/long-card.html");
    const res = await drop("rootless-overlay", start + 1);
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("no root");
    expect(existsSync(path.join(folder(), "compositions/rootless-overlay.html"))).toBe(false);
    expect(await read("compositions/long-card.html")).toBe(sceneBefore);
    expect((await detail()).history?.undo).toMatch(/long-card/);
  }, 90_000);

  it("refuses to mount a block over a scene when its name is a scene's already, which is that file", async () => {
    const { start } = await withLongScene();
    expect((await drop("lt-bar", start + 22, true)).statusCode).toBe(201);
    calls.length = 0;
    const res = await drop("lt-bar", start + 2);
    expect(res.statusCode).toBe(409);
    expect(calls).toEqual([]);
  }, 90_000);
});

describe("the pieces of an overlay", () => {
  it("reads the tag, overlay or lower-third, and nothing else about the block", () => {
    expect(isOverlay({ tags: ["social", "overlay"] })).toBe(true);
    expect(isOverlay({ tags: ["lower-third"] })).toBe(true);
    expect(isOverlay({ tags: ["media-treatment-overlay"] })).toBe(false);
    expect(isOverlay({ tags: ["title", "transition"] })).toBe(false);
    expect(isOverlay({ tags: [] })).toBe(false);
  });

  const shot = (slot: string, start: number, seconds: number, scenes?: CompositionShot[]) => ({ slot, start, seconds, ...(scenes ? { scenes } : {}) }) as CompositionShot;

  it("finds the scene playing at a second: the later at a boundary, none at the end or past it, the innermost in a holding scene with its holder's start added", () => {
    const cut = [shot("a", 0, 5), shot("b", 5, 10, [shot("b1", 0, 4), shot("b2", 4, 6)]), shot("c", 15, 5)];
    expect(playingAt(cut, 0)).toEqual({ slot: "a", start: 0, seconds: 5 });
    expect(playingAt(cut, 4.999)?.slot).toBe("a");
    expect(playingAt(cut, 5)).toEqual({ slot: "b1", start: 5, seconds: 4 });
    expect(playingAt(cut, 9)).toEqual({ slot: "b2", start: 9, seconds: 6 });
    expect(playingAt(cut, 15)).toEqual({ slot: "c", start: 15, seconds: 5 });
    expect(playingAt(cut, 20)).toBeNull();
    expect(playingAt(cut, 99)).toBeNull();
    expect(playingAt([], 0)).toBeNull();
  });

  it("writes a host that begins where it is told and, said nothing, at the scene's start as a component's does", () => {
    const scene = `<template id="s"><div data-composition-id="s" data-duration="20"></div></template>`;
    expect(mountSubcomposition(scene, "b", "b.html", 4.5, false, 12)).toContain('data-start="12" data-duration="4.5" data-track-index="1" style="position:absolute;inset:0"');
    expect(mountSubcomposition(scene, "b", "b.html", 20)).toContain('data-start="0" data-duration="20"');
  });
});

const asked = process.env.HOMESTUDIO_CLI_TESTS === "1";
describe.skipIf(!asked)("mounting a real overlay with the pinned HyperFrames CLI", () => {
  it("mounts the registry's lt-clean-bar over a real block's scene and Undo takes both away", async () => {
    reading = readCatalogFromCli;
    adding = addWithCli;
    expect((await drop("data-chart", 1000)).statusCode).toBe(201);
    const scene = (await detail()).shotsInOrder.find((s) => s.slot === "data-chart")!;
    const res = await drop("lt-clean-bar", scene.start + 2);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().mounted).toMatchObject({ slot: "data-chart", start: 2 });
    expect(await read("compositions/data-chart.html")).toContain('data-composition-id="lt-clean-bar"');
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(existsSync(path.join(folder(), "compositions/lt-clean-bar.html"))).toBe(false);
  }, 400_000);
});
