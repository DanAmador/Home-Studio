import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FramingScene } from "@homestudio/contract/api";
import { formatValues, framedTags, setFormatValues } from "../src/compositions/framing";
import { formatScene, slotHtml } from "../src/compositions/project";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

const SCENE = `<template id="hook-template">
  <div id="hook-root" data-composition-id="hook" data-width="1080" data-height="1920">
    <div class="sk-shot" data-shot="range-bare" data-trim="0" data-target="rect:730,1533,1740,100" data-pad="0">
      <div class="sk-footage"><video src="shots/range-bare/clip.mp4"></video></div>
    </div>
    <h1 class="sh-slam" data-start="0.2">Every weapon</h1>
    <div id="hook-pan" class="clip cue" data-cue="zoom" data-target="p1" data-start="4" data-duration="2"></div>
  </div>
</template>`;

describe("a scene's framing", () => {
  it("is the elements that frame a picture: shots and zoom cues, in order, with each format's own values", () => {
    const tags = framedTags(SCENE.replace('data-pad="0"', 'data-pad="0" data-target-16x9="rect:0,0,3840,2160" data-pad-16x9="0.2"'));
    expect(tags.map((t) => [t.index, t.kind, t.attrs["data-shot"] ?? t.attrs.id])).toEqual([
      [0, "shot", "range-bare"],
      [1, "zoom", "hook-pan"],
    ]);
    expect(formatValues(tags[0]!.attrs)).toEqual({ "16x9": { target: "rect:0,0,3840,2160", pad: "0.2" } });
  });

  it("counts a library recording's clip among them, and a library picture, which has no film of people, not", () => {
    const html = `<template id="set"><div id="set-root" data-composition-id="set"><div class="hs-camera" data-hs-slot="set"><video id="set-footage" src="refs/library/sets/take.mp4" data-media-start="30" muted></video></div><img src="refs/library/sets/logo.png"></div></template>`;
    expect(framedTags(html).map((t) => [t.index, t.kind, t.tag])).toEqual([[0, "footage", "video"]]);
    expect(setFormatValues(html, 0, "9x16", { target: "P2" })).toContain('src="refs/library/sets/take.mp4" data-media-start="30" muted data-target-9x16="P2">');
  });

  it("counts footage a scene plays by reference among its framed elements, in the order they're written", () => {
    const html = `${SCENE.replace("</div>\n</template>", "")}<video id="v" src="refs/shots/t/fight/duel/clip.mp4"></video><img src="refs/shots/t/ui/one/still.png"></div></template>`;
    expect(framedTags(html).map((t) => [t.index, t.kind])).toEqual([
      [0, "shot"],
      [1, "zoom"],
      [2, "footage"],
      [3, "footage"],
    ]);
    expect(setFormatValues(html, 2, "9x16", { target: "brute" })).toContain('src="refs/shots/t/fight/duel/clip.mp4" data-target-9x16="brute">');
  });

  it("counts as footage only what footage-src reads as a producer's shot, whatever spaces its attribute has", () => {
    const tags = (src: string) => framedTags(`<template><div><video ${src}></video></div></template>`).map((t) => t.kind);
    expect(tags('src="refs/shots/p/x"')).toEqual([]);
    expect(tags('src="refs/shots/t/a/%E0%A4%A/clip.mp4"')).toEqual([]);
    expect(tags('src = "refs/shots/t/a/b/clip.mp4"')).toEqual(["footage"]);
  });

  it("takes a format's own target and room on one element, and gives them up, leaving the shared ones as they are", () => {
    const set = setFormatValues(SCENE, 0, "16x9", { target: "p1+p2", pad: "0.3" });
    expect(set).toContain('data-target="rect:730,1533,1740,100" data-pad="0" data-target-16x9="p1+p2" data-pad-16x9="0.3">');
    expect(setFormatValues(set, 0, "16x9", { target: "p2" })).toContain('data-pad-16x9="0.3" data-target-16x9="p2">');
    expect(setFormatValues(set, 0, "16x9", { target: null, pad: null })).toBe(SCENE);
    expect(() => setFormatValues(SCENE, 5, "16x9", { target: "p1" })).toThrow(RangeError);
    // The format's copy of the scene frames by them.
    expect(formatScene(set, { width: 1080, height: 1920 }, { id: "16x9", width: 1920, height: 1080 })).toContain('data-target="p1+p2" data-pad="0.3"');
  });
});

