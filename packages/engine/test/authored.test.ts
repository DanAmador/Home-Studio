import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

// A busy machine (CI runners, a render beside it) stretches an engine start and its lint through npx; a hang still fails.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

/**
 * Authored scenes (CONTEXT.md): HyperFrames HTML written for one composition and edited in place, each
 * write linted first and one change Undo takes back; "Make it a recipe" writes one as a scene recipe.
 */

/** A one-off card, as an agent writes it. */
const card = (slot: string, words = "Chapter two") => `<template id="${slot}">
  <style>
    #${slot}-root { position: absolute; inset: 0; background: #101418; color: #fff; display: flex; align-items: center; justify-content: center; }
    #${slot}-root h2 { font-family: sans-serif; font-size: 96px; margin: 0; }
  </style>
  <div id="${slot}-root" data-composition-id="${slot}" data-width="1920" data-height="1080" data-composition-variables='[{"id":"heading","type":"string","label":"Heading","default":"${words}"}]'>
    <h2 id="${slot}-heading" data-var-text="heading">${words}</h2>
  </div>
  <script>
    (function () {
      var tl = gsap.timeline({ paused: true });
      tl.fromTo("#${slot}-heading", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 0);
      window.__timelines["${slot}"] = tl;
    })();
  </script>
</template>
`;

let engine: Engine;
let store: string;

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
  const res = await call("POST", "/api/compositions", { name: "devlog", shots: [{ producer: "t", shot: "alpha" }, { producer: "t", shot: "exp/a" }] });
  expect(res.statusCode, res.body).toBe(201);
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const file = (rel: string) => readFile(path.join(store, "compositions", "devlog", rel), "utf8");

describe("an authored scene", () => {
  it("goes in where `at` says, as its own file, one change Undo takes back", async () => {
    const res = await call("POST", "/api/compositions/devlog/authored", { slot: "chapter", html: card("chapter"), seconds: 2.5, at: 0.05 });
    expect(res.statusCode, res.body).toBe(201);
    const detail = res.json() as CompositionDetail;
    expect(detail.shotsInOrder.map((s) => s.slot)).toEqual(["chapter", "alpha", "a"]);
    expect(detail.shotsInOrder[0]).toMatchObject({ slot: "chapter", authored: true, producer: "", shot: "", seconds: 2.5, start: 0 });
    expect(detail.shotsInOrder[0]!.variables.map((v) => v.id)).toEqual(["heading"]);
    expect(await file("compositions/chapter.html")).toContain('data-duration="2.5"');
    // Not footage: nothing to film again.
    expect(detail.footage.map((f) => f.shot)).not.toContain("chapter");
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(((await call("GET", "/api/compositions/devlog")).json() as CompositionDetail).shotsInOrder.map((s) => s.slot)).toEqual(["alpha", "a"]);
  }, 30_000);

  it("is refused, nothing written, when HyperFrames' lint finds an error, and says the lint's words", async () => {
    const broken = card("chapter").replace("<h2 ", '<video id="chapter-v" crossorigin src="nowhere.mp4" data-start="0"></video><h2 ');
    const res = await call("POST", "/api/compositions/devlog/authored", { slot: "chapter", html: broken, seconds: 2 });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("media_crossorigin_breaks_preview");
    expect(existsSync(path.join(store, "compositions", "devlog", "compositions", "chapter.html"))).toBe(false);
  }, 30_000);

  it("goes into an older composition whose cue runtime today's lint would refuse, which gets today's (editor-by-hand 817)", async () => {
    const cues = path.join(store, "compositions", "devlog", ".hyper", "homestudio-cues.js");
    const today = await readFile(cues, "utf8");
    await writeFile(cues, "(function () { var key = 'a'; document.querySelector(`[data-hs-frame=\"${key}\"]`); })();\n");
    const html = card("chapter").replace("  <script>", '  <script src=".hyper/homestudio-cues.js"></script>\n  <script>');
    const res = await call("POST", "/api/compositions/devlog/authored", { slot: "chapter", html, seconds: 2 });
    expect(res.statusCode, res.body).toBe(201);
    expect(await readFile(cues, "utf8")).toBe(today);
  });

  it("names a producer's shot by reference, as a scene of footage does; a reference to nothing is still refused", async () => {
    const using = (ref: string) => card("chapter").replace("<h2 ", `<video id="chapter-v" class="clip" src="${ref}" data-start="0" data-duration="1" muted playsinline></video><h2 `);
    const res = await call("POST", "/api/compositions/devlog/authored", { slot: "chapter", html: using("refs/shots/t/alpha/clip.mp4"), seconds: 2 });
    expect(res.statusCode, res.body).toBe(201);
    // The lint's links are gone once it has run.
    expect(existsSync(path.join(store, "compositions", "devlog", "refs", "shots", "t", "alpha", "clip.mp4"))).toBe(false);
    const missing = await call("POST", "/api/compositions/devlog/authored", { slot: "other", html: using("refs/shots/t/nothing/clip.mp4").replaceAll("chapter", "other"), seconds: 2 });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().message).toContain("missing_local_asset");
  }, 30_000);

  it("is refused when its root isn't named for its slot", async () => {
    const res = await call("POST", "/api/compositions/devlog/authored", { slot: "chapter", html: card("other"), seconds: 2 });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain('plays as "chapter"');
  });

  it("is read and edited in place by find-and-replace, linted, one change each; its length follows its root", async () => {
    await call("POST", "/api/compositions/devlog/authored", { slot: "chapter", html: card("chapter"), seconds: 2 });
    const read = await call("GET", "/api/compositions/devlog/scenes/chapter/html");
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ slot: "chapter", authored: true, file: "compositions/chapter.html" });
    const edit = await call("PUT", "/api/compositions/devlog/scenes/chapter/html", { edits: [{ find: "background: #101418", replace: "background: #2a0010" }, { find: 'data-duration="2"', replace: 'data-duration="3"' }] });
    expect(edit.statusCode, edit.body).toBe(200);
    expect((edit.json() as CompositionDetail).shotsInOrder.find((s) => s.slot === "chapter")!.seconds).toBe(3);
    expect(await file("compositions/chapter.html")).toContain("#2a0010");
    expect((await call("POST", "/api/compositions/devlog/undo")).statusCode).toBe(200);
    expect(await file("compositions/chapter.html")).toContain("#101418");
    // A find that isn't there once refuses, nothing written.
    const missing = await call("PUT", "/api/compositions/devlog/scenes/chapter/html", { edits: [{ find: "#nothing", replace: "x" }] });
    expect(missing.statusCode).toBe(400);
  }, 60_000);

  it("leaves the scenes HomeStudio writes to their own tools", async () => {
    const res = await call("PUT", "/api/compositions/devlog/scenes/alpha/html", { html: card("alpha") });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain("isn't an authored scene");
  });

  it("is offered as MCP tools that edit", () => {
    const names = engine.operations.tools(true).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["add_authored_scene", "read_scene_html", "edit_scene_html"]));
    expect(engine.operations.tools(false).map((t) => t.name)).toContain("read_scene_html");
  });

  it("lists its elements by id on the timeline, and `mention` resolves one as a comment's `#id` names it", async () => {
    await call("POST", "/api/compositions/devlog/authored", { slot: "chapter", html: card("chapter"), seconds: 2.5, at: 0.05 });
    const timeline = (await call("GET", "/api/compositions/devlog/timeline")).json() as { scenes: { slot: string; elements?: unknown[] }[] };
    expect(timeline.scenes.find((s) => s.slot === "chapter")!.elements).toEqual([{ id: "chapter-heading", tag: "h2", start: 0, end: 0.4, text: "Chapter two" }]);
    // The scenes HomeStudio writes have their cues instead.
    expect(timeline.scenes.find((s) => s.slot === "alpha")!.elements).toBeUndefined();
    const res = await call("POST", "/api/compositions/devlog/mentions", { mentions: [{ kind: "element", id: "chapter-heading" }] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().mentions[0]).toMatchObject({ label: "#chapter-heading", found: true, slot: "chapter", element: { start: 0, end: 0.4, text: "Chapter two" } });
  }, 30_000);

  it("can't be made a recipe without the scenes producer", async () => {
    await call("POST", "/api/compositions/devlog/authored", { slot: "chapter", html: card("chapter"), seconds: 2 });
    const res = await call("POST", "/api/compositions/devlog/scenes/chapter/recipe", { recipe: "chapter-card" });
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toContain('"scenes"');
  }, 30_000);
});

