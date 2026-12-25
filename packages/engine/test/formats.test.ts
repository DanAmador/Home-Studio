import { existsSync } from "node:fs";
import sharp from "sharp";
import { link, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, RenderJob, RenderRecord } from "@homestudio/contract/api";
import { fitHosts, fitOf, fitStyle, formatHtml, formatId, formatScene, withFit } from "../src/compositions/project";
import { formatsText } from "../src/agent/conversation-prompt";
import { resolveConfig } from "../src/config";
import type { Renderer } from "../src/renders";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

const ROOT = `<!doctype html>
<html><head><meta name="viewport" content="width=1080, height=1920" /><style>html, body { width: 1080px; height: 1920px; }</style></head>
<body>
  <div id="root" data-composition-id="concept" data-start="0" data-duration="10" data-width="1080" data-height="1920">
    <div id="hook" data-composition-id="hook" data-composition-src="compositions/hook.html" data-start="0" data-duration="5" data-width="1080" data-height="1920"></div>
    <div id="inset" data-composition-id="inset" data-composition-src="compositions/inset.html" data-start="5" data-duration="5" data-width="400" data-height="300"></div>
  </div>
</body></html>`;

describe("a format's root", () => {
  it("is the cut at the format's size: its root and the hosts of its own size resized, saying its format, the page sized", () => {
    const wide = formatHtml(ROOT, { width: 1080, height: 1920 }, { id: "16x9", width: 1920, height: 1080 });
    expect(wide).toContain('<div data-format="16x9" id="root" data-composition-id="concept" data-start="0" data-duration="10" data-width="1920" data-height="1080">');
    expect(wide).toContain('data-composition-src="compositions/hook.html" data-start="0" data-duration="5" data-width="1920" data-height="1080"');
    expect(wide).toContain('data-composition-src="compositions/inset.html" data-start="5" data-duration="5" data-width="400" data-height="300"');
    expect(wide).toContain('<meta name="viewport" content="width=1920, height=1080"');
    expect(wide).toContain('<style data-homestudio-format="16x9">html, body { width: 1920px !important; height: 1080px !important; } :root { --hs-w: 1920px; --hs-h: 1080px; }</style>\n</head>');
    // Made again from a format's root, it says the new one only.
    expect(formatHtml(wide, { width: 1920, height: 1080 }, { id: "9x16", width: 1080, height: 1920 })).toContain('<div data-format="9x16" id="root"');
  });

  it("plays copies of its scenes at its size, each taking the values a scene gives that format", () => {
    const scene = `<template id="hook"><div id="hook-root" data-composition-id="hook" data-width="1080" data-height="1920">
      <div class="sk-shot" data-shot="range-bare" data-target="rect:730,1533,1740,100" data-target-16x9="rect:0,0,3840,2160" data-pad="0"></div>
      <div class="cue" data-cue="zoom" data-crop-9x16="0,0,1,1" data-start="1"></div>
      <div class="cue" data-cue="caption" data-text-at-16x9="middle"></div>
    </div></template>`;
    const wide = formatScene(scene, { width: 1080, height: 1920 }, { id: "16x9", width: 1920, height: 1080 });
    expect(wide).toContain('data-composition-id="hook" data-width="1920" data-height="1080"');
    expect(wide).toContain('data-target="rect:0,0,3840,2160" data-pad="0"');
    expect(wide).not.toContain("data-target-16x9");
    // Another format's value stays where it is; a value the scene has no shared one of is added.
    expect(wide).toContain('data-crop-9x16="0,0,1,1"');
    expect(wide).toContain('<div data-text-at="middle" class="cue" data-cue="caption"');
  });

  it("is named by its aspect", () => {
    expect([formatId(1920, 1080), formatId(3840, 2160), formatId(1080, 1920), formatId(1080, 1080), formatId(2720, 2160)]).toEqual(["16x9", "16x9", "9x16", "1x1", "34x27"]);
    expect(formatId(1080, 1350)).toBe("4x5");
  });
});

/**
 * A scene whose size is not the picture's says how it fits it (HomeStudio#131): the registry's blocks are
 * 1920x1080 almost to a one, and a cut of the owner's may be 1080x1920. The choice is `data-fit`, the engine
 * makes it true with a transform on the host, and the arithmetic is the whole of it.
 */
