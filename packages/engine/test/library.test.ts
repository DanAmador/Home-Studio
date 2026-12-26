import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { AudioPeaks, CompositionDetail, FolderBrought, FolderBrowse, LibraryListing, Recording, Transcript } from "@homestudio/contract/api";
import { footageFrame } from "@homestudio/runtime/camera";
import { resolveConfig } from "../src/config";
import { probeFile, probeTimeout } from "../src/library";
import { createEngine, type Engine, type EngineOptions } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * The library (HomeStudio#112): the owner's recordings kept once in the store's `library/<folder>/`,
 * brought in by a stream (a drop in the browser), moved from a path on this machine, or linked where
 * they are; each probed, thumbnailed, given its waveform and, when it has a voice, transcribed. Media
 * stays out of the store's git. Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let media: string;
let heard: string[];
/** How many of the next hearings fail. */
let failing = 0;
const SAID = [
  { id: "w0", text: "Hello", start: 0, end: 0.5 },
  { id: "w1", text: "devlog.", start: 1, end: 1.5 },
];

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  // A screen capture: picture only, 2 s. A camera clip: picture and a voice (noise bursts), 3 s. A voiceover, 3 s. A still.
  ff("-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=2", "-pix_fmt", "yuv420p", path.join(media, "Screen Capture 1.mp4"));
  ff("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=3", "-f", "lavfi", "-i", "anoisesrc=d=3:c=pink:a=0.5", "-af", "volume='if(lt(mod(t,1),0.5),1,0)':eval=frame", "-pix_fmt", "yuv420p", "-shortest", path.join(media, "camera.mp4"));
  // A phone's clip: 29.97 frames a second, 2 s, so 60 frames.
  ff("-f", "lavfi", "-i", "testsrc=size=320x180:rate=30000/1001:duration=2", "-pix_fmt", "yuv420p", path.join(media, "ntsc.mp4"));
  // A phone held upright: stored 320x180 with a display matrix of -90 (and one of 90), so it plays 180x320.
  ff("-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=1", "-pix_fmt", "yuv420p", path.join(media, "stored.mp4"));
  ff("-display_rotation:v:0", "-90", "-i", path.join(media, "stored.mp4"), "-c", "copy", path.join(media, "upright.mp4"));
  ff("-display_rotation:v:0", "90", "-i", path.join(media, "stored.mp4"), "-c", "copy", path.join(media, "upright-other-way.mp4"));
  ff("-f", "lavfi", "-i", "anoisesrc=d=3:c=pink:a=0.5", "-ac", "1", path.join(media, "voiceover.wav"));
  ff("-f", "lavfi", "-i", "testsrc=size=64x64:duration=1", "-frames:v", "1", path.join(media, "logo.png"));
});

beforeEach(async () => {
  heard = [];
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  failing = 0;
  const transcriber: EngineOptions["transcriber"] = async (audio) => {
    heard.push(path.basename(audio));
    if (failing > 0) {
      failing--;
      throw new Error("Parakeet isn't answering.");
    }
    return { model: "parakeet-tdt-0.6b-v3", words: SAID };
  };
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber });
});

afterEach(async () => {
  await engine.close();
});

