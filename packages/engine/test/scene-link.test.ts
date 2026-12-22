import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CaseRef, CompositionDetail, CompositionShot } from "@homestudio/contract/api";
import { linksFor, scenesToLink } from "../src/compositions/scene-link";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A scene played from a case has its case's values as its HyperFrames variables from the moment it's added
 * (spec Goal 16), so an edit to its settings is kept in the composition instead of on the page.
 */

const trail = (c: string): CaseRef => ({ experiment: "trail", case: c });
const leaf = (slot: string, start: number, over: Record<string, unknown> = {}) => ({ slot, start, seconds: 1, variables: [], ...over }) as unknown as CompositionShot;
const footage = (shot: string, kase: CaseRef | null, media = "clip") => ({ shot, producer: "t", media, present: true, case: kase, passes: [] });
const detail = {
  source: null,
  shotsInOrder: [leaf("a", 0), leaf("b", 1, { variables: [{ id: "seconds" }] }), leaf("c", 2, { authored: true }), leaf("d", 3, { scene: "d-root" }), leaf("g", 4, { scenes: [leaf("g-1", 0)] }), leaf("e", 5)],
  footage: [footage("a", trail("a")), footage("b", trail("b")), footage("c", trail("c")), footage("d", trail("d"), "scene"), footage("g-1", trail("g-1")), footage("e", null)],
} as unknown as CompositionDetail;

describe("the scenes linking writes variables for", () => {
  it("are the leaves playing producer footage from a case, with no variables yet, at any depth", () => {
    expect(scenesToLink(detail, new Map()).map((t) => t.slot)).toEqual(["a", "g-1"]);
    // A case just saved for it counts, before the composition notes it.
    expect(scenesToLink(detail, new Map([["e", trail("e")]])).map((t) => t.slot)).toEqual(["a", "g-1", "e"]);
    // A brought-in project's scenes are its producer's.
    expect(scenesToLink({ ...detail, source: { producer: "t", path: "x", commit: null } } as CompositionDetail, new Map())).toEqual([]);
  });

  it("get their case's values declared as their recipe's parameters, the view's left out, and one whose case can't be read is left", () => {
    const experiments = new Map([["trail", { recipe: "range", fixed: { seconds: 2 }, cases: [{ name: "a", set: { title: "A" } }, { name: "g-1", set: {} }] }]]) as never;
    const recipes = [{ name: "range", parameters: [{ name: "seconds", type: { kind: "number" } }, { name: "title", type: { kind: "text" } }, { name: "size", role: "view", type: { kind: "size" } }] }] as never;
    const declared = [
      { id: "seconds", label: "Seconds", type: "number", default: 0, step: 0.1 },
      { id: "title", label: "Title", type: "string", default: "" },
    ];
    expect(linksFor(detail, new Map([["e", { experiment: "gone", case: "e" }]]), "t", recipes, null, experiments)).toEqual([
      { slot: "a", declared, values: { seconds: 2, title: "A" } },
      { slot: "g-1", declared, values: { seconds: 2, title: "" } },
    ]);
    expect(linksFor(detail, new Map(), "other", recipes, null, experiments)).toEqual([]);
  });

  it("leave a parameter whose name a variable can't take out, so one odd name never fails the save", () => {
    const experiments = new Map([["trail", { recipe: "range", cases: [{ name: "a", set: {} }] }]]) as never;
    const recipes = [{ name: "range", parameters: [{ name: "seconds", type: { kind: "number" } }, { name: "2nd take", type: { kind: "text" } }] }] as never;
    const [link] = linksFor({ ...detail, shotsInOrder: [leaf("a", 0)] } as CompositionDetail, new Map(), "t", recipes, null, experiments);
    expect(link!.declared?.map((v) => v.id)).toEqual(["seconds"]);
    expect(Object.keys(link!.values ?? {})).toEqual(["seconds"]);
  });

  it("leave a choice with no options out, as an enum can't be declared without any", () => {
    const experiments = new Map([["trail", { recipe: "range", cases: [{ name: "a", set: {} }] }]]) as never;
    const recipes = [{ name: "range", parameters: [{ name: "seconds", type: { kind: "number" } }, { name: "mode", type: { kind: "choice", options: [] } }, { name: "kind", type: { kind: "choice", options: [{ id: "x" }] } }] }] as never;
    const [link] = linksFor({ ...detail, shotsInOrder: [leaf("a", 0)] } as CompositionDetail, new Map(), "t", recipes, null, experiments);
    expect(link!.declared?.map((v) => v.id)).toEqual(["seconds", "kind"]);
  });
});

let engine: Engine;
let fake: FakeProducer;
let storeDir: string;

