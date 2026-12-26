import { execFileSync } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, CompositionSummary, ProjectsAnswer } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * An edit made in a project stays in it, whatever goes on its timeline first (editor-release 855): the project is said when it is
 * made and kept as its own, before any footage could say another. Needs ffmpeg on PATH.
 */

let engine: Engine;
let take: Buffer;

beforeAll(async () => {
  const media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=1", "-pix_fmt", "yuv420p", path.join(media, "take.mp4")]);
  take = await readFile(path.join(media, "take.mp4"));
});

beforeEach(async () => {
  const made = await makeProducer();
  const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", name: "Test Lab", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, transcriber: async () => ({ model: "m", words: [] }) });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST", url: string, body?: unknown) => engine.app.inject({ method, url, ...(body === undefined ? {} : { payload: body as object }) });
const upload = async (folder: string, name: string) => {
  const res = await engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=${folder}&name=${name}`, payload: take, headers: { "content-type": "application/octet-stream" } });
  expect(res.statusCode, res.body).toBe(201);
};
const make = (more: object) => call("POST", "/api/compositions", { name: "edit", title: "Holiday", shots: [], width: 320, height: 180, ...more });
const listed = async () => {
  const c = ((await call("GET", "/api/compositions")).json() as CompositionSummary[]).find((x) => x.name === "edit")!;
  return { project: c.project, from: c.projectFrom };
};
const project = async (name: string) => ((await call("GET", "/api/projects-list")).json() as ProjectsAnswer).projects.find((p) => p.name === name);

describe("an edit made in a project", () => {
  it("is still in it when its first clip is from another folder", async () => {
    await upload("elsewhere", "take.mp4");
    expect((await call("POST", "/api/projects", { name: "Holiday" })).statusCode).toBeLessThan(300);
    const made = await make({ project: " Holiday " });
    expect(made.statusCode, made.body).toBe(201);
    expect(await listed()).toEqual({ project: "Holiday", from: "meta" });

    const added = await call("POST", "/api/compositions/edit/recordings", { recording: "elsewhere/take.mp4" });
    expect(added.statusCode, added.body).toBe(201);
    expect(await listed()).toEqual({ project: "Holiday", from: "meta" });
    const detail = (await call("GET", "/api/compositions/edit")).json() as CompositionDetail;
    expect(detail.project).toBe("Holiday");
    expect(detail.shots).toBe(1);
    expect((await project("Holiday"))?.compositions).toContain("edit");
  });

  it("is in its footage's folder's project when none is said, as before", async () => {
    await upload("elsewhere", "take.mp4");
    expect((await make({})).statusCode).toBe(201);
    expect((await call("POST", "/api/compositions/edit/recordings", { recording: "elsewhere/take.mp4" })).statusCode).toBe(201);
    expect(await listed()).toEqual({ project: "elsewhere", from: "folder" });
  });

  it("keeps a producer's own project the producer's", async () => {
    expect((await make({ project: "Test Lab", producer: "t" })).statusCode).toBe(201);
    expect(await listed()).toEqual({ project: "Test Lab", from: "meta" });
    expect((await project("Test Lab"))?.producers).toEqual(["t"]);
  });

  it("refuses a project's name over 100 characters, and makes nothing", async () => {
    const res = await make({ project: "x".repeat(101) });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain("at most 100 characters");
    expect((await call("GET", "/api/compositions")).json()).toEqual([]);
  });
});
