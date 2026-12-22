import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FilmData } from "../src/compositions/auto-frame";
import { filmData } from "../src/compositions/film-data";
import type { CompositionFolders } from "../src/compositions/record";
import { autoFor, framedCopy, framesShown } from "../src/compositions/frame-build";
import { withLinkedPasses } from "../src/compositions/passes";
import { formatScene, slotHtml } from "../src/compositions/project";

const SCENE = `<template id="round1">
  <div id="round1-root" data-composition-id="round1" data-width="1080" data-height="1920" data-duration="2">
    <div class="win"><video id="w1" class="clip" data-case="t:fight/duel" src="refs/shots/t/fight/duel/clip.mp4" data-start="0" data-duration="2" data-media-start="1"></video></div>
    <div class="win"><video id="w2" class="clip" src="refs/shots/t/fight/duel/clip.mp4" data-start="1" data-duration="1" data-target-9x16="rect:0,0,960,1080"></video></div>
    <img id="logo" src="logo.png">
  </div>
  <script>
    (function () { var tl = gsap.timeline({ paused: true }); tl.set({}, {}, 2); window.__timelines["round1"] = tl; })();
  </script>
</template>`;

const duel: FilmData = {
  fps: 30,
  width: 1920,
  height: 1080,
  parameters: {},
  rows: Array.from({ length: 90 }, (_, f) => ({ frame: f, regions: { brute: [800, 400, 100, 200] } })),
};

const tall = { id: "9x16", width: 1080, height: 1920 };
const pathsOf = (html: string) => {
  const call = html.slice(html.lastIndexOf("<script>", html.lastIndexOf("</template>")));
  return { call, paths: JSON.parse(call.slice(call.indexOf("["), call.lastIndexOf("]") + 1)) as { key: string; boxes: number[][] }[] };
};

describe("a format's copy of a scene, framed by Auto", () => {
  it("marks each footage element, writes one camera path for each, and calls the runtime after the scene's own script", async () => {
    const out = await framedCopy(SCENE, tall, async (f) => (f.kind === "shot" && f.producer === "t" && f.shot === "fight/duel" ? duel : null));
    expect(out.paths).toBe(2);
    expect(out.html).toContain('id="w1" class="clip" data-case="t:fight/duel" src="refs/shots/t/fight/duel/clip.mp4" data-start="0" data-duration="2" data-media-start="1" data-hs-frame="0"');
    expect(out.html).toContain('data-hs-frame="1"');
    expect(out.html).not.toContain('logo.png" data-hs-frame');
    const { call, paths } = pathsOf(out.html);
    expect(call).toContain('window.homestudioCues.frame("round1", [');
    expect(call).toContain(", 2);");
    // After the scene's own script, before the template closes.
    expect(out.html.indexOf('window.__timelines["round1"] = tl')).toBeLessThan(out.html.indexOf("homestudioCues.frame"));
    expect(out.html).toContain('<script src=".hyper/homestudio-cues.js"></script>');
    // The hand-set box holds: every frame of w2's path is the same box.
    expect(new Set(paths[1]!.boxes.map((b) => b.join()))).toEqual(new Set(["0,0,0.5,1"]));
  });

  it("holds a box the format's own value gave even after formatScene moved it to the shared attribute", async () => {
    const formatted = formatScene(SCENE, { width: 1920, height: 1080 }, tall);
    expect(formatted).toContain('data-target="rect:0,0,960,1080"');
    expect(formatted).not.toContain("data-target-9x16");
    const out = await framedCopy(formatted, tall, async () => duel);
    expect(new Set(pathsOf(out.html).paths[1]!.boxes.map((b) => b.join()))).toEqual(new Set(["0,0,0.5,1"]));
  });

  it("leaves a scene without footage, or footage whose film has no data, as it was", async () => {
    expect((await framedCopy(SCENE, tall, async () => null)).html).toBe(SCENE);
  });
});

describe("what Auto leaves alone", () => {
  it("leaves a recipe slot's footage to the slot's own camera", async () => {
    const slot = slotHtml("duel", 1080, 1920, 2, [], "refs/shots/t/fight/duel/clip.mp4");
    const out = await framedCopy(slot, tall, async () => duel);
    expect(out).toEqual({ html: slot, paths: 0, images: 0 });
    // Footage beside the camera, not in it, is still framed.
    const beside = slot.replace("</template>", `<img src="refs/shots/t/fight/duel/still.png"></template>`).replace('    <div class="hs-camera"', '    <div class="x"></div>\n    <div class="hs-camera"');
    const both = await framedCopy(beside, tall, async () => duel);
    expect(both.paths).toBe(1);
    expect(both.html).toContain('still.png" data-hs-frame="1"');
    expect(both.html).not.toContain('clip.mp4" data-start="0" data-media-start="0" muted playsinline data-hs-frame');
  });

  it("reads the scene's length whichever order its root's attributes are in, and leaves it to the timeline when it has none", async () => {
    const early = SCENE.replace('data-composition-id="round1" data-width="1080" data-height="1920" data-duration="2"', 'data-duration="2" data-width="1080" data-height="1920" data-composition-id="round1"');
    expect(early).not.toBe(SCENE);
    expect(pathsOf((await framedCopy(early, tall, async () => duel)).html).call).toContain(", 2);");
    const none = SCENE.replace(' data-duration="2">', ">");
    expect(none).not.toBe(SCENE);
    expect(pathsOf((await framedCopy(none, tall, async () => duel)).html).call).toContain(", null);");
  });
});

