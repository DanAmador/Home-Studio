import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { loadavg, tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { analyseCarveBands, carveProfile } from "@hyperframes/core/audio-carve";
import type { Experiment } from "@homestudio/contract";
import type { CompositionDetail } from "@homestudio/contract/api";
import { carveBands } from "../src/compositions/carve-bands";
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

/** Every file read and written through node, in order, while `on`: patched before the engine is imported, so its own reads are seen. */
const disk = await vi.hoisted(async () => {
  const seen = { on: false, ops: [] as { op: "read" | "write"; file: string }[] };
  const { createRequire, syncBuiltinESMExports } = await import("node:module");
  const fs = createRequire(import.meta.url)("node:fs") as Record<string, unknown> & { promises: Record<string, unknown> };
  const watch = (of: Record<string, unknown>, name: string, op: "read" | "write", at = 0) => {
    const real = of[name] as (...args: unknown[]) => unknown;
    of[name] = (...args: unknown[]) => {
      if (!seen.on) return real(...args);
      const one = { op, file: String(args[at]) };
      seen.ops.push(one);
      const done = real(...args);
      // A file that isn't there was not read.
      if (op === "read" && done instanceof Promise) done.catch(() => seen.ops.splice(seen.ops.indexOf(one), 1));
      return done;
    };
  };
  for (const name of ["readFile", "open"]) watch(fs.promises, name, "read");
  for (const name of ["readFileSync", "createReadStream"]) watch(fs, name, "read");
  for (const name of ["writeFile", "appendFile", "rm"]) watch(fs.promises, name, "write");
  for (const name of ["rename", "copyFile"]) watch(fs.promises, name, "write", 1);
  syncBuiltinESMExports();
  return seen;
});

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

describe("what an edit keeps in memory", () => {
  it("chooses the bands HyperFrames does, for any length of voice and any strength", () => {
    let seed = 1;
    const noise = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
    for (const length of [0, 100, 4096, 4097, 6143, 6144, 10_240, 100_000, 300_001]) {
      for (const [low, high] of [[0.021, 0.13], [0.05, 0.6], [0.3, 0.008]] as const) {
        const voice = Float32Array.from({ length }, (_, i) => 0.3 * Math.sin(i * low) + 0.2 * Math.sin(i * high) + 0.05 * noise());
        for (const strength of [0, 0.25, 0.8, 1]) {
          const profile = carveProfile(strength);
          expect(carveBands(voice, 48_000, profile), `${length} samples at ${strength}`).toEqual(analyseCarveBands(voice, 48_000, profile));
        }
      }
    }
    expect(carveBands(new Float32Array(9000), 48_000, carveProfile(0.8))).toEqual([]);
  });

  it("answers a file as it is now, whoever wrote it last", async () => {
    const files = new Store(await makeStore());
    const at = files.path("compositions/c/index.html");
    await files.writeText("compositions/c/index.html", "ours");
    expect(await files.readText("compositions/c/index.html")).toBe("ours");
    // As long as ours was, in the same file; once Windows' clock, which stands still for 16 ms at a time, says another time.
    await new Promise((r) => setTimeout(r, 40));
    await writeFile(at, "hand");
    expect(await files.readText("compositions/c/index.html")).toBe("hand");
    await rm(at);
    expect(await files.readText("compositions/c/index.html")).toBeNull();
    await files.writeText("compositions/c/index.html", "ours");
    expect(await files.readText("compositions/c/index.html")).toBe("ours");
  });
});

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

/**
 * A big edit as one is made by hand (editor-by-hand 844): 30 clips of a recording with their sound, music that ducks under
 * them, captions of their words, and a clip in a row above. Nearly every edit of it is a change of its sound too.
 */
describe("an edit of 30 clips, with ducked music, captions and a clip above", () => {
  const LIMIT = 300_000;
  const EDIT = "/api/compositions/edit";
  const CLIPS = 30;
  const LONG = 80;
  const media = new Map<string, Buffer>();
  const words = Array.from({ length: LONG * 2 }, (_, i) => ({ id: `w${i}`, text: `word${i}`, start: i / 2 + 0.05, end: i / 2 + 0.4 }));
  let engine: Engine;
  let store: string;

  const ok = async <T = CompositionDetail>(method: "GET" | "PUT" | "POST" | "PATCH", url: string, payload?: unknown, headers?: Record<string, string>) => {
    const res = await engine.app.inject({ method, url, payload: payload as never, headers });
    expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
    return res.json() as T;
  };

  beforeAll(async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "homestudio-big-edit-"));
    // A voice that stops between its words and is never twice as loud, over a tone that changes: ducking that is off by a clip shows.
    const said = `aevalsrc='(0.15+0.3*abs(sin(0.37*t)))*sin(2*PI*(180+90*sin(0.9*t))*t)*lt(mod(t,0.5),0.35)':s=48000:d=${LONG}`;
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=green:size=160x90:rate=30:duration=${LONG}`, "-f", "lavfi", "-i", said, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(dir, "talk.mp4")]);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "aevalsrc='0.4*sin(2*PI*220*t)*(0.6+0.4*sin(0.21*t))':s=48000:d=120", "-ac", "2", path.join(dir, "music.wav")]);
    for (const file of ["talk.mp4", "music.wav"]) media.set(file, await readFile(path.join(dir, file)));
    await rm(dir, { recursive: true });

    const made = await makeProducer();
    store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, transcriber: async () => ({ model: "none", words }) });
    await ok("POST", "/api/compositions", { name: "edit", shots: [], width: 160, height: 90 });
    await ok("POST", "/api/library/recordings?folder=clips&name=talk.mp4", media.get("talk.mp4"), { "content-type": "video/mp4" });
    const recordings = Array.from({ length: CLIPS + 1 }, (_, i) => ({ recording: "clips/talk.mp4", span: { from: i * 2.4 + 0.2, to: i * 2.4 + 2.2 + (i % 3) * 0.2 }, as: `c${i}`, sound: `v${i}` }));
    await vi.waitFor(async () => expect(existsSync(path.join(store, "library/clips/.meta/talk.mp4.transcript.json"))).toBe(true), { timeout: 60_000, interval: 200 });
    await ok("POST", `${EDIT}/recordings`, { recordings });
    let d = await ok("POST", `${EDIT}/audio/files?name=music.wav&track=9&start=0`, media.get("music.wav"), { "content-type": "audio/wav" });
    await ok("PATCH", `${EDIT}/audio/tracks/${d.audio.clips.find((c) => c.id === "v0")!.track}`, { voice: true });
    await ok("PATCH", `${EDIT}/audio/tracks/9`, { duck: true });
    d = await ok("POST", `${EDIT}/lift`, { slots: [`c${CLIPS}`], at: 10 });
    expect(d.shotsInOrder).toHaveLength(CLIPS);
    expect(d.above).toHaveLength(1);
    expect(JSON.stringify(d.captions)).toContain("word40");
    expect(await readFile(path.join(store, "compositions/edit/index.html"), "utf8")).toContain("data-fx-carve");
  }, LIMIT);

  afterAll(() => engine?.close(), LIMIT);

  const undo = () => ok("POST", `${EDIT}/undo`);
  /** The five edits by hand, each near the start, so everything after it moves. Every `round` is another edit: one made before, and undone, would find its ducking kept. */
  const EDITS: Record<string, (d: CompositionDetail, round?: number) => Promise<CompositionDetail>> = {
    trim: (d, round = 0) => ok("PUT", `${EDIT}/scenes/c4/length`, { seconds: d.shotsInOrder.find((s) => s.slot === "c4")!.seconds - 0.4 - round / 10 }),
    move: (d, round = 0) => ok("PUT", `${EDIT}/order`, { slots: [`c${5 + round}`, ...d.shotsInOrder.map((s) => s.slot).filter((s) => s !== `c${5 + round}`)] }),
    delete: (_, round = 0) => ok("POST", `${EDIT}/delete`, { slots: [`c${6 + round}`] }),
    split: (_, round = 0) => ok("POST", `${EDIT}/scenes/c${7 + round}/split`, { at: 1 }),
    add: (_, round = 0) => ok("POST", `${EDIT}/recordings`, { after: "c3", recordings: [{ recording: "clips/talk.mp4", span: { from: 30.3 + round / 5, to: 32 + round / 5 }, as: "new", sound: "new-voice" }] }),
  };
  /** Said past vitest, which keeps what a passing test prints to itself. */
  const say = (line: string) => process.stderr.write(`${line}\n`);

  /** Files each edit read before 844, and how many of them again with nothing written in between. */
  const BEFORE: Record<string, [reads: number, again: number]> = { trim: [426, 281], move: [413, 271], delete: [409, 268], split: [436, 289], add: [755, 577] };

  it("reads no file twice without a write in between", async () => {
    const again: Record<string, string[]> = {};
    for (const [name, make] of Object.entries(EDITS)) {
      const d = await ok("GET", EDIT);
      disk.ops.length = 0;
      disk.on = true;
      try {
        await make(d);
      } finally {
        disk.on = false;
      }
      const ops = disk.ops.filter((o) => o.file.startsWith(store));
      const reads = ops.filter((o) => o.op === "read").length;
      // The edit's own writes were seen, so its reads were too.
      expect(ops.some((o) => o.op === "write" && o.file.includes("index.html")), name).toBe(true);
      expect(reads, name).toBeGreaterThan(0);
      again[name] = readTwice(ops);
      say(`${name}: ${reads} files read (before 844: ${BEFORE[name]![0]}), ${again[name].length} again with no write in between (before: ${BEFORE[name]![1]})`);
      await undo();
    }
    expect(again).toEqual({ trim: [], move: [], delete: [], split: [], add: [] });
  }, LIMIT);

  it("ducks the music as when it is all worked out again", async () => {
    const index = () => readFile(path.join(store, "compositions/edit/index.html"), "utf8");
    const DUCKED = /\sdata-(?:fx-carve|fx-chain|automation)="[^"]*"/g;
    const ducking = (html: string) => html.match(DUCKED);
    // The mix with nothing kept: its own modules, on a copy that has lost its ducking.
    vi.resetModules();
    const { mixIn } = await import("../src/compositions/audio");
    const { CompositionFolders: Folders } = await import("../src/compositions/record");
    const { Store: Files } = await import("../src/store");
    const { ProducerFiles: Producers } = await import("../src/producer-files");
    const reworked = async (html: string) => {
      const root = await makeStore();
      await cp(path.join(store, "compositions/edit"), path.join(root, "compositions/edit"), { recursive: true });
      await writeFile(path.join(root, "compositions/edit/index.html"), html.replace(DUCKED, ""));
      const files = new Files(root);
      const io = new Folders(files, () => null, new Producers(files), "ffmpeg", async () => ({}) as CompositionDetail);
      io.unmixed.add("edit");
      await mixIn(io, "edit");
      return ducking(await readFile(path.join(root, "compositions/edit/index.html"), "utf8"));
    };
    for (const [name, make] of Object.entries(EDITS)) {
      const before = ducking(await index());
      await make(await ok("GET", EDIT));
      const html = await index();
      const now = ducking(html);
      expect(now, name).toHaveLength(3);
      // A split changes nothing that is heard; the others do.
      if (name !== "split") expect(now, name).not.toEqual(before);
      expect(now, name).toEqual(await reworked(html));
      await undo();
      expect(ducking(await index()), `${name} undone`).toEqual(before);
    }
  }, LIMIT);

  it("takes an edit back whole when a sound it changes can't be read", async () => {
    const at = (rel: string) => path.join(store, "compositions/edit", rel);
    const page = await readFile(at("index.html"), "utf8");
    const record = await readFile(at("composition.json"), "utf8");
    const voice = at((await ok("GET", EDIT)).audio.clips.find((c) => c.id === "v4")!.src);
    const bytes = await readFile(voice);
    await writeFile(voice, "no sound");
    const refused = await engine.app.inject({ method: "PUT", url: `${EDIT}/scenes/c4/length`, payload: { seconds: 1 } });
    await writeFile(voice, bytes);
    expect(refused.statusCode, refused.body).toBe(400);
    expect(await readFile(at("index.html"), "utf8")).toBe(page);
    expect(await readFile(at("composition.json"), "utf8")).toBe(record);
    // The next edit goes through.
    await EDITS.trim!(await ok("GET", EDIT));
    await undo();
  }, LIMIT);

  // Alone, in a step of its own (ci.yml): beside other test files every time is false.
  it.runIf(process.env.HOMESTUDIO_TIMED === "1")("is saved in under 0.3 seconds", async () => {
    const slow = Number(process.env.HOMESTUDIO_HAND_SLOW || 1);
    if (!(slow > 0)) throw new Error(`HOMESTUDIO_HAND_SLOW=${process.env.HOMESTUDIO_HAND_SLOW} isn't a number above 0.`);
    const took: Record<string, number[]> = {};
    // The edits by turns, so a moment the machine is busy falls on all of them.
    for (let round = 1; round <= 7; round++) {
      for (const [name, make] of Object.entries(EDITS)) {
        const d = await ok("GET", EDIT);
        const from = performance.now();
        await make(d, round);
        (took[name] ??= []).push(Math.round(performance.now() - from));
        await undo();
      }
    }
    const medians = Object.entries(took).map(([name, times]) => ({ name, median: [...times].sort((a, b) => a - b)[3]! }));
    for (const { name, median } of medians) say(`${name}: median ${median} ms of ${took[name]!.join(" ")}`);
    say(`load ${loadavg().map((n) => n.toFixed(1)).join(" ")}, limit ${300 * slow} ms`);
    for (const { name, median } of medians) expect(median, name).toBeLessThan(300 * slow);
  }, LIMIT);
});

/** The files read again though nothing wrote them since they were last read. */
function readTwice(ops: typeof disk.ops): string[] {
  const read = new Set<string>();
  const again: string[] = [];
  for (const { op, file } of ops) {
    if (op === "write") read.delete(file);
    else if (read.has(file)) again.push(file);
    else read.add(file);
  }
  return again;
}