const bytes = (file: string) => readFile(path.join(media, file));
const drop = async (file: string, folder: string, as?: string, type = "application/octet-stream") =>
  engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(as ?? file)}`, payload: await bytes(file), headers: { "content-type": type } });
const listing = async (q = "") => (await engine.app.inject({ method: "GET", url: `/api/library${q ? `?q=${encodeURIComponent(q)}` : ""}` })).json() as LibraryListing;
/** The transcript lands in the background: wait for the recording to say so. */
async function settled(pathOf: string): Promise<Recording> {
  for (let i = 0; i < 200; i++) {
    const found = (await listing()).folders.flatMap((f) => f.recordings).find((r) => r.path === pathOf);
    if (found && (found.transcript.state === "done" || found.transcript.state === "failed")) return found;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`${pathOf} never settled`);
}

describe("a recording dropped on the library", () => {
  it("is kept under the folder it was dropped into, with a safe name, its kind, length, picture size, thumbnail and size", async () => {
    const res = await drop("Screen Capture 1.mp4", "devlog-7", undefined, "video/mp4");
    expect(res.statusCode, res.body).toBe(201);
    const recording = res.json() as Recording;
    expect(recording).toMatchObject({ path: "devlog-7/screen-capture-1.mp4", folder: "devlog-7", file: "screen-capture-1.mp4", kind: "video", width: 320, height: 180, voice: false, linked: null, missing: false, ref: "refs/library/devlog-7/screen-capture-1.mp4" });
    expect(recording.seconds).toBeCloseTo(2, 1);
    expect(recording.size).toBe((await bytes("Screen Capture 1.mp4")).length);
    expect(existsSync(path.join(store, "library", "devlog-7", "screen-capture-1.mp4"))).toBe(true);
    expect(recording.transcript).toEqual({ state: "none" });
    expect(recording.thumbnail).toBe("/api/library/recordings/devlog-7/screen-capture-1.mp4/thumbnail");

    const thumb = await engine.app.inject({ method: "GET", url: `/api/library/recordings/devlog-7/screen-capture-1.mp4/thumbnail` });
    expect(thumb.statusCode).toBe(200);
    expect(thumb.headers["content-type"]).toBe("image/jpeg");
    // No voice: nothing to transcribe, no waveform.
    expect(heard).toEqual([]);
  });

  it("is probed for a voice, which gets its waveform and is transcribed on arrival, its words kept beside it and out of git", async () => {
    const res = await drop("camera.mp4", "devlog-7", undefined, "video/mp4");
    expect(res.statusCode, res.body).toBe(201);
    expect((res.json() as Recording).voice).toBe(true);
    const done = await settled("devlog-7/camera.mp4");
    expect(done.transcript).toEqual({ state: "done" });
    // The transcriber is given a sound file made of the recording's voice, not its picture.
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatch(/\.wav$/);

    const transcript = (await engine.app.inject({ method: "GET", url: "/api/library/recordings/devlog-7/camera.mp4/transcript" })).json() as Transcript;
    expect(transcript).toMatchObject({ file: "devlog-7/camera.mp4", engine: "parakeet" });
    expect(transcript.seconds).toBeCloseTo(3, 1);
    expect(transcript.words.map((w) => w.text)).toEqual(["Hello", "devlog."]);
    expect(transcript.silences.length).toBeGreaterThan(0);

    const peaks = (await engine.app.inject({ method: "GET", url: "/api/library/recordings/devlog-7/camera.mp4/peaks" })).json() as AudioPeaks;
    expect(peaks.perSecond).toBe(100);
    expect(peaks.seconds).toBeCloseTo(3, 1);
    expect(peaks.peaks.length).toBeGreaterThanOrEqual(300);
    // The bursts are loud in the first half second and quiet in the next.
    expect(Math.max(...peaks.peaks.slice(0, 40))).toBeGreaterThan(0.2);
    expect(Math.max(...peaks.peaks.slice(60, 90))).toBeLessThan(0.05);

    // Media stays out of the owner's checkpoints of the store (HomeStudio commits nothing), in a store made before the library too.
    await writeFile(path.join(store, ".gitignore"), "*.mp4\nqueue/\n");
    await drop("logo.png", "devlog-7");
    const ignored = await readFile(path.join(store, ".gitignore"), "utf8");
    expect(ignored.split("\n")).toContain("library/");
    expect(existsSync(path.join(store, ".git"))).toBe(false);
    execFileSync("git", ["-C", store, "init", "-q"]);
    expect(execFileSync("git", ["-C", store, "status", "--porcelain", "--", "library"]).toString()).toBe("");
  });

  it("keeps the recipe a recording was prepped with when its words are made again, not the folder's (526)", async () => {
    const laughs = { id: "laughs", name: "Laughs", description: "", expr: { op: "all" } };
    const saved = await call("PUT", "/api/preps/laughy", { id: "laughy", name: "Laughy", queries: [laughs], steps: [{ id: "words", capability: "words" }] });
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await drop("camera.mp4", "gig", undefined, "video/mp4")).statusCode).toBe(201);
    await settled("gig/camera.mp4");
    const record = path.join(store, "library", "gig", ".meta", "camera.mp4.prep.json");
    const recipeOf = async () => (JSON.parse(await readFile(record, "utf8")) as { recipe: string }).recipe;
    // Prepped by hand with laughy while its folder runs default.
    const asked = await call("POST", "/api/library/recordings/gig/camera.mp4/prep", { recipe: "laughy", force: true, requestedBy: "ui" });
    expect(asked.statusCode, asked.body).toBe(202);
    for (let i = 0; i < 200 && (await recipeOf()) !== "laughy"; i++) await new Promise((r) => setTimeout(r, 25));
    expect(await recipeOf()).toBe("laughy");
    for (let i = 0; i < 200 && heard.length < 2; i++) await new Promise((r) => setTimeout(r, 25));

    const before = heard.length;
    expect((await call("POST", "/api/library/recordings/gig/camera.mp4/transcript")).statusCode).toBe(200);
    for (let i = 0; i < 200 && heard.length === before; i++) await new Promise((r) => setTimeout(r, 25));
    expect(heard.length).toBe(before + 1);
    await settled("gig/camera.mp4");
    await new Promise((r) => setTimeout(r, 200));
    expect(await recipeOf()).toBe("laughy");
    expect(((await call("GET", "/api/preps/laughy")).json() as { queries?: { id: string }[] }).queries?.map((q) => q.id)).toEqual(["laughs"]);
  });

  it("lists folders and recordings, searched by name, and an audio file and a picture are recordings too", async () => {
    await drop("Screen Capture 1.mp4", "devlog-7");
    await drop("voiceover.wav", "devlog-7");
    await drop("logo.png", "brand");
    const all = await listing();
    expect(all.folders.map((f) => [f.name, f.recordings.map((r) => [r.file, r.kind])])).toEqual([
      ["brand", [["logo.png", "image"]]],
      ["devlog-7", [["screen-capture-1.mp4", "video"], ["voiceover.wav", "audio"]]],
    ]);
    expect((await listing("capture")).folders.map((f) => [f.name, f.recordings.map((r) => r.file)])).toEqual([["devlog-7", ["screen-capture-1.mp4"]]]);
    expect((await listing("BRAND")).folders.map((f) => f.name)).toEqual(["brand"]);
    expect((await listing("nothing")).folders).toEqual([]);
  });

  it("is refused when it isn't media, or has no folder, and never takes another recording's name", async () => {
    const bad = await engine.app.inject({ method: "POST", url: "/api/library/recordings?folder=x&name=notes.txt", payload: Buffer.from("hello"), headers: { "content-type": "application/octet-stream" } });
    expect(bad.statusCode).toBe(400);
    const notMedia = await engine.app.inject({ method: "POST", url: "/api/library/recordings?folder=x&name=fake.mp4", payload: Buffer.from("not a video"), headers: { "content-type": "application/octet-stream" } });
    expect(notMedia.statusCode).toBe(400);
    expect(existsSync(path.join(store, "library", "x", "fake.mp4"))).toBe(false);
    const escape = await drop("logo.png", "../../etc");
    expect(escape.statusCode).toBe(201);
    expect((escape.json() as Recording).folder).toBe("etc");
    const first = (await drop("logo.png", "brand")).json() as Recording;
    const second = (await drop("logo.png", "brand")).json() as Recording;
    expect([first.file, second.file]).toEqual(["logo.png", "logo-2.png"]);
    expect(await readdir(path.join(store, "library", "brand"))).not.toContain(expect.stringMatching(/tmp$/));
  });
});

const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
/** The owner's own bring unless a test says it is Claude's. */
const fromPath = (body: Record<string, unknown>) => call("POST", "/api/library/recordings/from-path", { requestedBy: "ui", ...body });
/** A file of its own to bring in, since bringing it in moves it. */
async function spare(file: string, as = file): Promise<string> {
  const dir = path.join(media, `spare-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });
  await copyFile(path.join(media, file), path.join(dir, as));
  return path.join(dir, as);
}