describe("a format's copy of linked footage", () => {
  it("plays the pass its element's own src has, and a still only ever its still's", () => {
    const html = `<video src="refs/shots/t/fight/duel/clip.mp4" data-case="t:fight/duel"></video><img src="refs/shots/t/fight/duel/still.png"><video src="shots/x/clip.mp4"></video>`;
    const seen: (string | null)[] = [];
    const passes = new Map([["refs/shots/t/fight/duel/clip.mp4", "refs/shots/t/fight/duel-in-tall/clip.mp4"]]);
    const out = withLinkedPasses(html, (src, _p, _s, ref) => (seen.push(ref), passes.get(src) ?? null));
    // The clip has a pass; the still doesn't, so the img stays as it was.
    expect(out).toBe(`<video src="refs/shots/t/fight/duel-in-tall/clip.mp4" data-case="t:fight/duel"></video><img src="refs/shots/t/fight/duel/still.png"><video src="shots/x/clip.mp4"></video>`);
    expect(seen).toEqual(["t:fight/duel", null]);
    passes.set("refs/shots/t/fight/duel/still.png", "refs/shots/t/fight/duel-in-tall/still.png");
    expect(withLinkedPasses(html, (src) => passes.get(src) ?? null)).toContain('<img src="refs/shots/t/fight/duel-in-tall/still.png">');
  });
});

describe("the frames a footage element's path holds", () => {
  it("runs from its in-point to where the scene's end takes it at its rate, a frame of margin each side, the runtime's rate clamp kept", () => {
    expect(framesShown({ "data-start": "0", "data-media-start": "1" }, 30, 90, 2)).toEqual({ from: 29, to: 89 });
    expect(framesShown({ "data-start": "1", "data-media-start": "0.5" }, 30, 900, 2)).toEqual({ from: 14, to: 46 });
    // A rate below the runtime's 0.1 plays at 0.1.
    expect(framesShown({ "data-start": "0", "data-media-start": "10", "data-playback-rate": "0.01" }, 30, 900, 2)).toEqual({ from: 299, to: 307 });
    // A scene of unknown length keeps the whole film's path.
    expect(framesShown({}, 30, 90, null)).toEqual({ from: 0, to: 89 });
  });

  it("writes only those frames into a format's copy, saying the first", async () => {
    const out = await framedCopy(SCENE, tall, async () => duel);
    const { paths } = pathsOf(out.html) as unknown as { paths: { from: number; boxes: unknown[] }[] };
    // w1 plays from 1 s for the scene's 2 s; w2 from the film's start, a second into the scene.
    expect(paths.map((p) => [p.from, p.boxes.length])).toEqual([
      [29, 61],
      [0, 32],
    ]);
  });
});

describe("Auto's path for one element", () => {
  it("is worked out once per film, shape, target and room, and is what both the list and the build use", () => {
    const a = autoFor({ "data-target": "brute" }, tall, duel);
    expect(autoFor({ "data-target": "brute" }, tall, duel)).toBe(a);
    // The format's own target wins over the shared one.
    expect(autoFor({ "data-target": "brute", "data-target-9x16": "rect:0,0,960,1080" }, tall, duel)).not.toBe(a);
    expect(autoFor({ "data-target": "rect:0,0,960,1080" }, tall, duel)).toBe(autoFor({ "data-target-9x16": "rect:0,0,960,1080" }, tall, duel));
  });
});

