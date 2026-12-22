import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import type { PrepRecipe } from "@homestudio/contract/prep";
import type { CurveQuery, NamedTrackQuery, Span, Track } from "@homestudio/contract/tracks";
import { evaluateNamed } from "@homestudio/contract/tracks";
import { PrepCatalog } from "../src/prep/catalog";
import { PrepRunner, type RecordingSource } from "../src/prep/runner";
import { loadTracks } from "../src/tracks/body";
import { emptyEdits } from "../src/tracks/edits";
import { readTracks } from "../src/tracks/reader";

/**
 * The audio-events.soundanalysis module run for real, through the runner, on a few seconds of sound made with
 * ffmpeg: it builds the Swift analyzer into the module's cache (setup), runs Apple's classifier, and the curve track it
 * writes is read back by the engine's tracks reader. macOS only: SoundAnalysis is Apple's.
 */

const run = promisify(execFile);
const MODULE = path.resolve(__dirname, "../../prep-modules/audio-events-soundanalysis");
const LABELS = ["laughter", "giggling", "snicker", "belly_laugh", "chuckle_chortle", "applause", "cheering", "clapping", "crowd", "speech", "music"];
const SECONDS = 4;

const recipe: PrepRecipe = { id: "ears", name: "Ears", steps: [{ id: "events", capability: "audio-events" }] };

let root: string;
let cacheDir: string;
let runner: PrepRunner;

