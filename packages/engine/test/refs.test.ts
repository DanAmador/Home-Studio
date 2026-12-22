import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { clearLeftoverRefs, linkRefs, missingRefs, refsIn, resolveRef, type RefRoots } from "../src/refs";

/** The three places a reference may point (ADR 0005): a producer's shots, the library, another composition. */
let base: string;
let roots: RefRoots;
let folder: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-refs-")));
  await mkdir(path.join(base, "shots", "exp", "a"), { recursive: true });
  await writeFile(path.join(base, "shots", "exp", "a", "clip.mp4"), "clip a");
  await mkdir(path.join(base, "library", "devlog"), { recursive: true });
  await writeFile(path.join(base, "library", "devlog", "mic.wav"), "mic");
  await mkdir(path.join(base, "compositions", "other", "audio"), { recursive: true });
  await writeFile(path.join(base, "compositions", "other", "audio", "boom.mp3"), "boom");
  await writeFile(path.join(base, "secret.txt"), "secret");
  folder = path.join(base, "compositions", "mine");
  await mkdir(path.join(folder, "compositions"), { recursive: true });
  roots = {
    shots: (producer) => (producer === "t" ? path.join(base, "shots") : null),
    library: () => path.join(base, "library"),
    composition: (name) => (name === path.basename(name) && name !== ".." ? path.join(base, "compositions", name) : null),
  };
});

describe("a reference", () => {
  it("names a producer's shot file, a library file or another composition's file where it is kept", async () => {
    expect(await resolveRef(roots, "refs/shots/t/exp/a/clip.mp4")).toBe(path.join(base, "shots", "exp", "a", "clip.mp4"));
    expect(await resolveRef(roots, "refs/library/devlog/mic.wav")).toBe(path.join(base, "library", "devlog", "mic.wav"));
    expect(await resolveRef(roots, "refs/composition/other/audio/boom.mp3")).toBe(path.join(base, "compositions", "other", "audio", "boom.mp3"));
  });

  it("stays in its own root: no climbing out, no link out, no producer or kind it doesn't know", async () => {
    await symlink(path.join(base, "secret.txt"), path.join(base, "library", "link.txt"));
    for (const ref of [
      "refs/shots/t/../secret.txt",
      "refs/shots/t/exp/../../secret.txt",
      "refs/library/../secret.txt",
      "refs/library/link.txt",
      "refs/composition/../secret.txt",
      "refs/composition/other/../../secret.txt",
      "refs/shots/nobody/exp/a/clip.mp4",
      "refs/elsewhere/secret.txt",
      "refs/shots/t/exp/a/missing.mp4",
      "refs/shots/t",
      "shots/t/exp/a/clip.mp4",
    ]) {
      expect(await resolveRef(roots, ref), ref).toBeNull();
    }
  });

  it("is found in a file wherever it is written, with its segments decoded", () => {
    const html = `<video src="refs/shots/t/exp/a/clip.mp4"></video><script src='refs/library/my%20devlog/a.js'></script> url(refs/library/b.png) refs/ nothing`;
    expect(refsIn(html)).toEqual(["refs/shots/t/exp/a/clip.mp4", "refs/library/my devlog/a.js", "refs/library/b.png"]);
  });
});