describe("a format's copy of a scene, with its images", () => {
  const IMAGES = `<template id="card">
  <div id="card-root" data-composition-id="card" data-width="1920" data-height="1080" data-duration="3">
    <div class="win"><img id="screen" src="shots/screen.png" alt=""></div>
    <div class="win"><img id="whole" src="shots/diagram.png" data-fit="whole" alt=""></div>
    <img id="icon" src="icon.png" data-fit="fill" alt="">
    <img id="stub" src="missing.png" alt="">
    <img id="data" src="refs/shots/t/fight/duel/still.png" alt="">
    <div class="hs-camera"><img id="inside" src="shots/screen.png" alt=""></div>
  </div>
  <script>
    (function () { var tl = gsap.timeline({ paused: true }); tl.set({}, {}, 3); window.__timelines["card"] = tl; })();
  </script>
</template>`;
  const sizes = async (src: string) => (src === "missing.png" ? null : src === "shots/diagram.png" ? { width: 800, height: 800 } : { width: 1920, height: 1080 });
  const fitsOf = (html: string) => {
    const call = html.slice(html.lastIndexOf("window.homestudioCues.fit("));
    return JSON.parse(call.slice(call.indexOf("["), call.indexOf("]") + 1)) as { key: string; width: number; height: number; mode?: string }[];
  };

  it("marks each image it knows the size of, and tells the runtime each one's shape and what its scene asked", async () => {
    const out = await framedCopy(IMAGES, tall, async () => null, sizes);
    expect(out.images).toBe(3);
    expect(out.html).toContain('<img id="screen" src="shots/screen.png" alt="" data-hs-fit="0">');
    expect(out.html).toContain('data-fit="whole" alt="" data-hs-fit="1">');
    expect(out.html).toContain('<img id="data" src="refs/shots/t/fight/duel/still.png" alt="" data-hs-fit="2">');
    expect(fitsOf(out.html)).toEqual([
      { key: "0", width: 1920, height: 1080 },
      { key: "1", width: 800, height: 800, mode: "whole" },
      { key: "2", width: 1920, height: 1080 },
    ]);
    // After the scene's own script, as the footage's call is; the length is the scene's.
    expect(out.html.lastIndexOf("window.homestudioCues.fit(")).toBeGreaterThan(out.html.indexOf("window.__timelines"));
    expect(out.html).toContain('window.homestudioCues.fit("card", [');
    expect(out.html).toContain(", 3);");
  });

  it("leaves alone one the scene keeps filled, one it can't size, and one in a slot's camera", async () => {
    const out = await framedCopy(IMAGES, tall, async () => null, sizes);
    expect(out.html).toContain('<img id="icon" src="icon.png" data-fit="fill" alt="">');
    expect(out.html).toContain('<img id="stub" src="missing.png" alt="">');
    expect(out.html).toContain('<img id="inside" src="shots/screen.png" alt="">');
  });

  it("leaves a still alone that its film's path frames already", async () => {
    const out = await framedCopy(IMAGES, tall, async (f) => (f.kind === "shot" && f.producer === "t" && f.shot === "fight/duel" ? duel : null), sizes);
    expect(out.paths).toBe(1);
    expect(out.html).toContain('id="data" src="refs/shots/t/fight/duel/still.png" alt="" data-hs-frame="0"');
    expect(out.html).not.toContain('still.png" alt="" data-hs-frame="0" data-hs-fit');
    expect(fitsOf(out.html).map((f) => f.key)).toEqual(["0", "1"]);
  });

  it("changes nothing when no image size is known", async () => {
    expect((await framedCopy(IMAGES, tall, async () => null)).html).toBe(IMAGES);
    expect((await framedCopy(IMAGES, tall, async () => null, async () => null)).html).toBe(IMAGES);
  });

  it("takes a format's own `data-fit-9x16` as its scene's, once the format has put it there", async () => {
    const own = IMAGES.replace('<img id="screen" src="shots/screen.png"', '<img id="screen" src="shots/screen.png" data-fit-9x16="fill"');
    const out = await framedCopy(formatScene(own, { width: 1920, height: 1080 }, tall), tall, async () => null, sizes);
    expect(out.html).toContain('<img data-fit="fill" id="screen" src="shots/screen.png" alt="">');
    expect(fitsOf(out.html).map((f) => f.key)).toEqual(["0", "1"]);
  });
});

/**
 * A library recording's slot scene in a format (ticket 171): the recording's regions track is its film, and Auto frames its
 * slot's camera, which the slot's own cues and keys then move from.
 */