describe("a scene's fit", () => {
  const tall = { width: 1080, height: 1920 };
  const wide = { width: 1920, height: 1080 };

  it("shows a scene whole: scaled by the smaller ratio and centred, the picture black beside it", () => {
    // A 16:9 block in a 9:16 cut: the full width, 607.5 px of picture, centred top to bottom.
    expect(fitStyle(wide, tall, "whole")).toBe("transform-origin: 0 0; transform: translate(0px, 656.25px) scale(0.5625);");
    // A 9:16 block in a 16:9 cut, the case the research rendered: a centred column 607.5 px wide.
    expect(fitStyle(tall, wide, "whole")).toBe("transform-origin: 0 0; transform: translate(656.25px, 0px) scale(0.5625);");
    // A square block in a 16:9 cut, and a block of the cut's shape but half its size.
    expect(fitStyle({ width: 1080, height: 1080 }, wide, "whole")).toBe("transform-origin: 0 0; transform: translate(420px, 0px) scale(1);");
    expect(fitStyle({ width: 960, height: 540 }, wide, "whole")).toBe("transform-origin: 0 0; transform: translate(0px, 0px) scale(2);");
  });

  it("crops a scene to fill: scaled by the larger ratio, the overflow cut off around its centre", () => {
    expect(fitStyle(wide, tall, "fill")).toBe("transform-origin: 0 0; transform: translate(-1166.667px, 0px) scale(1.777778);");
    expect(fitStyle(tall, wide, "fill")).toBe("transform-origin: 0 0; transform: translate(0px, -1166.667px) scale(1.777778);");
  });

  it("is nothing for a scene of the picture's own size, and nothing for a scene that says no fit", () => {
    expect(fitStyle(wide, wide, "whole")).toBeNull();
    expect(fitStyle(wide, tall, null)).toBeNull();
    expect(fitStyle({ width: 0, height: 0 }, tall, "whole")).toBeNull();
  });

  it("is read per format, a format's own value winning, and any other word meaning none", () => {
    expect(fitOf({ "data-fit": "whole" }, "9x16")).toBe("whole");
    expect(fitOf({ "data-fit": "whole", "data-fit-9x16": "fill" }, "9x16")).toBe("fill");
    expect(fitOf({ "data-fit": "whole", "data-fit-9x16": "fill" }, "16x9")).toBe("whole");
    expect(fitOf({ "data-fit": "whole", "data-fit-16x9": "none" }, "16x9")).toBeNull();
    expect(fitOf({}, "16x9")).toBeNull();
  });

  it("is the engine's transform on the host and nothing of the host's own style: written again, never doubled", () => {
    const transform = fitStyle(wide, tall, "whole")!;
    expect(withFit("position: absolute; inset: 0;", transform)).toBe(`position: absolute; inset: 0; ${transform}`);
    // Written again over itself, and over another fit's, it says one transform.
    expect(withFit(withFit("position: absolute; inset: 0;", fitStyle(wide, tall, "fill")), transform)).toBe(`position: absolute; inset: 0; ${transform}`);
    // A fit taken away leaves the host's own style as it was.
    expect(withFit(withFit("position: absolute; inset: 0;", transform), null)).toBe("position: absolute; inset: 0;");
    expect(withFit(undefined, transform)).toBe(transform);
    expect(withFit(undefined, null)).toBe("");
  });

  it("is made true on every host of a file the format plays, from the size its scene is laid out at there", () => {
    const html = `<div id="root" data-composition-id="c" data-width="1080" data-height="1920">
  <div id="a" data-composition-id="a" data-composition-src="x/a.html" data-fit="whole" style="position: absolute; inset: 0;"></div>
  <div id="b" data-composition-id="b" data-composition-src="x/b.html" data-fit="whole" data-fit-9x16="fill"></div>
  <div id="c" data-composition-id="c" data-composition-src="x/c.html"></div>
</div>`;
    const sizes = { "x/a.html": wide, "x/b.html": wide, "x/c.html": wide };
    const out = fitHosts(html, { id: "9x16", ...tall }, sizes);
    expect(out).toContain(`<div id="a" data-composition-id="a" data-composition-src="x/a.html" data-fit="whole" style="position: absolute; inset: 0; ${fitStyle(wide, tall, "whole")}"></div>`);
    expect(out).toContain(`style="${fitStyle(wide, tall, "fill")}"`);
    // A host that says no fit is left exactly as it was.
    expect(out).toContain(`<div id="c" data-composition-id="c" data-composition-src="x/c.html"></div>`);
    // A scene the format laid out at its own size needs no transform, and one it knows nothing of gets none.
    expect(fitHosts(html, { id: "9x16", ...tall }, { "x/a.html": tall })).not.toContain("transform");
    expect(fitHosts(html, { id: "9x16", ...tall }, {})).not.toContain("transform");
  });

  it("goes on the format's root: each host's transform in that format, and the one the cut's own format left stripped", () => {
    const root = `<!doctype html>
<html><head><meta name="viewport" content="width=1080, height=1920" /></head>
<body>
  <div id="root" data-composition-id="tall" data-start="0" data-duration="4" data-width="1080" data-height="1920">
    <div id="card" data-composition-id="card" data-composition-src="compositions/card.html" data-start="0" data-duration="4" data-fit="whole" style="transform-origin: 0 0; transform: translate(0px, 656.25px) scale(0.5625);"></div>
  </div>
</body></html>`;
    const scenes = { "compositions/card.html": "homestudio-made/formats/16x9/compositions/card.html" };
    const out = formatHtml(root, tall, { id: "16x9", ...wide }, scenes, { [scenes["compositions/card.html"]]: wide });
    // A 16:9 block in a 9:16 cut is the 16:9 format's own size: whole there is the whole picture, so no transform.
    expect(out).toContain('data-composition-src="homestudio-made/formats/16x9/compositions/card.html" data-start="0" data-duration="4" data-fit="whole"');
    expect(out).not.toContain("transform");
    // The composition's own format plays index.html as written, transforms and all.
    expect(formatHtml(root, tall, { id: "9x16", ...tall })).toContain("transform: translate(0px, 656.25px) scale(0.5625);");
    // A square format: the block is fitted again, for that picture.
    const square = formatHtml(root, tall, { id: "1x1", width: 1080, height: 1080 }, scenes, { [scenes["compositions/card.html"]]: wide });
    expect(square).toContain(`style="${fitStyle(wide, { width: 1080, height: 1080 }, "whole")}"`);
  });
});