describe("framing over HTTP", () => {
  let engine: Engine;
  let store: string;
  const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });

  beforeEach(async () => {
    const made = await makeProducer();
    store = await makeStore();
    // A project brought in as it was, like concept-tiktok: one scene, its shot's data with the regions it records.
    const dir = path.join(made.project, "video", "videos", "hook");
    await mkdir(path.join(dir, "compositions"), { recursive: true });
    await mkdir(path.join(dir, ".hyper", "shots"), { recursive: true });
    await writeFile(
      path.join(dir, "index.html"),
      `<!doctype html><html><head><meta name="viewport" content="width=1080, height=1920" /></head><body><div id="root" data-composition-id="hook-video" data-start="0" data-duration="6" data-width="1080" data-height="1920"><div id="hook" data-composition-id="hook" data-composition-src="compositions/hook.html" data-start="0" data-duration="6" data-width="1080" data-height="1920"></div></div></body></html>`,
    );
    await writeFile(path.join(dir, "compositions", "hook.html"), SCENE);
    const rows = [{ frame: 0, regions: { p1: [1, 2, 3, 4], p2: null } }, { frame: 1, regions: { p1: [1, 2, 3, 4], p2: [5, 6, 7, 8] } }];
    await writeFile(path.join(dir, ".hyper", "shots", "range-bare.js"), `(window.__hyperShots ??= {})["range-bare"] = ${JSON.stringify({ manifest: { width: 3840, height: 2160 }, rows })};\n`);
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
    expect((await call("POST", "/api/compositions/import", { producer: "t", path: "video/videos/hook" })).statusCode).toBe(201);
  });
  afterEach(async () => engine.close());

  it("lists each scene's framing with the film and its regions, and sets a format's own on a brought-in project, never its own shape's", async () => {
    const scenes = (await call("GET", "/api/compositions/hook/framing")).json() as FramingScene[];
    expect(scenes).toMatchObject([
      {
        src: "compositions/hook.html",
        slot: "hook",
        start: 0,
        seconds: 6,
        elements: [
          { index: 0, kind: "shot", label: "range-bare", shot: "range-bare", shared: { target: "rect:730,1533,1740,100", pad: 0 }, formats: {}, film: { width: 3840, height: 2160 }, regions: ["p1", "p2"] },
          { index: 1, kind: "zoom", label: "hook-pan", shot: "range-bare", shared: { target: "p1", pad: null } },
        ],
      },
    ]);
    // Its own shape, 9x16, is the scenes as they are; a format it doesn't have isn't there to frame.
    expect((await call("PUT", "/api/compositions/hook/framing", { src: "compositions/hook.html", index: 0, format: "9x16", target: "p1" })).statusCode).toBe(409);
    expect((await call("PUT", "/api/compositions/hook/framing", { src: "compositions/hook.html", index: 0, format: "16x9", target: "p1" })).statusCode).toBe(404);
    await call("POST", "/api/compositions/hook/formats", { width: 1920, height: 1080 });
    const framed = (await call("PUT", "/api/compositions/hook/framing", { src: "compositions/hook.html", index: 0, format: "16x9", target: "rect:0,0,3840,2160", pad: 0.1 })).json() as FramingScene[];
    expect(framed[0]!.elements[0]!.formats).toEqual({ "16x9": { target: "rect:0,0,3840,2160", pad: 0.1 } });
    expect(await readFile(path.join(store, "compositions", "hook", "compositions", "hook.html"), "utf8")).toContain('data-target-16x9="rect:0,0,3840,2160" data-pad-16x9="0.1"');
    // The 16:9 root plays a copy framed by them.
    await call("GET", "/api/compositions/hook/files/index.html?format=16x9");
    expect(await readFile(path.join(store, "compositions", "hook", "homestudio-made", "formats", "16x9", "compositions", "hook.html"), "utf8")).toContain('data-target="rect:0,0,3840,2160" data-pad="0.1"');
    // Bad targets, scenes and elements are refused; null gives the format the shared value back.
    expect((await call("PUT", "/api/compositions/hook/framing", { src: "compositions/hook.html", index: 0, format: "16x9", target: "<script>" })).statusCode).toBe(400);
    expect((await call("PUT", "/api/compositions/hook/framing", { src: "../secret.html", index: 0, format: "16x9", target: "p1" })).statusCode).toBe(404);
    expect((await call("PUT", "/api/compositions/hook/framing", { src: "compositions/hook.html", index: 9, format: "16x9", target: "p1" })).statusCode).toBe(404);
    const reset = (await call("PUT", "/api/compositions/hook/framing", { src: "compositions/hook.html", index: 0, format: "16x9", target: null, pad: null })).json() as FramingScene[];
    expect(reset[0]!.elements[0]!.formats).toEqual({});
  });
});

