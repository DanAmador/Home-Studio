import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CatalogItem } from "@homestudio/contract/catalog";
import { sceneVariables } from "../src/compositions/scene-shots";
import { resolveConfig } from "../src/config";
import { asTemplate, type AddItem } from "../src/hyperframes-items";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A block's declared variables survive becoming a scene (HomeStudio#143). HyperFrames' registry ships a block as a
 * whole page and declares its variables (`data-composition-variables`) on the page's `<html>` for 47 of the 63
 * blocks that declare any; `asTemplate` kept the body and dropped the attribute, so a title card installed, played
 * and showed its sample words with nothing to set. The declaration is carried onto the scene's root, where the SDK
 * reads a template's declarations and the inspector shows them; a root that declares keeps its own.
 */

const TITLE = '[{ "id": "headline", "type": "string", "label": "Headline", "default": "CLARITY" }, { "id": "tint", "type": "color", "label": "Tint", "default": "#cfe9ff" }]';
const ROOT_OWN = '[{ "id": "headline", "type": "string", "label": "Own headline", "default": "FROM THE ROOT" }, { "id": "speed", "type": "number", "label": "Speed", "default": 2 }]';

const page = (opts: { html?: string; root?: string }) => `<!doctype html>
<!-- a comment that says <html> is the page, as bar-chart-race's does -->
<html lang="en"${opts.html ? ` data-composition-variables='${opts.html}'` : ""}>
  <head>
    <meta charset="UTF-8" />
    <style>#stage { position: absolute; inset: 0; background: #ff0000; }</style>
  </head>
  <body>
    <div id="stage" data-composition-id="card" data-start="0" data-duration="2" data-width="1920" data-height="1080"${opts.root ? ` data-composition-variables='${opts.root}'` : ""}></div>
    <script>window.__timelines = window.__timelines || {}; window.__timelines["card"] = gsap.timeline({ paused: true });</script>
  </body>
</html>
`;

const idsOf = async (html: string) => (await sceneVariables(asTemplate(html, "card"))).map((v) => v.id);

describe("asTemplate and a page's declared variables", () => {
  it("carries a declaration made on <html> onto the scene's root, where the page said it only there", async () => {
    const template = asTemplate(page({ html: TITLE }), "card");
    expect(template).toMatch(/<div id="stage" data-composition-id="card"[^>]*data-composition-variables='\[/);
    const declared = await sceneVariables(template);
    expect(declared.map((v) => v.id)).toEqual(["headline", "tint"]);
    expect(declared[0]).toMatchObject({ type: "string", label: "Headline", default: "CLARITY" });
  });

  it("leaves a declaration made on the root as it is", async () => {
    const html = page({ root: ROOT_OWN });
    expect(asTemplate(html, "card")).toContain(`data-composition-variables='${ROOT_OWN}'`);
    expect(await idsOf(html)).toEqual(["headline", "speed"]);
  });

  it("keeps the root's own entry where both give an id, and takes from <html> only the ids the root does not", async () => {
    const declared = await sceneVariables(asTemplate(page({ html: TITLE, root: ROOT_OWN }), "card"));
    expect(declared.map((v) => v.id).sort()).toEqual(["headline", "speed", "tint"]);
    expect(declared.find((v) => v.id === "headline")).toMatchObject({ label: "Own headline", default: "FROM THE ROOT" });
  });

  it("adds nothing for a page that declares on neither", async () => {
    const html = page({});
    expect(asTemplate(html, "card")).not.toContain("data-composition-variables");
    expect(await idsOf(html)).toEqual([]);
  });

  it("leaves the root alone when <html>'s declaration is not JSON, rather than writing a broken one", async () => {
    const html = page({ html: "not json", root: ROOT_OWN });
    expect(asTemplate(html, "card")).toContain(`data-composition-variables='${ROOT_OWN}'`);
  });

  it("is not fooled by a script or a comment that says <html> or data-composition-variables", async () => {
    const html = page({ html: TITLE }).replace("</body>", `<script>/* <html data-composition-variables='[]'> */</script></body>`);
    expect(await idsOf(html)).toEqual(["headline", "tint"]);
  });

  it("leaves a template, and a fragment with no body, as they were", () => {
    const template = `<template id="x"><div data-composition-id="x"></div></template>`;
    expect(asTemplate(template, "x")).toBe(template);
    const fragment = `<div data-composition-id="x"></div>`;
    expect(asTemplate(fragment, "x")).toBe(fragment);
  });
});

describe("a scene made from a block that declares on <html>", () => {
  const FIXTURE: CatalogItem[] = [{ name: "card", type: "block", title: "Card", description: "A title card", tags: ["title-card"], dimensions: { width: 1920, height: 1080 }, duration: 2 }];
  const fakeAdd: AddItem = async (folder, name) => {
    const rel = `compositions/${name}.html`;
    await mkdir(path.join(folder, "compositions"), { recursive: true });
    await writeFile(path.join(folder, rel), page({ html: TITLE }));
    await writeFile(path.join(folder, "hyperframes.json"), JSON.stringify({ paths: { blocks: "compositions", components: "compositions/components" } }));
    await writeFile(path.join(folder, "hyperframes.lock.json"), JSON.stringify({ [rel]: "hash" }));
    return { written: [rel], preserved: [] };
  };
  let engine: Engine;

  beforeEach(async () => {
    const made = await makeProducer();
    const store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
    engine = await createEngine({
      config,
      adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } },
      commitOf: async () => null,
      hyperframes: { readCatalog: async () => FIXTURE, add: fakeAdd },
    });
  });
  afterEach(async () => {
    await engine.close();
  });

  it("offers its variables on GET /api/compositions/:name, and takes values for them", async () => {
    const made = await engine.app.inject({ method: "POST", url: "/api/compositions", payload: { name: "intro", shots: [], width: 1920, height: 1080 } });
    expect(made.statusCode, made.body).toBe(201);
    const put = await engine.app.inject({ method: "POST", url: "/api/compositions/intro/hyperframes/items", payload: { name: "card", at: 0 } });
    expect(put.statusCode, put.body).toBe(201);

    const detail = await engine.app.inject({ method: "GET", url: "/api/compositions/intro" });
    const scene = (detail.json() as { shotsInOrder: { slot: string; variables: { id: string; default: unknown }[] }[] }).shotsInOrder.find((s) => s.slot === "card");
    expect(scene?.variables.map((v) => v.id)).toEqual(["headline", "tint"]);
    expect(scene?.variables[0]).toMatchObject({ default: "CLARITY" });

    const set = await engine.app.inject({ method: "PUT", url: "/api/compositions/intro/variables", payload: { slot: "card", values: { headline: "HELLO" } } });
    expect(set.statusCode, set.body).toBeLessThan(300);
    const after = await engine.app.inject({ method: "GET", url: "/api/compositions/intro" });
    const values = (after.json() as { shotsInOrder: { slot: string; values: Record<string, unknown> }[] }).shotsInOrder.find((s) => s.slot === "card")?.values;
    expect(values).toMatchObject({ headline: "HELLO" });
  }, 60_000);
});
