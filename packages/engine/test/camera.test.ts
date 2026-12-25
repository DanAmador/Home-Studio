import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { cameraAt, chainKeys, fillOf, regionTracks, rest, smoothAll, type Span } from "@homestudio/runtime/camera";
import { CAMERA_ACTIONS } from "../src/compositions/routes";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * A composition's Camera lane (HomeStudio#98): a scene's camera track applied after, camera actions
 * written as `data-camera` zoom cues, each lasting until the next one or the scene's end, played in
 * every format, each re-fitting its shot size to the format's shape.
 */

let engine: Engine;
let store: string;
let shots: string;

/** A web shot of 60 frames at 1920×1080 whose data track measures `step-3` and `play` on every frame. */
const STEP = [400, 500, 120, 80] as const;
const PLAY = [1500, 900, 60, 60] as const;
const webRows = Array.from({ length: 60 }, (_, frame) => ({ frame, t: frame / 30, pointer: { x: 0, y: 0, down: false }, regions: { "step-3": [...STEP], play: [...PLAY] } }));

beforeEach(async () => {
  const made = await makeProducer();
  shots = made.shots;
  const clean = path.join(made.shots, "clean");
  await mkdir(clean, { recursive: true });
  await writeFile(path.join(clean, "manifest.json"), JSON.stringify(manifest({ pointer: "overlay", frames: 60 })));
  await writeFile(path.join(clean, "data.json"), JSON.stringify(webRows));
  await writeFile(path.join(clean, "clip.mp4"), "0123456789");
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
  expect((await call("POST", "/api/compositions", { name: "web", shots: [{ producer: "t", shot: "clean" }] })).statusCode).toBe(201);
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const setCamera = (actions: unknown[]) => call("PUT", "/api/compositions/web/scenes/clean/camera", { actions });
const TRACK = [
  { t: 0.5, do: "frame", who: "step-3", size: "close", ease: "power2.inOut" },
  { t: 1.2, do: "wide" },
];

describe("a scene's camera lane", () => {
  it("is a zoom cue per camera action, each lasting until the next one, the last until the scene's end", async () => {
    const put = await setCamera(TRACK);
    expect(put.statusCode, put.body).toBe(200);
    const scene = (put.json() as CompositionDetail).shotsInOrder[0]!;
    expect(scene.camera).toEqual(TRACK.map((a) => ({ ...a, blend: 0.4 })));
    expect(scene.elements.filter((e) => e.props.camera !== undefined).map((e) => [e.id, e.kind, e.start, e.duration, e.props])).toEqual([
      ["clean-camera-1", "zoom", 0.5, 0.7, { camera: "frame", target: "step-3", size: "close", blend: "0.4", ease: "power2.inOut" }],
      ["clean-camera-2", "zoom", 1.2, 0.8, { camera: "wide", blend: "0.4" }],
    ]);
    // They're the Camera lane's, not cues of their own.
    expect(scene.cues.some((c) => c.id.startsWith("clean-camera"))).toBe(false);
    const html = await readFile(path.join(store, "compositions", "web", "compositions", "clean.html"), "utf8");
    expect(html).toContain('id="clean-camera-1" class="clip cue" data-cue="zoom"');
    expect(html).toContain('data-camera="frame"');
  });

  it("frames the control a helper verb clicked, a region its data track measures from the click on", async () => {
    // A helper verb (who "page") that fills a field, then clicks Save: the browser adapter measures Save from the click, and the action's region is it.
    const helper = path.join(shots, "helper");
    await mkdir(helper, { recursive: true });
    await writeFile(path.join(helper, "manifest.json"), JSON.stringify({ ...manifest({ pointer: "overlay", frames: 60 }), actions: [{ frame: 5, do: "save-name", who: "page", words: "Save the name", region: "Save" }] }));
    await writeFile(path.join(helper, "data.json"), JSON.stringify(webRows.map((r) => ({ ...r, regions: { Save: r.frame >= 20 ? [...PLAY] : null } }))));
    await writeFile(path.join(helper, "clip.mp4"), "0123456789");
    expect((await call("POST", "/api/compositions", { name: "form", shots: [{ producer: "t", shot: "helper" }] })).statusCode).toBe(201);
    const put = await call("PUT", "/api/compositions/form/scenes/helper/camera", { actions: [{ t: 0.7, do: "frame", who: "Save", size: "close" }, { t: 1.5, do: "wide" }] });
    expect(put.statusCode, put.body).toBe(200);
    expect((put.json() as CompositionDetail).shotsInOrder[0]!.elements.filter((e) => e.props.camera !== undefined).map((e) => e.props)).toEqual([{ camera: "frame", target: "Save", size: "close", blend: "0.4" }, { camera: "wide", blend: "0.4" }]);
  });

  it("plays in every format, each framing its subject at the same shot size in its own shape", async () => {
    expect((await call("POST", "/api/compositions/web/formats", { width: 1080, height: 1920 })).statusCode).toBe(201);
    await setCamera(TRACK);
    expect((await call("GET", "/api/compositions/web/files/index.html?format=9x16")).statusCode).toBe(200);
    const tall = await readFile(path.join(store, "compositions", "web", "homestudio-made", "formats", "9x16", "compositions", "clean.html"), "utf8");
    expect(tall).toContain('id="clean-camera-1"');
    expect(tall).toContain('id="clean-camera-2"');

    // What the cue runtime makes of them, in each format's shape: step-3 fills 0.85 of the frame, then wide.
    const tracks = smoothAll(regionTracks(webRows, 1920, 1080));
    const keys = [
      { id: "k1", kind: "zoom", target: "step-3", crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, camera: true, fill: fillOf("close")! },
      { id: "k2", kind: "zoom", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, camera: true },
    ];
    const spans = chainKeys(keys, new Map<string, Span>([["k1", { from: 15, to: 36 }], ["k2", { from: 36, to: 60 }]]), 59);
    const box = { w: STEP[2] / 1920, h: STEP[3] / 1080 };
    for (const [w, h] of [[1920, 1080], [1080, 1920]] as const) {
      const ratio = w / h / (1920 / 1080);
      const framed = cameraAt(keys, spans, 30, tracks, ratio);
      expect(framed.w / framed.h).toBeCloseTo(ratio, 6);
      expect(Math.max(box.w / framed.w, box.h / framed.h)).toBeCloseTo(0.85, 6);
      expect(cameraAt(keys, spans, 59, tracks, ratio)).toEqual(rest(ratio));
    }
  });

  it("writes data-blend in seconds, never data-move: a move in footage frames is converted, a key with neither blends over 0.4", async () => {
    const put = (await setCamera([{ t: 0, do: "frame", who: "play", move: 6 }, { t: 0.5, do: "wide", blend: 1.5 }, { t: 1, do: "wide" }])).json() as CompositionDetail;
    const html = await readFile(path.join(store, "compositions", "web", "compositions", "clean.html"), "utf8");
    expect(html).not.toContain("data-move");
    expect(put.shotsInOrder[0]!.camera.map((a) => a.blend)).toEqual([0.2, 1.5, 0.4]);
    expect(put.shotsInOrder[0]!.camera.some((a) => a.move !== undefined)).toBe(false);
    expect((await setCamera([{ t: 0, do: "wide", blend: 31 }])).statusCode).toBe(400);
  });

  it("is replaced whole, and an empty one takes it away, leaving the scene's other cues", async () => {
    await call("PUT", "/api/compositions/web/cues", { slot: "clean", cue: { id: "clean-z", kind: "zoom", start: 0, duration: 1, text: "", target: "play", crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null } });
    await setCamera(TRACK);
    const one = (await setCamera([{ t: 0, do: "frame", who: "play", size: 0.5, follow: false, blend: 0 }])).json() as CompositionDetail;
    expect(one.shotsInOrder[0]!.camera).toEqual([{ t: 0, do: "frame", who: "play", size: 0.5, follow: false, blend: 0 }]);
    expect(one.shotsInOrder[0]!.elements.find((e) => e.id === "clean-camera-1")).toMatchObject({ start: 0, duration: 2, props: { camera: "frame", target: "play", size: "0.5", hold: "", blend: "0" } });
    const none = (await setCamera([])).json() as CompositionDetail;
    expect(none.shotsInOrder[0]!.camera).toEqual([]);
    expect(none.shotsInOrder[0]!.elements.map((e) => e.id)).toContain("clean-z");
  });

  it("takes a long recording's whole track, as many keys as the camera follow writes (more than 200), and refuses one past the cap", async () => {
    const long = Array.from({ length: 301 }, (_, i) => (i % 2 ? { t: i * 0.006, do: "wide" } : { t: i * 0.006, do: "frame", who: "play", size: "close" }));
    const put = await setCamera(long);
    expect(put.statusCode, put.body).toBe(200);
    expect((put.json() as CompositionDetail).shotsInOrder[0]!.camera).toHaveLength(301);
    const over = Array.from({ length: CAMERA_ACTIONS + 1 }, (_, i) => ({ t: (i * 1.9) / (CAMERA_ACTIONS + 1), do: "wide" }));
    expect((await setCamera(over)).statusCode).toBe(400);
  });

  it("frames or goes wide inside the scene: anything else is refused, and nothing changes", async () => {
    await setCamera(TRACK);
    for (const bad of [
      [{ t: 0, do: "orbit", who: "play" }],
      [{ t: 0, do: "frame" }],
      [{ t: 0, do: "frame", who: "play", size: 3 }],
      [{ t: 9, do: "wide" }],
    ]) {
      const refused = await setCamera(bad);
      expect(refused.statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await call("PUT", "/api/compositions/web/scenes/nope/camera", { actions: [] })).statusCode).toBe(404);
    expect(((await call("GET", "/api/compositions/web")).json() as CompositionDetail).shotsInOrder[0]!.camera).toEqual(TRACK.map((a) => ({ ...a, blend: 0.4 })));
  });
});
