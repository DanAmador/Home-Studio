import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, Cue } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Redo (⇧⌘Z, the agent's `redo`): brings back what the last undo took back, while nothing else has
 * changed since. Several undos come back newest-undone first; an edit after an undo clears Redo; a
 * redo cancels its undo, so Undo takes the change back again under its own name.
 */

let engine: Engine;

beforeEach(async () => {
  const made = await makeProducer();
  const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, {
    HOMESTUDIO_FFMPEG: "ffmpeg",
  });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const make = async (name: string, shots: string[]) => {
  const res = await call("POST", "/api/compositions", { name, shots: shots.map((shot) => ({ producer: "t", shot })) });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as CompositionDetail;
};
const cue = (id: string): Cue => ({ id, kind: "caption", start: 0.5, duration: 1, text: "Here", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null });
const addCue = async (name: string, slot: string, id: string) => {
  const res = await call("PUT", `/api/compositions/${name}/cues`, { slot, cue: cue(id) });
  expect(res.statusCode, res.body).toBe(200);
};
/** Every cue's id, scene by scene. */
const cues = (c: CompositionDetail) => c.shotsInOrder.flatMap((s) => s.cues.map((q) => q.id));
const read = async (name: string) => (await call("GET", `/api/compositions/${name}`)).json() as CompositionDetail;
const next = async (name: string, what: "undo" | "redo") => ((await call("GET", `/api/compositions/${name}/${what}`)).json() as { next: string | null }).next;
const undo = async (name: string) => {
  const res = await call("POST", `/api/compositions/${name}/undo`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { composition: CompositionDetail; undid: string };
};
const redo = async (name: string) => {
  const res = await call("POST", `/api/compositions/${name}/redo`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { composition: CompositionDetail; redid: string };
};

describe("redo", () => {
  it("has nothing to redo before any undo, and answers 404 for a composition there isn't", async () => {
    await make("first", ["alpha", "exp/a"]);
    expect(await next("first", "redo")).toBeNull();
    await addCue("first", "alpha", "c1");
    expect(await next("first", "redo")).toBeNull();
    const refused = await call("POST", "/api/compositions/first/redo");
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: "conflict", message: '"first" has nothing to redo.' });
    expect((await call("GET", "/api/compositions/nope/redo")).statusCode).toBe(404);
    expect((await call("POST", "/api/compositions/nope/redo")).statusCode).toBe(404);
  });

  it("is the agents' tool `redo` too, on its POST route", () => {
    expect(engine.operations.routes()).toContainEqual({ method: "POST", url: "/api/compositions/:name/redo", tool: "redo", set: "studio" });
  });

  it("brings back the files of the change an undo took back", async () => {
    await make("first", ["alpha", "exp/a"]);
    await addCue("first", "alpha", "c1");
    const edited = await read("first");
    const undone = await undo("first");
    expect(cues(undone.composition)).toEqual([]);
    expect(await next("first", "redo")).toContain("c1");
    const redone = await redo("first");
    expect(redone.redid).toContain("c1");
    expect(cues(redone.composition)).toEqual(["c1"]);
    expect(redone.composition.shotsInOrder.map((s) => [s.slot, s.seconds])).toEqual(edited.shotsInOrder.map((s) => [s.slot, s.seconds]));
    expect(await next("first", "redo")).toBeNull();
  });

  it("after two undos, brings them back in the reverse order: the last one undone first", async () => {
    await make("first", ["alpha", "exp/a"]);
    await addCue("first", "alpha", "c1");
    await addCue("first", "a", "c2");
    expect((await undo("first")).undid).toContain("c2");
    expect((await undo("first")).undid).toContain("c1");
    expect(cues(await read("first"))).toEqual([]);
    expect(await next("first", "redo")).toContain("c1");
    const once = await redo("first");
    expect(once.redid).toContain("c1");
    expect(cues(once.composition)).toEqual(["c1"]);
    expect(await next("first", "redo")).toContain("c2");
    const twice = await redo("first");
    expect(twice.redid).toContain("c2");
    expect(cues(twice.composition)).toEqual(["c1", "c2"]);
    expect(await next("first", "redo")).toBeNull();
  });

  it("is cleared by an edit made after the undo", async () => {
    await make("first", ["alpha", "exp/a"]);
    await addCue("first", "alpha", "c1");
    await undo("first");
    await addCue("first", "a", "c2");
    expect(await next("first", "redo")).toBeNull();
    expect((await call("POST", "/api/compositions/first/redo")).statusCode).toBe(409);
    expect(cues(await read("first"))).toEqual(["c2"]);
  });

  it("lets Undo take the change back again under its own name, and Redo bring it back again", async () => {
    await make("first", ["alpha", "exp/a"]);
    await addCue("first", "alpha", "c1");
    const label = await next("first", "undo");
    expect(label).toContain("c1");
    await undo("first");
    await redo("first");
    // Undo names the change, not the redo.
    expect(await next("first", "undo")).toBe(label);
    const again = await undo("first");
    expect(again.undid).toBe(label);
    expect(cues(again.composition)).toEqual([]);
    expect(await next("first", "redo")).toBe(label);
    const back = await redo("first");
    expect(back.redid).toBe(label);
    expect(cues(back.composition)).toEqual(["c1"]);
    // And Undo steps further back past it, as before.
    await addCue("first", "a", "c2");
    await undo("first");
    expect(await next("first", "undo")).toBe(label);
  });

  it("isn't blocked by a composition inside it following a change in between", async () => {
    await make("segment", ["alpha"]);
    await make("devlog", ["exp/b"]);
    expect((await call("POST", "/api/compositions/devlog/compositions", { composition: "segment" })).statusCode).toBe(200);
    await addCue("devlog", "b", "c1");
    await undo("devlog");
    // The inner one changes, so the outer one follows it: a commit of the engine's, not an edit.
    const grown = (await call("POST", "/api/compositions/segment/shots", { shots: [{ producer: "t", shot: "exp/a" }] })).json() as CompositionDetail;
    expect(await next("devlog", "redo")).toContain("c1");
    const redone = await redo("devlog");
    expect(cues(redone.composition)).toEqual(["c1"]);
    // What it holds is followed as it is now, not as it was at the change.
    expect(redone.composition.shotsInOrder[1]!.seconds).toBeCloseTo(grown.seconds, 3);
  });
});
