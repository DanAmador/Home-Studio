import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import type { PrepRecipe } from "@homestudio/contract/prep";
import type { FilmData } from "@homestudio/contract/tracks";
import { PrepCatalog } from "../src/prep/catalog";
import { PrepRunner, type RecordingSource } from "../src/prep/runner";
import { loadTracks } from "../src/tracks/body";
import { emptyEdits } from "../src/tracks/edits";
import { readTracks } from "../src/tracks/reader";
import { manifest, writeModule } from "./prep-fixtures";

/**
 * The two modules of the people capability through the runner: people-boxes.vision (Apple's detector, a Swift program built in
 * its setup, macOS only) writes the detections and people.bytetrack turns them into the regions track the framer reads. The Vision
 * run is on a picture with no person in it (a moving white box), so it says only that the module runs and its files are what they
 * claim; the tracker's run on a made-up detector, which works anywhere, says the track reads back with a person in it.
 */

const run = promisify(execFile);
const MODULES = path.resolve(__dirname, "../../prep-modules");
const recipe: PrepRecipe = { id: "stage", name: "Stage", steps: [{ id: "people", capability: "people" }] };

interface Fixture {
  root: string;
  runner: PrepRunner;
}

/** A throwaway library of `inbox/` with the recordings made by `make`, and a runner over the catalog of `folders`. */
async function fixture(folders: string[], make: (dir: string) => Promise<Record<string, { kind: "audio" | "video"; seconds: number; width: number | null; height: number | null }>>): Promise<Fixture> {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-people-")));
  const root = path.join(base, "library");
  await mkdir(path.join(root, "inbox"), { recursive: true });
  const known = await make(path.join(root, "inbox"));
  const library: RecordingSource = {
    read: async (rec) => {
      const [folder, file] = rec.split("/");
      const what = known[file!];
      if (folder !== "inbox" || !what) throw Object.assign(new Error(`The library has no recording "${rec}".`), { status: 404 });
      return { path: rec, folder, file: file!, ...what };
    },
    realPath: async (rec) => (rec.startsWith("inbox/") ? path.join(root, rec) : null),
  };
  const catalog = new PrepCatalog({ folders });
  await catalog.scan();
  return { root, runner: new PrepRunner({ library, root, cacheDir: path.join(base, "cache"), catalog }) };
}

const lines = async (file: string) =>
  (await readFile(file, "utf8"))
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

describe.skipIf(process.platform !== "darwin")("the people-boxes.vision module and the people.bytetrack module", () => {
  let f: Fixture;
  beforeAll(async () => {
    f = await fixture([path.join(MODULES, "people-boxes-vision"), path.join(MODULES, "people-bytetrack")], async (dir) => {
      // A white box going across a black picture for 6 s, 10 frames a second, and some sound with no picture.
      await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=10:d=6", "-f", "lavfi", "-i", "color=c=white:s=60x100:r=10:d=6", "-filter_complex", "[0][1]overlay=x='t*40':y=70", "-pix_fmt", "yuv420p", path.join(dir, "box.mp4")]);
      await copyFile(path.join(dir, "box.mp4"), path.join(dir, "part.mp4"));
      await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "aac", path.join(dir, "tone.m4a")]);
      return { "box.mp4": { kind: "video", seconds: 6, width: 320, height: 240 }, "part.mp4": { kind: "video", seconds: 6, width: 320, height: 240 }, "tone.m4a": { kind: "audio", seconds: 2, width: null, height: null } };
    });
  }, 120_000);

  it("looks at the picture 5 times a second and writes valid detections, then the tracker writes valid FilmData of them", async () => {
    const result = await f.runner.run("inbox/box.mp4", recipe);
    expect(result.steps.map((s) => [s.id, s.state, s.error ?? null])).toEqual([
      ["people-boxes", "done", null],
      ["people", "done", null],
    ]);
    const meta = path.join(f.root, "inbox", ".meta");

    const [header, ...samples] = await lines(path.join(meta, "box.mp4.detections.jsonl"));
    expect(header).toMatchObject({ detector: "vision", width: 320, height: 240, fps: 10, sampleFps: 5, frames: 60 });
    // 6 s at 5 a second, a sample on every other frame, a line for each even with nobody in it.
    expect(samples.length).toBeGreaterThanOrEqual(29);
    expect(samples.length).toBeLessThanOrEqual(31);
    samples.forEach((s, i) => {
      expect(Array.isArray(s.boxes)).toBe(true);
      for (const b of s.boxes as number[][]) expect(b).toHaveLength(5);
      expect(s.frame).toBe(i * 2);
      expect(s.t).toBeCloseTo(i * 0.2, 2);
    });

    const loaded = await loadTracks(meta, "inbox/box.mp4", 6);
    expect(loaded.problems).toEqual([]);
    expect(loaded.heads).toHaveLength(1);
    expect(loaded.heads[0]).toMatchObject({ id: "regions", kind: "regions", fps: 10, made: { capability: "people", module: "people.bytetrack" } });
    const body = loaded.bodies.get("regions")!;
    if (body.kind !== "regions") throw new Error("not a regions body");
    const film: FilmData = body.data;
    expect(film).toMatchObject({ fps: 10, width: 320, height: 240, parameters: { sampleFps: 5, frames: 60, stage: 0.65 } });
    expect(film.rows).toHaveLength(samples.length);
    expect(film.rows.map((r) => r.frame)).toEqual(samples.map((s) => s.frame));
    // Whoever Vision took the box for, the track names each by P and gives each a box in the picture.
    for (const row of film.rows) for (const [name, [x, y, w, h]] of Object.entries(row.regions!)) {
      expect(name).toMatch(/^P\d+$/);
      expect(x! + w!).toBeLessThanOrEqual(320);
      expect(y! + h!).toBeLessThanOrEqual(240);
    }
    expect(loaded.heads[0]!.labels).toEqual([...new Set(film.rows.flatMap((r) => Object.keys(r.regions!)))].sort());
    expect(readTracks(loaded, emptyEdits("inbox/box.mp4")).set.tracks.regions).toMatchObject({ kind: "regions" });
  }, 120_000);

  it("is a cache hit the second time, and skips a recording with no picture without writing a track", async () => {
    const again = await f.runner.run("inbox/box.mp4", recipe);
    expect(again.steps.map((s) => [s.id, s.hit])).toEqual([
      ["people-boxes", true],
      ["people", true],
    ]);
    const tone = await f.runner.run("inbox/tone.m4a", recipe);
    expect(tone.steps.map((s) => s.state)).toEqual(["skipped", "skipped"]);
    expect(await readFile(path.join(f.root, "inbox", ".meta", "tone.m4a.tracks.json"), "utf8").catch(() => null)).toBeNull();
  }, 60_000);

  it("looks at a stretch of the recording when asked: from a second, for a number of seconds", async () => {
    const part: PrepRecipe = { id: "part", name: "Part", steps: [{ id: "people-boxes", capability: "people-boxes", params: { start: 2, seconds: 2 } }, { id: "people", capability: "people" }] };
    const result = await f.runner.run("inbox/part.mp4", part);
    expect(result.steps.map((s) => s.state)).toEqual(["done", "done"]);
    const [header, ...samples] = await lines(path.join(f.root, "inbox", ".meta", "part.mp4.detections.jsonl"));
    expect(header).toMatchObject({ seconds: 2 });
    expect(samples.length).toBeGreaterThanOrEqual(9);
    expect(samples.length).toBeLessThanOrEqual(11);
    expect(samples[0]!.t).toBeGreaterThanOrEqual(2);
    expect(samples.at(-1)!.t).toBeLessThan(4.01);
  }, 60_000);
});

