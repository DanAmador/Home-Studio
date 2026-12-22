import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { ProjectSummary, ProjectsAnswer } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/** What a project picked (ADR 0010, projects-hold-the-work 481): single recordings and shots, kept in the store's `projects.json`. Needs ffmpeg on PATH. */

let engine: Engine;
let store: string;
let media: string;
let shots: string;

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=1", "-pix_fmt", "yuv420p", path.join(media, "take.mp4")]);
});

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  shots = made.shots;
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", name: "Test Lab", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, transcriber: async () => ({ model: "m", words: [] }) });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: unknown) => engine.app.inject({ method, url, ...(body === undefined ? {} : { payload: body as object }) });
const projects = async () => ((await call("GET", "/api/projects-list")).json() as ProjectsAnswer).projects;
const project = async (name: string) => (await projects()).find((p) => p.name === name);
const drop = async (folder: string, name: string) => {
  const r = await engine.app.inject({ method: "POST", url: `/api/library/recordings?folder=${folder}&name=${name}`, payload: await readFile(path.join(media, "take.mp4")), headers: { "content-type": "application/octet-stream" } });
  expect(r.statusCode, r.body).toBe(201);
};
const pick = (name: string, body: unknown) => call("PUT", `/api/projects/${encodeURIComponent(name)}/picks`, body);
const rec = (recording: string) => ({ kind: "recording", recording });

