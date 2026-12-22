import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, CompositionShot } from "@homestudio/contract/api";
import type { CatalogItem } from "@homestudio/contract/catalog";
import type { AppliedFormula, Formula } from "@homestudio/contract/formulas";
import { resolveConfig } from "../src/config";
import { checkedAgainst, cutOf } from "../src/formulas";
import { InstallFailed, type AddItem } from "../src/hyperframes-items";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Applying a formula (HomeStudio#126): `POST /api/compositions/:name/formulas/:id` makes a composition say what the
 * formula says it is made of, as one change. The rule the whole ticket is about: **applying twice leaves the
 * composition as it was after the first time** — the annotations of #123 are what is compared, so a second
 * application finds every piece said already, writes nothing and records no change.
 *
 * Nothing here reaches the network: the catalog is the fixture below and `add` writes what the CLI would leave in
 * the folder, as the save's own tests do.
 */

const FIXTURE: CatalogItem[] = [
  { name: "title-card", type: "block", title: "Title Card", description: "A heading over a dark card", tags: ["title"], dimensions: { width: 1920, height: 1080 }, duration: 4 },
  { name: "data-chart", type: "block", title: "Data Chart", description: "Bars grow to their values", tags: ["data"], dimensions: { width: 1920, height: 1080 }, duration: 3 },
  { name: "grain-overlay", type: "component", title: "Grain Overlay", description: "Animated film grain", tags: ["grain"] },
  { name: "badge-pop", type: "component", title: "Badge Pop", description: "A notification badge pops", tags: ["badge"] },
  // Tagged, so it is mounted over the scene playing and not put on the cut beside it (HomeStudio#140): a lower third of 2 s.
  { name: "lt-bar", type: "block", title: "Lower Third", description: "A name bar", tags: ["lower-third"], dimensions: { width: 1920, height: 1080 }, duration: 2 },
];

/** A block as the registry ships one: a whole page, its root named for the block, with a paused timeline of its own. */
const blockPage = (name: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <style>#${name}-stage { position: absolute; inset: 0; background: #101418; color: #fff; }</style>
  </head>
  <body>
    <div id="${name}-stage" data-composition-id="${name}" data-start="0" data-duration="3" data-width="1920" data-height="1080" data-composition-variables='[{"id":"heading","type":"string","label":"Heading","default":"Chapter two"},{"id":"note","type":"string","label":"Note","default":"-"}]'>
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

/** A scene of HyperFrames HTML written by hand, which no block made: what a component's `{at, seconds}` names. */
const CARD = `<template id="card"><div id="card-root" data-composition-id="card" data-start="0" data-duration="3" data-width="1920" data-height="1080"><style>#card-root { background: #123; }</style><h3>by hand</h3><script>window.__timelines["card"] = gsap.timeline({ paused: true });</script></div></template>`;

/** The items this run's `add` refuses, so a step in the middle of an application fails as the CLI failing would. */
let refuses: Set<string>;

const fakeAdd: AddItem = async (folder, name) => {
  if (refuses.has(name)) throw new InstallFailed(`HyperFrames' add did not install it: no such item "${name}"`);
  const item = FIXTURE.find((i) => i.name === name)!;
  const rel = item.type === "block" ? `compositions/${name}.html` : `compositions/components/${name}.html`;
  await mkdir(path.dirname(path.join(folder, rel)), { recursive: true });
  await writeFile(path.join(folder, rel), item.type === "block" ? blockPage(name) : COMPONENT_PAGES[name]!);
  await writeFile(path.join(folder, "hyperframes.json"), JSON.stringify({ paths: { blocks: "compositions", components: "compositions/components" } }));
  await writeFile(path.join(folder, "hyperframes.lock.json"), JSON.stringify({ [rel]: "hash" }));
  return { written: [rel], preserved: [] };
};

let engine: Engine;
let store: string;

beforeEach(async () => {
  refuses = new Set();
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
const folderOf = (composition: string) => path.join(store, "compositions", composition);

const cut = async (name: string, width = 1080, height = 1920) => {
  const res = await call("POST", "/api/compositions", { name, shots: [], width, height });
  expect(res.statusCode, res.body).toBe(201);
};
const put = async (composition: string, block: string, at = 0) => {
  const res = await call("POST", `/api/compositions/${composition}/hyperframes/items`, { name: block, at });
  expect(res.statusCode, res.body).toBe(201);
};
const applyComponent = async (composition: string, component: string, slot: string) => {
  const res = await call("POST", `/api/compositions/${composition}/scenes/${slot}/hyperframes/items`, { name: component });
  expect(res.statusCode, res.body).toBe(201);
};
const setValues = async (composition: string, slot: string, values: Record<string, string | number | boolean | null>) => {
  const res = await call("PUT", `/api/compositions/${composition}/variables`, { slot, values });
  expect(res.statusCode, res.body).toBe(200);
};
const saved = async (body: { composition: string; name: string; replace?: boolean }) => {
  const res = await call("POST", "/api/formulas", body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Formula;
};
/** A formula written into the store by hand: what no save makes (one block named twice, an item the registry has lost). */
const written = async (formula: Formula) => {
  await mkdir(path.join(store, "formulas"), { recursive: true });
  await writeFile(path.join(store, "formulas", `${formula.id}.json`), JSON.stringify(formula, null, 2));
  return formula;
};
const applied = async (composition: string, id: string) => {
  const res = await call("POST", `/api/compositions/${composition}/formulas/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as AppliedFormula;
};
const detailOf = async (composition: string) => (await call("GET", `/api/compositions/${composition}`)).json() as CompositionDetail;
/** What the composition is made of, as its scenes say it: the slots in the cut's order with their blocks, components and values. */
const madeOf = (detail: CompositionDetail) => detail.shotsInOrder.map((s) => ({ slot: s.slot, at: s.start, seconds: s.seconds, block: s.block, components: s.components ?? [], values: s.values }));

/** Every file of a composition's folder with what is in it, the history's log apart: what "the same composition" means on disk. */
async function filesIn(composition: string, dir = ""): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const folder = folderOf(composition);
  for (const e of await readdir(path.join(folder, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) for (const [k, v] of await filesIn(composition, rel)) out.set(k, v);
    else if (rel !== "edits.jsonl") out.set(rel, await readFile(path.join(folder, rel), "utf8"));
  }
  return out;
}
/** The composition's history: one line per change kept. */
async function history(composition: string): Promise<{ kind: string; label: string }[]> {
  const text = await readFile(path.join(folderOf(composition), "edits.jsonl"), "utf8").catch(() => "");
  return text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { kind: string; label: string })
    .map(({ kind, label }) => ({ kind, label }));
}

/** The formula the other tests apply: a title card with words of its own, grain on it, and a chart after it. */
async function opener(): Promise<Formula> {
  await cut("source");
  await put("source", "title-card", 0);
  await applyComponent("source", "grain-overlay", "title-card");
  await setValues("source", "title-card", { heading: "Devlog 12" });
  await put("source", "data-chart", 100);
  return saved({ composition: "source", name: "Opener" });
}

describe("applying a formula twice", () => {
  it("makes the composition say what the formula says, and the second application changes nothing at all", async () => {
    const formula = await opener();
    expect(formula.applications).toEqual([
      { kind: "block", block: "title-card", at: 0, seconds: 3, fit: "whole", values: { heading: "Devlog 12" } },
      { kind: "component", component: "grain-overlay", to: { application: 0 } },
      { kind: "block", block: "data-chart", at: 3, seconds: 3, fit: "whole" },
    ]);

    await cut("fresh");
    const first = await applied("fresh", "opener");
    expect(first.changed).toBe(true);
    expect(first.formula).toEqual({ id: "opener", name: "Opener" });
    expect(first.steps).toEqual([
      { application: 0, kind: "block", name: "title-card", slot: "title-card", placed: true, values: ["heading"] },
      { application: 1, kind: "component", name: "grain-overlay", slot: "title-card", applied: true },
      { application: 2, kind: "block", name: "data-chart", slot: "data-chart", placed: true },
    ]);
    expect(first.files).toEqual(["compositions/title-card.html", "compositions/components/grain-overlay.html", "compositions/data-chart.html"]);
    expect(madeOf(first.composition)).toEqual([
      { slot: "title-card", at: 0, seconds: 3, block: "title-card", components: ["grain-overlay"], values: { heading: "Devlog 12" } },
      { slot: "data-chart", at: 3, seconds: 3, block: "data-chart", components: [], values: {} },
    ]);
    // The same composition as the one the formula was read from, piece for piece.
    expect(madeOf(first.composition)).toEqual(madeOf(await detailOf("source")));

    const files = await filesIn("fresh");
    const log = await history("fresh");
    expect(log.filter((e) => e.label === "applied formula Opener")).toHaveLength(1);

    const second = await applied("fresh", "opener");
    expect(second.changed).toBe(false);
    expect(second.files).toEqual([]);
    // Every step found what it names said already: nothing placed, nothing applied, no value written.
    expect(second.steps).toEqual([
      { application: 0, kind: "block", name: "title-card", slot: "title-card" },
      { application: 1, kind: "component", name: "grain-overlay", slot: "title-card" },
      { application: 2, kind: "block", name: "data-chart", slot: "data-chart" },
    ]);
    expect(madeOf(second.composition)).toEqual(madeOf(first.composition));
    // Not one file differs, and the history records no change for the second application to take back.
    expect(await filesIn("fresh")).toEqual(files);
    expect(await history("fresh")).toEqual(log);
  }, 600_000);

  it("is one change Undo takes back whole, the installed files with the scenes", async () => {
    await opener();
    await cut("fresh");
    await applied("fresh", "opener");
    expect((await call("GET", "/api/compositions/fresh/undo")).json()).toMatchObject({ next: "applied formula Opener" });
    const undone = await call("POST", "/api/compositions/fresh/undo");
    expect(undone.statusCode, undone.body).toBe(200);
    const after = await detailOf("fresh");
    expect(after.shotsInOrder).toEqual([]);
    // What `add` wrote is part of the same change: a scene without its file, or a file without its scene, is never left.
    expect([...(await filesIn("fresh")).keys()].filter((f) => f.startsWith("compositions/"))).toEqual([]);
  }, 600_000);
});

describe("a composition that has drifted", () => {
  it("gets back only the block that is gone, and keeps the order the owner left", async () => {
    await opener();
    await cut("fresh");
    await applied("fresh", "opener");
    // The owner puts the chart first and takes the title card out.
    const order = await call("PUT", "/api/compositions/fresh/order", { slots: ["data-chart", "title-card"] });
    expect(order.statusCode, order.body).toBe(200);
    const moved = madeOf(await detailOf("fresh"));
    expect(moved.map((s) => s.slot)).toEqual(["data-chart", "title-card"]);

    // Applying again moves nothing back: the cut's order is the cut's.
    const again = await applied("fresh", "opener");
    expect(again.changed).toBe(false);
    expect(madeOf(again.composition)).toEqual(moved);

    const gone = await call("DELETE", "/api/compositions/fresh/shots/title-card");
    expect(gone.statusCode, gone.body).toBe(200);
    const back = await applied("fresh", "opener");
    expect(back.changed).toBe(true);
    expect(back.steps[0]).toEqual({ application: 0, kind: "block", name: "title-card", slot: "title-card", placed: true, values: ["heading"] });
    // Only the one that was gone came back, with its words and its component, and there is no second chart.
    expect(madeOf(back.composition)).toEqual([
      { slot: "title-card", at: 0, seconds: 3, block: "title-card", components: ["grain-overlay"], values: { heading: "Devlog 12" } },
      { slot: "data-chart", at: 3, seconds: 3, block: "data-chart", components: [], values: {} },
    ]);
  }, 600_000);

  it("writes the values the formula names over the owner's, leaves the ones it does not name, and makes no second scene for different words", async () => {
    await opener();
    await cut("fresh");
    await applied("fresh", "opener");
    // The owner types other words into the title card, and a value of his own the formula says nothing about.
    await setValues("fresh", "title-card", { heading: "my own words", note: "keep me" });
    const back = await applied("fresh", "opener");
    expect(back.steps[0]).toMatchObject({ slot: "title-card", values: ["heading"] });
    expect(back.steps[0]!.placed).toBeUndefined();
    expect(madeOf(back.composition)[0]!.values).toEqual({ heading: "Devlog 12", note: "keep me" });
    expect(back.composition.shotsInOrder).toHaveLength(2);

    // A formula whose words differ writes them onto the scene that is there.
    await setValues("source", "title-card", { heading: "Devlog 13" });
    await saved({ composition: "source", name: "Opener", replace: true });
    const later = await applied("fresh", "opener");
    expect(later.steps[0]).toMatchObject({ slot: "title-card", values: ["heading"] });
    expect(madeOf(later.composition)).toEqual([
      { slot: "title-card", at: 0, seconds: 3, block: "title-card", components: ["grain-overlay"], values: { heading: "Devlog 13", note: "keep me" } },
      { slot: "data-chart", at: 3, seconds: 3, block: "data-chart", components: [], values: {} },
    ]);
  }, 600_000);

  it("finds its blocks inside a holding scene the owner grouped them into, and their values on its hosts", async () => {
    await opener();
    await cut("fresh");
    await applied("fresh", "opener");
    const grouped = await call("POST", "/api/compositions/fresh/scenes/group", { slots: ["title-card", "data-chart"] });
    expect(grouped.statusCode, grouped.body).toBe(200);
    const inside = madeOf(await detailOf("fresh"));
    const again = await applied("fresh", "opener");
    expect(again.changed).toBe(false);
    expect(again.steps.map((s) => s.slot)).toEqual(["title-card", "title-card", "data-chart"]);
    expect(madeOf(again.composition)).toEqual(inside);
    // The words are the host's to hold, and the host moved into the holding scene's file: they are read and written there.
    await setValues("fresh", "title-card", { heading: "mine" });
    const back = await applied("fresh", "opener");
    expect(back.steps[0]).toMatchObject({ slot: "title-card", values: ["heading"] });
    expect((await detailOf("fresh")).shotsInOrder[0]!.scenes![0]!.values).toEqual({ heading: "Devlog 12" });
  }, 600_000);

  it("takes nothing away that the formula does not name", async () => {
    await opener();
    await cut("fresh");
    await applied("fresh", "opener");
    // A scene of the owner's own, and a component the formula says nothing about.
    const card = await call("POST", "/api/compositions/fresh/authored", { slot: "card", html: CARD, seconds: 3, at: 100 });
    expect(card.statusCode, card.body).toBe(201);
    await applyComponent("fresh", "badge-pop", "title-card");
    const his = madeOf(await detailOf("fresh"));
    const again = await applied("fresh", "opener");
    expect(again.changed).toBe(false);
    expect(madeOf(again.composition)).toEqual(his);
  }, 600_000);
});

describe("what a formula names and this cut has not got", () => {
  it("refuses the whole application for an item the registry no longer has, and writes nothing", async () => {
    const formula = await opener();
    await written({ ...formula, id: "lost", name: "Lost", applications: [formula.applications[0]!, { kind: "block", block: "gone-card", at: 3, seconds: 2 }] });
    await cut("fresh");
    const before = await filesIn("fresh");
    const log = await history("fresh");
    const res = await call("POST", "/api/compositions/fresh/formulas/lost");
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toMatch(/has no "gone-card".*was not applied at all/);
    // Not even the block it could have placed: nothing was installed and nothing put on the cut.
    expect((await detailOf("fresh")).shotsInOrder).toEqual([]);
    expect(await filesIn("fresh")).toEqual(before);
    expect(await history("fresh")).toEqual(log);
  }, 600_000);

  it("skips a component whose scene no block made and this cut has not got, and applies the rest", async () => {
    // A formula read from a cut where a component sat on a scene written by hand.
    await cut("hand", 1920, 1080);
    const card = await call("POST", "/api/compositions/hand/authored", { slot: "card", html: CARD, seconds: 3, at: 0 });
    expect(card.statusCode, card.body).toBe(201);
    await applyComponent("hand", "grain-overlay", "card");
    await put("hand", "title-card", 100);
    const formula = await saved({ composition: "hand", name: "By hand" });
    expect(formula.applications[0]).toEqual({ kind: "component", component: "grain-overlay", to: { at: 0, seconds: 3 } });

    await cut("fresh", 1920, 1080);
    const res = await applied("fresh", "by-hand");
    expect(res.changed).toBe(true);
    expect(res.steps[0]).toEqual({ application: 0, kind: "component", name: "grain-overlay", slot: undefined, skipped: expect.stringMatching(/no scene playing 3 s from 0 s/) as unknown as string });
    expect(res.steps[1]).toMatchObject({ kind: "block", name: "title-card", placed: true });
    expect(madeOf(res.composition)).toEqual([{ slot: "title-card", at: 0, seconds: 3, block: "title-card", components: [], values: {} }]);

    // Where the cut does have such a scene, the component goes on it, and a second application leaves it alone.
    const second = await call("POST", "/api/compositions/fresh/authored", { slot: "card", html: CARD, seconds: 3, at: 0 });
    expect(second.statusCode, second.body).toBe(201);
    const onto = await applied("fresh", "by-hand");
    expect(onto.steps[0]).toEqual({ application: 0, kind: "component", name: "grain-overlay", slot: "card", applied: true });
    expect(madeOf(onto.composition)[0]).toMatchObject({ slot: "card", components: ["grain-overlay"] });
    expect((await applied("fresh", "by-hand")).changed).toBe(false);
  }, 600_000);

  it("leaves the composition exactly as it stood when a step in the middle fails", async () => {
    await opener();
    await cut("fresh");
    const before = await filesIn("fresh");
    const log = await history("fresh");
    refuses.add("data-chart");
    const res = await call("POST", "/api/compositions/fresh/formulas/opener");
    expect(res.statusCode).toBe(502);
    // The title card was installed, put on the cut and given its words before the chart failed: all of it is put back.
    expect((await detailOf("fresh")).shotsInOrder).toEqual([]);
    expect(await filesIn("fresh")).toEqual(before);
    expect(await history("fresh")).toEqual(log);
    // And with the chart installing again, the whole formula lands.
    refuses.clear();
    expect((await applied("fresh", "opener")).steps.filter((s) => s.placed)).toHaveLength(2);
  }, 600_000);
});

describe("a formula that names one block twice", () => {
  it("makes a scene for each, each from the block itself, and changes nothing the second time", async () => {
    const formula = await opener();
    await written({
      ...formula,
      id: "twice",
      name: "Twice",
      applications: [
        { kind: "block", block: "title-card", at: 0, seconds: 3, values: { heading: "One" } },
        { kind: "component", component: "grain-overlay", to: { application: 0 } },
        { kind: "block", block: "title-card", at: 3, seconds: 3, values: { heading: "Two" } },
      ],
    });
    await cut("fresh");
    const res = await applied("fresh", "twice");
    expect(res.steps.map((s) => s.slot)).toEqual(["title-card", "title-card", "title-card-2"]);
    expect(madeOf(res.composition)).toEqual([
      { slot: "title-card", at: 0, seconds: 3, block: "title-card", components: ["grain-overlay"], values: { heading: "One" } },
      // The second scene is made from the block as the registry ships it, not from the first with the grain in it.
      { slot: "title-card-2", at: 3, seconds: 3, block: "title-card", components: [], values: { heading: "Two" } },
    ]);
    expect(await readFile(path.join(folderOf("fresh"), "compositions/title-card-2.html"), "utf8")).not.toContain("grain");
    const again = await applied("fresh", "twice");
    expect(again.changed).toBe(false);
    expect(again.steps.map((s) => s.slot)).toEqual(["title-card", "title-card", "title-card-2"]);
  }, 600_000);
});

/** The two pure readings applying is made of, without a store or a composition. */
describe("the cut and the formula as applying reads them", () => {
  const scene = (over: Partial<CompositionShot> & { slot: string }): CompositionShot =>
    ({ producer: "", shot: "", recipe: null, start: 0, seconds: 2, head: 0, rate: 1, width: 1920, height: 1080, filmedAt: null, cues: [], elements: [], variables: [], values: {}, marksChanged: false, camera: [], copy: {}, copyOf: {}, ...over }) as unknown as CompositionShot;

  it("flattens the cut in its own order, with a holding scene's start added to its scenes' and its file as their host's", () => {
    const shots = [
      scene({ slot: "late", start: 5, seconds: 1, block: "data-chart" }),
      scene({ slot: "open", start: 0, seconds: 2, block: "title-card", components: ["grain-overlay"], values: { heading: "Hi" } }),
      scene({ slot: "holder", start: 6, seconds: 4, scenes: [scene({ slot: "inner", start: 1, seconds: 2, block: "title-card", overlays: [{ slot: "inner-over", block: "lt-clean-bar", at: 0.5, seconds: 2 }] })] }),
    ];
    expect(cutOf(shots)).toEqual([
      { slot: "open", at: 0, seconds: 2, block: "title-card", components: ["grain-overlay"], overlays: [], values: { heading: "Hi" }, file: "index.html" },
      { slot: "late", at: 5, seconds: 1, block: "data-chart", components: [], overlays: [], values: {}, file: "index.html" },
      { slot: "holder", at: 6, seconds: 4, components: [], overlays: [], values: {}, file: "index.html" },
      // A scene carries the blocks laid over it by name, at any depth: what tells a second apply that a mount is there already.
      { slot: "inner", at: 7, seconds: 2, block: "title-card", components: [], overlays: ["lt-clean-bar"], values: {}, file: "compositions/holder.html" },
    ]);
  });

  it("refuses a formula the registry cannot answer, or whose own record does not read, before anything runs", () => {
    const formula = (applications: Formula["applications"]): Formula => ({ id: "f", name: "F", from: "c", savedAt: "2026-10-23T00:00:00.000Z", applications });
    const ok = formula([{ kind: "block", block: "title-card", at: 0, seconds: 3 }, { kind: "component", component: "grain-overlay", to: { application: 0 } }]);
    expect([...checkedAgainst(ok, FIXTURE).keys()]).toEqual(["title-card", "grain-overlay"]);
    expect(() => checkedAgainst(formula([{ kind: "block", block: "nope", at: 0, seconds: 3 }]), FIXTURE)).toThrow(/has no "nope"/);
    // The kinds are the registry's to say: a block the formula has as a component is the same refusal.
    expect(() => checkedAgainst(formula([{ kind: "component", component: "title-card", to: { at: 0, seconds: 1 } }]), FIXTURE)).toThrow(/is a block now/);
    expect(() => checkedAgainst(formula([{ kind: "component", component: "grain-overlay", to: { application: 3 } }]), FIXTURE)).toThrow(/not a block put on the cut before it/);
    expect(() => checkedAgainst(formula([{ kind: "block", block: "title-card", at: 0, seconds: 3, values: { "not a name": "x" } }]), FIXTURE)).toThrow(/can't name a variable/);
    expect(() => checkedAgainst(formula([{ kind: "block", block: "title-card", at: 0, seconds: 3, values: { heading: {} as never } }]), FIXTURE)).toThrow(/not a string, a number or a boolean/);
  });
});

describe("a formula carries an overlay (HomeStudio#146)", () => {
  /** A cut whose one scene is a title card with a lower third laid over it, 1 s in. */
  const withOverlay = async (name: string) => {
    await cut(name);
    await put(name, "title-card", 0);
    const res = await call("POST", `/api/compositions/${name}/hyperframes/items`, { name: "lt-bar", at: 1 });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().mounted).toMatchObject({ over: "title-card", start: 1 });
    return res.json().mounted as { slot: string; over: string; start: number; seconds: number };
  };

  it("saves a mounted overlay as one, with the scene it covers, the offset into it and what it plays", async () => {
    const mounted = await withOverlay("source");
    const formula = await saved({ composition: "source", name: "Badged" });
    // Not a block put on the cut: a block laid over the scene application 0 made, said the way a component says its scene.
    expect(formula.applications).toEqual([
      { kind: "block", block: "title-card", at: 0, seconds: 3, fit: "whole" },
      { kind: "overlay", block: "lt-bar", over: { application: 0 }, start: 1, seconds: mounted.seconds },
    ]);
  });

  it("mounts it over the right scene when the formula is applied elsewhere, rather than putting it on the cut", async () => {
    await withOverlay("source");
    const formula = await saved({ composition: "source", name: "Badged" });
    await cut("second");
    const result = await applied("second", formula.id);
    expect(result.changed).toBe(true);
    expect(result.steps).toMatchObject([
      { kind: "block", name: "title-card", placed: true },
      { kind: "overlay", name: "lt-bar", over: "title-card", mounted: true },
    ]);
    // One scene and not two: the whole point, since a formula that placed it would put a 2 s bar on black into the cut.
    const detail = await detailOf("second");
    expect(detail.shotsInOrder.map((s) => s.slot)).toEqual(["title-card"]);
    expect(detail.shotsInOrder[0]!.overlays).toEqual([{ slot: "title-card-over", block: "lt-bar", at: 1, seconds: 2 }]);
  });

  it("changes nothing at all the second time, the mount being said by the scene's own annotation", async () => {
    await withOverlay("source");
    const formula = await saved({ composition: "source", name: "Badged" });
    await cut("second");
    await applied("second", formula.id);
    const files = await filesIn("second");
    const was = await history("second");

    const again = await applied("second", formula.id);
    expect(again.changed).toBe(false);
    // Every step found what it names said already: nothing placed, nothing mounted.
    expect(again.steps.map((s) => ({ kind: s.kind, placed: s.placed, mounted: s.mounted }))).toEqual([
      { kind: "block", placed: undefined, mounted: undefined },
      { kind: "overlay", placed: undefined, mounted: undefined },
    ]);
    expect(await filesIn("second")).toEqual(files);
    expect(await history("second")).toEqual(was);
  });

  it("keeps a scene of its own for a tagged block the owner deliberately put on its own", async () => {
    await cut("source");
    await put("source", "title-card", 0);
    // "Put it on its own": the composition then says it is a scene made from the block, and a save reads what it says.
    const res = await call("POST", "/api/compositions/source/hyperframes/items", { name: "lt-bar", at: 1, alone: true });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().scene).toMatchObject({ slot: "lt-bar" });
    const formula = await saved({ composition: "source", name: "Both" });
    expect(formula.applications.map((a) => a.kind)).toEqual(["block", "block"]);

    await cut("second");
    const result = await applied("second", formula.id);
    expect(result.steps.every((s) => s.kind === "block" && s.placed)).toBe(true);
    // Two scenes as the source has them, in its order, and nothing laid over anything: the block kept what the owner chose.
    const detail = await detailOf("second");
    expect(detail.shotsInOrder.map((s) => s.slot)).toEqual((await detailOf("source")).shotsInOrder.map((s) => s.slot));
    expect(detail.shotsInOrder.map((s) => s.block)).toEqual(["lt-bar", "title-card"]);
    expect(detail.shotsInOrder.flatMap((s) => s.overlays ?? [])).toEqual([]);
  });

  it("says so and goes on where this cut has no scene for the overlay to go over", async () => {
    await withOverlay("source");
    const formula = await saved({ composition: "source", name: "Badged" });
    // A formula whose block application is skipped leaves the overlay with no scene: it says which, and the rest still runs.
    const lone = await written({ ...formula, id: "lone", name: "Lone", applications: [{ kind: "overlay", block: "lt-bar", over: { at: 40, seconds: 3 }, start: 1, seconds: 2 }] });
    await cut("second");
    const result = await applied("second", lone.id);
    expect(result.changed).toBe(false);
    expect(result.steps[0]!.skipped).toContain("no scene playing 3 s from 40 s");
    expect((await detailOf("second")).shotsInOrder).toEqual([]);
  });
});
