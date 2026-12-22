import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { FastifyPluginAsync } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogResponse, CheckRequest, CheckResponse, DescribeResponse, FilmOutcome, FilmProgress, FilmRequest, Producer } from "@homestudio/contract";
import type { FilmJob, JobsView, Worker } from "@homestudio/contract/api";
import { ConfigError, resolveConfig, type Config, type ResolvedProducer } from "../src/config";
import { ContractViolation, ProducerUnavailable } from "../src/errors";
import { StoreBusy } from "../src/queue-files";
import { createEngine, type Engine } from "../src/server";
import { makeGroupedProducer, makeProducer, makeStore, manifest, mark, offlineProducer, UNITY } from "./fixtures";

/** Fastify's `inject` sends `host: localhost:80`, so the engines under test are configured on port 80 to be reached by name. */
const INJECT_PORT = 80;

/** A stand-in for a shell's own route. */
const ping: FastifyPluginAsync = async (app) => {
  app.get("/api/shell/ping", async () => ({ pong: true }));
};

let engine: Engine;
let storeRoot: string;
let shotsRoot: string;
const get = (url: string, headers: Record<string, string> = {}) => engine.app.inject({ method: "GET", url, headers });

beforeAll(async () => {
  const { project, shots } = await makeProducer();
  shotsRoot = shots;
  storeRoot = await makeStore();
  const config = resolveConfig({ port: INJECT_PORT, store: storeRoot, producers: [{ id: "t", name: "Test", adapter: "unity", path: project }] }, project, {
    HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg",
  });
  engine = await createEngine({ config, adapters: UNITY });
});

afterAll(() => engine.close());

describe("the API", () => {
  it("lists producers and says whether their shots folder is there", async () => {
    const res = await get("/api/producers");
    expect(res.json()).toEqual([
      expect.objectContaining({ id: "t", name: "Test", adapter: "unity", shotsDirExists: true, worker: "worker" }),
    ]);
  });

  it("names each producer's worker as its adapter does, and plainly \"worker\" when the adapter doesn't", async () => {
    const { project } = await makeProducer();
    const adapters = { unity: { create: offlineProducer, worker: "live Editor" }, web: { create: offlineProducer, worker: "browser" }, bare: { create: offlineProducer } };
    const producers = [
      { id: "u", adapter: "unity", path: project },
      { id: "w", adapter: "web", path: project },
      { id: "b", adapter: "bare", path: project },
    ];
    const named = await createEngine({ adapters, config: resolveConfig({ port: INJECT_PORT, store: await makeStore(), producers }, project) });
    try {
      const listed = (await named.app.inject({ url: "/api/producers" })).json();
      expect(listed.map((p: { id: string; worker: string }) => [p.id, p.worker])).toEqual([
        ["u", "live Editor"],
        ["w", "browser"],
        ["b", "worker"],
      ]);
    } finally {
      await named.close();
    }
  });

  it("lists shots and one shot's detail", async () => {
    const list = (await get("/api/shots?producer=t")).json();
    expect(list.shots).toHaveLength(8);
    const detail = (await get("/api/shot?producer=t&id=exp%2Fb")).json();
    expect(detail.shot.values).toEqual({ height: 2 });
    expect(detail.columns.length).toBeGreaterThan(0);
  });

  it("says offline when the project has no Editor open", async () => {
    expect((await get("/api/status?producer=t")).json()).toMatchObject({ state: "offline", ready: false });
  });

  it("answers an unknown producer, shot or file with 404, and a missing parameter with 400", async () => {
    expect((await get("/api/shots?producer=nope")).statusCode).toBe(404);
    expect((await get("/api/shot?producer=t&id=nope")).statusCode).toBe(404);
    expect((await get("/api/shot/clip?producer=t&id=still-one")).statusCode).toBe(404);
    expect((await get("/api/shot/nonsense?producer=t&id=alpha")).statusCode).toBe(404);
    expect((await get("/api/shots")).statusCode).toBe(400);
  });

  it("never serves a path that leaves the shots folder, nor a symlink out of it", async () => {
    for (const id of ["..", "../..", "alpha/../../x", ".hidden", "evil"]) {
      const res = await get(`/api/shot/clip?producer=t&id=${encodeURIComponent(id)}`);
      expect(res.statusCode, id).toBe(404);
    }
  });
});

describe("review flags", () => {
  const put = (body: unknown) => engine.app.inject({ method: "PUT", url: "/api/review", payload: body as object });
  const flagOf = async (id: string) => ((await get("/api/shots?producer=t")).json().shots as { id: string; review: string }[]).find((s) => s.id === id)?.review;

  it("sets a shot's flag, shows it on the next read, and keeps it in the store", async () => {
    expect(await flagOf("exp/b")).toBe("new");
    const res = await put({ producer: "t", shot: "exp/b", flag: "kept" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ producer: "t", shot: "exp/b", flag: "kept" });

    expect(await flagOf("exp/b")).toBe("kept");
    expect((await get("/api/shot?producer=t&id=exp%2Fb")).json().shot.review).toBe("kept");
    expect(JSON.parse(await readFile(path.join(storeRoot, "producers", "t", "review.json"), "utf8"))).toEqual({ "exp/b": "kept" });

    expect((await put({ producer: "t", shot: "exp/b", flag: "new" })).statusCode).toBe(200);
    expect(await flagOf("exp/b")).toBe("new");
  });

  it("answers 404 for an unknown producer or something that isn't a shot, and 400 for a flag that isn't one", async () => {
    expect((await put({ producer: "nope", shot: "exp/b", flag: "kept" })).statusCode).toBe(404);
    for (const shot of ["nope", "empty", "exp", "../..", "exp/b/c"]) {
      const res = await put({ producer: "t", shot, flag: "kept" });
      expect(res.statusCode, shot).toBe(404);
      expect(res.json(), shot).toEqual({ error: "not_found", message: expect.stringContaining(shot) });
    }
    expect((await put({ producer: "t", shot: "exp/b", flag: "maybe" })).statusCode).toBe(400);
    for (const body of [{}, { producer: "t", shot: "exp/b" }, { producer: "t", flag: "kept" }, { shot: "exp/b", flag: "kept" }]) {
      expect((await put(body)).statusCode, JSON.stringify(body)).toBe(400);
    }
  });

  it("is a write: a GET at it is no review", async () => {
    expect((await get("/api/review?producer=t&shot=exp%2Fb&flag=dropped")).statusCode).toBe(404);
    expect(await flagOf("exp/b")).not.toBe("dropped");
  });
});

