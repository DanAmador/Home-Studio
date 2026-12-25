import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { threeScript } from "@homestudio/runtime/bundle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";
import { threeScene } from "./three-scene";

// A busy machine stretches an engine start and a scene's lint; a hang still fails.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

/** three.js in a composition (3D devlog worlds 801): one plain script, `.hyper/three-gpu.js`, only where a scene loads it. */

let engine: Engine;
let store: string;

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
});
afterEach(async () => {
  await engine.close();
});

const post = async (url: string, payload?: unknown) => {
  const res = await engine.app.inject({ method: "POST", url, payload: payload as never });
  expect(res.statusCode, res.body).toBeLessThan(300);
};
const make = (name: string, shot = "alpha") => post("/api/compositions", { name, shots: [{ producer: "t", shot }] });
const author = (name: string, slot: string, html: string) => post(`/api/compositions/${name}/authored`, { slot, html, seconds: 1 });
const played = async (name: string) => (await engine.app.inject({ method: "GET", url: `/api/compositions/${name}/files/index.html` })).body;
const script = (name: string) => path.join(store, "compositions", name, ".hyper", "three-gpu.js");

const flat = (slot: string, more = "") => `<template id="${slot}">
  <div data-composition-id="${slot}" data-width="1920" data-height="1080">
    <h2 id="${slot}-words">No depth</h2>${more}
  </div>
  <script>
    window.__timelines["${slot}"] = gsap.timeline({ paused: true }).fromTo("#${slot}-words", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 0);
  </script>
</template>
`;

describe("the 3D script", () => {
  it("is one plain script that sets THREE and TSL, with three in it once", async () => {
    const text = await threeScript();
    const page: Record<string, unknown> = { console, performance, setTimeout, clearTimeout, URL, TextDecoder, TextEncoder, AbortController };
    page.self = page;
    // vm.runInNewContext reads a classic script: an import or an export in it would throw.
    vm.runInNewContext(text, page);
    const { THREE, TSL } = page as { THREE: Record<string, unknown>; TSL: Record<string, unknown> };
    expect(THREE.REVISION).toBe("187");
    for (const name of ["WebGPURenderer", "RenderPipeline", "RoundedBoxGeometry", "TextGeometry", "FontLoader"]) expect(typeof THREE[name], name).toBe("function");
    for (const name of ["pass", "mrt", "bloom"]) expect(typeof TSL[name], name).toBe("function");
    expect(THREE.WebGLRenderer).toBeUndefined();
    // A second copy of three would say so as it loads, and an add-on's shape would not be one of this THREE's.
    const box = new (THREE.RoundedBoxGeometry as new () => object)();
    expect(box).toBeInstanceOf(THREE.BufferGeometry as new () => object);
    expect(text).toContain("three.js authors");
  });

  it("comes into a composition with its first scene that loads it, and into none without one", async () => {
    await make("devlog");
    await author("devlog", "words", flat("words", "\n    <!-- <script src=\".hyper/three-gpu.js\"></script> -->"));
    await played("devlog");
    expect(existsSync(script("devlog"))).toBe(false);

    await author("devlog", "world", threeScene("world", 1));
    expect(await readFile(script("devlog"), "utf8")).toBe(await threeScript());

    // It stays the one the film was made with, until the film is brought up to date.
    await writeFile(script("devlog"), "/* an older three */");
    await author("devlog", "more", flat("more"));
    await played("devlog");
    expect(await readFile(script("devlog"), "utf8")).toBe("/* an older three */");
    await post("/api/compositions/devlog/runtime");
    expect(await readFile(script("devlog"), "utf8")).toBe(await threeScript());

    await make("plain");
    await post("/api/compositions/plain/runtime");
    expect(existsSync(script("plain"))).toBe(false);
  });

  it("is in the nested player's document once, before the scenes that use it, and beside the film that holds them", async () => {
    await make("outer");
    await make("inner", "exp/a");
    await post("/api/compositions/outer/compositions", { composition: "inner" });
    await played("outer");
    expect(existsSync(script("outer"))).toBe(false);

    // The held film's first 3D scenes come after it was put in, so the holder has to follow.
    await author("inner", "world", threeScene("world", 1));
    await author("inner", "sky", threeScene("sky", 1));
    const html = await played("outer");
    const tags = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]*three-gpu\.js)"[^>]*>/g)];
    expect(tags.map((t) => t[1])).toEqual([".hyper/three-gpu.js"]);
    expect(tags[0]![0]).not.toMatch(/type="module"/);
    const uses = [...html.matchAll(/new THREE\.WebGPURenderer/g)].map((m) => m.index);
    expect(uses).toHaveLength(2);
    expect(tags[0]!.index).toBeLessThan(Math.min(...uses));
    expect(await readFile(script("outer"), "utf8")).toBe(await threeScript());
  });
});