/** The range recipe, by the name its manifests write (ShootingRange.cs), with a view parameter a scene doesn't declare. */
function describeRange() {
  fake.describe = async () =>
    ({ contract: "1", producer: "t", commit: null, recipes: [{ name: "range", about: "a range", needs: { ui: false, stage: null }, aliases: ["shooting-range"], parameters: [{ name: "seconds", type: { kind: "number", min: 1, max: 20 }, default: 2 }, { name: "title", type: { kind: "text" }, default: "" }, { name: "size", role: "view", type: { kind: "size" } }] }], valueTypes: [] }) as never;
  fake.catalog = async () => ({ contract: "1", producer: "t", commit: null, entries: [] }) as never;
  fake.filmAnswer = async (r) => {
    await mkdir(r.folder, { recursive: true });
    const manifest = { recipe: "range", parameters: r.parameters, commit: "def", fps: 30, width: 1920, height: 1080, frames: 3, filmedAt: "2026-10-05T12:00:00.000Z" };
    await writeFile(path.join(r.folder, "manifest.json"), JSON.stringify(manifest));
    await writeFile(path.join(r.folder, "data.json"), "[]");
    await writeFile(path.join(r.folder, "clip.mp4"), "new clip");
    return { state: "done", folder: r.folder, manifest } as never;
  };
}

beforeEach(async () => {
  const made = await makeProducer();
  const store = await makeStore();
  storeDir = store;
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const json = async <T = CompositionDetail>(method: "GET" | "PUT" | "POST", url: string, payload?: unknown): Promise<T> => {
  const res = await call(method, url, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
};
const sceneIn = (d: CompositionDetail, slot: string) => d.shotsInOrder.find((s) => s.slot === slot)!;

describe("a scene added from a shot", () => {
  it("has its case's values as its variables at once, a scene added later too", async () => {
    describeRange();
    const made = await json("POST", "/api/compositions", { name: "linked", shots: [{ producer: "t", shot: "alpha" }] });
    expect(made.footage[0]).toMatchObject({ case: { experiment: "linked-range", case: "alpha" } });
    expect(sceneIn(made, "alpha").variables.map((v) => v.id)).toEqual(["seconds", "title"]);
    expect(sceneIn(made, "alpha").values).toEqual({ seconds: 2, title: "" });
    const added = await json("POST", "/api/compositions/linked/shots", { shots: [{ producer: "t", shot: "exp/a" }] });
    expect(sceneIn(added, "a").variables.map((v) => v.id)).toEqual(["seconds", "title"]);
  });

  it("added while its producer couldn't say its recipes is linked when its cases are next saved, and one with variables is left as it is", async () => {
    const made = await json("POST", "/api/compositions", { name: "linked", shots: [{ producer: "t", shot: "alpha" }] });
    expect(sceneIn(made, "alpha").variables).toEqual([]);
    describeRange();
    await json("POST", "/api/compositions/linked/cases");
    const linked = await json("GET", "/api/compositions/linked");
    expect(sceneIn(linked, "alpha").values).toEqual({ seconds: 2, title: "" });
    // Its own value since is kept: a scene with variables isn't linked again.
    await json("PUT", "/api/compositions/linked/variables", { slot: "alpha", values: { seconds: 5 } });
    await json("POST", "/api/compositions/linked/cases");
    expect(sceneIn(await json("GET", "/api/compositions/linked"), "alpha").values.seconds).toBe(5);
  });

  it("from a recipe, before its film lands, has its new case's values as its variables", async () => {
    describeRange();
    await json("POST", "/api/compositions", { name: "linked", shots: [{ producer: "t", shot: "alpha" }] });
    const made = await json<{ composition: CompositionDetail; slot: string }>("POST", "/api/compositions/linked/scenes", { producer: "t", recipe: "range", set: { seconds: 3 } });
    expect(sceneIn(made.composition, made.slot).variables.map((v) => v.id)).toEqual(["seconds", "title"]);
    expect(sceneIn(made.composition, made.slot).values.seconds).toBe(3);
  });

  it("is not given links worked out before the change was queued that no longer fit: a scene removed since, or one with variables of its own", async () => {
    describeRange();
    await json("POST", "/api/compositions", { name: "linked", shots: [{ producer: "t", shot: "alpha" }] });
    const declared = [{ id: "seconds", label: "Seconds", type: "number", default: 0 }];
    const { Compositions } = await import("../src/compositions/compositions");
    const { Store } = await import("../src/store");
    const direct = new Compositions(new Store(storeDir), () => null, { marks: async () => [] } as never);
    const done = await direct.setCases("linked", new Map(), [{ slot: "alpha", declared, values: { seconds: 9 } }, { slot: "gone", declared, values: { seconds: 9 } }] as never);
    expect(sceneIn(done, "alpha").values).toEqual({ seconds: 2, title: "" });
    expect(sceneIn(done, "alpha").variables.map((v) => v.id)).toEqual(["seconds", "title"]);
  });
});
