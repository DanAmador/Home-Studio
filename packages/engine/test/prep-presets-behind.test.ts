import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PrepRecipe, PrepUpdateAnswer } from "@homestudio/contract/prep";
import { resolveConfig } from "../src/config";
import { behindOf, mergeFromPreset, presetHash } from "../src/prep/recipes";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";
import { fixtureLibrary, NUMBERS, numbersManifest, SUMS, sumsManifest, writeModule } from "./prep-fixtures";

/** A saved copy of a shipped preset knows where it came from, says when the preset moved on, and takes the change without losing the owner's edits (315). */

let engine: Engine;
let store: string;
let presets: string;

const preset = (extra: Record<string, unknown> = {}, prompt = "old prompt"): PrepRecipe => ({
  id: "sets",
  name: "Sets",
  steps: [
    { id: "count", capability: "numbers", params: { scale: 2, prompt, ...extra } },
    { id: "total", capability: "sums" },
  ],
});
const ship = (r: PrepRecipe) => writeFile(path.join(presets, "sets.json"), JSON.stringify(r));
const call = (method: "GET" | "POST" | "PUT", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const prepOf = async (id: string) => (await call("GET", `/api/preps/${id}`)).json() as PrepRecipe;
const params = (r: PrepRecipe, step = "count") => r.steps.find((s) => s.id === step)?.params;

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const f = await fixtureLibrary();
  const dir = await writeModule(f.modules, numbersManifest(), NUMBERS);
  await writeModule(f.modules, sumsManifest(), SUMS);
  presets = path.join(dir, "presets");
  await mkdir(presets, { recursive: true });
  await ship(preset());
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => "abc123", prep: { moduleFolders: [f.modules] } });
});

afterEach(async () => {
  await engine.close();
});

