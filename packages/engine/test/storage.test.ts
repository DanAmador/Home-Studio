import { existsSync } from "node:fs";
import { mkdir, readdir, symlink, utimes, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineEvent, StorageView, Workflow, WorkflowItem } from "@homestudio/contract/api";
import { oldCacheDirs, resolveConfig, systemCacheDir } from "../src/config";
import { freeBytes, noRoom, writeFailure } from "../src/disk";
import { EventHub } from "../src/events";
import type { Renderer } from "../src/renders";
import { createEngine, type Engine } from "../src/server";
import { bytesOf, KEPT_SNAPSHOTS, moveOldCaches, pruneSnapshots } from "../src/storage";
import { Store } from "../src/store";
import { Conductor } from "../src/workflows/conductor";
import type { NodeEntry, Port } from "../src/workflows/nodes";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Free space and Storage (696): a render, a prep or footage is refused before it starts when the disk hasn't room, with the room
 * it needs; Settings' Storage lists what takes room and Clear frees what each row says; the cache is in the system's cache
 * folder, out of the program's folder and the store; a run whose write fails ends failed in words, not stuck running.
 */

const bytes = (n: number) => "x".repeat(n);

describe("free space before a render", () => {
  let engine: Engine;
  let store: string;
  let root: string;
  let cacheDir: string;
  let rendered = 0;
  const renderer: Renderer = {
    version: "0.8.82",
    render: async (_folder, _entry, output) => {
      rendered++;
      await writeFile(output, "mp4");
    },
  };
  const call = (method: "GET" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });

  beforeEach(async () => {
    rendered = 0;
    const made = await makeProducer();
    store = await makeStore();
    root = made.project;
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    cacheDir = config.cacheDir;
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, renderer });
    // The composition the engine itself makes: its describe() is what the check reads.
    expect((await call("POST", "/api/compositions", { name: "first", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);
  });
  afterEach(async () => {
    delete process.env.HOMESTUDIO_FREE_BYTES;
    await engine.close();
  });

  it("is refused (507) before it starts when the disk is nearly full, naming the room it needs and what is free", async () => {
    process.env.HOMESTUDIO_FREE_BYTES = String(200_000_000);
    const refused = await call("POST", "/api/renders", { composition: "first", quality: "delivery" });
    expect(refused.statusCode, refused.body).toBe(507);
    const { error, message } = refused.json() as { error: string; message: string };
    expect(error).toBe("no_room");
    expect(message).toMatch(/^Not enough free space for a render of "first": it needs about [\d.]+ [GM]B free and the disk has 200 MB\. Free [\d.]+ [GM]B/);
    // Nothing was queued, nothing rendered.
    const jobs = (await call("GET", "/api/jobs")).json() as { lanes: { renders: unknown[] }; ended: unknown[] };
    expect(jobs.lanes.renders).toEqual([]);
    expect(rendered).toBe(0);
    expect(existsSync(path.join(store, "renders", "first"))).toBe(false);
  });

  it("renders when there is room", async () => {
    process.env.HOMESTUDIO_FREE_BYTES = String(500_000_000_000);
    expect((await call("POST", "/api/renders", { composition: "first" })).statusCode).toBe(202);
    await vi.waitFor(async () => expect(((await call("GET", "/api/jobs")).json() as { ended: { state: string }[] }).ended[0]?.state).toBe("done"), { timeout: 5000 });
    expect(rendered).toBe(1);
  });

  it("fails a queued render that finds the disk filled before it starts, in words, with nothing rendered", async () => {
    process.env.HOMESTUDIO_FREE_BYTES = String(500_000_000_000);
    const queued = await call("POST", "/api/renders", { composition: "first" });
    expect(queued.statusCode).toBe(202);
    process.env.HOMESTUDIO_FREE_BYTES = "0";
    await vi.waitFor(async () => expect(((await call("GET", "/api/jobs")).json() as { ended: { state: string }[] }).ended[0]?.state).toBe("failed"), { timeout: 5000 });
    const [ended] = ((await call("GET", "/api/jobs")).json() as { ended: { error: string }[] }).ended;
    expect(ended!.error).toMatch(/^Not enough free space for a render of "first": it needs about/);
    expect(rendered).toBe(0);
  });

  it("refuses footage copied in when the disk has no room for it (507), before a byte is copied", async () => {
    const file = path.join(root, "clip.mp4");
    await writeFile(file, bytes(1000));
    process.env.HOMESTUDIO_FREE_BYTES = "10";
    const refused = await call("POST", "/api/library/recordings/from-path", { path: file, requestedBy: "ui" });
    expect([refused.statusCode, (refused.json() as { error: string }).error]).toEqual([507, "no_room"]);
    expect((refused.json() as { message: string }).message).toMatch(/Not enough free space for a copy of clip\.mp4/);
    expect(existsSync(path.join(store, "library", "inbox", "clip.mp4"))).toBe(false);
  });

  it("lists Storage's rows, and Clear on each frees what the row reported, leaving it at nothing", async () => {
    const config = { cacheDir };
    // What each row holds, written where the engine keeps it.
    await mkdir(path.join(store, ".trash", "renders", "old-2026-01-01T00-00-00-000Z"), { recursive: true });
    await writeFile(path.join(store, ".trash", "renders", "old-2026-01-01T00-00-00-000Z", "render.mp4"), bytes(3000));
    await mkdir(path.join(config.cacheDir, "thumbs"), { recursive: true });
    await writeFile(path.join(config.cacheDir, "thumbs", "a.jpg"), bytes(1200));
    const snaps = path.join(store, "compositions", "first", ".hyper", "snapshots", "16x9-abc");
    await mkdir(snaps, { recursive: true });
    await writeFile(path.join(snaps, "frame.png"), bytes(2500));
    await mkdir(path.join(config.cacheDir, "prep", "inbox", "clip.mp4"), { recursive: true });
    await writeFile(path.join(config.cacheDir, "prep", "inbox", "clip.mp4", "audio.wav"), bytes(4000));
    await mkdir(path.join(config.cacheDir, "models", "whisper"), { recursive: true });
    await writeFile(path.join(config.cacheDir, "models", "whisper", "tiny.bin"), bytes(5000));
    // A model linked from a folder of the owner's counts as its link, and stays when the link goes.
    const owners = path.join(root, "owners-models");
    await mkdir(owners, { recursive: true });
    await writeFile(path.join(owners, "big.onnx"), bytes(90_000));
    await symlink(owners, path.join(config.cacheDir, "models", "linked"));

    const view = (await call("GET", "/api/storage")).json() as StorageView;
    expect(view.cacheDir).toBe(config.cacheDir);
    expect(view.free).toBeGreaterThan(0);
    const ids = view.rows.map((r) => r.id);
    expect(ids).toEqual(["trash", "caches", "snapshots", "proxies", "models"]);
    for (const row of view.rows) {
      expect(row.bytes, row.id).toBeGreaterThan(0);
      const cleared = await call("POST", `/api/storage/${row.id}/clear`, {});
      expect(cleared.statusCode, cleared.body).toBe(200);
      expect((cleared.json() as { freed: number }).freed, row.id).toBe(row.bytes);
    }
    const after = (await call("GET", "/api/storage")).json() as StorageView;
    expect(after.rows.map((r) => [r.id, r.bytes])).toEqual(ids.map((id) => [id, 0]));
    expect(existsSync(path.join(owners, "big.onnx"))).toBe(true);
    // The composition itself is untouched.
    expect(existsSync(path.join(store, "compositions", "first", "composition.json"))).toBe(true);
  });
});