/** A detector that sees one person walking across 12 s of a 1920x1080 picture and the audience's heads below, as Vision's lines are. */
const FAKE_DETECTOR = `
import { readFileSync, writeFileSync } from "node:fs";
const req = JSON.parse(readFileSync(0, "utf8"));
const out = [JSON.stringify({ detector: "fake", width: 1920, height: 1080, fps: 30, sampleFps: 5, frames: 360 })];
for (let i = 0; i < 60; i++) {
  const t = i / 5;
  out.push(JSON.stringify({ t, frame: Math.round(t * 30), boxes: [[200 + t * 100, 300, 120, 360, 0.9], [100 + (i % 4) * 400, 890, 90, 110, 0.7]] }));
}
writeFileSync(req.outputs.detections, out.join("\\n") + "\\n");
console.log(JSON.stringify({ done: {} }));
`;

describe("the people.bytetrack module behind another detector", () => {
  it("turns whatever detections it is handed into the regions track, P1 where the person walked and no audience", async () => {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-fake-detector-")));
    await writeModule(
      dir,
      manifest({
        id: "people-boxes.fake",
        takes: [{ name: "recording", kind: "recording", media: ["video"] }],
        makes: [{ name: "detections", kind: "artifact", format: "detections", ext: "jsonl" }],
      }),
      FAKE_DETECTOR,
    );
    const f = await fixture([dir, path.join(MODULES, "people-bytetrack")], async (inbox) => {
      await writeFile(path.join(inbox, "set.mp4"), Buffer.alloc(1000, 1));
      return { "set.mp4": { kind: "video", seconds: 12, width: 1920, height: 1080 } };
    });
    const result = await f.runner.run("inbox/set.mp4", recipe);
    expect(result.steps.map((s) => [s.id, s.state, s.error ?? null])).toEqual([
      ["people-boxes", "done", null],
      ["people", "done", null],
    ]);
    expect(result.steps[1]!.outputs.regions).toMatchObject({ labels: ["P1"] });
    const loaded = await loadTracks(path.join(f.root, "inbox", ".meta"), "inbox/set.mp4", 12);
    const body = loaded.bodies.get("regions")!;
    if (body.kind !== "regions") throw new Error("not a regions body");
    expect(body.data).toMatchObject({ fps: 30, width: 1920, height: 1080, parameters: { sampleFps: 5, frames: 360 } });
    expect(body.data.rows).toHaveLength(60);
    expect(body.data.rows.every((r) => Object.keys(r.regions!).join() === "P1")).toBe(true);
    expect(body.data.rows[30]).toEqual({ frame: 180, regions: { P1: [800, 300, 120, 360] } });
    // The runner's head doesn't know the sampling rate: the framer reads it from the body's parameters.
    expect(loaded.heads[0]).toMatchObject({ labels: ["P1"], fps: 30 });
  }, 60_000);
});