describe("a library recording's slot scene, framed by Auto", () => {
  const SLOT = slotHtml("set", 1920, 1080, 10, [], "refs/library/sets/take.mp4");
  const people = (rows: FilmData["rows"], parameters: Record<string, unknown> = { sampleFps: 5, frames: 300 }): FilmData => ({ fps: 30, width: 1920, height: 1080, parameters, rows });
  /** P1 left of the picture for 3 s then right of it, a row every 6 frames. */
  const walk = people(Array.from({ length: 50 }, (_, i) => ({ frame: i * 6, regions: { P1: i < 15 ? [300, 300, 200, 600] : [1400, 300, 200, 600] } })));
  const only = (film: FilmData | null) => async (f: { kind: string; recording?: string }) => (f.kind === "recording" && f.recording === "sets/take.mp4" ? film : null);

  it("gives the slot's camera Auto's path as its view at rest, and marks no element: the footage stays in its camera", async () => {
    const out = await framedCopy(SLOT, tall, only(walk) as never);
    expect(out.paths).toBe(1);
    expect(out.html).not.toContain("data-hs-frame");
    const { call, paths } = pathsOf(out.html) as unknown as { call: string; paths: { key: string; camera?: boolean; fps: number; width: number; height: number; from: number; boxes: number[][] }[] };
    expect(call).toContain('window.homestudioCues.frame("set", [');
    expect(call).toContain(", 10);");
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatchObject({ camera: true, fps: 30, width: 1920, height: 1080, from: 0 });
    // One box for each of the scene's 300 frames (and a margin), the first on the person at the left, the last at the right.
    expect(paths[0]!.boxes.length).toBeGreaterThanOrEqual(300);
    expect(paths[0]!.boxes[0]![0]).toBeCloseTo(300 / 1920, 2);
    expect(paths[0]!.boxes.at(-1)![0]).toBeGreaterThan(0.6);
    // The path is on every frame, not a step at each row: the person's last box is held past the last row.
    expect(paths[0]!.boxes.every((b) => b !== null)).toBe(true);
  });

  it("holds only the frames the scene shows, counted from its footage's in-point", async () => {
    const cut = SLOT.replace('data-media-start="0"', 'data-media-start="4"').replace('data-duration="10"', 'data-duration="3"');
    const out = await framedCopy(cut, tall, only(walk) as never);
    const { paths } = pathsOf(out.html) as unknown as { paths: { from: number; boxes: number[][] }[] };
    // 4 s to 7 s of a 30 fps film: frames 120 to 210, a frame of margin each side.
    expect(paths[0]!.from).toBe(119);
    expect(paths[0]!.boxes).toHaveLength(93);
  });

  it("follows a target the footage names, and leaves a recording nothing has prepped as it was", async () => {
    const two = people(walk.rows.map((r) => ({ ...r, regions: { ...(r.regions as object), P2: [900, 300, 200, 600] } })));
    const pinned = SLOT.replace('data-start="0" data-media-start="0"', 'data-start="0" data-media-start="0" data-target-9x16="P2"');
    const out = await framedCopy(formatScene(pinned, { width: 1920, height: 1080 }, tall), tall, only(two) as never);
    const { paths } = pathsOf(out.html) as unknown as { paths: { boxes: number[][] }[] };
    expect(paths[0]!.boxes.every((b) => Math.abs(b![0]! + b![2]! / 2 - 1000 / 1920) < 0.01)).toBe(true);
    expect((await framedCopy(SLOT, tall, only(null) as never)).html).toBe(SLOT);
  });

  it("frames only a recording's footage in a camera: a producer's slot, and a recording's still, are left to their own cues", async () => {
    const shotSlot = slotHtml("fight", 1920, 1080, 2, [], "refs/shots/t/fight/duel/clip.mp4");
    expect((await framedCopy(shotSlot, tall, async () => duel)).html).toBe(shotSlot);
    const still = SLOT.replace('<video id="set-footage" src="refs/library/sets/take.mp4"', '<img id="set-footage" src="refs/library/sets/take.mp4"').replace("muted playsinline></video>", "></img>");
    expect((await framedCopy(still, tall, only(walk) as never)).html).toBe(still);
  });

  it("reads the film from the recording's regions track beside it in the library, and nothing for one without", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-film-")));
    const meta = path.join(root, "sets", ".meta");
    await mkdir(meta, { recursive: true });
    await writeFile(path.join(meta, "take.mp4.regions.json"), JSON.stringify(walk));
    await writeFile(
      path.join(meta, "take.mp4.tracks.json"),
      JSON.stringify({ recording: "sets/take.mp4", seconds: 10, tracks: [{ id: "regions", kind: "regions", recording: "sets/take.mp4", file: "take.mp4.regions.json", labels: ["P1"], fps: 30, sampleFps: 5, made: {} }] }),
    );
    const io = { refRoots: { library: () => root }, producerOf: () => null } as unknown as CompositionFolders;
    const film = await filmData(io)({ kind: "recording", recording: "sets/take.mp4" });
    expect(film).toMatchObject({ fps: 30, width: 1920, height: 1080, parameters: { sampleFps: 5, frames: 300 } });
    expect(film!.rows).toHaveLength(50);
    expect(await filmData(io)({ kind: "recording", recording: "sets/other.mp4" })).toBeNull();
    expect(await filmData(io)({ kind: "shot", producer: "t", shot: "x" })).toBeNull();
    // The whole way: the lookup a build makes, a slot scene, its camera path.
    const out = await framedCopy(SLOT, tall, filmData(io));
    expect(out.paths).toBe(1);
    expect(out.html).toContain('"camera":true');
  });
});