describe("the cache's folder", () => {
  it("is the system's cache folder by default: neither the program's folder nor the store holds it", () => {
    const config = resolveConfig({ store: "/somewhere/HomeStudio", producers: [] }, "/program", {});
    expect(config.cacheDir.startsWith(path.resolve("/program"))).toBe(false);
    expect(config.cacheDir.startsWith(path.resolve("/somewhere/HomeStudio"))).toBe(false);
    expect(config.cacheDir).toBe(systemCacheDir("/somewhere/HomeStudio", {}));
    expect(path.basename(config.cacheDir)).toMatch(/^HomeStudio-[0-9a-f]{8}$/);
  });

  it("is each system's own place", () => {
    expect(systemCacheDir("/s/HomeStudio", {}, "darwin")).toBe(path.join(homedir(), "Library", "Caches", "HomeStudio", path.basename(systemCacheDir("/s/HomeStudio", {}, "darwin"))));
    expect(systemCacheDir("/s/HomeStudio", { LOCALAPPDATA: "/win/local" }, "win32").startsWith(path.join("/win/local", "HomeStudio"))).toBe(true);
    expect(systemCacheDir("/s/HomeStudio", { XDG_CACHE_HOME: "/xdg" }, "linux").startsWith(path.join("/xdg", "HomeStudio"))).toBe(true);
    // Two stores never share one.
    expect(systemCacheDir("/a/HomeStudio", {})).not.toBe(systemCacheDir("/b/HomeStudio", {}));
  });

  it("is moved by the config's cacheDir, or HOMESTUDIO_CACHE", () => {
    expect(resolveConfig({ producers: [], cacheDir: "/c" }, "/r", { HOMESTUDIO_CACHE: "/e" }).cacheDir).toBe(path.resolve("/c"));
    expect(resolveConfig({ producers: [] }, "/r", { HOMESTUDIO_CACHE: "/e" }).cacheDir).toBe(path.resolve("/e"));
  });

  it("takes the old caches over on start: the store's whole, the program folder's models, and lists what is left as Old caches", async () => {
    const base = await makeStore();
    const program = path.join(base, "program");
    const store = path.join(base, "store");
    const config = resolveConfig({ store, producers: [], cacheDir: path.join(base, "sys-cache") }, program, {});
    // The store's old cache, with a model linked to the program folder's, as adoptLegacyModels left it.
    await mkdir(path.join(store, ".cache", "models"), { recursive: true });
    await mkdir(path.join(store, ".cache", "thumbs"), { recursive: true });
    await writeFile(path.join(store, ".cache", "thumbs", "t.jpg"), bytes(10));
    await mkdir(path.join(program, ".homestudio", "cache", "models", "parakeet"), { recursive: true });
    await writeFile(path.join(program, ".homestudio", "cache", "models", "parakeet", "m.onnx"), bytes(700));
    await mkdir(path.join(program, ".homestudio", "cache", "prep"), { recursive: true });
    await writeFile(path.join(program, ".homestudio", "cache", "prep", "a.wav"), bytes(300));
    await symlink(path.join(program, ".homestudio", "cache", "models", "parakeet"), path.join(store, ".cache", "models", "parakeet"));

    await moveOldCaches(config.cacheDir, oldCacheDirs(config));
    expect(existsSync(path.join(store, ".cache"))).toBe(false);
    expect(existsSync(path.join(config.cacheDir, "thumbs", "t.jpg"))).toBe(true);
    // The model is a real folder in the new cache now, not a link into the program's folder.
    expect(await bytesOf(path.join(config.cacheDir, "models", "parakeet"))).toBe(700);
    expect(existsSync(path.join(config.cacheDir, "models", "parakeet", "m.onnx"))).toBe(true);
    expect(existsSync(path.join(program, ".homestudio", "cache", "models"))).toBe(false);
    // What is left of the program folder's cache is what the Old caches row clears.
    expect(await readdir(path.join(program, ".homestudio", "cache"))).toEqual(["prep"]);
  });
});