describe("a saved copy of a shipped preset", () => {
  it("records where it came from, and is behind once the shipped preset changes", async () => {
    const saved = await call("PUT", "/api/preps/my-sets?preset=numbers.fake/sets", { ...preset(), id: "my-sets", name: "Mine" });
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await prepOf("my-sets")).from).toMatchObject({ preset: "numbers.fake/sets", hash: expect.any(String), base: { id: "sets" } });
    expect((await prepOf("my-sets")).behind).toBeUndefined();

    await ship(preset({ performer: "host" }));
    expect((await prepOf("my-sets")).behind).toEqual({ preset: "numbers.fake/sets", changed: ["steps.count.params.performer"] });
    const listed = ((await call("GET", "/api/preps")).json() as { preps: PrepRecipe[] }).preps;
    expect(listed.find((p) => p.id === "my-sets")?.behind?.changed).toEqual(["steps.count.params.performer"]);
    // The mark is never stored.
    expect(JSON.parse(await readFile(path.join(store, "preps", "my-sets.json"), "utf8")).behind).toBeUndefined();
    // A save of the copy as the page read it keeps its record.
    await call("PUT", "/api/preps/my-sets", { ...(await prepOf("my-sets")), name: "Mine too" });
    expect((await prepOf("my-sets")).from?.preset).toBe("numbers.fake/sets");
    expect((await prepOf("my-sets")).behind).toBeDefined();
  });

  it("takes the shipped changes and keeps what the owner changed from the preset", async () => {
    const mine = { ...preset(), id: "sets", steps: [{ id: "count", capability: "numbers", params: { scale: 5, prompt: "old prompt" } }, { id: "total", capability: "sums" }, { id: "extra", capability: "sums" }] };
    await call("PUT", "/api/preps/sets", mine);
    expect((await prepOf("sets")).from?.preset).toBe("numbers.fake/sets");

    await ship({ ...preset({ performer: "host" }, "new prompt"), steps: [{ id: "count", capability: "numbers", params: { scale: 3, prompt: "new prompt", performer: "host" } }, { id: "total", capability: "sums" }] });
    const updated = await call("POST", "/api/preps/sets/update-from-preset");
    expect(updated.statusCode, updated.body).toBe(200);
    const answer = updated.json() as PrepUpdateAnswer;
    expect(answer.changed.sort()).toEqual(["steps.count.params.performer", "steps.count.params.prompt"]);
    // scale: the owner set 5 where the preset said 2, and the preset now says 3: theirs stays.
    expect(answer.kept).toEqual(["steps.count.params.scale"]);
    expect(params(answer.prep)).toEqual({ scale: 5, prompt: "new prompt", performer: "host" });
    expect(answer.prep.steps.map((s) => s.id)).toEqual(["count", "total", "extra"]);
    expect((await prepOf("sets")).behind).toBeUndefined();
    expect(answer.prep.from?.hash).toBeDefined();
    // Nothing left to take: no write, nothing changed.
    expect(((await call("POST", "/api/preps/sets/update-from-preset")).json() as PrepUpdateAnswer).changed).toEqual([]);
  });

  it("matches a copy with no record to the preset of its id, and merges it two ways", async () => {
    // The owner's old copy: its own scale, its own extra step, its own name; no `from`.
    const old = { id: "sets", name: "My own name", steps: [{ id: "count", capability: "numbers", params: { scale: 9, prompt: "old prompt", mine: true } }, { id: "total", capability: "sums" }, { id: "extra", capability: "sums" }] };
    await mkdir(path.join(store, "preps"), { recursive: true });
    await writeFile(path.join(store, "preps", "sets.json"), JSON.stringify(old));
    await ship(preset({ performer: "host" }, "new prompt"));
    // Without a record the owner's values can't be told from the preset's old ones, so every one the copy has stays (325): only what it hasn't got counts.
    const behind = (await prepOf("sets")).behind!;
    expect([behind.preset, behind.changed]).toEqual(["numbers.fake/sets", ["steps.count.params.performer"]]);

    const answer = (await call("POST", "/api/preps/sets/update-from-preset")).json() as PrepUpdateAnswer;
    expect(params(answer.prep)).toEqual({ scale: 9, prompt: "old prompt", mine: true, performer: "host" });
    expect(answer.prep.name).toBe("My own name");
    expect(answer.prep.steps.map((s) => s.id)).toEqual(["count", "total", "extra"]);
    expect(answer.changed).toEqual(["steps.count.params.performer"]);
    expect(answer.kept.sort()).toEqual(["name", "steps.count.params.prompt", "steps.count.params.scale"]);
    expect(answer.prep.from?.preset).toBe("numbers.fake/sets");
    expect((await prepOf("sets")).behind).toBeUndefined();
  });

  it("never changes a value of the owner's standup-set saved before copies kept a record: it takes the new param and step only (325)", () => {
    // The owner's copy as it is on disk, and the preset shipped since: a param and a step added, the about and a value moved on, the copy's own steps gone.
    const old = JSON.parse(readFileSync(path.join(__dirname, "prep-standup-set-old.json"), "utf8")) as PrepRecipe;
    const shipped = structuredClone(old);
    shipped.about = "Shipped about.";
    shipped.steps = shipped.steps.filter((s) => s.id !== "speakers" && s.id !== "people");
    const bits = shipped.steps.find((s) => s.id === "bits")!;
    bits.params = { ...bits.params, performer: "who is on stage for this bit", maxSeconds: 200 };
    shipped.steps.push({ id: "more", capability: "sums" });

    expect(behindOf(old, shipped, "sections-claude/standup-set")).toEqual({ preset: "sections-claude/standup-set", changed: ["steps.bits.params.performer", "steps.more"] });
    const { recipe, changed, kept } = mergeFromPreset(old, shipped);
    expect(changed).toEqual(["steps.bits.params.performer", "steps.more"]);
    expect(kept.sort()).toEqual(["about", "steps.bits.params.maxSeconds"]);
    expect(recipe).toEqual({ ...old, steps: [...old.steps.map((s) => (s.id === "bits" ? { ...s, params: { ...s.params, performer: "who is on stage for this bit" } } : s)), { id: "more", capability: "sums" }] });
    // Taken, with its record: nothing more behind.
    expect(behindOf({ ...recipe, from: { preset: "sections-claude/standup-set", hash: presetHash(shipped), base: shipped } }, shipped, "sections-claude/standup-set")).toBeNull();
  });

  it("says 404 for a copy no shipped preset matches", async () => {
    await call("PUT", "/api/preps/alone", { id: "alone", name: "Alone", steps: [{ id: "total", capability: "sums" }] });
    expect((await prepOf("alone")).behind).toBeUndefined();
    expect((await call("POST", "/api/preps/alone/update-from-preset")).statusCode).toBe(404);
    expect((await call("PUT", "/api/preps/x?preset=nope/none", { id: "x", name: "X", steps: [{ id: "total", capability: "sums" }] })).statusCode).toBe(404);
  });
});