describe("marks", () => {
  const put = (body: unknown) => engine.app.inject({ method: "PUT", url: "/api/marks", payload: body as object });
  const marksOf = async (shot: string) => (await get(`/api/marks?producer=t&shot=${encodeURIComponent(shot)}`)).json();
  const pinned = mark({ id: "m2", kind: "note", pin: { type: "event", event: "hit:fat#2", before: 0, after: 4 }, text: "Cut here" });

  it("are none for a shot that has none, and replaced whole by a PUT that the next GET shows", async () => {
    expect(await marksOf("exp/a")).toEqual({ producer: "t", shot: "exp/a", case: { experiment: "exp", case: "a" }, marks: [] });

    const res = await put({ producer: "t", shot: "exp/a", marks: [mark(), pinned] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ producer: "t", shot: "exp/a", case: { experiment: "exp", case: "a" }, marks: [mark(), pinned] });
    expect((await marksOf("exp/a")).marks).toEqual([mark(), pinned]);
    // A mark pinned to an event keeps its event's id, and lives with the shot's case (ADR 0004); a frame pin stays with the shot.
    expect(JSON.parse(await readFile(path.join(storeRoot, "producers", "t", "case-marks", "exp", "a.json"), "utf8")).marks).toEqual([pinned]);
    expect(JSON.parse(await readFile(path.join(storeRoot, "producers", "t", "marks", "exp", "a.json"), "utf8")).marks).toEqual([mark()]);

    expect((await put({ producer: "t", shot: "exp/a", marks: [] })).statusCode).toBe(200);
    expect((await marksOf("exp/a")).marks).toEqual([]);
  });

  it("pinned to an event show on a newer shot of the same case", async () => {
    const again = path.join(shotsRoot, "exp", "a-2");
    await mkdir(again, { recursive: true });
    await writeFile(path.join(again, "clip.mp4"), "clip");
    await writeFile(path.join(again, "manifest.json"), JSON.stringify({ recipe: "turn", parameters: {}, commit: "abc", fps: 30, width: 1920, height: 1080, frames: 3, filmedAt: "2026-10-07T10:00:00.000Z" }));
    try {
      await put({ producer: "t", shot: "exp/a", marks: [mark(), pinned] });
      expect(await marksOf("exp/a-2")).toEqual({ producer: "t", shot: "exp/a-2", case: { experiment: "exp", case: "a" }, marks: [pinned] });
    } finally {
      await rm(again, { recursive: true, force: true });
    }
  });

  it("pinned to an event show on every clip shot of a newer take of the same case, each clip its own", async () => {
    const takes = path.join(shotsRoot, "takes-exp");
    const land = async (folder: string, take: string, clip: string) => {
      await mkdir(path.join(takes, folder), { recursive: true });
      await writeFile(path.join(takes, folder, "clip.mp4"), "clip");
      await writeFile(path.join(takes, folder, "manifest.json"), JSON.stringify({ recipe: "steps", take, clip: { name: clip }, parameters: { clip }, commit: "abc", fps: 30, width: 1280, height: 720, frames: 3, filmedAt: "2026-10-07T10:00:00.000Z" }));
    };
    for (const clip of ["pick-and-play", "again"]) {
      await land(`c-${clip}`, "c", clip);
      await land(`c-2-${clip}`, "c-2", clip);
    }
    try {
      const onPlay = mark({ id: "m3", kind: "caption", pin: { type: "event", event: "action:Click Play#1", before: 0, after: 15 }, text: "Play it" });
      await put({ producer: "t", shot: "takes-exp/c-again", marks: [onPlay] });
      expect(await marksOf("takes-exp/c-2-again")).toEqual({ producer: "t", shot: "takes-exp/c-2-again", case: { experiment: "takes-exp", case: "c", clip: "again" }, marks: [onPlay] });
      // The other clip of the case has marks of its own, none yet.
      expect(await marksOf("takes-exp/c-2-pick-and-play")).toEqual({ producer: "t", shot: "takes-exp/c-2-pick-and-play", case: { experiment: "takes-exp", case: "c", clip: "pick-and-play" }, marks: [] });
      expect(JSON.parse(await readFile(path.join(storeRoot, "producers", "t", "case-marks", "takes-exp", "c", "again.json"), "utf8")).marks).toEqual([onPlay]);
    } finally {
      await rm(takes, { recursive: true, force: true });
    }
  });

  it("pinned to an action land on a refilm whose words changed, by its verb and who, an old pin by words among them", async () => {
    const exp = path.join(shotsRoot, "words-exp");
    const land = async (folder: string, words: string) => {
      await mkdir(path.join(exp, folder), { recursive: true });
      await writeFile(path.join(exp, folder, "clip.mp4"), "clip");
      const actions = [{ frame: 1, do: "select-part", who: "part:Battery", words }];
      await writeFile(path.join(exp, folder, "manifest.json"), JSON.stringify({ recipe: "steps", parameters: {}, commit: "abc", fps: 30, width: 1280, height: 720, frames: 3, filmedAt: "2026-10-07T10:00:00.000Z", actions }));
      await writeFile(path.join(exp, folder, "data.json"), JSON.stringify([0, 1, 2].map((frame) => ({ frame, t: frame / 30, ...(frame === 1 ? { action: words, action_key: "select-part:part:Battery" } : {}) }))));
    };
    await land("d", "Select part Battery");
    await land("d-2", "Select Battery");
    try {
      const old = mark({ id: "m4", kind: "zoom", pin: { type: "event", event: "action:Select part Battery#1", before: 0, after: 15 } });
      await put({ producer: "t", shot: "words-exp/d", marks: [old] });
      const byWho = { ...old, pin: { ...old.pin, event: "action:select-part:part:Battery#1" } };
      expect((await marksOf("words-exp/d")).marks).toEqual([byWho]);
      expect((await marksOf("words-exp/d-2")).marks).toEqual([byWho]);
    } finally {
      await rm(exp, { recursive: true, force: true });
    }
  });

  it("answers 404 for an unknown producer or something that isn't a shot", async () => {
    expect((await get("/api/marks?producer=nope&shot=alpha")).statusCode).toBe(404);
    expect((await put({ producer: "nope", shot: "alpha", marks: [] })).statusCode).toBe(404);
    for (const shot of ["nope", "empty", "exp", "../..", "exp/b/c", "../../../etc/passwd"]) {
      expect((await get(`/api/marks?producer=t&shot=${encodeURIComponent(shot)}`)).statusCode, shot).toBe(404);
      expect((await put({ producer: "t", shot, marks: [] })).statusCode, shot).toBe(404);
    }
  });

  it("answers 400 for a body or a mark it can't keep, saying what is wrong, and keeps what was there", async () => {
    await put({ producer: "t", shot: "alpha", marks: [mark()] });
    for (const body of [{}, { producer: "t", shot: "alpha" }, { producer: "t", marks: [] }, { producer: "t", shot: "alpha", marks: {} }]) {
      expect((await put(body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    const bad = await put({ producer: "t", shot: "alpha", marks: [mark({ pin: { type: "frame", frame: -3 } })] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: "bad_request", message: expect.stringContaining("marks[0].pin.frame") });
    expect((await get("/api/marks?producer=t")).statusCode).toBe(400);
    expect((await marksOf("alpha")).marks).toEqual([mark()]);
  });

  it("answers 409 for a marks file in the store that can't be read, and leaves it alone", async () => {
    const file = path.join(storeRoot, "producers", "t", "marks", "exp", "b.json");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "{ not json");
    expect((await get("/api/marks?producer=t&shot=exp%2Fb")).statusCode).toBe(409);
    const res = await put({ producer: "t", shot: "exp/b", marks: [mark()] });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "conflict", message: expect.stringContaining("b.json") });
    expect(await readFile(file, "utf8")).toBe("{ not json");
  });
});

describe("grouping in the API", () => {
  it("answers each shot's case and review flag, and each experiment's recipe and where it was written", async () => {
    const { project } = await makeGroupedProducer();
    const grouped = await createEngine({ adapters: UNITY, config: resolveConfig({ port: INJECT_PORT, store: await makeStore(), producers: [{ id: "g", adapter: "unity", path: project }] }, project) });
    try {
      const list = (await grouped.app.inject({ url: "/api/shots?producer=g" })).json();
      expect(list.shots.find((s: { id: string }) => s.id === "loose-exp/a-2")).toMatchObject({ case: "a", review: "new" });
      expect(list.experiments.find((e: { id: string }) => e.id === "exp")).toMatchObject({ defined: "producer", cases: ["a", "b"], recipeLabel: "Shooting range" });
    } finally {
      await grouped.close();
    }
  });
});

describe("the store at start", () => {
  it("is created when the engine starts, with its layout and no git repo, and held: engine.json names this process", async () => {
    const { project } = await makeProducer();
    const root = await makeStore();
    const started = await createEngine({ adapters: UNITY, config: resolveConfig({ port: INJECT_PORT, store: root, producers: [{ id: "t", adapter: "unity", path: project }] }, project) });
    try {
      expect(existsSync(path.join(root, ".git"))).toBe(false);
      expect(existsSync(path.join(root, ".gitignore"))).toBe(true);
      for (const dir of ["compositions", "renders", "producers", "queue"]) expect(existsSync(path.join(root, dir)), dir).toBe(true);
      expect(JSON.parse(await readFile(path.join(root, "queue", "engine.json"), "utf8"))).toEqual({ pid: process.pid, port: INJECT_PORT, startedAt: expect.any(String) });
    } finally {
      await started.close();
    }
    // Closed, it lets go.
    expect(existsSync(path.join(root, "queue", "engine.json"))).toBe(false);
  });

  it("refuses to start on a store another running engine holds, and leaves its claim alone", async () => {
    const { project } = await makeProducer();
    const root = await makeStore();
    const lock = path.join(root, "queue", "engine.json");
    await mkdir(path.dirname(lock), { recursive: true });
    // A live process that isn't this one: the one that started the tests.
    const theirs = { pid: process.ppid, port: 4710, startedAt: new Date().toISOString() };
    await writeFile(lock, JSON.stringify(theirs));

    const config = resolveConfig({ port: INJECT_PORT, store: root, producers: [{ id: "t", adapter: "unity", path: project }] }, project);
    const refused = await createEngine({ adapters: UNITY, config, queueWaitMs: 50 }).then(
      (engine) => engine.close().then(() => null),
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(StoreBusy);
    expect(refused).toMatchObject({ pid: process.ppid, port: 4710 });
    expect(JSON.parse(await readFile(lock, "utf8"))).toEqual(theirs);
  });

  it("refuses a producer whose adapter it wasn't given, naming the ones it has, and lets go of the store", async () => {
    const { project } = await makeProducer();
    const root = await makeStore();
    const config = resolveConfig({ port: INJECT_PORT, store: root, producers: [{ id: "w", adapter: "browser", path: project }] }, project);
    await expect(createEngine({ config, adapters: UNITY })).rejects.toThrow(ConfigError);
    await expect(createEngine({ config, adapters: UNITY })).rejects.toThrow(/"browser".*It has: "unity"/);
    expect(existsSync(path.join(root, "queue", "engine.json"))).toBe(false);
  });

  it("lets go of the store when anything after the claim throws, such as a shell's adapter", async () => {
    const { project } = await makeProducer();
    const root = await makeStore();
    const config = resolveConfig({ port: INJECT_PORT, store: root, producers: [{ id: "t", adapter: "unity", path: project }] }, project);
    const broken = () => {
      throw new Error("The shell has no adapter for t.");
    };
    await expect(createEngine({ config, adapters: { unity: { create: broken } } })).rejects.toThrow("The shell has no adapter for t.");
    expect(existsSync(path.join(root, "compositions"))).toBe(true);
    expect(existsSync(path.join(root, "queue", "engine.json"))).toBe(false);
  });

  it("refuses to start on a queue file it can't read, and lets go of the store", async () => {
    const { project } = await makeProducer();
    const root = await makeStore();
    await mkdir(path.join(root, "queue"), { recursive: true });
    await writeFile(path.join(root, "queue", "jobs.json"), JSON.stringify({ version: 9, jobs: [] }));
    const config = resolveConfig({ port: INJECT_PORT, store: root, producers: [{ id: "t", adapter: "unity", path: project }] }, project);
    await expect(createEngine({ adapters: UNITY, config })).rejects.toThrow(/move it aside/i);
    expect(existsSync(path.join(root, "queue", "engine.json"))).toBe(false);
  });
});

describe("a shell's routes", () => {
  it("adds a shell's routes beside its own", async () => {
    const { project } = await makeProducer();
    const config = resolveConfig({ port: INJECT_PORT, store: await makeStore(), producers: [{ id: "t", adapter: "unity", path: project }] }, project);
    const shell = await createEngine({ adapters: UNITY, config, routes: [ping] });
    try {
      const res = await shell.app.inject({ url: "/api/shell/ping" });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ pong: true });
      expect((await shell.app.inject({ url: "/api/health" })).statusCode).toBe(200);
    } finally {
      await shell.close();
    }
  });
});