describe("linking references in for a run", () => {
  const scene = (src: string) => writeFile(path.join(folder, "compositions", "s.html"), `<template><video src="${src}"></video></template>`);

  it("links a media file into refs/ while it runs and takes the link, and the folders it made, out after", async () => {
    await scene("refs/shots/t/exp/a/clip.mp4");
    const unlink = await linkRefs(folder, roots);
    const link = path.join(folder, "refs", "shots", "t", "exp", "a", "clip.mp4");
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readlink(link)).toBe(path.join(base, "shots", "exp", "a", "clip.mp4"));
    expect(await readFile(link, "utf8")).toBe("clip a");
    await unlink();
    expect(existsSync(path.join(folder, "refs"))).toBe(false);
  });

  it("links a recording's film script, which sits in the library folder's .meta (a dot-folder), and takes it and the folders out after", async () => {
    await mkdir(path.join(base, "library", "devlog", ".meta"), { recursive: true });
    await writeFile(path.join(base, "library", "devlog", ".meta", "mic.wav.film.js"), "window.__homestudioFilms = {};");
    const ref = "refs/library/devlog/.meta/mic.wav.film.js";
    expect(await resolveRef(roots, ref)).toBe(path.join(base, "library", "devlog", ".meta", "mic.wav.film.js"));
    await writeFile(path.join(folder, "compositions", "s.html"), `<template><script src="${ref}"></script><script src="refs/composition/mine/shots/s/data.js"></script></template>`);
    const unlink = await linkRefs(folder, roots);
    const link = path.join(folder, ref);
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readFile(link, "utf8")).toBe("window.__homestudioFilms = {};");
    await unlink();
    expect(existsSync(path.join(folder, "refs"))).toBe(false);
  });

  it("links only what the files name, and never a sub-composition's HTML", async () => {
    await writeFile(path.join(base, "library", "scene.html"), "<template></template>");
    await scene("refs/library/devlog/mic.wav");
    await writeFile(path.join(folder, "index.html"), `<div data-composition-src="refs/library/scene.html"></div>`);
    const unlink = await linkRefs(folder, roots);
    expect(existsSync(path.join(folder, "refs", "library", "devlog", "mic.wav"))).toBe(true);
    expect(existsSync(path.join(folder, "refs", "library", "scene.html"))).toBe(false);
    expect(existsSync(path.join(folder, "refs", "shots"))).toBe(false);
    await unlink();
  });

  it("leaves a real file in refs/ where it is, and a link two runs share until the last one ends", async () => {
    await scene("refs/library/devlog/mic.wav");
    await mkdir(path.join(folder, "refs", "library"), { recursive: true });
    await writeFile(path.join(folder, "refs", "library", "own.txt"), "mine");
    const one = await linkRefs(folder, roots);
    const two = await linkRefs(folder, roots);
    const link = path.join(folder, "refs", "library", "devlog", "mic.wav");
    await one();
    expect(existsSync(link)).toBe(true);
    await two();
    expect(existsSync(link)).toBe(false);
    expect(await readFile(path.join(folder, "refs", "library", "own.txt"), "utf8")).toBe("mine");
    expect(existsSync(path.join(folder, "refs", "library", "devlog"))).toBe(false);
  });

  it("puts another composition's scene files in as real files for the run (HomeStudio#115), and links what they refer to in turn", async () => {
    const other = path.join(base, "compositions", "other");
    await mkdir(path.join(other, "compositions"), { recursive: true });
    await mkdir(path.join(other, "shots", "x"), { recursive: true });
    await writeFile(path.join(other, "shots", "x", "data.js"), "data");
    await writeFile(path.join(other, "compositions", "x.html"), `<template><video src="refs/shots/t/exp/a/clip.mp4"></video><script src="refs/composition/other/shots/x/data.js"></script></template>`);
    await writeFile(path.join(folder, "compositions", "s.html"), `<template><div data-composition-src="refs/composition/other/compositions/x.html"></div><audio src="refs/composition/other/audio/boom.mp3"></audio></template>`);
    const unlink = await linkRefs(folder, roots);
    const scene = path.join(folder, "refs", "composition", "other", "compositions", "x.html");
    expect((await lstat(scene)).isFile()).toBe(true);
    expect(await readFile(scene, "utf8")).toContain("clip.mp4");
    expect((await lstat(path.join(folder, "refs", "shots", "t", "exp", "a", "clip.mp4"))).isSymbolicLink()).toBe(true);
    expect(await readFile(path.join(folder, "refs", "composition", "other", "shots", "x", "data.js"), "utf8")).toBe("data");
    expect(await readFile(path.join(folder, "refs", "composition", "other", "audio", "boom.mp3"), "utf8")).toBe("boom");
    await unlink();
    expect(existsSync(path.join(folder, "refs"))).toBe(false);
    expect(existsSync(path.join(other, "compositions", "x.html"))).toBe(true);
  });

  it("does nothing for a composition that refers to nothing", async () => {
    await writeFile(path.join(folder, "index.html"), "<html></html>");
    await (await linkRefs(folder, roots))();
    expect(existsSync(path.join(folder, "refs"))).toBe(false);
  });
});

