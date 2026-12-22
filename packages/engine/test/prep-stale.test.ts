import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PrepRecipe, PrepRecord } from "@homestudio/contract/prep";
import { Library } from "../src/library";
import { Store } from "../src/store";
import { Thumbnails } from "../src/thumbs";

/**
 * `Recording.prep` says a step is stale when the prep would run it again (prep-recipes#180): the library asks the
 * runner's dry key check, handing it the recording it is reading, and keeps the answer until the record, the recipe,
 * the file or the owner's edits change. A fake runner counts the asks; needs ffmpeg and ffprobe on PATH.
 */

let dir: string;
beforeAll(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-stale-")));
  await mkdir(path.join(dir, "store", "library", "devlog", ".meta"), { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10:duration=1", "-pix_fmt", "yuv420p", path.join(dir, "store", "library", "devlog", "clip.mp4")]);
});

const recipe: PrepRecipe = { id: "fake", name: "Fake", steps: [{ id: "count", capability: "numbers" }, { id: "total", capability: "sums" }] };
const step = (state: "done" | "failed") => ({ capability: "numbers", module: "numbers.fake", moduleVersion: "1", why: "", passedOver: [], key: "k", state, outputs: {}, ranAt: "2026-10-27T00:00:00.000Z", seconds: 1 });

describe("Recording.prep with a stale step", () => {
  it("marks a done step the prep would run again, asks once for the same record, and asks again when it changes", async () => {
    const store = new Store(path.join(dir, "store"));
    const library = new Library({ store, ffmpeg: "ffmpeg", thumbs: new Thumbnails(path.join(dir, "thumbs"), "ffmpeg"), cacheDir: path.join(dir, "cache"), changed: () => undefined, usedBy: async () => [] });
    const preview = vi.fn(async (_rec: string, _recipe: PrepRecipe, options: { info?: unknown } = {}) => ({
      plan: { steps: [], errors: [] },
      steps: [{ id: "count", state: "queued" as const, hit: false, why: null, error: null, seconds: null, outputs: {}, key: null }, { id: "total", state: "done" as const, hit: true, why: null, error: null, seconds: null, outputs: {}, key: null }],
      info: options.info,
    }));
    library.wire({ lane: { enqueue: async () => null, cancelFor: async () => undefined, liveFor: () => null, settled: async () => null, stepSettled: async () => null } as never, runner: { ensure: async () => ({}) as never, preview: preview as never }, recipes: { get: async () => recipe } });
    const meta = path.join(dir, "store", "library", "devlog", ".meta", "clip.mp4.prep.json");
    const write = (steps: PrepRecord["steps"]) => writeFile(meta, JSON.stringify({ version: 1, recipe: "fake", steps } satisfies PrepRecord));
    await write({ count: step("done"), total: step("done") });

    const states = async () => Object.fromEntries(((await library.read("devlog/clip.mp4")).prep?.steps ?? []).map((s) => [s.id, s.state]));
    expect(await states()).toEqual({ count: "stale", total: "done" });
    await states();
    await states();
    expect(preview).toHaveBeenCalledTimes(1);
    // The runner is handed the recording as the read has it, since asking the library again is this read again.
    expect(preview.mock.calls[0]![2]!.info).toMatchObject({ path: "devlog/clip.mp4", kind: "video" });

    // An output the record names that changed on disk (made again, or by hand) is looked at again, the record unchanged (prep-recipes#181 D7).
    const output = path.join(dir, "store", "library", "devlog", ".meta", "clip.mp4.count.json");
    await writeFile(output, "[1]");
    await write({ count: { ...step("done"), outputs: { count: { file: "clip.mp4.count.json", sha256: "a", size: 3, mtimeMs: 1 } } }, total: step("done") });
    await states();
    await states();
    expect(preview).toHaveBeenCalledTimes(2);
    await writeFile(output, "[1, 2]");
    await states();
    expect(preview).toHaveBeenCalledTimes(3);

    // A record that moved (its size changed) is looked at again; a step that failed isn't called stale.
    await write({ count: step("failed"), total: step("done"), extra: step("done") });
    expect(await states()).toEqual({ count: "failed", total: "done", extra: "done" });
    expect(preview).toHaveBeenCalledTimes(4);

    // A bar the owner moved, after the step ran, on the laughs the step is cut on: the stale step says so (prep-recipes#181 D8).
    const laughs = { id: "laughs", handle: "laughs", label: "Laughs", returns: "spans" as const, params: { bar: { value: 0.6, min: 0, max: 1 } }, query: { op: "above", of: { op: "channel", track: "level", label: "a" }, on: { param: "bar" } } };
    Object.assign(recipe, { steps: [{ id: "count", capability: "numbers", from: { spans: "query:laughs" } }, { id: "total", capability: "sums" }], queries: [laughs] });
    await write({ count: step("done"), total: step("done") });
    await mkdir(path.join(dir, "store", "recording-edits", "devlog"), { recursive: true });
    await writeFile(path.join(dir, "store", "recording-edits", "devlog", "clip.mp4.json"), JSON.stringify({ recording: "devlog/clip.mp4", segments: {}, added: {}, labels: {}, params: { laughs: { bar: 0.5 } }, queries: [] }));
    const prep = (await library.read("devlog/clip.mp4")).prep!;
    expect(prep.steps.find((s) => s.id === "count")).toMatchObject({ state: "stale", why: "the bar of @laughs was moved (bar 0.6 → 0.5) after it ran" });

    // A record that is empty is no record: the recording still reads, with no prep to say.
    await writeFile(meta, "");
    expect((await library.read("devlog/clip.mp4")).prep).toBeNull();
  });
});
