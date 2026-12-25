import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PostFolderView, RenderRecord, SaveToFolderResult } from "@homestudio/contract/api";
import { Compositions } from "../src/compositions/compositions";
import { browseOf } from "../src/browse";
import { resolveConfig } from "../src/config";
import { listExports } from "../src/exports";
import { getPostFolder, PostFolderError, saveExportsToFolder, setPostFolder } from "../src/post-folder";
import { ProducerFiles } from "../src/producer-files";
import { createEngine, type Engine } from "../src/server";
import { Store } from "../src/store";
import { makeStore, UNITY } from "./fixtures";

const tempDirs: string[] = [];
const engines: Engine[] = [];

afterEach(async () => {
  while (engines.length > 0) await engines.pop()!.close();
  while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

async function makeTempDir(prefix = "hs-post-"): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

async function writeRender(
  rendersRoot: string,
  opts: { composition: string; format: string; id: string; bytes?: string; cut?: string; name?: string; startedAt?: string },
): Promise<void> {
  const dir = path.join(rendersRoot, opts.composition, opts.format, opts.id);
  await mkdir(dir, { recursive: true });
  const body = opts.bytes ?? `video-${opts.id}`;
  await writeFile(path.join(dir, "render.mp4"), body);
  const record: RenderRecord = {
    version: 1,
    id: opts.id,
    composition: opts.composition,
    label: null,
    file: "render.mp4",
    bytes: Buffer.byteLength(body),
    width: 1080,
    height: 1920,
    seconds: 12,
    quality: "delivery",
    format: opts.format,
    ...(opts.cut ? { cut: opts.cut } : {}),
    ...(opts.name ? { name: opts.name } : {}),
    shots: [],
    commits: { homestudio: null, producers: {} },
    hyperframes: "1.0.0",
    startedAt: opts.startedAt ?? "2026-12-25T10:00:00.000Z",
    renderSeconds: 4,
  };
  await writeFile(path.join(dir, "render.json"), JSON.stringify(record, null, 2));
}

describe("post folder (posting-queue 816)", () => {
  it("copies three approved exports as three videos and three text files with matching names, numbered in order", async () => {
    const storeRoot = await makeStore();
    tempDirs.push(path.dirname(storeRoot));
    const store = new Store(storeRoot);
    const rendersRoot = store.path("renders");
    const dest = await makeTempDir();

    const compositions = new Compositions(store, () => null, new ProducerFiles(store), "");
    await compositions.create({ name: "hook-a", title: "Hook A", shots: [], width: 1080, height: 1920 });
    await compositions.setDelivery("hook-a", {
      title: "Why coffee works",
      description: "First version of the morning hook.",
      tags: ["coffee", "morning routine", "#science"],
    });
    await compositions.create({ name: "hook-b", title: "Hook B", shots: [], width: 1080, height: 1920 });
    await compositions.setDelivery("hook-b", {
      title: "Why sleep beats coffee",
      description: "Second version with a colder open.",
      tags: ["sleep", "habits"],
    });
    await compositions.create({ name: "show-1", title: "Show 1", shots: [], width: 1080, height: 1920 });
    await compositions.setDelivery("show-1", {
      description: "From the live set.",
      tags: ["standup"],
    });

    await writeRender(rendersRoot, { composition: "hook-a", format: "9x16", id: "20261225-100000", bytes: "MP4-ONE", startedAt: "2026-12-25T10:00:00.000Z" });
    await writeRender(rendersRoot, { composition: "hook-b", format: "9x16", id: "20261225-100500", bytes: "MP4-TWO", startedAt: "2026-12-25T10:05:00.000Z" });
    await writeRender(rendersRoot, {
      composition: "show-1",
      format: "9x16",
      id: "20261225-101000",
      bytes: "MP4-THREE",
      cut: "cut-opener",
      name: "Opener crowd work",
      startedAt: "2026-12-25T10:10:00.000Z",
    });

    await setPostFolder(store, dest);
    const { exports: listed } = await listExports({
      root: rendersRoot,
      titles: new Map([
        ["hook-a", "Hook A"],
        ["hook-b", "Hook B"],
        ["show-1", "Show 1"],
      ]),
      jobs: [],
    });

    // Pass in a specific display order: hook-a, hook-b, show-1 cut.
    const byId = new Map(listed.map((e) => [e.id, e]));
    const ordered = [byId.get("hook-a/9x16/20261225-100000")!, byId.get("hook-b/9x16/20261225-100500")!, byId.get("show-1/9x16/20261225-101000")!];

    const result = await saveExportsToFolder({
      store,
      rendersRoot,
      exports: ordered,
      deliveryOf: (comp) => compositions.delivery(comp),
    });

    expect(result.folder).toBe(dest);
    expect(result.saved).toEqual([
      { id: "hook-a/9x16/20261225-100000", video: "01 - Why coffee works.mp4", caption: "01 - Why coffee works.txt", replaced: false },
      { id: "hook-b/9x16/20261225-100500", video: "02 - Why sleep beats coffee.mp4", caption: "02 - Why sleep beats coffee.txt", replaced: false },
      { id: "show-1/9x16/20261225-101000", video: "03 - Opener crowd work.mp4", caption: "03 - Opener crowd work.txt", replaced: false },
    ]);

    const files = (await readdir(dest)).sort();
    expect(files).toEqual([
      "01 - Why coffee works.mp4",
      "01 - Why coffee works.txt",
      "02 - Why sleep beats coffee.mp4",
      "02 - Why sleep beats coffee.txt",
      "03 - Opener crowd work.mp4",
      "03 - Opener crowd work.txt",
    ]);

    expect(await readFile(path.join(dest, "01 - Why coffee works.mp4"), "utf8")).toBe("MP4-ONE");
    expect(await readFile(path.join(dest, "01 - Why coffee works.txt"), "utf8")).toBe(
      "Why coffee works\n\nFirst version of the morning hook.\n\n#coffee #morningroutine #science\n",
    );
    expect(await readFile(path.join(dest, "02 - Why sleep beats coffee.mp4"), "utf8")).toBe("MP4-TWO");
    expect(await readFile(path.join(dest, "02 - Why sleep beats coffee.txt"), "utf8")).toBe(
      "Why sleep beats coffee\n\nSecond version with a colder open.\n\n#sleep #habits\n",
    );
    expect(await readFile(path.join(dest, "03 - Opener crowd work.mp4"), "utf8")).toBe("MP4-THREE");
    expect(await readFile(path.join(dest, "03 - Opener crowd work.txt"), "utf8")).toBe(
      "Opener crowd work\n\nFrom the live set.\n\n#standup\n",
    );
  });

  it("replaces its own pair when saving a newer export of the same clip, and never overwrites a file HomeStudio did not write", async () => {
    const storeRoot = await makeStore();
    tempDirs.push(path.dirname(storeRoot));
    const store = new Store(storeRoot);
    const rendersRoot = store.path("renders");
    const dest = await makeTempDir();

    // A pre-existing file in the folder that HomeStudio did NOT write.
    await writeFile(path.join(dest, "Foreign clip.mp4"), "DO-NOT-TOUCH-VIDEO");
    await writeFile(path.join(dest, "Foreign clip.txt"), "DO-NOT-TOUCH-TEXT");

    const compositions = new Compositions(store, () => null, new ProducerFiles(store), "");
    await compositions.create({ name: "clip-a", title: "Clip A", shots: [], width: 1080, height: 1920 });
    await compositions.setDelivery("clip-a", { title: "Hook test", description: "Take 1", tags: ["v1"] });
    await compositions.create({ name: "foreign-clip", title: "Foreign clip", shots: [], width: 1080, height: 1920 });
    await compositions.setDelivery("foreign-clip", { title: "Foreign clip", description: "From HomeStudio", tags: ["safe"] });

    await writeRender(rendersRoot, { composition: "clip-a", format: "9x16", id: "20261225-100000", bytes: "VIDEO-V1", startedAt: "2026-12-25T10:00:00.000Z" });
    await writeRender(rendersRoot, { composition: "foreign-clip", format: "9x16", id: "20261225-100100", bytes: "HS-VIDEO", startedAt: "2026-12-25T10:01:00.000Z" });

    await setPostFolder(store, dest);
    const read = async () =>
      (await listExports({
        root: rendersRoot,
        titles: new Map([
          ["clip-a", "Clip A"],
          ["foreign-clip", "Foreign clip"],
        ]),
        jobs: [],
      })).exports;

    // 1. First save of clip-a.
    const first = await saveExportsToFolder({
      store,
      rendersRoot,
      exports: [(await read()).find((e) => e.id === "clip-a/9x16/20261225-100000")!],
      deliveryOf: (comp) => compositions.delivery(comp),
    });
    expect(first.saved).toEqual([{ id: "clip-a/9x16/20261225-100000", video: "Hook test.mp4", caption: "Hook test.txt", replaced: false }]);
    expect(await readFile(path.join(dest, "Hook test.mp4"), "utf8")).toBe("VIDEO-V1");
    expect(await readFile(path.join(dest, "Hook test.txt"), "utf8")).toBe("Hook test\n\nTake 1\n\n#v1\n");

    // 2. Newer export of clip-a with updated caption replaces that pair in place.
    await compositions.setDelivery("clip-a", { title: "Hook test", description: "Take 2 tighter edit", tags: ["v2"] });
    await writeRender(rendersRoot, { composition: "clip-a", format: "9x16", id: "20261225-110000", bytes: "VIDEO-V2", startedAt: "2026-12-25T11:00:00.000Z" });
    const second = await saveExportsToFolder({
      store,
      rendersRoot,
      exports: [(await read()).find((e) => e.id === "clip-a/9x16/20261225-110000")!],
      deliveryOf: (comp) => compositions.delivery(comp),
    });
    expect(second.saved).toEqual([{ id: "clip-a/9x16/20261225-110000", video: "Hook test.mp4", caption: "Hook test.txt", replaced: true }]);
    expect(await readFile(path.join(dest, "Hook test.mp4"), "utf8")).toBe("VIDEO-V2");
    expect(await readFile(path.join(dest, "Hook test.txt"), "utf8")).toBe("Hook test\n\nTake 2 tighter edit\n\n#v2\n");

    // 3. Saving an export whose title matches a file HomeStudio did not write leaves the foreign files untouched.
    const third = await saveExportsToFolder({
      store,
      rendersRoot,
      exports: [(await read()).find((e) => e.id === "foreign-clip/9x16/20261225-100100")!],
      deliveryOf: (comp) => compositions.delivery(comp),
    });
    expect(third.saved).toEqual([{ id: "foreign-clip/9x16/20261225-100100", video: "Foreign clip-2.mp4", caption: "Foreign clip-2.txt", replaced: false }]);
    expect(await readFile(path.join(dest, "Foreign clip.mp4"), "utf8")).toBe("DO-NOT-TOUCH-VIDEO");
    expect(await readFile(path.join(dest, "Foreign clip.txt"), "utf8")).toBe("DO-NOT-TOUCH-TEXT");
    expect(await readFile(path.join(dest, "Foreign clip-2.mp4"), "utf8")).toBe("HS-VIDEO");
    expect(await readFile(path.join(dest, "Foreign clip-2.txt"), "utf8")).toBe("Foreign clip\n\nFrom HomeStudio\n\n#safe\n");
  });

  it("keeps a pair each for two renders of one clip, swaps their numbers without strays, and forgets a pair the owner deleted", async () => {
    const storeRoot = await makeStore();
    tempDirs.push(path.dirname(storeRoot));
    const store = new Store(storeRoot);
    const rendersRoot = store.path("renders");
    const dest = await makeTempDir();
    await writeRender(rendersRoot, { composition: "clip-a", format: "9x16", id: "20261225-100000", bytes: "OLD" });
    await writeRender(rendersRoot, { composition: "clip-a", format: "9x16", id: "20261225-110000", bytes: "NEW" });
    await writeRender(rendersRoot, { composition: "clip-b", format: "9x16", id: "20261225-120000", bytes: "OTHER" });
    await setPostFolder(store, dest);
    const { exports: listed } = await listExports({ root: rendersRoot, titles: new Map([["clip-a", "Hook"], ["clip-b", "Hook"]]), jobs: [] });
    const byBytes = (id: string) => listed.find((e) => e.id.endsWith(id))!;
    const save = (...ids: string[]) => saveExportsToFolder({ store, rendersRoot, exports: ids.map(byBytes), deliveryOf: async () => null });
    const videos = async () =>
      Object.fromEntries(await Promise.all((await readdir(dest)).filter((n) => n.endsWith(".mp4")).map(async (n) => [n, await readFile(path.join(dest, n), "utf8")])));

    // The owner posts and deletes clip-a's files; clip-b then takes the name.
    await save("100000");
    for (const name of await readdir(dest)) await rm(path.join(dest, name));
    await save("120000");
    expect(await videos()).toEqual({ "Hook.mp4": "OTHER" });
    // clip-a's old record of that name no longer lets it write over clip-b's pair.
    await save("110000");
    expect(await videos()).toEqual({ "Hook.mp4": "OTHER", "Hook-2.mp4": "NEW" });

    for (const name of await readdir(dest)) await rm(path.join(dest, name));
    await save("100000", "110000");
    expect(await videos()).toEqual({ "01 - Hook.mp4": "OLD", "02 - Hook.mp4": "NEW" });
    await save("110000", "100000");
    expect(await videos()).toEqual({ "01 - Hook.mp4": "NEW", "02 - Hook.mp4": "OLD" });
    expect((await readdir(dest)).length).toBe(4);
  });

  it("refuses in plain words and copies nothing when no folder is chosen or the chosen folder is gone", async () => {
    const storeRoot = await makeStore();
    tempDirs.push(path.dirname(storeRoot));
    const store = new Store(storeRoot);
    const rendersRoot = store.path("renders");
    await writeRender(rendersRoot, { composition: "clip-a", format: "9x16", id: "20261225-100000", bytes: "VIDEO-1" });
    const { exports: listed } = await listExports({ root: rendersRoot, titles: new Map([["clip-a", "Clip A"]]), jobs: [] });

    // No folder chosen yet.
    expect(await getPostFolder(store)).toEqual({ folder: null, exists: false });
    await expect(
      saveExportsToFolder({ store, rendersRoot, exports: listed, deliveryOf: async () => null }),
    ).rejects.toThrow(/No post folder is chosen/i);

    // Choose a folder, then delete it.
    const dest = await makeTempDir();
    await setPostFolder(store, dest);
    expect(await getPostFolder(store)).toEqual({ folder: dest, exists: true });
    await rm(dest, { recursive: true, force: true });
    expect(await getPostFolder(store)).toEqual({ folder: dest, exists: false });

    await expect(
      saveExportsToFolder({ store, rendersRoot, exports: listed, deliveryOf: async () => null }),
    ).rejects.toThrow(PostFolderError);
    await expect(
      saveExportsToFolder({ store, rendersRoot, exports: listed, deliveryOf: async () => null }),
    ).rejects.toThrow(/no longer there/i);
  });

  it("round-trips through the engine HTTP routes using real compositions, delivery and exports", async () => {
    const storeRoot = await makeStore();
    tempDirs.push(path.dirname(storeRoot));
    const dest = await makeTempDir();
    const engine = await createEngine({ config: resolveConfig({ port: 4710, store: storeRoot, producers: [] }, path.dirname(storeRoot)), adapters: UNITY, commitOf: async () => null });
    engines.push(engine);

    const headers = { host: "127.0.0.1:4710" };
    const createComp = await engine.app.inject({ method: "POST", url: "/api/compositions", headers, payload: { name: "tiktok-exp", title: "TikTok Experiment", shots: [], width: 1080, height: 1920 } });
    expect(createComp.statusCode).toBe(201);
    const setDel = await engine.app.inject({
      method: "PUT",
      url: "/api/compositions/tiktok-exp/delivery",
      headers,
      payload: { title: "Experiment 1", description: "Testing the new punchline.", tags: ["comedy", "experiment"] },
    });
    expect(setDel.statusCode).toBe(200);

    const rendersRoot = path.join(storeRoot, "renders");
    await writeRender(rendersRoot, { composition: "tiktok-exp", format: "9x16", id: "20261225-120000", bytes: "REAL-MP4" });

    // Before choosing a folder, save-to-folder says so in words (400).
    const before = await engine.app.inject({ method: "POST", url: "/api/exports/save-to-folder", headers, payload: { ids: ["tiktok-exp/9x16/20261225-120000"] } });
    expect(before.statusCode).toBe(400);
    expect(before.json<{ message: string }>().message).toMatch(/No post folder is chosen/i);

    // Choose the folder in Settings (PUT /api/post-folder).
    const putFolder = await engine.app.inject({ method: "PUT", url: "/api/post-folder", headers, payload: { folder: dest } });
    expect(putFolder.statusCode).toBe(200);
    expect(putFolder.json<PostFolderView>()).toEqual({ folder: dest, exists: true });

    const getFolder = await engine.app.inject({ method: "GET", url: "/api/post-folder", headers });
    expect(getFolder.statusCode).toBe(200);
    expect(getFolder.json<PostFolderView>()).toEqual({ folder: dest, exists: true });

    // Save to folder via POST /api/exports/save-to-folder.
    const saved = await engine.app.inject({ method: "POST", url: "/api/exports/save-to-folder", headers, payload: { ids: ["tiktok-exp/9x16/20261225-120000"] } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json<SaveToFolderResult>()).toEqual({
      folder: dest,
      saved: [{ id: "tiktok-exp/9x16/20261225-120000", video: "Experiment 1.mp4", caption: "Experiment 1.txt", replaced: false }],
    });
    expect(await readFile(path.join(dest, "Experiment 1.mp4"), "utf8")).toBe("REAL-MP4");
    expect(await readFile(path.join(dest, "Experiment 1.txt"), "utf8")).toBe("Experiment 1\n\nTesting the new punchline.\n\n#comedy #experiment\n");
  });

  it("offers iCloud Drive and Google Drive as places to start when choosing the folder", async () => {
    const home = await makeTempDir();
    const icloud = path.join(home, "Library", "Mobile Documents", "com~apple~CloudDocs");
    const drive = path.join(home, "Library", "CloudStorage", "GoogleDrive-me@example.com");
    await mkdir(icloud, { recursive: true });
    await mkdir(drive, { recursive: true });
    expect((await browseOf(undefined, "darwin", home))!.entries).toEqual([
      { name: "Home", path: home },
      { name: "iCloud Drive", path: icloud },
      { name: "Google Drive, me@example.com", path: drive },
    ]);
  });
});