describe("snapshots", () => {
  it("keeps the newest five of a composition", async () => {
    const folder = await makeStore();
    const dir = path.join(folder, ".hyper", "snapshots");
    for (let i = 0; i < 8; i++) {
      await mkdir(path.join(dir, `16x9-${i}`), { recursive: true });
      await writeFile(path.join(dir, `16x9-${i}`, "f.png"), bytes(100));
      const at = new Date(Date.UTC(2026, 0, 1, 0, i));
      await utimes(path.join(dir, `16x9-${i}`), at, at);
    }
    expect(await pruneSnapshots(folder)).toBe(300);
    expect((await readdir(dir)).sort()).toEqual(["16x9-3", "16x9-4", "16x9-5", "16x9-6", "16x9-7"]);
    expect(KEPT_SNAPSHOTS).toBe(5);
  });
});

describe("the disk's words", () => {
  it("says the room a job needs, and lets it through when there is room", () => {
    expect(noRoom("/", 10, "x", { HOMESTUDIO_FREE_BYTES: String(10e12) })).toBeNull();
    expect(noRoom("/", 2e9, "a render", { HOMESTUDIO_FREE_BYTES: "1000000000" })).toBe("Not enough free space for a render: it needs about 3 GB free and the disk has 1 GB. Free 2 GB (Settings → Storage lists what takes room) and try again.");
    // A real disk answers a number.
    expect(freeBytes(process.cwd(), {})).toBeGreaterThan(0);
  });
  it("names a full disk, as Node and as ffmpeg say it", () => {
    expect(writeFailure(Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }))).toMatch(/^The disk is full/);
    expect(writeFailure(new Error("ffmpeg exited 1: av_interleaved_write_frame(): No space left on device"))).toMatch(/^The disk is full/);
    expect(writeFailure(new Error("something else"))).toBeNull();
  });
});