describe("media", () => {
  it("serves a clip whole, with the headers a <video> needs to seek", async () => {
    const res = await get("/api/shot/clip?producer=t&id=alpha");
    expect(res.statusCode).toBe(200);
    expect(res.headers["accept-ranges"]).toBe("bytes");
    expect(res.headers["content-type"]).toBe("video/mp4");
    expect(res.body).toBe("0123456789");
  });

  it("serves a byte range as 206, and a range past the end as 416", async () => {
    const part = await get("/api/shot/clip?producer=t&id=alpha", { range: "bytes=2-4" });
    expect(part.statusCode).toBe(206);
    expect(part.headers["content-range"]).toBe("bytes 2-4/10");
    expect(part.body).toBe("234");
    expect((await get("/api/shot/clip?producer=t&id=alpha", { range: "bytes=50-" })).statusCode).toBe(416);
  });

  it("answers 304 to a matching ETag", async () => {
    const first = await get("/api/shot/data?producer=t&id=alpha");
    const again = await get("/api/shot/data?producer=t&id=alpha", { "if-none-match": String(first.headers.etag) });
    expect(again.statusCode).toBe(304);
  });

  it("says so, rather than failing, when ffmpeg can't cut a thumbnail", async () => {
    const res = await get("/api/shot/thumb?producer=t&id=alpha");
    expect(res.statusCode).toBe(501);
    expect(res.json().error).toBe("no_thumbnail");
  });
});

