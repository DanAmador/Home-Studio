import { execFileSync } from "node:child_process";
import { appendFile, mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionSummary, ExportsView, LibraryListing, ProjectsAnswer, ProjectSummary } from "@homestudio/contract/api";

/**
 * The lists' memory (one-look-fast 781): Projects, Compositions, Exports and Library open no file that hasn't changed since
 * they last read it, share the reads of equal requests, and show a file edited by hand at the next ask. The compositions, the
 * recording and its sidecars are the engine's own, made through its routes. Needs ffmpeg on PATH.
 */

/** Every file opened, by the promises API or the plain one. */
const { opened } = vi.hoisted(() => ({ opened: [] as string[] }));
vi.mock("node:fs/promises", async (real) => {
  const fs = await real<typeof import("node:fs/promises")>();
  const noted = <T extends (...args: never[]) => unknown>(fn: T) => ((...args: Parameters<T>) => (opened.push(String(args[0])), fn(...args))) as unknown as T;
  const over = { readFile: noted(fs.readFile), open: noted(fs.open) };
  return { ...fs, ...over, default: { ...fs, ...over } };
});
vi.mock("node:fs", async (real) => {
  const fs = await real<typeof import("node:fs")>();
  const noted = <T extends (...args: never[]) => unknown>(fn: T) => ((...args: Parameters<T>) => (opened.push(String(args[0])), fn(...args))) as unknown as T;
  const over = { readFileSync: noted(fs.readFileSync), openSync: noted(fs.openSync), createReadStream: noted(fs.createReadStream) };
  return { ...fs, ...over, default: { ...fs, ...over } };
});

const { resolveConfig } = await import("../src/config");
const { createEngine } = await import("../src/server");
const { FakeProducer } = await import("./fake-producer");
const { makeProducer, makeStore } = await import("./fixtures");

const MADE = 100;
let engine: Awaited<ReturnType<typeof createEngine>>;
let store: string;
let shots: string;

const call = (method: "GET" | "POST" | "PUT" | "PATCH", url: string, body?: unknown) => engine.app.inject({ method, url, ...(body === undefined ? {} : { payload: body as object }) });
const get = async <T>(url: string): Promise<T> => {
  const answer = await call("GET", url);
  expect(answer.statusCode, answer.body).toBe(200);
  return answer.json() as T;
};
const projects = async () => (await get<ProjectsAnswer>("/api/projects-list")).projects;
const inStore = (part: string) => opened.filter((f) => f.startsWith(path.join(store, part) + path.sep));
const render = async (id: string, over: object = {}) => {
  const folder = path.join(store, "renders", "c000", "16x9", id);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "render.json"), JSON.stringify({ id, composition: "c000", format: "16x9", file: "video.mp4", startedAt: "2026-12-20T10:00:00.000Z", shots: [{ slot: "alpha", producer: "t", shot: "alpha" }], ...over }));
};

beforeAll(async () => {
  const made = await makeProducer();
  shots = made.shots;
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", name: "Test Lab", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, transcriber: async () => ({ model: "m", words: [] }) });
  // Ten filmed ones, the rest with nothing in them.
  for (let i = 0; i < MADE; i++) {
    const answer = await call("POST", "/api/compositions", { name: `c${String(i).padStart(3, "0")}`, ...(i < 10 ? { shots: [{ producer: "t", shot: "alpha" }] } : { shots: [], width: 320, height: 180 }) });
    expect(answer.statusCode, answer.body).toBe(201);
  }
  const media = path.join(path.dirname(store), "take.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=1", "-pix_fmt", "yuv420p", media]);
  const dropped = await engine.app.inject({ method: "POST", url: "/api/library/recordings?folder=gig&name=take.mp4", payload: await readFile(media), headers: { "content-type": "application/octet-stream" } });
  expect(dropped.statusCode, dropped.body).toBe(201);
  await render("one");
  // What the recording's arrival set going (its film script, its prep) has ended once two lists in a row open nothing of it.
  await vi.waitFor(
    async () => {
      await get("/api/library");
      opened.length = 0;
      await get("/api/library");
      expect(inStore("library")).toEqual([]);
    },
    { timeout: 20_000, interval: 200 },
  );
}, 120_000);

afterAll(async () => {
  await engine.close();
});

beforeEach(async () => {
  for (const url of ["/api/projects-list", "/api/exports", "/api/library"]) await get(url);
  opened.length = 0;
});

