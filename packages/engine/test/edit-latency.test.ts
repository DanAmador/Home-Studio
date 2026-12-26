import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Experiment } from "@homestudio/contract";
import type { CompositionDetail } from "@homestudio/contract/api";
import { CompositionFolders } from "../src/compositions/record";
import type { ResolvedProducer } from "../src/config";
import { resolveConfig } from "../src/config";
import { git } from "../src/git";
import { Outdated } from "../src/outdated";
import { ProducerFiles } from "../src/producer-files";
import { createEngine, type Engine } from "../src/server";
import { Store } from "../src/store";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * What an edit's answer no longer waits on: each scene's linked footage reading every experiment again, an outdated
 * shot asked of git again, and its read waiting for the edit to be kept (it reads while the edit lands, and answers
 * once it has).
 */

/** Runs `read` with no git on the PATH: whatever it answers is answered without asking git. */
async function withoutGit<T>(read: () => Promise<T>): Promise<T> {
  const was = process.env.PATH;
  process.env.PATH = "";
  try {
    return await read();
  } finally {
    process.env.PATH = was;
  }
}

describe("a producer's experiments, as reads that only look see them", () => {
  const cover: Experiment = { recipe: "cover", cases: [{ name: "a-home-run", set: { fatDrop: 12 } }] };
  let files: ProducerFiles;

  beforeEach(async () => {
    files = new ProducerFiles(new Store(await makeStore()));
    await files.saveExperiment("arcade", "cover-proof", cover);
  });

  it("are one read shared by asks at once, never changed by a copy handed out, and read again after a save", async () => {
    const [one, two] = await Promise.all([files.experimentsSeen("arcade"), files.experimentsSeen("arcade")]);
    expect(one).toBe(two);
    expect(one.get("cover-proof")).toEqual(cover);
    const copy = await files.experiments("arcade");
    copy.get("cover-proof")!.cases![0]!.set.fatDrop = 99;
    expect((await files.experimentsSeen("arcade")).get("cover-proof")).toEqual(cover);
    await files.saveExperiment("arcade", "cover-proof", { ...cover, recipe: "cover-2" });
    expect((await files.experimentsSeen("arcade")).get("cover-proof")!.recipe).toBe("cover-2");
  });
});

