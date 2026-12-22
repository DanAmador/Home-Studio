import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import type { CatalogItem } from "@homestudio/contract/catalog";
import { CatalogUnavailable, readCatalogFromCli, type ReadCatalog } from "../src/catalog";
import { resolveConfig } from "../src/config";
import { addWithCli, InstallFailed, parseAdd, targetOf, type AddItem } from "../src/hyperframes-items";
import { CompositionError } from "../src/compositions/record";
import { appliedAlready, mergeSnippet, mountSubcomposition, rootBounds, shapeOf, wiringCall } from "../src/hyperframes-apply";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Installing a registry item into a composition (HomeStudio#120). Everything here runs on a fixture catalog and a
 * stand-in for `hyperframes add` that writes what the CLI writes, so none of it reaches the network; the one test
 * that runs the real pinned CLI is behind HOMESTUDIO_CLI_TESTS, like catalog's.
 */

const FIXTURE: CatalogItem[] = [
  { name: "data-chart", type: "block", title: "Data Chart", description: "Bars grow to their values", tags: ["data", "chart"], dimensions: { width: 1920, height: 1080 }, duration: 15 },
  { name: "count-up", type: "component", title: "Count Up", description: "Numbers that count up", tags: ["counter"] },
  { name: "title-card", type: "block", title: "Title Card", description: "A heading over a dark card", tags: ["title"], dimensions: { width: 1920, height: 1080 }, duration: 4 },
  { name: "zoom-demo", type: "block", title: "Zoom Demo", description: "A transition showcase whose root is called main", tags: ["transition"], dimensions: { width: 1920, height: 1080 }, duration: 3 },
  { name: "empty-block", type: "block", title: "Empty", description: "A block with no root", tags: [] },
  { name: "grain-overlay", type: "component", title: "Grain Overlay", description: "Animated film grain", tags: ["grain"] },
  { name: "badge-pop", type: "component", title: "Badge Pop", description: "A notification badge pops", tags: ["badge"] },
  { name: "shimmer-sweep", type: "component", title: "Shimmer Sweep", description: "A light pass across text", tags: ["shimmer"] },
  { name: "grain-field", type: "component", title: "Grain Field", description: "A drifting dot field", tags: ["background", "grain"] },
  { name: "hw-arrow", type: "component", title: "HW Arrow", description: "A hand-drawn arrow", tags: ["arrow"] },
  { name: "hw-underline", type: "component", title: "HW Underline", description: "A hand-drawn underline", tags: ["handwritten"] },
  { name: "yt-camera-move", type: "component", title: "Camera Move", description: "Zoom, slide and tilt helpers", tags: ["camera"] },
  { name: "camera-shake", type: "component", title: "Camera Shake", description: "Procedural handheld shake", tags: ["camera"] },
  { name: "caption-kinetic-slam", type: "component", title: "Kinetic Slam", description: "One word at a time, slammed in", tags: ["captions", "caption-style"] },
  { name: "morph-text", type: "component", title: "Morph Text", description: "Gooey text morph", tags: ["text"] },
  { name: "bare-page", type: "component", title: "Bare Page", description: "A page with no root and no helpers", tags: [] },
  { name: "header-only", type: "component", title: "Header Only", description: "A comment and nothing else", tags: [] },
  { name: "tilt-card", type: "component", title: "Tilt Card", description: "A card that tilts in", tags: ["card"] },
  { name: "ripple-attach", type: "component", title: "Ripple Attach", description: "A ripple a helper is called for", tags: ["ripple"] },
  { name: "swap-wash", type: "component", title: "Swap Wash", description: "A wash between two layers the host names", tags: ["transition"] },
];

/**
 * Components as the registry ships them (HyperFrames 0.8.106), cut down: a snippet named by an id (grain-overlay), a
 * snippet named by a class with a script and a timeline note (badge-pop), a snippet with no markup at all
 * (shimmer-sweep), a sub-composition with a root and timeline of its own (grain-field), and the three kinds of whole page with no
 * template (HomeStudio#134): a composition of its own (caption-kinetic-slam, morph-text), a toolkit of helpers to copy by hand
 * (hw-arrow, hw-underline, yt-camera-move, camera-shake) and a page with neither (bare-page).
 */
const COMPONENT_PAGES: Record<string, string> = {
  "grain-overlay": `<!--
  Grain Overlay: animated film grain texture.

  Usage: paste this snippet into your composition's HTML.
-->

<div id="grain-overlay" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none; z-index: 100;">
  <div class="grain-texture"></div>
</div>

<style>
  @keyframes hf-grain-noise { 0%, 100% { transform: translate(0, 0); } 50% { transform: translate(-10%, 5%); } }
  #grain-overlay .grain-texture { position: absolute; inset: -50%; opacity: 0.15; animation: hf-grain-noise 0.5s steps(1) infinite; }
</style>
`,
  "badge-pop": `<!--
  Badge Pop: a notification badge.
-->

<div class="hf-transition-badge-pop"><span class="hf-transition-badge-count">3</span></div>

<style>
  .hf-transition-badge-pop { position: absolute; left: 80px; top: 80px; }
</style>

<script>
  (function () {
    document.querySelectorAll(".hf-transition-badge-pop").forEach(function (el) { el.dataset.ready = "1"; });
  })();
</script>

<!--
  Timeline integration:
  tl.fromTo(".hf-transition-badge-count", { scale: 0 }, { scale: 1, duration: 0.4 }, startTime);
-->
`,
  "shimmer-sweep": `<!--
  Shimmer Sweep: animated light pass across text.
-->

<style>
  .shimmer-sweep-target { position: relative; display: inline-block; }
</style>

<script>
  (function () {
    document.querySelectorAll(".shimmer-sweep-target").forEach((el) => { el.dataset.shimmer = "1"; });
  })();
</script>
`,
  // Timeline notes of the plain kind with a `startTime` of their own and a chained call: written into the scene.
  "tilt-card": `<!--
  Tilt Card: a card that tilts in.
-->

<div class="hf-ui-tilt-card"><b>card</b></div>

<style>
  .hf-ui-tilt-card { position: absolute; right: 80px; top: 80px; opacity: 0; }
</style>

<!--
  Timeline integration:
  const startTime = 0;
  tl.fromTo('.hf-ui-tilt-card', { rotateY: -40, opacity: 0 }, { rotateY: 0, opacity: 1, duration: 0.6, ease: 'power3.out' }, startTime)
    .to('.hf-ui-tilt-card', { y: -12, duration: 0.3 }, startTime + 0.8); // settles
-->
`,
  // A note that is a program: the snippet defines a helper and the note says to call it with the timeline. Said, not written.
  "ripple-attach": `<!--
  Ripple Attach: a ripple on an element.

  Usage: paste this snippet, then once the other tweens are defined call:

    attachRipple("#ripple-target", tl, { at: 0.3 });
-->

<div id="ripple-target" class="hf-ui-ripple"></div>

<script>
  window.attachRipple = function (target, tl, opts) { tl.to(target, { scale: 2, duration: 0.5 }, opts.at); };
</script>
`,
  // Plain calls, but on layers the host is to name: written they would tween nothing, so said.
  "swap-wash": `<!--
  Swap Wash: a wash between the outgoing and the incoming layer.
-->

<div class="hf-ui-swap-wash"></div>

<style>
  .hf-ui-swap-wash { position: absolute; inset: 0; opacity: 0; }
</style>

<!--
  Timeline integration:
  tl.to(".hf-ui-swap-out", { opacity: 0, duration: 0.45 }, startTime);
  tl.to(".hf-ui-swap-wash", { opacity: 1, duration: 0.35 }, startTime);
-->
`,
  "grain-field": `<!doctype html>
<!--
  grain-field: HyperFrames video primitive.
  Mount contract: the runtime clones only this template. #root fills the host box.
-->
<html lang="en" data-composition-id="grain-field" data-composition-duration="4">
  <head><meta charset="UTF-8" /><title>Grain Field</title></head>
  <body>
    <template>
      <div id="root" data-composition-id="grain-field" data-duration="4" data-fps="30">
        <style>#root { position: absolute; inset: 0; }</style>
        <script>window.__timelines = window.__timelines || {}; window.__timelines["grain-field"] = gsap.timeline({ paused: true });</script>
      </div>
    </template>
  </body>
</html>
`,
  // A whole page that is a composition of its own, as the registry ships the captions and morph-text: root and size in the
  // body, styles, a font link and GSAP in the head, its sample words in the script, a timeline under the root's id.
  "caption-kinetic-slam": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Kinetic Slam</title>
    <link href="https://fonts.googleapis.com/css2?family=Anton&display=swap" rel="stylesheet" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script>
    <style>
      html, body { width: 1920px; height: 1080px; margin: 0; overflow: hidden; background: transparent; }
      #kinetic-slam { position: relative; width: 1920px; height: 1080px; }
      .kt-word { font-family: "Anton", sans-serif; position: absolute; left: 0; width: 100%; text-align: center; top: 50%; opacity: 0; }
    </style>
  </head>
  <body>
    <div id="kinetic-slam" data-composition-id="caption-kinetic-slam" data-timeline-locked data-start="0" data-duration="8" data-fps="30" data-width="1920" data-height="1080">
      <div id="kt-container"></div>
    </div>
    <script>
      (function () {
        window.__timelines = window.__timelines || {};
        var WORDS = [{ text: "Every", start: 0.0, end: 0.3 }, { text: "great", start: 0.3, end: 0.55 }];
        var tl = gsap.timeline({ paused: true });
        WORDS.forEach(function (w, wi) {
          var el = document.createElement("div");
          el.className = "kt-word";
          el.textContent = w.text.toUpperCase();
          document.getElementById("kt-container").appendChild(el);
          tl.fromTo(el, { opacity: 0 }, { opacity: 1, duration: 0.2 }, w.start);
        });
        window.__timelines["caption-kinetic-slam"] = tl;
      })();
    </script>
  </body>
</html>
`,
  "morph-text": `<!doctype html>
<html lang="en"><head><meta charset="UTF-8" /><style>html, body { width: 1920px; height: 1080px; background: var(--bg, #fff); }</style></head>
<body>
  <div id="morph-text" data-composition-id="morph-text" data-width="1920" data-height="1080" data-duration="15"><ol id="morph-words"><li>Do more with less.</li></ol></div>
  <script>
    window.__timelines = window.__timelines || {};
    window.__timelines["morph-text"] = gsap.timeline({ paused: true });
  </script>
</body></html>
`,
  // A toolkit: the registry types it a snippet and its note says to copy it. Helpers on window, a demonstration around them.
  "hw-arrow": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <style>
      /* ---- hw-arrow: Requires the hw family helpers below in the host script. */
      @font-face { font-family: "Caveat"; src: url("assets/fonts/Caveat-700-latin.woff2") format("woff2"); }
      .hw-arrow { position: absolute; }
    </style>
  </head>
  <body>
    <!-- Self-preview. WIRING (g09): copy the .hw-arrow CSS, the markup pattern and the helpers into your host, then:

           hwArrowBuild("#hw-my-arrow", { arrowStyle: "swoop" });
           hwArrowOn(tl, "#hw-my-arrow", 2.0);
           hwArrowOff(tl, "#hw-my-arrow", 8.0);
    -->
    <div id="hw-ar-root" data-composition-id="hw-arrow" data-start="0" data-duration="4" data-width="1920" data-height="1080"><div class="hw-arrow"></div></div>
    <script>
      (function () {
        window.__timelines = window.__timelines || {};
        window.hwBoil = function (tl, target, opts) {};
        window.hwArrowBuild = function (target, config) {};
        window.hwArrowOn = function (tl, target, at) {};
        window.hwArrowOff = function (tl, target, at) {};
        var tl = gsap.timeline({ paused: true });
        window.hwArrowOn(tl, "#demo", 0.4);
        window.__timelines["hw-arrow"] = tl;
      })();
    </script>
  </body>
</html>
`,
  "hw-underline": `<!doctype html>
<html lang="en"><head><style>/* hw-underline: Requires the hw-boil helpers in the host. */ .hw-mark { position: absolute; }</style></head>
<body>
  <!-- Self-preview. WIRING: copy the .hw-mark CSS and the helpers, AND the hw-boil helpers. Then:
         hwMarkOn(tl, "#hw-my-mark", 2.0);
  -->
  <div id="hw-un-root" data-composition-id="hw-underline" data-start="0" data-duration="4"></div>
  <script>window.hwMarkOn = function (tl, target, at) {}; window.hwMarkOff = function (tl, target, at) {};</script>
</body></html>
`,
  "yt-camera-move": `<!doctype html>
<html lang="en"><head><style>.yt-cm-defocus { position: absolute; inset: 0; opacity: 0; }</style></head>
<body>
  <!-- Self-preview wrapper. WIRING: copy the .yt-cm-defocus CSS and the helpers into your host script. Then drive any wrapper:

         ytCameraMove(tl, "#video-wrap", 5.0, { zoom: 0.11, slideY: -24 });
         ytCameraReset(tl, "#video-wrap", 9.0);
  -->
  <div id="yt-cm-root" data-composition-id="yt-camera-move" data-start="0" data-duration="4"><div id="yt-cm-stage">FOOTAGE</div></div>
  <script>
    window.ytCameraMove = function (tl, target, at, opts) {};
    window.ytCameraReset = function (tl, target, at, opts) {};
  </script>
</body></html>
`,
  "camera-shake": `<!doctype html>
<html lang="en"><head><style>.camera-shake-frame { position: absolute; inset: 0; overflow: hidden; }</style></head>
<body>
  <!--
    WIRING (what you copy into a host composition):
      1. the .camera-shake-frame CSS above
      2. the cameraShake() helper in the script below
      3. wrap the thing you want shot in <div class="camera-shake-frame"><div class="camera-shake-rig" id="shot">...</div></div>
      4. drive it from your paused timeline:
           cameraShake(tl, "#shot", { profile: "handheld-wideangle-strong", duration: 8 });
  -->
  <div id="cs-root" data-composition-id="camera-shake" data-start="0" data-duration="6"></div>
  <script>window.cameraShake = function (tl, target, opts) {};</script>
</body></html>
`,
  // No template, no root and no helpers: nothing to mount and nothing to merge. Its comment quotes a root, which is not one.
  "bare-page": `<!doctype html>
<html lang="en"><head><style>p { color: red; }</style></head>
<body><!-- put <div data-composition-id="bare-page"> around this --><p>hello</p><script>var root = '<div data-composition-id="bare-page">';</script></body></html>
`,
  "header-only": `<!-- Header Only: build it yourself, there is nothing here to paste. -->\n`,
};

/**
 * A block as the registry ships one: a whole page, not a template, its root named for the block (or `main`), with the
 * variables it declares and a paused timeline registered under its root's id.
 */
const blockPage = (name: string, root = name) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <style>
      #${root}-stage { position: absolute; inset: 0; background: #101418; color: #fff; display: flex; align-items: center; justify-content: center; }
      [data-composition-id="${root}"] h2 { font-family: sans-serif; font-size: 96px; margin: 0; }
    </style>
  </head>
  <body>
    <div id="${root}-stage" data-composition-id="${root}" data-start="0" data-duration="4" data-width="1920" data-height="1080" data-composition-variables='[{"id":"heading","type":"string","label":"Heading","default":"Chapter two"}]'>
      <h2 id="${root}-heading" data-var-text="heading">Chapter two</h2>
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      var tl = gsap.timeline({ paused: true });
      tl.fromTo("#${root}-heading", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 0);
      window.__timelines["${root}"] = tl;
    </script>
  </body>
</html>
`;
const PAGES: Record<string, string> = { "title-card": blockPage("title-card"), "zoom-demo": blockPage("zoom-demo", "main"), "empty-block": "<p>no root here</p>\n" };

/** What the CLI leaves in a folder it ran `add` in: the item, `hyperframes.json` and the lock; a second item adds to those. */
const fakeAdd = (calls: string[] = []): AddItem => async (folder, name) => {
  calls.push(name);
  const item = FIXTURE.find((i) => i.name === name)!;
  const rel = item.type === "block" ? `compositions/${name}.html` : `compositions/components/${name}.html`;
  await mkdir(path.dirname(path.join(folder, rel)), { recursive: true });
  await writeFile(path.join(folder, rel), PAGES[name] ?? COMPONENT_PAGES[name] ?? `<div data-composition-id="${name}"></div>\n`);
  await writeFile(path.join(folder, "hyperframes.json"), JSON.stringify({ paths: { blocks: "compositions", components: "compositions/components" } }));
  await writeFile(path.join(folder, "hyperframes.lock.json"), JSON.stringify({ [rel]: "hash" }));
  return { written: [rel], preserved: [] };
};

let engine: Engine;
let store: string;
let calls: string[];
/** What the engine's catalog read and `add` do now: a test swaps them before its first request. */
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

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const folder = () => path.join(store, "compositions", "devlog");
const read = (rel: string) => readFile(path.join(folder(), rel), "utf8");
const detail = async () => (await call("GET", "/api/compositions/devlog")).json() as CompositionDetail;
const install = (name: string, composition = "devlog", at?: number) => call("POST", `/api/compositions/${composition}/hyperframes/items`, at === undefined ? { name } : { name, at });

describe("installing a block or a component", () => {
  it("puts a block where hyperframes.json says, as one change Undo takes back and Redo brings again", async () => {
    const before = (await detail()).history?.head ?? null;
    const res = await install("data-chart");
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json() as { item: unknown; files: string[]; composition: CompositionDetail };
    expect(body.item).toEqual({ name: "data-chart", type: "block" });
    expect(body.files).toEqual(["compositions/data-chart.html"]);
    expect(await read("compositions/data-chart.html")).toContain('data-composition-id="data-chart"');
    // One change: what the CLI wrote beside the file (its project file and lock) is in it, and the label says what was added.
    expect(body.composition.history?.undo).toBe("added block data-chart");
    expect(body.composition.history?.head).not.toBe(before);
    const log = (await read("edits.jsonl")).trim().split("\n").map((l) => JSON.parse(l) as { label: string; files: string[]; kind: string });
    expect(log.filter((e) => e.label === "added block data-chart")).toHaveLength(1);
    expect(log.at(-1)!.files.sort()).toEqual(["compositions/data-chart.html", "hyperframes.json", "hyperframes.lock.json"]);

    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(existsSync(path.join(folder(), "compositions/data-chart.html"))).toBe(false);
    expect(existsSync(path.join(folder(), "hyperframes.json"))).toBe(false);
    expect((await call("POST", "/api/compositions/devlog/redo")).statusCode).toBe(200);
    expect(await read("compositions/data-chart.html")).toContain("data-chart");
  }, 30_000);

  it("puts a component under compositions/components, and Undo removes it again", async () => {
    const res = await install("count-up");
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ item: { name: "count-up", type: "component" }, files: ["compositions/components/count-up.html"] });
    expect(existsSync(path.join(folder(), "compositions/components/count-up.html"))).toBe(true);
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(existsSync(path.join(folder(), "compositions/components/count-up.html"))).toBe(false);
  }, 30_000);

  it("is two changes for two installs, each taken back alone", async () => {
    await install("data-chart");
    await install("count-up");
    await call("POST", "/api/compositions/devlog/undo");
    expect(existsSync(path.join(folder(), "compositions/components/count-up.html"))).toBe(false);
    expect(existsSync(path.join(folder(), "compositions/data-chart.html"))).toBe(true);
  }, 30_000);

  it("changes nothing in the composition's cut: the files are in the folder and no scene is added", async () => {
    const scenes = (await detail()).shotsInOrder.map((s) => s.slot);
    await install("data-chart");
    expect((await detail()).shotsInOrder.map((s) => s.slot)).toEqual(scenes);
  }, 30_000);
});

describe("putting a block on the cut", () => {
  const slots = (d: CompositionDetail) => d.shotsInOrder.map((s) => s.slot);

  it("makes the block a scene at the second asked for, its seconds added, its variables on it, and Undo takes install and scene back as one change", async () => {
    const before = await detail();
    const res = await install("title-card", "devlog", before.shotsInOrder[0]!.seconds + 0.1);
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json() as { files: string[]; scene: { slot: string; at: number; seconds: number }; composition: CompositionDetail };
    expect(body.files).toEqual(["compositions/title-card.html"]);
    expect(body.scene).toEqual({ slot: "title-card", at: before.shotsInOrder[0]!.seconds + 0.1, seconds: 4 });
    // Past the first scene's middle: after it, before the second.
    expect(slots(body.composition)).toEqual([before.shotsInOrder[0]!.slot, "title-card", ...before.shotsInOrder.slice(1).map((s) => s.slot)]);
    const placed = body.composition.shotsInOrder[1]!;
    expect(placed).toMatchObject({ slot: "title-card", authored: true, seconds: 4, start: before.shotsInOrder[0]!.seconds });
    expect(body.composition.seconds).toBeCloseTo(before.seconds + 4, 2);
    // What the block declares reaches the scene, as it does for any scene.
    expect(placed.variables.map((v) => v.id)).toEqual(["heading"]);
    expect(await read("compositions/title-card.html")).toContain('data-composition-id="title-card"');

    // One change: the install's files and the scene are in the same entry, and the answer's undo says so.
    expect(body.composition.history?.undo).toBe(`added block title-card at ${before.shotsInOrder[0]!.seconds + 0.1} s`);
    const log = (await read("edits.jsonl")).trim().split("\n").map((l) => JSON.parse(l) as { label: string; files: string[] });
    const entry = log.filter((e) => e.label.startsWith("added block title-card"));
    expect(entry).toHaveLength(1);
    expect(entry[0]!.files).toEqual(expect.arrayContaining(["compositions/title-card.html", "hyperframes.json", "hyperframes.lock.json", "composition.json"]));

    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    const undone = await detail();
    expect(slots(undone)).toEqual(slots(before));
    expect(undone.seconds).toBeCloseTo(before.seconds, 2);
    expect(existsSync(path.join(folder(), "compositions/title-card.html"))).toBe(false);
    expect(existsSync(path.join(folder(), "hyperframes.json"))).toBe(false);
    // Nothing is left of it, so a single Undo was the whole of it; and Redo brings both again.
    expect((await call("POST", "/api/compositions/devlog/redo")).statusCode).toBe(200);
    expect(slots(await detail())).toEqual(slots(body.composition));
    expect(existsSync(path.join(folder(), "compositions/title-card.html"))).toBe(true);
  }, 60_000);

  it("is an intro at 0 and an outro at a second past the end: the engine has the second and no other word", async () => {
    const before = await detail();
    const intro = await install("title-card", "devlog", 0);
    expect(intro.statusCode, intro.body).toBe(201);
    expect(slots(intro.json().composition)).toEqual(["title-card", ...slots(before)]);
    await call("POST", "/api/compositions/devlog/undo");
    const outro = await install("title-card", "devlog", before.seconds + 100);
    expect(outro.statusCode, outro.body).toBe(201);
    expect(slots(outro.json().composition)).toEqual([...slots(before), "title-card"]);
  }, 60_000);

  it("plays a block whose root is called main as a scene of its own name", async () => {
    const res = await install("zoom-demo", "devlog", 0);
    expect(res.statusCode, res.body).toBe(201);
    const file = await read("compositions/zoom-demo.html");
    expect(file).toContain('data-composition-id="zoom-demo"');
    expect(file).toContain('__timelines["zoom-demo"]');
    expect(file).not.toContain('"main"');
    expect(slots(res.json().composition)[0]).toBe("zoom-demo");
  }, 60_000);

  it("installs and puts nothing on the cut when no second is asked for, as before", async () => {
    const before = slots(await detail());
    const res = await install("title-card");
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().scene).toBeUndefined();
    expect(slots(await detail())).toEqual(before);
  }, 30_000);

  it("refuses a component at a second, before running anything: it is applied to a scene", async () => {
    const res = await install("count-up", "devlog", 0);
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("applied to a scene");
    expect(calls).toEqual([]);
  });

  it("refuses a block whose name a scene holds already, before the CLI runs, and leaves the scene as it was", async () => {
    expect((await install("title-card", "devlog", 0)).statusCode).toBe(201);
    const scene = await read("compositions/title-card.html");
    const res = await install("title-card", "devlog", 0);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain("compositions/title-card.html already");
    expect(calls).toEqual(["title-card"]);
    expect(await read("compositions/title-card.html")).toBe(scene);
  }, 60_000);

  it("takes the install away again when the block cannot be placed, so no file is left beside a cut that does not have it", async () => {
    await install("count-up");
    const lock = await read("hyperframes.lock.json");
    const res = await install("empty-block", "devlog", 0);
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("has no root");
    expect(existsSync(path.join(folder(), "compositions/empty-block.html"))).toBe(false);
    // `add`'s own record is as it was before the failed install.
    expect(await read("hyperframes.lock.json")).toBe(lock);
    // Nothing changed behind the engine's back, so the next change is the only one recorded after.
    const next = await install("title-card", "devlog", 0);
    expect(next.statusCode, next.body).toBe(201);
    const log = (await read("edits.jsonl")).trim().split("\n").map((l) => JSON.parse(l) as { label: string });
    expect(log.map((e) => e.label).filter((l) => /outside/.test(l))).toEqual([]);
  }, 60_000);
});

describe("applying a component to a scene", () => {
  const apply = (name: string, slot = "title-card", composition = "devlog") => call("POST", `/api/compositions/${composition}/scenes/${slot}/hyperframes/items`, { name });
  /** A block put on the cut is the scene these are applied to: an authored scene whose root is the block's. */
  const withScene = async () => {
    const res = await install("title-card", "devlog", 0);
    expect(res.statusCode, res.body).toBe(201);
    calls.length = 0;
  };
  const sceneFile = () => read("compositions/title-card.html");
  const labels = async () => (await read("edits.jsonl")).trim().split("\n").map((l) => JSON.parse(l) as { label: string; files: string[] });

  it("merges a snippet into the scene's file: its markup last in the root, its style after the scene's, its script ahead of the timeline's; and Undo takes install and application back as one change", async () => {
    await withScene();
    const before = await sceneFile();
    const res = await apply("badge-pop");
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json() as { item: unknown; installed: boolean; files: string[]; scene: unknown; wiring: string[]; composition: CompositionDetail };
    expect(body).toMatchObject({ item: { name: "badge-pop", type: "component" }, installed: true, files: ["compositions/components/badge-pop.html"], scene: { slot: "title-card", how: "merged" } });
    // Its note holds plain timeline calls, so they are written into the scene and nothing is left to say.
    expect(body.wiring).toEqual([]);
    // And the answer counts what it wrote, so the studio can tell this from a component that is in the scene and inert (HomeStudio#139).
    expect(body).toMatchObject({ wired: 1, bare: false });

    const file = await sceneFile();
    const root = rootBounds(file)!;
    const markup = file.indexOf('<div class="hf-transition-badge-pop">');
    expect(markup).toBeGreaterThan(root.openEnd);
    expect(markup).toBeLessThan(root.close);
    // The scene's own style stays first and the snippet's follows it, outside the root where the scene's is.
    expect(file.indexOf(".hf-transition-badge-pop { position")).toBeGreaterThan(file.indexOf("#title-card-stage {"));
    expect(file.indexOf('querySelectorAll(".hf-transition-badge-pop")')).toBeLessThan(file.indexOf("window.__timelines"));
    expect(file).not.toContain("Timeline integration");
    expect(file).not.toContain("Badge Pop: a notification badge");
    // The note's call is in a script of its own right after the one that registers the scene's timeline, on that timeline.
    const registers = file.indexOf('window.__timelines["title-card"]');
    const written = file.indexOf('tl.fromTo(".hf-transition-badge-count"');
    expect(written).toBeGreaterThan(file.indexOf("</script>", registers));
    expect(file.slice(file.lastIndexOf("<script>", written), written)).toContain('var tl = window.__timelines["title-card"];');
    // It is still the scene it was, with its variables and its length.
    expect(body.composition.shotsInOrder[0]).toMatchObject({ slot: "title-card", seconds: 4 });
    expect(body.composition.shotsInOrder[0]!.variables.map((v) => v.id)).toEqual(["heading"]);

    // One change: the component's files and the scene's file are in the same entry.
    expect(body.composition.history?.undo).toBe("applied component badge-pop to title-card");
    const entry = (await labels()).filter((e) => e.label.includes("applied component badge-pop"));
    expect(entry).toHaveLength(1);
    expect(entry[0]!.files).toEqual(expect.arrayContaining(["compositions/components/badge-pop.html", "compositions/title-card.html", "hyperframes.lock.json"]));

    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(await sceneFile()).toBe(before);
    expect(existsSync(path.join(folder(), "compositions/components/badge-pop.html"))).toBe(false);
    expect((await call("POST", "/api/compositions/devlog/redo")).statusCode).toBe(200);
    expect(await sceneFile()).toBe(file);
    expect(existsSync(path.join(folder(), "compositions/components/badge-pop.html"))).toBe(true);
  }, 90_000);

  /** Runs the scripts of a scene's file that come after the one registering its timeline, on a stand-in timeline that records its calls. */
  const wiredCalls = (file: string, key = "title-card") => {
    const recorded: unknown[][] = [];
    const tl: Record<string, unknown> = {};
    const chain = new Proxy(tl, { get: (_t, method) => (...args: unknown[]) => (recorded.push([method, ...args]), chain) });
    const after = file.slice(file.indexOf("</script>", file.indexOf("window.__timelines[")) + 9);
    for (const m of after.matchAll(/<script>([\s\S]*?)<\/script>/g)) vm.runInNewContext(m[1]!, { window: { __timelines: { [key]: chain } } });
    return recorded;
  };

  it("writes a component's timeline calls into the scene, onto the scene's timeline from its start, and Undo takes them back with the rest", async () => {
    await withScene();
    const before = await sceneFile();
    const res = await apply("badge-pop");
    expect(res.statusCode, res.body).toBe(201);
    const file = await sceneFile();
    // Run as the scene runs them: the note's call lands on the registered timeline, at the scene's start.
    expect(wiredCalls(file).map((c) => [c[0], c[1], c[4]])).toEqual([["fromTo", ".hf-transition-badge-count", 0]]);
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(await sceneFile()).toBe(before);
    expect((await call("POST", "/api/compositions/devlog/redo")).statusCode).toBe(200);
    expect(await sceneFile()).toBe(file);
  }, 90_000);

  it("writes a note that defines its own startTime and chains its calls, with the start at the scene's own 0", async () => {
    await withScene();
    const res = await apply("tilt-card");
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().wiring).toEqual([]);
    const file = await sceneFile();
    expect(file).not.toContain("// settles");
    const recorded = wiredCalls(file);
    expect(recorded.map((c) => [c[0], c[1]])).toEqual([["fromTo", ".hf-ui-tilt-card"], ["to", ".hf-ui-tilt-card"]]);
    expect(recorded[0]![4]).toBe(0);
    expect(recorded[1]![3]).toBe(0.8);
    // Applied twice it is refused as any component is, and the timeline calls are not written a second time.
    expect((await apply("tilt-card")).statusCode).toBe(409);
    expect(await sceneFile()).toBe(file);
  }, 90_000);

  it("applies a component whose note is a program and says so: the markup and script are in the scene, the note comes back in the answer, nothing of it is written", async () => {
    await withScene();
    const res = await apply("ripple-attach");
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json() as { wiring: string[] };
    expect(body.wiring).toHaveLength(1);
    expect(body.wiring[0]).toContain('attachRipple("#ripple-target", tl, { at: 0.3 });');
    expect(res.json()).toMatchObject({ wired: 0, bare: false });
    const file = await sceneFile();
    expect(file).toContain('id="ripple-target"');
    expect(file).toContain("window.attachRipple = function");
    expect(file).not.toContain('attachRipple("#ripple-target"');
    expect(wiredCalls(file)).toEqual([]);
  }, 90_000);

  it("says, and does not write, calls on a layer the component does not bring and the host is to name", async () => {
    await withScene();
    const res = await apply("swap-wash");
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json() as { wiring: string[] };
    expect(body.wiring).toHaveLength(1);
    expect(body.wiring[0]).toContain(".hf-ui-swap-out");
    const file = await sceneFile();
    expect(file).toContain('class="hf-ui-swap-wash"');
    expect(file).not.toContain("hf-ui-swap-out");
    expect(wiredCalls(file)).toEqual([]);
  }, 90_000);

  it("applies a component with no note exactly as before: nothing written beside its own pieces, nothing said", async () => {
    await withScene();
    const before = await sceneFile();
    const res = await apply("grain-overlay");
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ wiring: [], wired: 0, bare: false });
    const file = await sceneFile();
    expect(file.match(/<script/g)).toHaveLength(before.match(/<script/g)!.length);
    expect(file).not.toContain("var startTime");
  }, 90_000);

  it("refuses a component with timeline calls to write into a scene that registers no timeline, and takes the install back", async () => {
    await withScene();
    const bare = (await sceneFile()).replace(/window\.__timelines/g, "window.__plain");
    expect(await call("PUT", "/api/compositions/devlog/scenes/title-card/html", { html: bare }).then((r) => r.statusCode)).toBe(200);
    const lock = await read("hyperframes.lock.json");
    const res = await apply("badge-pop");
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().message).toContain("registers no timeline");
    expect(existsSync(path.join(folder(), "compositions/components/badge-pop.html"))).toBe(false);
    expect(await read("hyperframes.lock.json")).toBe(lock);
    expect(await sceneFile()).toBe(bare);
  }, 90_000);

  it("does not double a component applied twice: a second application is refused, nothing is written and nothing is recorded", async () => {
    await withScene();
    expect((await apply("grain-overlay")).statusCode).toBe(201);
    const file = await sceneFile();
    const log = await labels();
    const res = await apply("grain-overlay");
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain('has the component "grain-overlay" already');
    expect(res.json().message).toContain('id="grain-overlay"');
    expect(await sceneFile()).toBe(file);
    expect(file.split('id="grain-overlay"')).toHaveLength(2);
    expect(await labels()).toEqual(log);
    // Neither a second install: the file was there.
    expect(calls).toEqual(["grain-overlay"]);
  }, 90_000);

  it("still sees the component when the owner has changed what the snippet put in: a class added to its wrapper, its style retuned", async () => {
    await withScene();
    expect((await apply("badge-pop")).statusCode).toBe(201);
    const file = await sceneFile();
    const edited = file.replace('class="hf-transition-badge-pop"', 'class="mine hf-transition-badge-pop big"').replace("left: 80px", "left: 400px");
    expect(edited).not.toBe(file);
    expect(await call("PUT", "/api/compositions/devlog/scenes/title-card/html", { html: edited }).then((r) => r.statusCode)).toBe(200);
    const res = await apply("badge-pop");
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().message).toContain('class="hf-transition-badge-pop"');
  }, 90_000);

  it("names a snippet that has no markup by its own style and script, as written", async () => {
    await withScene();
    const first = await apply("shimmer-sweep");
    expect(first.statusCode).toBe(201);
    // It brought no element, which the answer says, so the studio can say that something of the owner's is still to be aimed at.
    expect(first.json()).toMatchObject({ bare: true });
    const file = await sceneFile();
    expect(file).toContain(".shimmer-sweep-target { position: relative; display: inline-block; }");
    expect(file.indexOf('querySelectorAll(".shimmer-sweep-target")')).toBeLessThan(file.indexOf("window.__timelines"));
    const res = await apply("shimmer-sweep");
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain("its own style and script");
    expect(await sceneFile()).toBe(file);
  }, 90_000);

  it("mounts a component that is a sub-composition by a host in the scene's root, over what is there, as HyperFrames mounts one", async () => {
    await withScene();
    const res = await apply("grain-field");
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ installed: true, scene: { slot: "title-card", how: "mounted" }, wiring: [], wired: 0, bare: false });
    const file = await sceneFile();
    const root = rootBounds(file)!;
    const host = file.indexOf('data-composition-src="compositions/components/grain-field.html"');
    expect(host).toBeGreaterThan(root.openEnd);
    expect(host).toBeLessThan(root.close);
    // The registry tags it a background, so it is the root's first child and on the layer below the lowest.
    expect(file.slice(root.openEnd).trimStart()).toMatch(/^<div data-composition-id="grain-field"/);
    expect(file).toContain('<div data-composition-id="grain-field" data-composition-src="compositions/components/grain-field.html" data-start="0" data-duration="4" data-track-index="-1"');
    // Its page is not pasted: no second root and no second timeline in the scene.
    expect(file).not.toContain('id="root"');
    expect(file.match(/window\.__timelines\["/g)).toHaveLength(1);
    expect((await apply("grain-field")).statusCode).toBe(409);
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(await sceneFile()).not.toContain("grain-field");
  }, 90_000);

  it("puts a sub-composition that is not a background over the scene, on the layer above the highest", () => {
    const bare = `<template id="s"><div data-composition-id="s" data-duration="2"><i data-track-index="2"></i></div></template>`;
    expect(mountSubcomposition(bare, "count-up", "c.html", 2)).toContain('data-track-index="3" style="position:absolute;inset:0"></div>\n</div>');
    expect(mountSubcomposition(bare, "grain-field", "g.html", 2, true)).toContain('"s" data-duration="2"><div data-composition-id="grain-field"');
  });

  it("applies a component installed for another scene without installing it again, and Undo takes only the application", async () => {
    await withScene();
    expect((await install("zoom-demo", "devlog", 100)).statusCode).toBe(201);
    expect((await apply("grain-overlay")).statusCode).toBe(201);
    calls.length = 0;
    const res = await apply("grain-overlay", "zoom-demo");
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ installed: false, files: [] });
    expect(calls).toEqual([]);
    expect(await read("compositions/zoom-demo.html")).toContain('id="grain-overlay"');
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(await read("compositions/zoom-demo.html")).not.toContain('id="grain-overlay"');
    // The component's file and its first application are the earlier change's, and stay.
    expect(existsSync(path.join(folder(), "compositions/components/grain-overlay.html"))).toBe(true);
    expect(await sceneFile()).toContain('id="grain-overlay"');
  }, 120_000);

  it("refuses a scene that is not there before anything is installed, and a scene of footage, which HomeStudio writes", async () => {
    const missing = await apply("grain-overlay", "nope-scene");
    expect(missing.statusCode).toBe(404);
    expect(calls).toEqual([]);
    expect(existsSync(path.join(folder(), "compositions/components/grain-overlay.html"))).toBe(false);
    const footage = (await detail()).shotsInOrder[0]!.slot;
    const res = await apply("grain-overlay", footage);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain("isn't an authored scene");
    expect(calls).toEqual([]);
    expect(existsSync(path.join(folder(), "hyperframes.json"))).toBe(false);
    expect((await apply("grain-overlay", "title-card", "nope")).statusCode).toBe(404);
  }, 60_000);

  it("refuses a block, which is put on the cut with at and not applied to a scene, before running anything", async () => {
    await withScene();
    const res = await apply("data-chart");
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("put on the cut");
    expect(calls).toEqual([]);
    expect(existsSync(path.join(folder(), "compositions/data-chart.html"))).toBe(false);
  }, 60_000);

  it("refuses an item the registry does not have, and a name that is not one", async () => {
    await withScene();
    expect((await apply("grain-overlai")).statusCode).toBe(404);
    expect(await call("POST", "/api/compositions/devlog/scenes/title-card/hyperframes/items", { name: "Grain Overlay" }).then((r) => r.statusCode)).toBe(400);
    expect(calls).toEqual([]);
  }, 60_000);

  it("takes the install away again when the component is only a comment, and leaves the scene as it was", async () => {
    await withScene();
    const before = await sceneFile();
    const lock = await read("hyperframes.lock.json");
    const empty = await apply("header-only");
    expect(empty.statusCode).toBe(400);
    expect(empty.json().message).toContain("nothing to merge");
    expect(existsSync(path.join(folder(), "compositions/components/header-only.html"))).toBe(false);
    expect(await read("hyperframes.lock.json")).toBe(lock);
    expect(await sceneFile()).toBe(before);
    // Nothing was changed behind the engine's back.
    const next = await apply("grain-overlay");
    expect(next.statusCode, next.body).toBe(201);
    expect((await labels()).map((e) => e.label).filter((l) => /outside/.test(l))).toEqual([]);
  }, 90_000);

  it("mounts a caption that is a whole page with no template as it stands: its file kept whole, a host in the scene's root, Undo takes both", async () => {
    await withScene();
    const res = await apply("caption-kinetic-slam");
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ installed: true, scene: { slot: "title-card", how: "mounted" }, wiring: [] });
    // Nothing is converted: the installed file is the page the registry ships, head and all, which HyperFrames reads as it is.
    expect(await read("compositions/components/caption-kinetic-slam.html")).toBe(COMPONENT_PAGES["caption-kinetic-slam"]);
    const file = await sceneFile();
    const root = rootBounds(file)!;
    const host = file.indexOf('data-composition-src="compositions/components/caption-kinetic-slam.html"');
    expect(host).toBeGreaterThan(root.openEnd);
    expect(host).toBeLessThan(root.close);
    // Over the scene's content, not behind it: a caption is read, and the registry does not tag it a background.
    expect(file).toContain('<div data-composition-id="caption-kinetic-slam" data-composition-src="compositions/components/caption-kinetic-slam.html" data-start="0" data-duration="4" data-track-index="1" style="position:absolute;inset:0"></div>');
    // Its page is not pasted: no second root, no second timeline, none of its sample words in the scene.
    expect(file).not.toContain("kt-container");
    expect(file.match(/window\.__timelines\["/g)).toHaveLength(1);
    expect((await apply("caption-kinetic-slam")).statusCode).toBe(409);
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(await sceneFile()).not.toContain("caption-kinetic-slam");
    expect(existsSync(path.join(folder(), "compositions/components/caption-kinetic-slam.html"))).toBe(false);
    // And Redo brings the file and the host again together.
    expect((await call("POST", "/api/compositions/devlog/redo")).statusCode).toBe(200);
    expect(await sceneFile()).toContain('data-composition-src="compositions/components/caption-kinetic-slam.html"');
    expect(existsSync(path.join(folder(), "compositions/components/caption-kinetic-slam.html"))).toBe(true);
  }, 90_000);

  it("mounts morph-text, a page whose id is also its element's id, by the id its root declares", async () => {
    await withScene();
    const res = await apply("morph-text");
    expect(res.statusCode, res.body).toBe(201);
    expect(await sceneFile()).toContain('<div data-composition-id="morph-text" data-composition-src="compositions/components/morph-text.html"');
  }, 90_000);

  it("refuses a toolkit page by what the file is: the helpers it defines, the call its note gives and what else it asks for; the install is taken back", async () => {
    await withScene();
    const before = await sceneFile();
    const lock = await read("hyperframes.lock.json");
    const said: Record<string, string> = {};
    for (const name of ["hw-arrow", "hw-underline", "yt-camera-move", "camera-shake"]) {
      const res = await apply(name);
      expect(res.statusCode, name).toBe(400);
      said[name] = res.json().message as string;
      expect(existsSync(path.join(folder(), `compositions/components/${name}.html`)), name).toBe(false);
    }
    // Each says what it is in its own words, not one sentence for the lot.
    expect(new Set(Object.values(said)).size).toBe(4);
    expect(said["yt-camera-move"]).toContain("toolkit to copy by hand");
    expect(said["yt-camera-move"]).toContain("2 helpers on window (ytCameraMove, ytCameraReset)");
    expect(said["yt-camera-move"]).toContain('ytCameraMove(tl, "#video-wrap", 5.0, { zoom: 0.11, slideY: -24 })');
    // `#video-wrap` is a target in an example, not the host being asked to wrap anything.
    expect(said["yt-camera-move"]).not.toContain("rig");
    expect(said["camera-shake"]).toContain("wrapped in a frame and a rig");
    expect(said["hw-underline"]).toContain("the hw-boil helpers");
    expect(said["hw-arrow"]).toContain("the hw family helpers");
    expect(said["hw-arrow"]).toContain("its font file assets/fonts/Caveat-700-latin.woff2");
    expect(said["hw-arrow"]).toContain("hwArrowOn(tl, \"#hw-my-arrow\", 2.0)");
    for (const message of Object.values(said)) expect(message).toContain("nothing was applied and nothing was installed");
    expect(await read("hyperframes.lock.json")).toBe(lock);
    expect(await sceneFile()).toBe(before);
  }, 90_000);

  it("refuses a whole page that has neither a root nor helpers, naming that, and quoting a root in a comment or a script does not make one", async () => {
    await withScene();
    const before = await sceneFile();
    const res = await apply("bare-page");
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("no element with data-composition-id");
    expect(existsSync(path.join(folder(), "compositions/components/bare-page.html"))).toBe(false);
    expect(await sceneFile()).toBe(before);
  }, 90_000);
});