describe("resolveConfig", () => {
  const ok = { id: "a", adapter: "unity", path: "/tmp/a" };
  it("defaults the shots folder to video/shots, and hands the entry's other keys to its adapter", () => {
    const c = resolveConfig({ producers: [{ ...ok, url: "http://localhost:5173" }] }, "/tmp/root");
    expect(c.producers[0]).toMatchObject({ adapter: "unity", shotsDir: path.resolve("/tmp/a/video/shots"), name: "a" });
    expect(c.producers[0]!.settings).toEqual({ url: "http://localhost:5173" });
    expect(c).toMatchObject({ host: "127.0.0.1", port: 4710 });
  });

  it("keeps the store in ~/HomeStudio unless the config or HOMESTUDIO_STORE says otherwise", () => {
    const store = (raw: Record<string, unknown>, env: NodeJS.ProcessEnv = {}) => resolveConfig({ producers: [ok], ...raw }, "/tmp/root", env).store;
    expect(store({})).toBe(path.join(homedir(), "HomeStudio"));
    expect(store({ store: "~/Elsewhere" })).toBe(path.join(homedir(), "Elsewhere"));
    expect(store({ store: "studio-store" })).toBe(path.resolve("/tmp/root/studio-store"));
    expect(store({ store: "/abs/store" }, { HOMESTUDIO_STORE: "/env/store" })).toBe(path.resolve("/env/store"));
    expect(() => store({ store: 3 })).toThrow(ConfigError);
  });

  it("reads this machine's prep: its module folders with ~ and the config's folder resolved, its order per capability and its yield", () => {
    expect(resolveConfig({ producers: [ok] }, "/tmp/root").prep).toEqual({ moduleFolders: [], prefer: {} });
    const prep = resolveConfig({ producers: [ok], prep: { moduleFolders: ["~/prep-modules", "local-modules", "/abs/modules"], prefer: { people: ["people.bytetrack", "people.yolo"] }, yield: "all" } }, "/tmp/root").prep;
    expect(prep).toEqual({ moduleFolders: [path.join(homedir(), "prep-modules"), path.resolve("/tmp/root/local-modules"), path.resolve("/abs/modules")], prefer: { people: ["people.bytetrack", "people.yolo"] }, yield: "all" });
    const bad = (raw: unknown) => () => resolveConfig({ producers: [ok], prep: raw }, "/tmp/root");
    expect(bad([])).toThrow(/^prep must/);
    expect(bad({ moduleFolders: "~/prep-modules" })).toThrow(/prep\.moduleFolders/);
    expect(bad({ moduleFolders: [""] })).toThrow(/prep\.moduleFolders/);
    expect(bad({ prefer: ["people.bytetrack"] })).toThrow(/prep\.prefer/);
    expect(bad({ prefer: { people: "people.bytetrack" } })).toThrow(/prep\.prefer\.people/);
    expect(bad({ yield: "some" })).toThrow(/prep\.yield/);
  });

  it("refuses what it can't use, saying where", () => {
    const bad = (raw: unknown) => () => resolveConfig(raw, "/tmp/root");
    expect(bad({ producers: [{ ...ok, id: "Not Ok" }] })).toThrow(/producers\[0\]\.id/);
    expect(bad({ producers: [{ ...ok, path: "relative" }] })).toThrow(/absolute/);
    expect(bad({ producers: [ok, ok] })).toThrow(/twice/);
    expect(bad({ producers: [{ id: "a", path: "/tmp/a" }] })).toThrow(/producers\[0\]\.adapter/);
    expect(bad({ producers: [{ ...ok, adapter: "Not Ok" }] })).toThrow(/producers\[0\]\.adapter/);
    expect(bad({ port: 99999, producers: [ok] })).toThrow(/port/);
  });
});

describe("a producer's theme (HomeStudio#94)", () => {
  let themed: Engine;
  let project: string;
  const getThemed = (url: string) => themed.app.inject({ method: "GET", url });

  beforeAll(async () => {
    ({ project } = await makeProducer());
    await mkdir(path.join(project, "brand", "fonts"), { recursive: true });
    await writeFile(path.join(project, "brand", "theme.css"), ":root { --primary: #6928eb; } @font-face { font-family: Brand; src: url(./fonts/brand.woff2); }");
    await writeFile(path.join(project, "brand", "fonts", "brand.woff2"), "font bytes");
    await writeFile(path.join(project, "brand", "logo.svg"), "<svg/>");
    await writeFile(path.join(project, "secret.txt"), "not the theme's");
    const producers = [
      { id: "t", adapter: "unity", path: project, theme: { css: "brand/theme.css", logo: "brand/logo.svg", scheme: "light" } },
      { id: "plain", adapter: "unity", path: project },
    ];
    themed = await createEngine({ adapters: UNITY, config: resolveConfig({ port: INJECT_PORT, store: await makeStore(), producers }, project) });
  });
  afterAll(() => themed.close());

  it("is listed with the producer: where its CSS and logo are served, and its color scheme; a producer without one has none", async () => {
    const listed = (await getThemed("/api/producers")).json() as { id: string; theme: unknown }[];
    expect(listed.map((p) => [p.id, p.theme])).toEqual([
      ["t", { css: "/api/producers/t/theme/theme.css", logo: "/api/producers/t/theme/logo.svg", scheme: "light" }],
      ["plain", null],
    ]);
  });

  it("serves its CSS and the files beside it that it names, read-only", async () => {
    const css = await getThemed("/api/producers/t/theme/theme.css");
    expect(css.statusCode).toBe(200);
    expect(css.headers["content-type"]).toContain("text/css");
    expect(css.body).toContain("--primary: #6928eb");
    const font = await getThemed("/api/producers/t/theme/fonts/brand.woff2");
    expect([font.statusCode, font.headers["content-type"], font.body]).toEqual([200, "font/woff2", "font bytes"]);
    expect((await getThemed("/api/producers/t/theme/logo.svg")).headers["content-type"]).toContain("image/svg+xml");
  });

  it("serves nothing outside its theme's folder, nothing for a producer without one, and nothing it doesn't have", async () => {
    expect((await getThemed("/api/producers/t/theme/..%2Fsecret.txt")).statusCode).toBe(404);
    expect((await getThemed("/api/producers/t/theme/%2E%2E/secret.txt")).statusCode).toBe(404);
    expect((await getThemed("/api/producers/plain/theme/theme.css")).statusCode).toBe(404);
    expect((await getThemed("/api/producers/t/theme/missing.css")).statusCode).toBe(404);
  });

  it("is refused in the config when it leaves the producer's folder or names no CSS", () => {
    const bad = (theme: unknown) => () => resolveConfig({ producers: [{ id: "a", adapter: "unity", path: "/tmp/a", theme }] }, "/tmp/root");
    expect(bad({ css: "../elsewhere/theme.css" })).toThrow(/producers\[0\]\.theme/);
    expect(bad({ css: "theme.css", logo: "/etc/logo.svg" })).toThrow(/producers\[0\]\.theme/);
    expect(bad({ logo: "logo.svg" })).toThrow(/producers\[0\]\.theme/);
    expect(bad({ css: "theme.css", scheme: "sepia" })).toThrow(/producers\[0\]\.theme/);
    const ok = resolveConfig({ producers: [{ id: "a", adapter: "unity", path: "/tmp/a", theme: { css: "brand/theme.css" } }] }, "/tmp/root").producers[0]!;
    expect(ok.theme).toEqual({ css: path.resolve("/tmp/a/brand/theme.css"), logo: null, scheme: "dark" });
    expect(ok.settings).toEqual({});
  });
});

describe("serving the built UI", () => {
  let ui: Engine;
  const getUi = (url: string) => ui.app.inject({ method: "GET", url });

  beforeAll(async () => {
    const { project } = await makeProducer();
    await mkdir(path.join(project, "packages", "ui", "dist"), { recursive: true });
    await writeFile(path.join(project, "packages", "ui", "dist", "index.html"), "<title>HomeStudio</title>");
    ui = await createEngine({ adapters: UNITY,
      config: resolveConfig({ port: INJECT_PORT, store: await makeStore(), producers: [{ id: "t", adapter: "unity", path: project }] }, project),
      routes: [ping],
    });
  });
  afterAll(() => ui.close());

  it("serves the app at / and for its client-side routes", async () => {
    expect((await getUi("/")).body).toContain("HomeStudio");
    expect((await getUi("/t/alpha")).body).toContain("HomeStudio");
  });

  it("lets a shell's /api route through the app's catch-all", async () => {
    expect((await getUi("/api/shell/ping")).json()).toEqual({ pong: true });
  });

  it("keeps an unknown /api route a JSON 404 instead of handing it the app", async () => {
    const res = await getUi("/api/nope");
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe("not_found");
  });
});