describe("links left by a run that never ended", () => {
  /** A run that linked in and was stopped with the engine: nothing ever called what takes its links out. */
  const abandonedRun = async () => {
    await mkdir(path.join(folder, "compositions"), { recursive: true });
    await mkdir(path.join(base, "compositions", "other", "compositions"), { recursive: true });
    await writeFile(path.join(base, "compositions", "other", "compositions", "x.html"), "<template>x</template>");
    await writeFile(
      path.join(folder, "compositions", "s.html"),
      `<template><video src="refs/shots/t/exp/a/clip.mp4"></video><audio src="refs/library/devlog/mic.wav"></audio><div data-composition-src="refs/composition/other/compositions/x.html"></div></template>`,
    );
    await linkRefs(folder, roots);
  };

  it("are taken out when the engine starts, with the copies of another composition's scene files and the folders they made", async () => {
    await abandonedRun();
    expect(existsSync(path.join(folder, "refs", "shots", "t", "exp", "a", "clip.mp4"))).toBe(true);
    await clearLeftoverRefs(path.join(base, "compositions"), roots);
    expect(existsSync(path.join(folder, "refs"))).toBe(false);
    expect(existsSync(path.join(base, "shots", "exp", "a", "clip.mp4"))).toBe(true);
    expect(existsSync(path.join(base, "compositions", "other", "compositions", "x.html"))).toBe(true);
  });

  it("leaves a real file in refs/ where it is, even beside a link and even one that looks like a scene copy", async () => {
    await abandonedRun();
    await writeFile(path.join(folder, "refs", "library", "own.txt"), "mine");
    await writeFile(path.join(folder, "refs", "composition", "other", "compositions", "mine.html"), "<template>mine</template>");
    await writeFile(path.join(folder, "refs", "composition", "other", "compositions", "x.html"), "<template>edited</template>");
    await clearLeftoverRefs(path.join(base, "compositions"), roots);
    expect(await readFile(path.join(folder, "refs", "library", "own.txt"), "utf8")).toBe("mine");
    expect(existsSync(path.join(folder, "refs", "composition", "other", "compositions", "mine.html"))).toBe(true);
    expect(await readFile(path.join(folder, "refs", "composition", "other", "compositions", "x.html"), "utf8")).toBe("<template>edited</template>");
    expect(existsSync(path.join(folder, "refs", "shots"))).toBe(false);
    expect(existsSync(path.join(folder, "refs", "library", "devlog"))).toBe(false);
  });

  it("does nothing to a store with no compositions, or a composition with no refs/", async () => {
    await clearLeftoverRefs(path.join(base, "nowhere"), roots);
    await clearLeftoverRefs(path.join(base, "compositions"), roots);
    expect(existsSync(path.join(folder, "refs"))).toBe(false);
  });
});

describe("an engine starting after one stopped mid-run", () => {
  it("takes the links that run left out of every composition's refs/, and leaves a real file there", async () => {
    const { createEngine } = await import("../src/server");
    const { resolveConfig } = await import("../src/config");
    const { FakeProducer } = await import("./fake-producer");
    const { makeProducer, makeStore } = await import("./fixtures");
    const made = await makeProducer();
    const store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, {});
    const options = { config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null };
    // A render of "mine" linked its clip in, and the engine stopped before it ended.
    const mine = path.join(store, "compositions", "mine");
    await mkdir(path.join(mine, "refs", "shots", "t", "x"), { recursive: true });
    await mkdir(path.join(store, "library"), { recursive: true });
    await writeFile(path.join(store, "library", "a.wav"), "a");
    await symlink(path.join(store, "library", "a.wav"), path.join(mine, "refs", "shots", "t", "x", "clip.mp4"));
    await writeFile(path.join(mine, "refs", "own.txt"), "mine");
    const engine = await createEngine(options);
    try {
      expect(existsSync(path.join(mine, "refs", "shots"))).toBe(false);
      expect(await readFile(path.join(mine, "refs", "own.txt"), "utf8")).toBe("mine");
      expect(existsSync(path.join(store, "library", "a.wav"))).toBe(true);
    } finally {
      await engine.close();
    }
  });
});

describe("missingRefs (710)", () => {
  it("names the recordings a folder plays that are not there, and not the ones that are", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "homestudio-missing-"));
    await mkdir(path.join(dir, "refs", "library", "Drive"), { recursive: true });
    await writeFile(path.join(dir, "refs", "library", "Drive", "here.mp4"), "x");
    await writeFile(path.join(dir, "index.html"), `<video src="refs/library/Drive/here.mp4"></video><video src="refs/library/Drive/gone.mp4"></video><video src="refs/shots/arcade/one/clip.mp4"></video>`);
    expect((await missingRefs(dir)).sort()).toEqual(["Drive/gone.mp4", "arcade/one"]);
    await rm(dir, { recursive: true, force: true });
  });
});
