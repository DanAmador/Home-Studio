import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { QueueFiles, StoreBusy } from "../src/queue-files";
import { Store, StoreError } from "../src/store";
import { filmJob } from "./fake-producer";
import { makeStore } from "./fixtures";

let root: string;
let store: Store;
const quiet = { log: () => undefined };
const read = async (rel: string) => readFile(path.join(root, rel), "utf8");

beforeEach(async () => {
  root = await makeStore();
  store = new Store(root);
});

describe("QueueFiles.load", () => {
  it("answers an empty queue for a store that doesn't exist, and doesn't create it", async () => {
    const files = new QueueFiles(store, { port: 4710, ...quiet });
    expect(await files.load(50)).toEqual({ jobs: [], ended: [] });
    expect(store.exists()).toBe(false);
    expect(existsSync(root)).toBe(false);
  });

  it("refuses a jobs file that isn't version 1, saying to move it aside", async () => {
    await store.writeJson("queue/jobs.json", { version: 2, jobs: [] });
    const files = new QueueFiles(store, { port: 4710, ...quiet });
    await expect(files.load(50)).rejects.toThrow(StoreError);
    await expect(files.load(50)).rejects.toThrow(/move it aside/i);

    await store.writeJson("queue/jobs.json", { version: 1, jobs: "none" });
    await expect(files.load(50)).rejects.toThrow(/move it aside/i);
  });
});

describe("QueueFiles.load keeping failed renders", () => {
  const render = (id: string, state: "failed" | "done" | "cancelled") => ({ kind: "render", lane: "renders", id, state, composition: "c" }) as unknown as Parameters<QueueFiles["ended"]>[0];

  it("reads the last jobs that ended, and beyond them the newest failed renders up to the number asked", async () => {
    const files = new QueueFiles(store, { port: 4710, ...quiet });
    // Oldest first: three failed renders and a cancelled one, then films and renders that were done.
    for (const job of [render("f1", "failed"), render("c1", "cancelled"), render("f2", "failed"), filmJob({ id: "film-failed", state: "failed" }), render("f3", "failed")]) files.ended(job);
    for (let i = 0; i < 4; i++) files.ended(render(`done-${i}`, "done"));
    await files.flush();

    const plain = await files.load(3);
    expect(plain.ended.map((j) => j.id)).toEqual(["done-1", "done-2", "done-3"]);

    const kept = await files.load(3, 2);
    // The newest failed renders beyond the window, in history order, then the window. A failed film or a cancelled render isn't one.
    expect(kept.ended.map((j) => j.id)).toEqual(["f2", "f3", "done-1", "done-2", "done-3"]);
    expect((await files.load(3, 0)).ended.map((j) => j.id)).toEqual(["done-1", "done-2", "done-3"]);
  });

  it("doesn't count a failed render already in the window twice", async () => {
    const files = new QueueFiles(store, { port: 4710, ...quiet });
    files.ended(render("old", "failed"));
    files.ended(render("recent", "failed"));
    files.ended(render("done", "done"));
    await files.flush();
    // `recent` is in the window, so the one failed render allowed beyond it is `old`.
    expect((await files.load(2, 1)).ended.map((j) => j.id)).toEqual(["old", "recent", "done"]);
  });
});

describe("QueueFiles.saveJobs", () => {
  it("writes the live jobs the last save named, creating the store on that first write", async () => {
    const files = new QueueFiles(store, { port: 4710, ...quiet });
    const [a, b] = [filmJob({ id: "a", shot: "one" }), filmJob({ id: "b", shot: "two" })];
    files.saveJobs([a]);
    files.saveJobs([a, b]);
    await files.flush();

    expect(store.exists()).toBe(true);
    expect(JSON.parse(await read("queue/jobs.json"))).toEqual({ version: 1, jobs: [a, b] });
    // As every JSON file in the store: two-space indented, with a final newline.
    expect(await read("queue/jobs.json")).toBe(`${JSON.stringify({ version: 1, jobs: [a, b] }, null, 2)}\n`);
    expect(await files.load(50)).toEqual({ jobs: [a, b], ended: [] });
  });

  it("writes the jobs as they were when saved, not as the caller changed them since", async () => {
    const files = new QueueFiles(store, { port: 4710, ...quiet });
    const a = filmJob({ id: "a" });
    files.saveJobs([a]);
    a.state = "filming";
    await files.flush();
    expect((await files.load(50)).jobs).toMatchObject([{ id: "a", state: "queued" }]);
  });
});

describe("QueueFiles.ended", () => {
  it("appends one line per ended job, in order, and loads the last ones", async () => {
    const files = new QueueFiles(store, { port: 4710, ...quiet });
    const [a, b] = [filmJob({ id: "a", state: "done" }), filmJob({ id: "b", state: "failed" })];
    files.ended(a);
    files.ended(b);
    await files.flush();

    expect((await read("queue/history.jsonl")).split("\n")).toEqual([JSON.stringify(a), JSON.stringify(b), ""]);
    expect(await files.load(50)).toEqual({ jobs: [], ended: [a, b] });
    expect((await files.load(1)).ended).toEqual([b]);
  });

  it("still loads every whole line of a history whose last line a crash cut short", async () => {
    const files = new QueueFiles(store, { port: 4710, ...quiet });
    const [a, b] = [filmJob({ id: "a", state: "done" }), filmJob({ id: "b", state: "done" })];
    await store.ensure();
    await writeFile(path.join(root, "queue/history.jsonl"), `${JSON.stringify(a)}\n${JSON.stringify(b)}\n${JSON.stringify(a).slice(0, 20)}`);
    expect((await files.load(50)).ended).toEqual([a, b]);
    expect((await files.load(1)).ended).toEqual([b]);
  });

  it("starts the next line on a line of its own after one a crash cut short", async () => {
    const files = new QueueFiles(store, { port: 4710, ...quiet });
    const [a, b] = [filmJob({ id: "a", state: "done" }), filmJob({ id: "b", state: "done" })];
    await store.ensure();
    await writeFile(path.join(root, "queue/history.jsonl"), `${JSON.stringify(a)}\n{"id":"torn`);
    expect((await files.load(50)).ended).toEqual([a]);

    files.ended(b);
    await files.flush();
    expect((await files.load(50)).ended).toEqual([a, b]);
  });
});