describe("the pieces of applying a component", () => {
  const scene = `<template id="s">\n<style>#s-stage { position: absolute; }</style>\n<div id="s-stage" data-composition-id="s" data-start="0" data-duration="4">\n<p>a <div>b</div></p>\n<script>var x = "</div>";</script>\n</div>\n<script>window.__timelines = {};</script>\n</template>\n`;

  it("finds the end of a root past nested elements and a script that says </div>", () => {
    const root = rootBounds(scene)!;
    expect(scene.slice(root.close)).toMatch(/^<\/div>\n<script>window/);
  });

  it("reads a snippet's parts, drops its comments from the scene and writes the ones that wire it", () => {
    const shape = shapeOf(COMPONENT_PAGES["badge-pop"]!);
    expect(shape).toMatchObject({ kind: "snippet", identity: { classes: ["hf-transition-badge-pop"] } });
    if (shape.kind !== "snippet") return;
    expect(shape.markup).toBe('<div class="hf-transition-badge-pop"><span class="hf-transition-badge-count">3</span></div>');
    expect(shape.styles).toHaveLength(1);
    expect(shape.scripts).toHaveLength(1);
    expect(shape.wiring).toEqual([]);
    expect(shape.calls).toEqual(['tl.fromTo(".hf-transition-badge-count", { scale: 0 }, { scale: 1, duration: 0.4 }, startTime);']);
    expect(shapeOf(COMPONENT_PAGES["grain-overlay"]!)).toMatchObject({ identity: { id: "grain-overlay" } });
    expect(shapeOf(COMPONENT_PAGES["grain-field"]!)).toEqual({ kind: "sub-composition", id: "grain-field" });
  });

  it("reads a whole page with no template: a composition of its own is a sub-composition mounted as it stands, a toolkit or a page with no root is refused saying which", () => {
    expect(shapeOf(COMPONENT_PAGES["caption-kinetic-slam"]!)).toEqual({ kind: "sub-composition", id: "caption-kinetic-slam", page: true });
    expect(shapeOf(COMPONENT_PAGES["morph-text"]!)).toEqual({ kind: "sub-composition", id: "morph-text", page: true });
    // A template that is a composition is the same sub-composition with no `page`, as it was.
    expect(shapeOf(COMPONENT_PAGES["grain-field"]!)).toEqual({ kind: "sub-composition", id: "grain-field" });
    const refused = (name: string) => {
      try {
        shapeOf(COMPONENT_PAGES[name]!);
      } catch (error) {
        return error as CompositionError;
      }
      throw new Error(`${name} was not refused`);
    };
    for (const name of ["hw-arrow", "hw-underline", "yt-camera-move", "camera-shake"]) {
      expect(refused(name)).toBeInstanceOf(CompositionError);
      expect(refused(name).status, name).toBe(400);
      expect(refused(name).message).toContain(`The component "${name}" is a toolkit`);
    }
    expect(refused("bare-page").message).toContain("This component is a whole page");
    // A template that holds no root is refused too, and says so.
    expect(() => shapeOf(`<!doctype html><html><body><template><p>hi</p></template></body></html>`)).toThrow("template holds no element with data-composition-id");
  });

  it("finds the root of a page in its markup, not in a comment, a script or a style that quotes one", () => {
    const page = `<!doctype html><html><head><style>/* [data-composition-id="from-css"] */</style></head><body><!-- <div data-composition-id="from-comment"> --><script>var s = '<div data-composition-id="from-script">';</script><div id="r" data-composition-id="the-root"></div></body></html>`;
    expect(shapeOf(page)).toEqual({ kind: "sub-composition", id: "the-root", page: true });
  });

  it("counts the helpers of a long toolkit without listing them all", () => {
    const long = `<!doctype html><html><body><!-- WIRING: copy it. --><div data-composition-id="big"></div><script>${["a", "b", "c", "d", "e", "f", "g"].map((n) => `window.${n}Helper = function () {};`).join("")}</script></body></html>`;
    expect(() => shapeOf(long)).toThrow("7 helpers on window (aHelper, bHelper, cHelper, dHelper, eHelper and 2 more)");
  });

  it("writes only a note that is plain statements on the timeline, and hands back what is a program, prose or an example", () => {
    const call = "tl.to('.a', { x: 1, duration: 0.5 }, startTime);";
    // Plain: a header, then calls; a startTime of a number; a chain; comments inside.
    expect(wiringCall(`Timeline integration:\n  ${call}`)).toBe(call);
    expect(wiringCall(`Timeline integration:\n  const startTime = 2;\n  tl.set('.a', { x: 0 }, startTime)\n    .to('.a', { x: 5 }, startTime + 1); // then`)).toBe("const startTime = 2;\ntl.set('.a', { x: 0 }, startTime)     .to('.a', { x: 5 }, startTime + 1);");
    expect(wiringCall(`Timeline integration:\n  tl.to('.a', {\n    x: 1,\n    ease: \"power2.out\",\n  }, 0.5);`)).toContain("ease:");
    // Not plain: a helper to call, a loop, a condition, a window lookup, a conditional expression, a name no one defines.
    for (const bad of [
      'attachRipple("#a", tl, { at: 0.3 });',
      "tl.to('.a', { x: 1 }, startTime);\nfor (let i = 0; i < 3; i++) tl.to('.a', { y: i }, i);",
      "if (window.Plugin) gsap.registerPlugin(Plugin);\ntl.to('.a', { x: 1 }, startTime);",
      "tl.to(window.state, { progress: 1 }, startTime);",
      "tl.to('.a', { x: big ? 1 : 2 }, startTime);",
      "tl.to('.a', { x: width }, startTime);",
      "tl.to('.a', { onUpdate: () => 1 }, startTime);",
      "tl.to('.a', { x: 1 }, startTime);\nthen adjust the stagger to taste",
      'const tl = gsap.timeline({ paused: true });\ntl.to("#my-box", { x: 1 }, 0.5);',
      "tl.to(`.a-${n}`, { x: 1 }, startTime);",
      "tl.to('.a', { x: 100 / 2 }, startTime);",
      "tl.to('.a', { x: 1 }, startTime",
      "    <div id=\"root\">\n      tl.to('.a', { x: 1 }, 0);\n    </div>",
    ]) expect(wiringCall(`Timeline integration:\n  ${bad}`), bad).toBeNull();
    // A note with calls that name a layer the snippet does not bring is said in whole, however plain.
    const shape = shapeOf(`<div class="own"></div>\n<!--\n  Timeline integration:\n  tl.to('.own', { x: 1 }, 0);\n  tl.to('.theirs', { x: 1 }, 0);\n-->`);
    if (shape.kind !== "snippet") throw new Error("a snippet");
    expect([shape.calls.length, shape.wiring.length]).toEqual([0, 1]);
    // And a comment that only mentions the timeline in prose is no wiring at all.
    expect(shapeOf(`<div class="own"></div>\n<!-- uses the paused timeline -->`)).toMatchObject({ wiring: [], calls: [] });
    // A helper that is passed the timeline counts as wiring that is said.
    expect(shapeOf(COMPONENT_PAGES["ripple-attach"]!)).toMatchObject({ calls: [], wiring: [expect.stringContaining("attachRipple")] });
  });

  it("is not fooled by the same class on another element's longer list, nor by a different class", () => {
    const shape = shapeOf(COMPONENT_PAGES["badge-pop"]!);
    const named = { name: "badge-pop", shape };
    expect(appliedAlready('<div class="hf-transition-badge-pop-2"></div><p class="x">', named)).toBeNull();
    expect(appliedAlready('<div class="a hf-transition-badge-pop b"></div>', named)).not.toBeNull();
  });

  it("merges into a scene with no style and no timeline script, and refuses a page with no root", () => {
    const bare = `<template id="s"><div data-composition-id="s" data-duration="2"></div></template>`;
    const shape = shapeOf(COMPONENT_PAGES["shimmer-sweep"]!);
    if (shape.kind !== "snippet") throw new Error("a snippet");
    const merged = mergeSnippet(bare, shape)!;
    expect(merged.indexOf("<style>")).toBeLessThan(merged.indexOf("</style>"));
    expect(merged.indexOf("</script>")).toBeLessThan(merged.indexOf("</template>"));
    expect(mergeSnippet("<p>no root</p>", shape)).toBeNull();
    // Timeline calls with no registered timeline to go on are refused, not dropped.
    const wired = shapeOf(COMPONENT_PAGES["badge-pop"]!);
    if (wired.kind !== "snippet") throw new Error("a snippet");
    expect(() => mergeSnippet(bare, wired)).toThrow("registers no timeline");
    expect(mountSubcomposition("<p>no root</p>", "x", "x.html", 2)).toBeNull();
  });
});