describe("a run whose write fails", () => {
  /** A store that fails every write once `full` is set, with the error Node gives on a full disk. */
  class FullStore extends Store {
    full = false;
    override async writeJson(rel: string, value: unknown): Promise<void> {
      if (this.full) throw Object.assign(new Error(`ENOSPC: no space left on device, open '${rel}'`), { code: "ENOSPC" });
      return super.writeJson(rel, value);
    }
  }
  const port = (name: string, kind: Port["kind"]): Port => ({ name, kind, description: "" });
  const node: NodeEntry = { id: "slow", name: "slow", version: "1", about: "slow", stage: "read", takes: [port("recording", "recording")], makes: [port("tracks", "tracks")], params: { type: "object" }, lane: "instant", tool: "t_slow", cache: false, family: "make", args: () => ({}), outputs: () => ({}) };
  const workflow: Workflow = { id: "w", name: "W", inputs: { recording: "recording" }, nodes: [{ id: "a", node: "slow" }, { id: "b", node: "slow" }] };

  it("ends failed, each item still to end saying the disk is full, and leaves the live list", async () => {
    const store = new FullStore(await makeStore());
    const hub = new EventHub();
    const events: EngineEvent[] = [];
    hub.listen((e) => events.push(e));
    // The step's work lands after the run's first write; by then the disk is full.
    const c = new Conductor({ store, nodes: () => [node], claude: () => null, call: async () => { await new Promise((r) => setTimeout(r, 50)); store.full = true; return {}; }, hub, job: async () => null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => null, log: () => undefined });
    const run = await c.run(workflow, { input: { recording: { kind: "recording", id: "f/a.mp4" } } }, "person" as never);
    await vi.waitFor(() => {
      const last = events.filter((e): e is Extract<EngineEvent, { type: "workflow" }> => e.type === "workflow").at(-1);
      expect(last?.run.state).toBe("failed");
    });
    const items = events.flatMap((e) => (e.type === "workflow" && "item" in e && e.item ? [e.item as WorkflowItem] : []));
    const failed = items.filter((i) => i.state === "failed");
    expect(failed.length).toBeGreaterThan(0);
    expect(failed[0]!.error).toMatch(/^The run's record couldn't be written: The disk is full/);
    // Read as it ended, not from its stale file, which still says running.
    expect((await c.get(run.id))?.state).toBe("failed");
    await c.stop();
  });
});
