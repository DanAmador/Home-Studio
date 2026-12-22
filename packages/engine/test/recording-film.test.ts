import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, LibraryListing } from "@homestudio/contract/api";
import type { FilmData, TrackIndex } from "@homestudio/contract/tracks";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { filmPointer, filmSrc, withFilmScript } from "../src/compositions/recording-film";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A library recording's film (prep-recipes#171, #172): one script beside the recording (`.meta/<file>.film.js`) with its real
 * rate, size and frames, made when it is probed and again when a prep lands a regions track; the scenes that play it, or a piece
 * of it, load that script by reference and point their data track at it, and a scene made before that is corrected the first time
 * anything plays it. Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let media: string;

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media-film");
  await mkdir(media, { recursive: true });
  // A phone's clip: 29.97 frames a second, 2 s, so 60 frames.
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30000/1001:duration=2", "-pix_fmt", "yuv420p", path.join(media, "ntsc.mp4")]);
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

const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const drop = async (file: string, folder: string) => engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=${folder}&name=${file}`, payload: await readFile(path.join(media, file)), headers: { "content-type": "video/mp4" } });
const meta = (file: string) => path.join(store, "library", "devlog", ".meta", file);
const folder = () => path.join(store, "compositions", "devlog");

/** A film script as a page loads it: the script's text run against a `window`. */
function loaded(...scripts: string[]): { __homestudioFilms?: Record<string, FilmData & { frames: number }>; __homestudioData?: Record<string, FilmData & { frames: number }> } {
  const page = {};
  for (const script of scripts) new Function("window", script)(page);
  return page;
}

/** What the people module leaves beside a recording: the regions body and the index that names it. */
async function landRegions(rec: string, film: FilmData): Promise<void> {
  const file = rec.split("/")[1]!;
  await writeFile(meta(`${file}.regions.json`), JSON.stringify(film));
  const index: TrackIndex = {
    recording: rec,
    seconds: 2,
    tracks: [{ id: "regions", kind: "regions", recording: rec, file: `${file}.regions.json`, labels: ["P1"], fps: film.fps, sampleFps: 5, made: { capability: "people", module: "people.bytetrack", implementation: "ByteTrack", version: "1.0.0", params: {}, inputs: [], hash: "h", madeAt: "2026-10-27T00:00:00.000Z" } }],
  };
  await writeFile(meta(`${file}.tracks.json`), JSON.stringify(index));
}

const people = (fps = 29.97): FilmData => ({
  fps,
  width: 320,
  height: 180,
  parameters: { sampleFps: 5, frames: 60, stage: 0.65 },
  rows: [0, 6, 12, 18].map((frame) => ({ frame, regions: { P1: [10 + frame, 20, 60, 120] as [number, number, number, number] } })),
});

describe("a library recording's film script", () => {
  it("is made when the recording is probed, with its real rate, picture size and frames and no rows", async () => {
    expect((await drop("ntsc.mp4", "devlog")).statusCode).toBe(201);
    const page = loaded(await readFile(meta("ntsc.mp4.film.js"), "utf8"));
    const film = page.__homestudioFilms!["devlog/ntsc.mp4"]!;
    expect(film).toMatchObject({ width: 320, height: 180, frames: 60, parameters: {}, rows: [] });
    expect(film.fps).toBeCloseTo(29.97, 2);
  });

  it("is made again when a prep lands a regions track, and only then: a read that finds it made from the same track writes nothing", async () => {
    await drop("ntsc.mp4", "devlog");
    await landRegions("devlog/ntsc.mp4", people());
    // The page reads the library again when a step changes state.
    const read = (await call("GET", "/api/library")).json() as LibraryListing;
    expect(read.folders[0]!.recordings[0]!.path).toBe("devlog/ntsc.mp4");
    const film = loaded(await readFile(meta("ntsc.mp4.film.js"), "utf8")).__homestudioFilms!["devlog/ntsc.mp4"]!;
    expect(film.rows).toHaveLength(4);
    expect(film).toMatchObject({ width: 320, height: 180, frames: 60, parameters: { sampleFps: 5, frames: 60 } });
    expect(film.rows[1]).toEqual({ frame: 6, regions: { P1: [16, 20, 60, 120] } });

    const before = (await stat(meta("ntsc.mp4.film.js"))).mtimeMs;
    await utimes(meta("ntsc.mp4.film.js"), new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    await call("GET", "/api/library");
    expect((await stat(meta("ntsc.mp4.film.js"))).mtimeMs).toBe(1_700_000_000_000);
    expect(before).toBeGreaterThan(1_700_000_000_000);
  });

  it("is made for a recording learned before film scripts, when it is read, and goes with the recording when it is moved or removed", async () => {
    await drop("ntsc.mp4", "devlog");
    await rm(meta("ntsc.mp4.film.js"));
    await call("GET", "/api/library");
    expect(existsSync(meta("ntsc.mp4.film.js"))).toBe(true);
    // Moved, it names the recording where it is now.
    await call("PATCH", "/api/library/recordings/devlog/ntsc.mp4", { folder: "keepers" });
    const moved = path.join(store, "library", "keepers", ".meta", "ntsc.mp4.film.js");
    expect(Object.keys(loaded(await readFile(moved, "utf8")).__homestudioFilms!)).toEqual(["keepers/ntsc.mp4"]);
    expect(existsSync(meta("ntsc.mp4.film.js"))).toBe(false);
    expect((await call("DELETE", "/api/library/recordings/keepers/ntsc.mp4")).statusCode).toBe(204);
    expect(existsSync(moved)).toBe(false);
  });
});

describe("a scene that plays a library recording", () => {
  const made = () => call("POST", "/api/compositions", { name: "devlog", shots: [], width: 1280, height: 720 });
  const scene = (slot: string) => readFile(path.join(folder(), "compositions", `${slot}.html`), "utf8");
  const data = (slot: string) => readFile(path.join(folder(), "shots", slot, "data.js"), "utf8");

  it("loads the recording's film ahead of its data track, which points at it: one film for every slot that plays the recording", async () => {
    await made();
    await drop("ntsc.mp4", "devlog");
    await landRegions("devlog/ntsc.mp4", people());
    expect((await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/ntsc.mp4" })).statusCode).toBe(201);
    // Opened in the studio, it is made to load the film (`settleFilmsIn` does it inside the change that adds the scene, once `addRecording` calls it).
    await call("GET", "/api/compositions/devlog/files/index.html");
    const html = await scene("ntsc");
    const film = filmSrc("devlog/ntsc.mp4");
    expect(film).toBe("refs/library/devlog/.meta/ntsc.mp4.film.js");
    expect(html.indexOf(`<script src="${film}"></script>`)).toBeGreaterThan(0);
    expect(html.indexOf(film)).toBeLessThan(html.indexOf("shots/ntsc/data.js"));
    // The page's scripts in order: the film, then the data track, which is that very film, rows and all.
    const page = loaded(await readFile(meta("ntsc.mp4.film.js"), "utf8"), await data("ntsc"));
    expect(page.__homestudioData!.ntsc).toBe(page.__homestudioFilms!["devlog/ntsc.mp4"]);
    expect(page.__homestudioData!.ntsc!.rows).toHaveLength(4);
    // Its data track on its own, a page that couldn't reach the film, still says the recording's rate, size and frames.
    const alone = loaded(await data("ntsc")).__homestudioData!.ntsc!;
    expect(alone).toMatchObject({ width: 320, height: 180, frames: 60, rows: [] });
    expect(alone.fps).toBeCloseTo(29.97, 2);
    // The refs a run links in include the film: the one reference resolves through the library, dot-folder and all.
    const served = await call("GET", `/api/compositions/devlog/files/${film}`);
    expect(served.statusCode).toBe(200);
    expect(served.body).toContain('__homestudioFilms["devlog/ntsc.mp4"]');
  });

  it("is read by its scene's data: the rows, rate and regions come from the film, not from a data track with no rows", async () => {
    await made();
    await drop("ntsc.mp4", "devlog");
    await landRegions("devlog/ntsc.mp4", people());
    await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/ntsc.mp4" });
    const summary = (await call("GET", "/api/compositions/devlog/scenes/ntsc/data?slim=1")).json() as { fps: number; rowCount: number; regions: string[] };
    expect(summary.fps).toBeCloseTo(29.97, 2);
    expect(summary.rowCount).toBe(4);
    expect(summary.regions).toEqual(["P1"]);
  });

  it("made before the film was shared (a data track of 30 fps and no frames, no film script) is corrected when its composition is played, as a follow Undo passes over", async () => {
    await made();
    await drop("ntsc.mp4", "devlog");
    await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/ntsc.mp4" });
    await call("GET", "/api/compositions/devlog/files/index.html");
    // The scene as 5a0263b and the commits before it wrote it.
    const old = (await scene("ntsc")).replace(/\s*<script src="refs\/library\/devlog\/\.meta\/ntsc\.mp4\.film\.js"><\/script>/, "");
    expect(old).not.toContain("film.js");
    await writeFile(path.join(folder(), "compositions", "ntsc.html"), old);
    await writeFile(path.join(folder(), "shots", "ntsc", "data.js"), 'window.__homestudioData = window.__homestudioData || {};\nwindow.__homestudioData["ntsc"] = {"fps":30,"width":1280,"height":720,"rows":[]};\n');
    await rm(meta("ntsc.mp4.film.js"));

    const root = await call("GET", "/api/compositions/devlog/files/index.html");
    expect(root.statusCode).toBe(200);
    expect(existsSync(meta("ntsc.mp4.film.js"))).toBe(true);
    expect(await scene("ntsc")).toContain(filmSrc("devlog/ntsc.mp4"));
    const page = loaded(await readFile(meta("ntsc.mp4.film.js"), "utf8"), await data("ntsc"));
    expect(page.__homestudioData!.ntsc).toBe(page.__homestudioFilms!["devlog/ntsc.mp4"]);
    expect(page.__homestudioData!.ntsc!.frames).toBe(60);
    // Corrected once: the scene file is a follow in the log, which Undo passes over, and playing it again changes nothing.
    const history = ((await call("GET", "/api/compositions/devlog")).json() as CompositionDetail).history!;
    expect(history.undo).not.toBe("its recordings' films by reference");
    const last = JSON.parse((await readFile(path.join(folder(), "edits.jsonl"), "utf8")).trim().split("\n").at(-1)!);
    expect(last).toMatchObject({ kind: "follow", label: "its recordings' films by reference" });
    await call("GET", "/api/compositions/devlog/files/index.html");
    expect(((await call("GET", "/api/compositions/devlog")).json() as CompositionDetail).history).toEqual(history);
  });

  it("keeps the film through a split: each piece loads it and points its data at it", async () => {
    await made();
    await drop("ntsc.mp4", "devlog");
    await landRegions("devlog/ntsc.mp4", people());
    await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/ntsc.mp4" });
    const split = (await call("POST", "/api/compositions/devlog/scenes/ntsc/split", { at: 0.5 })).json() as CompositionDetail;
    expect(split.shotsInOrder[0]!.scenes?.map((s) => s.slot)).toEqual(["ntsc-a", "ntsc-b"]);
    await call("GET", "/api/compositions/devlog/files/index.html");
    const filmText = await readFile(meta("ntsc.mp4.film.js"), "utf8");
    for (const slot of ["ntsc-a", "ntsc-b"]) {
      expect(await scene(slot)).toContain(filmSrc("devlog/ntsc.mp4"));
      const page = loaded(filmText, await data(slot));
      expect(page.__homestudioData![slot]).toBe(page.__homestudioFilms!["devlog/ntsc.mp4"]);
    }
    // Both pieces share the one parsed film.
    const both = loaded(filmText, await data("ntsc-a"), await data("ntsc-b"));
    expect(both.__homestudioData!["ntsc-a"]).toBe(both.__homestudioData!["ntsc-b"]);
  });
});

describe("the film script helpers", () => {
  it("puts the script tag just ahead of the slot's data script, once, and not at all where there is no data script", () => {
    const html = '<div>\n    <script src="refs/composition/devlog/shots/ntsc/data.js"></script>\n    <script src="hyper/cues.js"></script>\n</div>';
    const once = withFilmScript(html, "ntsc", "devlog/ntsc.mp4");
    expect(once).toBe('<div>\n    <script src="refs/library/devlog/.meta/ntsc.mp4.film.js"></script>\n    <script src="refs/composition/devlog/shots/ntsc/data.js"></script>\n    <script src="hyper/cues.js"></script>\n</div>');
    expect(withFilmScript(once, "ntsc", "devlog/ntsc.mp4")).toBe(once);
    expect(withFilmScript(html, "other", "devlog/ntsc.mp4")).toBe(html);
  });

  it("writes a data track that is the film when the page has it and the recording's own rate, size and frames when it hasn't", () => {
    const text = filmPointer("ntsc", "devlog/ntsc.mp4", { fps: 29.97, width: 320, height: 180, frames: 60 });
    const page = loaded(text);
    expect(page.__homestudioData!.ntsc).toEqual({ fps: 29.97, width: 320, height: 180, frames: 60, rows: [] });
    const film = { fps: 25, width: 1, height: 1, frames: 1, parameters: {}, rows: [] };
    const shared = { __homestudioFilms: { "devlog/ntsc.mp4": film }, __homestudioData: undefined as unknown };
    new Function("window", text)(shared);
    expect((shared.__homestudioData as Record<string, unknown>).ntsc).toBe(film);
  });
});
