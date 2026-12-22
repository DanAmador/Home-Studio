import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CompositionSummary, FolderBinding, LibraryListing, ProjectsAnswer } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Projects (gig-stress-test 347): a composition is in its own `meta:project`, else its footage's library folder's project (the
 * folder's `project`, else its name), else its first producer's name, else Loose; Move to project is one change Undo takes back;
 * a folder's project sits beside its prep binding; `GET /api/projects-list` and the tools list them. Needs ffmpeg on PATH.
 */

let engine: Engine;
let store: string;
let media: string;

beforeAll(async () => {
  media = path.join(path.dirname(await makeStore()), "media");
  await mkdir(media, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=1", "-pix_fmt", "yuv420p", path.join(media, "take.mp4")]);
});

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", name: "Test Lab", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, transcriber: async () => ({ model: "m", words: [] }) });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST" | "PUT" | "PATCH", url: string, body?: unknown) => engine.app.inject({ method, url, ...(body === undefined ? {} : { payload: body as object }) });
const summaries = async () => new Map(((await call("GET", "/api/compositions")).json() as CompositionSummary[]).map((c) => [c.name, c]));
const where = async (name: string) => {
  const c = (await summaries()).get(name)!;
  return { project: c.project, from: c.projectFrom };
};
const projects = async () => ((await call("GET", "/api/projects-list")).json() as ProjectsAnswer).projects;

/** A recording in `gig/`; `set` plays it, `night` holds `set`, `shots` is of the producer's shots, `empty` of nothing. */
async function world(): Promise<void> {
  const dropped = await engine.app.inject({ method: "POST", url: "/api/library/recordings?folder=gig&name=take.mp4", payload: await readFile(path.join(media, "take.mp4")), headers: { "content-type": "application/octet-stream" } });
  expect(dropped.statusCode, dropped.body).toBe(201);
  for (const name of ["set", "night", "empty"]) expect((await call("POST", "/api/compositions", { name, shots: [], width: 320, height: 180 })).statusCode).toBe(201);
  expect((await call("POST", "/api/compositions", { name: "shots", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);
  expect((await call("POST", "/api/compositions/set/recordings", { recording: "gig/take.mp4" })).statusCode).toBe(201);
  const nested = await call("POST", "/api/compositions/night/compositions", { composition: "set" });
  expect(nested.statusCode, nested.body).toBeLessThan(300);
}

describe("a composition's project", () => {
  it("is its footage's library folder, at any depth, else its producer's name, else Loose", async () => {
    await world();
    expect(await where("set")).toEqual({ project: "gig", from: "folder" });
    expect(await where("night")).toEqual({ project: "gig", from: "folder" });
    expect(await where("shots")).toEqual({ project: "Test Lab", from: "producer" });
    expect(await where("empty")).toEqual({ project: null, from: undefined });
  });

  it("is an authored scene's library folder when its own file plays a recording", async () => {
    await world();
    await mkdir(path.join(store, "compositions", "empty", "compositions"), { recursive: true });
    const record = JSON.parse(await readFile(path.join(store, "compositions", "empty", "composition.json"), "utf8"));
    record.shots = [{ slot: "hosts", producer: "", shot: "hosts", recipe: null, seconds: 1, fps: 30, width: 320, height: 180, filmedAt: null, marksHash: "", authored: true }];
    await writeFile(path.join(store, "compositions", "empty", "composition.json"), JSON.stringify(record));
    await writeFile(path.join(store, "compositions", "empty", "compositions", "hosts.html"), '<template><video src="refs/library/gig/take.mp4"></video></template>');
    expect(await where("empty")).toEqual({ project: "gig", from: "folder" });
  });

  it("follows the folder's project once it is set, and keeps the folder's prep binding beside it", async () => {
    await world();
    expect((await call("PUT", "/api/library/folders/gig/prep-binding", { prep: "default" })).statusCode).toBe(200);
    const set = await call("PUT", "/api/library/folders/gig/project", { project: "  Night one " });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toMatchObject({ folder: "gig", prep: "default", bound: true, project: "Night one" } satisfies FolderBinding);
    expect(await where("set")).toEqual({ project: "Night one", from: "folder" });
    expect(await where("night")).toEqual({ project: "Night one", from: "folder" });
    expect(((await call("GET", "/api/library")).json() as LibraryListing).folders).toMatchObject([{ name: "gig", project: "Night one" }]);
    // Binding a prep again keeps the project; taking the prep off keeps it too.
    expect((await call("PUT", "/api/library/folders/gig/prep-binding", { prep: null })).json()).toMatchObject({ bound: false, project: "Night one" });
    // Taken off: the folder's name is its project again.
    expect((await call("PUT", "/api/library/folders/gig/project", { project: null })).json()).toMatchObject({ project: null });
    expect(await where("set")).toEqual({ project: "gig", from: "folder" });
    expect((await call("PUT", "/api/library/folders/not%20one/project", { project: "x" })).statusCode).toBe(400);
  });
});

describe("Move to project", () => {
  it("writes meta:project as one change Undo takes back, keeping the other meta, and answers what put it there", async () => {
    await world();
    expect((await call("PATCH", "/api/compositions/empty", { meta: { producer: "t", note: "keep" } })).statusCode).toBe(200);
    const moved = await call("PUT", "/api/compositions/empty/project", { project: "Tutorials" });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json()).toMatchObject({ name: "empty", project: "Tutorials", projectFrom: "meta" });
    const html = await readFile(path.join(store, "compositions", "empty", "index.html"), "utf8");
    expect(html).toContain('<meta name="meta:project" content="Tutorials">');
    expect(html).toContain('<meta name="meta:note" content="keep">');
    // The same again is no change.
    const log = async () => ((await call("GET", "/api/compositions/empty/undo")).json() as { next: string | null }).next;
    expect(await log()).toMatch(/its meta$/);
    await call("PUT", "/api/compositions/empty/project", { project: "Tutorials" });
    expect((await call("POST", "/api/compositions/empty/undo", {})).statusCode).toBe(200);
    expect(await where("empty")).toEqual({ project: "Test Lab", from: "producer" });
    expect(await readFile(path.join(store, "compositions", "empty", "index.html"), "utf8")).toContain('<meta name="meta:note" content="keep">');
  });

  it("takes its own project off with null, so it follows its footage again; refuses a name past 100 characters and a composition that isn't", async () => {
    await world();
    await call("PUT", "/api/compositions/set/project", { project: "Elsewhere" });
    expect(await where("set")).toEqual({ project: "Elsewhere", from: "meta" });
    // What holds it follows its own footage's folder, not the project set on what it holds.
    expect(await where("night")).toEqual({ project: "gig", from: "folder" });
    expect((await call("PUT", "/api/compositions/set/project", { project: "" })).json()).toMatchObject({ project: "gig", projectFrom: "folder" });
    expect((await call("PUT", "/api/compositions/set/project", { project: "x".repeat(101) })).statusCode).toBe(400);
    expect((await call("PUT", "/api/compositions/nope/project", { project: "x" })).statusCode).toBe(404);
  });
});

describe("the projects listing", () => {
  it("lists each project with its compositions, cuts, folders, producers and what put them there, Loose last", async () => {
    await world();
    await mkdir(path.join(store, "library", "spare"), { recursive: true });
    const list = await projects();
    expect(list.map((p) => p.name)).toEqual(expect.arrayContaining(["gig", "Test Lab", "spare", null]));
    expect(list.at(-1)).toMatchObject({ name: null, compositions: ["empty"], folders: [], from: [] });
    expect(list.find((p) => p.name === "gig")).toMatchObject({ compositions: expect.arrayContaining(["set", "night"]), cuts: 0, folders: [{ name: "gig", recordings: 1 }], producers: [], from: ["folder"], lastRender: null });
    expect(list.find((p) => p.name === "Test Lab")).toMatchObject({ compositions: ["shots"], producers: ["t"], from: ["producer"] });
    // A folder with nothing made of it yet is a project of its own.
    expect(list.find((p) => p.name === "spare")).toMatchObject({ compositions: [], folders: [{ name: "spare", recordings: 0 }] });
  });
});

describe("the project tools", () => {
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

  it("`projects` reads on a read-only session; `move_to_project` and `set_folder_project` write on the compose session only", async () => {
    await world();
    const read = await tool(false, "projects", {});
    expect(read.isError ?? false, read.text).toBe(false);
    expect((JSON.parse(read.text) as ProjectsAnswer).projects.map((p) => p.name)).toContain("gig");
    expect((await tool(false, "move_to_project", { name: "empty", project: "Tutorials" })).isError).toBe(true);
    const moved = await tool(true, "move_to_project", { name: "empty", project: "Tutorials" });
    expect(moved.isError ?? false, moved.text).toBe(false);
    expect(JSON.parse(moved.text)).toMatchObject({ name: "empty", project: "Tutorials", projectFrom: "meta" });
    const folder = await tool(true, "set_folder_project", { folder: "gig", project: "Tutorials" });
    expect(folder.isError ?? false, folder.text).toBe(false);
    expect(await where("set")).toEqual({ project: "Tutorials", from: "folder" });
    expect((await projects()).find((p) => p.name === "Tutorials")).toMatchObject({ compositions: expect.arrayContaining(["empty", "set", "night"]), folders: [{ name: "gig", recordings: 1 }], from: ["folder", "meta"] });
  });
});

describe("a stored project and a composition's role (ticket 578)", () => {
  it("lists an old folder project with a title, and stores it as a file only once it is edited", async () => {
    await world();
    const before = (await projects()).find((p) => p.name === "gig")!;
    expect(before).toMatchObject({ id: "gig", title: "Gig", createdAt: null });
    expect(await readFile(path.join(store, "projects.json"), "utf8").catch(() => null)).toBeNull();
    expect((await call("PATCH", "/api/projects/gig", {})).statusCode).toBe(200);
    expect(await readFile(path.join(store, "projects.json"), "utf8").catch(() => null)).toContain("gig");
  });

  it("renames by title only and sets the preset, the name and every other field kept", async () => {
    await world();
    await call("PATCH", "/api/projects/gig", { title: "Friday gig", preset: "standup-set", workflow: { id: "comedian", preset: "standup-set" } });
    const file = JSON.parse(await readFile(path.join(store, "projects.json"), "utf8")) as { projects: Record<string, { title?: string; preset?: string; picks: unknown[] }> };
    expect(file.projects.gig).toMatchObject({ title: "Friday gig", preset: "standup-set", picks: [] });
    const after = (await projects()).find((p) => p.name === "gig")!;
    expect(after).toMatchObject({ name: "gig", id: "gig", title: "Friday gig", preset: "standup-set", workflow: { id: "comedian", preset: "standup-set" }, compositions: expect.arrayContaining(["set", "night"]), folders: [{ name: "gig", recordings: 1 }], from: ["folder"] });
    expect(after.createdAt).toEqual(expect.any(String));
    const off = await call("PATCH", "/api/projects/gig", { preset: null, workflow: null });
    expect(off.json()).not.toHaveProperty("preset");
    expect((await call("PATCH", "/api/projects/nowhere", { title: "x" })).statusCode).toBe(404);
    expect((await call("PATCH", "/api/projects/gig", { title: "" })).statusCode).toBe(400);
  });

  it("reports a show with cuts.json, a detached cut and an authored film, for compositions that stored no role", async () => {
    await world();
    await writeFile(path.join(store, "compositions", "set", "cuts.json"), JSON.stringify({ version: 2, ranges: [] }));
    const source = JSON.stringify({ source: "set", kind: "composition", from: 0, to: 5 });
    expect((await call("POST", "/api/compositions", { name: "detached", shots: [], width: 320, height: 180, meta: { source } })).statusCode).toBe(201);
    expect((await call("POST", "/api/compositions", { name: "authored", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);
    const roles = Object.fromEntries([...(await summaries())].map(([n, c]) => [n, c.role]));
    expect(roles).toMatchObject({ set: "show", detached: "copy", authored: "film", empty: "film" });
    // A role said when it is made is kept.
    expect((await call("POST", "/api/compositions", { name: "said", shots: [], width: 320, height: 180, role: "show" })).statusCode).toBe(201);
    expect((await summaries()).get("said")!.role).toBe("show");
  });
  it("keeps the kind chosen at New project, guesses one for an old project, and lets it be changed", async () => {
    await world();
    expect((await call("POST", "/api/projects", { name: "made", kind: "trailer" })).json()).toMatchObject({ kind: "trailer" });
    expect((await call("POST", "/api/projects", { name: "bad", kind: "nope" })).statusCode).toBe(400);
    expect((await projects()).find((p) => p.name === "made")).not.toHaveProperty("kindGuessed");
    // A pick written later keeps the kind.
    await call("PUT", "/api/projects/made/picks", { add: [{ kind: "recording", recording: "gig/take.mp4" }] });
    expect((await projects()).find((p) => p.name === "made")!.kind).toBe("trailer");
    // `shots` is a producer's project with no cuts, and an old entry with no kind reads as a guess.
    const shots = (await projects()).find((p) => p.name === "Test Lab")!;
    expect(shots).toMatchObject({ kind: "tutorial", kindGuessed: true });
    const changed = (await call("PATCH", "/api/projects/Test%20Lab", { kind: "show" })).json() as { kind: string; kindGuessed?: boolean };
    expect(changed.kind).toBe("show");
    expect(changed.kindGuessed).toBeUndefined();
    expect((await projects()).find((p) => p.name === null)).not.toHaveProperty("kind");
  });
});
