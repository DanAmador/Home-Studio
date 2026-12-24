import { execFileSync } from "node:child_process";
import { lstat, readdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FilesPicked, ProjectsAnswer } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { openFileWindow } from "../src/pick-files";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Choose files (789): the owner's own file window, opened by the engine, and what they pick linked where it is. The window
 * itself is a fake here; how its answer and its failures are read is held below it. Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let media: string;
let picked: string[] | null;
let opened = 0;

beforeAll(async () => {
  media = path.dirname(await makeStore());
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=1", "-pix_fmt", "yuv420p", path.join(media, "set 1.mp4")]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=1", "-pix_fmt", "yuv420p", path.join(media, "set 2.mp4")]);
});

beforeEach(async () => {
  await writeFile(path.join(media, "notes.txt"), "not a video");
  picked = [path.join(media, "set 1.mp4"), path.join(media, "set 2.mp4")];
  opened = 0;
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({
    config,
    adapters: { fake: { create: () => fake } },
    commitOf: async () => null,
    transcriber: async () => ({ model: "m", words: [] }),
    fileWindow: async () => (opened++, picked),
  });
});

afterEach(async () => {
  await engine.close();
});

const choose = (from: { remoteAddress?: string; headers?: Record<string, string> } = {}) =>
  engine.app.inject({ method: "POST", url: "/api/library/pick-files", payload: { folder: "evening", project: "Evening" }, remoteAddress: from.remoteAddress, headers: { host: "127.0.0.1:80", ...from.headers } });
const project = async () => ((await engine.app.inject({ url: "/api/projects-list", headers: { host: "127.0.0.1:80" } })).json() as ProjectsAnswer).projects.find((p) => p.name === "Evening");
/** The files the library itself holds under the folder, its `.meta/` aside. */
const held = async () => (await readdir(path.join(store, "library", "evening"), { withFileTypes: true }).catch(() => [])).filter((e) => e.name !== ".meta");

describe("Choose files", () => {
  it("links the picked files where they are, copying none, into the project", async () => {
    const res = await choose();
    expect(res.statusCode).toBe(200);
    const answer = res.json() as FilesPicked;
    expect(answer.window).toBe(true);
    expect(answer.refused).toEqual([]);
    expect(answer.added.map((r) => r.linked)).toEqual([await realpath(path.join(media, "set 1.mp4")), await realpath(path.join(media, "set 2.mp4"))]);
    expect(await held()).toEqual([]);
    expect((await lstat(path.join(media, "set 1.mp4"))).isFile()).toBe(true);
    expect((await project())?.folders).toEqual([expect.objectContaining({ name: "evening", recordings: 2 })]);

    // Picked again, they are there already.
    expect(((await choose()).json() as FilesPicked).added).toEqual([]);
  });

  it("says what couldn't be taken, and takes the rest", async () => {
    picked = [path.join(media, "notes.txt"), path.join(media, "set 1.mp4")];
    const answer = (await choose()).json() as FilesPicked;
    expect(answer.added).toHaveLength(1);
    expect(answer.refused).toEqual([{ file: "notes.txt", why: expect.stringContaining("isn't a recording") }]);
  });

  it("says so where no window can open", async () => {
    picked = null;
    expect((await choose()).json()).toEqual({ window: false, added: [], refused: [] });
  });

  it("refuses a request from another machine, opening no window", async () => {
    expect((await choose({ remoteAddress: "192.168.1.20" })).statusCode).toBe(403);
    // Passed on by a proxy on this machine for another one.
    expect((await choose({ headers: { "x-forwarded-for": "192.168.1.20" } })).statusCode).toBe(403);
    expect((await choose({ headers: { host: "studio.example:80" } })).statusCode).toBe(403);
    expect(opened).toBe(0);
    expect(await held()).toEqual([]);
  });
});

describe("the window's answer", () => {
  const answering = (error: Error | null, stdout: string, stderr = "") => (_file: string, _args: string[], done: (e: Error | null, o: string, s: string) => void) => done(error, stdout, stderr);

  it("is the picked paths, one a line, on a Mac and on Windows", async () => {
    expect(await openFileWindow("darwin", answering(null, "/a/set 1.mp4\n/a/set 2.mp4\n\n"))).toEqual(["/a/set 1.mp4", "/a/set 2.mp4"]);
    expect(await openFileWindow("win32", answering(null, "C:\\v\\set 1.mp4\r\nC:\\v\\b.mov\r\n"))).toEqual(["C:\\v\\set 1.mp4", "C:\\v\\b.mov"]);
  });

  it("is none when the owner closes it, and null where it can't open", async () => {
    expect(await openFileWindow("darwin", answering(new Error("x"), "", "execution error: User canceled. (-128)"))).toEqual([]);
    expect(await openFileWindow("darwin", answering(new Error("x"), "", "execution error: No user interaction allowed. (-1713)"))).toBeNull();
    expect(await openFileWindow("linux", answering(null, "/a"))).toBeNull();
  });

  // The real script, compiled by macOS itself and not run: no window opens.
  it.runIf(process.platform === "darwin")("asks with a script macOS compiles", async () => {
    let script = "";
    await openFileWindow("darwin", (_file, args, done) => ((script = args[1]!), done(null, "", "")));
    expect(() => execFileSync("osacompile", ["-o", path.join(media, "window.scpt"), "-e", script])).not.toThrow();
  });
});
