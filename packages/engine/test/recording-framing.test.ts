import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FramingScene } from "@homestudio/contract/api";
import type { FilmData, Segment, TrackEdits, TrackHead, TrackIndex } from "@homestudio/contract/tracks";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A library recording's footage framed (prep-recipes#172): its scene lists the people the people module found (P1 and on, with the
 * names the owner gave them), where a tall crop can't hold the action, and a format's own target on it, as a producer's footage does.
 * Everything is made up for it: a 2 s clip, the regions it would have, the speakers beside them, in a throwaway store. Needs ffmpeg.
 */

let engine: Engine;
let store: string;
let media: string;

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media-framing");
  await mkdir(media, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=2", "-pix_fmt", "yuv420p", path.join(media, "set.mp4")]);
});

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: [] }) });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const meta = (file: string) => path.join(store, "library", "devlog", ".meta", file);

const made = (capability: string): TrackHead["made"] => ({ capability, module: `${capability}.test`, implementation: "test", version: "1", params: {}, inputs: [], hash: "h", madeAt: "2026-10-27T00:00:00.000Z" });

/** The people module's track beside the recording, and (when given) a speakers module's, as the runner leaves them. */
async function land(film: FilmData, speakers?: Segment[]): Promise<void> {
  const tracks: TrackIndex["tracks"] = [{ id: "regions", kind: "regions", recording: "devlog/set.mp4", file: "set.mp4.regions.json", labels: ["P1", "P2"], fps: film.fps, sampleFps: 5, made: made("people") }];
  await writeFile(meta("set.mp4.regions.json"), JSON.stringify(film));
  if (speakers) {
    await writeFile(meta("set.mp4.speakers.json"), JSON.stringify(speakers));
    tracks.push({ id: "speakers", kind: "segments", recording: "devlog/set.mp4", file: "set.mp4.speakers.json", labels: [...new Set(speakers.map((s) => s.label))], made: made("speakers") });
  }
  await writeFile(meta("set.mp4.tracks.json"), JSON.stringify({ recording: "devlog/set.mp4", seconds: 2, tracks } satisfies TrackIndex));
}

/** A 320x180 film at 30 fps looked at 5 times a second for 2 s: P1 tall on the left, P2 shorter on the right. */
const film = (parameters: Record<string, unknown> = {}): FilmData => ({
  fps: 30,
  width: 320,
  height: 180,
  parameters: { sampleFps: 5, frames: 60, ...parameters },
  rows: [0, 6, 12, 18, 24, 30, 36, 42, 48, 54].map((frame) => ({ frame, regions: { P1: [10, 5, 60, 160] as [number, number, number, number], P2: [220, 40, 60, 120] as [number, number, number, number] } })),
});

async function composition(): Promise<void> {
  expect((await call("POST", "/api/compositions", { name: "devlog", shots: [], width: 1280, height: 720 })).statusCode).toBe(201);
  expect((await call("POST", "/api/compositions/devlog/formats", { width: 360, height: 640 })).statusCode).toBe(201);
  expect((await engine.app.inject({ method: "POST", url: "/api/library/recordings?folder=devlog&name=set.mp4", payload: await readFile(path.join(media, "set.mp4")), headers: { "content-type": "video/mp4" } })).statusCode).toBe(201);
}

const elements = async () => ((await call("GET", "/api/compositions/devlog/framing")).json() as FramingScene[]).find((s) => s.slot === "set")!.elements;

describe("a library recording's footage in the framing list", () => {
  it("lists its people with the owner's names, the film's size, and where a tall crop can't hold the action", async () => {
    await composition();
    await land(film({ cam: "0:P1" }));
    await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/set.mp4" });
    // The owner named P1.
    const edits: Partial<TrackEdits> = { recording: "devlog/set.mp4", labels: { regions: { P1: { was: { spans: [[0, 2]] }, name: "Ben" } } } };
    await mkdir(path.join(store, "recording-edits", "devlog"), { recursive: true });
    await writeFile(path.join(store, "recording-edits", "devlog", "set.mp4.json"), JSON.stringify(edits));

    const [el, ...others] = await elements();
    expect(others).toEqual([]);
    expect(el).toMatchObject({ index: 0, kind: "footage", label: "#set-footage", shot: null, ref: null, media: "clip", element: "set-footage", film: { width: 320, height: 180 }, regions: ["P1", "P2"] });
    expect(el!.regionLabels).toEqual([
      { id: "P1", name: "Ben", link: null },
      { id: "P2", name: null, link: null },
    ]);
    // The film says to follow P1, who is too tall for a 9:16 crop of this picture: no crop holds it, all along.
    expect(el!.losesAction!["9x16"]).toHaveLength(1);
    expect(el!.losesAction!["9x16"]![0]!.from).toBe(0);
    expect(el!.losesAction!["9x16"]![0]!.to).toBeGreaterThan(1.5);
    expect(el!.passes).toEqual({ "9x16": false });
    expect(el!.needsPass).toEqual({ "9x16": false });
  });

  it("has a format's own target set on it, and a recording with no people track listed with no regions", async () => {
    await composition();
    await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/set.mp4" });
    expect((await elements())[0]).toMatchObject({ kind: "footage", film: null, regions: [], losesAction: { "9x16": [] } });
    await land(film());
    expect((await elements())[0]).toMatchObject({ film: { width: 320, height: 180 }, regions: ["P1", "P2"], shared: { target: null } });

    const set = await call("PUT", "/api/compositions/devlog/framing", { src: "compositions/set.html", index: 0, format: "9x16", target: "P2" });
    expect(set.statusCode, set.body).toBe(200);
    expect(await readFile(path.join(store, "compositions", "devlog", "compositions", "set.html"), "utf8")).toContain('data-target-9x16="P2"');
    expect((await elements())[0]).toMatchObject({ formats: { "9x16": { target: "P2" } } });
    // P2 is 120 tall in 180: it fits a tall crop, so nothing is lost where P1 was.
    expect((await elements())[0]!.losesAction).toEqual({ "9x16": [] });
  });
});
