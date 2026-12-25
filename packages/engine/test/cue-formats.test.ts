import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, Cue } from "@homestudio/contract/api";
import { cueAttributes, cueFormatAttributes, cueFormatProblem, cueHtml, cueOfElement } from "../src/compositions/cues";
import { formatScene } from "../src/compositions/project";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

const CUE: Cue = { id: "alpha-c1", kind: "caption", start: 1, duration: 2, text: "Hi", target: null, crop: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, pad: 0.25, textAt: "bottom", mark: null };

/** The attributes of the first tag with `id`, by name. */
const attrsOf = (html: string, id: string): Record<string, string> => {
  const tag = new RegExp(`<[a-zA-Z][^<>]*\\bid="${id}"[^<>]*>`).exec(html)![0];
  return Object.fromEntries([...tag.matchAll(/\s([a-zA-Z][\w:-]*)="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]));
};

describe("a cue's own values in a format", () => {
  it("are written as data-crop-<format> and data-text-at-<format>, and read back; a cue without any is as it was", () => {
    expect(cueHtml(CUE)).not.toContain("16x9");
    expect(cueAttributes(CUE)).not.toHaveProperty("data-crop-9x16");
    expect(cueOfElement(attrsOf(cueHtml(CUE), CUE.id), "Hi")).toEqual(CUE);

    const own: Cue = { ...CUE, formats: { "9x16": { crop: { x: 0, y: 0.5, w: 1, h: 0.25 }, textAt: { x: 0.5, y: 0.7 } }, "1x1": { textAt: "top" } } };
    const html = cueHtml(own);
    expect(html).toContain('data-crop-9x16="0,0.5,1,0.25" data-text-at-9x16="0.5,0.7" data-text-at-1x1="top"');
    expect(cueOfElement(attrsOf(html, CUE.id), "Hi")).toEqual(own);
    expect(cueAttributes(own)).toMatchObject({ "data-crop-9x16": "0,0.5,1,0.25", "data-text-at-9x16": "0.5,0.7", "data-text-at-1x1": "top" });
    // A key that isn't a format id never becomes an attribute name.
    expect(cueHtml({ ...CUE, formats: { 'x" onload="y': { textAt: "top" } } })).not.toContain("onload");
  });

  it("are set for one format, a field left out taken away", () => {
    expect(cueFormatAttributes("9x16", { textAt: "middle" })).toEqual({ "data-crop-9x16": null, "data-text-at-9x16": "middle" });
    expect(cueFormatAttributes("9x16", undefined)).toEqual({ "data-crop-9x16": null, "data-text-at-9x16": null });
    expect(cueFormatProblem({ crop: { x: 0, y: 0, w: 0, h: 1 } })).toMatch(/crop/);
    expect(cueFormatProblem({ textAt: "left" as never })).toMatch(/textAt/);
    expect(cueFormatProblem({ crop: { x: 0, y: 0, w: 1, h: 1 }, textAt: { x: 0.5, y: 0.5 } })).toBeNull();
  });

  it("play in that format's copy of the scene in place of the shared ones, and only there", () => {
    const own: Cue = { ...CUE, formats: { "9x16": { crop: { x: 0, y: 0.5, w: 1, h: 0.25 }, textAt: { x: 0.5, y: 0.7 } } } };
    const scene = `<template id="alpha"><div id="alpha-root" data-composition-id="alpha" data-width="1920" data-height="1080">${cueHtml(own)}</div></template>`;
    const tall = formatScene(scene, { width: 1920, height: 1080 }, { id: "9x16", width: 1080, height: 1920 });
    const played = attrsOf(tall, CUE.id);
    expect(played["data-crop"]).toBe("0,0.5,1,0.25");
    expect(played["data-text-at"]).toBe("0.5,0.7");
    expect(played).not.toHaveProperty("data-crop-9x16");
    expect(cueOfElement(played, "Hi")).toMatchObject({ crop: { x: 0, y: 0.5, w: 1, h: 0.25 }, textAt: { x: 0.5, y: 0.7 } });
    // A place in words, and words of the cue that need escaping, come through the swap as they were written.
    const quoted = cueHtml({ ...CUE, id: 'a"b', text: 'say "hi" & <go>', formats: { "9x16": { textAt: "top" } } });
    const swapped = formatScene(quoted, { width: 1920, height: 1080 }, { id: "9x16", width: 1080, height: 1920 });
    expect(swapped).toContain('id="a&quot;b"');
    expect(swapped).toContain('data-text-at="top"');
    expect(swapped).toContain('>say "hi" &amp; &lt;go&gt;</div>');
    // Another format plays the shared ones.
    const square = attrsOf(formatScene(scene, { width: 1920, height: 1080 }, { id: "1x1", width: 1080, height: 1080 }), CUE.id);
    expect([square["data-crop"], square["data-text-at"]]).toEqual(["0.1,0.2,0.3,0.4", "bottom"]);
  });
});

describe("a cue's own values over HTTP", () => {
  let engine: Engine;
  let store: string;
  const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
  const put = (body: unknown) => call("PUT", "/api/compositions/first/cues", body);
  const slotFile = () => readFile(path.join(store, "compositions", "first", "compositions", "alpha.html"), "utf8");

  beforeEach(async () => {
    const made = await makeProducer();
    store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
    expect((await call("POST", "/api/compositions", { name: "first", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);
    expect((await put({ slot: "alpha", cue: CUE })).statusCode).toBe(200);
  });
  afterEach(async () => engine.close());

  it("sets, changes and clears one format's own box and words, leaving the shared ones; never its own shape's", async () => {
    const tall = { crop: { x: 0, y: 0.5, w: 1, h: 0.25 }, textAt: { x: 0.5, y: 0.7 } };
    // Its own shape, 16x9, is the shared values; a format it doesn't render in has none.
    expect((await put({ slot: "alpha", cue: { ...CUE, formats: { "16x9": tall } }, format: "16x9" })).statusCode).toBe(409);
    expect((await put({ slot: "alpha", cue: { ...CUE, formats: { "9x16": tall } }, format: "9x16" })).statusCode).toBe(404);
    expect((await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 })).statusCode).toBe(201);

    // The shared values sent with a format's are left as they are on disk.
    const set = (await put({ slot: "alpha", cue: { ...CUE, text: "ignored", crop: { x: 0, y: 0, w: 1, h: 1 }, formats: { "9x16": tall } }, format: "9x16" })).json() as CompositionDetail;
    expect(set.shotsInOrder[0]!.cues[0]).toEqual({ ...CUE, formats: { "9x16": tall } });
    expect(attrsOf(await slotFile(), CUE.id)).toMatchObject({ "data-crop": "0.1,0.2,0.3,0.4", "data-crop-9x16": "0,0.5,1,0.25", "data-text-at-9x16": "0.5,0.7" });

    // A field left out gives the format the shared one back.
    const words = (await put({ slot: "alpha", cue: { ...CUE, formats: { "9x16": { textAt: "top" } } }, format: "9x16" })).json() as CompositionDetail;
    expect(words.shotsInOrder[0]!.cues[0]!.formats).toEqual({ "9x16": { textAt: "top" } });

    // The 9:16 root plays a copy taking it.
    await call("GET", "/api/compositions/first/files/index.html?format=9x16");
    const copy = await readFile(path.join(store, "compositions", "first", "homestudio-made", "formats", "9x16", "compositions", "alpha.html"), "utf8");
    expect(attrsOf(copy, CUE.id)).toMatchObject({ "data-text-at": "top", "data-crop": "0.1,0.2,0.3,0.4" });

    // Editing the shared cue keeps the format's own.
    const shared = (await put({ slot: "alpha", cue: { ...CUE, text: "There" } })).json() as CompositionDetail;
    expect(shared.shotsInOrder[0]!.cues[0]).toMatchObject({ text: "There", formats: { "9x16": { textAt: "top" } } });

    // No entry for the format: it plays the shared ones again.
    const cleared = (await put({ slot: "alpha", cue: { ...CUE, text: "There" }, format: "9x16" })).json() as CompositionDetail;
    expect(cleared.shotsInOrder[0]!.cues[0]).toEqual({ ...CUE, text: "There" });
    expect(await slotFile()).not.toContain("9x16");
  });

  it("refuses values that don't read, a format that isn't one, and a cue that isn't there", async () => {
    await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 });
    expect((await put({ slot: "alpha", cue: { ...CUE, formats: { "9x16": { crop: { x: 0, y: 0, w: -1, h: 1 } } } }, format: "9x16" })).statusCode).toBe(400);
    expect((await put({ slot: "alpha", cue: { ...CUE, formats: { "9x16": { textAt: "left" } } }, format: "9x16" })).statusCode).toBe(400);
    expect((await put({ slot: "alpha", cue: { ...CUE, formats: { wide: { textAt: "top" } } } })).statusCode).toBe(400);
    expect((await put({ slot: "alpha", cue: CUE, format: "tall" })).statusCode).toBe(400);
    expect((await put({ slot: "alpha", cue: { ...CUE, id: "alpha-none", formats: { "9x16": { textAt: "top" } } }, format: "9x16" })).statusCode).toBe(404);
    expect(await slotFile()).not.toContain("9x16");
  });
});
