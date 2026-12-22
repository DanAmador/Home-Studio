import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CatalogItem } from "@homestudio/contract/catalog";
import { resolveConfig } from "../src/config";
import type { AddItem } from "../src/hyperframes-items";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A scene whose size is not the cut's says how it fits it (HomeStudio#131). The case the registry makes common:
 * 195 of its 210 blocks are 1920x1080 and six of the owner's 28 compositions are 1080x1920, where such a block
 * played at its own size, pinned to the top left, and everything past the top of the picture was lost. The
 * choice is `data-fit="whole"` or `"fill"` on the scene's host, with `data-fit-<format id>` where one format
 * wants the other; the engine writes the transform that makes it true, in `index.html` and in every format's
 * root. The arithmetic itself is tested in `formats.test.ts`, where the functions live.
 */

const FIXTURE: CatalogItem[] = [
  { name: "wide-card", type: "block", title: "Wide Card", description: "A 16:9 card, as nearly every block of the registry is", tags: ["title"], dimensions: { width: 1920, height: 1080 }, duration: 2 },
  { name: "tall-card", type: "block", title: "Tall Card", description: "One of the registry's twelve 1080x1920 blocks", tags: ["social"], dimensions: { width: 1080, height: 1920 }, duration: 2 },
];

/** A block as the registry ships one, a whole page painted to the edges of its own picture, so a snapshot says where it landed. */
const blockPage = (name: string, width: number, height: number) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <style>#${name}-stage { position: absolute; inset: 0; background: #ff0000; }</style>
  </head>
  <body>
    <div id="${name}-stage" data-composition-id="${name}" data-start="0" data-duration="2" data-width="${width}" data-height="${height}"></div>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["${name}"] = gsap.timeline({ paused: true });
    </script>
  </body>
