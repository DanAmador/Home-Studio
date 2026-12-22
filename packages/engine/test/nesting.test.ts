import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * A composition inside another (HomeStudio#115): B put into A as a scene, by reference. A's scene plays
 * a generated wrapper that hosts B's own scene files and sound through `refs/composition/<B>/…`.
 */

let engine: Engine;
let store: string;

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, {
    HOMESTUDIO_FFMPEG: "ffmpeg",
  });
  engine = await createEngine({
    config,
    adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } },
    commitOf: async () => null,
    transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: [{ id: "w0", text: "Captions", start: 0, end: 0.04 }, { id: "w1", text: "here.", start: 0.05, end: 0.09 }] }),
  });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const make = async (name: string, shots: string[]) => {
  const res = await call("POST", "/api/compositions", { name, shots: shots.map((shot) => ({ producer: "t", shot })) });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as CompositionDetail;
};
const file = (name: string, rel: string) => readFile(path.join(store, "compositions", name, rel), "utf8");
const putIn = (outer: string, inner: string) => call("POST", `/api/compositions/${outer}/compositions`, { composition: inner });
/** A 1 s tone as `name`'s voice, transcribed: the composition has captions once its words are in. */
async function captioned(name: string): Promise<void> {
  const sounds = path.join(path.dirname(store), "sounds");
  await mkdir(sounds, { recursive: true });
  const wav = path.join(sounds, "voice.wav");
  if (!existsSync(wav)) execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-ac", "1", wav]);
  expect((await call("PATCH", `/api/compositions/${name}/audio/tracks/1`, { voice: true })).statusCode).toBe(200);
  const up = await engine.app.inject({ method: "POST", url: `/api/compositions/${name}/audio/files?name=voice.wav&track=1&start=0`, payload: await readFile(wav), headers: { "content-type": "audio/wav" } });
  expect(up.statusCode, up.body).toBe(201);
  for (let i = 0; i < 200; i++) {
    const d = (await call("GET", `/api/compositions/${name}`)).json() as CompositionDetail;
    if (d.captions?.groups.length) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`"${name}" never had captions.`);
}

describe("a scene's files mean the same from any composition's folder", () => {
  it("names its data track by reference to its own composition, so another composition hosting it reads the same data", async () => {
    await make("segment", ["alpha"]);
    const scene = await file("segment", "compositions/alpha.html");
    expect(scene).toContain('<script src="refs/composition/segment/shots/alpha/data.js"></script>');
    expect(scene).not.toContain('"shots/alpha/data.js"');
    expect(existsSync(path.join(store, "compositions", "segment", "shots", "alpha", "data.js"))).toBe(true);
    // The engine serves it to the player where it's kept.
    const served = await call("GET", "/api/compositions/segment/files/refs/composition/segment/shots/alpha/data.js");
    expect(served.statusCode).toBe(200);
    expect(served.body).toContain('window.__homestudioData["alpha"]');
  });

  it("a copy of a composition names its own data", async () => {
    await make("segment", ["alpha"]);
    expect((await call("POST", "/api/compositions/segment/copy", { to: "segment-tall", width: 1080, height: 1920 })).statusCode).toBe(201);
    expect(await file("segment-tall", "compositions/alpha.html")).toContain('<script src="refs/composition/segment-tall/shots/alpha/data.js"></script>');
  });
});

