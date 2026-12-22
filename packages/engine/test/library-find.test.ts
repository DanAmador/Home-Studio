import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Library } from "../src/library";
import type { Store } from "../src/store";
import type { Thumbnails } from "../src/thumbs";

/** Find it, the start re-check, and a folder add as a job with a count and a Cancel (ticket 711). Needs ffmpeg on PATH. */

let work: string;
const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);

beforeAll(async () => {
  work = await mkdtemp(path.join(tmpdir(), "hs-find-"));
});

async function fresh(names: string[]) {
  const dir = await mkdtemp(path.join(work, "case-"));
  const gig = path.join(dir, "gig");
  await mkdir(path.join(gig, "night-2"), { recursive: true });
  for (const [i, n] of names.entries()) ff("-f", "lavfi", "-i", `testsrc=size=64x64:rate=10:duration=${1 + i * 0.5}`, "-pix_fmt", "yuv420p", path.join(gig, n));
  const warned: string[] = [];
  let changes = 0;
  const store = { path: (p: string) => path.join(dir, "store", p), ignore: async () => undefined } as unknown as Store;
  const library = new Library({ store, ffmpeg: "ffmpeg", thumbs: {} as Thumbnails, cacheDir: path.join(dir, "cache"), changed: () => void changes++, warn: (m) => warned.push(m), usedBy: async () => [] });
  return { dir, gig, library, warned, changes: () => changes };
}

describe("Find it", () => {
  it("re-points every recording of a moved folder, by name and size, for a folder and for one file", async () => {
    const t = await fresh(["a.mp4", "b.mp4", "night-2/c.mp4"]);
    const brought = await t.library.bringFolder(t.gig, "gig", true, "ui");
    expect(brought.added).toHaveLength(3);
    const moved = path.join(t.dir, "renamed-gig");
    await rename(t.gig, moved);
    expect((await t.library.list()).folders[0]!.recordings.every((r) => r.missing)).toBe(true);
    expect(await t.library.recheckMissing()).toBe(3);
    expect(t.warned.join()).toMatch(/3 linked recordings are missing/);

    // One file first.
    const one = await t.library.findIt(moved, { recording: "gig/a.mp4" });
    expect(one.found.map((f) => [f.recording, f.by])).toEqual([["gig/a.mp4", "name and size"]]);
    expect((await t.library.read("gig/a.mp4")).missing).toBe(false);
    expect((await t.library.read("gig/b.mp4")).missing).toBe(true);

    // Then the rest of the folder, from one walk.
    const rest = await t.library.findIt(moved, { folder: "gig" });
    expect(rest.found.map((f) => f.recording).sort()).toEqual(["gig/b.mp4", "gig/c.mp4"]);
    expect(rest.missing).toEqual([]);
    const real = await realpath(moved);
    const all = (await t.library.list()).folders[0]!.recordings;
    expect(all.map((r) => r.missing)).toEqual([false, false, false]);
    expect(all.every((r) => r.linked?.startsWith(real))).toBe(true);
    expect(await t.library.recheckMissing()).toBe(0);
  });

  it("does not take a file of the same name and another size, and says so", async () => {
    const t = await fresh(["a.mp4"]);
    await t.library.bringFolder(t.gig, "gig", false, "ui");
    const elsewhere = path.join(t.dir, "elsewhere");
    await mkdir(elsewhere);
    await rm(path.join(t.gig, "a.mp4"));
    await writeFile(path.join(elsewhere, "a.mp4"), "not the same bytes");
    const res = await t.library.findIt(elsewhere, { folder: "gig" });
    expect(res.found).toEqual([]);
    expect(res.missing[0]).toMatchObject({ recording: "gig/a.mp4" });
    expect(res.missing[0]!.why).toMatch(/not at the size/);
  });

  it("matches by name alone a recording linked before sizes were kept", async () => {
    const t = await fresh(["a.mp4"]);
    await t.library.bringFolder(t.gig, "gig", false, "ui");
    const info = path.join(t.dir, "store", "library", "gig", ".meta", "a.mp4.info.json");
    const kept = JSON.parse(await readFile(info, "utf8")) as Record<string, unknown>;
    delete kept.size;
    await writeFile(info, JSON.stringify(kept));
    const moved = path.join(t.dir, "moved");
    await rename(t.gig, moved);
    const res = await t.library.findIt(moved, { folder: "gig" });
    expect(res.found[0]).toMatchObject({ recording: "gig/a.mp4", by: "name" });
  });
});

describe("A folder add as a job", () => {
  const until = async (f: () => boolean) => {
    for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 25));
  };

  it("shows n of m while it runs and finishes with the result", async () => {
    const t = await fresh(["a.mp4", "b.mp4", "c.mp4"]);
    const seen: string[] = [];
    const job = t.library.startFolderJob(t.gig, "gig", false, "ui");
    await until(() => {
      const p = t.library.folderJob(job.id).progress;
      if (p.total !== null) seen.push(`${p.phase} ${p.done}/${p.total}`);
      return t.library.folderJob(job.id).state !== "running";
    });
    const done = t.library.folderJob(job.id);
    expect(done.state).toBe("done");
    expect(done.result?.added).toHaveLength(3);
    expect(done.progress).toEqual({ phase: "adding", done: 3, total: 3 });
  });

  it("stops on Cancel: what was added stays, the rest is not added", async () => {
    const t = await fresh(["a.mp4", "b.mp4", "c.mp4", "d.mp4"]);
    const stop = new AbortController();
    const result = await t.library.bringFolder(t.gig, "gig", false, "ui", { signal: stop.signal, onProgress: (p) => p.phase === "adding" && p.done === 2 && stop.abort() });
    expect(result.cancelled).toBe(true);
    expect(result.added).toHaveLength(2);
    expect((await t.library.list()).folders[0]!.recordings).toHaveLength(2);
    // Through the job: cancelled before it starts looking adds nothing.
    const job = t.library.startFolderJob(t.gig, "other", false, "ui");
    t.library.cancelFolderJob(job.id);
    await until(() => t.library.folderJob(job.id).state !== "running");
    expect(t.library.folderJob(job.id).state).toBe("cancelled");
    expect(t.library.folderJob(job.id).result?.added).toEqual([]);
    expect(() => t.library.cancelFolderJob("nope")).toThrow(/no folder add/);
  });
});
