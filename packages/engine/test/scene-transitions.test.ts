import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * Scenes blend into each other (ADR 0009, scenes-blend 395): a host that says a transition other than a cut has the
 * scene before it play on under it for its blend, `data-tail` on that scene's host and its window that much longer.
 * No scene moves and the cut is as long as it was; a cut, the default, writes nothing, so its markup is as before.
 */

let engine: Engine;
let store: string;

beforeEach(async () => {
  const made = await makeProducer();
  const clean = path.join(made.shots, "clean");
  await mkdir(clean, { recursive: true });
  await writeFile(path.join(clean, "manifest.json"), JSON.stringify(manifest({ frames: 60 })));
  await writeFile(path.join(clean, "data.json"), JSON.stringify(Array.from({ length: 60 }, (_, frame) => ({ frame, t: frame / 30, regions: {} }))));
  await writeFile(path.join(clean, "clip.mp4"), "0123456789");
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST" | "PUT", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const make = async (name: string, scenes: number) => {
  const res = await call("POST", "/api/compositions", { name, shots: Array.from({ length: scenes }, () => ({ producer: "t", shot: "clean" })) });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as CompositionDetail).shotsInOrder.map((s) => s.slot);
};
const joint = async (name: string, slot: string, body: Record<string, unknown>) => {
  const res = await call("PUT", `/api/compositions/${name}/scenes/${slot}/joint`, body);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as CompositionDetail;
};
const index = (name: string) => readFile(path.join(store, "compositions", name, "index.html"), "utf8");
/** Each host's start, window and tail as index.html says, and the root's length. */
const hosts = async (name: string) => {
  const html = await index(name);
  const tag = (id: string) => new RegExp(`<div[^>]*\\sid="${id}"[^>]*>`).exec(html)![0];
  const attr = (t: string, a: string) => new RegExp(`\\s${a}="([^"]*)"`).exec(t)?.[1];
  return {
    root: Number(attr(tag("root"), "data-duration")),
    of: (slot: string) => ({ start: Number(attr(tag(slot), "data-start")), window: Number(attr(tag(slot), "data-duration")), tail: attr(tag(slot), "data-tail") }),
  };
};