describe("an outdated shot's answer", () => {
  let repo: string;
  let producer: ResolvedProducer;
  let commit: string;

  beforeEach(async () => {
    repo = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-outdated-")));
    await git(repo, ["init", "-q", "-b", "main"]);
    await writeFile(path.join(repo, "Recipe.cs"), "class Recipe {}\n");
    await git(repo, ["add", "-A"]);
    await git(repo, ["commit", "-q", "-m", "Recipe"]);
    commit = (await git(repo, ["rev-parse", "HEAD"])).trim();
    producer = { id: "t", path: repo, settings: {} } as unknown as ResolvedProducer;
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("is kept while the recipe's file and the repo's index stay as they were, and asked again once either changes", async () => {
    // Kept no time at all: only the files' identity keeps an answer.
    const outdated = new Outdated(0);
    const why = () => outdated.why(producer, { recipe: "Recipe.cs", commit }, "Recipe.cs");
    expect(await why()).toBeNull();
    await writeFile(path.join(repo, "Recipe.cs"), "class Recipe { int x; }\n");
    // Not told for want of git: not kept, though the file stays as it is.
    expect(await withoutGit(why)).toBeNull();
    expect(await why()).toMatch(/Changed since it was filmed at .*Recipe\.cs/);
    // Told: kept while the file stays as it is.
    expect(await withoutGit(why)).toMatch(/Recipe\.cs/);
    await writeFile(path.join(repo, "Recipe.cs"), "class Recipe {}\n");
    expect(await why()).toBeNull();
    // A folder's paths are kept only for the TTL: a change deep inside doesn't show on the folder.
    const folder = { ...producer, settings: { appPaths: ["."] } } as unknown as ResolvedProducer;
    await writeFile(path.join(repo, "Recipe.cs"), "class Recipe { int y; }\n");
    expect(await outdated.why(folder, { recipe: "Recipe.cs", commit }, "Recipe.cs")).toMatch(/Recipe\.cs/);
    expect(await withoutGit(() => outdated.why(folder, { recipe: "Recipe.cs", commit }, "Recipe.cs"))).toBeNull();
  });
});

describe("a change's edit, landing while it reads what it answers with", () => {
  let io: CompositionFolders;
  let root: string;
  const write = (file: string, text: string) => io.store.writeText(io.rel("c", file), text);
  const logged = async () => (await io.edits.log("c")).map((e) => e.label);
  const reads: string[] = [];

  beforeEach(async () => {
    root = await makeStore();
    const store = new Store(root);
    await store.ensure();
    reads.length = 0;
    // What a change answers with: here, where its edits stand as it reads them.
    const read = async (name: string) => {
      reads.push("read");
      return { name, history: { head: await io.edits.head(name) } } as unknown as CompositionDetail;
    };
    io = new CompositionFolders(store, () => null, new ProducerFiles(store), "ffmpeg", read);
  });

  it("reads while the edit is kept, its history saying the edit, and answers once the edit and what follows it have landed", async () => {
    io.afterEdit = async (name) => {
      await new Promise((r) => setTimeout(r, 30));
      reads.push(`followed ${name}`);
    };
    const answer = await io.one("c", async () => {
      await write("index.html", "<p>1</p>");
      return io.editRead("c", "Composition: c, one");
    });
    const [entry] = await io.edits.log("c");
    expect(entry).toMatchObject({ kind: "edit", label: "one", files: ["index.html"] });
    expect(answer.history!.head).toBe(entry!.id);
    // The read started before what holds it followed, and the change answered after.
    expect(reads).toEqual(["read", "followed c"]);
    // Kept in the composition's edit log, not in git.
    expect(existsSync(path.join(root, ".git"))).toBe(false);
  });

  it("fails the change when its edit can't be kept, and runs the next one after", async () => {
    // The log can't be written while a folder stands where it goes.
    await mkdir(path.join(root, "compositions", "c", "edits.jsonl"), { recursive: true });
    const failed = io.one("c", async () => {
      await write("a.html", "a");
      return io.editRead("c", "Composition: c, a");
    });
    const next = io.one("c", async () => {
      await rm(path.join(root, "compositions", "c", "edits.jsonl"), { recursive: true });
      await write("a.html", "a again");
      return io.editRead("c", "Composition: c, a again");
    });
    await expect(failed).rejects.toThrow(/EISDIR|edits\.jsonl/);
    const answer = await next;
    expect(await logged()).toEqual(["a again"]);
    expect(answer.history!.head).toBe((await io.edits.log("c")).at(-1)!.id);
  });
});

describe("an edit's answer", () => {
  let engine: Engine;
  let store: string;

  beforeEach(async () => {
    const made = await makeProducer();
    await writeFile(path.join(made.shots, "alpha", "manifest.json"), JSON.stringify(manifest({ frames: 90 })));
    store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
  });

  afterEach(async () => {
    await engine.close();
  });

  it("says the edit it made is where the history stands, and Undo takes it back", async () => {
    const json = async (method: "POST" | "PUT" | "PATCH", url: string, payload?: unknown) => {
      const res = await engine.app.inject({ method, url, payload: payload as never });
      expect(res.statusCode, res.body).toBeLessThan(300);
      return res.json() as CompositionDetail & { composition?: CompositionDetail };
    };
    await json("POST", "/api/compositions", { name: "cut", shots: [{ producer: "t", shot: "alpha" }, { producer: "t", shot: "alpha" }] });
    const cue = { id: "late", kind: "caption", start: 1.5, duration: 0.5, text: "late", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null };
    const slot = (await json("PUT", "/api/compositions/cut/cues", { slot: "alpha", cue })).shotsInOrder[0]!.slot;
    const retimed = await json("PATCH", "/api/compositions/cut/elements/times", { edits: [{ slot, id: "late", start: 1.2 }] });
    const last = async () => (await readFile(path.join(store, "compositions", "cut", "edits.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { id: string; label: string }).at(-1)!;
    expect(retimed.history!.head).toBe((await last()).id);
    expect((await last()).label).toBe("1 cue moved");
    expect(retimed.history!.undo).toBe("1 cue moved");
    const moved = await json("POST", `/api/compositions/cut/shots/${slot}/move`, { to: 1 });
    expect(moved.history!.head).toBe((await last()).id);
    expect(moved.history!.undo).toBe(`${slot} moved`);
    const undone = (await json("POST", "/api/compositions/cut/undo")).composition!;
    expect(undone.history).toMatchObject({ undo: "1 cue moved", redo: `${slot} moved` });
    // Each change by the id it had when it was made, so a page knows which of its own it takes back or brings again.
    expect(undone.history).toMatchObject({ undoId: retimed.history!.undoId, redos: [{ id: moved.history!.undoId, label: `${slot} moved` }] });
  });
});