</html>
`;

/** What the CLI leaves in a folder it ran `add` in, without reaching the network. */
const fakeAdd: AddItem = async (folder, name) => {
  const item = FIXTURE.find((i) => i.name === name)!;
  const rel = `compositions/${name}.html`;
  await mkdir(path.join(folder, "compositions"), { recursive: true });
  await writeFile(path.join(folder, rel), blockPage(name, item.dimensions!.width, item.dimensions!.height));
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
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const fileIn = (composition: string, rel: string) => path.join(store, "compositions", composition, rel);
const indexOf = (composition: string) => readFile(fileIn(composition, "index.html"), "utf8");
const hostOf = (html: string, slot: string) => new RegExp(`<div[^>]*data-composition-id="${slot}"[^>]*>`).exec(html)?.[0] ?? "";
/** A 1920x1080 block in a 1080x1920 picture: the full width, 607.5 px of picture, centred top to bottom. */
const WHOLE = "transform-origin: 0 0; transform: translate(0px, 656.25px) scale(0.5625)";

/** A cut of its own shape with no footage: 9x16 as six of the owner's are, or 16x9 as the other 22. */
const cut = async (name: string, width: number, height: number) => {
  const res = await call("POST", "/api/compositions", { name, shots: [], width, height });
  expect(res.statusCode, res.body).toBe(201);
};
const put = async (composition: string, block: string, at = 0) => {
  const res = await call("POST", `/api/compositions/${composition}/hyperframes/items`, { name: block, at });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { scene: { slot: string; seconds: number } };
};

describe("putting a block of another size on the cut", () => {
  it("is shown whole on a tall cut: its host says the fit, and carries the transform the engine wrote from it", async () => {
    await cut("short", 1080, 1920);
    await put("short", "wide-card");
    // The block's file keeps its own size, which is what lays it out; the fit says a choice and no size at all.
    expect(await readFile(fileIn("short", "compositions/wide-card.html"), "utf8")).toContain('data-width="1920" data-height="1080"');
    const host = hostOf(await indexOf("short"), "wide-card");
    expect(host).toContain('data-fit="whole"');
    expect(host).toContain(`style="${WHOLE}"`);
    expect(host).not.toContain("data-width");
  }, 120_000);

  it("says no fit for a block of the cut's own size, so a composition of the store's plays exactly as it did", async () => {
    await cut("wide", 1920, 1080);
    await put("wide", "wide-card");
    const html = await indexOf("wide");
    expect(hostOf(html, "wide-card")).not.toContain("data-fit");
    expect(html).not.toContain("transform");
  }, 120_000);

  it("fits the other way too: one of the registry's tall blocks on a landscape cut", async () => {
    await cut("wide", 1920, 1080);
    await put("wide", "tall-card");
    // The case the research rendered: a centred column 607.5 px wide.
    expect(hostOf(await indexOf("wide"), "tall-card")).toContain("transform: translate(656.25px, 0px) scale(0.5625)");
  }, 120_000);

  it("keeps its fit through a rewrite of the hosts, and through the move into a scene that holds scenes and back", async () => {
    await cut("short", 1080, 1920);
    await put("short", "wide-card");
    await put("short", "tall-card", 100);
    // Another scene rewrote `index.html`'s hosts: the fit and its transform are still said.
    const after = hostOf(await indexOf("short"), "wide-card");
    expect(after).toContain('data-fit="whole"');
    expect(after).toContain(WHOLE);

    // Grouped, the host moves into the holding scene's file, where its `style` is written new: the fit is what is kept.
    const grouped = await call("POST", "/api/compositions/short/scenes/group", { slots: ["wide-card", "tall-card"] });
    expect(grouped.statusCode, grouped.body).toBe(200);
    expect(hostOf(await indexOf("short"), "wide-card")).toBe("");
    const inside = hostOf(await readFile(fileIn("short", "compositions/group.html"), "utf8"), "wide-card");
    expect(inside).toContain('data-fit="whole"');
    // The holder's picture is the cut's, so the same transform, beside the style a held host is given and keeps.
    expect(inside).toContain("position: absolute; inset: 0;");
    expect(inside).toContain(WHOLE);
    expect(inside.match(/transform:/g)).toHaveLength(1);

    const ungrouped = await call("POST", "/api/compositions/short/scenes/group/ungroup");
    expect(ungrouped.statusCode, ungrouped.body).toBe(200);
    const lifted = hostOf(await indexOf("short"), "wide-card");
    expect(lifted).toContain('data-fit="whole"');
    expect(lifted).toContain(WHOLE);
  }, 180_000);

  it("takes the transform away again when the fit is no longer said", async () => {
    await cut("short", 1080, 1920);
    await put("short", "wide-card");
    const html = await indexOf("short");
    await writeFile(fileIn("short", "index.html"), html.replace(' data-fit="whole"', ""));
    // Any edit writes the hosts again: with no fit said, the host's own style stays and the transform goes.
    expect((await call("POST", "/api/compositions/short/hyperframes/items", { name: "tall-card", at: 100 })).statusCode).toBe(201);
    const host = hostOf(await indexOf("short"), "wide-card");
    expect(host).not.toContain("transform");
    expect(host).toContain('data-duration="2"');
  }, 180_000);

  it("is fitted again for every other format the cut renders in, each by its own value where it says one", async () => {
    await cut("short", 1080, 1920);
    await put("short", "wide-card");
    for (const size of [
      { width: 1920, height: 1080 },
      { width: 1080, height: 1080 },
    ]) {
      const added = await call("POST", "/api/compositions/short/formats", size);
      expect(added.statusCode, added.body).toBe(201);
    }
    // The root the player and the renderer read for a format, made from the cut as it is now.
    const root = async (format?: string) => (await call("GET", `/api/compositions/short/files/index.html${format ? `?format=${format}` : ""}`)).body;

    // The cut's own format plays `index.html` as written.
    expect(hostOf(await root(), "wide-card")).toContain(WHOLE);
    // In 16:9 the block is the picture's own size: the format gave its copy that size, so nothing is transformed.
    const wide = await root("16x9");
    expect(hostOf(wide, "wide-card")).toContain('data-fit="whole"');
    expect(hostOf(wide, "wide-card")).not.toContain("transform");
    // In a square one it is whole again, fitted to that picture.
    expect(hostOf(await root("1x1"), "wide-card")).toContain("transform: translate(0px, 236.25px) scale(0.5625);");

    // A format that wants the other choice says its own value, and only that format changes.
    const html = await indexOf("short");
    await writeFile(fileIn("short", "index.html"), html.replace('data-fit="whole"', 'data-fit="whole" data-fit-1x1="fill"'));
    expect(hostOf(await root("1x1"), "wide-card")).toContain("transform: translate(-420px, 0px) scale(1);");
    expect(hostOf(await root("16x9"), "wide-card")).not.toContain("transform");
  }, 180_000);

  it("fits a scene no block made by the same words, and fits nothing that says nothing", async () => {
    await cut("short", 1080, 1920);
    // A scene of another size written by hand: no fit is guessed for it, so it plays as it always has, which is
    // what every scene in the store does, none of them being of another size than its composition.
    const card = `<template id="card"><div id="card-root" data-composition-id="card" data-start="0" data-duration="3" data-width="1920" data-height="1080"><style>#card-root { background: #123; }</style><script>window.__timelines["card"] = gsap.timeline({ paused: true });</script></div></template>`;
    const added = await call("POST", "/api/compositions/short/authored", { slot: "card", html: card, seconds: 3, at: 0 });
    expect(added.statusCode, added.body).toBe(201);
    expect(await indexOf("short")).not.toContain("transform");

    // Said on its host, the fit is made true on the next rewrite of the hosts, whatever wrote the scene.
    const html = await indexOf("short");
    await writeFile(fileIn("short", "index.html"), html.replace('data-composition-id="card"', 'data-composition-id="card" data-fit="fill"'));
    await put("short", "wide-card", 100);
    const host = hostOf(await indexOf("short"), "card");
    expect(host).toContain('data-fit="fill"');
    expect(host).toContain("transform: translate(-1166.667px, 0px) scale(1.777778)");
  }, 180_000);
});

