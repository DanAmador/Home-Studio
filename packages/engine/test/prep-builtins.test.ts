import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AudioPeaks, JobsView, PrepJob, Recording } from "@homestudio/contract/api";
import type { PrepRecord } from "@homestudio/contract/prep";
import { resolveConfig } from "../src/config";
import { libraryBuiltins } from "../src/prep/builtins";
import { createEngine, type Engine, type EngineOptions } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";
import { until } from "./prep-fixtures";

/**
 * The library's own steps as built-in prep modules (prep-recipes#158): a recording dropped into a folder runs the folder's
 * prep (`default` unless `.meta/folder.json` says another) on the analyser and ends with the sidecars it always had,
 * a sidecar made before there were records is taken as done, and moving or removing a recording takes everything in
 * `.meta/<file>.*`. A fake transcriber stands in for Parakeet; needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let media: string;
let heard: string[];
const SAID = [
  { id: "w0", text: "Hello", start: 0, end: 0.5 },
  { id: "w1", text: "devlog.", start: 1, end: 1.5 },
];

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  ff("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=3", "-f", "lavfi", "-i", "anoisesrc=d=3:c=pink:a=0.5", "-af", "volume='if(lt(mod(t,1),0.5),1,0)':eval=frame", "-pix_fmt", "yuv420p", "-shortest", path.join(media, "camera.mp4"));
  ff("-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=2", "-pix_fmt", "yuv420p", path.join(media, "capture.mp4"));
  ff("-f", "lavfi", "-i", "testsrc=size=64x64:duration=1", "-frames:v", "1", path.join(media, "logo.png"));
});

beforeEach(async () => {
  heard = [];
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  const transcriber: EngineOptions["transcriber"] = async (audio, options) => {
    heard.push(path.basename(audio));
    options?.progress?.(1);
    return { model: "parakeet-tdt-0.6b-v3", words: SAID };
  };
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const drop = async (file: string, folder: string) =>
  engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=${folder}&name=${file}`, payload: await readFile(path.join(media, file)), headers: { "content-type": "application/octet-stream" } });
const jobs = async () => (await call("GET", "/api/jobs")).json() as JobsView;
const read = async (rec: string) => (await call("GET", `/api/library/recordings/${rec}`)).json() as Recording;
const meta = (rec: string) => path.join(store, "library", path.dirname(rec), ".meta", path.basename(rec));
const prepJobs = async () => (await jobs()).ended.filter((j): j is PrepJob => j.kind === "prep");
const idle = () => until(async () => (await jobs()).lanes.preps.length === 0, 15_000, "the analyser to be idle");

describe("a recording dropped into a folder bound to the default prep", () => {
  it("is prepped on the analyser and ends with the sidecars it always had, its steps shown on the recording", async () => {
    const res = await drop("camera.mp4", "devlog");
    expect(res.statusCode, res.body).toBe(201);
    // The drop answers with its prep already queued.
    expect((res.json() as Recording).prep).toMatchObject({ recipe: "default", steps: [{ id: "probe", state: "done" }, { id: "audio", state: "queued" }, { id: "peaks", state: "queued" }, { id: "words", state: "queued" }] });
    expect((res.json() as Recording).transcript.state).toBe("queued");
    await idle();
    const [job] = await prepJobs();
    expect(job).toMatchObject({ recording: "devlog/camera.mp4", recipe: "default", trigger: "arrival", requestedBy: "ui", state: "done" });
    expect(job!.steps.map((s) => [s.id, s.module, s.state])).toEqual([["probe", "probe.ffprobe", "done"], ["audio", "audio.ffmpeg", "done"], ["peaks", "peaks.ffmpeg", "done"], ["words", "words.parakeet", "done"]]);

    for (const name of ["info", "peaks", "transcript", "prep"]) expect(existsSync(`${meta("devlog/camera.mp4")}.${name}.json`), name).toBe(true);
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatch(/\.wav$/);
    const recording = await read("devlog/camera.mp4");
    expect(recording.transcript).toEqual({ state: "done" });
    expect(recording.prep?.steps.map((s) => [s.id, s.module, s.state])).toEqual([["probe", "probe.ffprobe", "done"], ["audio", "audio.ffmpeg", "done"], ["peaks", "peaks.ffmpeg", "done"], ["words", "words.parakeet", "done"]]);
    const record = JSON.parse(await readFile(`${meta("devlog/camera.mp4")}.prep.json`, "utf8")) as PrepRecord;
    expect(record.recipe).toBe("default");
    expect(record.steps.words).toMatchObject({ module: "words.parakeet", state: "done" });
    expect(((await call("GET", "/api/library/recordings/devlog/camera.mp4/peaks")).json() as AudioPeaks).perSecond).toBe(100);
    // Its words are a track, as the runner indexes what a module makes.
    expect(JSON.parse(await readFile(`${meta("devlog/camera.mp4")}.tracks.json`, "utf8")).tracks.map((t: { id: string; kind: string }) => [t.id, t.kind])).toEqual([["transcript", "words"]]);
  });

  it("queues nothing for a silent video or a picture, and for sound it is a recording like any", async () => {
    expect((await drop("capture.mp4", "devlog")).statusCode).toBe(201);
    expect((await drop("logo.png", "devlog")).statusCode).toBe(201);
    await idle();
    expect(await prepJobs()).toEqual([]);
    expect(heard).toEqual([]);
    expect((await read("devlog/capture.mp4")).prep).toBeNull();
    // Their waveform is refused as it was.
    expect((await call("GET", "/api/library/recordings/devlog/capture.mp4/peaks")).statusCode).toBe(404);
  });

  it("is heard again when asked, and only its words step runs", async () => {
    await drop("camera.mp4", "devlog");
    await idle();
    const asked = await call("POST", "/api/library/recordings/devlog/camera.mp4/transcript");
    expect(asked.statusCode).toBe(200);
    await idle();
    expect(heard).toHaveLength(2);
    const jobsNow = await prepJobs();
    expect(jobsNow).toHaveLength(2);
    expect(jobsNow[0]).toMatchObject({ trigger: "asked", only: ["words"], force: ["words"] });
    expect(jobsNow[0]!.steps.find((s) => s.id === "peaks")).toBeUndefined();
  });

  it("makes a waveform that is missing when it is asked for, outside the queue, through the runner", async () => {
    await drop("camera.mp4", "devlog");
    await idle();
    await rm(`${meta("devlog/camera.mp4")}.peaks.json`);
    const again = await call("GET", "/api/library/recordings/devlog/camera.mp4/peaks");
    expect(again.statusCode, again.body).toBe(200);
    expect((again.json() as AudioPeaks).peaks.length).toBeGreaterThan(250);
    expect(existsSync(`${meta("devlog/camera.mp4")}.peaks.json`)).toBe(true);
    // No job for it, and no second hearing.
    expect(await prepJobs()).toHaveLength(1);
    expect(heard).toHaveLength(1);
  });
});

describe("sidecars made before there was a record", () => {
  it("are taken as done, so nothing is heard again", async () => {
    await drop("camera.mp4", "devlog");
    await idle();
    await rm(`${meta("devlog/camera.mp4")}.prep.json`);
    await rm(`${meta("devlog/camera.mp4")}.tracks.json`);
    // Nothing would run, so no job.
    const quiet = await call("POST", "/api/library/recordings/devlog/camera.mp4/prep", {});
    expect(quiet.json()).toMatchObject({ queued: false });
    // A step forced runs, and the rest is taken: info, peaks and the transcript are adopted, the sound not made for them.
    const forced = await call("POST", "/api/library/recordings/devlog/camera.mp4/prep", { steps: ["peaks"], force: true });
    expect(forced.statusCode).toBe(202);
    await idle();
    expect(heard).toHaveLength(1);
    const record = JSON.parse(await readFile(`${meta("devlog/camera.mp4")}.prep.json`, "utf8")) as PrepRecord;
    expect(record.steps.peaks).toMatchObject({ state: "done" });
    // The forced run was only of peaks: the rest are adopted on the run that asks for them.
    const all = await call("POST", "/api/library/recordings/devlog/camera.mp4/prep", { force: true, steps: ["probe", "peaks"] });
    expect(all.statusCode).toBe(202);
    await idle();
    expect(heard).toHaveLength(1);
    expect(await read("devlog/camera.mp4")).toMatchObject({ transcript: { state: "done" } });
  });

  it("adopt a transcript and a waveform a recording had when its prep first runs", async () => {
    await drop("camera.mp4", "devlog");
    await idle();
    for (const name of ["prep", "tracks"]) await rm(`${meta("devlog/camera.mp4")}.${name}.json`);
    // A folder bound to a prep of its own over the same recording: the words are adopted into its record.
    await call("PUT", "/api/preps/words-only", { id: "words-only", name: "Words only", steps: [{ id: "probe", capability: "probe" }, { id: "words", capability: "words" }] });
    const job = await call("POST", "/api/library/recordings/devlog/camera.mp4/prep", { recipe: "words-only", steps: ["probe"], force: true });
    expect(job.statusCode, job.body).toBe(202);
    await idle();
    const record = JSON.parse(await readFile(`${meta("devlog/camera.mp4")}.prep.json`, "utf8")) as PrepRecord;
    expect(record.recipe).toBe("words-only");
    expect(Object.keys(record.steps)).toEqual(["probe"]);
    // Asking for the words runs nothing: the transcript beside it is theirs, and the sound is not cut again.
    const asked = await call("POST", "/api/library/recordings/devlog/camera.mp4/prep", { recipe: "words-only" });
    expect(asked.json()).toMatchObject({ queued: false });
    expect(heard).toHaveLength(1);
  });
});

describe("a folder that names its prep", () => {
  it("runs that prep on arrival and not the default", async () => {
    await call("PUT", "/api/preps/looks", { id: "looks", name: "Looks only", steps: [{ id: "probe", capability: "probe" }, { id: "peaks", capability: "peaks" }] });
    await mkdir(path.join(store, "library", "clips", ".meta"), { recursive: true });
    await writeFile(path.join(store, "library", "clips", ".meta", "folder.json"), JSON.stringify({ prep: "looks" }));
    await drop("camera.mp4", "clips");
    await idle();
    const [job] = await prepJobs();
    expect(job).toMatchObject({ recipe: "looks", trigger: "arrival" });
    expect(job!.steps.map((s) => s.id)).toEqual(["probe", "peaks"]);
    expect(existsSync(`${meta("clips/camera.mp4")}.peaks.json`)).toBe(true);
    expect(existsSync(`${meta("clips/camera.mp4")}.transcript.json`)).toBe(false);
    expect(heard).toEqual([]);
    expect(await read("clips/camera.mp4")).toMatchObject({ transcript: { state: "none" }, prep: { recipe: "looks" } });
    // Another folder still runs the default.
    await drop("camera.mp4", "other");
    await idle();
    expect(heard).toHaveLength(1);
  });
});

describe("a recording moved and removed", () => {
  it("takes everything in .meta/<file>.* with it, keeps its record, and hears nothing again", async () => {
    await drop("camera.mp4", "devlog");
    await idle();
    const moved = await call("PATCH", "/api/library/recordings/devlog/camera.mp4", { name: "take-one", folder: "keepers" });
    expect(moved.statusCode, moved.body).toBe(200);
    await idle();
    const names = await readdir(path.join(store, "library", "keepers", ".meta"));
    expect(names.sort()).toEqual(["take-one.mp4.film.js", "take-one.mp4.info.json", "take-one.mp4.peaks.json", "take-one.mp4.prep.json", "take-one.mp4.tracks.json", "take-one.mp4.transcript.json"]);
    expect(existsSync(path.join(store, "library", "devlog"))).toBe(false);
    expect(JSON.parse(await readFile(`${meta("keepers/take-one.mp4")}.tracks.json`, "utf8"))).toMatchObject({ recording: "keepers/take-one.mp4", tracks: [{ recording: "keepers/take-one.mp4", file: "take-one.mp4.transcript.json" }] });
    // Every finished step is a hit in the new folder: no job, nothing heard again.
    expect(await prepJobs()).toHaveLength(1);
    expect(heard).toHaveLength(1);
    expect((await read("keepers/take-one.mp4")).transcript).toEqual({ state: "done" });

    expect((await call("DELETE", "/api/library/recordings/keepers/take-one.mp4")).statusCode).toBe(204);
    expect(existsSync(path.join(store, "library", "keepers"))).toBe(false);
  });

  it("stops the prep that is running, and a removed recording leaves none of it behind", async () => {
    // A slow transcriber holds the words step while the recording is removed.
    await engine.close();
    const made = await makeProducer();
    store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
    let started!: () => void;
    const hearing = new Promise<void>((resolve) => (started = resolve));
    const transcriber: EngineOptions["transcriber"] = (_audio, options) =>
      new Promise((_resolve, reject) => {
        started();
        options?.signal?.addEventListener("abort", () => reject(new Error("stopped")));
      });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, transcriber });
    await drop("camera.mp4", "devlog");
    await hearing;
    expect((await call("DELETE", "/api/library/recordings/devlog/camera.mp4")).statusCode).toBe(204);
    await idle();
    expect(await prepJobs()).toMatchObject([{ state: "cancelled" }]);
    expect(existsSync(path.join(store, "library", "devlog"))).toBe(false);
  });
});

describe("the audio step's ffmpeg", () => {
  /** An ffmpeg that never answers, and the request the audio step makes of it. */
  async function stuck() {
    const dir = await mkdtemp(path.join(tmpdir(), "homestudio-stuck-"));
    const ffmpeg = path.join(dir, "ffmpeg");
    await writeFile(ffmpeg, "#!/bin/sh\nsleep 30\n");
    await chmod(ffmpeg, 0o755);
    const request = { version: 1, recording: { path: "inbox/clip.mp4", real: path.join(dir, "clip.mp4"), kind: "video", seconds: 1, width: 1, height: 1 }, inputs: {}, params: {}, outputs: { "pcm-16k-mono": path.join(dir, "out.wav.part") }, scratch: dir, cache: dir, tools: { ffmpeg, ffprobe: "ffprobe", agent: null } } as const;
    const builtins = libraryBuiltins({ ffmpeg, ffprobe: "ffprobe", root: dir, transcriber: async () => ({ model: "x", words: [] }), decodeTimeout: () => 300 });
    return { builtins, request: request as never, dir, ffmpeg };
  }

  // Its fake is a #!/bin/sh script, which Windows has no program to start (764): the Mac and Linux jobs prove it.
  it.skipIf(process.platform === "win32")("gives up when it doesn't finish in time, and says which recording's sound it was", async () => {
    const { builtins, request } = await stuck();
    const started = Date.now();
    await expect(builtins.audio!(request, () => undefined, new AbortController().signal)).rejects.toThrow("ffmpeg didn't finish cutting inbox/clip.mp4's sound in time.");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  // Its fake is a #!/bin/sh script, which Windows has no program to start (764): the Mac and Linux jobs prove it.
  it.skipIf(process.platform === "win32")("cuts the sound from the file's own time 0, so a camera's late sound keeps its place against the picture", async () => {
    const { builtins, request, dir, ffmpeg } = await stuck();
    const args = path.join(dir, "args.txt");
    await writeFile(ffmpeg, `#!/bin/sh\necho "$@" > ${args}\n`);
    await builtins.audio!(request, () => undefined, new AbortController().signal);
    expect(await readFile(args, "utf8")).toContain("-ar 16000 -af aresample=async=1:first_pts=0 -f wav");
  });

  it("still stops when the prep is cancelled", async () => {
    const { builtins, request } = await stuck();
    const stop = new AbortController();
    const made = builtins.audio!(request, () => undefined, stop.signal);
    setTimeout(() => stop.abort(), 50);
    await expect(made).rejects.toThrow("couldn't cut");
  });
});