describe("a composition's formats", () => {
  let engine: Engine;
  let store: string;
  let shots: string;
  const rendered: { folder: string; entry: string; output: string; root: string | null; clip: string | null }[] = [];
  const renderer: Renderer = {
    version: "0.8.82",
    render: async (folder, entry, output) => {
      // HyperFrames reads the project's folder, so the shot a scene refers to is linked into it while the render runs (ADR 0005).
      const clip = await readFile(path.join(folder, "refs", "shots", "t", "alpha", "clip.mp4"), "utf8").catch(() => null);
      rendered.push({ folder, entry, output, root: await readFile(path.join(folder, entry), "utf8").catch(() => null), clip });
      await writeFile(output, "mp4");
    },
  };
  const call = (method: "GET" | "POST" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });

  beforeEach(async () => {
    rendered.length = 0;
    const made = await makeProducer();
    shots = made.shots;
    store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, renderer });
    expect((await call("POST", "/api/compositions", { name: "first", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);
  });
  afterEach(async () => engine.close());

  it("start as its own shape, and gain and lose others; its own can't be taken away", async () => {
    expect(((await call("GET", "/api/compositions/first")).json() as CompositionDetail).formats).toEqual([{ id: "16x9", width: 1920, height: 1080 }]);
    const added = (await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 })).json() as CompositionDetail;
    expect(added.formats).toEqual([
      { id: "16x9", width: 1920, height: 1080 },
      { id: "9x16", width: 1080, height: 1920 },
    ]);
    expect((await call("POST", "/api/compositions/first/formats", { width: 2160, height: 3840 })).statusCode).toBe(409);
    expect((await call("DELETE", "/api/compositions/first/formats/16x9")).statusCode).toBe(409);
    expect((await call("DELETE", "/api/compositions/first/formats/1x1")).statusCode).toBe(404);
    expect(((await call("DELETE", "/api/compositions/first/formats/9x16")).json() as CompositionDetail).formats).toHaveLength(1);
  });

  it("play from the cut as it is: the player asks for index.html at a format, and the file on disk stays the cut", async () => {
    await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 });
    const tall = await call("GET", "/api/compositions/first/files/index.html?format=9x16");
    expect(tall.statusCode).toBe(200);
    expect(tall.body).toContain('data-format="9x16"');
    expect(tall.body).toContain('data-width="1080" data-height="1920"');
    // Its scenes are copies sized for it: HyperFrames sizes a host from the scene it loads.
    expect(tall.body).toContain('data-composition-src="homestudio-made/formats/9x16/compositions/alpha.html"');
    const scene = await readFile(path.join(store, "compositions", "first", "homestudio-made", "formats", "9x16", "compositions", "alpha.html"), "utf8");
    expect(scene).toContain('data-composition-id="alpha" data-start="0" data-duration="0.1" data-width="1080" data-height="1920"');
    expect(await readFile(path.join(store, "compositions", "first", "compositions", "alpha.html"), "utf8")).toContain('data-width="1920" data-height="1080"');
    // Its own shape plays the scenes as they are.
    expect((await call("GET", "/api/compositions/first/files/index.html?format=16x9")).body).toContain('data-composition-src="compositions/alpha.html"');
    expect(tall.body).toContain("window.__timelines = window.__timelines || {};");
    expect((await call("GET", "/api/compositions/first/files/index.html?format=1x1")).statusCode).toBe(404);
    expect(await readFile(path.join(store, "compositions", "first", "index.html"), "utf8")).not.toContain("data-format");
  });

  it("play a shot's own pass where the format has one, and crop the film where it hasn't (ADR 0003)", async () => {
    await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 });
    const before = (await call("GET", "/api/compositions/first")).json() as CompositionDetail;
    expect(before.footage.map((f) => f.passes)).toEqual([[{ format: "9x16", present: false }]]);
    const crop = await readFile(path.join(store, "compositions", "first", "homestudio-made", "formats", "9x16", "compositions", "alpha.html"), "utf8").catch(() => "");
    await call("GET", "/api/compositions/first/files/index.html?format=9x16");
    const cropped = await readFile(path.join(store, "compositions", "first", "homestudio-made", "formats", "9x16", "compositions", "alpha.html"), "utf8");
    expect(cropped).toContain("refs/shots/t/alpha/clip.mp4");
    expect(crop === "" || crop === cropped).toBe(true);
    // A pass filmed for 9:16 sits beside the film; that format's copy plays it, its own shape keeps the film.
    await writeFile(path.join(store, "compositions", "first", "shots", "alpha", "9x16.mp4"), "mp4");
    expect(((await call("GET", "/api/compositions/first")).json() as CompositionDetail).footage[0]!.passes).toEqual([{ format: "9x16", present: true }]);
    await call("GET", "/api/compositions/first/files/index.html?format=9x16");
    const passed = await readFile(path.join(store, "compositions", "first", "homestudio-made", "formats", "9x16", "compositions", "alpha.html"), "utf8");
    expect(passed).toContain("shots/alpha/9x16.mp4");
    expect(passed).not.toContain("clip.mp4");
    expect(passed).toContain("shots/alpha/9x16.data.js");
    expect(await readFile(path.join(store, "compositions", "first", "compositions", "alpha.html"), "utf8")).toContain("refs/shots/t/alpha/clip.mp4");
  });

  it("frames each footage element of a format's copy by Auto from its film's data track, and the own format not at all", async () => {
    const dir = path.join(shots, "fight", "duel");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ recipe: "range", parameters: {}, commit: "abc", fps: 30, width: 1920, height: 1080, frames: 90, filmedAt: "2026-10-01T00:00:00.000Z" }));
    await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 90 }, (_, f) => ({ frame: f, regions: { brute: [800, 400, 100, 200] } }))));
    await writeFile(path.join(dir, "clip.mp4"), "clip");
    const html = `<template id="fight"><div id="fight-root" data-composition-id="fight" data-width="1920" data-height="1080" data-duration="2"><div class="win"><video id="v" class="clip" src="refs/shots/t/fight/duel/clip.mp4" data-start="0" data-duration="2" muted playsinline></video></div></div><script>(function(){window.__timelines["fight"]=gsap.timeline({paused:true});})();</script></template>`;
    const added = await call("POST", "/api/compositions/first/authored", { slot: "fight", html, seconds: 2 });
    expect(added.statusCode, added.body).toBe(201);
    expect((await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 })).statusCode).toBe(201);

    // An older composition's cue runtime, without `frame`, is replaced by today's when a format is built.
    const cues = path.join(store, "compositions", "first", ".hyper", "homestudio-cues.js");
    await mkdir(path.dirname(cues), { recursive: true });
    await writeFile(cues, "/* old runtime */");
    // Building the format's root writes its copies of the scenes.
    expect((await call("GET", "/api/compositions/first/files/index.html?format=9x16")).statusCode).toBe(200);
    expect(await readFile(cues, "utf8")).toContain("frame");
    const copy = await readFile(path.join(store, "compositions", "first", "homestudio-made", "formats", "9x16", "compositions", "fight.html"), "utf8");
    expect(copy).toContain('data-hs-frame="0"');
    expect(copy).toContain('window.homestudioCues.frame("fight"');
    expect(await readFile(path.join(store, "compositions", "first", "compositions", "fight.html"), "utf8")).not.toContain("data-hs-frame");
    // The cue runtime is there for the copy to call, and a scene of the format's own shape isn't framed.
    expect(existsSync(path.join(store, "compositions", "first", ".hyper", "homestudio-cues.js"))).toBe(true);
    expect((await call("GET", "/api/compositions/first/files/index.html?format=16x9")).body).not.toContain("data-hs-frame");
  }, 60_000);

  it("marks an image of a format's copy by its size, read from its file in the composition's folder, and the own format's not at all", async () => {
    const folder = path.join(store, "compositions", "first");
    await mkdir(path.join(folder, "assets"), { recursive: true });
    // A real PNG, 1600 x 900.
    await sharp({ create: { width: 1600, height: 900, channels: 3, background: "#888" } }).png().toFile(path.join(folder, "assets", "wide.png"));
    const html = `<template id="pic"><div id="pic-root" data-composition-id="pic" data-width="1920" data-height="1080" data-duration="2"><div class="win"><img id="i" src="assets/wide.png" alt=""></div></div><script>(function(){window.__timelines["pic"]=gsap.timeline({paused:true});})();</script></template>`;
    const added = await call("POST", "/api/compositions/first/authored", { slot: "pic", html, seconds: 2 });
    expect(added.statusCode, added.body).toBe(201);
    expect((await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 })).statusCode).toBe(201);
    expect((await call("GET", "/api/compositions/first/files/index.html?format=9x16")).statusCode).toBe(200);
    const copy = await readFile(path.join(folder, "homestudio-made", "formats", "9x16", "compositions", "pic.html"), "utf8");
    expect(copy).toMatch(/<img [^>]*id="i" src="assets\/wide\.png" alt="" data-hs-fit="0">/);
    expect(copy).toContain('window.homestudioCues.fit("pic", [{"key":"0","width":1600,"height":900}], 2)');
    expect(await readFile(path.join(folder, ".hyper", "homestudio-cues.js"), "utf8")).toContain("data-hs-fit");
    expect((await call("GET", "/api/compositions/first/files/index.html?format=16x9")).body).not.toContain("data-hs-fit");
  }, 60_000);

  it("film a format's passes only for a format besides its own, and only from a case", async () => {
    expect((await call("POST", "/api/compositions/first/refilm", { format: "9x16" })).statusCode).toBe(404);
    await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 });
    expect((await call("POST", "/api/compositions/first/refilm", { format: "16x9" })).statusCode).toBe(404);
    const answer = (await call("POST", "/api/compositions/first/refilm", { format: "9x16" })).json() as { queued: unknown[]; uncased: string[] };
    expect(answer).toMatchObject({ queued: [], uncased: ["alpha"] });
  });

  it("each render as a job of its own, from its own root, into renders/<composition>/<format>/<id>/", async () => {
    await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 });
    const jobs = (await call("POST", "/api/renders", { composition: "first", label: "both", requestedBy: "ui" })).json() as RenderJob[];
    expect(jobs.map((j) => j.format)).toEqual(["16x9", "9x16"]);
    await vi.waitFor(async () => expect((await call("GET", "/api/renders?composition=first")).json()).toHaveLength(2), { timeout: 5000 });
    expect(rendered.map((r) => r.entry)).toEqual(["index.16x9.html", "index.9x16.html"]);
    expect(rendered[1]!.root).toContain('data-format="9x16"');
    expect(rendered.map((r) => r.clip)).toEqual(["0123456789", "0123456789"]);
    // The links go once it has rendered, and the composition holds no copy of the clip.
    expect(existsSync(path.join(store, "compositions", "first", "refs"))).toBe(false);
    expect(existsSync(path.join(store, "compositions", "first", "shots", "alpha", "clip.mp4"))).toBe(false);
    // A format's root lives only while it renders: left in the folder, HyperFrames' lint finds two roots (multiple_root_compositions).
    expect(existsSync(path.join(store, "compositions", "first", "index.16x9.html"))).toBe(false);
    expect(existsSync(path.join(store, "compositions", "first", "index.9x16.html"))).toBe(false);
    const records = (await call("GET", "/api/renders?composition=first")).json() as RenderRecord[];
    const tall = records.find((r) => r.format === "9x16")!;
    expect(tall).toMatchObject({ width: 1080, height: 1920, label: "both" });
    expect(existsSync(path.join(store, "renders", "first", "9x16", tall.id, "render.mp4"))).toBe(true);
    expect((await call("GET", `/api/renders/first/9x16/${tall.id}/render.mp4`)).statusCode).toBe(200);
    // One format, asked by name; one it doesn't have is refused.
    expect(((await call("POST", "/api/renders", { composition: "first", formats: ["9x16"] })).json() as RenderJob[]).map((j) => j.format)).toEqual(["9x16"]);
    expect((await call("POST", "/api/renders", { composition: "first", formats: ["1x1"] })).statusCode).toBe(400);
    // The roots made for rendering stay out of the store's history.
    expect(await readFile(path.join(store, ".gitignore"), "utf8")).toContain("compositions/*/index.*.html");
  });

  it("are seen by Claude: a snapshot of a format is taken of its root, in a folder linking the project's files, into .hyper/snapshots/", async () => {
    await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 });
    const seen: { index: string; at: number[]; slots: boolean }[] = [];
    const { Compositions } = await import("../src/compositions/compositions");
    const { Store } = await import("../src/store");
    const direct = new Compositions(new Store(store), () => null, { marks: async () => [] } as never);
    const shot = await direct.snapshot("first", "9x16", [1, 2.5], async (folder, at, out) => {
      seen.push({ index: await readFile(path.join(folder, "index.html"), "utf8"), at, slots: existsSync(path.join(folder, "compositions", "alpha.html")) });
      await writeFile(path.join(out, "frame-00-at-1s.png"), "png");
      return [path.join(out, "frame-00-at-1s.png")];
    });
    expect(seen[0]!.index).toContain('data-format="9x16"');
    expect(seen[0]).toMatchObject({ at: [1, 2.5], slots: true });
    expect(shot.format).toBe("9x16");
    expect(shot.files[0]).toMatch(/^\.hyper\/snapshots\/9x16-[a-z0-9]+\/frame-00-at-1s\.png$/);
    expect(existsSync(path.join(store, "compositions", "first", shot.files[0]!))).toBe(true);
    // The project's own files are as they were: links, never moves.
    expect(existsSync(path.join(store, "compositions", "first", "compositions", "alpha.html"))).toBe(true);
  });

  it("are seen during a render without a copy of its footage: a second name goes in as a link (editor-by-hand 817)", async () => {
    const { Compositions } = await import("../src/compositions/compositions");
    const { Store } = await import("../src/store");
    const direct = new Compositions(new Store(store), () => null, { marks: async () => [] } as never);
    const refs = path.join(store, "compositions", "first", "refs", "library", "devlog");
    await mkdir(refs, { recursive: true });
    await writeFile(path.join(store, "long.mp4"), "footage");
    await link(path.join(store, "long.mp4"), path.join(refs, "long.mp4"));
    await writeFile(path.join(refs, "own.html"), "<template></template>");
    await direct.snapshot("first", undefined, [1], async (folder) => {
      const beside = path.join(folder, "refs", "library", "devlog");
      expect((await lstat(path.join(beside, "long.mp4"))).isSymbolicLink()).toBe(true);
      expect(await readFile(path.join(beside, "long.mp4"), "utf8")).toBe("footage");
      expect((await lstat(path.join(beside, "own.html"))).isFile()).toBe(true);
      return [];
    });
  });

  it("are told to Claude: with two, every scene lays itself out for each, and snapshot shows the others", async () => {
    await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 });
    const text = formatsText((await call("GET", "/api/compositions/first")).json() as CompositionDetail).join("\n");
    expect(text).toContain("It renders in 16x9 (1920×1080, its own: index.html is laid out in it), 9x16 (1080×1920)");
    expect(text).toContain('`data-format="<id>"`');
    expect(text).toContain("use the homestudio `snapshot` tool");
  });
});