const describeAnswer: DescribeResponse = {
  contract: 1,
  producer: "arcade",
  commit: "c7e61e3b7f330397a3969b47c638fe2c8457e19d",
  recipes: [
    {
      name: "cover",
      about: "The cover shot.",
      needs: { ui: false, stage: "Assets/Scenes/EditorOnly/Studio.unity" },
      parameters: [{ name: "seconds", type: { kind: "number", min: 1 } }],
    },
  ],
  valueTypes: [],
};

const catalogAnswer: CatalogResponse = {
  contract: 1,
  producer: "arcade",
  commit: null,
  hash: "abc123",
  kinds: { item: { title: "Item", nameBy: "id" } },
  entries: [{ kind: "item", id: "bat", title: "Bat", text: null, tags: ["holdable"], facts: {}, picture: null }],
};

/** A Producer the test scripts and watches, standing in for the Unity adapter through `producerFor`. */
class FakeProducer implements Producer {
  describes = 0;
  catalogs = 0;
  checks: CheckRequest[] = [];
  films: FilmRequest[] = [];
  /** Throws from describe, catalog and check when set. */
  failWith: Error | null = null;
  filmAnswer: (request: FilmRequest, onProgress?: (p: FilmProgress) => void) => Promise<FilmOutcome> = async (r) => ({ state: "done", folder: r.folder, manifest: manifest() });
  checkAnswer: CheckResponse = { ok: true, problems: [] };

  async describe() {
    this.describes++;
    if (this.failWith) throw this.failWith;
    return describeAnswer;
  }
  async catalog() {
    this.catalogs++;
    if (this.failWith) throw this.failWith;
    return catalogAnswer;
  }
  async check(request: CheckRequest) {
    this.checks.push(request);
    if (this.failWith) throw this.failWith;
    return this.checkAnswer;
  }
  async film(request: FilmRequest, onProgress?: (p: FilmProgress) => void) {
    this.films.push(request);
    return this.filmAnswer(request, onProgress);
  }
  async status() {
    return { ready: true, refusal: null, detail: null };
  }
}