describe("putting a composition inside another", () => {
  it("makes it a scene of the outer one, as long as it is, playing a wrapper that hosts its scenes where they are kept", async () => {
    const segment = await make("segment", ["alpha", "exp/a"]);
    await make("devlog", ["exp/b"]);
    const res = await putIn("devlog", "segment");
    expect(res.statusCode, res.body).toBe(200);
    const devlog = res.json() as CompositionDetail;
    const scene = devlog.shotsInOrder[1]!;
    expect(scene).toMatchObject({ slot: "segment", composition: "segment", producer: "", shot: "", start: devlog.shotsInOrder[0]!.seconds, seconds: segment.seconds });
    expect(devlog.seconds).toBeCloseTo(devlog.shotsInOrder[0]!.seconds + segment.seconds, 3);

    // The wrapper is a real file in the outer composition: one host per inner scene, by reference, positioned.
    const wrapper = await file("devlog", "compositions/segment.html");
    expect(wrapper).toMatch(/^<template id="segment">/);
    expect(wrapper).toContain('data-composition-id="segment"');
    expect(wrapper).toContain(`data-duration="${segment.seconds}"`);
    for (const s of segment.shotsInOrder) {
      const host = new RegExp(`<div[^>]*id="segment--${s.slot}"[^>]*>`).exec(wrapper)?.[0] ?? "";
      expect(host, s.slot).toContain(`data-composition-id="${s.slot}"`);
      expect(host).toContain(`data-composition-src="refs/composition/segment/compositions/${s.slot}.html"`);
      expect(host).toContain(`data-start="${s.start}"`);
      expect(host).toMatch(/style="[^"]*position:\s*absolute;\s*inset:\s*0/);
    }
    expect(wrapper).toContain('window.__timelines["segment"]');
    // Nothing of the inner one is copied into the outer's folder.
    expect(existsSync(path.join(store, "compositions", "devlog", "shots", "alpha"))).toBe(false);
  });

  it("is refused when it would hold itself anywhere down", async () => {
    await make("intro", ["alpha"]);
    await make("segment", ["exp/a"]);
    await make("devlog", ["exp/b"]);
    expect((await putIn("devlog", "devlog")).statusCode).toBe(409);
    expect((await putIn("segment", "intro")).statusCode).toBe(200);
    expect((await putIn("devlog", "segment")).statusCode).toBe(200);
    for (const [outer, inner] of [["segment", "devlog"], ["intro", "devlog"], ["intro", "segment"]]) {
      const res = await putIn(outer!, inner!);
      expect(res.statusCode, `${inner} into ${outer}`).toBe(409);
      expect(res.json().message).toMatch(/can't hold itself anywhere down/);
    }
    expect((await putIn("devlog", "nothing-here")).statusCode).toBe(404);
  });

  it("is refused when its scenes are named like scenes the outer one plays already, so it goes in once; new scenes are named apart", async () => {
    await make("segment", ["alpha"]);
    await make("devlog", ["alpha"]);
    const clash = await putIn("devlog", "segment");
    expect(clash.statusCode).toBe(409);
    expect(clash.json().message).toContain("alpha");
    await make("intro", ["exp/a"]);
    expect((await putIn("devlog", "intro")).statusCode).toBe(200);
    expect((await putIn("devlog", "intro")).statusCode).toBe(409);
    // A shot added to the inner one later takes a name no scene of the tree has.
    const added = (await call("POST", "/api/compositions/intro/shots", { shots: [{ producer: "t", shot: "alpha" }] })).json() as CompositionDetail;
    expect(added.shotsInOrder.map((s) => s.slot)).toEqual(["a", "alpha-2"]);
  });

  it("takes two compositions with captions side by side, each one's caption track its own in the outer one", async () => {
    await make("take-1", ["alpha"]);
    await captioned("take-1");
    await make("take-2", ["exp/a"]);
    await captioned("take-2");
    await make("gig", ["exp/b"]);
    await captioned("gig");
    expect((await putIn("gig", "take-1")).statusCode).toBe(200);
    const second = await putIn("gig", "take-2");
    expect(second.statusCode, second.body).toBe(200);
    expect((second.json() as CompositionDetail).shotsInOrder.map((s) => [s.slot, s.composition ?? null])).toEqual([["b", null], ["take-1", "take-1"], ["take-2", "take-2"]]);
    // Still once each.
    expect((await putIn("gig", "take-1")).statusCode).toBe(409);

    // Each inner caption track plays the outer one's copy of it, named for its scene; the inner ones' own files are as they were.
    for (const take of ["take-1", "take-2"]) {
      const host = /<div[^>]*data-track-kind="captions"[^>]*>/.exec(await file("gig", `compositions/${take}.html`))?.[0] ?? "";
      expect(host, take).toContain(`data-composition-id="${take}--captions"`);
      expect(host).toContain(`data-composition-src="refs/composition/gig/compositions/${take}--captions.html"`);
      const copy = await file("gig", `compositions/${take}--captions.html`);
      expect(copy).toContain(`<template id="${take}--captions">`);
      expect(copy).toContain(`id="${take}--captions-root" data-composition-id="${take}--captions"`);
      expect(copy).toContain(`#${take}--captions-root .caption-group`);
      expect(copy).toContain(`window.__timelines["${take}--captions"]`);
      expect(copy).not.toMatch(/(?:id=|__timelines\[)"captions|#captions-|"captions-cg/);
      // A word is never renamed, even one that reads like the id.
      expect(copy).toContain(">Captions</span>");
      expect(await file(take, "compositions/captions.html")).toContain('data-composition-id="captions"');
    }

    // The player's document: three caption tracks, each its own groups and a script scoped to its own host.
    const html = (await call("GET", "/api/compositions/gig/files/index.html")).body;
    for (const id of ["captions", "take-1--captions", "take-2--captions"]) {
      expect(html.match(new RegExp(`<div\\b[^>]*\\bdata-composition-id="${id}"[^>]*>`, "g"))?.length, id).toBe(1);
      expect(html.match(new RegExp(`\\bid="${id}-cg-0"`, "g"))?.length, id).toBe(1);
      expect(html.match(new RegExp(`var __hfTimelineCompId = "${id}";`, "g"))?.length, id).toBe(1);
    }

    // A change to an inner one's words is followed in the outer one's copy.
    expect((await call("PATCH", "/api/compositions/take-2/captions", { text: { "voice:w1": "there." } })).statusCode).toBe(200);
    expect(await file("gig", "compositions/take-2--captions.html")).toContain(">there.</span>");
    expect(await file("gig", "compositions/take-1--captions.html")).toContain(">here.</span>");
  });

  it("follows each change to the inner one: its wrapper and its length, a change Undo passes over", async () => {
    await make("segment", ["alpha"]);
    await make("devlog", ["exp/b"]);
    await putIn("devlog", "segment");
    const added = (await call("POST", "/api/compositions/segment/shots", { shots: [{ producer: "t", shot: "exp/a" }] })).json() as CompositionDetail;
    const devlog = (await call("GET", "/api/compositions/devlog")).json() as CompositionDetail;
    expect(devlog.shotsInOrder[1]).toMatchObject({ composition: "segment" });
    expect(devlog.shotsInOrder[1]!.seconds).toBeCloseTo(added.seconds, 3);
    expect(await file("devlog", "compositions/segment.html")).toContain('data-composition-src="refs/composition/segment/compositions/a.html"');
    // The outer one's Undo takes back its own change, putting it in, not the follow.
    const undone = await call("POST", "/api/compositions/devlog/undo");
    expect(undone.statusCode).toBe(200);
    expect((undone.json() as { composition: CompositionDetail }).composition.shotsInOrder.map((s) => s.slot)).toEqual(["b"]);
    // The inner one's Undo is followed too.
    await putIn("devlog", "segment");
    await call("POST", "/api/compositions/segment/undo");
    const after = (await call("GET", "/api/compositions/devlog")).json() as CompositionDetail;
    expect(after.shotsInOrder[1]!.seconds).toBeCloseTo(0.1, 3);
    expect(await file("devlog", "compositions/segment.html")).not.toContain("compositions/a.html");
  });

  it("trims its end like a shot's, held within the inner one; a trimmed one stays trimmed as the inner one grows", async () => {
    await make("segment", ["alpha", "exp/a"]);
    await make("devlog", ["exp/b"]);
    await putIn("devlog", "segment");
    const trimmed = (await call("PUT", "/api/compositions/devlog/scenes/segment/length", { seconds: 0.15 })).json() as CompositionDetail;
    expect(trimmed.shotsInOrder[1]!.seconds).toBeCloseTo(0.15, 3);
    expect(await file("devlog", "compositions/segment.html")).toContain('data-duration="0.15"');
    const longer = (await call("PUT", "/api/compositions/devlog/scenes/segment/length", { seconds: 9 })).json() as CompositionDetail;
    expect(longer.shotsInOrder[1]!.seconds).toBeCloseTo(0.2, 3);
    await call("PUT", "/api/compositions/devlog/scenes/segment/length", { seconds: 0.15 });
    await call("POST", "/api/compositions/segment/shots", { shots: [{ producer: "t", shot: "exp/b" }] });
    expect(((await call("GET", "/api/compositions/devlog")).json() as CompositionDetail).shotsInOrder[1]!.seconds).toBeCloseTo(0.15, 3);
  });

  it("plays the inner one's sound by reference, its ids its own in the outer one", async () => {
    await make("segment", ["alpha"]);
    await make("devlog", ["exp/b"]);
    const sounds = path.join(path.dirname(store), "sounds");
    await mkdir(sounds, { recursive: true });
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-ac", "1", path.join(sounds, "bed.wav")]);
    const up = await engine.app.inject({ method: "POST", url: "/api/compositions/segment/audio/files?name=bed.wav&track=1&start=0", payload: await readFile(path.join(sounds, "bed.wav")), headers: { "content-type": "audio/wav" } });
    expect(up.statusCode, up.body).toBe(201);
    await putIn("devlog", "segment");
    const wrapper = await file("devlog", "compositions/segment.html");
    expect(wrapper).toMatch(/<hf-audio-group[^>]*id="segment--track-a1"/);
    expect(wrapper).toMatch(/<audio[^>]*data-audio-group="segment--track-a1"/);
    expect(wrapper).toContain('src="refs/composition/segment/audio/bed.wav"');
  });
});

describe("the player's document", () => {
  it("is a composition's own index.html while it holds no other", async () => {
    await make("segment", ["alpha"]);
    const res = await call("GET", "/api/compositions/segment/files/index.html");
    expect(res.body).toContain('data-composition-src="compositions/alpha.html"');
  });

  it("has every level inlined for a composition that holds another, read through its references", async () => {
    await make("segment", ["alpha", "exp/a"]);
    await make("devlog", ["exp/b"]);
    await putIn("devlog", "segment");
    const res = await call("GET", "/api/compositions/devlog/files/index.html");
    expect(res.statusCode).toBe(200);
    const html = res.body;
    // No host is left for the player's runtime to fetch: it mounts only those present at load.
    expect(html).not.toContain("data-composition-src=");
    for (const slot of ["b", "segment", "alpha", "a"]) expect(html, slot).toMatch(new RegExp(`data-composition-id="${slot}"`));
    expect(html).toContain('data-composition-file="refs/composition/segment/compositions/alpha.html"');
    expect(html).toContain('src="refs/composition/segment/shots/alpha/data.js"');
    expect(html.match(/src="\.hyper\/homestudio-cues\.js"/g)?.length).toBe(1);
    // Each scene's timeline registers, the inner ones' too, after the scripts they need.
    expect(html).toContain('window.homestudioCues.timeline("alpha")');
    expect(html.indexOf('src="refs/composition/segment/shots/alpha/data.js"')).toBeLessThan(html.indexOf('timeline("alpha")'));
    expect(html).toMatch(/<script>window\.__timelines = window\.__timelines \|\| \{\};<\/script>/);
    // The files themselves stay as they are.
    expect(await file("devlog", "index.html")).toContain('data-composition-src="compositions/segment.html"');
  });
});

describe("what an agent is told", () => {
  it("the studio says the composition edited from inside another and the path to it; the timeline says where a composition plays", async () => {
    await make("segment", ["alpha"]);
    await make("devlog", ["exp/b"]);
    await putIn("devlog", "segment");
    const put = await call("PUT", "/api/studio", { composition: "devlog", target: "segment", path: ["devlog", "segment"], time: 0.15, selection: { scenes: ["alpha"] } });
    expect(put.statusCode, put.body).toBe(204);
    expect((await call("GET", "/api/studio")).json()).toMatchObject({ open: true, composition: "devlog", target: "segment", path: ["devlog", "segment"], selection: { scenes: ["alpha"] } });

    const inner = (await call("GET", "/api/compositions/segment/timeline")).json();
    expect(inner).toMatchObject({ composition: "segment", target: "segment", path: ["devlog", "segment"], heldIn: [{ composition: "devlog", slot: "segment", start: 0.1, end: 0.2 }] });
    const outer = (await call("GET", "/api/compositions/devlog/timeline")).json();
    expect(outer.scenes[1]).toMatchObject({ slot: "segment", composition: "segment" });
    expect(outer.heldIn).toEqual([]);
    expect(outer.target).toBeUndefined();

    // What's picked is the edited composition's.
    const picked = await call("POST", "/api/compositions/segment/mentions", { picked: true });
    expect(picked.statusCode, picked.body).toBe(200);
    expect((await call("POST", "/api/compositions/devlog/mentions", { picked: true })).statusCode).toBe(409);
  });

  it("add_composition_scene is a tool for Claude", async () => {
    const declared = engine.operations.routes().find((r) => r.tool === "add_composition_scene");
    expect(declared).toMatchObject({ method: "POST", url: "/api/compositions/:name/compositions" });
  });
});