describe("an authored scene made a recipe", () => {
  it("writes its HTML as a scene recipe, its slot the film's own id, its variables variable parameters", async () => {
    await call("POST", "/api/compositions/devlog/authored", { slot: "chapter", html: card("chapter"), seconds: 2 });
    const producer = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-scenes-")));
    // The composition's half of "Make it a recipe"; the route then films it with the scenes producer.
    const { Compositions } = await import("../src/compositions/compositions");
    const { Store } = await import("../src/store");
    const direct = new Compositions(new Store(store), () => null, { marks: async () => [] } as never);
    const { seconds } = await direct.sceneRecipe("devlog", "chapter", producer, "chapter-card");
    expect(seconds).toBe(2);
    const scene = await readFile(path.join(producer, "recipes", "chapter-card", "scene.html"), "utf8");
    expect(scene).toMatch(/^<!doctype html>/);
    expect(scene).toContain('data-composition-id="{{id}}"');
    expect(scene).toContain('window.__timelines["{{id}}"]');
    expect(scene).toContain("#{{id}}-root");
    expect(scene).toContain('data-duration="{{seconds}}"');
    expect(scene).not.toContain("data-composition-variables");
    expect(scene).not.toContain("data-brought-in");
    // One of a composition brought in from elsewhere says so for good (editor-by-hand 817): on every film of the recipe, wherever it plays.
    const file = path.join(store, "compositions", "devlog", "composition.json");
    await writeFile(file, JSON.stringify({ ...(JSON.parse(await readFile(file, "utf8")) as object), adopted: { producer: "t", path: "video/videos/concept", at: "2026-12-25T12:00:00.000Z" } }));
    await new Compositions(new Store(store), () => null, { marks: async () => [] } as never).sceneRecipe("devlog", "chapter", producer, "brought");
    expect(await readFile(path.join(producer, "recipes", "brought", "scene.html"), "utf8")).toMatch(/<[^>]*data-composition-id="\{\{id\}\}"[^>]*data-brought-in="true"|data-brought-in="true"[^>]*data-composition-id="\{\{id\}\}"/);
    const recipe = JSON.parse(await readFile(path.join(producer, "recipes", "chapter-card", "recipe.json"), "utf8")) as { parameters: { name: string; role?: string; default: unknown }[] };
    expect(recipe.parameters).toEqual([
      { name: "heading", title: "Heading", type: { kind: "text" }, default: "Chapter two", role: "variable" },
      { name: "seconds", title: "Length", about: "How long the scene plays.", type: { kind: "number", min: 0.5, max: 120, unit: "s" }, default: 2 },
    ]);
  }, 30_000);
});