describe("a project's picks", () => {
  it("New project makes an empty one that shows with no compositions; its name is refused twice", async () => {
    const made = await call("POST", "/api/projects", { name: "pick-test" });
    expect(made.statusCode, made.body).toBe(201);
    expect(await project("pick-test")).toMatchObject({ compositions: [], folders: [], picks: [] });
    expect((await call("POST", "/api/projects", { name: "pick-test" })).statusCode).toBe(409);
    const file = JSON.parse(await readFile(path.join(store, "projects.json"), "utf8")) as { projects: Record<string, { madeBy: { by: string } }> };
    expect(file.projects["pick-test"]!.madeBy.by).toBe("person");
  });

  it("adds a recording and a shot, lists them with who picked them, and takes them out", async () => {
    await drop("inbox", "take.mp4");
    await call("POST", "/api/projects", { name: "pick-test" });
    const added = await pick("pick-test", { add: [rec("inbox/take.mp4"), { kind: "shot", producer: "t", shot: "alpha" }, rec("inbox/take.mp4")] });
    expect(added.statusCode, added.body).toBe(200);
    const p = added.json() as ProjectSummary;
    expect(p.picks).toMatchObject([
      { kind: "recording", recording: "inbox/take.mp4", madeBy: { by: "person" } },
      { kind: "shot", producer: "t", shot: "alpha", madeBy: { by: "person" } },
    ]);
    expect(p.picks.some((x) => x.missing)).toBe(false);
    expect((await project("pick-test"))!.picks).toHaveLength(2);
    const removed = await pick("pick-test", { remove: [rec("inbox/take.mp4"), rec("inbox/never.mp4")] });
    expect((removed.json() as ProjectSummary).picks).toMatchObject([{ kind: "shot", shot: "alpha" }]);
    expect(((await pick("pick-test", { remove: [{ kind: "shot", producer: "t", shot: "alpha" }] })).json() as ProjectSummary).picks).toEqual([]);
  });

  it("refuses a recording or shot that isn't there, a malformed pick, and a project nobody has", async () => {
    await call("POST", "/api/projects", { name: "pick-test" });
    expect((await pick("pick-test", { add: [rec("inbox/nope.mp4")] })).statusCode).toBe(404);
    expect((await pick("pick-test", { add: [{ kind: "shot", producer: "t", shot: "nope" }] })).statusCode).toBe(404);
    expect((await pick("pick-test", { add: [{ kind: "shot", producer: "x", shot: "alpha" }] })).statusCode).toBe(404);
    expect((await pick("pick-test", { add: [{ kind: "recording", recording: "inbox/a.mp4", shot: "x" }] })).statusCode).toBe(400);
    expect((await pick("nobody", { remove: [rec("inbox/take.mp4")] })).statusCode).toBe(404);
  });

  it("a pick inside the project's own folder writes nothing", async () => {
    await drop("gig", "take.mp4");
    const answer = await pick("gig", { add: [rec("gig/take.mp4")] });
    expect(answer.statusCode, answer.body).toBe(200);
    expect((answer.json() as ProjectSummary).picks).toEqual([]);
    expect(existsSync(path.join(store, "projects.json"))).toBe(false);
    // A folder set in another project holds its recordings there: picking one for the folder's name is a real pick.
    await call("PUT", "/api/library/folders/gig/project", { project: "Tutorials" });
    expect(((await pick("Tutorials", { add: [rec("gig/take.mp4")] })).json() as ProjectSummary).picks).toEqual([]);
    expect(((await pick("gig", { add: [rec("gig/take.mp4")] })).json() as ProjectSummary).picks).toMatchObject([{ recording: "gig/take.mp4" }]);
  });

  it("a moved recording keeps its pick under the new name, and a deleted one loses it in every project", async () => {
    await drop("inbox", "take.mp4");
    await drop("inbox", "other.mp4");
    for (const name of ["one", "two"]) {
      await call("POST", "/api/projects", { name });
      await pick(name, { add: [rec("inbox/take.mp4"), rec("inbox/other.mp4")] });
    }
    const moved = await call("PATCH", "/api/library/recordings/inbox/take.mp4", { folder: "gig", name: "renamed.mp4" });
    expect(moved.statusCode, moved.body).toBe(200);
    for (const name of ["one", "two"]) expect((await project(name))!.picks.map((p) => (p.kind === "recording" ? p.recording : ""))).toEqual(["gig/renamed.mp4", "inbox/other.mp4"]);
    expect((await call("DELETE", "/api/library/recordings/inbox/other.mp4")).statusCode).toBe(204);
    for (const name of ["one", "two"]) expect((await project(name))!.picks.map((p) => (p.kind === "recording" ? p.recording : ""))).toEqual(["gig/renamed.mp4"]);
  });

  it("a picked shot whose folder has gone stays picked and is answered missing", async () => {
    await call("POST", "/api/projects", { name: "pick-test" });
    await pick("pick-test", { add: [{ kind: "shot", producer: "t", shot: "alpha" }] });
    await rm(path.join(shots, "alpha"), { recursive: true });
    expect((await project("pick-test"))!.picks).toMatchObject([{ shot: "alpha", missing: true }]);
  });

  it("`new_project` and `pick_for_project` write on the compose session only", async () => {
    const injectFetch: FetchLike = async (url, init) => {
      const res = await engine.app.inject({ method: (init?.method ?? "GET") as "GET" | "POST", url: new URL(url).pathname, headers: Object.fromEntries(new Headers(init?.headers).entries()), payload: init?.body as string | undefined });
      const headers = new Headers();
      for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, String(value));
      return new Response(res.statusCode === 204 ? null : res.rawPayload, { status: res.statusCode, headers });
    };
    async function tool(write: boolean, name: string, args: Record<string, unknown>) {
      const c = new Client({ name: "test", version: "0" });
      await c.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:80/mcp${write ? "/compose" : ""}`), { fetch: injectFetch }));
      try {
        const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
        return { isError: r.isError, text: r.content[0]!.text };
      } finally {
        await c.close();
      }
    }
    await drop("inbox", "take.mp4");
    expect((await tool(false, "new_project", { name: "by-claude" })).isError).toBe(true);
    const made = await tool(true, "new_project", { name: "by-claude" });
    expect(made.isError ?? false, made.text).toBe(false);
    const picked = await tool(true, "pick_for_project", { name: "by-claude", add: [rec("inbox/take.mp4")] });
    expect(picked.isError ?? false, picked.text).toBe(false);
    expect(JSON.parse(picked.text)).toMatchObject({ name: "by-claude", picks: [{ recording: "inbox/take.mp4", madeBy: { by: "claude", tool: "pick_for_project" } }] });
  });
});
