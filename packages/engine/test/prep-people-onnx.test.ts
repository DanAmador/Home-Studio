import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import type { PrepRecipe } from "@homestudio/contract/prep";
import { PrepCatalog } from "../src/prep/catalog";
import { PrepRunner, type RecordingSource } from "../src/prep/runner";
import { loadTracks } from "../src/tracks/body";

/**
 * people-boxes.onnx (RF-DETR Nano through onnxruntime-node) in front of people.bytetrack, the way Windows runs them. It
 * fetches the 108 MB model into the run's models folder the first time (HOMESTUDIO_RFDETR_MODEL names a copy to use instead).
 * With HOMESTUDIO_PEOPLE_CLIP naming a short recording of a person the run must find P1 in it; without one the picture is
 * a moving white box, which says only that the module runs and writes what the tracker reads, and which provider ran.
 */

const run = promisify(execFile);
const MODULES = path.resolve(__dirname, "../../prep-modules");
const clip = process.env.HOMESTUDIO_PEOPLE_CLIP;
const model = process.env.HOMESTUDIO_RFDETR_MODEL;
const recipe: PrepRecipe = { id: "stage", name: "Stage", steps: [{ id: "people-boxes", capability: "people-boxes", use: "people-boxes.onnx", params: model ? { model } : {} }, { id: "people", capability: "people" }] };

describe("the people-boxes.onnx module and the people.bytetrack module", () => {
  it("writes the detections the tracker reads, names the provider that ran, and finds P1 in a recording of a person", async () => {
    const base = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-onnx-people-")));
    const root = path.join(base, "library");
    const inbox = path.join(root, "inbox");
    await mkdir(inbox, { recursive: true });
    if (clip) await copyFile(clip, path.join(inbox, "set.mp4"));
    else await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=10:d=4", "-f", "lavfi", "-i", "color=c=white:s=60x100:r=10:d=4", "-filter_complex", "[0][1]overlay=x='t*40':y=70", "-pix_fmt", "yuv420p", path.join(inbox, "set.mp4")]);
    const probe = JSON.parse((await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", path.join(inbox, "set.mp4")])).stdout);
    const [width, height, seconds] = [probe.streams[0].width as number, probe.streams[0].height as number, Number(probe.format.duration)];
    const library: RecordingSource = {
      read: async (rec) => ({ path: rec, folder: "inbox", file: "set.mp4", kind: "video", seconds, width, height }),
      realPath: async (rec) => path.join(root, rec),
    };
    const catalog = new PrepCatalog({ folders: [path.join(MODULES, "people-boxes-onnx"), path.join(MODULES, "people-bytetrack")] });
    await catalog.scan();
    const runner = new PrepRunner({ library, root, cacheDir: path.join(base, "cache"), catalog });

    const result = await runner.run("inbox/set.mp4", recipe);
    expect(result.steps.map((s) => [s.id, s.state, s.error ?? null])).toEqual([
      ["people-boxes", "done", null],
      ["people", "done", null],
    ]);

    const meta = path.join(root, "inbox", ".meta");
    // The step says which provider ran, in the notes the record keeps.
    const record = JSON.parse(await readFile(path.join(meta, "set.mp4.prep.json"), "utf8"));
    expect(JSON.stringify(record)).toMatch(/on the (dml|coreml|cuda|cpu) provider of onnxruntime/);
    const [header, ...samples] = (await readFile(path.join(meta, "set.mp4.detections.jsonl"), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(header).toMatchObject({ detector: "rfdetr-nano", width, height, sampleFps: 5 });
    expect(samples.length).toBeGreaterThanOrEqual(Math.floor(seconds * 5) - 1);
    samples.forEach((s, i) => {
      expect(s.t).toBeCloseTo(i / 5, 2);
      for (const b of s.boxes as number[][]) expect(b).toHaveLength(5);
    });

    const loaded = await loadTracks(meta, "inbox/set.mp4", seconds);
    expect(loaded.problems).toEqual([]);
    if (clip) expect(result.steps[1]!.outputs.regions).toMatchObject({ labels: expect.arrayContaining(["P1"]) });
  }, 900_000);
});