describe("a scene's transition", () => {
  it("extends the scene before by its blend, moves no scene and keeps the cut's length", async () => {
    const [a, b, c] = await make("xf", 3);
    const detail = await joint("xf", b!, { transition: "crossfade", blend: 0.5 });
    const h = await hosts("xf");
    expect(h.of(a!)).toEqual({ start: 0, window: 2.5, tail: "0.5" });
    expect(h.of(b!)).toEqual({ start: 2, window: 2, tail: undefined });
    expect(h.of(c!)).toEqual({ start: 4, window: 2, tail: undefined });
    expect(h.root).toBe(6);
    // The scenes read as they were: the tail is the joint's, not the scene's.
    expect(detail.shotsInOrder.map((s) => [s.start, s.seconds])).toEqual([[0, 2], [2, 2], [4, 2]]);
    expect(detail.shotsInOrder[1]!.joint).toEqual({ transition: "crossfade", blend: 0.5 });
  });

  it("blends 0.4 s when it says no blend, never longer than the scene it enters, and a cut blends nothing", async () => {
    const [a, b, c, d] = await make("dflt", 4);
    await joint("dflt", b!, { transition: "slide-left" });
    await joint("dflt", c!, { transition: "push", blend: 10 });
    await joint("dflt", d!, { transition: "cut", blend: 1 });
    const h = await hosts("dflt");
    expect(h.of(a!)).toEqual({ start: 0, window: 2.4, tail: "0.4" });
    expect(h.of(b!)).toEqual({ start: 2, window: 4, tail: "2" });
    expect(h.of(c!)).toEqual({ start: 4, window: 2, tail: undefined });
    expect(h.root).toBe(8);
  });

  it("follows the scenes when they move: the scene now before it plays the tail, and a first scene has none to blend from", async () => {
    const [a, b, c] = await make("move", 3);
    await joint("move", b!, { transition: "crossfade", blend: 0.5 });
    const moved = await call("PUT", "/api/compositions/move/order", { slots: [b, c, a] });
    expect(moved.statusCode, moved.body).toBe(200);
    let h = await hosts("move");
    expect([a, b, c].map((s) => h.of(s!).tail)).toEqual([undefined, undefined, undefined]);
    expect(h.of(b!).window).toBe(2);
    await call("PUT", "/api/compositions/move/order", { slots: [c, b, a] });
    h = await hosts("move");
    expect(h.of(c!)).toEqual({ start: 0, window: 2.5, tail: "0.5" });
  });

  it("plays as a cut into or out of a group (a holder plays no runtime to draw it)", async () => {
    const [a, b, c] = await make("grp", 3);
    const grouped = await call("POST", "/api/compositions/grp/scenes/group", { slots: [b, c] });
    expect(grouped.statusCode, grouped.body).toBe(200);
    const holder = (grouped.json() as CompositionDetail).shotsInOrder.find((s) => s.scenes?.length)!.slot;
    await joint("grp", holder, { transition: "crossfade", blend: 0.5 });
    await joint("grp", b!, { transition: "crossfade", blend: 0.5 });
    expect((await hosts("grp")).of(a!).tail).toBeUndefined();
    // Inside the group two leaves blend as at the top.
    await joint("grp", c!, { transition: "crossfade", blend: 0.5 });
    const inner = await readFile(path.join(store, "compositions", "grp", "compositions", `${holder}.html`), "utf8");
    expect(new RegExp(`<div[^>]*data-tail="0.5"[^>]*\\sid="${b}"|<div[^>]*\\sid="${b}"[^>]*data-tail="0.5"`).test(inner)).toBe(true);
  });

  it("taken away, leaves index.html byte for byte as it was before, and a joint without one changes no timing", async () => {
    const [, b] = await make("same", 3);
    // A joint that says nothing: the file as the engine writes it (a new composition's is written by hand first).
    await joint("same", b!, { carry: true });
    const before = await index("same");
    await joint("same", b!, { transition: "crossfade", blend: 0.5, ease: "power2.inOut" });
    expect(await index("same")).not.toBe(before);
    await joint("same", b!, { transition: null, blend: null, ease: null });
    expect(await index("same")).toBe(before);
    // Blend and ease alone (a cut): only those two attributes are new, no host is longer.
    await joint("same", b!, { blend: 0.5, ease: "power2.inOut" });
    const cut = await index("same");
    expect(cut).not.toContain("data-tail");
    expect(cut.replace(/ data-blend="0.5"| data-ease="power2.inOut"/g, "")).toBe(before);
  });
});

describe("several joints at once (homestudio/editor-by-hand/843)", () => {
  it("sets the scenes in `also` in the same change, which one Undo takes back", async () => {
    const [a, b, c] = await make("many", 3);
    const detail = await joint("many", b!, { transition: "push", blend: 0.5, also: [c!] });
    const push = { transition: "push", blend: 0.5 };
    expect(detail.shotsInOrder.map((s) => s.joint)).toEqual([undefined, push, push]);
    expect((await hosts("many")).of(a!).tail).toBe("0.5");
    const undone = await call("POST", "/api/compositions/many/undo");
    expect(undone.statusCode, undone.body).toBe(200);
    expect((await call("GET", "/api/compositions/many")).json().shotsInOrder.map((s: { joint?: unknown }) => s.joint)).toEqual([undefined, undefined, undefined]);
  });

  it("is offered to an agent: set_scene_joint takes the list too", async () => {
    const [, b, c] = await make("agent", 3);
    const res = await engine.app.inject({
      method: "POST",
      url: "/mcp/compose",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "set_scene_joint", arguments: { name: "agent", slot: b, transition: "push", also: [c] } } },
    });
    expect(res.json().result.isError, res.body).toBeFalsy();
    const scenes = (await call("GET", "/api/compositions/agent")).json().shotsInOrder;
    expect(scenes.map((s: { joint?: { transition?: string } }) => s.joint?.transition)).toEqual([undefined, "push", "push"]);
  });

  it("changes none when one of them isn't there", async () => {
    const [, b] = await make("gone", 2);
    const before = await index("gone");
    const res = await call("PUT", `/api/compositions/gone/scenes/${b}/joint`, { transition: "push", also: ["nobody"] });
    expect(res.statusCode, res.body).toBe(404);
    expect(await index("gone")).toBe(before);
  });
});