describe("QueueFiles write order", () => {
  it("writes an ended job's history line before the jobs list that no longer has it, so a crash between them loses neither", async () => {
    const order: string[] = [];
    const append = store.appendLine.bind(store);
    const write = store.writeJson.bind(store);
    store.appendLine = async (rel, line) => {
      await new Promise((r) => setTimeout(r, 50)); // a slow disk
      await append(rel, line);
      order.push(rel);
    };
    store.writeJson = async (rel, value) => {
      await write(rel, value);
      order.push(rel);
    };
    const files = new QueueFiles(store, { port: 4710, ...quiet });
    await files.claim();
    order.length = 0;

    // As the queue does when a job ends: the live list without it, then its history line.
    files.saveJobs([]);
    files.ended(filmJob({ id: "a", state: "done" }));
    await files.flush();
    expect(order).toEqual(["queue/history.jsonl", "queue/jobs.json"]);
  });
});

describe("QueueFiles.claim", () => {
  const lock = async () => JSON.parse(await read("queue/engine.json")) as { pid: number; port: number; startedAt: string };

  it("writes engine.json with its pid and port", async () => {
    const files = new QueueFiles(store, { port: 4710, pid: 111, ...quiet });
    await files.claim();
    expect(await lock()).toEqual({ pid: 111, port: 4710, startedAt: expect.any(String) });
    expect(Date.parse((await lock()).startedAt)).not.toBeNaN();
  });

  it("refuses a store another live engine holds, naming it, once it has waited waitMs for it to let go", async () => {
    await new QueueFiles(store, { port: 4710, pid: 111, ...quiet }).claim();
    const second = new QueueFiles(store, { port: 4720, pid: 222, alive: (pid) => pid === 111, waitMs: 50, ...quiet });
    const started = performance.now();
    const refused = await second.claim().then(() => null, (error: unknown) => error);
    expect(refused).toBeInstanceOf(StoreBusy);
    expect(refused).toMatchObject({ pid: 111, port: 4710, message: expect.stringContaining("111") });
    expect((refused as Error).message).toContain("HOMESTUDIO_STORE");
    expect(performance.now() - started).toBeGreaterThanOrEqual(45);
    expect((await lock()).pid).toBe(111);
  });

  it("takes the store once its holder has let go within waitMs", async () => {
    const first = new QueueFiles(store, { port: 4710, pid: 111, ...quiet });
    await first.claim();
    const second = new QueueFiles(store, { port: 4720, pid: 222, alive: (pid) => pid === 111, waitMs: 2_000, ...quiet });
    const taking = second.claim();
    setTimeout(() => void first.release(), 150);
    await taking;
    expect(await lock()).toMatchObject({ pid: 222, port: 4720 });
  });

  it("takes over a store whose holder isn't running", async () => {
    await new QueueFiles(store, { port: 4710, pid: 111, ...quiet }).claim();
    const second = new QueueFiles(store, { port: 4720, pid: 222, alive: () => false, waitMs: 50, ...quiet });
    await second.claim();
    expect(await lock()).toMatchObject({ pid: 222, port: 4720 });
  });

  it("lets go of the store only when the lock is its own", async () => {
    const first = new QueueFiles(store, { port: 4710, pid: 111, ...quiet });
    await first.claim();
    const second = new QueueFiles(store, { port: 4720, pid: 222, alive: () => false, ...quiet });
    await second.claim();

    await first.release();
    expect((await lock()).pid).toBe(222);
    await second.release();
    expect(existsSync(path.join(root, "queue/engine.json"))).toBe(false);
  });

  it("writes nothing once it has let go, so a late write can't claim the store again", async () => {
    const files = new QueueFiles(store, { port: 4710, pid: 111, ...quiet });
    await files.claim();
    await files.release();

    files.saveJobs([filmJob({ id: "late" })]);
    files.ended(filmJob({ id: "late", state: "done" }));
    await files.flush();
    expect(existsSync(path.join(root, "queue/engine.json"))).toBe(false);
    expect(existsSync(path.join(root, "queue/jobs.json"))).toBe(false);
    expect(existsSync(path.join(root, "queue/history.jsonl"))).toBe(false);
  });

  it("lands what it was handed before letting go, while the store is still its own", async () => {
    const files = new QueueFiles(store, { port: 4710, pid: 111, ...quiet });
    await files.claim();
    const a = filmJob({ id: "a" });
    files.saveJobs([a]);
    files.ended(filmJob({ id: "b", state: "done" }));
    const letting = files.release();
    files.saveJobs([]);
    await letting;
    await files.flush();

    expect(await files.load(50)).toMatchObject({ jobs: [a], ended: [{ id: "b" }] });
    expect(existsSync(path.join(root, "queue/engine.json"))).toBe(false);
  });

  it("claims on a write, so a QueueFiles that only writes still holds the store", async () => {
    const files = new QueueFiles(store, { port: 4710, pid: 111, ...quiet });
    files.saveJobs([]);
    await files.flush();
    expect((await lock()).pid).toBe(111);
  });
});
