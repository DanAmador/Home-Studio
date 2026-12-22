import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest, rows } from "./fixtures";

/**
 * The overlays a web shot's composition draws over its clean footage (issue #81): a shot filmed
 * without a pointer (its manifest says `pointer: "overlay"`) gets a cursor cue across its scene; a
 * shot whose pointer is in its picture, or that has none, gets none. A caption takes a kicker part.
 */

let engine: Engine;
let fake: FakeProducer;
let store: string;

beforeEach(async () => {
  const made = await makeProducer();
  const clean = path.join(made.shots, "clean");
  await mkdir(clean, { recursive: true });
  await writeFile(path.join(clean, "manifest.json"), JSON.stringify(manifest({ pointer: "overlay", frames: 60 })));
  await writeFile(path.join(clean, "data.json"), JSON.stringify(rows));
  await writeFile(path.join(clean, "clip.mp4"), "0123456789");
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });

describe("a web shot filmed clean", () => {
  it("gets a cursor cue over its whole scene; a shot with its pointer in the picture gets none", async () => {
    const made = (await call("POST", "/api/compositions", { name: "web", shots: [{ producer: "t", shot: "clean" }, { producer: "t", shot: "alpha" }] })).json() as CompositionDetail;
    const [clean, alpha] = made.shotsInOrder;
    expect(clean!.elements.filter((e) => e.kind === "cursor")).toEqual([{ id: "clean-cursor", kind: "cursor", start: 0, duration: 2, props: {}, words: [{ part: null, text: "" }], native: true }]);
    expect(alpha!.elements.some((e) => e.kind === "cursor")).toBe(false);
    const html = await readFile(path.join(store, "compositions", "web", "compositions", "clean.html"), "utf8");
    expect(html).toContain('<div id="clean-cursor" class="clip cue" data-cue="cursor" data-start="0" data-duration="2"></div>');
  });

  it("gets one when a scene made from its recipe is filmed", async () => {
    fake.describe = async () => ({ contract: "1", producer: "t", commit: null, recipes: [{ name: "page", about: "a page", needs: { ui: false, stage: null }, parameters: [{ name: "seconds", type: { kind: "number" } }] }], valueTypes: [] }) as never;
    fake.catalog = async () => ({ contract: "1", producer: "t", commit: null, entries: [] }) as never;
    fake.filmAnswer = async (r) => {
      await mkdir(r.folder, { recursive: true });
      const written = manifest({ recipe: "page", parameters: r.parameters, frames: 90, pointer: "overlay" });
      await writeFile(path.join(r.folder, "manifest.json"), JSON.stringify(written));
      await writeFile(path.join(r.folder, "data.json"), "[]");
      await writeFile(path.join(r.folder, "clip.mp4"), "clip");
      return { state: "done", folder: r.folder, manifest: written } as never;
    };
    await call("POST", "/api/compositions", { name: "site", shots: [], width: 1920, height: 1080 });
    expect((await call("POST", "/api/compositions/site/scenes", { producer: "t", recipe: "page" })).statusCode).toBe(201);
    const cursors = async () => ((await call("GET", "/api/compositions/site")).json() as CompositionDetail).shotsInOrder[0]!.elements.filter((e) => e.kind === "cursor");
    await vi.waitFor(async () => expect(await cursors()).toHaveLength(1), { timeout: 5000 });
    expect((await cursors())[0]).toMatchObject({ id: "page-cursor", start: 0, duration: 3 });
  }, 15_000);
});

describe("a caption's kicker", () => {
  it("is a word part: given to a caption without one, it leads, and the caption's own words become its line", async () => {
    await call("POST", "/api/compositions", { name: "web", shots: [{ producer: "t", shot: "clean" }] });
    const put = await engine.app.inject({
      method: "PUT",
      url: "/api/compositions/web/cues",
      payload: { slot: "clean", cue: { id: "clean-cap", kind: "caption", start: 0, duration: 1, text: "The explorer opens", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null } },
    });
    expect(put.statusCode, put.body).toBe(200);
    const kicked = await call("PATCH", "/api/compositions/web/elements", { slot: "clean", id: "clean-cap", words: [{ part: "kicker", text: "New" }] });
    expect(kicked.statusCode, kicked.body).toBe(200);
    const cap = (kicked.json() as CompositionDetail).shotsInOrder[0]!.elements.find((e) => e.id === "clean-cap")!;
    expect(cap.words).toEqual([
      { part: "kicker", text: "New" },
      { part: "line", text: "The explorer opens" },
    ]);
    const again = await call("PATCH", "/api/compositions/web/elements", { slot: "clean", id: "clean-cap", words: [{ part: "kicker", text: "Fresh" }, { part: "line", text: "It opens" }] });
    expect((again.json() as CompositionDetail).shotsInOrder[0]!.elements.find((e) => e.id === "clean-cap")!.words).toEqual([
      { part: "kicker", text: "Fresh" },
      { part: "line", text: "It opens" },
    ]);
  });

  it("isn't added to a part name that can't be a class", async () => {
    await call("POST", "/api/compositions", { name: "web", shots: [{ producer: "t", shot: "clean" }] });
    const res = await call("PATCH", "/api/compositions/web/elements", { slot: "clean", id: "clean-cursor", words: [{ part: "Not a class", text: "x" }] });
    expect(res.statusCode).toBe(404);
  });
});