describe("the folder picker's list (555)", () => {
  it("answers the places footage lives with no path, and a folder's sub-folders (no files, no dot names, sorted) with one", async () => {
    const start = (await call("GET", "/api/library/browse")).json() as FolderBrowse;
    expect(start).toMatchObject({ path: "", parent: null });
    expect(start.entries.length).toBeGreaterThan(0);
    const dir = path.join(media, "browse-me");
    await mkdir(path.join(dir, "b-2"), { recursive: true });
    await mkdir(path.join(dir, "a-10"), { recursive: true });
    await mkdir(path.join(dir, ".hidden"), { recursive: true });
    await writeFile(path.join(dir, "file.txt"), "x");
    const res = await call("GET", `/api/library/browse?path=${encodeURIComponent(dir)}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      path: dir,
      parent: media,
      entries: [{ name: "a-10", path: path.join(dir, "a-10") }, { name: "b-2", path: path.join(dir, "b-2") }],
      platform: process.platform,
      videos: [],
    });
    const withVideo = await call("GET", `/api/library/browse?path=${encodeURIComponent(media)}`);
    expect(withVideo.statusCode, withVideo.body).toBe(200);
    const mediaBrowse = withVideo.json() as FolderBrowse;
    expect(mediaBrowse.platform).toBe(process.platform);
    expect(mediaBrowse.videos).toEqual(expect.arrayContaining([expect.objectContaining({ name: "camera.mp4", seconds: expect.any(Number) })]));
  });

  it("is a 404 for a path that is not a folder", async () => {
    expect((await call("GET", `/api/library/browse?path=${encodeURIComponent(path.join(media, "Screen Capture 1.mp4"))}`)).statusCode).toBe(404);
    expect((await call("GET", `/api/library/browse?path=${encodeURIComponent(path.join(media, "nope"))}`)).statusCode).toBe(404);
  });
});

describe("a recording brought in from a path on this machine", () => {
  it("is copied into the folder, the original left where it is, and says so", async () => {
    const from = await spare("camera.mp4", "Camera Take 3.mp4");
    const res = await fromPath({ path: from, folder: "Devlog 7" });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ path: "devlog-7/camera-take-3.mp4", linked: null, voice: true, brought: "copied" });
    expect(existsSync(from)).toBe(true);
    expect(existsSync(path.join(store, "library", "devlog-7", "camera-take-3.mp4"))).toBe(true);
    await settled("devlog-7/camera-take-3.mp4");
  });

  it("is refused for Claude outside the folders the owner added, in plain words, and allowed under one; the original stays either way", async () => {
    const from = await spare("camera.mp4", "Outside.mp4");
    const refused = await call("POST", "/api/library/recordings/from-path", { path: from, requestedBy: "agent" });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().message).toMatch(/isn't in a folder you've added/);
    expect(existsSync(from)).toBe(true);
    await call("POST", "/api/library/folders/from-path", { path: path.dirname(from), requestedBy: "ui" });
    const ok = await call("POST", "/api/library/recordings/from-path", { path: from, folder: "agent-took", requestedBy: "agent" });
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json()).toMatchObject({ brought: "copied" });
    expect(existsSync(from)).toBe(true);
    const folderRefused = await call("POST", "/api/library/folders/from-path", { path: path.dirname(await spare("camera.mp4")), requestedBy: "agent" });
    expect(folderRefused.statusCode).toBe(409);
  });

  it("is linked where it is when asked: the original stays, the library points at it, and it plays all the same", async () => {
    const from = await spare("Screen Capture 1.mp4");
    const res = await fromPath({ path: from, folder: "big", link: true });
    expect(res.statusCode, res.body).toBe(201);
    const recording = res.json() as Recording;
    expect(recording).toMatchObject({ path: "big/screen-capture-1.mp4", linked: from, missing: false, kind: "video" });
    expect(recording.size).toBe((await bytes("Screen Capture 1.mp4")).length);
    expect(existsSync(from)).toBe(true);
    expect(existsSync(path.join(store, "library", "big", "screen-capture-1.mp4"))).toBe(false);
    expect((await listing()).folders.flatMap((f) => f.recordings.map((r) => r.path))).toEqual(["big/screen-capture-1.mp4"]);
    expect((await call("GET", "/api/library/recordings/big/screen-capture-1.mp4/thumbnail")).statusCode).toBe(200);

    // A composition plays it through its reference.
    await call("POST", "/api/compositions", { name: "devlog", shots: [], width: 320, height: 180 });
    const added = await call("POST", "/api/compositions/devlog/recordings", { recording: "big/screen-capture-1.mp4" });
    expect(added.statusCode, added.body).toBe(201);
    const served = await call("GET", "/api/compositions/devlog/files/refs/library/big/screen-capture-1.mp4");
    expect(served.statusCode).toBe(200);
    expect(served.rawPayload.length).toBe((await bytes("Screen Capture 1.mp4")).length);

    // The original gone, it says so and plays nothing; a link never reaches anywhere else.
    await rm(from);
    expect(((await call("GET", "/api/library/recordings/big/screen-capture-1.mp4")).json() as Recording).missing).toBe(true);
    expect((await call("GET", "/api/compositions/devlog/files/refs/library/big/screen-capture-1.mp4")).statusCode).toBe(404);
    expect((await call("GET", "/api/compositions/devlog/files/refs/library/big/..%2Fbig%2Fscreen-capture-1.mp4")).statusCode).toBe(404);
  });

  it("is refused when it isn't a file here, isn't media, or is in the library already", async () => {
    expect((await fromPath({ path: "/nowhere/at/all.mp4" })).statusCode).toBe(404);
    expect((await fromPath({ path: "relative.mp4" })).statusCode).toBe(400);
    const notes = path.join(path.dirname(await spare("logo.png")), "notes.txt");
    await writeFile(notes, "x");
    expect((await fromPath({ path: notes })).statusCode).toBe(400);
    expect(existsSync(notes)).toBe(true);
    const fake = path.join(path.dirname(notes), "fake.mp4");
    await writeFile(fake, "not a video");
    expect((await fromPath({ path: fake })).statusCode).toBe(400);
    // A file that wasn't media is left where it was.
    expect(existsSync(fake)).toBe(true);
    const inside = (await fromPath({ path: await spare("logo.png") })).json() as Recording;
    expect((await fromPath({ path: path.join(store, "library", inside.folder, inside.file) })).statusCode).toBe(409);
  });
});


/** A bin directory whose ffprobe never answers, as one macOS is holding behind a privacy prompt doesn't, with the real ffmpeg beside it. */
async function stuckBin(): Promise<string> {
  const bin = path.join(path.dirname(store), `stuck-${Math.random().toString(36).slice(2)}`);
  await mkdir(bin, { recursive: true });
  await symlink((await import("node:child_process")).execFileSync("which", ["ffmpeg"]).toString().trim(), path.join(bin, "ffmpeg"));
  // The shell hands the sleep to a child that holds the pipes open, as a hung reader would.
  await writeFile(path.join(bin, "ffprobe"), "#!/bin/sh\nsleep 60\n");
  await chmod(path.join(bin, "ffprobe"), 0o755);
  return bin;
}

describe("a folder brought in from a directory on this machine", () => {
  const folderFrom = (body: Record<string, unknown>) => call("POST", "/api/library/folders/from-path", { requestedBy: "ui", ...body });
  /** A gig's download: a take, a copy of it, a second take, a sound, a note, a broken file, a dotfile, and a directory with a third take. */
  async function gig(): Promise<string> {
    const dir = path.join(media, `gig-${Math.random().toString(36).slice(2)}`, "Comedy Set");
    await mkdir(path.join(dir, "More"), { recursive: true });
    await copyFile(path.join(media, "camera.mp4"), path.join(dir, "take.mp4"));
    await copyFile(path.join(media, "camera.mp4"), path.join(dir, "take copy.mp4"));
    await copyFile(path.join(media, "ntsc.mp4"), path.join(dir, "second.mp4"));
    await copyFile(path.join(media, "voiceover.wav"), path.join(dir, "room.wav"));
    await writeFile(path.join(dir, "notes.txt"), "set list");
    await writeFile(path.join(dir, "broken.mp4"), "not a video");
    await copyFile(path.join(media, "logo.png"), path.join(dir, ".hidden.png"));
    await copyFile(path.join(media, "Screen Capture 1.mp4"), path.join(dir, "More", "third.mp4"));
    await copyFile(path.join(media, "camera.mp4"), path.join(dir, "More", "take again.mp4"));
    return dir;
  }

  it("links each media file where it is into one folder named for the directory, leaving copies, notes and broken files out and saying why", async () => {
    const dir = await gig();
    const res = await folderFrom({ path: dir });
    expect(res.statusCode, res.body).toBe(200);
    const done = res.json() as FolderBrought;
    expect(done.folder).toBe("comedy-set");
    expect(done.added.map((r) => r.path).sort()).toEqual(["comedy-set/room.wav", "comedy-set/second.mp4", "comedy-set/take.mp4"]);
    expect(done.added.every((r) => r.linked?.startsWith(dir))).toBe(true);
    expect(done.duplicates).toEqual([{ file: "take copy.mp4", of: "take.mp4" }]);
    expect(done.refused.map((r) => r.file).sort()).toEqual(["broken.mp4", "notes.txt"]);
    expect(done.refused.find((r) => r.file === "notes.txt")!.why).toContain("isn't footage, sound or a picture");
    expect(done.refused.find((r) => r.file === "broken.mp4")!.why).toContain("can't be read");
    // Nothing moved, nothing copied into the library.
    expect((await readdir(dir)).sort()).toEqual([".hidden.png", "More", "broken.mp4", "notes.txt", "room.wav", "second.mp4", "take copy.mp4", "take.mp4"]);
    expect((await listing()).folders.map((f) => [f.name, f.recordings.length])).toEqual([["comedy-set", 3]]);
    expect(existsSync(path.join(store, "library", "comedy-set", "take.mp4"))).toBe(false);
  });

  it("adds nothing the second time, and takes the directories inside with recursive, into a folder of the owner's naming", async () => {
    const dir = await gig();
    await folderFrom({ path: dir, folder: "Gig" });
    const again = (await folderFrom({ path: dir, folder: "Gig" })).json() as FolderBrought;
    expect(again.added).toEqual([]);
    expect(again.duplicates.map((d) => d.file).sort()).toEqual(["room.wav", "second.mp4", "take copy.mp4", "take.mp4"]);
    const deep = (await folderFrom({ path: dir, folder: "Gig", recursive: true })).json() as FolderBrought;
    expect(deep.added.map((r) => r.path)).toEqual(["gig/third.mp4"]);
    expect(deep.duplicates).toContainEqual({ file: "More/take again.mp4", of: "gig/take.mp4" });
  });

  it("keeps two files of one size that differ only between the first and last megabyte", async () => {
    const dir = path.join(media, `same-size-${Math.random().toString(36).slice(2)}`);
    await mkdir(dir, { recursive: true });
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=40:c=pink:a=0.5", "-ac", "2", path.join(dir, "a.wav")]);
    const a = await readFile(path.join(dir, "a.wav"));
    expect(a.length).toBeGreaterThan(3 << 20);
    const b = Buffer.from(a);
    b[b.length >> 1] = ~b[b.length >> 1]!;
    await writeFile(path.join(dir, "b.wav"), b);
    await copyFile(path.join(dir, "a.wav"), path.join(dir, "c.wav"));
    const done = (await folderFrom({ path: dir })).json() as FolderBrought;
    expect(done.added.map((r) => r.file)).toEqual(["a.wav", "b.wav"]);
    expect(done.duplicates).toEqual([{ file: "c.wav", of: "a.wav" }]);
  });

  it("is refused for a path that isn't an absolute directory", async () => {
    expect((await folderFrom({ path: "gig" })).statusCode).toBe(400);
    expect((await folderFrom({ path: path.join(media, "nowhere") })).statusCode).toBe(404);
    expect((await folderFrom({ path: path.join(media, "camera.mp4") })).statusCode).toBe(404);
    await mkdir(path.join(store, "library", "x"), { recursive: true });
    expect((await folderFrom({ path: path.join(store, "library", "x") })).statusCode).toBe(409);
  });

  // Its fake is a #!/bin/sh script, which Windows has no program to start (764): the Mac and Linux jobs prove it.
  it.skipIf(process.platform === "win32")("refuses a file that doesn't answer in time, naming the likely cause, and takes the rest", async () => {
    const bin = await stuckBin();
    const made = await makeProducer();
    const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: path.join(bin, "ffmpeg") });
    const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
    const stuck = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "m", words: [] }) });
    process.env.HOMESTUDIO_PROBE_TIMEOUT_MS = "300";
    try {
      const dir = path.join(media, `stuck-${Math.random().toString(36).slice(2)}`);
      await mkdir(dir, { recursive: true });
      await copyFile(path.join(media, "camera.mp4"), path.join(dir, "Stuck Take.mp4"));
      const res = await stuck.app.inject({ method: "POST", url: "/api/library/folders/from-path", payload: { path: dir, requestedBy: "ui" } });
      expect(res.statusCode, res.body).toBe(200);
      const done = res.json() as FolderBrought;
      expect(done.added).toEqual([]);
      expect(done.refused).toEqual([{ file: "Stuck Take.mp4", why: expect.stringContaining("it didn't answer in 0.3 s (a privacy prompt, or a file still downloading from iCloud)") }]);
    } finally {
      delete process.env.HOMESTUDIO_PROBE_TIMEOUT_MS;
      await stuck.close();
    }
  });
});

describe("a recording renamed, moved and removed", () => {
  it("is renamed in its folder or moved to another, with what was learned of it, until a composition plays it", async () => {
    await drop("camera.mp4", "devlog-7");
    await settled("devlog-7/camera.mp4");
    const renamed = await call("PATCH", "/api/library/recordings/devlog-7/camera.mp4", { name: "Take One" });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect((renamed.json() as Recording).path).toBe("devlog-7/take-one.mp4");
    const moved = (await call("PATCH", "/api/library/recordings/devlog-7/take-one.mp4", { folder: "keepers" })).json() as Recording;
    expect(moved).toMatchObject({ path: "keepers/take-one.mp4", transcript: { state: "done" } });
    expect(((await call("GET", "/api/library/recordings/keepers/take-one.mp4/transcript")).json() as Transcript).words).toHaveLength(2);
    expect(existsSync(path.join(store, "library", "devlog-7", "take-one.mp4"))).toBe(false);

    await drop("logo.png", "keepers");
    expect((await call("PATCH", "/api/library/recordings/keepers/logo.png", { name: "take-one.mp4" })).statusCode).toBe(400);
    expect((await call("PATCH", "/api/library/recordings/keepers/logo.png", { name: "take-one.png", folder: "keepers" })).statusCode).toBe(200);
    expect((await call("PATCH", "/api/library/recordings/keepers/nothing.png", { name: "x" })).statusCode).toBe(404);

    await call("POST", "/api/compositions", { name: "devlog", shots: [], width: 320, height: 180 });
    expect((await call("POST", "/api/compositions/devlog/recordings", { recording: "keepers/take-one.mp4" })).statusCode).toBe(201);
    const refused = await call("PATCH", "/api/library/recordings/keepers/take-one.mp4", { folder: "elsewhere" });
    expect(refused.statusCode).toBe(409);
    expect(refused.body).toContain("devlog");
    expect((await call("DELETE", "/api/library/recordings/keepers/take-one.mp4")).statusCode).toBe(409);
  });

  it("takes the owner's edits on its tracks with it when moved, and to the trash when removed, so a new one of its name starts with none", async () => {
    await drop("camera.mp4", "devlog-7");
    await settled("devlog-7/camera.mp4");
    const edits = (rec: string) => path.join(store, "recording-edits", `${rec}.json`);
    const named = { recording: "devlog-7/camera.mp4", segments: {}, added: {}, labels: { S1: { name: "Ben" } }, params: { laughs: { threshold: 0.4 } }, queries: [] };
    await mkdir(path.dirname(edits("devlog-7/camera.mp4")), { recursive: true });
    await writeFile(edits("devlog-7/camera.mp4"), JSON.stringify(named));
    expect((await call("PATCH", "/api/library/recordings/devlog-7/camera.mp4", { name: "take-one", folder: "keepers" })).statusCode).toBe(200);
    expect(existsSync(edits("devlog-7/camera.mp4"))).toBe(false);
    expect(JSON.parse(await readFile(edits("keepers/take-one.mp4"), "utf8"))).toEqual({ ...named, recording: "keepers/take-one.mp4" });

    expect((await call("DELETE", "/api/library/recordings/keepers/take-one.mp4")).statusCode).toBe(204);
    expect(existsSync(edits("keepers/take-one.mp4"))).toBe(false);
    const trashed = await readdir(path.join(store, ".trash", "recording-edits", "keepers"));
    expect(trashed).toHaveLength(1);
    expect(trashed[0]).toMatch(/^take-one\.mp4-.*\.json$/);
    expect(JSON.parse(await readFile(path.join(store, ".trash", "recording-edits", "keepers", trashed[0]!), "utf8")).labels).toEqual({ S1: { name: "Ben" } });

    // Edits left under a name (by an engine before they went with their recording) are not a new arrival's.
    await mkdir(path.dirname(edits("keepers/camera.mp4")), { recursive: true });
    await writeFile(edits("keepers/camera.mp4"), JSON.stringify({ ...named, recording: "keepers/camera.mp4" }));
    await drop("camera.mp4", "keepers");
    expect(existsSync(edits("keepers/camera.mp4"))).toBe(false);
    expect(await readdir(path.join(store, ".trash", "recording-edits", "keepers"))).toHaveLength(2);
  });

  it("takes the log of the owner's track edits with the edits, when moved and when removed", async () => {
    await drop("camera.mp4", "devlog-8");
    await settled("devlog-8/camera.mp4");
    const at = (rec: string, ext: string) => path.join(store, "recording-edits", `${rec}.${ext}`);
    await mkdir(path.dirname(at("devlog-8/camera.mp4", "json")), { recursive: true });
    await writeFile(at("devlog-8/camera.mp4", "json"), JSON.stringify({ recording: "devlog-8/camera.mp4", segments: {}, added: {}, labels: {}, params: {}, queries: [] }));
    await writeFile(at("devlog-8/camera.mp4", "log.jsonl"), '{"id":"a","kind":"edit","label":"the bar","by":"studio","at":"2026-10-27T08:00:00.000Z"}\n');
    expect((await call("PATCH", "/api/library/recordings/devlog-8/camera.mp4", { name: "take-two", folder: "keepers" })).statusCode).toBe(200);
    expect(existsSync(at("devlog-8/camera.mp4", "log.jsonl"))).toBe(false);
    expect(await readFile(at("keepers/take-two.mp4", "log.jsonl"), "utf8")).toContain('"the bar"');

    expect((await call("DELETE", "/api/library/recordings/keepers/take-two.mp4")).statusCode).toBe(204);
    expect(existsSync(at("keepers/take-two.mp4", "log.jsonl"))).toBe(false);
    const trashed = await readdir(path.join(store, ".trash", "recording-edits", "keepers"));
    expect(trashed.filter((f) => f.startsWith("take-two.mp4-")).map((f) => f.replace(/^take-two\.mp4-.*?(\.log\.jsonl|\.json)$/, "$1")).sort()).toEqual([".json", ".log.jsonl"]);
  });

  it("keeps what it knew of a recording whose frame rate can't be learned now, and learns it once and whole when it can", async () => {
    await drop("Screen Capture 1.mp4", "devlog");
    const info = path.join(store, "library", "devlog", ".meta", "screen-capture-1.mp4.info.json");
    const known = JSON.parse(await readFile(info, "utf8")) as Record<string, unknown>;
    delete known.fps;
    await writeFile(info, JSON.stringify(known));

    // Read many at once: each finds the info whole, it is probed and written once, and nothing half-written is left.
    const reads = await Promise.all(Array.from({ length: 8 }, () => call("GET", "/api/library/recordings/devlog/screen-capture-1.mp4")));
    expect(reads.map((r) => r.statusCode)).toEqual(Array(8).fill(200));
    expect((JSON.parse(await readFile(info, "utf8")) as { fps: number }).fps).toBe(30);
    expect((await readdir(path.dirname(info))).filter((n) => n.endsWith(".part") || n.endsWith(".tmp"))).toEqual([]);

    // Its file can't be read now (a disk that came back wrong): it is still listed, with what was known.
    delete known.fps;
    await writeFile(info, JSON.stringify(known));
    await writeFile(path.join(store, "library", "devlog", "screen-capture-1.mp4"), "not a video any more");
    const listed = (await listing()).folders.find((f) => f.name === "devlog")?.recordings ?? [];
    expect(listed.map((r) => [r.file, r.kind, r.width])).toEqual([["screen-capture-1.mp4", "video", 320]]);
    // Kept as tried (325): what it couldn't learn is null, so it isn't probed again at every read.
    expect(JSON.parse(await readFile(info, "utf8"))).toEqual({ ...known, fps: null });
  });

  it("reads a video a camera held upright at the size it plays, and learns it again for one kept at its stored size", async () => {
    const probe = (file: string) => probeFile("ffprobe", path.join(media, file), "video");
    expect(await probe("stored.mp4")).toMatchObject({ width: 320, height: 180, rotation: 0 });
    expect(await probe("upright.mp4")).toMatchObject({ width: 180, height: 320, rotation: -90 });
    expect(await probe("upright-other-way.mp4")).toMatchObject({ width: 180, height: 320, rotation: 90 });

    await drop("upright.mp4", "devlog");
    const info = path.join(store, "library", "devlog", ".meta", "upright.mp4.info.json");
    expect(JSON.parse(await readFile(info, "utf8"))).toMatchObject({ width: 180, height: 320, rotation: -90 });
    // Learned before the turn was read: its size is the stored one, with no turn kept, until it is read again.
    const old = JSON.parse(await readFile(info, "utf8")) as Record<string, unknown>;
    delete old.rotation;
    await writeFile(info, JSON.stringify({ ...old, width: 320, height: 180 }));
    const read = (await call("GET", "/api/library/recordings/devlog/upright.mp4")).json() as Recording;
    expect([read.width, read.height]).toEqual([180, 320]);
    expect(JSON.parse(await readFile(info, "utf8"))).toMatchObject({ width: 180, height: 320, rotation: -90 });
  });

  it("lists a recording named CLIP.MOV as video", async () => {
    await drop("camera.mp4", "talks", "talk.mp4");
    await settled("talks/talk.mp4");
    await copyFile(path.join(media, "Screen Capture 1.mp4"), path.join(store, "library", "talks", "CLIP.MOV"));
    expect((await listing()).folders.find((f) => f.name === "talks")?.recordings.find((r) => r.file === "CLIP.MOV")?.kind).toBe("video");
  });

  it("moves and removes only its own sidecars, never those of a recording whose name starts with its own", async () => {
    await drop("camera.mp4", "talks", "talk.mp4");
    await settled("talks/talk.mp4");
    // Put in the folder by hand: a recording named as talk.mp4's sidecars begin.
    await copyFile(path.join(media, "Screen Capture 1.mp4"), path.join(store, "library", "talks", "talk.mp4.mov"));
    expect((await listing()).folders.find((f) => f.name === "talks")?.recordings.map((r) => r.file)).toEqual(["talk.mp4", "talk.mp4.mov"]);
    const meta = path.join(store, "library", "talks", ".meta");
    const theirs = (await readdir(meta)).filter((n) => n.startsWith("talk.mp4.mov."));
    expect(theirs).toEqual(expect.arrayContaining(["talk.mp4.mov.info.json", "talk.mp4.mov.film.js"]));

    expect((await call("PATCH", "/api/library/recordings/talks/talk.mp4", { name: "talk-two" })).statusCode).toBe(200);
    expect((await readdir(meta)).filter((n) => n.startsWith("talk.mp4.mov."))).toEqual(theirs);
    expect((await readdir(meta)).filter((n) => n.startsWith("talk-two.mp4."))).toEqual(expect.arrayContaining(["talk-two.mp4.info.json", "talk-two.mp4.transcript.json", "talk-two.mp4.peaks.json", "talk-two.mp4.prep.json"]));
    expect((await readdir(meta)).some((n) => n.startsWith("talk.mp4.") && !n.startsWith("talk.mp4.mov."))).toBe(false);

    // And back, then away: what is talk.mp4.mov's stays.
    expect((await call("PATCH", "/api/library/recordings/talks/talk-two.mp4", { name: "talk" })).statusCode).toBe(200);
    expect((await call("DELETE", "/api/library/recordings/talks/talk.mp4")).statusCode).toBe(204);
    expect((await readdir(meta)).sort()).toEqual(theirs.sort());
    expect((await listing()).folders.find((f) => f.name === "talks")?.recordings.map((r) => r.file)).toEqual(["talk.mp4.mov"]);
  });

  it("is taken out with its files, and a linked one only from the library, never its original", async () => {
    await drop("logo.png", "brand");
    expect((await call("DELETE", "/api/library/recordings/brand/logo.png")).statusCode).toBe(204);
    expect(existsSync(path.join(store, "library", "brand", "logo.png"))).toBe(false);
    // The folder it leaves empty goes with it.
    expect(existsSync(path.join(store, "library", "brand"))).toBe(false);
    expect((await call("GET", "/api/library/recordings/brand/logo.png")).statusCode).toBe(404);
    const from = await spare("Screen Capture 1.mp4");
    await fromPath({ path: from, folder: "big", link: true });
    expect((await call("DELETE", "/api/library/recordings/big/screen-capture-1.mp4")).statusCode).toBe(204);
    expect(existsSync(from)).toBe(true);
    expect((await listing()).folders.flatMap((f) => f.recordings)).toEqual([]);
  });
});

describe("a recording put on a composition", () => {
  const made = () => call("POST", "/api/compositions", { name: "devlog", shots: [], width: 320, height: 180 });
  const detail = async () => (await call("GET", "/api/compositions/devlog")).json() as CompositionDetail;

  it("plays by reference as a scene, as long as it is, with no producer, and nothing of it copied", async () => {
    await made();
    await drop("Screen Capture 1.mp4", "devlog");
    const res = await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/screen-capture-1.mp4" });
    expect(res.statusCode, res.body).toBe(201);
    const d = res.json() as CompositionDetail;
    expect(d.shotsInOrder).toHaveLength(1);
    expect(d.shotsInOrder[0]).toMatchObject({ slot: "screen-capture-1", producer: "", shot: "", recording: "devlog/screen-capture-1.mp4", start: 0, head: 0, rate: 1 });
    expect(d.shotsInOrder[0]!.seconds).toBeCloseTo(2, 1);
    expect(d.producers).toEqual([]);
    // A recording is the library's, not footage to film again.
    expect(d.footage).toEqual([]);
    const folder = path.join(store, "compositions", "devlog");
    expect(await readFile(path.join(folder, "compositions", "screen-capture-1.html"), "utf8")).toContain('src="refs/library/devlog/screen-capture-1.mp4"');
    expect(existsSync(path.join(folder, "shots", "screen-capture-1", "clip.mp4"))).toBe(false);
    // No voice: no sound was added.
    expect(d.audio.clips).toEqual([]);
    expect((await call("GET", "/api/compositions/devlog/files/refs/library/devlog/screen-capture-1.mp4")).statusCode).toBe(200);

    // Another after it: the second starts where the first ends.
    await drop("Screen Capture 1.mp4", "devlog", "again.mp4");
    const twice = ((await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/again.mp4" })).json() as CompositionDetail).shotsInOrder;
    expect(twice.map((s) => s.slot)).toEqual(["screen-capture-1", "again"]);
    expect(twice[1]!.start).toBeCloseTo(twice[0]!.seconds, 3);

    // It trims, speeds up, splits and sets its length like any scene, held within the recording.
    // A split makes two neighbours of it.
    const split = ((await call("POST", "/api/compositions/devlog/scenes/again/split", { at: 0.5 })).json() as CompositionDetail).shotsInOrder;
    expect(split.map((s) => [s.slot, s.scenes])).toEqual([["screen-capture-1", undefined], ["again", undefined], ["again-2", undefined]]);
    const long = (await call("PUT", "/api/compositions/devlog/scenes/screen-capture-1/length", { seconds: 60 })).json() as CompositionDetail;
    expect(long.shotsInOrder[0]!.seconds).toBeCloseTo(2, 1);
    const sped = (await call("PUT", "/api/compositions/devlog/scenes/screen-capture-1/speed", { rate: 2 })).json() as CompositionDetail;
    expect(sped.shotsInOrder[0]).toMatchObject({ rate: 2 });
    expect(sped.shotsInOrder[0]!.seconds).toBeCloseTo(1, 1);
  });

  it("says its frame rate, picture size and frames in its scene's data track, so a cue at a second reaches that frame and not frame 0 (prep-recipes#173)", async () => {
    await call("POST", "/api/compositions", { name: "devlog", shots: [], width: 1280, height: 720 });
    await drop("ntsc.mp4", "devlog");
    const info = path.join(store, "library", "devlog", ".meta", "ntsc.mp4.info.json");
    expect((JSON.parse(await readFile(info, "utf8")) as { fps: number }).fps).toBeCloseTo(29.97, 2);
    // A recording learned before its rate was kept has it learned when it is put on a composition.
    const old = JSON.parse(await readFile(info, "utf8")) as Record<string, unknown>;
    delete old.fps;
    await writeFile(info, JSON.stringify(old));
    expect((await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/ntsc.mp4" })).statusCode).toBe(201);
    expect((JSON.parse(await readFile(info, "utf8")) as { fps: number }).fps).toBeCloseTo(29.97, 2);

    // Its data track is the script the page loads: the rate, the recording's own size (not the composition's) and the frames, with no row on any.
    const script = await readFile(path.join(store, "compositions", "devlog", "shots", "ntsc", "data.js"), "utf8");
    const page: { __homestudioData?: Record<string, { fps: number; width: number; height: number; frames: number; rows: unknown[] }> } = {};
    new Function("window", script)(page);
    const film = page.__homestudioData!.ntsc!;
    expect(film).toMatchObject({ width: 320, height: 180, frames: 60, rows: [] });
    expect(film.fps).toBeCloseTo(29.97, 2);
    // A cue at 1.5 s is at frame 45 of it (it was frame 0, whatever the second, for a track with no rows).
    expect(footageFrame(1.5, { head: 0, rate: 1, fps: film.fps }, film.frames - 1)).toBe(45);
  });

  it("puts a voice under its scene on a voice track, with the words the library heard, all one change Undo takes back", async () => {
    await made();
    await drop("Screen Capture 1.mp4", "devlog");
    await drop("camera.mp4", "devlog");
    await settled("devlog/camera.mp4");
    await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/screen-capture-1.mp4" });
    heard.length = 0;
    const res = await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/camera.mp4" });
    expect(res.statusCode, res.body).toBe(201);
    const d = res.json() as CompositionDetail;
    expect(d.shotsInOrder.map((s) => [s.slot, s.recording])).toEqual([["screen-capture-1", "devlog/screen-capture-1.mp4"], ["camera", "devlog/camera.mp4"]]);
    const start = d.shotsInOrder[1]!.start;
    expect(start).toBeCloseTo(2, 1);
    expect(d.audio.tracks).toMatchObject([{ n: 1, label: "Voice", voice: true }]);
    expect(d.audio.clips).toMatchObject([{ id: "camera-2", track: 1, file: "camera.m4a", mediaStart: 0 }]);
    expect(d.audio.clips[0]!.start).toBeCloseTo(start, 3);
    expect(d.audio.clips[0]!.duration).toBeCloseTo(3, 1);
    // Its words came with it, not heard again.
    expect(d.audio.files).toMatchObject([{ file: "camera.m4a", transcript: { state: "done" } }]);
    expect(heard).toEqual([]);
    const words = (await call("GET", "/api/compositions/devlog/audio/files/camera.m4a/transcript")).json() as Transcript;
    expect(words.file).toBe("camera.m4a");
    expect(words.words.map((w) => w.text)).toEqual(["Hello", "devlog."]);
    // The scene's own picture is muted: the voice is heard once.
    expect(await readFile(path.join(store, "compositions", "devlog", "compositions", "camera.html"), "utf8")).toMatch(/<video[^>]*src="refs\/library\/devlog\/camera.mp4"[^>]*muted/);
    // The narration brief reads it.
    const brief = (await call("GET", "/api/compositions/devlog/timeline")).json() as { voices: { words: { text: string; start: number }[] }[] };
    expect(brief.voices[0]!.words.map((w) => w.text)).toEqual(["Hello", "devlog."]);
    expect(brief.voices[0]!.words[0]!.start).toBeCloseTo(start, 1);

    // One Undo takes the scene and its voice off together.
    const undone = (await call("POST", "/api/compositions/devlog/undo")).json() as { composition: CompositionDetail };
    expect(undone.composition.shotsInOrder.map((s) => s.slot)).toEqual(["screen-capture-1"]);
    expect(undone.composition.audio.clips).toEqual([]);
  });

  it("takes the words the library is hearing when they're made, hearing them once, and puts a voiceover on the voice track from 0 s", async () => {
    await made();
    await drop("voiceover.wav", "devlog");
    // Added before the library has finished: the composition's file says it's on its way, and gets the words from it.
    const d = (await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/voiceover.wav" })).json() as CompositionDetail;
    expect(d.shotsInOrder).toEqual([]);
    expect(d.audio.clips).toMatchObject([{ file: "voiceover.m4a", track: 1, start: 0 }]);
    for (let i = 0; i < 200; i++) {
      if ((await detail()).audio.files[0]?.transcript.state === "done") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect((await detail()).audio.files[0]!.transcript).toEqual({ state: "done" });
    expect(heard).toHaveLength(1);
    const words = (await call("GET", "/api/compositions/devlog/audio/files/voiceover.m4a/transcript")).json() as Transcript;
    expect(words).toMatchObject({ file: "voiceover.m4a" });
    expect(words.words.map((w) => w.text)).toEqual(["Hello", "devlog."]);
  });

  it("hears a voice itself when the library couldn't", async () => {
    await made();
    failing = 1;
    await drop("voiceover.wav", "devlog");
    expect((await settled("devlog/voiceover.wav")).transcript.state).toBe("failed");
    const d = (await call("POST", "/api/compositions/devlog/recordings", { recording: "devlog/voiceover.wav" })).json() as CompositionDetail;
    expect(d.audio.clips).toMatchObject([{ file: "voiceover.m4a" }]);
    for (let i = 0; i < 200; i++) {
      if ((await detail()).audio.files[0]?.transcript.state === "done") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect((await detail()).audio.files[0]!.transcript).toEqual({ state: "done" });
    expect(heard).toHaveLength(2);
  });

  it("takes a picture without sound (839), and is refused for a recording that isn't there and a composition that isn't", async () => {
    await made();
    await drop("logo.png", "brand");
    expect((await call("POST", "/api/compositions/devlog/recordings", { recording: "brand/none.mp4" })).statusCode).toBe(404);
    expect((await call("POST", "/api/compositions/nope/recordings", { recording: "brand/logo.png" })).statusCode).toBe(404);
    expect((await detail()).shotsInOrder).toEqual([]);
    expect((await call("POST", "/api/compositions/devlog/recordings", { recording: "brand/logo.png" })).statusCode).toBe(201);
    expect(await detail()).toMatchObject({ shotsInOrder: [{ recording: "brand/logo.png", seconds: 5 }], audio: { clips: [] } });
  });
});

describe("the library as tools", () => {
  const injectFetch: FetchLike = async (url, init) => {
    const res = await engine.app.inject({ method: (init?.method ?? "GET") as "GET" | "POST", url: new URL(url).pathname, headers: Object.fromEntries(new Headers(init?.headers).entries()), payload: init?.body as string | undefined });
    const headers = new Headers();
    for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, String(value));
    return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers });
  };
  async function tool(write: boolean, name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; text: string }> {
    const c = new Client({ name: "test", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:80/mcp${write ? "/compose" : ""}`), { fetch: injectFetch }));
    try {
      const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
      return { isError: r.isError, text: r.content[0]!.text };
    } finally {
      await c.close();
    }
  }

  it("`library` lists the folders and recordings, searched by name, on a read-only session too; `add_recording` puts one on the open composition", async () => {
    await drop("Screen Capture 1.mp4", "devlog");
    await drop("logo.png", "brand");
    const all = await tool(false, "library", {});
    expect(all.isError ?? false).toBe(false);
    expect((JSON.parse(all.text) as LibraryListing).folders.map((f) => f.name)).toEqual(["brand", "devlog"]);
    const found = JSON.parse((await tool(false, "library", { q: "capture" })).text) as LibraryListing;
    expect(found.folders.map((f) => f.recordings.map((r) => r.ref))).toEqual([["refs/library/devlog/screen-capture-1.mp4"]]);

    await call("POST", "/api/compositions", { name: "devlog", shots: [], width: 320, height: 180 });
    expect((await tool(false, "add_recording", { name: "devlog", recording: "devlog/screen-capture-1.mp4" })).isError).toBe(true);
    const added = await tool(true, "add_recording", { name: "devlog", recording: "devlog/screen-capture-1.mp4" });
    expect(added.isError ?? false, added.text).toBe(false);
    expect((JSON.parse(added.text) as CompositionDetail).shotsInOrder.map((s) => s.recording)).toEqual(["devlog/screen-capture-1.mp4"]);
  });
});