describe("refusing an install", () => {
  it("refuses an item the catalog does not have, before running anything, with close names", async () => {
    const res = await install("data-chrt");
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: "not_found" });
    expect(res.json().message).toContain(`HyperFrames' registry has no block or component "data-chrt"`);
    expect(res.json().message).toContain('nothing was installed into "devlog"');
    expect(calls).toEqual([]);
    expect(existsSync(path.join(folder(), "compositions/data-chrt.html"))).toBe(false);
  });

  it("refuses a tag, which the CLI would install as every block that carries it", async () => {
    expect((await install("chart")).statusCode).toBe(404);
    expect(calls).toEqual([]);
  });

  it("refuses a name that could be an option to the CLI, or is not a name at all, before the catalog is asked", async () => {
    let asked = 0;
    reading = async () => (asked++, FIXTURE);
    for (const name of ["--force", "../x", "Data Chart", ""]) expect((await install(name)).statusCode, name).toBe(400);
    expect(asked).toBe(0);
    expect(calls).toEqual([]);
  });

  it("refuses a file already in the way, as a scene's is, and leaves it as it was", async () => {
    await mkdir(path.join(folder(), "compositions"), { recursive: true });
    await writeFile(path.join(folder(), "compositions/data-chart.html"), "<p>a scene's</p>");
    const res = await install("data-chart");
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain("compositions/data-chart.html already");
    expect(await read("compositions/data-chart.html")).toBe("<p>a scene's</p>");
    expect(calls).toEqual([]);
    // Installed twice, the second is the same refusal.
    await install("count-up");
    expect((await install("count-up")).statusCode).toBe(409);
  });

  it("answers 404 for a composition that is not there, and runs nothing", async () => {
    const res = await install("data-chart", "nope");
    expect(res.statusCode).toBe(404);
    expect(calls).toEqual([]);
  });

  it("answers 502 when the catalog can't be read, and 502 with HyperFrames' words when the install fails", async () => {
    reading = async () => { throw new CatalogUnavailable("offline"); };
    expect(await install("data-chart").then((r) => [r.statusCode, r.json().error])).toEqual([502, "catalog_unavailable"]);
    // A read that failed is not remembered: the next ask reads again.
    reading = async () => FIXTURE;
    adding = async () => { throw new InstallFailed("HyperFrames' add could not be run: no network"); };
    const res = await install("data-chart");
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: "install_failed", message: "HyperFrames' add could not be run: no network" });
    // Nothing was written, so nothing was recorded.
    expect((await detail()).history?.undo ?? null).not.toBe("added block data-chart");
  });
});

