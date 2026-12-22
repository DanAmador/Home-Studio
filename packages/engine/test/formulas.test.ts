import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionShot } from "@homestudio/contract/api";
import type { CatalogItem } from "@homestudio/contract/catalog";
import type { Formula, FormulaList } from "@homestudio/contract/formulas";
import { resolveConfig } from "../src/config";
import { applicationsOf, Formulas, idOf } from "../src/formulas";
import type { AddItem } from "../src/hyperframes-items";
import { createEngine, type Engine } from "../src/server";
import { Store } from "../src/store";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A formula (HomeStudio#125): what a composition is made of, read out of its annotations and saved in the store
 * under a name, beside the compositions and not inside one. The annotations are #123's (`data-block` and
 * `data-components` on a scene's root), #131's (`data-fit` on its host) and #143's (the values a block's declared
 * variables were given). Applying a formula is #126 and is not here.
 */

const FIXTURE: CatalogItem[] = [
  { name: "title-card", type: "block", title: "Title Card", description: "A heading over a dark card", tags: ["title"], dimensions: { width: 1920, height: 1080 }, duration: 4 },
  { name: "data-chart", type: "block", title: "Data Chart", description: "Bars grow to their values", tags: ["data"], dimensions: { width: 1920, height: 1080 }, duration: 3 },
  { name: "grain-overlay", type: "component", title: "Grain Overlay", description: "Animated film grain", tags: ["grain"] },
  { name: "badge-pop", type: "component", title: "Badge Pop", description: "A notification badge pops", tags: ["badge"] },
];

