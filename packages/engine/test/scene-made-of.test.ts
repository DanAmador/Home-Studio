import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, CompositionShot } from "@homestudio/contract/api";
import type { CatalogItem } from "@homestudio/contract/catalog";
import { resolveConfig } from "../src/config";
import type { AddItem } from "../src/hyperframes-items";
import { componentApplied, madeFromBlock, madeOf } from "../src/compositions/root";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A composition says which blocks and components it is made of (HomeStudio#123). A scene made from a block
 * carries `data-block="<name>"` on its own root, the components applied to it are listed on the same root in
 * `data-components`, in the order they were applied, and the composition's detail reports both, so a scene
 * knows what it came from. A hand-made scene carries neither and reports neither.
 *
 * There is no umbrella word: a thing from the registry is a block or a component. And there is no version in
 * either annotation: HyperFrames' registry is `main` for every CLI version, its catalog index carries no
 * per-item version across all 448 items and no item sets `minCliVersion` (HomeStudio#130).
 *
 * What the rest of this file watches is the trap `OWN` in `compositions/root.ts` is: both annotations are the
 * scene's own, in the scene's own file, which `syncHosts` never writes for a leaf, so they survive a rewrite of
 * the hosts, a grouping, an ungrouping and a removal. That is the side of `OWN` they sit on, and these tests are
 * what says so, as `scene-fit.test.ts` says it for a fit, which is a host's and is carried instead.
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
  const res = await call("POST", "/api/compositions", { name: "devlog", shots: [{ producer: "t", shot: "alpha" }] });
  expect(res.statusCode, res.body).toBe(201);
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const fileIn = (rel: string) => path.join(store, "compositions", "devlog", rel);
const detail = async (): Promise<CompositionDetail> => (await call("GET", "/api/compositions/devlog")).json() as CompositionDetail;
/** A scene of the detail at any depth, by its slot. */
const sceneOf = (shots: CompositionShot[], slot: string): CompositionShot | undefined => shots.flatMap((s) => [s, ...(s.scenes ?? [])]).find((s) => s.slot === slot);
const put = async (block: string, at = 0) => {
  const res = await call("POST", "/api/compositions/devlog/hyperframes/items", { name: block, at });
  expect(res.statusCode, res.body).toBe(201);
};
const apply = async (component: string, slot: string) => {
  const res = await call("POST", `/api/compositions/devlog/scenes/${slot}/hyperframes/items`, { name: component });
  expect(res.statusCode, res.body).toBe(201);
};

/** A scene of HyperFrames HTML written by hand, which no block made and no component has been applied to. */
const CARD = `<template id="card"><div id="card-root" data-composition-id="card" data-start="0" data-duration="3" data-width="1920" data-height="1080"><style>#card-root { background: #123; }</style><h3>by hand</h3><script>window.__timelines["card"] = gsap.timeline({ paused: true });</script></div></template>`;

describe("what a scene says it is made of", () => {
  it("says the block it was made from on its own root, by name and with no version, and reports it on the detail", async () => {
    await put("title-card");
    // On the scene's own root, beside what the scene says about itself: its size, its length, its variables.
    const scene = await readFile(fileIn("compositions/title-card.html"), "utf8");
    expect(scene).toContain('data-block="title-card"');
    expect(scene).not.toContain("@");
    // Not on its host, where what the composition says of a scene is said.
    expect(await readFile(fileIn("index.html"), "utf8")).not.toContain("data-block");

    const made = sceneOf((await detail()).shotsInOrder, "title-card")!;
    expect(made.block).toBe("title-card");
    expect(made.components).toBeUndefined();
    // The block's own declarations still reach the inspector, which is how a block's variables were already solved.
    expect(made.variables.map((v) => v.id)).toEqual(["heading"]);
  }, 180_000);

  it("reports both components of a scene two were applied to, in the order they were applied, as one list on its root", async () => {
    await put("title-card");
    await apply("grain-overlay", "title-card");
    await apply("badge-pop", "title-card");
    expect(await readFile(fileIn("compositions/title-card.html"), "utf8")).toContain('data-components="grain-overlay badge-pop"');
    const made = sceneOf((await detail()).shotsInOrder, "title-card")!;
    expect(made.components).toEqual(["grain-overlay", "badge-pop"]);
    expect(made.block).toBe("title-card");
  }, 240_000);

  it("says nothing at all of a hand-made scene, which is still a hand-made scene", async () => {
    const added = await call("POST", "/api/compositions/devlog/authored", { slot: "card", html: CARD, seconds: 3, at: 0 });
    expect(added.statusCode, added.body).toBe(201);
    expect(await readFile(fileIn("compositions/card.html"), "utf8")).not.toContain("data-block");
    const made = sceneOf((await detail()).shotsInOrder, "card")!;
    expect(made.block).toBeUndefined();
    expect(made.components).toBeUndefined();
    // Nor of a scene of footage, which no block made either.
    expect(sceneOf((await detail()).shotsInOrder, "alpha")?.block).toBeUndefined();
  }, 180_000);

  it("keeps both through a rewrite of the hosts, a grouping, an ungrouping and a removal", async () => {
    await put("title-card");
    await apply("badge-pop", "title-card");

    // A rewrite of the hosts: another scene on the cut writes `index.html`'s hosts again, and every host of a
    // holding scene's file with them. The annotations are the scene's own file's, which that never touches.
    await put("data-chart", 100);
    const after = sceneOf((await detail()).shotsInOrder, "title-card")!;
    expect(after.block).toBe("title-card");
    expect(after.components).toEqual(["badge-pop"]);

    // Grouped with the scene beside it (`data-chart` went in at 100 s, so it is last): the host moves out of
    // `index.html` into the holding scene's file, where it is written new.
    const grouped = await call("POST", "/api/compositions/devlog/scenes/group", { slots: ["title-card", "alpha"] });
    expect(grouped.statusCode, grouped.body).toBe(200);
    const inside = sceneOf((await detail()).shotsInOrder, "title-card")!;
    expect(inside.path).toEqual(["group"]);
    expect(inside.block).toBe("title-card");
    expect(inside.components).toEqual(["badge-pop"]);
    // The holding scene itself was made from no block: it holds scenes and plays nothing of its own.
    expect(sceneOf((await detail()).shotsInOrder, "group")?.block).toBeUndefined();

    // Ungrouped: the host comes back to `index.html`, written new again.
    const ungrouped = await call("POST", "/api/compositions/devlog/scenes/group/ungroup");
    expect(ungrouped.statusCode, ungrouped.body).toBe(200);
    const lifted = sceneOf((await detail()).shotsInOrder, "title-card")!;
    expect(lifted.block).toBe("title-card");
    expect(lifted.components).toEqual(["badge-pop"]);

    // And a removal, which writes the hosts once more without the scene that went.
    const removed = await call("DELETE", "/api/compositions/devlog/shots/data-chart");
    expect(removed.statusCode, removed.body).toBe(200);
    const kept = sceneOf((await detail()).shotsInOrder, "title-card")!;
    expect(kept.block).toBe("title-card");
    expect(kept.components).toEqual(["badge-pop"]);
    expect(await readFile(fileIn("compositions/title-card.html"), "utf8")).toContain('data-components="badge-pop"');
  }, 600_000);
});

/**
 * The annotation itself, as the install and the application write it and the detail reads it, without a
 * composition: what it does to a scene's root tag, and what it does not touch.
 */
describe("the annotation on a scene's root", () => {
  const root = `<template id="s"><div id="s" data-composition-id="s" data-duration="3" data-composition-variables='[{"id":"a","label":"A > B","default":"x"}]'><p>markup</p></div></template>`;

  it("says the block on the scene's root and leaves the rest of the file exactly as it was", () => {
    const said = madeFromBlock(root, "title-card");
    expect(said).toContain('data-composition-id="s" data-duration="3"');
    expect(said).toContain('data-block="title-card"');
    // A quoted value may hold `>`, as a declaration's JSON does: the root tag is read the way HTML reads one.
    expect(said).toContain(`'[{"id":"a","label":"A > B","default":"x"}]'`);
    expect(said).toContain("<p>markup</p>");
  });

  it("adds each component after those said already, and says one applied twice only once", () => {
    const one = componentApplied(root, "grain-overlay");
    expect(one).toContain('data-components="grain-overlay"');
    const two = componentApplied(one, "badge-pop");
    expect(two).toContain('data-components="grain-overlay badge-pop"');
    expect(componentApplied(two, "badge-pop")).toBe(two);
  });

  it("reads back what a root says, and nothing where it says nothing", () => {
    expect(madeOf(undefined)).toEqual({});
    expect(madeOf({ "data-composition-id": "s" })).toEqual({});
    expect(madeOf({ "data-block": "title-card" })).toEqual({ block: "title-card" });
    expect(madeOf({ "data-block": " title-card ", "data-components": " grain-overlay  badge-pop " })).toEqual({ block: "title-card", components: ["grain-overlay", "badge-pop"] });
  });

  it("leaves a fragment with no root alone, having nothing to say it on", () => {
    expect(madeFromBlock("<p>no root here</p>", "title-card")).toBe("<p>no root here</p>");
    expect(componentApplied("<p>no root here</p>", "badge-pop")).toBe("<p>no root here</p>");
  });
});