describe.skipIf(process.platform !== "darwin")("the audio-events.soundanalysis module", () => {
  beforeAll(async () => {
    const base = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-soundanalysis-")));
    root = path.join(base, "library");
    cacheDir = path.join(base, "cache");
    await mkdir(path.join(root, "inbox"), { recursive: true });
    // A tone, and a picture with no sound at all.
    await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `sine=frequency=440:duration=${SECONDS}`, "-c:a", "aac", path.join(root, "inbox", "tone.m4a")]);
    await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=c=black:s=64x64:r=10:d=2`, "-pix_fmt", "yuv420p", path.join(root, "inbox", "silent.mp4")]);
    const known: Record<string, { kind: "audio" | "video"; seconds: number }> = { "tone.m4a": { kind: "audio", seconds: SECONDS }, "silent.mp4": { kind: "video", seconds: 2 } };
    const library: RecordingSource = {
      read: async (rec) => {
        const [folder, file] = rec.split("/");
        const what = known[file!];
        if (folder !== "inbox" || !what) throw Object.assign(new Error(`The library has no recording "${rec}".`), { status: 404 });
        return { path: rec, folder, file: file!, kind: what.kind, seconds: what.seconds, width: null, height: null };
      },
      realPath: async (rec) => (rec.startsWith("inbox/") ? path.join(root, rec) : null),
    };
    const catalog = new PrepCatalog({ folders: [MODULE] });
    await catalog.scan();
    runner = new PrepRunner({ library, root, cacheDir, catalog });
  });

  it("writes one curve track with a channel per label, and the engine reads it back", async () => {
    const result = await runner.run("inbox/tone.m4a", recipe);
    expect(result.steps.map((s) => [s.id, s.state, s.error])).toEqual([["events", "done", null]]);
    expect(result.steps[0]!.outputs["audio-events"]).toMatchObject({ labels: LABELS, size: expect.any(Number) });

    const meta = path.join(root, "inbox", ".meta");
    const loaded = await loadTracks(meta, "inbox/tone.m4a", SECONDS);
    expect(loaded.problems).toEqual([]);
    expect(loaded.heads).toHaveLength(1);
    const head = loaded.heads[0]!;
    // The classifier's own hop: a frame a window, 1 s heard every 0.5 s, the first frame centred on the first window.
    expect(head).toMatchObject({ id: "audio-events", kind: "curve", labels: LABELS, hop: 0.5, start: 0.25, made: { capability: "audio-events", module: "audio-events.soundanalysis" } });
    const body = loaded.bodies.get("audio-events")!;
    if (body.kind !== "curve") throw new Error("not a curve");
    // 4 s heard in windows of 1 s every 0.5 s (seven or so, give or take the encoder's padding), one byte per label per window.
    expect(body.bytes.length % LABELS.length).toBe(0);
    const frames = body.bytes.length / LABELS.length;
    expect(frames).toBeGreaterThanOrEqual(6);
    expect(frames).toBeLessThanOrEqual(9);
    expect(head).toMatchObject({ frames });
    expect(body.bytes.some((b) => b > 0)).toBe(true);

    // The evaluator reads each channel: a curve per label, 0 to 1, and a query over them answers.
    const read = readTracks(loaded, emptyEdits("inbox/tone.m4a"));
    const track = read.tracks.find((t) => t.id === "audio-events") as Track;
    expect(track.labels).toEqual(LABELS);
    expect(read.set.tracks["audio-events"]).toMatchObject({ kind: "curve", hop: 0.5, start: 0.25, frames });
    const channel = (label: string): CurveQuery => ({ op: "channel", track: "audio-events", label });
    const any: NamedTrackQuery = { id: "any", handle: "any", returns: "spans", query: { op: "above", of: { op: "max", of: LABELS.map(channel) }, on: 0 } };
    const spans = evaluateNamed("any", { ...read.set, queries: [any] }).result as Span[];
    expect(spans.length).toBeGreaterThan(0);
  }, 60_000);

  it("is a cache hit the second time, and skips a recording with no sound without writing a track", async () => {
    const again = await runner.run("inbox/tone.m4a", recipe);
    expect(again.steps.map((s) => [s.state, s.hit])).toEqual([["done", true]]);

    const silent = await runner.run("inbox/silent.mp4", recipe);
    expect(silent.steps.map((s) => s.state)).toEqual(["skipped"]);
    expect(silent.steps[0]!.why).toMatch(/no sound/i);
    const index = await readFile(path.join(root, "inbox", ".meta", "silent.mp4.tracks.json"), "utf8").catch(() => null);
    expect(index).toBeNull();
  }, 60_000);

  it("is the analyzer its setup built from this version's source, and its hop is the windows' own step (prep-recipes#181 D11)", async () => {
    // Built through the module's setup into this version's cache: an edit of main.swift ships with a new version, which builds again.
    const version = (JSON.parse(await readFile(path.join(MODULE, "prep-module.json"), "utf8")) as { version: string }).version;
    const cache = path.join(cacheDir, "prep", "_modules", `audio-events.soundanalysis@${version}`);
    expect((await readFile(path.join(cache, ".setup"), "utf8")).trim()).toBe(version);
    expect((await stat(path.join(cache, "audio-events"))).mtimeMs).toBeGreaterThanOrEqual((await stat(path.join(MODULE, "main.swift"))).mtimeMs);

    // Windows every 0.25 s: the curve's frames are that far apart, the first centred on the first window (0.5 s).
    const quarter: PrepRecipe = { id: "ears-quarter", name: "Ears quarter", steps: [{ id: "events", capability: "audio-events", params: { overlap: 0.75 } }] };
    const result = await runner.run("inbox/tone.m4a", quarter, { force: ["events"] });
    expect(result.steps.map((s) => [s.state, s.error])).toEqual([["done", null]]);
    const head = (await loadTracks(path.join(root, "inbox", ".meta"), "inbox/tone.m4a", SECONDS)).heads[0]!;
    if (head.kind !== "curve") throw new Error("not a curve");
    expect(head.hop).toBeCloseTo(0.25, 3);
    expect(head.start).toBeCloseTo(0.5 - head.hop! / 2, 3);
    expect(head.frames! * head.hop!).toBeGreaterThan(SECONDS - 1);
  }, 60_000);

  it("holds the windows onto a grid of its own when `hop` is asked for, and says so in the head", async () => {
    const held: PrepRecipe = { id: "ears-held", name: "Ears held", steps: [{ id: "events", capability: "audio-events", params: { hop: 0.04 } }] };
    // Forced: the curve beside the recording from the other prep would be adopted as this one's.
    const result = await runner.run("inbox/tone.m4a", held, { force: ["events"] });
    expect(result.steps.map((s) => [s.state, s.error])).toEqual([["done", null]]);
    const loaded = await loadTracks(path.join(root, "inbox", ".meta"), "inbox/tone.m4a", SECONDS);
    expect(loaded.heads[0]).toMatchObject({ hop: 0.04, start: 0 });
    expect(loaded.heads[0]!.kind === "curve" && loaded.heads[0]!.frames).toBeGreaterThanOrEqual(SECONDS / 0.04);
  }, 60_000);
});