describe("a file the engine can't read", () => {

  // Its fake is a #!/bin/sh script, which Windows has no program to start (764): the Mac and Linux jobs prove it.
  it.skipIf(process.platform === "win32")("is answered with where to let HomeStudio in, within the timeout, when the probe never answers", async () => {
    const bin = await stuckBin();
    const started = Date.now();
    const error = await probeFile(path.join(bin, "ffprobe"), "/Users/x/Downloads/clip.mp4", "video", 300).catch((e: unknown) => e as Error & { status?: number });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(error).toMatchObject({ status: 400, message: expect.stringMatching(/^HomeStudio can't read \/Users\/x\/Downloads\/clip\.mp4: it didn't answer in 0\.3 s \(a privacy prompt, or a file still downloading from iCloud\)\./) });
    expect((error as Error).message).toContain("System Settings → Privacy & Security → Files and Folders");
  });

  it("gives a file linked where it is, which may still be coming down from iCloud, 90 s to answer, and one in the library 30 s (prep-recipes#181 D10)", () => {
    const was = process.env.HOMESTUDIO_PROBE_TIMEOUT_MS;
    delete process.env.HOMESTUDIO_PROBE_TIMEOUT_MS;
    try {
      expect(probeTimeout()).toBe(30_000);
      expect(probeTimeout(true)).toBe(90_000);
    } finally {
      if (was !== undefined) process.env.HOMESTUDIO_PROBE_TIMEOUT_MS = was;
    }
  });

  // Its fake is a #!/bin/sh script, which Windows has no program to start (764): the Mac and Linux jobs prove it.
  it.skipIf(process.platform === "win32")("probes a linked video it can't read once, not at every read, keeping what it knew (325)", async () => {
    const from = await spare("camera.mp4", "Linked Take.mp4");
    expect((await fromPath({ path: from, folder: "gig", link: true })).statusCode).toBe(201);
    await settled("gig/linked-take.mp4");
    // An engine whose ffprobe now fails every time, counting each go, reading it learned before its turn was read.
    await engine.close();
    const info = path.join(store, "library", "gig", ".meta", "linked-take.mp4.info.json");
    const known = JSON.parse(await readFile(info, "utf8")) as Record<string, unknown>;
    delete known.rotation;
    await writeFile(info, JSON.stringify(known));
    const bin = path.join(path.dirname(store), `failing-${Math.random().toString(36).slice(2)}`);
    await mkdir(bin, { recursive: true });
    await symlink(execFileSync("which", ["ffmpeg"]).toString().trim(), path.join(bin, "ffmpeg"));
    await writeFile(path.join(bin, "ffprobe"), `#!/bin/sh\necho probed >> "${bin}/probes"\nexit 1\n`);
    await chmod(path.join(bin, "ffprobe"), 0o755);
    const made = await makeProducer();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: path.join(bin, "ffmpeg") });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, transcriber: async () => ({ model: "m", words: [] }) });
    for (let i = 0; i < 3; i++) expect((await call("GET", "/api/library/recordings/gig/linked-take.mp4")).json()).toMatchObject({ kind: "video", width: 320, missing: false });
    expect((await readFile(path.join(bin, "probes"), "utf8")).trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(await readFile(info, "utf8"))).toEqual({ ...known, rotation: null });
  });

  // Its fake is a #!/bin/sh script, which Windows has no program to start (764): the Mac and Linux jobs prove it.
  it.skipIf(process.platform === "win32")("answers a from-path the same way, and leaves the file where it was", async () => {
    const bin = await stuckBin();
    const made = await makeProducer();
    const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: path.join(bin, "ffmpeg") });
    const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
    const stuck = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "m", words: [] }) });
    process.env.HOMESTUDIO_PROBE_TIMEOUT_MS = "300";
    try {
      const from = await spare("camera.mp4", "Stuck Take.mp4");
      const res = await stuck.app.inject({ method: "POST", url: "/api/library/recordings/from-path", payload: { path: from, folder: "devlog", requestedBy: "ui" } });
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json()).toMatchObject({ message: expect.stringContaining(`HomeStudio can't read ${await realpath(from).catch(() => from)}: it didn't answer in 0.3 s (a privacy prompt, or a file still downloading from iCloud).`) });
      expect(existsSync(from)).toBe(true);
    } finally {
      delete process.env.HOMESTUDIO_PROBE_TIMEOUT_MS;
      await stuck.close();
    }
  });
});
