import { readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { referCopies } from "../src/compositions/footage";
import { CompositionFolders, type CompositionRecord } from "../src/compositions/record";
import { resolveConfig } from "../src/config";
import { resolveRef } from "../src/refs";
import { createEngine } from "../src/server";
import { Store } from "../src/store";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Compositions made before references (ADR 0005, HomeStudio#192) play their own copy of a producer's clip. Each test makes one
 * in a throwaway store, puts its scenes back as they were then, and works on that: never on the owner's store.
 */

let store: string;
let folders: CompositionFolders;
let dir: string;

const scene = (slot: string) => path.join(dir, "compositions", `${slot}.html`);
const copy = (slot: string) => path.join(dir, "shots", slot, "clip.mp4");

/** The scene as it was written then: its footage a copy in the composition's own `shots/<slot>/`. */
async function copied(slot: string, bytes: string | null) {
  const html = await readFile(scene(slot), "utf8");
  await writeFile(scene(slot), html.replace(/src="refs\/shots\/[^"]+\/clip\.mp4"/, `src="shots/${slot}/clip.mp4"`));
  await mkdir(path.dirname(copy(slot)), { recursive: true });
  if (bytes !== null) await writeFile(copy(slot), bytes);
}

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  const engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
  const shots = [{ producer: "t", shot: "alpha" }, { producer: "t", shot: "exp/a" }, { producer: "t", shot: "short-data" }];
  expect((await engine.app.inject({ method: "POST", url: "/api/compositions", payload: { name: "old", shots } })).statusCode).toBe(201);
  await engine.close();
  dir = path.join(store, "compositions", "old");
  folders = new CompositionFolders(new Store(store), (id) => config.producers.find((p) => p.id === id) ?? null, {} as never, "ffmpeg", () => Promise.reject(new Error("not read here")));
  // alpha's copy is its producer's clip; exp/a's was changed since; short-data's copy is gone.
  await copied("alpha", "0123456789");
  await copied("a", "not the producer's bytes");
  await copied("short-data", null);
});

afterEach(async () => {
  await rm(path.dirname(store), { recursive: true, force: true });
});

describe("referCopies", () => {
  it("says what it would do and changes nothing", async () => {
    const report = await referCopies(folders, "old", false);
    expect(report.pointed).toEqual([{ slot: "alpha", producer: "t", shot: "alpha" }]);
    expect(report.kept.map((k) => k.slot).sort()).toEqual(["a", "short-data"]);
    expect(existsSync(copy("alpha"))).toBe(true);
    expect(await readFile(scene("alpha"), "utf8")).toContain('src="shots/alpha/clip.mp4"');
  });

  it("points a scene whose copy matches its shot at the shot and drops the copy, leaving the rest and listing why", async () => {
    const report = await referCopies(folders, "old", true);
    expect(report.pointed).toEqual([{ slot: "alpha", producer: "t", shot: "alpha" }]);
    expect(report.kept).toEqual([
      { slot: "a", why: "its copy matches no clip of t/exp/a" },
      { slot: "short-data", why: "its scene names a copy that isn't there" },
    ]);
    // It plays the same bytes, from where the producer keeps them.
    const html = await readFile(scene("alpha"), "utf8");
    expect(html).toContain('src="refs/shots/t/alpha/clip.mp4"');
    expect(await readFile((await resolveRef(folders.refRoots, "refs/shots/t/alpha/clip.mp4"))!, "utf8")).toBe("0123456789");
    expect(existsSync(copy("alpha"))).toBe(false);
    // A copy that matched nothing, and its scene, are as they were.
    expect(existsSync(copy("a"))).toBe(true);
    expect(await readFile(scene("a"), "utf8")).toContain('src="shots/a/clip.mp4"');
    // The change is in the composition's log.
    expect(await readFile(path.join(dir, "edits.jsonl"), "utf8")).toContain("point at their shots instead of copies (alpha)");
    // Again, there is nothing left to point.
    expect((await referCopies(folders, "old", true)).pointed).toEqual([]);
  });

  it("leaves a brought-in project alone: it copies its shots by design", async () => {
    const record = (await folders.record("old")) as CompositionRecord;
    await folders.writeRecord("old", { ...record, source: { producer: "t", path: "/somewhere" } } as CompositionRecord);
    expect(await referCopies(folders, "old", true)).toEqual({ composition: "old", pointed: [], kept: [] });
    expect(existsSync(copy("alpha"))).toBe(true);
  });
});