describe("filming from the API", () => {
  let films: Engine;
  let config: Config;
  let fakes: Map<string, FakeProducer>;
  let shotsDirs: Map<string, string>;

  const post = (url: string, body: unknown) => films.app.inject({ method: "POST", url, payload: body as object });
  const filmsNow = async () => (await films.app.inject({ url: "/api/films" })).json() as FilmJob[];
  /** Hold a film until the test lets it go. */
  const holdFilm = (fake: FakeProducer) => {
    let release!: (outcome?: FilmOutcome) => void;
    const held = new Promise<FilmOutcome | undefined>((resolve) => (release = resolve));
    fake.filmAnswer = async (r) => (await held) ?? { state: "done", folder: r.folder, manifest: manifest() };
    return release;
  };

  beforeEach(async () => {
    const [a, b] = [await makeProducer(), await makeProducer()];
    config = resolveConfig({ port: INJECT_PORT, store: await makeStore(), producers: [{ id: "t", adapter: "unity", path: a.project }, { id: "u", adapter: "unity", path: b.project }] }, a.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    fakes = new Map(config.producers.map((p) => [p.id, new FakeProducer()]));
    shotsDirs = new Map(config.producers.map((p) => [p.id, p.shotsDir]));
    films = await createEngine({ config, adapters: { unity: { create: (p: ResolvedProducer) => fakes.get(p.id)! } } });
  });

  afterEach(() => films.close());

  describe("recipes and the catalog", () => {
    it("answers /api/recipes with the producer's describe and /api/catalog with its catalog", async () => {
      expect((await films.app.inject({ url: "/api/recipes?producer=t" })).json()).toEqual(describeAnswer);
      expect((await films.app.inject({ url: "/api/catalog?producer=t" })).json()).toEqual(catalogAnswer);
    });

    it("asks each producer once within the time it caches: recipes 10 s, the catalog 60 s", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const ask = async (url: string) => (await films.app.inject({ url })).statusCode;
        const [t, u] = [fakes.get("t")!, fakes.get("u")!];

        for (const producer of ["t", "t", "u", "u"]) {
          expect(await ask(`/api/recipes?producer=${producer}`)).toBe(200);
          expect(await ask(`/api/catalog?producer=${producer}`)).toBe(200);
        }
        expect([t.describes, t.catalogs, u.describes, u.catalogs]).toEqual([1, 1, 1, 1]);

        vi.advanceTimersByTime(9_000);
        await ask("/api/recipes?producer=t");
        expect(t.describes).toBe(1);

        vi.advanceTimersByTime(2_000); // 11 s since the first answers
        await ask("/api/recipes?producer=t");
        await ask("/api/catalog?producer=t");
        expect([t.describes, t.catalogs, u.describes]).toEqual([2, 1, 1]);

        vi.advanceTimersByTime(50_000); // 61 s
        await ask("/api/catalog?producer=t");
        expect(t.catalogs).toBe(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("doesn't cache a failure", async () => {
      const fake = fakes.get("t")!;
      fake.failWith = new ProducerUnavailable("busy", "The Editor is compiling.");
      expect((await films.app.inject({ url: "/api/recipes?producer=t" })).statusCode).toBe(503);
      fake.failWith = null;
      expect((await films.app.inject({ url: "/api/recipes?producer=t" })).json()).toEqual(describeAnswer);
    });
  });

  describe("check", () => {
    it("answers /api/check with what the producer's check says about the recipe and parameters", async () => {
      const fake = fakes.get("t")!;
      fake.checkAnswer = { ok: false, problems: [{ code: "invalid_parameter", parameter: "seconds", message: "seconds must be at least 1." }] };
      const res = await post("/api/check", { producer: "t", recipe: "cover", parameters: { seconds: 0 } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(fake.checkAnswer);
      expect(fake.checks).toEqual([{ recipe: "cover", parameters: { seconds: 0 } }]);
    });

    it("answers 400 for a body without the producer, recipe or parameters", async () => {
      for (const body of [{}, { producer: "t", recipe: "cover" }, { producer: "t", parameters: {} }, { recipe: "cover", parameters: {} }, { producer: "t", recipe: "cover", parameters: 3 }]) {
        expect((await post("/api/check", body)).statusCode, JSON.stringify(body)).toBe(400);
      }
    });
  });

  describe("when the producer can't answer", () => {
    it("answers 404 for a producer HomeStudio doesn't have, and 400 for none", async () => {
      expect((await films.app.inject({ url: "/api/recipes?producer=nope" })).statusCode).toBe(404);
      expect((await films.app.inject({ url: "/api/catalog?producer=nope" })).statusCode).toBe(404);
      expect((await post("/api/check", { producer: "nope", recipe: "cover", parameters: {} })).statusCode).toBe(404);
      expect((await films.app.inject({ url: "/api/recipes" })).statusCode).toBe(400);
      expect((await films.app.inject({ url: "/api/catalog" })).statusCode).toBe(400);
    });

    it("answers 503 with the refusal code when the Editor is unavailable", async () => {
      fakes.get("t")!.failWith = new ProducerUnavailable("busy", "The Editor is in Play.");
      const calls = [
        films.app.inject({ url: "/api/recipes?producer=t" }),
        films.app.inject({ url: "/api/catalog?producer=t" }),
        post("/api/check", { producer: "t", recipe: "cover", parameters: {} }),
      ];
      for (const res of await Promise.all(calls)) {
        expect(res.statusCode).toBe(503);
        expect(res.json()).toEqual({ error: "busy", message: "The Editor is in Play." });
      }
    });

    it("answers 502 when the producer and HomeStudio disagree about the contract", async () => {
      fakes.get("t")!.failWith = new ContractViolation("homestudio_describe answered something the contract rejects: /contract must be equal to constant");
      const calls = [
        films.app.inject({ url: "/api/recipes?producer=t" }),
        films.app.inject({ url: "/api/catalog?producer=t" }),
        post("/api/check", { producer: "t", recipe: "cover", parameters: {} }),
      ];
      for (const res of await Promise.all(calls)) {
        expect(res.statusCode).toBe(502);
        expect(res.json()).toEqual({ error: "contract_violation", message: expect.stringContaining("homestudio_describe") });
      }
    });
  });

  describe("films", () => {
    it("accepts a film with 202 and the job, lists it, and films it into a folder under the producer's shots folder", async () => {
      const fake = fakes.get("t")!;
      const release = holdFilm(fake);
      const res = await post("/api/films", { producer: "t", recipe: "cover", parameters: { seconds: 2 }, shot: "cover-untried/a-floated" });

      expect(res.statusCode).toBe(202);
      const job = res.json() as FilmJob;
      expect(job).toMatchObject({ producer: "t", recipe: "cover", parameters: { seconds: 2 }, shot: "cover-untried/a-floated", state: "queued", attempts: 0 });

      await vi.waitFor(async () => expect((await filmsNow()).map((j) => j.state)).toEqual(["filming"]));
      expect(await filmsNow()).toEqual([expect.objectContaining({ id: job.id, shot: "cover-untried/a-floated" })]);
      const folder = path.join(shotsDirs.get("t")!, "cover-untried", "a-floated");
      expect(fake.films).toEqual([{ recipe: "cover", parameters: { seconds: 2 }, folder }]);

      release();
      await vi.waitFor(async () => expect(await filmsNow()).toEqual([expect.objectContaining({ id: job.id, state: "done", outcome: expect.objectContaining({ state: "done", folder }) })]));
    });

    it("lists both lanes at /api/jobs: the films lane in run order, the renders lane empty, and what ended, newest first", async () => {
      const release = holdFilm(fakes.get("t")!);
      const [one, two] = ["one", "two"].map((shot) => ({ producer: "t", recipe: "cover", parameters: {}, shot }));
      await post("/api/films", one);
      await post("/api/films", two);
      await vi.waitFor(async () => expect((await filmsNow()).map((j) => j.state)).toEqual(["queued", "filming"]));

      const live = (await films.app.inject({ url: "/api/jobs" })).json() as JobsView;
      expect(live.lanes.films.map((j) => [j.shot, j.state])).toEqual([["one", "filming"], ["two", "queued"]]);
      expect(live).toMatchObject({ lanes: { renders: [] }, ended: [] });

      release();
      await vi.waitFor(async () => expect((await filmsNow()).map((j) => j.state)).toEqual(["done", "done"]));
      const after = (await films.app.inject({ url: "/api/jobs" })).json() as JobsView;
      expect(after.lanes).toEqual({ films: [], renders: [], preps: [] });
      expect(after.ended.map((j) => j.kind === "film" && j.shot)).toEqual(["two", "one"]);
    });

    it("records who asked: requestedBy as given, the worker, and no HomeStudio commit where the engine's root isn't a git repo", async () => {
      const res = await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot: "by-cli", requestedBy: "cli" });
      expect(res.statusCode).toBe(202);
      expect(res.json()).toMatchObject({ requestedBy: "cli", worker: "t/live-editor", commits: { producer: null, homestudio: null } });

      const plain = (await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot: "by-anyone" })).json() as FilmJob;
      expect(plain.requestedBy).toBe("agent");
    });

    it("refuses a requestedBy that isn't ui, cli or agent with 400, and queues nothing", async () => {
      const res = await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot: "robot", requestedBy: "robot" });
      expect(res.statusCode).toBe(400);
      expect(await filmsNow()).toEqual([]);
    });

    it("names the shot when the request doesn't, from the recipe and the time", async () => {
      const res = await post("/api/films", { producer: "t", recipe: "cover", parameters: {} });
      expect(res.statusCode).toBe(202);
      expect((res.json() as FilmJob).shot).toMatch(/^cover-\d{8}-\d{6}$/);
    });

    it("lists the newest film first", async () => {
      for (const shot of ["one", "two"]) await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot });
      await vi.waitFor(async () => expect((await filmsNow()).map((j) => j.state)).toEqual(["done", "done"]));
      expect((await filmsNow()).map((j) => j.shot)).toEqual(["two", "one"]);
    });

    it("films one at a time across producers", async () => {
      let active = 0;
      let peak = 0;
      for (const fake of fakes.values()) {
        fake.filmAnswer = async (r) => {
          peak = Math.max(peak, ++active);
          await new Promise((resolve) => setTimeout(resolve, 15));
          active--;
          return { state: "done", folder: r.folder, manifest: manifest() };
        };
      }
      for (const [producer, shot] of [["t", "one"], ["u", "two"], ["t", "three"]]) {
        expect((await post("/api/films", { producer, recipe: "cover", parameters: {}, shot })).statusCode).toBe(202);
      }
      await vi.waitFor(async () => expect((await filmsNow()).map((j) => j.state)).toEqual(["done", "done", "done"]));
      expect(peak).toBe(1);
    });

    it("fails a film whose check says no without filming it", async () => {
      const fake = fakes.get("t")!;
      fake.checkAnswer = { ok: false, problems: [{ code: "unknown_recipe", parameter: null, message: "There is no recipe nope." }] };
      await post("/api/films", { producer: "t", recipe: "nope", parameters: {}, shot: "one" });
      await vi.waitFor(async () => expect((await filmsNow())[0]?.state).toBe("failed"));
      expect((await filmsNow())[0]?.problems).toEqual(fake.checkAnswer.problems);
      expect(fake.films).toEqual([]);
    });

    it("answers 404 for an unknown producer, 400 for a bad shot name or a body missing its parts, and 409 for a folder that exists", async () => {
      const film = (body: object) => post("/api/films", { producer: "t", recipe: "cover", parameters: {}, ...body });

      const unknown = await film({ producer: "nope" });
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json()).toEqual({ error: "not_found", message: expect.stringContaining("nope") });

      const bad = await film({ shot: "Not Ok" });
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toEqual({ error: "bad_request", message: expect.stringContaining("Not Ok") });

      const taken = await film({ shot: "alpha" }); // the fixtures' shots folder has an alpha
      expect(taken.statusCode).toBe(409);
      expect(taken.json()).toEqual({ error: "conflict", message: expect.stringContaining("alpha") });

      for (const body of [{}, { producer: "t", recipe: "cover" }, { producer: "t", parameters: {} }, { recipe: "cover", parameters: {} }, { producer: "t", recipe: "cover", parameters: [] }, { producer: "t", recipe: "cover", parameters: {}, shot: {} }]) {
        expect((await post("/api/films", body)).statusCode, JSON.stringify(body)).toBe(400);
      }
      expect(await filmsNow()).toEqual([]);
    });

    it("answers 409 for a folder another film in the queue will make", async () => {
      holdFilm(fakes.get("t")!);
      expect((await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot: "one" })).statusCode).toBe(202);
      const again = await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot: "one" });
      expect(again.statusCode).toBe(409);
      expect((await filmsNow()).map((j) => j.shot)).toEqual(["one"]);
    });

    it("cancels a waiting film and moves another to the front, answering each job as it is now", async () => {
      const fake = fakes.get("t")!;
      const release = holdFilm(fake);
      const film = async (shot: string) => (await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot })).json() as FilmJob;
      await film("one");
      const two = await film("two");
      const three = await film("three");
      await vi.waitFor(() => expect(fake.films).toHaveLength(1));

      const cancelled = await post(`/api/films/${two.id}/cancel`, {});
      expect(cancelled.statusCode).toBe(200);
      expect(cancelled.json()).toMatchObject({ id: two.id, state: "cancelled" });
      const next = await post(`/api/films/${three.id}/run-next`, {});
      expect(next.json()).toMatchObject({ id: three.id, state: "queued" });

      release();
      await vi.waitFor(async () => expect((await filmsNow()).map((j) => `${j.shot}:${j.state}`)).toEqual(["three:done", "two:cancelled", "one:done"]));
      expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["one", "three"]);
    });

    it("answers 404 for an unknown film and 409 for one that ended, as the other film routes do", async () => {
      const job = (await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot: "one" })).json() as FilmJob;
      await vi.waitFor(async () => expect((await filmsNow())[0]?.state).toBe("done"));
      for (const action of ["cancel", "run-next"]) {
        expect((await post(`/api/films/nope/${action}`, {})).json()).toMatchObject({ error: "not_found" });
        const ended = await post(`/api/films/${job.id}/${action}`, {});
        expect([ended.statusCode, ended.json().error]).toEqual([409, "conflict"]);
      }
    });

    it("holds a producer's films while its switch is on, and runs them once it's off, listing it on /api/workers", async () => {
      const put = (on: boolean) => films.app.inject({ method: "PUT", url: "/api/producers/t/hold", payload: { on } });
      const workers = async () => (await films.app.inject({ url: "/api/workers" })).json() as Worker[];
      expect((await put(true)).json()).toMatchObject({ id: "t/live-editor", state: "held", hold: { reason: "owner" } });
      await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot: "one" });
      await post("/api/films", { producer: "u", recipe: "cover", parameters: {}, shot: "two" });
      await vi.waitFor(async () => expect((await filmsNow()).map((j) => `${j.shot}:${j.state}`)).toEqual(["two:done", "one:queued"]));
      expect((await workers()).map((w) => `${w.producer ?? w.id}:${w.state}`)).toEqual(["t:held", "u:unknown", "renderer:free", "analyser:free"]);

      expect((await put(false)).json()).toMatchObject({ hold: null });
      await vi.waitFor(async () => expect((await filmsNow()).map((j) => j.state)).toEqual(["done", "done"]));
      expect(JSON.parse(readFileSync(path.join(config.store, "queue", "holds.json"), "utf8"))).toEqual({ version: 1, holds: [] });
      expect((await films.app.inject({ method: "PUT", url: "/api/producers/nope/hold", payload: { on: true } })).statusCode).toBe(404);
    });

    it("keeps the machine awake while a film is queued or running, and lets go when the films lane is empty", async () => {
      await films.close();
      const said: boolean[] = [];
      films = await createEngine({ config, adapters: { unity: { create: (p: ResolvedProducer) => fakes.get(p.id)! } }, keepAwake: { set: (on) => said.push(on), stop: () => said.push(false) } });
      const release = holdFilm(fakes.get("t")!);
      await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot: "one" });
      expect(said.at(-1)).toBe(true);
      release();
      await vi.waitFor(async () => expect((await filmsNow())[0]?.state).toBe("done"));
      expect(said.at(-1)).toBe(false);
    });

    it("answers the render routes: 404 for a composition or render job it doesn't have, and an empty list of renders", async () => {
      expect((await post("/api/renders", { composition: "nope" })).json()).toMatchObject({ error: "not_found" });
      expect((await post("/api/renders", { composition: "nope", quality: "best" })).statusCode).toBe(400);
      expect((await post("/api/render-jobs/nope/cancel", {})).statusCode).toBe(404);
      expect((await films.app.inject({ url: "/api/renders?composition=nope" })).json()).toEqual([]);
      expect((await films.app.inject({ url: "/api/renders/nope/20261005-121900/render.mp4" })).statusCode).toBe(404);
      expect(((await films.app.inject({ url: "/api/jobs" })).json() as JobsView).lanes.renders).toEqual([]);
    });

    it("stops the queue when the engine closes", async () => {
      const fake = fakes.get("t")!;
      const release = holdFilm(fake);
      await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot: "one" });
      await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot: "two" });
      await vi.waitFor(() => expect(fake.films).toHaveLength(1));

      await films.close();
      release();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["one"]);
      expect(fake.checks).toHaveLength(1);
    });
  });

  describe("the queue on file", () => {
    const jobsOf = async (engine: Engine) => (await engine.app.inject({ url: "/api/jobs" })).json() as JobsView;
    const queueFile = async (name: string) => readFile(path.join(config.store, "queue", name), "utf8");

    it("answers 202 only once jobs.json lists the job, so an engine killed after the answer still has it", async () => {
      holdFilm(fakes.get("t")!);
      for (const shot of ["one", "two", "three"]) {
        const job = (await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot })).json() as FilmJob;
        const listed = (JSON.parse(readFileSync(path.join(config.store, "queue", "jobs.json"), "utf8")) as { jobs: FilmJob[] }).jobs;
        expect(listed.map((j) => j.id), shot).toContain(job.id);
      }
    });

    it("keeps the live jobs in jobs.json as they change", async () => {
      holdFilm(fakes.get("t")!);
      const one = (await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot: "one" })).json() as FilmJob;
      const two = (await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot: "two" })).json() as FilmJob;
      await vi.waitFor(async () =>
        expect((JSON.parse(await queueFile("jobs.json")) as { jobs: FilmJob[] }).jobs.map((j) => [j.id, j.state])).toEqual([[one.id, "filming"], [two.id, "queued"]]),
      );
      expect(JSON.parse(await queueFile("jobs.json"))).toMatchObject({ version: 1 });
    });

    it("resumes in the next engine on the store: a film the last one was closed in the middle of is filmed, once, to done", async () => {
      const fake = fakes.get("t")!;
      const release = holdFilm(fake);
      const job = (await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot: "one" })).json() as FilmJob;
      await vi.waitFor(async () => expect((await filmsNow()).map((j) => j.state)).toEqual(["filming"]));
      await films.close();
      release(); // the closed engine's film ends; that changes nothing now

      const next = await createEngine({ config, adapters: { unity: { create: (p: ResolvedProducer) => fakes.get(p.id)! } } });
      try {
        await vi.waitFor(async () => expect((await jobsOf(next)).ended).toMatchObject([{ id: job.id, shot: "one", state: "done" }]));
        expect((await jobsOf(next)).lanes.films).toEqual([]);
        expect(fake.films.map((f) => path.basename(f.folder))).toEqual(["one", "one"]);
        await vi.waitFor(async () => expect((await queueFile("history.jsonl")).trim().split("\n").map((line) => JSON.parse(line) as FilmJob)).toMatchObject([{ id: job.id, state: "done" }]));
        await vi.waitFor(async () => expect(JSON.parse(await queueFile("jobs.json"))).toEqual({ version: 1, jobs: [] }));
      } finally {
        await next.close();
      }
    });

    it("shows the jobs that ended before a restart as history in the next engine", async () => {
      for (const shot of ["one", "two"]) await post("/api/films", { producer: "t", recipe: "cover", parameters: {}, shot });
      await vi.waitFor(async () => expect((await filmsNow()).map((j) => j.state)).toEqual(["done", "done"]));
      await films.close();

      const next = await createEngine({ config, adapters: { unity: { create: (p: ResolvedProducer) => fakes.get(p.id)! } } });
      try {
        expect((await jobsOf(next)).ended.map((j) => [j.kind === "film" && j.shot, j.state])).toEqual([["two", "done"], ["one", "done"]]);
        expect(fakes.get("t")!.films).toHaveLength(2);
      } finally {
        await next.close();
      }
    });
  });

  describe("the event stream", () => {
    it("pushes each film's state as a job event", async () => {
      const address = await films.app.listen({ host: "127.0.0.1", port: 0 });
      const abort = new AbortController();
      const stream = await fetch(`${address}/api/events`, { signal: abort.signal });
      const reader = stream.body!.getReader();
      const decoder = new TextDecoder();
      let seen = "";
      const read = async (until: (text: string) => boolean) => {
        while (!until(seen)) {
          const { value, done } = await reader.read();
          if (done) throw new Error(`the stream ended before the event came: ${seen}`);
          seen += decoder.decode(value);
        }
      };
      const filmEvents = () =>
        [...seen.matchAll(/^event: job\ndata: (.*)$/gm)].map((m) => (JSON.parse(m[1]!) as { type: string; job: FilmJob }).job);

      try {
        await read((text) => text.includes("event: hello"));
        fakes.get("t")!.filmAnswer = async (r, onProgress) => {
          onProgress?.({ phase: "filming", frames: { done: 1, total: 2 } });
          return { state: "done", folder: r.folder, manifest: manifest() };
        };
        const accepted = await fetch(`${address}/api/films`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ producer: "t", recipe: "cover", parameters: {}, shot: "one" }),
        });
        expect(accepted.status).toBe(202);
        await read(() => filmEvents().some((j) => j.state === "done"));

        const jobs = filmEvents();
        expect(jobs.map((j) => j.state)).toEqual(["queued", "checking", "filming", "filming", "done"]);
        expect(jobs[3]?.progress).toEqual({ phase: "filming", frames: { done: 1, total: 2 } });
        expect(new Set(jobs.map((j) => j.id)).size).toBe(1);
      } finally {
        abort.abort();
      }
    });

    it("pushes a review flag as a review event", async () => {
      const address = await films.app.listen({ host: "127.0.0.1", port: 0 });
      const abort = new AbortController();
      const stream = await fetch(`${address}/api/events`, { signal: abort.signal });
      const reader = stream.body!.getReader();
      const decoder = new TextDecoder();
      let seen = "";
      // A stream that ends throws: read on, it would answer done at once forever, a loop that never
      // yields, so the test's timeout couldn't fire and the worker would spin until killed.
      const read = async (text: string) => {
        while (!seen.includes(text)) {
          const { value, done } = await reader.read();
          if (done) throw new Error(`the stream ended before ${text} came: ${seen}`);
          seen += decoder.decode(value);
        }
      };
      try {
        await read("event: hello");
        const put = await fetch(`${address}/api/review`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ producer: "t", shot: "exp/a", flag: "dropped" }),
        });
        expect(put.status).toBe(200);
        await read("event: review");
        expect(seen).toContain('data: {"type":"review","producer":"t","shot":"exp/a","flag":"dropped"}');
      } finally {
        abort.abort();
      }
    });
  });

  describe("checking a producer (619)", () => {
    it("exposes adapter labels from registered adapters and reports path, worker and dry recipe status clearly", async () => {
      const { project } = await makeProducer();
      const missingPath = path.join(project, "does-not-exist");
      const adapters = {
        custom: {
          label: "Custom stage",
          worker: "stage runner",
          create: (p: ResolvedProducer) => {
            const inner = offlineProducer();
            return {
              ...inner,
              status: async () => ({
                ready: existsSync(p.path),
                refusal: existsSync(p.path) ? null : ("not_ready" as const),
                detail: existsSync(p.path) ? "Stage runner online." : "Start the stage runner.",
              }),
              describe: async () => ({
                contract: 1,
                producer: p.id,
                commit: null,
                recipes: [{ name: "intro", about: "Intro", needs: { ui: false, stage: null }, parameters: [{ name: "title", type: { kind: "text" as const }, default: "Hello" }] }],
                valueTypes: [],
              }),
              check: async () => ({ ok: true, problems: [] }),
            } satisfies Producer;
          },
        },
      };
      const cfg = resolveConfig(
        {
          port: INJECT_PORT,
          store: await makeStore(),
          producers: [
            { id: "acme", name: "Acme", adapter: "custom", path: project },
            { id: "broken", name: "Broken", adapter: "custom", path: missingPath },
          ],
        },
        project,
      );
      const checkedEngine = await createEngine({ adapters, config: cfg });
      try {
        const listed = (await checkedEngine.app.inject({ url: "/api/producers" })).json() as { id: string; adapterLabel?: string }[];
        expect(listed.find((p) => p.id === "acme")?.adapterLabel).toBe("Custom stage");

        const passRes = await checkedEngine.app.inject({ method: "POST", url: "/api/producers/acme/check" });
        expect(passRes.statusCode).toBe(200);
        expect(passRes.json()).toMatchObject({
          producer: "acme",
          ok: true,
          lines: [
            { id: "path", ok: true },
            { id: "worker", label: "Worker (stage runner)", ok: true, detail: "Stage runner online." },
            { id: "recipe", ok: true, detail: '1 recipe; "intro" passed a dry check.' },
          ],
        });

        const failRes = await checkedEngine.app.inject({ method: "POST", url: "/api/producers/broken/check" });
        expect(failRes.statusCode).toBe(200);
        const failedBody = failRes.json() as { ok: boolean; lines: { id: string; ok: boolean; detail: string }[] };
        expect(failedBody.ok).toBe(false);
        expect(failedBody.lines[0]).toMatchObject({ id: "path", ok: false });
        expect(failedBody.lines[0]!.detail).toContain(missingPath);
        expect(failedBody.lines[0]!.detail).toContain("homestudio.config.json");

        expect((await checkedEngine.app.inject({ method: "POST", url: "/api/producers/nobody/check" })).statusCode).toBe(404);
      } finally {
        await checkedEngine.close();
      }
    });
  });
});