/** A block as the registry ships one: a whole page, its root named for the block, with a paused timeline of its own. */
const blockPage = (name: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <style>#${name}-stage { position: absolute; inset: 0; background: #101418; color: #fff; }</style>
  </head>
  <body>
    <div id="${name}-stage" data-composition-id="${name}" data-start="0" data-duration="3" data-width="1920" data-height="1080" data-composition-variables='[{"id":"heading","type":"string","label":"Heading","default":"Chapter two"}]'>
      <h2 id="${name}-heading" data-var-text="heading">Chapter two</h2>
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      var tl = gsap.timeline({ paused: true });
      tl.fromTo("#${name}-heading", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 0);
      window.__timelines["${name}"] = tl;
    </script>
  </body>
</html>
`;

/** Components as the registry ships two of them: a snippet named by an id, and one named by a class with a note of plain timeline calls. */
const COMPONENT_PAGES: Record<string, string> = {
  "grain-overlay": `<!--
  Grain Overlay: animated film grain texture.
-->

<div id="grain-overlay" style="position: absolute; inset: 0; pointer-events: none;">
  <div class="grain-texture"></div>
</div>

<style>
  #grain-overlay .grain-texture { position: absolute; inset: -50%; opacity: 0.15; }
</style>
`,
  "badge-pop": `<!--
  Badge Pop: a notification badge.
-->

<div class="hf-transition-badge-pop"><span class="hf-transition-badge-count">3</span></div>

<style>
  .hf-transition-badge-pop { position: absolute; left: 80px; top: 80px; }
</style>

<!--
  Timeline integration:
  tl.fromTo(".hf-transition-badge-count", { scale: 0 }, { scale: 1, duration: 0.4 }, 0);
-->
`,
};

/** What the CLI leaves in a folder it ran `add` in, without reaching the network. */
const fakeAdd: AddItem = async (folder, name) => {
  const item = FIXTURE.find((i) => i.name === name)!;
  const rel = item.type === "block" ? `compositions/${name}.html` : `compositions/components/${name}.html`;
  await mkdir(path.dirname(path.join(folder, rel)), { recursive: true });
  await writeFile(path.join(folder, rel), item.type === "block" ? blockPage(name) : COMPONENT_PAGES[name]!);
  await writeFile(path.join(folder, "hyperframes.json"), JSON.stringify({ paths: { blocks: "compositions", components: "compositions/components" } }));
  await writeFile(path.join(folder, "hyperframes.lock.json"), JSON.stringify({ [rel]: "hash" }));
  return { written: [rel], preserved: [] };
};

/** A scene of HyperFrames HTML written by hand, which no block made and no component has been applied to. */
const CARD = `<template id="card"><div id="card-root" data-composition-id="card" data-start="0" data-duration="3" data-width="1920" data-height="1080"><style>#card-root { background: #123; }</style><h3>by hand</h3><script>window.__timelines["card"] = gsap.timeline({ paused: true });</script></div></template>`;


let engine: Engine;
let store: string;

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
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

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const fileIn = (composition: string, rel: string) => path.join(store, "compositions", composition, rel);
/** A cut with no footage: 1080x1920 as six of the owner's are, where a 1920x1080 block is fitted whole. */
const cut = async (name: string, width = 1080, height = 1920) => {
  const res = await call("POST", "/api/compositions", { name, shots: [], width, height });
  expect(res.statusCode, res.body).toBe(201);
};
const put = async (composition: string, block: string, at = 0) => {
  const res = await call("POST", `/api/compositions/${composition}/hyperframes/items`, { name: block, at });
  expect(res.statusCode, res.body).toBe(201);
};
const apply = async (composition: string, component: string, slot: string) => {
  const res = await call("POST", `/api/compositions/${composition}/scenes/${slot}/hyperframes/items`, { name: component });
  expect(res.statusCode, res.body).toBe(201);
};
const save = (body: { composition: string; name: string; replace?: boolean }) => call("POST", "/api/formulas", body);
const saved = async (body: { composition: string; name: string; replace?: boolean }) => {
  const res = await save(body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Formula;
};

describe("saving a composition as a formula", () => {
  it("names two blocks and the components between them in order, with their seconds, fits and values", async () => {
    await cut("opener");
    await put("opener", "title-card");
    await apply("opener", "grain-overlay", "title-card");
    await apply("opener", "badge-pop", "title-card");
    await put("opener", "data-chart", 100);
    // The words the title card was given for the variable it declares; the chart is left on its defaults.
    const set = await call("PUT", "/api/compositions/opener/variables", { slot: "title-card", values: { heading: "Devlog 12" } });
    expect(set.statusCode, set.body).toBe(200);

    const formula = await saved({ composition: "opener", name: "My devlog opener" });
    expect(formula).toMatchObject({ id: "my-devlog-opener", name: "My devlog opener", from: "opener" });
    expect(formula.savedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(formula.applications).toEqual([
      { kind: "block", block: "title-card", at: 0, seconds: 3, fit: "whole", values: { heading: "Devlog 12" } },
      { kind: "component", component: "grain-overlay", to: { application: 0 } },
      { kind: "component", component: "badge-pop", to: { application: 0 } },
      // A block left on its defaults carries no values, and a fit it was put with.
      { kind: "block", block: "data-chart", at: 3, seconds: 3, fit: "whole" },
    ]);
  }, 600_000);

  it("carries a format's own fit as its host says the word", async () => {
    await cut("opener");
    await put("opener", "title-card");
    const index = await readFile(fileIn("opener", "index.html"), "utf8");
    expect(index).toContain('data-fit="whole"');
    await writeFile(fileIn("opener", "index.html"), index.replace('data-fit="whole"', 'data-fit="whole" data-fit-16x9="none"'));
    const formula = await saved({ composition: "opener", name: "opener" });
    expect(formula.applications).toEqual([{ kind: "block", block: "title-card", at: 0, seconds: 3, fit: "whole", fits: { "16x9": "none" } }]);
  }, 300_000);

  it("reads scenes inside a holding scene, their hosts in its file, at their seconds of the cut and in the same order", async () => {
    await cut("opener");
    await put("opener", "title-card");
    await apply("opener", "badge-pop", "title-card");
    await put("opener", "data-chart", 100);
    const before = await saved({ composition: "opener", name: "flat" });
    const grouped = await call("POST", "/api/compositions/opener/scenes/group", { slots: ["title-card", "data-chart"] });
    expect(grouped.statusCode, grouped.body).toBe(200);
    const after = await saved({ composition: "opener", name: "grouped" });
    // The fit lives on the host, which moved into the holding scene's file: it is read from there.
    expect(after.applications).toEqual(before.applications);
  }, 600_000);

  it("keeps the components of a scene no block made, found by the second it plays at, and leaves out a scene that says nothing", async () => {
    await cut("cards", 1920, 1080);
    const added = await call("POST", "/api/compositions/cards/authored", { slot: "card", html: CARD, seconds: 3, at: 0 });
    expect(added.statusCode, added.body).toBe(201);
    // Nothing a block or a component made yet: refused, with the reason.
    const none = await save({ composition: "cards", name: "cards" });
    expect(none.statusCode).toBe(400);
    expect(none.json().message).toMatch(/no block and no component/);
    await apply("cards", "grain-overlay", "card");
    await put("cards", "title-card", 100);
    const formula = await saved({ composition: "cards", name: "cards" });
    expect(formula.applications).toEqual([
      { kind: "component", component: "grain-overlay", to: { at: 0, seconds: 3 } },
      { kind: "block", block: "title-card", at: 3, seconds: 3 },
    ]);
  }, 600_000);
});

describe("a composition that is made of nothing from the registry", () => {
  it("is refused, and nothing is written to the store", async () => {
    await cut("bare");
    const empty = await save({ composition: "bare", name: "nothing" });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().message).toMatch(/bare is made of no block and no component/);
    expect((await call("GET", "/api/formulas")).json()).toEqual({ formulas: [] });
    await expect(readFile(path.join(store, "formulas", "nothing.json"), "utf8")).rejects.toThrow();
  });

  it("is refused for a name with no letter or digit in it, and for a composition that is not there", async () => {
    await cut("bare");
    expect((await save({ composition: "bare", name: "  --  " })).statusCode).toBe(400);
    expect((await save({ composition: "nowhere", name: "x" })).statusCode).toBe(404);
  });
});

describe("the formulas list", () => {
  it("is empty before a save, lists what was saved by name, and answers one by its id", async () => {
    expect((await call("GET", "/api/formulas")).json()).toEqual({ formulas: [] });
    await cut("opener");
    await put("opener", "title-card");
    const zed = await saved({ composition: "opener", name: "Zed" });
    const alpha = await saved({ composition: "opener", name: "alpha card" });
    const list = (await call("GET", "/api/formulas")).json() as FormulaList;
    expect(list.formulas).toEqual([alpha, zed]);
    expect((await call("GET", "/api/formulas/zed")).json()).toEqual(zed);
    expect((await call("GET", "/api/formulas/nope")).statusCode).toBe(404);
    expect((await call("GET", "/api/formulas/..%2Fcompositions")).statusCode).toBe(404);
  }, 300_000);

  it("takes a formula out of the store, and answers one that isn't there with a 404", async () => {
    await cut("opener");
    await put("opener", "title-card");
    await saved({ composition: "opener", name: "Opener" });
    expect((await call("DELETE", "/api/formulas/opener")).statusCode).toBe(204);
    expect((await call("GET", "/api/formulas/opener")).statusCode).toBe(404);
    expect((await call("GET", "/api/formulas")).json()).toEqual({ formulas: [] });
    expect((await call("DELETE", "/api/formulas/opener")).statusCode).toBe(404);
    expect((await call("DELETE", "/api/formulas/..%2Fcompositions")).statusCode).toBe(404);
    // The composition it was saved from is untouched.
    expect((await call("GET", "/api/compositions/opener")).statusCode).toBe(200);
  }, 300_000);

  it("asks before a save writes over a formula of the same name, and writes over it when told to", async () => {
    await cut("opener");
    await put("opener", "title-card");
    const first = await saved({ composition: "opener", name: "Opener" });
    await apply("opener", "grain-overlay", "title-card");
    // Another spelling of the same name is the same formula.
    const again = await save({ composition: "opener", name: "opener" });
    expect(again.statusCode).toBe(409);
    expect((await call("GET", "/api/formulas/opener")).json()).toEqual(first);
    const over = await saved({ composition: "opener", name: "opener", replace: true });
    expect(over.applications.map((a) => a.kind)).toEqual(["block", "component"]);
    expect(((await call("GET", "/api/formulas")).json() as FormulaList).formulas).toHaveLength(1);
  }, 300_000);

  it("is a file of the store beside the compositions, outside every composition's folder, and reads back through a Formulas of its own", async () => {
    await cut("opener");
    await put("opener", "title-card");
    const formula = await saved({ composition: "opener", name: "My devlog opener" });
    const file = path.join(store, "formulas", "my-devlog-opener.json");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(formula);
    // A formula belongs to the owner and not to the cut: nothing of it is in the composition's folder.
    await expect(readFile(fileIn("opener", "formulas.json"), "utf8")).rejects.toThrow();
    // The composition can go and the formula stays: its `from` is a note, not a reference that has to resolve.
    expect((await call("DELETE", "/api/compositions/opener")).statusCode).toBeLessThan(300);
    const reopened = new Formulas(new Store(store), { read: () => Promise.reject(new Error("not needed")), folder: () => "" });
    expect(await reopened.read("my-devlog-opener")).toEqual(formula);
    expect((await reopened.list()).formulas).toEqual([formula]);
  }, 300_000);

  it("stops at a formulas file that is not JSON and never writes over it", async () => {
    await cut("opener");
    await put("opener", "title-card");
    await mkdir(path.join(store, "formulas"), { recursive: true });
    await writeFile(path.join(store, "formulas", "mine.json"), "{ not json");
    const res = await save({ composition: "opener", name: "mine", replace: true });
    expect(res.statusCode).toBe(409);
    expect(await readFile(path.join(store, "formulas", "mine.json"), "utf8")).toBe("{ not json");
    expect((await call("GET", "/api/formulas")).statusCode).toBe(409);
  }, 300_000);
});

/** The read itself, without a store or a composition: what the annotations of a cut's scenes come to. */
describe("what a cut's scenes come to as applications", () => {
  const scene = (over: Partial<CompositionShot> & { slot: string }): CompositionShot =>
    ({ producer: "", shot: "", recipe: null, start: 0, seconds: 2, head: 0, rate: 1, width: 1920, height: 1080, filmedAt: null, cues: [], elements: [], variables: [], values: {}, marksChanged: false, camera: [], copy: {}, copyOf: {}, ...over }) as unknown as CompositionShot;

  it("walks the cut in order, puts a scene's components right after its block, and adds a holding scene's start to its scenes'", () => {
    const shots = [
      scene({ slot: "late", start: 5, seconds: 1, block: "end-card" }),
      scene({ slot: "footage", start: 2, seconds: 3 }),
      scene({
        slot: "open",
        start: 0,
        seconds: 2,
        block: "title-card",
        components: ["grain-overlay"],
        values: { heading: "Hi", size: 3, bold: false },
      }),
      scene({ slot: "holder", start: 6, seconds: 4, scenes: [scene({ slot: "inner", start: 1, seconds: 2, block: "data-chart", components: ["badge-pop"] })] }),
    ];
    const hosts = new Map<string, Record<string, string>>([["open", { "data-fit": "fill" }], ["inner", { "data-fit-16x9": "whole", "data-fit": "none" }]]);
    expect(applicationsOf(shots, hosts)).toEqual([
      { kind: "block", block: "title-card", at: 0, seconds: 2, fit: "fill", values: { heading: "Hi", size: 3, bold: false } },
      { kind: "component", component: "grain-overlay", to: { application: 0 } },
      { kind: "block", block: "end-card", at: 5, seconds: 1 },
      // 6 (the holder's start) + 1 (its start in the holder), and the shared word `none` is no fit.
      { kind: "block", block: "data-chart", at: 7, seconds: 2, fits: { "16x9": "whole" } },
      { kind: "component", component: "badge-pop", to: { application: 3 } },
    ]);
    expect(applicationsOf([scene({ slot: "plain" })], new Map())).toEqual([]);
  });

  it("makes an id of a name by the store's own rule", () => {
    expect(idOf("My devlog opener")).toBe("my-devlog-opener");
    expect(idOf("  Opener #2 ")).toBe("opener-2");
    expect(idOf("!!!")).toBeNull();
  });
});