describe("the pieces of an install", () => {
  it("reads the CLI's answer past npx's own lines, as paths in the folder", () => {
    const out = `npm warn something\n${JSON.stringify({ ok: true, written: ["/f/compositions/data-chart.html"], preserved: ["/f/compositions/x.html"] })}\n`;
    expect(parseAdd(out, "/f")).toEqual({ written: ["compositions/data-chart.html"], preserved: ["compositions/x.html"] });
  });

  it("says the CLI's refusal without the registry's whole list", () => {
    const out = JSON.stringify({ ok: false, error: 'Item "x" not found in registry. Available: a, b, c' });
    expect(() => parseAdd(out, "/f")).toThrow(`HyperFrames' add did not install it: Item "x" not found in registry.`);
    expect(() => parseAdd("not json", "/f")).toThrow("did not answer with JSON");
  });

  it("finds the file where hyperframes.json says, else where the CLI puts it", async () => {
    const dir = path.join(store, "compositions", "devlog");
    expect(await targetOf(dir, FIXTURE[0]!)).toBe("compositions/data-chart.html");
    expect(await targetOf(dir, FIXTURE[1]!)).toBe("compositions/components/count-up.html");
    await writeFile(path.join(dir, "hyperframes.json"), JSON.stringify({ paths: { blocks: "scenes", components: "scenes/parts" } }));
    expect(await targetOf(dir, FIXTURE[0]!)).toBe("scenes/data-chart.html");
    expect(await targetOf(dir, FIXTURE[1]!)).toBe("scenes/parts/count-up.html");
  });

  it("shares the catalog read with the search: one read answers both", async () => {
    let reads = 0;
    reading = async () => (reads++, FIXTURE);
    expect((await call("GET", "/api/hyperframes/catalog?q=chart")).statusCode).toBe(200);
    expect((await install("data-chart")).statusCode).toBe(201);
    expect(reads).toBe(1);
  });
});