describe("the lists' memory", () => {
  it("lists 100 compositions a second time without opening a file of them", async () => {
    const before = await projects();
    expect(before.flatMap((p) => p.compositions)).toHaveLength(MADE);
    expect(opened.filter((f) => f.startsWith(path.join(store, "compositions")))).toEqual([]);
    // The others say the same: a composition's list, the renders, the recordings.
    expect(await get<CompositionSummary[]>("/api/compositions")).toHaveLength(MADE);
    expect((await get<ExportsView>("/api/exports")).exports).toHaveLength(1);
    expect((await get<LibraryListing>("/api/library")).folders[0]!.recordings).toHaveLength(1);
    for (const part of ["compositions", "renders", "library"]) expect(inStore(part)).toEqual([]);
    // And with no file changed, the same answer.
    expect(await projects()).toEqual(before);
  });

  it("shows a composition's file edited by hand, reading that one alone", async () => {
    const index = path.join(store, "compositions", "c050", "index.html");
    await writeFile(index, (await readFile(index, "utf8")).replace(/<title>[^<]*<\/title>/, "<title>Changed by hand</title>").replace("</head>", '<meta name="meta:project" content="by-hand"></head>'));
    opened.length = 0;
    const listed = await projects();
    expect(listed.find((p) => p.compositions.includes("c050"))!.name).toBe("by-hand");
    expect(new Set(inStore("compositions").map((f) => path.relative(path.join(store, "compositions"), f).split(path.sep)[0]))).toEqual(new Set(["c050"]));
    expect((await get<CompositionSummary[]>("/api/compositions")).find((c) => c.name === "c050")!.title).toBe("Changed by hand");
  });

  it("shows an edit of the same length with its time put back", async () => {
    const index = path.join(store, "compositions", "c051", "index.html");
    const { atime, mtime } = await stat(index);
    const html = await readFile(index, "utf8");
    const title = /<title>([^<]*)<\/title>/.exec(html)![1]!;
    await writeFile(index, html.replace(`<title>${title}<`, `<title>${"z".repeat(title.length)}<`));
    await utimes(index, atime, mtime);
    expect((await get<CompositionSummary[]>("/api/compositions")).find((c) => c.name === "c051")!.title).toBe("z".repeat(title.length));
  });

  it("reads each file once for two equal requests at once", async () => {
    // Every composition's record changed, so both requests find all of them to read.
    for (let i = 0; i < MADE; i++) await appendFile(path.join(store, "compositions", `c${String(i).padStart(3, "0")}`, "composition.json"), "\n");
    opened.length = 0;
    const [one, two] = await Promise.all([projects(), projects()]);
    expect(two).toEqual(one);
    const read = inStore("compositions");
    expect(read.filter((f) => f.endsWith(`${path.sep}composition.json`))).toHaveLength(MADE);
    expect(read).toHaveLength(new Set(read).size);
  });

  it("answers a write with what was written, though a list was being read when it came", async () => {
    await appendFile(path.join(store, "compositions", "c052", "composition.json"), "\n");
    const early = projects();
    const moved = await call("PUT", "/api/compositions/c052/project", { project: "moved" });
    expect((moved.json() as CompositionSummary).project).toBe("moved");
    expect((await projects()).find((p) => p.name === "moved")!.compositions).toEqual(["c052"]);
    await early;
  });

  it("lists the same takes as the whole composition has, and one whose clip went as missing", async () => {
    const takes = async () => (await projects()).flatMap((p: ProjectSummary) => p.takes ?? []).filter((t) => t?.composition === "c000");
    const whole = (await get<{ shotsInOrder: { slot: string; producer: string; shot: string }[]; footage: { shot: string; present: boolean }[] }>("/api/compositions/c000"));
    expect(await takes()).toEqual(whole.shotsInOrder.map((s) => ({ composition: "c000", slot: s.slot, shot: `${s.producer}/${s.shot}`, present: whole.footage.find((f) => f.shot === s.slot)!.present })));
    expect((await takes())[0]!.present).toBe(true);
    // The clip is the producer's: no file of the composition says it went.
    const clip = path.join(shots, "alpha", "clip.mp4");
    const kept = await readFile(clip);
    await rm(clip);
    expect((await takes())[0]!.present).toBe(false);
    await writeFile(clip, kept);
    expect((await takes())[0]!.present).toBe(true);
  });

  it("shows a render that landed, one edited by hand and one taken away", async () => {
    const ids = async () => (await get<ExportsView>("/api/exports")).exports.map((e) => [e.render, e.startedAt]);
    await render("two", { startedAt: "2026-12-21T10:00:00.000Z" });
    expect(await ids()).toEqual([["two", "2026-12-21T10:00:00.000Z"], ["one", "2026-12-20T10:00:00.000Z"]]);
    await render("two", { startedAt: "2026-12-22T10:00:00.000Z" });
    expect((await ids())[0]).toEqual(["two", "2026-12-22T10:00:00.000Z"]);
    await rm(path.join(store, "renders", "c000", "16x9", "two"), { recursive: true });
    expect(await ids()).toHaveLength(1);
  });

  it("shows a recording's sidecar and its folder's project changed by hand", async () => {
    const meta = path.join(store, "library", "gig", ".meta");
    const info = JSON.parse(await readFile(path.join(meta, "take.mp4.info.json"), "utf8")) as object;
    await writeFile(path.join(meta, "take.mp4.info.json"), JSON.stringify({ ...info, seconds: 7 }));
    await writeFile(path.join(meta, "folder.json"), JSON.stringify({ project: "tour" }));
    const folder = (await get<LibraryListing>("/api/library")).folders[0]!;
    expect([folder.project, folder.recordings[0]!.seconds]).toEqual(["tour", 7]);
  });
});