describe("framing footage a scene plays by reference", () => {
  let engine: Engine;
  let store: string;
  let made: { project: string; shots: string };
  const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
  const lost = [80, 1760];

  beforeEach(async () => {
    made = await makeProducer();
    store = await makeStore();
    // A film of the `fight/duel` case: a gunner and a bomber at the picture's two ends, the bomber hit by the gunner at frame 45.
    const dir = path.join(made.shots, "fight", "duel");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ recipe: "range", parameters: {}, commit: "abc", fps: 30, width: 1920, height: 1080, frames: 90, filmedAt: "2026-10-01T00:00:00.000Z" }));
    const rows = Array.from({ length: 90 }, (_, f) => ({ frame: f, regions: { gunner: [lost[0], 400, 80, 200], bomber: [lost[1], 400, 80, 200] }, bomberHit: f === 45, bomberHitBy: f === 45 ? "gunner" : "" }));
    await writeFile(path.join(dir, "data.json"), JSON.stringify(rows));
    await writeFile(path.join(dir, "clip.mp4"), "clip");
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
    expect((await call("POST", "/api/compositions", { name: "c", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);
  });
  afterEach(async () => engine.close());

  it("lists each footage element with its case, film and regions, and per other format where no crop of the film holds the action", async () => {
    const html = `<template id="fight"><div id="fight-root" data-composition-id="fight" data-width="1920" data-height="1080" data-duration="2"><div class="win"><video id="v" class="clip" src="refs/shots/t/fight/duel/clip.mp4" data-start="0" data-duration="2" muted playsinline></video></div></div><script>(function(){window.__timelines["fight"]=gsap.timeline({paused:true});})();</script></template>`;
    const added = await call("POST", "/api/compositions/c/authored", { slot: "fight", html, seconds: 2 });
    expect(added.statusCode, added.body).toBe(201);
    expect((await call("POST", "/api/compositions/c/formats", { width: 1080, height: 1920 })).statusCode).toBe(201);
    const scenes = (await call("GET", "/api/compositions/c/framing")).json() as FramingScene[];
    const scene = scenes.find((s) => s.slot === "fight")!;
    const el = scene.elements[0]!;
    expect(el).toMatchObject({ kind: "footage", element: "v", ref: "t:fight/duel", film: { width: 1920, height: 1080 }, regions: ["bomber", "gunner"] });
    expect(el.losesAction!["9x16"]).toHaveLength(1);
    // The film loses the action 1.3 s in; the spans are in the composition's seconds, where the scene starts after the first one.
    expect(el.losesAction!["9x16"]![0]!.from).toBeCloseTo(scene.start + 1.3, 1);
    expect(el.passes).toEqual({ "9x16": false });
    // The composition's own format plays the scene as it is: no entry for it.
    expect(Object.keys(el.losesAction!)).toEqual(["9x16"]);
    // A target of the format's own, set by the element's place in the list, is what the format frames: nothing is lost following one body.
    const set = (await call("PUT", "/api/compositions/c/framing", { src: "compositions/fight.html", index: el.index, format: "9x16", target: "gunner" })).json() as FramingScene[];
    const own = set.find((s) => s.slot === "fight")!.elements[0]!;
    expect(own.formats).toEqual({ "9x16": { target: "gunner" } });
    expect(own.losesAction).toEqual({ "9x16": [] });
  }, 60_000);

  it("plays a filmed tall pass of the element's case in the 9:16 build, framed by the pass's own data track, and never offers it to swap to", async () => {
    // The case's pass through the experiment's tall view, filmed beside it: a tall picture, both bodies in it.
    const pass = path.join(made.shots, "fight", "duel-in-tall");
    await mkdir(pass, { recursive: true });
    await writeFile(path.join(pass, "manifest.json"), JSON.stringify({ recipe: "range", parameters: { cam: "tall" }, commit: "abc", fps: 30, width: 1080, height: 1920, frames: 90, filmedAt: "2026-10-02T00:00:00.000Z" }));
    await writeFile(path.join(pass, "data.json"), JSON.stringify(Array.from({ length: 90 }, (_, f) => ({ frame: f, regions: { gunner: [200, 900, 120, 300], bomber: [700, 900, 120, 300] } }))));
    await writeFile(path.join(pass, "clip.mp4"), "clip");
    const html = `<template id="fight"><div id="fight-root" data-composition-id="fight" data-width="1920" data-height="1080" data-duration="2"><div class="win"><video id="v" class="clip" src="refs/shots/t/fight/duel/clip.mp4" data-start="0" data-duration="2" muted playsinline></video></div></div><script>(function(){window.__timelines["fight"]=gsap.timeline({paused:true});})();</script></template>`;
    expect((await call("POST", "/api/compositions/c/authored", { slot: "fight", html, seconds: 2 })).statusCode).toBe(201);
    expect((await call("POST", "/api/compositions/c/formats", { width: 1080, height: 1920 })).statusCode).toBe(201);
    // The framing list says the format plays a pass, so no crop loses the action there.
    const el = ((await call("GET", "/api/compositions/c/framing")).json() as FramingScene[]).find((s) => s.slot === "fight")!.elements[0]!;
    expect(el).toMatchObject({ ref: "t:fight/duel", passes: { "9x16": true }, losesAction: { "9x16": [] } });
    // The 9:16 build plays the pass's clip in the element's place, its camera path worked out from the pass's own data (its tall picture).
    expect((await call("GET", "/api/compositions/c/files/index.html?format=9x16")).statusCode).toBe(200);
    const copy = await readFile(path.join(store, "compositions", "c", "homestudio-made", "formats", "9x16", "compositions", "fight.html"), "utf8");
    expect(copy).toMatch(/<video[^>]*\sid="v"[^>]*src="refs\/shots\/t\/fight\/duel-in-tall\/clip\.mp4"[^>]*data-hs-frame="0"/);
    const call_ = copy.slice(copy.indexOf("homestudioCues.frame("));
    expect(call_).toContain('"key":"0","fps":30,"width":1080,"height":1920');
    // The pass isn't a shot to cut with: the element's swap candidates leave it out.
    const candidates = (await call("GET", "/api/compositions/c/scenes/fight/footage/candidates?element=v")).json() as { candidates: { shot: string }[] };
    expect(candidates.candidates.map((x) => x.shot)).toEqual(["fight/duel"]);
  }, 60_000);

  it("says per format which clips need a pass: a clip filmed at a size with no pass or one filmed before its case changed; a still never does", async () => {
    // The film is made at a size, and its case is saved with the title it was filmed with.
    const dir = path.join(made.shots, "fight", "duel");
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ recipe: "range", parameters: { size: "1920x1080", title: "DUEL" }, commit: "abc", fps: 30, width: 1920, height: 1080, frames: 90, filmedAt: "2026-10-01T00:00:00.000Z" }));
    await mkdir(path.join(made.shots, "ui", "one"), { recursive: true });
    await writeFile(path.join(made.shots, "ui", "one", "manifest.json"), JSON.stringify({ recipe: "range", parameters: { size: "1920x1080" }, commit: "abc", fps: 30, width: 1920, height: 1080, frames: 1, filmedAt: "2026-10-01T00:00:00.000Z" }));
    await writeFile(path.join(made.shots, "ui", "one", "still.png"), "still");
    const saveCase = async (title: string) => {
      const saved = await call("POST", "/api/experiments", { producer: "t", name: "fight", experiment: { recipe: "range", cases: [{ name: "duel", set: { title } }] } });
      expect(saved.statusCode, saved.body).toBe(200);
    };
    await saveCase("DUEL");
    const html = `<template id="fight"><div id="fight-root" data-composition-id="fight" data-width="1920" data-height="1080" data-duration="2"><div class="win"><video id="v" class="clip" src="refs/shots/t/fight/duel/clip.mp4" data-start="0" data-duration="2" muted playsinline></video><img id="s" src="refs/shots/t/ui/one/still.png" data-case="t:ui/one"></div></div><script>(function(){window.__timelines["fight"]=gsap.timeline({paused:true});})();</script></template>`;
    expect((await call("POST", "/api/compositions/c/authored", { slot: "fight", html, seconds: 2 })).statusCode).toBe(201);
    expect((await call("POST", "/api/compositions/c/formats", { width: 1080, height: 1920 })).statusCode).toBe(201);
    const elements = async () => {
      const els = ((await call("GET", "/api/compositions/c/framing")).json() as FramingScene[]).find((s) => s.slot === "fight")!.elements;
      return { clip: els.find((e) => e.element === "v")!, still: els.find((e) => e.element === "s")! };
    };

    // No pass yet: the 9:16 format needs one.
    const none = (await elements()).clip;
    expect(none).toMatchObject({ media: "clip", needsPass: { "9x16": true }, pass: { "9x16": null }, passes: { "9x16": false } });

    // A pass filmed through the tall view with the case's own values: nothing is needed.
    const pass = path.join(made.shots, "fight", "duel-in-tall");
    await mkdir(pass, { recursive: true });
    await writeFile(path.join(pass, "manifest.json"), JSON.stringify({ recipe: "range", parameters: { size: "2160x3840", title: "DUEL" }, commit: "abc", fps: 30, width: 2160, height: 3840, frames: 90, filmedAt: "2026-10-02T00:00:00.000Z" }));
    await writeFile(path.join(pass, "data.json"), "[]");
    await writeFile(path.join(pass, "clip.mp4"), "clip");
    expect((await elements()).clip).toMatchObject({ needsPass: { "9x16": false }, pass: { "9x16": { shot: "fight/duel-in-tall", outdated: false } }, passes: { "9x16": true } });

    // The case's title changes after the pass was filmed: the pass is outdated and a new one is needed.
    await saveCase("BRAWL");
    expect((await elements()).clip).toMatchObject({ needsPass: { "9x16": true }, pass: { "9x16": { shot: "fight/duel-in-tall", outdated: true } } });

    // A still is framed by crop: it never needs a pass, even filmed at a size.
    expect((await elements()).still).toMatchObject({ media: "still", needsPass: { "9x16": false } });
  }, 60_000);

  it("doesn't call a pass outdated for the values its view sets itself: an experiment fixing a size, or a view's own cam", async () => {
    const dir = path.join(made.shots, "fight", "duel");
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ recipe: "range", parameters: { size: "1920x1080", title: "DUEL", cam: "wide" }, commit: "abc", fps: 30, width: 1920, height: 1080, frames: 90, filmedAt: "2026-10-01T00:00:00.000Z" }));
    const saved = await call("POST", "/api/experiments", { producer: "t", name: "fight", experiment: { recipe: "range", fixed: { size: "1920x1080", cam: "wide" }, views: { tall: { size: "2160x3840", cam: "tall" } }, cases: [{ name: "duel", set: { title: "DUEL" } }] } });
    expect(saved.statusCode, saved.body).toBe(200);
    const pass = path.join(made.shots, "fight", "duel-in-tall");
    await mkdir(pass, { recursive: true });
    await writeFile(path.join(pass, "manifest.json"), JSON.stringify({ recipe: "range", parameters: { size: "2160x3840", title: "DUEL", cam: "tall" }, commit: "abc", fps: 30, width: 2160, height: 3840, frames: 90, filmedAt: "2026-10-02T00:00:00.000Z" }));
    await writeFile(path.join(pass, "data.json"), "[]");
    await writeFile(path.join(pass, "clip.mp4"), "clip");
    const html = `<template id="fight"><div id="fight-root" data-composition-id="fight" data-width="1920" data-height="1080" data-duration="2"><div class="win"><video id="v" class="clip" src="refs/shots/t/fight/duel/clip.mp4" data-start="0" data-duration="2" muted playsinline></video></div></div><script>(function(){window.__timelines["fight"]=gsap.timeline({paused:true});})();</script></template>`;
    expect((await call("POST", "/api/compositions/c/authored", { slot: "fight", html, seconds: 2 })).statusCode).toBe(201);
    expect((await call("POST", "/api/compositions/c/formats", { width: 1080, height: 1920 })).statusCode).toBe(201);
    const el = ((await call("GET", "/api/compositions/c/framing")).json() as FramingScene[]).find((s) => s.slot === "fight")!.elements[0]!;
    expect(el).toMatchObject({ needsPass: { "9x16": false }, pass: { "9x16": { shot: "fight/duel-in-tall", outdated: false } } });
  }, 60_000);

  it("lists no footage inside a recipe slot's camera, which the slot's own cues frame", async () => {
    const slot = slotHtml("duel", 1920, 1080, 2, [], "refs/shots/t/fight/duel/clip.mp4");
    const added = await call("POST", "/api/compositions/c/authored", { slot: "duel", html: slot, seconds: 2 });
    expect(added.statusCode, added.body).toBe(201);
    expect((await call("POST", "/api/compositions/c/formats", { width: 1080, height: 1920 })).statusCode).toBe(201);
    const scenes = (await call("GET", "/api/compositions/c/framing")).json() as FramingScene[];
    expect(scenes.find((s) => s.slot === "duel")!.elements.filter((e) => e.kind === "footage")).toEqual([]);
  }, 60_000);
});