const asked = process.env.HOMESTUDIO_CLI_TESTS === "1";
// The suite gives each file a home of its own; the CLI's package cache and its browser live in the real one.
if (asked) process.env.HOME = userInfo().homedir;

/**
 * What a block of another size really looks like on a tall cut, rendered rather than reasoned about
 * (`HOMESTUDIO_CLI_TESTS=1`, like the installs with the real CLI; needs ffmpeg to read a pixel): a 1920x1080
 * block painted red on a 1080x1920 cut, with the fit the placement wrote, and with that transform taken away
 * again, which is what every such block did before HomeStudio#131.
 */
describe.skipIf(!asked)("a block of another size rendered on a tall cut", () => {
  /** One pixel of a picture, as red, green, blue. */
  const pixelAt = (file: string, x: number, y: number): number[] => [
    ...execFileSync("ffmpeg", ["-loglevel", "error", "-i", file, "-vf", `crop=2:2:${x}:${y},scale=1:1`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1024 }),
  ];
  const snapshot = async (name: string, at: number[]): Promise<string[]> => {
    const res = await engine.app.inject({
      method: "POST",
      url: "/mcp/compose",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "snapshot", arguments: { name, at } } },
    });
    const result = res.json().result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    return (JSON.parse(result.content[0]!.text) as { files: string[] }).files.map((f) => path.join(store, "compositions", name, f));
  };
  const red = (p: number[]) => p[0]! > 150 && p[1]! < 80 && p[2]! < 80;
  const black = (p: number[]) => p[0]! < 40 && p[1]! < 40 && p[2]! < 40;

  it("shows the block whole and centred, the picture black above and below it, where with no transform it was pinned to the top left", async () => {
    await cut("short", 1080, 1920);
    await put("short", "wide-card");
    const index = fileIn("short", "index.html");
    expect(await readFile(index, "utf8")).toContain(WHOLE);

    const [fitted] = await snapshot("short", [1]);
    // The block is 607.5 px of the picture's 1920, centred: red across the middle, black above and below it.
    expect(red(pixelAt(fitted!, 540, 960)), `middle: ${pixelAt(fitted!, 540, 960)}`).toBe(true);
    expect(red(pixelAt(fitted!, 40, 960)), `left edge: ${pixelAt(fitted!, 40, 960)}`).toBe(true);
    expect(black(pixelAt(fitted!, 540, 200)), `above: ${pixelAt(fitted!, 540, 200)}`).toBe(true);
    expect(black(pixelAt(fitted!, 540, 1700)), `below: ${pixelAt(fitted!, 540, 1700)}`).toBe(true);

    // The same cut with the transform taken away: what a block of another size did before it was fitted.
    await writeFile(index, (await readFile(index, "utf8")).replace(/ style="[^"]*"/, ""));
    const [bare] = await snapshot("short", [1]);
    expect(red(pixelAt(bare!, 540, 200)), `pinned top: ${pixelAt(bare!, 540, 200)}`).toBe(true);
    expect(black(pixelAt(bare!, 540, 1700)), `lost below: ${pixelAt(bare!, 540, 1700)}`).toBe(true);
    // The block's own box ends 1080 px down a 1920 px picture, and the rest of it is not there at all.
    expect(black(pixelAt(bare!, 540, 1200)), `lost middle: ${pixelAt(bare!, 540, 1200)}`).toBe(true);
  }, 600_000);
});