const asked = process.env.HOMESTUDIO_CLI_TESTS === "1";
if (asked) process.env.HOME = userInfo().homedir;

describe.skipIf(!asked)("installing with the pinned HyperFrames CLI", () => {
  it("installs a real block and a real component into a throwaway composition, and Undo removes them", async () => {
    reading = readCatalogFromCli;
    adding = addWithCli;
    const block = await install("data-chart");
    expect(block.statusCode, block.body).toBe(201);
    expect(block.json().files).toEqual(["compositions/data-chart.html"]);
    expect(await read("compositions/data-chart.html")).toContain("data-composition-id");
    const component = await install("count-up");
    expect(component.statusCode, component.body).toBe(201);
    expect(component.json().files).toEqual(["compositions/components/count-up.html"]);
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(existsSync(path.join(folder(), "compositions/components/count-up.html"))).toBe(false);
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(existsSync(path.join(folder(), "compositions/data-chart.html"))).toBe(false);
  }, 400_000);

  it("applies real components to a real block's scene: a snippet by its id, one by its class, a sub-composition by a host, a caption page by a host, and refuses a toolkit page; each once", async () => {
    reading = readCatalogFromCli;
    adding = addWithCli;
    expect((await install("data-chart", "devlog", 0)).statusCode).toBe(201);
    const apply = (name: string) => call("POST", "/api/compositions/devlog/scenes/data-chart/hyperframes/items", { name });
    for (const name of ["grain-overlay", "badge-pop", "grain-field"]) {
      const res = await apply(name);
      expect(res.statusCode, `${name}: ${res.body}`).toBe(201);
      expect((await apply(name)).statusCode, name).toBe(409);
    }
    const file = await read("compositions/data-chart.html");
    expect(file.split('id="grain-overlay"')).toHaveLength(2);
    expect(file.split('data-composition-id="grain-field"')).toHaveLength(2);
    // A caption is a whole page with no template: mounted as it stands. A camera move is a toolkit: refused, its install taken back.
    const caption = await apply("caption-highlight");
    expect(caption.statusCode, caption.body).toBe(201);
    expect(caption.json().scene.how).toBe("mounted");
    expect((await apply("caption-highlight")).statusCode).toBe(409);
    const toolkit = await apply("yt-camera-move");
    expect(toolkit.statusCode, toolkit.body).toBe(400);
    expect(toolkit.json().message).toContain("ytCameraMove");
    expect(existsSync(path.join(folder(), "compositions/components/yt-camera-move.html"))).toBe(false);
    // Four applications, four changes: each taken back alone, the scene as it was before it.
    for (const name of ["caption-highlight", "grain-field", "badge-pop", "grain-overlay"]) {
      expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
      expect(existsSync(path.join(folder(), `compositions/components/${name}.html`))).toBe(false);
    }
    expect(await read("compositions/data-chart.html")).not.toContain("grain");
  }, 600_000);
});

