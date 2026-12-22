import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openComposition } from "@hyperframes/sdk";
import type { CompositionDetail } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";
import { runtimeScript } from "@homestudio/runtime/bundle";

/**
 * Blends and Wide in the cue data, and "make tracks continuous" (scenes-blend 393, ADR 0009). The fixture is built
 * here in the shape of the Section View film's cues (ten scenes' first keys are holds, four are real moves).
 */

let engine: Engine;
let store: string;

beforeEach(async () => {
  const made = await makeProducer();
  const clean = path.join(made.shots, "clean");
  await mkdir(clean, { recursive: true });
  await writeFile(path.join(clean, "manifest.json"), JSON.stringify(manifest({ pointer: "overlay", frames: 60 })));
  await writeFile(path.join(clean, "data.json"), JSON.stringify(Array.from({ length: 60 }, (_, frame) => ({ frame, t: frame / 30, pointer: { x: 0, y: 0, down: false }, regions: {} }))));
  await writeFile(path.join(clean, "clip.mp4"), "0123456789");
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const make = async (name: string, scenes: number) => {
  const res = await call("POST", "/api/compositions", { name, shots: Array.from({ length: scenes }, () => ({ producer: "t", shot: "clean" })) });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as CompositionDetail).shotsInOrder.map((s) => s.slot);
};
const read = async (name: string) => (await call("GET", `/api/compositions/${name}`)).json() as CompositionDetail;
/** Writes raw cue elements into a scene's file. */
const addCues = async (name: string, slot: string, html: string[]) => {
  const file = path.join(store, "compositions", name, "compositions", `${slot}.html`);
  const doc = await openComposition(await readFile(file, "utf8"));
  for (const h of html) doc.addElement(doc.getRootElements()[0]?.id ?? null, 999, h);
  await writeFile(file, doc.serialize());
};
const key = (id: string, a: Record<string, string>) => `<div id="${id}" class="clip cue" data-cue="zoom" ${Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(" ")}></div>`;
const camera = (d: CompositionDetail) => d.shotsInOrder.map((s) => s.elements.filter((e) => e.props.camera !== undefined));

describe("make tracks continuous", () => {
  it("leaves the four real moves and no hold keys, and one Undo restores the film", async () => {
    const slots = await make("film", 10);
    // Scene i holds the view the scene before ended on; scenes 2, 4, 6, 8 (index 1, 3, 5, 7) then move somewhere new.
    const W = "0,0,1,1";
    const ends = [W, "0.1,0.1,0.6,0.6", "0.2,0.1,0.5,0.5", "0.3,0.2,0.4,0.4", "0.1,0.3,0.7,0.7"];
    const moves = new Map([[1, 111], [3, 283], [5, 221], [7, 441]]);
    let view = W;
    for (const [i, slot] of slots.entries()) {
      const cues = [key(`${slot}-cam-000`, { "data-start": "0", "data-duration": "2", "data-camera": "true", "data-crop": view, "data-move": "0", "data-ease": "none" })];
      if (moves.has(i)) {
        view = ends[(i + 1) / 2]!;
        cues.push(key(`${slot}-cam-001`, { "data-start": "0.5", "data-duration": "1.5", "data-camera": "true", "data-crop": view, "data-move": String(moves.get(i)), "data-ease": "sine.inOut" }));
      }
      await addCues("film", slot, cues);
    }
    const before = camera(await read("film"));
    expect(before.flat().filter((e) => e.props.move === "0")).toHaveLength(10);
    expect(before.flat().filter((e) => e.props.move !== "0")).toHaveLength(4);

    // A film made before blends carries an older cue runtime, which its own-shape render never replaces (scenes-blend 397).
    const cues = path.join(store, "compositions", "film", ".hyper", "homestudio-cues.js");
    await writeFile(cues, "/* an older runtime */");
    const done = await call("POST", "/api/compositions/film/continuous");
    expect(done.statusCode, done.body).toBe(200);
    expect(await readFile(cues, "utf8")).toBe(await runtimeScript());
    const after = camera(done.json() as CompositionDetail);
    expect(after.flat().filter((e) => e.props.ease === "none" || e.props.move === "0")).toHaveLength(0);
    expect(after.flat().map((e) => e.id)).toEqual([1, 3, 5, 7].map((i) => `${slots[i]}-cam-001`));
    // The four moves keep their crop and ease; their length is now seconds of the composition (footage frames at 30 fps, the scene at speed 1).
    expect(after.flat().map((e) => [e.props.blend, e.props.move, e.props.ease])).toEqual([[String(Math.round((111 / 30) * 1000) / 1000), undefined, "sine.inOut"], [String(Math.round((283 / 30) * 1000) / 1000), undefined, "sine.inOut"], [String(Math.round((221 / 30) * 1000) / 1000), undefined, "sine.inOut"], [String(Math.round((441 / 30) * 1000) / 1000), undefined, "sine.inOut"]]);
    // Nothing needed a Wide key: no scene starts anywhere but where the scene before ended.
    expect(after.flat().some((e) => e.props.camera === "wide")).toBe(false);
    // One Undo takes the whole conversion back.
    expect((await call("POST", "/api/compositions/film/undo")).statusCode).toBe(200);
    expect(camera(await read("film"))).toEqual(before);
    // Converted again, and again: the second finds nothing to change.
    const once = camera((await call("POST", "/api/compositions/film/continuous")).json() as CompositionDetail);
    expect(camera((await call("POST", "/api/compositions/film/continuous")).json() as CompositionDetail)).toEqual(once);
  });

  it("turns a zoom into a key, adds Wide where it used to ease out alone, and keeps a start that was wide", async () => {
    const [a, b] = await make("old", 2);
    await addCues("old", a!, [`<div id="${a}-z" class="clip cue" data-cue="zoom" data-start="0.5" data-duration="1" data-crop="0.2,0.2,0.5,0.5" data-pad="0.25"></div>`]);
    // The second scene's first key sits after its start: it began wide, and the first scene now ends wide too (its zoom gets a Wide key).
    await addCues("old", b!, [key(`${b}-zoom`, { "data-start": "1", "data-duration": "1", "data-crop": "0.1,0.1,0.5,0.5" })]);
    const out = (await (async () => (await call("POST", "/api/compositions/old/continuous")).json() as CompositionDetail)());
    const first = out.shotsInOrder[0]!.elements;
    expect(first.find((e) => e.id === `${a}-z`)).toMatchObject({ start: 0.5, props: { blend: "0.4" } });
    expect(first.find((e) => e.props.camera === "wide")).toMatchObject({ start: 1.1, props: { blend: "0.4" } });
    expect(first.find((e) => e.id === `${a}-z`)!.duration).toBeCloseTo(0.6, 3);
    const second = out.shotsInOrder[1]!.elements;
    expect(second.find((e) => e.id === `${b}-zoom`)!.props.blend).toBe("0.4");
  });

  it("starts a scene wide where the track would otherwise carry in a view it never had", async () => {
    const [a, b] = await make("carry", 2);
    await addCues("carry", a!, [key(`${a}-cam-000`, { "data-start": "0", "data-duration": "2", "data-camera": "true", "data-crop": "0.2,0.2,0.5,0.5", "data-move": "0", "data-ease": "none" })]);
    await addCues("carry", b!, [key(`${b}-zoom`, { "data-start": "1", "data-duration": "1", "data-camera": "true", "data-crop": "0.1,0.1,0.5,0.5", "data-move": "6" })]);
    const out = (await call("POST", "/api/compositions/carry/continuous")).json() as CompositionDetail;
    // The first scene's hold isn't the view before it (wide), so it stays; the second scene's first key comes after its start, where it used to begin wide, so it gets Wide at its start.
    expect(out.shotsInOrder[0]!.elements.some((e) => e.id === `${a}-cam-000`)).toBe(true);
    expect(out.shotsInOrder[1]!.elements.find((e) => e.props.camera === "wide")).toMatchObject({ id: `${b}-wide-0`, start: 0, props: { blend: "0" } });
  });
});

describe("blend, ease, carry, transition and wide in the cue data", () => {
  it("round-trips blend and ease on a cue through set_cue and edit_cue_element", async () => {
    const [slot] = await make("cues", 1);
    const cue = { id: `${slot}-hi`, kind: "highlight", start: 0.2, duration: 1, text: "", target: null, crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, pad: 0.25, textAt: "bottom", mark: null, blend: 0.6, ease: "power2.inOut" };
    const put = await call("PUT", "/api/compositions/cues/cues", { slot, cue });
    expect(put.statusCode, put.body).toBe(200);
    const stored = (put.json() as CompositionDetail).shotsInOrder[0]!;
    expect(stored.cues.find((c) => c.id === cue.id)).toMatchObject({ blend: 0.6, ease: "power2.inOut" });
    const patch = await call("PATCH", "/api/compositions/cues/elements", { slot, id: cue.id, props: { blend: "0.25", ease: "sine.out" } });
    expect(patch.statusCode, patch.body).toBe(200);
    expect((patch.json() as CompositionDetail).shotsInOrder[0]!.elements.find((e) => e.id === cue.id)!.props).toMatchObject({ blend: "0.25", ease: "sine.out" });
    expect((await call("PATCH", "/api/compositions/cues/elements", { slot, id: cue.id, props: { blend: "slow" } })).statusCode).toBe(400);
    // A cue set again without them is an old cue again.
    const again = await call("PUT", "/api/compositions/cues/cues", { slot, cue: { ...cue, blend: undefined, ease: undefined } });
    expect((again.json() as CompositionDetail).shotsInOrder[0]!.cues.find((c) => c.id === cue.id)).not.toHaveProperty("blend");
  });

  it("writes a new zoom as a key (0.4 s unsaid) and a wide as a camera key with no target", async () => {
    const [slot] = await make("keys", 1);
    const zoom = { id: `${slot}-z`, kind: "zoom", start: 0.2, duration: 0.8, text: "", target: null, crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, pad: 0.25, textAt: "bottom", mark: null };
    const wide = { id: `${slot}-w`, kind: "wide", start: 1, duration: 1, text: "", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null, blend: 0.5, ease: "power1.inOut" };
    await call("PUT", "/api/compositions/keys/cues", { slot, cue: zoom });
    const put = await call("PUT", "/api/compositions/keys/cues", { slot, cue: wide });
    expect(put.statusCode, put.body).toBe(200);
    const d = put.json() as CompositionDetail;
    expect(d.shotsInOrder[0]!.cues.find((c) => c.id === zoom.id)).toMatchObject({ kind: "zoom", blend: 0.4 });
    expect(d.shotsInOrder[0]!.elements.find((e) => e.id === wide.id)).toMatchObject({ kind: "zoom", start: 1, duration: 1, props: { camera: "wide", blend: "0.5", ease: "power1.inOut" } });
    expect(d.shotsInOrder[0]!.camera).toContainEqual({ t: 1, do: "wide", blend: 0.5, ease: "power1.inOut" });
    // Set again, a wide changes in place.
    const moved = await call("PUT", "/api/compositions/keys/cues", { slot, cue: { ...wide, start: 1.2, blend: 0.3 } });
    expect((moved.json() as CompositionDetail).shotsInOrder[0]!.elements.find((e) => e.id === wide.id)).toMatchObject({ start: 1.2, props: { camera: "wide", blend: "0.3" } });
  });

  it("round-trips a scene's carry, transition, blend and ease on its host, and refuses what the runtime can't play", async () => {
    const [slot] = await make("joint", 2);
    const url = `/api/compositions/joint/scenes/${slot}/joint`;
    // A composition holding an older cue runtime gets today's with its first joint, so the blend plays (407).
    const cues = path.join(store, "compositions", "joint", ".hyper", "homestudio-cues.js");
    await mkdir(path.dirname(cues), { recursive: true });
    await writeFile(cues, "/* an older runtime */");
    const put = await call("PUT", url, { transition: "crossfade", blend: 0.5, ease: "power2.inOut", carry: false });
    expect(put.statusCode, put.body).toBe(200);
    expect(await readFile(cues, "utf8")).toBe(await runtimeScript());
    expect((put.json() as CompositionDetail).shotsInOrder[0]!.joint).toEqual({ transition: "crossfade", blend: 0.5, ease: "power2.inOut", carry: false });
    expect(await readFile(path.join(store, "compositions", "joint", "index.html"), "utf8")).toMatch(/data-transition="crossfade"[^>]*data-carry="false"|data-carry="false"[^>]*data-transition="crossfade"/);
    // A field left out stays; null takes one away; carry true is the default and is written as nothing.
    const some = await call("PUT", url, { carry: true, transition: null });
    expect((some.json() as CompositionDetail).shotsInOrder[0]!.joint).toEqual({ blend: 0.5, ease: "power2.inOut" });
    expect((await call("PUT", url, { transition: "wipe" })).statusCode).toBe(400);
    expect((await call("PUT", url, { blend: -1 })).statusCode).toBe(400);
    expect((await call("PUT", `/api/compositions/joint/scenes/nope/joint`, { blend: 1 })).statusCode).toBe(404);
    // The joint survives the engine rewriting the hosts (a reorder).
    const slots = (await read("joint")).shotsInOrder.map((s) => s.slot);
    const moved = await call("PUT", "/api/compositions/joint/order", { slots: [slots[1], slots[0]] });
    expect(moved.statusCode, moved.body).toBe(200);
    expect((await read("joint")).shotsInOrder.map((s) => s.slot)).toEqual([slots[1], slots[0]]);
    expect((await read("joint")).shotsInOrder.find((s) => s.slot === slot)!.joint).toEqual({ blend: 0.5, ease: "power2.inOut" });
  });
});
